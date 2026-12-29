import fs from 'node:fs';

const rep = JSON.parse(fs.readFileSync('/tmp/pipeline/build-report.json', 'utf8'));
const outFile = '/tmp/pipeline/m4u-thumbs.json';
let out = {}; try { out = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch {}

const jobs = [];
for (const u of rep.unresolvedThumbs) {
  const key = u.id + '#' + u.n;
  if (out[key]) continue;
  const srv = u.servers.find(s => /mp4upload\.com/.test(s.u || ''));
  if (!srv) continue;
  let id = (String(srv.u).match(/(?:embed-)?([a-z0-9]+)\.html?$/) || [])[1] || (String(srv.u).split('/').pop() || '').replace(/\.html?$/, '');
  if (!/^[a-z0-9]+$/.test(id)) continue;
  jobs.push({ key, id });
}
console.log('jobs', jobs.length);

let idx = 0, ok = 0, fail = 0;
async function worker() {
  while (idx < jobs.length) {
    const j = jobs[idx++];
    let url = '';
    for (let a = 0; a < 2 && !url; a++) {
      try {
        const r = await fetch('https://www.mp4upload.com/embed-' + j.id + '.html', { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' } });
        if (!r.ok) continue;
        const h = await r.text();
        const m = h.match(/https:\/\/a\d+\.mp4upload\.com\/i\/[^"'\s]+\/[A-Za-z0-9]+\.jpg/);
        if (m) url = m[0];
      } catch {}
    }
    if (url) {
      try {
        const v = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (v.ok && (v.headers.get('content-type') || '').includes('image')) { out[j.key] = url; ok++; }
        else { fail++; out[j.key] = ''; }
      } catch { fail++; out[j.key] = ''; }
    } else { fail++; out[j.key] = ''; }
    if ((ok + fail) % 20 === 0) { console.log('progress', ok + fail, '/', jobs.length, 'ok', ok, 'fail', fail); fs.writeFileSync(outFile, JSON.stringify(out)); }
    await new Promise(res => setTimeout(res, 80));
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
fs.writeFileSync(outFile, JSON.stringify(out));
console.log('done ok', ok, 'fail', fail, 'filled', Object.values(out).filter(Boolean).length);
