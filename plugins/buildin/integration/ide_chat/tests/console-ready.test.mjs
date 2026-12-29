// "Ready" means the console REALLY serves: /v1/console/healthz 200 AND GET /console/ 200 text/html. Real HTTP servers play the console
// (no mock of the code under test): one that answers healthz and 404s /console/ (API-only mode), one whose /console/ is the 503
// "build failed" page, one whose console failed to import (gateway /healthz 200, everything under /v1/console and /console 404), a
// healthy one. The classification, the probe, and the VS Code host's three real triggers (the 3-s wait poll, the Open console command,
// the autoSetup wait loop) are driven against them.
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyConsole, probeConsole, consoleUiFacts } from "../shared/client/console-ready.mjs";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

/** A console with a switchable behaviour: mode "ok" | "api-only" (404 page) | "build-failed" (503) | "import-failed" | "json-page" | "slow-page". */
async function fakeConsole(mode = "ok") {
  const c = { mode, hits: [] };
  c.server = http.createServer((q, r) => {
    c.hits.push(q.url);
    const send = (code, type, body) => { r.writeHead(code, { "content-type": type }); r.end(body); };
    if (c.mode === "import-failed") return q.url === "/healthz" ? send(200, "application/json", '{"status":"ok"}') : send(404, "application/json", '{"detail":"Not Found"}');
    if (q.url === "/v1/console/healthz") return send(200, "application/json", '{"ok":true}');
    if (q.url.startsWith("/console")) {
      if (c.mode === "api-only") return send(404, "application/json", '{"detail":"Not Found"}');
      if (c.mode === "build-failed") return send(503, "text/html; charset=utf-8", "<h2>CorvinOS Console - build failed</h2>");
      if (c.mode === "json-page") return send(200, "application/json", "{}");
      return send(200, "text/html; charset=utf-8", "<!doctype html><html><head></head><body>console</body></html>");
    }
    send(404, "application/json", '{"detail":"Not Found"}');
  });
  await new Promise((r) => c.server.listen(0, "127.0.0.1", r));
  c.url = `http://127.0.0.1:${c.server.address().port}`;
  c.close = () => new Promise((r) => { c.server.closeAllConnections?.(); c.server.close(r); });
  return c;
}

test("classifyConsole: every combination has one verdict and says why", () => {
  const page = (status, contentType = "text/html; charset=utf-8") => ({ status, contentType });
  const cases = [
    [{ health: { status: 200 }, page: page(200) }, "ready", "ready"],
    [{ health: { status: 200 }, page: page(404, "application/json") }, "ui_unavailable", "page_missing"],
    [{ health: { status: 200 }, page: page(503) }, "ui_unavailable", "build_failed"],
    [{ health: { status: 200 }, page: page(200, "application/json") }, "ui_unavailable", "page_wrong_type"],
    [{ health: { status: 200 }, page: page(500) }, "ui_unavailable", "page_error"],
    [{ health: { status: 200 }, page: page(null, "") }, "ui_unavailable", "page_unreachable"],
    [{ health: { status: 404 }, gateway: { status: 200 } }, "ui_unavailable", "not_mounted"],
    [{ health: { status: 404 }, gateway: { status: 404 } }, "down", "not_a_console"],
    [{ health: { status: null } }, "down", "unreachable"],
  ];
  for (const [input, state, kind] of cases) {
    const v = classifyConsole(input);
    assert.deepEqual([v.state, v.kind], [state, kind], JSON.stringify(input));
    if (state === "ui_unavailable") { assert.ok(v.reason.length > 20 && v.next.length > 10, "a reason and a next step"); }
  }
  assert.match(classifyConsole(cases[3][0]).reason, /not with a web page \(application\/json\)/);
  assert.match(classifyConsole(cases[6][0]).next, /journalctl --user -u corvin-webui \| grep 'failed to import'/);
  assert.match(classifyConsole(cases[2][0]).next, /Rebuild the web interface/);
});

test("probeConsole against real servers: only a console that serves /console/ as HTML is ready", async () => {
  const want = { ok: ["ready", "ready"], "api-only": ["ui_unavailable", "page_missing"], "build-failed": ["ui_unavailable", "build_failed"],
    "import-failed": ["ui_unavailable", "not_mounted"], "json-page": ["ui_unavailable", "page_wrong_type"] };
  for (const [mode, [state, kind]] of Object.entries(want)) {
    const c = await fakeConsole(mode);
    try {
      const v = await probeConsole(c.url);
      assert.deepEqual([v.state, v.kind], [state, kind], mode);
      if (mode === "ok") assert.deepEqual(c.hits, ["/v1/console/healthz", "/console/"], "healthz AND the page were asked for");
    } finally { await c.close(); }
  }
  const dead = await fakeConsole(); const url = dead.url; await dead.close();
  assert.equal((await probeConsole(url)).state, "down");
  assert.equal(consoleUiFacts(null), null);
});

// ---- the VS Code host: its real triggers ----------------------------------------------------------------------------------------
const vscodeStub = { workspace: { isTrusted: true }, env: { language: "en" }, window: {}, commands: {}, extensions: {}, ViewColumn: { Active: -1 }, ProgressLocation: { Notification: 15 } };
vscodeStub.Uri = { parse: (s) => { const u = new URL(String(s)); return { scheme: u.protocol.slice(0, -1), authority: u.host, toString: () => String(s) }; } };
vscodeStub.env.asExternalUri = async (u) => u;
vscodeStub.env.openExternal = async (u) => { opened.push(String(u)); };
const opened = [];
const infos = [];
vscodeStub.window.showInformationMessage = async (m) => { infos.push(m); return undefined; };
vscodeStub.window.showWarningMessage = async () => undefined;
vscodeStub.window.showErrorMessage = async () => undefined;
vscodeStub.window.withProgress = async (_o, fn) => fn({}, { isCancellationRequested: false });
const panels = [];
vscodeStub.window.createWebviewPanel = () => {
  const cbs = [];
  const p = { webview: { html: "", onDidReceiveMessage() {} }, onDidDispose: (f) => cbs.push(f), reveal() {}, dispose() { if (p.disposed) return; p.disposed = true; cbs.forEach((f) => f()); } };
  panels.push(p);
  return p;
};
let settings = {};
vscodeStub.workspace.getConfiguration = () => ({ get: (k) => settings[k], update: async () => {} });
const ext = (() => {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
  try { return require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
})();
const freshCtl = () => {
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, { context: { globalState: { get: (_k, d) => d, update: async () => {} }, subscriptions: [] }, posts: [], connState: "offline", consoleUi: null, setup: {}, sessions: [], sid: null, recorder: { active: false }, transcribing: false, voiceIn: true, tasks: { reset() {}, stop() {} } });
  ctl.post = (m) => ctl.posts.push(m);
  return ctl;
};
const lastUi = (ctl) => ctl.posts.filter((m) => m.type === "state").at(-1)?.consoleUi;

test("trigger 1, the Open console command: a console without its web interface gets a message tab (no iframe, no Not Found page, no browser offer), and the tab opens the console by itself once it serves", async () => {
  const c = await fakeConsole("api-only");
  const ctl = freshCtl();
  settings = { consoleUrl: c.url, "console.openIn": "editor" };
  panels.length = 0; opened.length = 0; infos.length = 0;
  try {
    await ctl.openConsole();
    assert.equal(panels.length, 1);
    const html = panels[0].webview.html;
    assert.match(html, /The console answers but its web interface is not available/);
    assert.match(html, /HTTP 404/);
    assert.doesNotMatch(html, /<iframe/, "no iframe with a Not Found page");
    assert.equal(ctl._proxy ?? null, null, "no proxy was needed");
    assert.deepEqual(opened, [], "the browser would show the same page: it is not opened");
    assert.deepEqual(infos, [], "no 'does not answer' notification: it does answer");
    c.mode = "ok";                                         // the web interface comes up
    for (let i = 0; i < 60 && !/<iframe/.test(panels[0].webview.html); i++) await tick(100);
    assert.match(panels[0].webview.html, /<iframe id="c" src="http:\/\/127\.0\.0\.1:\d+\/__ide\/enter\?t=/, "the tab recovered by itself");
    assert.equal(panels.length, 1, "the same tab");
  } finally { await ctl.closeConsoleProxy(); ctl._clearConsoleWait?.(); await c.close(); }
});

test("trigger 1b: a healthy console still opens the iframe through the proxy", async () => {
  const c = await fakeConsole("ok");
  const ctl = freshCtl();
  settings = { consoleUrl: c.url, "console.openIn": "editor" };
  panels.length = 0;
  try {
    await ctl.openConsole();
    assert.match(panels[0].webview.html, /<iframe id="c"/);
    assert.equal(lastUi(ctl)?.state, "ready");
  } finally { await ctl.closeConsoleProxy(); await c.close(); }
});

test("trigger 2, the 3-s wait poll (waitForConsole): it asks for /console/ too, and hands the verdict to the view", async () => {
  for (const [mode, state] of [["build-failed", "ui_unavailable"], ["ok", "ready"]]) {
    const c = await fakeConsole(mode);
    const ctl = freshCtl();
    ctl.init = async () => { ctl.inited = true; };
    ctl.refreshProgress = async () => {};
    settings = { consoleUrl: c.url };
    try {
      await ctl.waitForConsole(1);
      for (let i = 0; i < 50 && !ctl.inited; i++) await tick(100);
      assert.ok(ctl.inited, `${mode}: the poll found the console and connects`);
      assert.ok(c.hits.includes("/console/"), `${mode}: the poll asked for /console/ (hits: ${c.hits})`);
      assert.equal(lastUi(ctl)?.state, state, mode);
    } finally { clearInterval(ctl._poll); clearInterval(ctl._uiPoll); await c.close(); }
  }
});

test("trigger 3, autoSetup: a console that answers without its web interface is NOT started a second time, and the view hears why", async () => {
  const c = await fakeConsole("build-failed");
  const ctl = freshCtl();
  settings = { consoleUrl: c.url, autoInstall: true };
  let started = 0;
  ctl.startCorvin = async () => { started++; };
  ctl.installCorvin = async () => { started++; };
  try {
    await ctl.autoSetup();
    assert.equal(started, 0, "something of CorvinOS answers on this port: no start, no install");
    assert.ok(c.hits.includes("/console/"), "autoSetup asked for /console/");
    assert.equal(lastUi(ctl)?.kind, "build_failed");
  } finally { clearInterval(ctl._uiPoll); await c.close(); }
});

test("a console that failed to import (gateway /healthz 200, /v1/console/* 404) is 'not loaded', not 'not reachable'", async () => {
  const c = await fakeConsole("import-failed");
  const ctl = freshCtl();
  settings = { consoleUrl: c.url };
  try {
    await ctl.checkConsoleUi();
    assert.equal(lastUi(ctl)?.kind, "not_mounted");
    assert.match(lastUi(ctl).next, /failed to import/);
  } finally { clearInterval(ctl._uiPoll); await c.close(); }
});

// ---- the proxy, driven by HTTP exactly as the iframe does -----------------------------------------------------------------------
test("proxy: what the iframe sees. No / stale capability is a 403 with its own words (never a Not Found); with the capability the console's own 404 passes through - which is why the host frames the console only after the probe says ready", async () => {
  const { createConsoleProxy } = require(join(root, "vscode/src/console-proxy.js"));
  const c = await fakeConsole("api-only");
  const proxy = createConsoleProxy({ target: c.url });
  const port = await proxy.listen();
  const origin = `http://127.0.0.1:${port}`;
  try {
    const noCookie = await fetch(`${origin}/console/`);
    assert.equal(noCookie.status, 403);
    assert.match(await noCookie.text(), /no capability/);
    const stale = await fetch(`${origin}/__ide/enter?t=${"x".repeat(32)}&to=/console/`);
    assert.equal(stale.status, 403, "a token of an earlier proxy (a restarted VS Code makes a new one)");
    assert.match(await stale.text(), /wrong capability/);
    const enter = await fetch(`${origin}/__ide/enter?t=${proxy.token}&to=/console/`);
    assert.equal(enter.status, 200);
    const cookie = enter.headers.getSetCookie()[0].split(";")[0];
    const page = await fetch(`${origin}/console/`, { headers: { cookie } });
    assert.equal(page.status, 404);
    assert.match(await page.text(), /Not Found/, "this is the page the operator saw in the tab");
    assert.equal(c.hits.filter((h) => h.startsWith("/console")).length, 1);
  } finally { await proxy.close(); await c.close(); }
});
