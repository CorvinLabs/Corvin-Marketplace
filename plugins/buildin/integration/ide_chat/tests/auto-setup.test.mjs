// The automatic setup (docs/ADR-0011): the decision of what the IDE does on its own when it starts and no console answers (autoSetupPlan,
// every branch), the sentences of the card (autoSetupHint), the per-user folder, and the lock and attempt record shared by every window and
// both IDEs - driven on real files in a temporary folder.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, readdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import {
  autoSetupPlan, autoSetupHint, workspaceOverlap, autoStateDir, autoLockHeld, acquireAutoLock, releaseAutoLock, readAutoLock, readAutoState, writeAutoState,
  installFolderProblem, pidAlive, AUTO_RETRY_MINUTES, AUTO_LOCK_STALE_MINUTES, AUTO_LOCK_FILE,
} from "../shared/client/setup.mjs";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const base = { serve: null, git: "/usr/bin/git", now: NOW };

// ---- the decision --------------------------------------------------------------------------------------------------------------------
test("a running console: nothing to do (a second activation starts nothing), also on Retry and with the setting off", () => {
  for (const extra of [{}, { manual: true }, { enabled: false }, { serve: "/x/corvinos-serve" }]) {
    assert.deepEqual(autoSetupPlan({ ...base, ...extra, consoleUp: true }), { action: "none", reason: "running" });
  }
});
test("installed, not running: started (corvinos-serve), no question", () =>
  assert.deepEqual(autoSetupPlan({ ...base, serve: "/x/corvinos-serve" }), { action: "start", reason: "installed-not-running" }));
test("a start that did not bring the console up moves on to the installer (it repairs)", () =>
  assert.deepEqual(autoSetupPlan({ ...base, serve: "/x/corvinos-serve", triedStart: true }), { action: "install", reason: "start-did-not-help" }));
test("nothing installed: installed, no question", () =>
  assert.deepEqual(autoSetupPlan(base), { action: "install", reason: "not-installed" }));
test("git missing: blocked, said out loud, nothing runs", () =>
  assert.deepEqual(autoSetupPlan({ ...base, git: null }), { action: "blocked", reason: "git-missing" }));
test("the install folder exists and is not a checkout: blocked, it is never touched", () =>
  assert.deepEqual(autoSetupPlan({ ...base, folderProblem: "/home/a/CorvinOS exists and is not a CorvinOS checkout." }), { action: "blocked", reason: "folder-refused" }));
test("an installed CorvinOS is started even when the folder setting points at a foreign folder (the folder is only needed to install)", () =>
  assert.equal(autoSetupPlan({ ...base, serve: "/x/corvinos-serve", folderProblem: "x" }).action, "start"));
test("the setting off: nothing on its own; Retry takes the confirmed path (ask)", () => {
  assert.deepEqual(autoSetupPlan({ ...base, enabled: false }), { action: "none", reason: "disabled" });
  assert.deepEqual(autoSetupPlan({ ...base, enabled: false, manual: true }), { action: "ask", reason: "disabled" });
});
test("an untrusted workspace and a remote window: nothing unasked; Retry asks", () => {
  assert.deepEqual(autoSetupPlan({ ...base, trusted: false }), { action: "none", reason: "untrusted-workspace" });
  assert.deepEqual(autoSetupPlan({ ...base, remote: true }), { action: "none", reason: "remote-window" });
  assert.deepEqual(autoSetupPlan({ ...base, trusted: false, manual: true }), { action: "ask", reason: "untrusted-workspace" });
  assert.deepEqual(autoSetupPlan({ ...base, remote: true, manual: true }), { action: "ask", reason: "remote-window" });
});
test("another window or the other IDE runs a setup (the lock): no second run, also not on Retry", () => {
  assert.deepEqual(autoSetupPlan({ ...base, lockHeld: true }), { action: "none", reason: "attempt-in-progress" });
  assert.deepEqual(autoSetupPlan({ ...base, lockHeld: true, manual: true }), { action: "none", reason: "attempt-in-progress" });
});
test("after a failed automatic attempt the next automatic one waits an hour; Retry does not wait", () => {
  const recent = { attempts: 1, lastAttemptAt: NOW - 59 * MIN, lastError: "x" };
  assert.deepEqual(autoSetupPlan({ ...base, state: recent }), { action: "none", reason: "backoff" });
  assert.equal(autoSetupPlan({ ...base, state: { ...recent, lastAttemptAt: NOW - AUTO_RETRY_MINUTES * MIN } }).action, "install");
  assert.equal(autoSetupPlan({ ...base, state: recent, manual: true }).action, "install");
  // the second round of one run (its start did not help) is the same attempt, not a new one held back by the limit
  assert.equal(autoSetupPlan({ ...base, serve: "/x/corvinos-serve", state: { ...recent, lastAttemptAt: NOW }, triedStart: true }).action, "install");
  // any number of attempts: still at most one an hour, never given up for good
  assert.equal(autoSetupPlan({ ...base, state: { attempts: 40, lastAttemptAt: NOW - 61 * MIN } }).action, "install");
});
test("the order: setting, trust, remote and lock come before the record and before what is installed", () => {
  assert.equal(autoSetupPlan({ ...base, enabled: false, trusted: false, remote: true, lockHeld: true }).reason, "disabled");
  assert.equal(autoSetupPlan({ ...base, trusted: false, remote: true, lockHeld: true }).reason, "untrusted-workspace");
  assert.equal(autoSetupPlan({ ...base, remote: true, lockHeld: true, git: null }).reason, "remote-window");
  assert.equal(autoSetupPlan({ ...base, lockHeld: true, git: null, state: { attempts: 1, lastAttemptAt: NOW } }).reason, "attempt-in-progress");
  assert.equal(autoSetupPlan({ ...base, git: null, state: { attempts: 1, lastAttemptAt: NOW } }).reason, "backoff");
});

// ---- the sentences ---------------------------------------------------------------------------------------------------------------------
test("a scheduled retry (the window's own follow-up of a failed attempt) is not held back by the hourly limit; a new start of the IDE still is", () => {
  const recent = { attempts: 1, lastAttemptAt: NOW - 30_000 };
  const base2 = { ...base, state: recent, now: NOW };
  assert.deepEqual(autoSetupPlan({ ...base2 }), { action: "none", reason: "backoff" }, "a new start within the hour waits");
  assert.deepEqual(autoSetupPlan({ ...base2, scheduledRetry: true }), { action: "install", reason: "not-installed" }, "the window's own retry does not");
  assert.deepEqual(autoSetupPlan({ ...base2, scheduledRetry: true, git: null }), { action: "blocked", reason: "git-missing" }, "it still stops where only the person can help");
  assert.deepEqual(autoSetupPlan({ ...base2, scheduledRetry: true, trusted: false, workspaceOverlap: true }), { action: "none", reason: "untrusted-workspace" }, "and never where nothing may run unasked");
});

test("the card's sentences: each plan that runs nothing names why and what happens next (no Retry button); the hourly limit names the last error and the wait", () => {
  for (const reason of ["untrusted-workspace", "remote-window"]) assert.match(autoSetupHint({ reason }).hint, /not installed or started from it automatically.*Set CorvinOS up now.*\(an installation asks first\)/);
  assert.match(autoSetupHint({ reason: "attempt-in-progress" }).hint, /another IDE window/);
  assert.match(autoSetupHint({ reason: "no-lock" }).hint, /cannot write its lock.*does not run on its own.*Set CorvinOS up now/);
  const b = autoSetupHint({ reason: "backoff" }, { lastError: "The installer stopped with exit code 1", now: NOW, lastAttemptAt: NOW - 20 * MIN });
  assert.deepEqual(b, { hint: "The automatic setup did not succeed. The installer stopped with exit code 1. It tries again by itself in about 40 min.", kind: "run" });
  assert.match(autoSetupHint({ reason: "backoff" }, { now: NOW, lastAttemptAt: NOW }).hint, /did not succeed\. The console did not come up\. It tries again by itself in about 60 min/);
  assert.deepEqual(autoSetupHint({ reason: "git-missing" }), { hint: "Installing needs git. Install git; CorvinOS notices it within half a minute and goes on by itself.", kind: "precheck" });
  assert.deepEqual(autoSetupHint({ reason: "folder-refused" }, { folderProblem: "F" }), { hint: "F", kind: "precheck" });
  for (const reason of ["running", "disabled", "installed-not-running", "not-installed"]) assert.equal(autoSetupHint({ reason }), null);
  // no sentence names a Start button: there is none (ADR-0011)
  for (const reason of ["untrusted-workspace", "remote-window", "attempt-in-progress", "backoff", "git-missing"]) assert.doesNotMatch(autoSetupHint({ reason }, { now: NOW }).hint, /Start CorvinOS/);
});

// ---- the per-user folder ------------------------------------------------------------------------------------------------------------
test("the per-user folder: LOCALAPPDATA on Windows, Application Support on macOS, XDG_STATE_HOME (absolute) or ~/.local/state elsewhere", () => {
  assert.equal(autoStateDir({ platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\a b\\AppData\\Local" }, home: "C:\\Users\\a b" }), "C:\\Users\\a b\\AppData\\Local\\corvinos-ide");
  assert.equal(autoStateDir({ platform: "win32", env: {}, home: "C:\\Users\\a" }), "C:\\Users\\a\\AppData\\Local\\corvinos-ide");
  assert.equal(autoStateDir({ platform: "darwin", env: {}, home: "/Users/a b" }), "/Users/a b/Library/Application Support/corvinos-ide");
  assert.equal(autoStateDir({ platform: "linux", env: { XDG_STATE_HOME: "/s" }, home: "/home/a" }), "/s/corvinos-ide");
  assert.equal(autoStateDir({ platform: "linux", env: { XDG_STATE_HOME: "rel" }, home: "/home/a" }), "/home/a/.local/state/corvinos-ide");
  assert.equal(autoStateDir({ platform: "linux", env: {}, home: "" }), "");
  // never CorvinOS's own runtime folder
  for (const platform of ["linux", "darwin", "win32"]) assert.doesNotMatch(autoStateDir({ platform, env: {}, home: "/h" }), /\.corvin([\\/]|$)/);
});

// ---- the lock and the record on real files -------------------------------------------------------------------------------------------
const tmp = () => mkdtempSync(join(tmpdir(), "corvin-auto-"));

test("the lock: exclusive - of two takers only one gets it; it is given back only by its holder", () => {
  const dir = join(tmp(), "state");
  try {
    const a = acquireAutoLock(dir, { pid: process.pid, host: "vscode", now: NOW, alive: () => true });
    assert.equal(a.ok, true);
    assert.equal(statSync(dir).mode & 0o777, 0o700, "the folder is the person's own");
    assert.equal(statSync(join(dir, AUTO_LOCK_FILE)).mode & 0o777, 0o600);
    const b = acquireAutoLock(dir, { pid: process.pid, host: "jetbrains", now: NOW + MIN, alive: () => true });
    assert.equal(b.ok, false);
    assert.equal(b.info.token, a.info.token, "the second taker learns who holds it");
    assert.equal(autoLockHeld(readAutoLock(dir), NOW + MIN, () => true), true);
    releaseAutoLock(dir, b.info && { ...b.info, token: "not-mine" });
    assert.ok(existsSync(join(dir, AUTO_LOCK_FILE)), "a foreign token gives nothing back");
    releaseAutoLock(dir, a.info);
    assert.ok(!existsSync(join(dir, AUTO_LOCK_FILE)));
    assert.equal(acquireAutoLock(dir, { now: NOW, alive: () => true }).ok, true, "free again");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a stale lock is taken over: its holder ended (PID gone), it is older than the limit, or it is unreadable; a live one never", () => {
  const dir = tmp();
  try {
    const write = (o) => writeFileSync(join(dir, AUTO_LOCK_FILE), typeof o === "string" ? o : JSON.stringify(o));
    write({ pid: 4242, host: "jetbrains", startedAt: NOW - MIN, token: "t1" });
    assert.equal(acquireAutoLock(dir, { now: NOW, alive: () => true }).ok, false, "a live holder keeps it");
    assert.equal(acquireAutoLock(dir, { now: NOW, alive: (p) => p !== 4242 }).ok, true, "its holder ended");
    write({ pid: 4242, startedAt: NOW - AUTO_LOCK_STALE_MINUTES * MIN, token: "t2" });
    assert.equal(acquireAutoLock(dir, { now: NOW, alive: () => true }).ok, true, "older than the limit");
    write("{not json");
    assert.equal(acquireAutoLock(dir, { now: NOW, alive: () => true }).ok, true, "unreadable");
    write({ pid: 1, startedAt: NOW + 10 * MIN, token: "t3" });
    assert.equal(acquireAutoLock(dir, { now: NOW, alive: () => true }).ok, true, "dated in the future: not trusted");
    assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".stale")), [], "nothing is left beside it");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a lock that is a link is never followed or trusted", { skip: process.platform === "win32" && "symlinks need rights on Windows" }, () => {
  const dir = tmp();
  try {
    writeFileSync(join(dir, "elsewhere"), JSON.stringify({ pid: process.pid, startedAt: NOW, token: "x" }));
    symlinkSync(join(dir, "elsewhere"), join(dir, AUTO_LOCK_FILE));
    assert.equal(readAutoLock(dir), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("pidAlive: this process lives, a process that ended does not, nonsense is not a process", async () => {
  assert.equal(pidAlive(process.pid), true);
  const child = spawn(process.execPath, ["-e", ""]);
  await new Promise((r) => child.on("exit", r));
  assert.equal(pidAlive(child.pid), false);
  for (const v of [0, -1, "x", null, 1.5]) assert.equal(pidAlive(v), false);
});

test("two processes take the lock at the same moment: exactly one gets it", async () => {
  const dir = tmp();
  try {
    const url = new URL("../shared/client/setup.mjs", import.meta.url).href;
    // each taker stays alive a moment (a holder that ended leaves a stale lock, which the next one may rightly take)
    const code = `import(${JSON.stringify(url)}).then((m) => { const r = m.acquireAutoLock(${JSON.stringify(dir)}, { host: "race" }); process.stdout.write(r.ok ? "1" : "0"); setTimeout(() => {}, 3000); });`;
    const runs = Array.from({ length: 8 }, () => new Promise((resolve) => {
      const c = spawn(process.execPath, ["-e", code]);
      let out = "";
      c.stdout.on("data", (d) => { out += d; });
      c.on("exit", () => resolve(out));
    }));
    const got = await Promise.all(runs);
    assert.equal(got.filter((x) => x === "1").length, 1, `results: ${got.join(",")}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the attempt record: written atomically, read back, removed on success; junk reads as none", () => {
  const dir = join(tmp(), "s");
  try {
    assert.deepEqual(readAutoState(dir), {});
    writeAutoState(dir, { attempts: 2, lastAttemptAt: NOW, lastError: "e".repeat(5000) });
    const st = readAutoState(dir);
    assert.equal(st.attempts, 2);
    assert.equal(st.lastAttemptAt, NOW);
    assert.equal(st.lastError.length, 2000);
    assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".tmp")), []);
    writeAutoState(dir, null);
    assert.deepEqual(readAutoState(dir), {});
    writeFileSync(join(dir, "auto-setup.json"), "[1,2]");
    assert.deepEqual(readAutoState(dir), {});
    assert.equal(JSON.parse(readFileSync(join(dir, "auto-setup.json"), "utf8")).length, 2, "reading changes nothing");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("installFolderProblem: a missing folder is usable; a foreign folder or a relative path is refused with installPlan's sentence", () => {
  const root = tmp();
  try {
    assert.equal(installFolderProblem({ dir: join(root, "missing"), platform: "linux" }), "");
    const occ = join(root, "occupied");
    mkdirSync(occ);
    writeFileSync(join(occ, "notes.txt"), "mine");
    assert.match(installFolderProblem({ dir: occ, platform: "linux" }), /exists and is not a CorvinOS checkout/);
    assert.match(installFolderProblem({ dir: "relative/path", platform: "linux" }), /absolute path/);
    assert.equal(readFileSync(join(occ, "notes.txt"), "utf8"), "mine", "nothing in it was touched");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- the JetBrains host follows the same rules (source pins; its behaviour is run by jetbrains/test.sh: PrintPlans, AutoSetupE2E) -----
test("JetBrains: the setup card's message runs the shared decision, no startCorvin message, the first offline state starts it, the settings and the startup activity exist", async () => {
  const { readFileSync: read } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const jb = (f) => read(fileURLToPath(new URL(`../jetbrains/src/main/${f}`, import.meta.url)), "utf8");
  const panel = jb("java/com/corvinlabs/corvinos/chat/ChatPanel.java");
  assert.doesNotMatch(panel, /case "startCorvin"/, "the webview has no Start button and sends no startCorvin");
  assert.match(panel, /case "installCorvin" -> \{[\s\S]*?repairCorvin\(\);[\s\S]*?setupNow\(\);/);
  assert.match(panel, /if \(!autoChecked\) \{\s*autoChecked = true;\s*if \(unreachable\) \{\s*pool\("Setting up CorvinOS", \(\) -> autoSetup\(false\)\);/);
  assert.match(panel, /CorvinSetup\.autoSetupPlan\(new CorvinSetup\.AutoFacts\(CorvinSettings\.get\(\)\.data\(\)\.autoInstall, manual, projectTrusted\(project\),\s*remoteWindow\(\)/);
  assert.match(panel, /CorvinSetup\.acquireAutoLock\(stateDir, ProcessHandle\.current\(\)\.pid\(\), "jetbrains"/);
  assert.match(panel, /withClaudeCode = claudeMissing && !win && !repair;/, "Claude Code comes along when it is missing (not on Windows)");
  assert.match(panel, /s\.addProperty\("autoInstall", d\.autoInstall\);/);
  assert.match(jb("java/com/corvinlabs/corvinos/chat/CorvinSettings.java"), /public boolean autoInstall = true;/);
  assert.match(jb("java/com/corvinlabs/corvinos/chat/CorvinSettingsConfigurable.java"), /autoInstall\.isSelected\(\) != d\.autoInstall/);
  const xml = jb("resources/META-INF/plugin.xml");
  assert.match(xml, /<postStartupActivity implementation="com\.corvinlabs\.corvinos\.chat\.CorvinAutoStart"\/>/);
  assert.match(xml, /<notificationGroup id="CorvinOS Setup" displayType="BALLOON"\/>/);
  assert.doesNotMatch(xml.replace(/<change-notes>[\s\S]*<\/change-notes>/, ""), /Start CorvinOS/);
});

test("VS Code: no startCorvin message, the setting is machine-scoped and on by default, the old setting is deprecated, the webview has no Start button", async () => {
  const { readFileSync: read } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const f = (p) => read(fileURLToPath(new URL(`../${p}`, import.meta.url)), "utf8");
  assert.doesNotMatch(f("vscode/src/extension.js"), /case "startCorvin"/);
  const conf = JSON.parse(f("vscode/package.json")).contributes.configuration;
  const props = Object.assign({}, ...[conf].flat().map((c) => c.properties));
  assert.equal(props["corvinos.install.auto"].default, true);
  assert.equal(props["corvinos.install.auto"].scope, "machine");
  assert.ok(props["corvinos.autoInstall"].markdownDeprecationMessage);
  for (const p of ["shared/webview/chat.html.tpl", "shared/webview/chat.js", "vscode/media/chat.html", "jetbrains/src/main/resources/webview/chat.html"]) {
    assert.doesNotMatch(f(p), /setup-start|startCorvin/, p);
  }
  // the protocol names it only as removed
  const proto = f("docs/PROTOCOL.md");
  assert.match(proto, /no `startCorvin` message/);
  for (const line of proto.split("\n").filter((l) => l.includes("startCorvin"))) assert.match(line, /removed|no `startCorvin`/, line);
});

// ---- Workspace Trust (docs/ADR-0013): what runs is not the workspace's, unless it lives inside a folder that was opened ----------------------
test("untrusted workspace, no overlap: the setup is decided as in a trusted one; the strict default (the Java mirror) is unchanged", () => {
  assert.equal(autoSetupPlan({ ...base, trusted: false }).reason, "untrusted-workspace", "no overlap fact given: strict, as before 0.6.5");
  for (const trusted of [true, false]) {
    assert.deepEqual(autoSetupPlan({ ...base, trusted, workspaceOverlap: false }), { action: "install", reason: "not-installed" }, `trusted ${trusted}`);
    assert.equal(autoSetupPlan({ ...base, trusted, workspaceOverlap: false, serve: "/x/corvinos-serve" }).action, "start");
    assert.equal(autoSetupPlan({ ...base, trusted, workspaceOverlap: false, manual: true }).action, "install", "Retry runs, it does not ask");
  }
  assert.deepEqual(autoSetupPlan({ ...base, trusted: false, workspaceOverlap: true, manual: true }), { action: "ask", reason: "untrusted-workspace" });
  // the other gates still bind an untrusted window
  assert.equal(autoSetupPlan({ ...base, trusted: false, workspaceOverlap: false, remote: true }).reason, "remote-window");
  assert.equal(autoSetupPlan({ ...base, trusted: false, workspaceOverlap: false, enabled: false }).reason, "disabled");
  assert.equal(autoSetupPlan({ ...base, trusted: false, workspaceOverlap: false, git: null }).reason, "git-missing");
});

test("workspaceOverlap: only code INSIDE an opened folder counts; real paths, no trailing separator, Windows without case", () => {
  const ov = (o) => workspaceOverlap({ platform: "linux", ...o });
  assert.equal(ov({ folders: ["/home/u/projects/t"], paths: ["/home/u/CorvinOS", "/home/u/.local/bin/corvinos-serve", "/usr/bin/git"] }), null, "an unrelated project");
  assert.equal(ov({ folders: ["/home/u"], paths: ["/home/u/CorvinOS"] }), "/home/u/CorvinOS", "the install folder is inside the opened one");
  assert.equal(ov({ folders: ["/home/u/CorvinOS"], paths: ["/home/u/CorvinOS"] }), "/home/u/CorvinOS", "the opened folder IS the install folder");
  assert.equal(ov({ folders: ["/home/u/CorvinOS/docs"], paths: ["/home/u/CorvinOS"] }), null, "the opened folder is inside the install folder: what runs is not in what was opened");
  assert.equal(ov({ folders: ["/home/u/proj/"], paths: ["/home/u/proj/bin/corvinos-serve"] }), "/home/u/proj/bin/corvinos-serve", "a trailing separator does not hide it");
  assert.equal(ov({ folders: ["/home/u/proj"], paths: ["/home/u/project-two/x"] }), null, "a sibling whose name starts the same is not inside");
  assert.equal(ov({ folders: ["/a"], paths: [null, "", undefined] }), null);
  assert.equal(ov({ folders: [], paths: ["/a"] }), null);
  // links are resolved by the caller's realpath
  assert.equal(ov({ folders: ["/link"], paths: ["/real/serve"], realpath: (p) => (p === "/link" ? "/real" : p) }), "/real/serve");
  const win = (o) => workspaceOverlap({ platform: "win32", ...o });
  assert.equal(win({ folders: ["C:\\Users\\Ann"], paths: ["c:/users/ann/CorvinOS"] }), "c:/users/ann/CorvinOS", "drive letter case and separators are not another folder");
  assert.equal(win({ folders: ["C:\\Users\\Ann\\proj"], paths: ["C:\\Users\\Ann\\CorvinOS"] }), null);
});
