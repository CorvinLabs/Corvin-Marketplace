// Worst-case inputs for every entry point that processes knowledge-base, model or file text on the editor's thread (review 2026-12-16
// round 6): tests/kb-nav-worst-case.json, the same file jetbrains WorstCaseE2E runs. The frontmatter parser and the anchor index's glob
// matching (with its per-query step budget) each finish within the budget; the grammar and single globs are pinned by
// tests/kb-refs-perf.test.mjs and tests/anchors.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const K = require("../vscode/src/kbresolve.js");
const A = require("../vscode/src/anchors.js");
const W = JSON.parse(readFileSync(join(here, "kb-nav-worst-case.json"), "utf8"));
const build = (parts, i = 0) => parts.map(([s, n]) => s.replace(/\{i\}/g, String(i)).repeat(n)).join("");

test("worst case: the frontmatter parser of a knowledge-base file", () => {
  assert.ok(W.frontmatter.length >= 7);
  const slow = [];
  for (const c of W.frontmatter) {
    const lines = c.lines.map((l) => build(l));
    const t0 = performance.now();
    K.frontmatterLists(lines);
    const ms = performance.now() - t0;
    process.stderr.write(`[worst case] ${ms.toFixed(1).padStart(8)} ms  frontmatter: ${c.name}\n`);
    if (ms > (c.budget_ms || W.budget_ms)) slow.push(`${c.name}: ${ms.toFixed(0)} ms`);
  }
  assert.deepEqual(slow, []);
});

test("worst case: the anchor index's glob matching for one file, bounded by its step budget (partial answer + exhausted flag)", () => {
  const slow = [];
  for (const c of W.anchors) {
    const ents = [];
    for (let i = 0; i < c.count; i++) {
      ents.push({ key: `K${i}`, id: `ADR-${String(i % 10000).padStart(4, "0")}`, type: "decision", status: "accepted", title: "t", realization: null,
        former_ids: [], paths: [build(c.pattern, i)], docs: [], commits: [], evidence: null, parent: null, rels: { implements: [], depends_on: [], supersedes: [] } });
    }
    const ix = new A.AnchorIndex(A.parseAnchors({ kb: { project: "corvin", anchor_repo: "CorvinOS", graph_state: "ok", built_at: null, entities: c.count, anchors: c.count, skipped: 0 },
      etag: null, truncated: false, entities: ents }));
    const budget = A.globBudget();
    const t0 = performance.now();
    ix.constraining({ repo: "CorvinOS", repoRel: build(c.path) }, budget);
    ix.tasksFor({ repo: "CorvinOS", repoRel: build(c.path) }, budget);
    const ms = performance.now() - t0;
    process.stderr.write(`[worst case] ${ms.toFixed(1).padStart(8)} ms  anchors: ${c.name} (budget ${budget.exhausted ? "exhausted" : "left " + budget.left})\n`);
    if (ms > (c.budget_ms || W.budget_ms)) slow.push(`${c.name}: ${ms.toFixed(0)} ms`);
    if (c.expect_exhausted === false) assert.equal(budget.exhausted, false, `${c.name}: an ordinary index stays within the budget`);
  }
  assert.deepEqual(slow, []);
});

test("an over-long path entry is dropped, never cut (a cut glob is another glob); the limit is the console's 2 048", () => {
  const p = A.parseAnchors({ kb: { project: "corvin", anchor_repo: null, graph_state: "ok", built_at: null, entities: 1, anchors: 3, skipped: 0 }, etag: null, truncated: false,
    entities: [{ key: "K", id: "ADR-0001", type: "decision", status: "accepted", title: "t", former_ids: [], paths: ["a/".repeat(1100) + "*.py", "core/" + "x".repeat(2043), "ok/*.py"], docs: [], commits: [],
      evidence: { call_site: "c/".repeat(1100), e2e_test: "t.py", commit: null, repo: null }, parent: null, rels: {} }] });
  assert.equal(A.MAX_ENTRY, 2048);
  assert.deepEqual(p.entities[0].paths, ["core/" + "x".repeat(2043), "ok/*.py"]);
  assert.equal(p.entities[0].evidence.call_site, null);
  assert.equal(p.entities[0].evidence.e2e_test, "t.py");
});

test("worst case: an ~8 MiB anchor index stays within its memory and time budget (read once, queried 20 times)", async () => {
  const { spawnSync } = await import("node:child_process");
  const rows = [];
  for (let i = 0; i < W.index.length; i++) {
    const r = spawnSync(process.execPath, ["--expose-gc", join(here, "worst-case-index.mjs"), String(i)], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    assert.equal(r.status, 0, r.stderr);
    rows.push(...r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  }
  assert.equal(rows.length, W.index.length);
  const bad = [];
  for (const x of rows) {
    process.stderr.write(`[worst case] index: ${x.name}: ${x.entries} entries, read ${x.buildMs.toFixed(0)} ms, query <= ${x.maxQueryMs.toFixed(0)} ms, heap +${x.heapMB.toFixed(1)} MB, compiled ${x.compiled}${x.capHit ? " (cap)" : ""}\n`);
    if (x.heapMB > W.index_budget_mb) bad.push(`${x.name}: ${x.heapMB.toFixed(0)} MB`);
    if (x.buildMs > W.index_budget_ms || x.maxQueryMs > W.index_budget_ms) bad.push(`${x.name}: read ${x.buildMs.toFixed(0)} ms, query ${x.maxQueryMs.toFixed(0)} ms`);
    if (x.compiled > A.MAX_COMPILED_CHARS) bad.push(`${x.name}: compiled ${x.compiled} > the cap`);
  }
  assert.deepEqual(bad, []);
});
