// The reference grammar (Corvin-Knowledge ADR-2351, task T-0593): shared/webview/kb-refs.js against the case fixture that the JetBrains
// port reads too (tests/kb-refs-cases.json - a case is never deleted, only added), the speed budget, and the build that ships the one
// file to the webview of both IDEs and to the VS Code host.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(root, "shared/webview/kb-refs.js"), "utf8");
// loaded the way the webview loads it: a script that sets window.CorvinKbRefs
const R = (() => {
  const box = {};
  new Function("window", "module", SRC)(box, undefined);
  return box.CorvinKbRefs;
})();
const CASES = JSON.parse(readFileSync(join(root, "tests/kb-refs-cases.json"), "utf8"));

test("the case fixture covers every form and is large enough to be the cross-runtime contract", () => {
  assert.ok(CASES.length >= 60, `${CASES.length} cases`);
  const kinds = new Set(CASES.flatMap((c) => c.expect.map((e) => e.kind)));
  for (const k of ["id", "qualified", "uid", "path", "repoPath", "submodule", "symbol", "commit"]) assert.ok(kinds.has(k), `a case for ${k}`);
  const names = new Set();
  for (const c of CASES) {
    assert.ok(!names.has(c.name), `case names are unique: ${c.name}`);
    names.add(c.name);
  }
});

for (const c of CASES) {
  test(`case: ${c.name}`, () => {
    const got = R.scan(c.text, c.opts);
    assert.equal(got.length, c.expect.length, `${JSON.stringify(c.text)} -> ${JSON.stringify(got)}`);
    got.forEach((r, i) => {
      const e = c.expect[i];
      assert.equal(c.text.slice(r.start, r.end), e.text, "the offsets cover exactly the matched text");
      const { start, end, ...rest } = r;
      assert.deepEqual({ ...rest, text: e.text }, e);
    });
  });
}

test("a Markdown link's target is never a reference, whatever its text says", () => {
  const got = R.scan("[ADR-0264](https://example.org/x)");
  assert.deepEqual(got.map((r) => [r.kind, r.value]), [["id", "ADR-0264"]]);
  assert.equal(R.scan("[x](https://example.org/ADR-0001)").length, 0);
});

test("normalise and parseQualified follow the engine (kb_lib.norm_id, ULID_RE, the project id grammar)", () => {
  assert.equal(R.normalise("ADR-264"), "ADR-0264");
  assert.equal(R.normalise("adr-0264"), "ADR-0264");
  assert.equal(R.normalise("ADR-0264"), "ADR-0264");
  assert.equal(R.normalise("T-0593"), "T-0593");
  assert.equal(R.normalise("01KYYNRSD8SGBVQ1HPWD7V0YSS"), "01KYYNRSD8SGBVQ1HPWD7V0YSS");
  assert.equal(R.normalise("01KYYNRSD8SGBVQ1HPWD7V0YSI"), null, "I is not Crockford base32");
  assert.equal(R.normalise("hello"), null);
  assert.deepEqual(R.parseQualified("corvin://kb/demo/ADR-1"), null, "ADR-1 is no id");
  assert.deepEqual(R.parseQualified("corvin://kb/demo/ADR-264"), { project: "demo", ref: "ADR-0264" });
  assert.deepEqual(R.parseQualified("corvin://kb/Demo/ADR-0264"), null);
  assert.deepEqual(R.parseQualified("corvin://kb/demo/../ADR-0264"), null);
});

test("parseRef accepts exactly one reference that is the whole string", () => {
  assert.equal(R.parseRef("ADR-0264").value, "ADR-0264");
  assert.equal(R.parseRef("  kb:01KYYNRSD8SGBVQ1HPWD7V0YSS ").kind, "uid");
  assert.equal(R.parseRef("ADR-0264 ADR-0001"), null);
  assert.equal(R.parseRef("see ADR-0264"), null);
  assert.equal(R.parseRef("../../x"), null);
  assert.equal(R.parseRef("/etc/passwd:1"), null);
  assert.equal(R.parseRef("src/.env.local:1").kind, "path", "a path is a reference - the URI handler refuses it by kind, not by grammar");
  assert.equal(R.parseRef("x".repeat(2049)), null);
  assert.ok(R.isEntity(R.parseRef("corvin://kb/demo/ADR-0001")));
  assert.ok(!R.isEntity(R.parseRef("repo:CorvinOS/x.py")));
});

test("speed: 1 000 lines of mixed code scan in at most 5 ms", () => {
  const lines = [];
  for (let i = 0; i < 1000; i++) {
    lines.push([
      `    const value${i} = compute(input, ${i}); // see ADR-0${String(i % 1000).padStart(3, "0")} and core/projects/kb_layout.py:${i + 1}`,
      `    if (x.y && z) { return foo_bar(baz); } // T-0${i % 900 + 100} https://example.org/a/b.py:${i}`,
      `    # repo:CorvinOS/core/x_${i}.py#L${i} kb:01KYYNRSD8SGBVQ1HPWD7V0YSS corvin://kb/demo/ADR-0001`,
      `    plain text without any reference at all, just words and numbers ${i} ${i * 7}`,
    ][i % 4]);
  }
  const text = lines.join("\n");
  for (let i = 0; i < 20; i++) R.scan(text);            // warm the JIT
  const runs = [];
  for (let i = 0; i < 30; i++) {
    const t0 = process.hrtime.bigint();
    R.scan(text);
    runs.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  runs.sort((a, b) => a - b);
  const median = runs[Math.floor(runs.length / 2)];
  console.log(`[kb-refs] scan of 1 000 lines (${text.length} chars): median ${median.toFixed(2)} ms, max ${runs.at(-1).toFixed(2)} ms`);
  assert.ok(median <= 5, `median ${median.toFixed(2)} ms`);
});

test("the build ships the one file: byte-identical in vscode/lib, inlined into the webview of both IDEs", () => {
  const r = spawnSync(process.execPath, [join(root, "scripts/build.mjs")], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(root, "vscode/lib/kb-refs.js"), "utf8"), SRC);
  for (const p of ["vscode/media/chat.html", "jetbrains/src/main/resources/webview/chat.html"]) {
    const html = readFileSync(join(root, p), "utf8");
    assert.ok(html.includes(SRC.trim()), `${p} contains kb-refs.js`);
    assert.ok(html.indexOf("root.CorvinKbRefs =") < html.indexOf("const Refs = window.CorvinKbRefs;"), `${p}: the grammar loads before chat.js uses it`);
  }
});
