#!/usr/bin/env python3
"""Asks a local OpenAI-style server (llama-server, mlx_lm.server) to pick the homograph for each case and scores it.
Usage: llm.py CASES.json URL LABEL [WORKERS]"""
import json,re,sys,time,urllib.request,concurrent.futures as cf
CASES,URL,LABEL=sys.argv[1:4];WORKERS=int(sys.argv[4]) if len(sys.argv)>4 else 1
cases=json.load(open(CASES))
def prompt(c):
    lines=[f"{k}. "+(f"{o['hanja']} (Sino-Korean)" if o['n'] else f"{c['base']} (native Korean word, no hanja)")+f": {o['gloss']}" for k,o in enumerate(c['options'],1)]
    marked=c['sentence'].replace(c['token'],'【'+c['token']+'】',1)
    return f"Korean sentence: {marked}\n\nWhich meaning does the word in 【】 have here? The word is {c['base']}.\n"+"\n".join(lines)+"\n\nAnswer with the number only."
def ask(c):
    body=json.dumps({'messages':[{'role':'user','content':prompt(c)}],'max_tokens':6,'temperature':0,'chat_template_kwargs':{'enable_thinking':False}}).encode()
    t=time.time()
    r=json.load(urllib.request.urlopen(urllib.request.Request(URL,body,{'Content-Type':'application/json'}),timeout=180))
    m=re.search(r'\d+',r['choices'][0]['message']['content'] or '')
    return (int(m.group())-1 if m else -1),time.time()-t,r.get('usage',{}).get('prompt_tokens',0)
t0=time.time()
with cf.ThreadPoolExecutor(WORKERS) as ex:res=list(ex.map(ask,cases))
wall=time.time()-t0
for c,(k,_,_) in zip(cases,res):c[LABEL]=k
json.dump(cases,open(CASES,'w'),ensure_ascii=False)
def acc(f,key):
    sel=[c for c in cases if f(c)];ok=sum(c[key]==c['gold'] for c in sel);return f"{ok}/{len(sel)} = {ok/len(sel):.0%}"
one=lambda c:c['syll']==1;longer=lambda c:c['syll']>1;common=lambda c:c['options'][c['gold']]['stars']>0
for key in ('star',LABEL):
    print(f"{key:>10}: 1-syllable {acc(one,key)} (common {acc(lambda c:one(c) and common(c),key)}) | longer {acc(longer,key)} (common {acc(lambda c:longer(c) and common(c),key)})")
lat=sorted(r[1] for r in res)
print(f"{LABEL}: {wall:.0f}s for {len(cases)} cases, median {lat[len(lat)//2]:.2f}s per decision, prompt ~{sum(r[2] for r in res)//len(res)} tokens")
