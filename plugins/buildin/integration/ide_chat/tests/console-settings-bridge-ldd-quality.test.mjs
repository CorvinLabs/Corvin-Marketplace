// getLddQuality()/setLddMaster()/setLddLayer()/applyLddPreset()/setQualityLayerMaster()/setQualityLayer() - the "AI Quality
// Settings" page (console panel id "ldd", nav label "Quality" there - NOT the read-only gates dashboard above, which is a
// different console page under id "quality"; operator 2026-12-22: "dieses fenster für Quaility soll in settings integriert
// werden und aus dem menü raus"). E2E Wiring Proof: every bridge method is exercised against a fake console client (the real
// transport boundary this module adds), and lddLayerRowHtml()'s toggle-button target state is loaded from the REAL
// shared/webview/settings.html.tpl (never a hand-copied re-implementation), so a future edit to either file is what this
// test actually watches.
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
  return {
    _request: async (method, path, body) => {
      const hit = responses.find(([m, p]) => m === method && path.startsWith(p));
      if (!hit) throw new Error(`unmocked request: ${method} ${path}`);
      return typeof hit[2] === "function" ? hit[2](body) : hit[2];
    },
  };
}

test("getLddQuality() shapes real GET /ldd + GET /quality-layers responses into one snapshot", async () => {
  const { ConsoleSettingsBridge } = loadBridge();
  const client = fakeClient([
    ["GET", "/v1/console/ldd", {
      layers: [{ id: "loop_driven_engineering", label: "loop driven engineering", configured: true, effective: true, depends_on: null }],
      master_enabled: true,
      presets: ["default", "off", "quick", "strict"],
      depends_on: {},
      auto_optin_active: false,
    }],
    ["GET", "/v1/console/quality-layers", {
      globally_enabled: true,
      layers: [{ id: "adr_gate", name: "adr-gate", configured: true, category: "quality" }],
    }],
  ]);
  const bridge = new ConsoleSettingsBridge({ getClient: () => client });
  const r = await bridge.getLddQuality();
  assert.equal(r.reachable, true);
  assert.equal(r.masterEnabled, true);
  assert.deepEqual(r.presets, ["default", "off", "quick", "strict"]);
  assert.equal(r.layers.length, 1);
  assert.equal(r.layers[0].id, "loop_driven_engineering");
  assert.equal(r.qualityReachable, true);
  assert.equal(r.qualityGloballyEnabled, true);
  assert.equal(r.qualityLayers[0].id, "adr_gate");
});

test("getLddQuality() with no client: reachable false on both halves, never a throw", async () => {
  const { ConsoleSettingsBridge } = loadBridge();
  const bridge = new ConsoleSettingsBridge({ getClient: () => null });
  const r = await bridge.getLddQuality();
  assert.equal(r.reachable, false);
  assert.equal(r.qualityReachable, false);
  assert.deepEqual(r.layers, []);
  assert.deepEqual(r.qualityLayers, []);
});

test("getLddQuality(): one half 500ing does not blank out the other (two independent backends, ldd.py vs quality_layers.py)", async () => {
  const { ConsoleSettingsBridge } = loadBridge();
  const client = fakeClient([
    ["GET", "/v1/console/ldd", () => { throw new Error("HTTP 500"); }],
    ["GET", "/v1/console/quality-layers", { globally_enabled: false, layers: [] }],
  ]);
  const bridge = new ConsoleSettingsBridge({ getClient: () => client });
  const r = await bridge.getLddQuality();
  assert.equal(r.reachable, false);
  assert.equal(r.qualityReachable, true);
  assert.equal(r.qualityGloballyEnabled, false);
});

test("setLddMaster()/setLddLayer()/applyLddPreset() hit the exact ldd.py routes with the right body", async () => {
  const { ConsoleSettingsBridge } = loadBridge();
  const calls = [];
  const client = { _request: async (method, path, body) => { calls.push([method, path, body]); return { ok: true }; } };
  const bridge = new ConsoleSettingsBridge({ getClient: () => client });
  await bridge.setLddMaster(true);
  await bridge.setLddLayer("loop_driven_engineering", false);
  await bridge.applyLddPreset("strict");
  assert.deepEqual(calls[0], ["PUT", "/v1/console/ldd/master", { enabled: true }]);
  assert.deepEqual(calls[1], ["PUT", "/v1/console/ldd/layers/loop_driven_engineering", { enabled: false }]);
  assert.deepEqual(calls[2], ["POST", "/v1/console/ldd/presets/strict", {}]);
});

test("setQualityLayerMaster()/setQualityLayer() hit the exact quality_layers.py routes with the right body", async () => {
  const { ConsoleSettingsBridge } = loadBridge();
  const calls = [];
  const client = { _request: async (method, path, body) => { calls.push([method, path, body]); return { ok: true }; } };
  const bridge = new ConsoleSettingsBridge({ getClient: () => client });
  await bridge.setQualityLayerMaster(false);
  await bridge.setQualityLayer("adr_gate", true);
  assert.deepEqual(calls[0], ["PUT", "/v1/console/quality-layers/master", { enabled: false }]);
  assert.deepEqual(calls[1], ["PUT", "/v1/console/quality-layers/layers/adr_gate", { enabled: true }]);
});

for (const [name, fn] of [["setLddMaster", (b) => b.setLddMaster(true)], ["setLddLayer", (b) => b.setLddLayer("x", true)],
  ["applyLddPreset", (b) => b.applyLddPreset("default")], ["setQualityLayerMaster", (b) => b.setQualityLayerMaster(true)],
  ["setQualityLayer", (b) => b.setQualityLayer("x", true)]]) {
  test(`${name}() throws when not connected to a console (never a silent no-op write)`, async () => {
    const { ConsoleSettingsBridge } = loadBridge();
    const bridge = new ConsoleSettingsBridge({ getClient: () => null });
    await assert.rejects(() => fn(bridge), /not connected to a console/);
  });
}

/** Same brace-balance extractor as console-settings-bridge-quality.test.mjs - kept duplicated rather than imported because
 * each test file loads a different, self-contained slice of the shared inline <script>. */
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

function loadLddLayerRowHtml() {
  const html = readFileSync(join(root, "shared/webview/settings.html.tpl"), "utf8");
  const m = /<script nonce="\{\{NONCE\}\}">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, "could not find the inline <script> block in settings.html.tpl");
  const src = m[1];
  const escapeHtmlSrc = extractFunction(src, "escapeHtml");
  const rowSrc = extractFunction(src, "lddLayerRowHtml");
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`${escapeHtmlSrc}\n${rowSrc}\nthis.lddLayerRowHtml = lddLayerRowHtml;`, sandbox);
  return sandbox.lddLayerRowHtml;
}

test("lddLayerRowHtml(): a configured(ON) layer's toggle button requests enabled=0 next, not an echo of its own current state", () => {
  const lddLayerRowHtml = loadLddLayerRowHtml();
  const html = lddLayerRowHtml({ id: "loop_driven_engineering", configured: true, effective: true, depends_on: null }, { onPrefix: "ldd", showEffective: true });
  assert.match(html, /data-ldd-layer="loop_driven_engineering" data-enabled="0"/, "clicking an ON row must ask to turn it OFF, not re-send ON");
  assert.match(html, />ON<\/button>/);
});

test("lddLayerRowHtml(): an unconfigured(OFF) layer's toggle button requests enabled=1 next", () => {
  const lddLayerRowHtml = loadLddLayerRowHtml();
  const html = lddLayerRowHtml({ id: "drift_detection", configured: false, effective: false, depends_on: null }, { onPrefix: "ldd", showEffective: true });
  assert.match(html, /data-ldd-layer="drift_detection" data-enabled="1"/);
  assert.match(html, />OFF<\/button>/);
});

test("lddLayerRowHtml(): a quality layer (no depends_on/effective) shows its human name, not the ldd configured/effective line", () => {
  const lddLayerRowHtml = loadLddLayerRowHtml();
  const html = lddLayerRowHtml({ id: "adr_gate", name: "adr-gate", configured: true, category: "quality" }, { onPrefix: "quality", showEffective: false });
  assert.match(html, /adr-gate/);
  assert.ok(!html.includes("effective:"), "showEffective:false must not render the configured/effective line");
  assert.match(html, /data-quality-layer="adr_gate" data-enabled="0"/);
});
