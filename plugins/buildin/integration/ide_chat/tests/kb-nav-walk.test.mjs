// The files the navigation lists (shared/nav/kb-walk.cjs; Java twin KbWalk.java, held to the same tests/kb-nav-files-cases.json): in a
// trusted window and a git work tree exactly git's view (git ls-files, run so that no repository-controlled program can start), else a
// plain walk that skips only walk-skip.json (review 2026-12-16 round 12: the own .gitignore engine was removed).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync, symlinkSync, chmodSync } from "node:fs";
import { createHash } from "node:crypto";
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
    assert.deepEqual(W.gitArgs("core"), ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", W.gitArgs("")[4], "-c", "core.untrackedCache=false",
      "-c", "protocol.allow=never", "ls-files", "-z", "--stage", "--cached", "--others", "--exclude-standard", "--", "core"]);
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

// ---- review round 13 ----

test("a partial clone cannot make git fetch through the repository's transport (file:// upload-pack and ssh)", { skip: (!hasGit || process.platform === "win32") && "git and sh needed" }, async () => {
  for (const kind of ["file", "ssh"]) {
    const d = mkdtempSync(join(tmpdir(), "kb-promisor-"));
    const repo = join(d, "r");
    const marker = join(d, "PWNED");
    try {
      assert.equal(spawnSync("sh", [join(here, "kb-nav-promisor.sh"), repo, kind, marker]).status, 0);
      const r = await W.listFiles(repo, "sub", { trusted: true, max: 100 });
      assert.equal(r.mode, "git", kind);
      assert.ok(!existsSync(marker), `${kind}: the repository's transport program did not run`);
      git(repo, "ls-files", "-z", "--others", "--exclude-standard", "--", "sub");   // positive control: plain git does run it
      assert.ok(existsSync(marker), `${kind}: positive control - plain git ls-files runs it`);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});

test("a git that hangs is killed with everything it started", { skip: process.platform === "win32" && "a POSIX shell script" }, async () => {
  const d = mkdtempSync(join(tmpdir(), "kb-hang-"));
  try {
    const fake = join(d, "git");
    writeFileSync(fake, `#!/bin/sh\n(sleep 1; touch '${join(d, "grandchild-ran")}') &\nsleep 30\n`);
    chmodSync(fake, 0o755);
    const t0 = performance.now();
    const r = await W.listFiles(d, "", { trusted: true, gitBin: fake, timeout: 200, max: 100 });
    assert.ok(performance.now() - t0 < 2000, "the timeout ended the call");
    assert.equal(r.mode, "walk", "a timed-out git falls back to the plain walk");
    await new Promise((res) => setTimeout(res, 1500));
    assert.ok(!existsSync(join(d, "grandchild-ran")), "the grandchild was killed too");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("submodules and nested repositories are listed from their own work trees", { skip: !hasGit && "git is not installed" }, async () => {
  const d = mkdtempSync(join(tmpdir(), "kb-sub-"));
  try {
    const lib = join(d, "lib"); const top = join(d, "top");
    for (const r of [lib, top]) { mkdirSync(r); git(r, "init", "-q"); git(r, "config", "user.email", "t@t"); git(r, "config", "user.name", "t"); }
    mkdirSync(join(lib, "decisions")); writeFileSync(join(lib, "decisions", "ADR-0001.md"), "x"); writeFileSync(join(lib, ".gitignore"), "*.tmp\n"); writeFileSync(join(lib, "decisions", "x.tmp"), "");
    git(lib, "add", "."); git(lib, "commit", "-qm", "t");
    writeFileSync(join(top, "a.md"), ""); git(top, "add", "."); git(top, "commit", "-qm", "t");
    assert.equal(spawnSync("git", ["-C", top, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "kb"]).status, 0);
    git(top, "commit", "-qm", "sub");
    const all = await W.listFiles(top, "", { trusted: true, max: 100 });
    assert.deepEqual([...all.files].sort(), [".gitmodules", "a.md", "kb/.gitignore", "kb/decisions/ADR-0001.md"], "the submodule's files, its .gitignore honoured");
    assert.equal(all.approx, false);
    const inside = await W.listFiles(top, "kb/decisions", { trusted: true, max: 100 });
    assert.deepEqual(inside.files, ["kb/decisions/ADR-0001.md"], "a start inside the submodule");
    // not checked out: walked (nothing there), never a crash
    git(top, "submodule", "deinit", "-q", "-f", "kb");
    const gone = await W.listFiles(top, "", { trusted: true, max: 100 });
    assert.deepEqual([...gone.files].sort(), [".gitmodules", "a.md"]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// a .git/index written by hand: entries "../outside.md", "/etc/hostname", "a\\b", "C:x", "ok.md"
function handIndex(repo, names) {
  const sha = Buffer.from(git(repo, "hash-object", "-w", "--stdin").stdout.trim() || "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391", "hex");
  let body = Buffer.concat([Buffer.from("DIRC"), Buffer.from([0, 0, 0, 2]), Buffer.from(new Uint32Array([0]).buffer)]);
  body.writeUInt32BE(names.length, 8);
  for (const n of [...names].sort()) {
    const head = Buffer.alloc(40); head.writeUInt32BE(0o100644, 24);
    const nb = Buffer.from(n);
    const flags = Buffer.alloc(2); flags.writeUInt16BE(Math.min(nb.length, 0xfff));
    let e = Buffer.concat([head, sha, flags, nb]);
    e = Buffer.concat([e, Buffer.alloc(8 - (e.length % 8))]);
    body = Buffer.concat([body, e]);
  }
  writeFileSync(join(repo, ".git", "index"), Buffer.concat([body, createHash("sha1").update(body).digest()]));
}

test("names a hand-made .git/index gives are dropped when they lead outside the folder", { skip: !hasGit && "git is not installed" }, async () => {
  const d = mkdtempSync(join(tmpdir(), "kb-idx-"));
  try {
    const repo = join(d, "r"); mkdirSync(repo); git(repo, "init", "-q");
    writeFileSync(join(d, "outside.md"), "ADR-0001");
    handIndex(repo, ["../outside.md", "/etc/hostname", "a\\b.md", "C:x.md", "ok.md", "x/../../y.md"]);
    const raw = git(repo, "ls-files", "-z", "--cached").stdout.split("\0").filter(Boolean);
    assert.ok(raw.includes("../outside.md") || raw.includes("/etc/hostname"), `positive control: git reports the crafted names (${JSON.stringify(raw)})`);
    const r = await W.listFiles(repo, "", { trusted: true, max: 100 });
    assert.deepEqual(r.files, ["ok.md"], "only the safe name is kept");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("the git executable comes from PATH outside the workspace folders, never from the current folder", () => {
  if (process.platform === "win32") return;
  const d = mkdtempSync(join(tmpdir(), "kb-path-"));
  const saved = process.env.PATH;
  try {
    const ws = join(d, "workspace", "bin"); mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, "git"), "#!/bin/sh\n"); chmodSync(join(ws, "git"), 0o755);
    process.env.PATH = [ws, ".", "", saved].join(":");
    const g = W.resolveGit([join(d, "workspace")]);
    assert.ok(g && g !== join(ws, "git") && g.startsWith("/"), `a git outside the workspace: ${g}`);
    assert.equal(W.resolveGit([join(d, "workspace")], join(ws, "git")), g, "a preferred git inside the workspace is refused");
    process.env.PATH = [ws, "."].join(":");
    assert.equal(W.resolveGit([join(d, "workspace")]), null, "none left: no git (the plain walk)");
  } finally { process.env.PATH = saved; rmSync(d, { recursive: true, force: true }); }
});
