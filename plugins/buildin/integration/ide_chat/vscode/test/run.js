// Starts the installed VS Code with this extension in development mode and runs
// test/suite.js in it. Usage: node test/run.js  (VSCODE_BIN overrides the binary)
"use strict";
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const bin = process.env.VSCODE_BIN || "code";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "corvinos-vscode-e2e-"));
// CORVIN_URL points the extension at another console (its machine-scoped setting is written into the throw-away profile);
// CORVIN_E2E_FOLDER opens a folder as the workspace, which the project flow of the suite works on.
if (process.env.CORVIN_URL) {
  fs.mkdirSync(path.join(tmp, "user", "User"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "user", "User", "settings.json"), JSON.stringify({ "corvinos.consoleUrl": process.env.CORVIN_URL }));
}
const args = [
  ...(process.env.CORVIN_E2E_FOLDER ? [process.env.CORVIN_E2E_FOLDER] : []),
  "--extensionDevelopmentPath", path.join(__dirname, ".."),
  "--extensionTestsPath", path.join(__dirname, "suite.js"),
  "--user-data-dir", path.join(tmp, "user"),
  "--extensions-dir", path.join(tmp, "ext"),
  "--disable-extensions", "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes",
  "--disable-gpu", "--new-window",
];
if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && process.platform === "linux") args.push("--ozone-platform=headless");
const r = spawnSync(bin, args, { stdio: "inherit", env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(r.status ?? 1);
