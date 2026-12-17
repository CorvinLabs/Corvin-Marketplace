// 0.5.5, from a field report on Windows: an uninstall that ran while the console was running deleted the console's web interface under it
// (the API kept answering, /console/ was 404), and the extension only said "Restart without API-only mode"; on Windows it recommended
// scripts/console-deploy.sh; a re-run of the installer left an existing checkout on its old state; and a console the boot tripwire refused
// (chain_replaced, leftovers of an earlier install) ended in a bare exit code 3. This file proves each fix through the real boundaries:
// the console-readiness verdict against real HTTP servers, the install plans EXECUTED with a real git against a local "GitHub" (sh, dash,
// bash and, where available, PowerShell), the end of a run read from its real log file, and the VS Code host driven against a fake console.
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { installPlan, installDialog, installEnded, chainRefused, uninstallCommand, installLogSources, readRunLog, REPO_URL } = await import("../shared/client/setup.mjs");
const { classifyConsole, probeConsole, REPAIRABLE } = await import("../shared/client/console-ready.mjs");
const M = (() => {
  const box = {};
  new Function("window", readFileSync(join(root, "shared/webview/onboard-model.js"), "utf8"))(box);
  return box.CorvinOnboardModel;
})();
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const SHELLS = ["/bin/sh", "/usr/bin/dash", "/usr/bin/bash"].filter((s) => existsSync(s));
const isWin = process.platform === "win32";
const hasGit = existsSync("/usr/bin/git");
const PWSH = ["/tmp/install-audit/pwsh/pwsh", ...(process.env.PWSH ? [process.env.PWSH] : [])].find((p) => existsSync(p));
// The parse check also runs on Windows, with its own Windows PowerShell 5.1 (as the install-plan parse test does since 0.5.5).
const PWSH_PARSE = PWSH ?? (isWin ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")].find((p) => existsSync(p)) : undefined);

// ---- 1. the web interface is missing: Repair CorvinOS, platform-correct next steps ------------------------------------------------------

const CASES = [
  ["api-only 404", { status: 200 }, null, { status: 404, contentType: "application/json" }],
  ["build failed 503", { status: 200 }, null, { status: 503, contentType: "text/html" }],
  ["page 500", { status: 200 }, null, { status: 500, contentType: "text/html" }],
  ["not mounted", { status: 404 }, { status: 200 }, null],
  ["page timeout", { status: 200 }, null, { status: null }],
  ["json page", { status: 200 }, null, { status: 200, contentType: "application/json" }],
];

test("Windows: no next step names a .sh script, journalctl or systemctl; Linux keeps its own commands", () => {
  for (const repair of [false, true]) {
    for (const [name, health, gateway, page] of CASES) {
      const w = classifyConsole({ health, gateway, page, platform: "win32", repair });
      assert.equal(w.state, "ui_unavailable", name);
      assert.doesNotMatch(w.next, /\.sh\b|journalctl|systemctl|corvin-webui/, `${name} (repair ${repair}): ${w.next}`);
      const mac = classifyConsole({ health, gateway, page, platform: "darwin", repair });
      assert.doesNotMatch(mac.next, /journalctl|systemctl/, `${name} on macOS: ${mac.next}`);
    }
  }
  const win404 = classifyConsole({ health: { status: 200 }, page: { status: 404 }, platform: "win32" });
  assert.match(win404.next, /install\.ps1 -Repair in the CorvinOS folder/);
  const win503 = classifyConsole({ health: { status: 200 }, page: { status: 503 }, platform: "win32" });
  assert.match(win503.next, /install\.ps1 -Repair/);
  const linux503 = classifyConsole({ health: { status: 200 }, page: { status: 503 }, platform: "linux" });
  assert.match(linux503.next, /scripts\/console-deploy\.sh/);
  const linuxNotMounted = classifyConsole({ health: { status: 404 }, gateway: { status: 200 }, platform: "linux" });
  assert.match(linuxNotMounted.next, /journalctl --user -u corvin-webui \| grep 'failed to import'/);
});

test("the 404 reason names the uninstall case; Repair CorvinOS is offered only for what a repair can fix, and only when the host can run it", () => {
  const v = classifyConsole({ health: { status: 200 }, page: { status: 404 }, platform: "win32", repair: true });
  assert.match(v.reason, /web interface files are missing \(an uninstall or a cleanup removed them while the console ran\)/);
  assert.equal(v.repair, true);
  assert.match(v.next, /^Press Repair CorvinOS: it runs the CorvinOS installer again in repair mode/);
  assert.doesNotMatch(v.next, /running|is ready/i, "never says running or ready in this state");
  for (const [name, health, gateway, page] of CASES) {
    const kind = classifyConsole({ health, gateway, page, platform: "linux" }).kind;
    const withRepair = classifyConsole({ health, gateway, page, platform: "linux", repair: true });
    assert.equal(withRepair.repair, REPAIRABLE.includes(kind), name);
    assert.equal(classifyConsole({ health, gateway, page, platform: "linux", repair: false }).repair, false, `${name}: no checkout, no Repair`);
  }
  assert.equal(classifyConsole({ health: { status: 200 }, page: { status: 200, contentType: "text/html" }, repair: true }).repair, false, "ready: nothing to repair");
  assert.equal(classifyConsole({ health: { status: null }, repair: true }).state, "down");
});

async function fakeConsole(mode) {
  const state = { mode };
  const s = http.createServer((q, r) => {
    const m = state.mode;
    if (q.url === "/v1/console/healthz") { r.writeHead(m === "down-api" ? 404 : 200, { "content-type": "application/json" }); r.end("{}"); return; }
    if (q.url === "/healthz") { r.writeHead(200); r.end("ok"); return; }
    if (q.url === "/console/") {
      if (m === "ready") { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); r.end("<!doctype html><title>Corvin</title>"); return; }
      r.writeHead(404, { "content-type": "application/json" }); r.end('{"detail":"Not Found"}'); return;
    }
    r.writeHead(404); r.end("{}");
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return { state, base: `http://127.0.0.1:${s.address().port}`, close: () => new Promise((r) => s.close(r)) };
}

test("probeConsole against a real console whose web interface files were deleted: page_missing with Repair, then ready once it serves", async () => {
  const c = await fakeConsole("ui-missing");
  try {
    const v = await probeConsole(c.base, { platform: "win32", repair: true });
    assert.equal(v.state, "ui_unavailable");
    assert.equal(v.kind, "page_missing");
    assert.equal(v.repair, true);
    assert.doesNotMatch(v.next, /\.sh\b|journalctl/);
    const noRepair = await probeConsole(c.base, { platform: "win32", repair: false });
    assert.equal(noRepair.repair, false);
    c.state.mode = "ready";
    const r = await probeConsole(c.base, { platform: "win32", repair: true });
    assert.equal(r.state, "ready");
    assert.equal(r.repair, false);
  } finally { await c.close(); }
});

test("the view: Repair CorvinOS + Retry while the web interface is missing; a repair run is never 'ready', its failure is said", () => {
  const ui = classifyConsole({ health: { status: 200 }, page: { status: 404 }, platform: "win32", repair: true });
  for (const conn of ["connected", "offline", "connecting"]) {
    const v = M.onboardingView({ setup: null, conn, consoleUi: ui, ran: false });
    assert.deepEqual(v.actions.map((a) => a.id), ["repair", "retry"], conn);
    assert.equal(v.actions[0].label, "Repair CorvinOS");
    assert.ok(v.actions[0].primary);
    assert.doesNotMatch(v.title + v.text, /is ready|is running/, conn);
    assert.ok(!v.actions.some((a) => a.id === "start"), "no second console is started on a port that answers");
  }
  const plain = M.onboardingView({ setup: null, conn: "connected", consoleUi: { ...ui, repair: false } });
  assert.deepEqual(plain.actions.map((a) => a.id), ["retry"]);
  // the repair runs (the chat may be connected: the API answered all along)
  const running = { busy: "installing", repair: true, terminal: "CorvinOS repair", place: "terminal", startedAt: Date.now() - 1000, progress: { checkout: true, serve: true } };
  const r = M.onboardingView({ setup: running, conn: "connected", consoleUi: ui, ran: true });
  assert.equal(r.title, "Repairing CorvinOS");
  assert.equal(r.done, false);
  assert.ok(!r.actions.some((a) => a.id === "dismiss"));
  assert.ok(r.actions.some((a) => a.id === "show"), "the terminal can be brought up");
  assert.equal(r.steps.find((x) => x.id === "install").state, "active");
  assert.match(r.steps.find((x) => x.id === "install").detail, /repair mode/);
  // it ended without bringing the web interface back: the run's own sentence is shown with the verdict
  const failed = { repair: true, hint: "The installer stopped with exit code 1. The terminal says why (git, network, proxy, disk); fix that, then press Repair again.", terminal: "CorvinOS repair", place: "terminal" };
  const f = M.onboardingView({ setup: failed, conn: "connected", consoleUi: ui });
  assert.match(f.text, /press Repair again/);
  assert.deepEqual(f.actions.map((a) => a.id), ["repair", "retry", "show"]);
});

test("the chat page keeps the host's repair flag and a long next step (it used to cut it at 400 characters)", () => {
  const src = readFileSync(join(root, "shared/webview/chat.js"), "utf8");
  assert.match(src, /next: String\(u\.next \|\| ""\)\.slice\(0, 900\), repair: u\.repair === true/);
  let longest = 0;
  for (const platform of ["linux", "darwin", "win32"]) {
    for (const [, health, gateway, page] of CASES) longest = Math.max(longest, classifyConsole({ health, gateway, page, platform, repair: true }).next.length);
  }
  assert.ok(longest <= 900, `every next step reaches the view whole (${longest})`);
});

// ---- 2. Repair runs the installer in repair mode through the same plan -------------------------------------------------------------------

const table = (files) => ({ exists: (p) => files.includes(p), isEmptyDir: () => false });
const coPosix = table(["/v/co/install.sh", "/v/co/pyproject.toml", "/v/co/.corvin_repo", "/v/co/.git"]);
const coWin = table(["C:\\co\\install.ps1", "C:\\co\\pyproject.toml", "C:\\co\\.corvin_repo", "C:\\co\\.git"]);

test("the repair plan: install.sh --repair / install.ps1 -Repair with -Port, the origin check first, never a download into a folder without a checkout", () => {
  const p = installPlan({ dir: "/v/co", platform: "linux", probe: coPosix, repair: true });
  assert.match(p.args.at(-1), /cd '\/v\/co'; sh \.\/install\.sh --repair; echo; echo 'CorvinOS was repaired\. You can close this terminal\.'$/);
  assert.equal(p.repair, true);
  const w = installPlan({ dir: "C:\\co", platform: "win32", port: 8799, probe: coWin, repair: true });
  assert.match(w.args.at(-1), /& \.\\install\.ps1 -NoBrowser -Port 8799 -NoClaudeCode -Repair; exit \$LASTEXITCODE$/);
  assert.match(w.display, /-Repair$/);
  for (const [platform, dir] of [["linux", "/v/empty"], ["win32", "C:\\empty"]]) {
    assert.throws(() => installPlan({ dir, platform, probe: table([]), repair: true }), /holds no CorvinOS checkout, so nothing was changed/);
  }
  const d = installDialog({ dir: "C:\\co", platform: "win32", port: 8799, probe: coWin, claudeMissing: true, repair: true });
  assert.equal(d.title, "Repair CorvinOS on this computer?");
  assert.deepEqual(d.buttons, [{ label: "Repair", withClaudeCode: false }]);
  assert.match(d.message, /again in repair mode \(-Repair\)/);
  assert.doesNotMatch(d.message, /Claude Code CLI/, "a repair installs nothing new");
});

// ---- 3. an existing checkout is brought up to date: fetch + fast-forward only ------------------------------------------------------------

/** A local "GitHub" (upstream) and a shallow clone of it whose origin names the real address; a wrapper git hands every command the local
 *  repository instead of the address (ls-remote and fetch included: a REAL git does all of it). NET_DOWN=1 makes the network fail. */
function updSandbox() {
  const d = mkdtempSync(join(tmpdir(), "corvin-upd-"));
  const bin = join(d, "bin");
  mkdirSync(bin);
  mkdirSync(join(d, "home"));
  const up = join(d, "upstream");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const g = (...a) => { const r = spawnSync("/usr/bin/git", ["-c", "init.defaultBranch=main", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf8", env }); assert.equal(r.status, 0, `${a.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };
  g("init", "-q", up);
  writeFileSync(join(up, "README.md"), "v1\n");
  writeFileSync(join(up, "install.sh"), 'echo INSTALLER RAN "$@"\n');
  writeFileSync(join(up, "install.ps1"), "param([switch]$NoBrowser,[int]$Port=8765,[switch]$NoClaudeCode,[switch]$Repair)\nWrite-Host \"PSINSTALLER RAN Port=$Port Repair=$Repair\"\nexit 0\n");
  writeFileSync(join(up, "pyproject.toml"), "");
  writeFileSync(join(up, ".corvin_repo"), "");
  g("-C", up, "add", "-A");
  g("-C", up, "commit", "-q", "-m", "v1");
  writeFileSync(join(bin, "git"), `#!/bin/sh
echo "git $*" >> "$STUB_LOG"
if [ -n "$NET_DOWN" ]; then case " $* " in *" ls-remote "*|*" fetch "*) echo "fatal: unable to access GitHub" >&2; exit 128;; esac; fi
n=$#; i=0
while [ $i -lt $n ]; do a=$1; shift; [ "$a" = "${REPO_URL}" ] && a='${up}'; set -- "$@" "$a"; i=$((i+1)); done
exec /usr/bin/git "$@"
`);
  chmodSync(join(bin, "git"), 0o755);
  const dir = join(d, "CorvinOS");
  g("clone", "-q", "--depth", "1", `file://${up}`, dir);
  g("-C", dir, "remote", "set-url", "origin", REPO_URL);
  let version = 1;
  const advance = () => { version++; writeFileSync(join(up, "README.md"), `v${version} (the uninstall fix)\n`); g("-C", up, "commit", "-q", "-am", `v${version}`); };
  const log = join(d, "git.log");
  const run = (shell, plan, extra = {}) => {
    writeFileSync(log, "");
    const r = spawnSync(shell, plan.args, { env: { HOME: join(d, "home"), STUB_LOG: log, PATH: `${bin}:/usr/bin:/bin`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...extra }, encoding: "utf8", timeout: 60_000 });
    return { code: r.status, out: (r.stdout || "") + (r.stderr || ""), log: readFileSync(log, "utf8") };
  };
  const runPs = (plan, extra = {}) => {
    writeFileSync(log, "");
    const r = spawnSync(PWSH, ["-NoProfile", "-Command", plan.args.at(-1)], { cwd: d, env: { HOME: join(d, "home"), STUB_LOG: log, PATH: `${bin}:/usr/bin:/bin`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...extra }, encoding: "utf8", timeout: 90_000 });
    return { code: r.status, out: (r.stdout || "") + (r.stderr || ""), log: readFileSync(log, "utf8") };
  };
  return { d, up, dir, g, advance, run, runPs, head: () => g("-C", dir, "rev-parse", "HEAD"), upHead: () => g("-C", up, "rev-parse", "HEAD") };
}

const KEEP = /It is left as it is, and the installer runs on the code that is there\./;
for (const shell of SHELLS) {
  test(`[${shell}] an existing checkout behind GitHub is fast-forwarded before its installer runs (real git)`, { skip: (isWin || !hasGit) && "needs a POSIX shell and /usr/bin/git" }, () => {
    const s = updSandbox();
    try {
      s.advance();
      const plan = installPlan({ dir: s.dir, platform: "linux" });
      assert.equal(plan.hasCheckout, true);
      const r = s.run(shell, plan);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /The CorvinOS folder was brought up to date from GitHub \(fast-forward\)\./);
      assert.equal(s.head(), s.upHead(), "the checkout is at GitHub's tip");
      assert.equal(readFileSync(join(s.dir, "README.md"), "utf8"), "v2 (the uninstall fix)\n", "the fix GitHub has is in the folder");
      assert.match(r.out, /INSTALLER RAN\n/);
      assert.ok(r.out.indexOf("brought up to date") < r.out.indexOf("INSTALLER RAN"), "updated BEFORE the installer runs");
      assert.doesNotMatch(r.log, / reset | pull | clone /);
      // a second run: nothing to do
      const again = s.run(shell, plan);
      assert.match(again.out, /The CorvinOS folder is already up to date\./);
      assert.match(again.out, /INSTALLER RAN/);
      // Repair takes the same way, then runs the installer in repair mode
      s.advance();
      const rep = s.run(shell, installPlan({ dir: s.dir, platform: "linux", repair: true }));
      assert.equal(rep.code, 0, rep.out);
      assert.match(rep.out, /brought up to date/);
      assert.match(rep.out, /INSTALLER RAN --repair\n/);
    } finally { rmSync(s.d, { recursive: true, force: true }); }
  });

  test(`[${shell}] a dirty tree, local commits, another branch or no network leave the checkout exactly as it is; the installer still runs`, { skip: (isWin || !hasGit) && "needs a POSIX shell and /usr/bin/git" }, () => {
    const s = updSandbox();
    try {
      s.advance();
      const plan = installPlan({ dir: s.dir, platform: "linux" });
      // dirty: a changed tracked file
      writeFileSync(join(s.dir, "README.md"), "my change\n");
      const before = s.head();
      const dirty = s.run(shell, plan);
      assert.equal(dirty.code, 0, dirty.out);
      assert.match(dirty.out, /The CorvinOS folder has changes of its own\./);
      assert.match(dirty.out, KEEP);
      assert.equal(s.head(), before);
      assert.equal(readFileSync(join(s.dir, "README.md"), "utf8"), "my change\n", "the person's change is kept");
      assert.match(dirty.out, /INSTALLER RAN/);
      assert.doesNotMatch(dirty.log, / fetch | merge /, "nothing is fetched for a dirty tree");
      s.g("-C", s.dir, "checkout", "-q", "--", "README.md");
      // local commits
      writeFileSync(join(s.dir, "mine.txt"), "mine\n");
      s.g("-C", s.dir, "add", "mine.txt");
      s.g("-C", s.dir, "commit", "-q", "-m", "mine");
      const mine = s.head();
      const local = s.run(shell, plan);
      assert.equal(local.code, 0, local.out);
      assert.match(local.out, /has commits that are not on GitHub's default branch\./);
      assert.equal(s.head(), mine, "the local commit stays where it is");
      assert.match(local.out, /INSTALLER RAN/);
      assert.doesNotMatch(local.log, / merge --ff-only /);
      // another branch
      s.g("-C", s.dir, "checkout", "-q", "-b", "feature");
      const branch = s.run(shell, plan);
      assert.match(branch.out, /The CorvinOS folder is not on its default branch\./);
      assert.equal(s.g("-C", s.dir, "symbolic-ref", "--short", "HEAD"), "feature");
      assert.match(branch.out, /INSTALLER RAN/);
      // a detached HEAD is "not on its default branch" too
      s.g("-C", s.dir, "checkout", "-q", "--detach");
      assert.match(s.run(shell, plan).out, /not on its default branch/);
      // no network (back on main, clean): said, untouched, the installer runs
      s.g("-C", s.dir, "checkout", "-q", "main");
      s.g("-C", s.dir, "reset", "-q", "--hard", "HEAD~1");
      const behind = s.head();
      const net = s.run(shell, plan, { NET_DOWN: "1" });
      assert.equal(net.code, 0, net.out);
      assert.match(net.out, /GitHub could not be reached to update the CorvinOS folder\./);
      assert.equal(s.head(), behind);
      assert.match(net.out, /INSTALLER RAN/);
    } finally { rmSync(s.d, { recursive: true, force: true }); }
  });
}

test("a foreign origin is still refused before anything is fetched or run (the update never weakens the origin check)", { skip: (isWin || !hasGit) && "needs /usr/bin/git" }, () => {
  const s = updSandbox();
  try {
    s.g("-C", s.dir, "remote", "set-url", "origin", "https://github.com/someone/CorvinOS.git");
    const r = s.run("/bin/sh", installPlan({ dir: s.dir, platform: "linux" }));
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /not a git checkout of CorvinLabs\/CorvinOS/);
    assert.doesNotMatch(r.log, /ls-remote|fetch|merge/);
    assert.doesNotMatch(r.out, /INSTALLER RAN/);
  } finally { rmSync(s.d, { recursive: true, force: true }); }
});

test("PowerShell (Windows plan) with a real git: fast-forward, dirty tree and local commits as on POSIX; -Repair reaches install.ps1", { skip: (isWin || !PWSH || !hasGit) && "needs pwsh and /usr/bin/git on a POSIX host" }, () => {
  const s = updSandbox();
  try {
    const sep = "\\";
    const probe = table([s.dir + sep + "install.ps1", s.dir + sep + "pyproject.toml", s.dir + sep + ".corvin_repo", s.dir + sep + ".git"]);
    const plan = (repair = false) => installPlan({ dir: s.dir, platform: "win32", port: 8799, probe, repair });
    s.advance();
    const ff = s.runPs(plan());
    assert.equal(ff.code, 0, ff.out);
    assert.match(ff.out, /brought up to date from GitHub \(fast-forward\)/);
    assert.equal(s.head(), s.upHead());
    assert.match(ff.out, /PSINSTALLER RAN Port=8799 Repair=False/);
    s.advance();
    writeFileSync(join(s.dir, "README.md"), "my change\n");
    const before = s.head();
    const dirty = s.runPs(plan(true));
    assert.equal(dirty.code, 0, dirty.out);
    assert.match(dirty.out, /has changes of its own/);
    assert.equal(s.head(), before);
    assert.equal(readFileSync(join(s.dir, "README.md"), "utf8"), "my change\n");
    assert.match(dirty.out, /PSINSTALLER RAN Port=8799 Repair=True/);
    s.g("-C", s.dir, "checkout", "-q", "--", "README.md");
    writeFileSync(join(s.dir, "mine.txt"), "mine\n");
    s.g("-C", s.dir, "add", "mine.txt");
    s.g("-C", s.dir, "commit", "-q", "-m", "mine");
    const mine = s.head();
    const local = s.runPs(plan());
    assert.match(local.out, /has commits that are not on GitHub's default branch/);
    assert.equal(s.head(), mine);
    const net = s.runPs(plan(), { NET_DOWN: "1" });
    assert.match(net.out, /GitHub could not be reached to update the CorvinOS folder/);
    assert.match(net.out, /PSINSTALLER RAN/);
  } finally { rmSync(s.d, { recursive: true, force: true }); }
});

test("a real PowerShell parses the Windows repair and update plans without an error (awkward folder names)", { skip: !PWSH_PARSE && "no pwsh" }, () => {
  for (const dir of ["C:\\Users\\Jörg O'Brien\\CorvinOS", "C:\\a b\\$x `y\\CorvinOS"]) {
    const probe = table([dir + "\\install.ps1", dir + "\\pyproject.toml", dir + "\\.corvin_repo", dir + "\\.git"]);
    for (const repair of [false, true]) {
      const script = installPlan({ dir, platform: "win32", port: 8799, probe, repair }).args.at(-1);
      const check = `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($env:S, [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { Write-Output $_.Message }; exit 1 }; exit 0`;
      const r = spawnSync(PWSH_PARSE, ["-NoProfile", "-Command", check], { env: { ...process.env, S: script }, encoding: "utf8" });
      assert.equal(r.status, 0, `${dir} repair=${repair}: ${r.stdout}${r.stderr}`);
    }
  }
});

// ---- 4. the boot tripwire refused the audit chain: detect and explain, never act -------------------------------------------------------

test("installer exit 3 / 2 with the tripwire's words: leftovers of an earlier install, the uninstaller named; nothing is run or deleted", () => {
  const w = installEnded({ code: 3, platform: "win32", log: "The boot tripwire refused to start: the audit chain under CORVIN_HOME does", target: "C:\\Users\\a\\CorvinOS" });
  assert.equal(w.kind, "chainRefused");
  assert.equal(w.waitMinutes, 0, "no polling: Start would not help");
  assert.match(w.hint, /leftovers of an earlier CorvinOS installation block the start/);
  assert.match(w.hint, /powershell -ExecutionPolicy Bypass -File "C:\\Users\\a\\CorvinOS\\uninstall\.ps1"/);
  assert.match(w.hint, /backs up your data first and asks before it removes anything\. Then press Install again\./);
  assert.doesNotMatch(w.hint, /Start CorvinOS|CORVIN_HOME =|delete the/);
  const p = installEnded({ code: 2, platform: "linux", log: "TripwireError: audit_chain_intact: chain_replaced", target: "/home/a/CorvinOS" });
  assert.equal(p.kind, "chainRefused");
  assert.match(p.hint, /bash "\/home\/a\/CorvinOS\/uninstall\.sh"/);
  // without those words exit 3 stays "the console did not come up"
  assert.equal(installEnded({ code: 3, platform: "win32", log: "Address already in use" }).kind, "consoleDown");
  assert.equal(installEnded({ code: 0, platform: "win32", log: "chain_replaced" }).kind, "installed", "a run that ended well is never read as refused");
  assert.equal(chainRefused("tripwire"), false, "the bare word is not enough");
  assert.equal(uninstallCommand({ target: "", platform: "win32" }), 'powershell -ExecutionPolicy Bypass -File "uninstall.ps1"');
  // the extension never runs or names a destructive command of its own
  for (const f of ["vscode/src/extension.js", "shared/client/setup.mjs", "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java", "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/CorvinSetup.java"]) {
    const src = readFileSync(join(root, f), "utf8");
    assert.doesNotMatch(src, /spawn[^;\n]*uninstall|GeneralCommandLine\([^;\n]*uninstall|createTerminal\([^;\n]*uninstall/, f);
    assert.doesNotMatch(src, /(rmSync|unlinkSync|Files\.delete)[^;\n]*(chain|audit|corvin-voice)/i, f);
  }
});

test("where a host reads a run's output: the Windows transcript in TEMP, install.sh's log; the newest one written since the run began", () => {
  assert.deepEqual(installLogSources({ platform: "win32", env: { TEMP: "C:\\T" } }), [{ dir: "C:\\T", prefix: "corvinos-setup-", suffix: ".log" }]);
  assert.deepEqual(installLogSources({ platform: "linux", env: {}, home: "/home/a" }), [{ file: "/home/a/.local/state/corvinos/corvinos-install.log" }]);
  assert.deepEqual(installLogSources({ platform: "darwin", env: { CORVIN_INSTALL_LOG: "/x" }, home: "/h" }), [{ file: "/x" }]);
  const d = mkdtempSync(join(tmpdir(), "corvin-runlog-"));
  try {
    const now = Date.now();
    writeFileSync(join(d, "corvinos-setup-old.log"), "chain_replaced from yesterday");
    utimesSync(join(d, "corvinos-setup-old.log"), (now - 86_400_000) / 1000, (now - 86_400_000) / 1000);
    assert.equal(readRunLog([{ dir: d, prefix: "corvinos-setup-", suffix: ".log" }], now), "", "a log of an earlier run is not this run's");
    // Windows PowerShell 5.1 writes its transcript as UTF-16: the markers are still found
    writeFileSync(join(d, "corvinos-setup-now.log"), Buffer.from("Reason: chain_replaced", "utf16le"));
    const log = readRunLog([{ dir: d, prefix: "corvinos-setup-", suffix: ".log" }], now);
    assert.equal(chainRefused(log), true, JSON.stringify(log));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// ---- 5. the VS Code host against a fake console ---------------------------------------------------------------------------------------

const vscodeStub = { workspace: {}, env: { language: "en", remoteName: undefined }, window: {}, commands: {}, extensions: {}, ViewColumn: { Active: -1 } };
let settings = {};
let terminals = [];
let warningAnswer = "Repair";
vscodeStub.window.showInformationMessage = async () => undefined;
vscodeStub.window.showErrorMessage = async () => undefined;
vscodeStub.window.showWarningMessage = async () => warningAnswer;
vscodeStub.window.createTerminal = (o) => { const t = { options: o, exitStatus: undefined, show() {}, dispose() {} }; terminals.push(t); return t; };
vscodeStub.window.onDidCloseTerminal = () => ({ dispose() {} });
vscodeStub.workspace.getConfiguration = () => ({ get: (k) => settings[k], update: async () => {} });
const ext = (() => {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
  try { return require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
})();
function freshCtl() {
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, {
    context: { globalState: { get: (_k, d) => d, update: async () => {} }, subscriptions: [] },
    posts: [], sessions: [], _gen: 0, conn: null, connState: "offline", setup: {}, setupBusy: null, setupRun: null, setupProgress: null,
    recorder: { active: false }, tasks: { reset() {}, poke() {}, start() {}, stop() {} }, transcribing: false, voiceIn: true,
  });
  ctl.post = (m) => ctl.posts.push(m);
  ctl.init = async () => { ctl.inits = (ctl.inits || 0) + 1; };
  return ctl;
}
const lastState = (ctl) => ctl.posts.filter((m) => m.type === "state").at(-1);
function checkout(dir) {
  mkdirSync(join(dir, ".git"), { recursive: true });
  for (const f of ["install.sh", "install.ps1", "pyproject.toml", ".corvin_repo"]) writeFileSync(join(dir, f), "");
}
// every timer a run left (the console poll, the web-interface poll, the terminal's exit watch the host registered as a subscription)
const stop = (ctl) => {
  clearInterval(ctl._poll); clearInterval(ctl._uiPoll); ctl._poll = null; ctl._uiPoll = null;
  for (const s of ctl.context.subscriptions.splice(0)) { try { s.dispose(); } catch { /* gone */ } }
};

test("VS Code: the API answers, /console/ is 404 and the install folder holds CorvinOS - Repair is offered, runs --repair, and ends only once the page serves", { timeout: 40000, skip: isWin && "POSIX plan" }, async () => {
  const c = await fakeConsole("ui-missing");
  const d = mkdtempSync(join(tmpdir(), "corvin-repair-seq-"));
  const target = join(d, "CorvinOS");
  checkout(target);
  settings = { consoleUrl: c.base, "install.directory": target };
  terminals = [];
  warningAnswer = "Repair";
  const ctl = freshCtl();
  ctl.connState = "connected";            // the chat API answered: the field case
  try {
    const v = await ctl.probeConsole(c.base);
    assert.equal(v.kind, "page_missing");
    const st = lastState(ctl);
    assert.equal(st.consoleUi.repair, true);
    assert.equal(st.setup, null, "connected and nothing runs: no setup facts");
    const view = M.onboardingView({ setup: st.setup, conn: st.conn, consoleUi: st.consoleUi });
    assert.equal(view.actions[0].id, "repair");
    assert.doesNotMatch(view.title, /ready|running/i);
    // the person presses Repair CorvinOS (the chat view's message)
    await ctl.onMessage({ type: "installCorvin", repair: true });
    assert.equal(terminals.length, 1, "one terminal, no second console process");
    assert.equal(terminals[0].options.name, "CorvinOS repair");
    assert.match(terminals[0].options.shellArgs.at(-1), /sh \.\/install\.sh --repair; echo; echo 'CorvinOS was repaired/);
    assert.match(terminals[0].options.shellArgs.at(-1), /merge --ff-only --quiet FETCH_HEAD/, "the checkout is brought up to date first");
    assert.equal(ctl.setupBusy, "installing");
    const running = lastState(ctl);
    assert.equal(running.setup.busy, "installing", "the run is shown although the chat is connected");
    assert.equal(running.setup.repair, true);
    assert.equal(M.onboardingView({ setup: running.setup, conn: "connected", consoleUi: running.consoleUi, ran: true }).title, "Repairing CorvinOS");
    // the API answers all along: the run does NOT end on that
    await tick(4000);
    assert.equal(ctl.setupBusy, "installing", "a repair is over only when the web interface serves");
    // the installer rebuilt the web interface
    c.state.mode = "ready";
    const until = Date.now() + 8000;
    while (Date.now() < until && ctl.setupBusy) await tick(200);
    assert.equal(ctl.setupBusy, null);
    assert.equal(ctl.consoleUi.state, "ready");
    assert.equal(lastState(ctl).consoleUi.state, "ready");
    assert.equal(ctl.inits || 0, 0, "the connected chat is not reconnected");
  } finally { stop(ctl); await c.close(); rmSync(d, { recursive: true, force: true }); }
});

test("VS Code: an install whose console the boot tripwire refused (its log says chain_replaced) names the uninstaller instead of starting it again", { timeout: 30000, skip: isWin && "POSIX plan" }, async () => {
  const d = mkdtempSync(join(tmpdir(), "corvin-tripwire-seq-"));
  const target = join(d, "CorvinOS");
  checkout(target);
  const logFile = join(d, "corvinos-install.log");
  const oldLog = process.env.CORVIN_INSTALL_LOG;
  process.env.CORVIN_INSTALL_LOG = logFile;
  settings = { consoleUrl: "http://127.0.0.1:9", "install.directory": target };
  const runOnce = async (logText) => {
    terminals = [];
    warningAnswer = "Install";
    const ctl = freshCtl();
    // The automatic ladder is driven against a real console in tests/console-converge.test.mjs; here it must not start a real corvinos-serve.
    ctl.converged = null;
    ctl.convergeConsole = async (o) => { ctl.converged = o; };
    await ctl.installCorvin();
    assert.equal(terminals.length, 1);
    writeFileSync(logFile, logText);
    terminals[0].exitStatus = { code: 2 };
    const until = Date.now() + 6000;
    while (Date.now() < until && ctl.setupBusy === "installing") await tick(200);
    stop(ctl);
    return ctl;
  };
  try {
    const refused = await runOnce("Starting CorvinOS console server ...\nTripwireError: audit_chain_intact: chain_replaced\n");
    assert.equal(refused.setupBusy, null);
    assert.match(refused.setup.hint, /leftovers of an earlier CorvinOS installation block the start/);
    assert.match(refused.setup.hint, new RegExp(`bash "${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/uninstall\\.sh"`));
    assert.doesNotMatch(refused.setup.hint, /Press Retry to start it/);
    assert.equal(refused.setup.hintKind, "run");
    assert.equal(refused.converged, null, "a refused boot is not started again by the ladder: it needs the uninstaller");
    assert.equal(existsSync(logFile), true, "the log is only read");
    const down = await runOnce("the console did not come up at http://127.0.0.1:8765\n");
    assert.deepEqual(down.converged, { repaired: false, needReady: false, graceSeconds: 0 }, "without the tripwire's words it is the plain console-down case: the ladder starts it");
  } finally {
    if (oldLog === undefined) delete process.env.CORVIN_INSTALL_LOG; else process.env.CORVIN_INSTALL_LOG = oldLog;
    rmSync(d, { recursive: true, force: true });
  }
});

test("VS Code: without a CorvinOS checkout in the install folder no Repair is offered (Retry only), and the console tab has no Repair button", { timeout: 20000 }, async () => {
  const c = await fakeConsole("ui-missing");
  const d = mkdtempSync(join(tmpdir(), "corvin-norepair-"));
  settings = { consoleUrl: c.base, "install.directory": join(d, "CorvinOS") };
  const ctl = freshCtl();
  try {
    const v = await ctl.probeConsole(c.base);
    assert.equal(v.repair, false);
    const view = M.onboardingView({ setup: null, conn: "offline", consoleUi: lastState(ctl).consoleUi });
    assert.deepEqual(view.actions.map((a) => a.id), ["retry"]);
    const src = readFileSync(join(root, "vscode/src/extension.js"), "utf8");
    assert.match(src, /\$\{probe\.repair \? '<button id="repair" type="button">Repair CorvinOS<\/button> ' : ""\}/, "the console tab offers Repair only with the verdict's flag");
    assert.match(src, /m\.type === "repair"\) this\.repairFromConsoleTab\(\)/);
  } finally { stop(ctl); await c.close(); rmSync(d, { recursive: true, force: true }); }
});

// ---- 6. the JetBrains host makes the same moves (its HTTP behaviour runs in jetbrains/test.sh: RepairFlowE2E) ------------------------------

test("JetBrains: probes with the platform and the checkout, shows a repair run while connected, waits for the page, reads the run's output", () => {
  const cp = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java"), "utf8");
  assert.match(cp, /ConsoleReady\.probe\(http, base, ConsoleReady\.platform\(\), repairPossible\(\)\)/);
  assert.match(cp, /if \(setupShown\(\) && setup != null\) \{/);
  assert.match(cp, /if \(!repairRunning\(\)\) \{\s*setupBusy = null;\s*cancelPoll\(\);/, "init does not end a repair run");
  assert.match(cp, /done = needReady \? v\.ready\(\) : up;/);
  assert.match(cp, /CorvinSetup\.installEnded\(code, win, INSTALL_PLACE, log, plan\.target\(\), repair\)/);
  assert.match(cp, /output\.text\(\) \+ "\\n" \+ CorvinSetup\.readRunLog\(CorvinSetup\.installLogSources\(win, System::getenv/);
  assert.match(cp, /case "installed" -> waitForConsole\(end\.waitMinutes\(\), repair\);/);
  assert.match(cp, /waitForConsole\(CorvinSetup\.INSTALL_WAIT_MINUTES, repair\);/);
  const tw = readFileSync(join(root, "jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ConsoleToolWindowFactory.java"), "utf8");
  assert.match(tw, /ConsoleReady\.probe\(http, now\.replaceFirst\("\/console\/\$", ""\), ConsoleReady\.platform\(\), repairable\)/);
  assert.match(tw, /new JButton\("Repair CorvinOS"\)/);
  assert.match(tw, /ChatPanel\.requestRepair\(project\)/);
  const ts = readFileSync(join(root, "jetbrains/test.sh"), "utf8");
  assert.match(ts, /com\.corvinlabs\.corvinos\.chat\.RepairFlowE2E/);
});
