'use strict';
/*
 * Hanja converter: Korean text in mixed script (國漢文). The server (Library.hanjaText) cuts the text into words and
 * gives each Sino-Korean word its homographs' hanja from the Korean dictionaries, most likely first (KRDICT's ⭐).
 * Uncertain picks are underlined; tapping a word lists the homographs with a short gloss. A pick is kept per word
 * (its dictionary form) for later texts. On the Mac, Local model asks the translator's Gemma to pick each ambiguous
 * word's homograph from its sentence (hanja.llm; tools/hanja_bench: F1 93% → 97%, ~0.5 s a word).
 * Names stay in hangul everywhere in a text: found by rule (hanja.names: 박성훈 → 성훈 too), by the local model
 * (hanja.llmNames), or marked in a word's popup (kept in hanja.names).
 */
(function(){
  const store={get(k,d){try{const v=localStorage.getItem(k);return v===null?d:JSON.parse(v);}catch(e){return d;}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch(e){}}};
  const opts=()=>Object.assign({single:false,mode:'mixed'},store.get('hanja.opts',{}));
  const prefs=()=>store.get('hanja.prefs',{});// base → the hanja picked ('' = keep hangul)
  const desktop=()=>document.documentElement.classList.contains('desktop');
  const modelOn=()=>desktop()&&!!opts().llm;
  const modelCache=new Map();// sentence + word → the model's pick, for this session

  const userNames=()=>store.get('hanja.names',[]),notNames=()=>store.get('hanja.notNames',[]);
  /** Marks the pieces that are (part of) a name: a word starting with one of the text's names or one you marked. */
  function mark(parts,found){
    const not=new Set(notNames()),names=[...new Set([...(found||[]),...userNames()])].filter(n=>!not.has(n)).sort((a,b)=>b.length-a.length);
    const text=parts.map(p=>p.t).join(''),spans=[],re=/[가-힣]+/g;let m;
    while((m=re.exec(text))){const n=names.find(n=>m[0].startsWith(n));if(n)spans.push([m.index,m.index+n.length]);}
    let at=0;
    for(const p of parts){const end=at+p.t.length;p.name=spans.some(([a,b])=>a<end&&b>at);at=end;}
    return parts;
  }
  const hangulOnly=p=>({h:p.t,n:0,hanja:''});

  /** The option shown for a piece: the user's pick for this word, else the dictionary's most likely one. */
  function chosen(p,o,pr){
    if(!p.options)return null;
    if(p.user!=null)return p.options[p.user];
    if(p.name)return hangulOnly(p);
    const want=pr[p.base];
    if(want!=null){const i=p.options.findIndex(x=>x.hanja===want);if(i>=0)return p.options[i];}
    // The local model read the sentence: its pick stands, one-syllable words included (할 수 → 수 stays, 세 時 → 時).
    if(o.llm&&p.model!=null&&p.model>=0)return p.options[p.model];
    if(o.llm&&p.model===-2)return hangulOnly(p);// a name in this text (민수, not 閔粹)
    const c=p.options[p.pick];
    // One-syllable words (수, 이, 세, 권) are mostly guesses, so they keep their hangul unless switched on; 對해, 爲해 still convert.
    return !o.single&&!p.suffix&&Array.from(p.base).length===1?p.options.find(x=>x.n===0)||hangulOnly(p):c;
  }
  /** 工夫했어요 over 공부했어요 → runs of [shown, hangul it replaces] (hangul '' where they agree). */
  function runs(h,t){
    const a=Array.from(h),b=Array.from(t),out=[];
    for(let i=0;i<a.length;i++){
      const diff=a[i]!==b[i],last=out[out.length-1];
      if(last&&last.diff===diff){last.h+=a[i];last.t+=b[i]||'';}else out.push({diff,h:a[i],t:b[i]||''});
    }
    return out;
  }
  function show(p,c,mode){
    const h=c?c.h:p.t;
    if(mode==='mixed'||!c||!c.n)return esc(h);
    return runs(h,p.t).map(r=>!r.diff?esc(r.h):mode==='ruby'?`<ruby>${esc(r.h)}<rt>${esc(r.t)}</rt></ruby>`:`${esc(r.h)}(${esc(r.t)})`).join('');
  }
  function plain(p,c,mode){
    const h=c?c.h:p.t;
    if(mode==='mixed'||!c||!c.n)return h;
    return runs(h,p.t).map(r=>r.diff?`${r.h}(${r.t})`:r.h).join('');
  }

  const unsureOf=(p,pr)=>!p.sure&&!p.name&&p.user==null&&pr[p.base]==null&&p.model==null;
  /** The text's sentences, each with its words that have more than one option (the ones worth asking about). */
  function sentencesOf(parts){
    const out=[];let cur={text:'',words:[]};
    for(const p of parts){
      cur.text+=p.t;
      if(p.options&&p.options.length>1)cur.words.push(p);
      if(!p.options&&/[.!?。！？\n]/.test(p.t)){out.push(cur);cur={text:'',words:[]};}
    }
    if(cur.text.trim())out.push(cur);
    return out.filter(x=>x.words.length);
  }
  /**
   * Asks the local model about every ambiguous word the user hasn't picked, a sentence at a time; p.model = its pick.
   * live() false stops it (a new text, a closed page); step(done,total) after each sentence. Mac only.
   */
  async function refine(parts,{live=()=>true,step=()=>{}}={}){
    const pr=prefs(),todo=sentencesOf(parts);let done=0;
    for(const sen of todo){
      if(!live())return false;
      const text=sen.text.trim(),ask=[];
      for(const p of sen.words){
        if(p.name||p.user!=null||p.model!=null||pr[p.base]!=null)continue;// p.model: already asked (or saved)
        const key=text+'\u0001'+p.t+'\u0001'+p.base;
        if(modelCache.has(key))p.model=modelCache.get(key);else ask.push([p,key]);
      }
      if(ask.length){
        const r=await api('hanja.llm',{text,words:ask.map(([p])=>({t:p.t,base:p.base,options:p.options.map(x=>({hanja:x.hanja,n:x.n,gloss:x.gloss,stars:x.stars}))}))});
        ask.forEach(([p,key],i)=>{p.model=r.picks[i];modelCache.set(key,r.picks[i]);});
      }
      step(++done,todo.length);
    }
    return true;
  }
  window.hanjaRefine=refine;window.hanjaModelOn=modelOn;window.hanjaMark=mark;
  window.hanjaForget=()=>modelCache.clear();// a redo asks the model afresh
  /** Parts as the reader saves them: what showing them needs, with the glosses only where the model hasn't picked yet. */
  window.hanjaSlim=parts=>parts.map(p=>{
    if(!p.options)return {t:p.t};
    const q={t:p.t,base:p.base,pick:p.pick,sure:p.sure};if(p.suffix)q.suffix=true;
    const asked=p.model!=null;if(asked)q.model=p.model;
    q.options=p.options.map(x=>asked?{h:x.h,n:x.n,hanja:x.hanja}:x);
    return q;
  });

  async function openHanja(){
    const el=document.createElement('div');el.className='hj-page';
    el.innerHTML=`<div class="bar"><button class="icon-btn" data-a="back" aria-label="Back">${icon('back')}</button><div class="title"><b>Hanja 漢字</b><small>Korean in mixed script</small></div>
        <button class="icon-btn" data-a="copy" aria-label="Copy">${icon('copy')}</button></div>
      <div class="hj-scroll">
        <textarea class="hj-input" data-f="in" placeholder="한국어 텍스트를 붙여 넣으세요" lang="ko"></textarea>
        <div class="hj-controls">
          <button class="btn primary" data-a="go">Convert</button>
          <span class="hj-modes">${[['mixed','漢字'],['ruby','ruby'],['paren','漢字(한)']].map(([k,l])=>`<button class="chip small" data-mode="${k}">${l}</button>`).join('')}</span>
          <button class="chip small" data-a="single">1-syllable words</button>
          ${desktop()?`<button class="chip small" data-a="llm" title="The translator's local model (Gemma) picks each ambiguous word from its sentence: more accurate, about half a second a word">Local model</button>`:''}
        </div>
        <div class="hj-out" data-f="out" lang="ko"></div>
        <p class="hint" data-f="hint"></p>
      </div>`;
    pushPage(el);
    const input=el.querySelector('[data-f="in"]'),out=el.querySelector('[data-f="out"]'),hint=el.querySelector('[data-f="hint"]');
    input.value=store.get('hanja.text','');
    let parts=[],names=[],run=0,modelNote='';
    function render(){
      const o=opts(),pr=prefs();
      mark(parts,names);
      el.querySelectorAll('[data-mode]').forEach(b=>b.classList.toggle('on',b.dataset.mode===o.mode));
      el.querySelector('[data-a="single"]').classList.toggle('on',o.single);
      const llm=el.querySelector('[data-a="llm"]');if(llm)llm.classList.toggle('on',!!o.llm);
      out.innerHTML=parts.map((p,i)=>{
        if(!p.options)return esc(p.t);
        const c=chosen(p,o,pr);
        const unsure=unsureOf(p,pr)&&!!(c&&c.n);
        return `<span class="hj-w${c&&c.n?' hj-on':''}${unsure?' hj-unsure':''}" data-i="${i}">${show(p,c,o.mode)}</span>`;
      }).join('');
      const words=parts.filter(p=>p.options),converted=words.filter(p=>{const c=chosen(p,o,pr);return c&&c.n;}).length;
      const unsure=words.filter(p=>{const c=chosen(p,o,pr);return unsureOf(p,pr)&&c&&c.n;}).length;
      hint.textContent=parts.length?`${converted} words in hanja${unsure?` · ${unsure} underlined: more than one hanja fits, tap to pick`:''}${modelNote}`:'';
      // A tap on the small hangul over a word (ruby) opens the dictionary; anywhere else on it, its homographs.
      out.querySelectorAll('[data-i]').forEach(s=>s.onclick=e=>e.target.closest('rt')?lookUp(+s.dataset.i,s):pickFor(+s.dataset.i,s));
    }
    /** The word as written in Korean, in the dictionary (to check a wrong conversion), with its sentence for cards. */
    function lookUp(i,anchor){
      const before=parts.slice(0,i).map(p=>p.t).join(''),after=parts.slice(i+1).map(p=>p.t).join('');
      const start=before.search(/[^.!?。！？\n]*$/),end=after.search(/[.!?。！？\n]/);
      const context=(before.slice(start)+parts[i].t+(end<0?after:after.slice(0,end+1))).trim();
      return lookupSheet(parts[i].t,{context},{anchor:anchor.getBoundingClientRect(),lang:'ko'}).catch(e=>toast(e.message));
    }
    function pickFor(i,anchor){
      const p=parts[i],o=opts(),c=chosen(p,o,prefs());
      // The name this word would be marked as: the one it's already kept for, else the word without its particles.
      const known=[...names,...userNames()].filter(n=>p.name&&(p.t.includes(n)||n.includes(p.base))).sort((a,b)=>b.length-a.length)[0];
      const name=known||(p.base.length>1?p.base:'');
      const entry=openSheet(`<div class="sheet-body hj-options"><button class="hj-look" data-a="look">${icon('search')}<b lang="ko">${esc(p.t)}</b><small>Look up in the dictionary</small></button>${name?`<button class="hj-opt${p.name?' on':''}" data-a="name"><b lang="ko">${esc(name)}</b><small>${p.name?'Kept in hangul as a name · tap if it isn’t one':'It’s a name: keep it in hangul everywhere'}</small></button>`:''}${p.options.map((x,k)=>`<button class="hj-opt${!p.name&&x===c?' on':''}" data-k="${k}">
          <b>${x.n?esc(x.hanja):esc(p.base)}</b>${x.stars?`<span class="hj-stars">${'⭐'.repeat(x.stars)}</span>`:''}<small>${x.n?'':'keep hangul · '}${esc(x.gloss||'')}</small></button>`).join('')}${p.options.some(x=>!x.n)?'':`<button class="hj-opt${!p.name&&!c.n?' on':''}" data-a="hangul"><b lang="ko">${esc(p.base)}</b><small>keep hangul</small></button>`}</div>`,
        {title:p.base,anchor:anchor.getBoundingClientRect()});
      const nameButton=entry.sheet.querySelector('[data-a="name"]');
      if(nameButton)nameButton.onclick=()=>{
        const mine=userNames().filter(n=>n!==name),not=notNames().filter(n=>n!==name);
        if(p.name)not.push(name);else{mine.push(name);parts.forEach(q=>{if(q.base===p.base)delete q.user;});const pr=prefs();delete pr[p.base];store.set('hanja.prefs',pr);}
        store.set('hanja.names',mine);store.set('hanja.notNames',not);
        closeSheet(entry);render();
      };
      const keep=entry.sheet.querySelector('[data-a="hangul"]');
      if(keep)keep.onclick=()=>{
        parts.forEach(q=>{if(q.base===p.base)delete q.user;});
        const pr=prefs();pr[p.base]='';store.set('hanja.prefs',pr);
        p.options.push({h:p.t,n:0,hanja:'',gloss:'',stars:0});
        parts.forEach(q=>{if(q.base===p.base&&q.options&&!q.options.some(x=>!x.n))q.options.push({h:q.t,n:0,hanja:'',gloss:'',stars:0});});
        closeSheet(entry);render();
      };
      entry.sheet.querySelector('[data-a="look"]').onclick=()=>{closeSheet(entry);lookUp(i,anchor);};
      entry.sheet.querySelectorAll('[data-k]').forEach(b=>b.onclick=()=>{
        const k=+b.dataset.k,pick=p.options[k];
        // The same word elsewhere in the text takes the same pick, and later texts too.
        parts.forEach(q=>{if(q.base===p.base&&q.options){const j=q.options.findIndex(x=>x.hanja===pick.hanja);if(j>=0)q.user=j;}});
        const pr=prefs();pr[p.base]=pick.n?pick.hanja:'';store.set('hanja.prefs',pr);
        closeSheet(entry);render();
      });
    }
    async function convert(){
      const text=input.value;store.set('hanja.text',text);
      if(!text.trim()){parts=[];render();return;}
      hint.textContent='Converting…';
      const mine=++run;
      const r=await api('hanja.text',{text});
      parts=r.parts;names=r.names;
      modelNote='';render();
      if(modelOn())await askModel(mine);
    }
    /** The local model's pass over the current text (the page shows the dictionary's picks meanwhile). */
    async function askModel(mine){
      const live=()=>mine===run&&el.isConnected;
      modelNote=' · local model: starting…';render();
      try{
        const found=(await api('hanja.llmNames',{text:parts.map(p=>p.t).join('')})).names;
        if(!live())return;
        names=[...new Set([...names,...found])];render();
        await refine(parts,{live,step:(d,n)=>{if(!live())return;modelNote=d<n?` · local model: ${d}/${n} sentences`:'';render();}});
        if(live()){modelNote='';render();}
      }catch(e){if(live()){modelNote='';render();toast(e.message||String(e));}}
    }
    el.querySelector('[data-a="back"]').onclick=()=>popPage();
    el.querySelector('[data-a="go"]').onclick=handle(convert);
    el.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{store.set('hanja.opts',{...opts(),mode:b.dataset.mode});render();});
    el.querySelector('[data-a="single"]').onclick=()=>{const o=opts();store.set('hanja.opts',{...o,single:!o.single});render();};
    const llmChip=el.querySelector('[data-a="llm"]');
    if(llmChip)llmChip.onclick=()=>{const o=opts();store.set('hanja.opts',{...o,llm:!o.llm});render();if(!o.llm&&parts.length)askModel(run);};
    el.querySelector('[data-a="copy"]').onclick=()=>{
      if(!parts.length)return;
      const o=opts(),pr=prefs();
      Kotoba.copy(parts.map(p=>p.options?plain(p,chosen(p,o,pr),o.mode==='ruby'?'paren':o.mode):p.t).join(''));toast('Copied');
    };
    if(input.value.trim())handle(convert)();else render();
  }
  /**
   * A text's parts (from hanja.text / hanja.texts) as mixed script with the same length as the hangul, for the book
   * reader, which swaps text in place: a word whose hanja would change the length (a rare extension-B character) stays
   * in hangul. pairs lists each [hanja, hangul] swapped, so the reader can read a changed page back as Korean.
   */
  window.hanjaJoin=(parts,names)=>{
    const o=opts(),pr=prefs(),pairs=[];
    mark(parts,names);
    const text=parts.map(p=>{
      const c=p.options&&chosen(p,o,pr);
      if(!c||!c.n||c.h.length!==p.t.length)return p.t;
      runs(c.h,p.t).forEach(r=>{if(r.diff)pairs.push([r.h,r.t]);});
      return c.h;
    }).join('');
    return {text,pairs};
  };
  window.openHanja=()=>openHanja().catch(e=>toast(e.message));
})();
