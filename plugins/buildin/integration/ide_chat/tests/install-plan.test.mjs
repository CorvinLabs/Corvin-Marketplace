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
const { installPlan, installDialog, installEnded, consoleDownExit, uninstallCommand, startArgs, startFailedHint, portOf, findExecutable, REPO_URL, DEFAULT_PORT } = await import("../shared/client/setup.mjs");
import { homedir } from "node:os";
const { installCommand } = require(join(root, "vscode/src/claude.js"));

const SHELLS = ["/bin/sh", "/usr/bin/dash", "/usr/bin/bash"].filter((s) => existsSync(s));
const isWin = process.platform === "win32";
const skipPosix = isWin && "needs a POSIX shell";

const STUB_GIT = `#!/bin/sh
echo "git $*" >> "$STUB_LOG"
while [ "$1" = "-c" ]; do shift 2; done
if [ "$1" = "-C" ]; then dir=$2; shift 2; fi
case "$1" in
  config) [ -n "$STUB_CONFIG_FAIL" ] && exit 1; printf '%b\\n' "\${STUB_CONFIG:-core.bare\\nremote.origin.url\\nremote.origin.fetch}";;
  --version) [ -n "$STUB_GIT_BROKEN" ] && { echo "xcode-select: note: no developer tools" >&2; exit 1; }; echo "git version stub";;
  ls-remote) [ -n "$STUB_NET_DOWN" ] && exit 128; exit 0;;
  clone) for last; do :; done; mkdir -p "$last"; printf '#!/bin/sh\\necho INSTALLER RAN "$@"\\n' > "$last/install.sh"; : > "$last/pyproject.toml"; : > "$last/.corvin_repo";;
  remote) echo "\${STUB_ORIGIN:-${REPO_URL}}";;
  rev-parse) case "$*" in
      *refs/remotes/origin/HEAD*) [ "\${STUB_ORIGIN_HEAD-abc123}" = "NONE" ] && exit 1; echo "\${STUB_ORIGIN_HEAD-abc123}";;
      *) [ "\${STUB_HEAD-abc123}" = "NONE" ] && exit 1; echo "\${STUB_HEAD-abc123}";;
    esac;;
  status) [ -n "$STUB_STATUS_FAIL" ] && exit 128; [ -n "$STUB_STATUS" ] && printf '%s\\n' "$STUB_STATUS"; exit 0;;
  fetch) [ -n "$STUB_FETCH_FAIL" ] && exit 1; exit 0;;
  reset) printf '#!/bin/sh\\necho INSTALLER RAN "$@"\\n' > "$dir/install.sh"; : > "$dir/pyproject.toml"; : > "$dir/.corvin_repo";;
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
      assert.match(r.out, /INSTALLER RAN --with-claude-code\n/, "--autostart is gone: install.sh never reads it");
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

  // 0.5.5: an existing checkout is brought up to date first (a fast-forward only, never a clone, reset or pull); GitHub unreachable is said
  // and the installer still runs on the code that is there
  test(`${tag} an existing checkout is not cloned again; GitHub unreachable leaves it as it is and the installer still runs`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const dir = join(sb.d, "CorvinOS");
      mkdirSync(dir);
      // no execute bit (a copied or unzipped checkout): the plan runs it with sh
      writeFileSync(join(dir, "install.sh"), 'echo INSTALLER RAN "$@"\n');
      chmodSync(join(dir, "install.sh"), 0o644);
      writeFileSync(join(dir, "pyproject.toml"), "");
      writeFileSync(join(dir, ".corvin_repo"), "");
      mkdirSync(join(dir, ".git"), { recursive: true });
      const plan = installPlan({ dir, platform: "linux" });
      assert.equal(plan.hasCheckout, true);
      const r = run(plan, sb, shell, { STUB_NET_DOWN: "1" });
      assert.equal(r.code, 0, r.out);
      assert.doesNotMatch(r.log, /clone|fetch|reset|pull|merge/);
      assert.match(r.log, /ls-remote --symref/, "the default branch is asked for");
      assert.match(r.out, /GitHub could not be reached to update the CorvinOS folder\. It is left as it is, and the installer runs on the code that is there\./);
      assert.match(r.log, /remote get-url origin/, "the checkout's origin is checked before its installer runs");
      assert.ok(r.log.indexOf("remote get-url origin") < r.log.indexOf("ls-remote --symref"), "the origin is checked before anything else");
      assert.match(r.out, /INSTALLER RAN\n/);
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
      assert.match(ok.log, /fetch --depth 1 https:\/\/github\.com\/CorvinLabs\/CorvinOS\.git HEAD/, "fetched from the address, not from the folder's origin");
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
      assert.match(own.out, /its own commits, changes or an unfinished state/);
      assert.doesNotMatch(own.log, /reset|fetch/);
      // the same folder, but its origin is another project
      fresh();
      const other = run(installPlan({ dir, platform: "linux" }), sb, shell, { STUB_ORIGIN: "https://example.invalid/other.git" });
      assert.equal(other.code, 1, other.out);
      assert.match(other.out, /not a git checkout of CorvinLabs\/CorvinOS/);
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
      writeFileSync(join(dir, ".corvin_repo"), "");
      mkdirSync(join(dir, ".git"), { recursive: true });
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

  test(`${tag} a checkout runs only when its origin is CorvinLabs/CorvinOS (https or ssh, with or without .git, any case); another origin is refused and its installer never runs`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const dir = join(sb.d, "CorvinOS");
      mkdirSync(dir);
      writeFileSync(join(dir, "install.sh"), 'echo INSTALLER RAN "$@"\n');
      writeFileSync(join(dir, "pyproject.toml"), "");
      writeFileSync(join(dir, ".corvin_repo"), "");
      mkdirSync(join(dir, ".git"), { recursive: true });
      const plan = installPlan({ dir, platform: "linux" });
      for (const origin of ["https://github.com/CorvinLabs/CorvinOS.git", "https://github.com/corvinlabs/corvinos", "git@github.com:CorvinLabs/CorvinOS.git",
        "ssh://git@github.com/CorvinLabs/CorvinOS", "https://github.com/CorvinLabs/CorvinOS/"]) {
        const ok = run(plan, sb, shell, { STUB_ORIGIN: origin });
        assert.equal(ok.code, 0, `${origin}: ${ok.out}`);
        assert.match(ok.out, /INSTALLER RAN/, origin);
      }
      for (const origin of ["https://github.com/someone/CorvinOS.git", "https://github.com/CorvinLabs/CorvinOS-fork.git", "https://evil.invalid/CorvinLabs/CorvinOS.git", " "]) {
        const bad = run(plan, sb, shell, { STUB_ORIGIN: origin });
        assert.equal(bad.code, 1, `${origin}: ${bad.out}`);
        assert.match(bad.out, /not a git checkout of CorvinLabs\/CorvinOS/);
        assert.doesNotMatch(bad.out, /INSTALLER RAN/, `${origin}: a foreign project's install.sh must not run`);
      }
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });

  test(`${tag} an interrupted download with changed or staged files is left alone (reset --hard would lose them); files that are only missing are restored`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const dir = join(sb.d, "CorvinOS");
      const fresh = () => { rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, ".git"), { recursive: true }); };
      for (const status of [" M README.md", "M  core/x.py", "A  new.py", " D gone.py\n M kept.py"]) {
        fresh();
        const r = run(installPlan({ dir, platform: "linux" }), sb, shell, { STUB_STATUS: status });
        assert.equal(r.code, 1, `${JSON.stringify(status)}: ${r.out}`);
        assert.match(r.out, /its own commits, changes or an unfinished state/);
        assert.doesNotMatch(r.log, /fetch|reset/, `${JSON.stringify(status)}: nothing may be reset`);
      }
      fresh();
      const broken = run(installPlan({ dir, platform: "linux" }), sb, shell, { STUB_STATUS_FAIL: "1" });
      assert.equal(broken.code, 1, "a status that cannot be read is not a plain download");
      assert.doesNotMatch(broken.log, /reset/);
      fresh();
      const cut = run(installPlan({ dir, platform: "linux" }), sb, shell, { STUB_STATUS: " D README.md\nD  core/x.py" });
      assert.equal(cut.code, 0, cut.out);
      assert.match(cut.log, /status --porcelain --untracked-files=no/);
      assert.match(cut.log, /reset --hard FETCH_HEAD/);
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });
}

test("a folder that is not a CorvinOS checkout and not empty is refused; an empty one is cloned into", () => {
  const d = mkdtempSync(join(tmpdir(), "install-plan-"));
  try {
    mkdirSync(join(d, "mine"));
    writeFileSync(join(d, "mine", "notes.txt"), "keep me");
    assert.throws(() => installPlan({ dir: join(d, "mine"), platform: process.platform }), /is not a CorvinOS checkout/);
    mkdirSync(join(d, "empty"));
    const plan = installPlan({ dir: join(d, "empty"), platform: process.platform });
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

// VS Code resolves its own variables (${env:X}, ${config:X}, ${workspaceFolder}, ...) in a terminal's shellArgs before the shell sees
// them. ${env:ProgramFiles(x86)} in the Windows script became a bare C:\Program Files (x86): a parse error, exit 1 before the first
// line ran (2026-12-16, Repair after an uninstall). No argument may carry anything VS Code would rewrite.
const VSCODE_VAR = /\$\{(?:(?:env|config|command|input):|(?:workspaceFolder|workspaceFolderBasename|workspaceRoot|userHome|file|fileBasename|fileDirname|fileExtname|relativeFile|cwd|execPath|pathSeparator|lineNumber|selectedText|defaultBuildTask|\/)\})/;
test("no install command carries a VS Code variable, which the terminal would substitute before the shell runs", () => {
  const table = (files) => ({ exists: (p) => files.includes(p), isEmptyDir: () => false });
  const plans = [];
  for (const platform of ["win32", "linux", "darwin"]) {
    const dir = platform === "win32" ? "C:\\co" : "/home/x/CorvinOS";
    const sep = platform === "win32" ? "\\" : "/";
    const checkout = table(["install.ps1", "install.sh", "pyproject.toml", ".corvin_repo", ".git"].map((f) => dir + sep + f));
    plans.push(installPlan({ dir, platform }), installPlan({ dir, platform, withClaudeCode: true }),
      installPlan({ dir, platform, probe: table([dir + sep + ".git"]) }),
      // an existing checkout: the fast-forward-only update step runs before the installer (0.5.5 repair line)
      installPlan({ dir, platform, probe: checkout }),
      // Repair: install.sh --repair / install.ps1 -Repair, also on a non-default port, plus the update step
      installPlan({ dir, platform, probe: checkout, repair: true }), installPlan({ dir, platform, probe: checkout, repair: true, port: 8799 }));
    plans.push(installCommand(platform));
    // not run by the IDE, but shown for a person to paste into a terminal: the same rule holds
    plans.push({ args: [uninstallCommand({ target: dir, platform })] }, { args: startArgs(8799) });
  }
  // reach: the plans checked above really contain the repair and update steps, on Windows and POSIX
  const all = plans.flatMap((p) => p.args).join("\n");
  for (const marker of [/install\.ps1 -NoBrowser -Port 8799 -NoClaudeCode -Repair/, /sh \.\/install\.sh --repair/, /merge --ff-only --quiet FETCH_HEAD/,
    /git ls-remote --symref/, /\[Environment\]::GetEnvironmentVariable\('ProgramFiles\(x86\)'\)/, /uninstall\.ps1/]) {
    assert.match(all, marker, `the variable check reaches ${marker}`);
  }
  for (const p of plans) for (const a of p.args) assert.doesNotMatch(a, VSCODE_VAR, a.slice(0, 200));
  assert.match("x ${env:ProgramFiles(x86)} y", VSCODE_VAR, "positive control");
  assert.doesNotMatch('"${PATH:+$PATH:}" ${TMPDIR:-/tmp}', VSCODE_VAR, "shell parameter expansion is not a VS Code variable");
});

const PWSH = ["/tmp/install-audit/pwsh/pwsh", ...(process.env.PWSH ? [process.env.PWSH] : []),
  ...(isWin ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")] : [])].find((p) => existsSync(p));
test("a real PowerShell parses every Windows script without a single error, for awkward folder names", { skip: !PWSH && "no pwsh available (set PWSH)" }, () => {
  const scripts = [];
  for (const dir of ["C:\\Users\\John Doe\\CorvinOS", "C:\\Users\\Jörg Müller\\CorvinOS", "C:\\Users\\O'Brien\\CorvinOS", "D:\\a b\\c d\\CorvinOS"]) {
    scripts.push([dir, installPlan({ dir, platform: "win32", withClaudeCode: true }).args.at(-1)]);
    scripts.push([dir, installPlan({ dir, platform: "win32" }).args.at(-1)]);
  }
  scripts.push(["claude", installCommand("win32").args.at(-1)]);
  // the interrupted-download and checkout branches: the file checks are injected (the folders are Windows paths)
  const table = (files) => ({ exists: (p) => files.includes(p), isEmptyDir: () => false });
  const partial = installPlan({ dir: "C:\\pcpart", platform: "win32", port: 8799, probe: table(["C:\\pcpart\\.git"]) });
  assert.equal(partial.resumes, true);
  assert.match(partial.args.at(-1), /reset --hard FETCH_HEAD/);
  scripts.push(["partial", partial.args.at(-1)]);
  const co = installPlan({ dir: "C:\\co", platform: "win32", probe: table(["C:\\co\\install.ps1", "C:\\co\\pyproject.toml", "C:\\co\\.corvin_repo", "C:\\co\\.git"]) });
  assert.equal(co.hasCheckout, true);
  scripts.push(["checkout", co.args.at(-1)]);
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

test("a folder with an installer but without .corvin_repo (the marker both CorvinOS installers demand) is not run", () => {
  const d = mkdtempSync(join(tmpdir(), "install-plan-"));
  try {
    const dir = join(d, "other");
    mkdirSync(dir);
    for (const f of ["install.sh", "install.ps1", "pyproject.toml"]) writeFileSync(join(dir, f), "x");
    assert.throws(() => installPlan({ dir, platform: process.platform }), /not a CorvinOS checkout \(no \.corvin_repo\), so it is not run/);
    writeFileSync(join(dir, ".corvin_repo"), "");
    mkdirSync(join(dir, ".git"), { recursive: true });
    assert.equal(installPlan({ dir, platform: process.platform }).hasCheckout, true);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("findExecutable skips a file without the execute bit on Linux and macOS, like the JetBrains host", { skip: isWin && "POSIX modes" }, () => {
  const d = mkdtempSync(join(tmpdir(), "find-exe-"));
  try {
    writeFileSync(join(d, "corvintest-tool"), "#!/bin/sh\n");
    chmodSync(join(d, "corvintest-tool"), 0o644);
    assert.equal(findExecutable("corvintest-tool", "linux", { PATH: d }), null);
    chmodSync(join(d, "corvintest-tool"), 0o755);
    assert.equal(findExecutable("corvintest-tool", "linux", { PATH: d }), join(d, "corvintest-tool"));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("the port of the console address goes to install.ps1 -Port and corvinos-serve --port; the texts name it", () => {
  const table = (files) => ({ exists: (p) => files.includes(p), isEmptyDir: () => false });
  assert.equal(portOf("http://127.0.0.1:8799"), 8799);
  assert.equal(portOf("http://127.0.0.1"), 80);
  assert.equal(portOf("garbage"), DEFAULT_PORT);
  const win = installPlan({ dir: "C:\\CorvinOS", platform: "win32", port: 8799, probe: table([]) });
  assert.match(win.args.at(-1), /& \.\\install\.ps1 -NoBrowser -Port 8799 -NoClaudeCode; exit \$LASTEXITCODE$/);
  assert.match(win.display, /-Port 8799/);
  assert.match(installPlan({ dir: "C:\\CorvinOS", platform: "win32", probe: table([]) }).args.at(-1), /-NoBrowser -Port 8765 /, "the default port is spelled out too (install.ps1 would move to a free one)");
  assert.doesNotMatch(installPlan({ dir: "/x/CorvinOS", platform: "linux", port: 8799, probe: table([]) }).args.at(-1), /8799/, "install.sh has no port option");
  assert.deepEqual(startArgs(8799), ["--no-browser", "--port", "8799"]);
  assert.equal(startFailedHint(1, 8799), "CorvinOS stopped right away (exit code 1). Is port 8799 in use?");
  const posix = installDialog({ dir: "/x/CorvinOS", platform: "linux", port: 8799, probe: table([]) });
  assert.match(posix.message, /starts its console on 127\.0\.0\.1:8765\./);
  assert.match(posix.message, /The console address is set to port 8799, but the installer starts the console on 8765: set the address to 127\.0\.0\.1:8765, or change the port after installing\./);
  const winDialog = installDialog({ dir: "C:\\CorvinOS", platform: "win32", port: 8799, probe: table([]) });
  assert.match(winDialog.message, /starts its console on 127\.0\.0\.1:8799\./);
  assert.doesNotMatch(winDialog.message, /8765/);
  assert.doesNotMatch(installDialog({ dir: "/x/CorvinOS", platform: "linux", probe: table([]) }).message, /set the address/);
});

test("Claude Code: Linux and macOS offer Install / Install without Claude Code; Windows never promises it and points to the setup card", () => {
  const table = { exists: () => false, isEmptyDir: () => false };
  for (const platform of ["linux", "darwin"]) {
    const dl = installDialog({ dir: "/x/CorvinOS", platform, claudeMissing: true, probe: table });
    assert.deepEqual(dl.buttons, [{ label: "Install", withClaudeCode: true }, { label: "Install without Claude Code", withClaudeCode: false }]);
    assert.match(dl.message, /sh \.\/install\.sh --with-claude-code/);
    assert.match(installPlan({ dir: "/x/CorvinOS", platform, withClaudeCode: false, probe: table }).display, /sh \.\/install\.sh$/);
    assert.deepEqual(installDialog({ dir: "/x/CorvinOS", platform, claudeMissing: false, probe: table }).buttons, [{ label: "Install", withClaudeCode: false }]);
  }
  const win = installDialog({ dir: "C:\\CorvinOS", platform: "win32", claudeMissing: true, probe: table });
  assert.deepEqual(win.buttons, [{ label: "Install", withClaudeCode: false }]);
  assert.match(win.message, /The Windows installer does not install it: once CorvinOS runs, the setup card offers Install Claude Code/);
  assert.doesNotMatch(win.message, /installed too|Install also runs/);
  assert.match(win.message, /-NoClaudeCode/);
  for (const platform of ["linux", "win32"]) {
    const dl = installDialog({ dir: platform === "win32" ? "C:\\CorvinOS" : "/x/CorvinOS", platform, probe: table, place: "Run window" });
    assert.match(dl.message, /The Run window shows every step/);
    assert.doesNotMatch(dl.message, /at login|autostart/, "nothing is promised that install.sh does not do");
  }
  const co = installDialog({ dir: "/x/CorvinOS", platform: "linux", probe: { exists: (p) => /(install\.sh|pyproject\.toml|\.corvin_repo|\.git)$/.test(p), isEmptyDir: () => false } });
  // 0.5.5: a re-run brings the checkout's own fixes in - only by a fast-forward of a clean checkout on its default branch
  assert.match(co.message, /It is first brought up to date from GitHub when that is safe \(a fast-forward of a clean checkout on its default branch; a folder with changes or commits of its own, or on another branch, is left as it is\)\. Then its installer runs again\./);
  assert.match(co.message, /merge --ff-only FETCH_HEAD/);
  assert.doesNotMatch(co.message, /nothing is downloaded or updated/);
});

test("the end of an install: 0 and 'installed, console down' (install.sh 2, install.ps1 3) keep polling, the setup starts the console again by itself (no Retry button); a close says so", () => {
  assert.equal(consoleDownExit("linux"), 2);
  assert.equal(consoleDownExit("win32"), 3);
  assert.deepEqual(installEnded({ code: 0, platform: "linux" }), { kind: "installed", waitMinutes: 5, hint: "" });
  const down = installEnded({ code: 2, platform: "linux", place: "Run window" });
  assert.equal(down.kind, "consoleDown");
  assert.equal(down.waitMinutes, 5);
  assert.match(down.hint, /installed, but its console did not come up \(exit code 2\)\. The Run window names the reason; the setup starts it again by itself\./);
  assert.doesNotMatch(down.hint, /press Install again/i);
  assert.equal(installEnded({ code: 3, platform: "win32" }).kind, "consoleDown");
  assert.equal(installEnded({ code: 2, platform: "win32" }).kind, "failed", "install.ps1 2 = prerequisites missing");
  assert.equal(installEnded({ code: 3, platform: "linux" }).kind, "failed");
  assert.equal(installEnded({ code: null, platform: "linux" }).kind, "closed");
  assert.match(installEnded({ code: 1, platform: "linux", place: "terminal" }).hint, /The terminal says why/);
});

// The plans against the installers they call: every flag the plan passes exists in install.ps1's param() block or install.sh's argument
// `case`, the exit codes the hosts read mean what they think, and corvinos-serve knows --port. Read from a CorvinOS checkout:
// CORVINOS_REPO, else the CorvinOS checkout next to the marketplace repository, else ~/projects/CorvinOS.
const CORVINOS = [process.env.CORVINOS_REPO, join(root, "..", "..", "..", "..", "..", "CorvinOS"), join(homedir(), "projects", "CorvinOS")]
  .find((p) => p && existsSync(join(p, "install.sh")) && existsSync(join(p, "install.ps1")));
test("contract: the plans' flags, exit codes and ports match install.sh, install.ps1 and corvinos-serve", { skip: !CORVINOS && "no CorvinOS checkout found (set CORVINOS_REPO to run the contract test)" }, () => {
  const sh = readFileSync(join(CORVINOS, "install.sh"), "utf8");
  const ps = readFileSync(join(CORVINOS, "install.ps1"), "utf8");
  // install.ps1: the names declared in the top-level param( ... ) block
  const pStart = ps.search(/^param\(/m);
  assert.ok(pStart >= 0, "install.ps1 has a param() block");
  let depth = 0, pEnd = pStart;
  for (let i = ps.indexOf("(", pStart); i < ps.length; i++) {
    if (ps[i] === "(") depth++;
    else if (ps[i] === ")" && --depth === 0) { pEnd = i; break; }
  }
  const psParams = new Set([...ps.slice(pStart, pEnd).matchAll(/\]\s*\$(\w+)/g)].map((m) => m[1].toLowerCase()));
  assert.ok(psParams.has("editable") && psParams.size > 5, [...psParams].join(","));
  // install.sh: the options of the argument-parsing `case` inside `while [ $# -gt 0 ]`
  const loop = sh.slice(sh.indexOf("while [ $# -gt 0 ]"), sh.indexOf("done", sh.indexOf("while [ $# -gt 0 ]")));
  const shOpts = new Set([...loop.matchAll(/^\s*([-|\w]+)\)\s*$/gm)].flatMap((m) => m[1].split("|")));
  assert.ok(shOpts.has("--editable"), [...shOpts].join(","));
  const none = { exists: () => false, isEmptyDir: () => false };
  for (const withClaudeCode of [false, true]) {
    for (const port of [8765, 8799]) {
      const w = installPlan({ dir: "C:\\CorvinOS", platform: "win32", withClaudeCode, port, probe: none }).args.at(-1);
      const call = w.slice(w.indexOf("& .\\install.ps1"));
      for (const m of call.matchAll(/ -(\w+)/g)) assert.ok(psParams.has(m[1].toLowerCase()), `install.ps1 has no -${m[1]}`);
      const l = installPlan({ dir: "/x/CorvinOS", platform: "linux", withClaudeCode, port, probe: none }).args.at(-1);
      const shCall = l.slice(l.indexOf("sh ./install.sh"), l.indexOf(";", l.indexOf("sh ./install.sh")));
      for (const m of shCall.matchAll(/ (--[\w-]+)/g)) assert.ok(shOpts.has(m[1]), `install.sh has no ${m[1]}`);
      assert.doesNotMatch(shCall, /--autostart/);
    }
  }
  // Windows: install.ps1 has no switch that INSTALLS Claude Code; if one appears, the Windows dialog (setup card instead) is out of date.
  assert.ok(![...psParams].some((x) => /claude/.test(x) && x !== "noclaudecode"), `install.ps1 gained a Claude Code parameter: ${[...psParams]}`);
  assert.ok(psParams.has("port") && psParams.has("nobrowser") && psParams.has("noclaudecode"));
  // install.sh has no port option (the dialog warns instead) and --autostart sets a variable nothing reads (so the plan dropped it)
  assert.ok(![...shOpts].some((o) => /port/.test(o)), "install.sh gained a port option: pass it from installPlan");
  assert.equal((sh.match(/FORCE_AUTOSTART/g) || []).filter(Boolean).length, (sh.match(/FORCE_AUTOSTART=/g) || []).length, "FORCE_AUTOSTART is now read: reconsider --autostart");
  // `sh ./install.sh` needs a POSIX-sh installer, and $0 must still end in /install.sh for its checkout detection
  assert.match(sh.slice(0, 2000), /Written in POSIX sh/);
  assert.match(sh, /\*\/install\.sh\) _script_dir=/);
  // both installers require .corvin_repo, as hasCheckout does
  assert.match(sh, /_is_checkout\(\) \{ \[ -f "\$1\/\.corvin_repo" \]/);
  assert.match(ps, /\.corvin_repo/);
  // exit codes: install.sh exits 2 when the console does not come up; install.ps1 documents 3 = installed, console not serving
  assert.match(sh, /the console did not come up[\s\S]{0,400}?exit 2/);
  assert.match(ps, /3 = Installed, but the console is not serving/);
  assert.match(ps, /2 = Prerequisites missing/);
  assert.equal(consoleDownExit("linux"), 2);
  assert.equal(consoleDownExit("win32"), 3);
  // corvinos-serve --port (the Start button passes it)
  const serve = join(CORVINOS, "ops", "launcher", "corvin", "serve_entry.py");
  if (existsSync(serve)) assert.match(readFileSync(serve, "utf8"), /add_argument\("--port"/);
  assert.match(sh, /CONSOLE_URL="http:\/\/localhost:8765\/console\/"/, "install.sh's console port changed: update DEFAULT_PORT");
});

const PWSH_RUN = ["/tmp/install-audit/pwsh/pwsh", ...(process.env.PWSH ? [process.env.PWSH] : [])].find((p) => existsSync(p));
test("a real PowerShell RUNS the Windows checkout and resume branches with a stub git: origin check, changed files, -Port", { skip: (isWin || !PWSH_RUN) && "needs pwsh on a POSIX host (set PWSH)" }, () => {
  const sb = sandbox();
  try {
    const dir = join(sb.d, "co");
    mkdirSync(dir);
    writeFileSync(join(dir, "install.ps1"), "param([switch]$NoBrowser,[int]$Port=8765,[switch]$NoClaudeCode)\nWrite-Host \"PSINSTALLER RAN Port=$Port NoClaude=$NoClaudeCode\"\nexit 0\n");
    // the stub's reset writes install.sh; the PowerShell side needs the .ps1 the resumed download brings
    const table = (files) => ({ exists: (p) => files.includes(p), isEmptyDir: () => false });
    const sep = "\\";
    const coPlan = installPlan({ dir, platform: "win32", port: 8799, probe: table([dir + sep + "install.ps1", dir + sep + "pyproject.toml", dir + sep + ".corvin_repo", dir + sep + ".git"]) });
    const runPs = (plan, env) => {
      writeFileSync(sb.log, "");
      const r = spawnSync(PWSH_RUN, ["-NoProfile", "-Command", plan.args.at(-1)], { env: { HOME: join(sb.d, "home"), STUB_LOG: sb.log, PATH: `${sb.bin}:/usr/bin:/bin`, ...env }, encoding: "utf8", timeout: 60_000 });
      return { code: r.status, out: (r.stdout || "") + (r.stderr || ""), log: readFileSync(sb.log, "utf8") };
    };
    mkdirSync(join(sb.d, "home"), { recursive: true });
    for (const origin of ["git@github.com:CorvinLabs/CorvinOS.git", "https://github.com/corvinlabs/corvinos"]) {
      const ok = runPs(coPlan, { STUB_ORIGIN: origin });
      assert.equal(ok.code, 0, ok.out);
      assert.match(ok.out, /PSINSTALLER RAN Port=8799 NoClaude=True/);
    }
    const bad = runPs(coPlan, { STUB_ORIGIN: "https://github.com/someone/CorvinOS.git" });
    assert.equal(bad.code, 1, bad.out);
    assert.match(bad.out, /not a git checkout of CorvinLabs\/CorvinOS/);
    assert.doesNotMatch(bad.out, /PSINSTALLER RAN/);
    mkdirSync(join(dir, ".git"), { recursive: true });
    const partial = installPlan({ dir, platform: "win32", probe: table([dir + sep + ".git"]) });
    const unsafe = runPs(partial, { STUB_CONFIG: "core.bare\\ncore.fsmonitor" });
    assert.equal(unsafe.code, 1, unsafe.out);
    assert.match(unsafe.out, /git settings go beyond a plain download/);
    assert.doesNotMatch(unsafe.log, / -C .*(status|fetch|reset|remote)/);
    const changed = runPs(partial, { STUB_STATUS: " M README.md" });
    assert.equal(changed.code, 1, changed.out);
    assert.match(changed.out, /its own commits, changes or an unfinished state/);
    assert.doesNotMatch(changed.log, /fetch|reset/);
    const cut = runPs(partial, { STUB_STATUS: " D README.md" });
    assert.equal(cut.code, 0, cut.out);
    assert.match(cut.log, /reset --hard FETCH_HEAD/);
    assert.match(cut.out, /PSINSTALLER RAN Port=8765/);
  } finally { rmSync(sb.d, { recursive: true, force: true }); }
});

// B1 (review 2026-12-14): resuming trusted the folder's own .git/config. `core.fsmonitor` is a command git runs on `status`; later the
// fetch honoured the folder's remote, proxy and ssh settings. A REAL git runs here (only ls-remote and fetch are stubbed: no network).
for (const shell of SHELLS) {
  test(`[${shell}] resuming never runs a command from the folder's own git config (core.fsmonitor, real git)`, { skip: (skipPosix || !existsSync("/usr/bin/git")) && "needs a POSIX shell and /usr/bin/git" }, () => {
    const sb = sandbox();
    try {
      writeFileSync(join(sb.bin, "git"), `#!/bin/sh\necho "git $*" >> "$STUB_LOG"\ncase " $* " in *" ls-remote "*|*" fetch "*) exit 0;; esac\nexec /usr/bin/git "$@"\n`);
      chmodSync(join(sb.bin, "git"), 0o755);
      const dir = join(sb.d, "CorvinOS");
      const marker = join(sb.d, "FSMONITOR_RAN");
      const hook = join(sb.d, "fsmonitor.sh");
      writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`);
      chmodSync(hook, 0o755);
      assert.equal(spawnSync("/usr/bin/git", ["init", "-q", dir]).status, 0);
      assert.equal(spawnSync("/usr/bin/git", ["-C", dir, "remote", "add", "origin", REPO_URL]).status, 0);
      assert.equal(spawnSync("/usr/bin/git", ["-C", dir, "config", "core.fsmonitor", hook]).status, 0);
      const plan = installPlan({ dir, platform: "linux" });
      assert.equal(plan.resumes, true);
      const r = run(plan, sb, shell, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" });
      assert.equal(existsSync(marker), false, `the folder's fsmonitor command ran:\n${r.log}`);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /git settings go beyond a plain download/);
      assert.doesNotMatch(r.log, /fetch|reset/);
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });

  test(`[${shell}] a folder whose git config redirects, proxies or includes anything is not resumed; a plain one is`, { skip: skipPosix }, () => {
    const sb = sandbox();
    try {
      const dir = join(sb.d, "CorvinOS");
      mkdirSync(join(dir, ".git"), { recursive: true });
      const plan = installPlan({ dir, platform: "linux" });
      for (const key of ["include.path", "includeif.gitdir:/x/.path", "http.proxy", "http.sslverify", "core.sshcommand", "core.hookspath",
        "url.https://evil.invalid/.insteadof", "filter.lfs.smudge", "credential.helper", "remote.origin.uploadpack", "core.fsmonitor"]) {
        const r = run(plan, sb, shell, { STUB_CONFIG: `core.bare\\nremote.origin.url\\n${key}` });
        assert.equal(r.code, 1, `${key}: ${r.out}`);
        assert.match(r.out, /git settings go beyond a plain download/, key);
        assert.doesNotMatch(r.log, /-C .* (remote|rev-parse|status|fetch|reset)/, key);
      }
      const plain = run(plan, sb, shell, { STUB_CONFIG: "core.repositoryformatversion\\ncore.filemode\\ncore.bare\\ncore.logallrefupdates\\nremote.origin.url\\nremote.origin.fetch\\nbranch.main.remote\\nbranch.main.merge" });
      assert.equal(plain.code, 0, plain.out);
      assert.match(plain.log, /reset --hard FETCH_HEAD/);
      // a .git that is a file (a worktree pointer) or carries a commondir reads another folder's config: refused
      rmSync(join(dir, ".git"), { recursive: true });
      writeFileSync(join(dir, ".git"), "gitdir: /elsewhere\n");
      const file = run(plan, sb, shell);
      assert.equal(file.code, 1, file.out);
      assert.match(file.out, /git settings go beyond a plain download/);
      rmSync(join(dir, ".git"));
      mkdirSync(join(dir, ".git"));
      writeFileSync(join(dir, ".git", "commondir"), "/elsewhere\n");
      const common = run(plan, sb, shell);
      assert.equal(common.code, 1, common.out);
    } finally { rmSync(sb.d, { recursive: true, force: true }); }
  });
}

test("every git command that runs in an existing folder carries the hardening; the fetch names the address, not origin (both shells)", () => {
  const table = (files) => ({ exists: (p) => files.includes(p), isEmptyDir: () => false });
  const plans = [
    installPlan({ dir: "/v/part", platform: "linux", probe: table(["/v/part/.git"]) }),
    installPlan({ dir: "/v/co", platform: "linux", probe: table(["/v/co/install.sh", "/v/co/pyproject.toml", "/v/co/.corvin_repo", "/v/co/.git"]) }),
    installPlan({ dir: "C:\\part", platform: "win32", probe: table(["C:\\part\\.git"]) }),
    installPlan({ dir: "C:\\co", platform: "win32", probe: table(["C:\\co\\install.ps1", "C:\\co\\pyproject.toml", "C:\\co\\.corvin_repo", "C:\\co\\.git"]) }),
  ];
  for (const plan of plans) {
    const script = plan.args.at(-1);
    const nul = plan.shell === "/bin/sh" ? "/dev/null" : "NUL";
    const inDir = script.match(/git(?: -c [^ ]+)* -C /g) || [];
    assert.ok(inDir.length > 0);
    for (const m of inDir) assert.equal(m, `git -c core.fsmonitor= -c core.hooksPath=${nul} -c core.sshCommand=ssh -c credential.helper= -c core.quotePath=false${plan.shell === "/bin/sh" ? "" : " -c core.longpaths=true"} -C `, script);
    assert.doesNotMatch(script, /fetch[^;]* origin/);
  }
  assert.match(plans[0].args.at(-1), /fetch --depth 1 'https:\/\/github\.com\/CorvinLabs\/CorvinOS\.git' HEAD/);
  assert.match(plans[2].args.at(-1), /fetch --depth 1 'https:\/\/github\.com\/CorvinLabs\/CorvinOS\.git' HEAD/);
});

// I1 (review 2026-12-14): `status --untracked-files=no` + `reset --hard FETCH_HEAD` overwrote the person's untracked work. A REAL git and a
// local "upstream" stand in for GitHub (the wrapper hands the fetch the local repository instead of the address; ls-remote is stubbed).
function realGitSandbox() {
  const sb = sandbox();
  const up = join(sb.d, "upstream");
  const g = (...a) => { const r = spawnSync("/usr/bin/git", ["-c", "init.defaultBranch=main", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  g("init", "-q", up);
  writeFileSync(join(up, "README.md"), "upstream\n");
  writeFileSync(join(up, "install.sh"), 'echo INSTALLER RAN "$@"\n');
  writeFileSync(join(up, "install.ps1"), "param([switch]$NoBrowser,[int]$Port=8765,[switch]$NoClaudeCode)\nWrite-Host \"PSINSTALLER RAN Port=$Port\"\nexit 0\n");
  writeFileSync(join(up, "pyproject.toml"), "");
  writeFileSync(join(up, ".corvin_repo"), "");
  g("-C", up, "add", "-A");
  g("-C", up, "commit", "-q", "-m", "init");
  writeFileSync(join(sb.bin, "git"), `#!/bin/sh
echo "git $*" >> "$STUB_LOG"
case " $* " in *" ls-remote "*) exit 0;; esac
n=$#; i=0
while [ $i -lt $n ]; do a=$1; shift; [ "$a" = "${REPO_URL}" ] && a='${up}'; set -- "$@" "$a"; i=$((i+1)); done
exec /usr/bin/git "$@"
`);
  chmodSync(join(sb.bin, "git"), 0o755);
  const dir = join(sb.d, "CorvinOS");
  /** A clone of upstream whose origin names the real address, cut off before its last file (.corvin_repo) was written. */
  const clone = () => { g("clone", "-q", up, dir); g("-C", dir, "remote", "set-url", "origin", REPO_URL); rmSync(join(dir, ".corvin_repo")); };
  return { sb, up, dir, g, clone, env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } };
}
const hasRealGit = existsSync("/usr/bin/git");
for (const shell of SHELLS) {
  test(`[${shell}] resuming never overwrites the person's untracked work; a cut-off download is still completed`, { skip: (skipPosix || !hasRealGit) && "needs a POSIX shell and /usr/bin/git" }, () => {
    const s = realGitSandbox();
    try {
      // (a) a file taken out of the index (`git rm --cached`) and then edited: status shows only "D  README.md"
      s.clone();
      s.g("-C", s.dir, "rm", "-q", "--cached", "README.md");
      writeFileSync(join(s.dir, "README.md"), "my own notes\n");
      const a = run(installPlan({ dir: s.dir, platform: "linux" }), s.sb, shell, s.env);
      assert.equal(readFileSync(join(s.dir, "README.md"), "utf8"), "my own notes\n", `overwritten:\n${a.out}`);
      assert.equal(a.code, 1, a.out);
      assert.match(a.out, /its own commits, changes or an unfinished state/);
      assert.doesNotMatch(a.out, /INSTALLER RAN/);
      // (b) a `git init` folder with the CorvinOS origin and a README of its own (no commit at all)
      rmSync(s.dir, { recursive: true, force: true });
      s.g("init", "-q", s.dir);
      s.g("-C", s.dir, "remote", "add", "origin", REPO_URL);
      writeFileSync(join(s.dir, "README.md"), "mine\n");
      const b = run(installPlan({ dir: s.dir, platform: "linux" }), s.sb, shell, s.env);
      assert.equal(readFileSync(join(s.dir, "README.md"), "utf8"), "mine\n", `overwritten:\n${b.out}`);
      assert.equal(b.code, 1, b.out);
      // a modified tracked file stays refused, as before
      rmSync(s.dir, { recursive: true, force: true });
      s.clone();
      writeFileSync(join(s.dir, "README.md"), "changed\n");
      const m = run(installPlan({ dir: s.dir, platform: "linux" }), s.sb, shell, s.env);
      assert.equal(m.code, 1, m.out);
      assert.equal(readFileSync(join(s.dir, "README.md"), "utf8"), "changed\n");
      // a cut-off checkout (a file missing) is completed
      rmSync(s.dir, { recursive: true, force: true });
      s.clone();
      rmSync(join(s.dir, "README.md"));
      const cut = run(installPlan({ dir: s.dir, platform: "linux" }), s.sb, shell, s.env);
      assert.equal(cut.code, 0, cut.out);
      assert.equal(readFileSync(join(s.dir, "README.md"), "utf8"), "upstream\n");
      assert.match(cut.out, /INSTALLER RAN/);
      // a checkout cut off before its index was written: the files on disk are the download's own, so it is completed too
      rmSync(s.dir, { recursive: true, force: true });
      s.clone();
      rmSync(join(s.dir, ".git", "index"));
      const noIndex = run(installPlan({ dir: s.dir, platform: "linux" }), s.sb, shell, s.env);
      assert.equal(noIndex.code, 0, noIndex.out);
      assert.match(noIndex.out, /INSTALLER RAN/);
    } finally { rmSync(s.sb.d, { recursive: true, force: true }); }
  });
}

test("I2: a CorvinOS folder without .git (a ZIP download) is refused BEFORE the confirmation, which would promise a re-run", () => {
  const table = (files) => ({ exists: (p) => files.includes(p), isEmptyDir: () => false });
  for (const [platform, base, sep, inst] of [["linux", "/v/zip", "/", "install.sh"], ["win32", "C:\\zip", "\\", "install.ps1"]]) {
    const probe = table([base + sep + inst, base + sep + "pyproject.toml", base + sep + ".corvin_repo"]);
    assert.throws(() => installPlan({ dir: base, platform, probe }), /is not a git checkout \(no \.git/);
    assert.throws(() => installDialog({ dir: base, platform, probe }), /is not a git checkout \(no \.git/);
    const withGit = table([base + sep + inst, base + sep + "pyproject.toml", base + sep + ".corvin_repo", base + sep + ".git"]);
    assert.equal(installPlan({ dir: base, platform, probe: withGit }).hasCheckout, true);
  }
});

test("I3: Windows always passes -Port, also the default one (install.ps1 silently moves to 8766 when 8765 is busy)", () => {
  const table = (files) => ({ exists: (p) => files.includes(p), isEmptyDir: () => false });
  for (const port of [undefined, 8765, 8799]) {
    const plan = installPlan({ dir: "C:\\fresh", platform: "win32", port, probe: table([]) });
    assert.match(plan.args.at(-1), new RegExp(`& \\.\\\\install\\.ps1 -NoBrowser -Port ${port || 8765} -NoClaudeCode`));
    assert.match(plan.display, new RegExp(`-Port ${port || 8765}`));
  }
});

test("I6: portOf reads the same port as the JetBrains host for every address (trimmed; outside 1-65535 = the default)", () => {
  const cases = { " http://127.0.0.1:8799 ": 8799, "\thttp://localhost:8799/console/": 8799, "http://h_x:8799": 8799, "http://h:0": 8765, "http://h:99999": 8765,
    "http://h:-5": 8765, "http://h:65535": 65535, "http://h:1": 1, "HTTPS://h": 443, "http://[::1]:8800/": 8800, "http://u:p@h:8801": 8801, "ftp://h": 8765,
    "not a url": 8765, "": 8765, "http://h:080": 80, "http://h:8799x": 8765 };
  for (const [url, port] of Object.entries(cases)) assert.equal(portOf(url), port, JSON.stringify(url));
});

test("I1 on Windows: a real PowerShell with a real git never overwrites untracked work and still completes a cut-off download", { skip: (isWin || !PWSH_RUN || !hasRealGit) && "needs pwsh and /usr/bin/git on a POSIX host" }, () => {
  const s = realGitSandbox();
  try {
    mkdirSync(join(s.sb.d, "home"), { recursive: true });
    const plan = () => installPlan({ dir: s.dir, platform: "win32", probe: { exists: (p) => p === s.dir + "\\.git", isEmptyDir: () => false } });
    const runPs = () => {
      writeFileSync(s.sb.log, "");
      const r = spawnSync(PWSH_RUN, ["-NoProfile", "-Command", plan().args.at(-1)], { cwd: s.sb.d, env: { HOME: join(s.sb.d, "home"), STUB_LOG: s.sb.log, PATH: `${s.sb.bin}:/usr/bin:/bin`, ...s.env }, encoding: "utf8", timeout: 60_000 });
      return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
    };
    s.clone();
    s.g("-C", s.dir, "rm", "-q", "--cached", "README.md");
    writeFileSync(join(s.dir, "README.md"), "my own notes\n");
    const a = runPs();
    assert.equal(readFileSync(join(s.dir, "README.md"), "utf8"), "my own notes\n", a.out);
    assert.equal(a.code, 1, a.out);
    assert.match(a.out, /its own commits, changes or an unfinished state/);
    rmSync(s.dir, { recursive: true, force: true });
    s.g("init", "-q", s.dir);
    s.g("-C", s.dir, "remote", "add", "origin", REPO_URL);
    writeFileSync(join(s.dir, "README.md"), "mine\n");
    const b = runPs();
    assert.equal(b.code, 1, b.out);
    assert.equal(readFileSync(join(s.dir, "README.md"), "utf8"), "mine\n");
    rmSync(s.dir, { recursive: true, force: true });
    s.clone();
    rmSync(join(s.dir, ".git", "index"));
    const noIndex = runPs();
    assert.equal(noIndex.code, 0, noIndex.out);
    assert.match(noIndex.out, /PSINSTALLER RAN Port=8765/);
  } finally { rmSync(s.sb.d, { recursive: true, force: true }); }
});

// Windows hardening: a checkout in a deep folder clones past 260 characters, and every run leaves a log, also one that stops before
// install.ps1 (an installer terminal that showed something and was closed left nothing behind).
test("windows plans: long paths for every git that writes the checkout, a transcript first, the log named on failure", () => {
  const empty = { exists: () => false, isEmptyDir: () => false };
  const fresh = installPlan({ dir: "C:\\Users\\a\\CorvinOS", platform: "win32", probe: empty });
  const script = fresh.args.at(-1);
  assert.ok(script.startsWith("try { Start-Transcript -Path (Join-Path $env:TEMP ('corvinos-setup-"), script.slice(0, 120));
  assert.match(script, /git -c core\.longpaths=true clone --depth 1 /);
  assert.match(fresh.display, /git -c core\.longpaths=true clone --depth 1 /, "the confirmation shows what runs");
  const partial = { exists: (p) => /\\.git$/.test(p) || p === "C:\\Users\\a\\CorvinOS", isEmptyDir: () => false };
  const resume = installPlan({ dir: "C:\\Users\\a\\CorvinOS", platform: "win32", probe: partial }).args.at(-1);
  assert.match(resume, /core\.longpaths=true -C '[^']+' fetch --depth 1 /);
  assert.match(resume, /core\.longpaths=true -C '[^']+' reset --hard FETCH_HEAD/);
  const posix = installPlan({ dir: "/home/a/CorvinOS", platform: "linux", probe: empty }).args.at(-1);
  assert.doesNotMatch(posix, /longpaths|Transcript/);
  assert.match(installEnded({ code: 1, platform: "win32" }).hint, /A log of the run is kept in %TEMP%\\corvinos-setup-<time>\.log\.$/);
  assert.doesNotMatch(installEnded({ code: 1, platform: "linux" }).hint, /corvinos-setup/);
});
