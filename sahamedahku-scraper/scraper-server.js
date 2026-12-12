import "dotenv/config";
import express from "express";
import cors from "cors";
import axios from "axios";
import * as cheerio from "cheerio";

const app = express();
const PORT = Number(process.env.PORT) || 3002;
const BASE_URL = (process.env.SAMEHADAKU_BASE_URL || "https://v2.samehadaku.how").replace(/\/+$/, "");
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS) || 15 * 60 * 1000;

app.use(cors());
app.use(express.json());

const cache = new Map();

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
  Referer: `${BASE_URL}/`,
};

function getCached(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data;
}

function setCached(key, data) {
  cache.set(key, {
    data,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
}

function slugifyId(text) {
  return (text || "scraped-anime")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function parseEpisodeNumber(text = "") {
  const match = text.match(/(?:episode|ep\.?)\s*(\d+)/i) || text.match(/\b(\d{1,4})\b/);
  return match ? Number.parseInt(match[1], 10) : 1;
}

function inferQuality(label = "") {
  const lower = label.toLowerCase();
  if (lower.includes("1080") || lower.includes("fhd")) return "1080p FHD";
  if (lower.includes("480") || lower.includes("sd")) return "480p SD";
  return "720p HD";
}

async function fetchHtml(targetUrl) {
  const response = await axios.get(targetUrl, {
    headers: BROWSER_HEADERS,
    timeout: 15000,
    maxRedirects: 5,
  });
  return typeof response.data === "string" ? response.data : "";
}

function scrapeAllSections(html) {
  const $ = cheerio.load(html);
  const seen = new Set();

  const extractCards = ($container, limit = 16) => {
    const list = [];
    $container.find("a[href]").each((_, a) => {
      if (list.length >= limit) return false;
      const $a = $(a);
      const href = ($a.attr("href") || "").trim();
      if (!href || !href.startsWith("http") || seen.has(href)) return;

      const card = $a.closest("li, article, .animepost, .post-show > div");
      const img = (card.length ? card : $a).find("img").first();
      const poster = (
        img.attr("data-src") ||
        img.attr("data-lazy-src") ||
        img.attr("src") ||
        ""
      ).trim();

      const rawTitle = (
        card.find(".entry-title, h2, h3, h4, .title, .judul").first().text() ||
        $a.attr("title") ||
        img.attr("alt") ||
        $a.text() ||
        ""
      ).trim();

      if (!rawTitle || rawTitle.length < 2) return;
      seen.add(href);

      const cleanTitle =
        rawTitle
          .replace(/\s*episode\s*\d+.*$/i, "")
          .replace(/\s*sub\s*indo.*$/i, "")
          .trim() || rawTitle;

      const rankMatch =
        rawTitle.match(/#?(\d{1,2})\b/) || card.text().match(/#(\d{1,2})\b/);

      list.push({
        id: `sh-${slugifyId(cleanTitle)}`,
        title: cleanTitle,
        japaneseTitle: cleanTitle,
        type: /movie/i.test(rawTitle) ? "Movie" : "Series",
        rating: "8.3",
        maturity: "13+",
        year: new Date().getFullYear(),
        studio: "Samehadaku",
        status: "Ongoing",
        rank: rankMatch ? Number.parseInt(rankMatch[1], 10) : undefined,
        genres: ["Action"],
        synopsis: `${cleanTitle} (${rawTitle}) — ${href}`,
        banner: poster,
        poster,
        sourceUrl: href,
        episodes: [
          {
            number: parseEpisodeNumber(rawTitle) || 1,
            title: rawTitle,
            duration: "24m",
            synopsis: rawTitle,
            thumbnail: poster,
            streamUrl: href,
          },
        ],
      });
    });
    return list;
  };

  const popularBlock = $(
    "[class*='populer'], [class*='popular'], [class*='trending'], [class*='top'], .widget-post"
  ).first();

  const viral = popularBlock.length ? extractCards(popularBlock, 10) : [];
  const latest = extractCards($("body"), 24);

  return { viral, latest };
}

function scrapeDetailPage(html, pageUrl) {
  const $ = cheerio.load(html);
  const title = (
    $("h1.entry-title, .infox h1, h1").first().text().trim() || "Judul Anime"
  )
    .replace(/\s*sub\s*indo.*$/i, "")
    .trim();

  const poster = (
    $(".thumb img, .ime img, article img").first().attr("data-src") ||
    $(".thumb img, .ime img, article img").first().attr("src") ||
    ""
  ).trim();

  const synopsis =
    $(".desc p, .entry-content p, .sinopsis p").first().text().trim() ||
    `Streaming ${title}.`;

  const genres = [];
  $(".genre-info a, .genres a, a[rel='tag']").each((_, a) => {
    const g = $(a).text().trim();
    if (g && genres.length < 5) genres.push(g);
  });

  const embedUrls = [];
  $("iframe").each((_, frame) => {
    const src = ($(frame).attr("src") || $(frame).attr("data-src") || "").trim();
    if (src && !embedUrls.includes(src)) {
      embedUrls.push(src);
    }
  });

  const servers = [];
  $(".east_player_option, .mirror_option li, .download-eps li a, a[data-post]").each(
    (idx, node) => {
      const $node = $(node);
      const label = (
        $node.text() ||
        $node.attr("title") ||
        `Server ${idx + 1}`
      ).trim();
      const href = ($node.attr("href") || $node.attr("data-href") || "").trim();
      const candidateUrl = href.startsWith("http") ? href : embedUrls[0] || pageUrl;
      servers.push({
        serverName: label.slice(0, 32),
        quality: inferQuality(label),
        url: candidateUrl,
        embedUrl:
          embedUrls[idx] ||
          (candidateUrl.includes("embed") || candidateUrl.includes("/preview")
            ? candidateUrl
            : undefined),
      });
    }
  );

  const episodes = [];
  $(".lstepsiode ul li, .episodelist ul li, .eplister ul li").each((idx, li) => {
    const $li = $(li);
    const a = $li.find("a[href]").first();
    const epHref = a.attr("href")?.trim();
    const epLabel = (a.text() || $li.text() || `Episode ${idx + 1}`).trim();
    const epNum = parseEpisodeNumber(epLabel) || idx + 1;
    if (epHref) {
      episodes.push({
        number: epNum,
        title: epLabel,
        duration: "24m",
        synopsis: `${title} — ${epLabel}`,
        thumbnail: poster,
        streamUrl: epHref.startsWith("http") ? epHref : `${BASE_URL}${epHref}`,
        servers: servers.length > 0 ? servers : undefined,
      });
    }
  });

  if (episodes.length === 0) {
    episodes.push({
      number: parseEpisodeNumber(title) || 1,
      title,
      duration: "24m",
      synopsis,
      thumbnail: poster,
      streamUrl: embedUrls[0] || pageUrl,
      servers: servers.length > 0 ? servers : undefined,
    });
  }

  return {
    id: `sh-${slugifyId(title)}`,
    title,
    japaneseTitle: title,
    type: /movie/i.test(title) ? "Movie" : "Series",
    rating: "8.2",
    maturity: "13+",
    year: new Date().getFullYear(),
    studio: "Samehadaku",
    status: "Ongoing",
    genres: genres.length > 0 ? genres : ["Action"],
    synopsis,
    banner: poster,
    poster,
    episodes: episodes.reverse(),
  };
}

app.get("/api/scrape/latest", async (req, res) => {
  try {
    const cacheKey = `latest:${BASE_URL}`;
    const cached = getCached(cacheKey);
    if (cached) {
      return res.json({ cached: true, items: cached });
    }

    const html = await fetchHtml(`${BASE_URL}/`);
    const { latest } = scrapeAllSections(html);
    setCached(cacheKey, latest);

    return res.json({ cached: false, items: latest });
  } catch (err) {
    const statusCode = err?.response?.status || 502;
    return res.status(statusCode).json({
      error: "Gagal mengambil daftar terbaru dari target",
      detail: err?.message || "Unknown error",
      items: [],
    });
  }
});

app.get("/api/scrape/all", async (req, res) => {
  try {
    const cacheKey = `all:${BASE_URL}`;
    const cached = getCached(cacheKey);
    if (cached) {
      return res.json({ cached: true, ...cached });
    }

    const html = await fetchHtml(`${BASE_URL}/`);
    const sections = scrapeAllSections(html);
    setCached(cacheKey, sections);

    return res.json({ cached: false, ...sections });
  } catch (err) {
    const statusCode = err?.response?.status || 502;
    return res.status(statusCode).json({
      error: "Gagal mengambil data dari target",
      detail: err?.message || "Unknown error",
      viral: [],
      latest: [],
    });
  }
});

app.get("/api/scrape/detail", async (req, res) => {
  try {
    const rawUrl = String(req.query.url || "").trim();
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      return res
        .status(400)
        .json({ error: "Parameter ?url= wajib berupa URL http/https valid" });
    }

    const cacheKey = `detail:${rawUrl}`;
    const cached = getCached(cacheKey);
    if (cached) {
      return res.json({ cached: true, item: cached });
    }

    const html = await fetchHtml(rawUrl);
    const item = scrapeDetailPage(html, rawUrl);
    setCached(cacheKey, item);

    return res.json({ cached: false, item });
  } catch (err) {
    const statusCode = err?.response?.status || 502;
    return res.status(statusCode).json({
      error: "Gagal mengambil detail halaman target",
      detail: err?.message || "Unknown error",
    });
  }
});

app.listen(PORT, () => {
  console.log(`Scraper API berjalan di http://localhost:${PORT}`);
});
