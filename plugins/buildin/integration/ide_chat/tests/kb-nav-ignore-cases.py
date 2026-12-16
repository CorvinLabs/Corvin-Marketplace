# builds tests/kb-nav-ignore-cases.json (python3 tests/kb-nav-ignore-cases.py shared/nav/walk-skip.json tests/kb-nav-ignore-cases.json): trees with .gitignore files, and the files git itself lists (git ls-files -o --exclude-standard)
import json, os, subprocess, tempfile, shutil, sys
SKIP = json.load(open(sys.argv[1]))
trees = []
def tree(name, files, starts, extra=()):
    trees.append({"name": name, "files": files, "starts": starts, "extra": list(extra)})
tree("CorvinOS-like root: .claude/* with re-included skills, venv, __pycache__, *.pyc, nested override", {
  ".gitignore": "# comment\n\nbacktests/\n.env.*\n!.env.example\nvenv\n*.bak\n.claude/*\n!.claude/skills/\n.claude/skills/*\n!.claude/skills/keep/\n.ldd/\n.corvin/\ncore/**/audit.jsonl\n*.pyc\n__pycache__/\n**/.venv\n.vscode/\n",
  ".env.example": "", ".env.local": "", "a.bak": "", "README.md": "",
  ".claude/settings.json": "", ".claude/worktrees/w1/core/x.py": "", ".claude/skills/keep/SKILL.md": "", ".claude/skills/drop/SKILL.md": "",
  "backtests/r.csv": "", "venv/lib/x.py": "", "core/venv": "", "core/a/b/audit.jsonl": "", "core/audit.jsonl": "", "audit.jsonl": "",
  "core/console/tests/test_a.py": "", "core/console/tests/test_b.py": "", "core/console/tests/helper.py": "", "core/console/tests/__pycache__/test_a.cpython-312.pyc": "",
  "core/console/x.pyc": "", "core/plugins/corvin_plugins/p.py": "", "core/plugins/corvin_plugins/sub/q.py": "", "core/plugins/.venv/bin/python": "",
  "node_modules/m/index.js": "", "core/node_modules/m.js": "", ".vscode/settings.json": "", "docs/.gitignore": "*.tmp\n!keep.tmp\n/local/\n", "docs/a.tmp": "",
  "docs/keep.tmp": "", "docs/local/x.md": "", "docs/sub/local/y.md": "", "docs/sub/b.tmp": "", "docs/guide.md": "",
  "dist/bundle.js": "", "src/build/gen.py": ""
}, ["", "core", "core/console/tests", "core/plugins/corvin_plugins", ".claude", ".claude/worktrees", "docs", "docs/local", "venv"])
tree("anchoring, ** forms, classes, escapes, trailing blanks, directories only", {
  ".gitignore": "/top.txt\nmid/**/deep.txt\nall/**\n**/anyw.txt\nf[0-2].log\ng[!a-c].log\nh?.md\n\\#hash.txt\n\\!bang.txt\nsp.txt  \nesc\\ \nonlydir/\nx/y/\n*.o\n!keep.o\n",
  "top.txt": "", "sub/top.txt": "", "mid/deep.txt": "", "mid/a/b/deep.txt": "", "mid2/deep.txt": "", "all/x.txt": "", "all/y/z.txt": "", "all.txt": "",
  "anyw.txt": "", "q/r/anyw.txt": "", "f1.log": "", "f5.log": "", "gd.log": "", "gb.log": "", "h1.md": "", "h12.md": "", "#hash.txt": "",
  "!bang.txt": "", "sp.txt": "", "esc ": "", "esc": "", "onlydir": "", "z/onlydir/a.txt": "", "x2/y": "", "w/x/y/k.txt": "", "x/y2/k.txt": "", "x/y/k.txt": "",
  "a.o": "", "keep.o": "", "lib/keep.o": "", "lib/b.o": "", "[x].txt": "", "star*.txt": ""
}, ["", "mid", "all", "x", "lib"])
tree("a folder ignored by the parent cannot be re-included below; .git/info/exclude", {
  ".gitignore": "gen/\n", "gen/.gitignore": "!*\n", "gen/a.py": "", "keep/gen.txt": "", ".git/info/exclude": "secret*\n", "secret.txt": "", "a/secret.md": "", "public.txt": ""
}, ["", "gen", "a"])
tree("non-ASCII names: ? and [...] rules are not applied to them (git matches bytes) - a rule never hides more than git does", {
  ".gitignore": "/?.md\nnotes/[!_]*\n*.txt\n!?.txt\n!x[ä].log\n*.log\n", "a.md": "", "ä.md": "", "é.md": "", "ab.md": "",
  "notes/_x.md": "", "notes/ü.md": "", "notes/y.md": "", "b.txt": "", "ä.txt": "", "long.txt": "", "xä.log": "", "x.log": ""
}, ["", "notes"], extra=["ä.txt", "notes/ü.md"])
tree("tracked build outputs are walked; only never-source folders are skipped by name", {
  ".gitignore": "out/\n", "build/wheels/a.whl": "", "pkg/dist/b.tar.gz": "", "out/x.js": "", "node_modules/m/i.js": "", "src/node_modules/n.js": "",
  "venv/lib/x.py": "", ".venv/lib/y.py": "", "src/a.py": ""
}, ["", "build", "node_modules", "src"])
out = []
for t in trees:
    d = tempfile.mkdtemp()
    try:
        subprocess.run(["git", "init", "-q", d], check=True)
        for f, c in t["files"].items():
            p = os.path.join(d, f)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            if f == ".git/info/exclude":
                open(p, "a").write(c)
            else:
                open(p, "w").write(c)
        ls = subprocess.run(["git", "-C", d, "ls-files", "-o", "--exclude-standard", "-z"], capture_output=True, check=True).stdout.decode().split("\0")
        ls = sorted(x for x in ls if x)
        names, paths = set(SKIP["names"]), set(SKIP["paths"])
        def skipped(f):
            segs = f.split("/")
            for i in range(1, len(segs)):
                if segs[i-1] in names or "/".join(segs[:i]) in paths: return True
            return False
        kept = [f for f in ls if not skipped(f)]
        exp, gexp = {}, {}
        for s in t["starts"]:
            under = lambda f: s == "" or f.startswith(s + "/")
            gexp[s] = [f for f in kept if under(f)]
            exp[s] = sorted(set(gexp[s]) | {f for f in t["extra"] if under(f)})
        out.append({"name": t["name"], "files": t["files"], "expect": exp, "git": gexp})
    finally:
        shutil.rmtree(d)
json.dump({"_comment": "Generated with git itself: `git` = git ls-files -o --exclude-standard minus the folders of shared/nav/walk-skip.json, `expect` = the files a walk from each start folder lists - git's files plus, where a rule's answer depends on bytes vs code points, the files git hides (never fewer). shared/nav/kb-walk.js and KbWalk.java must list exactly these; tests/kb-nav-walk.test.mjs regenerates the answers with git when it is installed.", "trees": out}, open(sys.argv[2], "w"), indent=1)
print("ok", [ (t["name"][:20], len(t["expect"][""])) for t in out])
