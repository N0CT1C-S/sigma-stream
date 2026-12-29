import fs from 'node:fs';
const tv=JSON.parse(fs.readFileSync('/tmp/pipeline/tvmaze.json','utf8'));
const targets={
 'ao-no-miburo-serizawa-ansatsu-hen':['Ao no Miburo','Miburo','Blue Miburo'],
 'diamond-no-ace-act-ii-second-season-part-2':['Diamond no Ace Act II','Ace of Diamond Act II','Diamond no Ace'],
 'yozakura-san-chi-no-daisakusen-season-2':['Yozakura-san Chi no Daisakusen','Mission: Yozakura Family'],
 'yozakura-san-chi-no-daisakusen-2nd-season-part-2':['Yozakura-san Chi no Daisakusen','Mission: Yozakura Family'],
 'mairimashita-iruma-kun-season-4':['Mairimashita Iruma-kun','Welcome to Demon School Iruma-kun'],
 'dr-stone-science-future-part-3':['Dr. Stone Science Future','Dr. Stone'],
 'niwatori-fighter':['Niwatori Fighter','Chicken Fighter'],
 'vigilante-boku-no-hero-academia-illegals-season-2':['My Hero Academia Vigilantes','Boku no Hero Academia Vigilante'],
 'himesama-goumon-no-jikan-desu-season-2':['Himesama Goumon no Jikan desu','The Princess Imprisonment Challenge'],
 'fumetsu-no-anata-e-season-3':['To Your Eternity','Fumetsu no Anata e'],
 'tensei-shitara-dragon-no-tamago-datta':['Tensei shitara Dragon no Tamago datta','I Was Reincarnated as a Dragon Egg'],
 'watashi-ga-koibito-ni-nareru-wake-nai-jan-muri-muri-2026':['There s No Freaking Way I ll Be Your Lover','Watashi ga Koibito ni Nareru Wake Nai Jan'],
 'kaguya-sama-wa-kokurasetai-otona-e-no-kaidan':['Kaguya-sama wa Kokurasetai','Kaguya-sama Love is War'],
 'kingdom-season-6':['Kingdom','Kingdom Season'],
 'tsue-to-tsurugi-no-wistoria-season-2':['Wistoria Wand and Sword','Tsue to Tsurugi no Wistoria'],
 'sword-art-online-movie-ordinal-scale':['Sword Art Online Ordinal Scale','Sword Art Online'],
 'no-game-no-life-zero-bd':['No Game No Life Zero','No Game No Life'],
 'kanojo-no-tomodachi':['My Girlfriend s Friend','Kanojo no Tomodachi'],
 'keroro-gunsou-2026':['Keroro Gunsou','Sgt. Frog'],
 'ranma-2024-3rd-season':['Ranma 1/2','Ranma'],
 'honzuki-no-gekokujou-season-4':['Ascendance of a Bookworm','Honzuki no Gekokujou'],
 'the-beginning-after-the-end-season-2':['The Beginning After the End'],
 'medalist-season-2':['Medalist'],
 'marronnier-oukoku-no-shichinin-no-kishi':['Seven Knights of the Marronnier Kingdom','Marronnier'],
 'hanma-baki-vs-kengan-ashura':['Baki vs Kengan Ashura','Hanma Baki'],
 'watashi-no-shiawase-na-kekkon-special':['The Shiawase Couple','Watashi no Shiawase na Kekkon'],
 'ore-dake-level-up-na-ken-season-2-arise-from-the-shadow':['Solo Leveling','Ore dake Level Up na Ken'],
 'dreamland':['Dreamland'],
 'kuroshitsuji-kishuku-gakkou-hen':['Black Butler','Kuroshitsuji'],
 'kuroshitsuji-midori-no-majo-hen':['Black Butler','Kuroshitsuji'],
 'kuroshitsuji-ii':['Black Butler II','Kuroshitsuji II'],
 'tensei-shitara-dainana-ouji-datta-node-kimama-ni-majutsu-wo-kiwamemasu-2nd-season':['7th Prince','Tensei shitara Dainana Ouji'],
};
async function search(q){
 const r=await fetch('https://api.tvmaze.com/search/shows?q='+encodeURIComponent(q));
 if(!r.ok)return null; const a=await r.json(); return a[0]?.show||null;
}
async function withEps(show){
 const r=await fetch('https://api.tvmaze.com/shows/'+show.id+'?embed=episodes');
 if(!r.ok)return null; const d=await r.json(); const eps=d._embedded?.episodes||[];
 return {showId:d.id,name:d.name,eps:eps.map(e=>({s:e.season,n:e.number,img:e.image?.medium||e.image?.original||''}))};
}
for(const [id,queries] of Object.entries(targets)){
 if(tv[id]&&tv[id].eps&&tv[id].eps.some(e=>e.img)&&(tv[id].eps.filter(e=>e.img).length>= (tv[id].eps.length))) {
   // already has full images? still allow if miss exists; we check externally
 }
 let best=null;
 for(const q of queries){
  try{ const s=await search(q); if(s){ const full=await withEps(s); if(full&&full.eps.some(e=>e.img)){best=full;break;} } }catch(e){}
  await new Promise(r=>setTimeout(r,250));
 }
 if(best){ tv[id]=best; console.log('OK',id,'->',best.name,best.showId,best.eps.length,'img',best.eps.filter(e=>e.img).length); }
 else console.log('FAIL',id);
 await new Promise(r=>setTimeout(r,250));
}
fs.writeFileSync('/tmp/pipeline/tvmaze.json',JSON.stringify(tv));
