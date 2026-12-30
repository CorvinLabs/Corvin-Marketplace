// The VS Code host on a FRESH system, end to end and without a click (run inside the container made by tests/fresh/run.sh):
//   the real ChatController (a stubbed `vscode` module around it), the real installer plan (git clone + install.sh), the real console it
//   installs, and the real chat connection to it. Nothing is faked on the way: no stand-in git, no stand-in installer, no fake console.
//
// What it proves (prints one JSON verdict, exit 0 only when ALL hold):
//   * nothing was pressed: the setup ran by itself and the chat ended up connected to a console that serves its web interface;
//   * every state the setup card went through was run through the shared model (shared/webview/onboard-model.js): at no time did it show a
//     Retry button or a button at all while the setup was running or between automatic attempts.
//
//   node tests/fresh/host-in-fresh-system.mjs [--minutes 30] [--expect connected|stuck] [--expect-hint <regex>] [--marker <file>]
//   CORVIN_HOST_SETTINGS='{"install.directory":"C:\\x y\\CorvinOS"}' overrides package defaults (what a person sets in VS Code).
//   --expect stuck: passes when NO console came up and the card, the attempt record or the setup diagnostics name the cause (--expect-hint).
//   --marker <file>: the host writes "starting" / "installing" there the moment a run begins (a harness that kills the "IDE" waits on it).
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const arg = (name) => process.argv.find((a, i) => process.argv[i - 1] === name);
const minutes = Number(arg("--minutes") || 30);
const expect = arg("--expect") || "connected";
const expectHint = arg("--expect-hint") ? new RegExp(arg("--expect-hint"), "i") : null;
const marker = arg("--marker") || "";
const logDir = join(homedir(), "host-e2e");
mkdirSync(logDir, { recursive: true });
const terminalLog = join(logDir, "terminal.log");
writeFileSync(terminalLog, "");
const log = (...a) => { const l = `[host-e2e ${new Date().toISOString().slice(11, 19)}] ${a.join(" ")}`; console.error(l); appendFileSync(join(logDir, "run.log"), l + "\n"); };

const model = (() => {
  const box = {};
  new Function("window", readFileSync(join(root, "shared/webview/onboard-model.js"), "utf8"))(box);
  return box.CorvinOnboardModel;
})();

// ---- the vscode stub: real terminals (the installer really runs), everything else inert ------------------------------------------------
const calls = { terminals: [], warnings: [], errors: [], info: [] };
// The defaults VS Code takes from the package's `contributes.configuration`: nothing is set by hand, so what the person gets is what runs.
const settings = {};
{
  const pkg = JSON.parse(readFileSync(join(root, "vscode/package.json"), "utf8"));
  const blocks = [].concat(pkg.contributes.configuration || []);
  for (const b of blocks) for (const [k, v] of Object.entries(b.properties || {})) if ("default" in v) settings[k.replace(/^corvinos\./, "")] = v.default;
  if (process.env.CORVIN_HOST_SETTINGS) Object.assign(settings, JSON.parse(process.env.CORVIN_HOST_SETTINGS));
}
const anything = new Proxy(function () {}, {
  get: (_t, k) => (k === "then" ? undefined : k === "dispose" ? () => {} : anything),
  apply: () => anything,
  construct: () => anything,
});
const lax = (t) => new Proxy(t, { get: (o, k) => (k in o ? o[k] : anything) });
const vscodeStub = lax({
  ExtensionMode: { Production: 1, Development: 2, Test: 3 },
  ProgressLocation: { Notification: 15 },
  ConfigurationTarget: { Global: 1 },
  StatusBarAlignment: { Right: 2 },
  ViewColumn: { Active: -1, Beside: -2 },
  env: { language: "en", remoteName: undefined },
  workspace: lax({
    getConfiguration: () => ({ get: (k) => settings[k], inspect: (k) => ({ globalValue: settings[k] }), update: async () => {} }),
    isTrusted: true,
    onDidGrantWorkspaceTrust: () => ({ dispose() {} }),
    workspaceFolders: [],
  }),
  window: lax({
    createTerminal(o) {
      const t = { name: o.name, exitStatus: undefined, show() {}, dispose() {} };
      calls.terminals.push({ name: o.name, shellPath: o.shellPath, shellArgs: o.shellArgs });
      log("terminal opened:", o.name);
      const c = spawn(o.shellPath, o.shellArgs, { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
      c.stdout.on("data", (d) => appendFileSync(terminalLog, d));
      c.stderr.on("data", (d) => appendFileSync(terminalLog, d));
      c.on("exit", (code) => { t.exitStatus = { code }; log("terminal", o.name, "ended with", code); });
      // what VS Code does when the shell cannot be started: the terminal says so and ends with exit code 1
      c.on("error", (e) => { appendFileSync(terminalLog, `The terminal process failed to launch: ${e.message}\n`); t.exitStatus = { code: 1 }; log("terminal", o.name, "failed to launch:", e.message); });
      return t;
    },
    onDidCloseTerminal: () => ({ dispose() {} }),
    showInformationMessage: async (m) => { calls.info.push(m); return undefined; },
    showWarningMessage: async (m) => { calls.warnings.push(m); log("warning:", m); return undefined; },
    showErrorMessage: async (m) => { calls.errors.push(m); log("error:", m); return undefined; },
    activeTextEditor: undefined,                       // no file is open in this window (what the context sent to the chat reads)
    visibleTextEditors: [],
    withProgress: async (_o, fn) => fn({ report() {} }, { isCancellationRequested: false }),
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    tabGroups: { all: [] },
  }),
  commands: lax({ executeCommand: async () => {}, registerCommand: () => ({ dispose() {} }) }),
});
const Module = require("node:module");
const realLoad = Module._load;
Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
const ext = require(join(root, "vscode/src/extension.js"));
Module._load = realLoad;

const store = new Map();
const ctx = {
  extensionMode: 1, extensionPath: join(root, "vscode"), subscriptions: [],
  globalState: { get: (k, d) => (store.has(k) ? store.get(k) : d), update: async (k, v) => { store.set(k, v); }, keys: () => [...store.keys()] },
  workspaceState: { get: (_k, d) => d, update: async () => {} },
};

// ---- run ---------------------------------------------------------------------------------------------------------------------------
const api = ext.activate(ctx);                        // as VS Code calls it; the automatic setup starts a few seconds later by itself
const ctl = api.controller;
const timeline = [];                                  // every distinct card the person would have seen
let retryEver = false;
let buttonsWhileRunning = false;
// A webview stand-in: every message the host posts to a view is what the real view would receive; the card is drawn from it with the shared model.
const attempts = [];                                  // the installer's terminals: one per automatic attempt
ctl.view = { visible: true, webview: { postMessage: async (m) => { seen(m); return true; } }, onDidDispose: () => ({ dispose() {} }) };
ctl.surfaces.add(ctl.view);
let lastHint = "";
let markedBusy = "";
function seen(m) {
  if (!m || m.type !== "state") return;
  if (m.setup && m.setup.hint) lastHint = m.setup.hint;
  const busyNow = (m.setup && m.setup.busy) || "";
  if (marker && busyNow !== markedBusy && (busyNow === "starting" || busyNow === "installing")) {
    markedBusy = busyNow;
    try { writeFileSync(marker, busyNow); } catch { /* the harness then waits in vain and says so */ }
  }
  const v = model.onboardingView({ setup: m.setup, conn: m.conn, now: Date.now(), ran: true, consoleUi: m.consoleUi });
  const next = m.setup && Number(m.setup.nextAttemptAt) > 0 ? ` | next attempt in ${Math.max(0, Math.round((m.setup.nextAttemptAt - Date.now()) / 1000))} s` : "";
  const row = v ? `${m.conn} | ${v.title} | buttons: ${v.actions.map((a) => a.label).join(", ") || "-"}${next}` : `${m.conn} | (no card)`;
  if (v) {
    if (v.actions.some((a) => /retry/i.test(a.label) || a.id === "retry")) retryEver = true;
    if (m.setup && (m.setup.busy === "installing" || m.setup.busy === "starting") && v.actions.some((a) => a.id !== "show")) buttonsWhileRunning = true;
    if (m.setup && m.setup.hint && !timeline.some((t) => t.includes(m.setup.hint.slice(0, 60)))) timeline.push(`  hint: ${m.setup.hint.slice(0, 160)}`);
  }
  // what the card tells about the next automatic attempt (once per sentence): the evidence that the window is not giving up
  if (v && v.help && /next attempt is in about/.test(v.help)) { const h = v.help.replace(/^.*(The next attempt is in about \d+ min\.).*$/s, "$1"); if (!timeline.includes(`  card says: ${h}`)) timeline.push(`  card says: ${h}`); }
  const key = row.replace(/ \| next attempt in \d+ s/, "");
  if (timeline.filter((t) => !t.startsWith("  hint:")).at(-1)?.replace(/ \| next attempt in \d+ s/, "") !== key) { timeline.push(row); log("card:", row); }
}
log("host activated; the view loads (what a real webview does: it says ready); waiting for the automatic setup (no click)");
await ctl.onMessage({ type: "ready" });               // the webview's first message: the host connects the chat, and the card follows the console's state

const deadline = Date.now() + minutes * 60_000;
const base = "http://127.0.0.1:8765";
let verdict = null;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 3000));
  if (ctl.connState === "connected") {
    // the chat says it is connected: the console must really serve its web interface
    const res = await fetch(`${base}/console/`).then((r) => r.status, () => 0);
    if (res !== 200) continue;                         // answering but still being repaired: the setup is not done yet
    const health = await fetch(`${base}/v1/console/healthz`).then((r) => r.status, () => 0);
    verdict = { connected: true, consoleStatus: res, healthStatus: health };
    break;
  }
}
// What the setup left behind for the person: the attempt record shared by every window, and the diagnostics report.
const setupMod = await import(new URL("../../vscode/lib/setup.mjs", import.meta.url).href);
const stateDir = setupMod.autoStateDir();
const readText = (f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const record = readText(join(stateDir, setupMod.AUTO_STATE_FILE));
const diagnosticsFile = join(stateDir, "setup-diagnostics.txt");
const diagnostics = existsSync(diagnosticsFile) ? readText(diagnosticsFile) : "";
const finalHint = (ctl.setup && ctl.setup.hint) || lastHint || "";
const hintOk = !expectHint || expectHint.test(finalHint) || expectHint.test(diagnostics) || expectHint.test(record);
const ok = expect === "stuck"
  ? !verdict && hintOk
  : !!verdict && verdict.consoleStatus === 200 && verdict.healthStatus === 200 && !retryEver && !buttonsWhileRunning && hintOk;
const out = {
  ok,
  expect,
  expectHint: expectHint ? String(expectHint) : null,
  finalHint,
  attemptRecord: record,
  diagnosticsReport: diagnostics ? diagnostics.slice(-6000) : "(none written)",
  connected: !!verdict,
  consoleStatus: verdict && verdict.consoleStatus,
  healthStatus: verdict && verdict.healthStatus,
  retryButtonEverShown: retryEver,
  buttonWhileSetupRan: buttonsWhileRunning,
  terminals: calls.terminals.map((t) => t.name),
  installerAttempts: calls.terminals.length,
  errorsShown: calls.errors,
  cardTimeline: timeline,
  elapsedSeconds: Math.round((minutes * 60_000 - (deadline - Date.now())) / 1000),
};
console.log(JSON.stringify(out, null, 1));
for (const d of ctx.subscriptions) { try { d.dispose(); } catch { /* */ } }
clearInterval(ctl._poll);
process.exit(ok ? 0 : 1);
