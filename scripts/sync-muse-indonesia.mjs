import fs from 'node:fs/promises';
import path from 'node:path';

const YT_API_KEY = process.env.YT_API_KEY || 'ISI_API_KEY_YOUTUBE_KAMU';
const MUSE_CHANNEL_ID = 'UCxxnxya_32jcKj4yN1_kD7A'; // Channel resmi Muse Indonesia
const CATALOG_PATH = path.resolve('public/catalog.json');
const EPISODES_DIR = path.resolve('public/episodes');

function normalizeTitle(str) {
  return (str || '')
    .toLowerCase()
    .replace(/\[.*?\]|\(.*?\)|subtitle indonesia|sub indo|muse indonesia/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isMatch(catalogTitle, playlistTitle) {
  const a = normalizeTitle(catalogTitle);
  const b = normalizeTitle(playlistTitle);
  if (!a || !b) return false;
  return b.includes(a) || a.includes(b);
}

async function fetchAllMusePlaylists() {
  const playlists = [];
  let pageToken = '';

  do {
    const url = new URL('https://www.googleapis.com/youtube/v3/playlists');
    url.searchParams.set('part', 'snippet,contentDetails');
    url.searchParams.set('channelId', MUSE_CHANNEL_ID);
    url.searchParams.set('maxResults', '50');
    url.searchParams.set('key', YT_API_KEY);
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetch(url);
    if (!res.ok) throw new Error(`YouTube API Error: ${res.status} ${await res.text()}`);
    const data = await res.json();

    for (const item of data.items || []) {
      playlists.push({
        id: item.id,
        title: item.snippet?.title || '',
        itemCount: item.contentDetails?.itemCount || 0,
      });
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return playlists;
}

async function fetchPlaylistVideos(playlistId) {
  const videos = [];
  let pageToken = '';

  do {
    const url = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('playlistId', playlistId);
    url.searchParams.set('maxResults', '50');
    url.searchParams.set('key', YT_API_KEY);
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetch(url);
    if (!res.ok) break;
    const data = await res.json();

    for (const item of data.items || []) {
      const sn = item.snippet;
      const videoId = sn?.resourceId?.videoId;
      const vidTitle = sn?.title || '';
      if (!videoId || /private video|deleted video/i.test(vidTitle)) continue;

      // Ekstrak nomor episode dari judul video Muse Indonesia (misal: "... - Episode 01 [Takarir Indonesia]")
      const epMatch = vidTitle.match(/episode\s*0*(\d+(?:\.\d+)?)/i) || vidTitle.match(/\bep\s*0*(\d+)/i);
      const epNumber = epMatch ? Number(epMatch[1]) : (sn.position ?? videos.length) + 1;

      videos.push({
        number: epNumber,
        title: vidTitle,
        videoId,
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?rel=0`,
        watchUrl: `https://www.youtube.com/watch?v=${videoId}`,
      });
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return videos.sort((a, b) => a.number - b.number);
}

async function main() {
  if (!YT_API_KEY || YT_API_KEY === 'ISI_API_KEY_YOUTUBE_KAMU') {
    console.error('Set environment variable YT_API_KEY terlebih dahulu!');
    process.exit(1);
  }

  console.log('Mengambil daftar playlist resmi Muse Indonesia...');
  const playlists = await fetchAllMusePlaylists();
  console.log(`Total playlist ditemukan di Muse Indonesia: ${playlists.length}`);

  const catalog = JSON.parse(await fs.readFile(CATALOG_PATH, 'utf8'));
  let matchedTitles = 0;

  for (const anime of catalog) {
    const matchedPl = playlists.find((pl) => isMatch(anime.title, pl.title));
    if (!matchedPl) continue;

    const videos = await fetchPlaylistVideos(matchedPl.id);
    if (videos.length === 0) continue;

    const epPath = path.join(EPISODES_DIR, `${anime.id}.json`);
    let epData = { id: anime.id, title: anime.title, episodes: [] };
    try {
      epData = JSON.parse(await fs.readFile(epPath, 'utf8'));
    } catch {}

    const epMap = new Map((epData.episodes || []).map((ep) => [Number(ep.number), ep]));

    for (const v of videos) {
      const existing = epMap.get(v.number) || {
        number: v.number,
        title: `Episode ${v.number}`,
        servers: [],
      };

      const museServer = {
        serverName: 'Muse Indonesia (YouTube Resmi 1080p)',
        quality: '1080p FHD',
        url: v.watchUrl,
        embedUrl: v.embedUrl,
        isOfficial: true,
      };

      const filteredServers = (existing.servers || []).filter(
        (s) => !s.embedUrl?.includes(v.videoId)
      );
      existing.servers = [museServer, ...filteredServers];
      existing.url = v.embedUrl;
      existing.embedUrl = v.embedUrl;
      epMap.set(v.number, existing);
    }

    epData.episodes = Array.from(epMap.values()).sort((a, b) => a.number - b.number);
    await fs.writeFile(epPath, JSON.stringify(epData, null, 2));
    matchedTitles++;
    console.log(`[MUSE ID] ${anime.title} -> Terhubung dengan "${matchedPl.title}" (${videos.length} ep)`);
  }

  console.log(`\nSelesai! ${matchedTitles} judul katalog berhasil terhubung ke Muse Indonesia.`);
}

main();