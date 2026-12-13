// Locating, starting and installing CorvinOS from an IDE. Pure functions plus a
// few file checks; the hosts run the resulting script in a visible terminal and
// only after the user confirmed it. Installation follows the official path
// (README of CorvinOS): clone the public repository, run its installer.
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path, { join, delimiter } from "node:path";

export const REPO_URL = "https://github.com/CorvinLabs/CorvinOS.git";

function isExe(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

/** Finds an executable on PATH or in the user-level bin directories installers use. */
export function findExecutable(name, platform = process.platform, env = process.env) {
  // On Windows an npm install leaves an extensionless sh script next to claude.cmd: the runnable ones come first.
  const exts = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  const home = homedir();
  const extra = platform === "win32"
    ? [join(home, ".local", "bin"), join(env.USERPROFILE ?? home, ".local", "bin")]
    : [join(home, ".local", "bin"), "/usr/local/bin", "/opt/homebrew/bin"];
  const dirs = [...(env.PATH ?? env.Path ?? "").split(delimiter), ...extra].filter(Boolean);
  for (const d of dirs) for (const e of exts) {
    const p = join(d, name + e);
    if (isExe(p)) return p;
  }
  return null;
}

export function defaultInstallDir() {
  return join(homedir(), "CorvinOS");
}

/** Single-quote for POSIX sh. */
export function shQuote(s) {
  return `'${String(s).replace(/'/g, `'"'"'`)}'`;
}

/** Single-quote for PowerShell. */
export function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

/**
 * Builds the install script. `dir` must be absolute. When it already holds a
 * CorvinOS checkout the clone is skipped and that checkout's installer runs.
 */
export function installPlan({ dir, withClaudeCode = false, platform = process.platform } = {}) {
  const target = dir || defaultInstallDir();
  const paths = platform === "win32" ? path.win32 : path.posix;
  if (!paths.isAbsolute(target)) throw new Error("The install directory must be an absolute path");
  if (/[\0\r\n]/.test(target)) throw new Error("The install directory contains invalid characters");
  // PowerShell also ends a single-quoted string at the typographic quotes U+2018..U+201B.
  if (platform === "win32" && /[\u2018-\u201b]/.test(target)) {
    throw new Error("The install directory contains a typographic quote. Choose another directory in the setting corvinos.install.directory.");
  }
  const installer = platform === "win32" ? "install.ps1" : "install.sh";
  const hasCheckout = existsSync(paths.join(target, installer)) && existsSync(paths.join(target, "pyproject.toml"));
  const occupied = !hasCheckout && existsSync(target);
  if (occupied) throw new Error(`${target} exists and is not a CorvinOS checkout. Choose another directory in the setting corvinos.install.directory.`);
  if (platform === "win32") {
    const steps = [];
    if (!hasCheckout) {
      steps.push(`git clone --depth 1 ${psQuote(REPO_URL)} ${psQuote(target)}`);
      steps.push("if ($LASTEXITCODE -ne 0) { throw 'git clone failed' }");
    }
    steps.push(`Set-Location -LiteralPath ${psQuote(target)}`);
    steps.push(`& .\\install.ps1${withClaudeCode ? "" : " -NoClaudeCode"}`);
    return {
      target, hasCheckout,
      shell: "powershell.exe",
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `$ErrorActionPreference='Stop'; ${steps.join("; ")}`],
      display: steps.join("\n"),
    };
  }
  const steps = [];
  if (!hasCheckout) steps.push(`git clone --depth 1 ${shQuote(REPO_URL)} ${shQuote(target)}`);
  steps.push(`cd ${shQuote(target)}`);
  steps.push(`./install.sh --autostart${withClaudeCode ? " --with-claude-code" : ""}`);
  return {
    target, hasCheckout,
    shell: "/bin/sh",
    // Steps joined with ";" under `set -e`: a failing step ends the script. (With "&&" a failure
    // in the middle of the list does not trigger `set -e` and the success line would print.)
    args: ["-c", `set -e; ${steps.join("; ")}; echo; echo 'CorvinOS is installed. You can close this terminal.'`],
    display: steps.join("\n"),
  };
}

/** What the IDE can offer when no console answers. */
export function setupState(platform = process.platform) {
  return {
    serve: findExecutable("corvinos-serve", platform),
    git: findExecutable("git", platform),
    claude: findExecutable("claude", platform),
  };
}
