import * as cheerio from 'cheerio';
import fs from 'node:fs/promises';
import path from 'node:path';

const OTAKU_BASE = 'https://otakudesu.blog';
const SAMEHA_BASE = 'https://samehadaku.or.at';

// Bisa diarahkan langsung ke /var/www/sigma-stream lewat --dir=/var/www/sigma-stream
const args = process.argv.slice(2);
const getArg = (name, def) => {
  const found = args.find((a) => a.startsWith(`--${name}=`));
  return found ? found.split('=').slice(1).join('=') : def;
};

const WEB_ROOT = path.resolve(getArg('dir', 'public'));
const CATALOG_PATH = path.join(WEB_ROOT, 'catalog.json');
const EPISODES_DIR = path.join(WEB_ROOT, 'episodes');

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8',
  'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function slugify(text) {
  return (text || '')
    .toLowerCase()
    .replace(/\b(subtitle indonesia|sub indo)\b/gi, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function decodeHtml(str) {
  return (str || '')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .trim();
}

function normalizeQuality(raw) {
  const lower = (raw || '').toLowerCase();
  if (lower.includes('1080')) return '1080p FHD';
  if (lower.includes('720')) return '720p HD';
  return '480p SD';
}

async function fetchText(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { ...HEADERS, ...(options.headers || {}) },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

// --- OTAKUDESU HELPERS ---
async function findOtakuAnimeUrl(title) {
  const q = encodeURIComponent(title.replace(/\([^)]*\)/g, '').trim());
  const html = await fetchText(`${OTAKU_BASE}/?s=${q}&post_type=anime`, {
    headers: { Referer: `${OTAKU_BASE}/` },
  });
  const $ = cheerio.load(html);
  const targetSlug = slugify(title);
  let bestUrl = '';

  $('a[href*="/anime/"]').each((_, el) => {
    const href = ($(el).attr('href') || '').split('?')[0].trim();
    const text = decodeHtml($(el).text());
    if (!/\/anime\/[^/]+\/?$/.test(href)) return;
    if (!bestUrl) bestUrl = href;
    if (slugify(text) === targetSlug || href.includes(targetSlug)) {
      bestUrl = href;
      return false;
    }
  });
  return bestUrl;
}

async function getOtakuEpisodesAndServers(animeUrl, existingEpNumbers) {
  const html = await fetchText(animeUrl, { headers: { Referer: `${OTAKU_BASE}/` } });
  const $ = cheerio.load(html);

  let isCompleted = false;
  $('.infozingle p').each((_, el) => {
    const t = $(el).text();
    if (/status\s*:/i.test(t) && /completed/i.test(t)) isCompleted = true;
  });

  const epLinks = [];
  $('.episodelist ul li a[href*="/episode/"]').each((_, el) => {
    const href = ($(el).attr('href') || '').split('?')[0].trim();
    const epTitle = $(el).text().replace(/\s+/g, ' ').trim();
    const m =
      epTitle.match(/episode\s*(\d+(?:\.\d+)?)/i) ||
      href.match(/-episode-(\d+(?:\.\d+)?)/i);
    const num = m ? Number.parseFloat(m[1]) : 0;
    if (num > 0 && href && !existingEpNumbers.has(num)) {
      epLinks.push({ number: num, title: epTitle, url: href });
    }
  });

  epLinks.sort((a, b) => a.number - b.number);
  const newEpisodes = [];

  for (const ep of epLinks) {
    const epHtml = await fetchText(ep.url, { headers: { Referer: animeUrl } });
    const $$ = cheerio.load(epHtml);
    const servers = [];
    const seen = new Set();

    const addSrv = (name, resLabel, src) => {
      if (!src || !src.startsWith('http') || seen.has(src) || /desustream|desudrive|odstream/i.test(src)) return;
      seen.add(src);
      servers.push({
        serverName: `[Otakudesu] ${name}`,
        quality: normalizeQuality(resLabel),
        url: src,
        embedUrl: src,
      });
    };

    const defIframe = $$('#embed_holder iframe, #pembed iframe').first().attr('src') || '';
    if (defIframe) addSrv('Default 720p', '720p', defIframe);

    const mirrors = [];
    $$('.mirrorstream ul').each((_, ul) => {
      const resMatch = ($(ul).attr('class') || '').match(/m(1080p|720p|480p|360p)/i);
      const resLabel = resMatch ? resMatch[1] : '720p';
      $(ul)
        .find('li a[data-content]')
        .each((__, a) => {
          mirrors.push({
            provider: $(a).text().trim() || 'Mirror',
            resLabel,
            dataContent: $(a).attr('data-content') || '',
          });
        });
    });

    if (mirrors.length > 0) {
      const actions = [...epHtml.matchAll(/action\s*:\s*["']([a-f0-9]{32})["']/gi)].map(
        (m) => m[1]
      );
      const uniqueAct = [...new Set(actions)];
      const nonceAct = uniqueAct[0] || 'aa1208d27f29ca340c92c66d1926f13f';
      const playerAct = uniqueAct[1] || '2a3505c93b0035d3f455df82bf976b84';

      try {
        const nRes = await fetchText(`${OTAKU_BASE}/wp-admin/admin-ajax.php`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: ep.url,
          },
          body: new URLSearchParams({ action: nonceAct }).toString(),
        });
        const nonce = JSON.parse(nRes)?.data || '';
        if (nonce) {
          await Promise.all(
            mirrors.slice(0, 8).map(async (m) => {
              try {
                const payload = JSON.parse(
                  Buffer.from(m.dataContent, 'base64').toString('utf-8')
                );
                const pRes = await fetchText(`${OTAKU_BASE}/wp-admin/admin-ajax.php`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                    'X-Requested-With': 'XMLHttpRequest',
                    Referer: ep.url,
                  },
                  body: new URLSearchParams({
                    ...payload,
                    nonce,
                    action: playerAct,
                  }).toString(),
                });
                const b64 = JSON.parse(pRes)?.data;
                if (b64) {
                  const $$$ = cheerio.load(Buffer.from(b64, 'base64').toString('utf-8'));
                  addSrv(`${m.provider} ${m.resLabel}`, m.resLabel, $$$('iframe').attr('src'));
                }
              } catch {}
            })
          );
        }
      } catch {}
    }

    if (servers.length > 0) {
      newEpisodes.push({
        number: ep.number,
        title: ep.title,
        servers,
      });
    }
    await sleep(200);
  }

  return { isCompleted, newEpisodes };
}

// --- SAMEHADAKU HELPERS ---
async function findSamehaAnimeUrl(title) {
  const q = encodeURIComponent(title.replace(/\([^)]*\)/g, '').trim());
  const html = await fetchText(`${SAMEHA_BASE}/?s=${q}`, {
    headers: { Referer: `${SAMEHA_BASE}/` },
  });
  const $ = cheerio.load(html);
  const targetSlug = slugify(title);
  let bestUrl = '';

  $('a[href*="/anime/"]').each((_, el) => {
    const href = ($(el).attr('href') || '').split('?')[0].trim();
    const text = decodeHtml($(el).attr('title') || $(el).text());
    if (!/\/anime\/[^/]+\/?$/.test(href)) return;
    if (!bestUrl) bestUrl = href;
    if (slugify(text) === targetSlug || href.includes(targetSlug)) {
      bestUrl = href;
      return false;
    }
  });
  return bestUrl;
}

async function getSamehaNewEpisodes(animeUrl, existingEpNumbers) {
  const html = await fetchText(animeUrl, { headers: { Referer: `${SAMEHA_BASE}/` } });
  const $ = cheerio.load(html);

  const epLinks = [];
  $('.lstepsiode ul li a, .episodelist ul li a').each((_, el) => {
    const href = ($(el).attr('href') || '').split('?')[0].trim();
    const epTitle = $(el).text().replace(/\s+/g, ' ').trim();
    const m =
      href.match(/-episode-(\d+(?:\.\d+)?)/i) ||
      epTitle.match(/episode\s*(\d+(?:\.\d+)?)/i);
    const num = m ? Number.parseFloat(m[1]) : 0;
    if (num > 0 && href && !href.includes('/anime/') && !existingEpNumbers.has(num)) {
      epLinks.push({ number: num, title: epTitle, url: href });
    }
  });

  epLinks.sort((a, b) => a.number - b.number);
  const newEpisodes = [];

  for (const ep of epLinks) {
    const epHtml = await fetchText(ep.url, { headers: { Referer: animeUrl } });
    const $$ = cheerio.load(epHtml);
    const src =
      $$('#player_embed iframe, .player-embed iframe, #pembed iframe').first().attr('src') || '';
    if (src && src.startsWith('http')) {
      newEpisodes.push({
        number: ep.number,
        title: ep.title,
        servers: [
          {
            serverName: '[Samehadaku] Server 1 720p',
            quality: '720p HD',
            url: src,
            embedUrl: src,
          },
        ],
      });
    }
    await sleep(200);
  }

  return newEpisodes;
}

async function main() {
  const startTime = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
  console.log(`\n=== [${startTime}] Cek Update Anime On-Going (${WEB_ROOT}) ===`);

  await fs.mkdir(EPISODES_DIR, { recursive: true });
  const rawCatalog = await fs.readFile(CATALOG_PATH, 'utf-8');
  const catalog = JSON.parse(rawCatalog);

  const ongoingList = catalog.filter(
    (item) => (item.status || '').toLowerCase() === 'ongoing'
  );
  console.log(`Total anime On-Going dipantau: ${ongoingList.length}`);

  let updatedAnimeCount = 0;
  let addedEpisodesTotal = 0;

  for (const anime of ongoingList) {
    const epFilePath = path.join(EPISODES_DIR, `${anime.id}.json`);
    let epData = { id: anime.id, title: anime.title, total: 0, episodes: [] };

    try {
      epData = JSON.parse(await fs.readFile(epFilePath, 'utf-8'));
    } catch {}

    const existingNums = new Set(
      (epData.episodes || []).map((e) => Number(e.number))
    );

    const epMap = new Map(
      (epData.episodes || []).map((e) => [Number(e.number), e])
    );

    let gotNew = false;

    // 1. Cek Otakudesu
    try {
      const otakuUrl = await findOtakuAnimeUrl(anime.title);
      if (otakuUrl) {
        const { isCompleted, newEpisodes } = await getOtakuEpisodesAndServers(
          otakuUrl,
          existingNums
        );
        for (const ne of newEpisodes) {
          epMap.set(ne.number, {
            number: ne.number,
            title: ne.title,
            duration: anime.type === 'Movie' ? '1j 45m' : '24m',
            synopsis: `${anime.title} — ${ne.title}`,
            thumbnail: anime.poster || anime.banner || '',
            url: ne.servers[0]?.embedUrl || '',
            embedUrl: ne.servers[0]?.embedUrl || '',
            servers: ne.servers,
          });
          gotNew = true;
          addedEpisodesTotal++;
          console.log(`  [+] ${anime.title} -> Ep ${ne.number} (Otakudesu: ${ne.servers.length} server)`);
        }
        if (isCompleted) {
          anime.status = 'Completed';
          console.log(`  [✓] Status ${anime.title} berubah jadi Completed`);
        }
      }
    } catch {}

    // 2. Cek Samehadaku untuk episode yang belum didapat
    try {
      const currentNums = new Set(epMap.keys());
      const samehaUrl = await findSamehaAnimeUrl(anime.title);
      if (samehaUrl) {
        const samehaNew = await getSamehaNewEpisodes(samehaUrl, currentNums);
        for (const ne of samehaNew) {
          epMap.set(ne.number, {
            number: ne.number,
            title: ne.title,
            duration: anime.type === 'Movie' ? '1j 45m' : '24m',
            synopsis: `${anime.title} — ${ne.title}`,
            thumbnail: anime.poster || anime.banner || '',
            url: ne.servers[0]?.embedUrl || '',
            embedUrl: ne.servers[0]?.embedUrl || '',
            servers: ne.servers,
          });
          gotNew = true;
          addedEpisodesTotal++;
          console.log(`  [+] ${anime.title} -> Ep ${ne.number} (Samehadaku)`);
        }
      }
    } catch {}

    if (gotNew) {
      const sortedEps = Array.from(epMap.values()).sort(
        (a, b) => Number(a.number) - Number(b.number)
      );
      epData.episodes = sortedEps;
      epData.total = sortedEps.length;
      anime.totalEpisodes = sortedEps.length;

      await fs.writeFile(epFilePath, JSON.stringify(epData, null, 2));
      updatedAnimeCount++;
    }

    await sleep(150);
  }

  if (updatedAnimeCount > 0) {
    await fs.writeFile(CATALOG_PATH, JSON.stringify(catalog, null, 2));
  }

  console.log(
    `Selesai! ${updatedAnimeCount} anime diperbarui (+${addedEpisodesTotal} episode baru).\n`
  );
}

main();