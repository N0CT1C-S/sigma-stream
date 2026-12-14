import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';

const CATALOG_PATH = path.resolve('public/catalog.json');
const EPISODES_DIR = path.resolve('public/episodes');
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

const BLOCKED_EMBED = /desustream|desudrive|odstream|safelinku|ouo\.io|bit\.ly|tinyurl/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function normalizeTitle(str) {
  return (str || '')
    .toLowerCase()
    .replace(/subtitle indonesia|sub indo|\(tv\)|\[.*?\]|\(.*?\)/gi, '')
    .replace(/\b2nd season\b|\bseason 2\b|\bs2\b|\bii\b/g, 's2')
    .replace(/\b3rd season\b|\bseason 3\b|\bs3\b|\biii\b/g, 's3')
    .replace(/\b4th season\b|\bseason 4\b|\bs4\b|\biv\b/g, 's4')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function titleSimilarity(a, b) {
  const wordsA = new Set(normalizeTitle(a).split(' ').filter((w) => w.length > 1));
  const wordsB = new Set(normalizeTitle(b).split(' ').filter((w) => w.length > 1));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  let overlap = 0;
  for (const w of wordsA) if (wordsB.has(w)) overlap++;
  return overlap / Math.max(wordsA.size, wordsB.size);
}

function cleanQuery(title) {
  return title
    .replace(/Subtitle Indonesia|Sub Indo/gi, '')
    .replace(/[:–—].*$/, '')
    .replace(/\b(\d+(st|nd|rd|th)\s*Season|Season\s*\d+|Part\s*\d+|S\d+)\b/gi, '')
    .replace(/[^\w\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchHtml(url, referer = '') {
  const res = await fetch(url, {
    headers: referer ? { ...HEADERS, Referer: referer } : HEADERS,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

function toEmbedUrl(raw) {
  const u = (raw || '').trim();
  if (!u || !u.startsWith('http') || BLOCKED_EMBED.test(u)) return '';
  const gd = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([a-zA-Z0-9_-]+)/);
  if (gd) return `https://drive.google.com/file/d/${gd[1]}/preview`;
  if (/mega\.nz\/file\//i.test(u)) return u.replace('/file/', '/embed/');
  return u;
}

// 1. NontonAnimeID (nontonanime.id)
async function searchAndScrapeNontonAnime(title) {
  const q = cleanQuery(title);
  const sHtml = await fetchHtml(`https://nontonanime.id/?s=${encodeURIComponent(q)}`, 'https://nontonanime.id/');
  const $ = cheerio.load(sHtml);
  let bestUrl = '';
  let bestScore = 0;

  $('a[href*="/anime/"]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const candTitle = $(el).attr('title') || $(el).text().trim();
    if (!href || !candTitle) return;
    const score = titleSimilarity(title, candTitle);
    if (score > bestScore && score >= 0.55) {
      bestScore = score;
      bestUrl = href;
    }
  });
  if (!bestUrl) return new Map();

  const dHtml = await fetchHtml(bestUrl, 'https://nontonanime.id/');
  const $$ = cheerio.load(dHtml);
  const epUrls = [];
  $$('a[href]').each((_, el) => {
    const href = $$(el).attr('href') || '';
    const txt = $$(el).text().trim();
    if (/episode-\d+/i.test(href) && !epUrls.some((x) => x.url === href)) {
      const m = href.match(/episode-(\d+)/i) || txt.match(/(\d+)/);
      if (m) epUrls.push({ num: Number(m[1]), url: href });
    }
  });

  const result = new Map();
  for (const ep of epUrls) {
    try {
      const eHtml = await fetchHtml(ep.url, bestUrl);
      const $$$ = cheerio.load(eHtml);
      const servers = [];
      $$$('iframe[src], [data-src]').each((i, el) => {
        const src = toEmbedUrl($$$(el).attr('src') || $$$(el).attr('data-src'));
        if (src && !servers.some((s) => s.embedUrl === src)) {
          servers.push({ serverName: `[NontonAnimeID] Server ${i + 1} 720p`, quality: '720p HD', url: src, embedUrl: src });
        }
      });
      if (servers.length > 0) result.set(ep.num, servers);
      await sleep(80);
    } catch {}
  }
  return result;
}

// 2. Kuronime (kuronime.sbs)
async function searchAndScrapeKuronime(title) {
  const q = cleanQuery(title);
  const sHtml = await fetchHtml(`https://kuronime.sbs/?s=${encodeURIComponent(q)}`, 'https://kuronime.sbs/');
  const $ = cheerio.load(sHtml);
  let bestUrl = '';
  let bestScore = 0;

  $('article a[href], .bsx a[href]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const candTitle = $(el).attr('title') || $(el).text().trim();
    if (!href.includes('kuronime.sbs/anime/') || !candTitle) return;
    const score = titleSimilarity(title, candTitle);
    if (score > bestScore && score >= 0.55) {
      bestScore = score;
      bestUrl = href;
    }
  });
  if (!bestUrl) return new Map();

  const dHtml = await fetchHtml(bestUrl, 'https://kuronime.sbs/');
  const $$ = cheerio.load(dHtml);
  const epUrls = [];
  $$('.eplister a[href], a[href*="episode"]').each((_, el) => {
    const href = $$(el).attr('href') || '';
    const m = href.match(/episode-(\d+)/i);
    if (m && !epUrls.some((x) => x.url === href)) {
      epUrls.push({ num: Number(m[1]), url: href });
    }
  });

  const result = new Map();
  for (const ep of epUrls) {
    try {
      const eHtml = await fetchHtml(ep.url, bestUrl);
      const $$$ = cheerio.load(eHtml);
      const servers = [];
      $$$('#embed_holder iframe[src], .player-embed iframe[src], select.mirror option[value]').each((i, el) => {
        let raw = $$$(el).attr('src') || '';
        const val = $$$(el).attr('value') || '';
        if (!raw && val) {
          try {
            const decoded = Buffer.from(val, 'base64').toString('utf8');
            raw = cheerio.load(decoded)('iframe').attr('src') || '';
          } catch {}
        }
        const src = toEmbedUrl(raw);
        if (src && !servers.some((s) => s.embedUrl === src)) {
          servers.push({ serverName: `[Kuronime] Mirror ${i + 1} 720p`, quality: '720p HD', url: src, embedUrl: src });
        }
      });
      if (servers.length > 0) result.set(ep.num, servers);
      await sleep(80);
    } catch {}
  }
  return result;
}

// 3. Samehadaku (samehadaku.or.at)
async function searchAndScrapeSameha(title) {
  const q = cleanQuery(title);
  const sHtml = await fetchHtml(`https://samehadaku.or.at/?s=${encodeURIComponent(q)}`, 'https://samehadaku.or.at/');
  const $ = cheerio.load(sHtml);
  let bestUrl = '';
  let bestScore = 0;

  $('a[href*="/anime/"]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const candTitle = $(el).attr('title') || $(el).text().trim();
    if (!/\/anime\/[^/?#]+\/?$/.test(href) || !candTitle) return;
    const score = titleSimilarity(title, candTitle);
    if (score > bestScore && score >= 0.55) {
      bestScore = score;
      bestUrl = href;
    }
  });
  if (!bestUrl) return new Map();

  const dHtml = await fetchHtml(bestUrl, 'https://samehadaku.or.at/');
  const $$ = cheerio.load(dHtml);
  const epUrls = [];
  $$('.lstepsiode ul li a[href], .epsleft a[href]').each((_, el) => {
    const href = $$(el).attr('href') || '';
    const m = href.match(/-episode-(\d+)/i);
    if (m && !epUrls.some((x) => x.url === href)) {
      epUrls.push({ num: Number(m[1]), url: href });
    }
  });

  const result = new Map();
  for (const ep of epUrls) {
    try {
      const eHtml = await fetchHtml(ep.url, bestUrl);
      const $$$ = cheerio.load(eHtml);
      const servers = [];
      const iframeSrc = toEmbedUrl($$$('#player_embed iframe, .player-embed iframe').first().attr('src'));
      if (iframeSrc) {
        servers.push({ serverName: '[Samehadaku] Server 1 720p', quality: '720p HD', url: iframeSrc, embedUrl: iframeSrc });
      }
      $$$('.download-eps a[href]').each((_, a) => {
        const href = toEmbedUrl($$$(a).attr('href'));
        const host = $$$(a).text().trim() || 'Mirror';
        if (href && /drive\.google|mega\.nz|pixeldrain|acefile|mp4upload/i.test(href) && !servers.some((s) => s.embedUrl === href)) {
          servers.unshift({ serverName: `[Samehadaku] ${host} 720p`, quality: '720p HD', url: href, embedUrl: href });
        }
      });
      if (servers.length > 0) result.set(ep.num, servers);
      await sleep(80);
    } catch {}
  }
  return result;
}

async function main() {
  const catalog = JSON.parse(await fs.readFile(CATALOG_PATH, 'utf8'));
  let fixedTitles = 0;
  let fixedEpisodes = 0;

  for (const item of catalog) {
    const fp = path.join(EPISODES_DIR, `${item.id}.json`);
    let epData;
    try {
      epData = JSON.parse(await fs.readFile(fp, 'utf8'));
    } catch {
      continue;
    }

    const emptyEps = (epData.episodes || []).filter(
      (e) => !Array.isArray(e.servers) || e.servers.filter((s) => s.embedUrl).length === 0
    );
    if (emptyEps.length === 0) continue;

    console.log(`\n[REPAIR] ${item.title} (${emptyEps.length}/${epData.episodes.length} ep kosong)...`);
    const neededNums = new Set(emptyEps.map((e) => Number(e.number)));
    const foundMap = new Map();

    for (const [sourceName, fn] of [
      ['NontonAnimeID', searchAndScrapeNontonAnime],
      ['Kuronime', searchAndScrapeKuronime],
      ['Samehadaku', searchAndScrapeSameha],
    ]) {
      if (foundMap.size >= neededNums.size) break;
      try {
        const resMap = await fn(item.title);
        for (const [num, srvs] of resMap.entries()) {
          if (neededNums.has(num) && !foundMap.has(num)) {
            foundMap.set(num, srvs);
          }
        }
        if (resMap.size > 0) console.log(`  -> ${sourceName}: ditemukan ${resMap.size} episode`);
      } catch (err) {
        console.log(`  -> ${sourceName}: gagal (${err.message})`);
      }
    }

    if (foundMap.size > 0) {
      let addedCount = 0;
      epData.episodes = epData.episodes.map((ep) => {
        const srvs = foundMap.get(Number(ep.number));
        if (srvs && srvs.length > 0 && (!ep.servers || ep.servers.length === 0)) {
          addedCount++;
          return { ...ep, url: srvs[0].embedUrl, embedUrl: srvs[0].embedUrl, servers: srvs };
        }
        return ep;
      });
      await fs.writeFile(fp, JSON.stringify(epData, null, 2));
      fixedTitles++;
      fixedEpisodes += addedCount;
      console.log(`  => TERISI ${addedCount} episode baru!`);
    } else {
      console.log(`  => Belum tersedia mirror aktif di ke-3 sumber tambahan.`);
    }
  }

  console.log(`\n=== SELESAI! ${fixedEpisodes} episode dari ${fixedTitles} judul berhasil dipulihkan! ===`);
}

main();
