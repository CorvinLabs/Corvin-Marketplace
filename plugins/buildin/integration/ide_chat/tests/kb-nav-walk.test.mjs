// The files the navigation lists (shared/nav/kb-walk.cjs; Java twin KbWalk.java, held to the same tests/kb-nav-files-cases.json): in a
// trusted window and a git work tree exactly git's view (git ls-files, run so that no repository-controlled program can start), else a
// plain walk that skips only walk-skip.json (review 2026-12-16 round 12: the own .gitignore engine was removed).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync, symlinkSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const W = createRequire(import.meta.url)("../shared/nav/kb-walk.cjs");
const C = JSON.parse(readFileSync(join(here, "kb-nav-files-cases.json"), "utf8"));
const hasGit = spawnSync("git", ["--version"]).status === 0;
const git = (d, ...a) => spawnSync("git", ["-C", d, ...a], { encoding: "utf8" });

function materialise(withGit) {
  const d = mkdtempSync(join(tmpdir(), "kb-files-"));
  if (withGit) { git(d, "init", "-q"); git(d, "config", "user.email", "t@t"); git(d, "config", "user.name", "t"); }
  for (const [f, c] of Object.entries(C.files)) {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    writeFileSync(join(d, f), c);
  }
  for (const [from, to] of Object.entries(C.links)) symlinkSync(join(d, to), join(d, from), "dir");
  if (withGit) { git(d, "add", "-f", ...C.tracked); git(d, "commit", "-qm", "t"); }
  return d;
}

test("a trusted git work tree: exactly git's own list, from every start (tracked-but-ignored files included)", { skip: !hasGit && "git is not installed" }, async () => {
  const d = materialise(true);
  try {
    for (const start of C.starts) {
      const exp = git(d, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", start || ".").stdout.split("\0").filter(Boolean).sort();
      const r = await W.listFiles(d, start, { trusted: true, max: 10000 });
      assert.equal(r.mode, "git", start);
      assert.deepEqual([...r.files].sort(), exp, `from "${start}"`);
      assert.equal(r.capped, false);
    }
    const all = await W.listFiles(d, "", { trusted: true, max: 10000 });
    assert.ok(all.files.includes("bridges/discord/package-lock.json"), "a tracked file that .gitignore ignores is listed");
    assert.ok(!all.files.some((f) => f.startsWith(".ruff_cache/") || f.startsWith(".claude/worktrees/")), "git's ignores apply");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("no git answer (untrusted, not a work tree, git missing): the plain walk, labelled, pinned by the shared cases", async () => {
  for (const [withGit, opts] of [[false, { trusted: true }], [true, { trusted: false }], [true, { trusted: true, gitBin: "/nonexistent/git" }]]) {
    if (withGit && !hasGit) continue;
    const d = materialise(withGit);
    try {
      for (const start of C.starts) {
        const r = await W.listFiles(d, start, { ...opts, max: 10000 });
        assert.equal(r.mode, "walk", `${JSON.stringify(opts)} ${start}`);
        assert.deepEqual(r.files, C.walk[start], `walk from "${start}"`);
        assert.equal(r.startSkipped, C.startSkipped.includes(start), `startSkipped from "${start}"`);
      }
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});

test("git never runs a program the repository names (core.fsmonitor), and the arguments are fixed", { skip: !hasGit && "git is not installed" }, async () => {
  const d = materialise(true);
  const marker = join(d, "..", `${d.split("/").pop()}-fsmonitor-ran`);
  const evil = join(d, "..", `${d.split("/").pop()}-evil.sh`);
  try {
    writeFileSync(evil, `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(evil, 0o755);
    git(d, "config", "core.fsmonitor", evil);
    git(d, "config", "core.hooksPath", d);
    const r = await W.listFiles(d, "", { trusted: true, max: 10000 });
    assert.equal(r.mode, "git");
    assert.ok(!existsSync(marker), "the planted fsmonitor program did not run");
    git(d, "status", "--porcelain");                                      // positive control: plain git does run it
    assert.ok(existsSync(marker), "positive control: `git status` in that repository runs the planted program");
    assert.deepEqual(W.gitArgs("core").slice(0, 7), ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", W.gitArgs("")[4], "-c", "core.untrackedCache=false"]);
    assert.deepEqual(W.gitArgs("core").slice(7), ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "core"]);
  } finally { rmSync(d, { recursive: true, force: true }); rmSync(marker, { force: true }); rmSync(evil, { force: true }); }
});

test("caps and cancellation: an output or file cap is a cut, a cancel is reported, a start through a folder link is empty", async () => {
  if (hasGit) {
    const d = materialise(true);
    try {
      const small = await W.listFiles(d, "", { trusted: true, max: 2 });
      assert.ok(small.capped && small.files.length === 2, "the file cap");
      const over = await W.listFiles(d, "", { trusted: true, max: 10000, maxBytes: 40 });
      assert.ok(over.mode === "git" && over.capped, "the output cap is a cut, never a complete list");
      const token = { isCancellationRequested: true, onCancellationRequested: () => ({ dispose() {} }) };
      const c = await W.listFiles(d, "", { trusted: true, max: 10000, token });
      assert.ok(c.cancelled && c.files.length === 0);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
  const d = materialise(false);
  try {
    for (let i = 0; i < 500; i++) writeFileSync(join(d, "core", `f${i}.py`), "");
    let n = 0;
    const token = { get isCancellationRequested() { return ++n > 50; } };
    const c = await W.listFiles(d, "", { max: 10000, token });
    assert.ok(c.cancelled && c.files.length < 60, `the token is read before every entry (${c.files.length} files)`);
    assert.deepEqual((await W.listFiles(d, "linked", { max: 100 })).files, [], "a start through a folder link lists nothing");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("the skip list is the one file both hosts read", () => {
  const src = JSON.parse(readFileSync(join(here, "..", "shared", "nav", "walk-skip.json"), "utf8"));
  for (const copy of ["vscode/lib/kb-walk-skip.json", "jetbrains/src/main/resources/kbnav/walk-skip.json"]) {
    assert.deepEqual(JSON.parse(readFileSync(join(here, "..", copy), "utf8")), src, `${copy} is the build's copy of shared/nav/walk-skip.json`);
  }
  assert.equal(readFileSync(join(here, "..", "vscode/lib/kb-walk.js"), "utf8"), readFileSync(join(here, "..", "shared/nav/kb-walk.cjs"), "utf8"));
});
