// Is Claude Code installed and signed in? The CorvinOS chat runs on it, so the chat view checks this
// before anything else. Only two facts leave this file: installed (bool) and loggedIn (bool).
// `claude auth status` also prints the account's e-mail address and organisation; those are never
// read, stored or sent anywhere.
"use strict";
const { execFile } = require("child_process");

function run(bin, args, ms) {
  // Node refuses to start a .cmd/.bat directly (EINVAL since the 2024 hardening): go through cmd.exe, with a fixed argument list.
  const viaCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  // cmd's /s strips the FIRST and LAST quote of the command string: one extra outer pair keeps "C:\Users\John Doe\...\claude.cmd" whole.
  const [file, argv] = viaCmd ? [process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${[`"${bin}"`, ...args].join(" ")}"`]] : [bin, args];
  return new Promise((resolve) => {
    execFile(file, argv, { timeout: ms, windowsHide: true, maxBuffer: 1 << 20, windowsVerbatimArguments: viaCmd, killSignal: "SIGKILL" },
      (err, stdout) => resolve({ err, stdout: String(stdout || ""), timedOut: !!(err && err.killed) }));
  });
}

/** @param {(name: string) => string | null} find resolves an executable on PATH and the user bin directories */
async function claudeStatus(find) {
  const bin = find("claude");
  if (!bin) return { installed: false, loggedIn: false };
  const v = await run(bin, ["--version"], 10_000);
  // `unknown`: it is there but did not answer in time (a network wait, a prompt) - neither "not installed" nor "signed out".
  if (v.timedOut) return { installed: true, loggedIn: false, unknown: true };
  if (v.err) return { installed: false, loggedIn: false, broken: true };
  const a = await run(bin, ["auth", "status"], 20_000);
  if (a.timedOut) return { installed: true, loggedIn: false, unknown: true };
  let loggedIn;
  try {
    loggedIn = JSON.parse(a.stdout).loggedIn === true;
  } catch {
    loggedIn = !a.err; // older CLIs print text: signed in means exit code 0
  }
  return { installed: true, loggedIn };
}

/** The vendor's own installer, as documented by Anthropic; shown to the person before it runs. */
function installCommand(platform = process.platform) {
  return platform === "win32"
    ? { shell: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://claude.ai/install.ps1 | iex"], display: "irm https://claude.ai/install.ps1 | iex" }
    : { shell: "/bin/sh", args: ["-c", "curl -fsSL https://claude.ai/install.sh | bash"], display: "curl -fsSL https://claude.ai/install.sh | bash" };
}

module.exports = { claudeStatus, installCommand };
