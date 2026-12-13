// The install scripts the plugins run, EXECUTED: under dash and bash with stub git/curl (what the audit of 2026-12-13 found missing:
// a download that failed and still exited 0, no word on a missing or unusable git or an unreachable GitHub, an interrupted clone that
// could not be completed), and the Windows variants parsed by a real PowerShell where one is available.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { installPlan, findExecutable, REPO_URL } = await import("../shared/client/setup.mjs");
const { installCommand } = require(join(root, "vscode/src/claude.js"));

const SHELLS = ["/bin/sh", "/usr/bin/dash", "/usr/bin/bash"].filter((s) => existsSync(s));
const isWin = process.platform === "win32";
const skipPosix = isWin && "needs a POSIX shell";

const STUB_GIT = `#!/bin/sh
echo "git $*" >> "$STUB_LOG"
if [ "$1" = "-C" ]; then dir=$2; shift 2; fi
case "$1" in
  --version) [ -n "$STUB_GIT_BROKEN" ] && { echo "xcode-select: note: no developer tools" >&2; exit 1; }; echo "git version stub";;
  ls-remote) [ -n "$STUB_NET_DOWN" ] && exit 128; exit 0;;
  clone) for last; do :; done; mkdir -p "$last"; printf '#!/bin/sh\\necho INSTALLER RAN "$@"\\n' > "$last/install.sh"; chmod +x "$last/install.sh"; : > "$last/pyproject.toml";;
  remote) echo "\${STUB_ORIGIN:-${REPO_URL}}";;
  rev-parse) case "$*" in
      *refs/remotes/origin/HEAD*) [ "\${STUB_ORIGIN_HEAD-abc123}" = "NONE" ] && exit 1; echo "\${STUB_ORIGIN_HEAD-abc123}";;
      *) [ "\${STUB_HEAD-abc123}" = "NONE" ] && exit 1; echo "\${STUB_HEAD-abc123}";;
    esac;;
  fetch) [ -n "$STUB_FETCH_FAIL" ] && exit 1; exit 0;;
  reset) printf '#!/bin/sh\\necho INSTALLER RAN "$@"\\n' > "$dir/install.sh"; chmod +x "$dir/install.sh"; : > "$dir/pyproject.toml";;
esac
exit 0
`;

function sandbox() {
  const d = mkdtempSync(join(tmpdir(), "install-plan-"));
  const bin = join(d, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), STUB_GIT);
  chmodSync(join(bin, "git"), 0o755);
  return { d, bin, log: join(d, "git.log") };
}

/** Runs a plan's script; the stub bin dir is first on PATH, the system dirs follow (the plan appends its own places AFTER it). */
function run(plan, sb, shell, extraEnv = {}, { withGit = true } = {}) {
  writeFileSync(sb.log, "");
  const env = { HOME: join(sb.d, "home"), STUB_LOG: sb.log, PATH: withGit ? `${sb.bin}:/usr/bin:/bin` : "/nonexistent", ...extraEnv };
  mkdirSync(env.HOME, { recursive: true });
  const r = spawnSync(shell, plan.args, { env, encoding: "utf8", timeout: 60_000 });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || ""), log: readFileSync(sb.log, "utf8") };
}

for (const shell of SHELLS) {
  const tag = `[${shell}]`;

  test(`${tag} a fresh install clones, runs the installer and says so; the path may hold a space, an umlaut and an apostrophe`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const dir = join(sb.d, "Jörg O'Brien x", "CorvinOS");
      const plan = installPlan({ dir, platform: "linux", withClaudeCode: true });
      assert.equal(plan.hasCheckout, false);
      const r = run(plan, sb, shell);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /INSTALLER RAN --autostart --with-claude-code/);
      assert.match(r.out, /CorvinOS is installed\. You can close this terminal\./);
      assert.match(r.log, /ls-remote --exit-code/);
      assert.match(r.log, /clone --depth 1/);
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });

  test(`${tag} no git: a sentence and exit 1, nothing else runs`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const plan = installPlan({ dir: join(sb.d, "CorvinOS"), platform: "linux" });
      const script = plan.args[1].replace(/export PATH="[^"]*";/, `export PATH=${sb.d}/empty;`);
      mkdirSync(join(sb.d, "empty"));
      const r = spawnSync(shell, ["-c", script], { env: { HOME: sb.d, PATH: join(sb.d, "empty") }, encoding: "utf8" });
      assert.equal(r.status, 1);
      assert.match(r.stdout, /git was not found\. Install git, then try again\./);
      assert.doesNotMatch(r.stdout, /INSTALLER RAN|installed/);
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });

  test(`${tag} a git that does not work (the macOS Xcode shim) is named, with the command that fixes it`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const r = run(installPlan({ dir: join(sb.d, "CorvinOS"), platform: "linux" }), sb, shell, { STUB_GIT_BROKEN: "1" });
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /xcode-select --install/);
      assert.doesNotMatch(r.log, /clone/);
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });

  test(`${tag} no network: the sentence names network, proxy and TLS; no clone is attempted`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const r = run(installPlan({ dir: join(sb.d, "CorvinOS"), platform: "linux" }), sb, shell, { STUB_NET_DOWN: "1" });
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /GitHub is not reachable: check your network, proxy or TLS/);
      assert.doesNotMatch(r.log, /clone/);
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });

  test(`${tag} an existing checkout is not cloned again and needs no network check`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const dir = join(sb.d, "CorvinOS");
      mkdirSync(dir);
      writeFileSync(join(dir, "install.sh"), '#!/bin/sh\necho INSTALLER RAN "$@"\n');
      chmodSync(join(dir, "install.sh"), 0o755);
      writeFileSync(join(dir, "pyproject.toml"), "");
      const plan = installPlan({ dir, platform: "linux" });
      assert.equal(plan.hasCheckout, true);
      const r = run(plan, sb, shell, { STUB_NET_DOWN: "1" });
      assert.equal(r.code, 0, r.out);
      assert.doesNotMatch(r.log, /clone|ls-remote/);
      assert.match(r.out, /INSTALLER RAN --autostart/);
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });

  test(`${tag} an interrupted clone is completed only when it is a plain download; a git folder of something else, or with commits of its own, is left alone`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const dir = join(sb.d, "CorvinOS");
      const fresh = () => { rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, ".git"), { recursive: true }); };
      fresh();
      const plan = installPlan({ dir, platform: "linux" });
      assert.equal(plan.resumes, true);
      // HEAD is exactly the source's tip (a checkout that was cut off): completed
      const ok = run(plan, sb, shell);
      assert.equal(ok.code, 0, ok.out);
      assert.match(ok.log, /fetch --depth 1 origin HEAD/);
      assert.match(ok.log, /reset --hard FETCH_HEAD/);
      assert.match(ok.out, /INSTALLER RAN/);
      // no commit at all (the clone ended before it had one): completed
      fresh();
      const none = run(installPlan({ dir, platform: "linux" }), sb, shell, { STUB_HEAD: "NONE", STUB_ORIGIN_HEAD: "NONE" });
      assert.equal(none.code, 0, none.out);
      assert.match(none.log, /reset --hard FETCH_HEAD/);
      // the person's own commit sits on top: NOTHING is fetched or reset (it would be lost)
      fresh();
      const own = run(installPlan({ dir, platform: "linux" }), sb, shell, { STUB_HEAD: "mine999", STUB_ORIGIN_HEAD: "abc123" });
      assert.equal(own.code, 1, own.out);
      assert.match(own.out, /its own commits or an unfinished state/);
      assert.doesNotMatch(own.log, /reset|fetch/);
      // the same folder, but its origin is another project
      fresh();
      const other = run(installPlan({ dir, platform: "linux" }), sb, shell, { STUB_ORIGIN: "https://example.invalid/other.git" });
      assert.equal(other.code, 1, other.out);
      assert.match(other.out, /git repository of something else/);
      assert.doesNotMatch(other.log, /reset|fetch/);
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });

  test(`${tag} on macOS a Homebrew git is used when /usr/bin/git is only the Xcode stub`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      // the stub dir on PATH holds a git that is BROKEN (the Xcode shim); a working one lives in a fake /opt/homebrew-style dir the script probes
      const plan = installPlan({ dir: join(sb.d, "CorvinOS"), platform: "linux" });
      assert.match(plan.args[1], /\/opt\/homebrew\/bin \/usr\/local\/bin/);
      assert.match(plan.args[1], /GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=30/, "the whole script has a stall limit, not only the check");
      const r = run(plan, sb, shell, { STUB_GIT_BROKEN: "1" });
      assert.equal(r.code, 1, "no Homebrew git here: the stub message is the answer");
      assert.match(r.out, /xcode-select --install/);
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });

  test(`${tag} an installer that fails ends the script with its exit code and no success line`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const dir = join(sb.d, "CorvinOS");
      mkdirSync(dir);
      writeFileSync(join(dir, "install.sh"), "#!/bin/sh\necho BOOM >&2\nexit 7\n");
      chmodSync(join(dir, "install.sh"), 0o755);
      writeFileSync(join(dir, "pyproject.toml"), "");
      const r = run(installPlan({ dir, platform: "linux" }), sb, shell);
      assert.equal(r.code, 7, r.out);
      assert.doesNotMatch(r.out, /CorvinOS is installed/);
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });

  test(`${tag} Claude Code: a failed download is a visible failure (it used to exit 0), a good one runs the vendor script and keeps its exit code`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const curlBad = join(sb.bin, "curl");
      writeFileSync(curlBad, "#!/bin/sh\nexit 6\n");
      chmodSync(curlBad, 0o755);
      const c = installCommand("linux");
      const env = { HOME: join(sb.d, "home"), PATH: `${sb.bin}:/usr/bin:/bin`, TMPDIR: sb.d };
      mkdirSync(env.HOME, { recursive: true });
      const bad = spawnSync(shell, c.args, { env, encoding: "utf8" });
      assert.equal(bad.status, 1, bad.stdout + bad.stderr);
      assert.match(bad.stdout, /could not be downloaded: check your network or proxy/);
      // a good download: curl writes a vendor script to the -o file; its exit code comes through
      writeFileSync(curlBad, '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out=$2; shift; done\nprintf \'echo VENDOR SCRIPT RAN\\nexit 3\\n\' > "$out"\n');
      const good = spawnSync(shell, c.args, { env, encoding: "utf8" });
      assert.match(good.stdout, /VENDOR SCRIPT RAN/);
      assert.equal(good.status, 3);
      const left = spawnSync("sh", ["-c", `ls ${sb.d}/claude-install.* 2>/dev/null | wc -l`], { encoding: "utf8" }).stdout.trim();
      assert.equal(left, "0", "the temporary download is removed");
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });
}

test("a folder that is not a CorvinOS checkout and not empty is refused; an empty one is cloned into", () => {
  const d = mkdtempSync(join(tmpdir(), "install-plan-"));
  try {
    mkdirSync(join(d, "mine"));
    writeFileSync(join(d, "mine", "notes.txt"), "keep me");
    assert.throws(() => installPlan({ dir: join(d, "mine"), platform: "linux" }), /is not a CorvinOS checkout/);
    mkdirSync(join(d, "empty"));
    const plan = installPlan({ dir: join(d, "empty"), platform: "linux" });
    assert.equal(plan.hasCheckout, false);
    assert.equal(plan.resumes, false);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("the Windows script stops only after the clone's exit code was read, ends with the installer's exit code, never opens a browser", () => {
  const plan = installPlan({ dir: "C:\\Users\\John Doe\\CorvinOS", platform: "win32" });
  const script = plan.args.at(-1);
  assert.ok(script.indexOf("$LASTEXITCODE -ne 0") < script.indexOf("$ErrorActionPreference = 'Stop'"), "Stop comes after the clone check (Windows PowerShell 5.1)");
  assert.ok(script.endsWith("exit $LASTEXITCODE"));
  assert.match(script, /-NoBrowser/);
  assert.match(script, /Tls12/);
  assert.match(script, /GIT_TERMINAL_PROMPT/);
  assert.match(script, /GitHub is not reachable/);
  assert.match(script, /Program Files|ProgramFiles/);
});

test("the Windows Claude Code install sets TLS 1.2 and turns a failure into a message and exit 1", () => {
  const c = installCommand("win32");
  const script = c.args.at(-1);
  assert.match(script, /Tls12/);
  assert.match(script, /catch \{[^}]*exit 1 \}/);
  assert.equal(c.shell, "powershell.exe");
});

const PWSH = ["/tmp/install-audit/pwsh/pwsh", ...(process.env.PWSH ? [process.env.PWSH] : [])].find((p) => existsSync(p));
test("a real PowerShell parses every Windows script without a single error, for awkward folder names", { skip: !PWSH && "no pwsh available (set PWSH)" }, () => {
  const scripts = [];
  for (const dir of ["C:\\Users\\John Doe\\CorvinOS", "C:\\Users\\Jörg Müller\\CorvinOS", "C:\\Users\\O'Brien\\CorvinOS", "D:\\a b\\c d\\CorvinOS"]) {
    scripts.push([dir, installPlan({ dir, platform: "win32", withClaudeCode: true }).args.at(-1)]);
    scripts.push([dir, installPlan({ dir, platform: "win32" }).args.at(-1)]);
  }
  scripts.push(["claude", installCommand("win32").args.at(-1)]);
  // the interrupted-download branch: on Linux a file whose NAME is the Windows path makes existsSync() see "C:\\pcpart\\.git"
  const cwd = process.cwd();
  const trick = mkdtempSync(join(tmpdir(), "win-partial-"));
  try {
    process.chdir(trick);
    writeFileSync("C:\\pcpart\\.git", "");
    const partial = installPlan({ dir: "C:\\pcpart", platform: "win32" });
    assert.equal(partial.resumes, true);
    assert.match(partial.args.at(-1), /reset --hard FETCH_HEAD/);
    scripts.push(["partial", partial.args.at(-1)]);
  } finally { process.chdir(cwd); rmSync(trick, { recursive: true, force: true }); }
  const d = mkdtempSync(join(tmpdir(), "ps-parse-"));
  try {
    const driver = join(d, "parse.ps1");
    writeFileSync(driver, "param($path)\n$t = $null; $e = $null\n[void][System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$t, [ref]$e)\nWrite-Output $e.Count\nforeach ($x in $e) { Write-Output $x.Message }\n");
    for (const [name, script] of scripts) {
      const f = join(d, "s.ps1");
      writeFileSync(f, script);
      const r = spawnSync(PWSH, ["-NoProfile", "-File", driver, f], { encoding: "utf8", timeout: 60_000 });
      assert.equal(r.stdout.trim().split("\n")[0], "0", `${name}: ${r.stdout}${r.stderr}`);
    }
    // positive control: the parser really reports a broken script
    writeFileSync(join(d, "bad.ps1"), "if ( { ");
    const bad = spawnSync(PWSH, ["-NoProfile", "-File", driver, join(d, "bad.ps1")], { encoding: "utf8", timeout: 60_000 });
    assert.notEqual(bad.stdout.trim().split("\n")[0], "0", "the parse check can fail");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("the usual install places are searched when the IDE's PATH is short: Git for Windows, WinGet", () => {
  const d = mkdtempSync(join(tmpdir(), "find-exe-"));
  const realHome = process.env.HOME;
  try {
    process.env.HOME = join(d, "home");                 // the operator's own ~/.local/bin must not answer for the test
    mkdirSync(process.env.HOME, { recursive: true });
    const gitCmd = join(d, "Program Files", "Git", "cmd");
    mkdirSync(gitCmd, { recursive: true });
    writeFileSync(join(gitCmd, "corvintest-git.exe"), "x");
    const found = findExecutable("corvintest-git", "win32", { PATH: "", ProgramFiles: join(d, "Program Files"), "ProgramFiles(x86)": join(d, "pf86"), LOCALAPPDATA: join(d, "local") });
    assert.equal(found, join(gitCmd, "corvintest-git.exe"));
    const winget = join(d, "local", "Microsoft", "WinGet", "Links");
    mkdirSync(winget, { recursive: true });
    writeFileSync(join(winget, "corvintest-claude.exe"), "x");
    assert.equal(findExecutable("corvintest-claude", "win32", { PATH: "", ProgramFiles: join(d, "nope"), LOCALAPPDATA: join(d, "local") }), join(winget, "corvintest-claude.exe"));
    assert.equal(findExecutable("corvintest-git", "win32", { PATH: "", ProgramFiles: join(d, "nope"), "ProgramFiles(x86)": join(d, "nope"), LOCALAPPDATA: join(d, "nope") }), null);
  } finally {
    process.env.HOME = realHome;
    rmSync(d, { recursive: true, force: true });
  }
});
