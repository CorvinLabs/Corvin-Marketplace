// The VS Code host's setup sequence with a real local HTTP server and a stubbed vscode module (the same harness as
// console-url-change.test.mjs): a Start whose console answers the health check but refuses the chat must not leave the view on
// "Starting" for good, and Repair never clones a second copy into an install folder that holds no CorvinOS download.
import "./sandbox-state.mjs";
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
test("Start: the health check answers but the console refuses the chat's login - the run ends, the view shows a connection error and looks again by itself (no Retry)", { timeout: 20000 }, async () => {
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
    // what the view draws from it: a connection error with no button - the window looks again by itself (armRecheck), not a Starting card
    const box = {};
    new Function("window", (await import("node:fs")).readFileSync(join(root, "shared/webview/onboard-model.js"), "utf8"))(box);
    const v = box.CorvinOnboardModel.onboardingView({ setup: st.setup, conn: "offline" });
    assert.equal(v.busy, null);
    assert.equal(v.connectionError, true);
    // no console of CorvinOS is known on this port: Install is the answer, never Retry
    assert.deepEqual(v.actions.map((a) => a.id), ["install"], "no Retry button");
    assert.ok(ctl._recheckTimer, "the window looks again by itself");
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
    // the setup step (Retry / Install on the card, docs/ADR-0011): nothing is installed here, so it runs the installer on the checkout -
    // never held back (a complete checkout: the installer, pyproject.toml, the marker and .git)
    writeFileSync(join(target, "pyproject.toml"), "");
    writeFileSync(join(target, process.platform === "win32" ? "install.ps1" : "install.sh"), "");
    mkdirSync(join(target, ".git"), { recursive: true });
    vscodeStub.window.withProgress = async (_o, fn) => fn({ report() {} }, { isCancellationRequested: false });
    vscodeStub.ProgressLocation = { Notification: 15 };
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

// review round 5: a fake console that logs the chat in, then answers with HTTP errors
async function fakeConsole({ whoami = 200, list = 200, create = 200, whoamiBody, createBody } = {}) {
  const s = http.createServer((q, r) => {
    const json = (st, o) => { r.writeHead(st, { "content-type": "application/json" }); r.end(typeof o === "string" ? o : JSON.stringify(o)); };
    if (q.url.includes("healthz")) return json(200, { ok: true });
    if (q.url.startsWith("/v1/console/auth/local-login")) { r.writeHead(302, { "set-cookie": "corvin_console_sid=abc; Path=/", location: "/" }); return r.end(); }
    if (q.url.startsWith("/v1/console/auth/whoami")) return json(whoami, whoamiBody ?? (whoami === 200 ? { csrf_token: "t", tenant_id: "_default" } : { detail: "Internal Server Error" }));
    if (q.url.startsWith("/v1/console/chat/sessions") && q.method === "GET") return json(list, list === 200 ? { sessions: [] } : { detail: "Service Unavailable" });
    if (q.url.startsWith("/v1/console/chat/sessions") && q.method === "POST") return json(create, create === 200 ? (createBody ?? "not json") : { detail: "Service Unavailable" });
    return json(404, { detail: "nope" });
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return { s, url: `http://127.0.0.1:${s.address().port}` };
}
const model = async () => {
  const box = {};
  new Function("window", (await import("node:fs")).readFileSync(join(root, "shared/webview/onboard-model.js"), "utf8"))(box);
  return box.CorvinOnboardModel;
};

// review round 5, finding 1: HTTP errors and unreadable answers have codes, and a running console's 500 is never "did not come up"
test("a real client against a console answering 500 (sessions, whoami) or garbage: http_<status> / bad_answer, kind api, no button (the chat looks again by itself)", async () => {
  const { CorvinClient } = await import("../shared/client/corvin-client.mjs");
  const { errorKindOf } = await import("../shared/client/setup.mjs");
  const M = await model();
  for (const [opts, want] of [[{ list: 500 }, "http_500"], [{ list: 503 }, "http_503"], [{ whoami: 500 }, "http_500"], [{ whoami: 200, whoamiBody: "<html>" }, "bad_answer"]]) {
    const f = await fakeConsole(opts);
    try {
      const c = new CorvinClient({ baseUrl: f.url });
      const e = await c.login().then(() => c.listSessions()).then(() => null, (x) => x);
      assert.ok(e, JSON.stringify(opts));
      assert.equal(e.code, want, JSON.stringify(opts));
      assert.equal(errorKindOf(e.code, e.status), "api");
      const v = M.onboardingView({ setup: { canStart: true, canInstall: true, busy: null, hint: e.message, errorKind: errorKindOf(e.code, e.status),
        progress: { checkout: true, serve: true } }, conn: "offline" });
      assert.equal(v.title, "The chat cannot connect to CorvinOS", JSON.stringify(opts));
      assert.deepEqual(v.actions.map((a) => a.id), [], "no Retry, no Start (it would collide with the running console), no Repair");
      assert.ok(!v.steps.some((x) => x.id !== "connect" && x.state === "failed"));
    } finally { f.s.close(); }
  }
  // the safety net: an error without a code but with an HTTP status is a console that answered
  assert.equal(errorKindOf(undefined, 502), "api");
  assert.equal(errorKindOf(undefined, 0), "unreachable");
});

// review round 5, finding 2 (VS Code host): login and the list work, creating the chat fails - a terminal offline state that looks again by itself (no Retry button)
test("init: the chat cannot be created (HTTP 503) or the answer is unreadable - the host goes offline with kind api, never stays connecting", { timeout: 20000 }, async () => {
  for (const create of [503, 200]) {
    const f = await fakeConsole({ create });
    const dir = mkdtempSync(join(tmpdir(), "corvin-init-"));
    settings = { consoleUrl: f.url, "install.directory": join(dir, "CorvinOS") };
    const ctl = freshCtl();
    try {
      await ctl.init();
      const st = lastState(ctl);
      assert.equal(ctl.connState, "offline", `create ${create}: not left at connecting`);
      assert.equal(st.conn, "offline");
      assert.equal(st.setup.errorKind, "api", `create ${create}`);
      assert.match(st.setup.hint, create === 503 ? /HTTP 503|Service Unavailable/ : /unreadable answer/);
      assert.ok(ctl.posts.some((m) => m.type === "error"), "the reason is said in the chat too");
    } finally { f.s.close(); rmSync(dir, { recursive: true, force: true }); }
  }
});

// review round 6, finding 1: answers of the wrong shape - the same codes as the Java client (HttpErrorsE2E runs the same table)
test("wrong-shaped answers (the reviewer's table): bad_answer / login_failed as in Java, a null tenant logs in normally", async () => {
  const { CorvinClient } = await import("../shared/client/corvin-client.mjs");
  const { errorKindOf } = await import("../shared/client/setup.mjs");
  const run = async (opts, call) => {
    const f = await fakeConsole(opts);
    try {
      const c = new CorvinClient({ baseUrl: f.url });
      return await call(c).then(() => null, (e) => e);
    } finally { f.s.close(); }
  };
  for (const b of ['{"session":{}}', '{"session":null}', '{"session":{"sid":null}}', '{"session":"x"}', '{"session":{"sid":5}}']) {
    const e = await run({ createBody: b }, async (c) => { await c.login(); await c.createSession("t"); });
    assert.equal(e?.code, "bad_answer", b);
    assert.equal(errorKindOf(e.code, e.status), "api");
  }
  for (const b of ['{"csrf_token":null}', '{"csrf_token":5}', "[]"]) {
    const e = await run({ whoamiBody: b }, async (c) => { await c.login(); await c.listSessions(); });
    assert.equal(e?.code, "login_failed", b);
  }
  const ok = await run({ whoamiBody: '{"csrf_token":"t","tenant_id":null}' }, async (c) => { await c.login(); await c.listSessions(); });
  assert.equal(ok, null, "a null tenant logs in normally");
});

// review round 6, finding 2 (VS Code host): a refused attach carries the project's facts to the view
test("ensureAttached and chooseProject send the project's state and reason with a refused attach", async () => {
  settings = { consoleUrl: "http://127.0.0.1:9" };
  const ctl = freshCtl();
  const invalid = { id: "demo", title: "Demo app", state: "invalid", reason: "The project folder /p/demo no longer exists.", path: "/p/demo" };
  ctl.sid = "s1";
  ctl.project = invalid;
  ctl.client = {
    attachProject: async () => { throw Object.assign(new Error("only a project in state ok can be attached"), { code: "http_409", status: 409 }); },
    listProjects: async () => [invalid],
    chatAttachment: async () => ({ project_id: null }),
  };
  await ctl.ensureAttached();
  const info = ctl.posts.filter((m) => m.type === "info").at(-1);
  assert.deepEqual(info.project, { id: "demo", title: "Demo app", state: "invalid", reason: "The project folder /p/demo no longer exists.", stale: false });
  await ctl.chooseProject("demo");
  const err = ctl.posts.filter((m) => m.type === "error").at(-1);
  assert.equal(err.project.state, "invalid");
  const M = await model();
  assert.doesNotMatch(M.humanError(err.message, err.project), /in a moment/);
  assert.match(M.humanError(info.message, info.project), /no longer exists/);
});

// review round 9: a connected chat whose console stops reaches the offline view (the setup step starts CorvinOS), never "reconnecting" for good
test("the console stops while a chat is connected: the reconnect's login fails unreachable, the host goes offline and the setup step (Set CorvinOS up now, never Retry) is offered", async () => {
  const { CorvinClient, ChatConnection } = await import("../shared/client/corvin-client.mjs");
  const net = await import("node:net");
  const { mkdirSync, chmodSync } = await import("node:fs");
  // a port where nothing listens any more (the console was stopped)
  const gone = net.createServer();
  await new Promise((r) => gone.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${gone.address().port}`;
  await new Promise((r) => gone.close(r));
  // corvinos-serve is installed (a stand-in on PATH): the view can offer Start
  const dir = mkdtempSync(join(tmpdir(), "corvin-stop-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const serve = join(bin, process.platform === "win32" ? "corvinos-serve.cmd" : "corvinos-serve");
  writeFileSync(serve, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\nexit 0\n");
  chmodSync(serve, 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}${process.platform === "win32" ? ";" : ":"}${oldPath}`;
  settings = { consoleUrl: url, "install.directory": join(dir, "CorvinOS") };
  const ctl = freshCtl();
  ctl.connState = "connected";
  try {
    const states = [];
    // what fetch throws on Windows for http://localhost:<port> with no console: happy-eyeballs tried ::1 (timed out, the
    // AggregateError's own code) and 127.0.0.1 (refused). Taken from a REAL connect: a black-hole address first, then the closed port.
    const lookup = (_h, _o, cb) => cb(null, [{ address: "10.255.255.1", family: 4 }, { address: "127.0.0.1", family: 4 }]);
    const real = await new Promise((resolve) => {
      const sock = net.connect({ host: "localhost", port: Number(new URL(url).port), lookup, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 100 });
      sock.on("error", resolve);
      sock.on("connect", () => { sock.destroy(); resolve(null); });
    });
    assert.ok(real && Array.isArray(real.errors), "a real AggregateError");
    const fetchImpl = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: real }); };
    const conn = new ChatConnection(new CorvinClient({ baseUrl: url, fetchImpl }), "s1", { onState: (st, err) => { states.push(st); if (st === "offline") ctl.goOffline(err ?? null); } });
    conn.attempt = 2;                       // a few failed reconnects: the login is tried (what tells whether the console is gone)
    await conn._closed(1006);
    conn.closed = true;
    clearTimeout(conn._timer);
    await tick(50);
    assert.deepEqual(states, ["reconnecting", "offline"]);
    const st = lastState(ctl);
    assert.equal(st.conn, "offline");
    assert.equal(st.setup.errorKind, "unreachable");
    assert.equal(st.setup.canStart, true);
    const M = await model();
    const v = M.onboardingView({ setup: st.setup, conn: "offline" });
    // the automatic setup is on here: nothing to press, the window looks again by itself (the manual labels are pinned in onboard-model.test.mjs)
    assert.deepEqual(v.actions, [], JSON.stringify(v.actions));
    assert.ok(ctl._recheckTimer, "the window looks again by itself");
    assert.ok(!v.actions.some((a) => a.id === "start" || a.id === "retry"), "no Start and no Retry button (ADR-0011)");
    assert.equal(v.connectionError, false);
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
