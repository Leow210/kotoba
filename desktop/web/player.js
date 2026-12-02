'use strict';
/*
 * Kotoba Player: the layer over mpv. Subtitles are drawn here so every character can be hovered: the word from
 * that point is looked up with the same lookup as the phone (longest match, conjugations, Korean analysis) and shown
 * in a popup with each dictionary's definition. The controls and shortcuts are simplified from IINA.
 */
const $=(id)=>document.getElementById(id);
const esc=(v)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const videoPath=new URLSearchParams(location.search).get('video')||'';
const videoName=videoPath.split('/').pop().replace(/\.[^.]+$/,'');
/** "Branding.in.Seongsu.2024.S01E03.1080p.Viki.WEB-DL…" → "Branding in Seongsu · S01E03", for card notes. */
const showTitle=(()=>{
  const n=videoName.replace(/[._]+/g,' ').trim();
  const ep=n.match(/\bS\d{1,2}\s?E\d{1,3}\b/i);
  let title=n.split(/\s(?:(?:19|20)\d\d|S\d{1,2}\s?E\d{1,3}|\d{3,4}p|WEB|BluRay|BDRip|HDTV|x26[45]|HEVC)\b/i)[0].trim()||n;
  return ep?title+' · '+ep[0].replace(/\s/g,'').toUpperCase():title;
})();
const send=(m)=>{try{window.webkit.messageHandlers.player.postMessage(m);}catch(e){}};
async function api(route,body){
  const r=await fetch('/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});
  const j=await r.json();if(j.error)throw new Error(j.error);return j.data;
}
const store={get(k,d){try{const v=localStorage.getItem(k);return v===null?d:JSON.parse(v);}catch(e){return d;}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch(e){}}};
const fmt=(s)=>{s=Math.max(0,Math.floor(s||0));const h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=String(s%60).padStart(2,'0');return h?`${h}:${String(m).padStart(2,'0')}:${x}`:`${m}:${x}`;};

const st={t:0,d:0,paused:true,speed:1,vol:100,subs:[],audio:[],main:null,second:null,cues:[],cues2:[],lang:'',
  delay:0,autopause:store.get('player.autopause',false),apCue:null,shown:null,shown2:null,size:store.get('player.size',1),
  hoverPause:store.get('player.hoverPause',true),popStay:store.get('player.popStay',true),pausedByHover:false,loaded:false};

function osd(text){const o=$('osd');o.textContent=text;o.hidden=false;clearTimeout(osd.t);osd.t=setTimeout(()=>o.hidden=true,1300);}

// ---------- subtitle files ----------
function clean(s){return s.replace(/\{\\[^}]*\}/g,'').replace(/<[^>]+>/g,'').replace(/\\N/gi,'\n').replace(/&nbsp;/g,' ').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&').trim();}
function seconds(s){s=s.trim().replace(',','.');const p=s.split(':').map(Number);return p.length===3?p[0]*3600+p[1]*60+p[2]:p.length===2?p[0]*60+p[1]:p[0];}
function parseSubs(text){
  text=text.replace(/\r/g,'');
  const cues=[];
  if(/^\[Script Info\]/m.test(text)||/^Dialogue:/m.test(text)){
    let fields=['Layer','Start','End','Style','Name','MarginL','MarginR','MarginV','Effect','Text'];
    for(const line of text.split('\n')){
      if(/^Format:/i.test(line)&&/Text\s*$/.test(line))fields=line.slice(7).split(',').map(x=>x.trim());
      if(!/^Dialogue:/i.test(line))continue;
      const parts=line.slice(9).split(',');
      const rec={};fields.forEach((f,i)=>rec[f]=i===fields.length-1?parts.slice(i).join(','):parts[i]);
      const t=clean(rec.Text||'');if(!t)continue;
      cues.push({start:seconds(rec.Start),end:seconds(rec.End),text:t});
    }
  }else{
    for(const block of text.split(/\n{2,}/)){
      const lines=block.split('\n');const at=lines.findIndex(l=>l.includes('-->'));if(at<0)continue;
      const [a,b]=lines[at].split('-->');const t=clean(lines.slice(at+1).join('\n'));if(!t)continue;
      cues.push({start:seconds(a),end:seconds(b.trim().split(/\s+/)[0]),text:t});
    }
  }
  cues.sort((x,y)=>x.start-y.start);
  cues.forEach((c,i)=>c.i=i);
  return cues;
}
async function loadTrack(track){
  if(!track)return [];
  if(track.kind==='ocr')return [];
  const r=await api('video.sub',track.kind==='file'?{path:videoPath,file:track.file}:{path:videoPath,stream:track.stream});
  return parseSubs(r.text);
}
function cueAt(cues,t){
  let lo=0,hi=cues.length-1,best=-1;
  while(lo<=hi){const m=(lo+hi)>>1;if(cues[m].start<=t){best=m;lo=m+1;}else hi=m-1;}
  for(let i=best;i>=0&&i>best-4;i--)if(cues[i].end>t)return cues[i];
  return null;
}
const trackKey=(t)=>t?(t.kind==='ocr'?'ocr':t.kind==='file'?'f:'+t.file:'s:'+t.stream):'';
let ocrTimer=0,ocrBusy=false;
function stopOcr(){clearInterval(ocrTimer);ocrTimer=0;}
async function scanOcr(){
  if(ocrBusy||!st.loaded||!st.main||st.main.kind!=='ocr')return;
  const time=st.t,lang=st.lang==='zh'?'zh':st.lang;
  ocrBusy=true;
  try{
    const result=await api('video.ocr',{path:videoPath,time,lang});
    if(!st.main||st.main.kind!=='ocr'||st.lang!==lang)return;
    if(Math.abs(st.t-time)>5)return;
    const recognized=result.text.trim(),current=cueAt(st.cues,time),until=Math.max(time+2.5,st.t+2);
    const same=(a,b)=>a.replace(/\s+/g,' ').trim()===b.replace(/\s+/g,' ').trim();
    if(current&&same(current.text,recognized)){current.end=Math.max(current.end,until);return;}
    if(current)current.end=Math.min(current.end,time);
    if(recognized){
      st.cues.push({start:time,end:until,text:recognized});
      st.cues.sort((a,b)=>a.start-b.start);st.cues.forEach((c,i)=>c.i=i);
    }
    renderTranscript();render(true);
  }catch(e){stopOcr();osd('OCR stopped: '+e.message);}
  finally{ocrBusy=false;}
}
function startOcr(){
  stopOcr();
  if(!st.main||st.main.kind!=='ocr')return;
  osd('Reading hardcoded subtitles…');
  scanOcr();ocrTimer=setInterval(scanOcr,2000);
}
async function chooseTracks(mainKey,secondKey){
  stopOcr();
  const find=(k)=>st.subs.find(t=>trackKey(t)===k)||null;
  st.main=mainKey===''?null:find(mainKey);st.second=secondKey===''?null:find(secondKey);
  st.lang=(st.main&&store.get('player.lang:'+trackKey(st.main),st.main.lang))||'';
  $('sub-main').lang=st.lang==='zh'?'zh-Hant':st.lang;
  st.shown=st.shown2=null;
  try{[st.cues,st.cues2]=await Promise.all([loadTrack(st.main),loadTrack(st.second)]);}
  catch(e){osd(e.message);st.cues=st.cues||[];st.cues2=st.cues2||[];}
  store.set('player.tracks:'+videoPath,{main:trackKey(st.main),second:trackKey(st.second)});
  renderTranscript();render(true);
  startOcr();
}

// ---------- drawing ----------
function chars(text,cls){
  // One span per character so the pointer can find where a word starts; line breaks stay.
  let i=0;return Array.from(text).map(ch=>ch==='\n'?'<br>':`<span class="${cls}" data-i="${i++}">${esc(ch)}</span>`).join('');
}
function flat(text){return Array.from(text).filter(c=>c!=='\n');}
function render(force){
  const t=st.t+st.delay;
  const c=st.cues.length?cueAt(st.cues,t):null,c2=st.cues2.length?cueAt(st.cues2,t):null;
  if(force||c!==st.shown){
    st.shown=c;
    $('sub-main').innerHTML=c?chars(c.text,'ch'):'';
    $('sub-main').dataset.cue=c?c.i:'';
    if(!pop.pinned&&!st.popStay)hidePop();
    markTranscript(c);
  }
  if(force||c2!==st.shown2){st.shown2=c2;$('sub-second').textContent=c2?c2.text:'';}
  // Pause at the end of each line, once, when that's on.
  if(st.autopause&&!st.paused){
    if(c&&c!==st.apCue&&t<c.end-0.08)st.apCue=c;
    if(st.apCue&&t>=st.apCue.end-0.06){send({cmd:'pause'});st.apCue=null;}
  }
}
document.documentElement.style.setProperty('--sub-size',st.size);

// ---------- state from the app ----------
let saveTick=0;
window.playerState=(t,d,paused,speed,vol)=>{
  st.t=t;st.d=d;st.paused=paused;st.speed=speed;st.vol=vol;
  $('play').textContent=paused?'▶':'❚❚';
  $('time').textContent=`${fmt(t)} / ${fmt(d)}`;
  if(!seeking&&d>0)$('seek').value=String(Math.round(t/d*1000));
  $('speed').textContent=(Math.round(speed*100)/100)+'×';
  if(document.activeElement!==$('volume'))$('volume').value=String(vol);
  render(false);
  if(++saveTick%100===0)remember();
};
window.playerLoaded=async(info)=>{
  st.audio=info.audio||[];st.d=info.duration||0;
  $('audio-btn').hidden=st.audio.length<2;
  send({cmd:'title',title:videoName});
  const resume=store.get('pos:'+videoPath,0);
  if(!st.loaded&&resume>10&&(!st.d||resume<st.d-20)){send({cmd:'seek',t:resume});osd('Resumed at '+fmt(resume));}
  st.loaded=true;
  send({cmd:'play'});
  try{st.subs=(await api('video.tracks',{path:videoPath})).subs.filter(s=>s.kind==='file'||s.text);}catch(e){st.subs=[];osd(e.message);}
  const hasTextSubs=st.subs.length>0;
  st.subs.push({kind:'ocr',label:'OCR hardcoded subtitles · bottom of video',lang:'ja'});
  const saved=store.get('player.tracks:'+videoPath,null);
  if(saved)return chooseTracks(saved.main,saved.second);
  // First time: a study-language track (your generated file first), with English underneath if there is one.
  const study=st.subs.find(s=>s.generated)||st.subs.find(s=>s.kind!=='ocr'&&['ja','zh','ko','th','ru','de'].includes(s.lang))||st.subs.find(s=>s.kind!=='ocr');
  const en=st.subs.find(s=>s.lang==='en'&&s!==study);
  await chooseTracks(trackKey(study),trackKey(en));
  if(!hasTextSubs)osd('No text subtitles found · choose OCR in 字幕');
};
window.playerEnded=()=>{remember();};
window.playerClosing=()=>remember();
function remember(){
  if(!videoPath||!st.d)return;
  store.set('pos:'+videoPath,st.t>st.d-20?0:st.t);
  const recent=store.get('recentVideos',[]).filter(v=>v.path!==videoPath);
  recent.unshift({path:videoPath,title:videoName,t:st.t,d:st.d,when:Date.now()});
  store.set('recentVideos',recent.slice(0,40));
}

// ---------- hover lookup ----------
const pop={el:$('pop'),pinned:false,key:null,res:null,hideT:0,cue:null};
let hoverT=0,hoverAt=null,lastHoverPoint=null;
function cancelHover(){
  hoverAt=null;clearTimeout(hoverT);clearTimeout(pop.hideT);
  if(!pop.pinned&&!st.popStay){hidePop();resumeAfterHover();}
}
function onHover(e){
  lastHoverPoint={x:e.clientX,y:e.clientY};
  // Dragging across a line selects it (for Translate / Copy) rather than looking words up.
  if(e.buttons&1)return;
  if(!KotobaHover.matches(e)){cancelHover();return;}
  const span=e.target.closest('.ch');if(!span)return;
  const lineEl=span.closest('[data-cue]');if(!lineEl)return;
  // Words in the known-words list hover like subtitle lines (data-cue="k3").
  const cue=lineEl.dataset.cue[0]==='k'?knownCues[+lineEl.dataset.cue.slice(1)]:st.cues[+lineEl.dataset.cue];if(!cue)return;
  const at=lineEl.dataset.cue+':'+span.dataset.i;
  if(at===hoverAt)return;
  hoverAt=at;
  clearTimeout(hoverT);
  hoverT=setTimeout(()=>lookupAt(lineEl,cue,+span.dataset.i),70);
  if(st.hoverPause&&!st.paused&&lineEl.id==='sub-main'){send({cmd:'pause'});st.pausedByHover=true;}
}
async function lookupAt(lineEl,cue,i){
  const all=flat(cue.text);
  const text=all.slice(i,i+24).join('');
  if(!text.trim()||/^[\s\p{P}]/u.test(text))return;
  let res;
  try{res=await api('lookup',{text,lang:st.lang==='en'?'':st.lang});}catch(e){return;}
  if(hoverAt!==lineEl.dataset.cue+':'+i)return;
  lineEl.querySelectorAll('.ch.hl').forEach(x=>x.classList.remove('hl'));
  if(!res.items.length){if(!pop.pinned&&!st.popStay)hidePop();return;}
  const n=Array.from(res.matched||text[0]).length;
  const spans=[...lineEl.querySelectorAll('.ch')].slice(i,i+n);
  spans.forEach(x=>x.classList.add('hl'));
  res.written=spans.map(x=>x.textContent).join('');
  showPop(res,cue,spans[0].getBoundingClientRect(),spans[spans.length-1].getBoundingClientRect());
}
function leaveSubs(){
  lastHoverPoint=null;
  hoverAt=null;clearTimeout(hoverT);
  clearTimeout(pop.hideT);
  pop.hideT=setTimeout(()=>{if(!pop.pinned&&!st.popStay&&!pop.el.matches(':hover')){hidePop();resumeAfterHover();}},260);
}
function resumeAfterHover(){if(st.pausedByHover){st.pausedByHover=false;send({cmd:'play'});}}
function hidePop(){
  pop.el.hidden=true;pop.pinned=false;pop.key=null;
  closeFrom(1);
  document.querySelectorAll('.ch.hl').forEach(x=>x.classList.remove('hl'));
}
// Popups stack: stack[0] is the subtitle word's; a word hovered inside a definition opens the next one.
const stack=[pop];pop.level=0;
function closeFrom(level){while(stack.length>level){const P=stack.pop();P.el.remove();}}
function popupAt(level){
  closeFrom(level+1);
  if(stack[level])return stack[level];
  const el=document.createElement('div');el.className='kpop child';el.hidden=true;$('stage').appendChild(el);
  const P={el,level,key:null,res:null,cue:null};stack[level]=P;wire(P);return P;
}
const shortName=(n)=>String(n).replace(/\s*[\[(（][\d\-. v]+[\])）]\s*$/,'').replace(/^(小学館|三省堂|研究社|大修館|旺文社)\s*/,'').replace(/\s*第.版$/,'').slice(0,14);
async function showPop(res,cue,r1,r2,P=pop){
  const key=res.key+'|'+res.matched;
  P.res=res;P.cue=cue;
  if(P.key!==key){
    P.key=key;closeFrom(P.level+1);
    // One definition per dictionary, in your dictionary order.
    const byDict=[];for(const it of res.items)if(!byDict.some(x=>x.dict===it.dict)&&it.kind!=='kanji')byDict.push(it);
    const items=byDict.slice(0,4);
    // The word as the subtitle writes it (門口), with the dictionary's form when that differs (门口, 食べる).
    const shown=res.written&&res.written!==res.key?res.written:res.key;
    P.el.innerHTML=`<div class="p-head"><b class="p-word">${esc(shown)}</b>${shown!==res.key?`<span class="p-key">${esc(res.key)}</span>`:''}<span class="p-freq"></span><span class="p-saved"></span>${knownOn()?'<button class="p-known" data-p="known" title="Mark as known">✓</button>':''}<button class="p-size" data-p="size" title="Bigger / smaller popup"></button><button class="p-close" data-p="close" title="Close (Esc)">×</button></div>
      ${res.explain||alts(res).length?`<div class="p-explain">${esc(res.explain||'')}${alts(res).map((f,j)=>`<button class="p-alt" data-p="alt" data-j="${j}" title="${esc(f.explain||'')}">or ${esc(f.base)}</button>`).join('')}</div>`:''}
      <div class="p-tabs">${items.map((it,n)=>`<button class="p-tab${n?'':' on'}" data-p="tab" data-n="${n}">${esc(shortName(it.dictionary))}</button>`).join('')}</div>
      <div class="p-entry"></div>
      <div class="p-actions"><button data-p="card">＋ Card</button><select class="p-folder" title="Folder for new cards"></select><button data-p="ask">Ask</button><button data-p="main">Open in Kotoba</button>${(P.level?P.lang:st.lang)==='zh'?'':''}<button data-p="copy">Copy</button></div>`;
    P.items=items;
    fillFolders(P.el.querySelector('.p-folder'));
    const kb=P.el.querySelector('.p-known');
    if(kb)api('known.get',{word:res.key,dict:items[0]?items[0].dict:0,lang:P.level?P.lang:st.lang}).then(k=>paintKnown(kb,k)).catch(()=>{});
    // The entry as the dictionary lays it out (same page as the main window), not flattened text.
    showEntry(P,0);
    Promise.all([api('freq',{key:res.key,reading:''}),dictGroups()]).then(([f,groups])=>{
      if(P.key!==key)return;
      // Only frequency lists in the subtitle's language (JPDB ranks mean nothing for a Cantonese word).
      const want={ja:'Japanese',zh:'Chinese',ko:'Korean',th:'Thai',ru:'Russian',de:'German'}[P.level?P.lang:st.lang];
      const fq=f.find(x=>x.mode==='freq'&&want&&(groups[x.dict]||'').split('/')[0]===want);
      if(fq)P.el.querySelector('.p-freq').innerHTML=`${bars(fq.value)}<span>${esc(fq.display)}</span>`;
    }).catch(()=>{});
    api('item.similar',{headword:res.key,reading:''}).then(s=>{
      if(P.key!==key||!s.length)return;
      P.el.querySelector('.p-saved').textContent='★ '+s[0].folder;
    }).catch(()=>{});
  }
  P.el.classList.toggle('big',!!store.get('player.popBig',false));
  P.el.hidden=false;
  P.r1=r1;P.r2=r2;
  place(P);
}
/** Other readings of the same form (걸었다고: 걷다 or 걸다), which only the context can decide between. */
function alts(res){return (res.forms||[]).filter(f=>f.base&&f.base!==res.key&&f.items&&f.items.length).slice(0,2);}
let groupsCache=null;
function dictGroups(){return groupsCache||(groupsCache=api('dicts').then(ds=>Object.fromEntries(ds.map(d=>[d.id,d.grp||'Japanese']))));}
function bars(rank){const l=!rank?0:rank<=2000?4:rank<=8000?3:rank<=25000?2:1;return `<span class="fbars l${l}"><i></i><i></i><i></i><i></i></span>`;}
function place(P){
  const {el,r1,r2}=P;if(!r1)return;
  const W=innerWidth,H=innerHeight;
  const w=el.offsetWidth,h=el.offsetHeight;
  if(P.level){
    // A popup from a definition sits beside the word, below it when there's room.
    let left=Math.min(W-w-12,Math.max(12,r1.left-20));
    let top=r2.bottom+8;if(top+h>H-12)top=Math.max(12,r1.top-h-8);
    el.style.left=left+'px';el.style.top=top+'px';return;
  }
  const cx=(r1.left+r2.right)/2;
  let left=Math.min(W-w-12,Math.max(12,cx-w/2));
  let top=r1.top-h-14;if(top<12)top=Math.min(H-h-12,r1.bottom+14);
  el.style.left=left+'px';el.style.top=top+'px';
}
/** The language of a word in a definition (朝鮮語辞典 explains Korean in Japanese), for its lookup and frequency. */
function textLang(t){
  const c=t.trim()[0]||'';
  if(/[\uac00-\ud7a3]/.test(c))return 'ko';
  if(/[\u3040-\u30ff]/.test(c))return 'ja';
  if(/[\u0e00-\u0e7f]/.test(c))return 'th';
  if(/[\u0400-\u04ff]/.test(c))return 'ru';
  if(/[\u4e00-\u9fff]/.test(c))return st.lang==='zh'?'zh':'ja';
  if(/[A-Za-z\u00c0-\u00ff]/.test(c)&&st.lang==='de')return 'de';
  return '';
}
let defT=0;
function wire(P){
  const el=P.el;
  el.addEventListener('mouseenter',()=>clearTimeout(pop.hideT));
  el.addEventListener('mouseleave',(e)=>{if(!pop.pinned&&!st.popStay&&!(e.relatedTarget&&e.relatedTarget.closest&&e.relatedTarget.closest('.kpop')))leaveSubs();});
  el.addEventListener('click',(e)=>onPopClick(P,e));
}
const AUDIO_HREF=/^sound:\/\/|\.(mp3|m4a|aac|ogg|oga|opus|wav|spx)(#.*)?$/i;
function showEntry(P,n){
  const it=P.items&&P.items[n];if(!it)return;
  P.tab=n;
  P.el.querySelectorAll('.p-tab').forEach(t=>t.classList.toggle('on',+t.dataset.n===n));
  const dark=applyDark();
  const f=document.createElement('iframe');f.src=`/d/${it.dict}/${it.rec}.entry`;
  if(dark)f.style.visibility='hidden';
  P.el.querySelector('.p-entry').replaceChildren(f);
  f.addEventListener('load',()=>{
    const d=f.contentDocument;if(!d||!d.body)return;
    if(dark){d.documentElement.classList.add('kotoba-dark');darkenDoc(d);f.style.visibility='';}
    const css=d.createElement('style');
    css.textContent='body.kotoba-entry{padding:2px 6px 8px!important;font-size:14.5px}::highlight(kotoba){background-color:rgba(124,194,160,.5)}';
    d.head.appendChild(css);
    wireFrame(P,f,it);
    fitFrame(P);setTimeout(()=>fitFrame(P),250);
    // A page with several words (大辞林 けんのう: 献納, 権能) opens at the heading of the one looked up.
    const key=P.res&&P.res.key,shown=P.res&&P.res.written;
    const heads=[...d.querySelectorAll('[data-name*="見出"],[data-name*="表記"],[data-name="headword"],.yt-word,.headword,h1,h2,h3')];
    const clean=s=>s.replace(/[\s・‐\-▽▼×]/g,'');
    const h=heads.find(e=>{const t=clean(e.textContent);return t&&(t.includes(clean(key||''))||shown&&t.includes(clean(shown)));});
    if(h){const r=h.getBoundingClientRect();if(r.top>40)f.contentWindow.scrollTo(0,r.top-8);}
  });
}
/** The main window's theme (same saved settings) for the popups; true when dark. */
function applyDark(){
  const dark=(()=>{try{const t=JSON.parse(localStorage.getItem('settings')||'{}').theme;return t==='dark'||t==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches;}catch(e){return false;}})();
  document.documentElement.classList.toggle('k-dark',dark);
  return dark;
}
function fitFrame(P){
  const f=P.el.querySelector('.p-entry iframe');if(!f||!f.contentDocument)return;
  const cap=P.el.classList.contains('big')?Math.min(440,innerHeight*.5):170;
  f.style.height=Math.min(cap,f.contentDocument.documentElement.scrollHeight)+'px';
  place(P);
}
// Hovering a word in an entry (with the hover key) opens the next popup for it.
let lastFrame=null,defTok=null;
function wireFrame(P,f,it){
  const d=f.contentDocument;let last=null;
  const probe=(x,y,key)=>{
    if(!key)return;
    const r=d.caretRangeFromPoint(x,y);if(!r||r.startContainer.nodeType!==3)return;
    if(last&&last.node===r.startContainer&&last.off===r.startOffset)return;
    last={node:r.startContainer,off:r.startOffset};
    clearTimeout(defT);defT=setTimeout(()=>lookupInFrame(P,f,last.node,last.off),90);
  };
  d.addEventListener('mousemove',e=>{lastFrame={P,f,x:e.clientX,y:e.clientY,probe};probe(e.clientX,e.clientY,KotobaHover.matches(e));});
  d.addEventListener('keydown',e=>{if(KotobaHover.isKey(e)&&lastFrame&&lastFrame.f===f)probe(lastFrame.x,lastFrame.y,true);});
  d.addEventListener('click',e=>{
    pop.pinned=true;
    const a=e.target.closest('a[href]');if(!a)return;e.preventDefault();
    const h=a.getAttribute('href');
    if(AUDIO_HREF.test(h))new Audio(`/d/${it.dict}/`+h.replace(/^sound:\/\//i,'').replace(/^[\/\\]+/,'').replace(/#.*$/,'').split('/').map(encodeURIComponent).join('/')).play().catch(()=>{});
  });
}
async function lookupInFrame(P,f,node,off){
  const d=f.contentDocument;
  // Up to 24 characters from the pointer on, across text nodes (ruby readings left out).
  const walker=d.createTreeWalker(d.body,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement&&n.parentElement.closest('rt,rp,script,style')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});
  walker.currentNode=node;
  const parts=[];let text='',n=node,o=off;
  while(n&&text.length<24){const t=n.nodeValue.slice(o);if(t)parts.push({n,o,len:t.length});text+=t;n=walker.nextNode();o=0;}
  text=text.slice(0,24);
  if(!text.trim()||/^[\s\p{P}\d]/u.test(text))return;
  const tok={};defTok=tok;
  const lang=textLang(text);
  let res;try{res=await api('lookup',{text,lang:lang==='zh'||lang==='th'?lang:''});}catch(e){return;}
  if(defTok!==tok||!res.items.length)return;
  const range=d.createRange();range.setStart(parts[0].n,parts[0].o);
  let rem=(res.matched||text[0]).length;
  for(const p of parts){if(rem<=p.len){range.setEnd(p.n,p.o+rem);break;}rem-=p.len;}
  try{f.contentWindow.CSS.highlights.set('kotoba',new f.contentWindow.Highlight(range));}catch(e){}
  res.written=range.toString();
  const fr=f.getBoundingClientRect(),rects=range.getClientRects();
  const shift=r=>({left:r.left+fr.left,right:r.right+fr.left,top:r.top+fr.top,bottom:r.bottom+fr.top});
  const a=rects[0]||range.getBoundingClientRect(),b=rects[rects.length-1]||a;
  const C=popupAt(P.level+1);C.lang=lang;C.cue=P.cue;
  showPop(res,P.cue,shift(a),shift(b),C);
}
function clearFrameHighlight(P){const f=P&&P.el.querySelector('.p-entry iframe');try{f.contentWindow.CSS.highlights.delete('kotoba');}catch(e){}}
wire(pop);
// ---------- folders for new cards (the ＋ Card menu; ＋ Sentence and C use the same one) ----------
function fillFolders(sel){
  if(!sel)return;
  api('folders').then(list=>{
    const now=store.get('player.folder',1),id=list.some(f=>f.id===now)?now:(list[0]||{id:1}).id;
    sel.innerHTML=list.map(f=>`<option value="${f.id}"${f.id===id?' selected':''}>${esc(f.name)}</option>`).join('')+'<option value="new">＋ New folder…</option>';
  }).catch(()=>{});
}
/** "＋ New folder…": a name box in place of the menu; Enter makes the folder and picks it, Esc goes back. */
function newFolderBox(sel,onDone){
  const box=document.createElement('span');box.className='p-newfolder';
  box.innerHTML='<input placeholder="New folder name" maxlength="100"><button>Add</button>';
  sel.replaceWith(box);
  const input=box.querySelector('input');input.focus();
  const done=(id)=>{box.replaceWith(sel);if(id)store.set('player.folder',id);fillFolders(sel);onDone&&onDone(id);};
  const add=async()=>{
    const name=input.value.trim();if(!name){done(null);return;}
    try{const r=await api('folder.save',{name});osd('Folder “'+name+'” added');done(r.id);}catch(err){osd(err.message);}
  };
  box.querySelector('button').onclick=(e)=>{e.stopPropagation();add();};
  input.addEventListener('keydown',(e)=>{e.stopPropagation();if(e.key==='Enter')add();if(e.key==='Escape')done(null);});
}
document.addEventListener('change',(e)=>{
  const sel=e.target.closest&&e.target.closest('.p-folder');if(!sel)return;
  pop.pinned=true;
  if(sel.value==='new')newFolderBox(sel);else store.set('player.folder',+sel.value);
});
document.addEventListener('mousedown',(e)=>{if(e.target.closest&&e.target.closest('.p-folder,.p-newfolder'))pop.pinned=true;},true);

async function onPopClick(P,e){
  pop.pinned=true;
  const b=e.target.closest('[data-p]');if(!b)return;
  const res=P.res,it=P.items&&P.items[0];
  if(b.dataset.p==='alt'){
    // Show the other reading instead; the one shown now becomes the alternative.
    const f=alts(res)[+b.dataset.j];if(!f)return;
    const now=(res.forms||[]).find(x=>x.base===res.key)||{base:res.key,explain:res.explain,items:res.items};
    const next={...res,key:f.base,explain:f.explain||'',items:(f.items||[]).concat(f.extra||[]),forms:[f,now,...(res.forms||[]).filter(x=>x!==f&&x!==now)]};
    P.key=null;showPop(next,P.cue,P.r1,P.r2,P);return;
  }
  if(b.dataset.p==='close'){
    // × closes this popup and the ones opened from it; the first one also resumes the video.
    if(P.level){closeFrom(P.level);clearFrameHighlight(stack[P.level-1]);}
    else{hidePop();resumeAfterHover();}
    return;
  }
  if(b.dataset.p==='size'){
    // Compact by default (first dictionary, two lines); ⤢ shows every dictionary and the other actions.
    const big=!P.el.classList.contains('big');
    store.set('player.popBig',big);
    for(const Q of stack){Q.el.classList.toggle('big',big);fitFrame(Q);}
    return;
  }
  if(b.dataset.p==='known'){
    try{const k=await api('known.set',{word:res.key,dict:it?it.dict:0,lang:P.level?P.lang:st.lang,known:!b.classList.contains('on')});paintKnown(b,k);osd(k.known?'Known: '+res.key:'Not known: '+res.key);}
    catch(err){osd(err.message);}
    return;
  }
  if(b.dataset.p==='copy'){navigator.clipboard.writeText(res.key).catch(()=>{});osd('Copied');}
  if(b.dataset.p==='main')send({cmd:'lookupInMain',word:res.key});
  if(b.dataset.p==='ask'){
    // A word from a definition (a child popup) has no subtitle line around it.
    openAsk({text:res.written||res.key,kind:'word',context:!P.level&&P.cue?P.cue.text.replace(/\n/g,' '):'',lang:P.level?P.lang:st.lang});return;
  }
  if(b.dataset.p==='tab'){closeFrom(P.level+1);showEntry(P,+b.dataset.n);return;}
  if(b.dataset.p==='card'&&it){
    try{
      const g=(await api('gloss.rec',{recs:[it.rec],max:2000}))[0];
      const reading=it.page&&it.page!==res.key&&/^[぀-ヿ가-힣a-zāáǎàēéěèīíǐìōóǒòūúǔùü\s]+$/i.test(it.page)?it.page:'';
      const similar=await api('item.similar',{headword:res.key,reading});
      if(similar.length&&!confirm(`“${res.key}” is already a card (${similar[0].dict_name||'notes'} · ${similar[0].folder}). Save another?`))return;
      await api('item.save',{folder_id:store.get('player.folder',1),headword:st.lang==='zh'&&res.written&&!P.level?res.written:res.key,reading,back:g.text,dict:it.dict,dict_name:it.dictionary,page:it.page||res.key,
        kind:'entry',anchor:'kotoba-pending',context:(P.cue?P.cue.text:'').replace(/\n/g,' '),note:`${videoName} · ${fmt(P.cue?P.cue.start:st.t)}`,review:true});
      P.el.querySelector('.p-saved').textContent='★ saved';osd('Saved “'+res.key+'”');
    }catch(err){osd(err.message);}
  }
}
for(const id of ['sub-main','t-list','t-known']){
  $(id).addEventListener('mousemove',onHover);
  $(id).addEventListener('mouseleave',leaveSubs);
}
document.addEventListener('keydown',(e)=>{
  if(!KotobaHover.isKey(e))return;
  // Pressing the key over an entry in a popup looks up the word under the pointer there.
  if(lastFrame&&lastFrame.f.isConnected&&lastFrame.f.matches(':hover')){lastFrame.probe(lastFrame.x,lastFrame.y,true);return;}
  if(!lastHoverPoint)return;
  const target=document.elementFromPoint(lastHoverPoint.x,lastHoverPoint.y);
  if(target)onHover({target,clientX:lastHoverPoint.x,clientY:lastHoverPoint.y,
    shiftKey:e.shiftKey,altKey:e.altKey,ctrlKey:e.ctrlKey,metaKey:e.metaKey});
});
// Letting go of the key closes the popup, unless the pointer is in one (reading it, or looking up inside it).
document.addEventListener('keyup',(e)=>{if(KotobaHover.isKey(e)&&!document.querySelector('.kpop:hover'))cancelHover();});
window.addEventListener('blur',cancelHover);
document.addEventListener('mousedown',(e)=>{if(!pop.el.hidden&&!st.popStay&&!e.target.closest('.kpop')&&!e.target.closest('.ch')){hidePop();resumeAfterHover();}});

// ---------- transcript ----------
function renderTranscript(){
  $('t-list').innerHTML=st.cues.map(c=>`<div class="t-row" data-cue="${c.i}"><button class="t-time" data-seek="${c.start}">${fmt(c.start)}</button><div class="t-text">${chars(c.text,'ch')}</div></div>`).join('');
}
function markTranscript(c){
  if($('transcript').hidden)return;
  $('t-list').querySelectorAll('.t-row.on').forEach(x=>x.classList.remove('on'));
  if(!c)return;
  const row=$('t-list').querySelector(`.t-row[data-cue="${c.i}"]`);
  if(row){row.classList.add('on');if(!$('t-list').matches(':hover'))row.scrollIntoView({block:'center',behavior:'smooth'});}
}
$('t-list').addEventListener('click',(e)=>{const b=e.target.closest('[data-seek]');if(b)send({cmd:'seek',t:+b.dataset.seek-st.delay+0.01});});
// The transcript's rows look words up in their own line.
$('t-list').addEventListener('mousemove',(e)=>{const row=e.target.closest('.t-row');if(row)row.querySelector('.t-text').dataset.cue=row.dataset.cue;},true);

// ---------- controls ----------
let seeking=false;
$('seek').addEventListener('input',()=>{seeking=true;$('time').textContent=`${fmt($('seek').value/1000*st.d)} / ${fmt(st.d)}`;});
$('seek').addEventListener('change',()=>{send({cmd:'seek',t:$('seek').value/1000*st.d});seeking=false;});
$('volume').addEventListener('input',()=>send({cmd:'volume',v:+$('volume').value}));

// ---------- seek bar preview: a frame, the time and the subtitle line wherever the pointer is on the bar ----------
const thumbs=new Map(),pv={k:null};let thumbBusy=false,thumbWant=null;
/** Frames are fetched for buckets of the timeline (2 s, or longer for long videos) and kept for this window. */
const thumbKey=(t)=>{const step=Math.max(2,st.d/600);return Math.round(Math.floor(t/step)*step*10)/10;};
function paintThumb(){
  const src=thumbs.get(pv.k),img=$('pv-img');if(!src)return;
  if(img.getAttribute('src')!==src)img.src=src;
  img.classList.remove('wait');
}
$('pv-img').addEventListener('load',function(){if(this.naturalWidth)$('preview').style.setProperty('--pv-ar',this.naturalWidth+'/'+this.naturalHeight);},{once:true});
async function loadThumb(){
  if(thumbBusy)return;
  const k=thumbWant;
  if(k===null)return;
  if(thumbs.has(k)){if(k===pv.k)paintThumb();return;}
  thumbBusy=true;
  try{thumbs.set(k,(await api('video.thumb',{path:videoPath,time:k})).image);}catch(e){thumbs.set(k,'');}
  thumbBusy=false;
  if(thumbs.size>600)thumbs.delete(thumbs.keys().next().value);
  if(k===pv.k)paintThumb();
  if(thumbWant!==k)loadThumb();
}
function previewAt(frac){
  if(!st.d)return;
  frac=Math.min(1,Math.max(0,frac));
  const t=frac*st.d,box=$('preview'),seek=$('seek').getBoundingClientRect(),bar=$('bar').getBoundingClientRect();
  box.hidden=false;
  $('pv-time').textContent=fmt(t);
  const c=st.cues.length?cueAt(st.cues,t+st.delay):null;
  $('pv-line').textContent=c?c.text.replace(/\n/g,' '):'';
  const x=seek.left+6+frac*(seek.width-12)-bar.left,w=box.offsetWidth;
  box.style.left=Math.min(bar.width-w,Math.max(0,x-w/2))+'px';
  pv.k=thumbKey(t);thumbWant=pv.k;
  if(thumbs.get(pv.k))paintThumb();else{$('pv-img').classList.add('wait');loadThumb();}
}
const seekFrac=(e)=>{const r=$('seek').getBoundingClientRect();return (e.clientX-r.left-6)/(r.width-12);};
$('seek').addEventListener('mousemove',(e)=>previewAt(seekFrac(e)));
$('seek').addEventListener('input',()=>previewAt($('seek').value/1000));
$('seek').addEventListener('mouseleave',()=>{if(!seeking)$('preview').hidden=true;});
$('seek').addEventListener('change',()=>{if(!$('seek').matches(':hover'))$('preview').hidden=true;});

// ---------- selecting subtitles: Translate or Copy what's selected ----------
const SEL_AREAS='#sub-main,#sub-second,#t-list .t-text';
let selPaused=false,selecting=false;
const selHost=(n)=>{const el=n&&(n.nodeType===3?n.parentElement:n);return el&&el.closest?el.closest(SEL_AREAS):null;};
/** The selected text if the selection is in a subtitle line or the transcript (times left out, lines kept). */
function subSelection(){
  const s=getSelection();if(!s||s.isCollapsed||!s.rangeCount)return null;
  const r=s.getRangeAt(0);
  const a=selHost(r.startContainer),b=selHost(r.endContainer);
  if(!a&&!b)return null;
  const frag=r.cloneContents();
  frag.querySelectorAll('.t-time').forEach(x=>x.remove());
  frag.querySelectorAll('br').forEach(x=>x.replaceWith('\n'));
  frag.querySelectorAll('.t-row').forEach(x=>x.append('\r'));
  // A line break inside one subtitle joins without a space in Chinese or Japanese, with one elsewhere;
  // separate transcript lines stay on lines of their own.
  const text=frag.textContent.replace(/([぀-ヿ㐀-鿿])[ \t]*\n[ \t]*([぀-ヿ㐀-鿿])/g,'$1$2').replace(/[ \t]*\n[ \t]*/g,' ')
    .replace(/\s*\r\s*/g,'\n').trim();
  if(!text)return null;
  const host=a||b,cueEl=host.closest('[data-cue]')||host.closest('.t-row');
  const cue=cueEl&&cueEl.dataset.cue!==''&&cueEl.dataset.cue!==undefined&&cueEl.dataset.cue[0]!=='k'?st.cues[+cueEl.dataset.cue]:null;
  return {text,range:r,cue:host.id==='sub-second'?null:cue};
}
/** The lines around a subtitle, for the local model's context (it translates idioms better with the scene). */
function cueContext(cue){
  if(!cue)return '';
  return st.cues.slice(Math.max(0,cue.i-3),cue.i+4).filter(c=>c!==cue).map(c=>c.text.replace(/\n/g,' ')).join('\n');
}
function hideSelbar(){$('selbar').hidden=true;}
function showSelbar(){
  const sel=subSelection();
  if(!sel){hideSelbar();return;}
  const bar=$('selbar'),r=sel.range.getBoundingClientRect();
  bar.hidden=false;
  const w=bar.offsetWidth,h=bar.offsetHeight;
  bar.style.left=Math.min(innerWidth-w-10,Math.max(10,(r.left+r.right)/2-w/2))+'px';
  let top=r.top-h-10;if(top<10)top=r.bottom+10;
  bar.style.top=top+'px';
}
function resumeAfterSelection(){if(selPaused){selPaused=false;send({cmd:'play'});}}
document.addEventListener('mousedown',(e)=>{
  if(e.target.closest('#selbar,#trpop,#askpop'))return;
  hideSelbar();
  // Clicking the picture plays/pauses by itself, so closing here doesn't also resume.
  if(!$('trpop').hidden)closeTranslation(!e.target.closest('#hit'));
  selecting=e.button===0&&!!e.target.closest(SEL_AREAS);
});
document.addEventListener('mousemove',(e)=>{
  // Hold the line still while it's being selected, or it may change under the pointer.
  if(selecting&&(e.buttons&1)&&!st.paused&&getSelection().toString()){send({cmd:'pause'});selPaused=true;}
});
document.addEventListener('mouseup',()=>{if(!selecting)return;selecting=false;setTimeout(()=>{if(subSelection()){hidePop();showSelbar();}},0);});
document.addEventListener('selectionchange',()=>{if(!selecting&&!$('selbar').hidden&&!subSelection())hideSelbar();});
$('selbar').addEventListener('mousedown',(e)=>e.preventDefault());
$('selbar').addEventListener('click',(e)=>{
  const b=e.target.closest('[data-s]');if(!b)return;
  const sel=subSelection();if(!sel){hideSelbar();return;}
  if(b.dataset.s==='copy'){navigator.clipboard.writeText(sel.text).catch(()=>{});osd('Copied');hideSelbar();getSelection().removeAllRanges();resumeAfterSelection();return;}
  hideSelbar();
  if(b.dataset.s==='ask'){askSelection(sel);return;}
  translateSelection(sel);
});
const ENGINE_NAMES={llm:'Gemma (on this Mac)',cloud:'Google Cloud',google:'Google (free)'};
let trTok=0;
async function translateSelection(sel){
  let cfg=null;try{cfg=await api('translate.config',{});}catch(e){}
  if(!cfg||cfg.engine==='google-web'){
    const tl=cfg?({'zh-Hans':'zh-CN','zh-Hant':'zh-TW'}[cfg.to]||cfg.to):'en';
    send({cmd:'open',url:'https://translate.google.com/?sl=auto&tl='+tl+'&op=translate&text='+encodeURIComponent(sel.text)});return;
  }
  if(!st.paused){send({cmd:'pause'});selPaused=true;}
  applyDark();
  const P=$('trpop'),context=cueContext(sel.cue);
  P.innerHTML=`<div class="p-head"><b class="tr-title">Translation</b><select class="tr-engine" title="Translate with">${Object.entries(ENGINE_NAMES).map(([k,v])=>`<option value="${k}"${k===cfg.engine?' selected':''}>${v}</option>`).join('')}</select><button class="p-close" data-t="close" title="Close (Esc)">×</button></div>
    <div class="tr-src">${esc(sel.text)}</div><div class="tr-out busy" aria-live="polite"></div><div class="tr-note"></div>
    <div class="p-actions"><button data-t="copy">Copy translation</button><button data-t="copysrc">Copy original</button><button data-t="ask">Ask</button></div>`;
  P.hidden=false;
  const r=sel.range.getBoundingClientRect(),place=()=>{
    const w=P.offsetWidth,h=P.offsetHeight;
    P.style.left=Math.min(innerWidth-w-12,Math.max(12,(r.left+r.right)/2-w/2))+'px';
    let top=r.top-h-14;if(top<12)top=Math.min(innerHeight-h-12,r.bottom+14);
    P.style.top=Math.max(12,top)+'px';
  };
  place();
  let result='';
  const run=async()=>{
    const engine=P.querySelector('.tr-engine').value,tok=++trTok,out=P.querySelector('.tr-out');
    result='';out.classList.add('busy');P.querySelector('.tr-note').textContent='';
    out.textContent=engine==='llm'&&!cfg.running?'Loading the model… (the first time takes a little while)':'Translating…';place();
    try{
      const res=await api('translate',{text:sel.text,engine,context});
      if(tok!==trTok)return;
      result=res.text;out.classList.remove('busy');out.textContent=res.text;
      if(engine==='llm')cfg.running=true;
      P.querySelector('.tr-note').textContent=`${ENGINE_NAMES[engine]}${res.model?' ('+res.model+')':''} · ${cfg.languages[res.from]||res.from||''} → ${cfg.languages[res.to||cfg.to]||res.to||cfg.to}${context&&engine==='llm'?' · with the lines around it as context':''}${res.note?' · '+res.note:''}`;
    }catch(e){if(tok!==trTok)return;out.classList.remove('busy');out.textContent=e.message;}
    place();
  };
  P.querySelector('.tr-engine').onchange=run;
  P.onclick=(e)=>{
    const b=e.target.closest('[data-t]');if(!b)return;
    if(b.dataset.t==='close')closeTranslation();
    if(b.dataset.t==='ask')askSelection(sel,result);
    if(b.dataset.t==='copy'&&result){navigator.clipboard.writeText(result).catch(()=>{});osd('Copied translation');}
    if(b.dataset.t==='copysrc'){navigator.clipboard.writeText(sel.text).catch(()=>{});osd('Copied');}
  };
  run();
}
// ---------- asking about a word or a line (ask.js) ----------
let askPaused=false;
/** A word is asked about within its line; a sentence with the lines around it. */
function askSelection(sel,translation=''){
  const kind=KotobaAsk.kindOf(sel.text),line=sel.cue?sel.cue.text.replace(/\n/g,' '):'';
  const context=kind==='word'?line:[line,cueContext(sel.cue)].filter(Boolean).join('\n');
  openAsk({text:sel.text,kind,context,lang:st.lang,translation});
}
function openAsk(o){
  // The video stays paused until the panel is closed, whether a hover, a selection or this paused it.
  askPaused=askPaused||!st.paused||st.pausedByHover||selPaused;
  if(!st.paused)send({cmd:'pause'});
  st.pausedByHover=false;selPaused=false;
  hidePop();hideSelbar();if(!$('trpop').hidden)closeTranslation(false);
  getSelection().removeAllRanges();applyDark();
  const P=$('askpop');
  P.innerHTML='<div class="p-head"><b class="tr-title">Ask</b><button class="p-close" title="Close (Esc)">×</button></div>';
  P.querySelector('.p-close').onclick=closeAsk;P.hidden=false;
  KotobaAsk.panel(P,{...o,api,source:videoName,onClose:closeAsk});
}
function closeAsk(){
  $('askpop').hidden=true;$('askpop').innerHTML='';
  if(askPaused){askPaused=false;send({cmd:'play'});}
}

function closeTranslation(resume=true){
  trTok++;$('trpop').hidden=true;
  if(resume)resumeAfterSelection();else selPaused=false;
}
function lineJump(dir){
  const t=st.t+st.delay;
  if(!st.cues.length)return send({cmd:'seekBy',t:dir*5});
  let target;
  if(dir<0){const cur=cueAt(st.cues,t);const before=st.cues.filter(c=>c.start<(cur?cur.start:t)-0.05);target=cur&&t-cur.start>1.2?cur:before[before.length-1];}
  else target=st.cues.find(c=>c.start>t+0.05);
  if(target){st.apCue=null;send({cmd:'seek',t:Math.max(0,target.start-st.delay+0.01)});send({cmd:'play'});}
}
function replay(){const c=cueAt(st.cues,st.t+st.delay)||st.cues.filter(c=>c.start<=st.t+st.delay).pop();if(c){st.apCue=null;send({cmd:'seek',t:Math.max(0,c.start-st.delay+0.01)});send({cmd:'play'});}}
function setAutopause(v){st.autopause=v;store.set('player.autopause',v);$('autopause').classList.toggle('on',v);osd(v?'Pause after each line: on':'Pause after each line: off');}
$('autopause').classList.toggle('on',st.autopause);
function menu(anchor,title,items){
  const m=$('menu');
  m.innerHTML=`<div class="m-title">${esc(title)}</div>`+items.map((it,n)=>it==='-'?'<hr>':it.heading?`<div class="m-head">${esc(it.heading)}</div>`:`<button data-m="${n}" class="${it.on?'on':''}">${it.on?'✓ ':''}${esc(it.label)}</button>`).join('');
  m.hidden=false;
  const r=anchor.getBoundingClientRect();
  m.style.left=Math.min(innerWidth-m.offsetWidth-10,Math.max(10,r.right-m.offsetWidth))+'px';
  m.style.top=Math.max(10,r.top-m.offsetHeight-8)+'px';
  m.onclick=(e)=>{const b=e.target.closest('[data-m]');if(!b)return;const it=items[+b.dataset.m];m.hidden=true;it.run&&it.run();};
}
document.addEventListener('mousedown',(e)=>{if(!e.target.closest('#menu')&&!e.target.closest('[data-a="subs"],[data-a="audio"],[data-a="speed"]'))$('menu').hidden=true;});
const LANGS=[['ja','日本語'],['zh','中文 / 粵語'],['ko','한국어'],['th','ไทย'],['ru','Русский'],['de','Deutsch'],['en','Other (no lookup)']];
function subsMenu(anchor){
  const key1=trackKey(st.main),key2=trackKey(st.second);
  menu(anchor,'Subtitles',[
    {heading:`Main (${KotobaHover.get()==='none'?'hover':KotobaHover.label()+' + hover'} to look up)`},
    ...st.subs.map(t=>({label:t.label,on:trackKey(t)===key1,run:()=>chooseTracks(trackKey(t),key2===trackKey(t)?'':key2)})),
    {label:'None',on:!st.main,run:()=>chooseTracks('',key2)},
    {heading:'Second line'},
    ...st.subs.filter(t=>t.kind!=='ocr').map(t=>({label:t.label,on:trackKey(t)===key2,run:()=>chooseTracks(key1,trackKey(t))})),
    {label:'None',on:!st.second,run:()=>chooseTracks(key1,'')},
    {heading:'Language of the main line'},
    ...LANGS.map(([v,l])=>({label:l,on:st.lang===v,run:()=>{st.lang=v;if(st.main)store.set('player.lang:'+trackKey(st.main),v);$('sub-main').lang=v==='zh'?'zh-Hant':v;if(st.main&&st.main.kind==='ocr'){st.cues=[];st.shown=null;renderTranscript();render(true);scanOcr();}}})),
    '-',
    {label:`Bigger (now ${Math.round(st.size*100)}%)`,run:()=>setSize(st.size+0.1)},{label:'Smaller',run:()=>setSize(st.size-0.1)},
    {label:`Later by 0.1 s (delay ${st.delay.toFixed(1)} s) — X`,run:()=>setDelay(st.delay+0.1)},{label:'Earlier by 0.1 s — Z',run:()=>setDelay(st.delay-0.1)},
    {label:st.popStay?'✓ Keep dictionary popup open until ×':'Keep dictionary popup open until ×',run:()=>{st.popStay=!st.popStay;store.set('player.popStay',st.popStay);osd(st.popStay?'Popup stays until ×':'Popup closes by itself');}},
    {label:st.hoverPause?'✓ Pause while hovering subtitles':'Pause while hovering subtitles',run:()=>{st.hoverPause=!st.hoverPause;store.set('player.hoverPause',st.hoverPause);}},
  ]);
}
function setSize(v){st.size=Math.max(0.5,Math.min(2.5,+v.toFixed(2)));store.set('player.size',st.size);document.documentElement.style.setProperty('--sub-size',st.size);osd('Subtitles '+Math.round(st.size*100)+'%');}
function setDelay(v){st.delay=Math.round(v*10)/10;osd('Subtitle delay '+st.delay.toFixed(1)+' s');render(true);}
const SPEEDS=[0.5,0.75,0.85,1,1.1,1.25,1.5,2];
function setSpeed(v){send({cmd:'speed',v});osd(v+'×');}
function stepSpeed(dir){const i=SPEEDS.findIndex(s=>s>=st.speed-0.001);setSpeed(SPEEDS[Math.max(0,Math.min(SPEEDS.length-1,(i<0?3:i)+dir))]);}
$('bar').addEventListener('click',(e)=>{
  const b=e.target.closest('[data-a]');if(!b)return;
  const a=b.dataset.a;
  if(a==='toggle')send({cmd:'toggle'});
  if(a==='prev')lineJump(-1);
  if(a==='next')lineJump(1);
  if(a==='replay')replay();
  if(a==='autopause')setAutopause(!st.autopause);
  if(a==='subs')subsMenu(b);
  if(a==='audio')menu(b,'Audio',st.audio.map(t=>({label:[t.title,t.lang].filter(Boolean).join(' · ')||'Track '+t.id,on:t.selected,run:()=>{send({cmd:'audio',id:t.id});st.audio.forEach(x=>x.selected=x===t);}})));
  if(a==='speed')menu(b,'Speed',SPEEDS.map(v=>({label:v+'×',on:Math.abs(v-st.speed)<0.001,run:()=>setSpeed(v)})));
  if(a==='transcript')toggleTranscript();
  if(a==='fullscreen')send({cmd:'fullscreen'});
  if(a==='sentence')saveSentence();
});
/**
 * A sentence card from the line on screen: the line on the front with a still of the scene, the second subtitle line
 * (e.g. English) on the back, and the episode and time as its note. No audio, to keep cards small.
 */
async function saveSentence(){
  const t=st.t+st.delay;
  const cue=cueAt(st.cues,t)||st.cues.filter(c=>c.start<=t).pop();
  if(!cue){osd('No subtitle line here');return;}
  const second=st.cues2&&st.cues2.length?(cueAt(st.cues2,cue.start+0.05)||cueAt(st.cues2,t)):null;
  osd('Saving sentence…');
  let image='';
  try{image=(await api('video.still',{path:videoPath,time:Math.max(0,(cue.start+cue.end)/2-st.delay)})).image;}catch(e){}
  try{
    await api('item.save',{folder_id:store.get('player.folder',1),kind:'sentence',headword:cue.text.replace(/\n/g,' '),back:second?second.text.replace(/\n/g,' '):'',
      note:`${showTitle} · ${fmt(cue.start)}`,image,review:true});
    osd('Saved sentence'+(image?' with a still':''));
  }catch(e){osd(e.message);}
}
$('transcript').addEventListener('click',(e)=>{
  if(e.target.closest('[data-a="transcript"]'))toggleTranscript();
  if(e.target.closest('[data-a="known"]'))episodeKnown();
});
// ---------- known words ----------
// The main window's "Track known words" setting (same origin, so the same saved settings).
function knownOn(){try{return JSON.parse(localStorage.getItem('settings')||'{}').known_words!==false;}catch(e){return true;}}
function paintKnown(b,k){b.classList.toggle('on',!!k.known);b.title=k.how==='card'?'Known (a learned card)':k.known?'Marked known — click to unmark':'Mark as known';}
/** How much of this episode's subtitles you'd know, and its most frequent new words, in the transcript panel. */
let knownCues=[];
async function episodeKnown(){
  const box=$('t-known');
  if(!box.hidden){box.hidden=true;$('t-list').hidden=false;return;}
  if(!st.cues.length){osd('No subtitles');return;}
  box.hidden=false;$('t-list').hidden=true;box.innerHTML='<p class="k-note">Counting words…</p>';
  let r;
  try{r=await api('known.estimate',{text:st.cues.map(c=>c.text).join('\n'),lang:st.lang||'ja'});}
  catch(e){box.innerHTML=`<p class="k-note">${esc(e.message)}</p>`;return;}
  knownCues=r.unknown.map(u=>({text:u.word,start:st.t,end:st.t}));
  const render=()=>{
    box.innerHTML=`<div class="k-top"><b>${r.pct}%</b><span>of this episode’s words are known<small>${r.known.toLocaleString()} of ${r.tokens.toLocaleString()} · ${r.unknownUnique.toLocaleString()} new words</small></span></div>
      <div class="k-bar"><i style="width:${Math.min(100,r.pct)}%"></i></div>
      <p class="k-note">Most frequent new words. Hover one to look it up; ✓ if you know it.</p>
      ${r.unknown.map((u,i)=>`<div class="k-row${u.done?' done':''}"><span class="t-text k-word" data-cue="k${i}">${chars(u.word,'ch')}</span><small>×${u.count}</small><button class="p-known${u.done?' on':''}" data-k="${i}">✓</button></div>`).join('')}
      <p class="k-note">An estimate: words are counted by dictionary form; names count as unknown.</p>`;
  };
  box.onclick=async(e)=>{
    const b=e.target.closest('[data-k]');if(!b)return;
    const u=r.unknown[+b.dataset.k];u.done=!u.done;
    try{await api('known.set',{word:u.word,lang:st.lang||'ja',known:u.done});}catch(err){osd(err.message);return;}
    r.known+=u.done?u.count:-u.count;r.unknownUnique+=u.done?-1:1;r.pct=r.tokens?Math.round(r.known*1000/r.tokens)/10:0;render();
  };
  render();
}
function toggleTranscript(){$('transcript').hidden=!$('transcript').hidden;document.body.classList.toggle('with-transcript',!$('transcript').hidden);markTranscript(st.shown);}

// Clicking the picture plays/pauses; double-click is full screen.
$('hit').addEventListener('click',()=>{if(!pop.el.hidden){hidePop();resumeAfterHover();return;}send({cmd:'toggle'});});
$('hit').addEventListener('dblclick',()=>send({cmd:'fullscreen'}));

// The control bar shows on movement and hides while playing.
let idleT=0;
function wake(){document.body.classList.remove('idle');clearTimeout(idleT);idleT=setTimeout(()=>{if(!st.paused&&!$('bar').matches(':hover')&&$('menu').hidden)document.body.classList.add('idle');},2400);}
document.addEventListener('mousemove',wake);wake();

send({cmd:'ready'});

document.addEventListener('keydown',(e)=>{
  if(e.target.tagName==='INPUT'&&e.target.type!=='range'||e.target.tagName==='SELECT')return;
  // ⌘C copies a selected line (C alone saves a sentence card).
  if(e.metaKey||e.ctrlKey){
    const sel=(e.key==='c'||e.key==='C')&&subSelection();
    if(sel){e.preventDefault();navigator.clipboard.writeText(sel.text).catch(()=>{});osd('Copied');}
    return;
  }
  if(e.key==='Escape'&&!$('askpop').hidden){e.preventDefault();closeAsk();return;}
  if(e.key==='Escape'&&(!$('trpop').hidden||!$('selbar').hidden)){e.preventDefault();hideSelbar();if(!$('trpop').hidden)closeTranslation();else resumeAfterSelection();getSelection().removeAllRanges();return;}
  const k=e.key.length===1?e.key.toLowerCase():e.key;
  const run={' ':()=>send({cmd:'toggle'}),'ArrowLeft':()=>send({cmd:'seekBy',t:e.shiftKey?-1:-5}),'ArrowRight':()=>send({cmd:'seekBy',t:e.shiftKey?1:5}),
    'ArrowUp':()=>send({cmd:'volume',v:Math.min(130,st.vol+5)}),'ArrowDown':()=>send({cmd:'volume',v:Math.max(0,st.vol-5)}),
    a:()=>lineJump(-1),d:()=>lineJump(1),s:replay,r:replay,p:()=>setAutopause(!st.autopause),f:()=>send({cmd:'fullscreen'}),m:()=>send({cmd:'mute'}),
    '[':()=>stepSpeed(-1),']':()=>stepSpeed(1),z:()=>setDelay(st.delay-0.1),x:()=>setDelay(st.delay+0.1),t:toggleTranscript,
    '=':()=>setSize(st.size+0.1),'-':()=>setSize(st.size-0.1),'.':()=>send({cmd:'frame'}),c:saveSentence,
    Escape:()=>{if(!pop.el.hidden){hidePop();resumeAfterHover();}else if(!$('menu').hidden)$('menu').hidden=true;}}[k];
  if(run){e.preventDefault();run();wake();}
});
