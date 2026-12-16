// Prints what shared/webview/kb-refs.js finds in a fixed corpus, one JSON line per input: {"context":..,"refs":[..],"text":..} with
// sorted keys. The corpus is every case of tests/kb-refs-cases.json plus inputs the cases do not pin (the navigation fixture's lines,
// the speed corpus, Unicode blanks around references, a line break before the end). jetbrains/test.sh feeds these lines to the Java port
// (jetbrains/src/test/.../PrintKbRefs.java), which re-scans each text and prints the same line; the two outputs must be byte-identical
// (ADR-2351 decision 9: one grammar, two runtimes).
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const box = {};
new Function("window", "module", readFileSync(join(root, "shared/webview/kb-refs.js"), "utf8"))(box, undefined);
const R = box.CorvinKbRefs;
const cases = JSON.parse(readFileSync(join(root, "tests/kb-refs-cases.json"), "utf8"));

const inputs = cases.map((c) => [c.text, c.opts && c.opts.context ? c.opts.context : null]);
const extra = [
  "# Governed by ADR-0001; see also ADR-0264 and CONCEPT-0001.",
  "# Twin id with two live files: ADR-0007. Superseded twin: ADR-0008.",
  "# Never a link: ../../etc/passwd:1 and ../../etc/hosts.conf:1",
  "# Qualified: corvin://kb/demo/ADR-0001 and the uid kb:01KYYNRSD8SGBVQ1HPWD7V0YSS",
  "# Repo path: repo:fixture-code/core/projects/kb_layout.py#L13",
  "# Markdown link: [ADR-0002](https://example.org/ADR-0003)",
  "# Symbol: core/projects/kb_layout.py::layout_for",
  "\u00a0ADR-0264\u00a0and\u2003T-0001\u3000",
  "ADR-0264\n",
  "line one ADR-0001\nline two core/x.py:3\r\nline three repo:CorvinOS/a/b.py#L2-L9.",
  "C:\\Users\\me\\proj\\src\\main.py:12:4 and D:/x/y.ts#L3",
  "see https://example.org/ADR-0001 and http://x.y/core/a.py:3 but core/a.py:3",
  "commit:abcdef1 and commit:ABCDEF1 and commit:abc",
  "kb:01KYYNRSD8SGBVQ1HPWD7V0YSS@ADR-264 x-kb:01KYYNRSD8SGBVQ1HPWD7V0YSS",
  "corvin://kb/Demo/ADR-0001 corvin://kb/demo/ADR-1 corvin://kb/demo/../ADR-0001",
  "I-1 I-12 I-123 I-1234 E-12 E-123 T-12345 T-123456",
  "[x](core/a.py:3) [core/b.py:4](https://e.org) (core/c.py:5)",
  "`Parser.run()`",
  "\u2028ADR-0001\u2029",
  "grüße ADR-0001 报告 core/ü.py:3 core/u.py:3",
];
for (const t of extra) inputs.push([t, null], [t, "commits"], [t, "inline-code"]);
for (const t of ["Parser.run", "  layout_for() ", "x.y", "parseRef", "HTTPServer", "Ab"]) inputs.push([t, "inline-code"]);
for (let i = 0; i < 200; i++) {
  inputs.push([[
    `    const value${i} = compute(input, ${i}); // see ADR-0${String(i % 1000).padStart(3, "0")} and core/projects/kb_layout.py:${i + 1}`,
    `    if (x.y && z) { return foo_bar(baz); } // T-0${i % 900 + 100} https://example.org/a/b.py:${i}`,
    `    # repo:CorvinOS/core/x_${i}.py#L${i} kb:01KYYNRSD8SGBVQ1HPWD7V0YSS corvin://kb/demo/ADR-0001`,
    `    plain text without any reference at all, just words and numbers ${i} ${i * 7}`,
  ][i % 4], null]);
}

function sorted(v) {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
  return v;
}
for (const [text, context] of inputs) {
  const refs = R.scan(text, context ? { context } : undefined);
  process.stdout.write(`${JSON.stringify(sorted({ context, refs, text }))}\n`);
}
