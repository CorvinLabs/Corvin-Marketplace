// Syntax colours of the chat (shared/webview/syntax.js): the tokenizer is pure, so it runs here without a browser. The DOM half is
// checked through the built chat view by the screenshot run in the change notes, not here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Loaded the way the webview loads it: a script that sets window.CorvinSyntax.
const here = dirname(fileURLToPath(import.meta.url));
const S = (() => { const box = {}; new Function("window", "module", readFileSync(join(here, "../shared/webview/syntax.js"), "utf8"))(box, undefined); return box.CorvinSyntax; })();

const of = (code, lang, cls) => S.tokenize(code, lang).filter(([c]) => c === cls).map(([, t]) => t);
const text = (code, lang) => S.tokenize(code, lang).map(([, t]) => t).join("");

test("shell: commands at every command position, options, strings, variables, paths", () => {
  const c = 'git log --oneline -n 5 | grep "fix $USER" > /tmp/out.txt && ./run.sh';
  assert.deepEqual(of(c, "bash", "fn"), ["git", "grep", "./run.sh"]);
  assert.deepEqual(of(c, "bash", "opt"), ["--oneline", "-n"]);
  assert.deepEqual(of(c, "sh", "str"), ['"fix $USER"', "/tmp/out.txt"]);
});

test("shell: after assignments, keywords, substitutions and wrappers", () => {
  const c = "CI=1 npm test; for f in a b; do wc $f; done\nx=$(date +%s)\nls | xargs rm -f";
  assert.deepEqual(of(c, "bash", "fn"), ["npm", "wc", "date", "ls", "xargs", "rm"]);
  assert.deepEqual(of(c, "bash", "ctl"), ["for", "in", "do", "done"]);
  assert.deepEqual(of(c, "bash", "var"), ["CI", "$f", "x"]);
});

test("shell: a heredoc body is text, the line after it is code again", () => {
  const c = "cat <<'EOF'\nimport os\nrm -rf x\nEOF\necho done";
  assert.deepEqual(of(c, "bash", "fn"), ["cat", "echo"]);
});

test("shell: a continued line does not make its argument a command", () => {
  assert.deepEqual(of("cp a \\\n  b", "bash", "fn"), ["cp"]);
});

test("powershell: cmdlets, parameters, variables, operators", () => {
  const c = "Get-ChildItem -Path $env:TEMP | Where-Object { $_.Length -gt 10 }";
  assert.deepEqual(of(c, "powershell", "fn"), ["Get-ChildItem", "Where-Object"]);
  assert.deepEqual(of(c, "ps1", "opt"), ["-Path"]);
  assert.deepEqual(of(c, "powershell", "kw"), ["-gt"]);
});

test("json: keys differ from string values", () => {
  const c = '{"a": 1, "b": "x", "c": [true, null]}';
  assert.deepEqual(of(c, "json", "key"), ['"a"', '"b"', '"c"']);
  assert.deepEqual(of(c, "json", "str"), ['"x"']);
  assert.deepEqual(of(c, "json", "lit"), ["true", "null"]);
});

test("python, javascript, yaml, css, html, sql, diff", () => {
  assert.deepEqual(of("def f(x):\n    return f\"a{x}\"  # c", "python", "kw"), ["def"]);
  assert.deepEqual(of("def f(x):\n    return 1", "python", "ctl"), ["return"]);
  assert.deepEqual(of("def f(x):\n    return 1  # c", "py", "cmt"), ["# c"]);
  assert.deepEqual(of("const a = await load(1); // x", "ts", "kw"), ["const"]);
  assert.deepEqual(of("const a = await load(1); // x", "ts", "ctl"), ["await"]);
  assert.deepEqual(of("const a = await load(1); // x", "ts", "fn"), ["load"]);
  assert.deepEqual(of("a:\n  - b: 1 # c\n", "yaml", "key"), ["a", "b"]);
  assert.deepEqual(of("a { color: #fff; }", "css", "attr"), ["color"]);
  assert.deepEqual(of('<a href="x">t</a>', "html", "tag"), ["<a", "</a"]);
  assert.deepEqual(of("SELECT a FROM t -- c", "sql", "kw"), ["SELECT", "FROM"]);
  assert.deepEqual(of("-a\n+b\n@@ x", "diff", "add"), ["+b"]);
});

test("never changes the text, whatever the input", () => {
  const samples = ["a <<< b", "case $x in\n a) ls;;\nesac", "echo $((1+2)) `id` \"$(ls \"a b\")\" # c", "<b>&amp;</b>", "x='", "(cd a && ls)",
    "'unterminated", "\"a\\", "/* open", "<!-- open", "def f(:\n\t'''", "{\"a\":", "\u0000\uD800", "cat <<EOF\nnever closed"];
  for (const lang of ["bash", "powershell", "json", "js", "python", "yaml", "css", "html", "sql", "diff", "ini"]) {
    for (const s of samples) assert.equal(text(s, lang), s, `${lang}: ${JSON.stringify(s)}`);
  }
});

test("unknown language and oversized text stay plain; a long blob is fast", () => {
  assert.deepEqual(S.tokenize("echo hi", "klingon"), [[null, "echo hi"]]);
  assert.deepEqual(S.tokenize("echo hi", null), [[null, "echo hi"]]);
  const big = "echo " + "a".repeat(S.MAX_CHARS);
  assert.equal(S.tokenize(big, "bash").length, 1);
  for (const lang of ["bash", "powershell", "js", "python", "json", "css", "html", "yaml", "sql"]) {
    const blob = "a".repeat(S.MAX_CHARS - 10);
    for (const b of [blob, "a ".repeat(S.MAX_CHARS / 2), "-".repeat(S.MAX_CHARS - 10), ".a".repeat(S.MAX_CHARS / 2)]) {
      const t0 = performance.now();
      assert.equal(text(b, lang), b);
      assert.ok(performance.now() - t0 < 400, `${lang} took ${performance.now() - t0}ms on ${b.slice(0, 8)}`);
    }
  }
});

test("language of a path", () => {
  assert.equal(S.languageForPath("C:\\p\\f.py"), "py");
  assert.equal(S.languageForPath("a/b/c.TSX"), "tsx");
  assert.equal(S.languageForPath("Dockerfile"), null);
  assert.equal(S.languageForPath("notes.txt"), null);
  assert.equal(S.languageForPath(null), null);
});
