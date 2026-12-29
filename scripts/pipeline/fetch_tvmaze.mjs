import fs from 'node:fs';
const REPO='/home/sigma/Documents/Project_Strean_Anime_Movie';
const catalog=JSON.parse(fs.readFileSync(REPO+'/public/catalog.json','utf8'));
const out={}; try{Object.assign(out,JSON.parse(fs.readFileSync('/tmp/pipeline/tvmaze.json','utf8')));}catch{}

async function api(path){
 const r=await fetch('https://api.tvmaze.com'+path,{headers:{'User-Agent':'Mozilla/5.0'}});
 if(!r.ok) throw new Error(path+' '+r.status);
 return r.json();
}
const need=[];
for(const x of catalog){ if(!out[x.id]) need.push(x); }
console.log('titles to look up',need.length);
let i=0;
for(const x of need){
 try{
  const s=await api('/singlesearch/shows?q='+encodeURIComponent(x.title.replace(/[:']/g,''))+'&embed=episodes');
  const eps=s?._embedded?.episodes||[];
  out[x.id]={showId:s?.id,name:s?.name,eps:eps.map(e=>({s:e.season,n:e.number,img:e.image?.medium||e.image?.original||''}))};
  console.log(x.id,'->',s?.name,s?.id,'eps',eps.length);
 }catch(e){ console.log(x.id,'ERR',e.message); out[x.id]={eps:[]}; }
 i++;
 if(i%20===0) fs.writeFileSync('/tmp/pipeline/tvmaze.json',JSON.stringify(out));
 await new Promise(r=>setTimeout(r,300));
}
fs.writeFileSync('/tmp/pipeline/tvmaze.json',JSON.stringify(out));
console.log('saved',Object.keys(out).length);
