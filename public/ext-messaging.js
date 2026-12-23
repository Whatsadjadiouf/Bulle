/* Extensions de messagerie de Bulle : épingles, messages temporaires, vue unique, autocollants, GIF,
   transcription des vocaux, traduction, vitesse de lecture. Chargé après le script principal ; s'il manque, Bulle fonctionne comme avant. */
(()=>{const st=document.createElement('style');st.textContent=`
.b.sysmsg{align-self:center;background:var(--pl);color:var(--t2);font-size:12px;box-shadow:none;max-width:92%;text-align:center}
.b:has(.stk){background:transparent!important;box-shadow:none;padding:2px}.stk{display:block;width:140px;height:140px}
.once{display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:10px;background:var(--bg2);min-width:190px;flex-wrap:wrap}
.pinbar{display:flex;gap:8px;align-items:center;padding:8px 12px;background:var(--pl);border-bottom:1px solid var(--line);font-size:13px;cursor:pointer}.pinbar span{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.spd{border:1px solid var(--p);color:var(--p);border-radius:20px;padding:4px 12px;font-size:13px;margin-left:6px;min-height:40px;min-width:52px}
.trx{margin-top:4px;padding:4px 8px;border-left:3px solid var(--p);color:var(--t2);font-size:13px;word-break:break-word}.trs{margin-top:2px;font-size:13px;color:var(--t2);font-style:italic;word-break:break-word}
#emt{display:none;background:var(--bg)}#emt button{flex:1;padding:10px 4px;font-size:14px;min-height:44px}#emt button.on{border-bottom:3px solid var(--p);font-weight:600}
.stkg{display:none;flex-wrap:wrap;gap:6px;padding:8px;background:var(--bg);max-height:230px;overflow:auto}.stkg button{width:72px;height:72px;padding:2px}.stkg img{width:100%;height:100%}
.gifp{display:none;background:var(--bg);padding:8px;max-height:260px;overflow:auto}.gifp input{width:100%;padding:10px 14px;border-radius:20px;border:1px solid var(--line);background:var(--bg2);outline:0;min-width:0}
.gres{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.gres button{width:calc(33.3% - 4px);height:84px;padding:0;overflow:hidden;border-radius:8px}.gres img{width:100%;height:100%;object-fit:cover}`;document.head.appendChild(st);
document.body.insertAdjacentHTML('beforeend','<input type="file" id="fo" accept="image/*,video/*" hidden onchange="pickOnce(this)">')})();
const isExp=m=>!!(m.exp&&m.exp<=Date.now());let SPD=+L.spd||1;const TRX={};let pinIdx=0,emTab='emo',STK=null,gifT=null;
const spdLbl=()=>SPD==1?'1×':SPD==1.5?'1,5×':'2×';
/* aperçus et compteurs */
unread=c=>c.msgs.filter(m=>m.from!=me()&&!m.sys&&!isExp(m)&&m.ts>(c.lr||0)).length;
{const _prev=prev;prev=m=>m.sys?(m.from==me()?'Vous':pn(m.from))+' '+m.text:m.stk?'🏷 Autocollant':m.once?(m.file&&m.file.kind=='video'?'👁 Vidéo à vue unique':'👁 Photo à vue unique'):m.gif?'🎞 GIF':(m.file&&m.file.kind=='voice'&&m.tr)?'🎤 '+m.tr.slice(0,40):_prev(m)}
function cleanExp(){Object.values(S.chats).forEach(c=>{c.msgs=c.msgs.filter(m=>!isExp(m))})}
{const _draw=draw;draw=function(...a){if(S.chats)cleanExp();return _draw.apply(this,a)}}
/* contenu des bulles */
{const _fh=fileHtml;fileHtml=function(x,i){const mm=`<span class="mm" onclick="event.stopPropagation();msgMenu(${i})">⋯</span>`;
 if(x.stk)return mm+`<img class="stk" src="stickers/${esc(x.stk)}.svg" alt="Autocollant">`;
 if(x.once){const f=x.file||{},k=f.kind=='video'?'Vidéo':'Photo',seen=x.gone||f.gone||(x.op||[]).includes(me());
  if(x.from==me())return mm+`<div class="once">👁 ${k} à vue unique · ${x.gone?'consultée':(x.op||[]).length?'ouverte':'non ouverte'}</div>`;
  if(seen)return mm+`<div class="once">👁 ${k} à vue unique · consultée</div>`;
  return mm+`<div class="once"><span>👁 ${k} à vue unique</span><button class="btn" style="width:auto;padding:10px 20px" onclick="event.stopPropagation();openOnce('${x.id}')">Ouvrir</button></div>`}
 const h=_fh(x,i);
 if(x.file&&x.file.kind=='voice')return h+`<button class="spd" onclick="event.stopPropagation();cycleSpd()" aria-label="Vitesse de lecture">${spdLbl()}</button>`+(x.tr?`<div class="trs">${esc(x.tr)}</div>`:'');
 return h}}
{const _render=render;render=function(){if(cur)cur.msgs=cur.msgs.filter(m=>!isExp(m));_render();post()}}
function post(){if(!cur)return;
 cur.msgs.forEach(m=>{const b=document.getElementById('m'+m.id);if(!b)return;
  if(m.sys){b.className='b sysmsg';b.removeAttribute('onclick');b.innerHTML=esc((m.from==me()?'Vous':pn(m.from))+' '+m.text);return}
  const sm=b.querySelector('small');if(sm&&m.exp)sm.insertAdjacentHTML('afterbegin','⏳ ');
  if(TRX[m.id])b.insertAdjacentHTML('beforeend',`<div class="trx">🌐 ${esc(TRX[m.id])}</div>`)});
 document.querySelectorAll('#msgs audio').forEach(a=>{a.playbackRate=SPD;a.onplay=()=>{a.playbackRate=SPD}});pinbar()}
function cycleSpd(){SPD=SPD==1?1.5:SPD==1.5?2:1;L.spd=SPD;document.querySelectorAll('audio').forEach(a=>a.playbackRate=SPD);document.querySelectorAll('.spd').forEach(b=>b.textContent=spdLbl())}
/* épingles */
function pinbar(){let pb=document.getElementById('pinbar');const pins=((cur&&cur.pins)||[]).filter(id=>cur.msgs.some(m=>m.id==id));
 if(!pins.length){pb&&pb.remove();return}
 if(!pb){pb=document.createElement('div');pb.id='pinbar';pb.className='pinbar';$('msgs').parentNode.insertBefore(pb,$('msgs'))}
 if(pinIdx>=pins.length)pinIdx=0;const m=cur.msgs.find(x=>x.id==pins[pinIdx]);
 pb.innerHTML=`<b>📌${pins.length>1?' '+(pinIdx+1)+'/'+pins.length:''}</b><span>${esc(prev(m))}</span>`;pb.onclick=()=>{const id=pins[pinIdx];pinIdx=(pinIdx+1)%pins.length;gotoMsg(id)}}
async function pinMsg(i,on){cs();const m=cur.msgs[i];try{const r=await api('pin',{chat:cur.id,id:m.id,on});cur.pins=r.pins;render();toast(on?'Message épinglé':'Message désépinglé')}catch(e){er(e)}}
/* menu d'un message */
{const _mm=msgMenu;msgMenu=function(i){_mm(i);const m=cur.msgs[i];if(!m)return;const sh=$('shc'),pinned=(cur.pins||[]).includes(m.id);let x='';
 x+=`<button onclick="pinMsg(${i},${!pinned})">📌 ${pinned?'Désépingler':'Épingler'}</button>`;
 if(!m.once&&(m.text||m.tr))x+=`<button onclick="trMsg(${i})">🌐 ${TRX[m.id]?'Masquer la traduction':'Traduire'}</button>`;
 const last=sh.lastElementChild;if(last)last.insertAdjacentHTML('beforebegin',x);
 if(m.once)[...sh.querySelectorAll('button')].forEach(b=>{if(/Transférer|Copier|Modifier|Répondre/.test(b.textContent))b.remove()})}}
/* traduction */
const LG=[['fr','Français'],['en','English'],['es','Español'],['pt','Português'],['ar','العربية'],['de','Deutsch'],['it','Italiano'],['tr','Türkçe'],['zh-CN','中文']];
function trMsg(i){cs();const m=cur.msgs[i];ci=i;if(TRX[m.id]){delete TRX[m.id];return render()}
 $('shc').innerHTML=`<h3 style="padding:14px 18px">Traduire en…</h3>`+LG.map(([c,n])=>`<button onclick="doTr('${c}')">${n}${L.trto==c?' ✔':''}</button>`).join('')+`<button onclick="cs()">Fermer</button>`;$('sh').style.display='flex'}
async function doTr(to){cs();L.trto=to;const m=cur.msgs[ci];toast('Traduction…');try{const r=await api('translate',{text:m.text||m.tr,to});TRX[m.id]=r.text;render()}catch(e){er(e)}}
/* vue unique */
{const _att=attach;attach=function(){_att();const l=$('shc').lastElementChild;if(l)l.insertAdjacentHTML('beforebegin',`<button onclick="cs();$('fo').click()">👁 Photo ou vidéo à vue unique</button>`)}}
async function pickOnce(inp){const f=inp.files[0];inp.value='';if(!f||!cur)return;const kind=(f.type.startsWith('image/')&&f.type!='image/svg+xml')?'image':f.type.startsWith('video/')?'video':null;if(!kind)return alert('Choisissez une photo ou une vidéo.');
 let file=f,name=f.name;if(kind=='image'){file=await prepImg(f);if(file!==f)name=(f.name||'photo').replace(/\.\w+$/,'')+'.jpg'}sendFile(file,kind,name,{once:1})}
async function openOnce(id){try{const r=await api('once/open',{chat:cur.id,id});const m=cur.msgs.find(x=>x.id==id);if(m)m.op=(m.op||[]).concat(me());const url=r.url+'&mt='+encodeURIComponent(S.mt);
 $('svc').innerHTML=`<div style="text-align:center"><p class="hint" style="color:#cfe0ff;margin:0 auto 10px">👁 Vue unique : ce média disparaîtra à la fermeture</p>${r.kind=='video'?`<video id="onv" src="${url}" controls playsinline autoplay style="max-width:100%;max-height:65vh;border-radius:8px"></video>`:`<img id="oni" src="${url}" alt="Vue unique" style="max-width:100%;max-height:65vh;border-radius:8px">`}<button class="btn" style="background:#fff3;margin-top:14px" onclick="closeOnce('${id}')">Fermer</button></div>`;$('sv').style.display='flex';render()}catch(e){er(e)}}
async function closeOnce(id){$('sv').style.display='none';$('svc').innerHTML='';try{await api('once/close',{chat:cur.id,id})}catch(e){}try{await load();refresh()}catch(e){}}
/* émojis, autocollants, GIF */
function ensurePanels(){if($('emt'))return;const e=$('emo');
 e.insertAdjacentHTML('beforebegin',`<div id="emt"><button id="t-emo" onclick="setTab('emo')">😊 Émojis</button><button id="t-stk" onclick="setTab('stk')">Autocollants</button><button id="t-gif" onclick="setTab('gif')">GIF</button></div>`);
 e.insertAdjacentHTML('afterend',`<div id="stk" class="stkg"></div><div id="gifp" class="gifp"><input id="gq" placeholder="Rechercher un GIF" oninput="gifQ()"><div id="gres" class="gres"></div><div class="hint" style="text-align:center;max-width:none;padding-top:6px">GIF via GIPHY</div></div>`)}
function closePanels(){['emt','emo','stk','gifp'].forEach(k=>{const e=$(k);if(e)e.style.display='none'})}
emo=function(){ensurePanels();const e=$('emo');if(!e.innerHTML)e.innerHTML=['😀','😂','😍','👍','🙏','🔥','🎉','❤️','😢','😎','🤝','✅'].map(x=>`<button onclick="$('inp').value+='${x}'">${x}</button>`).join('');
 if($('emt').style.display=='flex'){closePanels();return}$('emt').style.display='flex';setTab(emTab)};
function setTab(t){emTab=t;$('emo').style.display=t=='emo'?'flex':'none';$('stk').style.display=t=='stk'?'flex':'none';$('gifp').style.display=t=='gif'?'block':'none';['emo','stk','gif'].forEach(k=>$('t-'+k).classList.toggle('on',k==t));if(t=='stk')loadStk();if(t=='gif')gifQ(true)}
async function loadStk(){const g=$('stk');if(!STK){try{STK=(await api('stickers')).stickers}catch(e){g.innerHTML='<p class="hint" style="padding:10px">Autocollants indisponibles.</p>';return}}
 g.innerHTML=STK.map(s=>`<button onclick="sendSticker('${s.id}')" aria-label="${esc(s.label)}"><img src="stickers/${s.id}.svg" alt="${esc(s.label)}"></button>`).join('')}
async function sendSticker(id){try{const m=await api('msg',{chat:cur.id,sticker:id});cur.msgs.push(m);cur.lr=m.ts;closePanels();render();draw()}catch(e){er(e)}}
function gifQ(first){clearTimeout(gifT);gifT=setTimeout(async()=>{const r=$('gres'),q=$('gq').value.trim();r.innerHTML='<p class="hint" style="padding:8px">Recherche…</p>';
 try{const j=await api('gif/search?q='+encodeURIComponent(q));r.innerHTML=j.gifs.length?j.gifs.map(g=>`<button onclick="sendGif('${g.id}')" aria-label="${esc(g.title)}"><img src="/api/gif/preview?id=${g.id}&mt=${encodeURIComponent(S.mt)}" alt="${esc(g.title)}" loading="lazy"></button>`).join(''):'<p class="hint" style="padding:8px">Aucun GIF trouvé.</p>'}catch(e){r.innerHTML=`<p class="hint" style="padding:8px;max-width:none">${esc(e.message)}</p>`}},first?0:400)}
async function sendGif(id){try{const m=await api('gif/send',{chat:cur.id,id});cur.msgs.push(m);cur.lr=m.ts;closePanels();render();draw()}catch(e){er(e)}}
/* messages temporaires : réglage dans les infos de la conversation */
{const _info=info;info=function(re){_info(re);if(!cur||cur.ann)return;const adm=!cur.g||isAdm(cur),lab=cur.eph?({864e5:'24 heures',6048e5:'7 jours',7776e6:'90 jours'}[cur.eph]):'Désactivés';
 const row=`<div class="row" ${adm?'onclick="ephSheet()"':''}><div class="mid"><div class="nm">⏳ Messages temporaires</div><div class="sub">${lab}${adm?'':' · réservé aux administrateurs'}</div></div></div>`;
 const a=[...$('infoc').querySelectorAll('.row')].find(r=>/Rechercher dans la discussion/.test(r.textContent));a?a.insertAdjacentHTML('afterend',row):$('infoc').insertAdjacentHTML('beforeend',row)}}
function ephSheet(){const o=[[0,'Désactivés'],[864e5,'24 heures'],[6048e5,'7 jours'],[7776e6,'90 jours']];
 $('shc').innerHTML=`<h3 style="padding:14px 18px">Messages temporaires</h3><p class="hint" style="padding:0 18px 8px;max-width:none">Les nouveaux messages disparaîtront après la durée choisie. Les messages déjà envoyés ne changent pas.</p>`+o.map(([v,l])=>`<button onclick="setEph(${v})">${(cur.eph||0)==v?'✔ ':''}${l}</button>`).join('')+`<button onclick="cs()">Fermer</button>`;$('sh').style.display='flex'}
async function setEph(ms){cs();try{const r=await api('chat/eph',{chat:cur.id,ms});cur.eph=r.eph;if(r.msg)cur.msgs.push(r.msg);info(1);render();toast(ms?'Messages temporaires activés':'Messages temporaires désactivés')}catch(e){er(e)}}
/* transcription du vocal (reconnaissance vocale du téléphone pendant l'enregistrement) */
{const _rs=recStart;recStart=async function(){await _rs();if(!rc)return;rc.trs=[];const SR=window.SpeechRecognition||window.webkitSpeechRecognition;if(!SR)return;
 try{const r=new SR();r.lang=L.trlang||'fr-FR';r.continuous=true;r.interimResults=false;r.onresult=e=>{for(let i=e.resultIndex;i<e.results.length;i++)if(e.results[i].isFinal&&rc)rc.trs.push(e.results[i][0].transcript.trim())};r.onerror=()=>{};r.onend=()=>{if(rc&&rc.r&&rc.r.state=='recording'){try{r.start()}catch(e){}}};r.start();rc.sr=r}catch(e){}}}
{const _rstop=recStop;recStop=function(){const s=rc&&rc.sr;_rstop();if(s){try{s.stop()}catch(e){}}}}
{const _rui=recUI;recUI=function(){_rui();const e=$('rec');if(rc&&rc.done){e.style.flexWrap='wrap';e.insertAdjacentHTML('beforeend',`<input id="trin" placeholder="Transcription du vocal (facultatif, modifiable)" maxlength="2000" style="flex:1 1 100%;padding:8px 12px;border-radius:14px;border:1px solid var(--line);background:var(--bg2)">`);
 const t=$('trin');t.value=(rc.trs||[]).join(' ');t.oninput=()=>{t.dataset.u=1};setTimeout(()=>{if(rc&&rc.done&&$('trin')&&!$('trin').dataset.u&&!$('trin').value)$('trin').value=(rc.trs||[]).join(' ')},900)}else if(e)e.style.flexWrap=''}}
recSend=function(){const b=rc.blob,d=rc.dur,ext=rc.mt.includes('mp4')?'m4a':rc.mt.includes('ogg')?'ogg':'webm',tr=(($('trin')||{}).value||'').trim();URL.revokeObjectURL(rc.url);rc=null;recUI();sendFile(b,'voice','voix.'+ext,{dur:d,tr})};
/* temps réel */
{const _conn=connect;connect=function(){_conn();const on=(n,f)=>es.addEventListener(n,e=>f(JSON.parse(e.data)));
 on('pin',d=>{const c=S.chats[d.chat];if(c){c.pins=d.pins;if(cur&&cur.id==d.chat){cur=c;render()}}});
 on('eph',d=>{const c=S.chats[d.chat];if(c){c.eph=d.eph;if(cur&&cur.id==d.chat){cur=c;rr()}}});
 on('once',d=>{const c=S.chats[d.chat],m=c&&c.msgs.find(x=>x.id==d.id);if(m){m.op=d.op;if(d.gone){m.gone=1;m.file={kind:(m.file||{}).kind,gone:1}}if(cur&&cur.id==d.chat)render()}});
 on('del',d=>{const c=S.chats[d.chat];if(c&&c.pins)c.pins=c.pins.filter(i=>i!=d.id)})}}
