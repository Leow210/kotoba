#!/usr/bin/env python3
"""Applies the iOS-only edits to a COPY of the shared core sources (usage: patch-sources.py <dir with the .java files>).

The shared classes stay untouched for the phone and the Mac; the copy that J2ObjC translates gets autorelease pools around the
per-entry work of dictionary imports (see shim/app/kotoba/ios/Pool.java).
"""
import sys, os, re

root = sys.argv[1]

def patch(name, old, new):
    p = os.path.join(root, name)
    s = open(p, encoding='utf-8').read()
    if s.count(old) != 1:
        sys.exit(f"{name}: expected exactly one of: {old!r} (found {s.count(old)})")
    open(p, 'w', encoding='utf-8').write(s.replace(old, new))

POOL_ON = "long pool=app.kotoba.ios.Pool.push();try{"
POOL_OFF = "}finally{app.kotoba.ios.Pool.pop(pool);}"

patch('Yomitan.java', "                each.accept(value());",
      f"                {POOL_ON}each.accept(value());{POOL_OFF}")
patch('MdictFile.java', "                visitor.key(new String(block,pos,end-pos,charset),offset);",
      f"                {POOL_ON}visitor.key(new String(block,pos,end-pos,charset),offset);{POOL_OFF}")

# J2ObjC's Files.write and Files.readAllBytes (Files.newByteChannel underneath) throw a NullPointerException on iOS: use
# streams instead (Pool.writeFile / Pool.readFile in shim/app/kotoba/ios/Pool.java). Covers adding and opening books, sync,
# comic pages and covers, Listening sets and the accent trainer's files.
for name in sorted(os.listdir(root)):
    if not name.endswith('.java'):
        continue
    p = os.path.join(root, name)
    s = open(p, encoding='utf-8').read()
    t = s
    for call, ours in (('write', 'writeFile'), ('readAllBytes', 'readFile')):
        t = t.replace(f'java.nio.file.Files.{call}(', f'app.kotoba.ios.Pool.{ours}(')
        t = re.sub(rf'(?<![\w.])Files\.{call}\(', f'app.kotoba.ios.Pool.{ours}(', t)
    if t != s:
        open(p, 'w', encoding='utf-8').write(t)
