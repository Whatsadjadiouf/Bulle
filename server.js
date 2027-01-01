// Bulle — serveur de messagerie (Node 18+, aucune dépendance)
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=process.env.PORT||3000,DB=process.env.DATA_FILE||path.join(__dirname,'data.json'),PUB=path.join(__dirname,'public');
const {Readable,Transform}=require('stream');
// ---- Configuration du stockage ----
// Production (NODE_ENV=production ou Render) : Supabase obligatoire, aucun fichier écrit sur le disque.
// Développement : sans Supabase, repli sur des fichiers locaux ; avec Supabase, copie de secours locale de la base.
const PROD=process.env.NODE_ENV==='production'||!!process.env.RENDER;
const SB_URL=String(process.env.SUPABASE_URL||'').trim().replace(/\/+$/,''),SB_KEY=String(process.env.SUPABASE_SERVICE_ROLE_KEY||'').trim(),BUCKET=process.env.SUPABASE_BUCKET||'bulle-files';
const USE_SB=!!(SB_URL&&SB_KEY);
const redact=t=>SB_KEY?String(t).split(SB_KEY).join('***'):String(t); // la clé n'apparaît jamais dans les journaux
const fatal=m=>{console.error('\n[BULLE] ERREUR DE CONFIGURATION : '+m+'\n');process.exit(1)};
if(!!SB_URL!==!!SB_KEY)fatal('SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY doivent être définies ensemble (une seule des deux est présente).');
if(PROD&&!USE_SB)fatal("SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont obligatoires en production : le disque de Render n'est pas persistant. Ajoutez-les dans Render > Environment.");
if(USE_SB&&!/^https:\/\//i.test(SB_URL)&&process.env.SUPABASE_ALLOW_INSECURE_HTTP!=='1')fatal("SUPABASE_URL doit commencer par https://");
const UP=process.env.UPLOAD_DIR||path.join(path.dirname(DB),'uploads'); // utilisé uniquement en développement sans Supabase
if(!USE_SB){fs.mkdirSync(UP,{recursive:true});fs.readdirSync(UP).filter(x=>x.endsWith('.part')).forEach(x=>fs.unlinkSync(path.join(UP,x)))}
const QUOTA=(+process.env.USER_QUOTA_MB||500)*1048576;
const SHOW_CODE=!PROD&&process.env.DEV_SHOW_CODE=='1';
const BREVO_API_KEY=String(process.env.BREVO_API_KEY||'').trim();
const BREVO_SENDER_EMAIL=String(process.env.BREVO_SENDER_EMAIL||'').trim();
const MAIL_READY=!!(BREVO_API_KEY&&BREVO_SENDER_EMAIL);
let db={users:{},tokens:{},chats:{},calls:{},statuses:[],emails:{},comms:{},files:{},trash:[],tmeta:{}};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
// ---- Client Supabase (fetch natif de Node.js, aucune dépendance) ----
async function sb(pth,o={}){const ctl=o.ctl||new AbortController(),to=setTimeout(()=>ctl.abort(),o.timeout||30000);
  try{return await fetch(SB_URL+pth,{method:o.method,body:o.body,signal:ctl.signal,headers:{apikey:SB_KEY,Authorization:'Bearer '+SB_KEY,...o.headers}})}
  catch(e){throw new Error(redact(e.name=='AbortError'?'délai dépassé':e.message+(e.cause?' ('+(e.cause.code||e.cause.message)+')':'')))}
  finally{clearTimeout(to)}}
async function loadState(){
  const r=await sb('/rest/v1/bulle_state?id=eq.main&select=data');
  if(!r.ok)throw new Error(`Supabase a répondu HTTP ${r.status} à la lecture de public.bulle_state : ${redact((await r.text()).slice(0,200))}`);
  const rows=await r.json();
  if(!Array.isArray(rows)||!rows.length)throw new Error("La ligne id='main' est introuvable dans public.bulle_state. Créez-la avec : insert into public.bulle_state (id, data) values ('main', '{}'::jsonb);");
  const d=rows[0].data;if(!d||typeof d!='object'||Array.isArray(d))throw new Error("La colonne data de la ligne 'main' n'est pas un objet JSON.");
  Object.assign(db,d)} // les propriétés par défaut manquantes sont conservées, toutes les propriétés chargées aussi
async function persist(body){
  if(!PROD){try{fs.writeFileSync(DB+'.tmp',body);fs.renameSync(DB+'.tmp',DB)}catch(e){console.error('[copie locale] impossible :',e.message)}} // secours : développement uniquement
  if(!USE_SB)return;
  const r=await sb('/rest/v1/bulle_state?on_conflict=id',{method:'POST',headers:{'Content-Type':'application/json',Prefer:'resolution=merge-duplicates,return=minimal'},body:'{"id":"main","data":'+body+'}',timeout:60000});
  if(!r.ok)throw new Error(`Supabase HTTP ${r.status} : ${redact((await r.text()).slice(0,200))}`)}
// Sauvegardes sérialisées : une seule écriture à la fois, toujours avec l'état le plus récent (aucune écriture concurrente, aucune perte)
let loaded=false,dirty=false,timer=null,writing=null,firstDirty=0,fails=0;
function save(){if(!loaded)return;dirty=true;if(!firstDirty)firstDirty=Date.now();if(writing)return;clearTimeout(timer);timer=setTimeout(pump,Date.now()-firstDirty>2000?0:250)}
function pump(){if(writing)return writing;
  writing=(async()=>{try{while(dirty){dirty=false;firstDirty=0;
    try{await persist(JSON.stringify(db));if(fails){console.log('[sauvegarde] rétablie');fails=0}}
    catch(e){dirty=true;fails++;console.error(`[sauvegarde] ÉCHEC n°${fails} : ${redact(e.message)} — nouvel essai dans 3 s`);await sleep(3000)}}}finally{writing=null}})();return writing}
async function flushNow(max=8000){clearTimeout(timer);const t=Date.now();while(loaded&&(dirty||writing)&&Date.now()-t<max)await Promise.race([writing||pump(),sleep(max)]);return !dirty}
let stopping=false;
const stop=async sg=>{if(stopping)return;stopping=true;console.log(`[arrêt] ${sg} : sauvegarde finale…`);const ok=await flushNow();if(!ok)console.error('[arrêt] ATTENTION : les dernières modifications ne sont pas sauvegardées');process.exit(ok?0:1)};
process.on('SIGTERM',()=>stop('SIGTERM'));process.on('SIGINT',()=>stop('SIGINT'));
let SECRET;
const TOKEN_TTL=90*864e5,mtIndex=new Map(); // session valable 90 jours d'inactivité ; jeton média dérivé (jamais la session) pour les adresses de fichiers
const mtOf=t=>crypto.createHmac('sha256',SECRET).update('mt:'+t).digest('hex').slice(0,32);
function addTok(t,u){db.tokens[t]=u;db.tmeta[t]={ts:Date.now(),seen:Date.now()};mtIndex.set(mtOf(t),t)}
function revoke(t){delete db.tokens[t];delete db.tmeta[t];mtIndex.delete(mtOf(t));save()}
function authUser(t){const u=db.tokens[t];if(!u)return undefined;const m=db.tmeta[t],now=Date.now();if(m&&now-m.seen>TOKEN_TTL){revoke(t);return undefined}if(m&&now-m.seen>864e5){m.seen=now;save()}return u}
function afterLoad(){
  db.secret=db.secret||crypto.randomBytes(32).toString('hex');SECRET=process.env.OTP_SECRET||db.secret;db.trash=db.trash||[];db.tmeta=db.tmeta||{};
  for(const t in db.tokens){if(!db.tmeta[t])db.tmeta[t]={ts:Date.now(),seen:Date.now()};mtIndex.set(mtOf(t),t)}
  purgeStatuses();
  Object.values(db.chats).forEach(c=>{if(!c.lr){c.lr={};c.members.forEach(p=>c.lr[p]=Date.now())}if(c.g&&!c.admins)c.admins=[c.members[0]]});try{EXT.purge()}catch(e){console.error('[messagerie] nettoyage :',e.message)}save()}
const otps={},hits={}; // codes en mémoire uniquement (jamais écrits sur disque), gardés sous forme hachée
const clients={};
const push=(p,ev,d)=>{const s=clients[p];if(!s||!s.size)return false;s.forEach(r=>r.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`));return true};
const norm=p=>String(p||'').replace(/\D/g,'');
const E=(s,m)=>Object.assign(new Error(m),{s});
const pub=(c,full,u)=>({id:c.id,g:c.g,name:c.name,ann:!!c.ann,comm:c.comm||'',desc:c.desc||'',photo:c.photo||'',pins:(c.pins||[]),eph:c.eph||0,admins:c.admins||[],lr:(c.lr||{})[u]||0,members:c.members.map(p=>({phone:p,name:(db.users[p]||{}).name||'',photo:(db.users[p]||{}).photo||''})),msgs:full?c.msgs.filter(m=>!(m.h||[]).includes(u)&&!(m.exp&&m.exp<=Date.now())).slice(-200):[]});
const mine=u=>Object.values(db.chats).filter(c=>c.members.includes(u)&&!(c.hid&&c.hid[u]));
const chatOf=(u,id)=>{const c=db.chats[id];if(!c||!c.members.includes(u))throw E(404,'Discussion introuvable');return c};
const rate=(k,n,w)=>{const t=Date.now(),a=hits[k]=(hits[k]||[]).filter(x=>x>t-w);if(a.length>=n)return false;a.push(t);return true};
const normEmail=e=>{e=String(e||'').trim().toLowerCase();return e.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)?e:''};
const hash=(e,c)=>crypto.createHmac('sha256',SECRET).update(e+':'+c).digest('hex');
async function mail(to,code){
  try {
    const r=await fetch('https://api.brevo.com/v3/smtp/email',{
      method:'POST',
      headers:{'accept':'application/json','api-key':BREVO_API_KEY,'content-type':'application/json'},
      body:JSON.stringify({
        sender:{name:'Bulle',email:BREVO_SENDER_EMAIL},
        to:[{email:to}],
        subject:'Votre code Bulle : '+code,
        textContent:`Votre code de confirmation Bulle est ${code}.\nIl expire dans 10 minutes. Si vous n'avez pas demandé ce code, ignorez ce message.`
      })
    });
    if(!r.ok){
      let detail='';
      try { const data=await r.json(); detail=data.message||data.code||''; } catch {}
      console.error('Erreur API Brevo :',r.status,detail);
      throw E(502,"Brevo n'a pas pu envoyer l'e-mail. Vérifiez la configuration de l'expéditeur.");
    }
  } catch(e) {
    if(e.status) throw e;
    console.error('Erreur connexion Brevo :',e.message);
    throw E(502,"Impossible d'envoyer l'e-mail, réessayez dans un instant");
  }
}
const setCall=(r,s)=>{r.status=s;push(r.from,'calllog',r);push(r.to,'calllog',r);save()};
const MB=1048576,LIM={avatar:2*MB,image:10*MB,video:50*MB,voice:10*MB,doc:25*MB};
const DOCS={pdf:'application/pdf',doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',ppt:'application/vnd.ms-powerpoint',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',odt:'application/vnd.oasis.opendocument.text',ods:'application/vnd.oasis.opendocument.spreadsheet',odp:'application/vnd.oasis.opendocument.presentation',txt:'text/plain',csv:'text/csv',rtf:'application/rtf'};
const cleanName=n=>String(n).replace(/[\x00-\x1f\\/:*?"<>|]/g,'_').replace(/^\.+/,'').slice(0,120)||'fichier';
// contrôle du contenu réel (signature du fichier), indépendamment du nom et du type annoncé
function sniff(h,kind,name){const at=(i,t)=>h.length>=i+t.length&&h.toString('latin1',i,i+t.length)==t;
  if(at(0,'MZ')||at(0,'\x7fELF')||at(0,'#!')||at(0,'\xca\xfe\xba\xbe')||at(0,'\xcf\xfa\xed\xfe'))return null;
  const img=(h[0]==0xff&&h[1]==0xd8&&h[2]==0xff)?['image/jpeg','jpg']:at(0,'\x89PNG\r\n\x1a\n')?['image/png','png']:(at(0,'GIF87a')||at(0,'GIF89a'))?['image/gif','gif']:(at(0,'RIFF')&&at(8,'WEBP'))?['image/webp','webp']:null;
  const ftyp=at(4,'ftyp'),webm=h[0]==0x1a&&h[1]==0x45&&h[2]==0xdf&&h[3]==0xa3;
  if(kind=='avatar')return img&&img[0]!='image/gif'?{mime:img[0],ext:img[1]}:null;
  if(kind=='image')return img?{mime:img[0],ext:img[1]}:null;
  if(kind=='video'){if(ftyp)return at(8,'qt')?{mime:'video/quicktime',ext:'mov'}:{mime:'video/mp4',ext:'mp4'};if(webm)return{mime:'video/webm',ext:'webm'};return null}
  if(kind=='voice'){if(webm)return{mime:'audio/webm',ext:'webm'};if(at(0,'OggS'))return{mime:'audio/ogg',ext:'ogg'};if(ftyp)return{mime:'audio/mp4',ext:'m4a'};if(at(0,'RIFF')&&at(8,'WAVE'))return{mime:'audio/wav',ext:'wav'};return null}
  if(kind=='doc'){const ext=(name.split('.').pop()||'').toLowerCase(),mime=DOCS[ext];if(!mime)return null;
    const ok=ext=='pdf'?at(0,'%PDF'):['doc','xls','ppt'].includes(ext)?at(0,'\xd0\xcf\x11\xe0'):['docx','xlsx','pptx','odt','ods','odp'].includes(ext)?at(0,'PK\x03\x04'):ext=='rtf'?at(0,'{\\rtf'):!h.includes(0);
    return ok?{mime,ext}:null}
  return null}
const objName=f=>f.id+'.'+f.ext; // même identifiant que dans db.files
const parseRange=(h,size)=>{const m=/^bytes=(\d*)-(\d*)$/.exec(h||'');if(!m||(!m[1]&&!m[2]))return null;const a=m[1]?+m[1]:Math.max(0,size-+m[2]),z=m[1]&&m[2]?Math.min(+m[2],size-1):size-1;return(a>z||a>=size)?{bad:1}:{a,z}};
const slicer=(a,z)=>{let pos=0;return new Transform({transform(c,_,cb){const st=pos;pos+=c.length;if(pos<=a||st>z)return cb();cb(null,c.subarray(Math.max(a-st,0),Math.min(z+1-st,c.length)))}})};
const sbErr=async(r)=>new Error(`Supabase Storage HTTP ${r.status} : ${redact((await r.text().catch(()=>'')).slice(0,200))}`);
const store=USE_SB?{
  async put(name,buf,mime){const r=await sb(`/storage/v1/object/${BUCKET}/${encodeURIComponent(name)}`,{method:'POST',headers:{'Content-Type':mime,'x-upsert':'false'},body:buf,timeout:120000});if(!r.ok)throw await sbErr(r);await r.arrayBuffer().catch(()=>{})},
  async del(name){const r=await sb(`/storage/v1/object/${BUCKET}/${encodeURIComponent(name)}`,{method:'DELETE'});if(!r.ok&&r.status!=404)throw await sbErr(r);await r.arrayBuffer().catch(()=>{})},
  async read(f,range){const rg=parseRange(range,f.size);if(rg&&rg.bad)return{code:416};const ctl=new AbortController();
    const r=await sb(`/storage/v1/object/authenticated/${BUCKET}/${encodeURIComponent(objName(f))}`,{headers:rg?{Range:`bytes=${rg.a}-${rg.z}`}:{},ctl});
    if(r.status==404||r.status==400){await r.arrayBuffer().catch(()=>{});return{code:404}}
    if(!r.ok)throw await sbErr(r);
    let st=Readable.fromWeb(r.body);if(rg&&r.status==200)st=st.pipe(slicer(rg.a,rg.z)); // si Supabase ignore Range, on découpe nous-mêmes
    return rg?{code:206,len:rg.z-rg.a+1,cr:`bytes ${rg.a}-${rg.z}/${f.size}`,stream:st,abort:()=>ctl.abort()}:{code:200,len:f.size,stream:st,abort:()=>ctl.abort()}}
}:{
  async put(name,buf){const pth=path.join(UP,name);await fs.promises.writeFile(pth+'.part',buf);fs.renameSync(pth+'.part',pth)},
  async del(name){try{fs.unlinkSync(path.join(UP,name))}catch(e){if(e.code!='ENOENT')throw e}},
  async read(f,range){const pth=path.join(UP,objName(f));let size;try{size=fs.statSync(pth).size}catch{return{code:404}}const rg=parseRange(range,size);if(rg&&rg.bad)return{code:416,size};const a=rg?rg.a:0,z=rg?rg.z:size-1;return{code:rg?206:200,len:z-a+1,cr:rg?`bytes ${a}-${z}/${size}`:undefined,stream:fs.createReadStream(pth,{start:a,end:z})}}
};
// Suppression robuste : le nom est noté dans db.trash avant la suppression ; si Supabase échoue, on réessaie plus tard
async function purge(n){try{await store.del(n);db.trash=db.trash.filter(x=>x!=n);save()}catch(e){console.error('[stockage] suppression impossible, nouvel essai plus tard :',redact(e.message))}}
async function retryTrash(){for(const n of [...db.trash])await purge(n)}
setInterval(()=>retryTrash().catch(()=>{}),6e5).unref();
let upBusy=0; // envois simultanés limités (les fichiers sont gardés en mémoire le temps de l'envoi)
function rmFile(id){const f=db.files[id];if(!f)return;const n=objName(f);delete db.files[id];db.trash.push(n);save();purge(n)}
function dropFile(id){for(const c of Object.values(db.chats))if(c.msgs.some(m=>m.file&&m.file.id==id))return;rmFile(id)}
setInterval(()=>{const now=Date.now(),used=new Set([...Object.values(db.users).map(x=>x.photo),...Object.values(db.chats).map(c=>c.photo)]);Object.values(db.files).forEach(f=>{if(now-f.ts>36e5&&!f.chats.length&&!f.st&&!used.has(f.id))rmFile(f.id)})},18e5).unref();
async function upload(req,url,u){
  const kind=url.searchParams.get('kind'),max=LIM[kind];if(!max)throw E(400,'Type de fichier inconnu');
  const cl=req.headers['content-length'],len=+cl;if(cl===undefined){req.resume();throw E(411,'Taille du fichier manquante')}if(!len){req.resume();throw E(400,'Fichier vide')}
  if(len>max){req.resume();throw E(413,`Fichier trop volumineux (maximum ${max/MB} Mo)`)}
  if(!rate('up:'+u,60,36e5)){req.resume();throw E(429,"Trop d'envois, réessayez plus tard")}
  const used=Object.values(db.files).filter(f=>f.owner==u).reduce((a,f)=>a+f.size,0);if(used+len>QUOTA){req.resume();throw E(413,'Espace de stockage plein : supprimez des fichiers envoyés')}
  const name=cleanName(decodeURIComponent(url.searchParams.get('name')||'fichier')),id=crypto.randomBytes(16).toString('hex');
  if(upBusy>=1){req.resume();throw E(503,'Serveur occupé, réessayez dans un instant')}
  upBusy++;let buf,t;
  try{
    const chunks=[];let got=0;
    await new Promise((ok,ko)=>{req.on('data',c=>{got+=c.length;if(got>max){ko(E(413,'Fichier trop volumineux'));req.destroy();return}chunks.push(c)});req.on('end',ok);req.on('aborted',()=>ko(E(400,'Envoi interrompu')));req.on('error',ko)});
    if(!got)throw E(400,'Fichier vide');
    buf=Buffer.concat(chunks);chunks.length=0;
    t=sniff(buf.subarray(0,4096),kind,name);
    if(!t)throw E(415,kind=='doc'?'Type de document non autorisé (PDF, Office, texte, CSV ou RTF uniquement)':"Ce fichier n'est pas "+({avatar:'une image JPEG, PNG ou WebP valide',image:'une image valide',video:'une vidéo MP4, MOV ou WebM valide',voice:'un message vocal valide'}[kind]));
    try{await store.put(id+'.'+t.ext,buf,t.mime)}catch(e){console.error('[stockage] envoi refusé :',redact(e.message));throw E(502,'Stockage des fichiers indisponible, réessayez dans un instant')}
  }finally{upBusy--}
  const n=buf.length;
  db.files[id]={id,owner:u,kind,mime:t.mime,ext:t.ext,size:n,name,ts:Date.now(),chats:[]};save();
  return{id,kind,mime:t.mime,size:n,name}}
async function serveFile(req,res,url,u){
  if(!u||!db.users[u])throw E(401,'auth');
  const id=url.pathname.slice(10),f=/^[a-f0-9]{32}$/.test(id)&&db.files[id];if(!f)throw E(404,'Fichier introuvable');if(f.once&&!EXT.onceOK(f,u,url))throw E(403,'Média à vue unique : ouvrez-le depuis la conversation');
  if(f.owner!=u&&f.kind!='avatar'&&!f.chats.some(cid=>db.chats[cid]&&db.chats[cid].members.includes(u))&&!(f.st&&statusVisible(f,u)))throw E(404,'Fichier introuvable');
  let r;try{r=await store.read(f,req.headers.range)}catch(e){console.error('[stockage] lecture impossible :',redact(e.message));throw E(502,'Stockage des fichiers indisponible, réessayez dans un instant')}
  if(r.code==404)throw E(404,'Fichier introuvable');
  if(r.code==416){res.writeHead(416,{'Content-Range':'bytes */'+(r.size||f.size)});return res.end()}
  const dl=url.searchParams.get('dl')=='1'||f.kind=='doc';
  const h={'Content-Type':f.mime,'Content-Length':r.len,'Accept-Ranges':'bytes','Cache-Control':'private, max-age=86400','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox",'Content-Disposition':(dl?'attachment':'inline')+"; filename*=UTF-8''"+encodeURIComponent(f.name)};
  if(r.code==206)h['Content-Range']=r.cr;
  res.writeHead(r.code,h);res.on('close',()=>{if(!res.writableFinished&&r.abort)r.abort()});r.stream.on('error',()=>res.destroy());r.stream.pipe(res)}
const isContact=(a,b)=>Object.values(db.chats).some(c=>c.members.includes(a)&&c.members.includes(b));
const statusVisible=(f,u)=>{const st=db.statuses.find(x=>x.file&&x.file.id==f.id);return !!st&&st.ts>Date.now()-864e5&&isContact(st.from,u)&&!((db.users[st.from]||{}).blocked||[]).includes(u)&&!((db.users[u]||{}).blocked||[]).includes(st.from)};
function purgeStatuses(){const lim=Date.now()-864e5,old=db.statuses.filter(s=>s.ts<=lim);if(!old.length)return;db.statuses=db.statuses.filter(s=>s.ts>lim);old.forEach(s=>s.file&&rmFile(s.file.id));save()} // les statuts durent 24 h
setInterval(purgeStatuses,6e5).unref();
function wipeChat(c){delete db.chats[c.id];c.msgs.forEach(m=>{if(m.file)dropFile(m.file.id)});if(c.photo)rmFile(c.photo);for(const p in db.users){const x=db.users[p];if(x.fav)x.fav=x.fav.filter(i=>i!=c.id)}}
function checkCode(em,code){const o=otps[em];code=String(code||'').trim();if(!o||o.exp<Date.now()||o.tries>=5){delete otps[em];throw E(400,"Code expiré ou trop d'essais, redemandez un code")}if(!/^\d{6}$/.test(code)||!crypto.timingSafeEqual(Buffer.from(o.h),Buffer.from(hash(em,code)))){o.tries++;throw E(400,'Code incorrect')}delete otps[em]}
function movePhone(o,n){ // change le numéro : l'identité du compte est le numéro, on réécrit TOUTES les références
  const r=p=>p===o?n:p,aff=new Set(),U=db.users,idmap={};
  U[n]=U[o];delete U[o];
  for(const t in db.tokens)if(db.tokens[t]===o)db.tokens[t]=n;
  for(const e in db.emails)if(db.emails[e]===o)db.emails[e]=n;
  for(const p in U)if(U[p].blocked)U[p].blocked=U[p].blocked.map(r);
  for(const id of Object.keys(db.chats)){const c=db.chats[id];if(!c.members.includes(o))continue;c.members.forEach(p=>aff.add(p));
    c.members=c.members.map(r);c.admins=(c.admins||[]).map(r);if(c.lr&&c.lr[o]!==undefined){c.lr[n]=c.lr[o];delete c.lr[o]}
    c.msgs.forEach(m=>{if(m.from===o)m.from=n;if(m.rx&&m.rx[o]!==undefined){m.rx[n]=m.rx[o];delete m.rx[o]}if(m.h)m.h=m.h.map(r);if(m.op)m.op=m.op.map(r)});
    if(!c.g){const nid=[...c.members].sort().join('|');if(nid!==id){delete db.chats[id];c.id=nid;db.chats[nid]=c;idmap[id]=nid}}}
  for(const p in U)if(U[p].fav)U[p].fav=U[p].fav.map(x=>idmap[x]||x);
  Object.values(db.files).forEach(f=>{if(f.owner===o)f.owner=n;f.chats=f.chats.map(x=>idmap[x]||x)});
  Object.values(db.comms).forEach(k=>{if(k.members.includes(o))k.members.forEach(p=>aff.add(p));k.admins=k.admins.map(r);k.members=k.members.map(r)});
  Object.values(db.calls).forEach(c=>{if(c.from===o)c.from=n;if(c.to===o)c.to=n});
  db.statuses.forEach(s=>{if(s.from===o)s.from=n;if(s.v)s.v=s.v.map(r)});
  if(clients[o]){clients[n]=clients[o];clients[n].forEach(r=>{r._ph=n});delete clients[o]}
  save();aff.forEach(p=>push(p===o?n:p,'sync',{}));if(isOnline(n))notifyPresence(n,true)}
function deleteAccount(u){ // supprime le compte et toutes les données qui s'y rattachent
  const me=db.users[u],aff=new Set();
  for(const c of Object.values(db.chats)){if(!c.members.includes(u))continue;c.members.forEach(p=>p!=u&&aff.add(p));
    if(!c.g){wipeChat(c);continue}
    c.members=c.members.filter(p=>p!=u);c.admins=(c.admins||[]).filter(p=>p!=u);if(c.lr)delete c.lr[u];
    const gone=[];c.msgs=c.msgs.filter(m=>{if(m.from===u){if(m.file)gone.push(m.file.id);return false}return true});
    c.msgs.forEach(m=>{if(m.rx)delete m.rx[u];if(m.h)m.h=m.h.filter(x=>x!=u);if(m.op)m.op=m.op.filter(x=>x!=u)});gone.forEach(dropFile);
    if(!c.members.length)wipeChat(c);else if(!c.admins.length)c.admins=[c.members[0]]}
  for(const k of Object.values(db.comms)){if(!k.members.includes(u))continue;k.members.forEach(p=>p!=u&&aff.add(p));k.members=k.members.filter(p=>p!=u);k.admins=k.admins.filter(p=>p!=u);const an=db.chats[k.ann];
    if(!k.members.length){k.groups.forEach(g=>{const c=db.chats[g];if(c)c.comm=''});if(an)wipeChat(an);delete db.comms[k.id]}else if(!k.admins.length){k.admins=[k.members[0]];if(an)an.admins=[k.members[0]]}}
  db.statuses=db.statuses.filter(s=>{if(s.from===u){s.file&&rmFile(s.file.id);return false}if(s.v)s.v=s.v.filter(x=>x!=u);return true});
  for(const id in db.calls){const c=db.calls[id];if(c.from===u||c.to===u)delete db.calls[id]}
  if(me.photo)rmFile(me.photo);
  Object.values(db.files).forEach(f=>{if(f.owner===u)dropFile(f.id)});
  for(const p in db.users){const x=db.users[p];if(p===u)continue;if(x.blocked)x.blocked=x.blocked.filter(b=>b!=u);if(x.fav)x.fav=x.fav.filter(i=>db.chats[i])}
  for(const t of Object.keys(db.tokens))if(db.tokens[t]===u){delete db.tokens[t];delete db.tmeta[t];mtIndex.delete(mtOf(t))}
  if(me.email)delete db.emails[me.email];
  (clients[u]||[]).forEach(r=>{try{r.end()}catch{}});delete clients[u];delete db.users[u];
  save();aff.forEach(p=>push(p,'sync',{}))}
const isOnline=p=>!!(clients[p]&&clients[p].size);
const blockedEither=(a,b)=>((db.users[a]||{}).blocked||[]).includes(b)||((db.users[b]||{}).blocked||[]).includes(a);
const contactsOf=p=>new Set(Object.values(db.chats).filter(c=>c.members.includes(p)).flatMap(c=>c.members).filter(x=>x!==p));
const canSeePres=(p,v)=>!!db.users[p]&&!!db.users[v]&&db.users[p].pres!==false&&db.users[v].pres!==false&&!blockedEither(p,v); // réciprocité : si je me cache, je ne vois pas non plus les autres
const onlineFor=(u,con)=>[...con].filter(p=>p!==u&&isOnline(p)&&canSeePres(p,u));
function notifyPresence(p,on){if(!db.users[p])return;for(const c of contactsOf(p))push(c,'presence',{phone:p,on:on&&canSeePres(p,c)})}
const commOf=(u,id,adm)=>{const k=db.comms[id];if(!k||!k.members.includes(u))throw E(404,'Communauté introuvable');if(adm&&!k.admins.includes(u))throw E(403,'Réservé aux administrateurs');return k};
function addMsg(c,u,text,x={}){const t=String(text||'').trim().slice(0,4000);let fl=null;
  if(x.fileObj)fl=x.fileObj;else if(x.file){const f=db.files[x.file];if(!f||f.owner!=u||f.kind=='avatar'||f.st)throw E(400,'Fichier introuvable, renvoyez-le');fl={id:f.id,kind:f.kind,mime:f.mime,size:f.size,name:f.name};if(+x.dur>0)fl.dur=Math.min(Math.round(+x.dur),3600)}
  if(!t&&!fl&&!x.sticker)throw E(400,'Message vide');
  if(c.ann&&!(c.admins||[]).includes(u))throw E(403,'Seuls les administrateurs peuvent écrire ici');
  if(!c.g){const o=c.members.find(p=>p!=u);if(o&&db.users[o]){if((db.users[o].blocked||[]).includes(u))throw E(403,"Vous ne pouvez pas écrire à ce contact");if((db.users[u].blocked||[]).includes(o))throw E(403,'Débloquez ce contact pour lui écrire')}}
  const m={id:crypto.randomUUID(),from:u,text:t,ts:Date.now(),st:1};if(x.r)m.r=String(x.r).slice(0,200);if(x.fwd)m.fwd=1;if(fl)m.file=fl;EXT.decorate(c,m,x,fl);
  delete c.hid;let d=false;c.members.forEach(p=>{if(p!=u&&push(p,'msg',{chat:c.id,msg:m}))d=true});if(d)m.st=2;c.msgs.push(m);if(c.msgs.length>2000)c.msgs.shift();c.lr=c.lr||{};c.lr[u]=m.ts;if(fl){const f=db.files[fl.id];if(f&&!f.chats.includes(c.id))f.chats.push(c.id)}save();return m}
const R={
'POST /api/otp':async(b,u,req)=>{const em=normEmail(b.email);if(!em)throw E(400,'Adresse e-mail invalide');
  if(!MAIL_READY&&!SHOW_CODE)throw E(503,"L'envoi d'e-mails n'est pas encore configuré");
  const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();
  const o=otps[em];if(o&&Date.now()-o.ts<60000)throw E(429,'Patientez 60 secondes avant de redemander un code');
  if(!rate('ip:'+ip,20,36e5)||!rate('em:'+em,5,36e5))throw E(429,'Trop de demandes, réessayez plus tard');
  const code=String(crypto.randomInt(100000,1000000));otps[em]={h:hash(em,code),ts:Date.now(),exp:Date.now()+6e5,tries:0};
  if(!MAIL_READY){console.log('[TEST] code pour',em,':',code);return{ok:1,dev:code}}
  try{await mail(em,code)}catch(e){delete otps[em];throw e}return{ok:1}},
'POST /api/verify':async(b,u)=>{const em=normEmail(b.email),o=otps[em],code=String(b.code||'').trim();
  if(!em||!o||o.exp<Date.now()||o.tries>=5){delete otps[em];throw E(400,"Code expiré ou trop d'essais, redemandez un code")}
  if(!/^\d{6}$/.test(code)||!crypto.timingSafeEqual(Buffer.from(o.h),Buffer.from(hash(em,code)))){o.tries++;throw E(400,'Code incorrect')}
  delete otps[em];
  if(b.link){if(!db.users[u]||db.users[u].email||db.emails[em])throw E(409,'Cet e-mail est déjà utilisé ou votre compte en a déjà un');db.users[u].email=em;db.emails[em]=u;save();return{ok:1}}
  const t=crypto.randomBytes(24).toString('hex'),ph=db.emails[em];addTok(t,ph||'e:'+em);save();return{token:t,needsPhone:!ph}},
'POST /api/phone':async(b,u)=>{if(!String(u).startsWith('e:'))throw E(401,'auth');const raw=String(b.phone||'').trim(),ph=norm(raw),em=u.slice(2);
  if(!raw.startsWith('+')||ph.length<8||ph.length>15)throw E(400,"Numéro invalide : saisissez-le avec l'indicatif du pays, ex. +221770000000");
  if(db.users[ph]||db.emails[em])throw E(409,'Ce numéro est déjà associé à un compte');
  db.users[ph]={name:'',email:em};db.emails[em]=ph;for(const k in db.tokens)if(db.tokens[k]===u)db.tokens[k]=ph;save();return{ok:1}},
'GET /api/config':async()=>({ice:[{urls:'stun:stun.l.google.com:19302'}].concat(process.env.TURN_URL?[{urls:process.env.TURN_URL.split(',').map(x=>x.trim()).filter(Boolean),username:process.env.TURN_USER,credential:process.env.TURN_PASS}]:[])}),
'GET /api/state':async(b,u,req)=>{const cs=mine(u),con=new Set(Object.values(db.chats).filter(c=>c.members.includes(u)).flatMap(c=>c.members)),me=db.users[u],nmf=p=>(db.users[p]||{}).name||'';con.add(u);const day=Date.now()-864e5;
  return{online:onlineFor(u,con),me:{phone:u,pres:me.pres!==false,mt:mtOf(req.tok),name:me.name,email:me.email||'',about:me.about||'',photo:me.photo||'',fav:me.fav||[],rcpt:me.rcpt!==false,blocked:(me.blocked||[]).map(p=>({phone:p,name:nmf(p)}))},chats:cs.map(c=>pub(c,1,u)),calls:Object.values(db.calls).filter(c=>c.from==u||c.to==u).slice(-100),
  statuses:db.statuses.filter(s=>s.ts>day&&con.has(s.from)&&!((db.users[s.from]||{}).blocked||[]).includes(u)&&!(me.blocked||[]).includes(s.from)).map(s=>({id:s.id,from:s.from,text:s.text,file:s.file||null,ts:s.ts,name:nmf(s.from)||'+'+s.from,seen:(s.v||[]).includes(u),views:s.from==u?(s.v||[]).map(p=>({phone:p,name:nmf(p)})):undefined})),
  comms:Object.values(db.comms).filter(k=>k.members.includes(u)).map(k=>({id:k.id,name:k.name,desc:k.desc,admins:k.admins,ann:k.ann,members:k.members.map(p=>({phone:p,name:nmf(p)})),groups:k.groups.map(g=>({id:g,name:(db.chats[g]||{}).name,member:!!(db.chats[g]&&db.chats[g].members.includes(u))}))}))}},
'POST /api/name':async(b,u)=>{const n=String(b.name||'').trim().slice(0,40);if(!n)throw E(400,'Nom requis');db.users[u].name=n;save();return{ok:1}},
'POST /api/chat':async(b,u)=>{const ph=norm(b.phone);if(ph==u||!db.users[ph])throw E(404,"Ce numéro n'est pas inscrit sur Bulle");const id=[u,ph].sort().join('|');let c=db.chats[id];if(!c){c=db.chats[id]={id,g:false,members:[u,ph],msgs:[]};save();push(ph,'chat',pub(c,1,ph))}if(c.hid&&c.hid[u]){delete c.hid[u];save()}return pub(c,1,u)},
'POST /api/group':async(b,u)=>{const name=String(b.name||'').trim().slice(0,40);if(!name)throw E(400,'Nom requis');const m=[...new Set([u,...(b.phones||[]).map(norm).filter(p=>db.users[p])])];if(m.length<2)throw E(400,'Ajoutez au moins un membre inscrit');const id='g'+crypto.randomBytes(6).toString('hex');const c=db.chats[id]={id,g:true,name,members:m,admins:[u],lr:{},msgs:[]};save();m.forEach(p=>p!=u&&push(p,'chat',pub(c,1,p)));return pub(c,1,u)},
'POST /api/msg':async(b,u)=>addMsg(chatOf(u,b.chat),u,b.text,{r:b.r,file:b.file,dur:b.dur,sticker:b.sticker,once:!!b.once,tr:b.tr}),
'POST /api/read':async(b,u)=>{const c=chatOf(u,b.chat);c.lr=c.lr||{};c.lr[u]=Date.now();if(db.users[u].rcpt!==false){c.msgs.forEach(m=>{if(m.from!=u&&m.st<3)m.st=3});c.members.forEach(p=>p!=u&&push(p,'st',{chat:c.id,st:3}))}save();return{ok:1}},
'POST /api/del':async(b,u)=>{const c=chatOf(u,b.chat),m=c.msgs.find(x=>x.id==b.id);if(!m)throw E(404,'Message introuvable');
  if(b.all){if(m.from!=u)throw E(403,'Vous ne pouvez supprimer pour tous que vos propres messages');c.msgs.splice(c.msgs.indexOf(m),1);c.pins=(c.pins||[]).filter(i=>i!=m.id);if(m.file)dropFile(m.file.id);c.members.forEach(p=>p!=u&&push(p,'del',{chat:c.id,id:m.id}))}else{(m.h=m.h||[]).push(u)}save();return{ok:1}},
'POST /api/status':async(b,u)=>{const t=String(b.text||'').trim().slice(0,200);let fl=null;
  if(b.file){const f=db.files[b.file];if(!f||f.owner!=u||!['image','video'].includes(f.kind)||f.chats.length||f.st)throw E(400,'Fichier introuvable, renvoyez-le');fl={id:f.id,kind:f.kind,mime:f.mime,size:f.size,name:f.name};f.st=1}
  if(!t&&!fl)throw E(400,'Statut vide');purgeStatuses();db.statuses.push({id:crypto.randomUUID(),from:u,text:t,file:fl,ts:Date.now()});save();return{ok:1}},
'POST /api/call':async(b,u)=>{
  if(b.type=='offer'){const to=norm(b.to);if(to==u||!db.users[to])throw E(404,'Contact introuvable');if((db.users[to].blocked||[]).includes(u)||(db.users[u].blocked||[]).includes(to))throw E(403,'Appel impossible avec ce contact');const id=crypto.randomUUID(),r=db.calls[id]={id,from:u,to,video:!!b.video,ts:Date.now(),status:'ringing'};const on=push(to,'call',{type:'offer',callId:id,from:u,video:r.video,data:b.data});if(!on)setCall(r,'missed');else save();return{callId:id,offline:!on}}
  const r=db.calls[b.callId];if(!r||(r.from!=u&&r.to!=u))throw E(404,'Appel introuvable');const o=r.from==u?r.to:r.from;
  if(b.type=='answer'){r.start=Date.now();setCall(r,'answered');push(o,'call',{type:'answer',callId:r.id,data:b.data})}
  else if(b.type=='ice')push(o,'call',{type:'ice',callId:r.id,data:b.data});
  else if(b.type=='reject'||b.type=='end'){if(r.status=='ringing')setCall(r,r.from==u?'missed':'rejected');else if(r.start&&!r.dur){r.dur=Math.round((Date.now()-r.start)/1000);save()}push(o,'call',{type:'end',callId:r.id})}
  return{ok:1}},
'POST /api/fav':async(b,u)=>{chatOf(u,b.chat);const me=db.users[u];me.fav=(me.fav||[]).filter(x=>x!=b.chat);if(b.on)me.fav.push(b.chat);save();return{ok:1}},
'POST /api/profile':async(b,u)=>{const me=db.users[u];if(b.name!==undefined)me.name=String(b.name).trim().slice(0,40);if(b.about!==undefined)me.about=String(b.about).trim().slice(0,140);if(b.rcpt!==undefined)me.rcpt=!!b.rcpt;if(b.pres!==undefined){me.pres=!!b.pres;notifyPresence(u,isOnline(u))}
  if(b.photo!==undefined){const old=me.photo;if(b.photo){const f=db.files[b.photo];if(!f||f.owner!=u||f.kind!='avatar')throw E(400,'Photo introuvable, renvoyez-la');me.photo=f.id}else me.photo='';if(old&&old!=me.photo)rmFile(old)}
  save();if(b.photo!==undefined||b.name!==undefined)new Set(mine(u).flatMap(c=>c.members)).forEach(p=>p!=u&&push(p,'sync',{}));return{ok:1}},
'POST /api/block':async(b,u)=>{const p=norm(b.phone),me=db.users[u];if(p==u||!db.users[p])throw E(404,'Contact introuvable');me.blocked=(me.blocked||[]).filter(x=>x!=p);if(b.on)me.blocked.push(p);save();return{ok:1}},
'GET /api/search':async(b,u)=>{const q=String(b.q||'').trim().toLowerCase();if(q.length<2)return{msgs:[]};const out=[];for(const c of mine(u))if(!b.chat||b.chat==c.id)for(const m of c.msgs)if(!(m.h||[]).includes(u)&&!(m.exp&&m.exp<=Date.now())&&!m.sys&&m.text.toLowerCase().includes(q))out.push({chat:c.id,id:m.id,text:m.text,ts:m.ts,from:m.from});return{msgs:out.sort((a,b)=>b.ts-a.ts).slice(0,50)}},
'POST /api/edit':async(b,u)=>{const c=chatOf(u,b.chat),m=c.msgs.find(x=>x.id==b.id&&x.from==u);if(!m)throw E(404,'Message introuvable');if(Date.now()-m.ts>9e5)throw E(403,'Un message ne peut être modifié que pendant 15 minutes');const t=String(b.text||'').trim().slice(0,4000);if(!t)throw E(400,'Message vide');m.text=t;m.ed=1;save();c.members.forEach(p=>p!=u&&push(p,'edit',{chat:c.id,id:m.id,text:t}));return m},
'POST /api/react':async(b,u)=>{const c=chatOf(u,b.chat),m=c.msgs.find(x=>x.id==b.id);if(!m)throw E(404,'Message introuvable');m.rx=m.rx||{};const e=String(b.emoji||'').slice(0,8);if(!e||m.rx[u]==e)delete m.rx[u];else m.rx[u]=e;save();c.members.forEach(p=>p!=u&&push(p,'react',{chat:c.id,id:m.id,rx:m.rx}));return{rx:m.rx}},
'POST /api/forward':async(b,u)=>{const src=chatOf(u,b.from),m=src.msgs.find(x=>x.id==b.id);if(!m)throw E(404,'Message introuvable');if(m.once||m.sys)throw E(400,'Impossible de transférer ce message');if(m.file&&!db.files[m.file.id])throw E(410,'Ce fichier a été supprimé');return addMsg(chatOf(u,b.to),u,m.text,{fwd:1,fileObj:m.file||null,sticker:m.stk,gif:m.gif,tr:m.tr})},
'POST /api/group/update':async(b,u)=>{const c=chatOf(u,b.chat);if(!c.g)throw E(400,"Ce n'est pas un groupe");c.admins=c.admins||[c.members[0]];const old=[...c.members];
  if(b.leave){c.members=c.members.filter(p=>p!=u);c.admins=c.admins.filter(p=>p!=u);if(c.members.length&&!c.admins.length)c.admins=[c.members[0]];if(!c.members.length)wipeChat(c)}
  else{if(!c.admins.includes(u))throw E(403,'Réservé aux administrateurs');
    if(b.delete){if(c.ann)throw E(400,'Supprimez la communauté pour supprimer ce groupe');if(c.comm&&db.comms[c.comm])db.comms[c.comm].groups=db.comms[c.comm].groups.filter(x=>x!=c.id);wipeChat(c);save();old.forEach(p=>p!=u&&push(p,'sync',{}));return{ok:1}}
    if(c.ann)throw E(400,'Gérez ce groupe depuis la communauté');
    if(b.name){const n=String(b.name).trim().slice(0,40);if(n)c.name=n}
    if(b.desc!==undefined)c.desc=String(b.desc).trim().slice(0,200);
    if(b.photo!==undefined){const op=c.photo;if(b.photo){const f=db.files[b.photo];if(!f||f.owner!=u||f.kind!='avatar')throw E(400,'Photo introuvable, renvoyez-la');c.photo=f.id}else c.photo='';if(op&&op!=c.photo)rmFile(op)}
    (b.add||[]).map(norm).filter(p=>db.users[p]&&!c.members.includes(p)).forEach(p=>c.members.push(p));
    if(b.remove){const p=norm(b.remove);if(p==u)throw E(400,'Utilisez « Quitter le groupe »');c.members=c.members.filter(x=>x!=p);c.admins=c.admins.filter(x=>x!=p)}
    if(b.admin){const p=norm(b.admin);if(c.members.includes(p)&&!c.admins.includes(p))c.admins.push(p)}
    if(b.unadmin){const p=norm(b.unadmin);if(c.admins.includes(p)){if(c.admins.length<2)throw E(400,'Un groupe doit garder au moins un administrateur');c.admins=c.admins.filter(x=>x!=p)}}}
  save();new Set([...old,...c.members]).forEach(p=>p!=u&&push(p,'sync',{}));return{ok:1}},
'POST /api/comm':async(b,u)=>{const name=String(b.name||'').trim().slice(0,40);if(!name)throw E(400,'Nom requis');const id='k'+crypto.randomBytes(6).toString('hex'),an='g'+crypto.randomBytes(6).toString('hex');db.chats[an]={id:an,g:true,name:name+' · Annonces',members:[u],admins:[u],ann:1,comm:id,lr:{},msgs:[]};db.comms[id]={id,name,desc:String(b.desc||'').slice(0,200),admins:[u],members:[u],groups:[],ann:an};save();return{id}},
'POST /api/comm/add':async(b,u)=>{const k=commOf(u,b.comm,1),ph=(b.phones||[]).map(norm).filter(p=>db.users[p]&&!k.members.includes(p));ph.forEach(p=>{k.members.push(p);db.chats[k.ann].members.push(p)});save();ph.forEach(p=>push(p,'sync',{}));return{added:ph.length}},
'POST /api/comm/link':async(b,u)=>{const k=commOf(u,b.comm,1),c=chatOf(u,b.chat);if(!c.g||c.ann||c.comm)throw E(400,'Ce groupe ne peut pas être lié');if(!(c.admins||[]).includes(u))throw E(403,'Vous devez administrer ce groupe');c.comm=k.id;k.groups.push(c.id);save();k.members.forEach(p=>p!=u&&push(p,'sync',{}));return{ok:1}},
'POST /api/comm/join':async(b,u)=>{const k=commOf(u,b.comm),c=db.chats[b.chat];if(!c||!k.groups.includes(c.id))throw E(404,'Groupe introuvable');if(!c.members.includes(u))c.members.push(u);save();c.members.forEach(p=>p!=u&&push(p,'sync',{}));return{ok:1}},
'POST /api/comm/leave':async(b,u)=>{const k=commOf(u,b.comm);k.members=k.members.filter(p=>p!=u);k.admins=k.admins.filter(p=>p!=u);[k.ann,...k.groups].forEach(id=>{const c=db.chats[id];if(c){c.members=c.members.filter(p=>p!=u);c.admins=(c.admins||[]).filter(p=>p!=u)}});
  if(!k.members.length){delete db.chats[k.ann];delete db.comms[k.id]}else if(!k.admins.length){k.admins=[k.members[0]];db.chats[k.ann].admins=[k.members[0]]}
  save();k.members.forEach(p=>push(p,'sync',{}));return{ok:1}},
'POST /api/comm/update':async(b,u)=>{const k=commOf(u,b.comm,1),an=db.chats[k.ann],aff=[...k.members];
  if(b.delete){k.groups.forEach(g=>{const c=db.chats[g];if(c)c.comm=''});if(an)wipeChat(an);delete db.comms[k.id];save();aff.forEach(p=>p!=u&&push(p,'sync',{}));return{ok:1}}
  if(b.name){const n=String(b.name).trim().slice(0,40);if(n){k.name=n;if(an)an.name=n+' · Annonces'}}
  if(b.desc!==undefined)k.desc=String(b.desc).trim().slice(0,200);
  if(b.remove){const p=norm(b.remove);if(p==u)throw E(400,'Utilisez « Quitter la communauté »');k.members=k.members.filter(x=>x!=p);k.admins=k.admins.filter(x=>x!=p);[k.ann,...k.groups].forEach(id=>{const c=db.chats[id];if(c){c.members=c.members.filter(x=>x!=p);c.admins=(c.admins||[]).filter(x=>x!=p)}})}
  if(b.admin){const p=norm(b.admin);if(k.members.includes(p)&&!k.admins.includes(p)){k.admins.push(p);if(an&&!an.admins.includes(p))an.admins.push(p)}}
  if(b.unadmin){const p=norm(b.unadmin);if(k.admins.includes(p)){if(k.admins.length<2)throw E(400,'Une communauté doit garder au moins un administrateur');k.admins=k.admins.filter(x=>x!=p);if(an)an.admins=an.admins.filter(x=>x!=p)}}
  if(b.unlink){const c=db.chats[b.unlink];if(!c||!k.groups.includes(c.id))throw E(404,'Groupe introuvable');k.groups=k.groups.filter(x=>x!=c.id);c.comm=''}
  save();aff.forEach(p=>p!=u&&push(p,'sync',{}));return{ok:1}},
'POST /api/logout':async(b,u,req)=>{revoke(req.tok);return{ok:1}},
'POST /api/phone/change':async(b,u)=>{const me=db.users[u];if(!me.email)throw E(400,"Ajoutez d'abord une adresse e-mail à votre compte : un code de confirmation y est envoyé");
  const raw=String(b.phone||'').trim(),n=norm(raw);if(!raw.startsWith('+')||n.length<8||n.length>15)throw E(400,"Numéro invalide : saisissez-le avec l'indicatif du pays, ex. +221770000000");
  if(n==u)throw E(400,"C'est déjà votre numéro");if(db.users[n])throw E(409,'Ce numéro est déjà associé à un compte');
  checkCode(me.email,b.code);movePhone(u,n);return{ok:1,phone:n}},
'POST /api/account/delete':async(b,u)=>{const me=db.users[u];if(!me.email)throw E(400,"Ajoutez d'abord une adresse e-mail à votre compte : un code de confirmation y est envoyé");checkCode(me.email,b.code);deleteAccount(u);return{ok:1}},
'GET /api/presence':async(b,u)=>({online:onlineFor(u,contactsOf(u))}),
'POST /api/typing':async(b,u)=>{const c=chatOf(u,b.chat);if(!rate('ty:'+u,200,6e4))return{ok:1};c.members.forEach(p=>{if(p!=u&&canSeePres(u,p))push(p,'typing',{chat:c.id,from:u})});return{ok:1}},
'POST /api/chat/delete':async(b,u)=>{const c=chatOf(u,b.chat);c.hid=c.hid||{};c.hid[u]=true;c.msgs.forEach(m=>{if(!(m.h||[]).includes(u))(m.h=m.h||[]).push(u)});const me=db.users[u];if(me.fav)me.fav=me.fav.filter(i=>i!=c.id);if(c.lr)c.lr[u]=Date.now();
  if(!c.g&&c.members.every(p=>c.hid[p]))wipeChat(c); // les deux ont supprimé : on libère aussi les fichiers
  save();return{ok:1}},
'POST /api/status/view':async(b,u)=>{const s=db.statuses.find(x=>x.id==b.id),bl=x=>((db.users[x]||{}).blocked||[]);if(!s||s.ts<=Date.now()-864e5)throw E(404,'Statut introuvable');if(s.from!=u){if(!isContact(s.from,u)||bl(s.from).includes(u)||bl(u).includes(s.from))throw E(404,'Statut introuvable');s.v=s.v||[];if(!s.v.includes(u)){s.v.push(u);save();push(s.from,'sync',{})}}return{ok:1}},
'POST /api/status/del':async(b,u)=>{const i=db.statuses.findIndex(x=>x.id==b.id&&x.from==u);if(i<0)throw E(404,'Statut introuvable');const st=db.statuses.splice(i,1)[0];if(st.file)rmFile(st.file.id);save();return{ok:1}},
};
let EXT;try{EXT=require('./ext/messaging')({db,E,push,save,crypto,chatOf,rate,store,sniff,dropFile,addMsg,ENV:process.env,PROD,QUOTA});Object.assign(R,EXT.routes)}catch(e){console.error('[messagerie] extensions désactivées :',e.message);EXT={decorate(){},purge(){},onceOK:()=>false,gifPreview(){throw E(503,'Indisponible')},expired:()=>false}}
const T={'.html':'text/html;charset=utf-8','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.txt':'text/plain;charset=utf-8','.xml':'application/xml;charset=utf-8','.png':'image/png'};
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://x'),key=req.method+' '+url.pathname;
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Permissions-Policy','camera=(self), microphone=(self), geolocation=()');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  if(String(req.headers['x-forwarded-proto']||'').split(',')[0]=='https')res.setHeader('Strict-Transport-Security','max-age=15552000');
  if(url.pathname.startsWith('/api/'))res.setHeader('Cache-Control','no-store');
  if(url.pathname.startsWith('/api/')){
    try{
      let tok=(req.headers.authorization||'').slice(7);
      if(!tok&&(url.pathname.startsWith('/api/file/')||url.pathname=='/api/events'||url.pathname=='/api/gif/preview'))tok=mtIndex.get(url.searchParams.get('mt')||'')||'';
      const u=authUser(tok);req.tok=tok;
      if(url.pathname.startsWith('/api/file/'))return await serveFile(req,res,url,u);
      if(url.pathname=='/api/gif/preview')return await EXT.gifPreview(req,res,url,u);
      if(key=='POST /api/upload'){if(!u||!db.users[u])throw E(401,'auth');const out=await upload(req,url,u);res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(out))}
      if(key=='GET /api/events'){
        if(!u||!db.users[u])throw E(401,'auth');
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache',Connection:'keep-alive','X-Accel-Buffering':'no'});res.write('retry: 3000\n\n');
        const mySet=(clients[u]=clients[u]||new Set());res._ph=u;mySet.add(res);if(mySet.size==1)notifyPresence(u,true);
        mine(u).forEach(c=>c.msgs.forEach(m=>{if(m.from!=u&&m.st==1){m.st=2;push(m.from,'st',{chat:c.id,id:m.id,st:2})}}));save();
        const hb=setInterval(()=>res.write(': hb\n\n'),25000);req.on('close',()=>{clearInterval(hb);mySet.delete(res);if(!mySet.size)notifyPresence(res._ph||u,false)});return}
      const h=R[key];if(!h)throw E(404,'Introuvable');
      const open=key=='POST /api/otp'||key=='POST /api/verify'||key=='POST /api/phone'||key=='GET /api/config';
      if(!open&&(!u||!db.users[u]))throw E(401,'auth');
      let b=Object.fromEntries(url.searchParams);
      if(req.method=='POST'){let s='';for await(const c of req)if((s+=c).length>1e6)throw E(413,'Trop gros');b=s?JSON.parse(s):{}}
      const out=await h(b,u,req);res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(out));
    }catch(e){res.writeHead(e.s||500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.s?e.message:'Erreur serveur'}));if(!e.s)console.error(e)}
    return}
  const f=path.join(PUB,url.pathname=='/'?'index.html':decodeURIComponent(url.pathname));
  if(!f.startsWith(PUB)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){res.writeHead(404);return res.end('Not found')}
  res.writeHead(200,{'Content-Type':T[path.extname(f)]||'application/octet-stream','Cache-Control':'no-cache'});fs.createReadStream(f).pipe(res);
});
async function boot(){
  if(USE_SB){console.log(`[Supabase] chargement de l'état depuis ${new URL(SB_URL).host} (public.bulle_state, id='main')…`);await loadState()}
  else{try{Object.assign(db,JSON.parse(fs.readFileSync(DB)))}catch(e){if(e.code!='ENOENT')throw new Error('Lecture de '+DB+' impossible ('+e.message+') : refus de démarrer avec une base vide.')}}
  loaded=true;afterLoad();
  console.log(`[état] ${Object.keys(db.users).length} comptes, ${Object.keys(db.chats).length} discussions, ${Object.keys(db.files).length} fichiers`);
  retryTrash().catch(()=>{});
  server.listen(PORT,()=>console.log('Bulle sur le port '+PORT+(USE_SB?' — base et fichiers : Supabase':' — MODE DÉVELOPPEMENT LOCAL (fichiers sur disque)')+(SHOW_CODE&&!MAIL_READY?' (MODE TEST : codes affichés à l\'écran)':'')))}
boot().catch(e=>{console.error("\n[BULLE] DÉMARRAGE IMPOSSIBLE : "+redact(e.message)+"\nLe serveur ne démarre pas, pour ne pas écraser vos données avec une base vide.\n");process.exit(1)});
