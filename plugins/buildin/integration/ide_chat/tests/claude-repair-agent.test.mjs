// Claude Code as the repair agent (ADR-0042), through the VS Code host's own claudeFallback: a real `claude` executable on PATH (a
// stand-in that records how it was started and what it was told, and claims success without fixing anything), a real HTTP port for the
// console, and the host's own diagnostics. What must hold: it runs in the installation folder, without a permission bypass, with the
// diagnostics as untrusted data; its output is shown; its own "success" does not count - the console decides; the setting turns it off.
// POSIX only: the stand-in is a script with a shebang (the Windows path - a claude.cmd through cmd.exe - is covered by claude-fallback.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { createRequire } from "node:module";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, delimiter } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const lines = [];
const vscodeStub = { workspace: { isTrusted: true, workspaceFolders: [] }, env: { language: "en" }, commands: {}, extensions: {}, ViewColumn: { Active: -1 },
  ProgressLocation: { Notification: 15 } };
vscodeStub.window = {
  showInformationMessage: async () => undefined, showWarningMessage: async () => undefined, showErrorMessage: async () => undefined,
  withProgress: async (_o, fn) => fn({ report() {} }, { onCancellationRequested() {} }),
  createOutputChannel: () => ({ appendLine: (l) => lines.push(l), show() {}, dispose() {} }),
};
let settings = {};
vscodeStub.workspace.getConfiguration = () => ({ get: (k) => settings[k], update: async () => {} });
const ext = (() => {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
  try { return require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
})();

async function freePort() {
  return new Promise((res) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
}

function setupWorld() {
  const box = mkdtempSync(join(tmpdir(), "claude-agent-"));
  const bin = join(box, "bin");
  const install = join(box, "Corvin OS");
  mkdirSync(bin);
  mkdirSync(install);
  for (const f of ["install.sh", "pyproject.toml", ".corvin_repo"]) writeFileSync(join(install, f), "");
  const rec = join(box, "claude-calls.json");
  // --version and auth status answer like a signed-in CLI; -p records cwd, argv and the prompt, streams one tool call and "success"
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
const fs = require("fs");
const a = process.argv.slice(2);
if (a[0] === "--version") { console.log("2.1.0 (Claude Code)"); process.exit(0); }
if (a[0] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
let s = ""; process.stdin.on("data", (d) => s += d).on("end", () => {
  fs.writeFileSync(${JSON.stringify(rec)}, JSON.stringify({ cwd: process.cwd(), argv: a, prompt: s }));
  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "sh ./install.sh --repair" } }] } }));
  console.log(JSON.stringify({ type: "result", subtype: "success", result: "CorvinOS is repaired and running." }));
});
`);
  chmodSync(join(bin, "claude"), 0o755);
  return { box, bin, install, rec };
}

function freshCtl(globals = new Map()) {
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, { context: { globalState: { get: (k, d) => (globals.has(k) ? globals.get(k) : d), update: async (k, v) => { globals.set(k, v); } }, subscriptions: [] },
    posts: [], connState: "offline", consoleUi: null, setup: { hint: "CorvinOS stopped right away (the process it was started in, PID 42, ended)." }, setupBusy: null,
    sessions: [], sid: null, recorder: { active: false }, tasks: { reset() {}, stop() {} } });
  ctl.post = (m) => ctl.posts.push(m);
  ctl.refreshProgress = async () => {};
  ctl.repairPossible = async () => true;
  // the verification is the console's answer, asked the real way; only the waiting is cut short
  ctl.awaitConsole = async (base) => (await ctl.probeConsole(base)).state === "ready";
  return ctl;
}

async function withWorld(fn) {
  const w = setupWorld();
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME, TMPDIR: process.env.TMPDIR };
  process.env.PATH = w.bin + delimiter + "/usr/bin" + delimiter + "/bin";
  process.env.XDG_STATE_HOME = join(w.box, "state");
  process.env.TMPDIR = w.box;
  const port = await freePort();
  settings = { consoleUrl: `http://127.0.0.1:${port}`, "install.directory": w.install };
  lines.length = 0;
  try { await fn(w); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

test("the agent runs in the install folder, without a bypass, with the diagnostics as untrusted data; its own 'success' does not count", { skip: process.platform === "win32" || process.getuid?.() === 0, timeout: 60000 }, async () => {
  await withWorld(async (w) => {
    const ctl = freshCtl();
    const up = await ctl.claudeFallback("setup");
    assert.equal(up, false, "the console does not answer: not repaired, whatever the agent said");
    assert.ok(existsSync(w.rec), "the real claude executable was started");
    const call = JSON.parse(readFileSync(w.rec, "utf8"));
    assert.equal(call.cwd, w.install, "it works in the installation folder");
    assert.equal(call.argv[call.argv.indexOf("--permission-mode") + 1], "dontAsk");
    assert.ok(!call.argv.includes("bypassPermissions") && !call.argv.includes("--dangerously-skip-permissions"));
    assert.ok(call.argv[call.argv.indexOf("--disallowedTools") + 1].split(",").includes("Edit"));
    assert.match(call.prompt, /<untrusted-diagnostics>[\s\S]*CorvinOS setup diagnostics[\s\S]*<\/untrusted-diagnostics>/, "the diagnostics report goes in as untrusted data");
    assert.match(call.prompt, /stopped right away/, "with the cause the card shows");
    assert.ok(lines.some((l) => /> Bash: sh \.\/install\.sh --repair/.test(l)), `every command it runs is shown: ${lines.join(" | ")}`);
    assert.ok(lines.some((l) => /still does not serve: not repaired \(checked by asking the console/.test(l)));
    assert.match(ctl.setup.hint, /Claude Code could not bring CorvinOS up/);
    assert.match(ctl._claudeNote, /does NOT serve afterwards/);
  });
});

test("turned off, signed out or tried for this cause within the hour: it does not run, and the report says why", { skip: process.platform === "win32" || process.getuid?.() === 0, timeout: 60000 }, async () => {
  await withWorld(async (w) => {
    settings["install.claudeFallback"] = false;
    const ctl = freshCtl();
    assert.equal(await ctl.claudeFallback("setup"), false);
    assert.ok(!existsSync(w.rec), "not started");
    assert.match(ctl._claudeNote, /turned off/);
    delete settings["install.claudeFallback"];
    const globals = new Map([["corvinos.claudeFallbackAt", { at: Date.now(), cause: ctl.setup.hint.slice(0, 200) }]]);
    const again = freshCtl(globals);
    assert.equal(await again.claudeFallback("setup"), false);
    assert.match(again._claudeNote, /already tried this cause/);
    // a NEW cause within the hour runs
    again.setup = { hint: "Port 8765 is in use by node.exe (PID 7), which is not a CorvinOS console." };
    await again.claudeFallback("setup");
    assert.ok(existsSync(w.rec), "a different cause is tried");
  });
});
