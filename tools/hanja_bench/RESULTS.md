# Hanja converter benchmark (2026-11-25, Kotoba for Mac, M4 Pro)

Scripts here; data and outputs go to a scratch folder.

```
python3 build_set.py ../../../yomitan-dicts/KO/KO-JA.KRDICT.zip SET.json     # homograph test set
python3 options.py SET.json CASES.json                                       # the converter's options + ⭐ pick (Kotoba running, DevHooks on)
python3 llm.py CASES.json http://127.0.0.1:PORT/v1/chat/completions NAME     # a local model picks instead
python3 score_sentences.py [--show] [--llm URL]                              # whole sentences against sentences.tsv
```

## 1. Homograph choice (KRDICT example sentences)

398 cases where the right answer is among the converter's options: each homograph of an ambiguous word gives up to two of
KRDICT's example sentences, labelled with that homograph's hanja. Rare homographs (司果, 四科) count as much as common ones, so
this is much harder than running text. "Common" = the right answer has a ⭐ in KRDICT.

| | 1 syllable (227) | common (126) | longer (171) | common (55) |
|---|---|---|---|---|
| ⭐ rule (the converter) | 47% | 70% | 43% | 73% |
| Gemma 4 26B-A4B (Q4_K_M) | **73%** | **74%** | **75%** | **87%** |
| Gemma 4 E4B (HauhauCS uncensored, Q4_K_M) | 61% | 67% | 61% | 75% |
| Qwen3 4B (Q4_K_M) | 51% | 56% | 51% | 67% |
| Qwen3 1.7B (Q8_0) | 34% | 25% | 37% | 35% |

Median time per decision, one at a time with llama-server: 26B-A4B 0.50 s, E4B 0.46 s, Qwen3 4B 0.37 s, 1.7B 0.18 s
(~250 prompt tokens: sentence with the word in 【】 and the numbered options with KRDICT's gloss; it answers a number;
thinking off). The 26B is a mixture of experts with ~4B active per token, so it is barely slower than E4B.

## 2. Whole sentences (sentences.tsv, 61 modern sentences, 335 hanja)

References convert every word the Standard Korean Dictionary spells with hanja (1-syllable words included; names it
doesn't list stay hangul). Written for this test and not checked by a second person. Hanja-character precision/recall/F1;
variant forms (強/强, 硏/研) count as equal.

| | precision | recall | F1 | exact sentences |
|---|---|---|---|---|
| converter, first version | 94.4% | 89.9% | 92.0% | 38/61 |
| converter, after the fixes below (1-syllable off, default) | 95.6% | 91.0% | 93.3% | 42/61 |
| … 1-syllable on | 93.9% | 92.2% | 93.1% | 43/61 |
| converter + Gemma 26B picking every word with 2+ options (145 words, 0.47 s each) | 97.6% | 96.1% | 96.8% | 52/61 |
| … with "a name, keep hangul" as the last choice (what Kotoba ships) | 98.8% | 96.1% | **97.4%** | **53/61** |
| converter + Gemma 4 E4B (0.44 s each) | 96.4% | 95.8% | 96.1% | 49/61 |
| converter + Qwen3 4B (0.38 s each) | 95.7% | 93.4% | 94.6% | 43/61 |
| converter + Qwen3 1.7B (0.18 s each) | 69.5% | 66.6% | 68.0% | 15/61 |

Later (64 sentences, three added from a real book: 보라색이었고, "친구 기다리는 중이에요.", 교환학생이에요): converter alone
F1 93.0%; with Gemma 97.2% (54/63 measured before the third was added). The name choice is now only offered for words KRDICT
gives at most one ⭐ (Gemma had called 친구 a name), so a name that is also a common word (지혜 → 智慧) converts.

Fixes made from this run: suffixes after a Sino-Korean word (上昇率), 그녀 kept in hangul, -하다 words ranked by their
noun's ⭐ (擴大하다, not 廓大하다), 편지를 read as 편지 + 를 (also fixes the lookup popup, which said 펴다).

Still wrong with Gemma: 이 → 二, 수 → 手, 夫人 → 否認, 來年度 → 來年도 (도 read as a particle), 동생 (KRDICT and STDICT
both list a native 동생), 十五 分 (numbers), names (민수 → 閔粹, 지혜 → 智慧, 세종 left in hangul).

Models: Gemma 26B on the T7 (Kotoba's translator model), Gemma 4 E4B from LM Studio's folder, Qwen3 1.7B/4B downloaded
to `/Volumes/T7/LLM Models/Qwen3-small/`. Below 4B the model does worse than the ⭐ rule. For comparison, hanja-wsd (an
XLM-R model trained for this) reports end-to-end F1 0.813 on 1920–60s newspaper text: a different text type and a
different reference policy, so not comparable to the numbers here.
