import fs from 'node:fs';

// usage: node ab_batch.mjs <slug-prefix> [maxEps]
const prefix = process.argv[2];
const maxEps = Number(process.argv[3] || 999);
if (!prefix) { console.error('usage: node ab_batch.mjs <slug-prefix>'); process.exit(1); }

const sitemap = fs.readFileSync('/tmp/anoboy-sitemap-urls.txt', 'utf8').split('\n');
const eps = sitemap
  .filter(u => u.includes(prefix + '-episode-'))
  .map(u => ({ u, n: Number((u.match(/-episode-(\d+)/) || [])[1]) }))
  .filter(x => Number.isFinite(x.n))
  .sort((a, b) => a.n - b.n);
console.log('found', eps.length, 'episode pages for', prefix);

function clean(s) { return s.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&#8211;/g, '-').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim(); }

function parseAnoboy(h) {
  const res = [];
  const blocks = [...h.matchAll(/<span class="udj"[^>]*>([\s\S]*?)<\/span>([\s\S]*?)<\/span>\s*(?:<br\s*\/?>|$)/g)];
  for (const b of blocks) {
    const host = clean(b[1]);
    const anchors = [...b[2].matchAll(/<a class="udl" href="([^"]+)"[^>]*>([^<]*)<\/a>/g)];
    const links = anchors.map(a => ({ url: a[1], quality: clean(a[2]) })).filter(a => a.url && a.url !== 'none');
    if (links.length) res.push({ host, links });
  }
  return res;
}

const out = {};
for (const e of eps.slice(0, maxEps)) {
  try {
    const r = await fetch(e.u, { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' } });
    if (!r.ok) { console.log('ep', e.n, 'HTTP', r.status); continue; }
    const h = await r.text();
    const title = clean((h.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    const blocks = parseAnoboy(h);
    const m4u = blocks.find(b => /m4u|mp4upload/i.test(b.host));
    const all = blocks;
    out[e.n] = { url: e.u, title, blocks: all };
    const k = m4u?.links.find(l => /^1K$/i.test(l.quality))?.url || '';
    console.log('ep', e.n, 'blocks', all.length, 'm4u', m4u ? m4u.links.length : 0, '1K', k || '-');
  } catch (err) {
    console.log('ep', e.n, 'ERR', err.message);
  }
  await new Promise(res => setTimeout(res, 300));
}
fs.mkdirSync('/tmp/pipeline/ab-eps', { recursive: true });
fs.writeFileSync('/tmp/pipeline/ab-eps/' + prefix + '.json', JSON.stringify(out, null, 1));
console.log('saved', Object.keys(out).length, '->', '/tmp/pipeline/ab-eps/' + prefix + '.json');
