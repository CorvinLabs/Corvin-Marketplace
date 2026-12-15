// The onboarding view, the connection row and the project picker as pure logic (shared/webview/onboard-model.js, no DOM), plus the
// host facts they read: installProgress (setup.mjs) and the Claude Code version (claude.js). Runs with plain node --test, no browser.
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
  assert.deepEqual(ids(v), ["install", "retry"]);
  assert.equal(v.actions[0].disabled, false);
  assert.equal(v.failed, false);
  const nogit = M.onboardingView({ setup: { canStart: false, canInstall: false, hint: "Installing needs git. Install git first, then retry." }, conn: "offline" });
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
  const ready = M.onboardingView({ setup: null, conn: "connected", ran: true });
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
  assert.deepEqual(ids(v), ["install", "retry", "show"]);
  assert.equal(v.actions[0].label, "Install CorvinOS");
  assert.match(v.help, /continues where the installer stopped/);
  assert.match(v.text, /^The installer stopped with exit code 1\./, "the hint replaces the general sentence");
  assert.match(v.text, /exit code 1/);
});

test("installed but the console does not come up: Start tries again, Repair runs the installer again", () => {
  const v = M.onboardingView({ setup: { canStart: true, canInstall: true, busy: null, hint: "CorvinOS stopped right away (exit code 1). Is port 8765 in use?" }, conn: "offline" });
  assert.equal(v.title, "CorvinOS did not come up");
  assert.deepEqual(states(v), { check: "done", download: "done", install: "done", start: "failed", connect: "todo" });
  assert.deepEqual(ids(v), ["start", "repair", "retry"]);
  assert.equal(v.actions[0].label, "Start CorvinOS");
  assert.equal(v.text, "CorvinOS stopped right away (exit code 1). Is port 8765 in use?");
  assert.equal(v.actions[1].label, "Repair (run the installer again)");
  assert.match(v.help, /Repair runs the installer again/);
  const idle = M.onboardingView({ setup: { canStart: true, canInstall: false, busy: null }, conn: "offline" });
  assert.deepEqual(ids(idle), ["start", "retry"], "no Repair without git; not failed: Start CorvinOS");
  assert.equal(idle.actions[0].label, "Start CorvinOS");
});

test("formatElapsed", () => {
  assert.equal(M.formatElapsed(0), "0 s");
  assert.equal(M.formatElapsed(59_999), "59 s");
  assert.equal(M.formatElapsed(60_000), "1 min 00 s");
  assert.equal(M.formatElapsed(3_780_000), "1 h 03 min");
  assert.equal(M.formatElapsed(-5), "0 s");
});

test("connection row: Claude Code with version and the console with its address", () => {
  const items = M.connectionItems({ conn: "connected", consoleUrl: "http://127.0.0.1:8765/", claude: { state: "ok", version: "2.1.3" } });
  assert.deepEqual(items.map((i) => [i.id, i.label, i.state, i.detail]), [
    ["claude", "Claude Code", "ok", "2.1.3 · ready"],
    ["console", "Corvin console", "ok", "127.0.0.1:8765 · connected"],
  ]);
  const early = M.connectionItems({ conn: "reconnecting", consoleUrl: "https://user:pw@corvin.example:9443/x", claude: null });
  assert.deepEqual(early.map((i) => [i.state, i.detail]), [["unknown", "checking..."], ["warn", "corvin.example:9443 · reconnecting..."]]);
  const signedOut = M.connectionItems({ conn: "connected", claude: { state: "todo", detail: "is installed but not signed in." } });
  assert.equal(signedOut[0].detail, "not signed in");
  assert.equal(M.connectionItems({ claude: { state: "todo", detail: "is not installed." } })[0].detail, "not installed");
  assert.equal(M.connectionItems({ claude: { state: "warn" } })[0].detail, "state unknown");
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

test("the console's raw attach refusal becomes a sentence; other messages stay", () => {
  const h = M.humanError("The project could not be changed: only a project in state ok can be attached");
  assert.match(h, /^This project cannot be used in a chat yet: it is still being set up/);
  assert.equal(M.humanError("Not connected to CorvinOS."), "Not connected to CorvinOS.");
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
