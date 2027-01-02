import fs from 'node:fs';
import path from 'node:path';

const REPO = '/home/sigma/Documents/Project_Strean_Anime_Movie';
const EP = REPO + '/public/episodes';
const PIPE = '/tmp/pipeline';
const DRY = process.argv.includes('--dry');

const catalog = JSON.parse(fs.readFileSync(REPO + '/public/catalog.json', 'utf8'));
const nnMap = JSON.parse(fs.readFileSync('/tmp/nn-map.json', 'utf8')).map;
const nnIdx = JSON.parse(fs.readFileSync(PIPE + '/nnthumbs/index.json', 'utf8'));
const tv = JSON.parse(fs.readFileSync(PIPE + '/tvmaze.json', 'utf8'));
for (const extraPath of [PIPE + '/tvmaze-extra.json', REPO + '/scripts/pipeline/tvmaze-extra.json']) {
  try {
    const tvExtra = JSON.parse(fs.readFileSync(extraPath, 'utf8'));
    for (const [id, data] of Object.entries(tvExtra)) {
      if (!(tv[id]?.eps || []).some((e) => e.img)) tv[id] = data;
    }
    break;
  } catch {}
}
const anoboy = JSON.parse(fs.readFileSync('/tmp/anoboy-verified.json', 'utf8'));
const ep1000 = JSON.parse(fs.readFileSync('/tmp/anoboy-ep1000.json', 'utf8'));
const extraMap = JSON.parse(fs.readFileSync('/tmp/extra-map.json', 'utf8'));

let extra1080 = {};
try { extra1080 = JSON.parse(fs.readFileSync(PIPE + '/extra1080.json', 'utf8')); } catch {}

let m4uThumbs = {};
try { m4uThumbs = JSON.parse(fs.readFileSync(PIPE + '/m4u-thumbs.json', 'utf8')); } catch {}
let deadThumbs = new Set();
try { deadThumbs = new Set(JSON.parse(fs.readFileSync(REPO + '/scripts/pipeline/dead-thumbs.json', 'utf8'))); } catch {}

let extraThumbs = {};
try { extraThumbs = JSON.parse(fs.readFileSync(PIPE + '/extra-thumbs.json', 'utf8')); } catch {}

const TRUSTED = new Set([
  'www.mp4upload.com', 'mp4upload.com',
  'mega.nz',
  'www.youtube-nocookie.com', 'youtube-nocookie.com', 'www.youtube.com', 'youtube.com',
  'player.abyssplayer.com',
  'www.blogger.com', 'blogger.com', 'draft.blogger.com',
  'videonode.de', 'www.videonode.de',
  'terabox.com', 'www.terabox.com', 'teraboxapp.com',
  'pixeldrain.com', 'www.pixeldrain.com',
  'filedon.co', 'www.filedon.co',
  'acefile.co', 'www.acefile.co',
  'odysee.com',
  'nontonanime.id',
]);

const NN_HOST_Q = {
  'vz-cdaa3112-e48.b-cdn.net': '1080p FHD',
  'storage.animekita.org': '720p HD',
  'storage-7.anistream.id': '720p HD',
};

function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }
function trusted(u) { const h = host(u); return TRUSTED.has(h) || TRUSTED.has('www.' + h); }

function qFromLabel(q) {
  const s = String(q || '').trim();
  if (!s) return null;
  if (/^1k$/i.test(s)) return '1080p FHD';
  if (/^2k$/i.test(s)) return null;
  const m = s.match(/(\d{3,4})/);
  if (!m) return null;
  const n = +m[1];
  if (n >= 1000) return '1080p FHD';
  if (n >= 700) return '720p HD';
  if (n >= 400) return '480p SD';
  return null;
}

function embedUrlFor(u) {
  const h = host(u);
  if (h === 'mp4upload.com') {
    const id = (u.match(/(?:embed-)?([a-z0-9]+)\.html?$/) || [])[1] || (u.split('/').pop() || '').replace(/\.html?$/, '');
    return 'https://www.mp4upload.com/embed-' + id + '.html';
  }
  if (h === 'pixeldrain.com') {
    const id = (u.match(/\/(?:u|l)\/([a-z0-9]+)/i) || [])[1];
    return id ? 'https://pixeldrain.com/u/' + id : u;
  }
  return u;
}

function dec(raw, depth = 0) {
  if (!raw || depth > 7) return raw || '';
  let u = String(raw).trim();
  try {
    if (u.includes('/stream/v2/')) return dec(Buffer.from(u.split('/stream/v2/')[1].split('?')[0], 'base64').toString(), depth + 1);
    if (u.includes('yoreplayer?data=')) return dec(Buffer.from(decodeURIComponent(u.split('yoreplayer?data=')[1].split('&')[0]), 'base64').toString(), depth + 1);
    if (u.includes('yoreplayer?target=')) return dec(decodeURIComponent(u.split('yoreplayer?target=')[1].split('&')[0]), depth + 1);
    if (u.includes('link=')) return dec(Buffer.from(decodeURIComponent(u.split('link=')[1].split('&')[0]), 'base64').toString(), depth + 1);
  } catch { return ''; }
  return u;
}

function pushSrc(arr, obj) {
  if (!obj || !obj.url) return;
  const key = (obj.embedUrl || obj.url) + '|' + obj.quality;
  if (arr.some(s => (s.embedUrl || s.url) + '|' + s.quality === key)) return;
  arr.push(obj);
}

function makeSrc(url, quality, serverName) {
  const u = String(url).trim();
  if (!/^https?:\/\//i.test(u)) return null;
  let emb;
  if (/\.m3u8(\?|#|$)/i.test(u)) emb = '/api/proxy?url=' + encodeURIComponent(u);
  else if (/\.(mp4|webm|ogg|mkv)(\?|#|$)/i.test(u)) emb = u;
  else emb = embedUrlFor(u);
  return { serverName, quality, label: quality, bitrate: '', url: u, embedUrl: emb };
}

// ---------- gather episode metadata + thumbnails ----------
function upgradeTvImage(img) {
  return String(img || '').replace('/medium_landscape/', '/original_untouched/');
}
function resolveTv(id) {
  const direct = (tv[id]?.eps || []).filter(e => e.img).map(e => ({ ...e, img: upgradeTvImage(e.img) }));
  if (direct.length) return { eps: direct, season: null };
  const s = id.toLowerCase();
  let season = null;
  let m = s.match(/season[ -]*(\d+)/); if (m) season = +m[1];
  if (!season) { m = s.match(/(\d+)(?:st|nd|rd|th)-season/); if (m) season = +m[1]; }
  if (!season) { if (/-ii\b/.test(s)) season = 2; else if (/-iii\b/.test(s)) season = 3; }
  let base = s
    .replace(/-(season|part)[ -]?\d+(-[a-z0-9]+)?$/, '')
    .replace(/-2nd-season$/, '')
    .replace(/-(bd|dub|sub|uncen)$/, '');
  const keys = [];
  if (base !== s) keys.push(base);
  for (const k of Object.keys(tv)) {
    if (k === base || k.startsWith(base + '-')) keys.push(k);
    else if (base.length > 12 && base.startsWith(k + '-')) keys.push(k);
  }
  for (const k of keys) {
    const eps = (tv[k]?.eps || []).filter(e => e.img).map(e => ({ ...e, img: upgradeTvImage(e.img) }));
    if (eps.length) return { eps, season };
  }
  return { eps: [], season };
}

function nnEpisodes(id) {
  const out = [];
  for (const slug of nnMap[id] || []) {
    let d; try { d = JSON.parse(fs.readFileSync('/tmp/nn-cache/' + slug + '.json', 'utf8')); } catch { continue; }
    for (const e of d.episodes || []) out.push({ slug, e });
  }
  return out;
}

function existingEpisodes(id) {
  try { return JSON.parse(fs.readFileSync(path.join(EP, id + '.json'), 'utf8')).episodes || []; } catch { return []; }
}

// ---------- main ----------
const report = [];
const unresolvedThumbs = [];
const globalThumbUse = new Map();

for (const item of catalog) {
  const id = item.id;
  const nnEps = nnEpisodes(id);
  const curEps = existingEpisodes(id);

  const srcs = new Map();
  const ensure = (n) => { if (!srcs.has(n)) srcs.set(n, []); return srcs.get(n); };

  // 1) NontonAnime
  for (const { slug, e } of nnEps) {
    const n = +e.episode_number;
    if (!Number.isFinite(n) || n < 1) continue;
    for (const raw of [e.video_url, e.video_url2, e.video_url3]) {
      if (!raw) continue;
      const t = dec(raw);
      if (!t) continue;
      const list = [];
      if (t.startsWith('[')) { try { for (const o of JSON.parse(t)) if (o && o.url) list.push([o.url, o.quality]); } catch {} }
      else list.push([t, null]);
      for (const [u, qRaw] of list) {
        if (!/^https?:\/\//i.test(u)) continue;
        const h = host(u);
        if (!h) continue;
        const q = qFromLabel(qRaw) || NN_HOST_Q[h] || (/m3u8/.test(u) ? '1080p FHD' : '720p HD');
        const s = makeSrc(u, q, '[NontonAnime] ' + h + ' ' + q);
        if (s) pushSrc(ensure(n), s);
      }
    }
  }

  // 2) Anoboy download tables (verified) + extra-map
  const tables = [];
  if (anoboy[id]?.tables) tables.push(anoboy[id].tables);
  for (const em of (extraMap[id] || [])) if (em.rows) tables.push({ '1080P': em.rows });
  for (const tbl of tables) {
    for (const [q, rows] of Object.entries(tbl)) {
      const lq = qFromLabel(q); if (!lq) continue;
      for (const row of rows || []) {
        const m = String(row.label || '').match(/^Episode\s*(\d+)/i); if (!m) continue;
        const n = +m[1];
        for (const l of row.links || []) {
          if (!/mp4upload\.com/.test(l)) continue;
          const s = makeSrc(l, lq, '[Anoboy] MP4Upload ' + lq);
          if (s) pushSrc(ensure(n), s);
        }
      }
    }
  }

  // 3) Anoboy per-episode pages (direct M4U / PXD links per quality)
  let abFile = null;
  try { abFile = JSON.parse(fs.readFileSync(path.join(PIPE, 'ab-eps', id + '.json'), 'utf8')); } catch {}
  if (abFile) {
    for (const [k, rec] of Object.entries(abFile)) {
      const n = +k; if (!Number.isFinite(n) || n < 1) continue;
      for (const blk of rec.blocks || []) {
        const isM4U = /m4u|mp4upload/i.test(blk.host);
        const isPXD = /^pxd$|pixeldrain/i.test(blk.host);
        if (!isM4U && !isPXD) continue;
        for (const l of blk.links || []) {
          const lq = qFromLabel(l.quality); if (!lq) continue;
          const s = makeSrc(l.url, lq, (isM4U ? '[Anoboy] MP4Upload ' : '[Anoboy] PixelDrain ') + lq);
          if (s) pushSrc(ensure(n), s);
        }
      }
    }
  }

  // 4) ep1000 reassignment (Kuroshitsuji rows keyed by URL slug)
  for (const [srcId, rows] of Object.entries(ep1000)) {
    for (const r of rows) {
      if (!r.url1k || r.url1k === 'none' || !String(r.url1k).includes('mp4upload')) continue;
      const slug = String(r.url || '').replace(/^https?:\/\/anoboy\.art\/\d+\/\d+\//, '').replace(/-episode-.*/, '').replace(/\/.*/, '');
      let target = srcId;
      if (/kuroshitsuji/.test(srcId)) {
        if (/kishuku/.test(slug)) target = 'kuroshitsuji-kishuku-gakkou-hen';
        else if (/midori/.test(slug)) target = 'kuroshitsuji-midori-no-majo-hen';
        else continue;
      }
      if (target !== id) continue;
      const s = makeSrc(r.url1k, '1080p FHD', '[Anoboy] MP4Upload 1080p FHD');
      if (s) pushSrc(ensure(+r.num), s);
    }
  }

  // 5) Alqanime per-episode (PixelDrain direct)
  let alq = null;
  try { alq = JSON.parse(fs.readFileSync(path.join(PIPE, 'alq-' + id + '.json'), 'utf8')); } catch {}
  if (alq) {
    for (const [k, rec] of Object.entries(alq.episodes || {})) {
      const n = +k; if (!Number.isFinite(n) || n < 1) continue;
      for (const [qLabel, info] of Object.entries(rec)) {
        const lq = qFromLabel(qLabel); if (!lq || !info) continue;
        if (info.pixeldrain) {
          const s = makeSrc(info.pixeldrain, lq, '[Alqanime] PixelDrain ' + lq);
          if (s) pushSrc(ensure(n), s);
        }
      }
    }
  }

  // 6) extra1080 (hunted sources)
  const ex = extra1080[id];
  if (ex && ex.eps) {
    for (const [k, v] of Object.entries(ex.eps)) {
      const n = +k; if (!Number.isFinite(n) || n < 1 || !v) continue;
      const lq = qFromLabel(v.q) || '1080p FHD';
      const u = v.url || v.embed;
      if (!u) continue;
      const s = makeSrc(u, lq, '[Extra] ' + (v.src || 'hunted') + ' ' + lq);
      if (s) pushSrc(ensure(n), s);
      if (v.embed && v.embed !== u) {
        const s2 = makeSrc(v.embed, lq, '[Extra] ' + (v.src || 'hunted') + ' embed ' + lq);
        if (s2) pushSrc(ensure(n), s2);
      }
    }
  }

  // 7) existing episode file: trusted servers only
  for (const e of curEps) {
    const n = +e.number; if (!Number.isFinite(n) || n < 1) continue;
    for (const srv of e.servers || []) {
      const u = srv.embedUrl || srv.url; if (!u) continue;
      if (!trusted(u)) continue;
      const lq = qFromLabel(srv.quality) || qFromLabel(srv.serverName) || '720p HD';
      const s = makeSrc(srv.url || u, lq, srv.serverName || ('[Server] ' + lq));
      if (s) pushSrc(ensure(n), s);
    }
  }

  // ---------- episode metadata ----------
  const metaByNum = new Map();
  for (const { e } of nnEps) {
    const n = +e.episode_number;
    if (!Number.isFinite(n) || n < 1) continue;
    if (!metaByNum.has(n)) metaByNum.set(n, {
      title: e.title || '', duration: e.duration ? (String(e.duration).match(/\d/) ? (/^\d+$/.test(String(e.duration)) ? String(e.duration) + 'm' : String(e.duration)) : '') : '',
      synopsis: e.description || '', thumbnail: e.thumbnail || '',
    });
  }
  for (const e of curEps) {
    const n = +e.number; if (!Number.isFinite(n) || n < 1) continue;
    if (!metaByNum.has(n)) metaByNum.set(n, { title: e.title || '', duration: e.duration || '', synopsis: e.synopsis || '', thumbnail: e.thumbnail || '' });
    else {
      const m = metaByNum.get(n);
      if (!m.title) m.title = e.title || '';
      if (!m.duration) m.duration = e.duration || '';
      if (!m.synopsis) m.synopsis = e.synopsis || '';
      if (!m.thumbnail) m.thumbnail = e.thumbnail || '';
    }
  }

  const nums = [...srcs.keys()].filter(n => srcs.get(n).length > 0).sort((a, b) => a - b);

  // ---------- thumbnails ----------
  const tvResolved = resolveTv(id);
  const tvEps = tvResolved.eps;
  const bySeason = {};
  for (const e of tvEps) (bySeason[e.s] = bySeason[e.s] || []).push(e);
  const seasonHint = tvResolved.season || (() => {
    const s = (id + ' ' + item.title).toLowerCase();
    let m = s.match(/season[ -]*(\d+)/); if (m) return +m[1];
    m = s.match(/(\d+)(?:st|nd|rd|th)[ -]*season/); if (m) return +m[1];
    if (/-ii\b|2nd season|\bs2\b/.test(s)) return 2;
    if (/-iii\b|3rd season|\bs3\b/.test(s)) return 3;
    if (/shimetsu/.test(s)) return 3;
    return null;
  })();
  let tvList = [];
  if (seasonHint && bySeason[seasonHint] && bySeason[seasonHint].length) tvList = bySeason[seasonHint];
  else {
    const exact = Object.entries(bySeason).filter(([, a]) => a.length === nums.length);
    tvList = exact.length === 1 ? exact[0][1] : tvEps;
  }
  const slugs = [...new Set([...(nnMap[id] || []), id])];
  const isBadThumb = (u) => {
    if (!u) return true;
    if (u.startsWith('/thumbs/')) return true;
    if (deadThumbs.has(u)) return true;
    try {
      const host = new URL(u).hostname;
      if (/(^|\.)otakudesu\.blog$|(^|\.)upld\.zone\.id$|b-cdn\.net$|(^|\.)wp\.com$|(^|\.)ytimg\.com$|(^|\.)gstatic\.com$|(^|\.)beebom\.com$/.test(host)) return true;
      if (/\/thumbnail\.jpg$/i.test(new URL(u).pathname)) return true;
      if (host === 'image.tmdb.org' && !u.includes('/t/p/original/')) return true;
      return false;
    } catch {
      return true;
    }
  };

  const episodes = nums.map((n, idx) => {
    const m = metaByNum.get(n) || {};
    const cands = [];
    const add = (u) => {
      u = String(u || '').trim();
      if (!u || !/^https?:\/\//i.test(u) || isBadThumb(u) || cands.includes(u)) return;
      if (/image\.tmdb\.org/.test(u)) u = u.replace(/\/t\/p\/[^/]+\//, '/t/p/original/');
      if (/static\.tvmaze\.com/.test(u)) u = upgradeTvImage(u);
      if (isBadThumb(u)) return;
      if (!cands.includes(u)) cands.push(u);
    };
    for (const slug of slugs) if (nnIdx[slug + '#' + n]) { add(nnIdx[slug + '#' + n]); break; }
    add(m.thumbnail);
    const tvEp = tvList.find(e => e.n === n) || tvList[idx];
    if (tvEp) add(tvEp.img);
    if (m4uThumbs[id + '#' + n]) add(m4uThumbs[id + '#' + n]);
    if (extraThumbs[id + '#' + n]) add(extraThumbs[id + '#' + n]);
    if (cands.length === 0) add(item.banner || item.poster || '');
    return { n, cands, meta: m };
  });

  // greedy assignment with global uniqueness (priorize assigning thumbnails over leaving episodes blank)
  const usedNow = new Set();
  const localAssigned = [];
  for (const ep of episodes) {
    let chosen = '';
    // Try to find a candidate that's not globally used and not used in this run
    for (const c of ep.cands) {
      if (!globalThumbUse.has(c) && !usedNow.has(c)) { chosen = c; break; }
    }
    // If not found, try any candidate not used in this run
    if (!chosen) {
      for (const c of ep.cands) { if (!usedNow.has(c)) { chosen = c; break; } }
    }
    // If still not found, try any candidate (even if globally used), but prefer unused
    if (!chosen) {
      for (const c of ep.cands) { if (!globalThumbUse.has(c)) { chosen = c; break; } }
    }
    // Last resort: use first candidate even if globally used
    if (!chosen && ep.cands.length > 0) { chosen = ep.cands[0]; }
    if (chosen) { usedNow.add(chosen); globalThumbUse.set(chosen, (globalThumbUse.get(chosen) || 0) + 1); }
    localAssigned.push(chosen);
  }

  episodes.forEach((ep, i) => {
    if (!localAssigned[i]) unresolvedThumbs.push({ id, n: ep.n, cands: ep.cands.length, servers: (srcs.get(ep.n) || []).map(s => ({ q: s.quality, u: s.url, e: s.embedUrl })) });
  });

  const finalEps = episodes.map((ep, i) => {
    const servers = srcs.get(ep.n);
    const primary = servers.find(s => s.quality === '1080p FHD') || servers[0];
    return {
      number: ep.n,
      title: ep.meta.title || ('Episode ' + ep.n),
      duration: ep.meta.duration || (item.type === 'Movie' ? '1j 45m' : '24m'),
      synopsis: ep.meta.synopsis || (item.title + ' — Episode ' + ep.n + '.'),
      thumbnail: localAssigned[i] || '',
      url: primary.embedUrl || primary.url,
      embedUrl: primary.embedUrl || primary.url,
      servers,
    };
  });

  const with1080 = finalEps.filter(e => e.servers.some(s => s.quality === '1080p FHD')).length;
  report.push({ id, eps: finalEps.length, with1080, maxNum: nums.length ? nums[nums.length - 1] : 0 });

  if (!DRY && finalEps.length) {
    const out = { id, title: item.title, total: finalEps.length, episodes: finalEps };
    fs.writeFileSync(path.join(EP, id + '.json'), JSON.stringify(out, null, 2) + '\n');
  }
}

fs.writeFileSync(PIPE + '/build-report.json', JSON.stringify({ report, unresolvedThumbs }, null, 1));

const noEps = report.filter(r => !r.eps).map(r => r.id);
const no1080 = report.filter(r => !r.with1080).map(r => r.id + '(' + r.eps + ')');
console.log('titles', report.length, '| total eps', report.reduce((s, r) => s + r.eps, 0));
console.log('no episodes:', noEps);
console.log('no 1080 (' + no1080.length + '):', no1080);
console.log('unresolved thumbs:', unresolvedThumbs.length, unresolvedThumbs.slice(0, 30));
