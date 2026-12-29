// Is Claude Code installed and signed in? The CorvinOS chat runs on it, so the chat view checks this
// before anything else. Only three facts leave this file: installed (bool), loggedIn (bool) and the version `claude --version` prints.
// `claude auth status` also prints the account's e-mail address and organisation; those are never
// read, stored or sent anywhere.
"use strict";
const { execFile } = require("child_process");
const path = require("path");

/**
 * Where claude starts: the folder of its own binary, never the IDE's current folder (the workspace). On Windows an npm `claude.cmd`
 * shim looks `node` up in the current folder before PATH, so a `node.exe` in a cloned repository would run; the folder of the shim is
 * the npm bin folder, and NoDefaultCurrentDirectoryInExePath stops cmd.exe searching the current folder at all.
 */
function startDir(bin, platform = process.platform) {
  return (platform === "win32" ? path.win32 : path.posix).dirname(bin);
}
const NO_CWD_LOOKUP = Object.freeze({ NoDefaultCurrentDirectoryInExePath: "1" });

function run(bin, args, ms) {
  // Node refuses to start a .cmd/.bat directly (EINVAL since the 2024 hardening): go through cmd.exe, with a fixed argument list.
  const viaCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  // cmd's /s strips the FIRST and LAST quote of the command string: one extra outer pair keeps "C:\Users\John Doe\...\claude.cmd" whole.
  const [file, argv] = viaCmd ? [process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${[`"${bin}"`, ...args].join(" ")}"`]] : [bin, args];
  return new Promise((resolve) => {
    execFile(file, argv, { timeout: ms, windowsHide: true, maxBuffer: 1 << 20, windowsVerbatimArguments: viaCmd, killSignal: "SIGKILL",
      cwd: startDir(bin), env: { ...process.env, ...NO_CWD_LOOKUP } },
      (err, stdout) => resolve({ err, stdout: String(stdout || ""), timedOut: !!(err && err.killed) }));
  });
}

/** "2.1.3 (Claude Code)" -> "2.1.3"; "" when the text names no version (mirrors ClaudeCheck.versionOf and onboard-model.js). */
function versionOf(text) {
  const m = /(?:^|\s)v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)(?=\s|$|\))/.exec(String(text || ""));
  return m ? m[1] : "";
}

/** @param {(name: string) => string | null} find resolves an executable on PATH and the user bin directories */
async function claudeStatus(find) {
  const bin = find("claude");
  if (!bin) return { installed: false, loggedIn: false };
  const v = await run(bin, ["--version"], 10_000);
  // `unknown`: it is there but did not answer in time (a network wait, a prompt) - neither "not installed" nor "signed out".
  if (v.timedOut) return { installed: true, loggedIn: false, unknown: true };
  if (v.err) return { installed: false, loggedIn: false, broken: true };
  const version = versionOf(v.stdout);
  const a = await run(bin, ["auth", "status"], 20_000);
  if (a.timedOut) return { installed: true, loggedIn: false, unknown: true, version };
  let loggedIn;
  try {
    loggedIn = JSON.parse(a.stdout).loggedIn === true;
  } catch {
    loggedIn = !a.err; // older CLIs print text: signed in means exit code 0
  }
  return { installed: true, loggedIn, version };
}

/**
 * The vendor's own installer, as documented by Anthropic; shown to the person before it runs. It is wrapped so a failure is visible:
 * a download that fails ends with a sentence and a non-zero exit (a piped `curl | bash` would hand an empty script to bash and exit 0).
 */
function installCommand(platform = process.platform) {
  if (platform === "win32") {
    const script = "$ErrorActionPreference='Stop'; "
      + "if ($PSVersionTable.PSVersion.Major -le 5) { $env:PSModulePath = \"$env:ProgramFiles\\WindowsPowerShell\\Modules;\" + \"$env:windir\\system32\\WindowsPowerShell\\v1.0\\Modules\" }; "
      + "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; "
      + "try { irm -TimeoutSec 60 https://claude.ai/install.ps1 | iex } "
      + "catch { Write-Host ('Claude Code could not be installed: ' + $_.Exception.Message); Write-Host 'Check your network or proxy (HTTPS_PROXY), then try again.'; exit 1 }";
    return { shell: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], display: "irm https://claude.ai/install.ps1 | iex" };
  }
  const script = 'set -e; export PATH="${PATH:+$PATH:}$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"; '
    + "command -v curl >/dev/null 2>&1 || { echo 'curl was not found. Install curl, then try again.'; exit 1; }; "
    + 't=$(mktemp "${TMPDIR:-/tmp}/claude-install.XXXXXX"); trap \'rm -f "$t"\' EXIT; '
    + "curl -fsSL --connect-timeout 20 --speed-limit 1000 --speed-time 30 https://claude.ai/install.sh -o \"$t\" || { echo 'Claude Code could not be downloaded: check your network or proxy (HTTPS_PROXY), then try again.'; exit 1; }; "
    + 'bash "$t"';
  return { shell: "/bin/sh", args: ["-c", script], display: "curl -fsSL https://claude.ai/install.sh | bash" };
}

/**
 * The terminal for "Sign in": `claude auth login` started by its ABSOLUTE path with fixed arguments, never typed into the person's
 * shell. A typed `claude` is looked up anew by that shell: Windows cmd tries the current folder (the workspace) first, so a
 * `claude.cmd` in a cloned repository would run, and a shell whose PATH predates the install finds nothing. Claude Code's sign-in is
 * an interactive (Ink) program: the terminal gives it the TTY it needs. A .cmd/.bat shim goes through cmd.exe by absolute path; the
 * one-string form is handed to Windows as the command line as it is (VS Code's shellArgs string form). It starts in the binary's own
 * folder (startDir), not in the workspace VS Code would otherwise pick.
 */
function loginTerminal(bin, platform = process.platform, env = process.env) {
  const where = { cwd: startDir(bin, platform), env: { ...NO_CWD_LOOKUP } };
  if (platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    const cmd = env.ComSpec || `${env.SystemRoot || "C:\\Windows"}\\System32\\cmd.exe`;
    return { name: "Claude sign-in", shellPath: cmd, shellArgs: `/d /s /c ""${bin}" auth login"`, ...where };
  }
  return { name: "Claude sign-in", shellPath: bin, shellArgs: ["auth", "login"], ...where };
}

module.exports = { claudeStatus, installCommand, loginTerminal, versionOf };
