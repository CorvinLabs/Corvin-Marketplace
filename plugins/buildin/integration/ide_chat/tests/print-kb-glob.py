"""Prints what the console's kb_nav_index.glob_match_any (ADR-2352) and Python's fnmatch.fnmatch answer for a corpus of globs, one JSON
line per input, so jetbrains/test.sh can hold the Java port (KbGlob.java, checked by PrintKbGlob) against the Python implementation itself.

    python3 print-kb-glob.py <CorvinOS checkout>

The corpus is every case of tests/kb-nav-glob-cases.json plus the fnmatch edge cases below (classes, ranges, negation, unclosed brackets,
characters that are syntax in java.util.regex but not in Python). Read-only: it imports one module of the checkout and writes nothing.
"""
import fnmatch
import json
import sys
from pathlib import Path

src = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(src / "core" / "console"))
from corvin_console import kb_nav_index  # noqa: E402

here = Path(__file__).resolve().parent
cases = json.loads((here / "kb-nav-glob-cases.json").read_text(encoding="utf-8"))["cases"]
for c in cases:
    got = kb_nav_index.glob_match_any(c["rel"], c["patterns"], anchor_repo=c.get("anchor_repo"))
    print(json.dumps({"op": "any", "rel": c["rel"], "patterns": c["patterns"], "anchor_repo": c.get("anchor_repo"), "result": got}))

names = ["a", "b", "-", "!", "]", "[", "^", "&", "~", "|", "\\", "ab", "a/b", "a.py", "x/y/z.md", "file1.py", "file-.py", ".hidden",
         "a\nb", "ü", "a]b", "&&", "a&b", "[a]", "core/plugins/x.py", "core/plugins", "Z", "z", "m"]
pats = ["*", "**", "?", "a*", "*b", "a?b", "[a]", "[!a]", "[ab]", "[a-c]", "[!a-c]", "[]a]", "[!]a]", "[a-]", "[-a]", "[z-a]",
        "[a-c-e]", "[^a]", "[[]", "[", "a[b", "[!]", "[]", "[\\]", "[&&a]", "a&&b", "[a&&b]", "[~|]", "*.py", "core/*", "core/**",
        "core/plugins/**", "x/*/z.md", "x/?/z.md", "[0-9]", "file[0-9].py", "file[!0-9].py", "file[-].py", "[.]*", "*[!/]", "\\*",
        "[a-z][a-z]", "[!!]", "[--0]", "[%--]", "?*?", "*a*a*", "[]-a]", "[b-a-c]", "ü", "[ü]", "[a-ü]"]
for n in names:
    for p in pats:
        print(json.dumps({"op": "fnmatch", "rel": n, "patterns": [p], "anchor_repo": None, "result": fnmatch.fnmatch(n, p)}))
