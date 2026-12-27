// Installation, self-healing and update with the plugin's real host code on a machine without CorvinOS (a CI runner of
// Linux, Windows or macOS). It INSTALLS and BREAKS CorvinOS in this user's home: run it only on a throw-away machine.
//   CORVIN_FRESH_RUNNER=1 node tests/fresh/all-platforms.mjs
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.CORVIN_FRESH_RUNNER !== "1") { console.error("refusing: set CORVIN_FRESH_RUNNER=1 on a throw-away machine"); process.exit(2); }
const here = dirname(fileURLToPath(import.meta.url));
const repo = join(homedir(), "CorvinOS");
const dist = join(repo, "core", "console", "corvin_console", "web-next", "dist");
const win = process.platform === "win32";

const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: "inherit", timeout: 60 * 60_000, ...opts });
const node = (script, args = []) => sh(process.execPath, [join(here, script), ...args]).status === 0;

/** Every CorvinOS console and its service: what "CorvinOS is not running" means on this system. */
function stopConsole() {
  if (win) {
    sh("powershell.exe", ["-NoProfile", "-Command",
      "Get-ScheduledTask -TaskPath '\\CorvinOS\\' -ErrorAction SilentlyContinue | Stop-ScheduledTask; "
      + "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'corvin_console\\.standalone|corvinos-serve|corvin_gateway|corvin-supervisor' -and $_.ProcessId -ne $PID } | "
      + "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"]);
  } else {
    sh("sh", ["-c", "systemctl --user stop corvin-watchdog corvin-webui 2>/dev/null; "
      + "launchctl bootout gui/$(id -u)/com.corvin.webui 2>/dev/null; "
      + "pkill -f '[c]orvin_console|[c]orvinos-serve|[c]orvin_gateway'; sleep 3; true"]);
  }
}

async function page() {
  // a few looks: a pooled connection to a console that was restarted since fails once
  for (let i = 0; i < 5; i++) {
    try { return (await fetch("http://127.0.0.1:8765/console/", { signal: AbortSignal.timeout(5000), headers: { connection: "close" } })).status; } catch { await new Promise((r) => setTimeout(r, 2000)); }
  }
  return 0;
}

const results = [];
async function phase(name, run) {
  console.error(`\n########## ${name} (console before: ${await page()})`);
  const ok = await run();
  const after = await page();
  results.push({ name, ok: ok && after === 200, consoleAfter: after });
  console.error(`########## ${name}: ${ok && after === 200 ? "PASS" : "FAIL"} (console ${after})`);
  if (!(ok && after === 200)) {
    try { console.error(`---- installer output (end):\n${readFileSync(join(homedir(), "host-e2e", "terminal.log"), "utf8").slice(-6000)}`); } catch { /* no installer ran */ }
  }
  return ok && after === 200;
}

if (!(await phase("fresh installation", async () => node("host-in-fresh-system.mjs", ["--minutes", "25"])))) process.exit(1);
await phase("console stopped", async () => { stopConsole(); return node("host-in-fresh-system.mjs", ["--minutes", "20"]); });
await phase("web interface deleted", async () => {
  stopConsole();
  rmSync(dist, { recursive: true, force: true });
  return !existsSync(dist) && node("host-in-fresh-system.mjs", ["--minutes", "30"]);
});
await phase("update from an older commit", async () => {
  const git = (...a) => sh("git", ["-C", repo, ...a]).status === 0;
  return git("fetch", "-q", "--depth", "2", "origin", "main") && git("reset", "-q", "--hard", "origin/main~1")
    && node("update-in-fresh-system.mjs", ["--minutes", "40"]);
});

console.log(JSON.stringify({ platform: process.platform, results }, null, 1));
process.exit(results.every((r) => r.ok) ? 0 : 1);
