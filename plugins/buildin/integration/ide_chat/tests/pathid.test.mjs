// The platform-proof path identity (docs/ADR-0014): every rule of vscode/src/pathid.js from the shared catalogue
// (tests/kb-nav-pathid-cases.json), the volume probe against stand-in file systems AND the real one, and the folded anchor index.
//   node --test tests/pathid.test.mjs
//   CORVIN_TEST_CI_DIR=<a folder on a case-insensitive volume>   also proves the probe on a real case-insensitive volume
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, mkdtempSync, writeFileSync, symlinkSync, mkdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const P = require("../vscode/src/pathid.js");
const A = require("../vscode/src/anchors.js");
const CASES = JSON.parse(readFileSync(join(here, "kb-nav-pathid-cases.json"), "utf8"));

test("stripExtended: the \\\\?\\ forms become the ordinary ones", () => {
  for (const [input, want] of CASES.stripExtended) assert.equal(P.stripExtended(input), want, input);
});

test("normaliseRel: separators, Unicode form C, nothing that leaves the repository", () => {
  for (const c of CASES.normaliseRel) {
    const got = P.normaliseRel(c.in);
    if (c.refused) assert.deepEqual(got, { refused: c.refused }, JSON.stringify(c));
    else assert.deepEqual(got, { rel: c.rel }, JSON.stringify(c));
  }
});

test("windowsProblem: reserved device names, trailing dot or space, streams", () => {
  for (const [rel, want] of CASES.windowsProblem) assert.equal(P.windowsProblem(rel), want, rel);
});

test("foldKey: case folds only on a case-insensitive volume; Unicode form C always", () => {
  for (const c of CASES.foldKey) assert.equal(P.foldKey(c.rel, c.insensitive), c.key, JSON.stringify(c));
});

test("chooseRepo: the fixed order, and how sure the answer is", () => {
  for (const c of CASES.chooseRepo) assert.deepEqual(P.chooseRepo(c.facts), c.expect, c.name);
});

test("parseRenames and followRenames", () => {
  for (const c of CASES.parseRenames) assert.deepEqual(P.parseRenames(c.text), c.pairs, JSON.stringify(c));
  for (const c of CASES.followRenames) assert.equal(P.followRenames(c.pairs, c.rel), c.to, JSON.stringify(c));
});

// ---- the volume probe --------------------------------------------------------------------------------------------------------------

/** A stand-in file system: `names` are the real entries; `ci` makes lookups ignore case; `ino` gives each its inode. */
function fakeFs({ names, ci, ino = (n) => names.indexOf(n) + 1 }) {
  const find = (p) => names.find((n) => (ci ? n.toLowerCase() === p.toLowerCase() : n === p));
  return { statSync(p) { const n = find(p); if (!n) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); return { dev: 7, ino: ino(n) }; } };
}

test("probeCaseInsensitive: the same inode under the swapped spelling means case-insensitive; anything else does not", () => {
  const root = "/Users/Me/Repo";
  assert.equal(P.probeCaseInsensitive(root, fakeFs({ names: [root], ci: true })), true, "macOS default volume");
  assert.equal(P.probeCaseInsensitive(root, fakeFs({ names: [root], ci: false })), false, "Linux ext4, case-sensitive APFS");
  // a different directory that happens to carry the swapped name is another file, not the same one
  assert.equal(P.probeCaseInsensitive(root, fakeFs({ names: [root, "/uSERS/mE/rEPO"], ci: false })), false);
  assert.equal(P.probeCaseInsensitive("/1234/5678", fakeFs({ names: ["/1234/5678"], ci: true })), null, "no cased letter: unknown, the caller keeps the exact comparison");
  assert.equal(P.probeCaseInsensitive("/missing/Dir", fakeFs({ names: [], ci: true })), null, "the root does not exist");
  assert.equal(P.probeCaseInsensitive("", fakeFs({ names: [] })), null);
  // a file system with no inode numbers: equal only when the swapped spelling resolved to a file that reports none either
  assert.equal(P.probeCaseInsensitive(root, fakeFs({ names: [root], ci: true, ino: () => 0 })), true);
});

test("probeCaseInsensitive on the real file system of this machine", () => {
  const dir = mkdtempSync(join(tmpdir(), "Pathid-Probe-"));
  try {
    const got = P.probeCaseInsensitive(dir);
    assert.ok(got === true || got === false, `the probe answers on a real volume: ${got}`);
    // an assertion that can fail on each real volume kind: a file created with mixed case is reachable by its other spelling exactly when
    // the probe says so
    writeFileSync(join(dir, "MixedCase.txt"), "x");
    let reachable = true;
    try { readFileSync(join(dir, "mixedcase.txt")); } catch { reachable = false; }
    assert.equal(got, reachable, `the probe (${got}) agrees with what the volume does (${reachable})`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("probeCaseInsensitive on a case-insensitive volume (CORVIN_TEST_CI_DIR)", (t) => {
  const base = process.env.CORVIN_TEST_CI_DIR;
  if (!base) { t.skip("CORVIN_TEST_CI_DIR does not name a folder on a case-insensitive volume"); return; }
  const dir = mkdtempSync(join(base, "Pathid-Ci-"));
  try { assert.equal(P.probeCaseInsensitive(dir), true); } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- real path ---------------------------------------------------------------------------------------------------------------------

test("realpath: native resolver first, plain one next, the input when the path is missing, a symlink resolved", () => {
  const nativeFs = { realpathSync: Object.assign(() => "/plain", { native: () => "\\\\?\\C:\\Real\\Spelling" }) };
  assert.equal(P.realpath("c:\\real\\spelling", nativeFs), "C:\\Real\\Spelling", "the on-disk spelling, without the \\\\?\\ prefix");
  assert.equal(P.realpath("/x", { realpathSync: () => "/plain" }), "/plain", "no native resolver");
  assert.equal(P.realpath("/gone", { realpathSync: Object.assign(() => { throw new Error("ENOENT"); }, { native: () => { throw new Error("ENOENT"); } }) }), "/gone");
  const dir = mkdtempSync(join(tmpdir(), "pathid-real-"));
  try {
    mkdirSync(join(dir, "target"));
    writeFileSync(join(dir, "target", "f.txt"), "x");
    symlinkSync(join(dir, "target"), join(dir, "link"));
    assert.equal(P.realpath(join(dir, "link", "f.txt")), P.realpath(join(dir, "target", "f.txt")), "a symlink resolves to the file it names");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readMarker: a small regular file with a valid name; nothing else", () => {
  const dir = mkdtempSync(join(tmpdir(), "pathid-marker-"));
  try {
    assert.equal(P.readMarker(dir), null, "no file");
    writeFileSync(join(dir, P.MARKER_FILE), "CorvinOS\nignored second line\n");
    assert.equal(P.readMarker(dir), "CorvinOS");
    writeFileSync(join(dir, P.MARKER_FILE), "../../etc\n");
    assert.equal(P.readMarker(dir), null, "an invalid name");
    writeFileSync(join(dir, P.MARKER_FILE), "x".repeat(300));
    assert.equal(P.readMarker(dir), null, "too large");
    rmSync(join(dir, P.MARKER_FILE));
    writeFileSync(join(dir, "real"), "CorvinOS");
    symlinkSync(join(dir, "real"), join(dir, P.MARKER_FILE));
    assert.equal(P.readMarker(dir), null, "a symlink is not a marker");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- the anchor index, folded ------------------------------------------------------------------------------------------------------

const ent = (key, id, paths, evidence = null, type = "decision") => ({ key, id, type, status: "accepted", title: `t ${id}`, realization: null, former_ids: [], paths, docs: [], commits: [],
  evidence, parent: null, rels: { implements: [], depends_on: [], supersedes: [] } });
function index(ents) {
  return new A.AnchorIndex(A.parseAnchors({ kb: { project: "corvin", anchor_repo: "CorvinOS", graph_state: "ok", built_at: null, entities: ents.length, anchors: ents.length, skipped: 0 },
    etag: null, truncated: false, entities: ents }));
}

test("a file on a case-insensitive volume matches paths: written in another case; on a case-sensitive one it does not", () => {
  const ix = index([ent("K1", "ADR-0001", ["Core/Foo.py"]), ent("K2", "ADR-0002", ["docs/*.MD"]), ent("K3", "ADR-0003", ["Scripts/"]), ent("K4", "ADR-0004", ["core/*/bar.py"])]);
  const ids = (loc) => ix.constraining(loc).map((e) => e.id).sort();
  for (const [rel, want] of [["core/foo.py", ["ADR-0001"]], ["CORE/FOO.PY", ["ADR-0001"]], ["Docs/readme.md", ["ADR-0002"]], ["scripts/x/y.py", ["ADR-0003"]], ["CORE/Sub/BAR.py", ["ADR-0004"]]]) {
    assert.deepEqual(ids({ repo: "CorvinOS", repoRel: rel, insensitive: true }), want, `insensitive: ${rel}`);
  }
  assert.deepEqual(ids({ repo: "CorvinOS", repoRel: "core/foo.py", insensitive: false }), [], "case-sensitive: another spelling is another file");
  assert.deepEqual(ids({ repo: "CorvinOS", repoRel: "core/foo.py" }), [], "a loc without the probe result keeps the exact comparison");
  assert.deepEqual(ids({ repo: "CorvinOS", repoRel: "Core/Foo.py" }), ["ADR-0001"], "the exact spelling still matches");
  assert.deepEqual(ids({ repo: "CorvinOS", repoRel: "Core/Foo.py", insensitive: true }), ["ADR-0001"], "and also on a case-insensitive volume");
});

test("a decomposed (NFD) file name matches a composed (NFC) pattern, on any volume", () => {
  const ix = index([ent("K1", "ADR-0001", ["docs/caf\u00e9.md"])]);
  const nfd = "docs/caf\u0065\u0301.md";
  assert.deepEqual(ix.constraining({ repo: "CorvinOS", repoRel: nfd }).map((e) => e.id), ["ADR-0001"]);
  assert.deepEqual(ix.constraining({ repo: "CorvinOS", repoRel: nfd, insensitive: true }).map((e) => e.id), ["ADR-0001"]);
});

test("recorded task evidence is found across a case difference on a case-insensitive volume only", () => {
  const task = ent("T1", "T-0001", [], { call_site: "Core/Foo.py", e2e_test: "tests/Test_Foo.py", commit: null, repo: "CorvinOS" }, "task");
  const ix = index([task]);
  const keys = (loc) => ix.tasksFor(loc).recorded.map((r) => r.ent.id);
  assert.deepEqual(keys({ repo: "CorvinOS", repoRel: "core/foo.py", insensitive: true }), ["T-0001"]);
  assert.deepEqual(keys({ repo: "CorvinOS", repoRel: "TESTS/test_foo.PY", insensitive: true }), ["T-0001"]);
  assert.deepEqual(keys({ repo: "CorvinOS", repoRel: "core/foo.py", insensitive: false }), []);
  assert.deepEqual(keys({ repo: "CorvinOS", repoRel: "Core/Foo.py", insensitive: false }), ["T-0001"]);
});

test("the folded view costs nothing until a case-insensitive file asks for it", () => {
  const ix = index([ent("K1", "ADR-0001", ["a/*.py"])]);
  ix.constraining({ repo: "CorvinOS", repoRel: "a/x.py" });
  assert.equal(ix._folded, undefined, "a case-sensitive query builds no folded buckets");
  ix.constraining({ repo: "CorvinOS", repoRel: "A/X.PY", insensitive: true });
  assert.ok(ix._folded instanceof Map);
});

// ---- moved files, through a real git ------------------------------------------------------------------------------------------------

function git(dir, ...args) {
  const r = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-C", dir, ...args], { encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t.t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t.t", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

test("movedTo asks a real git where a file went: one move, two moves, a file that never moved, a deleted one", async (t) => {
  if (spawnSync("git", ["--version"]).status !== 0) { t.skip("git is not available"); return; }
  const dir = mkdtempSync(join(tmpdir(), "pathid-git-"));
  try {
    git(dir, "init", "-q");
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "lib/a.py"), "line one\nline two\nline three\nline four\nline five\n");
    writeFileSync(join(dir, "lib/keep.py"), "stays\n");
    writeFileSync(join(dir, "lib/gone.py"), "will be deleted\nwith some content so it is not tiny\n");
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "one");
    git(dir, "mv", "lib/a.py", "lib/b.py"); git(dir, "commit", "-qm", "rename a to b");
    git(dir, "mv", "lib/b.py", "lib/sub_c.py"); git(dir, "commit", "-qm", "rename b to c");
    git(dir, "rm", "-q", "lib/gone.py"); git(dir, "commit", "-qm", "delete");
    assert.equal(await P.movedTo("git", dir, "lib/b.py"), "lib/sub_c.py", "one move away from the older name");
    assert.equal(await P.movedTo("git", dir, "lib/a.py"), "lib/sub_c.py", "moved twice: the latest name");
    assert.equal(await P.movedTo("git", dir, "lib/keep.py"), null, "never moved");
    assert.equal(await P.movedTo("git", dir, "lib/gone.py"), null, "deleted, not moved");
    assert.equal(await P.movedTo("git", dir, "lib/never_existed.py"), null);
    assert.equal(await P.movedTo(null, dir, "lib/a.py"), null, "no git");
    assert.equal(await P.movedTo("git", join(dir, "missing"), "lib/a.py"), null, "not a repository: null, no throw");
    // a name git has to quote (a non-ASCII name with quotepath off is listed as is; one with a tab or quote is skipped, never guessed)
    writeFileSync(join(dir, "lib/caf\u00e9.py"), "x\ny\nz\nw\nv\n");
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "umlaut");
    git(dir, "mv", "lib/caf\u00e9.py", "lib/caf\u00e9_neu.py"); git(dir, "commit", "-qm", "rename umlaut");
    assert.equal(await P.movedTo("git", dir, "lib/caf\u00e9.py"), "lib/caf\u00e9_neu.py", "a non-ASCII name is not quoted away");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("movedTo is bounded: a git that hangs is answered with null after the timeout, and the environment hands git no GIT_* variable", async () => {
  const seen = [];
  const fakeExec = (bin, args, opts, cb) => { seen.push({ args, opts }); cb(Object.assign(new Error("timeout"), { killed: true }), ""); };
  assert.equal(await P.movedTo("/usr/bin/git", "/x", "a.py", { exec: fakeExec, timeoutMs: 50 }), null);
  assert.equal(seen[0].opts.timeout, 50);
  assert.ok(seen[0].opts.maxBuffer > 0 && seen[0].opts.windowsHide === true);
  process.env.GIT_DIR = "/should/not/leak";
  try { assert.equal(Object.keys(seen[0].opts.env).some((k) => /^GIT_(DIR|WORK_TREE|INDEX_FILE)$/i.test(k)), false); } finally { delete process.env.GIT_DIR; }
  assert.equal(P.gitEnv().GIT_TERMINAL_PROMPT, "0");
  const okExec = (bin, args, opts, cb) => cb(null, "R100\told.py\tnew.py\n");
  assert.equal(await P.movedTo("/usr/bin/git", "/x", "old.py", { exec: okExec }), "new.py");
  const throwing = () => { throw new Error("spawn failed"); };
  assert.equal(await P.movedTo("/usr/bin/git", "/x", "old.py", { exec: throwing }), null, "a spawn that throws is null");
});
