#!/usr/bin/env python3
"""Regenerates the word table in shared/client/lang-detect.mjs from the console's detector (detect_lang.py).

Run from the plugin root with the CorvinOS checkout next to the Marketplace checkout:
    python3 scripts/gen-lang-words.py ../../../../../CorvinOS/corvin_operator/voice/scripts
"""
import json, re, sys
sys.path.insert(0, sys.argv[1])
import detect_lang as d  # noqa: E402
table = json.dumps({k: sorted(v) for k, v in d.LANGUAGE_DICTS.items()}, ensure_ascii=False, separators=(",", ":"))
p = "shared/client/lang-detect.mjs"
s = open(p, encoding="utf-8").read()
s = re.sub(r"const WORDS = \{.*?\};\n", lambda m: "const WORDS = " + table + ";\n", s, count=1, flags=re.S)
open(p, "w", encoding="utf-8").write(s)
print("languages:", len(d.LANGUAGE_DICTS))
