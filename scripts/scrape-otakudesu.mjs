import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';

const INPUT_URL =
  process.argv[2] || 'https://otakudesu.blog/anime/blk-clver-s2-sub-indo/';
const OUTPUT_JSON_PATH = path.resolve(
  process.argv[3] || 'public/black-clover.json'
);

const BASE_ORIGIN = new URL(INPUT_URL).origin;

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
  Referer: `${BASE_ORIGIN}/`,
};

function mapQuality(label) {
  const lower = label.toLowerCase();
  if (lower.includes('1080')) return '1080p FHD';
  if (lower.includes('720')) return '720p HD';
  return '480p SD';
}

function qualityRank(label) {
  const lower = label.toLowerCase();
  if (lower.includes('1080')) return 4;
  if (lower.includes('720')) return 3;
  if (lower.includes('480')) return 2;
  if (lower.includes('360')) return 1;
  return 0;
}

function toMegaEmbedUrl(rawUrl) {
  if (!rawUrl) return null;
  // Format modern: https://mega.nz/file/ID#KEY atau https://mega.nz/embed/ID#KEY
  const modern = rawUrl.match(
    /https?:\/\/mega\.nz\/(?:file|embed)\/([a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+)/i
  );
  if (modern?.[1]) return `https://mega.nz/embed/${modern[1]}`;

  // Format lama: https://mega.nz/#!ID!KEY
  const legacy = rawUrl.match(
    /https?:\/\/mega\.nz\/#!([a-zA-Z0-9_-]+)!([a-zA-Z0-9_-]+)/i
  );
  if (legacy?.[1] && legacy?.[2]) {
    return `https://mega.nz/embed/${legacy[1]}#${legacy[2]}`;
  }
  return null;
}

function isBlockedEmbedHost(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return host.includes('desustream') || host.includes('odstream');
  } catch {
    return true;
  }
}

// Ikuti redirect / safelink dari tombol Mega di tabel download (.download)
async function resolveMegaDownloadLink(href, refererUrl) {
  try {
    const directEmbed = toMegaEmbedUrl(href);
    if (directEmbed) return directEmbed;

    // Cek jika link mega ter-encode di query parameter (misal ?url=... atau ?r=...)
    const uObj = new URL(href);
    for (const val of uObj.searchParams.values()) {
      const fromParam = toMegaEmbedUrl(val);
      if (fromParam) return fromParam;
      try {
        const decoded = Buffer.from(val, "base64").toString("utf8");
        const fromB64 = toMegaEmbedUrl(decoded);
        if (fromB64) return fromB64;
      } catch {}
    }

    const res = await fetch(href, {
      headers: { ...HEADERS, Referer: refererUrl },
      redirect: "follow",
    });

    const redirectedEmbed = toMegaEmbedUrl(res.url);
    if (redirectedEmbed) return redirectedEmbed;

    if (!res.ok) return null;
    const html = await res.text();

    const htmlMatch =
      html.match(/https?:\/\/mega\.nz\/(?:file|embed)\/[a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+/i) ||
      html.match(/https?:\/\/mega\.nz\/#![a-zA-Z0-9_-]+![a-zA-Z0-9_-]+/i);

    return htmlMatch?.[0] ? toMegaEmbedUrl(htmlMatch[0]) : null;
  } catch {
    return null;
  }
}

function extractMirrorActions(html) {
  const nonceMatch = html.match(
    /data\s*:\s*\{\s*action\s*:\s*["']([a-zA-Z0-9_-]+)["']\s*\}/
  );
  const embedMatch = html.match(
    /nonce\s*:\s*[a-zA-Z0-9_$]+\s*,\s*action\s*:\s*["']([a-zA-Z0-9_-]+)["']/
  );

  if (nonceMatch?.[1] && embedMatch?.[1]) {
    return { nonceAction: nonceMatch[1], embedAction: embedMatch[1] };
  }

  const allActions = [
    ...html.matchAll(/action\s*:\s*["']([a-f0-9]{16,})["']/gi),
  ].map((m) => m[1]);
  const unique = [...new Set(allActions)];
  if (unique.length >= 2) {
    return { nonceAction: unique[0], embedAction: unique[1] };
  }
  return null;
}

async function fetchOtakudesuMirror(episodeUrl, actions, nonce, $el, qualityLabel) {
  const dataContent = $el.attr('data-content')?.trim();
  if (!dataContent || !actions) return null;

  let payloadObj;
  try {
    payloadObj = JSON.parse(
      Buffer.from(dataContent, 'base64').toString('utf-8')
    );
  } catch {
    return null;
  }

  const ajaxUrl = `${new URL(episodeUrl).origin}/wp-admin/admin-ajax.php`;
  const formBody = new URLSearchParams({
    ...payloadObj,
    nonce,
    action: actions.embedAction,
  });

  const embedRes = await fetch(ajaxUrl, {
    method: 'POST',
    headers: {
      ...HEADERS,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: episodeUrl,
    },
    body: formBody.toString(),
  });
  if (!embedRes.ok) return null;

  const embedJson = await embedRes.json().catch(() => null);
  const decodedHtml = embedJson?.data
    ? Buffer.from(embedJson.data, 'base64').toString('utf-8')
    : '';

  const $iframe = cheerio.load(decodedHtml);
  const rawSrc = $iframe('iframe').attr('src')?.trim();
  if (!rawSrc) return null;

  const normalizedSrc = rawSrc.startsWith('//') ? `https:${rawSrc}` : rawSrc;
  if (isBlockedEmbedHost(normalizedSrc)) return null;

  const finalSrc = toMegaEmbedUrl(normalizedSrc) || normalizedSrc;
  const serverText = $el.text().replace(/\s+/g, ' ').trim() || 'Mirror';
  const labelCap = serverText.charAt(0).toUpperCase() + serverText.slice(1);

  return {
    serverName: `${labelCap} ${qualityLabel}`,
    quality: mapQuality(qualityLabel),
    qRank: qualityRank(qualityLabel),
    score: finalSrc.includes('mega.nz') ? 40 : 120,
    url: finalSrc,
    embedUrl: finalSrc,
  };
}

async function scrapeEpisode(epNumber, episodeUrl, animeTitle) {
  const res = await fetch(episodeUrl, { headers: HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} saat membuka ${episodeUrl}`);
  const html = await res.text();
  const $ = cheerio.load(html);

  const rawTitle =
    $('h1.posttl').text().trim() ||
    $('h1.entry-title').text().trim() ||
    `${animeTitle} Episode ${epNumber}`;
  const escapedTitle = animeTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cleanTitle = rawTitle
    .replace(new RegExp(`^${escapedTitle}\\s*`, 'i'), '')
    .replace(/\s*Subtitle Indonesia.*$/i, '')
    .trim();

  const scrapedServers = [];

  // 1. Ambil link Mega dari tabel Link Download (.download ul li) untuk Mp4 1080p / 720p / 480p
  const downloadItems = $('.download ul li').toArray();
  for (const li of downloadItems) {
    const $li = $(li);
    const resLabel = $li.find('strong').first().text().trim();
    if (!resLabel || /mkv/i.test(resLabel)) continue; // Utamakan MP4 agar native di browser

    const qMatch = resLabel.match(/(\d+p)/i);
    const qualityLabel = qMatch ? qMatch[1] : '720p';

    const megaAnchor = $li
      .find('a')
      .toArray()
      .find((a) => /mega/i.test($(a).text()));

    if (megaAnchor) {
      const href = $(megaAnchor).attr('href')?.trim();
      if (href) {
        const megaEmbed = await resolveMegaDownloadLink(href, episodeUrl);
        if (megaEmbed && !scrapedServers.some((s) => s.embedUrl === megaEmbed)) {
          scrapedServers.push({
            serverName: `Mega ${qualityLabel}`,
            quality: mapQuality(qualityLabel),
            qRank: qualityRank(qualityLabel),
            score: 40,
            url: megaEmbed,
            embedUrl: megaEmbed,
          });
        }
      }
    }
  }

  // 2. Ambil cadangan dari tab streaming (.mirrorstream ul) yang tidak terblokir iframe
  const actions = extractMirrorActions(html);
  let nonce = '';
  if (actions) {
    const ajaxUrl = `${new URL(episodeUrl).origin}/wp-admin/admin-ajax.php`;
    const nonceRes = await fetch(ajaxUrl, {
      method: 'POST',
      headers: {
        ...HEADERS,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: episodeUrl,
      },
      body: new URLSearchParams({ action: actions.nonceAction }).toString(),
    });
    if (nonceRes.ok) {
      const nonceJson = await nonceRes.json().catch(() => null);
      nonce = nonceJson?.data || '';
    }
  }

  const mirrorGroups = $('.mirrorstream ul').toArray();
  for (const ul of mirrorGroups) {
    const $ul = $(ul);
    const className = $ul.attr('class') || '';
    const qMatch = className.match(/m(\d+p)/i);
    const qualityLabel = qMatch ? qMatch[1] : '720p';

    const links = $ul.find('li a[data-content]').toArray();
    for (const a of links) {
      const item = await fetchOtakudesuMirror(
        episodeUrl,
        actions,
        nonce,
        $(a),
        qualityLabel
      );
      if (item && !scrapedServers.some((s) => s.embedUrl === item.embedUrl)) {
        scrapedServers.push(item);
      }
    }
  }

  // Urutkan dari resolusi tertinggi (1080p > 720p > 480p > 360p) lalu skor host
  scrapedServers.sort((a, b) => b.qRank - a.qRank || b.score - a.score);

  const servers = scrapedServers.map(({ serverName, quality, url, embedUrl }) => ({
    serverName,
    quality,
    url,
    embedUrl,
  }));

  const real1080 = scrapedServers.find((s) => s.qRank === 4);
  const real720 = scrapedServers.find((s) => s.qRank === 3) || real1080;
  const real480 =
    scrapedServers.find((s) => s.qRank === 2) ||
    scrapedServers.find((s) => s.qRank === 1) ||
    real720;

  return {
    number: epNumber,
    title: cleanTitle || `Episode ${epNumber}`,
    url: (real1080 || real720 || real480)?.embedUrl || '',
    embedUrl: (real1080 || real720 || real480)?.embedUrl || '',
    url720p: (real720 || real480)?.embedUrl || '',
    url480p: (real480 || real720)?.embedUrl || '',
    servers,
  };
}

async function resolveSeriesData(entryUrl) {
  const cleanEntry = entryUrl.split('?')[0];
  const res = await fetch(cleanEntry, { headers: HEADERS });
  if (!res.ok) throw new Error(`Gagal membuka ${cleanEntry}: HTTP ${res.status}`);
  const html = await res.text();
  const $ = cheerio.load(html);

  let seriesHtml = html;

  if (!cleanEntry.includes('/anime/')) {
    const seriesHref =
      $('.flir a[href*="/anime/"]').attr('href') ||
      $('a[href*="/anime/"]').first().attr('href');

    if (seriesHref) {
      console.log(`Halaman seri ditemukan: ${seriesHref}`);
      const seriesRes = await fetch(seriesHref, { headers: HEADERS });
      if (seriesRes.ok) seriesHtml = await seriesRes.text();
    }
  }

  const $series = cheerio.load(seriesHtml);
  const rawSeriesTitle =
    $series('.jdlrx h1').text().trim() ||
    $series('h1.entry-title').text().trim() ||
    'Black Clover';
  const animeTitle = rawSeriesTitle
    .replace(/\s*Subtitle Indonesia.*$/i, '')
    .trim();

  const episodeLinks = [];
  $series('.episodelist ul li a, a[href*="/episode/"]').each((_, el) => {
    const href = $series(el).attr('href')?.trim();
    const text = $series(el).text().trim();
    if (!href || /batch/i.test(text) || /batch/i.test(href)) return;

    const epMatch =
      text.match(/Episode\s*(\d+)/i) || href.match(/episode-(\d+)/i);
    if (epMatch) {
      episodeLinks.push({
        number: Number(epMatch[1]),
        url: href,
      });
    }
  });

  if (episodeLinks.length === 0) {
    if (!cleanEntry.includes('/anime/')) {
      const singleMatch = cleanEntry.match(/episode-(\d+)/i);
      return {
        animeTitle,
        episodes: [
          { number: singleMatch ? Number(singleMatch[1]) : 1, url: cleanEntry },
        ],
      };
    }
    throw new Error(`0 episode ditemukan di ${cleanEntry}`);
  }

  const uniqueMap = new Map();
  for (const item of episodeLinks) {
    if (!uniqueMap.has(item.number)) uniqueMap.set(item.number, item.url);
  }

  const episodes = Array.from(uniqueMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([number, url]) => ({ number, url }));

  return { animeTitle, episodes };
}

async function main() {
  console.log(`Memproses Otakudesu: ${INPUT_URL} ...`);
  const { animeTitle, episodes: sortedEpisodes } =
    await resolveSeriesData(INPUT_URL);
  console.log(`Judul: ${animeTitle} | Ditemukan ${sortedEpisodes.length} episode.`);

  const results = [];
  for (const ep of sortedEpisodes) {
    try {
      const data = await scrapeEpisode(ep.number, ep.url, animeTitle);
      results.push(data);
      console.log(
        `[OK] Ep ${ep.number}: ${data.servers.map((s) => s.serverName).join(' | ') || 'kosong'}`
      );
      await new Promise((r) => setTimeout(r, 400));
    } catch (err) {
      console.error(`[ERR] Ep ${ep.number}:`, err.message);
    }
  }

  const output = {
    title: animeTitle,
    total: results.length,
    episodes: results,
  };

  await fs.mkdir(path.dirname(OUTPUT_JSON_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_JSON_PATH, JSON.stringify(output, null, 2), 'utf-8');
  console.log(`Selesai! Tersimpan ke ${OUTPUT_JSON_PATH}`);
}

main();
