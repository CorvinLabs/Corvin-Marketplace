// The VS Code console tab while the person edits `corvinos.consoleUrl`: the tab and its proxy always end on the address the setting holds
// (never on an older one whose health check was slower), half-typed values do not close the tab for good, an invalid value leaves no dead tab.
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import http from "node:http";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

const vscodeStub = { workspace: {}, env: { language: "en" }, window: {}, commands: {}, extensions: {}, ViewColumn: { Active: -1 } };
vscodeStub.Uri = { parse: (s) => { const u = new URL(String(s)); return { scheme: u.protocol.slice(0, -1), authority: u.host, toString: () => String(s) }; } };
vscodeStub.env.asExternalUri = async (u) => { await tick(5); return u; };
vscodeStub.env.openExternal = async () => {};
const infos = [];
vscodeStub.window.showInformationMessage = async (m) => { infos.push(m); return undefined; };
const panels = [];
vscodeStub.window.createWebviewPanel = () => {
  const cbs = [];
  const p = { webview: { html: "", onDidReceiveMessage() {} }, onDidDispose: (f) => cbs.push(f), reveal() {}, dispose() { if (p.disposed) return; p.disposed = true; cbs.forEach((f) => f()); } };
  panels.push(p);
  return p;
};

const proxyMod = require(join(root, "vscode/src/console-proxy.js"));
const created = [];
const realCreate = proxyMod.createConsoleProxy;
proxyMod.createConsoleProxy = (o) => { const p = realCreate(o); created.push(p); return p; };

function loadExtension() {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
  try { return require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
}
let settings = {};
vscodeStub.workspace.getConfiguration = () => ({ get: (k) => settings[k], update: async () => {} });
const setUrl = (u) => { settings = { consoleUrl: u, "console.openIn": "editor" }; };

const ext = loadExtension();
ext.ChatController.CONSOLE_URL_SETTLE_MS = 60;      // the debounce, short for the test
function freshCtl() {
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, { context: { globalState: { get: (_k, d) => d, update: async () => {} }, subscriptions: [] }, posts: [], consoleUi: null, sessions: [], sid: null, recorder: { active: false }, connState: "connected", voiceIn: true });
  ctl.post = (m) => ctl.posts.push(m);
  return ctl;
}
async function server(healthDelay = 0) {
  const s = http.createServer((q, r) => setTimeout(() => { r.writeHead(200, { "content-type": "text/html" }); r.end("ok"); }, q.url.includes("healthz") ? healthDelay : 0));
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return { s, url: `http://127.0.0.1:${s.address().port}` };
}
const reach = (port) => fetch(`http://127.0.0.1:${port}/`).then(() => "listening", () => "closed");
const portOf = (html) => /127\.0\.0\.1:(\d+)/.exec(html)?.[1];

test("V1: A (slow health check) then B: the tab and the proxy end on B, the setting's value; no proxy is left listening", async () => {
  const slow = await server(300); const fast = await server();
  const ctl = freshCtl();
  try {
    setUrl(fast.url);
    await ctl.openConsole();
    created.length = 0;
    setUrl(slow.url);
    const p1 = ctl.consoleUrlChanged();
    await tick(120);                       // the change to A is applied and waits for A's health check
    setUrl(fast.url);
    const p2 = ctl.consoleUrlChanged();
    await Promise.all([p1, p2]);
    await tick(400);                       // A's health check has answered by now
    assert.equal(ctl._proxy?.target, fast.url, `setting is B, the proxy is on ${ctl._proxy?.target === slow.url ? "A (stale)" : ctl._proxy?.target}`);
    assert.equal(portOf(ctl._consolePanel.webview.html), String(ctl._proxy.p.port), "the tab shows the proxy to B");
    for (const p of created) if (p !== ctl._proxy.p) assert.equal(await reach(p.port), "closed", "an abandoned proxy is closed");
  } finally { await ctl.closeConsoleProxy(); slow.s.close(); fast.s.close(); }
});

test("V1: two openConsole at once leave exactly one proxy listening, and closing the tab closes it", async () => {
  const up = await server();
  const ctl = freshCtl();
  try {
    setUrl(up.url);
    created.length = 0;
    await Promise.all([ctl.openConsole(), ctl.openConsole()]);
    const listening = [];
    for (const p of created) if ((await reach(p.port)) === "listening") listening.push(p);
    assert.equal(listening.length, 1, `${listening.length} proxies listening`);
    ctl._consolePanel.dispose();
    await tick(50);
    for (const p of created) assert.equal(await reach(p.port), "closed");
  } finally { await ctl.closeConsoleProxy(); up.s.close(); }
});

test("V2: typing the port in the settings (half-typed dead values, then the right one) keeps the tab; a value applied in between does not lose it", async () => {
  const up = await server();
  const dead = http.createServer(); await new Promise((r) => dead.listen(0, "127.0.0.1", r)); const deadUrl = `http://127.0.0.1:${dead.address().port}`; dead.close();
  const ctl = freshCtl();
  try {
    setUrl(up.url);
    await ctl.openConsole();
    const tab = ctl._consolePanel;
    infos.length = 0;
    // keystrokes: each fires a change; only the last value counts
    setUrl("http://127.0.0.1:1"); const a = ctl.consoleUrlChanged();
    setUrl(deadUrl); const b = ctl.consoleUrlChanged();
    setUrl(up.url); const c = ctl.consoleUrlChanged();
    await Promise.all([a, b, c]);
    assert.ok(!tab.disposed, "the tab was not closed by a half-typed value");
    assert.deepEqual(infos, [], "no 'does not answer' for a value the person was still typing");
    // a pause long enough to apply a dead value: the tab closes, and the next right value opens it again
    setUrl(deadUrl); await ctl.consoleUrlChanged();
    assert.equal(ctl._consolePanel ?? null, null, "a console that does not answer: the tab is closed");
    setUrl(up.url); await ctl.consoleUrlChanged();
    assert.ok(ctl._consolePanel && !ctl._consolePanel.disposed, "the final right value opens the tab again");
    assert.equal(ctl._proxy?.target, up.url);
  } finally { await ctl.closeConsoleProxy(); up.s.close(); }
});

test("V3: an invalid address closes the tab (no tab left on a closed proxy); correcting it opens the tab again", async () => {
  const up = await server();
  const ctl = freshCtl();
  try {
    setUrl(up.url);
    await ctl.openConsole();
    const tab = ctl._consolePanel; const port = ctl._proxy.p.port;
    infos.length = 0;
    setUrl("http://127.0.0.1:87x");
    await ctl.consoleUrlChanged();
    assert.equal(await reach(port), "closed", "the old proxy is closed");
    assert.ok(tab.disposed, "the tab that pointed at the closed proxy is closed");
    assert.ok(infos.some((m) => /cannot be opened/.test(m)), JSON.stringify(infos));
    setUrl(up.url);
    await ctl.consoleUrlChanged();
    assert.ok(ctl._consolePanel && !ctl._consolePanel.disposed, "the corrected value opens the tab again");
  } finally { await ctl.closeConsoleProxy(); up.s.close(); }
});

test("a tab the person closes is not reopened by a later address change", async () => {
  const up = await server();
  const ctl = freshCtl();
  try {
    setUrl(up.url);
    await ctl.openConsole();
    ctl._consolePanel.dispose();
    setUrl(up.url + "/");
    await ctl.consoleUrlChanged();
    assert.equal(ctl._consolePanel ?? null, null);
  } finally { await ctl.closeConsoleProxy(); up.s.close(); }
});
