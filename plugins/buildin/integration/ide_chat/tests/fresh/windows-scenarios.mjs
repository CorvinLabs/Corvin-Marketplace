// Setup scenarios of the VS Code host on a real Windows machine (a GitHub windows-latest runner), each after a REAL install.ps1 run that the
// host itself started. The host is the plugin's own ChatController (tests/fresh/host-in-fresh-system.mjs), not a copy of its start path.
// It INSTALLS, STOPS and BREAKS CorvinOS in this user's home: run it only on a throw-away machine.
//   CORVIN_FRESH_RUNNER=1 node tests/fresh/windows-scenarios.mjs <scenario>
// Scenarios: spaces-second-install | ide-closed | port-occupied | pwsh-only | restricted-policy | wmi-denied
// CORVINOS_REF (default main): the CorvinOS branch the install runs; another branch is cloned first (the host then runs its installer).
// Prints one JSON verdict per step and exits 0 only when every step holds.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.CORVIN_FRESH_RUNNER !== "1") { console.error("refusing: set CORVIN_FRESH_RUNNER=1 on a throw-away machine"); process.exit(2); }
if (process.platform !== "win32") { console.error("Windows only"); process.exit(2); }
const here = dirname(fileURLToPath(import.meta.url));
const scenario = process.argv[2] || "";
const home = homedir();
const ref = process.env.CORVINOS_REF || "main";
const defaultDir = join(home, "CorvinOS");
const ps = (cmd, opts = {}) => spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", cmd], { encoding: "utf8", timeout: 10 * 60_000, ...opts });
const say = (...a) => console.error(`[scenario ${scenario}] ${a.join(" ")}`);
const steps = [];

function stopConsole() {
  ps("Get-ScheduledTask -TaskPath '\\CorvinOS\\' -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue; "
    + "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'corvin_console\\.standalone|corvinos-serve|corvin_gateway|corvin-supervisor' -and $_.ProcessId -ne $PID } | "
    + "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Seconds 3");
}

async function consoleStatus() {
  for (let i = 0; i < 3; i++) {
    try { return (await fetch("http://127.0.0.1:8765/console/", { signal: AbortSignal.timeout(5000), headers: { connection: "close" } })).status; } catch { await new Promise((r) => setTimeout(r, 2000)); }
  }
  return 0;
}

/** One run of the real host. Its stdout is one JSON verdict (host-in-fresh-system.mjs); stderr goes to the job log as it comes. */
function host(args, { settings = null, env = {} } = {}) {
  return new Promise((resolve) => {
    const e = { ...process.env };
    // Windows names are case-insensitive: one Path key, never "Path" and "PATH" side by side
    if (env.Path !== undefined) for (const k of Object.keys(e)) if (/^path$/i.test(k)) delete e[k];
    Object.assign(e, env);
    if (settings) e.CORVIN_HOST_SETTINGS = JSON.stringify(settings); else delete e.CORVIN_HOST_SETTINGS;
    const c = spawn(process.execPath, [join(here, "host-in-fresh-system.mjs"), ...args], { env: e, stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    c.stdout.on("data", (d) => { out += d; process.stdout.write(d); });
    c.on("close", (code) => {
      let verdict = null;
      try { verdict = JSON.parse(out.slice(out.indexOf("{"))); } catch { /* none */ }
      resolve({ code, verdict });
    });
  });
}

function step(name, ok, detail = {}) {
  steps.push({ name, ok: !!ok, ...detail });
  say(`${ok ? "PASS" : "FAIL"}: ${name}`);
  return !!ok;
}

/** What install.ps1 really left on this machine: which corvinos-serve runs which checkout, where the data lives, what starts it at logon. */
function layout(tag) {
  const r = ps([
    "'--- where.exe corvinos-serve'; where.exe corvinos-serve 2>&1",
    "'--- uv tool receipt'; $rc = Join-Path $env:APPDATA 'uv\\tools\\corvinos\\uv-receipt.toml'; if (Test-Path $rc) { Get-Content $rc } else { 'none' }",
    "'--- editable .pth'; Get-ChildItem (Join-Path $env:APPDATA 'uv\\tools\\corvinos\\Lib\\site-packages') -Filter '*.pth' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name + ': ' + (Get-Content $_.FullName -Raw) }",
    "'--- scheduled tasks'; Get-ScheduledTask -TaskPath '\\CorvinOS\\' -ErrorAction SilentlyContinue | ForEach-Object { $_.TaskName + ' ' + $_.State + ' ' + (($_.Actions | ForEach-Object { $_.Execute + ' ' + $_.Arguments }) -join ' | ') }",
    "'--- startup launchers'; Get-ChildItem ([Environment]::GetFolderPath('Startup')) -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }",
    "'--- CORVIN_HOME candidates'; foreach ($d in @((Join-Path $env:USERPROFILE '.corvin'), (Join-Path $env:USERPROFILE 'CorvinOS\\.corvin'), (Join-Path $env:USERPROFILE 'my projects\\CorvinOS\\.corvin'))) { $d + ' exists=' + (Test-Path $d); if (Test-Path $d) { '   ' + ((Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) -join ', '); $t = Join-Path $d 'tenants'; if (Test-Path $t) { '   tenants: ' + ((Get-ChildItem -LiteralPath $t -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) -join ', ') } } }",
    "'--- running CorvinOS processes'; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'corvin' -and $_.ProcessId -ne $PID } | ForEach-Object { '' + $_.ProcessId + ' ' + $_.Name + ' ' + $_.CommandLine }",
    "'--- user PATH'; [Environment]::GetEnvironmentVariable('Path','User')",
  ].join("; "));
  console.error(`========== layout (${tag})\n${r.stdout}${r.stderr}`);
  return r.stdout;
}

function cloneIfBranch(dir) {
  if (ref === "main" || existsSync(dir)) return true;
  mkdirSync(dirname(dir), { recursive: true });
  const r = spawnSync("git", ["clone", "--depth", "1", "--branch", ref, "https://github.com/CorvinLabs/CorvinOS.git", dir], { stdio: "inherit" });
  return r.status === 0;
}

async function install(settings = null, minutes = 30) {
  const r = await host(["--minutes", String(minutes)], { settings });
  return step("install through the host", r.verdict && r.verdict.ok, { finalHint: r.verdict && r.verdict.finalHint, record: r.verdict && r.verdict.attemptRecord });
}

const scenarios = {
  // An install folder with spaces (set in the settings), then the same installation without the setting: the host must use the
  // installation that exists and never clone a second one into the default folder.
  async "spaces-second-install"() {
    const dir = join(home, "my projects", "CorvinOS");
    if (!cloneIfBranch(dir)) return step("clone", false);
    if (!(await install({ "install.directory": dir }))) return false;
    layout("after install into a folder with spaces");
    stopConsole();
    const s = await host(["--minutes", "8"], { settings: { "install.directory": dir } });
    step("start from a folder with spaces", s.verdict && s.verdict.ok, { finalHint: s.verdict && s.verdict.finalHint });
    stopConsole();
    rmSync(join(dir, "core", "console", "corvin_console", "web-next", "dist"), { recursive: true, force: true });
    const r = await host(["--minutes", "35"], { settings: null });
    step("the setting is gone, the web interface broken: the existing installation is brought back", r.verdict && r.verdict.ok,
      { finalHint: r.verdict && r.verdict.finalHint, record: r.verdict && r.verdict.attemptRecord, diagnostics: r.verdict && r.verdict.diagnosticsReport });
    step("no second CorvinOS was cloned into the default folder", !existsSync(defaultDir), { defaultDir, exists: existsSync(defaultDir) });
    layout("after the run without the setting");
  },

  // VS Code closes while the console is being started (the job of the extension host is closed). The next start of the IDE must go on at
  // once and say what happened - not wait an hour behind "The IDE was closed before the setup ended".
  async "ide-closed"() {
    if (!cloneIfBranch(defaultDir)) return step("clone", false);
    if (!(await install())) return false;
    layout("after install");
    stopConsole();
    const marker = join(tmpdir(), "corvin-ide-marker.txt");
    const k = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(here, "win-job.ps1"), "-Marker", marker, "-Want", "starting",
      "-Node", process.execPath, "-Script", join(here, "host-in-fresh-system.mjs"), "-AfterSeconds", "1", "-HostArgs", "--minutes 10"], { stdio: "inherit", timeout: 15 * 60_000 });
    step("the IDE was closed while the console was starting", k.status === 0, { exit: k.status });
    await new Promise((r) => setTimeout(r, 45_000));
    const survived = await consoleStatus();
    say(`console after the IDE closed: ${survived} (200 = the start left the IDE's job)`);
    steps.push({ name: "info: the console started before the close survived the IDE", ok: true, consoleStatus: survived });
    stopConsole();                               // the worst case: the start did not survive
    const r = await host(["--minutes", "10"]);
    step("the next IDE start goes on by itself and connects", r.verdict && r.verdict.ok,
      { finalHint: r.verdict && r.verdict.finalHint, record: r.verdict && r.verdict.attemptRecord, timeline: r.verdict && r.verdict.cardTimeline });
  },

  // Another program holds the console's port: the person must be told WHICH one, not left with a generic "did not come up".
  async "port-occupied"() {
    if (!cloneIfBranch(defaultDir)) return step("clone", false);
    if (!(await install())) return false;
    stopConsole();
    const squatter = spawn(process.execPath, ["-e", "require('http').createServer((q,s)=>{s.statusCode=404;s.end('someone else')}).listen(8765,'127.0.0.1')"], { stdio: "ignore", detached: true });
    squatter.unref();
    await new Promise((r) => setTimeout(r, 2000));
    const r = await host(["--minutes", "6", "--expect", "stuck", "--expect-hint", "8765[^\\n]*node(\\.exe)?|node(\\.exe)?[^\\n]*8765"]);
    step("the card or the diagnostics name the program on port 8765", r.verdict && r.verdict.ok,
      { finalHint: r.verdict && r.verdict.finalHint, diagnostics: r.verdict && r.verdict.diagnosticsReport });
    try { process.kill(squatter.pid); } catch { /* gone */ }
  },

  // Windows PowerShell 5.1 (powershell.exe) is not reachable, only PowerShell 7 (pwsh.exe): install and start must still work.
  async "pwsh-only"() {
    const path = (process.env.Path || process.env.PATH || "").split(";").filter((d) => d && !/WindowsPowerShell/i.test(d)).join(";");
    const env = { Path: path };
    const probeEnv = { ...process.env };
    for (const k of Object.keys(probeEnv)) if (/^path$/i.test(k)) delete probeEnv[k];
    probeEnv.Path = path;
    const pwsh = spawnSync("where.exe", ["pwsh"], { encoding: "utf8", env: probeEnv }).stdout.trim();
    const p51 = spawnSync("where.exe", ["powershell"], { encoding: "utf8", env: probeEnv });
    say(`pwsh: ${pwsh || "none"}; powershell.exe reachable: ${p51.status === 0}`);
    if (!cloneIfBranch(defaultDir)) return step("clone", false);
    const r = await host(["--minutes", "30"], { env });
    step("install with only pwsh on PATH", r.verdict && r.verdict.ok, { finalHint: r.verdict && r.verdict.finalHint, record: r.verdict && r.verdict.attemptRecord });
    stopConsole();
    const s = await host(["--minutes", "8"], { env });
    step("start with only pwsh on PATH", s.verdict && s.verdict.ok, { finalHint: s.verdict && s.verdict.finalHint });
  },

  // Group Policy forbids PowerShell scripts (MachinePolicy Restricted overrides -ExecutionPolicy Bypass). Nothing may work around a policy:
  // the setup either works without a script file or says plainly that the policy blocks it.
  async "restricted-policy"() {
    for (const key of ["HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\PowerShell", "HKLM\\SOFTWARE\\Policies\\Microsoft\\PowerShellCore"]) {
      spawnSync("reg.exe", ["add", key, "/v", "EnableScripts", "/t", "REG_DWORD", "/d", "0", "/f"], { stdio: "inherit" });
    }
    const eff = ps("Get-ExecutionPolicy -List | Out-String");
    say(`execution policy now:\n${eff.stdout}`);
    if (!cloneIfBranch(defaultDir)) return step("clone", false);
    const r = await host(["--minutes", "20"]);
    const v = r.verdict || {};
    const text = `${v.finalHint || ""}\n${v.diagnosticsReport || ""}\n${v.attemptRecord || ""}`;
    step("installed, or the policy is named as the cause", v.connected || /execution polic|running scripts is disabled|scripts are disabled/i.test(text),
      { connected: !!v.connected, finalHint: v.finalHint, record: v.attemptRecord });
    for (const key of ["HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\PowerShell", "HKLM\\SOFTWARE\\Policies\\Microsoft\\PowerShellCore"]) {
      spawnSync("reg.exe", ["delete", key, "/f"], { stdio: "ignore" });
    }
  },

  // WMI refuses Win32_Process.Create for this user (what managed machines do: ReturnValue 2, access denied). The console must still start,
  // and outlive the IDE.
  async "wmi-denied"() {
    if (!cloneIfBranch(defaultDir)) return step("clone", false);
    if (!(await install())) return false;
    stopConsole();
    // WMI answers Win32_Process.Create with ReturnValue 2 (access denied), as on the managed machine where it was measured. (Denying
    // "Execute Methods" in the WMI namespace security does not bind an administrator: measured on the runner, Create still returned 0.)
    // A stand-in powershell.exe / pwsh.exe first on PATH refuses exactly that call and passes every other one to the real PowerShell.
    // The installer's autostart task is disabled too, so the start must go through what is left and still outlive the IDE.
    const shimDir = join(tmpdir(), "wmi-refuses");
    mkdirSync(shimDir, { recursive: true });
    const csc = join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    const built = spawnSync(csc, ["/nologo", `/out:${join(shimDir, "powershell.exe")}`, join(here, "wmi-refuses.cs")], { encoding: "utf8" });
    say(`csc: ${built.status} ${built.stdout}${built.stderr}`);
    spawnSync("cmd.exe", ["/c", "copy", "/y", join(shimDir, "powershell.exe"), join(shimDir, "pwsh.exe")], { stdio: "ignore" });
    const realPwsh = (spawnSync("where.exe", ["pwsh"], { encoding: "utf8" }).stdout || "").split(/\r?\n/)[0].trim();
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^path$/i.test(key)) delete env[key];
    env.Path = `${shimDir};${process.env.Path || process.env.PATH || ""}`;
    env.CORVIN_REAL_POWERSHELL = join(process.env.WINDIR || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    env.CORVIN_REAL_PWSH = realPwsh || env.CORVIN_REAL_POWERSHELL;
    const check = spawnSync("powershell.exe", ["-NoProfile", "-Command", "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'cmd.exe /c exit 0' }; 'rv=' + $r.ReturnValue"], { encoding: "utf8", env });
    say(`WMI through the stand-in: exit ${check.status} ${String(check.stdout).trim()}`);
    step("the stand-in refuses WMI process creation like a managed machine", check.status === 3 && /rv=2/.test(check.stdout), { stdout: String(check.stdout).trim() });
    const dis = ps("Get-ScheduledTask -TaskPath '\\CorvinOS\\' -ErrorAction SilentlyContinue | Disable-ScheduledTask | ForEach-Object { 'disabled task ' + $_.TaskName }");
    say(String(dis.stdout).trim());
    const marker = join(tmpdir(), "corvin-ide-marker.txt");
    const k = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(here, "win-job.ps1"), "-Marker", marker, "-Want", "starting",
      "-Node", process.execPath, "-Script", join(here, "host-in-fresh-system.mjs"), "-AfterSeconds", "20", "-HostArgs", "--minutes 10"], { stdio: "inherit", timeout: 15 * 60_000, env });
    await new Promise((r) => setTimeout(r, 60_000));
    const status = await consoleStatus();
    step("WMI refused: the console started anyway and outlived the IDE", k.status === 0 && status === 200, { exit: k.status, consoleStatus: status });
  },
};

if (!scenarios[scenario]) { console.error(`unknown scenario "${scenario}": ${Object.keys(scenarios).join(", ")}`); process.exit(2); }
try {
  await scenarios[scenario]();
} catch (e) {
  step(`the scenario itself failed: ${e && e.stack ? e.stack : e}`, false);
}
const okAll = steps.length > 0 && steps.every((s) => s.ok);
console.log(JSON.stringify({ scenario, corvinosRef: ref, ok: okAll, steps }, null, 1));
// the install log of the last run, for a failed scenario
if (!okAll) {
  try { console.error(`---- installer output (end):\n${readFileSync(join(home, "host-e2e", "terminal.log"), "utf8").slice(-6000)}`); } catch { /* none */ }
  try {
    const t = process.env.TEMP || tmpdir();
    for (const n of readdirSync(t).filter((x) => /^corvinos-(setup-|console-start)/.test(x))) console.error(`---- ${n} (end):\n${readFileSync(join(t, n), "utf8").replace(/\u0000/g, "").slice(-3000)}`);
  } catch { /* none */ }
}
process.exit(okAll ? 0 : 1);
