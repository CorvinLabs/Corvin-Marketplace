// The random differential check of the reference grammar (review 2026-12-16 round 4: hand-picked cases passed while Java and Node
// differed on 1 129 of 200 000 random inputs). Prints, like tests/print-kb-refs.mjs, one JSON line per input with what kb-refs.js finds;
// jetbrains/test.sh feeds the lines to PrintKbRefs (Java) and the two outputs must be byte-identical.
//   node tests/print-kb-refs-fuzz.mjs fuzz <count> <seed>          random texts from the grammar's own characters and words
//   node tests/print-kb-refs-fuzz.mjs corpus <folder>... [--max N]  real lines: every text file under the folders (bounded, sampled)
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const box = {};
new Function("window", "module", readFileSync(join(root, "shared/webview/kb-refs.js"), "utf8"))(box, undefined);
const R = box.CorvinKbRefs;
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const emit = (text, context) => process.stdout.write(`${JSON.stringify(sorted({ context, refs: R.scan(text, context ? { context } : undefined), text }))}\n`);

// the grammar's special characters and words, and the shapes of real lines the round-4 review found (diff headers, a "\n" after a path)
const ATOMS = ["a", "b", "x", "Z", "0", "7", "f", "_", ".", "/", "\\", ":", "::", "@", "~", "+", "-", "#L", "#L1", "-L2", ":12", ":3:4", " ", "(", ")",
  "[", "]", "](", "`", "\"", "'", "<", ">", "\n", "\t", "\u00a0", "é", "ADR-", "ADR-0001", "T-0123", "E-012", "I-12", "CONCEPT-0005", "kb:",
  "01KYYNRSD8SGBVQ1HPWD7V0YSS", "corvin://kb/", "demo/", "repo:", "CorvinOS/", "corvin_decisions/", "decisions/", "commit:", "abcdef1",
  "deadbeef12", ".py", ".md", ".ts", "src/", "core/", "..", "C:", "https://", "x.y/", "@~+", "ab.cd", "//", "\\n", "--- a/", "+++ b/",
  "x.py\\", "C:\\proj\\", "main.py\\\"", "print(\"wrote ", "user@1000.service/", "#", "L", "1234567", "12345678"];

const [mode, ...rest] = process.argv.slice(2);
if (mode === "fuzz") {
  const count = Number(rest[0] || 50000);
  let seed = Number(rest[1] || 20261216);
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < count; i++) {
    let t = "";
    const len = 1 + Math.floor(rnd() * 25);
    for (let j = 0; j < len; j++) t += ATOMS[Math.floor(rnd() * ATOMS.length)];
    emit(t, [null, "commits", "inline-code"][Math.floor(rnd() * 3)]);
  }
} else if (mode === "corpus") {
  const max = rest.includes("--max") ? Number(rest[rest.indexOf("--max") + 1]) : 20000;
  const folders = rest.filter((a, i) => a !== "--max" && rest[i - 1] !== "--max");
  const TEXT = new Set([".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".java", ".md", ".json", ".yaml", ".yml", ".sh", ".ps1", ".txt", ".html", ".css", ".xml", ".toml"]);
  const SKIP = new Set(["node_modules", ".git", "dist", "build", ".venv", "venv", "__pycache__", ".corvin", "out"]);
  const files = [];
  const walk = (d, depth) => {
    if (depth > 12 || files.length > 20000) return;
    let names = [];
    try { names = readdirSync(d).sort(); } catch { return; }
    for (const nme of names) {
      if (SKIP.has(nme)) continue;
      const p = join(d, nme);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p, depth + 1);
      else if (TEXT.has(extname(nme)) && st.size < 2e6) files.push(p);
    }
  };
  for (const f of folders) walk(f, 0);
  // the lines that can hold a reference at all, every k-th of them, deterministic - up to `max`
  const lines = [];
  for (const f of files) {
    let txt;
    try { txt = readFileSync(f, "utf8"); } catch { continue; }
    if (txt.includes("\u0000")) continue;
    for (const line of txt.split("\n")) if (line && line.length <= 4000 && /[./:\\-]/.test(line)) lines.push(line);
  }
  const step = Math.max(1, Math.floor(lines.length / max));
  for (let i = 0; i < lines.length; i += step) { emit(lines[i], null); emit(lines[i], "commits"); }
} else {
  console.error("usage: print-kb-refs-fuzz.mjs fuzz <count> <seed> | corpus <folder>... [--max N]");
  process.exit(2);
}
