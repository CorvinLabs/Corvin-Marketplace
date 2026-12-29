// The resolution rules both editors share (vscode/src/kbresolve.js; the Java port KbResolve.java runs the same file in jetbrains/test.sh):
// the order of the knowledge bases asked, a live id before a renumbered one, where a task's evidence lies.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const K = require("../vscode/src/kbresolve.js");
const C = JSON.parse(readFileSync(join(here, "kb-nav-resolve-cases.json"), "utf8"));

test("contextOrder: every shared case (the repo map's kb is step 3 in both hosts)", () => {
  assert.ok(C.order.length >= 5);
  for (const c of C.order) assert.deepEqual(K.contextOrder(c.facts), c.expected, c.name);
});

test("resolveId: every shared case (a live id first, else its former id; order first, others named)", () => {
  assert.ok(C.resolve.length >= 9);
  for (const c of C.resolve) {
    const kbs = c.kbs.map((k) => K.fromLists({ project: k.project, ents: k.ents.map(([key, id, status]) => ({ key, id, status })), former: k.former }));
    assert.deepEqual(K.resolveId(kbs, c.order, c.id), c.expected, c.name);
  }
});

test("evidenceBase: every shared case (kb.py's _repo_dir)", () => {
  assert.ok(C.evidence.length >= 10);
  for (const c of C.evidence) assert.deepEqual(K.evidenceBase(c.repo, c.kb_repo, c.project), c.kb ? { kb: true } : { repo: c.repo }, c.name);
});

test("safeKbPath: every shared hostile/plain path case (refused by its text, before any file-system call)", () => {
  const cases = JSON.parse(readFileSync(join(here, "kb-nav-path-cases.json"), "utf8")).cases;
  assert.ok(cases.length >= 25);
  for (const c of cases) {
    const got = K.safeKbPath(c.value);
    if (c.ok) assert.deepEqual(got, { repo: c.repo, rest: c.rest }, JSON.stringify(c.value));
    else assert.deepEqual(got, { refused: c.why }, JSON.stringify(c.value));
  }
});

test("the VS Code host checks the text first: no fs call for a refused path (kbnav.js evidenceUri / expandEntry call safeKbPath before any fs)", () => {
  // the source order is the guarantee the real-window check in vscode/test/nav-suite.js measures; here: both call sites go through safeKbPath
  const src = readFileSync(join(here, "../vscode/src/kbnav.js"), "utf8");
  for (const fn of ["async expandEntry(", "evidenceUri(pid, ev, kind"]) {
    const body = src.slice(src.indexOf(fn), src.indexOf(fn) + 900);
    const guard = body.indexOf("R.safeKbPath(");
    const firstFs = Math.min(...["fs.", "realpath(", "this.baseFor(", "this.dirOfRepo("].map((t) => { const i = body.indexOf(t); return i < 0 ? Infinity : i; }));
    assert.ok(guard > 0 && guard < firstFs, `${fn}: safeKbPath before the first file-system or folder lookup`);
  }
});

test("frontmatterLists: every shared case (hand-written; the JetBrains port answers the same - KbResolveE2E)", () => {
  const C2 = JSON.parse(readFileSync(join(here, "kb-nav-frontmatter-cases.json"), "utf8")).cases;
  assert.ok(C2.length >= 14);
  for (const c of C2) assert.deepEqual(K.frontmatterLists(c.lines), c.expect, c.name);
});
