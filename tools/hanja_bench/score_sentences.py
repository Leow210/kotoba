#!/usr/bin/env python3
"""Whole-sentence score of Kotoba's hanja converter against sentences.tsv (runs them through Kotoba for Mac, DevHooks on).
Per character: right hanja, wrong hanja, missed (left in hangul) and over-converted (native/grammar turned to hanja);
precision/recall/F1 over hanja characters and exact sentences, with one-syllable words off (the default) and on.
With --llm URL, a local model (OpenAI-style server) picks the homograph for every word with more than one option.
Usage: score_sentences.py [sentences.tsv] [--show] [--llm URL]"""
import json,os,re,subprocess,sys,time,unicodedata,urllib.request
from collections import defaultdict
HERE=os.path.dirname(os.path.abspath(__file__))
args=sys.argv[1:];LLM=args[args.index('--llm')+1] if '--llm' in args else None
TSV=next((a for i,a in enumerate(args) if not a.startswith('--') and (i==0 or args[i-1]!='--llm')),os.path.join(HERE,'sentences.tsv'));SHOW='--show' in args
VARIANTS=str.maketrans({'强':'強','研':'硏','為':'爲','教':'敎','清':'淸','即':'卽','内':'內','歩':'步','画':'畫','読':'讀','説':'說','戦':'戰','国':'國','学':'學'})
canon=lambda s:unicodedata.normalize('NFKC',s).translate(VARIANTS)
han=lambda c:'㐀'<=c<='鿿' or '豈'<=c<='﫿' or c>='\U00020000'
rows=[l.rstrip('\n').split('\t') for l in open(TSV,encoding='utf-8') if l.strip() and not l.startswith('#')]
for cat,ko,gold in rows:
    assert len(ko)==len(gold),f'length differs: {ko}'
    assert all(a==b or han(b) for a,b in zip(ko,gold)),f'gold changes a non-hanja letter: {gold}'
js='const r=await api("hanja.texts",{texts:%s});return JSON.stringify(r.results)'%json.dumps([r[1] for r in rows],ensure_ascii=False)
P=json.loads(subprocess.run(['perl','-e','alarm 300; exec @ARGV','python3',os.path.join(HERE,'..','mac.py'),js],capture_output=True,text=True,check=True).stdout)
def llm_pick(sentence,p):
    name_ok=max(o['stars'] for o in p['options'])<=1# not for common words (친구 ⭐⭐⭐)
    lines=[f"{k}. "+(f"{o['hanja']} (Sino-Korean)" if o['n'] else f"{p['base']} (native Korean word, no hanja)")+f": {o['gloss']}" for k,o in enumerate(p['options'],1)]
    q=f"Korean sentence: {sentence.replace(p['t'],'【'+p['t']+'】',1)}\n\nWhich meaning does the word in 【】 have here? The word is {p['base']}.\n"+"\n".join(lines)+(f"\n{len(lines)+1}. a person's or place's name in this text, not a dictionary word (keep it in hangul)" if name_ok else "")+"\n\nAnswer with the number only."
    body=json.dumps({'messages':[{'role':'user','content':q}],'max_tokens':6,'temperature':0,'chat_template_kwargs':{'enable_thinking':False}}).encode()
    r=json.load(urllib.request.urlopen(urllib.request.Request(LLM,body,{'Content-Type':'application/json'}),timeout=180))
    m=re.search(r'\d+',r['choices'][0]['message']['content'] or '');k=int(m.group())-1 if m else -1
    return k if 0<=k<len(p['options']) else -2 if name_ok and k==len(p['options']) else p['pick']
if LLM:
    t0=time.time();asked=0
    for (cat,ko,gold),parts in zip(rows,P):
        for p in parts:
            if p.get('options') and len(p['options'])>1:p['pick']=llm_pick(ko,p);p['llm']=True;asked+=1
    print(f"model picked {asked} words in {time.time()-t0:.0f}s ({(time.time()-t0)/max(1,asked):.2f}s each)")
def output(parts,single):
    out=''
    for p in parts:
        o=p.get('options')
        c=o and o[p['pick']]
        if p.get('pick')==-2:c=None
        if not c or (not single and len(p['base'])==1 and not p.get('suffix') and not p.get('llm')):out+=p['t']
        else:out+=c['h'] if len(c['h'])==len(p['t']) else p['t']
    return out
for single in (False,True):
    tot=defaultdict(int);cats=defaultdict(lambda:defaultdict(int));wrong_lines=[]
    for (cat,ko,gold),parts in zip(rows,P):
        pred=output(parts,single);g,pr=canon(gold),canon(pred)
        for a,b in zip(g,pr):
            k=('right' if a==b else 'wrong') if han(a) and han(b) else 'missed' if han(a) else 'over' if han(b) else None
            if k:tot[k]+=1;cats[cat][k]+=1
        tot['exact']+=g==pr;cats[cat]['exact']+=g==pr;cats[cat]['n']+=1
        if g!=pr:wrong_lines.append((cat,gold,pred))
    def prf(t):
        p=t['right']/max(1,t['right']+t['wrong']+t['over']);r=t['right']/max(1,t['right']+t['wrong']+t['missed'])
        return p,r,2*p*r/max(1e-9,p+r)
    p,r,f=prf(tot)
    print(f"\n== one-syllable words {'ON' if single else 'OFF (default)'}: {len(rows)} sentences, {sum(1 for c in ''.join(x[2] for x in rows) if han(c))} hanja in the references")
    print(f"hanja characters: precision {p:.1%}, recall {r:.1%}, F1 {f:.1%} | right {tot['right']}, wrong hanja {tot['wrong']}, missed {tot['missed']}, over-converted {tot['over']} | exact sentences {tot['exact']}/{len(rows)}")
    for cat,t in cats.items():
        p,r,f=prf(t);print(f"  {cat:14} F1 {f:5.1%}  exact {t['exact']}/{t['n']}  wrong {t['wrong']} missed {t['missed']} over {t['over']}")
    if SHOW:
        for cat,gold,pred in wrong_lines:print(f"  [{cat}] want {gold}\n  {' '*len(cat)}   got  {pred}")
