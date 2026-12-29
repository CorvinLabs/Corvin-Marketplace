// The chat's Markdown renderer (shared/webview/markdown.js) in a real Chromium: golden output for ordinary Markdown (code spans by
// CommonMark's rule, emphasis around them, links, headings, lists, quotes, fences) and every adversarial shape of tests/markdown-perf.json
// within its budget (review 2026-12-16 round 7: the code-span regex was cubic on a backtick run without a closer).
// Needs Playwright: PLAYWRIGHT_DIR names a directory whose node_modules has it.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const SRC = readFileSync(join(root, "shared/webview/markdown.js"), "utf8");
const PERF = JSON.parse(readFileSync(join(root, "tests/markdown-perf.json"), "utf8"));

async function page(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const p = await browser.newPage();
  await p.setContent("<html><body></body></html>");
  await p.evaluate((src) => {
    const box = {};
    new Function("window", src)(box);
    window.MD = box.CorvinMarkdown;
    window.html = (s) => { const d = document.createElement("div"); d.appendChild(window.MD.render(s)); return d.innerHTML; };
  }, SRC);
  return p;
}

const GOLDEN = [
  ["Hello `code` world", "<p>Hello <code class=\"md-code\">code</code> world</p>"],
  ["a ``b`c`` d", "<p>a <code class=\"md-code\">b`c</code> d</p>"],
  ["`` ` ``", "<p><code class=\"md-code\">`</code></p>"],
  ["``a`", "<p>``a`</p>"],                                                    // CommonMark: no run of equal length closes it
  ["x `unclosed", "<p>x `unclosed</p>"],
  ["**a `b** c`", "<p>**a <code class=\"md-code\">b** c</code></p>"],           // CommonMark: the code span binds first
  ["*a `*` b*", "<p><em>a <code class=\"md-code\">*</code> b</em></p>"],
  ["**bold `code` more**", "<p><strong>bold <code class=\"md-code\">code</code> more</strong></p>"],
  ["`code` **`b`**", "<p><code class=\"md-code\">code</code> <strong><code class=\"md-code\">b</code></strong></p>"],
  ["**bold** and *em* and _em_ and __b__", "<p><strong>bold</strong> and <em>em</em> and <em>em</em> and <strong>b</strong></p>"],
  ["[link](https://x.y/a) after", "<p><a class=\"md-link\" href=\"#\" data-url=\"https://x.y/a\" title=\"https://x.y/a\">link</a> after</p>"],
  ["[`x`](https://x.y)", "<p><a class=\"md-link\" href=\"#\" data-url=\"https://x.y\" title=\"https://x.y\">`x`</a></p>"],
  ["[a](javascript:x)", "<p>[a](javascript:x)</p>"],
  ["# Title #", "<h3 class=\"md-h\">Title</h3>"],
  ["### a # b", "<h5 class=\"md-h\">a # b</h5>"],
  ["# a#", "<h3 class=\"md-h\">a#</h3>"],
  ["- a\n- b\n\n- c", "<ul><li>a</li><li>b</li><li>c</li></ul>"],
  ["1. a\n2) b", "<ol><li>a</li><li>b</li></ol>"],
  ["> quote\n> more", "<blockquote><p>quote<br>more</p></blockquote>"],
  ["```js\ncode `x`\n```", "<div class=\"md-pre\" data-lang=\"js\"><pre><code>code `x`</code></pre></div>"],
  ["---", "<hr>"],
  ["line1\nline2", "<p>line1<br>line2</p>"],
  ["` a `", "<p><code class=\"md-code\">a</code></p>"],
  [" `a` ", "<p> <code class=\"md-code\">a</code> </p>"],   // a private-use character in the text stays itself
];

test("markdown: golden output for ordinary Markdown (CommonMark code spans; emphasis and links around them)", { skip }, async (t) => {
  const p = await page(t);
  for (const [src, want] of GOLDEN) assert.equal(await p.evaluate((s) => window.html(s), src), want, JSON.stringify(src));
});

test("markdown: every adversarial shape of tests/markdown-perf.json renders within its budget in Chromium", { skip }, async (t) => {
  const p = await page(t);
  assert.ok(PERF.cases.length >= 25);
  const slow = [];
  for (const c of PERF.cases) {
    const text = c.parts.map(([s, n]) => s.repeat(n)).join("");
    const ms = await p.evaluate((s) => { const t0 = performance.now(); window.html(s); return performance.now() - t0; }, text);
    process.stderr.write(`[markdown perf] ${ms.toFixed(1).padStart(8)} ms  ${c.name} (${text.length} chars)\n`);
    if (ms > (c.budget_ms || PERF.budget_ms)) slow.push(`${c.name}: ${ms.toFixed(0)} ms`);
  }
  assert.deepEqual(slow, []);
});
