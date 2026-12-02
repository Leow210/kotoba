#!/usr/bin/env python3
"""Homograph test set for the hanja converter: KRDICT's example sentences under each homograph of an ambiguous word,
labelled with that homograph's hanja ('' = native word). Usage: build_set.py KO-JA.KRDICT.zip OUT.json"""
import json,random,re,sys,zipfile
from collections import Counter
Z,OUT=sys.argv[1],sys.argv[2]
PARTICLES=set("에서부터 에게서 한테서 으로부터 로부터 이라고 이라는 이라도 입니다 이에요 이지만 에서도 에게도 에서는 에게는 으로는 이나 이야 이고 인데 예요 라고 라는 라도 로도 로는 에도 에는 처럼 보다 만큼 까지 부터 조차 마저 밖에 에서 에게 한테 께서 으로 이다 로 와 과 도 만 의 은 는 이 가 을 를 에 께 나 야 고 요 든 씨".split())
def strings(x,out,inli=False):
    if isinstance(x,str):out.append((x,inli))
    elif isinstance(x,list):
        for y in x:strings(y,out,inli)
    elif isinstance(x,dict):strings(x.get('content'),out,inli or x.get('tag')=='li')
def head(sc):
    """The homograph's bold word and the 〔hanja〕 after it (first spelling)."""
    found={'word':None,'hanja':''}
    def walk(x):
        if isinstance(x,list):
            for y in x:walk(y)
        elif isinstance(x,dict):
            c=x.get('content')
            if (x.get('style') or {}).get('fontWeight')=='bold' and isinstance(c,str) and found['word'] is None:found['word']=c
            if isinstance(c,str):
                m=re.search('〔([^〕]*)〕',c)
                if m and not found['hanja'] and found['word'] is not None:found['hanja']=m.group(1).split('/')[0].strip()
            elif x.get('tag')!='details':walk(c)
    walk(sc);return found
senses={}
zf=zipfile.ZipFile(Z)
for n in zf.namelist():
    if not n.startswith('term_bank'):continue
    for row in json.loads(zf.read(n)):
        term=row[0]
        if not re.fullmatch('[가-힣]+',term):continue
        for g in row[5]:
            if not isinstance(g,dict) or g.get('type')!='structured-content':continue
            h=head(g['content'])
            if h['word']!=term:continue# affixes (수-) and other words' blocks
            out=[];strings(g['content'],out)
            senses.setdefault(term,[]).append({'hanja':h['hanja'],'ex':[s.strip() for s,li in out if li and re.search('[가-힣]',s)]})
def target(sentence,word):
    for tok in re.findall('[가-힣]+',sentence):
        if tok==word or (tok.startswith(word) and tok[len(word):] in PARTICLES):return tok
random.seed(7);items=[]
for word,ss in senses.items():
    labels={s['hanja'] for s in ss}
    if len(labels)<2 or len(word)>3 or not any(labels):continue
    for s in ss:
        exs=[(e,target(e,word)) for e in s['ex']];exs=[x for x in exs if x[1]]
        random.shuffle(exs)
        for e,tok in exs[:2]:items.append({'word':word,'sentence':e,'token':tok,'label':s['hanja'],'syll':len(word)})
one=[i for i in items if i['syll']==1];multi=[i for i in items if i['syll']>1]
random.shuffle(one);random.shuffle(multi)
json.dump(one[:300]+multi[:200],open(OUT,'w'),ensure_ascii=False,indent=0)
print(f"{len(one)} one-syllable and {len(multi)} longer examples; kept {min(300,len(one))}+{min(200,len(multi))}")
