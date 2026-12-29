import fs from 'node:fs';
const REPO='/home/sigma/Documents/Project_Strean_Anime_Movie';
const catalog=JSON.parse(fs.readFileSync(REPO+'/public/catalog.json','utf8'));
const nnMap=JSON.parse(fs.readFileSync('/tmp/nn-map.json','utf8')).map;
const nnIdx=JSON.parse(fs.readFileSync('/tmp/pipeline/nnthumbs/index.json','utf8'));
const tv=JSON.parse(fs.readFileSync('/tmp/pipeline/tvmaze.json','utf8'));

function seasonHint(id,title){
 const s=(id+' '+title).toLowerCase();
 let m=s.match(/season[ -]*(\d+)/); if(m)return +m[1];
 m=s.match(/(\d+)(?:st|nd|rd|th)[ -]*season/); if(m)return +m[1];
 if(/-ii\b|season 2|2nd season|\bs2\b/.test(s))return 2;
 if(/-iii\b|season 3|3rd season|\bs3\b/.test(s))return 3;
 if(/shimetsu/.test(s))return 3;
 return null;
}
function tvmazePool(id,title,count){
 const v=tv[id]; if(!v||!v.eps||!v.eps.length)return [];
 const eps=v.eps.filter(e=>e.img);
 const byS={}; for(const e of eps)(byS[e.s]??=[]).push(e);
 const hint=seasonHint(id,title);
 if(hint&&byS[hint]&&byS[hint].length>=Math.min(count,byS[hint].length)) return byS[hint];
 const exact=Object.entries(byS).filter(([,a])=>a.length===count);
 if(exact.length===1)return exact[0][1];
 if(count>=eps.length)return eps;
 return eps;
}
const report=[];
for(const x of catalog){
 let nnEps=[];
 for(const s of nnMap[x.id]||[]){ try{nnEps=nnEps.concat(JSON.parse(fs.readFileSync('/tmp/nn-cache/'+s+'.json','utf8')).episodes||[]);}catch{} }
 let curEps=[];
 try{curEps=JSON.parse(fs.readFileSync(REPO+'/public/episodes/'+x.id+'.json','utf8')).episodes||[];}catch{}
 const base = nnEps.length?nnEps:curEps.map(e=>({episode_number:e.number,thumbnail:e.thumbnail,title:e.title,description:e.description,duration:e.duration}));
 const count=base.length;
 const pool=tvmazePool(x.id,x.title,count);
 const tvByNum=new Map();
 if(pool.length){
   // map index -> tv ep
   pool.forEach((e,i)=>{ if(!tvByNum.has(i+1)) tvByNum.set(i+1,e); });
 }
 const thumbs=[]; let usedTv=0,usedNN=0,miss=0;
 for(const e of base){
  const n=+e.episode_number;
  let t=(e.thumbnail||'').trim();
  if(!t&&nnMap[x.id]) t=(nnIdx[nnMap[x.id][0]+'#'+n]||'').trim();
  let src='nn';
  if(!t||base.some(o=>+o.episode_number!==n&&o.thumbnail===t)){
    // dup or missing -> try tv
    const tvEp=tvByNum.get(n);
    if(tvEp&&tvEp.img){ t=tvEp.img; src='tv'; }
  }
  if(!t){ miss++; }
  else if(src==='tv')usedTv++; else usedNN++;
  thumbs.push({n,t,src});
 }
 report.push({id:x.id,count,usedNN,usedTv,miss,tvPool:pool.length,hasTv:!!tv[x.id]});
}
fs.writeFileSync('/tmp/pipeline/thumb-report.json',JSON.stringify(report,null,1));
console.log('titles',report.length);
console.log('total miss',report.reduce((s,r)=>s+r.miss,0),'usedTv',report.reduce((s,r)=>s+r.usedTv,0));
console.log('titles with miss>0:'); for(const r of report.filter(r=>r.miss>0)) console.log(' ',r.id,'miss',r.miss,'/',r.count,'tvPool',r.tvPool);
console.log('titles using tv:',report.filter(r=>r.usedTv>0).map(r=>r.id+'('+r.usedTv+')').join(', '));
