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

test("the walk lists exactly the files git lists (the shared cases), from every start folder", async () => {
  for (const t of C.trees) {
    const d = materialise(t.files, false);
    try {
      for (const [start, exp] of Object.entries(t.expect)) {
        const r = await W.walk(d, start, { max: 10000 });
        assert.deepEqual(r.files, exp, `${t.name} from "${start}"`);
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
      assert.deepEqual(kept, t.expect[""], t.name);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});

test("the walk stops at its cap and says so, and stays linear on a hostile .gitignore", async () => {
  const files = { ".gitignore": `${"*a".repeat(400)}b\n${Array.from({ length: 1999 }, (_, i) => (i % 2 ? `x${i}/**/y*z[!q]` : `**/x${i}/**/y*z[!q]/**`)).join("\n")}\n` };
  for (let i = 0; i < 300; i++) files[`d/f${i}.txt`] = "";
  files[`d/${"a".repeat(200)}.txt`] = "";
  const d = materialise(files, false);
  try {
    const t0 = performance.now();
    const all = await W.walk(d, "", { max: 10000 });
    const ms = performance.now() - t0;
    assert.equal(all.files.length, 302, "nothing is ignored by those rules");
    assert.ok(ms < 2000, `2 000 hostile rules over 302 files: ${Math.round(ms)} ms`);
    const cut = await W.walk(d, "d", { max: 100 });
    assert.equal(cut.files.length, 100);
    assert.equal(cut.capped, true);
    const exact = await W.walk(d, "d", { max: 301 });
    assert.equal(exact.capped, false, "exactly max files: not capped");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("the skip list is the one file both hosts read", () => {
  const src = JSON.parse(readFileSync(join(here, "..", "shared", "nav", "walk-skip.json"), "utf8"));
  for (const copy of ["vscode/lib/kb-walk-skip.json", "jetbrains/src/main/resources/kbnav/walk-skip.json"]) {
    assert.deepEqual(JSON.parse(readFileSync(join(here, "..", copy), "utf8")), src, `${copy} is the build's copy of shared/nav/walk-skip.json`);
  }
  assert.equal(readFileSync(join(here, "..", "vscode/lib/kb-walk.js"), "utf8"), readFileSync(join(here, "..", "shared/nav/kb-walk.cjs"), "utf8"));
});
