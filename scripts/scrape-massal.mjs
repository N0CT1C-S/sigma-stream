import * as cheerio from 'cheerio';
import fs from 'node:fs/promises';
import path from 'node:path';

const OTAKU_BASE = 'https://otakudesu.blog';
const SAMEHA_BASE = 'https://samehadaku.or.at';
const KUSO_BASE = 'https://kusonime.com';

const CATALOG_PATH = path.resolve('public/catalog.json');
const EPISODES_DIR = path.resolve('public/episodes');

const args = process.argv.slice(2);
const getArg = (name, defaultVal) => {
  const found = args.find((a) => a.startsWith(`--${name}=`));
  return found ? found.split('=').slice(1).join('=') : defaultVal;
};

// --source=both | otakudesu | samehadaku
const SOURCE_MODE = getArg('source', 'all').toLowerCase();
const TARGET_VALID = Number(getArg('target', getArg('limit', 200)));
const MAX_PAGES = Number(getArg('pages', 15));
const QUERY_FILTER = getArg('q', '');
const MOVIES_ONLY = args.includes('--movies');
const MAX_PROCESS = Number(getArg('max', 9999));
const FORCE_RESCRAPE = args.includes('--force');
const MERGE_SERVERS = !args.includes('--no-merge'); // Default: gabung server kedua sumber
const DELAY_MS = Number(getArg('delay', 200));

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

function decodeHtmlEntities(str) {
  return (str || '')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&rsquo;/g, '’')
    .replace(/&ndash;/g, '–')
    .trim();
}


const QUALITY_RANK = { '1080p FHD': 1, '720p HD': 2, '480p SD': 3 };
function sortServersByQuality(list) {
  const isUnstable = (u) => /blogger\.com\/video\.g/i.test(u || "");
  return [...list].sort((a, b) => {
    const uA = isUnstable(a.embedUrl) ? 1 : 0;
    const uB = isUnstable(b.embedUrl) ? 1 : 0;
    if (uA !== uB) return uA - uB;
    return (QUALITY_RANK[a.quality] || 9) - (QUALITY_RANK[b.quality] || 9);
  });
}

function toMegaEmbedUrl(rawUrl) {
  if (!rawUrl) return null;
  const modern = rawUrl.match(/https?:\/\/mega\.nz\/(?:file|embed)\/([a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+)/i);
  if (modern?.[1]) return `https://mega.nz/embed/${modern[1]}`;
  const legacy = rawUrl.match(/https?:\/\/mega\.nz\/#!([a-zA-Z0-9_-]+)!([a-zA-Z0-9_-]+)/i);
  if (legacy?.[1] && legacy?.[2]) return `https://mega.nz/embed/${legacy[1]}#${legacy[2]}`;
  return null;
}

async function resolveMegaDownloadLink(href, refererUrl) {
  try {
    const direct = toMegaEmbedUrl(href);
    if (direct) return direct;
    const uObj = new URL(href);
    for (const val of uObj.searchParams.values()) {
      const p = toMegaEmbedUrl(val);
      if (p) return p;
      if (target.source === 'kusonime') {
      try {
        console.log(`[${i + 1}/${candidates.length}] [KUSONIME] Memeriksa: ${target.title}`);
        const kusoData = await scrapeKusonimeDetailAndEpisodes(target.url, target.title);
        if (MOVIES_ONLY && kusoData.type !== 'Movie') {
          console.log(`  -> Dilewati (bukan Movie)\n`);
          continue;
        }
        const finalId = slugify(kusoData.title) || baseId;
        if (!finalId || kusoData.episodes.length === 0) {
          console.log(`  -> Dilewati (hanya paket batch RAR/ZIP atau 0 video embed)\n`);
          continue;
        }

        const finalEpPath = path.join(EPISODES_DIR, `${finalId}.json`);
        const finalExisting = await readExistingEpisodeFile(finalEpPath);
        const alreadyHasKuso = finalExisting?.episodes?.some((ep) =>
          (ep.servers || []).some((s) => (s.serverName || '').toLowerCase().includes('[kusonime]'))
        );
        if (!FORCE_RESCRAPE && finalExisting && (!MERGE_SERVERS || alreadyHasKuso)) {
          console.log(`  -> Dilewati (server kusonime sudah ada)\n`);
          continue;
        }

        const mergedEpisodes =
          finalExisting && MERGE_SERVERS && !FORCE_RESCRAPE
            ? mergeEpisodeArrays(finalExisting.episodes, kusoData.episodes)
            : kusoData.episodes;

        await fs.writeFile(
          finalEpPath,
          JSON.stringify({ id: finalId, title: kusoData.title, total: mergedEpisodes.length, episodes: mergedEpisodes }, null, 2)
        );

        const prevCatalog = catalogMap.get(finalId);
        const hdMeta = await enrichMetadataHdIndo(
          kusoData.title,
          kusoData.poster || prevCatalog?.poster || '',
          kusoData.synopsis || prevCatalog?.synopsis || ''
        );
        catalogMap.set(finalId, {
          id: finalId,
          title: kusoData.title,
          japaneseTitle: prevCatalog?.japaneseTitle || kusoData.title,
          type: kusoData.type,
          rating: kusoData.rating,
          maturity: '13+',
          year: prevCatalog?.year || new Date().getFullYear(),
          studio: kusoData.studio !== 'Unknown Studio' ? kusoData.studio : prevCatalog?.studio || kusoData.studio,
          status: kusoData.status,
          isSigmaOriginal: true,
          genres: kusoData.genres,
          synopsis: hdMeta.synopsis || kusoData.synopsis || prevCatalog?.synopsis || '',
          banner: hdMeta.banner || kusoData.poster || prevCatalog?.banner || '',
          poster: hdMeta.poster || kusoData.poster || prevCatalog?.poster || '',
          ...(hdMeta.trailerUrl ? { trailerUrl: hdMeta.trailerUrl } : prevCatalog?.trailerUrl ? { trailerUrl: prevCatalog.trailerUrl } : {}),
          ...(hdMeta.malId ? { malId: hdMeta.malId } : prevCatalog?.malId ? { malId: prevCatalog.malId } : {}),
          totalEpisodes: mergedEpisodes.length,
        });
        processedCount++;
        await fs.writeFile(CATALOG_PATH, JSON.stringify(Array.from(catalogMap.values()), null, 2));
        console.log(`  -> [KUSONIME] Tersimpan (${mergedEpisodes.length} ep, ${kusoData.episodes[0]?.servers?.length || 0} mirror)! Total: ${catalogMap.size}\n`);
      } catch (err) {
        console.error(`  -> Gagal Kusonime: ${err.message}\n`);
      }
      continue;
    }

    try {
        const b = toMegaEmbedUrl(Buffer.from(val, 'base64').toString('utf8'));
        if (b) return b;
      } catch {}
    }
    const res = await fetch(href, {
      headers: { ...HEADERS, Referer: refererUrl },
      redirect: 'follow',
      signal: AbortSignal.timeout(7000),
    });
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

async function enrichMetadataHdIndo(title, fallbackPoster, fallbackSynopsis) {
  let poster = fallbackPoster || '';
  let banner = fallbackPoster || '';
  let synopsis = fallbackSynopsis || '';
  let trailerUrl = '';
  let malId = 0;

  try {
    const clean = title.replace(/\b(subtitle indonesia|sub indo|bd|batch)\b/gi, '').trim();
    const q = `query($s:String){Media(search:$s,type:ANIME){idMal bannerImage coverImage{extraLarge large} description(asHtml:false) trailer{id site}}}`;
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: q, variables: { s: clean } }),
      signal: AbortSignal.timeout(7000),
    });
    if (res.ok) {
      const m = (await res.json())?.data?.Media;
      if (m) {
        if (m.idMal) malId = m.idMal;
        if (m.coverImage?.extraLarge || m.coverImage?.large) poster = m.coverImage.extraLarge || m.coverImage.large;
        banner = m.bannerImage || poster;
        if (m.trailer?.site?.toLowerCase() === 'youtube' && m.trailer?.id) {
          trailerUrl = `https://www.youtube.com/watch?v=${m.trailer.id}`;
        }
        if ((!synopsis || synopsis.length < 40) && m.description) {
          synopsis = m.description.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        }
      }
    }
  } catch {}

  if (synopsis && /^In a world|^Follows|^The story|^After|^When|^Set in/i.test(synopsis)) {
    try {
      const tRes = await fetch(
        `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=id&dt=t&q=${encodeURIComponent(synopsis)}`,
        { signal: AbortSignal.timeout(6000) }
      );
      if (tRes.ok) {
        const d = await tRes.json();
        const tr = Array.isArray(d?.[0]) ? d[0].map((p) => p?.[0] || '').join('') : '';
        if (tr) synopsis = tr;
      }
    } catch {}
  }
  return { poster, banner, synopsis, trailerUrl, malId };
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
    headers: {
      ...HEADERS,
      ...(options.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} untuk ${url}`);
  return await res.text();
}

async function readExistingEpisodeFile(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.episodes) && parsed.episodes.length > 0) {
      return parsed;
    }
  } catch {}
  return null;
}

// ============================================================================
// BAGIAN 1: SCRAPER OTAKUDESU
// ============================================================================
function isInvalidOtakuUrl(href) {
  const lower = (href || '').toLowerCase();
  if (!lower.includes('/anime/')) return true;
  if (lower.includes('/episode/') || lower.includes('/batch/')) return true;
  return !/\/anime\/[^/?#]+\/?$/.test(lower);
}

function extractOtakuLinks(html, foundList) {
  const $ = cheerio.load(html);
  $('a[href*="/anime/"]').each((_, el) => {
    const href = ($(el).attr('href') || '').split('?')[0].trim();
    const rawTitle =
      $(el).attr('title') ||
      $(el).find('.jdlflm, .entry-title, h2, h3').first().text() ||
      $(el).text();
    const title = decodeHtmlEntities(rawTitle.replace(/\s+/g, ' ').trim());

    if (!href || !title || title.length < 2) return;
    const fullUrl = href.startsWith('http') ? href : `${OTAKU_BASE}${href}`;
    if (isInvalidOtakuUrl(fullUrl)) return;

    const cleanUrl = fullUrl.replace(/\/+$/, '') + '/';
    if (!foundList.some((x) => x.url === cleanUrl)) {
      foundList.push({ source: 'otakudesu', title, url: cleanUrl });
    }
  });
}

async function collectOtakuCandidates(desiredCount) {
  const list = [];

  if (QUERY_FILTER.trim()) {
    const keywords = QUERY_FILTER.split(',').map((k) => k.trim()).filter(Boolean);
    for (const kw of keywords) {
      const searchUrl = `${OTAKU_BASE}/?s=${encodeURIComponent(kw)}&post_type=anime`;
      console.log(`[OTAKU:SEARCH] "${kw}" -> ${searchUrl}`);
      try {
        const html = await fetchText(searchUrl, { headers: { Referer: `${OTAKU_BASE}/` } });
        extractOtakuLinks(html, list);
      } catch (err) {
        console.warn(`  [!] Gagal: ${err.message}`);
      }
      await sleep(DELAY_MS);
    }
    return list;
  }

  if (MOVIES_ONLY) {
    const movieQueries = ['Movie', 'Jujutsu Kaisen 0', 'Kimetsu no Yaiba Movie', 'Kimi no Na wa', 'Suzume', 'Tenki no Ko', 'One Piece Film', 'Haikyuu Movie'];
    for (const kw of movieQueries) {
      try {
        const html = await fetchText(`${OTAKU_BASE}/?s=${encodeURIComponent(kw)}&post_type=anime`, { headers: { Referer: `${OTAKU_BASE}/` } });
        extractOtakuLinks(html, list);
      } catch {}
      await sleep(DELAY_MS);
    }
    return list;
  }

  for (const sec of ['ongoing-anime', 'complete-anime']) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      if (list.length >= desiredCount) break;
      const url = page === 1 ? `${OTAKU_BASE}/${sec}/` : `${OTAKU_BASE}/${sec}/page/${page}/`;
      console.log(`[OTAKU:${sec}] Halaman ${page}`);
      try {
        const before = list.length;
        const html = await fetchText(url, { headers: { Referer: `${OTAKU_BASE}/` } });
        extractOtakuLinks(html, list);
        console.log(`  -> Terkumpul ${list.length} (+${list.length - before})`);
        if (list.length === before && page > 1) break;
      } catch (err) {
        console.warn(`  [!] Stop: ${err.message}`);
        break;
      }
      await sleep(DELAY_MS);
    }
  }

  if (list.length < desiredCount) {
    try {
      console.log(`[OTAKU:A-Z] Mengambil /anime-list/`);
      const html = await fetchText(`${OTAKU_BASE}/anime-list/`, {
        headers: { Referer: `${OTAKU_BASE}/` },
      });
      extractOtakuLinks(html, list);
      console.log(`  -> Total kandidat Otakudesu: ${list.length}`);
    } catch (err) {
      console.warn(`  [!] Gagal /anime-list/: ${err.message}`);
    }
  }

  return list;
}

function extractOtakuAjaxActions(html) {
  const nonceMatch = html.match(/data\s*:\s*\{\s*action\s*:\s*["']([a-zA-Z0-9_-]+)["']\s*\}/);
  const embedMatch = html.match(/nonce\s*:\s*[a-zA-Z0-9_$]+\s*,\s*action\s*:\s*["']([a-zA-Z0-9_-]+)["']/);
  if (nonceMatch?.[1] && embedMatch?.[1]) {
    return { nonceAction: nonceMatch[1], playerAction: embedMatch[1] };
  }
  const matches = [...html.matchAll(/action\s*:\s*["']([a-f0-9]{16,})["']/gi)].map((m) => m[1]);
  const unique = [...new Set(matches)];
  return {
    nonceAction: unique[0] || 'aa1208d27f29ca340c92c66d1926f13f',
    playerAction: unique[1] || '2a3505c93b0035d3f455df82bf976b84',
  };
}

async function scrapeOtakuEpisodeServers(episodeUrl) {
  const html = await fetchText(episodeUrl, { headers: { Referer: `${OTAKU_BASE}/` } });
  const $ = cheerio.load(html);
  const servers = [];
  const seenEmbeds = new Set();

  const addServer = (label, resLabel, rawUrl) => {
    const cleanUrl = (rawUrl || '').trim();
    if (!cleanUrl || !cleanUrl.startsWith('http') || seenEmbeds.has(cleanUrl) || /desustream|desudrive|odstream/i.test(cleanUrl)) return;
    seenEmbeds.add(cleanUrl);
    servers.push({
      serverName: `[Otakudesu] ${label}`,
      quality: normalizeQuality(resLabel),
      url: cleanUrl,
      embedUrl: cleanUrl,
    });
  };

  const defaultIframe =
    $('#embed_holder iframe, .responsive-embed-stream iframe, #pembed iframe')
      .first()
      .attr('src') || '';
  if (defaultIframe) addServer('Default 720p', '720p', defaultIframe);

  const mirrorItems = [];
  $('.mirrorstream ul').each((_, ulEl) => {
    const ulClass = $(ulEl).attr('class') || '';
    const resMatch = ulClass.match(/m(1080p|720p|480p|360p)/i);
    const resLabel = resMatch ? resMatch[1] : '720p';

    $(ulEl)
      .find('li a[data-content]')
      .each((__, aEl) => {
        const provider = $(aEl).text().replace(/\s+/g, ' ').trim() || 'Mirror';
        const dataContent = $(aEl).attr('data-content') || '';
        if (dataContent) mirrorItems.push({ provider, resLabel, dataContent });
      });
  });

  if (mirrorItems.length > 0) {
    const { nonceAction, playerAction } = extractOtakuAjaxActions(html);
    let nonce = '';
    try {
      const nonceRaw = await fetchText(`${OTAKU_BASE}/wp-admin/admin-ajax.php`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: episodeUrl,
        },
        body: new URLSearchParams({ action: nonceAction }).toString(),
      });
      nonce = JSON.parse(nonceRaw)?.data || '';
    } catch {}

    if (nonce) {
      for (let i = 0; i < mirrorItems.length; i += 4) {
        const chunk = mirrorItems.slice(i, i + 4);
        await Promise.all(
          chunk.map(async (m) => {
            try {
              const decodedPayload = JSON.parse(
                Buffer.from(m.dataContent, 'base64').toString('utf-8')
              );
              const playerRaw = await fetchText(`${OTAKU_BASE}/wp-admin/admin-ajax.php`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                  'X-Requested-With': 'XMLHttpRequest',
                  Referer: episodeUrl,
                },
                body: new URLSearchParams({
                  ...decodedPayload,
                  nonce,
                  action: playerAction,
                }).toString(),
              });
              const playerJson = JSON.parse(playerRaw);
              if (playerJson?.data) {
                const iframeHtml = Buffer.from(playerJson.data, 'base64').toString('utf-8');
                const $$ = cheerio.load(iframeHtml);
                const src = $$('iframe').attr('src') || '';
                if (src) addServer(`${m.provider} ${m.resLabel}`, m.resLabel, src);
              }
            } catch {}
          })
        );
        await sleep(60);
      }
    }
  }

  for (const li of $('.download ul li').toArray()) {
    const resLabel = $(li).find('strong').first().text().trim();
    if (!resLabel || /mkv/i.test(resLabel) || !/1080|720/i.test(resLabel)) continue;
    const megaA = $(li).find('a').toArray().find((a) => /mega/i.test($(a).text()));
    if (megaA) {
      const href = $(megaA).attr('href')?.trim();
      if (href) {
        const megaEmbed = await resolveMegaDownloadLink(href, episodeUrl);
        if (megaEmbed) addServer(`Mega ${resLabel}`, resLabel, megaEmbed);
      }
    }
  }
  return sortServersByQuality(servers);
}

async function scrapeOtakuDetail(animeUrl, fallbackTitle) {
  const html = await fetchText(animeUrl, { headers: { Referer: `${OTAKU_BASE}/` } });
  const $ = cheerio.load(html);

  let title = $('.jdlrx h1').first().text().replace(/\s+/g, ' ').trim() || fallbackTitle;
  title = decodeHtmlEntities(
    title.replace(/\s*Subtitle Indonesia.*$/i, '').replace(/\s*\(Episode.*\)$/i, '').trim()
  );

  const poster = $('.fotoanime img').first().attr('src') || '';
  const synopsis =
    $('.sinopc p')
      .map((_, p) => $(p).text().trim())
      .get()
      .filter(Boolean)
      .join(' ') || `Nonton ${title} Subtitle Indonesia.`;

  let japaneseTitle = title;
  let rating = '8.5';
  let studio = 'Unknown Studio';
  let status = 'Ongoing';
  let type = 'Series';
  const genres = [];

  $('.infozingle p').each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (/^japanese\s*:/i.test(text)) {
      japaneseTitle = text.replace(/^japanese\s*:\s*/i, '').trim() || title;
    } else if (/^skor\s*:/i.test(text)) {
      const val = text.replace(/^skor\s*:\s*/i, '').trim();
      if (val && !Number.isNaN(Number(val))) rating = val;
    } else if (/^tipe\s*:/i.test(text) && /movie/i.test(text)) {
      type = 'Movie';
    } else if (/^status\s*:/i.test(text) && /completed/i.test(text)) {
      status = 'Completed';
    } else if (/^studio\s*:/i.test(text)) {
      studio = text.replace(/^studio\s*:\s*/i, '').trim() || studio;
    } else if (/^genre\s*:/i.test(text)) {
      $(el)
        .find('a')
        .each((__, a) => {
          const g = $(a).text().trim();
          if (g && !genres.includes(g)) genres.push(g);
        });
    }
  });

  const seenUrls = new Set();
  const episodeLinks = [];
  $('.episodelist ul li a[href*="/episode/"]').each((_, el) => {
    const href = ($(el).attr('href') || '').split('?')[0].trim();
    if (!href || !href.startsWith('http') || seenUrls.has(href) || /pembatas|dalam-proses/i.test(href)) return;
    seenUrls.add(href);

    const epTitle = $(el).text().replace(/\s+/g, ' ').trim();
    const numMatch =
      epTitle.match(/episode\s*(\d+(?:\.\d+)?)/i) ||
      href.match(/-episode-(\d+(?:\.\d+)?)/i);
    const parsedNum = numMatch ? Number.parseFloat(numMatch[1]) : episodeLinks.length + 1;

    episodeLinks.push({
      number: parsedNum,
      title: epTitle || `Episode ${parsedNum}`,
      url: href,
    });
  });

  episodeLinks.sort((a, b) => a.number - b.number);
  return {
    source: 'otakudesu',
    title,
    japaneseTitle,
    poster,
    synopsis,
    genres: genres.length > 0 ? genres : ['Action'],
    status,
    type,
    studio,
    rating,
    episodeLinks,
  };
}

// ============================================================================
// BAGIAN 2: SCRAPER SAMEHADAKU
// ============================================================================
function isInvalidSamehaUrl(href, title) {
  const lowerHref = (href || '').toLowerCase();
  const lowerTitle = (title || '').toLowerCase().trim();
  const blocked = [
    '/ongoing',
    '/completed',
    '/movie',
    '/text-mode',
    '/genre/',
    '/season/',
    '/studio/',
    '/schedule',
    '/jadwal',
    '/bookmark',
    '/batch',
    '/page/',
  ];
  if (blocked.some((seg) => lowerHref.includes(seg))) return true;
  if (['ongoing', 'movie', 'text mode', 'completed', 'anime lists'].includes(lowerTitle)) {
    return true;
  }
  return !/\/anime\/[^/?#]+\/?$/.test(lowerHref);
}

function extractSamehaLinks(html, foundList) {
  const $ = cheerio.load(html);
  $('a[href*="/anime/"]').each((_, el) => {
    const href = ($(el).attr('href') || '').split('?')[0].trim();
    const rawTitle =
      $(el).attr('title') ||
      $(el).find('.title, .entry-title, h2, h3').first().text() ||
      $(el).text();
    const title = decodeHtmlEntities(rawTitle.replace(/\s+/g, ' ').trim());

    if (!href || !title || title.length < 2) return;
    const fullUrl = href.startsWith('http') ? href : `${SAMEHA_BASE}${href}`;
    if (isInvalidSamehaUrl(fullUrl, title)) return;

    const cleanUrl = fullUrl.replace(/\/+$/, '') + '/';
    if (!foundList.some((x) => x.url === cleanUrl)) {
      foundList.push({ source: 'samehadaku', title, url: cleanUrl });
    }
  });
}

async function collectSamehaCandidates(desiredCount) {
  const list = [];

  if (QUERY_FILTER.trim()) {
    const keywords = QUERY_FILTER.split(',').map((k) => k.trim()).filter(Boolean);
    for (const kw of keywords) {
      const searchUrl = `${SAMEHA_BASE}/?s=${encodeURIComponent(kw)}`;
      console.log(`[SAMEHA:SEARCH] "${kw}" -> ${searchUrl}`);
      try {
        const html = await fetchText(searchUrl, { headers: { Referer: `${SAMEHA_BASE}/` } });
        extractSamehaLinks(html, list);
      } catch (err) {
        console.warn(`  [!] Gagal: ${err.message}`);
      }
      await sleep(DELAY_MS);
    }
    return list;
  }

  if (MOVIES_ONLY) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      if (list.length >= desiredCount) break;
      const url = page === 1 ? `${SAMEHA_BASE}/anime/?type=Movie` : `${SAMEHA_BASE}/anime/page/${page}/?type=Movie`;
      console.log(`[SAMEHA:MOVIES] Halaman ${page}`);
      try {
        const before = list.length;
        const html = await fetchText(url, { headers: { Referer: `${SAMEHA_BASE}/` } });
        extractSamehaLinks(html, list);
        console.log(`  -> Terkumpul ${list.length} (+${list.length - before})`);
        if (list.length === before && page > 1) break;
      } catch (err) {
        console.warn(`  [!] Stop: ${err.message}`);
        break;
      }
      await sleep(DELAY_MS);
    }
    return list;
  }

  for (const order of ['popular', 'update']) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      if (list.length >= desiredCount) break;
      const url =
        page === 1
          ? `${SAMEHA_BASE}/anime/?order=${order}`
          : `${SAMEHA_BASE}/anime/page/${page}/?order=${order}`;
      console.log(`[SAMEHA:${order}] Halaman ${page}`);
      try {
        const before = list.length;
        const html = await fetchText(url, { headers: { Referer: `${SAMEHA_BASE}/` } });
        extractSamehaLinks(html, list);
        console.log(`  -> Terkumpul ${list.length} (+${list.length - before})`);
        if (list.length === before && page > 2) break;
      } catch (err) {
        console.warn(`  [!] Stop: ${err.message}`);
        break;
      }
      await sleep(DELAY_MS);
    }
  }

  return list;
}

async function scrapeSamehaEpisodeServers(episodeUrl) {
  const html = await fetchText(episodeUrl, { headers: { Referer: `${SAMEHA_BASE}/` } });
  const $ = cheerio.load(html);
  const servers = [];
  const seenEmbeds = new Set();

  const addServer = (label, rawUrl) => {
    const cleanUrl = (rawUrl || '').trim();
    if (!cleanUrl || !cleanUrl.startsWith('http') || seenEmbeds.has(cleanUrl)) return;
    seenEmbeds.add(cleanUrl);
    servers.push({
      serverName: `[Samehadaku] ${label}`,
      quality: normalizeQuality(label),
      url: cleanUrl,
      embedUrl: cleanUrl,
    });
  };

  const defaultIframe =
    $('#player_embed iframe, .player-embed iframe, #pembed iframe').first().attr('src') || '';
  if (defaultIframe) addServer('Server 1 720p', defaultIframe);

  const options = $('.east_player_option').toArray();
  await Promise.all(
    options.map(async (opt) => {
      const post = $(opt).attr('data-post');
      const nume = $(opt).attr('data-nume');
      const type = $(opt).attr('data-type') || 'schtml';
      const label = $(opt).text().replace(/\s+/g, ' ').trim() || `Server ${nume}`;
      if (!post || !nume) return;

      try {
        const ajaxRes = await fetch(`${SAMEHA_BASE}/wp-admin/admin-ajax.php`, {
          method: 'POST',
          headers: {
            ...HEADERS,
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: episodeUrl,
          },
          body: new URLSearchParams({ action: 'player_ajax', post, nume, type }).toString(),
        });
        if (ajaxRes.ok) {
          const embedHtml = await ajaxRes.text();
          const $$ = cheerio.load(embedHtml);
          const src = $$('iframe').attr('src') || '';
          if (src) addServer(label, src);
        }
      } catch {}
    })
  );

  // Ekstrak juga mirror stabil dari kotak download Samehadaku (.download-eps)
  const dlAnchors = $(".download-eps a, .download-box a").toArray();
  for (const aEl of dlAnchors) {
    const href = ($(aEl).attr("href") || "").trim();
    const hostTxt = $(aEl).text().replace(/\s+/g, " ").trim() || "Mirror";
    const resTxt = $(aEl).closest("li").find("strong").first().text().trim() || "720p";
    if (!href.startsWith("http")) continue;

    let playable = toPlayableMirrorUrl(href);
    if (!playable && /mega/i.test(hostTxt + href)) {
      playable = await resolveMegaDownloadLink(href, episodeUrl);
    }
    if (playable) {
      addServer(`${hostTxt} ${resTxt}`, playable);
    }
  }

  return sortServersByQuality(servers);
}

async function scrapeSamehaDetail(animeUrl, fallbackTitle) {
  const html = await fetchText(animeUrl, { headers: { Referer: `${SAMEHA_BASE}/` } });
  const $ = cheerio.load(html);

  const pageTitle =
    $('h1.entry-title').first().text().replace(/\s+/g, ' ').trim() || fallbackTitle;
  const title = decodeHtmlEntities(pageTitle.replace(/\s*Subtitle Indonesia.*$/i, '').trim());
  const poster = $('.thumb img, .infoanime img').first().attr('src') || '';
  const synopsis =
    $('.entry-content-single p, .desc .entry-content p')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim() || `Nonton ${title} Subtitle Indonesia.`;

  const genres = [];
  $('.genre-info a, .spe a[rel="tag"]').each((_, el) => {
    const g = $(el).text().trim();
    if (g && !genres.includes(g)) genres.push(g);
  });

  let status = 'Ongoing';
  let type = 'Series';
  let studio = 'Unknown Studio';
  let rating = '8.5';

  $('.spe span').each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (/status/i.test(text) && /completed/i.test(text)) status = 'Completed';
    if (/type/i.test(text) && /movie/i.test(text)) type = 'Movie';
    if (/studio/i.test(text)) {
      studio = text.replace(/^studio\s*:?\s*/i, '').trim() || studio;
    }
  });

  const scoreText = $('.ratingValue, [itemprop="ratingValue"]').first().text().trim();
  if (scoreText && !Number.isNaN(Number(scoreText))) rating = scoreText;

  const seenUrls = new Set();
  const episodeLinks = [];
  $(
    '.lstepsiode ul li a, .episodelist ul li a, .single-info a[href*="-episode-"], article a[href*="-episode-"]'
  ).each((_, el) => {
    const href = ($(el).attr('href') || '').split('?')[0].trim();
    if (!href || !href.startsWith('http') || seenUrls.has(href) || href.includes('/anime/')) {
      return;
    }
    seenUrls.add(href);

    const epTitle = $(el).text().replace(/\s+/g, ' ').trim();
    const numMatch =
      href.match(/-episode-(\d+(?:\.\d+)?)/i) ||
      epTitle.match(/episode\s*(\d+(?:\.\d+)?)/i) ||
      epTitle.match(/^(\d+(?:\.\d+)?)\b/);
    const parsedNum = numMatch ? Number.parseFloat(numMatch[1]) : episodeLinks.length + 1;

    episodeLinks.push({
      number: parsedNum,
      title: epTitle || `Episode ${parsedNum}`,
      url: href,
    });
  });

  episodeLinks.sort((a, b) => a.number - b.number);
  return {
    source: 'samehadaku',
    title,
    japaneseTitle: title,
    poster,
    synopsis,
    genres: genres.length > 0 ? genres : ['Action'],
    status,
    type,
    studio,
    rating,
    episodeLinks,
  };
}

// ============================================================================
// BAGIAN 3: PENGGABUNG (MERGE OTAKUDESU + SAMEHADAKU)
// ============================================================================
function mergeEpisodeArrays(existingEpisodes, incomingEpisodes) {
  const byNumber = new Map(existingEpisodes.map((ep) => [Number(ep.number), { ...ep }]));

  for (const inc of incomingEpisodes) {
    const num = Number(inc.number);
    const current = byNumber.get(num);

    if (!current) {
      byNumber.set(num, inc);
    } else {
      const combinedServers = [...(current.servers || [])];
      for (const srv of inc.servers || []) {
        if (srv.embedUrl && !combinedServers.some((s) => s.embedUrl === srv.embedUrl)) {
          combinedServers.push(srv);
        }
      }

      const qualityRank = { '1080p FHD': 1, '720p HD': 2, '480p SD': 3 };
      combinedServers.sort(
        (a, b) => (qualityRank[a.quality] || 9) - (qualityRank[b.quality] || 9)
      );

      byNumber.set(num, {
        ...current,
        url: combinedServers[0]?.embedUrl || current.url,
        embedUrl: combinedServers[0]?.embedUrl || current.embedUrl,
        servers: combinedServers,
      });
    }
  }

  return Array.from(byNumber.values()).sort((a, b) => Number(a.number) - Number(b.number));
}


async function expandTempelLinks(url) {
  if (!/tempel\.in\/view\//i.test(url)) return [url];
  try {
    const html = await fetchText(url, { headers: { Referer: "https://kusonime.com/" } });
    const found = [...html.matchAll(/https?:\/\/[^\s"<>']+/gi)].map((m) => m[0]);
    return [...new Set(found)];
  } catch {
    return [];
  }
}

function toPlayableMirrorUrl(rawUrl) {
  if (!rawUrl) return null;
  if (/\.(rar|zip|7z)(\?|$)|-rar\b|-zip\b/i.test(rawUrl)) return null;

  // Google Drive -> /preview
  const gdMatch =
    rawUrl.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i) ||
    rawUrl.match(/drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i) ||
    rawUrl.match(/drive\.google\.com\/uc\?(?:.*&)?id=([a-zA-Z0-9_-]+)/i);
  if (gdMatch?.[1]) return `https://drive.google.com/file/d/${gdMatch[1]}/preview`;

  // Acefile -> /player/ID/
  const aceMatch = rawUrl.match(/acefile\.co\/(?:f|player)\/(\d+)/i);
  if (aceMatch?.[1]) return `https://acefile.co/player/${aceMatch[1]}/`;

  // Pixeldrain -> /u/ID?embed
  const pdMatch = rawUrl.match(/pixeldrain\.com\/(?:u|l)\/([a-zA-Z0-9_-]+)/i);
  if (pdMatch?.[1]) return `https://pixeldrain.com/u/${pdMatch[1]}?embed`;

  // Mega.nz -> /embed/...
  const megaEmbed = toMegaEmbedUrl(rawUrl);
  if (megaEmbed) return megaEmbed;

  // Stream embed langsung
  if (/mp4upload\.com\/embed|vidhide|filemoon|streamwish|yourupload\.com\/embed/i.test(rawUrl)) {
    return rawUrl;
  }
  return null;
}

async function collectKusonimeCandidates(limit) {
  const list = [];
  const seenUrls = new Set();

  if (QUERY_FILTER) {
    try {
      const searchUrl = `${KUSO_BASE}/?s=${encodeURIComponent(QUERY_FILTER)}&post_type=post`;
      console.log(`[KUSO:SEARCH] "${QUERY_FILTER}" -> ${searchUrl}`);
      const html = await fetchText(searchUrl, { headers: { Referer: `${KUSO_BASE}/` } });
      const $ = cheerio.load(html);
      $("h2.episodeye a, .kover .thumb a, article a").each((_, el) => {
        const href = $(el).attr("href") || "";
        const title = decodeHtmlEntities($(el).attr("title") || $(el).text()).trim();
        if (!href.startsWith(KUSO_BASE) || seenUrls.has(href)) return;
        if (/\/(list-anime|daftar-anime|genre|season|tag)\b/i.test(href)) return;
        if (!title || title.length < 3) return;
        seenUrls.add(href);
        list.push({ source: "kusonime", url: href, title });
      });
    } catch {}
    return list.slice(0, limit);
  }

  for (let page = 1; page <= Math.min(MAX_PAGES, 10); page++) {
    if (list.length >= limit) break;
    try {
      const pageUrl = page === 1 ? `${KUSO_BASE}/` : `${KUSO_BASE}/page/${page}/`;
      const html = await fetchText(pageUrl, { headers: { Referer: `${KUSO_BASE}/` } });
      const $ = cheerio.load(html);
      let added = 0;
      $("h2.episodeye a, .kover .thumb a").each((_, el) => {
        const href = $(el).attr("href") || "";
        const title = decodeHtmlEntities($(el).attr("title") || $(el).text()).trim();
        if (!href.startsWith(KUSO_BASE) || seenUrls.has(href)) return;
        if (/\/(list-anime|daftar-anime|genre|season|tag)\b/i.test(href)) return;
        if (!title || title.length < 3) return;
        seenUrls.add(href);
        list.push({ source: "kusonime", url: href, title });
        added++;
      });
      if (added === 0) break;
      await sleep(DELAY_MS);
    } catch {
      break;
    }
  }
  return list.slice(0, limit);
}

async function scrapeKusonimeDetailAndEpisodes(postUrl, fallbackTitle) {
  const html = await fetchText(postUrl, { headers: { Referer: `${KUSO_BASE}/` } });
  const $ = cheerio.load(html);

  const rawTitle = $("h1.jdlz").first().text().replace(/\s+/g, " ").trim() || fallbackTitle;
  const title = decodeHtmlEntities(
    rawTitle
      .replace(/\s*(?:Batch|BD)?\s*Subtitle Indonesia.*$/i, "")
      .replace(/\s*Sub Indo.*$/i, "")
      .trim()
  );

  const poster = $(".post-thumb img, .thumb img").first().attr("src") || "";
  const infoText = $(".info").text();
  const isMovie = /Type\s*:\s*Movie/i.test(infoText) || /\bmovie\b/i.test(title);
  const scoreMatch = infoText.match(/Score\s*:\s*([0-9.]+)/i);
  const studioMatch = infoText.match(/Producers\s*:\s*([^\n]+)/i);
  const genres = [];
  $(".info a[href*='/genres/']").each((_, el) => {
    const g = $(el).text().trim();
    if (g) genres.push(g);
  });

  const synopsis = $(".lexot > p")
    .filter((_, el) => $(el).text().trim().length > 60 && !/Download|Credit|Sinopsis/i.test($(el).text()))
    .first()
    .text()
    .trim();

  // Parse kotak mirror Kusonime (.smokeddl -> .smokettl + .smokeurl)
  const episodeMap = new Map();
  const seenEmbeds = new Set();

  const parseSmokeUrlRow = async ($row, epNum, epTitle) => {
    const resRaw = $row.find("strong").first().text().trim();
    const quality = /1080/i.test(resRaw)
      ? "1080p FHD"
      : /480|360/i.test(resRaw)
      ? "480p SD"
      : "720p HD";
    const resLabel = /1080/i.test(resRaw) ? "1080p" : /480/i.test(resRaw) ? "480p" : "720p";

    const anchors = $row.find("a").toArray();
    for (const aEl of anchors) {
      const hostName = $(aEl).text().trim() || "Mirror";
      const href = ($(aEl).attr("href") || "").trim();
      const candidateUrls = await expandTempelLinks(href);
      for (const rawTarget of candidateUrls) {
        const embedUrl = toPlayableMirrorUrl(rawTarget);
        if (!embedUrl) continue;
        const dedupKey = `${epNum}:${embedUrl}`;
        if (seenEmbeds.has(dedupKey)) continue;
        seenEmbeds.add(dedupKey);

        if (!episodeMap.has(epNum)) {
          episodeMap.set(epNum, { number: epNum, title: epTitle, servers: [] });
        }
        episodeMap.get(epNum).servers.push({
          serverName: `[Kusonime] ${hostName} ${resLabel}`,
          quality,
          url: embedUrl,
          embedUrl,
        });
      }
    }
  };

  for (const boxEl of $(".smokeddl, .smokeddlrh").toArray()) {
    const headerTxt = $(boxEl).find(".smokettl, .smokettlrh").first().text().trim();
    if (/\bbatch\b|\.rar|\.zip/i.test(headerTxt)) continue;

    const epMatch = headerTxt.match(/Episode\s*0*(\d+)/i);
    const epNum = epMatch ? Number(epMatch[1]) : 1;
    const epTitle = isMovie
      ? "Full Movie Subtitle Indonesia"
      : epMatch
      ? `${title} Episode ${epNum}`
      : `${title} Episode 1`;

    for (const rowEl of $(boxEl).find(".smokeurl, .smokeurlrh").toArray()) {
      await parseSmokeUrlRow($(rowEl), epNum, epTitle);
    }
  }

  if (episodeMap.size === 0) {
    for (const rowEl of $(".smokeurl, .smokeurlrh").toArray()) {
      const prevTitle = $(rowEl).prevAll(".smokettl, .smokettlrh").first().text().trim();
      if (/\bbatch\b|\.rar|\.zip/i.test(prevTitle)) continue;
      const epMatch = prevTitle.match(/Episode\s*0*(\d+)/i);
      const epNum = epMatch ? Number(epMatch[1]) : 1;
      const epTitle = isMovie ? "Full Movie Subtitle Indonesia" : `${title} Episode ${epNum}`;
      await parseSmokeUrlRow($(rowEl), epNum, epTitle);
    }
  }

  const episodes = Array.from(episodeMap.values())
    .sort((a, b) => a.number - b.number)
    .map((ep) => {
      const sorted = sortServersByQuality(ep.servers);
      return {
        number: ep.number,
        title: ep.title,
        duration: isMovie ? "1j 45m" : "24m",
        synopsis: `${title} — ${ep.title}`,
        thumbnail: poster,
        url: sorted[0]?.embedUrl || "",
        embedUrl: sorted[0]?.embedUrl || "",
        servers: sorted,
      };
    })
    .filter((ep) => ep.servers.length > 0);

  return {
    title,
    japaneseTitle: title,
    type: isMovie ? "Movie" : "Series",
    rating: scoreMatch?.[1] || "8.3",
    studio: studioMatch?.[1]?.split(",")[0]?.trim() || "Unknown Studio",
    status: "Completed",
    genres: genres.length > 0 ? genres : ["Action"],
    synopsis,
    poster,
    episodes,
  };
}

async function main() {
  await fs.mkdir(EPISODES_DIR, { recursive: true });

  let existingCatalog = [];
  try {
    const rawCat = await fs.readFile(CATALOG_PATH, 'utf-8');
    const parsedCat = JSON.parse(rawCat);
    if (Array.isArray(parsedCat)) existingCatalog = parsedCat;
  } catch {}

  const catalogMap = new Map(existingCatalog.map((item) => [item.id, item]));
  const candidates = [];

  if (SOURCE_MODE === 'otakudesu' || SOURCE_MODE === 'both' || SOURCE_MODE === 'all') {
    const otakuList = await collectOtakuCandidates(TARGET_VALID * 2);
    candidates.push(...otakuList);
  }
  if (SOURCE_MODE === 'samehadaku' || SOURCE_MODE === 'both' || SOURCE_MODE === 'all') {
    const samehaList = await collectSamehaCandidates(TARGET_VALID * 2);
    candidates.push(...samehaList);
  }

  if (SOURCE_MODE === 'kusonime' || SOURCE_MODE === 'all') {
    const kusoList = await collectKusonimeCandidates(TARGET_VALID * 2);
    candidates.push(...kusoList);
  }

  console.log(
    `\nMode: ${SOURCE_MODE.toUpperCase()} | Total kandidat: ${candidates.length} | Target catalog: ${TARGET_VALID} (saat ini: ${catalogMap.size})\n`
  );

  let processedCount = 0;
  for (let i = 0; i < candidates.length; i++) {
    if (processedCount >= MAX_PROCESS) break;
    if (!QUERY_FILTER && catalogMap.size >= TARGET_VALID && !MERGE_SERVERS) {
      break;
    }
    if (!QUERY_FILTER && catalogMap.size >= TARGET_VALID && SOURCE_MODE !== 'both' && SOURCE_MODE !== 'all') {
      break;
    }

    const target = candidates[i];
    if (QUERY_FILTER && target.title && !target.title.toLowerCase().includes(QUERY_FILTER.toLowerCase())) continue;
    const baseId = slugify(target.title);
    const baseEpPath = path.join(EPISODES_DIR, `${baseId}.json`);
    const existingData = await readExistingEpisodeFile(baseEpPath);

    // Cek apakah file sudah punya server dari sumber ini
    const alreadyHasThisSource = existingData?.episodes?.some((ep) =>
      (ep.servers || []).some((s) =>
        (s.serverName || '').toLowerCase().includes(`[${target.source}]`)
      )
    );

    if (!FORCE_RESCRAPE && existingData) {
      if (!MERGE_SERVERS || alreadyHasThisSource) {
        continue;
      }
      if (!QUERY_FILTER && catalogMap.size >= TARGET_VALID) {
        // Kalau target 200 judul sudah penuh, hanya merge judul yang sudah ada di catalog
        if (!catalogMap.has(baseId)) continue;
      }
    }

    console.log(
      `[${i + 1}/${candidates.length} | Catalog: ${catalogMap.size}/${TARGET_VALID}] (${target.source.toUpperCase()}) ${target.title}`
    );

    try {
      const detail =
        target.source === 'otakudesu'
          ? await scrapeOtakuDetail(target.url, target.title)
          : await scrapeSamehaDetail(target.url, target.title);

      const finalId = slugify(detail.title) || baseId;
      const finalEpPath = path.join(EPISODES_DIR, `${finalId}.json`);
      const finalExisting = await readExistingEpisodeFile(finalEpPath);

      const alreadyHasSourceFinal = finalExisting?.episodes?.some((ep) =>
        (ep.servers || []).some((s) =>
          (s.serverName || '').toLowerCase().includes(`[${target.source}]`)
        )
      );

      if (!FORCE_RESCRAPE && finalExisting && (!MERGE_SERVERS || alreadyHasSourceFinal)) {
        console.log(`  -> Dilewati (server ${target.source} sudah ada)\n`);
        continue;
      }

      if (detail.episodeLinks.length === 0) {
        console.log(`  -> Dilewati (0 episode)\n`);
        continue;
      }

      console.log(
        `  -> Ditemukan ${detail.episodeLinks.length} episode untuk "${detail.title}"`
      );

      const scrapedEpisodes = [];
      for (const ep of detail.episodeLinks) {
        process.stdout.write(`     Scraping Ep ${ep.number}... `);
        const servers =
          target.source === 'otakudesu'
            ? await scrapeOtakuEpisodeServers(ep.url)
            : await scrapeSamehaEpisodeServers(ep.url);
        console.log(`OK (${servers.length} server)`);

        scrapedEpisodes.push({
          number: ep.number,
          title: ep.title,
          duration: detail.type === 'Movie' ? '1j 45m' : '24m',
          synopsis: `${detail.title} — ${ep.title}`,
          thumbnail: detail.poster,
          url: servers[0]?.embedUrl || servers[0]?.url || '',
          embedUrl: servers[0]?.embedUrl || '',
          servers,
        });

        await sleep(DELAY_MS);
      }

      const mergedEpisodes =
        finalExisting && MERGE_SERVERS && !FORCE_RESCRAPE
          ? mergeEpisodeArrays(finalExisting.episodes, scrapedEpisodes)
          : scrapedEpisodes;

      await fs.writeFile(
        finalEpPath,
        JSON.stringify(
          {
            id: finalId,
            title: detail.title,
            total: mergedEpisodes.length,
            episodes: mergedEpisodes,
          },
          null,
          2
        )
      );

      const prevCatalog = catalogMap.get(finalId);
      const hdMeta = await enrichMetadataHdIndo(
        detail.title,
        detail.poster || prevCatalog?.poster || '',
        detail.synopsis || prevCatalog?.synopsis || ''
      );
      const finalType = MOVIES_ONLY || /\bmovie\b|jujutsu kaisen 0/i.test(detail.title) ? 'Movie' : detail.type;
      catalogMap.set(finalId, {
        id: finalId,
        title: detail.title,
        japaneseTitle: detail.japaneseTitle || prevCatalog?.japaneseTitle || detail.title,
        type: finalType,
        rating: detail.rating !== '8.5' ? detail.rating : prevCatalog?.rating || detail.rating,
        maturity: '13+',
        year: new Date().getFullYear(),
        studio: detail.studio !== 'Unknown Studio' ? detail.studio : prevCatalog?.studio || detail.studio,
        status: detail.status,
        isSigmaOriginal: true,
        genres: detail.genres.length > 0 ? detail.genres : prevCatalog?.genres || ['Action'],
        synopsis: hdMeta.synopsis || detail.synopsis || prevCatalog?.synopsis || '',
        banner: hdMeta.banner || detail.poster || prevCatalog?.banner || '',
        poster: hdMeta.poster || detail.poster || prevCatalog?.poster || '',
        ...(hdMeta.trailerUrl ? { trailerUrl: hdMeta.trailerUrl } : prevCatalog?.trailerUrl ? { trailerUrl: prevCatalog.trailerUrl } : {}),
        ...(hdMeta.malId ? { malId: hdMeta.malId } : prevCatalog?.malId ? { malId: prevCatalog.malId } : {}),
        totalEpisodes: mergedEpisodes.length,
      });
      processedCount++;

      await fs.writeFile(
        CATALOG_PATH,
        JSON.stringify(Array.from(catalogMap.values()), null, 2)
      );

      console.log(
        `  -> Tersimpan & tergabung! Total catalog: ${catalogMap.size}/${TARGET_VALID}\n`
      );
    } catch (err) {
      console.error(`  -> Gagal: ${err.message}\n`);
    }
  }

  console.log(`\nSelesai! Total anime di public/catalog.json: ${catalogMap.size}`);
}

main();