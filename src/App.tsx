import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import Hls from 'hls.js';
import {
  Play,
  Info,
  Search,
  Bell,
  Plus,
  Check,
  ChevronLeft,
  ChevronRight,
  X,
  Volume2,
  VolumeX,
  Sparkles,
  Clock,
  Tv,
  Film,
  SlidersHorizontal,
  SkipForward,
  SkipBack,
  Subtitles,
  Trash2,
  History,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  AlertTriangle,
  Server,
  ExternalLink,
  ShieldCheck,
} from 'lucide-react';

export interface OfficialLink {
  name: string;
  url: string;
}

const officialLinksCache = new Map<number, OfficialLink[]>();

export async function fetchOfficialStreamingLinks(malId: number): Promise<OfficialLink[]> {
  if (!malId || malId <= 0) return [];
  const cached = officialLinksCache.get(malId);
  if (cached) return cached;

  try {
    const res = await fetch(`https://api.jikan.moe/v4/anime/${malId}/external`);
    if (!res.ok) return [];
    const json = await res.json();
    const allowed = /youtube|muse|ani-one|crunchyroll|bilibili|netflix/i;
    const filtered: OfficialLink[] = (json.data || []).filter((item: OfficialLink) =>
      allowed.test(item.name)
    );
    officialLinksCache.set(malId, filtered);
    return filtered;
  } catch {
    return [];
  }
}

export type StreamQuality = '1080p FHD' | '720p HD' | '480p SD';
export type NavCategory =
  | 'Beranda'
  | 'Anime'
  | 'Movies'
  | 'Σ SERIES'
  | 'Elitis'
  | 'Daftar Saya';

export interface StreamSource {
  id?: string;
  serverName?: string;
  quality: StreamQuality;
  label: string;
  bitrate: string;
  url: string;
  embedUrl?: string;
  isOfficial?: boolean;
  disabled?: boolean;
}

export interface Episode {
  id: string;
  number: number;
  title: string;
  duration: string;
  synopsis: string;
  thumbnail: string;
  sources: StreamSource[];
}

export interface Season {
  id: string;
  seasonNumber: number;
  name: string;
  year: number;
  episodes: Episode[];
}

export interface MediaItem {
  id: string;
  malId: number;
  anilistId?: number;
  title: string;
  japaneseTitle: string;
  englishTitle?: string;
  type: 'Series' | 'Movie';
  rating: string;
  maturity: '13+' | '16+' | '18+';
  year: number;
  studio: string;
  status: 'Ongoing' | 'Completed';
  airingSchedule?: string;
  nextEpisodeNumber?: number;
  nextAiringAt?: number;
  rank?: number;
  isSigmaOriginal?: boolean;
  genres: string[];
  synopsis: string;
  banner: string;
  poster: string;
  trailerUrl?: string;
  totalEpisodes?: number;
  seasons: Season[];
}

export interface WatchHistoryItem {
  mediaId: string;
  title: string;
  banner: string;
  seasonIndex: number;
  episodeIndex: number;
  episodeNumber: number;
  episodeTitle: string;
  quality: StreamQuality;
  progressPercent: number;
  currentTimeSec: number;
  updatedAt: number;
}

interface ExternalCatalogEntry {
  id: string;
  malId?: number;
  anilistId?: number;
  title: string;
  japaneseTitle?: string;
  englishTitle?: string;
  type?: 'Series' | 'Movie' | string;
  rating?: string | number;
  maturity?: '13+' | '16+' | '18+';
  year?: number;
  studio?: string;
  status?: 'Ongoing' | 'Completed' | string;
  airingSchedule?: string;
  nextEpisodeNumber?: number;
  nextAiringAt?: number;
  rank?: number;
  isSigmaOriginal?: boolean;
  genres?: string[];
  synopsis?: string;
  banner?: string;
  poster?: string;
  trailerUrl?: string;
  totalEpisodes?: number;
  seasons?: Season[];
}

interface ExternalEpisodeServerEntry {
  serverName?: string;
  quality?: StreamQuality | string;
  url: string;
  embedUrl?: string;
  isOfficial?: boolean;
}

interface ExternalEpisodeJsonEntry {
  number?: number;
  episode?: number;
  title?: string;
  duration?: string;
  synopsis?: string;
  thumbnail?: string;
  url?: string;
  embedUrl?: string;
  url720p?: string;
  url480p?: string;
  servers?: ExternalEpisodeServerEntry[];
}

interface ExternalEpisodeJsonFile {
  id?: string;
  title?: string;
  total?: number;
  episodes?: ExternalEpisodeJsonEntry[];
}

const JJK_S1_EPISODE_TITLES: Record<number, string> = {
  1: 'Ryomen Sukuna',
  2: 'Untuk Diriku Sendiri',
  3: 'Gadis Baja',
  4: 'Rahim Terkutuk Harus Mati',
  5: 'Rahim Terkutuk Harus Mati -II-',
  6: 'Setelah Hujan',
  7: 'Serangan Mendadak',
  8: 'Kebosanan',
  9: 'Ikan Kecil dan Pembalasan Denda',
  10: 'Transfigurasi Tanpa Bentuk',
  11: 'Pikiran Sempit',
  12: 'Untukmu Suatu Hari Nanti',
  13: 'Sampai Jumpa Besok',
  14: 'Pertukaran Sekolah Saudara Kyoto -Pertarungan Tim 0-',
  15: 'Pertukaran Sekolah Saudara Kyoto -Pertarungan Tim 1-',
  16: 'Pertukaran Sekolah Saudara Kyoto -Pertarungan Tim 2-',
  17: 'Pertukaran Sekolah Saudara Kyoto -Pertarungan Tim 3-',
  18: 'Orang Bijak',
  19: 'Kilatan Hitam (Black Flash)',
  20: 'Di Luar Standar',
  21: 'Jujutsu Koshien',
  22: 'Asal-Usul Kepatuhan Buta',
  23: 'Asal-Usul Kepatuhan Buta -2-',
  24: 'Kaki Tangan',
};

function isBlackCloverS2(id?: string, title?: string): boolean {
  const combined = `${id || ''} ${title || ''}`.toLowerCase();
  return (
    combined.includes('black-clover') ||
    combined.includes('black clover s2') ||
    combined.includes('black clover season 2') ||
    combined.includes('black clover 2nd season')
  );
}

function normalizeQualityLabel(raw?: string): StreamQuality | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower.includes('1080') || lower.includes('4k') || lower.includes('fhd')) {
    return '1080p FHD';
  }
  if (lower.includes('720') || lower.includes('hd')) {
    return '720p HD';
  }
  if (lower.includes('480') || lower.includes('360') || lower.includes('sd')) {
    return '480p SD';
  }
  return null;
}

function detectServerBrand(url?: string, explicitName?: string): string {
  const lowerCombined = `${explicitName || ''} ${url || ''}`.toLowerCase();
  if (
    lowerCombined.includes('muse indonesia') ||
    lowerCombined.includes('youtube.com') ||
    lowerCombined.includes('youtube-nocookie.com') ||
    lowerCombined.includes('youtu.be')
  ) {
    return 'Muse Indonesia';
  }
  if (explicitName && explicitName.trim()) {
    return (
      explicitName
        .replace(/\s*(1080p|720p|480p|360p|4k).*$/i, '')
        .trim() || explicitName.trim()
    );
  }
  const lower = (url || '').toLowerCase();
  if (lower.includes('yourupload')) return 'Yourupload';
  if (lower.includes('vidhide')) return 'Vidhide';
  if (lower.includes('filedon')) return 'Filedon';
  if (lower.includes('pixeldrain') || lower.includes('pdrain')) return 'Pixeldrain';
  if (lower.includes('krakenfiles.com')) return 'Krakenfiles';
  if (lower.includes('mega.nz')) return 'Mega';
  if (lower.includes('blogger.com') || lower.includes('blogspot.com')) return 'Blogspot';
  if (lower.includes('drive.google.com')) return 'Google Drive';
  return 'Sub Indo';
}

function getBitrateByQuality(q: StreamQuality): string {
  if (q === '1080p FHD') return '8.4 Mbps';
  if (q === '720p HD') return '4.2 Mbps';
  return '1.8 Mbps';
}

function resolveEmbedUrl(rawUrl?: string): string | null {
  const url = rawUrl?.trim();
  if (!url) return null;

  const ytMatch = url.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtube-nocookie\.com\/embed\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  if (ytMatch?.[1]) {
    return `https://www.youtube-nocookie.com/embed/${ytMatch[1]}?rel=0`;
  }

  const krakenViewMatch = url.match(/krakenfiles\.com\/view\/([a-zA-Z0-9_-]+)/i);
  if (krakenViewMatch?.[1]) {
    return `https://krakenfiles.com/embed-video/${krakenViewMatch[1]}`;
  }
  if (/krakenfiles\.com\/embed-video\//i.test(url)) {
    return url;
  }

  const megaFileMatch = url.match(/mega\.nz\/file\/([^/?#]+#[^/?#]+)/i);
  if (megaFileMatch?.[1]) {
    return `https://mega.nz/embed/${megaFileMatch[1]}`;
  }
  if (/mega\.nz\/embed\//i.test(url)) {
    return url;
  }

  const fileIdMatch = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (fileIdMatch?.[1]) {
    return `https://drive.google.com/file/d/${fileIdMatch[1]}/preview`;
  }
  const openIdMatch = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (openIdMatch?.[1] && url.includes('drive.google.com')) {
    return `https://drive.google.com/file/d/${openIdMatch[1]}/preview`;
  }

  if (url.startsWith('/api/proxy') || url.startsWith('/api/')) return null;

  const isDirectMedia = /\.(mp4|webm|ogg|mkv|m3u8)(\?|#|$)/i.test(url);
  if (isDirectMedia) return null;
  if (/pixeldrain\.com\/api\/file\//i.test(url)) return null;
  if (/mp4upload\.com/i.test(url)) return null;

  // Every other absolute HTML URL is treated as an embeddable page (iframe).
  if (/^https?:\/\//i.test(url)) {
    return url;
  }
  return null;
}

function isDirectStreamUrl(url?: string): boolean {
  const u = (url || '').trim();
  return (
    /^\/api\/proxy\?/i.test(u) ||
    /pixeldrain\.com\/api\/file\//i.test(u) ||
    /\.(mp4|webm|ogg|mkv|m3u8)(\?|#|$)/i.test(u)
  );
}

function sourceQualityRank(quality?: string): number {
  if (quality === '1080p FHD') return 3;
  if (quality === '720p HD') return 2;
  if (quality === '480p SD') return 1;
  return 0;
}

function sourcePlayabilityScore(source: StreamSource): number {
  const url = `${source.url || ''} ${source.embedUrl || ''}`.toLowerCase();
  if (/mp4upload\.com/.test(url)) return 3;
  if (/\.m3u8|b-cdn\.net|\/api\/proxy/.test(url)) return 5;
  if (/\.(mp4|webm|ogg|mkv)(\?|#|$)|pixeldrain\.com\/api\/file\//.test(url)) return 5;
  if (/blogger\.com|mega\.nz|abyssplayer|filedon|videonode|youtube|terabox|drive\.google/.test(url)) return 4;
  return 2;
}

function rankSourceIndices(
  sources: StreamSource[],
  requestedQuality?: StreamQuality
): number[] {
  const enabled = sources
    .map((srv, idx) => ({ srv, idx }))
    .filter(({ srv }) => !srv.disabled);

  const score = ({ srv }: { srv: StreamSource }) =>
    sourceQualityRank(srv.quality) * 100 +
    sourcePlayabilityScore(srv) * 10 +
    (srv.isOfficial ? 5 : 0);

  const requestedRank = requestedQuality ? sourceQualityRank(requestedQuality) : 0;
  const ordered = [...enabled].sort((a, b) => score(b) - score(a));

  if (requestedRank > 0) {
    const exact = ordered.filter(
      ({ srv }) => sourceQualityRank(srv.quality) === requestedRank
    );
    if (exact.length > 0) return [...exact, ...ordered.filter((x) => !exact.includes(x))].map((x) => x.idx);
    const lower = ordered.filter(
      ({ srv }) => sourceQualityRank(srv.quality) < requestedRank
    );
    if (lower.length > 0) return [...lower, ...ordered.filter((x) => !lower.includes(x))].map((x) => x.idx);
  }
  return ordered.map((x) => x.idx);
}

async function fetchExternalJson<T>(jsonPath: string): Promise<T | null> {
  try {
    const resp = await fetch(`${jsonPath}?t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}

async function fetchFirstJson<T>(jsonPaths: string[]): Promise<T | null> {
  for (const jsonPath of jsonPaths) {
    const data = await fetchExternalJson<T>(jsonPath);
    if (data) return data;
  }
  return null;
}

function cleanEpisodeTitle(
  rawTitle: string | undefined,
  mediaId: string,
  epNum: number,
  fallbackTitle?: string
): string {
  const cleaned = (rawTitle || '')
    .replace(/\s+/g, ' ')
    .replace(/^\d+\s+/, '')
    .replace(/^(Jujutsu Kaisen|Black Clover(\s*2nd\s*Season|\s*Season\s*\d+)?|Solo Leveling)\s*/i, '')
    .replace(/\s*Subtitle Indonesia.*$/i, '')
    .trim();

  const isGenericEpTitle = !cleaned || /^episode\s*\d+(\.\d+)?$/i.test(cleaned);

  if (mediaId === 'jujutsu-kaisen' && isGenericEpTitle && JJK_S1_EPISODE_TITLES[epNum]) {
    return JJK_S1_EPISODE_TITLES[epNum];
  }
  if (!isGenericEpTitle) {
    return cleaned;
  }
  return fallbackTitle || `Episode ${epNum}`;
}

function getEpisodeFallbackThumbnail(
  mediaId: string,
  epNumber: number,
  mediaTitle?: string,
  epIndex = 0
): string {
  const palettes: Array<[string, string, string]> = [
    ['#0f172a', '#581c87', '#ec4899'],
    ['#0c0a09', '#78350f', '#f59e0b'],
    ['#030712', '#1e3a8a', '#38bdf8'],
    ['#05130d', '#064e3b', '#34d399'],
    ['#150505', '#7f1d1d', '#f87171'],
    ['#0a0a12', '#312e81', '#818cf8'],
    ['#121212', '#3f3f46', '#d4d4d8'],
    ['#140810', '#831843', '#f472b6'],
  ];
  const key = `${mediaId}:${epNumber}:${epIndex}`;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const [c0, c1, accent] = palettes[Math.abs(hash) % palettes.length];
  const title = (mediaTitle || mediaId.replace(/-/g, ' '))
    .replace(/[<>&"']/g, '')
    .slice(0, 32);
  const epLabel = Number.isFinite(epNumber) ? epNumber : epIndex + 1;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c0}"/>
      <stop offset="100%" stop-color="${c1}"/>
    </linearGradient>
  </defs>
  <rect width="640" height="360" fill="url(#g)"/>
  <circle cx="520" cy="80" r="170" fill="${accent}" opacity="0.16"/>
  <circle cx="90" cy="310" r="140" fill="${accent}" opacity="0.10"/>
  <text x="430" y="255" text-anchor="middle" font-family="Arial, sans-serif" font-weight="800" font-size="190" fill="#ffffff" opacity="0.14">${epLabel}</text>
  <rect x="28" y="26" rx="14" width="128" height="44" fill="#000000" opacity="0.55" stroke="${accent}" stroke-width="2"/>
  <text x="92" y="56" text-anchor="middle" font-family="Arial, sans-serif" font-weight="800" font-size="22" fill="#ffffff">EP ${epLabel}</text>
  <text x="28" y="320" font-family="Arial, sans-serif" font-weight="800" font-size="26" fill="#ffffff">${title}</text>
  <rect x="28" y="336" width="88" height="5" fill="${accent}"/>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function normalizeExternalCatalogEntry(entry: ExternalCatalogEntry): MediaItem {
  const safeType: 'Series' | 'Movie' = entry.type === 'Movie' ? 'Movie' : 'Series';
  const rawStatus = String(entry.status || "").toLowerCase();
  const safeStatus: 'Ongoing' | 'Completed' =
    /complet|finish|tamat|selesai|ended/.test(rawStatus) ? 'Completed' : 'Ongoing';
  const totalEpCount = Math.max(1, Number(entry.totalEpisodes) || 1);
  const year = Number(entry.year) || new Date().getFullYear();
  const isBcS2 = isBlackCloverS2(entry.id, entry.title);

  const defaultSeasons: Season[] =
    Array.isArray(entry.seasons) && entry.seasons.length > 0
      ? entry.seasons
      : [
          {
            id: `${entry.id}-s1`,
            seasonNumber: 1,
            name:
              safeType === 'Movie'
                ? 'Full Movie'
                : `All Episodes (1 - ${totalEpCount})`,
            year,
            episodes: Array.from({ length: totalEpCount }, (_, idx) => {
              const epNum = idx + 1;
              return {
                id: `${entry.id}-e${epNum}`,
                number: epNum,
                title: `Episode ${epNum}`,
                duration: safeType === 'Movie' ? '1j 45m' : '24m',
                synopsis: `${entry.title} — Episode ${epNum}.`,
                thumbnail: '',
                sources: [],
              };
            }),
          },
        ];

  return {
    id: entry.id,
    malId: isBcS2 ? 0 : Number(entry.malId) || 0,
    anilistId: isBcS2 ? 195604 : Number(entry.anilistId) || undefined,
    title: entry.title,
    japaneseTitle: entry.japaneseTitle || entry.title,
    englishTitle: entry.englishTitle,
    type: safeType,
    rating: String(entry.rating || '8.5'),
    maturity: entry.maturity || '13+',
    year,
    studio: entry.studio || 'Unknown Studio',
    status: safeStatus,
    airingSchedule: entry.airingSchedule,
    nextEpisodeNumber: entry.nextEpisodeNumber,
    nextAiringAt: entry.nextAiringAt,
    rank: entry.rank,
    isSigmaOriginal: entry.isSigmaOriginal ?? true,
    genres:
      Array.isArray(entry.genres) && entry.genres.length > 0
        ? entry.genres
        : ['Action'],
    synopsis: entry.synopsis || `Nonton ${entry.title} Subtitle Indonesia.`,
    banner: isBcS2 ? '' : entry.banner || entry.poster || '',
    poster: isBcS2 ? '' : entry.poster || entry.banner || '',
    trailerUrl: entry.trailerUrl,
    totalEpisodes: totalEpCount,
    seasons: defaultSeasons,
  };
}

function mergeCatalogEntries(
  scrapedList: ExternalCatalogEntry[],
  fallbackCatalog: MediaItem[]
): MediaItem[] {
  const normalizedScraped = scrapedList
    .filter((item) => Boolean(item?.id && item?.title))
    .map(normalizeExternalCatalogEntry);

  if (normalizedScraped.length === 0) {
    return fallbackCatalog;
  }

  const normalizeKey = (title: string) =>
    title
      .toLowerCase()
      .replace(/\b(subtitle indonesia|sub indo|2nd season|season 2|s2)\b/g, '')
      .replace(/[^a-z0-9]/g, '');

  const mergedMap = new Map<string, MediaItem>();
  const seenMalIds = new Set<number>();
  const seenTitleKeys = new Set<string>();

  for (const item of normalizedScraped) {
    mergedMap.set(item.id, item);
    if (item.malId > 0) seenMalIds.add(item.malId);
    seenTitleKeys.add(normalizeKey(item.title));
  }

  for (const baseItem of fallbackCatalog) {
    const existing = mergedMap.get(baseItem.id);
    if (existing) {
      const isBcS2 = isBlackCloverS2(existing.id, existing.title);
      mergedMap.set(baseItem.id, {
        ...baseItem,
        ...existing,
        malId: isBcS2 ? 0 : existing.malId || baseItem.malId,
        anilistId: isBcS2 ? 195604 : existing.anilistId || baseItem.anilistId,
        banner: isBcS2 ? '' : existing.banner || baseItem.banner,
        poster: isBcS2 ? '' : existing.poster || baseItem.poster,
        trailerUrl: existing.trailerUrl || baseItem.trailerUrl,
        seasons: existing.seasons.length > 0 ? existing.seasons : baseItem.seasons,
      });
    } else {
      const isSameMal = baseItem.malId > 0 && seenMalIds.has(baseItem.malId);
      const isSameTitle = seenTitleKeys.has(normalizeKey(baseItem.title));
      const hasPlayableSource = baseItem.seasons.some((season) =>
        season.episodes.some((ep) => (ep.sources || []).length > 0)
      );
      if (!isSameMal && !isSameTitle && hasPlayableSource) {
        mergedMap.set(baseItem.id, baseItem);
      }
    }
  }

  return Array.from(mergedMap.values()).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
}

function mergeExternalEpisodesIntoMedia(
  items: MediaItem[],
  targetMediaId: string,
  jsonData: ExternalEpisodeJsonFile
): MediaItem[] {
  const incomingList = Array.isArray(jsonData.episodes) ? jsonData.episodes : [];
  if (incomingList.length === 0) return items;

  const byNumber = new Map<number, ExternalEpisodeJsonEntry>();
  for (const entry of incomingList) {
    const epNum = Number(entry.number ?? entry.episode);
    if (Number.isFinite(epNum) && epNum > 0) {
      byNumber.set(epNum, entry);
    }
  }
  if (byNumber.size === 0) return items;

  return items.map((item) => {
    if (item.id !== targetMediaId) return item;

    const updatedSeasons = item.seasons.map((season, sIdx) => {
      if (sIdx !== 0) return season;

      const baseByNumber = new Map<number, Episode>();
      for (const ep of season.episodes) {
        if (Number.isFinite(ep?.number)) baseByNumber.set(ep.number, ep);
      }

      const mergedEpisodes: Episode[] = [];
      for (const epNum of Array.from(byNumber.keys()).sort((a, b) => a - b)) {
        const baseEp = baseByNumber.get(epNum);
        const jsonEp = byNumber.get(epNum);

        const jsonServers = Array.isArray(jsonEp?.servers)
          ? jsonEp.servers.filter((srv) => Boolean(srv?.embedUrl || srv?.url))
          : [];

        if (jsonServers.length === 0) continue;

        const sources: StreamSource[] = jsonServers.map((srv, sIndex) => {
          const candidateUrl = (srv.embedUrl || srv.url).trim();
          const matchedEmbed = resolveEmbedUrl(candidateUrl) || undefined;
          const q =
            normalizeQualityLabel(String(srv.quality || '')) ||
            normalizeQualityLabel(srv.serverName || '') ||
            '720p HD';
          const brand = detectServerBrand(candidateUrl, srv.serverName);
          const isOfficial =
            Boolean(srv.isOfficial) ||
            brand === 'Muse Indonesia' ||
            /youtube\.com|youtube-nocookie\.com|youtu\.be/i.test(candidateUrl);
          const rawResMatch = (srv.serverName || '').match(/(1080p|720p|480p|360p)/i);
          const shortRes = rawResMatch ? rawResMatch[1] : q.split(' ')[0];

          return {
            id: `${item.id}-e${epNum}-srv${sIndex}`,
            serverName:
              srv.serverName ||
              (isOfficial ? `Muse Indonesia Resmi ${shortRes}` : `${brand} ${shortRes}`),
            quality: q,
            label: isOfficial ? `Muse Indonesia • ${shortRes}` : `${brand} • ${shortRes}`,
            bitrate: getBitrateByQuality(q),
            url: matchedEmbed || candidateUrl,
            embedUrl: matchedEmbed,
            isOfficial,
          };
        });

        mergedEpisodes.push({
          id: baseEp?.id || `${item.id}-e${epNum}`,
          number: epNum,
          title: cleanEpisodeTitle(jsonEp?.title, item.id, epNum, baseEp?.title),
          duration: (jsonEp?.duration || '').trim() || baseEp?.duration || '24m',
          synopsis:
            (jsonEp?.synopsis || '').trim() ||
            baseEp?.synopsis ||
            `${item.title} — Episode ${epNum}.`,
          thumbnail: ((jsonEp?.thumbnail || '').includes('/thumbnail.jpg') ? '' : (jsonEp?.thumbnail || '').trim()) || baseEp?.thumbnail || getEpisodeFallbackThumbnail(item.id, epNum, item.title),
          sources,
        });
      }

      const targetTotal = mergedEpisodes.length;

      const seasonName =
        isBlackCloverS2(item.id, item.title)
          ? `Season 2 On-Going (1 - ${targetTotal})`
          : targetTotal > 0
          ? `All Episodes (1 - ${targetTotal})`
          : season.name;

      return {
        ...season,
        name: seasonName,
        episodes: mergedEpisodes,
      };
    });

    return {
      ...item,
      totalEpisodes: updatedSeasons[0]?.episodes.length || 0,
      seasons: updatedSeasons,
    };
  });
}

const INITIAL_CATALOG: MediaItem[] = [
  {
    id: 'frieren',
    malId: 52991,
    title: "Frieren: Beyond Journey's End",
    japaneseTitle: '葬送のフリーレン',
    type: 'Series',
    rating: '9.3',
    maturity: '13+',
    year: 2024,
    studio: 'Madhouse',
    status: 'Completed',
    rank: 1,
    isSigmaOriginal: false,
    genres: ['Adventure', 'Drama', 'Dark Fantasy'],
    synopsis:
      'Penyihir elf abadi Frieren memulai perjalanan baru untuk memahami hati manusia setelah kematian mantan rekan petualangnya, Himmel.',
    banner: '',
    poster:
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx154587-n1fmjVs4NUls.jpg',
    trailerUrl: 'https://www.youtube.com/watch?v=Iwr1aLEDpe4',
    seasons: [
      {
        id: 'fr-s1',
        seasonNumber: 1,
        name: 'Season 1',
        year: 2023,
        episodes: [
          {
            id: 'fr-e1',
            number: 1,
            title: 'Akhir dari Perjalanan',
            duration: '24m',
            synopsis:
              'Lima puluh tahun setelah mengalahkan Raja Iblis, kelompok pahlawan berkumpul kembali menyaksikan hujan meteor.',
            thumbnail: '',
            sources: [],
          },
        ],
      },
    ],
  },
  {
    id: 'bleach-tybw',
    malId: 41467,
    title: 'Bleach: Thousand-Year Blood War',
    japaneseTitle: 'BLEACH 千年血戦篇',
    type: 'Series',
    rating: '9.0',
    maturity: '16+',
    year: 2024,
    studio: 'Pierrot Films',
    status: 'Ongoing',
    rank: 2,
    isSigmaOriginal: true,
    genres: ['Action', 'Supernatural', 'Dark Fantasy'],
    synopsis:
      'Kedamaian di Soul Society hancur ketika Wandenreich yang dipimpin Yhwach melancarkan invasi besar-besaran melawan para Kapten Gotei 13 dan Ichigo Kurosaki.',
    banner: '',
    poster: '',
    trailerUrl: 'https://www.youtube.com/watch?v=1sygUhb8Q2Y',
    seasons: [
      {
        id: 'bl-s1',
        seasonNumber: 1,
        name: 'Part 1: The Blood Warfare',
        year: 2022,
        episodes: [
          {
            id: 'bl-e1',
            number: 1,
            title: 'The Blood Warfare',
            duration: '24m',
            synopsis:
              'Hollow mulai menghilang secara misterius dari Kota Karakura dan Soul Society.',
            thumbnail: '',
            sources: [],
          },
        ],
      },
    ],
  },
  {
    id: 'vinland-saga',
    malId: 37521,
    title: 'Vinland Saga',
    japaneseTitle: 'ヴィンランド・サガ',
    type: 'Series',
    rating: '8.9',
    maturity: '18+',
    year: 2023,
    studio: 'MAPPA / Wit',
    status: 'Completed',
    rank: 3,
    isSigmaOriginal: false,
    genres: ['Action', 'Drama', 'Adventure'],
    synopsis:
      'Thorfinn tumbuh di medan perang para prajurit Viking demi membalas dendam atas kematian ayahnya sebelum menemukan arti sejati dari kedamaian di tanah Vinland.',
    banner: '',
    poster: '',
    trailerUrl: 'https://www.youtube.com/watch?v=f8JrZ7Q_p-8',
    seasons: [
      {
        id: 'vs-s1',
        seasonNumber: 1,
        name: 'Season 1',
        year: 2019,
        episodes: [
          {
            id: 'vs-e1',
            number: 1,
            title: 'Suatu Tempat yang Bukan di Sini',
            duration: '24m',
            synopsis:
              'Masa kecil Thorfinn di desa es Islandia bersama ayahnya, Thors.',
            thumbnail: '',
            sources: [],
          },
        ],
      },
    ],
  },
  {
    id: 'jujutsu-kaisen',
    malId: 40748,
    title: 'Jujutsu Kaisen',
    japaneseTitle: '呪術廻戦',
    type: 'Series',
    rating: '8.9',
    maturity: '16+',
    year: 2023,
    studio: 'MAPPA',
    status: 'Ongoing',
    rank: 4,
    isSigmaOriginal: true,
    genres: ['Dark Fantasy', 'Action', 'Supernatural'],
    synopsis:
      'Yuji Itadori menelan jari terkutuk milik Raja Kutukan Ryomen Sukuna demi menyelamatkan teman-temannya, membawanya masuk ke Sekolah Tinggi Jujutsu Tokyo di bawah bimbingan penyihir terkuat, Satoru Gojo.',
    banner:
      'https://s4.anilist.co/file/anilistcdn/media/anime/banner/113415-jQBSkxWAAk83.jpg',
    poster:
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx113415-bbBWj4pEFseh.jpg',
    trailerUrl: 'https://www.youtube.com/watch?v=4A_X-Dvl0ws',
    seasons: [
      {
        id: 'jjk-s1',
        seasonNumber: 1,
        name: 'Season 1',
        year: 2020,
        episodes: Array.from({ length: 24 }, (_, idx) => {
          const epNum = idx + 1;
          return {
            id: `jjk-s1-e${epNum}`,
            number: epNum,
            title: JJK_S1_EPISODE_TITLES[epNum] || `Episode ${epNum}`,
            duration: '24m',
            synopsis: `Jujutsu Kaisen Season 1 — Episode ${epNum}: ${JJK_S1_EPISODE_TITLES[epNum] || ''}.`,
            thumbnail:
              'https://s4.anilist.co/file/anilistcdn/media/anime/banner/113415-jQBSkxWAAk83.jpg',
            sources: [],
          };
        }),
      },
      {
        id: 'jjk-s2',
        seasonNumber: 2,
        name: 'Season 2: Shibuya Incident',
        year: 2023,
        episodes: [
          {
            id: 'jjk-s2-e1',
            number: 1,
            title: 'Hidden Inventory',
            duration: '24m',
            synopsis:
              'Kilas balik masa muda Satoru Gojo dan Suguru Geto saat ditugaskan mengawal Wadah Plasma Bintang.',
            thumbnail:
              'https://s4.anilist.co/file/anilistcdn/media/anime/banner/113415-jQBSkxWAAk83.jpg',
            sources: [],
          },
          {
            id: 'jjk-s2-e2',
            number: 2,
            title: 'Insiden Shibuya: Gerbang Terbuka',
            duration: '24m',
            synopsis:
              'Tirai raksasa menyelimuti distrik Shibuya pada malam Halloween demi menjebak Satoru Gojo.',
            thumbnail:
              'https://s4.anilist.co/file/anilistcdn/media/anime/banner/113415-jQBSkxWAAk83.jpg',
            sources: [],
          },
        ],
      },
    ],
  },
  {
    id: 'ore-dake-level-up-na-ken',
    malId: 52299,
    title: 'Solo Leveling',
    japaneseTitle: '俺だけレベルアップな件',
    type: 'Series',
    rating: '8.8',
    maturity: '16+',
    year: 2024,
    studio: 'A-1 Pictures',
    status: 'Ongoing',
    rank: 5,
    isSigmaOriginal: true,
    genres: ['Action', 'Dark Fantasy', 'Adventure'],
    synopsis:
      'Sung Jinwoo, hunter peringkat E terlemah di dunia, memperoleh sistem misterius yang memungkinkannya naik level tanpa batas setelah selamat dari dungeon ganda mematikan.',
    banner: '',
    poster:
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx151807-m1gX3iwfIsLu.png',
    trailerUrl: 'https://www.youtube.com/watch?v=YvGSK8mIlt8',
    seasons: [
      {
        id: 'sl-s1',
        seasonNumber: 1,
        name: 'Season 1',
        year: 2024,
        episodes: [
          {
            id: 'sl-e1',
            number: 1,
            title: 'Aku Sudah Terbiasa dengan Ini',
            duration: '24m',
            synopsis:
              'Sung Jinwoo memasuki dungeon peringkat D bersama tim raid Asosiasi Hunter.',
            thumbnail: '',
            sources: [],
          },
          {
            id: 'sl-e2',
            number: 2,
            title: 'Jika Aku Punya Satu Kesempatan Lagi',
            duration: '24m',
            synopsis:
              'Tiga perintah Kuil Cartenon menjebak para hunter di ruang patung raksasa.',
            thumbnail: '',
            sources: [],
          },
        ],
      },
    ],
  },
  {
    id: 'jjk-0-movie',
    malId: 48561,
    title: 'Jujutsu Kaisen 0: The Movie',
    japaneseTitle: '劇場版 呪術廻戦 0',
    type: 'Movie',
    rating: '8.8',
    maturity: '16+',
    year: 2021,
    studio: 'MAPPA',
    status: 'Completed',
    rank: 6,
    isSigmaOriginal: true,
    genres: ['Dark Fantasy', 'Action', 'Supernatural'],
    synopsis:
      'Yuta Okkotsu dihantui roh kutukan tingkat khusus Rika Orimoto hingga Satoru Gojo membimbingnya mengendalikan kekuatan kutukan demi menghentikan Suguru Geto.',
    banner: '',
    poster: '',
    trailerUrl: 'https://www.youtube.com/watch?v=e8YBesRKq_U',
    seasons: [
      {
        id: 'jjk0-m1',
        seasonNumber: 1,
        name: 'Theatrical Cut',
        year: 2021,
        episodes: [
          {
            id: 'jjk0-e1',
            number: 1,
            title: 'Jujutsu Kaisen 0 (Full Movie)',
            duration: '1j 45m',
            synopsis: 'Parade Malam Seratus Iblis dimulai di Shinjuku dan Kyoto.',
            thumbnail: '',
            sources: [],
          },
        ],
      },
    ],
  },
  {
    id: 'dandadan',
    malId: 57334,
    title: 'Dandadan',
    japaneseTitle: 'ダンダダン',
    type: 'Series',
    rating: '8.7',
    maturity: '16+',
    year: 2024,
    studio: 'Science SARU',
    status: 'Ongoing',
    rank: 7,
    isSigmaOriginal: true,
    genres: ['Supernatural', 'Sci-Fi', 'Action'],
    synopsis:
      'Momo Ayase yang percaya hantu dan Okarun yang terobsesi alien bertaruh membuktikan keyakinan masing-masing hingga terjebak dalam kekacauan okultisme dan UFO.',
    banner: '',
    poster: '',
    trailerUrl: 'https://www.youtube.com/watch?v=0XJxfbN36Uw',
    seasons: [
      {
        id: 'ddd-s1',
        seasonNumber: 1,
        name: 'Season 1',
        year: 2024,
        episodes: [
          {
            id: 'ddd-e1',
            number: 1,
            title: 'Begitulah Cinta Dimulai, Ya Kan?',
            duration: '24m',
            synopsis:
              'Momo pergi ke rumah sakit terbengkalai sementara Okarun mengunjungi terowongan angker.',
            thumbnail: '',
            sources: [],
          },
        ],
      },
    ],
  },
  {
    id: 'cyberpunk-edgerunners',
    malId: 42310,
    title: 'Cyberpunk: Edgerunners',
    japaneseTitle: 'サイバーパンク エッジランナーズ',
    type: 'Series',
    rating: '8.7',
    maturity: '18+',
    year: 2022,
    studio: 'Studio Trigger',
    status: 'Completed',
    rank: 8,
    isSigmaOriginal: true,
    genres: ['Sci-Fi', 'Thriller', 'Action'],
    synopsis:
      'Di Night City yang terobsesi dengan teknologi dan modifikasi tubuh, seorang anak jalanan bertahan hidup dengan menjadi tentara bayaran bayangan bernama Edgerunner.',
    banner: '',
    poster: '',
    trailerUrl: 'https://www.youtube.com/watch?v=JtqIas3bYhg',
    seasons: [
      {
        id: 'cp-s1',
        seasonNumber: 1,
        name: 'Season 1',
        year: 2022,
        episodes: [
          {
            id: 'cp-e1',
            number: 1,
            title: 'Let You Down',
            duration: '25m',
            synopsis:
              'David Martinez menghadapi kerasnya Akademi Arasaka dan menemukan implan militer Sandevistan.',
            thumbnail: '',
            sources: [],
          },
          {
            id: 'cp-e2',
            number: 2,
            title: 'Like a Boy',
            duration: '24m',
            synopsis:
              'David memasang Sandevistan di ripperdoc dan bertemu netrunner misterius bernama Lucy.',
            thumbnail: '',
            sources: [],
          },
        ],
      },
    ],
  },
  {
    id: 'black-clover',
    malId: 0,
    anilistId: 195604,
    title: 'Black Clover S2',
    japaneseTitle: 'ブラッククローバー 第2期',
    type: 'Series',
    rating: '8.8',
    maturity: '13+',
    year: 2026,
    studio: 'Studio Pierrot',
    status: 'Ongoing',
    rank: 9,
    isSigmaOriginal: true,
    genres: ['Action', 'Adventure', 'Dark Fantasy'],
    synopsis:
      'Asta dan para Ksatria Sihir Kerajaan Clover menyerbu Kerajaan Spade untuk menyelamatkan para kapten yang diculik Dark Triad di musim kedua yang sedang tayang.',
    banner: '',
    poster: '',
    trailerUrl: 'https://www.youtube.com/watch?v=ScKdFRBJhyY',
    seasons: [
      {
        id: 'bc-s2',
        seasonNumber: 2,
        name: 'Season 2 On-Going',
        year: 2026,
        episodes: [],
      },
    ],
  },
  {
    id: 'suzume',
    malId: 50594,
    title: 'Suzume',
    japaneseTitle: 'すずめの戸締まり',
    type: 'Movie',
    rating: '8.4',
    maturity: '13+',
    year: 2022,
    studio: 'CoMix Wave Films',
    status: 'Completed',
    rank: 10,
    isSigmaOriginal: true,
    genres: ['Adventure', 'Supernatural', 'Drama'],
    synopsis:
      'Suzume membantu seorang pemuda misterius menutup pintu-pintu gaib di seluruh Jepang yang melepaskan bencana gempa.',
    banner: '',
    poster: '',
    trailerUrl: 'https://www.youtube.com/watch?v=5pTcio2hZeE',
    seasons: [
      {
        id: 'sz-m1',
        seasonNumber: 1,
        name: 'Theatrical Movie',
        year: 2022,
        episodes: [
          {
            id: 'sz-e1',
            number: 1,
            title: 'Suzume (Full Movie)',
            duration: '2j 02m',
            synopsis:
              'Perjalanan melintasi Kyushu hingga Tokyo demi mengunci pintu bencana.',
            thumbnail: '',
            sources: [],
          },
        ],
      },
    ],
  },
];

const HISTORY_KEY = 'sigma_stream_history';
const MYLIST_KEY = 'sigma_stream_mylist';
const ARTWORK_CACHE_KEY = 'sigma_stream_artwork_cache_v4';
const DEFAULT_GENRES = [
  'Semua',
  'Action',
  'Dark Fantasy',
  'Supernatural',
  'Sci-Fi',
  'Thriller',
  'Adventure',
  'Drama',
];

type ArtworkMapEntry = {
  poster: string;
  banner: string;
  trailerUrl?: string;
};

function getArtworkCacheKey(item: MediaItem): string {
  if (item.anilistId && item.anilistId > 0) return `al:${item.anilistId}`;
  if (item.malId && item.malId > 0) return `mal:${item.malId}`;
  return `id:${item.id}`;
}

function applyArtworkMap(
  items: MediaItem[],
  artMap: Record<string, ArtworkMapEntry>
): MediaItem[] {
  return items.map((item) => {
    const apiData = artMap[getArtworkCacheKey(item)] || artMap[String(item.malId)];
    if (!apiData) return item;
    const realPoster = apiData.poster || item.poster;
    const realBanner = apiData.banner || realPoster || item.banner;
    return {
      ...item,
      poster: realPoster,
      banner: realBanner,
      trailerUrl: apiData.trailerUrl || item.trailerUrl,
      seasons: item.seasons.map((s) => ({
        ...s,
        episodes: s.episodes.map((ep, epIndex) => ({
          ...ep,
          thumbnail:
            ep.thumbnail ||
            getEpisodeFallbackThumbnail(item.id, ep.number, item.title, epIndex),
        })),
      })),
    };
  });
}

async function hydrateColoredAnimeArtwork(
  items: MediaItem[]
): Promise<MediaItem[]> {
  let currentItems = items;
  let cachedMap: Record<string, ArtworkMapEntry> = {};

  try {
    const cachedRaw = sessionStorage.getItem(ARTWORK_CACHE_KEY);
    if (cachedRaw) {
      cachedMap = JSON.parse(cachedRaw);
      if (Object.keys(cachedMap).length > 0) {
        currentItems = applyArtworkMap(currentItems, cachedMap);
      }
    }
  } catch {}

  const artMap: Record<string, ArtworkMapEntry> = { ...cachedMap };
  let updated = false;

  try {
    const missingAnilistItems = currentItems.filter(
      (i) =>
        i.anilistId &&
        i.anilistId > 0 &&
        (!artMap[`al:${i.anilistId}`] || !i.banner || !i.poster || !i.trailerUrl)
    );
    if (missingAnilistItems.length > 0) {
      const alIds = Array.from(
        new Set(missingAnilistItems.map((i) => i.anilistId as number))
      );
      const alQuery = `
        query ($ids: [Int]) {
          Page(perPage: 50) {
            media(id_in: $ids, type: ANIME) {
              id
              bannerImage
              coverImage {
                extraLarge
                large
              }
              trailer {
                id
                site
              }
            }
          }
        }
      `;
      for (let idx = 0; idx < alIds.length; idx += 50) {
        const chunk = alIds.slice(idx, idx + 50);
        const res = await fetch('https://graphql.anilist.co', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ query: alQuery, variables: { ids: chunk } }),
        });
        if (!res.ok) continue;
        const json = await res.json();
        const mediaList: Array<{
          id: number;
          bannerImage?: string;
          coverImage?: { extraLarge?: string; large?: string };
          trailer?: { id?: string; site?: string };
        }> = json?.data?.Page?.media || [];
        for (const m of mediaList) {
          const poster = m.coverImage?.extraLarge || m.coverImage?.large || '';
          const banner = m.bannerImage || '';
          const trailerUrl =
            m.trailer?.site?.toLowerCase() === 'youtube' && m.trailer?.id
              ? `https://www.youtube.com/watch?v=${m.trailer.id}`
              : undefined;
          if (poster || banner || trailerUrl) {
            artMap[`al:${m.id}`] = { poster, banner: banner || poster, trailerUrl };
            updated = true;
          }
        }
      }
    }

    const missingMalIds = Array.from(
      new Set(
        currentItems
          .filter(
            (i) =>
              !i.anilistId &&
              i.malId > 0 &&
              (!artMap[`mal:${i.malId}`] || !i.banner || !i.poster || !i.trailerUrl)
          )
          .map((i) => i.malId)
      )
    );

    for (let offset = 0; offset < missingMalIds.length; offset += 50) {
      const batchIds = missingMalIds.slice(offset, offset + 50);
      const query = `
        query ($ids: [Int]) {
          Page(perPage: 50) {
            media(idMal_in: $ids, type: ANIME) {
              idMal
              bannerImage
              coverImage {
                extraLarge
                large
              }
              trailer {
                id
                site
              }
            }
          }
        }
      `;
      const res = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ query, variables: { ids: batchIds } }),
      });
      if (res.ok) {
        const json = await res.json();
        const mediaList: Array<{
          idMal: number;
          bannerImage?: string;
          coverImage?: { extraLarge?: string; large?: string };
          trailer?: { id?: string; site?: string };
        }> = json?.data?.Page?.media || [];

        for (const m of mediaList) {
          const poster = m.coverImage?.extraLarge || m.coverImage?.large || '';
          const banner = m.bannerImage || poster;
          const trailerUrl =
            m.trailer?.site?.toLowerCase() === 'youtube' && m.trailer?.id
              ? `https://www.youtube.com/watch?v=${m.trailer.id}`
              : undefined;
          if (poster || banner || trailerUrl) {
            artMap[`mal:${m.idMal}`] = { poster, banner, trailerUrl };
            updated = true;
          }
        }
      }
    }

    const missingByTitle = currentItems
      .filter(
        (i) =>
          !i.anilistId &&
          (!i.malId || i.malId <= 0) &&
          !artMap[`id:${i.id}`] &&
          (!i.poster || !i.banner)
      )
      .slice(0, 35);

    if (missingByTitle.length > 0) {
      const aliases = missingByTitle
        .map(
          (_, idx) => `
          m${idx}: Media(search: $s${idx}, type: ANIME) {
            bannerImage
            coverImage {
              extraLarge
              large
            }
            trailer {
              id
              site
            }
          }
        `
        )
        .join('\n');

      const varDefs = missingByTitle.map((_, idx) => `$s${idx}: String`).join(', ');
      const variables: Record<string, string> = {};
      missingByTitle.forEach((item, idx) => {
        variables[`s${idx}`] = item.title
          .replace(/\b(subtitle indonesia|sub indo|bd|uncensored)\b/gi, '')
          .trim();
      });

      const titleQuery = `query (${varDefs}) { ${aliases} }`;
      const res = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ query: titleQuery, variables }),
      });
      if (res.ok) {
        const json = await res.json();
        const dataObj = json?.data || {};
        missingByTitle.forEach((item, idx) => {
          const m = dataObj[`m${idx}`];
          if (!m) return;
          const poster = m.coverImage?.extraLarge || m.coverImage?.large || '';
          const banner = m.bannerImage || poster;
          const trailerUrl =
            m.trailer?.site?.toLowerCase() === 'youtube' && m.trailer?.id
              ? `https://www.youtube.com/watch?v=${m.trailer.id}`
              : undefined;
          if (poster || banner || trailerUrl) {
            artMap[`id:${item.id}`] = { poster, banner, trailerUrl };
            updated = true;
          }
        });
      }
    }

    if (updated) {
      try {
        sessionStorage.setItem(ARTWORK_CACHE_KEY, JSON.stringify(artMap));
      } catch {}
    }
    return applyArtworkMap(currentItems, artMap);
  } catch {
    return applyArtworkMap(currentItems, artMap);
  }
}

type ParsedTrailer =
  | { kind: 'none' }
  | { kind: 'youtube'; youtubeId: string }
  | { kind: 'video'; videoUrl: string };

function formatVideoTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '00:00';
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = Math.floor(totalSeconds % 60);
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

function parseTrailerUrl(rawUrl?: string): ParsedTrailer {
  const url = rawUrl?.trim();
  if (!url) return { kind: 'none' };
  const ytMatch = url.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtube-nocookie\.com\/embed\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  if (ytMatch?.[1]) {
    return { kind: 'youtube', youtubeId: ytMatch[1] };
  }
  if (/^[a-zA-Z0-9_-]{11}$/.test(url)) {
    return { kind: 'youtube', youtubeId: url };
  }
  return { kind: 'video', videoUrl: url };
}

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  mute: () => void;
  unMute: () => void;
  setVolume: (vol: number) => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          videoId: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (event: { target: YTPlayerInstance }) => void;
            onStateChange?: (event: {
              data: number;
              target: YTPlayerInstance;
            }) => void;
            onError?: () => void;
          };
        }
      ) => YTPlayerInstance;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<void> | null = null;
function loadYouTubeIframeAPI(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve) => {
    const prevCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prevCallback?.();
      resolve();
    };
    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      document.head.appendChild(script);
    }
  });
  return ytApiPromise;
}

const jikanCache = new Map<number, string>();
let jikanQueueChain: Promise<void> = Promise.resolve();
function fetchJikanArtworkThrottled(malId: number): Promise<string | null> {
  if (!malId || malId <= 0) return Promise.resolve(null);
  const cached = jikanCache.get(malId);
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve) => {
    jikanQueueChain = jikanQueueChain.then(async () => {
      const again = jikanCache.get(malId);
      if (again) {
        resolve(again);
        return;
      }
      try {
        const res = await fetch(`https://api.jikan.moe/v4/anime/${malId}`);
        if (res.ok) {
          const data = await res.json();
          const jikanImg: string | undefined =
            data?.data?.images?.webp?.large_image_url ||
            data?.data?.images?.jpg?.large_image_url;
          if (jikanImg) {
            jikanCache.set(malId, jikanImg);
            resolve(jikanImg);
            await new Promise((r) => setTimeout(r, 380));
            return;
          }
        }
      } catch {}
      resolve(null);
      await new Promise((r) => setTimeout(r, 380));
    });
  });
}

interface ArtworkImageProps {
  src: string;
  alt: string;
  malId?: number;
  fallbackSrc?: string;
  className?: string;
}

function ArtworkImage({ src, alt, malId, fallbackSrc, className = '' }: ArtworkImageProps) {
  const [resolvedSrc, setResolvedSrc] = useState<string>(src || fallbackSrc || '');
  const [failed, setFailed] = useState<boolean>(false);
  const triedFallbackRef = useRef<boolean>(false);
  const triedJikanRef = useRef<boolean>(false);

  const attemptFallback = async () => {
    if (
      fallbackSrc &&
      fallbackSrc !== resolvedSrc &&
      !triedFallbackRef.current
    ) {
      triedFallbackRef.current = true;
      setResolvedSrc(fallbackSrc);
      setFailed(false);
      return;
    }
    if (!triedJikanRef.current && malId && malId > 0) {
      triedJikanRef.current = true;
      const jikanImg = await fetchJikanArtworkThrottled(malId);
      if (jikanImg && jikanImg !== resolvedSrc) {
        setResolvedSrc(jikanImg);
        setFailed(false);
        return;
      }
    }
    setFailed(true);
  };

  useEffect(() => {
    triedFallbackRef.current = false;
    triedJikanRef.current = false;
    if (src) {
      setResolvedSrc(src);
      setFailed(false);
    } else if (fallbackSrc) {
      setResolvedSrc(fallbackSrc);
      setFailed(false);
    } else if (malId && malId > 0) {
      void attemptFallback();
    } else {
      setFailed(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, fallbackSrc, malId]);

  if (failed || !resolvedSrc) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center p-3 pt-10 text-center bg-gradient-to-br from-zinc-800 via-zinc-900 to-black">
        <span className="text-xs font-black tracking-widest text-white/45 mb-1">
          [ Σ ]
        </span>
        <span className="text-[11px] font-bold text-zinc-200 line-clamp-2 px-2">
          {alt}
        </span>
      </div>
    );
  }
  return (
    <img
      src={resolvedSrc}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={() => setFailed(false)}
      onError={() => void attemptFallback()}
      className={className}
    />
  );
}

interface CarouselRowProps {
  title: string;
  subtitle?: string;
  items: MediaItem[];
  isTop10?: boolean;
  myListIds: string[];
  onToggleMyList: (id: string) => void;
  onPlay: (item: MediaItem) => void;
  onOpenDetail: (item: MediaItem) => void;
}

function NetflixCarouselRow({
  title,
  subtitle,
  items,
  isTop10 = false,
  myListIds,
  onToggleMyList,
  onPlay,
  onOpenDetail,
}: CarouselRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  if (items.length === 0) return null;
  const slideRow = (direction: 'left' | 'right') => {
    if (!rowRef.current) return;
    const distance = Math.round(rowRef.current.clientWidth * 0.78);
    rowRef.current.scrollBy({
      left: direction === 'left' ? -distance : distance,
      behavior: 'smooth',
    });
  };
  return (
    <section className="relative group/row py-3 select-none">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-10 mb-2.5 flex items-baseline justify-between">
        <div className="flex items-baseline gap-3">
          <h2 className="text-base sm:text-xl font-bold tracking-tight text-white">
            {title}
          </h2>
          {subtitle && (
            <span className="hidden sm:inline text-xs text-zinc-400 font-medium">
              {subtitle}
            </span>
          )}
        </div>
        <span className="text-[11px] font-medium text-zinc-500 group-hover/row:text-zinc-200 transition-colors">
          Jelajahi Semua ›
        </span>
      </div>
      <div className="relative max-w-[1440px] mx-auto">
        <button
          onClick={() => slideRow('left')}
          aria-label="Geser Kiri"
          className="hidden md:flex items-center justify-center absolute left-1 top-1/2 -translate-y-1/2 z-30 w-11 h-36 rounded-xl bg-black/70 hover:bg-white hover:text-black text-white border border-white/15 backdrop-blur-xl opacity-0 group-hover/row:opacity-100 transition-all duration-300 cursor-pointer shadow-2xl"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
        <div
          ref={rowRef}
          className="flex items-stretch gap-3 sm:gap-4 overflow-x-auto no-scrollbar px-4 sm:px-10 py-3 scroll-smooth"
        >
          {items.map((item, idx) => {
            const inMyList = myListIds.includes(item.id);
            const rankNumber = idx + 1;
            const totalEpisodes =
              item.totalEpisodes ||
              item.seasons.reduce((acc, s) => acc + s.episodes.length, 0);
            return (
              <div
                key={item.id}
                className={`group/card relative flex-none transition-all duration-300 ease-out hover:scale-[1.06] hover:z-20 ${
                  isTop10
                    ? 'w-[214px] sm:w-[258px] flex items-end'
                    : 'w-[155px] sm:w-[195px]'
                }`}
              >
                {isTop10 && (
                  <span
                    style={{
                      WebkitTextStroke: '2px rgba(255,255,255,0.45)',
                      color: 'rgba(10,10,10,0.9)',
                    }}
                    className={`select-none flex-none text-right font-black leading-[0.84] pr-2 -mr-2.5 z-0 overflow-visible transition-transform duration-300 group-hover/card:scale-105 ${
                      rankNumber >= 10
                        ? 'w-[84px] sm:w-[104px] text-[76px] sm:text-[98px] tracking-[-0.08em]'
                        : 'w-[84px] sm:w-[104px] text-[102px] sm:text-[126px] tracking-tighter'
                    }`}
                  >
                    {rankNumber}
                  </span>
                )}
                <div
                  onClick={() => onOpenDetail(item)}
                  className={`relative z-10 overflow-hidden rounded-xl bg-zinc-900 border border-white/10 group-hover/card:border-white/50 shadow-xl group-hover/card:shadow-[0_14px_38px_rgba(0,0,0,0.9)] transition-all duration-300 cursor-pointer ${
                    isTop10 ? 'w-[138px] sm:w-[164px] flex-none' : 'w-full'
                  }`}
                >
                  <div className="aspect-[2/3] w-full overflow-hidden bg-zinc-900 relative">
                    <ArtworkImage
                      src={item.poster}
                      fallbackSrc={item.banner}
                      alt={item.title}
                      malId={item.malId}
                      className="w-full h-full object-cover object-center transition-transform duration-500 group-hover/card:scale-110"
                    />
                    {item.isSigmaOriginal && (
                      <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/80 backdrop-blur-md border border-white/20 text-[9px] font-black tracking-widest text-white uppercase">
                        {item.type === 'Movie' ? 'Σ MOVIE' : 'Σ SERIES'}
                      </span>
                    )}
                    <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-black/75 backdrop-blur-md border border-white/15 text-[10px] font-bold text-white">
                      ★ {item.rating}
                    </span>
                    <div className="absolute inset-0 bg-gradient-to-t from-black via-black/65 to-transparent opacity-0 group-hover/card:opacity-100 transition-opacity duration-300 flex flex-col justify-end p-3">
                      <div className="flex items-center justify-between gap-1.5 mb-2">
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onPlay(item);
                            }}
                            title="Putar Sekarang"
                            className="w-8 h-8 rounded-full bg-white text-black hover:bg-zinc-200 flex items-center justify-center transition transform active:scale-90 cursor-pointer shadow-md"
                          >
                            <Play className="w-4 h-4 fill-black ml-0.5" />
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleMyList(item.id);
                            }}
                            title={
                              inMyList ? 'Hapus dari Daftar Saya' : 'Tambah ke Daftar Saya'
                            }
                            className="w-8 h-8 rounded-full bg-black/75 hover:bg-white/20 text-white border border-white/40 flex items-center justify-center transition cursor-pointer"
                          >
                            {inMyList ? (
                              <Check className="w-4 h-4" />
                            ) : (
                              <Plus className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenDetail(item);
                          }}
                          title="Detail & Episode"
                          className="w-8 h-8 rounded-full bg-black/75 hover:bg-white/20 text-white border border-white/40 flex items-center justify-center transition cursor-pointer"
                        >
                          <Info className="w-4 h-4" />
                        </button>
                      </div>
                      <h3 className="text-xs font-bold text-white truncate">
                        {item.title}
                      </h3>
                      <div className="flex items-center gap-1.5 text-[10px] text-zinc-300 mt-0.5">
                        <span>{item.year}</span>
                        <span>•</span>
                        <span>
                          {item.type === 'Movie' ? 'Movie' : `${totalEpisodes} Eps`}
                        </span>
                      </div>
                    {item.status === 'Ongoing' && item.airingSchedule && (
                      <p className="text-[10px] font-semibold text-emerald-300 truncate mt-0.5">
                        Update: {item.airingSchedule}
                      </p>
                    )}
                    <p className="text-[10px] text-zinc-400 truncate mt-0.5">
                      {item.genres.slice(0, 2).join(' • ')}
                    </p>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <button
          onClick={() => slideRow('right')}
          aria-label="Geser Kanan"
          className="hidden md:flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 z-30 w-11 h-36 rounded-xl bg-black/70 hover:bg-white hover:text-black text-white border border-white/15 backdrop-blur-xl opacity-0 group-hover/row:opacity-100 transition-all duration-300 cursor-pointer shadow-2xl"
        >
          <ChevronRight className="w-6 h-6" />
        </button>
      </div>
    </section>
  );
}

function Rewind10Icon({ className = 'w-7 h-7' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <text
        x="12"
        y="15.2"
        textAnchor="middle"
        fill="currentColor"
        stroke="none"
        fontSize="7.4"
        fontWeight="800"
        fontFamily="system-ui, sans-serif"
      >
        10
      </text>
    </svg>
  );
}

function Forward10Icon({ className = 'w-7 h-7' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <text
        x="12"
        y="15.2"
        textAnchor="middle"
        fill="currentColor"
        stroke="none"
        fontSize="7.4"
        fontWeight="800"
        fontFamily="system-ui, sans-serif"
      >
        10
      </text>
    </svg>
  );
}

function AspectFillIcon({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <rect x="2" y="4" width="20" height="16" rx="2.5" />
      <path d="M6 10V8h2" />
      <path d="M18 14v2h-2" />
    </svg>
  );
}

interface SkipTimes {
  introStart?: number;
  introEnd?: number;
  outroStart?: number;
  outroEnd?: number;
}

interface CinemaVideoPlayerProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  streamCandidates: string[];
  poster?: string;
  quality: StreamQuality;
  availableQualities: StreamQuality[];
  resumeAtSec: number;
  skipTimes?: SkipTimes | null;
  hasPrevEpisode: boolean;
  hasNextEpisode: boolean;
  onPrevEpisode: () => void;
  onNextEpisode: () => void;
  onSelectQuality: (q: StreamQuality) => void;
  onTimeUpdate: () => void;
  onEnded: () => void;
  onAllSourcesFailed: () => void;
}

const PLAYBACK_SPEEDS = [1, 1.25, 1.5, 2, 0.75];

function CinemaVideoPlayer({
  videoRef,
  streamCandidates,
  poster,
  quality,
  availableQualities,
  resumeAtSec,
  skipTimes,
  hasPrevEpisode,
  hasNextEpisode,
  onPrevEpisode,
  onNextEpisode,
  onSelectQuality,
  onTimeUpdate,
  onEnded,
  onAllSourcesFailed,
}: CinemaVideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const [candidateIdx, setCandidateIdx] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [bufferedEnd, setBufferedEnd] = useState<number>(0);
  const [isFillMode, setIsFillMode] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [speedIdx, setSpeedIdx] = useState<number>(0);
  const [showHud, setShowHud] = useState<boolean>(true);
  const [qualityMenuOpen, setQualityMenuOpen] = useState<boolean>(false);
  const activeSrc = streamCandidates[candidateIdx] || '';
  const isHlsSource =
    /\.m3u8(\?|#|%3F|%23|&|$)/i.test(activeSrc) ||
    /\/api\/proxy\?.*m3u8/i.test(activeSrc);
  const playbackSpeed = PLAYBACK_SPEEDS[speedIdx] || 1;
  const shortQualityLabel = quality.split(' ')[0];
  const showSkipIntro = Boolean(
    skipTimes?.introStart !== undefined &&
      skipTimes?.introEnd !== undefined &&
      currentTime >= skipTimes.introStart &&
      currentTime < skipTimes.introEnd
  );
  const showSkipOutro = Boolean(
    !showSkipIntro &&
      skipTimes?.outroStart !== undefined &&
      skipTimes?.outroEnd !== undefined &&
      currentTime >= skipTimes.outroStart &&
      currentTime < skipTimes.outroEnd
  );

  const resetAutoHideTimer = () => {
    setShowHud(true);
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
    }
    hideTimerRef.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused && !qualityMenuOpen) {
        setShowHud(false);
      }
    }, 3200);
  };

  const streamCandidatesKey = streamCandidates.join('|');
  const onAllSourcesFailedRef = useRef(onAllSourcesFailed);
  onAllSourcesFailedRef.current = onAllSourcesFailed;

  useEffect(() => {
    setCandidateIdx(0);
    setCurrentTime(0);
    setDuration(0);
    setBufferedEnd(0);
    setShowHud(true);
  }, [streamCandidatesKey]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeSrc) return;
    if (!isHlsSource) return;
    if (!Hls.isSupported()) {
      video.src = activeSrc;
      video.play().catch(() => {});
      return;
    }

    const hls = new Hls({ enableWorker: true, lowLatencyMode: false });
    hls.loadSource(activeSrc);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.play().catch(() => {});
    });
    hls.on(Hls.Events.ERROR, (_evt, data) => {
      if (data?.fatal) {
        if (candidateIdx + 1 < streamCandidates.length) {
          setCandidateIdx((prev) => prev + 1);
        } else {
          onAllSourcesFailedRef.current();
        }
      }
    });
    return () => {
      hls.destroy();
    };
  }, [activeSrc, isHlsSource, candidateIdx, streamCandidates.length]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, []);

  const togglePlayPause = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => {});
    } else {
      vid.pause();
    }
    resetAutoHideTimer();
  };

  const seekBySeconds = (delta: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    const maxDur = Number.isFinite(vid.duration) ? vid.duration : 0;
    const nextTime = Math.min(Math.max(0, vid.currentTime + delta), maxDur || 99999);
    vid.currentTime = nextTime;
    setCurrentTime(nextTime);
    resetAutoHideTimer();
  };

  const handleScrub = (e: React.ChangeEvent<HTMLInputElement>) => {
    const vid = videoRef.current;
    const nextVal = Number.parseFloat(e.target.value);
    setCurrentTime(nextVal);
    if (vid && Number.isFinite(nextVal)) {
      vid.currentTime = nextVal;
    }
    resetAutoHideTimer();
  };

  const cyclePlaybackSpeed = () => {
    const nextIdx = (speedIdx + 1) % PLAYBACK_SPEEDS.length;
    setSpeedIdx(nextIdx);
    if (videoRef.current) {
      videoRef.current.playbackRate = PLAYBACK_SPEEDS[nextIdx];
    }
    resetAutoHideTimer();
  };

  const togglePictureInPicture = async () => {
    const vid = videoRef.current;
    if (!vid) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await vid.requestPictureInPicture();
      }
    } catch {}
    resetAutoHideTimer();
  };

  const toggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      const vid = videoRef.current as
        | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
        | null;
      vid?.webkitEnterFullscreen?.();
    }
    resetAutoHideTimer();
  };

  const playedPercent = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPercent = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;

  return (
    <div
      ref={containerRef}
      onMouseMove={resetAutoHideTimer}
      onClick={() => {
        if (qualityMenuOpen) {
          setQualityMenuOpen(false);
          return;
        }
        setShowHud((prev) => {
          const next = !prev;
          if (next) resetAutoHideTimer();
          return next;
        });
      }}
      className="relative w-full h-full bg-black select-none overflow-hidden group"
    >
      <video
        ref={videoRef}
        key={activeSrc}
        src={isHlsSource ? undefined : activeSrc || undefined}
        poster={poster}
        autoPlay
        playsInline
        controls={false}
        muted={isMuted}
        onLoadedMetadata={() => {
          const vid = videoRef.current;
          if (!vid) return;
          setDuration(vid.duration || 0);
          vid.playbackRate = playbackSpeed;
          if (resumeAtSec > 0 && resumeAtSec < (vid.duration || Infinity)) {
            vid.currentTime = resumeAtSec;
            setCurrentTime(resumeAtSec);
          }
        }}
        onPlay={() => {
          setIsPlaying(true);
          resetAutoHideTimer();
        }}
        onPause={() => {
          setIsPlaying(false);
          setShowHud(true);
        }}
        onTimeUpdate={() => {
          const vid = videoRef.current;
          if (vid) {
            setCurrentTime(vid.currentTime || 0);
            if (vid.duration) setDuration(vid.duration);
            if (vid.buffered && vid.buffered.length > 0) {
              setBufferedEnd(vid.buffered.end(vid.buffered.length - 1));
            }
          }
          onTimeUpdate();
        }}
        onEnded={onEnded}
        onError={() => {
          if (candidateIdx + 1 < streamCandidates.length) {
            setCandidateIdx((prev) => prev + 1);
          } else {
            onAllSourcesFailed();
          }
        }}
        className={`w-full h-full bg-black transition-all duration-300 ${
          isFillMode ? 'object-cover' : 'object-contain'
        }`}
      />
      {(showSkipIntro || showSkipOutro) && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute bottom-16 sm:bottom-20 right-4 sm:right-6 z-30"
        >
          {showSkipIntro && skipTimes?.introEnd !== undefined && (
            <button
              type="button"
              onClick={() => {
                if (videoRef.current && skipTimes.introEnd !== undefined) {
                  videoRef.current.currentTime = skipTimes.introEnd;
                  setCurrentTime(skipTimes.introEnd);
                }
              }}
              className="px-4 py-2 rounded-lg bg-white text-black font-bold text-xs sm:text-sm tracking-wide shadow-[0_6px_24px_rgba(0,0,0,0.65)] hover:bg-zinc-200 active:scale-95 transition cursor-pointer"
            >
              Skip Intro
            </button>
          )}
          {showSkipOutro && (
            <button
              type="button"
              onClick={() => {
                if (hasNextEpisode) {
                  onNextEpisode();
                } else if (videoRef.current && skipTimes?.outroEnd !== undefined) {
                  videoRef.current.currentTime = skipTimes.outroEnd;
                  setCurrentTime(skipTimes.outroEnd);
                }
              }}
              className="px-4 py-2 rounded-lg bg-white text-black font-bold text-xs sm:text-sm tracking-wide shadow-[0_6px_24px_rgba(0,0,0,0.65)] hover:bg-zinc-200 active:scale-95 transition cursor-pointer"
            >
              {hasNextEpisode ? 'Next Episode' : 'Skip Outro'}
            </button>
          )}
        </div>
      )}
      <div
        className={`absolute inset-0 flex flex-col justify-between p-3 sm:p-5 bg-gradient-to-t from-black/85 via-black/30 to-black/60 transition-opacity duration-300 ${
          showHud || !isPlaying
            ? 'opacity-100 pointer-events-auto'
            : 'opacity-0 pointer-events-none'
        }`}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="flex items-center justify-between gap-2"
        >
          <button
            type="button"
            onClick={() => {
              setIsMuted((prev) => !prev);
              resetAutoHideTimer();
            }}
            aria-label={isMuted ? 'Nyalakan Suara' : 'Bisukan Suara'}
            className="w-9 h-9 rounded-full bg-black/45 hover:bg-white/20 text-white flex items-center justify-center transition cursor-pointer"
          >
            {isMuted ? (
              <VolumeX className="w-4 h-4" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>
          <div className="flex items-center gap-3 sm:gap-4 text-white">
            <button
              type="button"
              onClick={togglePictureInPicture}
              title="Picture-in-Picture"
              aria-label="Picture in Picture"
              className="p-1.5 rounded-lg hover:bg-white/15 transition cursor-pointer"
            >
              <PictureInPicture2 className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setIsFillMode((prev) => !prev);
                resetAutoHideTimer();
              }}
              title={isFillMode ? 'Mode Fit (Asli)' : 'Mode Fill (Penuh)'}
              className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-white/15 text-xs sm:text-sm font-bold tracking-tight transition cursor-pointer"
            >
              <AspectFillIcon className="w-5 h-5" />
              <span>{isFillMode ? 'Fit' : 'Fill'}</span>
            </button>
            <button
              type="button"
              onClick={toggleFullscreen}
              title="Layar Penuh"
              aria-label="Layar Penuh"
              className="p-1.5 rounded-lg hover:bg-white/15 transition cursor-pointer"
            >
              {isFullscreen ? (
                <Minimize2 className="w-5 h-5" />
              ) : (
                <Maximize2 className="w-5 h-5" />
              )}
            </button>
          </div>
        </div>
        <div
          onClick={(e) => e.stopPropagation()}
          className="flex items-center justify-center gap-5 sm:gap-9 my-auto"
        >
          <button
            type="button"
            disabled={!hasPrevEpisode}
            onClick={onPrevEpisode}
            aria-label="Episode Sebelumnya"
            className={`p-2 rounded-full transition ${
              hasPrevEpisode
                ? 'text-white hover:bg-white/15 active:scale-90 cursor-pointer'
                : 'text-white/30 cursor-not-allowed'
            }`}
          >
            <SkipBack className="w-6 h-6 sm:w-7 sm:h-7 fill-current" />
          </button>
          <button
            type="button"
            onClick={() => seekBySeconds(-10)}
            aria-label="Mundur 10 Detik"
            className="p-2 rounded-full text-white hover:bg-white/15 active:scale-90 transition cursor-pointer"
          >
            <Rewind10Icon className="w-7 h-7 sm:w-8 sm:h-8" />
          </button>
          <button
            type="button"
            onClick={togglePlayPause}
            aria-label={isPlaying ? 'Jeda' : 'Putar'}
            className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-white hover:bg-zinc-100 text-black flex items-center justify-center shadow-[0_8px_30px_rgba(0,0,0,0.65)] active:scale-95 transition cursor-pointer"
          >
            {isPlaying ? (
              <div className="flex items-center gap-1.5">
                <span className="w-1.5 h-5 sm:h-6 rounded-sm bg-black" />
                <span className="w-1.5 h-5 sm:h-6 rounded-sm bg-black" />
              </div>
            ) : (
              <Play className="w-6 h-6 sm:w-7 sm:h-7 fill-black ml-1" />
            )}
          </button>
          <button
            type="button"
            onClick={() => seekBySeconds(10)}
            aria-label="Maju 10 Detik"
            className="p-2 rounded-full text-white hover:bg-white/15 active:scale-90 transition cursor-pointer"
          >
            <Forward10Icon className="w-7 h-7 sm:w-8 sm:h-8" />
          </button>
          <button
            type="button"
            disabled={!hasNextEpisode}
            onClick={onNextEpisode}
            aria-label="Episode Berikutnya"
            className={`p-2 rounded-full transition ${
              hasNextEpisode
                ? 'text-white hover:bg-white/15 active:scale-90 cursor-pointer'
                : 'text-white/30 cursor-not-allowed'
            }`}
          >
            <SkipForward className="w-6 h-6 sm:w-7 sm:h-7 fill-current" />
          </button>
        </div>
        <div onClick={(e) => e.stopPropagation()} className="space-y-2">
          <div className="flex items-center justify-between text-xs sm:text-sm font-bold text-white">
            <span className="tabular-nums tracking-tight drop-shadow">
              {formatVideoTime(currentTime)} / {formatVideoTime(duration)}
            </span>
            <div className="relative flex items-center gap-3.5 sm:gap-5">
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setQualityMenuOpen((prev) => !prev);
                    resetAutoHideTimer();
                  }}
                  className="px-2 py-0.5 rounded hover:bg-white/15 font-extrabold tracking-tight transition cursor-pointer"
                >
                  {shortQualityLabel}
                </button>
                {qualityMenuOpen && (
                  <div className="absolute right-0 bottom-8 w-32 rounded-xl bg-zinc-950/95 backdrop-blur-xl border border-white/20 p-1 shadow-2xl z-30">
                    {availableQualities.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => {
                          onSelectQuality(q);
                          setQualityMenuOpen(false);
                        }}
                        className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          q === quality
                            ? 'bg-white text-black'
                            : 'text-zinc-300 hover:bg-white/10'
                        }`}
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={cyclePlaybackSpeed}
                title="Ubah Kecepatan Putar"
                className="px-2 py-0.5 rounded hover:bg-white/15 font-extrabold tracking-tight transition cursor-pointer"
              >
                {playbackSpeed}x
              </button>
            </div>
          </div>
          <div className="relative w-full h-5 flex items-center group/scrub touch-none">
            <div className="w-full h-1.5 rounded-full bg-white/30 overflow-hidden relative">
              <div
                style={{ width: `${bufferedPercent}%` }}
                className="absolute inset-y-0 left-0 bg-white/35 rounded-full"
              />
              <div
                style={{ width: `${playedPercent}%` }}
                className="absolute inset-y-0 left-0 bg-red-600 rounded-full"
              />
            </div>
            <div
              style={{ left: `calc(${playedPercent}% - 6px)` }}
              className="pointer-events-none absolute w-3 h-3 sm:w-3.5 sm:h-3.5 rounded-full bg-red-600 shadow-[0_0_10px_rgba(220,38,38,0.9)] transition-transform group-hover/scrub:scale-125"
            />
            <input
              type="range"
              min={0}
              max={duration || 100}
              step={0.1}
              value={currentTime}
              onChange={handleScrub}
              aria-label="Timeline Video"
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function parseReleaseYear(item: MediaItem): number {
  const raw = String(item.year || "").match(/\b(19|20)\d{2}\b/);
  return raw ? Number(raw[0]) : 2000;
}

function getRecommendationScore(item: MediaItem, views: number): number {
  const year = parseReleaseYear(item);
  const age = Math.max(0, new Date().getFullYear() - year);
  const freshnessScore = Math.max(0, 100 - age * 18);
  const ratingScore = (Number.parseFloat(item.rating) || 0) * 6;
  const viewScore = Math.min(views * 2, 40);
  const statusBonus = /ongoing|airing/i.test(String(item.status || "")) ? 25 : 0;
  return freshnessScore + ratingScore + viewScore + statusBonus;
}

export default function App() {
  const [catalog, setCatalog] = useState<MediaItem[]>(INITIAL_CATALOG);
  const [viewCounts, setViewCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    fetch("/api/views")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.views && typeof d.views === "object") setViewCounts(d.views);
      })
      .catch(() => {});
  }, []);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(true);
  const [activeNav, setActiveNav] = useState<NavCategory>('Beranda');
  const [selectedGenre, setSelectedGenre] = useState<string>('Semua');
  const [isScrolled, setIsScrolled] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [notifOpen, setNotifOpen] = useState<boolean>(false);
  const [hasUnreadNotif, setHasUnreadNotif] = useState<boolean>(true);
  const [historyOpen, setHistoryOpen] = useState<boolean>(false);
  const [heroMuted, setHeroMuted] = useState<boolean>(true);
  const [heroSlideIdx, setHeroSlideIdx] = useState<number>(0);
  const [heroPaused, setHeroPaused] = useState<boolean>(false);
  const [bannerDelayElapsed, setBannerDelayElapsed] = useState<boolean>(false);
  const [heroVideoReady, setHeroVideoReady] = useState<boolean>(false);
  const [heroYtPlaying, setHeroYtPlaying] = useState<boolean>(false);
  const [heroScrolledPast, setHeroScrolledPast] = useState<boolean>(false);
  const [detailMediaId, setDetailMediaId] = useState<string | null>(null);
  const [selectedDetailSeasonIdx, setSelectedDetailSeasonIdx] = useState<number>(0);
  const [selectedServerIdx, setSelectedServerIdx] = useState<number>(0);
  const [serverSourceFilter, setServerSourceFilter] = useState<
    'ALL' | 'MUSE' | 'NONTONANIME' | 'ANOBOY' | 'OTAKUDESU' | 'SAMEHADAKU'
  >('ALL');
  const [officialLinksByMalId, setOfficialLinksByMalId] = useState<
    Record<number, OfficialLink[]>
  >({});
  const [loadingEpisodesFor, setLoadingEpisodesFor] = useState<string | null>(null);
  const [qualityWarning, setQualityWarning] = useState<string | null>(null);
  const [playerState, setPlayerState] = useState<{
    mediaId: string;
    seasonIndex: number;
    episodeIndex: number;
    quality: StreamQuality;
    resumeAtSec: number;
  } | null>(null);

  const loadedEpisodeIdsRef = useRef<Set<string>>(new Set());
  const notifRef = useRef<HTMLDivElement>(null);
  const heroVideoRef = useRef<HTMLVideoElement>(null);
  const ytContainerRef = useRef<HTMLDivElement>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const ytPlayingSinceRef = useRef<number | null>(null);
  const heroMutedRef = useRef<boolean>(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  heroMutedRef.current = heroMuted;

  const [myListIds, setMyListIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(MYLIST_KEY);
      return saved ? JSON.parse(saved) : ['jujutsu-kaisen', 'ore-dake-level-up-na-ken'];
    } catch {
      return ['jujutsu-kaisen', 'ore-dake-level-up-na-ken'];
    }
  });

  const [watchHistory, setWatchHistory] = useState<WatchHistoryItem[]>(() => {
    try {
      const saved = localStorage.getItem(HISTORY_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const catalogRef = useRef<MediaItem[]>(catalog);
  useEffect(() => {
    catalogRef.current = catalog;
  }, [catalog]);
  const pendingEpisodeRequestsRef = useRef(new Map());

  const ensureEpisodesLoaded = useCallback(
    async (mediaId: string): Promise<MediaItem | null> => {
      if (!mediaId) return null;
      if (loadedEpisodeIdsRef.current.has(mediaId)) {
        return catalogRef.current.find((m) => m.id === mediaId) || null;
      }

      const existingReq = pendingEpisodeRequestsRef.current.get(mediaId);
      if (existingReq) {
        return existingReq;
      }

      const req = (async () => {
        setLoadingEpisodesFor(mediaId);
        try {
          const epJson = await fetchFirstJson<ExternalEpisodeJsonFile>([
            `/api/episodes/${mediaId}`,
            `/episodes/${mediaId}.json`,
          ]);
          if (epJson) {
            loadedEpisodeIdsRef.current.add(mediaId);
          }

          if (epJson && Array.isArray(epJson.episodes) && epJson.episodes.length > 0) {
            let updatedMedia: MediaItem | null = null;
            setCatalog((prev) => {
              const next = mergeExternalEpisodesIntoMedia(prev, mediaId, epJson);
              updatedMedia = next.find((m) => m.id === mediaId) || null;
              return next;
            });
            return updatedMedia;
          }
          return catalogRef.current.find((m) => m.id === mediaId) || null;
        } finally {
          pendingEpisodeRequestsRef.current.delete(mediaId);
          setLoadingEpisodesFor((prev) => (prev === mediaId ? null : prev));
        }
      })();

      pendingEpisodeRequestsRef.current.set(mediaId, req);
      return req;
    },
    []
  );

  useEffect(() => {
    let active = true;
    const loadCatalog = async () => {
      const externalCatalog = await fetchFirstJson<ExternalCatalogEntry[]>([
        '/api/catalog',
        '/catalog.json',
      ]);
      let currentCatalog = Array.isArray(externalCatalog)
        ? mergeCatalogEntries(externalCatalog, INITIAL_CATALOG)
        : INITIAL_CATALOG;

      if (active) {
        setCatalog(currentCatalog);
        window.setTimeout(() => {
          if (active) setIsRefreshing(false);
        }, 500);
      }

      const hydrated = await hydrateColoredAnimeArtwork(currentCatalog);
      if (active) {
        setCatalog(hydrated);
      }
    };
    loadCatalog();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (detailMediaId) {
      ensureEpisodesLoaded(detailMediaId);
    }
  }, [detailMediaId, ensureEpisodesLoaded]);

  useEffect(() => {
    const onScroll = () => {
      setIsScrolled(window.scrollY > 24);
      setHeroScrolledPast(window.scrollY > 520);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (playerState) {
        setPlayerState(null);
      } else if (detailMediaId) {
        setDetailMediaId(null);
      } else if (historyOpen) {
        setHistoryOpen(false);
      } else if (notifOpen) {
        setNotifOpen(false);
      } else if (searchOpen || searchQuery) {
        setSearchOpen(false);
        setSearchQuery('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [playerState, detailMediaId, historyOpen, notifOpen, searchOpen, searchQuery]);

  useEffect(() => {
    const hasOverlay = Boolean(playerState || detailMediaId || historyOpen);
    document.body.style.overflow = hasOverlay ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [playerState, detailMediaId, historyOpen]);

  useEffect(() => {
    if (!notifOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [notifOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(watchHistory));
    } catch {}
  }, [watchHistory]);

  useEffect(() => {
    try {
      localStorage.setItem(MYLIST_KEY, JSON.stringify(myListIds));
    } catch {}
  }, [myListIds]);

  useEffect(() => {
    if (!qualityWarning) return;
    const timer = window.setTimeout(() => setQualityWarning(null), 4000);
    return () => window.clearTimeout(timer);
  }, [qualityWarning]);

  const toggleMyList = (id: string) => {
    setMyListIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [id, ...prev]
    );
  };

  const removeHistoryItem = (mediaId: string) => {
    setWatchHistory((prev) => prev.filter((item) => item.mediaId !== mediaId));
  };

  const clearAllHistory = () => {
    setWatchHistory([]);
  };

  const detailItem = useMemo(
    () => catalog.find((m) => m.id === detailMediaId) || null,
    [catalog, detailMediaId]
  );

  const activePlayerMedia = useMemo(
    () =>
      playerState ? catalog.find((m) => m.id === playerState.mediaId) || null : null,
    [catalog, playerState]
  );

  useEffect(() => {
    const targetMalId = detailItem?.malId || activePlayerMedia?.malId || 0;
    if (!targetMalId || targetMalId <= 0) return;
    if (officialLinksByMalId[targetMalId]) return;

    let cancelled = false;
    fetchOfficialStreamingLinks(targetMalId).then((links) => {
      if (!cancelled) {
        setOfficialLinksByMalId((prev) => ({ ...prev, [targetMalId]: links }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [detailItem?.malId, activePlayerMedia?.malId, officialLinksByMalId]);

  const startPlayback = async (
    media: MediaItem,
    seasonIndex = 0,
    episodeIndex = 0,
    requestedQuality: StreamQuality = '1080p FHD',
    resumeAtSec = 0
  ) => {
    fetch(`/api/views/${encodeURIComponent(media.id)}`, { method: "POST" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && typeof d.count === "number") {
          setViewCounts((prev) => ({ ...prev, [media.id]: d.count }));
        }
      })
      .catch(() => {});
    const resolvedMedia = (await ensureEpisodesLoaded(media.id)) || media;
    const safeSeasonIdx = Math.min(
      seasonIndex,
      Math.max(0, resolvedMedia.seasons.length - 1)
    );
    const season = resolvedMedia.seasons[safeSeasonIdx];
    const safeEpIdx = Math.min(episodeIndex, Math.max(0, season.episodes.length - 1));
    const episode = season.episodes[safeEpIdx];

    const rankedIndices = rankSourceIndices(episode.sources, requestedQuality);
    const initialSrvIdx = rankedIndices[0] ?? 0;
    const initialSource = episode.sources[initialSrvIdx];
    const effectiveQuality: StreamQuality = initialSource?.quality || requestedQuality;

    setDetailMediaId(null);
    setHistoryOpen(false);
    setQualityWarning(null);
    setServerSourceFilter('ALL');
    setSelectedServerIdx(initialSrvIdx);
    setPlayerState({
      mediaId: resolvedMedia.id,
      seasonIndex: safeSeasonIdx,
      episodeIndex: safeEpIdx,
      quality: effectiveQuality,
      resumeAtSec,
    });

    setWatchHistory((prev) => {
      const existingSameEp = prev.find(
        (h) =>
          h.mediaId === resolvedMedia.id &&
          h.seasonIndex === safeSeasonIdx &&
          h.episodeIndex === safeEpIdx
      );
      const filtered = prev.filter((h) => h.mediaId !== resolvedMedia.id);
      const entry: WatchHistoryItem = {
        mediaId: resolvedMedia.id,
        title: resolvedMedia.title,
        banner: resolvedMedia.banner,
        seasonIndex: safeSeasonIdx,
        episodeIndex: safeEpIdx,
        episodeNumber: episode.number,
        episodeTitle: episode.title,
        quality: effectiveQuality,
        progressPercent: existingSameEp ? existingSameEp.progressPercent : 5,
        currentTimeSec: resumeAtSec,
        updatedAt: Date.now(),
      };
      return [entry, ...filtered].slice(0, 12);
    });
  };

  const activeSeason =
    playerState && activePlayerMedia
      ? activePlayerMedia.seasons[playerState.seasonIndex]
      : null;

  const activeEpisode =
    activeSeason && playerState
      ? activeSeason.episodes[playerState.episodeIndex] ?? null
      : null;

  const has1080pAvailable = useMemo(
    () =>
      Boolean(
        activeEpisode?.sources.some((s) => s.quality === '1080p FHD' && !s.disabled)
      ),
    [activeEpisode]
  );

  const handleChangeQuality = (nextQuality: StreamQuality) => {
    if (!playerState || !activeEpisode) return;

    if (nextQuality === '1080p FHD' && !has1080pAvailable) {
      setQualityWarning(
        'Resolusi 1080p FHD tidak tersedia untuk episode ini. Pemutaran tetap di 720p HD.'
      );
      const fallback720Idx = activeEpisode.sources.findIndex(
        (s) => s.quality === '720p HD' && !s.disabled
      );
      if (fallback720Idx >= 0) {
        setSelectedServerIdx(fallback720Idx);
      }
      setPlayerState((prev) => (prev ? { ...prev, quality: '720p HD' } : prev));
      return;
    }

    setQualityWarning(null);
    const matchingIdx =
      rankSourceIndices(activeEpisode.sources, nextQuality).find(
        (idx) => activeEpisode.sources[idx]?.quality === nextQuality
      ) ?? -1;
    if (matchingIdx >= 0) {
      setSelectedServerIdx(matchingIdx);
    }
    const currentSec = videoRef.current?.currentTime || 0;
    setPlayerState({
      ...playerState,
      quality: nextQuality,
      resumeAtSec: currentSec,
    });
  };

  const handleVideoTimeUpdate = () => {
    if (!playerState || !videoRef.current) return;
    const vid = videoRef.current;
    if (!vid.duration || Number.isNaN(vid.duration)) return;
    const pct = Math.min(
      100,
      Math.max(2, Math.round((vid.currentTime / vid.duration) * 100))
    );
    setWatchHistory((prev) =>
      prev.map((item) =>
        item.mediaId === playerState.mediaId
          ? {
              ...item,
              progressPercent: pct,
              currentTimeSec: vid.currentTime,
              updatedAt: Date.now(),
            }
          : item
      )
    );
  };

  const handleVideoEnded = () => {
    if (!playerState || !activePlayerMedia) return;
    const season = activePlayerMedia.seasons[playerState.seasonIndex];
    if (season && playerState.episodeIndex + 1 < season.episodes.length) {
      startPlayback(
        activePlayerMedia,
        playerState.seasonIndex,
        playerState.episodeIndex + 1,
        playerState.quality,
        0
      );
    } else {
      setWatchHistory((prev) =>
        prev.map((item) =>
          item.mediaId === playerState.mediaId
            ? {
                ...item,
                progressPercent: 100,
                currentTimeSec: 0,
                updatedAt: Date.now(),
              }
            : item
        )
      );
    }
  };

  const genreFilters = useMemo(() => {
    const genreSet = new Set<string>(DEFAULT_GENRES.slice(1));
    for (const item of catalog) {
      for (const g of item.genres) {
        if (g) genreSet.add(g);
      }
    }
    return ['Semua', ...Array.from(genreSet)];
  }, [catalog]);

  const filteredCatalog = useMemo(() => {
    return catalog.filter((item) => {
      if (selectedGenre !== 'Semua' && !item.genres.includes(selectedGenre)) {
        return false;
      }
      return true;
    });
  }, [catalog, selectedGenre]);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return catalog.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.japaneseTitle.toLowerCase().includes(q) ||
        (item.englishTitle || '').toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q.replace(/\s+/g, '-')) ||
        item.studio.toLowerCase().includes(q) ||
        item.genres.some((g) => g.toLowerCase().includes(q))
    );
  }, [catalog, searchQuery]);

  const heroSlides = useMemo(() => {
    const isWideHdBanner = (url?: string) =>
      Boolean(
        url &&
          (url.includes("/banner/") || url.includes("bannerImage")) &&
          !/resize=\d+|\/medium\//i.test(url)
      );

    const byPopularity = [...catalog].sort((a, b) => {
      const scoreA = getRecommendationScore(a, viewCounts[a.id] || 0);
      const scoreB = getRecommendationScore(b, viewCounts[b.id] || 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      if (a.type !== b.type) return a.type === "Series" ? -1 : 1;
      return 0;
    });

    const hdWithTrailer = byPopularity.filter(
      (c) => isWideHdBanner(c.banner) && Boolean(c.trailerUrl)
    );
    if (hdWithTrailer.length >= 10) {
      return hdWithTrailer.slice(0, 10);
    }

    const withTrailer = byPopularity.filter((c) => Boolean(c.trailerUrl));
    if (withTrailer.length > 0) {
      const merged = [...hdWithTrailer];
      for (const item of withTrailer) {
        if (!merged.some((m) => m.id === item.id)) merged.push(item);
        if (merged.length >= 10) break;
      }
      if (merged.length >= 10) return merged.slice(0, 10);
      for (const item of byPopularity) {
        if (!merged.some((m) => m.id === item.id)) merged.push(item);
        if (merged.length >= 10) break;
      }
      return merged.slice(0, 10);
    }

    return byPopularity.slice(0, 10);
  }, [catalog, viewCounts]);

  const activeHero = heroSlides[heroSlideIdx % heroSlides.length] || catalog[0];
  const parsedHeroTrailer = useMemo(
    () => parseTrailerUrl(activeHero?.trailerUrl),
    [activeHero?.trailerUrl]
  );

  const isOverlayBlockingHero = Boolean(
    playerState ||
      detailMediaId ||
      historyOpen ||
      searchQuery.trim() !== '' ||
      heroScrolledPast
  );

  useEffect(() => {
    setBannerDelayElapsed(false);
    setHeroVideoReady(false);
    setHeroYtPlaying(false);
    if (parsedHeroTrailer.kind === 'none' || isOverlayBlockingHero) {
      return;
    }
    const trailerDelayTimer = window.setTimeout(() => {
      setBannerDelayElapsed(true);
    }, 2200);
    return () => window.clearTimeout(trailerDelayTimer);
  }, [activeHero?.id, parsedHeroTrailer.kind, isOverlayBlockingHero]);

  useEffect(() => {
    setHeroYtPlaying(false);
    ytPlayingSinceRef.current = null;
    const container = ytContainerRef.current;
    if (parsedHeroTrailer.kind !== 'youtube' || isOverlayBlockingHero) {
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {}
        ytPlayerRef.current = null;
      }
      if (container) container.innerHTML = '';
      return;
    }
    let cancelled = false;
    let verifyInterval: number | null = null;
    loadYouTubeIframeAPI().then(() => {
      if (cancelled || !ytContainerRef.current || !window.YT?.Player) return;
      ytContainerRef.current.innerHTML = '';
      const mountNode = document.createElement('div');
      mountNode.className = 'w-full h-full';
      ytContainerRef.current.appendChild(mountNode);
      const player = new window.YT.Player(mountNode, {
        videoId: parsedHeroTrailer.youtubeId,
        playerVars: {
          autoplay: 1,
          mute: 1,
          controls: 0,
          disablekb: 1,
          fs: 0,
          rel: 0,
          iv_load_policy: 3,
          playsinline: 1,
          loop: 1,
          playlist: parsedHeroTrailer.youtubeId,
          origin: window.location.origin,
        },
        events: {
          onReady: (e) => {
            if (cancelled) return;
            if (heroMutedRef.current) {
              e.target.mute();
            } else {
              e.target.unMute();
              e.target.setVolume(85);
            }
            e.target.playVideo();
          },
          onStateChange: (e) => {
            if (cancelled) return;
            if (e.data === 1) {
              if (ytPlayingSinceRef.current === null) {
                ytPlayingSinceRef.current = Date.now();
              }
            } else if (e.data === 0) {
              ytPlayingSinceRef.current = null;
              setHeroYtPlaying(false);
              e.target.seekTo(0, true);
              e.target.playVideo();
            } else if (e.data === 2 || e.data === -1 || e.data === 3) {
              ytPlayingSinceRef.current = null;
              setHeroYtPlaying(false);
            }
          },
          onError: () => {
            if (!cancelled) {
              ytPlayingSinceRef.current = null;
              setHeroYtPlaying(false);
            }
          },
        },
      });
      ytPlayerRef.current = player;
      verifyInterval = window.setInterval(() => {
        if (cancelled || !ytPlayerRef.current) return;
        try {
          const state = ytPlayerRef.current.getPlayerState();
          const currentSec = ytPlayerRef.current.getCurrentTime();
          const duration = ytPlayerRef.current.getDuration() || 0;
          const isNearEnd = duration > 6 && currentSec >= duration - 2.5;
          const continuousPlayMs =
            ytPlayingSinceRef.current !== null
              ? Date.now() - ytPlayingSinceRef.current
              : 0;
          if (
            state === 1 &&
            currentSec > 3.8 &&
            continuousPlayMs >= 1800 &&
            !isNearEnd
          ) {
            setHeroYtPlaying(true);
          } else {
            setHeroYtPlaying(false);
          }
        } catch {
          setHeroYtPlaying(false);
        }
      }, 250);
    });
    return () => {
      cancelled = true;
      ytPlayingSinceRef.current = null;
      if (verifyInterval !== null) window.clearInterval(verifyInterval);
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {}
        ytPlayerRef.current = null;
      }
      if (container) container.innerHTML = '';
    };
  }, [activeHero?.id, parsedHeroTrailer, isOverlayBlockingHero]);

  useEffect(() => {
    if (heroVideoRef.current) {
      heroVideoRef.current.muted = heroMuted;
    }
    if (ytPlayerRef.current) {
      try {
        if (heroMuted) {
          ytPlayerRef.current.mute();
        } else {
          ytPlayerRef.current.unMute();
          ytPlayerRef.current.setVolume(85);
        }
      } catch {}
    }
  }, [heroMuted]);

  useEffect(() => {
    if (heroPaused || heroSlides.length <= 1 || isOverlayBlockingHero) {
      return;
    }
    const hasActiveTrailer = parsedHeroTrailer.kind !== 'none';
    const slideIntervalMs = hasActiveTrailer ? 24000 : 6000;
    const timer = window.setInterval(() => {
      setHeroSlideIdx((prev) => (prev + 1) % heroSlides.length);
    }, slideIntervalMs);
    return () => window.clearInterval(timer);
  }, [heroPaused, heroSlides.length, isOverlayBlockingHero, parsedHeroTrailer.kind]);

  const showNativeHeroVideo =
    parsedHeroTrailer.kind === 'video' &&
    !isOverlayBlockingHero &&
    bannerDelayElapsed &&
    heroVideoReady;
  const showYoutubeHeroVideo =
    parsedHeroTrailer.kind === 'youtube' &&
    !isOverlayBlockingHero &&
    bannerDelayElapsed &&
    heroYtPlaying;

  const goPrevHeroSlide = () => {
    setHeroSlideIdx((prev) => (prev - 1 + heroSlides.length) % heroSlides.length);
  };
  const goNextHeroSlide = () => {
    setHeroSlideIdx((prev) => (prev + 1) % heroSlides.length);
  };

  const top10Items = useMemo(() => {
    return [...filteredCatalog]
      .sort((a, b) => {
        const scoreA = getRecommendationScore(a, viewCounts[a.id] || 0);
        const scoreB = getRecommendationScore(b, viewCounts[b.id] || 0);
        return scoreB - scoreA;
      })
      .slice(0, 10);
  }, [filteredCatalog, viewCounts]);

  const sigmaSeriesItems: MediaItem[] = useMemo(
    () => filteredCatalog.filter((i: MediaItem) => i.isSigmaOriginal),
    [filteredCatalog]
  );

  const elitisItems = useMemo(
    () =>
      [...filteredCatalog]
        .filter((i) => Number.parseFloat(i.rating) >= 8.5)
        .sort((a, b) => {
          const yearDiff = parseReleaseYear(b) - parseReleaseYear(a);
          if (yearDiff !== 0) return yearDiff;
          return Number.parseFloat(b.rating) - Number.parseFloat(a.rating);
        }),
    [filteredCatalog]
  );

  const animeItems = useMemo(
    () => filteredCatalog.filter((i) => i.type === 'Series'),
    [filteredCatalog]
  );

  const movieItems = useMemo(
    () => filteredCatalog.filter((i) => i.type === 'Movie'),
    [filteredCatalog]
  );

  const darkFantasyItems = useMemo(
    () =>
      filteredCatalog.filter(
        (i) => i.genres.includes('Dark Fantasy') || i.genres.includes('Action')
      ),
    [filteredCatalog]
  );

  const sciFiThrillerItems = useMemo(
    () =>
      filteredCatalog.filter(
        (i) => i.genres.includes('Sci-Fi') || i.genres.includes('Thriller')
      ),
    [filteredCatalog]
  );

  const myListItems = useMemo(
    () => catalog.filter((i) => myListIds.includes(i.id)),
    [catalog, myListIds]
  );

  const heroInMyList = myListIds.includes(activeHero.id);

  const activeSource =
    activeEpisode && playerState
      ? activeEpisode.sources[selectedServerIdx] ??
        activeEpisode.sources.find((source) => source.quality === playerState.quality) ??
        activeEpisode.sources[0] ??
        null
      : null;

  const [streamUnavailable, setStreamUnavailable] = useState<boolean>(false);
  const [failedServerIndices, setFailedServerIndices] = useState<number[]>([]);
  const [extractRetryKey, setExtractRetryKey] = useState<number>(0);
  const [extractRetriedForIdx, setExtractRetriedForIdx] = useState<number | null>(null);

  useEffect(() => {
    setFailedServerIndices([]);
    setExtractRetriedForIdx(null);
    setExtractRetryKey(0);
    setStreamUnavailable(false);
  }, [playerState?.mediaId, playerState?.seasonIndex, playerState?.episodeIndex]);

  useEffect(() => {
    setStreamUnavailable(false);
  }, [
    playerState?.quality,
    selectedServerIdx,
    activeSource?.url,
    activeSource?.embedUrl,
  ]);

  const rawEmbedUrl = useMemo(() => {
    if (!activeSource) return null;
    const embedCand = (activeSource.embedUrl || "").trim();
    const rawUrl = (activeSource.url || "").trim();
    if (
      embedCand &&
      !embedCand.startsWith("/api/proxy") &&
      !/mp4upload\.com/i.test(embedCand) &&
      !isDirectStreamUrl(embedCand)
    ) {
      const resolvedEmbed = resolveEmbedUrl(embedCand);
      if (resolvedEmbed) return resolvedEmbed;
    }
    if (!rawUrl || rawUrl.startsWith("/api/proxy") || /mp4upload\.com/i.test(rawUrl)) {
      return null;
    }
    if (isDirectStreamUrl(rawUrl)) return null;
    return resolveEmbedUrl(rawUrl);
  }, [activeSource]);

  const extractTargetUrl = useMemo(() => {
    if (!activeSource) return null;
    const unwrapProxy = (value: string) => {
      const trimmed = value.trim();
      if (trimmed.startsWith("/api/proxy?url=")) {
        try {
          return decodeURIComponent(trimmed.slice("/api/proxy?url=".length).split("&")[0]);
        } catch {
          return trimmed;
        }
      }
      return trimmed;
    };
    const candidates = [activeSource.embedUrl || "", activeSource.url || ""]
      .map(unwrapProxy)
      .filter(Boolean);
    return candidates.find((u) => /mp4upload\.com/i.test(u)) || null;
  }, [activeSource]);

  const isMp4UploadSource = useMemo(
    () => Boolean(extractTargetUrl && /mp4upload\.com/i.test(extractTargetUrl)),
    [extractTargetUrl]
  );

  const pickFallbackServerIndex = useMemo(() => {
    return (excludeIndices: number[]): number | null => {
      if (!activeEpisode?.sources?.length) return null;
      const ranked = rankSourceIndices(activeEpisode.sources, playerState?.quality);
      const nextIdx = ranked.find((idx) => !excludeIndices.includes(idx));
      return nextIdx ?? null;
    };
  }, [activeEpisode, playerState?.quality]);

  const triggerServerFallback = (currentIdx: number) => {
    const nextFailed = failedServerIndices.includes(currentIdx)
      ? failedServerIndices
      : [...failedServerIndices, currentIdx];
    setFailedServerIndices(nextFailed);
    const fallbackIdx = pickFallbackServerIndex(nextFailed);
    if (fallbackIdx !== null && activeEpisode?.sources[fallbackIdx]) {
      const nextSrv = activeEpisode.sources[fallbackIdx];
      setSelectedServerIdx(fallbackIdx);
      setPlayerState((p) => (p ? { ...p, quality: nextSrv.quality } : p));
      setStreamUnavailable(false);
    } else {
      setStreamUnavailable(true);
    }
  };

  const [extractedUrl, setExtractedUrl] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setExtractedUrl(null);
    if (!extractTargetUrl) {
      setExtracting(false);
      return;
    }
    setExtracting(true);
    fetch(`/api/extract?url=${encodeURIComponent(extractTargetUrl)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled) return;
        if (d?.proxyUrl) {
          setExtractedUrl(d.proxyUrl);
        } else if (isMp4UploadSource) {
          triggerServerFallback(selectedServerIdx);
        }
      })
      .catch(() => {
        if (!cancelled && isMp4UploadSource) {
          triggerServerFallback(selectedServerIdx);
        }
      })
      .finally(() => {
        if (!cancelled) setExtracting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [extractTargetUrl, extractRetryKey, isMp4UploadSource, selectedServerIdx]);

  const activeEmbedUrl = extracting || extractedUrl ? null : rawEmbedUrl;

  const resolvedStreamCandidates = useMemo(() => {
    if (extractedUrl) return [extractedUrl];
    if (extracting || rawEmbedUrl) return [];
    const embedCand = (activeSource?.embedUrl || "").trim();
    const urlCand = (activeSource?.url || "").trim();
    const initialCandidate =
      embedCand.startsWith("/api/proxy") ||
      isDirectStreamUrl(embedCand)
        ? embedCand
        : urlCand;
    if (!initialCandidate) return [];
    if (initialCandidate.startsWith("/api/proxy")) return [initialCandidate];
    if (!/^https?:\/\//i.test(initialCandidate)) return [];
    if (/\.m3u8(\?|#|$)/i.test(initialCandidate)) {
      return [`/api/proxy?url=${encodeURIComponent(initialCandidate)}`];
    }
    if (isDirectStreamUrl(initialCandidate)) return [initialCandidate];
    return [];
  }, [activeSource, extractedUrl, extracting, rawEmbedUrl]);

  const availableQualityButtons = useMemo<StreamQuality[]>(() => {
    if (!activeEpisode) return [];
    const activeSources = activeEpisode.sources.filter((s) => !s.disabled);
    const order: StreamQuality[] = ['1080p FHD', '720p HD', '480p SD'];
    const qualities = order.filter((q) => activeSources.some((s) => s.quality === q));
    return qualities.length > 1 ? qualities : [];
  }, [activeEpisode]);

  const detailOfficialLinks =
    detailItem && detailItem.malId > 0
      ? officialLinksByMalId[detailItem.malId] || []
      : [];

  const playerOfficialLinks =
    activePlayerMedia && activePlayerMedia.malId > 0
      ? officialLinksByMalId[activePlayerMedia.malId] || []
      : [];
  const [skipTimes, setSkipTimes] = useState<SkipTimes | null>(null);

  useEffect(() => {
    const malId = activePlayerMedia?.malId;
    const epNum = activeEpisode?.number;
    if (!malId || malId <= 0 || !epNum || activeEmbedUrl) {
      setSkipTimes(null);
      return;
    }
    const controller = new AbortController();
    fetch(
      `https://api.aniskip.com/v2/skip-times/${malId}/${epNum}?types[]=op&types[]=ed&episodeLength=0`,
      { signal: controller.signal }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data?.found || !Array.isArray(data.results)) {
          setSkipTimes(null);
          return;
        }
        const next: SkipTimes = {};
        for (const item of data.results) {
          if (item.skipType === 'op' && item.interval) {
            next.introStart = item.interval.startTime;
            next.introEnd = item.interval.endTime;
          } else if (item.skipType === 'ed' && item.interval) {
            next.outroStart = item.interval.startTime;
            next.outroEnd = item.interval.endTime;
          }
        }
        setSkipTimes(
          next.introStart !== undefined || next.outroStart !== undefined
            ? next
            : null
        );
      })
      .catch(() => {
        setSkipTimes(null);
      });
    return () => controller.abort();
  }, [activePlayerMedia?.malId, activeEpisode?.number, activeEmbedUrl]);

  return (
    <div className="min-h-screen bg-[#070707] text-white font-sans antialiased selection:bg-white selection:text-black overflow-x-hidden">
      <style>{`
        .no-scrollbar::-webkit-scrollbar { display: none; }
        .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
        @keyframes heroSlideUp {
          0% { opacity: 0; transform: translateY(14px); }
          100% { opacity: 1; transform: translateY(0); }
        }
        @keyframes refreshSweep {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(220%); }
        }
        .animate-hero-content {
          animation: heroSlideUp 0.65s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .animate-refresh-bar {
          animation: refreshSweep 1.1s cubic-bezier(0.4, 0, 0.2, 1) infinite;
        }
      `}</style>
      <div
        aria-hidden={!isRefreshing}
        className={`fixed inset-0 z-[60] bg-[#060606] flex flex-col items-center justify-center transition-all duration-700 ease-out ${
          isRefreshing
            ? "opacity-100 scale-100 pointer-events-auto"
            : "opacity-0 scale-105 pointer-events-none"
        }`}
      >
        <div className="flex flex-col items-center gap-4">
          <div className="flex items-center gap-1 text-3xl sm:text-4xl font-black tracking-tight text-white">
            <span>Σ</span>
            <span className="tracking-[0.14em]">-Stream</span>
          </div>
          <div className="w-40 h-[2px] rounded-full bg-white/15 overflow-hidden relative">
            <div className="absolute inset-y-0 left-0 w-1/2 rounded-full bg-white shadow-[0_0_12px_#fff] animate-refresh-bar" />
          </div>
        </div>
      </div>
      <header
        className={`fixed top-0 inset-x-0 z-40 transition-all duration-500 ${
          isScrolled
            ? 'bg-[#070707]/85 backdrop-blur-2xl border-b border-white/10 shadow-[0_12px_40px_rgba(0,0,0,0.85)]'
            : 'bg-gradient-to-b from-black/90 via-black/45 to-transparent'
        }`}
      >
        <div className="max-w-[1440px] mx-auto px-4 sm:px-10 h-16 sm:h-[72px] flex items-center justify-between gap-4">
          <div className="flex items-center gap-6 lg:gap-10">
            <button
              onClick={() => {
                setActiveNav('Beranda');
                setSelectedGenre('Semua');
                setSearchQuery('');
                setSearchOpen(false);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="flex items-center gap-0.5 group cursor-pointer"
            >
              <span className="text-xl sm:text-2xl font-black tracking-tight text-white transition-transform duration-300 group-hover:scale-105">
                Σ
              </span>
              <span className="text-base sm:text-xl font-black tracking-[0.12em] text-white">
                -Stream
              </span>
            </button>
            <nav className="hidden md:flex items-center gap-5 lg:gap-7">
              {(
                [
                  'Beranda',
                  'Anime',
                  'Movies',
                  'Σ SERIES',
                  'Elitis',
                  'Daftar Saya',
                ] as NavCategory[]
              ).map((tab) => {
                const isActive = activeNav === tab && !searchQuery;
                return (
                  <button
                    key={tab}
                    onClick={() => {
                      setActiveNav(tab);
                      setSearchQuery('');
                    }}
                    className={`relative py-1.5 text-sm transition-all duration-200 cursor-pointer ${
                      isActive
                        ? 'text-white font-bold'
                        : 'text-zinc-400 hover:text-zinc-100 font-medium'
                    }`}
                  >
                    {tab}
                    {isActive && (
                      <span className="absolute bottom-0 inset-x-0 h-[2px] rounded-full bg-white shadow-[0_0_10px_#fff]" />
                    )}
                  </button>
                );
              })}
            </nav>
          </div>
          <div className="flex items-center gap-2.5 sm:gap-3.5">
            <div
              className={`flex items-center rounded-full border transition-all duration-300 ${
                searchOpen || searchQuery
                  ? 'w-44 sm:w-64 px-3 py-1.5 bg-black/80 backdrop-blur-xl border-white/40'
                  : 'w-9 h-9 justify-center bg-white/[0.06] hover:bg-white/[0.14] border-white/10'
              }`}
            >
              <button
                onClick={() => setSearchOpen((prev) => !prev)}
                aria-label="Cari Anime"
                className="text-zinc-200 hover:text-white flex-none cursor-pointer"
              >
                <Search className="w-4 h-4" />
              </button>
              {(searchOpen || searchQuery) && (
                <>
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Judul, studio, genre..."
                    autoFocus
                    className="w-full bg-transparent text-xs sm:text-sm text-white placeholder-zinc-500 px-2 focus:outline-none"
                  />
                  {searchQuery && (
                    <button
                      onClick={() => setSearchQuery('')}
                      className="text-zinc-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </>
              )}
            </div>
            <button
              onClick={() => setHistoryOpen(true)}
              aria-label="Riwayat Tontonan"
              title="Riwayat Tontonan"
              className="relative w-9 h-9 rounded-full bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 flex items-center justify-center text-zinc-200 transition cursor-pointer"
            >
              <History className="w-4 h-4" />
              {watchHistory.length > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-white text-black text-[9px] font-black flex items-center justify-center">
                  {watchHistory.length}
                </span>
              )}
            </button>
            <div ref={notifRef} className="relative">
              <button
                onClick={() => {
                  setNotifOpen((prev) => !prev);
                  setHasUnreadNotif(false);
                }}
                aria-label="Notifikasi"
                className="relative w-9 h-9 rounded-full bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 flex items-center justify-center text-zinc-200 transition cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                {hasUnreadNotif && (
                  <span className="absolute top-2 right-2 w-1.5 h-1.5 rounded-full bg-white" />
                )}
              </button>
              {notifOpen && (
                <div className="absolute right-0 mt-3 w-80 rounded-2xl bg-zinc-950/95 backdrop-blur-2xl border border-white/15 p-4 shadow-2xl z-50">
                  <div className="flex items-center justify-between pb-2.5 mb-2.5 border-b border-white/10">
                    <span className="text-xs font-bold tracking-wider uppercase text-white">
                      Rilis Baru Σ-Stream
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-white/10 text-zinc-300">
                      {catalog.length} Judul
                    </span>
                  </div>
                  <div className="space-y-3 text-xs">
                    <div className="p-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] transition">
                      <p className="font-semibold text-white">
                        Katalog {catalog.length} Anime Aktif
                      </p>
                      <p className="text-zinc-400 mt-0.5">
                        Terhubung dengan Muse Indonesia (YouTube Resmi) & tautan platform resmi.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="flex md:hidden items-center gap-2 overflow-x-auto no-scrollbar px-4 pb-2.5">
          {(
            [
              'Beranda',
              'Anime',
              'Movies',
              'Σ SERIES',
              'Elitis',
              'Daftar Saya',
            ] as NavCategory[]
          ).map((tab) => (
            <button
              key={tab}
              onClick={() => {
                setActiveNav(tab);
                setSearchQuery('');
              }}
              className={`px-3.5 py-1 rounded-full text-xs whitespace-nowrap border transition cursor-pointer ${
                activeNav === tab && !searchQuery
                  ? 'bg-white text-black font-bold border-white'
                  : 'bg-black/60 text-zinc-300 border-white/15'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </header>
      {searchQuery.trim() !== '' ? (
        <main className="max-w-[1440px] mx-auto px-4 sm:px-10 pt-28 pb-20 min-h-[85vh]">
          <div className="flex items-center justify-between mb-6">
            <div>
              <p className="text-xs text-zinc-400 uppercase tracking-widest">
                Hasil Pencarian Σ-Stream
              </p>
              <h1 className="text-xl sm:text-2xl font-bold text-white mt-1">
                “{searchQuery}” ({searchResults.length} judul)
              </h1>
            </div>
            <button
              onClick={() => setSearchQuery('')}
              className="px-4 py-2 rounded-full bg-white/10 hover:bg-white hover:text-black text-xs font-semibold transition cursor-pointer"
            >
              Tutup Pencarian
            </button>
          </div>
          {searchResults.length === 0 ? (
            <div className="rounded-3xl bg-white/[0.03] border border-white/10 p-12 text-center">
              <p className="text-zinc-300 font-semibold">
                Tidak ada judul yang cocok dengan “{searchQuery}”.
              </p>
              <p className="text-xs text-zinc-500 mt-1">
                Coba cari kata kunci lain seperti Jujutsu Kaisen, Solo Leveling, atau Black Clover.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
              {searchResults.map((item) => (
                <div
                  key={item.id}
                  onClick={() => {
                    setDetailMediaId(item.id);
                    setSelectedDetailSeasonIdx(0);
                  }}
                  className="group rounded-xl overflow-hidden bg-zinc-900/90 border border-white/10 hover:border-white/50 transition-all duration-300 hover:-translate-y-1 cursor-pointer"
                >
                  <div className="aspect-[2/3] overflow-hidden bg-zinc-900">
                    <ArtworkImage
                      src={item.poster}
                      fallbackSrc={item.banner}
                      alt={item.title}
                      malId={item.malId}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                  </div>
                  <div className="p-3">
                    <p className="text-xs font-bold text-white truncate">
                      {item.title}
                    </p>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      ★ {item.rating} • {item.year}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </main>
      ) : (
        <>
          <section
            onMouseEnter={() => setHeroPaused(true)}
            onMouseLeave={() => setHeroPaused(false)}
            className="relative min-h-[82vh] sm:min-h-[90vh] w-full flex items-end overflow-hidden group/hero"
          >
            {parsedHeroTrailer.kind === 'video' && !isOverlayBlockingHero && (
              <div
                aria-hidden="true"
                className="absolute inset-0 overflow-hidden pointer-events-none z-0 opacity-100"
              >
                <video
                  ref={heroVideoRef}
                  key={`${activeHero.id}-${parsedHeroTrailer.videoUrl}`}
                  src={parsedHeroTrailer.videoUrl}
                  autoPlay
                  muted={heroMuted}
                  loop
                  playsInline
                  preload="auto"
                  onPlaying={() => setHeroVideoReady(true)}
                  className="w-full h-full object-cover object-center scale-[1.03]"
                />
              </div>
            )}
            {parsedHeroTrailer.kind === 'youtube' && !isOverlayBlockingHero && (
              <div
                aria-hidden="true"
                className="absolute inset-0 overflow-hidden pointer-events-none z-0 opacity-100"
              >
                <div
                  ref={ytContainerRef}
                  className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[240vh] min-w-[150%] h-[95vw] min-h-[175%] pointer-events-none"
                />
              </div>
            )}
            <div
              aria-hidden="true"
              className={`absolute inset-0 bg-[#070707] pointer-events-none z-[1] transition-opacity duration-1000 ${
                showNativeHeroVideo || showYoutubeHeroVideo ? 'opacity-0' : 'opacity-100'
              }`}
            >
              {heroSlides.map((slide, idx) => {
                const isCurrent = idx === heroSlideIdx % heroSlides.length;
                return (
                  <div
                    key={slide.id}
                    className={`absolute inset-0 transition-all duration-1000 ease-out ${
                      isCurrent ? 'opacity-100 scale-105' : 'opacity-0 scale-100'
                    }`}
                  >
                    <ArtworkImage
                      src={slide.banner}
                      fallbackSrc={slide.poster}
                      alt={slide.title}
                      malId={slide.malId}
                      className="w-full h-full object-cover object-center"
                    />
                  </div>
                );
              })}
            </div>
            <div className="absolute inset-0 bg-gradient-to-r from-[#070707] via-[#070707]/72 to-transparent z-[2]" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#070707] via-[#070707]/25 to-black/40 z-[2]" />
            {heroSlides.length > 1 && (
              <>
                <button
                  onClick={goPrevHeroSlide}
                  aria-label="Slide Sebelumnya"
                  className="hidden md:flex items-center justify-center absolute left-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/50 hover:bg-white hover:text-black text-white border border-white/15 backdrop-blur-xl opacity-0 group-hover/hero:opacity-100 transition-all duration-300 cursor-pointer"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <button
                  onClick={goNextHeroSlide}
                  aria-label="Slide Berikutnya"
                  className="hidden md:flex items-center justify-center absolute right-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/50 hover:bg-white hover:text-black text-white border border-white/15 backdrop-blur-xl opacity-0 group-hover/hero:opacity-100 transition-all duration-300 cursor-pointer"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </>
            )}
            <div className="relative z-10 max-w-[1440px] mx-auto w-full px-4 sm:px-10 pt-24 pb-20">
              <div
                key={activeHero.id}
                className="max-w-2xl space-y-4 sm:space-y-5 animate-hero-content"
              >
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-black/60 backdrop-blur-xl border border-white/15">
                  <span className="text-xs font-black tracking-wider text-white">
                    Σ
                  </span>
                  <span className="text-[11px] font-bold tracking-[0.22em] text-zinc-200 uppercase">
                    {activeHero.type === 'Movie'
                      ? 'MOVIE ORIGINAL'
                      : 'SERIES ORIGINAL'}
                  </span>
                </div>
                <div>
                  <h1 className="text-4xl sm:text-6xl lg:text-7xl font-black tracking-tight text-white drop-shadow-[0_6px_30px_rgba(0,0,0,0.9)]">
                    {activeHero.title}
                  </h1>
                  <p className="text-xs sm:text-sm tracking-[0.25em] text-zinc-300/90 font-medium mt-1">
                    {activeHero.japaneseTitle} • STUDIO{' '}
                    {activeHero.studio.toUpperCase()}
                  </p>
                </div>
                {(() => {
                  const displayRank = activeHero.rank || heroSlideIdx + 1;
                  return (
                    <div className="flex items-center gap-3">
                      {displayRank <= 10 && (
                        <div className="flex flex-col items-center justify-center w-9 h-9 rounded-md bg-white text-black font-black leading-none shadow-lg">
                          <span className="text-[8px] tracking-tighter">TOP</span>
                          <span className="text-sm">10</span>
                        </div>
                      )}
                      <span className="text-sm sm:text-base font-bold text-white drop-shadow">
                        #{displayRank} di Indonesia Hari Ini
                      </span>
                    </div>
                  );
                })()}
                <div className="flex flex-wrap items-center gap-2.5 text-xs sm:text-sm text-zinc-200">
                  <span className="text-zinc-300 font-semibold">{activeHero.year}</span>
                  <span className="px-2 py-0.5 rounded bg-white/10 border border-white/25 text-xs font-semibold">
                    {activeHero.maturity}
                  </span>
                  <span>
                    {activeHero.type === 'Movie'
                      ? 'Movie'
                      : `${activeHero.totalEpisodes || activeHero.seasons.reduce((a, s) => a + s.episodes.length, 0)} Episode`}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-black/60 border border-white/25 text-[11px] font-bold tracking-wider">
                    720p HD
                  </span>
                  <span className="px-2 py-0.5 rounded bg-black/60 border border-white/25 text-[11px] font-bold">
                    ★ {activeHero.rating}
                  </span>
                </div>
                <p className="text-xs sm:text-base text-zinc-200 leading-relaxed max-w-xl line-clamp-3 drop-shadow">
                  {activeHero.synopsis}
                </p>
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    onClick={() => startPlayback(activeHero, 0, 0, '1080p FHD')}
                    className="flex items-center gap-2.5 px-6 sm:px-8 py-3 rounded-md bg-white hover:bg-zinc-200 text-black font-bold text-sm sm:text-base transition-all duration-200 shadow-[0_8px_30px_rgba(255,255,255,0.22)] active:scale-95 cursor-pointer"
                  >
                    <Play className="w-5 h-5 fill-black" />
                    <span>Putar</span>
                  </button>
                  <button
                    onClick={() => {
                      setDetailMediaId(activeHero.id);
                      setSelectedDetailSeasonIdx(0);
                    }}
                    className="flex items-center gap-2.5 px-6 sm:px-7 py-3 rounded-md bg-white/20 hover:bg-white/30 backdrop-blur-xl border border-white/15 text-white font-bold text-sm sm:text-base transition-all duration-200 active:scale-95 cursor-pointer"
                  >
                    <Info className="w-5 h-5" />
                    <span>Info Selengkapnya</span>
                  </button>
                  <button
                    onClick={() => toggleMyList(activeHero.id)}
                    aria-label="Tambah ke Daftar Saya"
                    className="w-11 h-11 rounded-full bg-black/55 hover:bg-white/20 backdrop-blur-xl border border-white/30 text-white flex items-center justify-center transition cursor-pointer"
                  >
                    {heroInMyList ? (
                      <Check className="w-5 h-5" />
                    ) : (
                      <Plus className="w-5 h-5" />
                    )}
                  </button>
                </div>
                {heroSlides.length > 1 && (
                  <div className="flex items-center gap-2 pt-3">
                    {heroSlides.map((slide, idx) => {
                      const activeSlide = idx === heroSlideIdx % heroSlides.length;
                      return (
                        <button
                          key={slide.id}
                          onClick={() => setHeroSlideIdx(idx)}
                          aria-label={`Slide ${idx + 1}: ${slide.title}`}
                          className={`h-1.5 rounded-full transition-all duration-500 cursor-pointer ${
                            activeSlide
                              ? 'w-9 bg-white shadow-[0_0_12px_rgba(255,255,255,0.85)]'
                              : 'w-2.5 bg-white/30 hover:bg-white/60'
                          }`}
                        />
                      );
                    })}
                    <span className="ml-2 text-[11px] font-bold tracking-widest text-zinc-400">
                      {String((heroSlideIdx % heroSlides.length) + 1).padStart(2, '0')}{' '}
                      / {String(heroSlides.length).padStart(2, '0')}
                    </span>
                  </div>
                )}
              </div>
            </div>
            <div className="absolute right-4 sm:right-10 bottom-14 sm:bottom-20 z-20 flex items-center gap-2.5">
              <button
                onClick={() => setHeroMuted((prev) => !prev)}
                aria-label={
                  heroMuted ? 'Nyalakan Audio Trailer' : 'Bisukan Audio Trailer'
                }
                title={heroMuted ? 'Nyalakan Suara Trailer' : 'Bisukan Suara Trailer'}
                className="w-10 h-10 rounded-full bg-black/55 hover:bg-white hover:text-black backdrop-blur-xl border border-white/35 text-white flex items-center justify-center transition cursor-pointer"
              >
                {heroMuted ? (
                  <VolumeX className="w-4 h-4" />
                ) : (
                  <Volume2 className="w-4 h-4" />
                )}
              </button>
              <div className="px-3 py-1.5 bg-black/65 backdrop-blur-xl border-l-2 border-white text-xs font-bold text-zinc-200">
                {activeHero.maturity}
              </div>
            </div>
          </section>
          <main className="relative z-20 -mt-8 sm:-mt-12 pb-20 space-y-4">
            <div className="max-w-[1440px] mx-auto px-4 sm:px-10">
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-2">
                <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.06] border border-white/10 text-xs text-zinc-300 flex-none">
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Genre</span>
                </div>
                {genreFilters.map((genre) => {
                  const active = selectedGenre === genre;
                  return (
                    <button
                      key={genre}
                      onClick={() => setSelectedGenre(genre)}
                      className={`px-4 py-1.5 rounded-full text-xs whitespace-nowrap border transition-all duration-200 cursor-pointer ${
                        active
                          ? 'bg-white text-black font-bold border-white shadow-[0_0_18px_rgba(255,255,255,0.2)]'
                          : 'bg-zinc-950/75 hover:bg-white/10 text-zinc-300 border-white/10 backdrop-blur-xl'
                      }`}
                    >
                      {genre}
                    </button>
                  );
                })}
              </div>
            </div>
            {watchHistory.length > 0 && (
              <section className="max-w-[1440px] mx-auto px-4 sm:px-10 pt-2">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <div className="flex items-center gap-2">
                    <Clock className="w-4 h-4 text-zinc-300" />
                    <h2 className="text-base sm:text-xl font-bold text-white">
                      Riwayat & Lanjutkan Menonton
                    </h2>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-white/10 text-zinc-300 font-semibold">
                      {watchHistory.length}
                    </span>
                  </div>
                  <button
                    onClick={clearAllHistory}
                    className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.05] hover:bg-white hover:text-black border border-white/10 text-[11px] font-semibold text-zinc-300 transition cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Hapus Semua</span>
                  </button>
                </div>
                <div className="flex items-stretch gap-3.5 overflow-x-auto no-scrollbar pb-4">
                  {watchHistory.map((hist) => {
                    const media = catalog.find((m) => m.id === hist.mediaId);
                    if (!media) return null;
                    const resolvedBanner = media.banner || hist.banner;
                    return (
                      <div
                        key={hist.mediaId}
                        onClick={() =>
                          startPlayback(
                            media,
                            hist.seasonIndex,
                            hist.episodeIndex,
                            hist.quality,
                            hist.currentTimeSec
                          )
                        }
                        className="group relative flex-none w-64 sm:w-72 rounded-xl overflow-hidden bg-zinc-900/90 border border-white/10 hover:border-white/45 transition-all duration-300 hover:-translate-y-1 cursor-pointer"
                      >
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            removeHistoryItem(hist.mediaId);
                          }}
                          title="Hapus dari riwayat"
                          aria-label={`Hapus ${hist.title} dari riwayat`}
                          className="absolute top-2 right-2 z-20 w-7 h-7 rounded-full bg-black/80 hover:bg-white hover:text-black text-white border border-white/20 backdrop-blur-md flex items-center justify-center opacity-85 sm:opacity-0 group-hover:opacity-100 transition cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                        <div className="relative aspect-video overflow-hidden bg-zinc-900">
                          <ArtworkImage
                            src={resolvedBanner}
                            fallbackSrc={media.poster || hist.banner}
                            alt={hist.title}
                            malId={media.malId}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                          />
                          <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
                            <span className="w-11 h-11 rounded-full bg-white text-black flex items-center justify-center shadow-xl">
                              <Play className="w-5 h-5 fill-black ml-0.5" />
                            </span>
                          </div>
                          <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/80 backdrop-blur-md text-[10px] font-bold text-white border border-white/15">
                            {hist.quality}
                          </span>
                        </div>
                        <div className="p-3">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-bold text-white truncate">
                              {hist.title}
                            </p>
                            <span className="text-[10px] font-semibold text-zinc-400 flex-none">
                              Ep {hist.episodeNumber}
                            </span>
                          </div>
                          <p className="text-[11px] text-zinc-400 truncate mt-0.5">
                            {hist.episodeTitle}
                          </p>
                          <div className="w-full h-1 rounded-full bg-white/15 mt-2.5 overflow-hidden">
                            <div
                              style={{ width: `${hist.progressPercent}%` }}
                              className="h-full bg-white rounded-full"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
            {activeNav === 'Daftar Saya' ? (
              myListItems.length === 0 ? (
                <div className="max-w-[1440px] mx-auto px-4 sm:px-10 py-10">
                  <div className="rounded-3xl bg-white/[0.03] border border-white/10 p-10 text-center space-y-3">
                    <p className="text-base font-bold text-white">
                      Daftar Saya masih kosong
                    </p>
                    <p className="text-xs text-zinc-400 max-w-md mx-auto">
                      Klik tombol ikon + pada poster anime atau film untuk menyimpannya ke daftar tontonan pribadimu.
                    </p>
                    <button
                      onClick={() => {
                        setActiveNav('Beranda');
                        setSelectedGenre('Semua');
                      }}
                      className="px-5 py-2 rounded-full bg-white text-black text-xs font-bold hover:bg-zinc-200 transition cursor-pointer"
                    >
                      Jelajahi Katalog
                    </button>
                  </div>
                </div>
              ) : (
                <NetflixCarouselRow
                  title="Daftar Tontonan Saya"
                  subtitle={`${myListItems.length} judul tersimpan`}
                  items={myListItems}
                  myListIds={myListIds}
                  onToggleMyList={toggleMyList}
                  onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                  onOpenDetail={(item) => {
                    setDetailMediaId(item.id);
                    setSelectedDetailSeasonIdx(0);
                  }}
                />
              )
            ) : activeNav === 'Elitis' ? (
              <div className="space-y-4">
                <div className="max-w-[1440px] mx-auto px-4 sm:px-10 pt-2">
                  <div className="rounded-2xl bg-white/[0.04] backdrop-blur-2xl border border-white/15 p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <div className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded bg-white text-black text-[10px] font-black tracking-widest uppercase mb-2">
                        [ Σ ] ELITIS SELECTION
                      </div>
                      <h2 className="text-lg sm:text-2xl font-black text-white">
                        Koleksi Elitis — Rating Tertinggi (★ 8.8+)
                      </h2>
                      <p className="text-xs text-zinc-400 mt-1">
                        Pilihan anime & movie dengan skor tertinggi dan kualitas animasi terbaik di Σ-Stream.
                      </p>
                    </div>
                    <span className="text-xs font-bold px-3.5 py-1.5 rounded-full bg-white/10 border border-white/15 text-white self-start sm:self-center">
                      {elitisItems.length} Judul Elitis
                    </span>
                  </div>
                </div>
                {elitisItems.length === 0 ? (
                  <div className="max-w-[1440px] mx-auto px-4 sm:px-10 py-6">
                    <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-8 text-center space-y-3">
                      <p className="text-sm font-semibold text-zinc-300">
                        Tidak ada judul Elitis pada genre "{selectedGenre}".
                      </p>
                      <button
                        onClick={() => setSelectedGenre('Semua')}
                        className="px-4 py-2 rounded-full bg-white text-black text-xs font-bold cursor-pointer"
                      >
                        Reset Filter Genre
                      </button>
                    </div>
                  </div>
                ) : (
                  <NetflixCarouselRow
                    title="Peringkat Elitis Σ-Stream"
                    subtitle="Skor komunitas ≥ 8.8"
                    isTop10
                    items={elitisItems}
                    myListIds={myListIds}
                    onToggleMyList={toggleMyList}
                    onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                    onOpenDetail={(item) => {
                      setDetailMediaId(item.id);
                      setSelectedDetailSeasonIdx(0);
                    }}
                  />
                )}
              </div>
            ) : activeNav === 'Σ SERIES' ? (
              sigmaSeriesItems.length === 0 ? (
                <div className="max-w-[1440px] mx-auto px-4 sm:px-10 py-8">
                  <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-8 text-center space-y-3">
                    <p className="text-sm font-semibold text-zinc-300">
                      Tidak ada judul Σ SERIES pada genre "{selectedGenre}".
                    </p>
                    <button
                      onClick={() => setSelectedGenre('Semua')}
                      className="px-4 py-2 rounded-full bg-white text-black text-xs font-bold cursor-pointer"
                    >
                      Reset Filter Genre
                    </button>
                  </div>
                </div>
              ) : (
                <NetflixCarouselRow
                  title="Eksklusif Σ SERIES"
                  subtitle="Pilihan serial unggulan Σ-Stream"
                  items={sigmaSeriesItems}
                  myListIds={myListIds}
                  onToggleMyList={toggleMyList}
                  onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                  onOpenDetail={(item) => {
                    setDetailMediaId(item.id);
                    setSelectedDetailSeasonIdx(0);
                  }}
                />
              )
            ) : activeNav === 'Anime' ? (
              animeItems.length === 0 ? (
                <div className="max-w-[1440px] mx-auto px-4 sm:px-10 py-8">
                  <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-8 text-center space-y-3">
                    <p className="text-sm font-semibold text-zinc-300">
                      Tidak ada Anime pada genre "{selectedGenre}".
                    </p>
                    <button
                      onClick={() => setSelectedGenre('Semua')}
                      className="px-4 py-2 rounded-full bg-white text-black text-xs font-bold cursor-pointer"
                    >
                      Reset Filter Genre
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <NetflixCarouselRow
                    title="Semua Anime Series"
                    subtitle={`${animeItems.length} judul tersedia`}
                    items={animeItems}
                    myListIds={myListIds}
                    onToggleMyList={toggleMyList}
                    onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                    onOpenDetail={(item) => {
                      setDetailMediaId(item.id);
                      setSelectedDetailSeasonIdx(0);
                    }}
                  />
                  <NetflixCarouselRow
                    title="Action & Dark Fantasy"
                    items={darkFantasyItems}
                    myListIds={myListIds}
                    onToggleMyList={toggleMyList}
                    onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                    onOpenDetail={(item) => {
                      setDetailMediaId(item.id);
                      setSelectedDetailSeasonIdx(0);
                    }}
                  />
                </>
              )
            ) : activeNav === 'Movies' ? (
              movieItems.length === 0 ? (
                <div className="max-w-[1440px] mx-auto px-4 sm:px-10 py-8">
                  <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-8 text-center space-y-3">
                    <p className="text-sm font-semibold text-zinc-300">
                      Tidak ada Movie pada genre "{selectedGenre}".
                    </p>
                    <button
                      onClick={() => setSelectedGenre('Semua')}
                      className="px-4 py-2 rounded-full bg-white text-black text-xs font-bold cursor-pointer"
                    >
                      Reset Filter Genre
                    </button>
                  </div>
                </div>
              ) : (
                <NetflixCarouselRow
                  title="Anime Movies Layar Lebar"
                  items={movieItems}
                  myListIds={myListIds}
                  onToggleMyList={toggleMyList}
                  onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                  onOpenDetail={(item) => {
                    setDetailMediaId(item.id);
                    setSelectedDetailSeasonIdx(0);
                  }}
                />
              )
            ) : (
              <>
                <NetflixCarouselRow
                  title="Top 10 di Σ-Stream Hari Ini"
                  isTop10
                  items={top10Items}
                  myListIds={myListIds}
                  onToggleMyList={toggleMyList}
                  onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                  onOpenDetail={(item) => {
                    setDetailMediaId(item.id);
                    setSelectedDetailSeasonIdx(0);
                  }}
                />
                <NetflixCarouselRow
                  title="Rilis Terbaru & On-Going"
                  subtitle={`${filteredCatalog.length} judul di katalog`}
                  items={filteredCatalog}
                  myListIds={myListIds}
                  onToggleMyList={toggleMyList}
                  onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                  onOpenDetail={(item) => {
                    setDetailMediaId(item.id);
                    setSelectedDetailSeasonIdx(0);
                  }}
                />
                <NetflixCarouselRow
                  title="Eksklusif Σ SERIES"
                  subtitle="Serial unggulan Σ-Stream"
                  items={sigmaSeriesItems.filter((i) => i.type === 'Series')}
                  myListIds={myListIds}
                  onToggleMyList={toggleMyList}
                  onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                  onOpenDetail={(item) => {
                    setDetailMediaId(item.id);
                    setSelectedDetailSeasonIdx(0);
                  }}
                />
                <NetflixCarouselRow
                  title="Eksklusif Σ MOVIE"
                  subtitle="Film layar lebar pilihan Σ-Stream"
                  items={sigmaSeriesItems.filter((i) => i.type === 'Movie')}
                  myListIds={myListIds}
                  onToggleMyList={toggleMyList}
                  onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                  onOpenDetail={(item) => {
                    setDetailMediaId(item.id);
                    setSelectedDetailSeasonIdx(0);
                  }}
                />
                <NetflixCarouselRow
                  title="Action & Dark Fantasy"
                  subtitle="Pertarungan epik & dunia sihir"
                  items={darkFantasyItems}
                  myListIds={myListIds}
                  onToggleMyList={toggleMyList}
                  onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                  onOpenDetail={(item) => {
                    setDetailMediaId(item.id);
                    setSelectedDetailSeasonIdx(0);
                  }}
                />
                <NetflixCarouselRow
                  title="Sci-Fi & Thriller"
                  items={sciFiThrillerItems}
                  myListIds={myListIds}
                  onToggleMyList={toggleMyList}
                  onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                  onOpenDetail={(item) => {
                    setDetailMediaId(item.id);
                    setSelectedDetailSeasonIdx(0);
                  }}
                />
                {myListItems.length > 0 && (
                  <NetflixCarouselRow
                    title="Daftar Saya"
                    items={myListItems}
                    myListIds={myListIds}
                    onToggleMyList={toggleMyList}
                    onPlay={(item) => startPlayback(item, 0, 0, '1080p FHD')}
                    onOpenDetail={(item) => {
                      setDetailMediaId(item.id);
                      setSelectedDetailSeasonIdx(0);
                    }}
                  />
                )}
              </>
            )}
          </main>
        </>
      )}
      {historyOpen && (
        <div
          onClick={() => setHistoryOpen(false)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xl flex justify-end"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md h-full bg-[#0a0a0a] border-l border-white/15 p-5 sm:p-6 flex flex-col shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 pb-4 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <History className="w-5 h-5 text-white" />
                <div>
                  <h3 className="text-base font-black text-white">
                    Riwayat Tontonan
                  </h3>
                  <p className="text-[11px] text-zinc-400">
                    {watchHistory.length} judul tersimpan di perangkat ini
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {watchHistory.length > 0 && (
                  <button
                    onClick={clearAllHistory}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-full bg-white/[0.06] hover:bg-white hover:text-black border border-white/15 text-[11px] font-bold text-zinc-200 transition cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Hapus Semua</span>
                  </button>
                )}
                <button
                  onClick={() => setHistoryOpen(false)}
                  aria-label="Tutup Riwayat"
                  className="w-9 h-9 rounded-full bg-white/10 hover:bg-white hover:text-black text-white flex items-center justify-center transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto no-scrollbar py-4 space-y-3">
              {watchHistory.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center px-6 space-y-2">
                  <Clock className="w-8 h-8 text-zinc-600" />
                  <p className="text-sm font-bold text-zinc-300">
                    Belum ada riwayat tontonan
                  </p>
                  <p className="text-xs text-zinc-500">
                    Episode atau movie yang kamu putar akan muncul otomatis di sini dan dapat dihapus kapan saja.
                  </p>
                </div>
              ) : (
                watchHistory.map((hist) => {
                  const media = catalog.find((m) => m.id === hist.mediaId);
                  if (!media) return null;
                  return (
                    <div
                      key={hist.mediaId}
                      onClick={() =>
                        startPlayback(
                          media,
                          hist.seasonIndex,
                          hist.episodeIndex,
                          hist.quality,
                          hist.currentTimeSec
                        )
                      }
                      className="group flex items-center gap-3 p-2.5 rounded-2xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/10 transition cursor-pointer"
                    >
                      <div className="relative w-24 aspect-video rounded-xl overflow-hidden bg-zinc-900 flex-none">
                        <ArtworkImage
                          src={media.banner || hist.banner}
                          fallbackSrc={media.poster || hist.banner}
                          alt={hist.title}
                          malId={media.malId}
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
                          <Play className="w-5 h-5 text-white fill-white" />
                        </div>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-bold text-white truncate">
                          {hist.title}
                        </p>
                        <p className="text-[11px] text-zinc-400 truncate mt-0.5">
                          Ep {hist.episodeNumber}: {hist.episodeTitle}
                        </p>
                        <div className="flex items-center gap-2 mt-1.5">
                          <div className="flex-1 h-1 rounded-full bg-white/15 overflow-hidden">
                            <div
                              style={{ width: `${hist.progressPercent}%` }}
                              className="h-full bg-white rounded-full"
                            />
                          </div>
                          <span className="text-[10px] font-semibold text-zinc-400">
                            {hist.progressPercent}%
                          </span>
                        </div>
                      </div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          removeHistoryItem(hist.mediaId);
                        }}
                        title="Hapus item riwayat"
                        aria-label={`Hapus ${hist.title}`}
                        className="w-8 h-8 rounded-full bg-white/[0.06] hover:bg-white hover:text-black text-zinc-300 flex items-center justify-center flex-none transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
      {detailItem && (
        <div
          onClick={() => setDetailMediaId(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xl flex items-start justify-center overflow-y-auto p-3 sm:p-8"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-4xl rounded-3xl overflow-hidden bg-[#0c0c0c] border border-white/15 shadow-[0_24px_80px_rgba(0,0,0,0.95)] my-auto"
          >
            <button
              onClick={() => setDetailMediaId(null)}
              aria-label="Tutup Detail"
              className="absolute top-4 right-4 z-30 w-10 h-10 rounded-full bg-black/75 hover:bg-white hover:text-black text-white border border-white/20 backdrop-blur-xl flex items-center justify-center transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="relative h-64 sm:h-96 w-full overflow-hidden">
              <ArtworkImage
                src={detailItem.banner}
                fallbackSrc={detailItem.poster}
                alt={detailItem.title}
                malId={detailItem.malId}
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0c0c0c] via-[#0c0c0c]/35 to-transparent" />
              <div className="absolute bottom-5 left-5 right-5 sm:left-8 sm:right-8 space-y-3">
                {detailItem.isSigmaOriginal && (
                  <span className="inline-block px-2.5 py-0.5 rounded bg-black/75 backdrop-blur-md border border-white/25 text-white text-[10px] font-black tracking-widest uppercase">
                    {detailItem.type === 'Movie' ? 'Σ MOVIE' : 'Σ SERIES'}
                  </span>
                )}
                <h2 className="text-2xl sm:text-4xl font-black text-white">
                  {detailItem.title}
                </h2>
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    onClick={() =>
                      startPlayback(detailItem, selectedDetailSeasonIdx, 0, '1080p FHD')
                    }
                    className="flex items-center gap-2 px-6 py-2.5 rounded-md bg-white hover:bg-zinc-200 text-black font-bold text-sm transition cursor-pointer"
                  >
                    <Play className="w-4 h-4 fill-black" />
                    <span>Putar Episode 1</span>
                  </button>
                  <button
                    onClick={() => toggleMyList(detailItem.id)}
                    className="flex items-center gap-2 px-4 py-2.5 rounded-md bg-white/15 hover:bg-white/25 backdrop-blur-xl border border-white/20 text-white text-sm font-semibold transition cursor-pointer"
                  >
                    {myListIds.includes(detailItem.id) ? (
                      <>
                        <Check className="w-4 h-4" />
                        <span>Tersimpan</span>
                      </>
                    ) : (
                      <>
                        <Plus className="w-4 h-4" />
                        <span>Daftar Saya</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
            <div className="p-5 sm:p-8 space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div className="md:col-span-2 space-y-3">
                  <div className="flex flex-wrap items-center gap-2.5 text-xs">
                    <span className="text-zinc-300 font-semibold">{detailItem.year}</span>
                    <span className="px-2 py-0.5 rounded border border-white/25 text-zinc-200">
                      {detailItem.maturity}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white/10 text-zinc-200 font-semibold">
                      ★ {detailItem.rating}
                    </span>
                    <span className={detailItem.status === "Ongoing" ? "inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-400" : "inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800/80 px-2 py-0.5 text-xs font-medium text-zinc-300"}>{detailItem.status === "Ongoing" ? <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> : null}{detailItem.status === "Ongoing" ? "Ongoing" : "Tamat"}</span>
                    {detailItem.status === "Ongoing" && detailItem.airingSchedule && (
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-xs font-medium text-sky-300">
                        Update tiap {detailItem.airingSchedule}{detailItem.nextEpisodeNumber ? ` • Ep ${detailItem.nextEpisodeNumber}` : ''}
                      </span>
                    )}
                  </div>
                  <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                    {detailItem.synopsis}
                  </p>
                  {detailOfficialLinks.length > 0 && (
                    <div className="pt-2 space-y-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>Platform Streaming Resmi</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {detailOfficialLinks.map((link) => {
                          const isMuse = /muse|youtube/i.test(link.name);
                          return (
                            <a
                              key={`${link.name}-${link.url}`}
                              href={link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition ${
                                isMuse
                                  ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border-emerald-400/40'
                                  : 'bg-white/[0.06] hover:bg-white/15 text-zinc-200 border-white/15'
                              }`}
                            >
                              <span>{isMuse ? `Muse Indonesia / ${link.name}` : link.name}</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
                <div className="space-y-2 text-xs text-zinc-400 bg-white/[0.03] border border-white/10 rounded-2xl p-4">
                  <p>
                    <span className="text-zinc-500">Judul Asli:</span>{' '}
                    <span className="text-zinc-200">{detailItem.japaneseTitle}</span>
                  </p>
                  <p>
                    <span className="text-zinc-500">Studio:</span>{' '}
                    <span className="text-zinc-200">{detailItem.studio}</span>
                  </p>
                  <p>
                    <span className="text-zinc-500">Genre:</span>{' '}
                    <span className="text-zinc-200">{detailItem.genres.join(', ')}</span>
                  </p>
                </div>
              </div>
              <div className="space-y-4 pt-2 border-t border-white/10">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-base sm:text-lg font-bold text-white">
                      Daftar Episode
                    </h3>
                    {loadingEpisodesFor === detailItem.id && (
                      <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-white/10 text-zinc-300 animate-pulse">
                        Memuat episode...
                      </span>
                    )}
                  </div>
                  {detailItem.seasons.length > 1 && (
                    <div className="flex items-center gap-2">
                      {detailItem.seasons.map((s, idx) => (
                        <button
                          key={s.id}
                          onClick={() => setSelectedDetailSeasonIdx(idx)}
                          className={`px-3.5 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                            selectedDetailSeasonIdx === idx
                              ? 'bg-white text-black border-white'
                              : 'bg-white/5 text-zinc-300 border-white/15 hover:bg-white/15'
                          }`}
                        >
                          {s.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="space-y-2.5">
                  {detailItem.seasons[selectedDetailSeasonIdx]?.episodes.map(
                    (ep, epIdx) => {
                      const hasOfficialMuse = ep.sources.some((s) => s.isOfficial);
                      const episodeFallbackThumb = getEpisodeFallbackThumbnail(
                        detailItem.id,
                        ep.number,
                        detailItem.title,
                        epIdx
                      );
                      return (
                        <div
                          key={ep.id}
                          onClick={() =>
                            startPlayback(
                              detailItem,
                              selectedDetailSeasonIdx,
                              epIdx,
                              '720p HD'
                            )
                          }
                          className="group flex items-center gap-3.5 sm:gap-5 p-3 rounded-2xl bg-white/[0.03] hover:bg-white/[0.09] border border-white/5 hover:border-white/25 transition cursor-pointer"
                        >
                          <span className="w-6 text-center text-sm sm:text-base font-bold text-zinc-500 group-hover:text-white">
                            {ep.number}
                          </span>
                          <div className="relative w-28 sm:w-36 aspect-video rounded-xl overflow-hidden bg-zinc-900 flex-none">
                            <ArtworkImage
                              src={ep.thumbnail || episodeFallbackThumb}
                              fallbackSrc={episodeFallbackThumb}
                              alt={ep.title}
                              malId={detailItem.malId}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                            />
                            <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
                              <Play className="w-6 h-6 text-white fill-white" />
                            </div>
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <h4 className="text-xs sm:text-sm font-bold text-white truncate">
                                  {ep.title}
                                </h4>
                                {hasOfficialMuse && (
                                  <span className="flex-none px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-[9px] font-black text-emerald-300 uppercase">
                                    Muse ID
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] text-zinc-400 flex-none">
                                {ep.duration}
                              </span>
                            </div>
                            <p className="text-[11px] sm:text-xs text-zinc-400 line-clamp-2 mt-1">
                              {ep.synopsis}
                            </p>
                          </div>
                        </div>
                      );
                    }
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {playerState &&
        activePlayerMedia &&
        activeSeason &&
        activeEpisode &&
        activeSource && (
          <div className="fixed inset-0 z-50 bg-[#050505]/95 backdrop-blur-2xl flex flex-col overflow-y-auto">
            <div className="max-w-[1440px] mx-auto w-full px-4 sm:px-8 py-3.5 sm:py-4 border-b border-white/10">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-4 min-w-0">
                  <div className="flex items-center justify-between sm:justify-start gap-2">
                    <button
                      onClick={() => setPlayerState(null)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/10 hover:bg-white hover:text-black text-white text-xs font-bold transition cursor-pointer"
                    >
                      <ChevronLeft className="w-4 h-4" />
                      <span>Kembali</span>
                    </button>
                    <span className="sm:hidden text-[10px] font-black px-2.5 py-1 rounded-full bg-white/10 border border-white/20 text-white uppercase tracking-wider">
                      {activePlayerMedia.type === 'Movie' ? 'Σ MOVIE' : 'Σ SERIES'}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="hidden sm:inline-flex flex-none text-[10px] font-black px-2 py-0.5 rounded bg-white/10 border border-white/20 text-white uppercase tracking-wider">
                        {activePlayerMedia.type === 'Movie' ? 'Σ MOVIE' : 'Σ SERIES'}
                      </span>
                      <h2 className="text-base sm:text-lg font-black text-white truncate">
                        {activePlayerMedia.title}
                      </h2>
                      {activeSource.isOfficial && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-[10px] font-black text-emerald-300 uppercase">
                          <ShieldCheck className="w-3 h-3" />
                          <span>Resmi</span>
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-400 truncate mt-0.5">
                      {activeSeason.name} • Ep {activeEpisode.number}:{' '}
                      {activeEpisode.title}
                    </p>
                  </div>
                </div>
                {availableQualityButtons.length > 1 && (<div className="grid grid-cols-3 sm:inline-flex items-center gap-1 bg-white/[0.06] border border-white/10 p-1 rounded-full w-full sm:w-auto">
                  {availableQualityButtons.map((q) => {
                    const isSelected = q === playerState.quality;
                    const isLocked1080 = q === '1080p FHD' && !has1080pAvailable;
                    return (
                      <button
                        key={q}
                        onClick={() => handleChangeQuality(q)}
                        className={`px-3 py-1.5 sm:py-1 rounded-full text-[11px] font-bold text-center whitespace-nowrap transition cursor-pointer ${
                          isSelected
                            ? 'bg-white text-black shadow-sm'
                            : isLocked1080
                            ? 'text-zinc-500 hover:text-amber-300'
                            : 'text-zinc-300 hover:text-white'
                        }`}
                      >
                        {q}
                      </button>
                    );
                  })}
                </div>)}
              </div>
              {qualityWarning && (
                <div className="mt-3 flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-amber-500/15 border border-amber-400/40 text-amber-200 text-xs">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-400 flex-none" />
                    <span>{qualityWarning}</span>
                  </div>
                  <button
                    onClick={() => setQualityWarning(null)}
                    className="text-amber-300 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
            <div className="max-w-[1440px] mx-auto w-full px-4 sm:px-8 py-4 sm:py-6 grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6 flex-1">
              <div className="lg:col-span-2 space-y-3 sm:space-y-4">
                <div className="relative aspect-video w-full rounded-2xl overflow-hidden bg-black border border-white/15 shadow-[0_20px_70px_rgba(0,0,0,0.95)]">
                  {activeEmbedUrl ? (
                    <iframe
                      key={`${activeEmbedUrl}-${selectedServerIdx}`}
                      src={activeEmbedUrl}
                      title={`${activePlayerMedia.title} - Episode ${activeEpisode.number}`}
                      allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                      allowFullScreen
                      className="w-full h-full border-0 bg-black"
                    />
                  ) : (
                    <CinemaVideoPlayer
                      videoRef={videoRef}
                      streamCandidates={resolvedStreamCandidates}
                      poster=""
                      quality={playerState.quality}
                      availableQualities={activeEpisode.sources
                        .filter((s) => !(s.quality === '1080p FHD' && !has1080pAvailable))
                        .map((s) => s.quality)}
                      resumeAtSec={playerState.resumeAtSec}
                      skipTimes={skipTimes}
                      hasPrevEpisode={playerState.episodeIndex > 0}
                      hasNextEpisode={
                        playerState.episodeIndex + 1 < activeSeason.episodes.length
                      }
                      onPrevEpisode={() => {
                        if (playerState.episodeIndex > 0) {
                          startPlayback(
                            activePlayerMedia,
                            playerState.seasonIndex,
                            playerState.episodeIndex - 1,
                            playerState.quality,
                            0
                          );
                        }
                      }}
                      onNextEpisode={() => {
                        if (
                          playerState.episodeIndex + 1 <
                          activeSeason.episodes.length
                        ) {
                          startPlayback(
                            activePlayerMedia,
                            playerState.seasonIndex,
                            playerState.episodeIndex + 1,
                            playerState.quality,
                            0
                          );
                        }
                      }}
                      onSelectQuality={handleChangeQuality}
                      onTimeUpdate={handleVideoTimeUpdate}
                      onEnded={handleVideoEnded}
                      onAllSourcesFailed={() => {
                        if (
                          isMp4UploadSource &&
                          extractTargetUrl &&
                          extractRetriedForIdx !== selectedServerIdx
                        ) {
                          setExtractRetriedForIdx(selectedServerIdx);
                          setExtractRetryKey((k) => k + 1);
                          return;
                        }
                        triggerServerFallback(selectedServerIdx);
                      }}
                    />
                  )}
                  {streamUnavailable && !activeEmbedUrl && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/85 text-center px-6">
                      <p className="text-sm font-bold text-white">Video tidak dapat diputar</p>
                      <p className="text-xs text-zinc-400">
                        Coba ganti server di bawah atau putar langsung melalui platform resmi.
                      </p>
                      {playerOfficialLinks.length > 0 && (
                        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                          {playerOfficialLinks.map((link) => (
                            <a
                              key={`${link.name}-${link.url}`}
                              href={link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 text-black text-xs font-black hover:bg-emerald-400 transition"
                            >
                              <span>Tonton di {link.name}</span>
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {(activeEpisode.sources.length > 0 || playerOfficialLinks.length > 0) && (() => {
                  const hasMuse = activeEpisode.sources.some((s) => s.isOfficial);
                  const hasNontonAnime = activeEpisode.sources.some((s) =>
                    (s.serverName || '').toLowerCase().includes('[nontonanime]')
                  );
                  const hasAnoboy = activeEpisode.sources.some((s) =>
                    (s.serverName || '').toLowerCase().includes('[anoboy]')
                  );
                  const hasOtaku = activeEpisode.sources.some((s) =>
                    (s.serverName || '').toLowerCase().includes('[otakudesu]')
                  );
                  const hasSameha = activeEpisode.sources.some((s) =>
                    (s.serverName || '').toLowerCase().includes('[samehadaku]')
                  );
                  const indexedSources = activeEpisode.sources
                    .map((srv, originalIdx) => ({ srv, originalIdx }))
                    .filter(({ srv }) => {
                      const name = (srv.serverName || '').toLowerCase();
                      if (serverSourceFilter === 'MUSE') {
                        return Boolean(srv.isOfficial);
                      }
                      if (serverSourceFilter === 'NONTONANIME') {
                        return name.includes('[nontonanime]');
                      }
                      if (serverSourceFilter === 'ANOBOY') {
                        return name.includes('[anoboy]');
                      }
                      if (serverSourceFilter === 'OTAKUDESU') {
                        return name.includes('[otakudesu]');
                      }
                      if (serverSourceFilter === 'SAMEHADAKU') {
                        return name.includes('[samehadaku]');
                      }
                      return true;
                    });

                  return (
                    <div className="p-3.5 sm:p-4 rounded-2xl bg-white/[0.04] border border-white/10 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                        <span className="inline-flex items-center gap-1.5 font-bold text-zinc-200">
                          <Server className="w-3.5 h-3.5" />
                          <span>
                            Pilih Server ({indexedSources.length}/{activeEpisode.sources.length})
                          </span>
                        </span>
                        {(hasMuse || hasNontonAnime || hasAnoboy || hasOtaku || hasSameha) && (
                          <div className="flex flex-wrap items-center gap-1 bg-black/50 p-1 rounded-lg border border-white/10">
                            {(
                              [
                                { id: 'ALL', label: 'Semua' },
                                ...(hasMuse
                                  ? [{ id: 'MUSE', label: 'Muse ID (Resmi)' }]
                                  : []),
                                ...(hasNontonAnime
                                  ? [{ id: 'NONTONANIME', label: 'NontonAnime' }]
                                  : []),
                                ...(hasAnoboy
                                  ? [{ id: 'ANOBOY', label: 'Anoboy' }]
                                  : []),
                                ...(hasOtaku
                                  ? [{ id: 'OTAKUDESU', label: 'Otakudesu' }]
                                  : []),
                                ...(hasSameha
                                  ? [{ id: 'SAMEHADAKU', label: 'Samehadaku' }]
                                  : []),
                              ] as Array<{
                                id: 'ALL' | 'MUSE' | 'NONTONANIME' | 'ANOBOY' | 'OTAKUDESU' | 'SAMEHADAKU';
                                label: string;
                              }>
                            ).map((tab) => (
                              <button
                                key={tab.id}
                                onClick={() => setServerSourceFilter(tab.id)}
                                className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                                  serverSourceFilter === tab.id
                                    ? 'bg-white text-black'
                                    : 'text-zinc-400 hover:text-white'
                                }`}
                              >
                                {tab.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-52 overflow-y-auto no-scrollbar pr-0.5">
                        {[...indexedSources]
                          .sort((a, b) => {
                            const qDiff =
                              sourceQualityRank(b.srv.quality) -
                              sourceQualityRank(a.srv.quality);
                            if (qDiff !== 0) return qDiff;
                            return (a.srv.serverName || a.srv.label || '').localeCompare(
                              b.srv.serverName || b.srv.label || ''
                            );
                          })
                          .map(({ srv, originalIdx }) => {
                            const isCurrentServer = originalIdx === selectedServerIdx;
                            const fullName = srv.serverName || srv.label || 'Server';
                            const brandMatch = fullName.match(/^\[([^\]]+)\]\s*/);
                            const brandLabel = brandMatch
                              ? brandMatch[1]
                              : srv.isOfficial
                              ? 'Resmi'
                              : 'Server';
                            const cleanLabel =
                              fullName
                                .replace(/^\[[^\]]+\]\s*/, '')
                                .replace(/\s+(1080p FHD|720p HD|480p SD)$/i, '')
                                .trim() || brandLabel;
                            const shortQuality = (srv.quality || srv.label || '').split(' ')[0];
                            const sourceHost = (() => {
                              try {
                                return new URL(srv.url || srv.embedUrl || '').hostname.replace(/^www\./, '');
                              } catch {
                                return '';
                              }
                            })();
                            return (
                              <button
                                key={srv.id || `${fullName}-${originalIdx}`}
                                title={fullName}
                                onClick={() => {
                                  setSelectedServerIdx(originalIdx);
                                  setQualityWarning(null);
                                  setPlayerState((prev) =>
                                    prev ? { ...prev, quality: srv.quality } : prev
                                  );
                                }}
                                className={`group flex items-center gap-2.5 px-3 py-2.5 rounded-xl border text-left transition cursor-pointer ${
                                  isCurrentServer
                                    ? 'bg-white text-black border-white shadow-[0_6px_24px_rgba(255,255,255,0.12)]'
                                    : srv.isOfficial
                                    ? 'bg-emerald-500/10 text-emerald-200 border-emerald-400/30 hover:bg-emerald-500/20'
                                    : 'bg-white/[0.04] text-zinc-200 border-white/10 hover:bg-white/[0.09] hover:border-white/20'
                                }`}
                              >
                                <span
                                  className={`flex-none w-7 h-7 rounded-lg flex items-center justify-center ${
                                    isCurrentServer
                                      ? 'bg-black/10 text-black'
                                      : 'bg-white/10 text-zinc-200 group-hover:bg-white/15'
                                  }`}
                                >
                                  {isCurrentServer ? (
                                    <Check className="w-3.5 h-3.5" />
                                  ) : srv.isOfficial ? (
                                    <ShieldCheck className="w-3.5 h-3.5" />
                                  ) : (
                                    <Server className="w-3.5 h-3.5" />
                                  )}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="flex items-center gap-1.5 min-w-0">
                                    <span className="truncate text-xs font-bold">{cleanLabel}</span>
                                    {shortQuality && (
                                      <span
                                        className={`flex-none px-1.5 py-0.5 rounded-md text-[10px] font-black tracking-wide ${
                                          isCurrentServer
                                            ? 'bg-black/10 text-black'
                                            : srv.quality === '1080p FHD'
                                            ? 'bg-emerald-500/15 text-emerald-300'
                                            : srv.quality === '720p HD'
                                            ? 'bg-sky-500/15 text-sky-300'
                                            : 'bg-white/10 text-zinc-300'
                                        }`}
                                      >
                                        {shortQuality}
                                      </span>
                                    )}
                                  </span>
                                  <span
                                    className={`block truncate text-[10px] font-medium ${
                                      isCurrentServer ? 'text-black/55' : 'text-zinc-500'
                                    }`}
                                  >
                                    {brandLabel}
                                    {sourceHost ? ` • ${sourceHost}` : ''}
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                      </div>

                      {playerOfficialLinks.length > 0 && (
                        <div className="pt-2 border-t border-white/10 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-zinc-400">
                            Tautan Platform Resmi:
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {playerOfficialLinks.map((link) => (
                              <a
                                key={`${link.name}-${link.url}`}
                                href={link.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white/[0.06] hover:bg-white/15 border border-white/15 text-[11px] font-bold text-zinc-200 transition"
                              >
                                <span>{link.name}</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 sm:p-4 rounded-2xl bg-white/[0.04] border border-white/10">
                  <div className="flex items-center justify-between sm:justify-start gap-3 text-xs text-zinc-300">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/10 font-semibold text-white">
                      <Subtitles className="w-3.5 h-3.5" />
                      {activeSource.label}
                    </span>
                    <span className="text-zinc-400">
                      Bitrate: {activeSource.bitrate}
                    </span>
                  </div>
                  {playerState.episodeIndex + 1 < activeSeason.episodes.length && (
                    <button
                      onClick={() =>
                        startPlayback(
                          activePlayerMedia,
                          playerState.seasonIndex,
                          playerState.episodeIndex + 1,
                          playerState.quality,
                          0
                        )
                      }
                      className="w-full sm:w-auto flex items-center justify-center gap-2 px-4 py-2.5 sm:py-2 rounded-xl sm:rounded-lg bg-white hover:bg-zinc-200 text-black text-xs font-bold transition cursor-pointer"
                    >
                      <span>Episode Berikutnya</span>
                      <SkipForward className="w-4 h-4 fill-black" />
                    </button>
                  )}
                </div>
              </div>
              <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-4 flex flex-col max-h-[600px]">
                <div className="flex items-center justify-between pb-3 mb-3 border-b border-white/10">
                  <span className="text-xs font-bold uppercase tracking-wider text-white flex items-center gap-2">
                    {activePlayerMedia.type === 'Movie' ? (
                      <Film className="w-4 h-4" />
                    ) : (
                      <Tv className="w-4 h-4" />
                    )}
                    <span>Pilih Episode</span>
                  </span>
                  <span className="text-[11px] text-zinc-400 flex items-center gap-1">
                    <Sparkles className="w-3 h-3" />
                    Instant Switch
                  </span>
                </div>
                {activePlayerMedia.seasons.length > 1 && (
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-3 mb-3 border-b border-white/10">
                    {activePlayerMedia.seasons.map((s, idx) => (
                      <button
                        key={s.id}
                        onClick={() =>
                          startPlayback(
                            activePlayerMedia,
                            idx,
                            0,
                            playerState.quality,
                            0
                          )
                        }
                        className={`px-3 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition cursor-pointer ${
                          playerState.seasonIndex === idx
                            ? 'bg-white text-black'
                            : 'bg-white/10 text-zinc-300 hover:bg-white/20'
                        }`}
                      >
                        {s.name}
                      </button>
                    ))}
                  </div>
                )}
                <div className="space-y-2 overflow-y-auto no-scrollbar pr-1">
                  {activeSeason.episodes.map((ep, idx) => {
                    const isCurrent = idx === playerState.episodeIndex;
                    const hasMuseEp = ep.sources.some((s) => s.isOfficial);
                    return (
                      <button
                        key={ep.id}
                        onClick={() =>
                          startPlayback(
                            activePlayerMedia,
                            playerState.seasonIndex,
                            idx,
                            playerState.quality,
                            0
                          )
                        }
                        className={`w-full text-left p-3 rounded-xl border transition flex items-center gap-3 cursor-pointer ${
                          isCurrent
                            ? 'bg-white text-black border-white font-bold'
                            : 'bg-white/[0.03] hover:bg-white/[0.09] text-white border-white/10'
                        }`}
                      >
                        <span
                          className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-black flex-none ${
                            isCurrent
                              ? 'bg-black text-white'
                              : 'bg-white/10 text-zinc-300'
                          }`}
                        >
                          {ep.number}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <p className="text-xs truncate">{ep.title}</p>
                            {hasMuseEp && !isCurrent && (
                              <span className="flex-none px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 text-[9px] font-black">
                                MUSE
                              </span>
                            )}
                          </div>
                          <p
                            className={`text-[10px] mt-0.5 ${
                              isCurrent ? 'text-zinc-700' : 'text-zinc-400'
                            }`}
                          >
                            {ep.duration} •{' '}
                            {isCurrent ? 'Sedang Diputar' : 'Klik untuk Putar'}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}
      <footer className="border-t border-white/10 bg-[#050505]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-10 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-zinc-500">
          <span className="font-black text-sm tracking-wider text-white">Σ-Stream</span>
          <button
            onClick={() => setHistoryOpen(true)}
            className="text-zinc-400 hover:text-white transition cursor-pointer"
          >
            Riwayat Tontonan ({watchHistory.length})
          </button>
        </div>
      </footer>
    </div>
  );
}