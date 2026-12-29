import fs from 'node:fs';

const REPO = '/home/sigma/Documents/Project_Strean_Anime_Movie';
const catalog = JSON.parse(fs.readFileSync(REPO + '/public/catalog.json', 'utf8'));
const nnMap = JSON.parse(fs.readFileSync('/tmp/nn-map.json', 'utf8')).map;
const cacheFile = '/tmp/pipeline/nnthumbs/index.json';
let index = {}; try { index = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}

const THUMB_RE = /^[A-Za-z0-9]+\.jpg$/;

// Normalize previously stored values (some contain /storage/thumbnails/ in the path).
for (const k of Object.keys(index)) {
  const v = index[k];
  if (!v) { index[k] = ''; continue; }
  const base = String(v).split('?')[0].split('/').pop() || '';
  index[k] = THUMB_RE.test(base) ? 'https://image.tmdb.org/t/p/original/' + base : '';
}

function normalize(og) {
  if (!og) return '';
  let c = String(og).trim();
  if (c.startsWith('/')) {
    if (!c.startsWith('/storage/thumbnails/')) return '';
    const base = c.split('/').pop();
    if (!THUMB_RE.test(base)) return '';
    return 'https://image.tmdb.org/t/p/original/' + base;
  }
  if (/^https?:\/\//i.test(c)) {
    let u; try { u = new URL(c); } catch { return ''; }
    if (u.hostname === 'image.tmdb.org') {
      const base = u.pathname.split('/').pop();
      return THUMB_RE.test(base) ? 'https://image.tmdb.org/t/p/original/' + base : '';
    }
    return '';
  }
  return '';
}

const jobs = [];
for (const x of catalog) {
  for (const slug of nnMap[x.id] || []) {
    let d; try { d = JSON.parse(fs.readFileSync('/tmp/nn-cache/' + slug + '.json', 'utf8')); } catch { continue; }
    for (const e of d.episodes || []) {
      const n = +e.episode_number;
      if (!Number.isFinite(n) || n < 1) continue;
      const key = slug + '#' + n;
      // NN cache thumbnail (tmdb) is a valid candidate too
      if (!index[key]) {
        const direct = normalize(e.thumbnail);
        if (direct) { index[key] = direct; continue; }
      }
      if (index[key]) continue;
      jobs.push({ key, url: `https://nontonanime.id/${slug}-episode-${n}/` });
    }
  }
}
console.log('jobs', jobs.length);

let idx = 0, ok = 0, fail = 0;
async function worker() {
  while (idx < jobs.length) {
    const j = jobs[idx++];
    let got = '';
    for (let attempt = 0; attempt < 2 && !got; attempt++) {
      try {
        const r = await fetch(j.url, { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' }, redirect: 'follow' });
        if (!r.ok) continue;
        const html = await r.text();
        const m = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/) || html.match(/<meta[^>]+content="([^"]+)"[^>]+property="og:image"/);
        got = normalize(m ? m[1] : '');
      } catch {}
    }
    if (got) { index[j.key] = got; ok++; } else { fail++; index[j.key] = ''; }
    if ((ok + fail) % 25 === 0) {
      console.log('progress', ok + fail, '/', jobs.length, 'ok', ok, 'fail', fail);
      fs.writeFileSync(cacheFile, JSON.stringify(index));
    }
    await new Promise(res => setTimeout(res, 60));
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
fs.writeFileSync(cacheFile, JSON.stringify(index));
const filled = Object.values(index).filter(Boolean).length;
console.log('done ok', ok, 'fail', fail, 'total filled', filled, '/', Object.keys(index).length);
