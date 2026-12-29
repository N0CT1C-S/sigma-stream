import fs from 'node:fs';
const urls=JSON.parse(fs.readFileSync('/tmp/pipeline/eps-to-scrape.json','utf8'));
async function fetchPage(u){
 const r=await fetch(u,{headers:{'User-Agent':'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36'}});
 if(!r.ok) throw new Error(r.status);
 return await r.text();
}
function parse(html){
 const out=[];
 // tables: find rows with label + links
 const rows=[...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)];
 for(const m of rows){
  const row=m[1];
  const label=(row.match(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/)||[])[1]||'';
  const labelText=label.replace(/<[^>]*>/g,'').replace(/&nbsp;/g,' ').trim();
  const links=[...row.matchAll(/href="([^"]+)"/g)].map(x=>x[1]);
  if(links.length) out.push({label:labelText,links});
 }
 if(!out.length){
  const links=[...html.matchAll(/href="(https?:\/\/[^"]+)"/g)].map(x=>x[1])
    .filter(u=>/mp4upload|pixeldrain|acefile|mega\.nz|mediafire|drive\.google|gofile|fembed|vkspeed|blogger/.test(u));
  for(const l of links) out.push({label:'',links:[l]});
 }
 return out;
}
const res={};
for(const [key,list] of Object.entries(urls)){
 res[key]=[];
 for(const u of list){
  try{ const html=await fetchPage(u); const rows=parse(html); const title=(html.match(/<title>([^<]+)/)||[])[1]||'';
   res[key].push({u,title,rows}); console.log(key,u.split('/').slice(-2).join('/'),'rows',rows.length,title.slice(0,60));
  }catch(e){ console.log('ERR',u,e.message); res[key].push({u,err:e.message}); }
  await new Promise(r=>setTimeout(r,400));
 }
}
fs.writeFileSync('/tmp/pipeline/eps-scraped.json',JSON.stringify(res,null,1));
