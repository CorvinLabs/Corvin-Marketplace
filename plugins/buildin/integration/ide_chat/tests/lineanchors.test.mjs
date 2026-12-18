// Line-level anchors (Corvin-Knowledge ADR-2355): the request url, which rows carry a line, which cover a line, the lens title - and the
// relay allowlist that admits exactly these requests and nothing wider.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { isAllowedApi } from "../shared/client/corvin-client.mjs";

const require = createRequire(import.meta.url);
const { codeAnchorsPath, lineRows, rowsAt, lensTitle, mdEscape, extractSection, composePrompt } = require("../vscode/src/lineanchors-core.js");

const row = (o) => ({ e: "ADR-0001", u: "U1", t: "decision", r: "CorvinOS", p: "src/a.py", s: 10, n: 5, k: "blame", ...o });

test("the url of a file question and of an entity question are admitted by the relay, encoded", () => {
  const f = codeAnchorsPath("corvin", { repo: "CorvinOS", path: "core/console/x y/ü.py" });
  assert.equal(f, "/v1/console/plugins/corvin-knowledge/code-anchors?project=corvin&repo=CorvinOS&path=core%2Fconsole%2Fx%20y%2F%C3%BC.py");
  assert.ok(isAllowedApi("GET", f), f);
  const e = codeAnchorsPath("demo", { entity: "01MA0ZCMJFPTS339VSPCFSZMSM" });
  assert.ok(isAllowedApi("GET", e), e);
  assert.ok(isAllowedApi("GET", codeAnchorsPath("corvin", { entity: "ADR-0264" })));
});

test("the relay refuses anything wider than one file or one entity, and every non-read method (positive control above)", () => {
  const base = "/v1/console/plugins/corvin-knowledge/code-anchors";
  for (const bad of [
    `${base}`, `${base}?project=corvin`, `${base}?project=corvin&path=a.py`, `${base}?project=corvin&repo=R`,
    `${base}?project=corvin&repo=R&path=a.py&line=3`, `${base}?project=corvin&entity=ADR-1&repo=R&path=a.py`,
    `${base}?project=Corvin&entity=ADR-1`, `${base}?project=corvin&entity=ADR 1`, `${base}?project=corvin&entity=a/b`,
    `${base}?project=corvin&repo=../R&path=a.py`, `${base}?project=corvin&repo=R&path=../../etc/passwd`,
    `${base}/x?project=corvin&entity=ADR-1`, `${base}?project=corvin&entity=ADR-1&x=1`,
  ]) assert.equal(isAllowedApi("GET", bad), false, bad);
  for (const m of ["POST", "PUT", "DELETE", "PATCH"]) assert.equal(isAllowedApi(m, `${base}?project=corvin&entity=ADR-1`), false, m);
});

test("only rows that carry a line become line rows; the strongest kind comes first; duplicates collapse", () => {
  const rows = [row({ k: "path", s: 0, n: 0 }), row({ k: "touched", s: 3 }), row({ k: "evidence", s: 0 }),
    row({ k: "blame", s: 20, n: 3 }), row({ k: "mention", s: 22, n: 1 }), row({ k: "blame", s: 20, n: 3, c: "a".repeat(40) }),
    row({ k: "declared", s: 40, n: 2 })];
  assert.deepEqual(lineRows(rows).map((r) => [r.k, r.s]), [["declared", 40], ["mention", 22], ["blame", 20]]);
});

test("rowsAt answers by the covered range: first and last line in, the lines around out", () => {
  const rows = [row({ s: 10, n: 5 }), row({ e: "ADR-0002", u: "U2", k: "mention", s: 12, n: 1 })];
  assert.deepEqual(rowsAt(rows, 9), []);
  assert.deepEqual(rowsAt(rows, 10).map((r) => r.e), ["ADR-0001"]);
  assert.deepEqual(rowsAt(rows, 12).map((r) => r.e), ["ADR-0002", "ADR-0001"]);
  assert.deepEqual(rowsAt(rows, 14).map((r) => r.e), ["ADR-0001"]);
  assert.deepEqual(rowsAt(rows, 15), []);
});

test("a lens names one entity with its title, several as a short list with a count", () => {
  const t = (r) => ({ "ADR-0001": "The first decision", "ADR-0002": "x".repeat(80) })[r.e] || "";
  assert.equal(lensTitle([row({})], t), "$(lightbulb) ADR-0001 · The first decision");
  assert.equal(lensTitle([row({ e: "ADR-0002" })], t), `$(lightbulb) ADR-0002 · ${"x".repeat(47)}…`);
  assert.equal(lensTitle([row({}), row({ e: "ADR-0002", k: "mention" }), row({ e: "ADR-0003" })], t), "$(lightbulb) ADR-0001, ADR-0002 +1");
  assert.equal(lensTitle([row({}), row({ k: "mention" })], t), "$(lightbulb) ADR-0001 · The first decision");   // one entity, two kinds: still one
});

test("hover text from a repository cannot inject Markdown or a command link", () => {
  const s = mdEscape("[x](command:evil) `a` <b>*y*");
  assert.ok(!/\[x\]\(command/.test(s));
  assert.ok(s.includes("\\[x\\]"));
  assert.ok(!/(^|[^\\])`/.test(s));
});

test("the Decision section is cut out of an entry's Markdown, tags dropped, length bounded", () => {
  const md = "# T\n\n## Context\nwhy\n\n## Decision\nWe do <b>A</b>.\n\nSecond.\n\n## Consequences\nlater";
  assert.equal(extractSection(md, "Decision"), "We do A.\nSecond.");
  assert.equal(extractSection(md, "Missing"), "");
  assert.equal(extractSection("## Decision\n" + "x".repeat(900), "Decision", 100).length, 100);
  assert.equal(extractSection("## Decision\nlast section without a following heading", "Decision"), "last section without a following heading");
});

test("the chat prefill names the line, each entry with how it is bound, flags a superseded one, and says what it cut", () => {
  const entries = Array.from({ length: 8 }, (_, i) => ({ id: `ADR-000${i}`, status: i === 1 ? "superseded" : "accepted", title: `T${i}`,
    kind: i ? "mention" : "blame", commit: i ? "" : "abcdef1234567890", sym: i ? "" : "mod.func", decision: i === 0 ? "Do A.\nThen B." : "", dependsOn: i === 0 ? ["ADR-0264"] : [] }));
  const text = composePrompt({ repo: "CorvinOS", path: "core/a.py", line: 13, entries });
  assert.match(text, /^Explain the code at core\/a\.py:13 \(CorvinOS\)/);
  assert.match(text, /- ADR-0000 \(accepted\) T0 \[blame, commit abcdef123, in mod\.func\]/);
  assert.match(text, /Decides: Do A\.\n {2}Then B\./);
  assert.match(text, /Depends on: ADR-0264/);
  assert.match(text, /ADR-0001 \(superseded\) T1 \[mention\] - SUPERSEDED: follow its successor/);
  assert.match(text, /\(2 more not shown\)/);
  assert.ok(!/ADR-0007/.test(text), "the seventh and eighth entry are cut, not squeezed in");
  assert.ok(composePrompt({ repo: "R", path: "p", line: 1, entries: [{ id: "A", title: "x".repeat(9000), kind: "blame" }] }).length <= 3600);
  assert.ok(!/[\u0000-\u0008]/.test(composePrompt({ repo: "R", path: "p", line: 1, entries: [{ id: "A\u0001", title: "t\u0007", kind: "blame" }] })));
});
