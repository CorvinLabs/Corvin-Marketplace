// Adversarial lines for the reference grammar: every case of tests/kb-refs-perf.json is scanned within its budget (the JetBrains port
// runs the same file in KbRefsPerfE2E). A run of n path-segment characters used to cost n^2 (review 2026-12-16 round 3).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// loaded the way the webview loads it (a script that sets window.CorvinKbRefs), as tests/kb-refs.test.mjs does
const Refs = (() => { const box = {}; new Function("window", "module", readFileSync(join(here, "../shared/webview/kb-refs.js"), "utf8"))(box, undefined); return box.CorvinKbRefs; })();
const P = JSON.parse(readFileSync(join(here, "kb-refs-perf.json"), "utf8"));
const build = (c) => c.parts.map(([s, n]) => s.repeat(n)).join("");

test("adversarial lines: each scanned within the budget (and every scan terminates)", () => {
  assert.ok(P.cases.length >= 20);
  Refs.scan("warm up ADR-0001 a/b.py:1 repo:X/a.py f.py::x corvin_decisions/decisions/ADR-0001.md");
  const slow = [];
  for (const c of P.cases) {
    const text = build(c);
    const t0 = process.hrtime.bigint();
    Refs.scan(text, c.context ? { context: c.context } : undefined);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    process.stderr.write(`[kb-refs perf] ${ms.toFixed(1).padStart(8)} ms  ${c.name} (${text.length} chars)\n`);
    if (ms > (c.budget_ms || P.budget_ms)) slow.push(`${c.name}: ${ms.toFixed(0)} ms`);
  }
  assert.deepEqual(slow, [], `over the ${P.budget_ms} ms budget`);
});
