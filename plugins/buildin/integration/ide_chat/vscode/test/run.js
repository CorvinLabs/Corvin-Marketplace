// Starts the installed VS Code with this extension in development mode and runs
// test/suite.js in it. Usage: node test/run.js  (VSCODE_BIN overrides the binary)
"use strict";
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const bin = process.env.VSCODE_BIN || "code";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "corvinos-vscode-e2e-"));
const args = [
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
