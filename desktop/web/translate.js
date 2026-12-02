'use strict';
/*
 * The Mac's Translate page: type or paste, and the translation follows. Claude Haiku or a local model, with the
 * register, who is speaking to whom, and any background taken into account. Choices are remembered; the text is not.
 */
(function(){
  const defaults={engine:'',from:'auto',to:'ja',register:{},speaker:'',listener:'',medium:'',auto:true,more:false,roman:{}};
  let prefs={...defaults};
  try{prefs={...defaults,...JSON.parse(localStorage.getItem('translatePage')||'{}')};}catch(e){}
  const save=()=>{try{localStorage.setItem('translatePage',JSON.stringify(prefs));}catch(e){}};

  const button=document.createElement('button');button.dataset.tab='translate';
  button.innerHTML=`<svg class="i" viewBox="0 0 24 24"><path d="M3 5.5h10M8 3.5v2M11 5.5c-1.2 4.2-4 7-7.5 8.5M5.5 9c1.3 2.3 3.2 4 5.5 5"/><path d="m12.5 20.5 4-10 4 10M14 17h5"/></svg>Translate`;
  const after=document.querySelector('.tabbar [data-tab="listen"]');
  if(after)after.after(button);else document.querySelector('.tabbar').append(button);

  const screen=document.createElement('section');screen.className='screen';screen.id='screen-translate';screen.hidden=true;
  screen.innerHTML=`<div class="head"><div class="tl-head"><h1>Translate</h1><div class="tl-engines" role="group" aria-label="Translate with"></div></div></div>
    <div class="scroll"><div class="tl">
      <div class="tl-langs"><select data-tl="from" aria-label="From"></select><button class="tl-swap" title="Swap languages" aria-label="Swap languages">⇄</button><select data-tl="to" aria-label="Into"></select></div>
      <div class="tl-row"><span class="tl-label">Register</span><div class="tl-chips" data-tl-registers></div></div>
      <div class="tl-row tl-reading" hidden><span class="tl-label">Reading</span><div class="tl-chips"><button class="chip small" data-tl-roman aria-pressed="false"></button></div></div>
      <details class="tl-more"><summary>Speaker, listener and context<span></span></summary>
        <div class="tl-fields">
          <label>Speaker<select data-tl="speaker"></select></label>
          <label>Talking to<select data-tl="listener"></select></label>
          <label>Used as<select data-tl="medium"></select></label>
          <label class="tl-context">Anything else<input data-tl="context" maxlength="600" autocomplete="off" placeholder="e.g. replying to my landlord about a late payment; “bank” means a river bank"></label>
        </div>
      </details>
      <div class="tl-panes">
        <div class="tl-pane"><textarea class="tl-source" placeholder="Type or paste text" spellcheck="false" aria-label="Text to translate"></textarea>
          <div class="tl-foot"><span class="tl-count"></span><label class="tl-auto"><input type="checkbox"> As I type</label><button class="btn small" data-tl-do="clear">Clear</button><button class="btn small primary" data-tl-do="go" title="⌘↩">Translate</button></div></div>
        <div class="tl-pane tl-out"><div class="tl-result" aria-live="polite"></div><div class="tl-roman" hidden></div>
          <div class="tl-foot"><span class="tl-meta"></span><button class="btn small" data-tl-do="copy">Copy</button><button class="btn small" data-tl-do="alternatives" title="Three other translations">Other ways</button><button class="btn small" data-tl-do="back" title="Translate it back, to check what it says">Check back</button><button class="btn small" data-tl-do="ask">Ask</button></div></div>
      </div>
      <div class="tl-extra"></div>
      <p class="tl-note tl-hint"></p>
      <p class="tl-note" data-tl-engine-note></p>
    </div></div>`;
  document.getElementById('screen-reader').after(screen);

  const q=(s)=>screen.querySelector(s);
  const field=(name)=>screen.querySelector(`[data-tl="${name}"]`);
  const act=(name)=>screen.querySelector(`[data-tl-do="${name}"]`);
  const source=q('.tl-source'),result=q('.tl-result'),meta=q('.tl-meta'),extra=q('.tl-extra');
  let cfg=null,timer=0,busy=false,queued=false,composing=false,shown=null;
  const cache=new Map();

  const engine=()=>cfg&&cfg.engines.find(e=>e.id===prefs.engine);
  const register=()=>{const id=prefs.register[prefs.to]||'auto';return cfg.registers[prefs.to].some(r=>r.id===id)?id:'auto';};
  /** Everything a request depends on; the same request is never sent twice. */
  const request=()=>({text:source.value.trim(),from:prefs.from,to:prefs.to,engine:prefs.engine,register:register(),speaker:prefs.speaker,listener:prefs.listener,medium:prefs.medium,context:field('context').value.trim()});
  const keyOf=(r)=>JSON.stringify(r);
  const htmlLang=(c)=>({yue:'zh-HK',auto:''}[c]??c);

  const options=(list,value)=>list.map(o=>`<option value="${esc(o.id)}" ${o.id===value?'selected':''}>${esc(o.label)}</option>`).join('');
  function draw(){
    const langs=(auto)=>[...(auto?[{id:'auto',label:'Detect language'}]:[]),...cfg.order.map(c=>({id:c,label:cfg.languages[c]}))];
    field('from').innerHTML=options(langs(true),prefs.from);
    field('to').innerHTML=options(langs(false),prefs.to);
    for(const k of ['speaker','listener','medium'])field(k).innerHTML=options(cfg[k+'s'],prefs[k]);
    source.maxLength=cfg.max;
    drawEngines();drawRegisters();drawRoman();drawSummary();drawFoot();
  }
  function drawEngines(){
    q('.tl-engines').innerHTML=cfg.engines.map(e=>`<button class="chip small ${e.id===prefs.engine?'on':''} ${e.ready?'':'off'}" data-engine="${e.id}" aria-pressed="${e.id===prefs.engine}" title="${esc(e.why)}">${esc(e.name)}</button>`).join('');
    q('.tl-engines').querySelectorAll('[data-engine]').forEach(b=>b.onclick=handle(async()=>{
      prefs.engine=b.dataset.engine;save();
      await refresh();// the drive may have been plugged in since the page was opened
      changed(0);
    }));
    const e=engine();
    q('[data-tl-engine-note]').textContent=!e?'':!e.ready?e.why:e.id==='api'?'Claude Haiku: what you type is sent to Anthropic, each time you pause when “As I type” is on. A phrase usually costs well under a tenth of a cent.'
      :e.id==='hymt'?'Hy-MT3 runs on this Mac and loads in about half a minute. It is made for translation only, and can take an idiom word for word: use Check back, or compare with another engine.'
      :'Gemma runs on this Mac. The first translation waits for it to load (about a minute); it unloads after 10 idle minutes.';
  }
  function drawRegisters(){
    const box=q('[data-tl-registers]'),now=register();
    box.innerHTML=cfg.registers[prefs.to].map(r=>`<button class="chip small ${r.id===now?'on':''}" data-register="${r.id}" aria-pressed="${r.id===now}">${esc(r.label)}</button>`).join('');
    box.querySelectorAll('[data-register]').forEach(b=>b.onclick=()=>{prefs.register[prefs.to]=b.dataset.register;save();drawRegisters();changed(0);});
  }
  // The reading of a Chinese, Cantonese or Thai translation, written under it when the Reading chip is on.
  const ROMANS={pinyin:'Pinyin',jyutping:'Jyutping',paiboon:'Thai romanization'};
  const romanKind=(to)=>(cfg&&cfg.romans&&cfg.romans[to])||'';
  const romanBox=q('.tl-roman'),romanCache=new Map();
  let romanSeq=0;
  function drawRoman(){
    const kind=romanKind(prefs.to),row=q('.tl-reading'),chip=q('[data-tl-roman]');
    row.hidden=!kind;
    if(!kind)return;
    const on=!!prefs.roman[kind];
    chip.textContent=ROMANS[kind];chip.classList.toggle('on',on);chip.setAttribute('aria-pressed',on);
    chip.title=on?'Hide the reading under the translation':'Show the reading under the translation';
  }
  q('[data-tl-roman]').onclick=()=>{
    const kind=romanKind(prefs.to);if(!kind)return;
    prefs.roman[kind]=!prefs.roman[kind];save();drawRoman();readings();
  };
  const romanHtml=(kind,text)=>{
    const h=esc(text);
    return kind==='jyutping'?h.replace(/[a-z]+[1-6]/gi,(m)=>`<span class="tn t${m.slice(-1)}">${m}</span>`):h;// the tone colours used in Listening
  };
  /** Writes the reading of the translation on show, asking for it once per text. */
  async function readings(){
    const seq=++romanSeq,kind=shown?romanKind(shown.r.to):'';
    romanBox.classList.remove('failed','waiting');
    if(!kind||!prefs.roman[kind]){romanBox.hidden=true;romanBox.textContent='';return;}
    const text=shown.r.text,key=[kind,prefs.engine,text].join('\n');
    romanBox.hidden=false;
    if(romanCache.has(key)){romanBox.innerHTML=romanHtml(kind,romanCache.get(key));return;}
    romanBox.classList.add('waiting');romanBox.textContent=`Adding ${ROMANS[kind]}…`;
    try{
      const out=await api('phrase',{mode:'roman',text,to:shown.r.to,engine:prefs.engine});
      romanCache.set(key,out.text);if(romanCache.size>60)romanCache.delete(romanCache.keys().next().value);
      if(seq!==romanSeq)return;
      romanBox.classList.remove('waiting');romanBox.innerHTML=romanHtml(kind,out.text);
    }catch(e){
      if(seq!==romanSeq)return;
      romanBox.classList.remove('waiting');romanBox.classList.add('failed');romanBox.textContent=e.message;
    }
  }
  /** What is set under "more", so it isn't forgotten while the panel is closed. */
  function drawSummary(){
    const on=['speaker','listener','medium'].filter(k=>prefs[k]).map(k=>(cfg[k+'s'].find(o=>o.id===prefs[k])||{}).label);
    if(field('context').value.trim())on.push('context');
    q('.tl-more summary span').textContent=on.length?' · '+on.join(' · '):'';
  }
  /** The buttons act on a translation of exactly what is in the boxes now. */
  function drawFoot(){
    const current=!!(cfg&&shown&&shown.key===keyOf(request()));
    for(const a of ['copy','back','ask'])act(a).disabled=!current;
    act('alternatives').disabled=!current||prefs.engine==='hymt';
    act('ask').hidden=!window.__askAbout;
    act('go').hidden=prefs.auto;
    q('.tl-count').textContent=source.value?`${source.value.length}${cfg?' / '+cfg.max:''}`:'';
    q('.tl-out').classList.toggle('stale',!!shown&&!current);
  }
  function empty(){shown=null;readings();result.textContent='';result.classList.remove('failed','waiting');meta.textContent='';extra.replaceChildren();}
  function show(r,key){
    shown={r,key};
    result.classList.remove('failed','waiting');result.lang=htmlLang(r.to);result.dataset.lang=r.to;result.textContent=r.text;
    const parts=[`${(r.ms/1000).toFixed(1)} s`];
    // Named only where the script settles it; other guesses would often be wrong.
    if(prefs.from==='auto'&&['ja','ko','th'].includes(r.from))parts.unshift(cfg.languages[r.from]);
    if(r.cost!==undefined)parts.push('about $'+r.cost.toFixed(4));
    if(r.note)parts.push(r.note);
    meta.textContent=parts.join(' · ');
    readings();
  }
  const waiting=(e)=>e&&e.id!=='api'&&!e.running?`Loading ${e.name}… (the first time takes a while)`:'Translating…';

  /** Something the translation depends on changed: translate after a pause (or at once), if it should follow along. */
  function changed(delay){
    clearTimeout(timer);
    if(!cfg)return;
    drawSummary();
    const r=request(),key=keyOf(r);
    if(!r.text){empty();drawFoot();return;}
    if(shown&&shown.key!==key)extra.replaceChildren();
    if(cache.has(key)){show(cache.get(key),key);drawFoot();return;}
    drawFoot();
    // Typing waits for a pause: shorter for Haiku, longer for the models on this Mac.
    if(prefs.auto&&!composing)timer=setTimeout(run,delay??(prefs.engine==='api'?600:900));
  }
  /** One request at a time; whatever the boxes hold when it comes back is translated next. */
  async function run(){
    clearTimeout(timer);
    if(!cfg||composing)return;
    const r=request(),key=keyOf(r);
    if(!r.text){empty();drawFoot();return;}
    if(cache.has(key)){show(cache.get(key),key);drawFoot();return;}
    if(busy){queued=true;return;}
    busy=true;
    meta.textContent=waiting(engine());result.classList.add('waiting');
    try{
      const out=await api('phrase',r);
      cache.set(key,out);if(cache.size>60)cache.delete(cache.keys().next().value);
      const e=cfg.engines.find(x=>x.id===r.engine);
      if(e&&r.engine!=='api')cfg.engines.forEach(x=>{if(x.id!=='api')x.running=x===e;});// one local model at a time
      // An answer to older text still shows (dimmed) while the newer one is on its way.
      if(source.value.trim()){show(out,key);if(key!==keyOf(request())&&prefs.auto)queued=true;}
    }catch(e){
      if(key===keyOf(request())){shown=null;readings();meta.textContent='';result.classList.add('failed');result.textContent=e.message;}
      else if(prefs.auto)queued=true;
    }finally{
      busy=false;result.classList.remove('waiting');drawFoot();
      // A pause still being waited out will run by itself.
      if(queued){queued=false;changed(250);}
    }
  }

  /** A block under the two panes: other ways to say it, or the translation put back. */
  async function more(kind){
    const from=shown,base=request();if(!from)return;
    if(kind==='back'&&!from.r.from){toast('Choose the source language to check back');return;}
    let box=extra.querySelector(`[data-kind="${kind}"]`);
    if(!box){box=document.createElement('div');box.className='tl-card';box.dataset.kind=kind;extra.append(box);}
    const title=kind==='back'?`Back into ${cfg.languages[from.r.from]||from.r.from}`:'Other ways to say it';
    box.innerHTML=`<b>${esc(title)}</b><div class="tl-card-text waiting">${esc(waiting(engine()))}</div>`;
    const text=box.querySelector('.tl-card-text');
    const button=act(kind);button.disabled=true;
    try{
      const out=await api('phrase',kind==='back'?{engine:base.engine,text:from.r.text,from:from.r.to,to:from.r.from,mode:'back'}:{...base,mode:'alternatives',translation:from.r.text});
      const into=kind==='back'?out.to:from.r.to;
      text.classList.remove('waiting');text.lang=htmlLang(into);text.dataset.lang=into;text.textContent=out.text;
    }catch(e){text.classList.remove('waiting');text.classList.add('failed');text.textContent=e.message;}
    finally{drawFoot();}
  }

  source.addEventListener('input',()=>changed());
  source.addEventListener('compositionstart',()=>{composing=true;clearTimeout(timer);});
  // Japanese, Chinese and Korean input: wait until the characters are confirmed.
  source.addEventListener('compositionend',()=>{composing=false;changed();});
  screen.addEventListener('keydown',(e)=>{
    if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing){e.preventDefault();run();}
    // Escape closes a dictionary popup; other typing here must not reach the app's own shortcuts.
    if(e.key==='Escape'&&!e.isComposing){closePopups();return;}
    if(e.target.matches('textarea,input')&&!e.metaKey)e.stopPropagation();
  });
  for(const k of ['from','to','speaker','listener','medium'])field(k).onchange=(e)=>{
    prefs[k]=e.target.value;save();if(k==='to'){drawRegisters();drawRoman();}changed(0);
  };
  field('context').addEventListener('input',()=>changed(900));
  const details=q('.tl-more');details.open=prefs.more;details.addEventListener('toggle',()=>{prefs.more=details.open;save();});
  const auto=q('.tl-auto input');auto.checked=prefs.auto;auto.onchange=()=>{prefs.auto=auto.checked;save();changed(0);drawFoot();};
  q('.tl-swap').onclick=()=>{
    if(!cfg)return;
    const from=prefs.from!=='auto'?prefs.from:shown?shown.r.from:'';
    if(!from||!cfg.languages[from]){toast('Choose the source language first');return;}
    if(shown&&source.value.trim())source.value=shown.r.text.slice(0,cfg.max);
    prefs.from=prefs.to;prefs.to=from;save();empty();draw();changed(0);
  };
  act('clear').onclick=()=>{source.value='';changed();source.focus();};
  act('go').onclick=()=>run();
  act('copy').onclick=()=>{if(shown){Kotoba.copy(shown.r.text);toast('Copied');}};
  act('alternatives').onclick=()=>more('alternatives');
  act('back').onclick=()=>more('back');
  act('ask').onclick=()=>{if(shown)window.__askAbout({text:source.value.trim(),translation:shown.r.text,lang:shown.r.from,source:'the Translate page'});};

  // ---------- dictionary popups: on the text typed, the translation and the cards under them ----------
  const LOOKABLE='.tl-source,.tl-result:not(.failed),.tl-card-text:not(.waiting):not(.failed)';
  /** Scripts that put spaces between words: a lookup starts at the start of the word. */
  const SPACED=/[\p{Script=Hangul}\p{Script=Latin}\p{Script=Cyrillic}\p{M}\p{N}]/u;
  const WRAPPING=['fontFamily','fontSize','fontWeight','fontStyle','fontStretch','fontVariant','fontKerning','letterSpacing','wordSpacing','lineHeight','textIndent','textTransform','textAlign','tabSize','whiteSpace','wordBreak','overflowWrap','lineBreak','paddingTop','paddingRight','paddingBottom','paddingLeft','direction'];
  /** The character of a text node under a point: its position and box, or null between and after the lines. */
  function charAt(node,x,y){
    const s=node.nodeValue,range=document.createRange();
    for(let i=0,n=0;i<s.length;i+=n){
      n=s.codePointAt(i)>0xffff?2:1;
      range.setStart(node,i);range.setEnd(node,i+n);
      for(const r of range.getClientRects())if(x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom)return {i,rect:r};
    }
    return null;
  }
  /** A text box gives no positions for its characters, so a hidden copy laid exactly over it is measured instead. */
  function charInBox(box,x,y){
    const style=getComputedStyle(box),at=box.getBoundingClientRect(),copy=document.createElement('div');
    for(const p of WRAPPING)copy.style[p]=style[p];
    Object.assign(copy.style,{position:'fixed',visibility:'hidden',pointerEvents:'none',boxSizing:'border-box',margin:'0',
      left:(at.left+box.clientLeft-box.scrollLeft)+'px',top:(at.top+box.clientTop-box.scrollTop)+'px',width:box.clientWidth+'px'});
    copy.lang=box.lang;copy.textContent=box.value;
    document.body.append(copy);
    const hit=copy.firstChild?charAt(copy.firstChild,x,y):null;
    copy.remove();
    return hit;
  }
  /** The sentence around a position, for the popup's Sentence and Ask buttons. */
  function sentenceAt(s,at){
    const ends=/[。！？!?\n]|\.(?=\s|$)/g;let start=0,end=s.length,m;
    while((m=ends.exec(s))){if(m.index>=at){end=m.index+1;break;}start=m.index+1;}
    return s.slice(start,end).trim().slice(0,300);
  }
  /** The dictionaries to try first: the language of that box, unless the word is plainly in other letters. */
  function dictLang(el,word){
    let lang=el===source?(prefs.from!=='auto'?prefs.from:''):el.dataset.lang||'';
    if(!lang&&/[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Cyrillic}]/u.test(word))lang=textLang(el===source?source.value:el.textContent);
    if(/^(zh|yue)/.test(lang))lang='zh';
    if(/^\p{Script=Latin}/u.test(word)&&!['de','en'].includes(lang))return '';
    return ['ja','ko','zh','th','ru','de','en'].includes(lang)?lang:'';
  }
  /** The word under a point of one of the page's texts: what to look up from there, or null. */
  function wordAt(x,y){
    // Something lying over the text (a popup, an entry page) means the pointer isn't on it.
    const el=document.elementFromPoint(x,y)?.closest(LOOKABLE);
    if(!el||!screen.contains(el))return null;
    const node=el===source?null:el.firstChild;
    const hit=el===source?charInBox(el,x,y):node&&node.nodeType===3?charAt(node,x,y):null;
    if(!hit)return null;
    const s=el===source?el.value:node.nodeValue;
    let at=hit.i;
    if(!/[\p{L}\p{M}\p{N}]/u.test(String.fromCodePoint(s.codePointAt(at))))return null;
    if(SPACED.test(s[at]))while(at>0&&SPACED.test(s[at-1]))at--;
    const text=s.slice(at,at+30).split('\n')[0].trim();
    return {el,at,text,rect:hit.rect,context:sentenceAt(s,at),lang:dictLang(el,text)};
  }
  const closePopups=()=>sheetStack.filter(x=>x.sheet.classList.contains('floating')).forEach(x=>closeSheet(x));
  let point=null,hovered='',hoverTimer=0,asked=0;
  async function popup(w){
    const turn=++asked;
    const found=await api('lookup',{text:w.text,lang:w.lang});
    // Nothing for a space between dictionaries, or once the pointer has moved on to another word.
    if(turn!==asked||screen.hidden||!found.items.length)return;
    closePopups();
    await lookupSheet(w.text,{context:w.context},{result:found,lang:w.lang,anchor:w.rect});
  }
  const stopHover=()=>{clearTimeout(hoverTimer);hovered='';};
  function hover(wait){
    clearTimeout(hoverTimer);
    hoverTimer=setTimeout(handle(async()=>{
      if(!point||screen.hidden||composing||sheetStack.some(x=>!x.sheet.classList.contains('floating')))return;
      const w=wordAt(point.x,point.y);if(!w){hovered='';return;}
      const id=[w.el.className,w.at,w.text].join('|');
      if(id===hovered)return;
      hovered=id;await popup(w);
    }),wait);
  }
  if(window.KotobaHover){
    screen.addEventListener('mousemove',(e)=>{
      point={x:e.clientX,y:e.clientY};
      // A held button is a selection being dragged.
      if(!e.buttons&&KotobaHover.matches(e))hover(150);else stopHover();
    });
    screen.addEventListener('mouseleave',()=>{point=null;clearTimeout(hoverTimer);});
    // Pressing the key over a word works without moving. Another key straight after means it was typing (a capital).
    document.addEventListener('keydown',(e)=>{
      if(screen.hidden)return;
      if(!KotobaHover.isKey(e))clearTimeout(hoverTimer);else if(!e.repeat&&point)hover(250);
    },true);
    document.addEventListener('keyup',(e)=>{if(KotobaHover.isKey(e))stopHover();},true);
    // Settings › Reading › Click a word to look it up, for the translations (a click in the text box places the cursor).
    screen.addEventListener('click',handle(async(e)=>{
      if(!KotobaHover.clickLookup()||e.target===source||String(getSelection()))return;
      const w=wordAt(e.clientX,e.clientY);if(w)await popup(w);
    }));
  }
  // Selecting in the text box brings up the same bar (Look up, Copy, Save…) as selecting in the translation.
  const picked=()=>setTimeout(()=>{
    const text=source.value.slice(source.selectionStart,source.selectionEnd).trim();
    if(text&&document.activeElement===source){selection={text,doc:document,opts:{},context:sentenceAt(source.value,source.selectionStart),box:source};showSelbar();}
    else dropPicked();
  });
  function dropPicked(){if(selection.box===source){selection={text:'',doc:null,opts:null};hideSelbar();}}
  for(const type of ['select','mouseup','keyup','input'])source.addEventListener(type,picked);
  source.addEventListener('blur',dropPicked);

  async function refresh(){
    cfg=await api('phrase.config',{});
    // The first time: Haiku if there is a key, else whichever local model is there.
    if(!cfg.engines.some(e=>e.id===prefs.engine))prefs.engine=(cfg.engines.find(e=>e.ready)||cfg.engines[0]).id;
    if(!cfg.languages[prefs.to])prefs.to='ja';
    if(prefs.from!=='auto'&&!cfg.languages[prefs.from])prefs.from='auto';
    draw();
    const key=window.KotobaHover&&KotobaHover.get()!=='none'?`Hold ${KotobaHover.label()} and hover`:'Hover';
    q('.tl-hint').textContent=`${key} over a word, in either box, for its dictionary entry; or select text and choose Look up.`;
  }
  async function open(){
    showTab('translate');
    await refresh();
    source.focus();
    // Text typed before a key was added or the drive plugged in.
    if(source.value.trim()&&!shown)changed(0);
  }
  button.onclick=handle(open);
  window.openTranslate=handle(async(text)=>{await open();if(text){source.value=String(text).slice(0,cfg.max);changed(0);}});
})();
