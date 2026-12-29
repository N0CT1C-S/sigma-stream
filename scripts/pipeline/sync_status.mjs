import fs from 'node:fs';

const file = './public/catalog.json';
const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
const list = Array.isArray(raw) ? raw : (raw.items || raw.anime || []);

const query = `query($s:String){Media(search:$s,type:ANIME){status}}`;
let changed = 0;

for (const item of list) {
  if (item.status !== 'Ongoing') continue;
  const search = String(item.title || item.slug || '').trim();
  try {
    const r = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { s: search } })
    });
    const j = await r.json();
    const st = j?.data?.Media?.status;
    if (st === 'FINISHED') {
      item.status = 'Completed';
      changed++;
      console.log('Completed:', item.title);
    } else {
      console.log('Keep Ongoing:', item.title, '-', st || 'UNKNOWN');
    }
  } catch (e) {
    console.log('Skip:', item.title, e.message);
  }
  await new Promise((res) => setTimeout(res, 700));
}

fs.writeFileSync(file, JSON.stringify(raw, null, 2));
console.log(`Selesai, ${changed} judul dipindah ke Completed`);
