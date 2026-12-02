#!/usr/bin/env python3
"""Runs the test sentences through Kotoba for Mac (hanja.texts, DevHooks on) and scores its ⭐ pick.
Usage: options.py SET.json CASES.json"""
import json,os,subprocess,sys
SET,CASES=sys.argv[1],sys.argv[2]
S=json.load(open(SET))
js='const texts=%s;const out=[];for(let i=0;i<texts.length;i+=50){const r=await api("hanja.texts",{texts:texts.slice(i,i+50)});out.push(...r.results);}return JSON.stringify(out)'%json.dumps([x['sentence'] for x in S],ensure_ascii=False)
mac=os.path.join(os.path.dirname(__file__),'..','mac.py')
P=json.loads(subprocess.run(['perl','-e','alarm 590; exec @ARGV','python3',mac,js],capture_output=True,text=True,check=True).stdout)
cases=[];stats={}
for s,parts in zip(S,P):
    g='1' if s['syll']==1 else '2+';st=stats.setdefault(g,{'n':0,'found':0,'labelled':0,'star':0,'star_common':0,'common':0,'native':0})
    st['n']+=1
    piece=next((p for p in parts if p.get('options') and p['t']==s['token']),None)
    if not piece:continue
    st['found']+=1;opts=piece['options']
    gold=next((k for k,o in enumerate(opts) if (o['n'] and s['label'] in o['hanja'].split('/')) or (not s['label'] and o['n']==0)),None)
    if gold is None:continue
    st['labelled']+=1;st['star']+=piece['pick']==gold;st['native']+=opts[gold]['n']==0
    if opts[gold]['stars']>0:st['common']+=1;st['star_common']+=piece['pick']==gold
    cases.append({**s,'options':opts,'gold':gold,'star':piece['pick'],'base':piece['base']})
json.dump(cases,open(CASES,'w'),ensure_ascii=False)
for g,st in stats.items():
    L=st['labelled']
    print(f"{g}-syllable: {st['n']} examples, word recognised {st['found']}, answer among the options {L}; "
          f"⭐ rule {st['star']}/{L} = {st['star']/L:.0%} (common senses only, ⭐ on the answer: {st['star_common']}/{st['common']} = {st['star_common']/max(1,st['common']):.0%}); "
          f"always hangul {st['native']/L:.0%}")
