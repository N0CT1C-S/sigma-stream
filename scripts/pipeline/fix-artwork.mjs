import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Repair catalog artwork (poster/banner/anilistId) from AniList and repair
// low-resolution / dead episode thumbnails using local pipeline caches.
// Usage: node scripts/pipeline/fix-artwork.mjs [--dry]

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PIPE = path.join(ROOT, 'scripts/pipeline');
const EP_DIR = path.join(ROOT, 'public/episodes');
const CATALOG_FILE = path.join(ROOT, 'public/catalog.json');
const DRY = process.argv.includes('--dry');

const catalog = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
const nnMap = JSON.parse(fs.readFileSync(path.join(PIPE, 'nn-map.json'), 'utf8')).map || {};
const nnIdx = JSON.parse(fs.readFileSync(path.join(PIPE, 'nnthumbs/index.json'), 'utf8'));
const tvmaze = JSON.parse(fs.readFileSync(path.join(PIPE, 'tvmaze.json'), 'utf8'));
let tvmazeExtra = {};
try {
  tvmazeExtra = JSON.parse(fs.readFileSync(path.join(PIPE, 'tvmaze-extra.json'), 'utf8'));
} catch {}
for (const [id, data] of Object.entries(tvmazeExtra)) {
  if (!(tvmaze[id]?.eps || []).some((e) => e.img)) tvmaze[id] = data;
}
let m4uThumbs = {};
try {
  m4uThumbs = JSON.parse(fs.readFileSync(path.join(PIPE, 'm4u-thumbs.json'), 'utf8'));
} catch {}
let deadThumbs = new Set();
try {
  deadThumbs = new Set(
    JSON.parse(fs.readFileSync(path.join(PIPE, 'dead-thumbs.json'), 'utf8'))
  );
} catch {}

// AniList entries that could not be found from the catalog title/malId.
const MANUAL_ANILIST_IDS = {
  'tensei-shita-daiseijo-wa-seijo-de-aru-koto-wo-hitakakusu': 187402,
  'watashi-no-shiawase-na-kekkon-special': 190054,
  'ojisan-wa-kawaii-mono-ga-osuki': 202079,
  'mezametara-saikyou-soubi-to-uchuusenmochi-datta-node-ikkodate-mezashite-youhei-toshite-jiyuu-ni-ikitai': 186541,
  'yowaki-max-reijou-nanoni-ratsuwan-konyakusha-sama-no-kake-ni-notte-shimatta': 200455,
  'kyouran-reijou-nia-liston-byoujaku-reijou-ni-tensei-shita-kamigoroshi-no-bujin-no-karei-naru-musouroku': 206949,
  'shin-tennis-no-oujisama-u-17-world-cup-kesshou-member-ketteisen': 199068,
  'tenkou-saki-no-seiso-karen-na-bishoujo-ga-mukashi-danshi-to-omotte-issho-ni-asonda-osananajimi-datta-ken': 169583,
  'futsutsuka-na-akujo-dewa-gozaimasu-ga': 188139,
  'ichijouma-mankitsugurashi': 195734,
  'yuusha-party-ni-kawaii-ko-ga-ita-node-kokuhaku-shitemita': 195515,
  'himesama-goumon-no-jikan-desu-season-2': 176370,
  'omae-gotoki-ga-maou-ni-kateru-to-omouna': 191718,
  'koko-wa-ore-ni-makasete-saki-ni-ike-to-itte-kara-10-nen-ga-tattara-densetsu-ni-natteita': 199748,
  'tai-ari-deshita-ojousama-wa-kakutou-game-nante-shinai': 128757,
  'otome-kaijuu-caram-liser': 204466,
  'hyakkano-kimi-no-koto-ga-daidaidaidaidaisuki-na-100-nin-no-kanojo-season-3': 200637,
  'rakudai-kenja-no-gakuin-musou-nidome-no-tensei-s-rank-cheat-majutsushi-boukenroku': 208044,
};

// A few entries without an AniList banner have a high-resolution landscape
// cover on Kitsu that can be used instead of stretching the portrait poster.
const MANUAL_BANNERS = {
  'marronnier-oukoku-no-shichinin-no-kishi': 'https://media.kitsu.app/anime/51015/cover_image/large-049f766d2a5d0d8e9a7bd97eb6cee573.jpeg',
  'uchi-no-otouto-domo-ga-sumimasen': 'https://media.kitsu.app/anime/50797/cover_image/large-1694d732586ca15feeecbf4b6281a999.jpeg',
  'mf-ghost-season-3': 'https://media.kitsu.app/anime/49441/cover_image/large-5dc525d12f96ee5022f27d6b3b220467.jpeg',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function anilist(query, variables) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'sigma-stream-artwork-repair/1.0',
        },
        body: JSON.stringify({ query, variables }),
      });
      if (res.status === 429 || res.status >= 500) {
        await sleep(2500 * (attempt + 1));
        continue;
      }
      if (!res.ok) {
        await sleep(700);
        continue;
      }
      return await res.json();
    } catch {
      await sleep(1200 * (attempt + 1));
    }
  }
  return null;
}

const MEDIA_FIELDS = `
  id
  idMal
  bannerImage
  coverImage { extraLarge large }
  trailer { id site }
`;

async function fetchByIds(ids) {
  const map = new Map();
  const unique = [...new Set(ids.filter((id) => Number.isFinite(id) && id > 0))];
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const json = await anilist(
      `query($ids:[Int]){Page(perPage:50){media(id_in:$ids,type:ANIME){${MEDIA_FIELDS}}}}`,
      { ids: chunk }
    );
    for (const media of json?.data?.Page?.media || []) map.set(media.id, media);
    if (i + 50 < unique.length) await sleep(700);
  }
  return map;
}

async function fetchByMalIds(ids) {
  const map = new Map();
  const unique = [...new Set(ids.filter((id) => Number.isFinite(id) && id > 0))];
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const json = await anilist(
      `query($ids:[Int]){Page(perPage:50){media(idMal_in:$ids,type:ANIME){${MEDIA_FIELDS}}}}`,
      { ids: chunk }
    );
    for (const media of json?.data?.Page?.media || []) {
      if (media.idMal) map.set(media.idMal, media);
    }
    if (i + 50 < unique.length) await sleep(700);
  }
  return map;
}

function trailerUrlFor(media) {
  if (media?.trailer?.site?.toLowerCase() === 'youtube' && media.trailer.id) {
    return `https://www.youtube.com/watch?v=${media.trailer.id}`;
  }
  return '';
}

async function repairCatalog() {
  const idsToFetch = [];
  for (const item of catalog) {
    const alId = MANUAL_ANILIST_IDS[item.id] || item.anilistId;
    if (alId) idsToFetch.push(Number(alId));
  }
  const byId = await fetchByIds(idsToFetch);

  const idsNotFound = catalog.filter((item) => {
    const alId = MANUAL_ANILIST_IDS[item.id] || item.anilistId;
    return !alId || !byId.has(Number(alId));
  });
  const byMal = idsNotFound.length
    ? await fetchByMalIds(idsNotFound.map((item) => Number(item.malId)))
    : new Map();

  const unresolved = [];
  const noBanner = [];
  for (const item of catalog) {
    let alId = Number(MANUAL_ANILIST_IDS[item.id] || item.anilistId) || 0;
    let media = alId && byId.get(alId);
    if (!media && item.malId) media = byMal.get(Number(item.malId));
    if (!media) {
      unresolved.push([item.id, item.title, item.anilistId, item.malId]);
      continue;
    }
    const poster = media.coverImage?.extraLarge || media.coverImage?.large || item.poster;
    const banner = media.bannerImage || MANUAL_BANNERS[item.id] || poster;
    item.anilistId = media.id;
    if (media.idMal && !item.malId) item.malId = media.idMal;
    if (poster) item.poster = poster;
    if (banner) item.banner = banner;
    const trailer = trailerUrlFor(media);
    if (!item.trailerUrl && trailer) item.trailerUrl = trailer;
    if (!media.bannerImage) noBanner.push(item.id);
  }

  if (unresolved.length) {
    console.warn('Unresolved AniList entries:', unresolved);
  }
  console.log('Catalog: resolved', catalog.length - unresolved.length, '/', catalog.length);
  if (noBanner.length) console.log('No AniList banner (poster fallback):', noBanner.join(', '));
  return { unresolved, noBanner };
}

function isBadThumb(url) {
  if (!url) return true;
  if (url.startsWith('/thumbs/')) return true;
  if (deadThumbs.has(url)) return true;
  try {
    const u = new URL(url);
    const h = u.hostname;
    if (/(^|\.)otakudesu\.blog$|(^|\.)upld\.zone\.id$|b-cdn\.net$|(^|\.)wp\.com$|(^|\.)ytimg\.com$/.test(h)) return true;
    if (/(^|\.)gstatic\.com$|(^|\.)beebom\.com$/.test(h)) return true;
    if (/\/thumbnail\.jpg$/i.test(u.pathname)) return true;
    if (h === 'image.tmdb.org' && !u.pathname.startsWith('/t/p/original/')) return true;
    return false;
  } catch {
    return true;
  }
}

function normalizeTmdb(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== 'image.tmdb.org') return '';
    const pathname = u.pathname.replace(/^\/t\/p\/[^/]+\//, '/t/p/original/');
    if (!pathname.startsWith('/t/p/original/')) return '';
    if (/\/thumbnail\.jpg$/i.test(pathname)) return '';
    return `https://image.tmdb.org${pathname}`;
  } catch {
    return '';
  }
}

function normalizeTvMaze(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (u.hostname !== 'static.tvmaze.com') return '';
    if (!u.pathname.includes('/original_untouched/')) {
      u.pathname = u.pathname.replace(/\/(?:medium_landscape|medium_portrait|large_landscape|original)\//, '/original_untouched/');
    }
    if (!u.pathname.includes('/original_untouched/')) return '';
    return u.href;
  } catch {
    return '';
  }
}

function upgradeYoutube(url) {
  if (!url) return '';
  const m = url.match(/^(https?:\/\/(?:i\.ytimg\.com|img\.youtube\.com)\/vi\/[^/]+\/)(?:hqdefault|mqdefault|sddefault|default)\.(?:jpg|webp)(?:\?.*)?$/);
  return m ? `${m[1]}maxresdefault.jpg` : '';
}

function seasonHint(id, title) {
  const s = `${id} ${title || ''}`.toLowerCase();
  let m = s.match(/season[ -]*(\d+)/);
  if (m) return Number(m[1]);
  m = s.match(/(\d+)(?:st|nd|rd|th)[ -]*season/);
  if (m) return Number(m[1]);
  if (/-ii\b|2nd season|\bs2\b/.test(s)) return 2;
  if (/-iii\b|3rd season|\bs3\b/.test(s)) return 3;
  if (/-iv\b|4th season|\bs4\b/.test(s)) return 4;
  if (/shimetsu/.test(s)) return 3;
  return null;
}

function findTvEpisodes(id) {
  const direct = (tvmaze[id]?.eps || []).filter((e) => e.img);
  if (direct.length) return direct;
  const s = id.toLowerCase();
  let base = s
    .replace(/-(season|part)[ -]?\d+(-[a-z0-9]+)?$/, '')
    .replace(/-2nd-season$/, '')
    .replace(/-3rd-season$/, '')
    .replace(/-(bd|dub|sub|uncen)$/, '');
  const candidates = [];
  if (base !== s) candidates.push(base);
  for (const k of Object.keys(tvmaze)) {
    if (k === base || k.startsWith(`${base}-`)) candidates.push(k);
    else if (base.length > 12 && base.startsWith(`${k}-`)) candidates.push(k);
  }
  for (const k of candidates) {
    const eps = (tvmaze[k]?.eps || []).filter((e) => e.img);
    if (eps.length) return eps;
  }
  return [];
}

function makeTvResolver(id, title, episodeCount) {
  const raw = findTvEpisodes(id);
  if (!raw.length) return () => '';
  const eps = raw.map((e) => ({ s: e.s, n: e.n, img: normalizeTvMaze(e.img) })).filter((e) => e.img);
  if (!eps.length) return () => '';
  const bySeason = new Map();
  for (const e of eps) {
    if (!bySeason.has(e.s)) bySeason.set(e.s, []);
    bySeason.get(e.s).push(e);
  }
  const seasons = [...bySeason.keys()].sort((a, b) => a - b);
  const hint = seasonHint(id, title);
  const exactSeason = seasons.filter((s) => bySeason.get(s).length === episodeCount);
  const flat = seasons.flatMap((s) => bySeason.get(s));

  return (episodeNumber) => {
    if (hint && bySeason.has(hint)) {
      const found = bySeason.get(hint).find((e) => e.n === episodeNumber);
      if (found) return found.img;
      return '';
    }
    if (seasons.length === 1) {
      const found = bySeason.get(seasons[0]).find((e) => e.n === episodeNumber);
      if (found) return found.img;
      return flat[episodeNumber - 1]?.img || '';
    }
    if (exactSeason.length === 1) {
      const found = bySeason.get(exactSeason[0]).find((e) => e.n === episodeNumber);
      if (found) return found.img;
    }
    // Catalog episode numbers are often absolute/global (e.g. One Piece).
    if (episodeNumber >= 1 && episodeNumber <= flat.length) {
      const cumulative = flat[episodeNumber - 1]?.img;
      if (cumulative) return cumulative;
    }
    return '';
  };
}

function pickThumb(item, ep, tvResolver) {
  const current = String(ep.thumbnail || '').trim();
  if (!isBadThumb(current)) return current;

  // 1) TMDB original from NontonAnime thumbnail index.
  const slugs = [...new Set([...(nnMap[item.id] || []), item.id])];
  for (const slug of slugs) {
    const raw = nnIdx[`${slug}#${ep.number}`];
    const tmdb = normalizeTmdb(raw);
    if (tmdb && !isBadThumb(tmdb)) return tmdb;
  }

  // 2) TVMaze original_untouched (upgraded from medium_landscape).
  const tv = tvResolver(ep.number);
  if (tv) return tv;

  // 3) mp4upload thumbnail map.
  if (m4uThumbs[`${item.id}#${ep.number}`]) return m4uThumbs[`${item.id}#${ep.number}`];

  // 4) Upgrade YouTube hqdefault -> maxresdefault.
  const yt = upgradeYoutube(current);
  if (yt) return yt;

  // 5) High-resolution series banner fallback (never a dead/225px image).
  return item.banner || item.poster || current;
}

function writeWithSameFormat(file, value, originalRaw) {
  const indentMatch = originalRaw.match(/^\{\r?\n( +)"/);
  const indent = indentMatch ? indentMatch[1].length : 1;
  const newline = originalRaw.endsWith('\n') ? '\n' : '';
  const out = JSON.stringify(value, null, indent) + newline;
  if (out !== originalRaw) fs.writeFileSync(file, out);
}

function repairEpisodeThumbs() {
  const stats = { bad: 0, tmdb: 0, tvmaze: 0, youtube: 0, m4u: 0, banner: 0, normalized: 0, changedFiles: 0 };
  const fallbackItems = new Map();
  for (const item of catalog) {
    const file = path.join(EP_DIR, `${item.id}.json`);
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(raw);
    const episodes = Array.isArray(data.episodes) ? data.episodes : [];
    const tvResolver = makeTvResolver(item.id, item.title, episodes.length);
    const original = JSON.stringify(data);
    for (const ep of episodes) {
      const before = String(ep.thumbnail || '').trim();
      const wasBad = isBadThumb(before);
      if (wasBad) {
        stats.bad++;
        const next = pickThumb(item, ep, tvResolver);
        if (next !== before) {
          ep.thumbnail = next;
          if (next === (item.banner || item.poster || before)) {
            stats.banner++;
            fallbackItems.set(item.id, (fallbackItems.get(item.id) || 0) + 1);
          } else if (m4uThumbs[`${item.id}#${ep.number}`] === next) {
            stats.m4u++;
          } else if (/ytimg\.com/.test(next)) {
            stats.youtube++;
          } else if (/tvmaze\.com/.test(next)) {
            stats.tvmaze++;
          } else if (/tmdb\.org/.test(next)) {
            stats.tmdb++;
          }
        }
      } else {
        let normalized = before;
        if (/image\.tmdb\.org/.test(before)) normalized = normalizeTmdb(before) || before;
        else if (/static\.tvmaze\.com/.test(before)) normalized = normalizeTvMaze(before) || before;
        if (normalized !== before) {
          ep.thumbnail = normalized;
          stats.normalized++;
        }
      }
    }
    const after = JSON.stringify(data);
    if (after !== original) {
      stats.changedFiles++;
      if (!DRY) writeWithSameFormat(file, data, raw);
    }
  }
  console.log('Episode thumbnails:', stats);
  if (fallbackItems.size) {
    console.log('Fallback to series banner:', [...fallbackItems.entries()].map(([id, n]) => `${id}(${n})`).join(', '));
  }
  return stats;
}

const { unresolved, noBanner } = await repairCatalog();
if (!DRY) {
  // Preserve the catalog's existing formatting (2 spaces, no trailing newline).
  const rawCatalog = fs.readFileSync(CATALOG_FILE, 'utf8');
  const trailing = rawCatalog.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(CATALOG_FILE, JSON.stringify(catalog, null, 2) + trailing);
}
repairEpisodeThumbs();

console.log(`Done${DRY ? ' (dry-run)' : ''}. unresolved catalog=${unresolved.length}, noBanner=${noBanner.length}`);
