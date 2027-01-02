#!/usr/bin/env node
/**
 * Ensure every episode has a unique thumbnail.
 * 1. Use existing local screenshots under public/thumbs/<id>/ep-<n>.jpg when present.
 * 2. Keep valid, globally-unique remote episode stills.
 * 3. Try TVMaze episode stills for missing/duplicate/placeholder thumbnails.
 * 4. Generate a unique local 640x360 card for anything still missing/duplicated.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';

const ROOT = process.cwd();
const CATALOG_PATH = path.join(ROOT, 'public/catalog.json');
const EP_DIR = path.join(ROOT, 'public/episodes');
const THUMB_DIR = path.join(ROOT, 'public/thumbs');
const CACHE_PATH = '/tmp/tvmaze-fix-cache.json';
const MANIFEST_PATH = '/tmp/card-jobs.json';
const POSTER_DIR = '/tmp/thumb-posters';

const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));

// TVMaze show search + season mapping (only shows that need replacement)
const TV_CONFIG = {
  'hikaru-ga-shinda-natsu': { query: 'Hikaru ga Shinda Natsu', season: 1 },
  'ishura': { query: 'Ishura', season: 1 },
  'ishura-2nd-season': { query: 'Ishura', season: 2 },
  'uzumaki': { query: 'Uzumaki', season: 1 },
  'ao-no-exorcist-yosuga-hen': { query: 'Blue Exorcist', season: 5 },
  'kijin-gentoushou': { query: 'Kijin Gentoushou', season: 1 },
  're-zero-kara-hajimeru-isekai-seikatsu-3rd-season': {
    query: 'Re:ZERO -Starting Life in Another World-',
    season: 3,
  },
  'jigoku-sensei-nube-2025': { query: 'Hell Teacher Nube', season: 1 },
  'shibou-yuugi-de-meshi-wo-kuu': { query: 'Shibou Yuugi de Meshi wo Kuu.', season: 1 },
  'tasuuketsu': { query: 'Tasuuketsu', season: 1 },
  'youkoso-jitsuryoku-shijou-shugi-no-kyoushitsu-e-3rd-season': {
    query: 'Classroom of the Elite',
    season: 3,
  },
  'clevatess-majuu-no-ou-to-akago-to-shikabane-no-yuusha': { query: 'Clevatess', season: 1 },
  'yofukashi-no-uta-season-2': { query: 'Call of the Night', season: 2 },
  // existing catalog duplicate groups
  'bleach-sennen-kessen-hen-kashin-tan': { query: 'Bleach: Thousand-Year Blood War', season: 4 },
  'demons-crest': { query: "Demons' Crest", season: 1 },
  'mahou-shoujo-ikusei-keikaku-restart': { query: 'Magical Girl Raising Project', season: 1 },
  'tantei-wa-mou-shindeiru-season-2': { query: 'The Detective Is Already Dead', season: 2 },
  'shin-tennis-no-oujisama-u-17-world-cup-kesshou-member-ketteisen': {
    query: 'The Prince of Tennis II',
    season: 3,
  },
  'seihantai-na-kimi-to-boku-season-2': { query: 'You and I Are Polar Opposites', season: 2 },
  'seihantai-na-kimi-to-boku': { query: 'You and I Are Polar Opposites', season: 1 },
  'kuroshitsuji-ii': { query: 'Black Butler', season: 2 },
  'kuroshitsuji': { query: 'Black Butler', season: 1 },
  'jujutsu-kaisen': { query: 'Jujutsu Kaisen', season: 1 },
};

const PLACEHOLDER_RE =
  /samehadaku\.li|wp\.com|noimg|thumbnail\.jpg|placeholder|example\.com|dummy|via\.placeholder/i;

const tvCache = (() => {
  try {
    return JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
  } catch {
    return {};
  }
})();

async function getTvShow(config) {
  const key = config.query;
  if (tvCache[key]) return tvCache[key];
  let show = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(
        `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(config.query)}&embed=episodes`,
        { headers: { 'User-Agent': 'Mozilla/5.0 (SigmaStream thumbnail fixer)' } }
      );
      if (r.ok) {
        show = await r.json();
        break;
      }
      if (r.status === 404) break;
    } catch {}
    await new Promise((res) => setTimeout(res, 700 * (attempt + 1)));
  }
  tvCache[key] = show
    ? {
        id: show.id,
        name: show.name,
        episodes: (show._embedded?.episodes || []).map((e) => ({
          season: e.season,
          number: e.number,
          image: e.image?.original || e.image?.medium || null,
        })),
      }
    : null;
  fs.writeFileSync(CACHE_PATH, JSON.stringify(tvCache, null, 2));
  return tvCache[key];
}

function upgradeTvImage(url) {
  return String(url || '').replace('/medium_landscape/', '/original_untouched/');
}

function localThumbRelative(id, file) {
  return `/thumbs/${id}/${file}`;
}

async function main() {
  const epMap = new Map();
  for (const item of catalog) {
    const file = path.join(EP_DIR, item.id + '.json');
    if (!fs.existsSync(file)) continue;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    epMap.set(item.id, { item, file, data });
  }

  const thumbDirs = new Set(fs.existsSync(THUMB_DIR) ? fs.readdirSync(THUMB_DIR) : []);
  const localFilesByShow = new Map();
  for (const id of thumbDirs) {
    const dir = path.join(THUMB_DIR, id);
    if (!fs.statSync(dir).isDirectory()) continue;
    localFilesByShow.set(id, new Set(fs.readdirSync(dir)));
  }

  // Pass 1: wire existing local screenshot files into episodes first.
  const used = new Set();
  const entries = [];
  for (const item of catalog) {
    const rec = epMap.get(item.id);
    if (!rec) continue;
    const files = localFilesByShow.get(item.id) || new Set();
    const seenNumbers = new Map();
    for (const ep of rec.data.episodes || []) {
      const n = Number(ep.number);
      const occ = (seenNumbers.get(n) || 0) + 1;
      seenNumbers.set(n, occ);
      const candidate = occ === 1 && files.has(`ep-${n}.jpg`) ? `ep-${n}.jpg` : null;
      const entry = { item, rec, ep, localFile: candidate, action: null, target: null };
      if (candidate) {
        const rel = localThumbRelative(item.id, candidate);
        entry.target = rel;
        entry.action = 'local-existing';
        used.add(rel);
      }
      entries.push(entry);
    }
  }

  // Pass 2: keep valid unique remote thumbnails (counted among remaining episodes).
  const counts = new Map();
  for (const e of entries) {
    if (e.target) continue;
    const t = String(e.ep.thumbnail || '').trim();
    counts.set(t, (counts.get(t) || 0) + 1);
  }
  for (const e of entries) {
    if (e.target) continue;
    const t = String(e.ep.thumbnail || '').trim();
    const valid =
      /^https?:\/\//i.test(t) &&
      !PLACEHOLDER_RE.test(t) &&
      counts.get(t) === 1 &&
      !used.has(t);
    if (valid) {
      e.target = t;
      e.action = 'keep';
      used.add(t);
    }
  }

  // Pass 3: TVMaze per show for remaining episodes.
  const needByShow = new Map();
  for (const e of entries) {
    if (e.target) continue;
    if (!needByShow.has(e.item.id)) needByShow.set(e.item.id, []);
    needByShow.get(e.item.id).push(e);
  }

  let tvReplaced = 0;
  for (const [id, list] of needByShow) {
    const config = TV_CONFIG[id];
    if (!config) continue;
    const show = await getTvShow(config);
    if (!show) continue;
    const seasonEps = new Map();
    for (const te of show.episodes) {
      if (te.season === config.season && te.image) {
        seasonEps.set(Number(te.number), upgradeTvImage(te.image));
      }
    }
    for (const e of list) {
      const url = seasonEps.get(Number(e.ep.number));
      if (url && !used.has(url) && !PLACEHOLDER_RE.test(url)) {
        e.target = url;
        e.action = 'tvmaze';
        used.add(url);
        tvReplaced += 1;
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  // Pass 4: generate unique local cards for everything still unresolved.
  const cardJobs = [];
  const posterDownloads = new Map();
  const usedLocalPaths = new Set(used);
  for (const e of entries) {
    if (e.target) continue;
    const n = Number(e.ep.number);
    let filename = `ep-${n}.jpg`;
    let suffix = 2;
    while (
      usedLocalPaths.has(localThumbRelative(e.item.id, filename)) ||
      fs.existsSync(path.join(THUMB_DIR, e.item.id, filename)) ||
      cardJobs.some((j) => j.out === path.join(THUMB_DIR, e.item.id, filename))
    ) {
      filename = `ep-${n}-${suffix}.jpg`;
      suffix += 1;
    }
    const rel = localThumbRelative(e.item.id, filename);
    const out = path.join(THUMB_DIR, e.item.id, filename);
    e.target = rel;
    e.action = 'generated';
    usedLocalPaths.add(rel);
    used.add(rel);
    const seed =
      parseInt(
        crypto.createHash('sha1').update(`${e.item.id}:${n}:${filename}`).digest('hex').slice(0, 8),
        16
      ) || 1;
    let posterPath = null;
    const posterUrl = e.item.poster || '';
    if (/^https?:\/\//i.test(posterUrl)) {
      posterPath = path.join(POSTER_DIR, `${e.item.id}.img`);
      if (!posterDownloads.has(e.item.id)) {
        posterDownloads.set(e.item.id, { url: posterUrl, path: posterPath });
      }
    }
    cardJobs.push({
      out,
      poster: posterPath,
      title: e.item.title,
      episode: n,
      seed,
      showId: e.item.id,
    });
  }

  // Download posters once per show for cards.
  if (cardJobs.length) {
    fs.mkdirSync(POSTER_DIR, { recursive: true });
    const downloads = Array.from(posterDownloads.values());
    for (let i = 0; i < downloads.length; i += 8) {
      await Promise.all(
        downloads.slice(i, i + 8).map(async (d) => {
          if (fs.existsSync(d.path) && fs.statSync(d.path).size > 1000) return;
          try {
            const r = await fetch(d.url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
            if (!r.ok) return;
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length > 1000) fs.writeFileSync(d.path, buf);
          } catch {}
        })
      );
    }
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(cardJobs, null, 2));
    if (!process.argv.includes('--dry')) {
      execFileSync('python3', [path.join(ROOT, 'scripts/pipeline/generate_thumb_cards.py')], {
        stdio: 'inherit',
      });
    }
  }

  // Apply changes and write episode JSONs.
  let changedShows = 0;
  const stats = {};
  for (const e of entries) {
    stats[e.action] = (stats[e.action] || 0) + 1;
    if (e.ep.thumbnail !== e.target) {
      e.ep.thumbnail = e.target;
      e.rec.dirty = true;
    }
  }
  for (const rec of epMap.values()) {
    if (rec.dirty || process.argv.includes('--force-write')) {
      fs.writeFileSync(rec.file, JSON.stringify(rec.data, null, 1));
      changedShows += 1;
    }
  }

  console.log(
    JSON.stringify(
      {
        episodes: entries.length,
        actions: stats,
        tvReplaced,
        generatedCards: cardJobs.length,
        changedShows,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
