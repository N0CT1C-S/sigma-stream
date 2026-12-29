import fs from 'node:fs';
const slug = process.argv[2];
if (!slug) { console.error('usage: node alq.mjs <slug>'); process.exit(1); }
const r = await fetch('https://alqanime.web.id/' + slug + '/', { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' } });
if (!r.ok) { console.log('HTTP', r.status); process.exit(1); }
const h = await r.text();
const title = (h.match(/<title>([^<]+)/) || [])[1] || '';

// Split on <h3> boundaries so every episode block is captured (including the last one).
const parts = h.split(/<h3>/).slice(1);
const out = { slug, title, episodes: {} };
for (const part of parts) {
  const end = part.indexOf('</h3>');
  if (end < 0) continue;
  const label = part.slice(0, end).replace(/<[^>]+>/g, '').trim();
  const m = label.match(/^Episode\s*(\d+)/i);
  if (!m) continue;
  const n = +m[1];
  const body = part.slice(end);
  const rows = [...body.matchAll(/<div class="res">([^<]+)<\/div>([\s\S]*?)(?=<td class="reso">|<\/tr>)/g)];
  const rec = out.episodes[n] || {};
  for (const row of rows) {
    const q = row[1].trim().toLowerCase().replace(/\s+/g, '');
    const links = [...row[2].matchAll(/href="([^"]+)"/g)].map(x => x[1]);
    const pick = (re) => links.find(u => re.test(u)) || '';
    rec[q] = {
      pixeldrain: pick(/pixeldrain\.com/),
      acefile: pick(/acefile\.co/),
      mediafire: pick(/mediafire\.com/),
      gofile: pick(/gofile\.io/),
      resharer: pick(/resharer\.org/),
      all: links,
    };
  }
  if (Object.keys(rec).length) out.episodes[n] = rec;
}
const nums = Object.keys(out.episodes).map(Number).sort((a, b) => a - b);
console.log('title:', title);
console.log('episodes:', nums.length, 'nums:', nums.join(','));
for (const n of nums) {
  const rec = out.episodes[n];
  const pd1080 = rec['1080p']?.pixeldrain || '';
  const pd720 = rec['720p']?.pixeldrain || '';
  console.log(' ep', n, '1080pd', pd1080 || '-', '| 720pd', pd720 || '-', '| ace1080', (rec['1080p']?.acefile || '-').slice(0, 60));
}
fs.writeFileSync('/tmp/pipeline/alq-' + slug + '.json', JSON.stringify(out, null, 1));
