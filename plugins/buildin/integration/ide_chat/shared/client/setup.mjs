// Locating, starting and installing CorvinOS from an IDE. Pure functions plus a
// few file checks; the hosts run the resulting script in a visible terminal. With
// the setting for the automatic setup on (the default, docs/ADR-0011) the hosts
// start or install CorvinOS by themselves when no console answers; with it off an
// installation runs only after the user confirmed it. Installation follows the
// official path (README of CorvinOS): clone the public repository, run its installer.
import { accessSync, closeSync, constants as fsConstants, existsSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync,
  renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import path, { join, delimiter } from "node:path";

export const REPO_URL = "https://github.com/CorvinLabs/CorvinOS.git";
/** The port install.sh always starts the console on (it has no port option); install.ps1 takes -Port, corvinos-serve --port. */
export const DEFAULT_PORT = 8765;
/** How long the hosts poll for the console: while the installer runs, and after it ended with "installed" (0) or "console down". */
export const INSTALL_WAIT_MINUTES = 45;
export const AFTER_INSTALL_WAIT_MINUTES = 5;
export const START_WAIT_MINUTES = 3;

function isExe(p, platform) {
  try {
    if (!statSync(p).isFile()) return false;
    if (platform === "win32") return true;
    accessSync(p, fsConstants.X_OK);          // the same rule as the JetBrains host (Files.isExecutable)
    return true;
  } catch { return false; }
}

/** Finds an executable on PATH or in the user-level bin directories installers use. */
export function findExecutable(name, platform = process.platform, env = process.env) {
  // On Windows an npm install leaves an extensionless sh script next to claude.cmd: the runnable ones come first.
  const exts = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  const home = homedir();
  const up = env.USERPROFILE ?? home;
  const pf = env.ProgramFiles ?? env.PROGRAMFILES ?? "C:\\Program Files";
  const pf86 = env["ProgramFiles(x86)"] ?? env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)";
  const local = env.LOCALAPPDATA ?? join(up, "AppData", "Local");
  // A GUI IDE (macOS Dock, JetBrains Toolbox, snap/flatpak) often has a shorter PATH than the person's shell, and a tool installed
  // after the IDE started is not on its PATH at all: the usual install places are searched too.
  const extra = platform === "win32"
    ? [join(home, ".local", "bin"), join(up, ".local", "bin"), join(pf, "Git", "cmd"), join(pf86, "Git", "cmd"), join(local, "Programs", "Git", "cmd"),
       join(local, "Microsoft", "WinGet", "Links"), join(pf, "nodejs")]
    : [join(home, ".local", "bin"), "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin"];
  const dirs = [...(env.PATH ?? env.Path ?? "").split(delimiter), ...extra].filter(Boolean);
  for (const d of dirs) for (const e of exts) {
    const p = join(d, name + e);
    if (isExe(p, platform)) return p;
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

// scheme://[userinfo@]host[:port][/?#...]; read by one pattern in both hosts (a URL library answers differently in Node and Java for
// "h_x", ":0", ":99999" or a leading space).
const ADDRESS = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(?:[^\/?#@]*@)?(\[[^\]\/?#]*\]|[^:\/?#\[\]]*)(?::([0-9]*))?(?:[\/?#][\s\S]*)?$/;

/**
 * The port of a console address ("http://127.0.0.1:8799" -> 8799); the scheme's default without one; DEFAULT_PORT when unreadable or
 * outside 1-65535. Surrounding blanks are ignored. Mirrored by CorvinSetup.portOf (tests/print-plans.mjs compares them).
 */
export function portOf(baseUrl) {
  const m = ADDRESS.exec(String(baseUrl ?? "").replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, ""));
  if (!m) return DEFAULT_PORT;
  if (m[3]) {
    if (m[3].length > 5) return DEFAULT_PORT;
    const n = Number(m[3]);
    return n >= 1 && n <= 65535 ? n : DEFAULT_PORT;
  }
  const scheme = m[1].toLowerCase();
  return scheme === "https" ? 443 : scheme === "http" ? 80 : DEFAULT_PORT;
}

/** corvinos-serve's arguments: no browser tab of its own, and the port of the console address the IDE talks to. */
export function startArgs(port = DEFAULT_PORT) {
  return ["--no-browser", "--port", String(port)];
}

/** What the host says when corvinos-serve ends at once. */
export function startFailedHint(code, port = DEFAULT_PORT) {
  return `CorvinOS stopped right away (exit code ${code}). Is port ${port} in use?`;
}

const DIR_SETTING = "Choose another directory in the install directory setting.";
const GIT_MISSING = "git was not found. Install git, then try again.";
const GIT_UNUSABLE = "git is not usable yet. On macOS run: xcode-select --install, wait until it has finished, then try again.";
const NOT_PLAIN = "This folder has its own commits, changes or an unfinished state that is not a plain download of CorvinOS, so nothing is changed in it. Delete it or choose another directory in the install directory setting.";
const NET_HINT = "GitHub is not reachable: check your network, proxy or TLS setup (HTTPS_PROXY, git config --global http.proxy), then try again.";
const OTHER_REPO = `This folder is not a git checkout of CorvinLabs/CorvinOS (its origin is something else), so nothing in it is run or changed. ${DIR_SETTING}`;
// The origin a CorvinOS checkout may have: https or ssh, with or without ".git" (GitHub ignores the case of owner and name).
const ORIGINS_SH = ["https://github.com/corvinlabs/corvinos", "https://github.com/corvinlabs/corvinos.git", "https://github.com/corvinlabs/corvinos/",
  "git@github.com:corvinlabs/corvinos", "git@github.com:corvinlabs/corvinos.git", "ssh://git@github.com/corvinlabs/corvinos", "ssh://git@github.com/corvinlabs/corvinos.git"];
const ORIGIN_PS = "^(https://github\\.com/corvinlabs/corvinos(\\.git|/)?|(git@github\\.com:|ssh://git@github\\.com/)corvinlabs/corvinos(\\.git)?)$";
const UNSAFE_GIT = "This folder's git settings go beyond a plain download of CorvinOS (hooks, helpers, proxies, filters or includes), so nothing in it is run or changed. Delete it or choose another directory in the install directory setting.";
// The only settings an interrupted `git clone` writes into .git/config. Anything else (core.fsmonitor, core.hooksPath, core.sshCommand,
// http.*, include/includeIf, filter.*, url.*.insteadOf, credential.*) would run or redirect something on the person's behalf: refused.
const SAFE_CONFIG = "^(core\\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)|remote\\.origin\\.(url|fetch)|branch\\.[A-Za-z0-9_-]+\\.(remote|merge))$";
/**
 * git as it is run on a folder that already exists: whatever its own .git/config says, no fsmonitor command, no hooks, no ssh command and
 * no credential helper runs. (A defence in depth: the resume check refuses such a config before git touches the folder.)
 */
function hardenedGit(win) {
  return `git -c core.fsmonitor= -c core.hooksPath=${win ? "NUL" : "/dev/null"} -c core.sshCommand=ssh -c credential.helper= -c core.quotePath=false${win ? ` ${LONG_PATHS}` : ""}`;
}

// Windows: git refuses a path over 260 characters unless core.longpaths is set, and a checkout in a deep folder (OneDrive, a long user
// name) has files past it - the clone or the download stops half-way. Set for every git command that writes the checkout.
const LONG_PATHS = "-c core.longpaths=true";
// Windows: every run keeps a log (git's and the installer's lines, every message) in %TEMP%, also when it stops before install.ps1 or
// its terminal is closed: what the terminal showed is otherwise gone. A transcript that cannot start (a policy) does not stop the install.
const TRANSCRIPT = "try { Start-Transcript -Path (Join-Path $env:TEMP ('corvinos-setup-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')) -ErrorAction Stop | Out-Null } catch { }";
const LOG_HINT = "A log of the run is kept in %TEMP%\\corvinos-setup-<time>.log.";
// Bringing an existing checkout up to date before its installer runs (a re-run must bring the checkout's own fixes in). Only a fast-forward of a
// clean checkout on GitHub's default branch; anything else is left exactly as it is and the installer runs on the code that is there.
const KEEP = " It is left as it is, and the installer runs on the code that is there.";
const UPD_DONE = "The CorvinOS folder was brought up to date from GitHub (fast-forward).";
const UPD_CURRENT = "The CorvinOS folder is already up to date.";
const UPD_NET = `GitHub could not be reached to update the CorvinOS folder.${KEEP}`;
const UPD_BRANCH = `The CorvinOS folder is not on its default branch.${KEEP}`;
const UPD_DIRTY = `The CorvinOS folder has changes of its own.${KEEP}`;
const UPD_LOCAL = `The CorvinOS folder has commits that are not on GitHub's default branch.${KEEP}`;
const UPD_FAILED = `The CorvinOS folder could not be fast-forwarded.${KEEP}`;
const UPD_SHOWN = "(only a clean checkout on its default branch, without commits of its own)";

function isEmptyDir(p) {
  try { return statSync(p).isDirectory() && readdirSync(p).length === 0; } catch { return false; }
}

/** The file checks installPlan makes. Injectable, so the Windows cases are compared on Linux too (tests/print-plans.mjs). */
export const realProbe = { exists: (p) => existsSync(p), isEmptyDir };

/**
 * Builds the install script. `dir` must be absolute. It does what the README says (clone the public repository, run its installer) and
 * stops with a plain sentence, never a bare exit code, when git is missing or unusable or GitHub cannot be reached:
 *  - a CorvinOS checkout (installer, pyproject.toml and .corvin_repo, the marker both installers demand) whose origin is
 *    CorvinLabs/CorvinOS is not cloned again, its installer runs on the code that is there (nothing is pulled);
 *  - an interrupted clone (a git folder, origin = this repository, no commits or changes of its own) is completed, not refused;
 *  - an empty folder is cloned into; any other folder is refused so nothing of the person's is touched or run.
 * `port` goes to install.ps1 -Port; install.sh has no port option (installDialog warns). `resumes` tells the host to say so.
 */
export function installPlan({ dir, withClaudeCode = false, platform = process.platform, port = DEFAULT_PORT, probe = realProbe, repair = false } = {}) {
  const target = dir || defaultInstallDir();
  const win = platform === "win32";
  const paths = win ? path.win32 : path.posix;
  if (!paths.isAbsolute(target)) throw new Error("The install directory must be an absolute path");
  if (/[\0\r\n]/.test(target)) throw new Error("The install directory contains invalid characters");
  // PowerShell also ends a single-quoted string at the typographic quotes U+2018..U+201B.
  if (win && /[\u2018-\u201b]/.test(target)) {
    throw new Error(`The install directory contains a typographic quote. ${DIR_SETTING}`);
  }
  // Plain concatenation in the target's own separator, exactly like the JetBrains host (the probe sees the same strings).
  const at = (name) => `${target}${win ? "\\" : "/"}${name}`;
  const installer = win ? "install.ps1" : "install.sh";
  const marked = probe.exists(at(installer)) && probe.exists(at("pyproject.toml"));
  const hasCheckout = marked && probe.exists(at(".corvin_repo"));
  const partialClone = !hasCheckout && probe.exists(at(".git"));
  if (marked && !hasCheckout && !partialClone) {
    throw new Error(`${target} holds an ${installer} but is not a CorvinOS checkout (no .corvin_repo), so it is not run. ${DIR_SETTING}`);
  }
  // Its origin cannot be checked without .git (a ZIP download): said here, before the confirmation would promise a re-run.
  if (hasCheckout && !probe.exists(at(".git"))) {
    throw new Error(`${target} holds CorvinOS but is not a git checkout (no .git, for example a ZIP download), so its installer is not run from here. Clone CorvinOS with git, or ${DIR_SETTING.charAt(0).toLowerCase()}${DIR_SETTING.slice(1)}`);
  }
  const occupied = !hasCheckout && !partialClone && probe.exists(target) && !probe.isEmptyDir(target);
  if (occupied) throw new Error(`${target} exists and is not a CorvinOS checkout. ${DIR_SETTING}`);
  // Repair runs the installer of a checkout that is there: never a download into a folder that holds none.
  if (repair && !hasCheckout) throw new Error(`Repair runs the installer in ${target}, and that folder holds no CorvinOS checkout, so nothing was changed. ${DIR_SETTING}`);
  const resumes = partialClone;
  const p = Number(port) || DEFAULT_PORT;
  if (win) {
    const q = psQuote(target);
    const url = psQuote(REPO_URL);
    const say = (t) => `Write-Host ${psQuote(t)}`;
    const git = hardenedGit(true);
    const originCheck = `$u = ${git} -C ${q} remote get-url origin 2>$null; if (-not ("$u" -match '${ORIGIN_PS}')) { ${say(OTHER_REPO)}; exit 1 }`;
    const steps = [
      TRANSCRIPT,
      // Tools installed after the IDE started are not on its PATH: take the current machine and user PATH too.
      "$env:Path = $env:Path + ';' + [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:ProgramFiles + '\\Git\\cmd;' + [Environment]::GetEnvironmentVariable('ProgramFiles(x86)') + '\\Git\\cmd;' + $env:LOCALAPPDATA + '\\Programs\\Git\\cmd'",
      "if ($PSVersionTable.PSVersion.Major -le 5) { $env:PSModulePath = \"$env:ProgramFiles\\WindowsPowerShell\\Modules;\" + \"$env:windir\\system32\\WindowsPowerShell\\v1.0\\Modules\" }",
      "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12",
      "$env:GIT_TERMINAL_PROMPT = '0'; $env:GIT_HTTP_LOW_SPEED_LIMIT = '1000'; $env:GIT_HTTP_LOW_SPEED_TIME = '30'",
      `if (-not (Get-Command git -ErrorAction SilentlyContinue)) { ${say(GIT_MISSING)}; exit 1 }`,
    ];
    if (hasCheckout) {
      steps.push(originCheck);
      // Up to date first, from the address itself (the origin was checked above): GitHub's default branch, fetched into FETCH_HEAD only, and a
      // fast-forward only of a clean checkout on that branch. Every other state is said and left alone; no step here stops the install.
      steps.push(`$r = @(git ls-remote --symref ${url} HEAD 2>$null); $d = ''; foreach ($x in $r) { if ("$x" -match '^ref: refs/heads/(\\S+)\\s+HEAD$') { $d = $Matches[1] } }; `
        + `$b = "$(${git} -C ${q} symbolic-ref -q --short HEAD 2>$null)"; $s = @(${git} -C ${q} status --porcelain --untracked-files=no 2>$null); $sc = $LASTEXITCODE; `
        + `if (-not $d) { ${say(UPD_NET)} } elseif ($b -cne $d) { ${say(UPD_BRANCH)} } elseif (($sc -ne 0) -or (@($s | Where-Object { $_ }).Count -gt 0)) { ${say(UPD_DIRTY)} } `
        + `else { ${git} -C ${q} fetch --quiet ${url} "refs/heads/$d"; if ($LASTEXITCODE -ne 0) { ${say(UPD_NET)} } else { $h = "$(${git} -C ${q} rev-parse HEAD)"; $f = "$(${git} -C ${q} rev-parse FETCH_HEAD)"; `
        + `if ($h -eq $f) { ${say(UPD_CURRENT)} } else { ${git} -C ${q} merge-base --is-ancestor HEAD FETCH_HEAD; if ($LASTEXITCODE -ne 0) { ${say(UPD_LOCAL)} } `
        + `else { ${git} -C ${q} merge --ff-only --quiet FETCH_HEAD; if ($LASTEXITCODE -eq 0) { ${say(UPD_DONE)} } else { ${say(UPD_FAILED)} } } } } }`);
    } else {
      steps.push(`git ls-remote --exit-code ${url} HEAD *> $null`);
      steps.push(`if ($LASTEXITCODE -ne 0) { ${say(NET_HINT)}; exit 1 }`);
      if (partialClone) {
        // The folder's own git settings are read as data (--file reads no includes) before any git command runs in it.
        steps.push(`$g = Get-Item -LiteralPath ${psQuote(at(".git"))} -Force -ErrorAction SilentlyContinue; if ((-not $g) -or (-not $g.PSIsContainer) -or ($g.Attributes -band [IO.FileAttributes]::ReparsePoint) -or (Test-Path -LiteralPath (Join-Path $g.FullName 'commondir'))) { ${say(UNSAFE_GIT)}; exit 1 }`);
        steps.push(`$c = @(git config --file (Join-Path $g.FullName 'config') --name-only --list 2>$null); if (($LASTEXITCODE -ne 0) -or (@($c | Where-Object { $_ -and ($_ -cnotmatch '${SAFE_CONFIG}') }).Count -gt 0)) { ${say(UNSAFE_GIT)}; exit 1 }`);
        steps.push(originCheck);
        steps.push(`$h = ${git} -C ${q} rev-parse -q --verify HEAD 2>$null; $o = ${git} -C ${q} rev-parse -q --verify refs/remotes/origin/HEAD 2>$null; if ($h -and ($h -ne $o)) { ${say(NOT_PLAIN)}; exit 1 }; if ((-not $h) -and (@(Get-ChildItem -LiteralPath ${q} -Force | Where-Object { $_.Name -ne '.git' }).Count -gt 0)) { ${say(NOT_PLAIN)}; exit 1 }`);
        // Changed or staged files are the person's work: only files that are MISSING (what a cut-off checkout leaves) may be restored.
        steps.push(`$s = @(${git} -C ${q} status --porcelain --untracked-files=no 2>$null); if (($LASTEXITCODE -ne 0) -or (@($s | Where-Object { $_ -and ($_ -notmatch '^(D | D) ') }).Count -gt 0)) { ${say(NOT_PLAIN)}; exit 1 }`);
        // From the address itself, not from "origin": the folder's remote settings are not trusted.
        steps.push(`${git} -C ${q} fetch --depth 1 ${url} HEAD`);
        steps.push(`if ($LASTEXITCODE -ne 0) { ${say("The download could not be completed.")}; exit $LASTEXITCODE }`);
        // reset --hard overwrites untracked files in its way: each one the download brings must hold exactly the download's own content
        // (what a cut-off checkout left on disk), at HEAD or at the fetched tip. Anything else is the person's work.
        steps.push(`$enc = New-Object System.Text.UTF8Encoding $false; $OutputEncoding = $enc; [Console]::OutputEncoding = $enc; $u = @(${git} -C ${q} ls-files -o); if ($LASTEXITCODE -ne 0) { ${say(NOT_PLAIN)}; exit 1 }; $t = @{}; foreach ($x in @(${git} -C ${q} ls-tree -r -t --name-only FETCH_HEAD)) { $t[$x] = 1 }; $c = @($u | Where-Object { $_ -and $t.ContainsKey($_) }); if ($c.Count -gt 0) { $a = @{}; foreach ($x in @(${git} -C ${q} ls-tree -r HEAD 2>$null) + @(${git} -C ${q} ls-tree -r FETCH_HEAD)) { $a[($x -replace '^\\S+ \\S+ ', '')] = 1 }; $hs = @($c | ${git} -C ${q} hash-object --stdin-paths); for ($i = 0; $i -lt $c.Count; $i++) { if (($i -ge $hs.Count) -or (-not $a.ContainsKey("$($hs[$i])\`t$($c[$i])"))) { ${say(NOT_PLAIN)}; exit 1 } } }`);
        steps.push(`${git} -C ${q} reset --hard FETCH_HEAD`);
        steps.push(`if ($LASTEXITCODE -ne 0) { ${say("The download could not be completed.")}; exit $LASTEXITCODE }`);
      } else {
        steps.push(`git ${LONG_PATHS} clone --depth 1 ${url} ${q}`);
        steps.push(`if ($LASTEXITCODE -ne 0) { ${say("git clone failed. See the lines above.")}; exit $LASTEXITCODE }`);
      }
    }
    // -Port always: without it install.ps1 moves to the next free port when 8765 is busy, and the IDE would wait on 8765.
    const run = `& .\\install.ps1 -NoBrowser -Port ${p}${withClaudeCode ? "" : " -NoClaudeCode"}${repair ? " -Repair" : ""}`;
    // Stop only from here on: a native command's stderr must not end the script before its exit code was read (Windows PowerShell 5.1).
    steps.push("$ErrorActionPreference = 'Stop'");
    steps.push(`Set-Location -LiteralPath ${q}`);
    steps.push(run);
    steps.push("exit $LASTEXITCODE");
    const shown = [];
    if (!hasCheckout) shown.push(partialClone ? `git -C ${q} fetch --depth 1 ${url} HEAD; git -C ${q} reset --hard FETCH_HEAD` : `git ${LONG_PATHS} clone --depth 1 ${url} ${q}`);
    else shown.push(`git -C ${q} fetch ${url} <default branch>; git -C ${q} merge --ff-only FETCH_HEAD   ${UPD_SHOWN}`);
    shown.push(`Set-Location -LiteralPath ${q}`, run);
    return {
      target, hasCheckout, resumes, repair: !!repair,
      shell: "powershell.exe",
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", steps.join("; ")],
      display: shown.join("\n"),
    };
  }
  const q = shQuote(target);
  const url = shQuote(REPO_URL);
  const say = (t) => `echo ${shQuote(t)}`;
  const git = hardenedGit(false);
  const originCheck = `o=$(${git} -C ${q} remote get-url origin 2>/dev/null | tr 'A-Z' 'a-z'); case "$o" in ${ORIGINS_SH.join("|")}) ;; *) ${say(OTHER_REPO)}; exit 1;; esac`;
  const steps = [
    // A GUI IDE's PATH is often shorter than the shell's (macOS Dock, snap, flatpak): the usual places are added AFTER it, so what
    // the person has on their PATH still wins; ${PATH:+...} keeps an empty PATH from turning into "the current directory".
    'export PATH="${PATH:+$PATH:}$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"',
    // no prompt, and a network that stalls ends the step instead of hanging the terminal
    "export GIT_TERMINAL_PROMPT=0 GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=30",
    `command -v git >/dev/null 2>&1 || { ${say(GIT_MISSING)}; exit 1; }`,
    // macOS: /usr/bin/git is a stub until the Command Line Tools exist; a Homebrew git, if there is one, is used instead
    `git --version >/dev/null 2>&1 || { for d in /opt/homebrew/bin /usr/local/bin; do if [ -x "$d/git" ]; then PATH="$d:$PATH"; break; fi; done; git --version >/dev/null 2>&1; } || { ${say(GIT_UNUSABLE)}; exit 1; }`,
  ];
  if (hasCheckout) {
    steps.push(originCheck);
    // Up to date first, from the address itself (the origin was checked above): GitHub's default branch, fetched into FETCH_HEAD only, and a
    // fast-forward only of a clean checkout on that branch. Every other state is said and left alone; no step here stops the install (set -e
    // does not end a script on a failing condition).
    steps.push(`r=$(git ls-remote --symref ${url} HEAD 2>/dev/null) || r=''; d=$(printf '%s\\n' "$r" | awk '$1 == "ref:" && $3 == "HEAD" { sub("^refs/heads/", "", $2); print $2 }'); `
      + `b=$(${git} -C ${q} symbolic-ref -q --short HEAD 2>/dev/null || true); `
      + `if [ -z "$d" ]; then ${say(UPD_NET)}; elif [ "$b" != "$d" ]; then ${say(UPD_BRANCH)}; `
      + `elif [ -n "$(${git} -C ${q} status --porcelain --untracked-files=no 2>/dev/null || echo x)" ]; then ${say(UPD_DIRTY)}; `
      + `elif ! ${git} -C ${q} fetch --quiet ${url} "refs/heads/$d"; then ${say(UPD_NET)}; `
      + `elif [ "$(${git} -C ${q} rev-parse HEAD)" = "$(${git} -C ${q} rev-parse FETCH_HEAD)" ]; then ${say(UPD_CURRENT)}; `
      + `elif ! ${git} -C ${q} merge-base --is-ancestor HEAD FETCH_HEAD; then ${say(UPD_LOCAL)}; `
      + `elif ${git} -C ${q} merge --ff-only --quiet FETCH_HEAD; then ${say(UPD_DONE)}; else ${say(UPD_FAILED)}; fi`);
  } else {
    steps.push(`git ls-remote --exit-code ${url} HEAD >/dev/null 2>&1 || { ${say(NET_HINT)}; exit 1; }`);
    if (partialClone) {
      // The folder's own git settings are read as data (--file reads no includes) before any git command runs in it: a .git that is a
      // link, a file or a worktree pointer, or a config with anything an interrupted clone does not write, is refused.
      steps.push(`if [ ! -d ${shQuote(at(".git"))} ] || [ -L ${shQuote(at(".git"))} ] || [ -e ${shQuote(at(".git/commondir"))} ]; then ${say(UNSAFE_GIT)}; exit 1; fi`);
      steps.push(`c=$(git config --file ${shQuote(at(".git/config"))} --name-only --list 2>/dev/null) || { ${say(UNSAFE_GIT)}; exit 1; }; if printf '%s\\n' "$c" | grep -v -E -e '${SAFE_CONFIG}' -e '^$' >/dev/null; then ${say(UNSAFE_GIT)}; exit 1; fi`);
      steps.push(originCheck);
      // Only a plain, unfinished download is completed: no commit yet, or HEAD is exactly the source's tip. A folder with commits of its own
      // (or any other state) is left alone: `reset --hard` would throw their work away.
      steps.push(`h=$(${git} -C ${q} rev-parse -q --verify HEAD 2>/dev/null || true); o=$(${git} -C ${q} rev-parse -q --verify refs/remotes/origin/HEAD 2>/dev/null || true); if [ -n "$h" ] && [ "$h" != "$o" ]; then ${say(NOT_PLAIN)}; exit 1; fi; if [ -z "$h" ] && ls -A ${q} | grep -v -x -F .git >/dev/null; then ${say(NOT_PLAIN)}; exit 1; fi`);
      // Changed or staged files are the person's work: only files that are MISSING (what a cut-off checkout leaves) may be restored.
      steps.push(`s=$(${git} -C ${q} status --porcelain --untracked-files=no 2>/dev/null) || { ${say(NOT_PLAIN)}; exit 1; }; if printf '%s\\n' "$s" | grep -v -e '^D  ' -e '^ D ' -e '^$' >/dev/null; then ${say(NOT_PLAIN)}; exit 1; fi`);
      // From the address itself, not from "origin": the folder's remote settings are not trusted.
      steps.push(`${git} -C ${q} fetch --depth 1 ${url} HEAD`);
      // reset --hard overwrites untracked files in its way: each one the download brings must hold exactly the download's own content
      // (what a cut-off checkout left on disk), at HEAD or at the fetched tip. Anything else is the person's work.
      steps.push(`f=$(mktemp "\${TMPDIR:-/tmp}/corvin-resume.XXXXXX"); trap 'rm -f "$f" "$f.c" "$f.a"' EXIT; ${git} -C ${q} ls-files -o > "$f" || { ${say(NOT_PLAIN)}; exit 1; }; { ${git} -C ${q} ls-tree -r -t --name-only FETCH_HEAD | grep -F -x -f "$f" || true; } > "$f.c"; { ${git} -C ${q} ls-tree -r HEAD 2>/dev/null || true; ${git} -C ${q} ls-tree -r FETCH_HEAD; } | sed 's/^[^ ]* [^ ]* //' > "$f.a"; if [ -s "$f.c" ] && ${git} -C ${q} hash-object --stdin-paths < "$f.c" | paste - "$f.c" | grep -v -F -x -f "$f.a" >/dev/null; then ${say(NOT_PLAIN)}; exit 1; fi`);
      steps.push(`${git} -C ${q} reset --hard FETCH_HEAD`);
    } else {
      steps.push(`git clone --depth 1 ${url} ${q}`);
    }
  }
  // `sh`, not ./install.sh: the installer is POSIX sh (its header says so), and a checkout copied without the execute bit still runs.
  const run = `sh ./install.sh${withClaudeCode ? " --with-claude-code" : ""}${repair ? " --repair" : ""}`;
  steps.push(`cd ${q}`);
  steps.push(run);
  const shown = [];
  if (!hasCheckout) shown.push(partialClone ? `git -C ${q} fetch --depth 1 ${url} HEAD && git -C ${q} reset --hard FETCH_HEAD` : `git clone --depth 1 ${url} ${q}`);
  else shown.push(`git -C ${q} fetch ${url} <default branch> && git -C ${q} merge --ff-only FETCH_HEAD   ${UPD_SHOWN}`);
  shown.push(`cd ${q}`, run);
  return {
    target, hasCheckout, resumes, repair: !!repair,
    shell: "/bin/sh",
    // Steps joined with ";" under `set -e`: a failing step ends the script. (With "&&" a failure
    // in the middle of the list does not trigger `set -e` and the success line would print.)
    args: ["-c", `set -e; ${steps.join("; ")}; echo; echo '${repair ? "CorvinOS was repaired" : "CorvinOS is installed"}. You can close this terminal.'`],
    display: shown.join("\n"),
  };
}

/**
 * The confirmation both hosts show before installing: the same title, text and buttons (tests/print-plans.mjs and PrintPlans compare
 * them). `place` is where the host runs the script ("terminal", "Run window"); `claudeMissing` adds the Claude Code choice. Cancel is
 * the host's own button. Each button names the withClaudeCode its plan is built with.
 */
export function installDialog({ dir, platform = process.platform, port = DEFAULT_PORT, claudeMissing = false, place = "terminal", probe = realProbe, repair = false } = {}) {
  const win = platform === "win32";
  const p = Number(port) || DEFAULT_PORT;
  // Windows: install.ps1 cannot install Claude Code (-NoClaudeCode only skips its detection), so it is never promised there. A repair
  // installs nothing new.
  const offerClaude = claudeMissing && !win && !repair;
  const plan = installPlan({ dir, withClaudeCode: offerClaude, platform, port: p, probe, repair });
  const update = "It is first brought up to date from GitHub when that is safe (a fast-forward of a clean checkout on its default branch; a folder with changes or commits of its own, or on another branch, is left as it is).";
  const what = repair
    ? `This runs the CorvinOS installer in ${plan.target} again in repair mode (${win ? "-Repair" : "--repair"}): it rebuilds what is broken (for example the console's web interface) and restarts a console that does not serve. Your data and the audit records are kept. ${update}`
    : plan.hasCheckout
      ? `CorvinOS is already in ${plan.target}. ${update} Then its installer runs again.`
      : plan.resumes
        ? `An unfinished download of CorvinOS was found in ${plan.target}; it is completed, then the installer runs.`
        : `This clones the public CorvinOS repository to ${plan.target} and runs its installer.`;
  let message = `${what} The ${place} shows every step:\n\n${plan.display}\n\n`
    + (repair
      ? `The console comes back on 127.0.0.1:${win ? p : DEFAULT_PORT}. `
      : `The installer downloads uv, Python packages and Node.js, sets up CorvinOS and starts its console on 127.0.0.1:${win ? p : DEFAULT_PORT}. `)
    + "It stops with a plain message if git is missing, GitHub cannot be reached or a step fails.";
  if (!win && p !== DEFAULT_PORT) {
    message += `\n\nThe console address is set to port ${p}, but the installer starts the console on ${DEFAULT_PORT}: set the address to 127.0.0.1:${DEFAULT_PORT}, or change the port after installing.`;
  }
  if (claudeMissing && win && !repair) {
    message += "\n\nThe chat runs on the Claude Code CLI, which was not found. The Windows installer does not install it: once CorvinOS runs, the setup card offers Install Claude Code (Anthropic's installer, asked for separately).";
  } else if (offerClaude) {
    message += "\n\nThe chat runs on the Claude Code CLI, which was not found. Install also runs Anthropic's installer from claude.ai (--with-claude-code); Install without Claude Code leaves it out, and the setup card offers it later. You sign in to Claude afterwards.";
  }
  const buttons = repair
    ? [{ label: "Repair", withClaudeCode: false }]
    : offerClaude
      ? [{ label: "Install", withClaudeCode: true }, { label: "Install without Claude Code", withClaudeCode: false }]
      : [{ label: "Install", withClaudeCode: false }];
  return { title: repair ? "Repair CorvinOS on this computer?" : "Install CorvinOS on this computer?", message, buttons };
}

/** The exit code an installer uses for "installed, but the console is not serving": install.sh 2, install.ps1 3. */
export function consoleDownExit(platform = process.platform) {
  return platform === "win32" ? 3 : 2;
}

// What a boot that the audit-chain tripwire refused leaves in the installer's output (install.ps1's own hint, the console's TripwireError).
const CHAIN_REFUSED = /boot tripwire refused|chain_replaced|audit_chain_intact|tail_truncated|TripwireError/;

/** True when an installer's output says the console's boot check refused the audit chain (leftovers of an earlier installation). */
export function chainRefused(log) {
  return CHAIN_REFUSED.test(String(log ?? ""));
}

/** The uninstaller command a person runs for the checkout in `target` (never run by the IDE). */
export function uninstallCommand({ target = "", platform = process.platform } = {}) {
  const win = platform === "win32";
  const at = target ? `${target}${win ? "\\" : "/"}` : "";
  return win ? `powershell -ExecutionPolicy Bypass -File "${at}uninstall.ps1"` : `bash "${at}uninstall.sh"`;
}

/**
 * Where an installer run leaves its output for the host to read after it ended (newest first is the host's job): Windows the run's own
 * transcript (%TEMP%\\corvinos-setup-<time>.log), POSIX install.sh's log (CORVIN_INSTALL_LOG, else $XDG_STATE_HOME/corvinos). A host that
 * captures the output itself (the JetBrains Run window) reads that instead. Returns { dir, prefix, suffix } patterns and plain files.
 */
export function installLogSources({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === "win32") {
    const tmp = env.TEMP || env.TMP || "";
    return tmp ? [{ dir: tmp, prefix: "corvinos-setup-", suffix: ".log" }] : [];
  }
  if (env.CORVIN_INSTALL_LOG) return [{ file: env.CORVIN_INSTALL_LOG }];
  const state = env.XDG_STATE_HOME || (home ? `${home}/.local/state` : "");
  return state ? [{ file: `${state}/corvinos/corvinos-install.log` }] : [];
}

/**
 * The output of the installer run that started at `since`, as far as a file holds it: the newest log of `sources` (setup.mjs installLogSources)
 * written since the run began, its last 256 KiB. Mirrored by CorvinSetup.readRunLog. "" when there is none. Read only; nothing is changed or removed.
 */
export function readRunLog(sources, since) {
  let best = null;
  const consider = (file) => {
    try {
      const st = statSync(file);
      if (st.isFile() && st.mtimeMs >= since - 5000 && (!best || st.mtimeMs > best.mtimeMs)) best = { file, mtimeMs: st.mtimeMs, size: st.size };
    } catch { /* not there */ }
  };
  for (const src of sources || []) {
    if (src.file) consider(src.file);
    else if (src.dir) {
      let names = [];
      try { names = readdirSync(src.dir); } catch { names = []; }
      for (const n of names) if (n.startsWith(src.prefix) && n.endsWith(src.suffix)) consider(join(src.dir, n));
    }
  }
  if (!best) return "";
  try {
    const len = Math.min(best.size, 256 * 1024);
    const fd = openSync(best.file, "r");
    try {
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, best.size - len);
      // PowerShell's transcript may be UTF-16 (Windows PowerShell 5.1): the markers are ASCII, so the NULs are dropped before matching
      return buf.toString("utf8").replace(/\u0000/g, "");
    } finally { closeSync(fd); }
  } catch { return ""; }
}

/**
 * What a host does when the installer ended. `code` null = closed or stopped before it finished. kind: "installed" (keep polling),
 * "consoleDown" (keep polling, recompute the card: Retry starts it), "chainRefused" (the boot tripwire refused the audit chain: leftovers of
 * an earlier installation; unlock the card with the uninstaller hint - the IDE never deletes or runs anything for it), "closed" or "failed"
 * (unlock the card with the hint). `log` is the run's output as far as the host could read it; `target` the install folder.
 */
export function installEnded({ code, platform = process.platform, place = "terminal", log = "", target = "", repair = false } = {}) {
  const win = platform === "win32";
  if (code === 0) return { kind: "installed", waitMinutes: AFTER_INSTALL_WAIT_MINUTES, hint: "" };
  if (code == null) return { kind: "closed", waitMinutes: 0, hint: `The installer was closed before it finished. The next setup run continues where it stopped.` };
  if (chainRefused(log)) {
    return { kind: "chainRefused", waitMinutes: 0, hint: "CorvinOS is installed, but its console refused to start: leftovers of an earlier CorvinOS installation block the start "
      + `(the boot check found audit records that do not belong to this installation, "chain_replaced", and stops on that by design). Run the CorvinOS uninstaller: ${uninstallCommand({ target, platform })} `
      + `- it backs up your data first and asks before it removes anything. Then the setup runs again. The ${place} names the details.` };
  }
  if (code === consoleDownExit(platform)) {
    return { kind: "consoleDown", waitMinutes: AFTER_INSTALL_WAIT_MINUTES, hint: `CorvinOS is installed, but its console did not come up (exit code ${code}). The ${place} names the reason; the setup starts it again by itself.` };
  }
  const log2 = win ? ` ${LOG_HINT}` : "";
  return { kind: "failed", waitMinutes: 0, hint: `The installer stopped with exit code ${code}. The ${place} says why (git, network, proxy, disk); fix that, and the setup continues where it stopped.${log2}` };
}

/**
 * Whether a folder's `docs/` can hold a Corvin project's knowledge base. Corvin keeps that knowledge base in `docs/` and the scaffold
 * refuses a `docs/` that already holds something it did not create (it never mixes with a person's own files), so a retrofit would fail
 * after the project was already registered. `free` = absent or empty; `own` = made by the knowledge-base scaffold; `occupied` = the
 * person's own files (or a link): the project cannot get its knowledge base there as it is.
 */
export function docsState(folder) {
  const docs = join(folder, "docs");
  let st;
  try { st = lstatSync(docs); } catch { return "free"; }
  if (st.isSymbolicLink() || !st.isDirectory()) return "occupied";
  if (existsSync(join(docs, "kb", "_meta", "tenant_kb.json"))) return "own";
  try { return readdirSync(docs).length === 0 ? "free" : "occupied"; } catch { return "occupied"; }
}

/** What the IDE can offer when no console answers. */
export function setupState(platform = process.platform) {
  return {
    serve: findExecutable("corvinos-serve", platform),
    git: findExecutable("git", platform),
    claude: findExecutable("claude", platform),
  };
}

/**
 * What happens, without a click, after an installer ended and the console does not answer. The installer starts the console itself, but a
 * start can fail on a first boot (a slow first run, a start that died with the installer's terminal, a missing web build). The ladder:
 * wait a moment for the console the installer started -> start it ("start", only when nothing of CorvinOS answers on the port, and only once)
 * -> run the installer once more in repair mode ("repair", only when the install folder holds the checkout, and only once) -> say so
 * ("giveUp", with Retry). Pure: the host gathers the facts. `consoleUp` = something of CorvinOS answers (a console without its web
 * interface is up but not ready: it is never started a second time, only repaired).
 */
export function convergePlan({ consoleUp = false, serve = null, started = false, repaired = false, repairPossible = false } = {}) {
  if (consoleUp && !repairPossible) return { action: "giveUp", reason: "answers-without-web-interface" };
  if (!consoleUp && serve && !started) return { action: "start", reason: "installed-not-running" };
  if (repairPossible && !repaired) return { action: "repair", reason: started ? "start-did-not-help" : "no-start-possible" };
  return { action: "giveUp", reason: repaired ? "repair-did-not-help" : "nothing-left-to-try" };
}

/** How long the host waits for the console the installer started itself (an exit 0 means it was serving, a first boot can still take a moment). */
export const CONSOLE_GRACE_SECONDS = 60;
/** After corvinos-serve was started by the host: a first boot can build the web interface. */
export const SERVED_WAIT_MINUTES = 4;
/** Where the host writes what a console it started printed (read back into the hint when the whole ladder failed). */
export const START_LOG_NAME = "corvinos-console-start.log";

// ---- the automatic setup (docs/ADR-0011) ------------------------------------------------------------------------------------------------
// When no console answers, the IDE starts CorvinOS (installed) or installs it (not installed) by itself, in the visible terminal / Run window,
// without a question. The decision is one pure function (autoSetupPlan, mirrored by CorvinSetup.autoSetupPlan; tests/print-plans.mjs and
// PrintPlans compare them); the facts it decides on are gathered by the host. Two files in a per-user folder (autoStateDir) are shared by every
// IDE window and by both IDEs on this computer: a lock while a run goes on, and the attempt record that limits automatic runs.

/** After an automatic attempt that did not bring a console up, the next AUTOMATIC one waits at least this long (Retry does not wait). */
export const AUTO_RETRY_MINUTES = 60;
/** A lock older than this is stale whoever holds it: longer than any run waits (the install's 45 minutes plus 5 after it ended). */
export const AUTO_LOCK_STALE_MINUTES = 60;
export const AUTO_LOCK_FILE = "auto-setup.lock";
export const AUTO_STATE_FILE = "auto-setup.json";

/**
 * The per-user folder of the automatic setup's lock and attempt record (never inside a project, never CorvinOS's own ~/.corvin):
 * Windows %LOCALAPPDATA%\corvinos-ide, macOS ~/Library/Application Support/corvinos-ide, elsewhere $XDG_STATE_HOME/corvinos-ide
 * (default ~/.local/state). "" when no home is known. Mirrored by CorvinSetup.autoStateDir.
 */
export function autoStateDir({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || (home ? `${home}\\AppData\\Local` : "");
    return local ? `${local}\\corvinos-ide` : "";
  }
  if (platform === "darwin") return home ? `${home}/Library/Application Support/corvinos-ide` : "";
  const xdg = env.XDG_STATE_HOME && env.XDG_STATE_HOME.startsWith("/") ? env.XDG_STATE_HOME : home ? `${home}/.local/state` : "";
  return xdg ? `${xdg}/corvinos-ide` : "";
}

/**
 * What the IDE does about CorvinOS when it starts or when Retry is pressed and no console answers. Pure: the host gathers the facts.
 *  - `enabled` the automatic setup setting; `manual` Retry (or the Install command) was pressed;
 *  - `trusted` the workspace is trusted, `remote` the window is a remote / dev-container window;
 *  - `serve`, `git` the paths found (or null); `folderProblem` why the install folder cannot be used ("" when it can);
 *  - `lockHeld` another window or IDE runs a setup now; `state` the attempt record { attempts, lastAttemptAt, lastError };
 *  - `triedStart` this run already started CorvinOS and the console did not come up.
 * action: "none" (reason says why), "start", "install", "blocked" (git missing, the folder refused: said, nothing runs) or "ask" (Retry where
 * nothing may run unasked: the setting is off, the workspace is not trusted, a remote window - the host's confirmed path, as before 0.6.3).
 * Idempotent: a running console, a run in another window and a recent failed attempt end in "none", so no second installer starts.
 */
export function autoSetupPlan({ enabled = true, manual = false, trusted = true, remote = false, consoleUp = false, serve = null, git = null,
  folderProblem = "", lockHeld = false, state = {}, now = Date.now(), triedStart = false, scheduledRetry = false, workspaceOverlap = true } = {}) {
  if (consoleUp) return { action: "none", reason: "running" };
  if (!enabled) return manual ? { action: "ask", reason: "disabled" } : { action: "none", reason: "disabled" };
  // Workspace Trust protects against CODE THAT COMES FROM THE WORKSPACE. What runs here (the installed corvinos-serve, the installer of the
  // CorvinOS checkout) is not the workspace's, unless it lives INSIDE a folder the person opened: then an untrusted folder could have put it
  // there. `workspaceOverlap` says so; it defaults to true (the old, strict behaviour: the Java mirror never passes it), and the VS Code host
  // passes false only after it compared the real paths (workspaceOverlap() below). Trusted, nothing here applies.
  if (!trusted && workspaceOverlap) return manual ? { action: "ask", reason: "untrusted-workspace" } : { action: "none", reason: "untrusted-workspace" };
  if (remote) return manual ? { action: "ask", reason: "remote-window" } : { action: "none", reason: "remote-window" };
  if (lockHeld) return { action: "none", reason: "attempt-in-progress" };
  const attempts = Number(state && state.attempts) || 0;
  const last = Number(state && state.lastAttemptAt) || 0;
  // the hourly limit binds the automatic runs only; the second round of a run (its start did not help) is part of the same attempt
  // `scheduledRetry`: the window's own follow-up of a failed attempt (VS Code only: 1 and 5 minutes later, twice at most) - the hour binds the
  // attempts of a new start, not the retries that run inside the window that just failed
  if (!manual && !triedStart && !scheduledRetry && attempts > 0 && now - last < AUTO_RETRY_MINUTES * 60_000) return { action: "none", reason: "backoff" };
  if (serve && !triedStart) return { action: "start", reason: "installed-not-running" };
  if (!git) return { action: "blocked", reason: "git-missing" };
  if (folderProblem) return { action: "blocked", reason: "folder-refused" };
  return { action: "install", reason: serve ? "start-did-not-help" : "not-installed" };
}

/**
 * The first of `paths` (what would be executed: the install folder, the corvinos-serve binary, git) that lies INSIDE a folder the person opened,
 * or null. Inside = the same folder or below it. A folder that is merely BELOW the opened one's parent, or an opened folder that lies inside the
 * install folder (a person who opened `CorvinOS/docs`), does not count: the code that runs is not in what they opened. Real paths, no trailing
 * separator, and for a Windows path no regard to case or separator style. Pure; the host reads the facts.
 */
export function workspaceOverlap({ folders = [], paths = [], realpath = (p) => p, platform = process.platform } = {}) {
  const fold = (p) => {
    let x;
    try { x = String(realpath(p) ?? ""); } catch { x = String(p ?? ""); }
    x = x.replace(/[\\/]+$/, "");
    return platform === "win32" ? x.replace(/\\/g, "/").toLowerCase() : x;
  };
  const roots = folders.map(fold).filter(Boolean);
  for (const p of paths) {
    if (!p) continue;
    const f = fold(p);
    if (f && roots.some((r) => f === r || f.startsWith(r + "/"))) return String(p);
  }
  return null;
}

/**
 * The sentence the setup card shows for a plan that runs nothing (and the hint kind: "precheck" = nothing ran, "run" = an attempt failed).
 * `lastError` is the attempt record's reason, `folderProblem` the install folder's. Mirrored by CorvinSetup.autoSetupHint. null = no sentence.
 */
export function autoSetupHint(plan, { lastError = "", folderProblem = "", now = Date.now(), lastAttemptAt = 0 } = {}) {
  switch (plan && plan.reason) {
    case "untrusted-workspace":
      return { hint: "This workspace is not trusted, so CorvinOS is not installed or started from it automatically. Trust the workspace and CorvinOS sets itself up at once, or choose \"Set CorvinOS up now\" (an installation asks first).", kind: "precheck" };
    case "remote-window":
      return { hint: "This is a remote window, so CorvinOS is not installed or started from it automatically. Open a local window, or choose \"Set CorvinOS up now\" (an installation asks first).", kind: "precheck" };
    case "attempt-in-progress":
      return { hint: "CorvinOS is being set up from another IDE window. This chat connects by itself when the console is up.", kind: "precheck" };
    case "no-lock":
      return { hint: "The automatic setup cannot write its lock in your user folder, so it does not run on its own (two windows could start two installers). Choose \"Set CorvinOS up now\" to set it up now.", kind: "precheck" };
    case "backoff": {
      const left = Math.max(1, Math.ceil((AUTO_RETRY_MINUTES * 60_000 - (now - (Number(lastAttemptAt) || 0))) / 60_000));
      let why = String(lastError || "").trim() || "The console did not come up.";
      if (!/[.!?]$/.test(why)) why += ".";
      return { hint: `The automatic setup did not succeed. ${why} It tries again by itself in about ${left} min.`, kind: "run" };
    }
    case "git-missing":
      return { hint: "Installing needs git. Install git; CorvinOS notices it within half a minute and goes on by itself.", kind: "precheck" };
    case "folder-refused":
      return { hint: String(folderProblem || ""), kind: "precheck" };
    default:
      return null;
  }
}

/** True while the process `pid` exists (a process of another user counts: EPERM). */
export function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return !!(e && e.code === "EPERM"); }
}

function readJson(file) {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > 64 * 1024) return null;            // a link or an odd file is never followed or trusted
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

/** A lock is held while its holder lives and it is younger than AUTO_LOCK_STALE_MINUTES. An unreadable lock is stale. */
export function autoLockHeld(info, now = Date.now(), alive = pidAlive) {
  if (!info || typeof info !== "object") return false;
  const at = Number(info.startedAt) || 0;
  if (!at || now - at >= AUTO_LOCK_STALE_MINUTES * 60_000 || at - now > 60_000) return false;
  return !!alive(info.pid);
}

/** The lock as it is on disk (null when there is none or it cannot be read). */
export function readAutoLock(dir) {
  return dir ? readJson(join(dir, AUTO_LOCK_FILE)) : null;
}

/**
 * Takes the lock: the file is created exclusively (O_EXCL), so of two windows (or two IDEs) only one gets it. A stale lock (its holder ended,
 * or older than AUTO_LOCK_STALE_MINUTES) is moved aside first and taken only when what was moved is the stale one that was read; anything
 * else is put back. Returns { ok, info } (ok false: `info` is the holder) - never throws.
 */
export function acquireAutoLock(dir, { pid = process.pid, host = "vscode", now = Date.now(), alive = pidAlive } = {}) {
  if (!dir) return { ok: false, info: null };
  const file = join(dir, AUTO_LOCK_FILE);
  const info = { pid, host, startedAt: now, token: randomBytes(12).toString("hex") };
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { return { ok: false, info: null }; }
  for (let round = 0; round < 2; round++) {
    try {
      const fd = openSync(file, "wx", 0o600);
      try { writeSync(fd, JSON.stringify(info)); } finally { closeSync(fd); }
      return { ok: true, info };
    } catch (e) {
      if (!e || e.code !== "EEXIST") return { ok: false, info: null };
    }
    const held = readAutoLock(dir);
    if (autoLockHeld(held, now, alive)) return { ok: false, info: held };
    if (round > 0) return { ok: false, info: held };
    // stale: moved aside under a name of its own, then checked - the one moved must be the stale one read (another window may have taken it)
    const aside = `${file}.${info.token}.stale`;
    try { renameSync(file, aside); } catch { continue; }
    const moved = readJson(aside);
    const same = (moved && held && moved.token === held.token && moved.startedAt === held.startedAt) || (!moved && !held);
    if (!same) {
      try { linkSync(aside, file); } catch { /* a newer lock is there already */ }
      try { unlinkSync(aside); } catch { /* gone */ }
      return { ok: false, info: moved };
    }
    try { unlinkSync(aside); } catch { /* gone */ }
  }
  return { ok: false, info: null };
}

/** Gives the lock back - only the lock this holder took (its token). */
export function releaseAutoLock(dir, info) {
  if (!dir || !info) return;
  const held = readAutoLock(dir);
  if (held && held.token === info.token) { try { unlinkSync(join(dir, AUTO_LOCK_FILE)); } catch { /* gone */ } }
}

/** The attempt record: { attempts, lastAttemptAt, lastError } ({} when none). */
export function readAutoState(dir) {
  const v = dir ? readJson(join(dir, AUTO_STATE_FILE)) : null;
  if (!v) return {};
  return { attempts: Number(v.attempts) || 0, lastAttemptAt: Number(v.lastAttemptAt) || 0, lastError: typeof v.lastError === "string" ? v.lastError.slice(0, 2000) : "" };
}

/** Writes the attempt record (atomically: a temp file renamed over it); null removes it (the console answered). Never throws. */
export function writeAutoState(dir, state) {
  if (!dir) return;
  const file = join(dir, AUTO_STATE_FILE);
  try {
    if (!state) { try { unlinkSync(file); } catch { /* none */ } return; }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(tmp, JSON.stringify({ attempts: Number(state.attempts) || 0, lastAttemptAt: Number(state.lastAttemptAt) || 0,
      lastError: String(state.lastError || "").slice(0, 2000) }), { mode: 0o600 });
    renameSync(tmp, file);
  } catch { /* the record is a limit, not a duty: a folder that cannot be written only loses the limit */ }
}

/**
 * Why the install folder cannot be used for an installation ("" when it can): the same checks installPlan makes - a folder that exists and
 * holds no CorvinOS checkout is never touched. Mirrored by the Java host through CorvinSetup.installPlan.
 */
export function installFolderProblem({ dir, platform = process.platform, port = DEFAULT_PORT, probe = realProbe } = {}) {
  try {
    installPlan({ dir, platform, port, probe });
    return "";
  } catch (e) {
    return e && e.message ? e.message : String(e);
  }
}

/**
 * How far a setup has come, as file facts the onboarding view turns into steps: `checkout` = the download is complete (the installer and
 * the .corvin_repo marker are in the install directory), `serve` = corvinos-serve is installed (found on PATH or in the user bin folder).
 * Mirrored by CorvinSetup.installProgress. Reads only whether two files exist; runs and changes nothing.
 */
export function installProgress({ dir, platform = process.platform, probe = realProbe, serve = null } = {}) {
  const target = dir || defaultInstallDir();
  const win = platform === "win32";
  const at = (name) => `${target}${win ? "\\" : "/"}${name}`;
  const checkout = probe.exists(at(win ? "install.ps1" : "install.sh")) && probe.exists(at(".corvin_repo"));
  return { target, checkout, serve: !!serve };
}

/**
 * The onboarding view's error kind for a connection error code: "unreachable" (no error, or nothing answers: the setup question),
 * "address" (the address setting is unusable: bad_url, not_loopback, tls) or "api" (a console answered, or took too long: timeout,
 * login_refused, login_failed, http_<status>, bad_answer). `status` is the safety net: an error without a code that carries an HTTP
 * status came from a console that answered. Mirrored by CorvinSetup.errorKindOf.
 */
export function errorKindOf(code, status = 0) {
  if (!code) return Number(status) > 0 ? "api" : "unreachable";
  if (code === "unreachable") return "unreachable";
  if (code === "bad_url" || code === "not_loopback" || code === "tls") return "address";
  return "api";
}
