// Bulle — serveur de messagerie (Node 18+, aucune dépendance)
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=process.env.PORT||3000,DB=process.env.DATA_FILE||path.join(__dirname,'data.json'),PUB=path.join(__dirname,'public');

let db={users:{},tokens:{},chats:{},calls:{},statuses:[],otps:{}};
try{Object.assign(db,JSON.parse(fs.readFileSync(DB)))}catch{}
let tm;const save=()=>{clearTimeout(tm);tm=setTimeout(()=>fs.writeFile(DB,JSON.stringify(db),()=>{}),300)};
const clients={};
const push=(p,ev,d)=>{const s=clients[p];if(!s||!s.size)return false;s.forEach(r=>r.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`));return true};
const norm=p=>String(p||'').replace(/\D/g,'');
const E=(s,m)=>Object.assign(new Error(m),{s});
const pub=(c,full)=>({id:c.id,g:c.g,name:c.name,members:c.members.map(p=>({phone:p,name:(db.users[p]||{}).name||''})),msgs:full?c.msgs.slice(-200):[]});
const mine=u=>Object.values(db.chats).filter(c=>c.members.includes(u));
const chatOf=(u,id)=>{const c=db.chats[id];if(!c||!c.members.includes(u))throw E(404,'Discussion introuvable');return c};
async function infobip(endpoint,body){
  const base=(process.env.INFOBIP_BASE_URL||'https://pdzzl3.api.infobip.com').replace(/\/$/,'');
  if(!process.env.INFOBIP_API_KEY||!process.env.INFOBIP_APPLICATION_ID||!process.env.INFOBIP_MESSAGE_ID)throw E(503,'Service SMS non configuré');
  const r=await fetch(base+endpoint,{method:'POST',headers:{Authorization:'App '+process.env.INFOBIP_API_KEY,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body)});
  const raw=await r.text();let data={};try{data=JSON.parse(raw)}catch{}
  if(!r.ok){console.error('Infobip HTTP',r.status);throw E(502,'Envoi ou vérification SMS indisponible')}
  return data;
}
const setCall=(r,s)=>{r.status=s;push(r.from,'calllog',r);push(r.to,'calllog',r);save()};
const R={
'POST /api/otp':async b=>{const ph=norm(b.phone);if(ph.length<8||ph.length>15)throw E(400,'Numéro invalide');const o=db.otps[ph];if(o&&Date.now()-o.ts<30000)throw E(429,'Patientez 30 secondes');const data=await infobip('/2fa/2/pin?ncNeeded=false',{applicationId:process.env.INFOBIP_APPLICATION_ID,messageId:process.env.INFOBIP_MESSAGE_ID,to:ph});if(!data.pinId)throw E(502,'Infobip n’a pas confirmé l’envoi du code');db.otps[ph]={pinId:data.pinId,ts:Date.now(),exp:Date.now()+6e5};save();return{ok:1}},
'POST /api/verify':async b=>{const ph=norm(b.phone),o=db.otps[ph],code=String(b.code||'').trim();if(!o||!o.pinId||o.exp<Date.now())throw E(400,'Code expiré, redemandez-en un');if(!/^\\d{6}$/.test(code))throw E(400,'Entrez le code à 6 chiffres');const data=await infobip('/2fa/2/pin/'+encodeURIComponent(o.pinId)+'/verify',{pin:code});if(data.verified!==true)throw E(400,'Code incorrect ou expiré');delete db.otps[ph];db.users[ph]=db.users[ph]||{name:''};const t=crypto.randomBytes(24).toString('hex');db.tokens[t]=ph;save();return{token:t}},
'GET /api/config':async()=>({ice:[{urls:'stun:stun.l.google.com:19302'}].concat(process.env.TURN_URL?[{urls:process.env.TURN_URL,username:process.env.TURN_USER,credential:process.env.TURN_PASS}]:[])}),
'GET /api/state':async(b,u)=>{const cs=mine(u),con=new Set(cs.flatMap(c=>c.members));con.add(u);const day=Date.now()-864e5;return{me:{phone:u,name:db.users[u].name},chats:cs.map(c=>pub(c,1)),calls:Object.values(db.calls).filter(c=>c.from==u||c.to==u).slice(-100),statuses:db.statuses.filter(s=>s.ts>day&&con.has(s.from)).map(s=>({...s,name:db.users[s.from].name||'+'+s.from}))}},
'POST /api/name':async(b,u)=>{const n=String(b.name||'').trim().slice(0,40);if(!n)throw E(400,'Nom requis');db.users[u].name=n;save();return{ok:1}},
'POST /api/chat':async(b,u)=>{const ph=norm(b.phone);if(ph==u||!db.users[ph])throw E(404,"Ce numéro n'est pas inscrit sur Bulle");const id=[u,ph].sort().join('|');let c=db.chats[id];if(!c){c=db.chats[id]={id,g:false,members:[u,ph],msgs:[]};save();push(ph,'chat',pub(c,1))}return pub(c,1)},
'POST /api/group':async(b,u)=>{const name=String(b.name||'').trim().slice(0,40);if(!name)throw E(400,'Nom requis');const m=[...new Set([u,...(b.phones||[]).map(norm).filter(p=>db.users[p])])];if(m.length<2)throw E(400,'Ajoutez au moins un membre inscrit');const id='g'+crypto.randomBytes(6).toString('hex');const c=db.chats[id]={id,g:true,name,members:m,msgs:[]};save();m.forEach(p=>p!=u&&push(p,'chat',pub(c,1)));return pub(c,1)},
'POST /api/msg':async(b,u)=>{const c=chatOf(u,b.chat),t=String(b.text||'').trim().slice(0,4000);if(!t)throw E(400,'Message vide');const m={id:crypto.randomUUID(),from:u,text:t,ts:Date.now(),st:1};if(b.r)m.r=String(b.r).slice(0,200);let d=false;c.members.forEach(p=>{if(p!=u&&push(p,'msg',{chat:c.id,msg:m}))d=true});if(d)m.st=2;c.msgs.push(m);if(c.msgs.length>2000)c.msgs.shift();save();return m},
'POST /api/read':async(b,u)=>{const c=chatOf(u,b.chat);c.msgs.forEach(m=>{if(m.from!=u&&m.st<3)m.st=3});save();c.members.forEach(p=>p!=u&&push(p,'st',{chat:c.id,st:3}));return{ok:1}},
'POST /api/del':async(b,u)=>{const c=chatOf(u,b.chat),i=c.msgs.findIndex(m=>m.id==b.id&&m.from==u);if(i<0)throw E(404,'Message introuvable');c.msgs.splice(i,1);save();c.members.forEach(p=>p!=u&&push(p,'del',{chat:c.id,id:b.id}));return{ok:1}},
'POST /api/status':async(b,u)=>{const t=String(b.text||'').trim().slice(0,200);if(!t)throw E(400,'Statut vide');db.statuses=db.statuses.filter(s=>s.ts>Date.now()-864e5);db.statuses.push({id:crypto.randomUUID(),from:u,text:t,ts:Date.now()});save();return{ok:1}},
'POST /api/call':async(b,u)=>{
  if(b.type=='offer'){const to=norm(b.to);if(to==u||!db.users[to])throw E(404,'Contact introuvable');const id=crypto.randomUUID(),r=db.calls[id]={id,from:u,to,video:!!b.video,ts:Date.now(),status:'ringing'};const on=push(to,'call',{type:'offer',callId:id,from:u,video:r.video,data:b.data});if(!on)setCall(r,'missed');else save();return{callId:id,offline:!on}}
  const r=db.calls[b.callId];if(!r||(r.from!=u&&r.to!=u))throw E(404,'Appel introuvable');const o=r.from==u?r.to:r.from;
  if(b.type=='answer'){r.start=Date.now();setCall(r,'answered');push(o,'call',{type:'answer',callId:r.id,data:b.data})}
  else if(b.type=='ice')push(o,'call',{type:'ice',callId:r.id,data:b.data});
  else if(b.type=='reject'||b.type=='end'){if(r.status=='ringing')setCall(r,r.from==u?'missed':'rejected');else if(r.start&&!r.dur){r.dur=Math.round((Date.now()-r.start)/1000);save()}push(o,'call',{type:'end',callId:r.id})}
  return{ok:1}}
};
const T={'.html':'text/html;charset=utf-8','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://x'),key=req.method+' '+url.pathname;
  if(url.pathname.startsWith('/api/')){
    try{
      const tok=(req.headers.authorization||'').slice(7)||url.searchParams.get('token'),u=db.tokens[tok];
      if(key=='GET /api/events'){
        if(!u||!db.users[u])throw E(401,'auth');
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache',Connection:'keep-alive','X-Accel-Buffering':'no'});res.write('retry: 3000\n\n');
        (clients[u]=clients[u]||new Set()).add(res);
        mine(u).forEach(c=>c.msgs.forEach(m=>{if(m.from!=u&&m.st==1){m.st=2;push(m.from,'st',{chat:c.id,id:m.id,st:2})}}));save();
        const hb=setInterval(()=>res.write(': hb\n\n'),25000);req.on('close',()=>{clearInterval(hb);clients[u].delete(res)});return}
      const h=R[key];if(!h)throw E(404,'Introuvable');
      const open=key=='POST /api/otp'||key=='POST /api/verify'||key=='GET /api/config';
      if(!open&&(!u||!db.users[u]))throw E(401,'auth');
      let b=Object.fromEntries(url.searchParams);
      if(req.method=='POST'){let s='';for await(const c of req)if((s+=c).length>1e6)throw E(413,'Trop gros');b=s?JSON.parse(s):{}}
      const out=await h(b,u);res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(out));
    }catch(e){res.writeHead(e.s||500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.s?e.message:'Erreur serveur'}));if(!e.s)console.error(e)}
    return}
  const f=path.join(PUB,url.pathname=='/'?'index.html':decodeURIComponent(url.pathname));
  if(!f.startsWith(PUB)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){res.writeHead(404);return res.end('Not found')}
  res.writeHead(200,{'Content-Type':T[path.extname(f)]||'application/octet-stream','Cache-Control':'no-cache'});fs.createReadStream(f).pipe(res);
}).listen(PORT,()=>console.log('Bulle sur le port '+PORT));
