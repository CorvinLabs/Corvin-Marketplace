"""Random pattern/path pairs with Python's own answer, for the glob matcher of both IDE hosts (review 2026-12-16 round 5).

Prints one JSON line per pair: {"name": ..., "pat": ..., "result": fnmatch.fnmatchcase(name, pat)} (POSIX fnmatch.fnmatch). Half the
patterns are drawn from the glob's special characters, half are class-heavy ([...] with "!", "^", "-", "]", "\\", "&", "~", "|"). A pair
Python itself refuses (re.error) is left out. tests/anchors.test.mjs (Node) and KbGlobFuzzE2E (Java, jetbrains/test.sh) compare.

    python3 -I tests/glob-fuzz.py [count] [seed]
"""
import fnmatch
import json
import random
import sys

count = int(sys.argv[1]) if len(sys.argv) > 1 else 50000
rnd = random.Random(int(sys.argv[2]) if len(sys.argv) > 2 else 20261216)
ATOMS = list("ab/.-_xyz") + ["*", "?", "[", "]", "!", "^", "\\", "&", "~", "|", "-", "a-c", "z-a", "[!", "[]", "[!]", "é", "😀", "\n", " ", "**",
                             "?*", "[a-", "-]", "]-["]
SETCH = list("ab-z]!^\\&~|[*?/é") + ["😀"]
NAMES = list("ab/.-_xyzc]!^\\&~|[é ") + ["😀", "\n"]


def set_pattern():
    return "[" + "".join(rnd.choice(SETCH) for _ in range(rnd.randint(0, 6))) + ("]" if rnd.random() < 0.9 else "")


def pattern():
    if rnd.random() < 0.5:
        return "".join(rnd.choice(ATOMS) for _ in range(rnd.randint(0, 10)))
    out = []
    for _ in range(rnd.randint(0, 8)):
        out.append(set_pattern() if rnd.random() < 0.4 else rnd.choice(["*", "?", "a", "b", "-", "/", "z", "é", "]", "!"]))
    return "".join(out)


made = 0
while made < count:
    pat = pattern()
    name = "".join(rnd.choice(NAMES) for _ in range(rnd.randint(0, 10)))
    try:
        result = fnmatch.fnmatchcase(name, pat)
    except Exception:
        continue
    made += 1
    print(json.dumps({"name": name, "pat": pat, "result": result}, ensure_ascii=False))
