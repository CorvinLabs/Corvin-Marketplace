// Locating, starting and installing CorvinOS from an IDE. Pure functions plus a
// few file checks; the hosts run the resulting script in a visible terminal and
// only after the user confirmed it. Installation follows the official path
// (README of CorvinOS): clone the public repository, run its installer.
import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path, { join, delimiter } from "node:path";

export const REPO_URL = "https://github.com/CorvinLabs/CorvinOS.git";

function isExe(p) {
  try { return statSync(p).isFile(); } catch { return false; }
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
    if (isExe(p)) return p;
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

const GIT_MISSING = "git was not found. Install git, then try again.";
const GIT_UNUSABLE = "git is not usable yet. On macOS run: xcode-select --install, wait until it has finished, then try again.";
const NOT_PLAIN = "This folder has its own commits or an unfinished state that is not a plain download of CorvinOS, so nothing is changed in it. Delete it or choose another directory in the setting corvinos.install.directory.";
const NET_HINT = "GitHub is not reachable: check your network, proxy or TLS setup (HTTPS_PROXY, git config --global http.proxy), then try again.";

function isEmptyDir(p) {
  try { return statSync(p).isDirectory() && readdirSync(p).length === 0; } catch { return false; }
}

/**
 * Builds the install script. `dir` must be absolute. It does what the README says (clone the public repository, run its installer) and
 * stops with a plain sentence, never a bare exit code, when git is missing or unusable or GitHub cannot be reached:
 *  - a checkout that is already there is not cloned again, its installer runs;
 *  - an interrupted clone (a git folder without the installer, origin = this repository) is completed, not refused;
 *  - an empty folder is cloned into; any other folder is refused so nothing of the person's is touched.
 * `resumes` tells the host to say so in its confirmation.
 */
export function installPlan({ dir, withClaudeCode = false, platform = process.platform } = {}) {
  const target = dir || defaultInstallDir();
  const paths = platform === "win32" ? path.win32 : path.posix;
  if (!paths.isAbsolute(target)) throw new Error("The install directory must be an absolute path");
  if (/[\0\r\n]/.test(target)) throw new Error("The install directory contains invalid characters");
  // PowerShell also ends a single-quoted string at the typographic quotes U+2018..U+201B.
  if (platform === "win32" && /[\u2018-\u201b]/.test(target)) {
    throw new Error("The install directory contains a typographic quote. Choose another directory in the setting corvinos.install.directory.");
  }
  const installer = platform === "win32" ? "install.ps1" : "install.sh";
  const hasCheckout = existsSync(paths.join(target, installer)) && existsSync(paths.join(target, "pyproject.toml"));
  const partialClone = !hasCheckout && existsSync(paths.join(target, ".git"));
  const occupied = !hasCheckout && !partialClone && existsSync(target) && !isEmptyDir(target);
  if (occupied) throw new Error(`${target} exists and is not a CorvinOS checkout. Choose another directory in the setting corvinos.install.directory.`);
  const resumes = partialClone;
  if (platform === "win32") {
    const q = psQuote(target);
    const url = psQuote(REPO_URL);
    const say = (t) => `Write-Host ${psQuote(t)}`;
    const steps = [
      // Tools installed after the IDE started are not on its PATH: take the current machine and user PATH too.
      "$env:Path = $env:Path + ';' + [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:ProgramFiles + '\\Git\\cmd;' + ${env:ProgramFiles(x86)} + '\\Git\\cmd;' + $env:LOCALAPPDATA + '\\Programs\\Git\\cmd'",
      "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12",
      "$env:GIT_TERMINAL_PROMPT = '0'; $env:GIT_HTTP_LOW_SPEED_LIMIT = '1000'; $env:GIT_HTTP_LOW_SPEED_TIME = '30'",
      `if (-not (Get-Command git -ErrorAction SilentlyContinue)) { ${say(GIT_MISSING)}; exit 1 }`,
    ];
    if (!hasCheckout) {
      steps.push(`git ls-remote --exit-code ${url} HEAD *> $null`);
      steps.push(`if ($LASTEXITCODE -ne 0) { ${say(NET_HINT)}; exit 1 }`);
      if (partialClone) {
        steps.push(`if ((git -C ${q} remote get-url origin) -ne ${url}) { ${say("This folder is a git repository of something else. Choose another directory in the setting corvinos.install.directory.")}; exit 1 }`);
        steps.push(`$h = git -C ${q} rev-parse -q --verify HEAD 2>$null; $o = git -C ${q} rev-parse -q --verify refs/remotes/origin/HEAD 2>$null; if ($h -and ($h -ne $o)) { ${say(NOT_PLAIN)}; exit 1 }`);
        steps.push(`git -C ${q} fetch --depth 1 origin HEAD`);
        steps.push(`if ($LASTEXITCODE -ne 0) { ${say("The download could not be completed.")}; exit $LASTEXITCODE }`);
        steps.push(`git -C ${q} reset --hard FETCH_HEAD`);
        steps.push(`if ($LASTEXITCODE -ne 0) { ${say("The download could not be completed.")}; exit $LASTEXITCODE }`);
      } else {
        steps.push(`git clone --depth 1 ${url} ${q}`);
        steps.push(`if ($LASTEXITCODE -ne 0) { ${say("git clone failed. See the lines above.")}; exit $LASTEXITCODE }`);
      }
    }
    // Stop only from here on: a native command's stderr must not end the script before its exit code was read (Windows PowerShell 5.1).
    steps.push("$ErrorActionPreference = 'Stop'");
    steps.push(`Set-Location -LiteralPath ${q}`);
    steps.push(`& .\\install.ps1 -NoBrowser${withClaudeCode ? "" : " -NoClaudeCode"}`);
    steps.push("exit $LASTEXITCODE");
    const shown = [];
    if (!hasCheckout) shown.push(partialClone ? `git -C ${q} fetch --depth 1 origin HEAD; git -C ${q} reset --hard FETCH_HEAD` : `git clone --depth 1 ${url} ${q}`);
    shown.push(`Set-Location -LiteralPath ${q}`, `& .\\install.ps1 -NoBrowser${withClaudeCode ? "" : " -NoClaudeCode"}`);
    return {
      target, hasCheckout, resumes,
      shell: "powershell.exe",
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", steps.join("; ")],
      display: shown.join("\n"),
    };
  }
  const q = shQuote(target);
  const url = shQuote(REPO_URL);
  const say = (t) => `echo ${shQuote(t)}`;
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
  if (!hasCheckout) {
    steps.push(`git ls-remote --exit-code ${url} HEAD >/dev/null 2>&1 || { ${say(NET_HINT)}; exit 1; }`);
    if (partialClone) {
      steps.push(`[ "$(git -C ${q} remote get-url origin 2>/dev/null)" = ${url} ] || { ${say("This folder is a git repository of something else. Choose another directory in the setting corvinos.install.directory.")}; exit 1; }`);
      // Only a plain, unfinished download is completed: no commit yet, or HEAD is exactly the source's tip. A folder with commits of its own
      // (or any other state) is left alone: `reset --hard` would throw their work away.
      steps.push(`h=$(git -C ${q} rev-parse -q --verify HEAD 2>/dev/null || true); o=$(git -C ${q} rev-parse -q --verify refs/remotes/origin/HEAD 2>/dev/null || true); if [ -n "$h" ] && [ "$h" != "$o" ]; then ${say(NOT_PLAIN)}; exit 1; fi`);
      steps.push(`git -C ${q} fetch --depth 1 origin HEAD`);
      steps.push(`git -C ${q} reset --hard FETCH_HEAD`);
    } else {
      steps.push(`git clone --depth 1 ${url} ${q}`);
    }
  }
  steps.push(`cd ${q}`);
  steps.push(`./install.sh --autostart${withClaudeCode ? " --with-claude-code" : ""}`);
  const shown = [];
  if (!hasCheckout) shown.push(partialClone ? `git -C ${q} fetch --depth 1 origin HEAD && git -C ${q} reset --hard FETCH_HEAD` : `git clone --depth 1 ${url} ${q}`);
  shown.push(`cd ${q}`, `./install.sh --autostart${withClaudeCode ? " --with-claude-code" : ""}`);
  return {
    target, hasCheckout, resumes,
    shell: "/bin/sh",
    // Steps joined with ";" under `set -e`: a failing step ends the script. (With "&&" a failure
    // in the middle of the list does not trigger `set -e` and the success line would print.)
    args: ["-c", `set -e; ${steps.join("; ")}; echo; echo 'CorvinOS is installed. You can close this terminal.'`],
    display: shown.join("\n"),
  };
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
