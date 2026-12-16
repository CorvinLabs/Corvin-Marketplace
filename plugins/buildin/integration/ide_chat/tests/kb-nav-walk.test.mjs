// The editor's file walk (shared/nav/kb-walk.cjs; Java twin KbWalk.java, held to the same case file): the folders of
// shared/nav/walk-skip.json and everything the repository's .gitignore files ignore are never walked, answered exactly as git answers
// (tests/kb-nav-ignore-cases.json, re-checked here against `git ls-files -o --exclude-standard` when git is installed).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const W = createRequire(import.meta.url)("../shared/nav/kb-walk.cjs");
const C = JSON.parse(readFileSync(join(here, "kb-nav-ignore-cases.json"), "utf8"));
const hasGit = spawnSync("git", ["--version"]).status === 0;

function materialise(files, git) {
  const d = mkdtempSync(join(tmpdir(), "kb-walk-"));
  if (git) spawnSync("git", ["init", "-q", d]);
  else mkdirSync(join(d, ".git", "info"), { recursive: true });
  for (const [f, c] of Object.entries(files)) {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    if (f === ".git/info/exclude") appendFileSync(join(d, f), c);
    else writeFileSync(join(d, f), c);
  }
  return d;
}

test("the walk lists exactly the pinned files - git's, plus where bytes vs code points decide, never fewer - from every start folder", async () => {
  for (const t of C.trees) {
    const d = materialise(t.files, false);
    try {
      for (const [start, exp] of Object.entries(t.expect)) {
        const r = await W.walk(d, start, { max: 10000 });
        assert.deepEqual(r.files, exp, `${t.name} from "${start}"`);
        assert.ok(t.git[start].every((f) => exp.includes(f)), `${t.name} from "${start}": every file git lists is listed`);
        assert.equal(r.capped, false);
      }
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});

test("the shared cases are git's own answers", { skip: !hasGit && "git is not installed" }, () => {
  const skip = W.SKIP;
  for (const t of C.trees) {
    const d = materialise(t.files, true);
    try {
      const ls = spawnSync("git", ["-C", d, "ls-files", "-o", "--exclude-standard", "-z"], { encoding: "utf8" }).stdout.split("\0").filter(Boolean).sort();
      const kept = ls.filter((f) => { const s = f.split("/"); for (let i = 1; i < s.length; i++) if (skip.names.includes(s[i - 1]) || skip.paths.includes(s.slice(0, i).join("/"))) return false; return true; });
      assert.deepEqual(kept, t.git[""], t.name);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});

test("the walk stops at its cap and says so", async () => {
  const files = {};
  for (let i = 0; i < 300; i++) files[`d/f${i}.txt`] = "";
  const d = materialise(files, false);
  try {
    const cut = await W.walk(d, "d", { max: 100 });
    assert.equal(cut.files.length, 100);
    assert.equal(cut.capped, true);
    assert.equal((await W.walk(d, "d", { max: 300 })).capped, false, "exactly max files: not capped");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// round 11: 2 000 rules like *aaa...ab over 300 long names took 33 s in one synchronous stretch, deaf to a cancel
function hostile() {
  const files = { ".gitignore": Array.from({ length: 2000 }, (_, i) => `*${"a".repeat(115)}b${i % 10 ? "" : "c"}`).join("\n") + "\n" };
  for (let i = 0; i < 300; i++) files[`${"a".repeat(250)}${String(i).padStart(3, "0")}`] = "x";
  return materialise(files, false);
}

test("a hostile .gitignore: bounded work, the event loop runs, a cancel is heard, the cut is reported", async () => {
  const d = hostile();
  try {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    const t0 = performance.now();
    const r = await W.walk(d, "", { max: 20000 });
    const ms = performance.now() - t0;
    clearInterval(timer);
    console.log(`[walk] hostile .gitignore: ${Math.round(ms)} ms, ${r.files.length} files, ${r.steps} steps, capped=${r.capped} budget=${r.budget}, ${ticks} timer ticks`);
    assert.ok(ms < 3000, `hard time budget: ${Math.round(ms)} ms`);
    assert.ok(r.steps <= W.STEP_BUDGET + 1000, `the work stays within the step budget (${r.steps})`);
    assert.ok(r.files.length === 301 || (r.capped && r.budget), "either every file is listed or the walk says the budget stopped it");
    assert.ok(ticks >= 5, `timers ran during the walk (${ticks})`);
    let cancel = false;
    const token = { get isCancellationRequested() { return cancel; } };
    setTimeout(() => { cancel = true; }, 20);
    const t1 = performance.now();
    const c = await W.walk(d, "", { max: 20000, budget: 1e12, token });
    const cms = performance.now() - t1;
    assert.ok(c.cancelled && cms < 500, `a cancel is heard between entries (${Math.round(cms)} ms, cancelled=${c.cancelled})`);
    const small = await W.walk(d, "", { max: 20000, budget: 1000 });
    assert.ok(small.capped && small.budget && small.files.length < 301, "a spent budget is a cut, never a complete list");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("folders of the skip list are reported, never silently empty; tracked build outputs are walked", async () => {
  const d = materialise({ "node_modules/m/i.js": "", "src/node_modules/n.js": "", "src/a.py": "", "build/x.whl": "", "ign/node_modules/z.js": "", ".gitignore": "ign/\n" }, false);
  try {
    const top = await W.walk(d, "node_modules", { max: 100 });
    assert.deepEqual([top.files, top.skipped], [[], ["node_modules"]], "a start inside a skipped folder says so");
    const src = await W.walk(d, "src", { max: 100 });
    assert.deepEqual([src.files, src.skipped], [["src/a.py"], ["src/node_modules"]]);
    const all = await W.walk(d, "", { max: 100 });
    assert.deepEqual(all.skipped, ["node_modules", "src/node_modules"], "an ignored folder's node_modules is not reported (git hides it anyway)");
    assert.ok(all.files.includes("build/x.whl"), "build/ is walked");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("the skip list is the one file both hosts read", () => {
  const src = JSON.parse(readFileSync(join(here, "..", "shared", "nav", "walk-skip.json"), "utf8"));
  for (const copy of ["vscode/lib/kb-walk-skip.json", "jetbrains/src/main/resources/kbnav/walk-skip.json"]) {
    assert.deepEqual(JSON.parse(readFileSync(join(here, "..", copy), "utf8")), src, `${copy} is the build's copy of shared/nav/walk-skip.json`);
  }
  assert.equal(readFileSync(join(here, "..", "vscode/lib/kb-walk.js"), "utf8"), readFileSync(join(here, "..", "shared/nav/kb-walk.cjs"), "utf8"));
});
