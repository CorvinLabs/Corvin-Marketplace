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
