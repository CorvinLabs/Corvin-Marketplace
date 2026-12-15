// The VS Code host's setup sequence with a real local HTTP server and a stubbed vscode module (the same harness as
// console-url-change.test.mjs): a Start whose console answers the health check but refuses the chat must not leave the view on
// "Starting" for good, and Repair never clones a second copy into an install folder that holds no CorvinOS download.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import http from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

const vscodeStub = { workspace: {}, env: { language: "en" }, window: {}, commands: {}, extensions: {}, ViewColumn: { Active: -1 } };
vscodeStub.window.showInformationMessage = async () => undefined;
vscodeStub.window.showErrorMessage = async () => undefined;
let settings = {};
vscodeStub.workspace.getConfiguration = () => ({ get: (k) => settings[k], update: async () => {} });

function loadExtension() {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
  try { return require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
}
const ext = loadExtension();

function freshCtl() {
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, {
    context: { globalState: { get: (_k, d) => d, update: async () => {} }, subscriptions: [] },
    posts: [], sessions: [], _gen: 0, conn: null, connState: "offline", setup: {}, setupBusy: null, setupRun: null, setupProgress: null,
    recorder: { active: false }, tasks: { reset() {}, poke() {}, start() {}, stop() {} }, transcribing: false, voiceIn: true,
  });
  ctl.post = (m) => ctl.posts.push(m);
  return ctl;
}
const lastState = (ctl) => ctl.posts.filter((m) => m.type === "state").at(-1);

// review round 2, finding 1
test("Start: the health check answers but the console refuses the chat's login - the run ends, the view shows a connection error with Retry", { timeout: 20000 }, async () => {
  // healthz 200 (the console runs), local-login 500 without a cookie (the chat cannot log in)
  const s = http.createServer((q, r) => { r.writeHead(q.url.includes("healthz") ? 200 : 500); r.end("{}"); });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "corvin-seq-"));
  settings = { consoleUrl: `http://127.0.0.1:${s.address().port}`, "install.directory": join(dir, "CorvinOS") };
  const ctl = freshCtl();
  try {
    // what startCorvin leaves behind: a run that began a moment ago and waits for the console
    ctl.setupBusy = "starting";
    ctl.setupRun = { startedAt: Date.now(), auto: false, terminal: "", platform: process.platform };
    ctl.setup = { canStart: true, canInstall: true, errorKind: "unreachable" };
    await ctl.waitForConsole(1);
    const until = Date.now() + 9000;
    while (Date.now() < until && !(lastState(ctl)?.conn === "offline" && lastState(ctl)?.setup?.errorKind === "api")) await tick(100);
    clearInterval(ctl._poll);
    const st = lastState(ctl);
    assert.equal(st?.setup?.errorKind, "api", "the refused login is a connection error");
    assert.equal(ctl.setupBusy, null, "the run is over once the console answered; it does not stay 'starting'");
    assert.equal(st.setup.busy, null);
    assert.match(st.setup.hint, /Login failed \(HTTP 500\)/);
    // what the view draws from it: Retry, not a Starting card without buttons
    const box = {};
    new Function("window", (await import("node:fs")).readFileSync(join(root, "shared/webview/onboard-model.js"), "utf8"))(box);
    const v = box.CorvinOnboardModel.onboardingView({ setup: st.setup, conn: "offline" });
    assert.equal(v.busy, null);
    assert.ok(v.actions.some((a) => a.id === "retry"));
  } finally {
    clearInterval(ctl._poll);
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// review round 2, finding 3 (host side): Repair is refused for an install folder without the download
test("Repair (installCorvin with repair) runs only when the install folder holds the CorvinOS download", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corvin-repair-"));
  const target = join(dir, "CorvinOS");
  settings = { consoleUrl: "http://127.0.0.1:9", "install.directory": target };
  const ctl = freshCtl();
  let installs = 0;
  ctl.installCorvin = async () => { installs++; };
  try {
    await ctl.onMessage({ type: "installCorvin", repair: true });
    assert.equal(installs, 0, "no download in the install folder: nothing is cloned there");
    assert.match(ctl.posts.filter((m) => m.type === "info").at(-1)?.message ?? "", /holds no CorvinOS download\. Nothing was changed\./);
    const { mkdirSync } = await import("node:fs");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, process.platform === "win32" ? "install.ps1" : "install.sh"), "");
    writeFileSync(join(target, ".corvin_repo"), "");
    await ctl.onMessage({ type: "installCorvin", repair: true });
    assert.equal(installs, 1, "the download is there: Repair runs the installer on it");
    await ctl.onMessage({ type: "installCorvin" });
    assert.equal(installs, 2, "a plain Install is never held back");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// review round 3, finding 2: Install or Start from the Command Palette with an address that cannot be used
test("Install and Start with an unusable console address: refused before anything runs, errorKind stays address, never stuck busy", async () => {
  settings = { consoleUrl: "http://192.168.1.20:8765", "install.directory": join(tmpdir(), "corvin-never-created") };
  let terminals = 0;
  vscodeStub.window.createTerminal = () => { terminals++; return { show() {}, exitStatus: undefined }; };
  vscodeStub.window.onDidCloseTerminal = () => ({ dispose() {} });
  vscodeStub.window.showWarningMessage = async (_t, _o, ...b) => b[0];
  const ctl = freshCtl();
  ctl.setup = { errorKind: "address", hint: "The console URL must point at this machine" };
  try {
    await ctl.installCorvin();
    assert.equal(terminals, 0, "no installer runs for a console it could never reach");
    assert.equal(ctl.setupBusy, null);
    assert.equal(ctl.setup.errorKind, "address");
    assert.match(ctl.setup.hint, /must point at this machine.*corvinos\.consoleUrl/);
    await ctl.startCorvin();
    assert.equal(ctl.setupBusy, null);
    assert.equal(ctl.setup.errorKind, "address");
    // a run that is already busy when the address turns out unusable (the setting changed meanwhile) ends instead of waiting forever
    ctl.setupBusy = "installing";
    ctl.setup = { ...ctl.setup, errorKind: "unreachable", hint: "" };
    await ctl.waitForConsole(1);
    assert.equal(ctl._poll ?? null, null);
    assert.equal(ctl.setupBusy, null);
    assert.equal(ctl.setup.errorKind, "address");
    assert.match(lastState(ctl).setup.hint, /corvinos\.consoleUrl/);
  } finally {
    clearInterval(ctl._poll);
  }
});
