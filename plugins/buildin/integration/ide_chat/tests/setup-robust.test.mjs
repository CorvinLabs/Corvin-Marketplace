// The setup's robustness pieces in setup.mjs (0.6.126): the attempt record that tells a cut-off attempt from a failed one, the one
// installation the IDE uses when there are several, the cause of a failed installer run, the program on the console's port, and the
// diagnostics report with personal data and secrets removed. The same behaviour runs end to end on real Windows runners in
// tests/fresh/windows-scenarios.mjs (.github/workflows/ide-chat-windows-setup.yml).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as S from "../shared/client/setup.mjs";

const NOW = 1_800_000_000_000;

test("an attempt cut off by a closed IDE is resumed at once; a failed one waits its hour; a looping one is stopped", () => {
  const facts = { serve: "/x/corvinos-serve", git: "/usr/bin/git", now: NOW };
  const running = S.runningAttempt({}, { now: NOW - 5 * 60_000, step: "start" });
  assert.equal(running.phase, "running");
  assert.match(running.lastError, /did not finish: the IDE window was closed, reloaded or stopped while starting the console/);
  assert.doesNotMatch(running.lastError, /^The IDE was closed before the setup ended\.$/);
  assert.equal(S.autoSetupPlan({ ...facts, state: running }).action, "start", "cut off: resumed, no backoff");
  assert.equal(S.autoSetupPlan({ ...facts, state: { ...running, phase: "failed" } }).reason, "backoff", "failed: the hour applies");
  assert.equal(S.autoSetupPlan({ ...facts, state: running, lockHeld: true }).reason, "attempt-in-progress", "a live holder is a run, not a cut-off one");
  let st = running;
  for (let i = 0; i < S.MAX_RESUMES; i++) st = S.runningAttempt(st, { now: NOW - 60_000, step: "install" });
  assert.equal(st.interrupts, S.MAX_RESUMES);
  assert.equal(S.autoSetupPlan({ ...facts, state: st }).reason, "backoff", "an attempt that keeps taking the IDE down does not loop");
  assert.match(S.resumeNote(running), /It continues now\.$/);
  assert.equal(S.resumeNote({ ...running, phase: "failed" }), null);
});

test("a lock whose holder stopped beating is free even when its PID is alive again (Windows reuses PIDs); one without a beat keeps the PID rule", () => {
  const recycled = () => true;                       // the dead holder's PID now belongs to another process
  const lock = { pid: 3792, startedAt: NOW - 60_000, beatAt: NOW - 60_000, token: "t" };
  assert.equal(S.autoLockHeld(lock, NOW, recycled), true, "a beat within the window: held");
  assert.equal(S.autoLockHeld({ ...lock, beatAt: NOW - (S.AUTO_LOCK_BEAT_STALE_SECONDS + 1) * 1000 }, NOW, recycled), false, "no beat for longer: free");
  assert.equal(S.autoLockHeld({ pid: 3792, startedAt: NOW - 30 * 60_000, token: "j" }, NOW, recycled), true, "JetBrains' lock has no beat: the PID decides");
  assert.ok(S.AUTO_LOCK_BEAT_SECONDS * 3 <= S.AUTO_LOCK_BEAT_STALE_SECONDS, "a holder misses two beats before it counts as gone");
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  const got = S.acquireAutoLock(dir, { now: NOW });
  assert.ok(got.ok && got.info.beatAt === NOW);
  assert.equal(S.beatAutoLock(dir, got.info, NOW + 20_000), true);
  assert.equal(S.readAutoLock(dir).beatAt, NOW + 20_000);
  assert.equal(S.beatAutoLock(dir, { ...got.info, token: "someone else" }, NOW + 40_000), false, "only the holder beats");
  // the holder is gone (no beat): another window takes the lock although the PID answers
  assert.equal(S.acquireAutoLock(dir, { now: NOW + 200_000, alive: recycled }).ok, true);
});

test("the record round-trips with its phase, step and resume count; an old record (no phase) reads as an ended attempt", () => {
  const dir = mkdtempSync(join(tmpdir(), "auto-state-"));
  S.writeAutoState(dir, { ...S.runningAttempt({}, { now: NOW, step: "install" }), interrupts: 2 });
  const r = S.readAutoState(dir);
  assert.deepEqual([r.phase, r.step, r.interrupts, r.attempts], ["running", "install", 2, 1]);
  S.writeAutoState(dir, { attempts: 3, lastAttemptAt: NOW, lastError: "x" });
  const old = S.readAutoState(dir);
  assert.equal(old.phase, "");
  assert.equal(S.attemptInterrupted(old), false);
});

const winProbe = (files) => ({ exists: (p) => files.has(p.toLowerCase()), isEmptyDir: () => false });
const checkout = (d) => [`${d}\\install.ps1`, `${d}\\pyproject.toml`, `${d}\\.corvin_repo`, `${d}\\.git`].map((x) => x.toLowerCase());

test("several installations: the one the installed corvinos-serve runs is used, never a second clone into the default folder", () => {
  const home = "C:\\Users\\Jo Doe";
  const proj = `${home}\\my projects\\CorvinOS`;
  const env = { APPDATA: `${home}\\AppData\\Roaming`, USERPROFILE: home, PATH: "" };
  const receipt = `[tool]\nrequirements = [{ name = "corvinos", editable = "${proj.replace(/\\/g, "\\\\")}", extras = ["browser"] }]\n`;
  const readText = (f) => { if (f === `${env.APPDATA}\\uv\\tools\\corvinos\\uv-receipt.toml`) return receipt; throw new Error("ENOENT"); };
  const files = new Set([...checkout(proj), `${home}\\.local\\bin\\corvinos-serve.exe`.toLowerCase()]);
  const i = S.findInstallations({ platform: "win32", env, home, probe: winProbe(files), readText, serves: [`${home}\\.local\\bin\\corvinos-serve.exe`] });
  assert.equal(i.dir, proj);
  assert.equal(i.toolCheckout, proj);
  assert.match(i.why, /installed corvinos-serve runs this checkout/);
  assert.equal(S.serveFor(i, { platform: "win32", env, home, probe: winProbe(files) }), `${home}\\.local\\bin\\corvinos-serve.exe`);
  // a second checkout in the default folder exists too: the uv tool's still wins (the order is fixed), the other is named
  const def = `${home}\\CorvinOS`;
  const both = S.findInstallations({ platform: "win32", env, home, probe: winProbe(new Set([...files, ...checkout(def)])), readText, serves: [] });
  assert.equal(both.dir, proj);
  assert.deepEqual(both.others, [def]);
  // the setting always wins
  assert.equal(S.findInstallations({ configured: "D:\\Corvin", platform: "win32", env, home, probe: winProbe(files), readText, serves: [] }).dir, "D:\\Corvin");
  // nothing installed: the default folder
  const none = S.findInstallations({ platform: "win32", env, home, probe: winProbe(new Set()), readText: () => { throw new Error("x"); }, serves: [] });
  assert.equal(none.dir, def);
  // a developer venv on PATH whose checkout is the only one: that checkout, not a fresh clone
  const venv = `${proj}\\.venv\\Scripts\\corvinos-serve.exe`;
  const dev = S.findInstallations({ platform: "win32", env, home, probe: winProbe(new Set(checkout(proj))), readText: () => { throw new Error("x"); }, serves: [venv] });
  assert.equal(dev.dir, proj);
});

test("the uv receipt is read in both TOML string forms", () => {
  assert.equal(S.parseToolReceipt('editable = "C:\\\\Users\\\\a b\\\\CorvinOS"'), "C:\\Users\\a b\\CorvinOS");
  assert.equal(S.parseToolReceipt("editable = '/home/x/CorvinOS'"), "/home/x/CorvinOS");
  assert.equal(S.parseToolReceipt('name = "corvinos"'), "");
  // what uv really writes on Windows (a runner, 2026-12-30): forward slashes - the installation found uses the platform separator
  const home = "C:\\Users\\runneradmin";
  const i = S.findInstallations({ platform: "win32", env: { APPDATA: `${home}\\AppData\\Roaming`, PATH: "" }, home, serves: [],
    probe: winProbe(new Set(checkout(`${home}\\CorvinOS`))), readText: () => 'requirements = [{ name = "corvinos", extras = ["browser"], editable = "C:/Users/runneradmin/CorvinOS" }]' });
  assert.equal(i.dir, `${home}\\CorvinOS`);
  assert.equal(i.toolCheckout, `${home}\\CorvinOS`);
});

test("a failed installer run names its cause: a Group Policy that forbids scripts, the network, a full disk, a lock", () => {
  assert.match(S.installFailureCause("& : File C:\\x\\install.ps1 cannot be loaded because running scripts is disabled on this system."), /does not allow PowerShell scripts.*does not work around it/);
  assert.match(S.installFailureCause("fatal: unable to access 'https://github.com/...': Could not resolve host"), /network/);
  assert.match(S.installFailureCause("There is not enough space on the disk."), /disk is full/);
  assert.match(S.installFailureCause("error: failed to remove directory ...: Access is denied. (os error 5)"), /locked/);
  assert.equal(S.installFailureCause("all fine"), "");
  assert.equal(S.logTail("**********************\nWindows PowerShell transcript start\nStart time: 1\n\nline a\nline b\n\n"), "line a\nline b");
});

test("the program on the port: parsed from both platforms' output, and said by name", () => {
  const w = S.parsePortOwner("pid=4242\nname=node.exe\npath=C:\\Program Files\\nodejs\\node.exe\ncmd=node -e x", "win32");
  assert.deepEqual([w.pid, w.name, w.corvin], [4242, "node.exe", false]);
  assert.match(S.portHeldSentence(w, 8765), /^Port 8765 is in use by node\.exe \(PID 4242, C:\\Program Files\\nodejs\\node\.exe\), which is not a CorvinOS console/);
  assert.equal(S.parsePortOwner("", "win32"), null);
  assert.equal(S.parsePortOwner("pid=7\nname=corvinos-serve.exe\npath=\ncmd=", "win32").corvin, true);
  assert.deepEqual(S.parsePortOwner("p99\ncnode\nn127.0.0.1:8765", "linux"), { pid: 99, name: "node", path: "", cmd: "", corvin: false });
  assert.equal(S.portOwnerCommand(8765, "win32").args.at(-1).includes("-LocalPort 8765"), true);
});

test("PowerShell 7 only: the installer runs in pwsh", () => {
  assert.equal(S.windowsShell((n) => (n === "powershell" ? "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" : null)), "powershell.exe");
  assert.equal(S.windowsShell((n) => (n === "pwsh" ? "C:\\Program Files\\PowerShell\\7\\pwsh.exe" : null)), "C:\\Program Files\\PowerShell\\7\\pwsh.exe");
  assert.equal(S.installPlan({ dir: "C:\\c", platform: "win32", probe: { exists: () => false, isEmptyDir: () => true }, psShell: "C:\\p\\pwsh.exe" }).shell, "C:\\p\\pwsh.exe");
  assert.equal(S.installPlan({ dir: "C:\\c", platform: "win32", probe: { exists: () => false, isEmptyDir: () => true } }).shell, "powershell.exe");
});

test("the diagnostics report holds the facts and no personal data or secrets", () => {
  const home = "C:\\Users\\Sjurk Example";
  const text = S.diagnosticsReport({
    reason: "test", platform: "win32", elevated: false, base: "http://127.0.0.1:8765",
    probe: { state: "down", kind: "not_a_console", status: 404 },
    portOwner: { pid: 1, name: "node.exe", path: `${home}\\node.exe`, corvin: false },
    installations: { dir: `${home}\\projects\\CorvinOS`, why: "w", toolCheckout: `${home}\\projects\\CorvinOS`, serves: [], checkouts: [{ dir: `${home}\\CorvinOS`, from: ["default folder"] }], others: [`${home}\\CorvinOS`] },
    record: { attempts: 1, phase: "failed" }, startTrail: ["WMI via powershell.exe: refused (ReturnValue 2, access denied)"],
    startLog: "Traceback: token=abcdef123456 sk-ant-api03-SECRETSECRETSECRET user sjurk.example@mail.de from 192.168.1.20 at C:/Users/Sjurk Example/x on SJURK-PC",
    installLog: "Authorization: Bearer abcdefghijklmnop\nghp_ABCDEFGHIJKLMNOPQRSTUVWX",
  }, { now: NOW, home, user: "Sjurk", host: "SJURK-PC" });
  for (const leak of ["Sjurk", "sjurk", "abcdef123456", "SECRETSECRET", "@mail.de", "192.168.1.20", "abcdefghijklmnop", "ghp_ABC", "SJURK-PC"]) {
    assert.ok(!text.includes(leak), `"${leak}" must not be in the report:\n${text}`);
  }
  assert.match(text, /<home>\\projects\\CorvinOS/);
  assert.match(text, /2 CorvinOS installations exist/);
  assert.match(text, /ReturnValue 2, access denied/);
  assert.match(text, /127\.0\.0\.1:8765/, "loopback stays");
  assert.match(text, /node\.exe PID 1 \(not CorvinOS\)/);
  const dir = mkdtempSync(join(tmpdir(), "diag-"));
  assert.equal(S.writeDiagnostics(dir, text), join(dir, S.DIAGNOSTICS_FILE));
});
