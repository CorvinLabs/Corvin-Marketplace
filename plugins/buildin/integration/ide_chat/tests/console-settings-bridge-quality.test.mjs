// getQuality() and the Quality page's failure-row formatting (0.6.82, "Quality pannel soll auch in settings integreirt
// werden") - E2E Wiring Proof: getQuality() is exercised through ConsoleSettingsBridge against a fake console client (the
// real transport boundary this module adds), and failureItemHtml() is loaded from the REAL shared/webview/settings.html.tpl
// (never a hand-copied re-implementation), so a future edit to either file is what this test actually watches.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function loadBridge() {
  const vscodeMock = {
    workspace: { getConfiguration: () => ({ get: () => undefined, update: async () => {} }), onDidChangeConfiguration: () => ({ dispose() {} }) },
    ConfigurationTarget: { Global: 1 },
  };
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeMock : realLoad.call(this, request, ...rest); };
  let mod;
  try {
    const f = join(root, "vscode/src/consoleSettingsBridge.js");
    delete require.cache[require.resolve(f)];
    mod = require(f);
  } finally {
    Module._load = realLoad;
  }
  return mod;
}

function fakeClient(responses) {
  return { _request: async (method, path) => {
    const hit = responses.find(([m, p]) => m === method && path.startsWith(p));
    if (!hit) throw new Error(`unmocked request: ${method} ${path}`);
    return hit[2];
  } };
}

test("getQuality() shapes a real gates/status + gates/failures response into {gates, gatesTotal, eventsTotal, failures, reachable}", async () => {
  const { ConsoleSettingsBridge } = loadBridge();
  const client = fakeClient([
    ["GET", "/v1/console/api/quality/gates/status", {
      summary: { ADRGate: { current: { pass: 3, warn: 1, fail: 0, total: 4, pass_percentage: 75 } } },
      gates_total: 4, events_total: 10,
    }],
    ["GET", "/v1/console/api/quality/gates/failures", {
      failures: [{ gate_name: "ADRGate", artifact_id: "a1", verdict: "fail", reason: "missing frontmatter", timestamp: "2026-01-01T00:00:00Z" }],
      total: 1,
    }],
  ]);
  const bridge = new ConsoleSettingsBridge({ getClient: () => client });
  const r = await bridge.getQuality();
  assert.equal(r.reachable, true);
  assert.equal(r.gatesTotal, 4);
  assert.equal(r.eventsTotal, 10);
  assert.deepEqual(r.gates.ADRGate.current, { pass: 3, warn: 1, fail: 0, total: 4, pass_percentage: 75 });
  assert.equal(r.failures.length, 1);
  assert.equal(r.failures[0].gate_name, "ADRGate");
});

test("getQuality() is reachable: false, not a throw, with no client (not connected)", async () => {
  const { ConsoleSettingsBridge } = loadBridge();
  const bridge = new ConsoleSettingsBridge({ getClient: () => null });
  const r = await bridge.getQuality();
  assert.equal(r.reachable, false);
  assert.deepEqual(r.gates, {});
  assert.deepEqual(r.failures, []);
});

test("getQuality() is reachable: false, not a throw, when the status endpoint 500s", async () => {
  const { ConsoleSettingsBridge } = loadBridge();
  const client = { _request: async () => { throw new Error("HTTP 500"); } };
  const bridge = new ConsoleSettingsBridge({ getClient: () => client });
  const r = await bridge.getQuality();
  assert.equal(r.reachable, false);
});

/** Extracts exactly one named top-level `function NAME(...) { ... }` from source by brace-balance (not a line slice: the
 * webview script interleaves top-level statements - e.g. `let activePage = vscode.getState()...` - between its function
 * declarations, so grabbing a byte range between two function names also drags in code that runs at load time and needs a
 * fuller environment than a two-function unit test wants to stub). */
function extractFunction(src, name) {
  const at = src.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `function ${name} not found in settings.html.tpl - has it been renamed or removed?`);
  let depth = 0, i = src.indexOf("{", at);
  assert.ok(i >= 0, `function ${name} has no body?`);
  const start = at;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`function ${name}: unbalanced braces`);
}

/** Pulls escapeHtml()/failureItemHtml() out of the real webview script by running JUST those two function bodies in a
 * throwaway VM context - this proves the functions this test calls are the shipped ones, without needing to stub the rest
 * of the page's DOM/vscode-API surface that the two functions themselves never touch. */
function loadWebviewHelpers() {
  const html = readFileSync(join(root, "shared/webview/settings.html.tpl"), "utf8");
  const m = /<script nonce="\{\{NONCE\}\}">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, "could not find the inline <script> block in settings.html.tpl");
  const src = m[1];
  const escapeHtmlSrc = extractFunction(src, "escapeHtml");
  const failureItemHtmlSrc = extractFunction(src, "failureItemHtml");
  assert.ok(failureItemHtmlSrc.includes("escapeHtml"), "failureItemHtml() no longer calls escapeHtml() - rewrite this test's intent, not just its mechanics");
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`${escapeHtmlSrc}\n${failureItemHtmlSrc}\nthis.escapeHtml = escapeHtml; this.failureItemHtml = failureItemHtml;`, sandbox);
  return sandbox;
}

test("failureItemHtml() reads gate_name/reason (the real quality_gates.py field names), not gate/name/message", () => {
  const { failureItemHtml, escapeHtml } = loadWebviewHelpers();
  const html = failureItemHtml({ gate_name: "ADRGate", reason: "missing frontmatter" });
  assert.equal(html, `<div class="item">${escapeHtml("ADRGate")}: ${escapeHtml("missing frontmatter")}</div>`);
  assert.ok(html.includes("ADRGate"), "gate_name must appear in the rendered row");
});

test("failureItemHtml() never slices a half-escaped HTML entity: truncates the raw reason before escaping, not after", () => {
  const { failureItemHtml } = loadWebviewHelpers();
  // the entity-producing character sits exactly where a naive escape-then-slice(0,160) would cut it in half
  const reason = `${"x".repeat(158)}&more text after the ampersand that must never appear as a dangling "&am"`;
  const html = failureItemHtml({ gate_name: "ADRGate", reason });
  assert.ok(!/&(?!amp;|lt;|gt;|quot;|#39;)[a-z]{0,3};?(?!\w)/.test(html.replace(/&amp;/g, "")), `found a mangled entity in: ${html}`);
  assert.ok(html.includes("&amp;"), "the ampersand itself must still be escaped, just not split");
});
