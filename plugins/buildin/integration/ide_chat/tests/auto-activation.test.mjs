// The automatic setup through the extension's REAL entry point (docs/ADR-0011): `activate(context)` of vscode/src/extension.js with a stubbed
// vscode module, a real terminal stand-in that runs the install script with /bin/sh, and stand-ins for everything that would reach the
// outside: `git` (ls-remote / clone create a fake checkout, nothing is downloaded), the checkout's `install.sh` (creates a fake corvinos-serve
// and starts it), and `corvinos-serve` (a small Node HTTP server answering /v1/console/healthz and /console/ on a free sandbox port).
// HOME, the per-user state folder and CORVIN_HOME are throw-away folders (tests/sandbox-state.mjs); no real installer, no real CorvinOS, no
// port 8765. Every process a stand-in starts writes its PID; each is ended by that PID at the end of its test.
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/** The onboarding view's model (shared/webview/onboard-model.js, a browser file): what the setup card shows for a host's facts. */
function loadModel() {
  const box = {};
  new Function("window", readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "shared/webview/onboard-model.js"), "utf8"))(box);
  return box.CorvinOnboardModel;
}

const skip = process.platform === "win32" && "POSIX stand-ins (/bin/sh); the Windows plan is compared in tests/print-plans.mjs";
const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const setup = await import("../shared/client/setup.mjs");

// ---- the stand-ins -----------------------------------------------------------------------------------------------------------------
const sb = mkdtempSync(join(tmpdir(), "corvin-auto-e2e-"));
const bin = join(sb, "bin");
mkdirSync(bin);
const pids = join(sb, "pids");
mkdirSync(pids);
const fakeConsole = join(sb, "fake-console.mjs");
writeFileSync(fakeConsole, `import http from "node:http";
import { writeFileSync } from "node:fs";
const i = process.argv.indexOf("--port");
const port = Number(process.argv[i + 1]);
writeFileSync(${JSON.stringify(pids)} + "/console-" + process.pid, process.argv.slice(2).join(" "));
const s = http.createServer((q, r) => {
  if (q.url === "/v1/console/healthz") { r.writeHead(200, { "content-type": "application/json" }); return r.end('{"ok":true}'); }
  if (q.url.startsWith("/console")) { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return r.end("<!doctype html><html><body>console</body></html>"); }
  r.writeHead(404, { "content-type": "application/json" }); r.end('{"detail":"Not Found"}');
});
s.listen(port, "127.0.0.1");
setTimeout(() => process.exit(0), 120000).unref();
`);
const serveScript = `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeConsole)} "$@"\n`;
// git: records every call; ls-remote answers, clone makes a checkout whose install.sh is the stand-in installer
writeFileSync(join(bin, "git"), `#!/bin/sh
echo "$*" >> ${JSON.stringify(join(sb, "git.log"))}
case "$1" in
  --version) echo "git version 2.0-stand-in"; exit 0 ;;
  ls-remote) if [ -f ${JSON.stringify(join(sb, "fail-ls-once"))} ]; then rm -f ${JSON.stringify(join(sb, "fail-ls-once"))}; exit 2; fi
    if [ -f ${JSON.stringify(join(sb, "fail-ls-count"))} ]; then n=$(cat ${JSON.stringify(join(sb, "fail-ls-count"))}); if [ "$n" -gt 0 ]; then echo $((n - 1)) > ${JSON.stringify(join(sb, "fail-ls-count"))}; exit 2; fi; fi; exit 0 ;;
  clone) d=""; for a in "$@"; do d="$a"; done
    mkdir -p "$d/.git" && : > "$d/pyproject.toml" && : > "$d/.corvin_repo"
    cp ${JSON.stringify(join(sb, "install.sh"))} "$d/install.sh"; exit 0 ;;
  *) exit 0 ;;
esac
`);
chmodSync(join(bin, "git"), 0o755);
// the checkout's installer: what install.sh does at its end (corvinos-serve installed, the console started) - with a stand-in
writeFileSync(join(sb, "install.sh"), `#!/bin/sh
echo "$*" > ${JSON.stringify(join(sb, "install.args"))}
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/corvinos-serve" <<'EOS'
${serveScript}EOS
chmod 755 "$HOME/.local/bin/corvinos-serve"
nohup "$HOME/.local/bin/corvinos-serve" --no-browser --port "$FAKE_CONSOLE_PORT" >/dev/null 2>&1 &
exit 0
`);

process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
process.env.GIT_STAND_IN = "1";

async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
}

function endStandIns() {
  for (const n of readdirSync(pids)) {
    const pid = Number(n.split("-")[1]);
    try { process.kill(pid, "SIGTERM"); } catch { /* ended */ }
    rmSync(join(pids, n), { force: true });
  }
}

// ---- the vscode stub -----------------------------------------------------------------------------------------------------------------
const calls = { terminals: [], info: [], warnings: [], errors: [], progress: [], commands: [] };
let settings = {};
let trusted = true;
let folders = [];                                   // the folders the person opened: [{ uri: { scheme: "file", fsPath } }]
const openFolder = (fsPath) => ({ uri: { scheme: "file", fsPath } });
const trustCallbacks = [];
const anything = new Proxy(function () {}, {
  get: (_t, k) => (k === "then" ? undefined : k === "dispose" ? () => {} : anything),
  apply: () => anything,
  construct: () => anything,
});
const vscodeStub = new Proxy({
  ExtensionMode: { Production: 1, Development: 2, Test: 3 },
  ProgressLocation: { Notification: 15 },
  ConfigurationTarget: { Global: 1 },
  StatusBarAlignment: { Right: 2 },
  ViewColumn: { Active: -1, Beside: -2 },
  env: { language: "en", remoteName: undefined },
  workspace: new Proxy({
    getConfiguration: () => ({ get: (k) => settings[k], inspect: (k) => ({ globalValue: settings[k] }), update: async () => {} }),
    get isTrusted() { return trusted; },
    onDidGrantWorkspaceTrust: (cb) => { trustCallbacks.push(cb); return { dispose() { const i = trustCallbacks.indexOf(cb); if (i >= 0) trustCallbacks.splice(i, 1); } }; },
    get workspaceFolders() { return folders; },
  }, { get: (t, k) => (k in t ? t[k] : anything) }),
  window: new Proxy({
    createTerminal(o) {
      const t = { name: o.name, exitStatus: undefined, show() {}, dispose() {} };
      calls.terminals.push({ name: o.name, shellPath: o.shellPath, shellArgs: o.shellArgs });
      const c = spawn(o.shellPath, o.shellArgs, { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
      t.output = "";
      c.stdout.on("data", (d) => { t.output += d; });
      c.stderr.on("data", (d) => { t.output += d; });
      c.on("exit", (code) => { t.exitStatus = { code }; });
      return t;
    },
    onDidCloseTerminal: () => ({ dispose() {} }),
    showInformationMessage: async (m, ...b) => { calls.info.push({ m, b }); return undefined; },
    showWarningMessage: async (m, ...b) => { calls.warnings.push({ m, b }); return undefined; },
    showErrorMessage: async (m) => { calls.errors.push(m); return undefined; },
    withProgress: async (o, fn) => { calls.progress.push(o.title); return fn({ report() {} }, { isCancellationRequested: false }); },
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    tabGroups: { all: [] },
  }, { get: (t, k) => (k in t ? t[k] : anything) }),
  commands: new Proxy({
    executeCommand: async (...a) => { calls.commands.push(a[0]); },
    registerCommand: () => ({ dispose() {} }),
  }, { get: (t, k) => (k in t ? t[k] : anything) }),
}, { get: (t, k) => (k in t ? t[k] : anything) });

function loadExtension() {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
  try { return require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
}
const ext = loadExtension();

function context() {
  const store = new Map();
  return {
    extensionMode: 1, extensionPath: join(root, "vscode"), subscriptions: [],
    globalState: { get: (k, d) => (store.has(k) ? store.get(k) : d), update: async (k, v) => { store.set(k, v); }, keys: () => [...store.keys()] },
    workspaceState: { get: (_k, d) => d, update: async () => {} },
  };
}

/** activate() as VS Code calls it; the automatic setup starts 3 s later by itself. Returns the controller and a stop function. */
function activateOnce() {
  const ctx = context();
  const api = ext.activate(ctx);
  const ctl = api.controller;
  ctl.init = async () => { ctl.inits = (ctl.inits || 0) + 1; };      // connecting the chat is not this test's subject
  return { ctl, ctx, stop: () => { for (const d of ctx.subscriptions) { try { d.dispose(); } catch { /* */ } } clearInterval(ctl._poll); clearInterval(ctl._uiPoll); } };
}

async function until(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await tick(200); }
  assert.fail(`timed out: ${what}`);
}

function reset(dir) {
  calls.terminals = []; calls.info = []; calls.warnings = []; calls.errors = []; calls.progress = []; calls.commands = [];
  rmSync(join(sb, "install.args"), { force: true });
  rmSync(join(sb, "git.log"), { force: true });
  rmSync(join(sb, "fail-ls-once"), { force: true });
  trustCallbacks.length = 0;
  folders = [];
  rmSync(join(process.env.HOME, ".local"), { recursive: true, force: true });
  if (dir) rmSync(dir, { recursive: true, force: true });
  setup.writeAutoState(setup.autoStateDir(), null);
  rmSync(join(setup.autoStateDir(), setup.AUTO_LOCK_FILE), { force: true });
}

test.after(() => { endStandIns(); rmSync(sb, { recursive: true, force: true }); });

test("nothing installed: activation installs CorvinOS by itself - no dialog, the visible terminal, Claude Code included - and the console comes up", { skip, timeout: 60000 }, async () => {
  const port = await freePort();
  process.env.FAKE_CONSOLE_PORT = String(port);
  const dir = join(sb, "home dir with spaces", "CorvinOS");
  reset(dir);
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": dir };
  trusted = true;
  const { ctl, stop } = activateOnce();
  try {
    await until(() => calls.terminals.length === 1, 10000, "the installer's terminal");
    assert.equal(calls.terminals[0].name, "CorvinOS install");
    assert.equal(calls.terminals[0].shellPath, "/bin/sh");
    assert.deepEqual(calls.warnings.filter((w) => w.b[0] && w.b[0].modal), [], "no confirmation dialog");
    await until(async () => ctl.setupBusy === null && !ctl._autoBusy, 30000, "the run's end");
    assert.equal(readFileSync(join(sb, "install.args"), "utf8").trim(), "--with-claude-code", "the Claude Code CLI is missing here: installed with it");
    assert.match(readFileSync(join(sb, "git.log"), "utf8"), /^clone --depth 1 https:\/\/github\.com\/CorvinLabs\/CorvinOS\.git .*home dir with spaces\/CorvinOS$/m, "the folder with spaces arrives as one argument");
    assert.ok(existsSync(join(dir, ".corvin_repo")));
    assert.equal((await fetch(`http://127.0.0.1:${port}/console/`)).status, 200, "the console the installer started answers");
    assert.deepEqual(setup.readAutoState(setup.autoStateDir()), {}, "a successful attempt leaves no record");
    assert.equal(setup.readAutoLock(setup.autoStateDir()), null, "the lock is given back");
    assert.equal(calls.info.filter((i) => /sets itself up/.test(i.m)).length, 1, "the one-time notice");
    assert.match(calls.info.find((i) => /sets itself up/.test(i.m)).m, /corvinos\.install\.auto/);
    assert.ok(calls.progress.some((t) => /setting up/.test(t)));
    assert.ok(ctl.inits >= 1, "the chat connects");
    assert.deepEqual(calls.errors, []);
  } finally { stop(); endStandIns(); }
});

test("installed but not running: activation starts corvinos-serve (detached, the address's port, no browser) - no terminal, no installer", { skip, timeout: 40000 }, async () => {
  const port = await freePort();
  reset();
  mkdirSync(join(process.env.HOME, ".local", "bin"), { recursive: true });
  writeFileSync(join(process.env.HOME, ".local", "bin", "corvinos-serve"), serveScript);
  chmodSync(join(process.env.HOME, ".local", "bin", "corvinos-serve"), 0o755);
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": join(sb, "never-created") };
  const { ctl, stop } = activateOnce();
  try {
    await until(() => readdirSync(pids).some((n) => n.startsWith("console-")), 10000, "corvinos-serve started");
    const started = readdirSync(pids).find((n) => n.startsWith("console-"));
    assert.equal(readFileSync(join(pids, started), "utf8"), `--no-browser --port ${port}`);
    await until(async () => !ctl._autoBusy, 20000, "the run's end");
    assert.deepEqual(calls.terminals, [], "no installer ran");
    assert.ok(!existsSync(join(sb, "never-created")));
    assert.deepEqual(setup.readAutoState(setup.autoStateDir()), {});
    assert.ok(calls.progress.some((t) => /starting the console/.test(t)));
  } finally { stop(); endStandIns(); }
});

test("a console already answers: activation does nothing (no terminal, no start, no notice)", { skip, timeout: 30000 }, async () => {
  const port = await freePort();
  reset();
  const c = spawn(process.execPath, [fakeConsole, "--port", String(port)], { stdio: "ignore" });
  settings = { consoleUrl: `http://127.0.0.1:${port}` };
  const { ctl, stop } = activateOnce();
  try {
    await until(async () => (await fetch(`http://127.0.0.1:${port}/v1/console/healthz`).then((r) => r.ok, () => false)), 5000, "the stand-in console");
    await tick(4500);
    await until(async () => !ctl._autoBusy, 5000, "the check");
    assert.deepEqual(calls.terminals, []);
    assert.equal(readdirSync(pids).filter((n) => n.startsWith("console-")).length, 1, "only the console that was already there");
    assert.deepEqual(calls.info, []);
  } finally { stop(); c.kill(); endStandIns(); }
});

test("the setting off (and the pre-0.6.3 corvinos.autoInstall: false): activation runs nothing; the card is the confirmed path", { skip, timeout: 30000 }, async () => {
  for (const off of [{ "install.auto": false }, { autoInstall: false }]) {
    const port = await freePort();
    reset();
    settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": join(sb, "off"), ...off };
    const { ctl, stop } = activateOnce();
    try {
      await tick(4500);
      await until(async () => !ctl._autoBusy, 5000, "the check");
      assert.deepEqual(calls.terminals, [], JSON.stringify(off));
      assert.deepEqual(calls.info, []);
      assert.ok(!existsSync(join(sb, "off")));
      assert.deepEqual(setup.readAutoState(setup.autoStateDir()), {});
    } finally { stop(); }
  }
});

test("another window holds the lock (a live process): activation starts no second installer and says so on the card", { skip, timeout: 30000 }, async () => {
  const port = await freePort();
  reset();
  const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "ignore" });
  const dir = setup.autoStateDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, setup.AUTO_LOCK_FILE), JSON.stringify({ pid: holder.pid, host: "jetbrains", startedAt: Date.now(), token: "other" }));
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": join(sb, "locked") };
  const { ctl, stop } = activateOnce();
  try {
    await tick(4500);
    await until(async () => !ctl._autoBusy, 5000, "the check");
    assert.deepEqual(calls.terminals, []);
    assert.match(ctl.setup.hint, /being set up from another IDE window/);
    assert.equal(setup.readAutoLock(dir).token, "other", "the other window's lock is left alone");
  } finally { stop(); holder.kill(); rmSync(join(dir, setup.AUTO_LOCK_FILE), { force: true }); }
});

test("a failed attempt: recorded, the next activation within the hour waits (the card names the wait, no Retry button); \"Set CorvinOS up now\" tries at once", { skip, timeout: 60000 }, async () => {
  const port = await freePort();
  process.env.FAKE_CONSOLE_PORT = String(port);
  reset();
  // the install folder holds the person's own files: never touched, the setup is blocked and says why
  const dir = join(sb, "mine");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "notes.txt"), "mine");
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": dir };
  let run = activateOnce();
  try {
    await tick(4500);
    await until(async () => !run.ctl._autoBusy, 5000, "the check");
    assert.deepEqual(calls.terminals, []);
    assert.equal(readFileSync(join(dir, "notes.txt"), "utf8"), "mine");
    assert.match(calls.warnings.at(-1).m, /could not be set up automatically.*exists and is not a CorvinOS checkout/);
    assert.equal(setup.readAutoState(setup.autoStateDir()).attempts, 1);
  } finally { run.stop(); }
  // the next start within the hour: nothing runs, the card names the reason and the wait
  calls.warnings = [];
  run = activateOnce();
  try {
    await tick(4500);
    await until(async () => !run.ctl._autoBusy, 5000, "the check");
    assert.deepEqual(calls.warnings, [], "said once an hour at most");
    assert.match(run.ctl._autoHint.hint, /did not succeed\..*exists and is not a CorvinOS checkout.*tries again by itself in about \d+ min\./);
    // the folder is fixed (removed), the person chooses Set CorvinOS up now (the same message the old Retry sent): installs at once, the hourly wait does not apply
    rmSync(dir, { recursive: true, force: true });
    await run.ctl.onMessage({ type: "installCorvin" });
    await until(() => calls.terminals.length === 1, 10000, "the installer after Retry");
    await until(async () => run.ctl.setupBusy === null && !run.ctl._autoBusy, 30000, "the run's end");
    assert.ok(existsSync(join(dir, ".corvin_repo")));
    assert.deepEqual(setup.readAutoState(setup.autoStateDir()), {});
  } finally { run.stop(); endStandIns(); }
});

test("an untrusted workspace, CorvinOS installed but its console not running: the console is started by itself - no Retry (the reported case)", { skip, timeout: 40000 }, async () => {
  const port = await freePort();
  reset();
  mkdirSync(join(process.env.HOME, ".local", "bin"), { recursive: true });
  writeFileSync(join(process.env.HOME, ".local", "bin", "corvinos-serve"), serveScript);
  chmodSync(join(process.env.HOME, ".local", "bin", "corvinos-serve"), 0o755);
  trusted = false;
  folders = [openFolder(join(sb, "some-project"))];                              // an unrelated folder, opened and not trusted
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": join(sb, "never-created") };
  const { ctl, stop } = activateOnce();
  try {
    await until(() => readdirSync(pids).some((n) => n.startsWith("console-")), 10000, "corvinos-serve started in an untrusted workspace");
    assert.equal(readFileSync(join(pids, readdirSync(pids).find((n) => n.startsWith("console-"))), "utf8"), `--no-browser --port ${port}`);
    await until(async () => !ctl._autoBusy, 20000, "the run's end");
    assert.equal((await fetch(`http://127.0.0.1:${port}/console/`)).status, 200);
    await until(async () => (ctl.inits || 0) >= 1, 10000, "the chat connects (the next poll of the wait)");
    assert.deepEqual(calls.terminals, []);
    assert.equal(vscodeStub.workspace.isTrusted, false, "the trust was not touched: the workspace is still untrusted");
  } finally { trusted = true; stop(); endStandIns(); }
});

test("an untrusted workspace, nothing installed: CorvinOS installs itself in the visible terminal and the console comes up - no Retry", { skip, timeout: 60000 }, async () => {
  const port = await freePort();
  process.env.FAKE_CONSOLE_PORT = String(port);
  const dir = join(sb, "untrusted-install", "CorvinOS");
  reset(dir);
  trusted = false;
  folders = [openFolder(join(sb, "some-project"))];
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": dir };
  const { ctl, stop } = activateOnce();
  try {
    await until(() => calls.terminals.length === 1, 10000, "the installer's terminal");
    await until(async () => ctl.setupBusy === null && !ctl._autoBusy, 30000, "the run's end");
    assert.equal((await fetch(`http://127.0.0.1:${port}/console/`)).status, 200);
    assert.deepEqual(calls.errors, []);
  } finally { trusted = true; stop(); endStandIns(); }
});

test("an untrusted workspace that CONTAINS the install folder: nothing runs (that code could be the workspace's); the card names the path", { skip, timeout: 30000 }, async () => {
  const port = await freePort();
  reset();
  trusted = false;
  const opened = join(sb, "opened-home");
  folders = [openFolder(opened)];
  const dir = join(opened, "CorvinOS");                                         // the installer would run from INSIDE the opened folder
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": dir };
  const { ctl, stop } = activateOnce();
  try {
    await tick(4500);
    await until(async () => !ctl._autoBusy, 5000, "the check");
    assert.deepEqual(calls.terminals, []);
    assert.match(ctl._autoHint.hint, /not trusted/);
    assert.ok(ctl._autoHint.hint.includes(dir), "it says which path is the problem");
    assert.ok(!existsSync(dir));
  } finally { trusted = true; stop(); }
});

test("an untrusted workspace that CONTAINS corvinos-serve (a development install inside the opened folder): it is not started", { skip, timeout: 30000 }, async () => {
  const port = await freePort();
  reset();
  trusted = false;
  const opened = join(sb, "opened-dev");
  mkdirSync(join(opened, "bin"), { recursive: true });
  writeFileSync(join(opened, "bin", "corvinos-serve"), serveScript);
  chmodSync(join(opened, "bin", "corvinos-serve"), 0o755);
  const realPath = process.env.PATH;
  process.env.PATH = `${join(opened, "bin")}${delimiter}${realPath}`;            // found on PATH, but it lives in the opened folder
  folders = [openFolder(opened)];
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": join(sb, "never-created-2") };
  const { ctl, stop } = activateOnce();
  try {
    await tick(4500);
    await until(async () => !ctl._autoBusy, 5000, "the check");
    assert.equal(readdirSync(pids).filter((n) => n.startsWith("console-")).length, 0, "nothing was started from the opened folder");
    assert.deepEqual(calls.terminals, []);
    assert.match(ctl._autoHint.hint, /not trusted/);
  } finally { process.env.PATH = realPath; trusted = true; stop(); endStandIns(); }
});

test("the per-user folder cannot be written: nothing runs on its own (no lock, no guarantee of one run); Retry runs anyway", { skip, timeout: 60000 }, async () => {
  const port = await freePort();
  process.env.FAKE_CONSOLE_PORT = String(port);
  const dir = join(sb, "nolock", "CorvinOS");
  reset(dir);
  const old = process.env.XDG_STATE_HOME;
  const blocker = join(sb, "a-file");
  writeFileSync(blocker, "");
  process.env.XDG_STATE_HOME = join(blocker, "state");          // a folder under a file: it can never be created
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": dir };
  const run = activateOnce();
  try {
    await tick(4500);
    await until(async () => !run.ctl._autoBusy, 5000, "the check");
    assert.deepEqual(calls.terminals, []);
    assert.match(run.ctl._autoHint.hint, /cannot write its lock/);
    await run.ctl.onMessage({ type: "installCorvin" });
    await until(() => calls.terminals.length === 1, 10000, "the installer after Retry");
    await until(async () => run.ctl.setupBusy === null && !run.ctl._autoBusy, 30000, "the run's end");
    assert.ok(existsSync(join(dir, ".corvin_repo")));
  } finally { run.stop(); endStandIns(); process.env.XDG_STATE_HOME = old; }
});

test("the folder that holds the install folder is not trusted at start; the person trusts it a moment later - the setup then runs BY ITSELF, no Retry", { skip, timeout: 60000 }, async () => {
  const port = await freePort();
  process.env.FAKE_CONSOLE_PORT = String(port);
  const opened = join(sb, "trust-home");
  const dir = join(opened, "CorvinOS");
  reset(dir);
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": dir };
  trusted = false;
  folders = [openFolder(opened)];
  const { ctl, stop } = activateOnce();
  try {
    await tick(4500);                                                           // the automatic check has run: untrusted and overlapping, so nothing
    await until(async () => !ctl._autoBusy, 5000, "the first check");
    assert.deepEqual(calls.terminals, [], "nothing runs from a folder that is not trusted");
    assert.match(ctl.setup.hint, /not trusted/);
    assert.equal(trustCallbacks.length >= 1, true, "the extension listens for the trust being granted");
    trusted = true;                                                             // "Yes, I trust the authors"
    for (const cb of [...trustCallbacks]) cb();
    await until(() => calls.terminals.length === 1, 10000, "the installer starts without any button");
    await until(async () => ctl.setupBusy === null && !ctl._autoBusy, 30000, "the run's end");
    assert.equal((await fetch(`http://127.0.0.1:${port}/console/`)).status, 200, "the console is up");
    assert.ok(ctl.inits >= 1, "the chat connected");
    assert.deepEqual(calls.errors, []);
  } finally { trusted = true; stop(); endStandIns(); }
});

test("a first attempt that fails for a moment is retried by the window itself - the person does not wait an hour or press Retry", { skip, timeout: 90000 }, async () => {
  const port = await freePort();
  process.env.FAKE_CONSOLE_PORT = String(port);
  const dir = join(sb, "retry", "CorvinOS");
  reset(dir);
  writeFileSync(join(sb, "fail-ls-once"), "");                                  // GitHub is "not reachable" for the first attempt only
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": dir };
  trusted = true;
  const { ctl, stop } = activateOnce();
  ctl.autoRetryDelays = [800];                                                  // 1 minute in production
  try {
    await until(() => calls.terminals.length === 1, 10000, "the first attempt");
    await until(() => calls.terminals.length === 2, 30000, "the window's own retry (the hourly backoff does not bind it)");
    await until(async () => ctl.setupBusy === null && !ctl._autoBusy, 30000, "the run's end");
    assert.equal((await fetch(`http://127.0.0.1:${port}/console/`)).status, 200, "the console came up on the retry");
    assert.deepEqual(setup.readAutoState(setup.autoStateDir()), {}, "a success clears the record");
    assert.deepEqual(calls.errors, [], "no error notification for a failure that the retry made good");
  } finally { stop(); endStandIns(); }
});

test("the window does not give up after two failures: it keeps trying by itself until the console is live, and the card never offers Retry", { skip, timeout: 120000 }, async () => {
  const port = await freePort();
  process.env.FAKE_CONSOLE_PORT = String(port);
  const dir = join(sb, "keeps-going", "CorvinOS");
  reset(dir);
  writeFileSync(join(sb, "fail-ls-count"), "3");                                // GitHub is "not reachable" for the first THREE attempts (the old limit was two retries)
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": dir };
  trusted = true;
  const { ctl, stop } = activateOnce();
  ctl.autoRetryDelays = [300, 300, 300, 300];                                   // 30 s, 1, 2, 5 and 10 minutes in production
  const seen = [];
  const M = loadModel();
  try {
    await until(() => calls.terminals.length === 1, 10000, "the first attempt");
    // between attempts the card says when the next one comes and has no button at all
    await until(() => Number(ctl.setup && ctl.setup.nextAttemptAt) > 0, 10000, "the card knows the next attempt");
    const view = M.onboardingView({ setup: { ...ctl.setup, autoInstall: true }, conn: "offline", now: Date.now() });
    seen.push(view.actions.map((a) => a.label));
    assert.deepEqual(view.actions.filter((a) => /retry/i.test(a.label) || a.id === "retry"), [], "no Retry button between attempts");
    await until(() => calls.terminals.length === 4, 60000, "the fourth attempt (three failed before it)");
    await until(async () => ctl.setupBusy === null && !ctl._autoBusy, 60000, "the run's end");
    assert.equal((await fetch(`http://127.0.0.1:${port}/console/`)).status, 200, "the console came up on the fourth attempt");
    assert.deepEqual(setup.readAutoState(setup.autoStateDir()), {}, "a success clears the record");
    assert.deepEqual(calls.errors, [], "no error notification for failures that a later attempt made good");
  } finally { stop(); endStandIns(); rmSync(join(sb, "fail-ls-count"), { force: true }); }
});

test("retries are used up: the last failure is said out loud (a notification), the card then offers Set CorvinOS up now (never Retry), and no further run starts by itself", { skip, timeout: 60000 }, async () => {
  const port = await freePort();
  process.env.FAKE_CONSOLE_PORT = String(port);
  const dir = join(sb, "noretry", "CorvinOS");
  reset(dir);
  writeFileSync(join(sb, "fail-ls-once"), "");
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": dir };
  trusted = true;
  const { ctl, stop } = activateOnce();
  ctl.autoRetryDelays = [];                                                     // no retry left
  ctl.autoRetryMax = 0;
  try {
    await until(() => calls.terminals.length === 1, 10000, "the attempt");
    await until(() => calls.errors.length === 1, 30000, "the notification");
    assert.match(calls.errors[0], /could not be set up automatically/);
    assert.equal(ctl.setup.gaveUp, true, "the card knows the window stopped trying: it offers the one button that is not Retry");
    await tick(2500);
    assert.equal(calls.terminals.length, 1, "nothing else started");
  } finally { stop(); endStandIns(); }
});
