'use strict';
// Extensions de messagerie de Bulle (ajoutées sans réécrire server.js) :
// épinglage, messages temporaires, vue unique, autocollants, GIF (GIPHY), traduction (MyMemory).
const STICKERS=[['bonjour','Bonjour'],['merci','Merci'],['bravo','Bravo'],['ok','OK'],['haha','Haha'],['love','Love'],['triste','Triste'],['surpris','Oh'],['bonne-nuit','Bonne nuit'],['felicitations','Félicitations'],['pardon','Pardon'],['courage','Courage'],['miam','Miam'],['chaud','Chaud'],['dodo','Dodo'],['top','Top']];
module.exports=function install(c){
  const {db,E,push,save,crypto,chatOf,rate,store,sniff,dropFile,addMsg,ENV,PROD,QUOTA}=c;
  const now=()=>Date.now(),expired=m=>!!(m.exp&&m.exp<=now());
  const EPH=[0,864e5,6048e5,7776e6],LAB={864e5:'24 heures',6048e5:'7 jours',7776e6:'90 jours'};
  const ST=STICKERS.map(x=>x[0]),tickets=new Map(); // billets à usage unique (en mémoire) : {u, f, exp}
  const others=(ch,m)=>ch.members.filter(p=>p!=m.from);
  function sys(ch,u,text){const m={id:crypto.randomUUID(),from:u,text,ts:now(),st:2,sys:1};ch.msgs.push(m);ch.members.forEach(p=>p!=u&&push(p,'msg',{chat:ch.id,msg:m}));return m}
  function finishOnce(ch,m){const fid=m.file&&m.file.id,kind=m.file&&m.file.kind;m.gone=1;m.file={kind,gone:1};if(fid)dropFile(fid);ch.members.forEach(p=>push(p,'once',{chat:ch.id,id:m.id,op:m.op||[],gone:1}))}
  // ---------- GIF (GIPHY) ----------
  const GIF_KEY=String(ENV.GIPHY_API_KEY||'').trim(),GIF_BASE=ENV.GIF_API_BASE||'https://api.giphy.com/v1/gifs';
  const HOSTS=new Set(['media.giphy.com','i.giphy.com','media0.giphy.com','media1.giphy.com','media2.giphy.com','media3.giphy.com','media4.giphy.com']);
  if(!PROD&&ENV.GIF_HOSTS)String(ENV.GIF_HOSTS).split(',').forEach(h=>HOSTS.add(h.trim())); // hôtes de test, jamais en production
  const gifCache=new Map(); // id -> {pv, fu, title}
  const okUrl=u=>{try{const x=new URL(u);return(x.protocol=='https:'||(!PROD&&x.protocol=='http:'))&&HOSTS.has(x.host)}catch{return false}};
  async function fetchBuf(url,max){
    if(!okUrl(url))throw E(400,'Adresse non autorisée');let r;
    try{r=await fetch(url,{signal:AbortSignal.timeout(15000),redirect:'error'})}catch{throw E(502,'Téléchargement impossible')}
    if(!r.ok)throw E(502,'Téléchargement impossible');if((+r.headers.get('content-length')||0)>max)throw E(413,'GIF trop volumineux');
    const buf=Buffer.from(await r.arrayBuffer());if(buf.length>max)throw E(413,'GIF trop volumineux');return buf}
  async function gifPreview(req,res,url,u){
    if(!u||!db.users[u])throw E(401,'auth');if(!GIF_KEY)throw E(503,'GIF non configurés');
    const g=gifCache.get(String(url.searchParams.get('id')||''));if(!g)throw E(404,'GIF introuvable');
    const buf=await fetchBuf(g.pv,2*1048576),t=sniff(buf.subarray(0,4096),'image','x.gif');if(!t)throw E(415,'Image invalide');
    res.writeHead(200,{'Content-Type':t.mime,'Content-Length':buf.length,'Cache-Control':'private, max-age=3600'});res.end(buf)}
  // ---------- Traduction (MyMemory, gratuit, quota limité) ----------
  const TR_BASE=ENV.TRANSLATE_API_BASE||'https://api.mymemory.translated.net',LANGS=['fr','en','es','pt','ar','de','it','tr','zh-CN'],trCache=new Map();
  const dec=s=>String(s).replace(/&quot;/g,'"').replace(/&#0?39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
  function chunks(t,max=450){const out=[];let cur='';const add=s=>{if(s)out.push(s)};
    for(const s of t.split(/(?<=[.!?…\n])\s+/)){if(s.length>max){add(cur);cur='';for(let i=0;i<s.length;i+=max)add(s.slice(i,i+max));continue}
      if((cur+' '+s).trim().length>max){add(cur);cur=s}else cur=(cur?cur+' ':'')+s}
    add(cur);return out}
  // ---------- Suppression automatique des messages temporaires et des médias à vue unique consultés ----------
  function purge(){const t=now();let any=false;
    for(const ch of Object.values(db.chats)){let ch_=false;
      for(const m of ch.msgs)if(m.once&&!m.gone&&m.dropAt&&m.dropAt<=t){finishOnce(ch,m);ch_=true}
      const dead=ch.msgs.filter(expired);
      if(dead.length){ch.msgs=ch.msgs.filter(m=>!expired(m));ch.pins=(ch.pins||[]).filter(i=>ch.msgs.some(x=>x.id==i));dead.forEach(m=>{if(m.file&&m.file.id)dropFile(m.file.id)});ch_=true}
      if(ch_){any=true;ch.members.forEach(p=>push(p,'sync',{}))}}
    for(const [k,v] of tickets)if(v.exp<=t)tickets.delete(k);
    if(any)save()}
  setInterval(purge,6e4).unref();
  const routes={
    'GET /api/stickers':async()=>({stickers:STICKERS.map(([id,label])=>({id,label}))}),
    'POST /api/pin':async(b,u)=>{const ch=chatOf(u,b.chat),m=ch.msgs.find(x=>x.id==b.id);
      if(!m||m.sys||expired(m)||(m.h||[]).includes(u))throw E(404,'Message introuvable');
      if(ch.ann&&!(ch.admins||[]).includes(u))throw E(403,'Réservé aux administrateurs');
      ch.pins=(ch.pins||[]).filter(i=>ch.msgs.some(x=>x.id==i));
      if(b.on){if(!ch.pins.includes(m.id)){if(ch.pins.length>=3)throw E(400,"3 messages épinglés au maximum : désépinglez-en un d'abord");ch.pins.push(m.id)}}else ch.pins=ch.pins.filter(i=>i!=m.id);
      save();ch.members.forEach(p=>push(p,'pin',{chat:ch.id,pins:ch.pins}));return{pins:ch.pins}},
    'POST /api/chat/eph':async(b,u)=>{const ch=chatOf(u,b.chat),ms=+b.ms;if(!EPH.includes(ms))throw E(400,'Durée invalide');
      if(ch.g&&!(ch.admins||[]).includes(u))throw E(403,'Réservé aux administrateurs');
      if((ch.eph||0)==ms)return{eph:ms};ch.eph=ms;delete ch.hid;
      const m=sys(ch,u,ms?`a activé les messages temporaires : ${LAB[ms]}`:'a désactivé les messages temporaires');
      save();ch.members.forEach(p=>p!=u&&push(p,'eph',{chat:ch.id,eph:ms}));return{eph:ms,msg:m}},
    'POST /api/once/open':async(b,u)=>{const ch=chatOf(u,b.chat),m=ch.msgs.find(x=>x.id==b.id&&x.once);
      if(!m||m.gone||!m.file||!m.file.id||!db.files[m.file.id])throw E(410,"Ce média n'est plus disponible");
      if(m.from==u)throw E(400,'Vous ne pouvez pas ouvrir votre propre média à vue unique');
      m.op=m.op||[];if(m.op.includes(u))throw E(410,'Vous avez déjà consulté ce média');
      const t=crypto.randomBytes(16).toString('hex');tickets.set(t,{u,f:m.file.id,exp:now()+6e5});m.op.push(u);
      if(others(ch,m).every(p=>m.op.includes(p)))m.dropAt=now()+6e5; // tout le monde a vu : le fichier sera effacé
      save();ch.members.forEach(p=>p!=u&&push(p,'once',{chat:ch.id,id:m.id,op:m.op}));
      return{url:`/api/file/${m.file.id}?tk=${t}`,kind:m.file.kind,mime:m.file.mime}},
    'POST /api/once/close':async(b,u)=>{const ch=chatOf(u,b.chat),m=ch.msgs.find(x=>x.id==b.id&&x.once);if(!m)throw E(404,'Message introuvable');
      if(m.file&&m.file.id)for(const [k,v] of tickets)if(v.u==u&&v.f==m.file.id)tickets.delete(k);
      if(!m.gone&&m.file&&m.file.id&&others(ch,m).every(p=>(m.op||[]).includes(p))&&![...tickets.values()].some(v=>v.f==m.file.id)){finishOnce(ch,m);save()}
      return{ok:1}},
    'GET /api/gif/search':async(b,u)=>{
      if(!GIF_KEY)throw E(503,'Les GIF ne sont pas encore configurés sur ce serveur (clé GIPHY manquante).');
      if(!rate('gif:'+u,60,6e4))throw E(429,'Trop de recherches, patientez un instant');
      const q=String(b.q||'').trim().slice(0,60),url=`${GIF_BASE}/${q?'search?q='+encodeURIComponent(q)+'&':'trending?'}api_key=${encodeURIComponent(GIF_KEY)}&limit=24&rating=g&lang=fr`;
      let j;try{const r=await fetch(url,{signal:AbortSignal.timeout(12000)});if(!r.ok)throw 0;j=await r.json()}catch{console.error('[gif] fournisseur indisponible');throw E(502,'Service GIF indisponible, réessayez')}
      const out=[];for(const g of(j.data||[])){const im=g.images||{},pv=(im.fixed_width_small||im.fixed_width||{}).url,fu=(im.downsized||im.fixed_width||im.original||{}).url;
        if(!/^[A-Za-z0-9]+$/.test(g.id||'')||!okUrl(pv)||!okUrl(fu))continue;gifCache.set(g.id,{pv,fu,title:String(g.title||'GIF').slice(0,60)});out.push({id:g.id,title:String(g.title||'')})}
      if(gifCache.size>800)for(const k of[...gifCache.keys()].slice(0,300))gifCache.delete(k);
      return{gifs:out}},
    'POST /api/gif/send':async(b,u)=>{
      if(!GIF_KEY)throw E(503,'Les GIF ne sont pas encore configurés sur ce serveur (clé GIPHY manquante).');
      const ch=chatOf(u,b.chat),g=gifCache.get(String(b.id||''));if(!g)throw E(404,'GIF introuvable : refaites la recherche');
      if(!rate('gifs:'+u,30,6e4))throw E(429,"Trop d'envois, patientez un instant");
      const buf=await fetchBuf(g.fu,6*1048576),t=sniff(buf.subarray(0,4096),'image','x.gif');if(!t)throw E(415,"Le fichier reçu n'est pas une image valide");
      if(Object.values(db.files).filter(f=>f.owner==u).reduce((a,f)=>a+f.size,0)+buf.length>QUOTA)throw E(413,'Espace de stockage plein');
      const id=crypto.randomBytes(16).toString('hex');
      try{await store.put(id+'.'+t.ext,buf,t.mime)}catch{throw E(502,'Stockage des fichiers indisponible, réessayez dans un instant')}
      db.files[id]={id,owner:u,kind:'image',mime:t.mime,ext:t.ext,size:buf.length,name:(String(g.title).replace(/[^\w\- ]/g,'').trim().slice(0,40)||'gif')+'.'+t.ext,ts:now(),chats:[]};save();
      return addMsg(ch,u,'',{file:id,gif:1})},
    'POST /api/translate':async(b,u)=>{
      const text=String(b.text||'').trim(),to=String(b.to||'');if(!text)throw E(400,'Texte vide');if(text.length>1500)throw E(400,'Texte trop long (1 500 caractères maximum)');
      if(!LANGS.includes(to))throw E(400,'Langue non prise en charge');const from=b.from&&LANGS.includes(String(b.from))?String(b.from):'Autodetect';
      if(!rate('tr:'+u,30,6e4))throw E(429,'Trop de traductions, patientez une minute');
      const key=to+'|'+from+'|'+text;if(trCache.has(key))return{text:trCache.get(key),to,cached:true};
      const res=[];
      for(const p of chunks(text)){let j;
        try{const r=await fetch(`${TR_BASE}/get?q=${encodeURIComponent(p)}&langpair=${encodeURIComponent(from+'|'+to)}${ENV.MYMEMORY_EMAIL?'&de='+encodeURIComponent(ENV.MYMEMORY_EMAIL):''}`,{signal:AbortSignal.timeout(12000)});j=await r.json()}catch{throw E(502,'Service de traduction indisponible, réessayez')}
        const st=+j.responseStatus,det=String((j.responseDetails||'')+' '+((j.responseData&&j.responseData.translatedText)||''));
        if(st==429||/USED ALL AVAILABLE FREE TRANSLATIONS|MYMEMORY WARNING/i.test(det))throw E(429,"Limite gratuite du service de traduction atteinte pour aujourd'hui, réessayez plus tard");
        if(st==403||/DISTINCT LANGUAGES/i.test(det))throw E(400,"Langue de départ et d'arrivée identiques ou non reconnues");
        if(st!==200||!j.responseData||typeof j.responseData.translatedText!='string')throw E(502,'La traduction a échoué');
        res.push(dec(j.responseData.translatedText))}
      const out=res.join(' ');trCache.set(key,out);if(trCache.size>500)trCache.delete(trCache.keys().next().value);return{text:out,to}}
  };
  return{
    routes,purge,gifPreview,expired,
    // appelé par addMsg(): champs ajoutés au message et contrôles des nouvelles fonctions
    decorate(ch,m,x,fl){
      if(x.sticker){if(!ST.includes(x.sticker))throw E(400,'Autocollant inconnu');m.stk=x.sticker}
      if(x.gif&&fl&&fl.kind=='image')m.gif=1;
      if(x.once){const f=fl&&db.files[fl.id];if(!fl||!['image','video'].includes(fl.kind)||x.fwd||!f||f.chats.length)throw E(400,'La vue unique est réservée aux photos et vidéos envoyées directement');m.once=1;f.once=1;m.text=''}
      if(x.tr&&fl&&fl.kind=='voice')m.tr=String(x.tr).replace(/[\u0000-\u001f]/g,' ').trim().slice(0,2000);
      if(ch.eph>0&&!m.sys)m.exp=m.ts+ch.eph},
    // accès à un fichier à vue unique : seulement avec un billet valide, pour le bon utilisateur
    onceOK(f,u,url){const tk=url.searchParams.get('tk'),t=tk&&tickets.get(tk);return !!t&&t.u==u&&t.f==f.id&&t.exp>now()}
  };
};
