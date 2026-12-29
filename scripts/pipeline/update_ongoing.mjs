import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const CATALOG_PATH = path.join(ROOT, 'public', 'catalog.json');
const EP_DIR = path.join(ROOT, 'public', 'episodes');
const PIPE_DIR = path.join(ROOT, 'scripts', 'pipeline');

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

const catalog = readJson(CATALOG_PATH, null);
if (!catalog) {
  console.error('catalog.json tidak ditemukan');
  process.exit(1);
}

const list = Array.isArray(catalog) ? catalog : (catalog.items || catalog.anime || []);
const ongoing = list.filter((item) => {
  const s = String(item.status || '').toLowerCase();
  return s.includes('ongoing') || s.includes('airing') || item.slug === 'one-piece';
});

const scraped = readJson(path.join(PIPE_DIR, 'eps-scraped.json'), {});
let updated = 0;

for (const item of ongoing) {
  const slug = item.slug || item.id;
  if (!slug) continue;
  const epPath = path.join(EP_DIR, `${slug}.json`);
  const epData = readJson(epPath, null);
  if (!epData || !Array.isArray(epData.episodes)) continue;

  const existing = new Set(epData.episodes.map((e) => Number(e.number)));
  const candidates = scraped[slug] || [];
  let added = 0;

  for (const row of candidates) {
    const match = String(row.title || row.u || '').match(/(?:episode|ep)[\s-]*(\d+)/i);
    if (!match) continue;
    const num = Number(match[1]);
    if (!num || existing.has(num)) continue;

    const links = (row.rows || []).flatMap((r) => r.links || []);
    if (!links.length) continue;

    const first = links[0];
    epData.episodes.push({
      number: num,
      title: `Episode ${num}`,
      duration: '24m',
      synopsis: `${item.title || slug} — Episode ${num}.`,
      thumbnail: item.thumbnail || item.cover || '',
      url: first,
      embedUrl: first,
      servers: links.map((u) => ({
        serverName: 'Auto Update',
        quality: '720p HD',
        label: '720p HD',
        bitrate: '',
        url: u,
        embedUrl: u
      }))
    });
    existing.add(num);
    added += 1;
  }

  if (added > 0) {
    epData.episodes.sort((a, b) => Number(a.number) - Number(b.number));
    fs.writeFileSync(epPath, JSON.stringify(epData, null, 2));
    if ('totalEpisodes' in item) item.totalEpisodes = epData.episodes.length;
    if ('episodeCount' in item) item.episodeCount = epData.episodes.length;
    updated += added;
    console.log(`${slug}: +${added} episode`);
  }
}

if (updated > 0) {
  fs.writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2));
  console.log(`Selesai, total +${updated} episode`);
} else {
  console.log(`Cek ${ongoing.length} judul ongoing, belum ada episode baru`);
}
