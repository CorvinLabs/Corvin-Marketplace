// Starts the installed VS Code with this extension in development mode and runs
// test/suite.js in it (CORVIN_E2E_SUITE=nav: test/nav-suite.js). Usage: node test/run.js  (VSCODE_BIN overrides the binary)
"use strict";
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

// On Windows `code` is code.cmd, and Node starts a .cmd only through a shell (EINVAL since Node 18.20): each argument is quoted for
// cmd.exe then. The Electron binary (VSCODE_BIN=...\Code.exe) and every other platform are started directly.
function run(cmd, argv, opts) {
  if (process.platform !== "win32" || /\.exe$/i.test(cmd)) return spawnSync(cmd, argv, opts);
  const q = (a) => (/[\s"&|<>^()]/.test(a) ? `"${String(a).replace(/"/g, '""')}"` : a);
  return spawnSync([cmd, ...argv].map(q).join(" "), [], { ...opts, shell: true });
}

// The chat suite (suite.js) creates a chat in the console the extension talks to - without CORVIN_URL that is the extension's default,
// the operator's own console on 8765. It runs only against a console CORVIN_URL names, never 8765 without CORVIN_E2E_ALLOW_LIVE_CONSOLE=1
// (tests/live-console.cjs; review 2026-12-16 round 8). The navigation suite creates no chat; nav-e2e.sh starts its own console.
if (process.env.CORVIN_E2E_SUITE !== "nav" && process.env.CORVIN_E2E_SUITE !== "links") {
  const target = require(path.join(__dirname, "..", "..", "tests", "live-console.cjs")).liveConsoleTarget();
  if (!target.base) { console.error(`[run] ${target.refused || target.skip}`); process.exit(target.refused ? 2 : 0); }
}

const bin = process.env.VSCODE_BIN || "code";
// CORVIN_E2E_PROFILE_DIR: a profile that outlives the run (a second start of VS Code finds what the first one saved - the layout suite);
// the caller removes it. Without it every run gets a fresh throw-away profile.
const keep = process.env.CORVIN_E2E_PROFILE_DIR ? path.resolve(process.env.CORVIN_E2E_PROFILE_DIR) : null;
if (keep) fs.mkdirSync(keep, { recursive: true });
const tmp = keep || fs.mkdtempSync(path.join(os.tmpdir(), "corvinos-vscode-e2e-"));
// CORVIN_URL points the extension at another console (its machine-scoped setting is written into the throw-away profile);
// CORVIN_E2E_FOLDER opens a folder as the workspace, which the project flow of the suite works on.
// The links suite needs no console: whatever CORVIN_URL says (it may name the operator's live console), the extension is pointed at a port where
// nothing listens, so activating it can never touch a real console.
const consoleUrl = process.env.CORVIN_E2E_SUITE === "links" ? "http://127.0.0.1:8796" : process.env.CORVIN_URL;
if (consoleUrl) {
  fs.mkdirSync(path.join(tmp, "user", "User"), { recursive: true });
  // NAV_TRUST_CASE=1 (navigation suite): a window in Restricted Mode - workspace trust stays on, no startup prompt
  const trustCase = process.env.NAV_TRUST_CASE === "1" ? { "security.workspace.trust.enabled": true, "security.workspace.trust.startupPrompt": "never" } : {};
  // CORVIN_E2E_SETTINGS: extra settings as JSON (the screenshot suites ask for VS Code's own dialogs, which a CDP screenshot can see and click)
  let extra = {};
  try { extra = process.env.CORVIN_E2E_SETTINGS ? JSON.parse(process.env.CORVIN_E2E_SETTINGS) : {}; } catch { console.error("[run] CORVIN_E2E_SETTINGS is not JSON"); }
  // a kept profile keeps what the first start changed in its settings (the run's own keys are written over it)
  const file = path.join(tmp, "user", "User", "settings.json");
  let prior = {};
  if (keep && fs.existsSync(file)) { try { prior = JSON.parse(fs.readFileSync(file, "utf8")); } catch { prior = {}; } }
  fs.writeFileSync(file, JSON.stringify({ ...prior, "corvinos.consoleUrl": consoleUrl, ...trustCase, ...extra }));
}
// VSIX=<path to the packaged .vsix>: install THAT package into the throw-away extensions folder and test it, instead of the source
// folder. What a person gets from the store is the package, so a file missing from it (a view that never resolves) shows only here.
const vsix = process.env.VSIX ? path.resolve(process.env.VSIX) : null;
// Installing needs the command-line wrapper (VSCODE_CLI, default `code`); the Electron binary itself would start the whole window instead.
const cli = process.env.VSCODE_CLI || "code";
const headless = !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && process.platform === "linux" ? ["--ozone-platform=headless"] : [];
if (vsix) {
  const inst = run(cli, ["--user-data-dir", path.join(tmp, "user"), "--extensions-dir", path.join(tmp, "ext"), "--install-extension", vsix, "--force"],
    { stdio: "inherit", env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });
  if (inst.status !== 0) { console.error("[run] the .vsix could not be installed"); process.exit(inst.status ?? 1); }
  const listed = run(cli, ["--user-data-dir", path.join(tmp, "user"), "--extensions-dir", path.join(tmp, "ext"), "--list-extensions", "--show-versions"], { encoding: "utf8", env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });
  console.log(`[run] installed from the package: ${(listed.stdout || "").split("\n").filter((l) => /corvin/i.test(l)).join(", ") || "NOTHING"}`);
}
const standIn = path.join(tmp, "stand-in");
if (vsix) {
  fs.mkdirSync(standIn, { recursive: true });
  fs.writeFileSync(path.join(standIn, "package.json"), JSON.stringify({ name: "harness", publisher: "corvinos-test", version: "0.0.0", engines: { vscode: "*" } }));
}
const args = [
  ...(process.env.CORVIN_E2E_FOLDER ? [process.env.CORVIN_E2E_FOLDER] : []),
  // VS Code runs a test suite only together with a development path. In package mode that path is an empty stand-in extension; the
  // extension under test is the INSTALLED package from the extensions folder.
  "--extensionDevelopmentPath", vsix ? standIn : path.join(__dirname, ".."),
  // CORVIN_E2E_SUITE=nav: the navigation suite (nav-suite.js, started by nav-e2e.sh against a sandbox console; it creates no chat)
  // CORVIN_E2E_SUITE=links: links-suite.js (a click on a linked document opens the file; needs no console, see links-e2e.sh)
  // CORVIN_E2E_SUITE=sketch: sketch-suite.js (a sketch's PNG and corvin.drawing file reach the console's attachments; needs CORVIN_URL)
  "--extensionTestsPath", path.join(__dirname, process.env.CORVIN_E2E_SUITE === "voice" ? "voice-suite.js" : process.env.CORVIN_E2E_SUITE === "running" ? "running-suite.js" : process.env.CORVIN_E2E_SUITE === "voice-popup" ? "voice-popup-suite.js" : process.env.CORVIN_E2E_SUITE === "nav" ? "nav-suite.js" : process.env.CORVIN_E2E_SUITE === "links" ? "links-suite.js" : process.env.CORVIN_E2E_SUITE === "sketch" ? "sketch-suite.js" : process.env.CORVIN_E2E_SUITE === "surface" ? "surface-suite.js" : process.env.CORVIN_E2E_SUITE === "surface-multi" ? "surface-multi-suite.js" : process.env.CORVIN_E2E_SUITE === "side-chat" ? "side-chat-suite.js" : process.env.CORVIN_E2E_SUITE === "windows" ? "windows-suite.js" : process.env.CORVIN_E2E_SUITE === "own-window" ? "own-window-suite.js" : process.env.CORVIN_E2E_SUITE === "chat-windows" ? "chat-windows-suite.js" : process.env.CORVIN_E2E_SUITE === "layout" ? "layout-suite.js" : process.env.CORVIN_E2E_SUITE === "embedded" ? "embedded-suite.js" : process.env.CORVIN_E2E_SUITE === "element-control" ? "element-control-suite.js" : process.env.CORVIN_E2E_SUITE === "autonomy" ? "autonomy-suite.js" : process.env.CORVIN_E2E_SUITE === "console-panels" ? "console-panels-suite.js" : process.env.CORVIN_E2E_SUITE === "console-restart" ? "console-restart-suite.js" : process.env.CORVIN_E2E_SUITE === "windows-groups" ? "windows-groups-suite.js" : process.env.CORVIN_E2E_SUITE === "console-look" ? "console-look-suite.js" : process.env.CORVIN_E2E_SUITE === "console-control" ? "console-control-suite.js" : process.env.CORVIN_E2E_SUITE === "sidebar" ? "sidebar-suite.js" : process.env.CORVIN_E2E_SUITE === "console-workspace" ? "console-workspace-suite.js" : process.env.CORVIN_E2E_SUITE === "reclick" ? "reclick-suite.js" : process.env.CORVIN_E2E_SUITE === "layout-diag" ? "layout-diag-suite.js" : process.env.CORVIN_E2E_SUITE === "upgrade-place" ? "upgrade-place-suite.js" : "suite.js"),
  "--user-data-dir", path.join(tmp, "user"),
  "--extensions-dir", path.join(tmp, "ext"),
  ...(vsix ? [] : ["--disable-extensions"]),
  ...(process.env.NAV_TRUST_CASE === "1" ? [] : ["--disable-workspace-trust"]), "--skip-welcome", "--skip-release-notes",
  "--disable-gpu", "--new-window",
  // CORVIN_E2E_CDP_PORT: screenshots and real webview clicks over the DevTools protocol (test/cdp.js)
  ...(process.env.CORVIN_E2E_CDP_PORT ? [`--remote-debugging-port=${Number(process.env.CORVIN_E2E_CDP_PORT)}`] : []),
];
if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && process.platform === "linux") args.push("--ozone-platform=headless");
// NAV_USER_DATA_DIR tells the navigation suite which profile the running window uses (a second `--open-url` start must name it)
const r = run(bin, args, { stdio: "inherit", env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NAV_USER_DATA_DIR: path.join(tmp, "user"), NAV_EXTENSIONS_DIR: path.join(tmp, "ext") } });
if (!keep) fs.rmSync(tmp, { recursive: true, force: true });
process.exit(r.status ?? 1);
