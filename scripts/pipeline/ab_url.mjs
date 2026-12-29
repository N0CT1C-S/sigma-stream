import fs from 'node:fs';
// usage: node ab_url.mjs <catalogId> <epNum> <url> [<url> ...]
const [id, epNum, ...urls] = process.argv.slice(2);
if (!id || !epNum || !urls.length) { console.error('usage: node ab_url.mjs <id> <epNum> <url...>'); process.exit(1); }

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

const file = '/tmp/pipeline/ab-eps/' + id + '.json';
let out = {};
try { out = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
for (const u of urls) {
  try {
    const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' } });
    const h = await r.text();
    const title = clean((h.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    const blocks = parseAnoboy(h);
    out[epNum] = { url: u, title, blocks };
    const m4u = blocks.find(b => /m4u|mp4upload/i.test(b.host));
    console.log(id, 'ep', epNum, r.status, 'blocks', blocks.length, 'm4u', m4u ? m4u.links.map(l => l.quality).join(',') : '-');
  } catch (e) { console.log('ERR', u, e.message); }
  await new Promise(res => setTimeout(res, 350));
}
fs.mkdirSync('/tmp/pipeline/ab-eps', { recursive: true });
fs.writeFileSync(file, JSON.stringify(out, null, 1));
