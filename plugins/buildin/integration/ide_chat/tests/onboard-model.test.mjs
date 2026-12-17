// The onboarding view, the connection row and the project picker as pure logic (shared/webview/onboard-model.js, no DOM), plus the
// host facts they read: installProgress (setup.mjs) and the Claude Code version (claude.js). Runs with plain node --test, no browser.
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { installProgress } from "../shared/client/setup.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const M = (() => {
  const box = {};
  new Function("window", readFileSync(join(root, "shared/webview/onboard-model.js"), "utf8"))(box);
  return box.CorvinOnboardModel;
})();
const { versionOf } = createRequire(import.meta.url)(join(root, "vscode/src/claude.js"));

const states = (v) => Object.fromEntries(v.steps.map((s) => [s.id, s.state]));
const ids = (v) => v.actions.map((a) => a.id);

test("nothing to show: connected or connecting without a setup run in this view", () => {
  assert.equal(M.onboardingView({ setup: null, conn: "connected" }), null);
  assert.equal(M.onboardingView({ setup: null, conn: "connecting" }), null);
  assert.equal(M.onboardingView({ setup: { canStart: true }, conn: "connected" }), null, "a stale setup object of a connected host");
});

test("fresh computer, offline: the steps are open, Install is offered; without git the check fails and Install is disabled", () => {
  const v = M.onboardingView({ setup: { canStart: false, canInstall: true, busy: null }, conn: "offline" });
  assert.equal(v.title, "Welcome to CorvinOS");
  assert.deepEqual(states(v), { check: "done", download: "todo", install: "todo", start: "todo", connect: "todo" });
  assert.deepEqual(ids(v), ["install"], "no Retry: the automatic setup is the way, or Install");
  assert.equal(v.actions[0].disabled, false);
  assert.equal(v.failed, false);
  const nogit = M.onboardingView({ setup: { canStart: false, canInstall: false, hint: "Installing needs git. Install git; CorvinOS notices it within half a minute and goes on by itself." }, conn: "offline" });
  assert.equal(states(nogit).check, "failed");
  assert.equal(nogit.steps[0].detail, "git was not found");
  assert.equal(nogit.actions.find((a) => a.id === "install").disabled, true);
  assert.match(nogit.text, /Installing needs git/);
});

test("installing: download, then install, then the console; elapsed time, the expected duration and where the output is", () => {
  const base = { canStart: false, canInstall: true, busy: "installing", place: "terminal", terminal: "CorvinOS install", startedAt: 1_000_000, target: "/home/u/CorvinOS", auto: true };
  const a = M.onboardingView({ setup: { ...base, progress: {} }, conn: "offline", now: 1_000_000 + 125_000 });
  assert.equal(a.title, "Setting up CorvinOS");
  assert.match(a.text, /^Installing CorvinOS in the terminal\./);
  assert.deepEqual(states(a), { check: "done", download: "active", install: "todo", start: "todo", connect: "todo" });
  assert.equal(a.steps[1].detail, "/home/u/CorvinOS");
  assert.equal(a.elapsed, "2 min 05 s");
  assert.match(a.expect, /5 to 15 minutes/);
  assert.equal(a.where, 'Every step is shown in the terminal "CorvinOS install".');
  assert.deepEqual(ids(a), ["show"], "while it runs: only Show the terminal");
  assert.equal(a.busy, "installing");
  const b = M.onboardingView({ setup: { ...base, progress: { checkout: true } }, conn: "offline", now: 1_000_000 });
  assert.deepEqual(states(b), { check: "done", download: "done", install: "active", start: "todo", connect: "todo" });
  const c = M.onboardingView({ setup: { ...base, progress: { checkout: true, serve: true, consoleUp: true } }, conn: "offline", now: 1_000_000 });
  assert.deepEqual(states(c), { check: "done", download: "done", install: "done", start: "done", connect: "todo" });
  const manual = M.onboardingView({ setup: { ...base, auto: false, place: "Run window", platform: "win32" }, conn: "offline", now: 1_000_000 });
  assert.equal(manual.title, "Installing CorvinOS");
  assert.match(manual.where, /Run window "CorvinOS install"\. A log of the run is kept in %TEMP%\\corvinos-setup-<time>\.log\./);
  assert.deepEqual(ids(manual), ["show"]);
});

test("starting: install is done, the console starts, no terminal output to point at", () => {
  const v = M.onboardingView({ setup: { canStart: true, canInstall: true, busy: "starting", startedAt: 10, progress: { serve: true } }, conn: "offline", now: 4_010 });
  assert.equal(v.title, "Starting CorvinOS");
  assert.deepEqual(states(v), { check: "done", download: "done", install: "done", start: "active", connect: "todo" });
  assert.equal(v.elapsed, "4 s");
  assert.match(v.where, /background/);
  assert.deepEqual(ids(v), []);
});

test("after the console answered: connecting, then ready with a Close button (only when this view saw the run)", () => {
  const connecting = M.onboardingView({ setup: null, conn: "connecting", ran: true });
  assert.equal(connecting.title, "Connecting the chat");
  assert.deepEqual(states(connecting), { check: "done", download: "done", install: "done", start: "done", connect: "active" });
  const ready = M.onboardingView({ setup: null, conn: "connected", ran: true, consoleUi: { state: "ready" } });
  assert.equal(ready.title, "CorvinOS is ready");
  assert.equal(ready.done, true);
  assert.ok(ready.steps.every((s) => s.state === "done"));
  assert.deepEqual(ids(ready), ["dismiss"]);
});

test("a failed install: the step that did not finish is failed, Install resumes, Show the terminal stays, help says what each does", () => {
  const v = M.onboardingView({ setup: { canStart: false, canInstall: true, busy: null, terminal: "CorvinOS install", place: "terminal",
    hint: "The installer stopped with exit code 1. The terminal says why (git, network, proxy, disk); fix that, then press Install again.", progress: { checkout: true } }, conn: "offline" });
  assert.equal(v.failed, true);
  assert.equal(v.title, "CorvinOS could not be installed");
  assert.deepEqual(states(v), { check: "done", download: "done", install: "failed", start: "todo", connect: "todo" });
  assert.deepEqual(ids(v), ["install", "show"]);
  assert.equal(v.actions[0].label, "Install CorvinOS");
  assert.match(v.help, /continues where the installer stopped/);
  assert.match(v.text, /^The installer stopped with exit code 1\./, "the hint replaces the general sentence");
  assert.match(v.text, /exit code 1/);
});

test("installed but the console does not come up (automatic setup off): Set CorvinOS up now starts it again, Repair runs the installer again; no Start and no Retry button", () => {
  const v = M.onboardingView({ setup: { canStart: true, canInstall: true, busy: null, hint: "CorvinOS stopped right away (exit code 1). Is port 8765 in use?", progress: { checkout: true, serve: true } }, conn: "offline" });
  assert.equal(v.title, "CorvinOS did not come up");
  assert.deepEqual(states(v), { check: "done", download: "done", install: "done", start: "failed", connect: "todo" });
  assert.deepEqual(ids(v), ["install", "repair"]);
  assert.equal(v.actions[0].label, "Set CorvinOS up now", "the setup step (installCorvin) starts the installed CorvinOS; there is no Start and no Retry button");
  assert.equal(v.text, "CorvinOS stopped right away (exit code 1). Is port 8765 in use?");
  assert.equal(v.actions[1].label, "Repair (run the installer again)");
  assert.match(v.help, /Repair runs the installer again/);
  const idle = M.onboardingView({ setup: { canStart: true, canInstall: false, busy: null }, conn: "offline" });
  assert.deepEqual(ids(idle), ["install"], "no Repair without git; not failed: the setup step starts it");
  assert.equal(idle.actions[0].label, "Set CorvinOS up now");
  for (const x of [v, idle]) assert.ok(!x.actions.some((a) => /^Start/.test(a.label) || a.id === "start"), "no Start button (ADR-0011)");
});

test("the setup step is taken before its first await, also for the host's own automatic attempt: nothing is confirmed there, the card says it is being set up", () => {
  const auto = M.onboardingView({ setup: { autoInstall: true, canStart: false, canInstall: true, busy: "confirming" }, conn: "offline" });
  assert.equal(auto.title, "Setting up CorvinOS");
  assert.doesNotMatch(auto.text, /dialog|Confirm/);
  assert.deepEqual(auto.actions, []);
  const manual = M.onboardingView({ setup: { canStart: false, canInstall: true, busy: "confirming" }, conn: "offline" });
  assert.equal(manual.title, "Install CorvinOS", "with the automatic setup off the person really confirms in a dialog");
  assert.match(manual.text, /Confirm the installation in the dialog/);
});

// docs/ADR-0011 (amended 0.6.11): with the automatic setup on, the card shows what happens and NO setup button - the host tries again by itself
test("automatic setup on: the card shows states only - no Retry, no Start, no Install, no Repair button", () => {
  const auto = (setup, conn = "offline") => M.onboardingView({ setup: { autoInstall: true, autoPending: true, canInstall: true, place: "terminal", ...setup }, conn, now: 10_000 });
  const fresh = auto({ canStart: false, busy: null, hint: "" });
  assert.equal(fresh.title, "Setting up CorvinOS");
  assert.match(fresh.text, /installed automatically; the chat connects when it is ready/);
  assert.deepEqual(fresh.actions, [], "nothing failed yet: the setup runs by itself, there is no button to press");
  const installed = auto({ canStart: true, busy: null, progress: { serve: true, checkout: true } });
  assert.match(installed.text, /started automatically/);
  assert.deepEqual(installed.actions, [], "starting by itself: nothing to press");
  assert.equal(installed.title, "Starting CorvinOS");
  const idleAuto = auto({ canStart: true, busy: null, autoPending: false, progress: { serve: true, checkout: true } });
  assert.deepEqual(idleAuto.actions, [], "no attempt is about to run (the console stopped later): the host looks again by itself, there is no button");
  const failedAuto = auto({ canStart: true, busy: null, hint: "CorvinOS stopped right away (exit code 1).", hintKind: "run", progress: { serve: true, checkout: true } });
  assert.deepEqual(failedAuto.actions, [], "after a failed attempt the host tries again by itself: no Retry, and no Repair beside it");
  const installing = auto({ busy: "installing", auto: true, startedAt: 1_000, terminal: "CorvinOS install" });
  assert.equal(installing.title, "Setting up CorvinOS");
  assert.equal(installing.busy, "installing");
  assert.deepEqual(installing.actions.map((a) => a.id), ["show"], "while it runs: no setup button at all, only where the output is");
  const starting = auto({ busy: "starting", auto: true, startedAt: 1_000, canStart: true });
  assert.equal(starting.title, "Starting CorvinOS");
  assert.deepEqual(starting.actions, []);
  const failed = auto({ canStart: false, busy: null, hint: "The installer stopped with exit code 1. The terminal says why.", hintKind: "run", terminal: "CorvinOS install" });
  assert.equal(failed.failed, true);
  assert.deepEqual(failed.actions.map((a) => [a.id, a.label]), [["show", "Show the terminal"]]);
  assert.match(failed.help, /The setup tries again by itself/);
  assert.doesNotMatch(failed.help, /Retry|press/i);
  const soon = auto({ canStart: false, busy: null, hint: "The installer stopped with exit code 1.", hintKind: "run", nextAttemptAt: 10_000 + 150_000 });
  assert.match(soon.help, /The next attempt is in about 3 min\./);
  const gaveUp = auto({ canStart: false, busy: null, hint: "The installer stopped with exit code 1.", hintKind: "run", gaveUp: true });
  assert.deepEqual(gaveUp.actions.map((a) => a.label), ["Set CorvinOS up now"], "after its last automatic attempt the one button is the person's yes, never Retry");
  assert.match(gaveUp.help, /stopped/);
  const pre = auto({ canStart: false, busy: null, hint: "This workspace is not trusted, so CorvinOS is not installed or started from it automatically.", hintKind: "precheck" });
  assert.equal(pre.failed, false);
  assert.deepEqual(pre.actions, [], "a precheck (git missing, folder refused) is looked at again by itself: no button");
  assert.doesNotMatch(pre.help, /Retry/);
  const consent = auto({ canStart: false, busy: null, hint: "This workspace is not trusted.", hintKind: "precheck", needsConsent: true });
  assert.deepEqual(consent.actions.map((a) => a.label), ["Set CorvinOS up now"], "only where the host needs the person's yes there is a button, and it is not Retry");
  for (const v of [fresh, installed, installing, starting, failed, pre]) {
    assert.ok(!v.actions.some((a) => /Start CorvinOS|Install CorvinOS|Repair/.test(a.label)), JSON.stringify(v.actions));
    assert.doesNotMatch(`${v.text} ${v.help}`, /Start CorvinOS/);
  }
});

test("formatElapsed", () => {
  assert.equal(M.formatElapsed(0), "0 s");
  assert.equal(M.formatElapsed(59_999), "59 s");
  assert.equal(M.formatElapsed(60_000), "1 min 00 s");
  assert.equal(M.formatElapsed(3_780_000), "1 h 03 min");
  assert.equal(M.formatElapsed(-5), "0 s");
});

const READY = { state: "ready", kind: "ready", status: 200, reason: "", next: "" };
const NOUI = { state: "ui_unavailable", kind: "page_missing", status: 404, reason: "The console answers, but its web interface is not available. /console/ answered \"Not Found\".", next: "Restart the console." };

test("connection dots: Claude Code and the console, each one state and one sentence (tooltip + accessible name)", () => {
  const items = M.connectionItems({ conn: "connected", consoleUrl: "http://127.0.0.1:8765/", claude: { state: "ok", version: "2.1.3" }, consoleUi: READY });
  assert.deepEqual(items.map((i) => [i.id, i.label, i.state, i.detail]), [
    ["claude", "Claude Code", "ok", "2.1.3 · ready"],
    ["console", "Corvin console", "ok", "127.0.0.1:8765 · connected, web interface served"],
  ]);
  assert.equal(items[0].title, "Claude Code: 2.1.3 · ready");
  assert.equal(items[1].title, "Corvin console: 127.0.0.1:8765 · connected, web interface served.");
  const early = M.connectionItems({ conn: "reconnecting", consoleUrl: "https://user:pw@corvin.example:9443/x", claude: null });
  assert.deepEqual(early.map((i) => [i.state, i.detail]), [["unknown", "checking..."], ["warn", "corvin.example:9443 · reconnecting..."]]);
  const signedOut = M.connectionItems({ conn: "connected", claude: { state: "todo", detail: "is installed but not signed in." }, consoleUi: READY });
  assert.equal(signedOut[0].detail, "not signed in");
  assert.equal(M.connectionItems({ claude: { state: "todo", detail: "is not installed." } })[0].detail, "not installed");
  assert.equal(M.connectionItems({ claude: { state: "warn" } })[0].detail, "state unknown");
});

test("console dot: green only when the chat is connected AND the web interface is served", () => {
  const dot = (a) => M.connectionItems({ consoleUrl: "http://127.0.0.1:8765", ...a })[1];
  assert.equal(dot({ conn: "connected", consoleUi: READY }).state, "ok");
  // the chat works (healthz 200) but /console/ is a 404: amber, with the reason in the sentence, never green
  const bad = dot({ conn: "connected", consoleUi: NOUI });
  assert.equal(bad.state, "warn");
  assert.match(bad.title, /answering, web interface not available/);
  assert.match(bad.title, /"Not Found"/);
  assert.equal(dot({ conn: "connected", consoleUi: null }).state, "unknown", "connected but not asked yet: grey, not green");
  assert.equal(dot({ conn: "connected" }).state, "unknown", "a host that does not report the check cannot show green");
  assert.equal(dot({ conn: "connected", consoleUi: { state: "down" } }).state, "unknown");
  assert.equal(dot({ conn: "connecting" }).state, "warn");
  assert.equal(dot({ conn: "reconnecting" }).state, "warn");
  assert.equal(dot({ conn: "offline" }).state, "todo");
  assert.equal(dot({ conn: "gone" }).state, "todo");
  assert.equal(dot({ conn: "offline", consoleUi: NOUI }).state, "warn", "the gateway answers but the console is not loaded: amber, not 'not reachable'");
});

test("onboarding: a console that answers without its web interface is never 'ready'", () => {
  // the chat connected (healthz and the chat API work) but /console/ is a 404
  const v = M.onboardingView({ conn: "connected", setup: null, ran: true, consoleUi: NOUI });
  assert.equal(v.title, "The console answers but its web interface is not available");
  assert.match(v.text, /Not Found/);
  assert.equal(v.help, "Restart the console.");
  assert.equal(v.done, false);
  assert.notEqual(v.title, "CorvinOS is ready");
  assert.deepEqual(v.actions, [], "no Retry: the host asks the console again by itself");
  const st = Object.fromEntries(v.steps.map((x) => [x.id, x.state]));
  assert.notEqual(st.connect, "done");
  assert.equal(st.start, "failed");
  // shown even when no setup ran in this view and the chat is connected
  assert.ok(M.onboardingView({ conn: "connected", setup: null, ran: false, consoleUi: NOUI }));
  // offline with a chat-API error (the console failed to import): the same specific state instead of "cannot connect"
  const off = M.onboardingView({ conn: "offline", setup: { errorKind: "api", hint: "Login failed (HTTP 404)", hintKind: "connection" }, consoleUi: { ...NOUI, kind: "not_mounted", reason: "The CorvinOS gateway answers, but the console is not loaded." } });
  assert.equal(off.title, "The console answers but its web interface is not available");
  assert.match(off.text, /gateway answers/);
  // a setup run in progress keeps its own view
  assert.equal(M.onboardingView({ conn: "offline", setup: { busy: "installing", startedAt: 1 }, consoleUi: NOUI }).title, "Installing CorvinOS");
  // connected and served: ready; connected and not yet asked: "Checking", not ready
  assert.equal(M.onboardingView({ conn: "connected", setup: null, ran: true, consoleUi: READY }).title, "CorvinOS is ready");
  const pending = M.onboardingView({ conn: "connected", setup: null, ran: true, consoleUi: null });
  assert.equal(pending.title, "Checking the console");
  assert.equal(pending.done, false);
  assert.equal(M.onboardingView({ conn: "connected", setup: null, ran: false, consoleUi: null }), null);
  assert.equal(M.onboardingView({ conn: "connected", setup: null, ran: true }).title, "Checking the console", "a host that does not report the check cannot say ready");
});

test("Claude Code version: the webview model and the VS Code host read it the same way", () => {
  for (const [text, want] of [["2.1.3 (Claude Code)\n", "2.1.3"], ["claude v1.0.44", "1.0.44"], ["1.2.3-beta.1 (Claude Code)", "1.2.3-beta.1"], ["no version here", ""], ["", ""]]) {
    assert.equal(M.claudeVersion(text), want, text);
    assert.equal(versionOf(text), want, text);
  }
});

test("attachability: state ok, active or missing attaches; a project still being set up does not, with a reason", () => {
  assert.deepEqual(M.attachability({ id: "a" }), { ok: true, reason: "" });
  assert.deepEqual(M.attachability({ id: "a", state: "ok" }), { ok: true, reason: "" });
  assert.deepEqual(M.attachability({ id: "a", state: "active" }), { ok: true, reason: "" });
  const kb = M.attachability({ id: "corvin", state: "kb_creating" });
  assert.equal(kb.ok, false);
  assert.match(kb.reason, /still being set up \(kb_creating\)/);
  assert.deepEqual(M.attachability({ id: "a", state: "error", reason: "The folder is missing." }), { ok: false, reason: "The folder is missing." });
  assert.equal(M.attachability({ id: "a", state: "archived" }).reason, 'It cannot be attached while its state is "archived".');
  assert.equal(M.attachability({ id: "a", state: "creating", attachable: true }).ok, true, "an explicit attachable wins");
  assert.equal(M.attachability({ id: "a", attachable: false }).ok, false);
  assert.equal(M.attachability(null).ok, false);
});

test("project choices: the chat's project first, the folder's next, then by title; filter; read-only marked; bad ids dropped", () => {
  const projects = [
    { id: "zeta", title: "Zeta" },
    { id: "demo", title: "Demo app", path: "/p/demo" },
    { id: "corvin", title: "Corvin", state: "kb_pending" },
    { id: "alpha", title: "Alpha", assistant_access: "read" },
    { id: "Bad Id", title: "nope" },
    null,
  ];
  const list = M.projectChoices(projects, { attached: "zeta", folder: "demo" });
  assert.deepEqual(list.map((p) => p.id), ["zeta", "demo", "alpha", "corvin"]);
  assert.equal(list[0].current, true);
  assert.equal(list[1].folder, true);
  assert.equal(list[2].readOnly, true);
  assert.equal(list[3].attachable, false);
  assert.match(list[3].reason, /still being set up/);
  assert.deepEqual(M.projectChoices(projects, { filter: "/p/de" }).map((p) => p.id), ["demo"]);
  assert.deepEqual(M.projectChoices(projects, { filter: "ALP" }).map((p) => p.id), ["alpha"]);
  assert.deepEqual(M.projectChoices(undefined), []);
});

test("the console's raw attach refusal: 'being set up' only for a pending project, else its own reason or state, else the console text", () => {
  const raw = "The project could not be changed: only a project in state ok can be attached";
  assert.match(M.humanError(raw, { id: "corvin", title: "Corvin", state: "kb_creating" }), /^"Corvin" cannot be used in a chat yet: it is still being set up/);
  assert.equal(M.humanError(raw), raw, "no facts: the console's own text");
  assert.equal(M.humanError("Not connected to CorvinOS.", { state: "kb_creating" }), "Not connected to CorvinOS.");
});

test("installProgress: the download is complete when the installer and .corvin_repo are there (POSIX and Windows paths)", () => {
  const files = new Set(["/h/CorvinOS/install.sh", "/h/CorvinOS/.corvin_repo", "C:\\U\\CorvinOS\\install.ps1"]);
  const probe = { exists: (p) => files.has(p), isEmptyDir: () => false };
  assert.deepEqual(installProgress({ dir: "/h/CorvinOS", platform: "linux", probe, serve: "/h/.local/bin/corvinos-serve" }), { target: "/h/CorvinOS", checkout: true, serve: true });
  assert.equal(installProgress({ dir: "/h/other", platform: "linux", probe }).checkout, false);
  assert.equal(installProgress({ dir: "C:\\U\\CorvinOS", platform: "win32", probe }).checkout, false, "no .corvin_repo yet");
  files.add("C:\\U\\CorvinOS\\.corvin_repo");
  assert.equal(installProgress({ dir: "C:\\U\\CorvinOS", platform: "win32", probe }).checkout, true);
});

// review round 1, finding 2: an error of a console that answers is not a setup failure
test("a console that answers but refuses the chat (api) or an unusable address: a connection error with no button, no setup step failed", () => {
  const api = M.onboardingView({ setup: { canStart: true, canInstall: true, busy: null, errorKind: "api",
    hint: "Login failed (HTTP 500): no session cookie", progress: { checkout: true, serve: true } }, conn: "offline" });
  assert.equal(api.failed, false, "not a failed setup");
  assert.equal(api.connectionError, true);
  assert.equal(api.title, "The chat cannot connect to CorvinOS");
  assert.deepEqual(states(api), { check: "done", download: "done", install: "done", start: "done", connect: "failed" });
  assert.deepEqual(ids(api), [], "no Retry, neither Start nor Install nor Repair: they would fail on the busy port; the chat looks again by itself");
  assert.match(api.text, /Login failed \(HTTP 500\)/);
  assert.match(api.help, /not an installation problem/);
  const addr = M.onboardingView({ setup: { canStart: false, canInstall: true, errorKind: "address", hint: "The console URL must point at this machine" }, conn: "offline" });
  assert.deepEqual(ids(addr), []);
  assert.equal(states(addr).connect, "failed");
  assert.ok(!addr.steps.some((s) => s.id !== "connect" && s.state === "failed"));
  assert.match(addr.help, /Correct the console address/);
  // "unreachable" (or no kind, an older host) stays the setup question
  const down = M.onboardingView({ setup: { canStart: true, canInstall: true, errorKind: "unreachable", hint: "CorvinOS stopped right away (exit code 1). Is port 8765 in use?", progress: { checkout: true } }, conn: "offline" });
  assert.equal(down.failed, true);
  assert.deepEqual(ids(down), ["install", "repair"]);
  // a run that starts after a connection error is shown as the run
  const run = M.onboardingView({ setup: { canStart: true, canInstall: true, errorKind: "api", busy: "starting", startedAt: 1 }, conn: "offline", now: 2 });
  assert.equal(run.connectionError, false);
  assert.equal(states(run).start, "active");
});

// review round 1, finding 1: the PyCharm host re-reads the setup progress on every poll, not only when the console answered
test("JetBrains waitForConsole refreshes the onboarding progress on every tick, also while the console is still down", () => {
  const src = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java"), "utf8");
  const start = src.indexOf("private void waitForConsole(");
  assert.ok(start > 0);
  const body = src.slice(start, src.indexOf("\n    }\n", start));
  const caught = body.indexOf("probeConsole(http)");
  const refresh = body.indexOf("refreshProgress(");
  assert.ok(caught > 0 && refresh > 0);
  assert.ok(refresh > caught, "refreshProgress runs after the probe (which answers \"down\" instead of throwing), so a down console still updates the steps");
  assert.match(body.slice(refresh), /^refreshProgress\(up\)\)\s*\{\s*postState\(\);/);
  // and both hosts name the error kind the model reads
  assert.match(src, /addProperty\("errorKind", CorvinSetup\.errorKindOf\(/);
  assert.match(readFileSync(join(root, "vscode/src/extension.js"), "utf8"), /errorKind: errorKindOf\(err\?\.code, err\?\.status\)/);
});

// review round 2, finding 2: an "api" answer with nothing of CorvinOS installed may be another program on the port
test("an api error with CorvinOS not installed: the steps stay open, no 'not an installation problem', Install is offered", () => {
  const v = M.onboardingView({ setup: { canStart: false, canInstall: true, busy: null, errorKind: "api", hint: "Login failed (HTTP 404): no session cookie", progress: {} }, conn: "offline" });
  assert.equal(v.connectionError, true);
  assert.deepEqual(states(v), { check: "done", download: "todo", install: "todo", start: "todo", connect: "failed" });
  assert.doesNotMatch(v.help, /not an installation problem/);
  assert.match(v.help, /another program may be using this address/);
  assert.match(v.text, /not a CorvinOS console/);
  assert.deepEqual(ids(v), ["install"], "no Retry; a foreign program on the port: Install is the answer");
  // corvinos-serve found: the answer is read as CorvinOS's
  const known = M.onboardingView({ setup: { canStart: true, canInstall: true, errorKind: "api", hint: "x", progress: { checkout: true, serve: true } }, conn: "offline" });
  assert.equal(states(known).start, "done");
  assert.match(known.help, /not an installation problem/);
});

// review round 2, finding 3: Repair only where the installer would run on the existing download
test("Repair is offered only when the install folder holds the download; corvinos-serve elsewhere gets no Repair and no data promise", () => {
  const elsewhere = M.onboardingView({ setup: { canStart: true, canInstall: true, busy: null, hint: "CorvinOS stopped right away (exit code 1). Is port 8765 in use?",
    progress: { serve: true, checkout: false } }, conn: "offline" });
  assert.deepEqual(ids(elsewhere), ["install"]);
  assert.doesNotMatch(elsewhere.help, /Repair|keeps your data/);
  const here = M.onboardingView({ setup: { canStart: true, canInstall: true, busy: null, hint: "x", progress: { serve: true, checkout: true } }, conn: "offline" });
  assert.deepEqual(ids(here), ["install", "repair"]);
  assert.match(here.help, /keeps your data/);
});

// review round 2, finding 4: TLS and timeouts are not "nothing answers"
test("transport errors: timeouts and TLS are told apart from 'nothing answers', and map to a connection error kind", async () => {
  const { transportCode } = await import("../shared/client/corvin-client.mjs");
  const { errorKindOf } = await import("../shared/client/setup.mjs");
  const fetchFailed = (code) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
  const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  for (const [e, want] of [[fetchFailed("ECONNREFUSED"), "unreachable"], [fetchFailed("ENOTFOUND"), "unreachable"], [fetchFailed("ERR_SSL_WRONG_VERSION_NUMBER"), "tls"],
    [fetchFailed("EPROTO"), "tls"], [fetchFailed("ERR_TLS_CERT_ALTNAME_INVALID"), "tls"], [fetchFailed("DEPTH_ZERO_SELF_SIGNED_CERT"), "tls"],
    [fetchFailed("UND_ERR_CONNECT_TIMEOUT"), "unreachable"], [fetchFailed("ETIMEDOUT"), "unreachable"], [fetchFailed("UND_ERR_HEADERS_TIMEOUT"), "timeout"], [timeout, "timeout"],
    [Object.assign(new Error("x"), { name: "AbortError" }), "timeout"], [null, "unreachable"]]) {
    assert.equal(transportCode(e), want, JSON.stringify(e?.cause?.code ?? e?.name ?? e));
  }
  assert.deepEqual(["unreachable", undefined, "tls", "bad_url", "not_loopback", "timeout", "login_failed", "login_refused"].map((c) => errorKindOf(c)),
    ["unreachable", "unreachable", "address", "address", "address", "api", "api", "api"]);
});

test("the client turns a TLS failure and a timeout into their own codes (a real local server)", async () => {
  const { CorvinClient } = await import("../shared/client/corvin-client.mjs");
  const net = await import("node:net");
  // https to a plain-TCP listener that answers with plain text: the TLS handshake fails
  const srv = net.createServer((c) => { c.on("error", () => {}); c.end("HTTP/1.1 200 OK\r\n\r\nplain"); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const c = new CorvinClient({ baseUrl: `https://127.0.0.1:${srv.address().port}` });
    await assert.rejects(c.login(), (e) => e.code === "tls" && /expected protocol/.test(e.message));
  } finally { srv.close(); }
  // a listener that never answers: the client's fetch times out
  const mute = net.createServer((c) => { c.on("error", () => {}); });
  await new Promise((r) => mute.listen(0, "127.0.0.1", r));
  try {
    const c = new CorvinClient({ baseUrl: `http://127.0.0.1:${mute.address().port}`, fetchImpl: (u, o) => fetch(u, { ...o, signal: AbortSignal.timeout(300) }) });
    await assert.rejects(c.login(), (e) => e.code === "timeout" && /did not answer in time/.test(e.message));
  } finally { mute.close(); }
});

// review round 3, finding 1 (host side): PyCharm always sends `setup`, null unless offline, like VS Code
test("JetBrains postState always carries setup (null unless offline)", () => {
  const src = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java"), "utf8");
  const start = src.indexOf("private void postState()");
  const body = src.slice(start, src.indexOf("\n    }\n", start));
  assert.match(body, /\} else \{[\s\S]*o\.add\("setup", JsonNull\.INSTANCE\);/);
});

// review round 3, finding 2 (host side): PyCharm refuses Install/Start for an unusable address and never waits forever on one
test("JetBrains Install and Start check the console address first; waitForConsole ends a run on an unusable address", () => {
  const src = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java"), "utf8");
  const method = (name) => { const i = src.indexOf(`private void ${name}(`); return src.slice(i, src.indexOf("\n    }\n", i)); };
  // installCorvin(boolean repair, boolean auto) is the one that runs (the one-argument form only passes auto = false on)
  for (const m of ["installCorvin(boolean repair, boolean auto", "startCorvin("]) {
    const i = src.indexOf(`private void ${m}`);
    assert.ok(i > 0, m);
    assert.match(src.slice(i, src.indexOf("\n    }\n", i)), /if \(setupBusy != null \|\| !consoleAddressUsable\(\)\) \{/, m);
  }
  assert.match(method("waitForConsole"), /catch \(CorvinClient\.CorvinException e\) \{\s*\/\/[^\n]*\n\s*setupBusy = null;\s*setupField\("errorKind", "address"\);/);
});

// review round 4, finding 1: a download without corvinos-serve (a failed install) does not prove a CorvinOS console
test("download done but corvinos-serve missing, an api answer on the port: Install is offered and the steps are not done", () => {
  const v = M.onboardingView({ setup: { canStart: false, canInstall: true, busy: null, errorKind: "api", hint: "Login failed (HTTP 404): no session cookie",
    progress: { checkout: true, serve: false } }, conn: "offline" });
  assert.deepEqual(ids(v), ["install"], "no Retry; a foreign program on the port: Install is the answer");
  assert.equal(states(v).install, "todo");
  assert.equal(states(v).start, "todo");
  assert.doesNotMatch(v.help, /not an installation problem/);
});

// review round 4, finding 2: on Windows the failed hint already names the log; it is not said twice
test("a failed Windows install names the log once (the real installEnded hint), a running one names it in 'where'", async () => {
  const { installEnded } = await import("../shared/client/setup.mjs");
  const end = installEnded({ code: 1, platform: "win32", place: "terminal" });
  assert.equal(end.kind, "failed");
  const v = M.onboardingView({ setup: { canStart: false, canInstall: true, busy: null, terminal: "CorvinOS install", platform: "win32", hint: end.hint, progress: { checkout: true } }, conn: "offline" });
  const all = [v.text, v.where, v.help, v.expect].join("\n");
  assert.equal(all.split("corvinos-setup-<time>.log").length - 1, 1, all);
  const running = M.onboardingView({ setup: { canStart: false, canInstall: true, busy: "installing", terminal: "CorvinOS install", platform: "win32", startedAt: 1, progress: {} }, conn: "offline", now: 2 });
  assert.match(running.where, /corvinos-setup-<time>\.log/);
});

// review round 5, finding 2 (PyCharm host): a failure to create or open the chat after the login ends offline, never at "connecting"
test("JetBrains init: an error creating or opening the chat goes offline (goOffline) instead of only posting an error", () => {
  const src = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java"), "utf8");
  const i = src.indexOf("private void init()");
  const body = src.slice(i, src.indexOf("\n    }\n", i));
  assert.match(body, /openChat\(pick\);\s*\}(?: catch \(RuntimeException e\) \{[\s\S]*?\})? catch \(CorvinClient\.CorvinException e\) \{[\s\S]*?goOffline\(/);
});

// review round 6, finding 1 (PyCharm host): an unchecked RuntimeException while connecting or opening goes offline too
test("JetBrains init catches RuntimeException in both phases and goes offline with bad_answer", () => {
  const src = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java"), "utf8");
  const i = src.indexOf("private void init()");
  const body = src.slice(i, src.indexOf("\n    }\n", i));
  const caught = body.match(/catch \(RuntimeException e\) \{[\s\S]*?goOffline\(new CorvinClient\.CorvinException\("The console returned an unreadable answer", 0, "bad_answer"\)\);/g) || [];
  assert.equal(caught.length, 2, "listSessions/login and createChat/openChat");
});

// review round 6, finding 2: an invalid project never becomes ready by itself - no "choose it again in a moment"
test("a refused attach of an invalid, missing or stale project shows its own reason or state, never 'still being set up'", () => {
  const raw = "The chat could not be connected to the project: only a project in state ok can be attached";
  const invalid = M.humanError(raw, { id: "demo", title: "Demo app", state: "invalid", reason: "The project folder /p/demo no longer exists." });
  assert.equal(invalid, '"Demo app" cannot be used in a chat: The project folder /p/demo no longer exists.');
  for (const state of ["invalid", "missing", "stale_import"]) {
    const t = M.humanError(raw, { id: "x", state });
    assert.doesNotMatch(t, /still being set up|in a moment/, state);
    assert.match(t, new RegExp(`state is "${state}"`));
  }
});

// review round 6, finding 2 (PyCharm host): the refused attach carries the project's facts too
test("JetBrains chooseProject and ensureAttached post the project's facts with a refused attach", () => {
  const src = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java"), "utf8");
  assert.match(src, /postWithProject\("error", "The project could not be changed: " \+ e\.getMessage\(\), proj\);/);
  assert.match(src, /postWithProject\("info", "The chat could not be connected to the project: " \+ e\.getMessage\(\), p\);/);
  assert.match(src, /f\.addProperty\("state", capped\(p, "state", 40\)\);/);
  assert.match(src, /f\.addProperty\("stale", /, "the stale flag goes along (review round 7)");
});

// review round 7: the project's own reason comes first, also for a "pending" state (a stale import never finishes)
test("refused attach: the reason first - a stale import, Corvin's built-in project, an import in progress, a bare pending", () => {
  const raw = "The chat could not be connected to the project: only a project in state ok can be attached";
  const STALE = "The import did not finish and is not running any more. Repair in Settings removes the unfinished import.";
  const stale = M.humanError(raw, { id: "shop", title: "shop", state: "pending", stale: true, reason: STALE });
  assert.equal(stale, `"shop" cannot be used in a chat: ${STALE}`);
  assert.doesNotMatch(stale, /still being set up|in a moment|yet/);
  // the same facts without the stale flag (an older host): still the console's reason, never "choose it again in a moment"
  assert.match(M.humanError(raw, { id: "shop", title: "shop", state: "pending", reason: STALE }), /The import did not finish/);
  assert.equal(M.attachability({ id: "shop", state: "pending", stale: true, reason: STALE }).reason, STALE, "the picker says the same");
  // Corvin's built-in project before its knowledge base exists (core: state pending + this reason)
  const builtin = M.humanError(raw, { id: "corvin", title: "Corvin", state: "pending",
    reason: "Corvin's knowledge base has not been created yet; it appears after the Knowledge Graph plugin is enabled" });
  assert.equal(builtin, '"Corvin" cannot be used in a chat yet: Corvin\'s knowledge base has not been created yet; it appears after the Knowledge Graph plugin is enabled.');
  // an import that runs: its short reason, with "yet"
  assert.equal(M.humanError(raw, { id: "shop", title: "shop", state: "pending", reason: "Being imported" }), '"shop" cannot be used in a chat yet: Being imported.');
  // a reason that only repeats the state says nothing: the state's sentence instead
  assert.match(M.humanError(raw, { id: "shop", title: "shop", state: "pending", reason: "pending" }), /still being set up/);
  assert.match(M.attachability({ id: "shop", state: "pending", reason: "pending" }).reason, /still being set up/);
  // a state the core change may use for the built-in project: kb_creating (pending) vs kb_missing without a reason
  assert.match(M.humanError(raw, { id: "corvin", title: "Corvin", state: "kb_creating" }), /still being set up/);
});

// review round 8: a hint from a check before anything ran is not a failed install
test("precheck hints (git missing, install folder refused) keep the welcome, fail no step and say what to do; a run failure still fails", () => {
  const git = M.onboardingView({ setup: { canStart: false, canInstall: false, busy: null, hintKind: "precheck",
    hint: "Installing needs git. Install git; CorvinOS notices it within half a minute and goes on by itself.", progress: {} }, conn: "offline" });
  assert.equal(git.title, "Welcome to CorvinOS");
  assert.equal(git.failed, false);
  assert.ok(!git.steps.some((x) => x.state === "failed"), "no step failed");
  assert.equal(git.steps[0].detail, "git was not found");
  assert.match(git.text, /Installing needs git/);
  assert.equal(git.help, "Install git. The setup notices it within half a minute and goes on by itself.");
  assert.doesNotMatch(git.help, /continues where the installer stopped/);
  assert.equal(git.actions.find((a) => a.id === "install").disabled, true);

  const folder = M.onboardingView({ setup: { canStart: false, canInstall: true, busy: null, hintKind: "precheck",
    hint: "/home/u/CorvinOS exists and is not a CorvinOS checkout. Choose another directory in the install directory setting. (setting: corvinos.install.directory)",
    progress: {} }, conn: "offline" });
  assert.equal(folder.title, "Welcome to CorvinOS");
  assert.ok(!folder.steps.some((x) => x.state === "failed"), "Download is not marked failed");
  assert.equal(folder.help, "Choose another install folder in the settings, then press Install CorvinOS.");
  assert.doesNotMatch(folder.help + folder.text, /press Install again|continues where/);
  assert.deepEqual(folder.actions.map((a) => a.id), ["install"], "no Retry");

  const run = M.onboardingView({ setup: { canStart: false, canInstall: true, busy: null, hintKind: "run",
    hint: "The installer stopped with exit code 1. The terminal says why (git, network, proxy, disk); fix that, then press Install again.", progress: { checkout: true } }, conn: "offline" });
  assert.equal(run.title, "CorvinOS could not be installed");
  assert.equal(states(run).install, "failed");
  assert.match(run.help, /continues where the installer stopped/);
});

// review round 8: both hosts say what each hint is about
test("both hosts tag every hint with hintKind (precheck / run / connection)", () => {
  const vs = readFileSync(join(root, "vscode/src/extension.js"), "utf8");
  const jb = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java"), "utf8");
  // VS Code: every assignment of setup.hint carries a hintKind
  const vsHints = vs.split("\n").filter((l) => /this\.setup = \{ \.\.\.this\.setup.*\bhint\b/.test(l));
  assert.ok(vsHints.length >= 9, `found ${vsHints.length}`);
  for (const l of vsHints) assert.match(l, /hintKind: "(precheck|run)"/, l.trim());
  assert.match(vs, /hint: "Installing needs git\. Install git; CorvinOS notices it within half a minute and goes on by itself\.", hintKind: "precheck"/);
  assert.match(vs, /corvinos\.install\.directory\)`, hintKind: "precheck"/);
  assert.match(vs, /hint: end\.hint, hintKind: "run"/);
  assert.match(vs, /hintKind: auto \? auto\.kind : unreachable \? "precheck" : "connection"/);
  // the automatic setup's sentences carry their kind too (setup.mjs autoSetupHint: precheck or run)
  assert.match(vs, /this\.setup = \{ \.\.\.\(this\.setup \|\| \{\}\), hint: h\.hint, hintKind: h\.kind, needsConsent \};/);
  // JetBrains: every setupHint call names its kind, goOffline sets it
  const calls = jb.split("\n").filter((l) => /setupHint\(/.test(l) && !/private void setupHint/.test(l) && !/^\s*setupHint\(hint\);$/.test(l));
  assert.ok(calls.length >= 9, `found ${calls.length}`);
  for (const l of calls) assert.match(l, /, ("(precheck|run)"|h\.kind\(\))\);$/, l.trim());
  assert.match(jb, /setupHint\("Installing needs git\. Install git; CorvinOS notices it within half a minute and goes on by itself\.", "precheck"\);/);
  assert.match(jb, /setupHint\(end\.hint\(\), "run"\);/);
  assert.match(jb, /s\.addProperty\("hintKind", auto != null \? auto\.kind\(\) : unreachable \? "precheck" : "connection"\);/);
});

// review round 9: Node's happy-eyeballs AggregateError carries the FIRST attempt's code (ETIMEDOUT for ::1 on Windows) - a refused
// attempt among its errors means nothing runs here, never "timeout"
test("an AggregateError ETIMEDOUT with a refused attempt is unreachable (synthetic and a real net connect)", async () => {
  const { transportCode } = await import("../shared/client/corvin-client.mjs");
  const attempt = (code) => Object.assign(new Error(code), { code });
  const aggr = Object.assign(new AggregateError([attempt("ETIMEDOUT"), attempt("ECONNREFUSED")], ""), { code: "ETIMEDOUT" });
  assert.equal(transportCode(Object.assign(new TypeError("fetch failed"), { cause: aggr })), "unreachable");
  // the real thing: two addresses for one name, the first silent (a black hole), the second refused at once
  const net = await import("node:net");
  const closed = net.createServer();
  await new Promise((r) => closed.listen(0, "127.0.0.1", r));
  const port = closed.address().port;
  await new Promise((r) => closed.close(r));
  const lookup = (_h, _o, cb) => cb(null, [{ address: "10.255.255.1", family: 4 }, { address: "127.0.0.1", family: 4 }]);
  const err = await new Promise((resolve) => {
    const s = net.connect({ host: "localhost", port, lookup, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 100 });
    s.on("error", resolve);
    s.on("connect", () => { s.destroy(); resolve(null); });
  });
  assert.ok(err, "the connect failed");
  const codes = [err.code, ...(err.errors || []).map((x) => x.code)];
  assert.ok(codes.includes("ECONNREFUSED"), JSON.stringify(codes));
  assert.equal(transportCode(Object.assign(new TypeError("fetch failed"), { cause: err })), "unreachable", JSON.stringify(codes));
});

// review round 9 (PyCharm): a failed login while reconnecting reports "offline" with its reason, and the host goes offline with it
test("JetBrains ChatConnection goes offline on any failed reconnect login and ChatPanel shows its reason", () => {
  const cc = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatConnection.java"), "utf8");
  const i = cc.indexOf("client.login();", cc.indexOf('onState.accept("reconnecting");'));
  const body = cc.slice(i, cc.indexOf("synchronized (this)", i));
  assert.match(body, /catch \(CorvinClient\.CorvinException e\) \{[\s\S]*?lastLoginError = e;\s*onState\.accept\("offline"\);/);
  assert.match(body, /catch \(RuntimeException e\) \{[\s\S]*?onState\.accept\("offline"\);/);
  assert.doesNotMatch(body, /"unreachable"\.equals/, "not only for unreachable");
  const panel = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java"), "utf8");
  assert.match(panel, /goOffline\(me\.lastLoginError\(\)\);/);
  const client = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/CorvinClient.java"), "utf8");
  assert.match(client, /x instanceof java\.net\.ConnectException \|\| x instanceof java\.net\.http\.HttpConnectTimeoutException/);
});
