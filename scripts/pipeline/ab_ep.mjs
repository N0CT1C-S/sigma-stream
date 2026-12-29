import fs from 'node:fs';

const urls = process.argv.slice(2);
if (!urls.length) { console.error('usage: node ab_ep.mjs <url...>'); process.exit(1); }

function clean(s) { return s.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&#8211;/g, '-').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim(); }

function parseAnoboy(h) {
  const res = [];
  // <span class="udj">HOST</span> <a class="udl" href="URL">QUALITY</a> | ...
  const blocks = [...h.matchAll(/<span class="udj"[^>]*>([\s\S]*?)<\/span>([\s\S]*?)<\/span>\s*(?:<br\s*\/?>|$)/g)];
  for (const b of blocks) {
    const host = clean(b[1]);
    const anchors = [...b[2].matchAll(/<a class="udl" href="([^"]+)"[^>]*>([^<]*)<\/a>/g)];
    const links = anchors.map(a => ({ url: a[1], quality: clean(a[2]) })).filter(a => a.url && a.url !== 'none');
    if (links.length) res.push({ host, links });
  }
  return res;
}

for (const u of urls) {
  const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' } });
  const h = await r.text();
  const title = clean((h.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
  const blocks = parseAnoboy(h);
  console.log('##', r.status, title);
  for (const b of blocks) console.log('  ', b.host, '::', b.links.map(l => l.quality + '=' + l.url).join(' | '));
  await new Promise(res => setTimeout(res, 350));
}
