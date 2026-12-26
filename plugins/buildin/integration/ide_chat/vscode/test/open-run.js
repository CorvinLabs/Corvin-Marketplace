// Starts VS Code with this extension and open-suite.js (every link to a file, clicked). nav-e2e.sh runs it against its sandbox console:
//   NAV_E2E_RUN=vscode/test/open-run.js PLAYWRIGHT_DIR=<dir> VSCODE_BIN=... KB_SCRIPTS=... CORVINOS_SERVE=... bash vscode/test/nav-e2e.sh
"use strict";
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const target = require(path.join(__dirname, "..", "..", "tests", "live-console.cjs")).liveConsoleTarget();
if (!target.base) { console.error(`[open] ${target.refused || target.skip}`); process.exit(2); }
const url = target.base;
// not under the temp folder: the opener does not remember checkouts there (they are throw-away worktrees)
fs.mkdirSync(path.join(os.homedir(), ".cache"), { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.homedir(), ".cache", "corvinos-open-e2e-"));
const folder = path.join(tmp, "work", "app");
fs.mkdirSync(folder, { recursive: true });
fs.mkdirSync(path.join(tmp, "user", "User"), { recursive: true });
fs.writeFileSync(path.join(tmp, "user", "User", "settings.json"), JSON.stringify({ "corvinos.consoleUrl": url, "git.enabled": false }));
const r = spawnSync(process.env.VSCODE_BIN || "code", [
  folder, "--extensionDevelopmentPath", path.join(__dirname, ".."), "--extensionTestsPath", path.join(__dirname, "open-suite.js"),
  "--user-data-dir", path.join(tmp, "user"), "--extensions-dir", path.join(tmp, "ext"), "--disable-extensions", "--disable-workspace-trust",
  "--skip-welcome", "--skip-release-notes", "--disable-gpu", "--new-window", "--ozone-platform=headless", "--ozone-override-screen-size=1500,950", "--no-sandbox",
  `--remote-debugging-port=${process.env.CORVIN_E2E_CDP_PORT || 9377}`,
], { stdio: "inherit", env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, CORVIN_E2E_CDP_PORT: process.env.CORVIN_E2E_CDP_PORT || "9377", OPEN_E2E_DIR: path.join(tmp, "work") } });
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(r.status ?? 1);
