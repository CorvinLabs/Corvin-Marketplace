// After the installer ended, the console has to come up WITHOUT a click: wait for the one the installer started, start it, repair once, then
// say so. Real pieces only: the VS Code host's own convergeConsole, a real HTTP server as the console, and a real executable named
// corvinos-serve (found on PATH like the real one, started detached by the host with the real arguments). The terminal that would run the
// installer's repair is the one stand-in: it cannot be driven here, so the call that would open it is recorded.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { createRequire } from "node:module";
import { chmodSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { convergePlan } from "../shared/client/setup.mjs";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the pure decision ----------------------------------------------------------------------------------------------------------------
test("convergePlan: one step at a time, each tried once, a console that answers is never started again", () => {
  assert.equal(convergePlan({ serve: "/x/corvinos-serve" }).action, "start");
  assert.equal(convergePlan({ serve: "/x/corvinos-serve", started: true, repairPossible: true }).action, "repair");
  assert.equal(convergePlan({ serve: "/x/corvinos-serve", started: true, repairPossible: true, repaired: true }).action, "giveUp");
  assert.equal(convergePlan({ serve: null, repairPossible: true }).action, "repair", "nothing to start: repair puts corvinos-serve there");
  assert.equal(convergePlan({ serve: null, repairPossible: false }).action, "giveUp");
  assert.equal(convergePlan({ consoleUp: true, serve: "/x/corvinos-serve", repairPossible: true }).action, "repair", "answers without its web interface: repaired, not started a second time");
  assert.equal(convergePlan({ consoleUp: true, serve: "/x/corvinos-serve" }).action, "giveUp");
});

// ---- the host ---------------------------------------------------------------------------------------------------------------------------
const vscodeStub = { workspace: { isTrusted: true }, env: { language: "en" }, window: {}, commands: {}, extensions: {}, ViewColumn: { Active: -1 }, ProgressLocation: { Notification: 15 } };
vscodeStub.Uri = { parse: (s) => ({ toString: () => String(s) }) };
vscodeStub.window.showInformationMessage = async () => undefined;
vscodeStub.window.showWarningMessage = async () => undefined;
vscodeStub.window.showErrorMessage = async () => undefined;
let settings = {};
vscodeStub.workspace.getConfiguration = () => ({ get: (k) => settings[k], update: async () => {} });
const ext = (() => {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
  try { return require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
})();

function freshCtl() {
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, { context: { globalState: { get: (_k, d) => d, update: async () => {} }, subscriptions: [] }, posts: [], connState: "offline", consoleUi: null, setup: {}, setupBusy: "starting", sessions: [], sid: null, recorder: { active: false }, transcribing: false, voiceIn: true, tasks: { reset() {}, stop() {} } });
  ctl.post = (m) => ctl.posts.push(m);
  ctl.refreshProgress = async () => {};
  ctl.init = async () => { ctl.connState = "connected"; };      // the chat connects to a console that answers
  ctl.repairs = [];
  ctl.installCorvinConfirmed = async (o) => { ctl.repairs.push(o); };
  ctl.repairPossible = async () => false;
  return ctl;
}

async function freePort() {
  return new Promise((res) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
}

/** A real corvinos-serve on PATH. `behaviour`: "serve" (binds the port after `delayMs`) | "die" (prints a reason, exits 1). */
function standInServe(dir, { behaviour = "serve", delayMs = 800 } = {}) {
  const log = join(dir, "serve-calls.log");
  writeFileSync(join(dir, "corvinos-serve"), `#!${process.execPath}
const fs = require("fs"), http = require("http");
fs.appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");
fs.appendFileSync(${JSON.stringify(log + ".pid")}, process.pid + "\\n");
setTimeout(() => process.exit(0), 90000).unref();           // never outlives a forgotten test run
if (${JSON.stringify(behaviour)} === "die") { console.error("boom: the audit chain check refused to start"); process.exit(1); }
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
setTimeout(() => http.createServer((q, r) => {
  if (q.url === "/v1/console/healthz") { r.writeHead(200, { "content-type": "application/json" }); return r.end('{"ok":true}'); }
  if (q.url.startsWith("/console")) { r.writeHead(200, { "content-type": "text/html" }); return r.end("<!doctype html><html><body>console</body></html>"); }
  r.writeHead(404); r.end();
}).listen(port, "127.0.0.1"), ${delayMs});
`);
  chmodSync(join(dir, "corvinos-serve"), 0o755);
  return { calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []) };
}

async function withServe(opts, fn) {
  const dir = mkdtempSync(join(tmpdir(), "converge-"));
  const serve = standInServe(dir, opts);
  const realPath = process.env.PATH;
  process.env.PATH = dir + delimiter + realPath;
  // each test gets its own temp folder, so the start log of one is not truncated by another test running in parallel
  const realTmp = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  const port = await freePort();
  settings = { consoleUrl: `http://127.0.0.1:${port}` };
  try { await fn({ port, serve, dir }); } finally {
    // the detached stand-in is the test's own process: it ends with the test
    try { for (const pid of readFileSync(join(dir, "serve-calls.log.pid"), "utf8").split("\n").filter(Boolean)) process.kill(Number(pid)); } catch { /* already gone */ }
    process.env.PATH = realPath; if (realTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = realTmp; }
}

test("installer ended, console down: the host starts corvinos-serve itself, the console comes up and the chat connects (no click)", { timeout: 60000 }, async () => {
  await withServe({ behaviour: "serve", delayMs: 800 }, async ({ port, serve }) => {
    const ctl = freshCtl();
    const ok = await ctl.convergeConsole({ graceSeconds: 0 });
    assert.equal(ok, true);
    assert.equal(ctl.connState, "connected", "the chat is connected");
    assert.equal(ctl.setupBusy, null, "the run is over");
    assert.deepEqual(serve.calls(), [`--no-browser --port ${port}`], "started once, on the console's port, without a browser tab");
    assert.deepEqual(ctl.repairs, [], "no repair was needed");
    // and it really answers, outside the host's own probe
    assert.equal((await fetch(`http://127.0.0.1:${port}/console/`)).status, 200);
  });
});

test("the console the installer started answers within the grace: nothing is started a second time", { timeout: 60000 }, async () => {
  await withServe({ behaviour: "serve" }, async ({ port, serve }) => {
    const c = http.createServer((q, r) => {
      if (q.url === "/v1/console/healthz") { r.writeHead(200, { "content-type": "application/json" }); return r.end("{}"); }
      r.writeHead(200, { "content-type": "text/html" }); r.end("<html></html>");
    });
    setTimeout(() => c.listen(port, "127.0.0.1"), 700);              // the installer's console, a moment late
    const ctl = freshCtl();
    try {
      assert.equal(await ctl.convergeConsole({ graceSeconds: 20 }), true);
      assert.equal(ctl.connState, "connected");
      assert.deepEqual(serve.calls(), [], "a console that answers is not started again");
    } finally { c.closeAllConnections?.(); await new Promise((r) => c.close(r)); }
  });
});

test("a start that dies: no repair possible -> one clear failure with the reason, the setup tries again by itself (no Retry), started exactly once", { timeout: 60000 }, async () => {
  await withServe({ behaviour: "die" }, async ({ port, serve }) => {
    const ctl = freshCtl();
    const ok = await ctl.convergeConsole({ graceSeconds: 0 });
    assert.equal(ok, false);
    assert.equal(ctl.setupBusy, null, "no run left spinning");
    assert.equal(serve.calls().length, 1, "a dead start is not retried in a loop");
    assert.match(ctl.setup.hint, /did not come up, even after starting it automatically/);
    assert.match(ctl.setup.hint, /boom: the audit chain check refused to start/, "the console's own words are in the hint");
    assert.match(ctl.setup.hint, /The setup tries again by itself\.$/);
  });
});

test("a start that dies, the checkout is there: ONE automatic repair; after the repair the ladder never repairs again", { timeout: 60000 }, async () => {
  await withServe({ behaviour: "die" }, async () => {
    const ctl = freshCtl();
    ctl.repairPossible = async () => true;
    assert.equal(await ctl.convergeConsole({ graceSeconds: 0 }), false);
    assert.deepEqual(ctl.repairs, [{ auto: true, repair: true }], "the repair runs without a question");
    // the repair's own end handler calls the ladder again with repaired = true
    const again = freshCtl();
    again.repairPossible = async () => true;
    assert.equal(await again.convergeConsole({ repaired: true, graceSeconds: 0 }), false);
    assert.deepEqual(again.repairs, [], "no second repair");
    assert.match(again.setup.hint, /even after starting it and repairing it automatically/);
  });
});

test("a console that answers without its web interface is not started a second time: it is repaired", { timeout: 60000 }, async () => {
  await withServe({ behaviour: "serve" }, async ({ port, serve }) => {
    const c = http.createServer((q, r) => {
      if (q.url === "/v1/console/healthz") { r.writeHead(200, { "content-type": "application/json" }); return r.end("{}"); }
      r.writeHead(503, { "content-type": "text/html" }); r.end("<h2>CorvinOS Console - build failed</h2>");
    });
    await new Promise((r) => c.listen(port, "127.0.0.1", r));
    const ctl = freshCtl();
    ctl.repairPossible = async () => true;
    try {
      assert.equal(await ctl.convergeConsole({ needReady: true, graceSeconds: 0 }), false);
      assert.deepEqual(serve.calls(), [], "a second console on an answering port would fight the first");
      assert.deepEqual(ctl.repairs, [{ auto: true, repair: true }]);
    } finally { c.closeAllConnections?.(); await new Promise((r) => c.close(r)); }
  });
});

test("the host's installer-ended handler hands installed and console-down runs to the ladder (not to Start CorvinOS)", () => {
  const src = readFileSync(join(root, "vscode/src/extension.js"), "utf8");
  const ended = src.slice(src.indexOf("const ended = (code) =>"), src.indexOf("const exitWatch"));
  assert.match(ended, /end\.kind === "installed" \|\| end\.kind === "consoleDown"/);
  assert.match(ended, /this\.convergeConsole\(/);
  assert.doesNotMatch(ended, /Press Start CorvinOS|refreshSetup\(end\.hint\)/);
});

// ---- a console older than the extension is said once ------------------------------------------------------------------------------------
test("a console without the feature list: the extension says once that it is older and what to do; a current console says nothing", { timeout: 30000 }, async () => {
  const { CorvinClient } = await import("../shared/client/corvin-client.mjs");
  const messages = [];
  vscodeStub.window.showInformationMessage = async (m) => { messages.push(m); return undefined; };
  const store = new Map();
  const mk = () => {
    const ctl = freshCtl();
    ctl.context = { globalState: { get: (k) => store.get(k), update: async (k, v) => { store.set(k, v); } }, subscriptions: [] };
    return ctl;
  };
  const consoleWith = async (payload) => {
    const server = http.createServer((q, r) => { r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify(payload)); });
    await new Promise((res) => server.listen(0, "127.0.0.1", res));
    const c = new CorvinClient({ baseUrl: `http://127.0.0.1:${server.address().port}` });
    c.cookie = "x"; c.csrf = "y";
    return { c, close: () => new Promise((res) => { server.closeAllConnections?.(); server.close(res); }) };
  };
  const old = await consoleWith({ version: "2.0.0" });
  try {
    await mk().noteConsoleAge(old.c);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /older than this extension/);
    assert.match(messages[0], /Restart CorvinOS: it updates itself a minute after it starts/);
    await mk().noteConsoleAge(old.c);
    assert.equal(messages.length, 1, "once per extension version, not at every connection");
  } finally { await old.close(); }
  const current = await consoleWith({ version: "2.0.0", features: ["voice.tts.lang_auto", "projects.id_taken_detail"] });
  try {
    store.clear();
    await mk().noteConsoleAge(current.c);
    assert.equal(messages.length, 1, "a current console is not mentioned");
  } finally { await current.close(); }
});
