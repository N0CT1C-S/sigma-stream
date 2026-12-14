import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';

const CATALOG_PATH = path.resolve('public/catalog.json');
const OUT_DIR = path.resolve('public/episodes-otakudesu');
const CANDIDATE_ORIGINS = [
  'https://otakudesu.or.at',
  'https://otakudesu.best',
  'https://otakudesu.cl',
  'https://otakudesu.digital',
];

let BASE_ORIGIN = CANDIDATE_ORIGINS[0];

const getHeaders = (referer = `${BASE_ORIGIN}/`) => ({
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
  Referer: referer,
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
  return fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function detectActiveOrigin() {
  for (const origin of CANDIDATE_ORIGINS) {
    try {
      const res = await fetchWithTimeout(origin, { headers: getHeaders(`${origin}/`) }, 7000);
      if (res.ok) {
        BASE_ORIGIN = origin;
        console.log(`Domain Otakudesu aktif terdeteksi: ${BASE_ORIGIN}`);
        return true;
      }
    } catch {}
  }
  return false;
}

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

function similarity(a, b) {
  const wa = new Set(normalizeTitle(a).split(' ').filter((w) => w.length > 1));
  const wb = new Set(normalizeTitle(b).split(' ').filter((w) => w.length > 1));
  if (!wa.size || !wb.size) return 0;
  let hit = 0;
  for (const w of wa) if (wb.has(w)) hit++;
  return hit / Math.max(wa.size, wb.size);
}

function mapQuality(label) {
  const lower = (label || '').toLowerCase();
  if (lower.includes('1080')) return '1080p FHD';
  if (lower.includes('720')) return '720p HD';
  return '480p SD';
}

function toMegaEmbedUrl(rawUrl) {
  if (!rawUrl) return null;
  const modern = rawUrl.match(/https?:\/\/mega\.nz\/(?:file|embed)\/([a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+)/i);
  if (modern?.[1]) return `https://mega.nz/embed/${modern[1]}`;
  const legacy = rawUrl.match(/https?:\/\/mega\.nz\/#!([a-zA-Z0-9_-]+)!([a-zA-Z0-9_-]+)/i);
  if (legacy?.[1] && legacy?.[2]) return `https://mega.nz/embed/${legacy[1]}#${legacy[2]}`;
  return null;
}

function isBlockedHost(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return host.includes('desustream') || host.includes('odstream') || host.includes('safelinku');
  } catch {
    return true;
  }
}

async function resolveMegaLink(href, refererUrl) {
  try {
    const direct = toMegaEmbedUrl(href);
    if (direct) return direct;
    const uObj = new URL(href);
    for (const val of uObj.searchParams.values()) {
      const p1 = toMegaEmbedUrl(val);
      if (p1) return p1;
      try {
        const p2 = toMegaEmbedUrl(Buffer.from(val, 'base64').toString('utf8'));
        if (p2) return p2;
      } catch {}
    }
    const res = await fetchWithTimeout(href, { headers: getHeaders(refererUrl), redirect: 'follow' }, 9000);
    const redir = toMegaEmbedUrl(res.url);
    if (redir) return redir;
    if (!res.ok) return null;
    const html = await res.text();
    const m =
      html.match(/https?:\/\/mega\.nz\/(?:file|embed)\/[a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+/i) ||
      html.match(/https?:\/\/mega\.nz\/#![a-zA-Z0-9_-]+![a-zA-Z0-9_-]+/i);
    return m?.[0] ? toMegaEmbedUrl(m[0]) : null;
  } catch {
    return null;
  }
}

function extractMirrorActions(html) {
  const allActions = [...html.matchAll(/action\s*:\s*["']([a-f0-9]{16,})["']/gi)].map((m) => m[1]);
  const unique = [...new Set(allActions)];
  if (unique.length >= 2) return { nonceAction: unique[0], embedAction: unique[1] };
  return null;
}

async function scrapeOtakudesuEpisode(epNumber, epUrl, animeTitle) {
  try {
    const res = await fetchWithTimeout(epUrl, { headers: getHeaders() });
    if (!res.ok) return null;
    const html = await res.text();
    const $ = cheerio.load(html);
    const servers = [];
    const seenUrls = new Set();

    const mainIframe = $('.responsive-embed-stream iframe, .player-embed iframe, #pembed iframe').first().attr('src');
    if (mainIframe && mainIframe.startsWith('http') && !isBlockedHost(mainIframe)) {
      seenUrls.add(mainIframe);
      servers.push({
        serverName: 'Otakudesu Stream 720p',
        quality: '720p HD',
        url: mainIframe,
        embedUrl: mainIframe,
      });
    }

    const actions = extractMirrorActions(html);
    let nonce = null;
    if (actions) {
      try {
        const nRes = await fetchWithTimeout(`${BASE_ORIGIN}/wp-admin/admin-ajax.php`, {
          method: 'POST',
          headers: { ...getHeaders(epUrl), 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
          body: new URLSearchParams({ action: actions.nonceAction }).toString(),
        }, 8000);
        const nJson = await nRes.json();
        nonce = nJson?.data || null;
      } catch {}
    }

    if (actions && nonce) {
      const mirrorEls = $('.mirrorstream ul li a[data-content]').toArray();
      for (const el of mirrorEls) {
        const $el = $(el);
        const qLabel = $el.closest('ul').attr('class') || $el.text() || '720p';
        const quality = mapQuality(qLabel);
        const mirrorName = $el.text().trim() || 'Mirror';
        if (/desu|odstream/i.test(mirrorName)) continue;

        try {
          const rawPayload = Buffer.from($el.attr('data-content'), 'base64').toString('utf8');
          const payload = JSON.parse(rawPayload);
          const eRes = await fetchWithTimeout(`${BASE_ORIGIN}/wp-admin/admin-ajax.php`, {
            method: 'POST',
            headers: { ...getHeaders(epUrl), 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body: new URLSearchParams({ ...payload, nonce, action: actions.embedAction }).toString(),
          }, 8000);
          const eJson = await eRes.json();
          const decodedHtml = eJson?.data ? Buffer.from(eJson.data, 'base64').toString('utf8') : '';
          const srcMatch = decodedHtml.match(/src=["']([^"']+)["']/i);
          const embedUrl = srcMatch?.[1];
          if (embedUrl && embedUrl.startsWith('http') && !isBlockedHost(embedUrl) && !seenUrls.has(embedUrl)) {
            seenUrls.add(embedUrl);
            servers.push({
              serverName: `Otakudesu ${mirrorName} (${quality.split(' ')[0]})`,
              quality,
              url: embedUrl,
              embedUrl,
            });
          }
        } catch {}
        await sleep(120);
      }
    }

    const downloadRows = $('.download ul li').toArray();
    for (const row of downloadRows) {
      const $row = $(row);
      const quality = mapQuality($row.find('strong').text());
      const megaAnchor = $row.find('a').toArray().find((a) => /mega/i.test($(a).text()));
      if (!megaAnchor) continue;
      const href = $(megaAnchor).attr('href');
      if (!href) continue;
      const megaUrl = await resolveMegaLink(href, epUrl);
      if (megaUrl && !seenUrls.has(megaUrl)) {
        seenUrls.add(megaUrl);
        servers.push({
          serverName: `Mega.nz (${quality.split(' ')[0]})`,
          quality,
          url: megaUrl,
          embedUrl: megaUrl,
        });
      }
    }

    if (servers.length === 0) return null;

    return {
      number: epNumber,
      title: `${animeTitle} Episode ${epNumber} Subtitle Indonesia`,
      duration: '24m',
      synopsis: `${animeTitle} Episode ${epNumber} Sub Indo`,
      thumbnail: '',
      url: servers[0].url,
      embedUrl: servers[0].embedUrl,
      servers,
    };
  } catch {
    return null;
  }
}

async function searchOtakudesu(query) {
  try {
    const searchUrl = `${BASE_ORIGIN}/?s=${encodeURIComponent(query)}&post_type=anime`;
    const res = await fetchWithTimeout(searchUrl, { headers: getHeaders() });
    if (!res.ok) return null;
    const html = await res.text();
    const $ = cheerio.load(html);

    let best = null;
    let bestScore = 0;

    $('.chivsrc li h2 a, .page ul li h2 a').each((_, el) => {
      const title = $(el).text().trim();
      const href = $(el).attr('href');
      if (!href || !href.includes('/anime/')) return;
      const score = similarity(query, title);
      if (score > bestScore) {
        bestScore = score;
        best = { title, href, score };
      }
    });

    return bestScore >= 0.65 ? best : null;
  } catch {
    return null;
  }
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const ok = await detectActiveOrigin();
  if (!ok) {
    console.error('Semua domain Otakudesu tidak terjangkau dari jaringan terminal saat ini.');
    process.exit(1);
  }

  const catalog = JSON.parse(await fs.readFile(CATALOG_PATH, 'utf8'));
  console.log(`Memulai scraping cadangan Otakudesu untuk ${catalog.length} judul...`);

  let totalMatched = 0;
  for (const item of catalog) {
    const outFile = path.join(OUT_DIR, `${item.id}.json`);
    try {
      await fs.access(outFile);
      continue;
    } catch {}

    const found = await searchOtakudesu(item.title);
    if (!found) {
      await sleep(200);
      continue;
    }

    console.log(`\n[MATCH] ${item.title} -> ${found.title} (${Math.round(found.score * 100)}%)`);
    try {
      const sRes = await fetchWithTimeout(found.href, { headers: getHeaders() });
      const sHtml = await sRes.text();
      const $s = cheerio.load(sHtml);
      const epMap = new Map();

      $s('.episodelist ul li a').each((_, el) => {
        const href = $s(el).attr('href');
        const txt = $s(el).text().trim();
        if (!href || /batch/i.test(txt) || /batch/i.test(href)) return;
        const m = txt.match(/Episode\s*(\d+)/i) || href.match(/episode-(\d+)/i);
        if (m && !epMap.has(Number(m[1]))) epMap.set(Number(m[1]), href);
      });

      const epList = Array.from(epMap.entries()).sort((a, b) => a[0] - b[0]);
      if (epList.length === 0) continue;

      const episodes = [];
      for (const [num, url] of epList) {
        const epData = await scrapeOtakudesuEpisode(num, url, item.title);
        if (epData) {
          episodes.push(epData);
          process.stdout.write(`  Ep ${num} (${epData.servers.length} srv) `);
        }
        await sleep(250);
      }
      console.log('');

      if (episodes.length > 0) {
        await fs.writeFile(
          outFile,
          JSON.stringify({ id: item.id, title: item.title, total: episodes.length, episodes }, null, 2)
        );
        totalMatched++;
      }
    } catch (err) {
      console.log(`  [ERR] ${item.title}: ${err.message}`);
    }
    await sleep(300);
  }

  console.log(`\nSelesai! Total anime dengan server Otakudesu + Mega.nz: ${totalMatched}`);
}

main();
