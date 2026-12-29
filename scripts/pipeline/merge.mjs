import fs from 'node:fs';
const REPO='/home/sigma/Documents/Project_Strean_Anime_Movie';
const EP=REPO+'/public/episodes';
const catalog=JSON.parse(fs.readFileSync(REPO+'/public/catalog.json','utf8'));
const nnMap=JSON.parse(fs.readFileSync('/tmp/nn-map.json','utf8')).map;
const anoboy=JSON.parse(fs.readFileSync('/tmp/anoboy-verified.json','utf8'));
const extraMap=JSON.parse(fs.readFileSync('/tmp/extra-map.json','utf8'));
const ep1000=JSON.parse(fs.readFileSync('/tmp/anoboy-ep1000.json','utf8'));

const TRUSTED_EMBED=new Set(['www.mp4upload.com','mega.nz','www.youtube-nocookie.com','www.youtube.com','player.abyssplayer.com','www.blogger.com','draft.blogger.com','blogger.com','videonode.de','terabox.com','pixeldrain.com','filedon.co','www.filedon.co','acefile.co','odysee.com']);
const NN_HOST_QUALITY={'storage.animekita.org':'720p HD','storage-7.anistream.id':'720p HD','vz-cdaa3112-e48.b-cdn.net':'1080p FHD','vz-cdaa3112-e48.b-cdn.net':'1080p FHD'};

function dec(raw,depth=0){ if(!raw||depth>7)return raw||''; let u=String(raw).trim();
 try{
  if(u.includes('/stream/v2/')) return dec(Buffer.from(u.split('/stream/v2/')[1].split('?')[0],'base64').toString(),depth+1);
  if(u.includes('yoreplayer?data=')) return dec(Buffer.from(decodeURIComponent(u.split('yoreplayer?data=')[1].split('&')[0]),'base64').toString(),depth+1);
  if(u.includes('yoreplayer?target=')) return dec(decodeURIComponent(u.split('yoreplayer?target=')[1].split('&')[0]),depth+1);
  if(u.includes('link=')) return dec(Buffer.from(decodeURIComponent(u.split('link=')[1].split('&')[0]),'base64').toString(),depth+1);
 }catch(e){return '';}
 return u;
}
function host(u){ try{return new URL(u).hostname.replace(/^www\./,'')}catch{return ''} }
function isEmbed(u){ const h=host(u); if(!h)return false; if(TRUSTED_EMBED.has(h)||TRUSTED_EMBED.has('www.'+h))return true; return false; }
function qualityFromLabel(q){ const m=String(q||'').match(/(\d{3,4})/); if(!m)return null; const n=+m[1]; if(n>=1000)return '1080p FHD'; if(n>=700)return '720p HD'; if(n>=400)return '480p SD'; return null; }
function embedUrlFor(u){ const h=host(u);
 if(h==='www.mp4upload.com'||h==='mp4upload.com'){ const id=(u.match(/(?:embed-)?([a-z0-9]+)\.html?$/)||[])[1]||(u.split('/').pop()||'').replace(/\.html?$/,''); return 'https://www.mp4upload.com/embed-'+id+'.html'; }
 if(h==='pixeldrain.com'){ const id=(u.match(/\/(?:u|l)\/([a-z0-9]+)/i)||[])[1]; return id?('https://pixeldrain.com/u/'+id):u; }
 return u;
}
function pushSrc(arr,obj){ if(!obj||!obj.url)return; const key=(obj.embedUrl||obj.url)+'|'+obj.quality; if(arr.some(s=>(s.embedUrl||s.url)+'|'+s.quality===key))return; arr.push(obj); }

// Kuroshitsuji ep1000 reassign by url slug
const e1000map={};
for(const [id,rows] of Object.entries(ep1000)){
 for(const r of rows){
  if(!r.url1k||r.url1k==='none'||!String(r.url1k).includes('mp4upload'))continue;
  const slug=(r.url||'').replace(/^https?:\/\/anoboy\.art\/\d+\/\d+\//,'').replace(/-episode-.*/,'').replace(/\/.*/,'');
  let target=id;
  if(/kuroshitsuji/.test(id)){ if(/kishuku/.test(slug)) target='kuroshitsuji-kishuku-gakkou-hen'; else if(/midori/.test(slug)) target='kuroshitsuji-midori-no-majo-hen'; }
  (e1000map[target]??=[]).push({num:+r.num,url:r.url1k});
 }
}

const report=[];
for(const x of catalog){
 const id=x.id;
 const srcsByEp=new Map();
 const ensure=(n)=>{ if(!srcsByEp.has(n))srcsByEp.set(n,[]); return srcsByEp.get(n); };
 // NN
 for(const slug of nnMap[id]||[]){
  let d; try{d=JSON.parse(fs.readFileSync('/tmp/nn-cache/'+slug+'.json','utf8'));}catch{continue;}
  for(const e of d.episodes||[]){
   const n=+e.episode_number; if(!Number.isFinite(n)||n<1)continue;
   for(const raw of [e.video_url,e.video_url2,e.video_url3]){
    if(!raw)continue; const t=dec(raw); if(!t)continue;
    const list=[]; if(t.startsWith('[')){try{for(const o of JSON.parse(t))if(o&&o.url)list.push(o.url);}catch{}} else list.push(t);
    for(const u of list){
     const h=host(u); if(!h)continue;
     let q=NN_HOST_QUALITY[h]||(/m3u8/.test(u)?'1080p FHD':'720p HD');
     let emb=isEmbed(u)?embedUrlFor(u):(/m3u8/.test(u)?('/api/proxy?url='+encodeURIComponent(u)):u);
     pushSrc(ensure(n),{serverName:'[NontonAnime] '+h+' '+q,quality:q,label:q,bitrate:'',url:u,embedUrl:emb});
    }
   }
  }
 }
 // Anoboy verified + extra
 const abTables=[];
 if(anoboy[id]?.tables) abTables.push(anoboy[id].tables);
 for(const em of (extraMap[id]||[])) if(em.rows) abTables.push({'1080P':em.rows});
 for(const tbl of abTables){
  for(const [q,rows] of Object.entries(tbl)){
   const lq=qualityFromLabel(q); if(!lq)continue;
   for(const row of rows||[]){
    const m=String(row.label||'').match(/^Episode\s*(\d+)/i); if(!m)continue; const n=+m[1];
    for(const l of row.links||[]){
     const h=host(l); if(h!=='www.mp4upload.com'&&h!=='mp4upload.com')continue;
     pushSrc(ensure(n),{serverName:'[Anoboy] MP4Upload '+lq,quality:lq,label:lq,bitrate:'',url:l,embedUrl:embedUrlFor(l)});
    }
   }
  }
 }
 // ep1000 reassign
 for(const r of e1000map[id]||[]){
  pushSrc(ensure(r.num),{serverName:'[Anoboy] MP4Upload 1080p FHD',quality:'1080p FHD',label:'1080p FHD',bitrate:'',url:r.url,embedUrl:embedUrlFor(r.url)});
 }
 // existing episode file trusted sources
 const fp=EP+'/'+id+'.json';
 if(fs.existsSync(fp)){
  let d; try{d=JSON.parse(fs.readFileSync(fp,'utf8'));}catch{d=null;}
  for(const e of (d?.episodes||[])){
   const n=+e.number; if(!Number.isFinite(n)||n<1)continue;
   for(const s of e.servers||[]){
    const u=s.embedUrl||s.url; if(!u)continue; const h=host(u); if(!TRUSTED_EMBED.has(h)&&!TRUSTED_EMBED.has('www.'+h))continue;
    let q=qualityFromLabel(s.quality)||qualityFromLabel(s.serverName)||'720p HD'; if(q==='1080p HD')q='1080p FHD';
    pushSrc(ensure(n),{serverName:s.serverName||('[Server] '+q),quality:q,label:q,bitrate:'',url:s.url||u,embedUrl:embedUrlFor(u)});
   }
  }
 }
 // build episode list
 const nums=[...srcsByEp.keys()].filter(n=>srcsByEp.get(n).length>0).sort((a,b)=>a-b);
 // fill contiguous gaps only if both neighbors exist
 const max=nums.length?nums[nums.length-1]:0;
 const finalNums=[];
 for(let n=1;n<=max;n++){ if(srcsByEp.has(n)&&srcsByEp.get(n).length)finalNums.push(n); else { const prev=finalNums.length?finalNums[finalNums.length-1]:0; if(prev===n-1){ /* keep gap? no source -> skip */ } } }
 const episodes=finalNums.map(n=>({number:n,servers:srcsByEp.get(n)}));
 report.push({id,numList:finalNums,episodes:episodes.length,nums:finalNums.length?finalNums[finalNums.length-1]:0,
   with1080:episodes.filter(e=>e.servers.some(s=>s.quality==='1080p FHD')).length,
   with720:episodes.filter(e=>e.servers.some(s=>s.quality==='720p HD')).length,
   hosts:[...new Set(episodes.flatMap(e=>e.servers.map(s=>host(s.embedUrl||s.url))))]});
}
fs.writeFileSync('/tmp/pipeline/merged.json',JSON.stringify(report,null,1));
console.log('titles',report.length);
console.log('no episodes:',report.filter(r=>!r.episodes).map(r=>r.id));
console.log('with 1080:',report.filter(r=>r.with1080).length);
console.log('missing 1080 sample:',report.filter(r=>!r.with1080).slice(0,40).map(r=>r.id+'('+r.episodes+')'));
console.log('zero-episode detail:',report.filter(r=>!r.episodes));
