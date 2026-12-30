package com.corvinlabs.corvinos.chat;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;

/** Finding, starting and installing CorvinOS, and the automatic setup (docs/ADR-0011). Mirrors shared/client/setup.mjs. */
public final class CorvinSetup {
    public static final String REPO_URL = "https://github.com/CorvinLabs/CorvinOS.git";
    /** The port install.sh always starts the console on (it has no port option); install.ps1 takes -Port, corvinos-serve --port. */
    public static final int DEFAULT_PORT = 8765;
    /** How long the hosts poll for the console (mirrors setup.mjs). */
    public static final int INSTALL_WAIT_MINUTES = 45;
    public static final int AFTER_INSTALL_WAIT_MINUTES = 5;
    public static final int START_WAIT_MINUTES = 3;

    private CorvinSetup() {
    }

    public static boolean windows() {
        return System.getProperty("os.name", "").toLowerCase().contains("win");
    }

    /** Finds an executable on PATH or in the user-level bin directories installers use. */
    public static String findExecutable(String name) {
        return findExecutable(name, null);
    }

    private static String env(String... names) {
        for (String n : names) {
            String v = System.getenv(n);
            if (v != null && !v.isEmpty()) {
                return v;
            }
        }
        return null;
    }

    /**
     * @param pathVar the PATH to search, e.g. the IDE's shell environment (an IDE started from the Dock has a minimal PATH of its
     *                own); null = this process' PATH
     */
    public static String findExecutable(String name, String pathVar) {
        // On Windows an npm install leaves an extensionless sh script next to claude.cmd: the real ones come first.
        List<String> exts = windows() ? List.of(".exe", ".cmd", ".bat", "") : List.of("");
        String home = System.getProperty("user.home", "");
        List<String> dirs = new ArrayList<>();
        String path = pathVar != null && !pathVar.isBlank() ? pathVar : System.getenv("PATH");
        if (path != null) {
            for (String d : path.split(File.pathSeparator)) {
                if (!d.isEmpty()) {
                    dirs.add(d);
                }
            }
        }
        // A GUI IDE (macOS Dock, JetBrains Toolbox, snap/flatpak) often has a shorter PATH than the person's shell, and a tool
        // installed after the IDE started is not on its PATH at all: the usual install places are searched too.
        if (windows()) {
            String up = env("USERPROFILE") != null ? env("USERPROFILE") : home;
            String pf = env("ProgramFiles", "PROGRAMFILES") != null ? env("ProgramFiles", "PROGRAMFILES") : "C:\\Program Files";
            String pf86 = env("ProgramFiles(x86)", "PROGRAMFILES(X86)") != null ? env("ProgramFiles(x86)", "PROGRAMFILES(X86)") : "C:\\Program Files (x86)";
            String local = env("LOCALAPPDATA") != null ? env("LOCALAPPDATA") : Paths.get(up, "AppData", "Local").toString();
            dirs.add(Paths.get(home, ".local", "bin").toString());
            dirs.add(Paths.get(up, ".local", "bin").toString());
            dirs.add(Paths.get(pf, "Git", "cmd").toString());
            dirs.add(Paths.get(pf86, "Git", "cmd").toString());
            dirs.add(Paths.get(local, "Programs", "Git", "cmd").toString());
            dirs.add(Paths.get(local, "Microsoft", "WinGet", "Links").toString());
            dirs.add(Paths.get(pf, "nodejs").toString());
            // npm's global folder (claude.cmd of an npm install lives here) and the native installer's own folder
            String roaming = env("APPDATA") != null ? env("APPDATA") : Paths.get(up, "AppData", "Roaming").toString();
            dirs.add(Paths.get(roaming, "npm").toString());
            dirs.add(Paths.get(up, ".claude", "local").toString());
        } else {
            dirs.add(Paths.get(home, ".local", "bin").toString());
            // Claude Code's own folder, npm / Bun / Volta / Nix user installs, and the package managers' prefixes (Apple Silicon and
            // Intel Homebrew, Linuxbrew, snap): none of them is on the PATH of an IDE started from the Dock, Toolbox or a snap
            dirs.add(Paths.get(home, ".claude", "local").toString());
            for (String rel : List.of(".npm-global/bin", ".bun/bin", ".volta/bin", ".nix-profile/bin")) {
                dirs.add(Paths.get(home, rel).toString());
            }
            dirs.addAll(List.of("/usr/local/bin", "/opt/homebrew/bin", "/home/linuxbrew/.linuxbrew/bin", "/snap/bin", "/usr/bin", "/bin"));
        }
        for (String d : dirs) {
            for (String e : exts) {
                Path p = Paths.get(d, name + e);
                if (Files.isRegularFile(p) && (windows() || Files.isExecutable(p))) {
                    return p.toString();
                }
            }
        }
        return null;
    }

    public static String defaultInstallDir() {
        return Paths.get(System.getProperty("user.home", ""), "CorvinOS").toString();
    }

    public static String shQuote(String s) {
        return "'" + s.replace("'", "'\"'\"'") + "'";
    }

    public static String psQuote(String s) {
        return "'" + s.replace("'", "''") + "'";
    }

    /** The port of a console address ("http://127.0.0.1:8799" -> 8799); the scheme's default without one; DEFAULT_PORT when unreadable. */
    public static int portOf(String baseUrl) {
        String s = (baseUrl == null ? "" : baseUrl).replaceAll("^[ \\t\\r\\n]+|[ \\t\\r\\n]+$", "");
        java.util.regex.Matcher m = ADDRESS.matcher(s);
        if (!m.matches()) {
            return DEFAULT_PORT;
        }
        String port = m.group(3);
        if (port != null && !port.isEmpty()) {
            if (port.length() > 5) {
                return DEFAULT_PORT;
            }
            int n = Integer.parseInt(port);
            return n >= 1 && n <= 65535 ? n : DEFAULT_PORT;
        }
        String scheme = m.group(1).toLowerCase(java.util.Locale.ROOT);
        return scheme.equals("https") ? 443 : scheme.equals("http") ? 80 : DEFAULT_PORT;
    }

    // scheme://[userinfo@]host[:port][/?#...]; the same pattern as ADDRESS in setup.mjs (a URL library answers differently in Node and
    // Java for "h_x", ":0", ":99999" or a leading space).
    private static final java.util.regex.Pattern ADDRESS = java.util.regex.Pattern.compile(
            "^([A-Za-z][A-Za-z0-9+.-]*)://(?:[^/?#@]*@)?(\\[[^\\]/?#]*\\]|[^:/?#\\[\\]]*)(?::([0-9]*))?(?:[/?#][\\s\\S]*)?$");

    /** corvinos-serve's arguments: no browser tab of its own, and the port of the console address the IDE talks to. */
    public static List<String> startArgs(int port) {
        return List.of("--no-browser", "--port", String.valueOf(port));
    }

    /** What the Start button says when corvinos-serve ends at once. */
    public static String startFailedHint(int code, int port) {
        return "CorvinOS stopped right away (exit code " + code + "). Is port " + port + " in use?";
    }

    private static final String DIR_SETTING = "Choose another directory in the install directory setting.";
    private static final String GIT_MISSING = "git was not found. Install git, then try again.";
    private static final String GIT_UNUSABLE = "git is not usable yet. On macOS run: xcode-select --install, wait until it has finished, then try again.";
    private static final String NOT_PLAIN = "This folder has its own commits, changes or an unfinished state that is not a plain download of CorvinOS, so nothing is changed in it. Delete it or choose another directory in the install directory setting.";
    private static final String NET_HINT = "GitHub is not reachable: check your network, proxy or TLS setup (HTTPS_PROXY, git config --global http.proxy), then try again.";
    private static final String OTHER_REPO = "This folder is not a git checkout of CorvinLabs/CorvinOS (its origin is something else), so nothing in it is run or changed. " + DIR_SETTING;
    // The origin a CorvinOS checkout may have: https or ssh, with or without ".git" (GitHub ignores the case of owner and name).
    private static final List<String> ORIGINS_SH = List.of("https://github.com/corvinlabs/corvinos", "https://github.com/corvinlabs/corvinos.git",
            "https://github.com/corvinlabs/corvinos/", "git@github.com:corvinlabs/corvinos", "git@github.com:corvinlabs/corvinos.git",
            "ssh://git@github.com/corvinlabs/corvinos", "ssh://git@github.com/corvinlabs/corvinos.git");
    private static final String ORIGIN_PS = "^(https://github\\.com/corvinlabs/corvinos(\\.git|/)?|(git@github\\.com:|ssh://git@github\\.com/)corvinlabs/corvinos(\\.git)?)$";
    private static final String UNSAFE_GIT = "This folder's git settings go beyond a plain download of CorvinOS (hooks, helpers, proxies, filters or includes), so nothing in it is run or changed. Delete it or choose another directory in the install directory setting.";
    // The only settings an interrupted `git clone` writes into .git/config. Anything else (core.fsmonitor, core.hooksPath, core.sshCommand,
    // http.*, include/includeIf, filter.*, url.*.insteadOf, credential.*) would run or redirect something on the person's behalf: refused.
    private static final String SAFE_CONFIG = "^(core\\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)|remote\\.origin\\.(url|fetch)|branch\\.[A-Za-z0-9_-]+\\.(remote|merge))$";

    /**
     * git as it is run on a folder that already exists: whatever its own .git/config says, no fsmonitor command, no hooks, no ssh command
     * and no credential helper runs. (A defence in depth: the resume check refuses such a config before git touches the folder.)
     */
    private static String hardenedGit(boolean win) {
        return "git -c core.fsmonitor= -c core.hooksPath=" + (win ? "NUL" : "/dev/null") + " -c core.sshCommand=ssh -c credential.helper= -c core.quotePath=false"
                + (win ? " " + LONG_PATHS : "");
    }

    // Windows: git refuses a path over 260 characters unless core.longpaths is set, and a checkout in a deep folder (OneDrive, a long user
    // name) has files past it - the clone or the download stops half-way. Set for every git command that writes the checkout.
    private static final String LONG_PATHS = "-c core.longpaths=true";
    // Windows: every run keeps a log (git's and the installer's lines, every message) in %TEMP%, also when it stops before install.ps1 or
    // its terminal is closed. A transcript that cannot start (a policy) does not stop the install. Mirrors setup.mjs.
    private static final String TRANSCRIPT = "try { Start-Transcript -Path (Join-Path $env:TEMP ('corvinos-setup-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')) -ErrorAction Stop | Out-Null } catch { }";
    private static final String LOG_HINT = "A log of the run is kept in %TEMP%\\corvinos-setup-<time>.log.";
    // Bringing an existing checkout up to date before its installer runs (mirrors setup.mjs): only a fast-forward of a clean checkout on
    // GitHub's default branch; anything else is left exactly as it is and the installer runs on the code that is there.
    private static final String KEEP = " It is left as it is, and the installer runs on the code that is there.";
    private static final String UPD_DONE = "The CorvinOS folder was brought up to date from GitHub (fast-forward).";
    private static final String UPD_CURRENT = "The CorvinOS folder is already up to date.";
    private static final String UPD_NET = "GitHub could not be reached to update the CorvinOS folder." + KEEP;
    private static final String UPD_BRANCH = "The CorvinOS folder is not on its default branch." + KEEP;
    private static final String UPD_DIRTY = "The CorvinOS folder has changes of its own." + KEEP;
    private static final String UPD_LOCAL = "The CorvinOS folder has commits that are not on GitHub's default branch." + KEEP;
    private static final String UPD_FAILED = "The CorvinOS folder could not be fast-forwarded." + KEEP;
    private static final String UPD_SHOWN = "(only a clean checkout on its default branch, without commits of its own)";

    /** What to run and what to tell the person first. {@code command} is the shell followed by its arguments. */
    public record Plan(String target, boolean hasCheckout, boolean resumes, String shell, List<String> args, String display, boolean repair) {
        public List<String> command() {
            List<String> c = new ArrayList<>();
            c.add(shell);
            c.addAll(args);
            return c;
        }
    }

    /** The file checks installPlan makes. Injectable, so the Windows cases are compared on Linux too (PrintPlans). */
    public interface Probe {
        boolean exists(String path);

        boolean isEmptyDir(String path);
    }

    private static boolean isEmptyDir(String p) {
        try (var ls = Files.list(Paths.get(p))) {
            return Files.isDirectory(Paths.get(p)) && ls.findAny().isEmpty();
        } catch (java.io.IOException | RuntimeException e) {
            return false;
        }
    }

    public static final Probe REAL_PROBE = new Probe() {
        @Override
        public boolean exists(String path) {
            try {
                return Files.exists(Paths.get(path));
            } catch (RuntimeException e) {
                return false;
            }
        }

        @Override
        public boolean isEmptyDir(String path) {
            return CorvinSetup.isEmptyDir(path);
        }
    };

    /**
     * Builds the install script; mirrors installPlan in shared/client/setup.mjs STEP FOR STEP (tests/print-plans.mjs and PrintPlans
     * compare the two) so both IDEs run the same script. {@code dir} must be absolute. It does what the README says (clone the public
     * repository, run its installer) and stops with a plain sentence, never a bare exit code, when git is missing or unusable or GitHub
     * cannot be reached. A CorvinOS checkout (installer, pyproject.toml and .corvin_repo) whose origin is CorvinLabs/CorvinOS is not
     * cloned again (nothing is pulled), an interrupted clone without commits or changes of its own is completed, an empty folder is
     * cloned into and any other folder is refused. {@code port} goes to install.ps1 -Port (install.sh has no port option).
     */
    public static Plan installPlan(String dir, boolean withClaudeCode, boolean win, int port, Probe probe) {
        return installPlan(dir, withClaudeCode, win, port, probe, false);
    }

    /** {@code repair}: install.sh --repair / install.ps1 -Repair on a checkout that is there (never a download into a folder without one). */
    public static Plan installPlan(String dir, boolean withClaudeCode, boolean win, int port, Probe probe, boolean repair) {
        String target = dir == null || dir.isEmpty() ? defaultInstallDir() : dir;
        boolean abs = win ? target.matches("(?s)^([A-Za-z]:[\\\\/]|[\\\\/]).*") : target.startsWith("/");
        if (!abs) {
            throw new IllegalArgumentException("The install directory must be an absolute path");
        }
        if (target.matches("(?s).*[\0\r\n].*")) {
            throw new IllegalArgumentException("The install directory contains invalid characters");
        }
        // PowerShell also ends a single-quoted string at the typographic quotes U+2018..U+201B.
        if (win && target.matches("(?s).*[‘-‛].*")) {
            throw new IllegalArgumentException("The install directory contains a typographic quote. " + DIR_SETTING);
        }
        String sep = win ? "\\" : "/";
        String installer = win ? "install.ps1" : "install.sh";
        boolean marked = probe.exists(target + sep + installer) && probe.exists(target + sep + "pyproject.toml");
        boolean hasCheckout = marked && probe.exists(target + sep + ".corvin_repo");
        boolean partialClone = !hasCheckout && probe.exists(target + sep + ".git");
        if (marked && !hasCheckout && !partialClone) {
            throw new IllegalArgumentException(target + " holds an " + installer + " but is not a CorvinOS checkout (no .corvin_repo), so it is not run. " + DIR_SETTING);
        }
        // Its origin cannot be checked without .git (a ZIP download): said here, before the confirmation would promise a re-run.
        if (hasCheckout && !probe.exists(target + sep + ".git")) {
            throw new IllegalArgumentException(target + " holds CorvinOS but is not a git checkout (no .git, for example a ZIP download), so its installer is not run from here. Clone CorvinOS with git, or "
                    + Character.toLowerCase(DIR_SETTING.charAt(0)) + DIR_SETTING.substring(1));
        }
        boolean occupied = !hasCheckout && !partialClone && probe.exists(target) && !probe.isEmptyDir(target);
        if (occupied) {
            throw new IllegalArgumentException(target + " exists and is not a CorvinOS checkout. " + DIR_SETTING);
        }
        // Repair runs the installer of a checkout that is there: never a download into a folder that holds none.
        if (repair && !hasCheckout) {
            throw new IllegalArgumentException("Repair runs the installer in " + target + ", and that folder holds no CorvinOS checkout, so nothing was changed. " + DIR_SETTING);
        }
        boolean resumes = partialClone;
        int p = port > 0 ? port : DEFAULT_PORT;
        if (win) {
            String q = psQuote(target);
            String url = psQuote(REPO_URL);
            String git = hardenedGit(true);
            String originCheck = "$u = " + git + " -C " + q + " remote get-url origin 2>$null; if (-not (\"$u\" -match '" + ORIGIN_PS + "')) { " + say(OTHER_REPO, true) + "; exit 1 }";
            List<String> steps = new ArrayList<>();
            steps.add(TRANSCRIPT);
            // Tools installed after the IDE started are not on its PATH: take the current machine and user PATH too.
            steps.add("$env:Path = $env:Path + ';' + [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:ProgramFiles + '\\Git\\cmd;' + [Environment]::GetEnvironmentVariable('ProgramFiles(x86)') + '\\Git\\cmd;' + $env:LOCALAPPDATA + '\\Programs\\Git\\cmd'");
            steps.add("if ($PSVersionTable.PSVersion.Major -le 5) { $env:PSModulePath = \"$env:ProgramFiles\\WindowsPowerShell\\Modules;\" + \"$env:windir\\system32\\WindowsPowerShell\\v1.0\\Modules\" }");
            steps.add("[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12");
            steps.add("$env:GIT_TERMINAL_PROMPT = '0'; $env:GIT_HTTP_LOW_SPEED_LIMIT = '1000'; $env:GIT_HTTP_LOW_SPEED_TIME = '30'");
            steps.add("if (-not (Get-Command git -ErrorAction SilentlyContinue)) { " + say(GIT_MISSING, true) + "; exit 1 }");
            if (hasCheckout) {
                steps.add(originCheck);
                // Up to date first, from the address itself (the origin was checked above): GitHub's default branch, fetched into FETCH_HEAD
                // only, and a fast-forward only of a clean checkout on that branch. Every other state is said and left alone.
                steps.add("$r = @(git ls-remote --symref " + url + " HEAD 2>$null); $d = ''; foreach ($x in $r) { if (\"$x\" -match '^ref: refs/heads/(\\S+)\\s+HEAD$') { $d = $Matches[1] } }; "
                        + "$b = \"$(" + git + " -C " + q + " symbolic-ref -q --short HEAD 2>$null)\"; $s = @(" + git + " -C " + q + " status --porcelain --untracked-files=no 2>$null); $sc = $LASTEXITCODE; "
                        + "if (-not $d) { " + say(UPD_NET, true) + " } elseif ($b -cne $d) { " + say(UPD_BRANCH, true) + " } elseif (($sc -ne 0) -or (@($s | Where-Object { $_ }).Count -gt 0)) { " + say(UPD_DIRTY, true) + " } "
                        + "else { " + git + " -C " + q + " fetch --quiet " + url + " \"refs/heads/$d\"; if ($LASTEXITCODE -ne 0) { " + say(UPD_NET, true) + " } else { $h = \"$(" + git + " -C " + q + " rev-parse HEAD)\"; $f = \"$(" + git + " -C " + q + " rev-parse FETCH_HEAD)\"; "
                        + "if ($h -eq $f) { " + say(UPD_CURRENT, true) + " } else { " + git + " -C " + q + " merge-base --is-ancestor HEAD FETCH_HEAD; if ($LASTEXITCODE -ne 0) { " + say(UPD_LOCAL, true) + " } "
                        + "else { " + git + " -C " + q + " merge --ff-only --quiet FETCH_HEAD; if ($LASTEXITCODE -eq 0) { " + say(UPD_DONE, true) + " } else { " + say(UPD_FAILED, true) + " } } } } }");
            } else {
                steps.add("git ls-remote --exit-code " + url + " HEAD *> $null");
                steps.add("if ($LASTEXITCODE -ne 0) { " + say(NET_HINT, true) + "; exit 1 }");
                if (partialClone) {
                    // The folder's own git settings are read as data (--file reads no includes) before any git command runs in it.
                    steps.add("$g = Get-Item -LiteralPath " + psQuote(target + sep + ".git") + " -Force -ErrorAction SilentlyContinue; if ((-not $g) -or (-not $g.PSIsContainer) -or ($g.Attributes -band [IO.FileAttributes]::ReparsePoint) -or (Test-Path -LiteralPath (Join-Path $g.FullName 'commondir'))) { " + say(UNSAFE_GIT, true) + "; exit 1 }");
                    steps.add("$c = @(git config --file (Join-Path $g.FullName 'config') --name-only --list 2>$null); if (($LASTEXITCODE -ne 0) -or (@($c | Where-Object { $_ -and ($_ -cnotmatch '" + SAFE_CONFIG + "') }).Count -gt 0)) { " + say(UNSAFE_GIT, true) + "; exit 1 }");
                    steps.add(originCheck);
                    steps.add("$h = " + git + " -C " + q + " rev-parse -q --verify HEAD 2>$null; $o = " + git + " -C " + q + " rev-parse -q --verify refs/remotes/origin/HEAD 2>$null; if ($h -and ($h -ne $o)) { " + say(NOT_PLAIN, true) + "; exit 1 }; if ((-not $h) -and (@(Get-ChildItem -LiteralPath " + q + " -Force | Where-Object { $_.Name -ne '.git' }).Count -gt 0)) { " + say(NOT_PLAIN, true) + "; exit 1 }");
                    // Changed or staged files are the person's work: only files that are MISSING (what a cut-off checkout leaves) may be restored.
                    steps.add("$s = @(" + git + " -C " + q + " status --porcelain --untracked-files=no 2>$null); if (($LASTEXITCODE -ne 0) -or (@($s | Where-Object { $_ -and ($_ -notmatch '^(D | D) ') }).Count -gt 0)) { " + say(NOT_PLAIN, true) + "; exit 1 }");
                    // From the address itself, not from "origin": the folder's remote settings are not trusted.
                    steps.add(git + " -C " + q + " fetch --depth 1 " + url + " HEAD");
                    steps.add("if ($LASTEXITCODE -ne 0) { " + say("The download could not be completed.", true) + "; exit $LASTEXITCODE }");
                    // reset --hard overwrites untracked files in its way: each one the download brings must hold exactly the download's own
                    // content (what a cut-off checkout left on disk), at HEAD or at the fetched tip. Anything else is the person's work.
                    steps.add("$enc = New-Object System.Text.UTF8Encoding $false; $OutputEncoding = $enc; [Console]::OutputEncoding = $enc; $u = @(" + git + " -C " + q + " ls-files -o); if ($LASTEXITCODE -ne 0) { " + say(NOT_PLAIN, true)
                            + "; exit 1 }; $t = @{}; foreach ($x in @(" + git + " -C " + q + " ls-tree -r -t --name-only FETCH_HEAD)) { $t[$x] = 1 }; $c = @($u | Where-Object { $_ -and $t.ContainsKey($_) }); if ($c.Count -gt 0) { $a = @{}; foreach ($x in @("
                            + git + " -C " + q + " ls-tree -r HEAD 2>$null) + @(" + git + " -C " + q + " ls-tree -r FETCH_HEAD)) { $a[($x -replace '^\\S+ \\S+ ', '')] = 1 }; $hs = @($c | " + git + " -C " + q
                            + " hash-object --stdin-paths); for ($i = 0; $i -lt $c.Count; $i++) { if (($i -ge $hs.Count) -or (-not $a.ContainsKey(\"$($hs[$i])`t$($c[$i])\"))) { " + say(NOT_PLAIN, true) + "; exit 1 } } }");
                    steps.add(git + " -C " + q + " reset --hard FETCH_HEAD");
                    steps.add("if ($LASTEXITCODE -ne 0) { " + say("The download could not be completed.", true) + "; exit $LASTEXITCODE }");
                } else {
                    steps.add("git " + LONG_PATHS + " clone --depth 1 " + url + " " + q);
                    steps.add("if ($LASTEXITCODE -ne 0) { " + say("git clone failed. See the lines above.", true) + "; exit $LASTEXITCODE }");
                }
            }
            // -Port always: without it install.ps1 moves to the next free port when 8765 is busy, and the IDE would wait on 8765.
            String run = "& .\\install.ps1 -NoBrowser -Port " + p + (withClaudeCode ? "" : " -NoClaudeCode") + (repair ? " -Repair" : "");
            // Stop only from here on: a native command's stderr must not end the script before its exit code was read (Windows PowerShell 5.1).
            steps.add("$ErrorActionPreference = 'Stop'");
            steps.add("Set-Location -LiteralPath " + q);
            steps.add(run);
            steps.add("exit $LASTEXITCODE");
            List<String> shown = new ArrayList<>();
            if (!hasCheckout) {
                shown.add(partialClone ? "git -C " + q + " fetch --depth 1 " + url + " HEAD; git -C " + q + " reset --hard FETCH_HEAD"
                        : "git " + LONG_PATHS + " clone --depth 1 " + url + " " + q);
            } else {
                shown.add("git -C " + q + " fetch " + url + " <default branch>; git -C " + q + " merge --ff-only FETCH_HEAD   " + UPD_SHOWN);
            }
            shown.add("Set-Location -LiteralPath " + q);
            shown.add(run);
            return new Plan(target, hasCheckout, resumes, "powershell.exe",
                    List.of("-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", String.join("; ", steps)), String.join("\n", shown), repair);
        }
        String q = shQuote(target);
        String url = shQuote(REPO_URL);
        String git = hardenedGit(false);
        String originCheck = "o=$(" + git + " -C " + q + " remote get-url origin 2>/dev/null | tr 'A-Z' 'a-z'); case \"$o\" in " + String.join("|", ORIGINS_SH)
                + ") ;; *) " + say(OTHER_REPO, false) + "; exit 1;; esac";
        List<String> steps = new ArrayList<>();
        // A GUI IDE's PATH is often shorter than the shell's (macOS Dock, snap, flatpak): the usual places are added AFTER it, so what
        // the person has on their PATH still wins; ${PATH:+...} keeps an empty PATH from turning into "the current directory".
        steps.add("export PATH=\"${PATH:+$PATH:}$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin\"");
        // no prompt, and a network that stalls ends the step instead of hanging the terminal
        steps.add("export GIT_TERMINAL_PROMPT=0 GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=30");
        steps.add("command -v git >/dev/null 2>&1 || { " + say(GIT_MISSING, false) + "; exit 1; }");
        // macOS: /usr/bin/git is a stub until the Command Line Tools exist; a Homebrew git, if there is one, is used instead
        steps.add("git --version >/dev/null 2>&1 || { for d in /opt/homebrew/bin /usr/local/bin; do if [ -x \"$d/git\" ]; then PATH=\"$d:$PATH\"; break; fi; done; git --version >/dev/null 2>&1; } || { " + say(GIT_UNUSABLE, false) + "; exit 1; }");
        if (hasCheckout) {
            steps.add(originCheck);
            // Up to date first (mirrors setup.mjs): GitHub's default branch into FETCH_HEAD only, a fast-forward only of a clean checkout on that
            // branch; every other state is said and left alone, and no step here stops the install.
            steps.add("r=$(git ls-remote --symref " + url + " HEAD 2>/dev/null) || r=''; d=$(printf '%s\\n' \"$r\" | awk '$1 == \"ref:\" && $3 == \"HEAD\" { sub(\"^refs/heads/\", \"\", $2); print $2 }'); "
                    + "b=$(" + git + " -C " + q + " symbolic-ref -q --short HEAD 2>/dev/null || true); "
                    + "if [ -z \"$d\" ]; then " + say(UPD_NET, false) + "; elif [ \"$b\" != \"$d\" ]; then " + say(UPD_BRANCH, false) + "; "
                    + "elif [ -n \"$(" + git + " -C " + q + " status --porcelain --untracked-files=no 2>/dev/null || echo x)\" ]; then " + say(UPD_DIRTY, false) + "; "
                    + "elif ! " + git + " -C " + q + " fetch --quiet " + url + " \"refs/heads/$d\"; then " + say(UPD_NET, false) + "; "
                    + "elif [ \"$(" + git + " -C " + q + " rev-parse HEAD)\" = \"$(" + git + " -C " + q + " rev-parse FETCH_HEAD)\" ]; then " + say(UPD_CURRENT, false) + "; "
                    + "elif ! " + git + " -C " + q + " merge-base --is-ancestor HEAD FETCH_HEAD; then " + say(UPD_LOCAL, false) + "; "
                    + "elif " + git + " -C " + q + " merge --ff-only --quiet FETCH_HEAD; then " + say(UPD_DONE, false) + "; else " + say(UPD_FAILED, false) + "; fi");
        } else {
            steps.add("git ls-remote --exit-code " + url + " HEAD >/dev/null 2>&1 || { " + say(NET_HINT, false) + "; exit 1; }");
            if (partialClone) {
                // The folder's own git settings are read as data (--file reads no includes) before any git command runs in it: a .git that is
                // a link, a file or a worktree pointer, or a config with anything an interrupted clone does not write, is refused.
                steps.add("if [ ! -d " + shQuote(target + sep + ".git") + " ] || [ -L " + shQuote(target + sep + ".git") + " ] || [ -e " + shQuote(target + sep + ".git/commondir") + " ]; then " + say(UNSAFE_GIT, false) + "; exit 1; fi");
                steps.add("c=$(git config --file " + shQuote(target + sep + ".git/config") + " --name-only --list 2>/dev/null) || { " + say(UNSAFE_GIT, false) + "; exit 1; }; if printf '%s\\n' \"$c\" | grep -v -E -e '" + SAFE_CONFIG + "' -e '^$' >/dev/null; then " + say(UNSAFE_GIT, false) + "; exit 1; fi");
                steps.add(originCheck);
                // Only a plain, unfinished download is completed: no commit yet, or HEAD is exactly the source's tip. A folder with commits of its
                // own (or any other state) is left alone: `reset --hard` would throw their work away.
                steps.add("h=$(" + git + " -C " + q + " rev-parse -q --verify HEAD 2>/dev/null || true); o=$(" + git + " -C " + q + " rev-parse -q --verify refs/remotes/origin/HEAD 2>/dev/null || true); if [ -n \"$h\" ] && [ \"$h\" != \"$o\" ]; then " + say(NOT_PLAIN, false) + "; exit 1; fi; if [ -z \"$h\" ] && ls -A " + q + " | grep -v -x -F .git >/dev/null; then " + say(NOT_PLAIN, false) + "; exit 1; fi");
                // Changed or staged files are the person's work: only files that are MISSING (what a cut-off checkout leaves) may be restored.
                steps.add("s=$(" + git + " -C " + q + " status --porcelain --untracked-files=no 2>/dev/null) || { " + say(NOT_PLAIN, false) + "; exit 1; }; if printf '%s\\n' \"$s\" | grep -v -e '^D  ' -e '^ D ' -e '^$' >/dev/null; then " + say(NOT_PLAIN, false) + "; exit 1; fi");
                // From the address itself, not from "origin": the folder's remote settings are not trusted.
                steps.add(git + " -C " + q + " fetch --depth 1 " + url + " HEAD");
                // reset --hard overwrites untracked files in its way: each one the download brings must hold exactly the download's own
                // content (what a cut-off checkout left on disk), at HEAD or at the fetched tip. Anything else is the person's work.
                steps.add("f=$(mktemp \"${TMPDIR:-/tmp}/corvin-resume.XXXXXX\"); trap 'rm -f \"$f\" \"$f.c\" \"$f.a\"' EXIT; " + git + " -C " + q + " ls-files -o > \"$f\" || { " + say(NOT_PLAIN, false)
                        + "; exit 1; }; { " + git + " -C " + q + " ls-tree -r -t --name-only FETCH_HEAD | grep -F -x -f \"$f\" || true; } > \"$f.c\"; { " + git + " -C " + q + " ls-tree -r HEAD 2>/dev/null || true; "
                        + git + " -C " + q + " ls-tree -r FETCH_HEAD; } | sed 's/^[^ ]* [^ ]* //' > \"$f.a\"; if [ -s \"$f.c\" ] && " + git + " -C " + q + " hash-object --stdin-paths < \"$f.c\" | paste - \"$f.c\" | grep -v -F -x -f \"$f.a\" >/dev/null; then "
                        + say(NOT_PLAIN, false) + "; exit 1; fi");
                steps.add(git + " -C " + q + " reset --hard FETCH_HEAD");
            } else {
                steps.add("git clone --depth 1 " + url + " " + q);
            }
        }
        // `sh`, not ./install.sh: the installer is POSIX sh (its header says so), and a checkout copied without the execute bit still runs.
        String run = "sh ./install.sh" + (withClaudeCode ? " --with-claude-code" : "") + (repair ? " --repair" : "");
        steps.add("cd " + q);
        steps.add(run);
        List<String> shown = new ArrayList<>();
        if (!hasCheckout) {
            shown.add(partialClone ? "git -C " + q + " fetch --depth 1 " + url + " HEAD && git -C " + q + " reset --hard FETCH_HEAD"
                    : "git clone --depth 1 " + url + " " + q);
        } else {
            shown.add("git -C " + q + " fetch " + url + " <default branch> && git -C " + q + " merge --ff-only FETCH_HEAD   " + UPD_SHOWN);
        }
        shown.add("cd " + q);
        shown.add(run);
        // Steps joined with ";" under `set -e`: a failing step ends the script. (With "&&" a failure
        // in the middle of the list does not trigger `set -e` and the success line would print.)
        return new Plan(target, hasCheckout, resumes, "/bin/sh",
                List.of("-c", "set -e; " + String.join("; ", steps) + "; echo; echo '" + (repair ? "CorvinOS was repaired" : "CorvinOS is installed") + ". You can close this terminal.'"),
                String.join("\n", shown), repair);
    }

    private static String say(String text, boolean win) {
        return win ? "Write-Host " + psQuote(text) : "echo " + shQuote(text);
    }

    public static Plan installPlan(String dir, boolean withClaudeCode, boolean win) {
        return installPlan(dir, withClaudeCode, win, DEFAULT_PORT, REAL_PROBE);
    }

    public static Plan installPlan(String dir, boolean withClaudeCode, int port) {
        return installPlan(dir, withClaudeCode, windows(), port, REAL_PROBE);
    }

    /** One choice of the install confirmation: its label and the withClaudeCode its plan is built with. */
    public record Button(String label, boolean withClaudeCode) {
    }

    /** The install confirmation; mirrors installDialog in setup.mjs (PrintPlans compares them). Cancel is the host's own button. */
    public record Dialog(String title, String message, List<Button> buttons) {
    }

    public static Dialog installDialog(String dir, boolean win, int port, boolean claudeMissing, String place, Probe probe) {
        return installDialog(dir, win, port, claudeMissing, place, probe, false);
    }

    /** {@code repair}: the confirmation of Repair CorvinOS (one button, "Repair"); mirrors installDialog in setup.mjs. */
    public static Dialog installDialog(String dir, boolean win, int port, boolean claudeMissing, String place, Probe probe, boolean repair) {
        int p = port > 0 ? port : DEFAULT_PORT;
        // Windows: install.ps1 cannot install Claude Code (-NoClaudeCode only skips its detection), so it is never promised there. A repair
        // installs nothing new.
        boolean offerClaude = claudeMissing && !win && !repair;
        Plan plan = installPlan(dir, offerClaude, win, p, probe, repair);
        String update = "It is first brought up to date from GitHub when that is safe (a fast-forward of a clean checkout on its default branch; a folder with changes or commits of its own, or on another branch, is left as it is).";
        String what = repair
                ? "This runs the CorvinOS installer in " + plan.target() + " again in repair mode (" + (win ? "-Repair" : "--repair") + "): it rebuilds what is broken (for example the console's web interface) and restarts a console that does not serve. Your data and the audit records are kept. " + update
                : plan.hasCheckout()
                ? "CorvinOS is already in " + plan.target() + ". " + update + " Then its installer runs again."
                : plan.resumes()
                ? "An unfinished download of CorvinOS was found in " + plan.target() + "; it is completed, then the installer runs."
                : "This clones the public CorvinOS repository to " + plan.target() + " and runs its installer.";
        StringBuilder message = new StringBuilder(what + " The " + place + " shows every step:\n\n" + plan.display() + "\n\n"
                + (repair ? "The console comes back on 127.0.0.1:" + (win ? p : DEFAULT_PORT) + ". "
                : "The installer downloads uv, Python packages and Node.js, sets up CorvinOS and starts its console on 127.0.0.1:" + (win ? p : DEFAULT_PORT) + ". ")
                + "It stops with a plain message if git is missing, GitHub cannot be reached or a step fails.");
        if (!win && p != DEFAULT_PORT) {
            message.append("\n\nThe console address is set to port ").append(p).append(", but the installer starts the console on ").append(DEFAULT_PORT)
                    .append(": set the address to 127.0.0.1:").append(DEFAULT_PORT).append(", or change the port after installing.");
        }
        if (claudeMissing && win && !repair) {
            message.append("\n\nThe chat runs on the Claude Code CLI, which was not found. The Windows installer does not install it: once CorvinOS runs, the setup card offers Install Claude Code (Anthropic's installer, asked for separately).");
        } else if (offerClaude) {
            message.append("\n\nThe chat runs on the Claude Code CLI, which was not found. Install also runs Anthropic's installer from claude.ai (--with-claude-code); Install without Claude Code leaves it out, and the setup card offers it later. You sign in to Claude afterwards.");
        }
        List<Button> buttons = repair
                ? List.of(new Button("Repair", false))
                : offerClaude
                ? List.of(new Button("Install", true), new Button("Install without Claude Code", false))
                : List.of(new Button("Install", false));
        return new Dialog(repair ? "Repair CorvinOS on this computer?" : "Install CorvinOS on this computer?", message.toString(), buttons);
    }

    /** The exit code an installer uses for "installed, but the console is not serving": install.sh 2, install.ps1 3. */
    public static int consoleDownExit(boolean win) {
        return win ? 3 : 2;
    }

    /** What the host does when the installer ended; mirrors installEnded in setup.mjs. {@code code} null = closed or stopped. */
    public record Ended(String kind, int waitMinutes, String hint) {
    }

    // What a boot that the audit-chain tripwire refused leaves in the installer's output (mirrors CHAIN_REFUSED in setup.mjs).
    private static final java.util.regex.Pattern CHAIN_REFUSED = java.util.regex.Pattern.compile("boot tripwire refused|chain_replaced|audit_chain_intact|tail_truncated|TripwireError");

    /** True when an installer's output says the console's boot check refused the audit chain (leftovers of an earlier installation). */
    public static boolean chainRefused(String log) {
        return log != null && CHAIN_REFUSED.matcher(log).find();
    }

    /** The uninstaller command a person runs for the checkout in {@code target} (never run by the IDE); mirrors uninstallCommand. */
    public static String uninstallCommand(String target, boolean win) {
        String at = target == null || target.isEmpty() ? "" : target + (win ? "\\" : "/");
        return win ? "powershell -ExecutionPolicy Bypass -File \"" + at + "uninstall.ps1\"" : "bash \"" + at + "uninstall.sh\"";
    }

    public static Ended installEnded(Integer code, boolean win, String place) {
        return installEnded(code, win, place, "", "", false);
    }

    /**
     * {@code log}: the run's output as far as the host could read it; {@code target}: the install folder. "chainRefused" = the boot tripwire
     * refused the audit chain (leftovers of an earlier installation): the hint names the uninstaller; the IDE never deletes or runs anything.
     */
    public static Ended installEnded(Integer code, boolean win, String place, String log, String target, boolean repair) {
        if (code != null && code == 0) {
            return new Ended("installed", AFTER_INSTALL_WAIT_MINUTES, "");
        }
        if (code == null) {
            return new Ended("closed", 0, "The installer was closed before it finished. The next setup run continues where it stopped.");
        }
        if (chainRefused(log)) {
            return new Ended("chainRefused", 0, "CorvinOS is installed, but its console refused to start: leftovers of an earlier CorvinOS installation block the start "
                    + "(the boot check found audit records that do not belong to this installation, \"chain_replaced\", and stops on that by design). Run the CorvinOS uninstaller: "
                    + uninstallCommand(target, win) + " - it backs up your data first and asks before it removes anything. Then the setup runs again. The " + place + " names the details.");
        }
        if (code == consoleDownExit(win)) {
            return new Ended("consoleDown", AFTER_INSTALL_WAIT_MINUTES, "CorvinOS is installed, but its console did not come up (exit code " + code + "). The " + place + " names the reason; the setup starts it again by itself.");
        }
        return new Ended("failed", 0, "The installer stopped with exit code " + code + ". The " + place + " says why (git, network, proxy, disk); fix that, and the setup continues where it stopped."
                + (win ? " " + LOG_HINT : ""));
    }

    /**
     * Where an installer run leaves its output for the host to read after it ended; mirrors installLogSources in setup.mjs. Windows: the run's
     * transcript files (TEMP, "corvinos-setup-*.log"); POSIX: install.sh's log. Each entry is {dir, prefix, suffix} or {file} (null fields unused).
     */
    public record LogSource(String dir, String prefix, String suffix, String file) {
    }

    public static List<LogSource> installLogSources(boolean win, java.util.function.Function<String, String> env, String home) {
        if (win) {
            String tmp = env.apply("TEMP");
            if (tmp == null || tmp.isEmpty()) {
                tmp = env.apply("TMP");
            }
            return tmp == null || tmp.isEmpty() ? List.of() : List.of(new LogSource(tmp, "corvinos-setup-", ".log", null));
        }
        String own = env.apply("CORVIN_INSTALL_LOG");
        if (own != null && !own.isEmpty()) {
            return List.of(new LogSource(null, null, null, own));
        }
        String state = env.apply("XDG_STATE_HOME");
        if (state == null || state.isEmpty()) {
            state = home == null || home.isEmpty() ? "" : home + "/.local/state";
        }
        return state.isEmpty() ? List.of() : List.of(new LogSource(null, null, null, state + "/corvinos/corvinos-install.log"));
    }

    /**
     * The output of the run that started at {@code since}, as far as a file holds it (mirrors readRunLog in setup.mjs): the newest log of
     * {@code sources} written since the run began, its last 256 KiB; "" when there is none. Read only; nothing is changed or removed.
     */
    public static String readRunLog(List<LogSource> sources, long since) {
        java.nio.file.Path best = null;
        long bestTime = 0;
        List<java.nio.file.Path> files = new ArrayList<>();
        for (LogSource src : sources) {
            if (src.file() != null) {
                files.add(java.nio.file.Paths.get(src.file()));
            } else if (src.dir() != null) {
                try (var ls = java.nio.file.Files.list(java.nio.file.Paths.get(src.dir()))) {
                    ls.filter(f -> {
                        String n = f.getFileName().toString();
                        return n.startsWith(src.prefix()) && n.endsWith(src.suffix());
                    }).forEach(files::add);
                } catch (java.io.IOException | RuntimeException ignored) {
                    // not there
                }
            }
        }
        for (java.nio.file.Path f : files) {
            try {
                if (!java.nio.file.Files.isRegularFile(f)) {
                    continue;
                }
                long t = java.nio.file.Files.getLastModifiedTime(f).toMillis();
                if (t >= since - 5000 && (best == null || t > bestTime)) {
                    best = f;
                    bestTime = t;
                }
            } catch (java.io.IOException | RuntimeException ignored) {
                // not there
            }
        }
        if (best == null) {
            return "";
        }
        try (java.io.RandomAccessFile raf = new java.io.RandomAccessFile(best.toFile(), "r")) {
            long size = raf.length();
            int len = (int) Math.min(size, 256 * 1024);
            byte[] buf = new byte[len];
            raf.seek(size - len);
            raf.readFully(buf);
            // PowerShell's transcript may be UTF-16 (Windows PowerShell 5.1): the markers are ASCII, so the NULs are dropped before matching
            return new String(buf, java.nio.charset.StandardCharsets.UTF_8).replace("\u0000", "");
        } catch (java.io.IOException | RuntimeException e) {
            return "";
        }
    }

    /**
     * Whether a folder's {@code docs/} can hold a Corvin project's knowledge base (mirrors docsState in setup.mjs). Corvin keeps that
     * knowledge base in docs/ and the scaffold refuses a docs/ that already holds something it did not create, so a retrofit would fail
     * after the project was already registered. "free" = absent or empty; "own" = made by the knowledge-base scaffold; "occupied" = the
     * person's own files (or a link).
     */
    public static String docsState(String folder) {
        Path docs = Paths.get(folder, "docs");
        java.nio.file.attribute.BasicFileAttributes st;
        try {
            st = Files.readAttributes(docs, java.nio.file.attribute.BasicFileAttributes.class, java.nio.file.LinkOption.NOFOLLOW_LINKS);
        } catch (java.io.IOException | RuntimeException e) {
            return "free";
        }
        if (st.isSymbolicLink() || !st.isDirectory()) {
            return "occupied";
        }
        if (Files.exists(docs.resolve("kb").resolve("_meta").resolve("tenant_kb.json"))) {
            return "own";
        }
        try (var ls = Files.list(docs)) {
            return ls.findAny().isEmpty() ? "free" : "occupied";
        } catch (java.io.IOException | RuntimeException e) {
            return "occupied";
        }
    }

    /**
     * Whether the download of a setup is complete: the installer and the .corvin_repo marker are in the install directory. Mirrors
     * installProgress in shared/client/setup.mjs (the onboarding view turns it into the Download step). Reads, never writes.
     */
    public static boolean checkoutPresent(String dir, boolean win, Probe probe) {
        String target = dir == null || dir.isBlank() ? defaultInstallDir() : dir;
        String sep = win ? "\\" : "/";
        return probe.exists(target + sep + (win ? "install.ps1" : "install.sh")) && probe.exists(target + sep + ".corvin_repo");
    }

    /** The onboarding view's error kind for a connection error code. Mirrors errorKindOf in shared/client/setup.mjs. */
    public static String errorKindOf(String code) {
        return errorKindOf(code, 0);
    }

    /** {@code status}: an error without a code that carries an HTTP status came from a console that answered ("api"). */
    public static String errorKindOf(String code, int status) {
        if (code == null || code.isEmpty()) {
            return status > 0 ? "api" : "unreachable";
        }
        if ("unreachable".equals(code)) {
            return "unreachable";
        }
        if ("bad_url".equals(code) || "not_loopback".equals(code) || "tls".equals(code)) {
            return "address";
        }
        return "api";
    }

    // ---- the automatic setup (docs/ADR-0011) ---------------------------------------------------------------------------------------------
    // Mirrors setup.mjs: one pure decision (autoSetupPlan, compared with Node by PrintPlans / tests/print-plans.mjs), and two files in a
    // per-user folder shared by every IDE window and by both IDEs on this computer - a lock while a run goes on, the attempt record.

    /** After an automatic attempt that did not bring a console up, the next AUTOMATIC one waits at least this long (Retry does not wait). */
    public static final int AUTO_RETRY_MINUTES = 60;
    /** A lock older than this is stale whoever holds it: longer than any run waits. */
    public static final int AUTO_LOCK_STALE_MINUTES = 60;
    public static final String AUTO_LOCK_FILE = "auto-setup.lock";
    public static final String AUTO_STATE_FILE = "auto-setup.json";
    private static final com.google.gson.Gson AUTO_GSON = new com.google.gson.Gson();

    /** The automatic setup's per-user folder (mirrors autoStateDir in setup.mjs); "" when no home is known. */
    public static String autoStateDir(String platform, java.util.function.Function<String, String> env, String home) {
        boolean hasHome = home != null && !home.isEmpty();
        if ("win32".equals(platform)) {
            String local = env.apply("LOCALAPPDATA");
            if (local == null || local.isEmpty()) {
                local = hasHome ? home + "\\AppData\\Local" : "";
            }
            return local.isEmpty() ? "" : local + "\\corvinos-ide";
        }
        if ("darwin".equals(platform)) {
            return hasHome ? home + "/Library/Application Support/corvinos-ide" : "";
        }
        String xdg = env.apply("XDG_STATE_HOME");
        if (xdg == null || !xdg.startsWith("/")) {
            xdg = hasHome ? home + "/.local/state" : "";
        }
        return xdg.isEmpty() ? "" : xdg + "/corvinos-ide";
    }

    /** This computer's folder of the automatic setup. */
    public static String autoStateDir() {
        String os = System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT);
        String platform = os.contains("win") ? "win32" : os.contains("mac") ? "darwin" : "linux";
        return autoStateDir(platform, System::getenv, System.getProperty("user.home", ""));
    }

    /**
     * The attempt record: attempts, lastAttemptAt (ms), lastError, and (setup.mjs readAutoState) phase "running" while an attempt goes on (or
     * was cut off: nobody holds the lock then), the step it is at, and how many attempts in a row were cut off.
     */
    public record AutoState(int attempts, long lastAttemptAt, String lastError, String phase, String step, int interrupts) {
        public static final AutoState NONE = new AutoState(0, 0, "");

        /** A record without a phase: an attempt that ended (the form before 0.6.126). */
        public AutoState(int attempts, long lastAttemptAt, String lastError) {
            this(attempts, lastAttemptAt, lastError, "", "", 0);
        }

        /** This record, ended without a console: phase "failed" with the cause. */
        public AutoState failed(String why) {
            return new AutoState(attempts, lastAttemptAt, why, "failed", step, interrupts);
        }
    }

    /** Mirrors setup.mjs MAX_RESUMES. */
    public static final int MAX_RESUMES = 3;

    /** Mirrors setup.mjs attemptInterrupted: an attempt still "running" whose lock is free was cut off and is resumed at once. */
    public static boolean attemptInterrupted(AutoState st) {
        return st != null && "running".equals(st.phase()) && st.interrupts() < MAX_RESUMES;
    }

    /** Mirrors setup.mjs interruptedSentence. */
    public static String interruptedSentence(String step) {
        String words = switch (step == null ? "" : step) {
            case "start" -> "starting the console";
            case "install" -> "running the installer";
            case "repair" -> "repairing the installation";
            case "claude" -> "Claude Code repaired it";
            default -> "setting CorvinOS up";
        };
        return "The last setup attempt did not finish: the IDE window was closed, reloaded or stopped while " + words + ".";
    }

    /** Mirrors setup.mjs runningAttempt: the record written when an attempt begins. */
    public static AutoState runningAttempt(AutoState prev, long now, String step) {
        AutoState p = prev == null ? AutoState.NONE : prev;
        int resumed = "running".equals(p.phase()) ? p.interrupts() + 1 : 0;
        return new AutoState(p.attempts() + 1, now, interruptedSentence(step), "running", step, resumed);
    }

    /** What to do: action none / start / install / blocked / ask, and why. */
    public record AutoPlan(String action, String reason) {
    }

    /** The facts autoSetupPlan decides on (setup.mjs: the same names). */
    public record AutoFacts(boolean enabled, boolean manual, boolean trusted, boolean remote, boolean consoleUp, boolean serve, boolean git,
                            String folderProblem, boolean lockHeld, AutoState state, long now, boolean triedStart, boolean scheduledRetry) {
        /** The facts without a scheduled retry (what the plan comparison and the first look use). */
        public AutoFacts(boolean enabled, boolean manual, boolean trusted, boolean remote, boolean consoleUp, boolean serve, boolean git,
                         String folderProblem, boolean lockHeld, AutoState state, long now, boolean triedStart) {
            this(enabled, manual, trusted, remote, consoleUp, serve, git, folderProblem, lockHeld, state, now, triedStart, false);
        }
    }

    /** Mirrors autoSetupPlan in setup.mjs. */
    public static AutoPlan autoSetupPlan(AutoFacts f) {
        if (f.consoleUp()) {
            return new AutoPlan("none", "running");
        }
        if (!f.enabled()) {
            return new AutoPlan(f.manual() ? "ask" : "none", "disabled");
        }
        if (!f.trusted()) {
            return new AutoPlan(f.manual() ? "ask" : "none", "untrusted-workspace");
        }
        if (f.remote()) {
            return new AutoPlan(f.manual() ? "ask" : "none", "remote-window");
        }
        if (f.lockHeld()) {
            return new AutoPlan("none", "attempt-in-progress");
        }
        AutoState st = f.state() == null ? AutoState.NONE : f.state();
        // the hourly limit binds the automatic runs only; the second round of a run (its start did not help) is part of the same attempt
        // `scheduledRetry`: the panel's own follow-up of a failed attempt - the hour binds the attempts of a new start, not the retries inside the panel
        if (!f.manual() && !f.triedStart() && !f.scheduledRetry() && st.attempts() > 0 && f.now() - st.lastAttemptAt() < AUTO_RETRY_MINUTES * 60_000L
                && !attemptInterrupted(st)) {
            return new AutoPlan("none", "backoff");
        }
        if (f.serve() && !f.triedStart()) {
            return new AutoPlan("start", "installed-not-running");
        }
        if (!f.git()) {
            return new AutoPlan("blocked", "git-missing");
        }
        if (f.folderProblem() != null && !f.folderProblem().isEmpty()) {
            return new AutoPlan("blocked", "folder-refused");
        }
        return new AutoPlan("install", f.serve() ? "start-did-not-help" : "not-installed");
    }

    /** The card's sentence for a plan that runs nothing, and its hint kind (mirrors autoSetupHint); null = no sentence. */
    public record AutoHint(String hint, String kind, boolean needsConsent) {
        /** A sentence that needs no yes of the person (the plan comparison and most hints). */
        public AutoHint(String hint, String kind) {
            this(hint, kind, false);
        }
    }

    public static AutoHint autoSetupHint(AutoPlan plan, String lastError, String folderProblem, long now, long lastAttemptAt) {
        if (plan == null) {
            return null;
        }
        return switch (plan.reason()) {
            case "untrusted-workspace" -> new AutoHint("This workspace is not trusted, so CorvinOS is not installed or started from it automatically. Trust the workspace and CorvinOS sets itself up at once, or choose \"Set CorvinOS up now\" (an installation asks first).", "precheck");
            case "remote-window" -> new AutoHint("This is a remote window, so CorvinOS is not installed or started from it automatically. Open a local window, or choose \"Set CorvinOS up now\" (an installation asks first).", "precheck");
            case "attempt-in-progress" -> new AutoHint("CorvinOS is being set up from another IDE window. This chat connects by itself when the console is up.", "precheck");
            case "no-lock" -> new AutoHint("The automatic setup cannot write its lock in your user folder, so it does not run on its own (two windows could start two installers). Choose \"Set CorvinOS up now\" to set it up now.", "precheck");
            case "backoff" -> {
                long left = Math.max(1, (long) Math.ceil((AUTO_RETRY_MINUTES * 60_000.0 - (now - lastAttemptAt)) / 60_000.0));
                String why = lastError == null ? "" : lastError.strip();
                if (why.isEmpty()) {
                    why = "The console did not come up.";
                }
                if (!why.matches("(?s).*[.!?]$")) {
                    why += ".";
                }
                yield new AutoHint("The automatic setup did not succeed. " + why + " It tries again by itself in about " + left
                        + " min.", "run");
            }
            case "git-missing" -> new AutoHint("Installing needs git. Install git; CorvinOS notices it within half a minute and goes on by itself.", "precheck");
            case "folder-refused" -> new AutoHint(folderProblem == null ? "" : folderProblem, "precheck");
            default -> null;
        };
    }

    /** Why the install folder cannot be used for an installation ("" when it can): installPlan's own checks (mirrors installFolderProblem). */
    public static String installFolderProblem(String dir, boolean win, int port, Probe probe) {
        try {
            installPlan(dir, false, win, port, probe, false);
            return "";
        } catch (IllegalArgumentException e) {
            return e.getMessage() == null ? "" : e.getMessage();
        }
    }

    private static com.google.gson.JsonObject readJsonFile(Path file) {
        try {
            java.nio.file.attribute.BasicFileAttributes a = Files.readAttributes(file, java.nio.file.attribute.BasicFileAttributes.class,
                    java.nio.file.LinkOption.NOFOLLOW_LINKS);
            if (!a.isRegularFile() || a.size() > 64 * 1024) {
                return null;            // a link or an odd file is never followed or trusted
            }
            com.google.gson.JsonElement e = com.google.gson.JsonParser.parseString(Files.readString(file, java.nio.charset.StandardCharsets.UTF_8));
            return e != null && e.isJsonObject() ? e.getAsJsonObject() : null;
        } catch (java.io.IOException | RuntimeException e) {
            return null;
        }
    }

    private static long num(com.google.gson.JsonObject o, String k) {
        try {
            return o != null && o.has(k) && o.get(k).isJsonPrimitive() && o.get(k).getAsJsonPrimitive().isNumber() ? o.get(k).getAsLong() : 0;
        } catch (RuntimeException e) {
            return 0;
        }
    }

    private static String text(com.google.gson.JsonObject o, String k) {
        return o != null && o.has(k) && o.get(k).isJsonPrimitive() && o.get(k).getAsJsonPrimitive().isString() ? o.get(k).getAsString() : "";
    }

    /** Creates the folder; on POSIX readable by its owner only (rwx------), like the Node host's mode 0700. */
    private static void mkdirPrivate(Path dir) throws java.io.IOException {
        if (Files.isDirectory(dir)) {
            return;
        }
        try {
            Files.createDirectories(dir, java.nio.file.attribute.PosixFilePermissions.asFileAttribute(
                    java.nio.file.attribute.PosixFilePermissions.fromString("rwx------")));
        } catch (UnsupportedOperationException e) {
            Files.createDirectories(dir);
        }
    }

    /** True while the process exists. */
    public static boolean pidAlive(long pid) {
        return pid > 0 && ProcessHandle.of(pid).map(ProcessHandle::isAlive).orElse(false);
    }

    /** A lock is held while its holder lives and it is younger than AUTO_LOCK_STALE_MINUTES (mirrors autoLockHeld). */
    public static boolean autoLockHeld(com.google.gson.JsonObject info, long now, java.util.function.LongPredicate alive) {
        if (info == null) {
            return false;
        }
        long at = num(info, "startedAt");
        if (at == 0 || now - at >= AUTO_LOCK_STALE_MINUTES * 60_000L || at - now > 60_000L) {
            return false;
        }
        // a holder that beats (VS Code) and stopped beating is gone, whatever its PID says (Windows reuses PIDs); this IDE writes no beat
        long beat = num(info, "beatAt");
        if (beat != 0 && now - beat > AUTO_LOCK_BEAT_STALE_SECONDS * 1000L) {
            return false;
        }
        return alive.test(num(info, "pid"));
    }

    /** Mirrors setup.mjs AUTO_LOCK_BEAT_STALE_SECONDS. */
    public static final int AUTO_LOCK_BEAT_STALE_SECONDS = 70;

    public static com.google.gson.JsonObject readAutoLock(String dir) {
        return dir == null || dir.isEmpty() ? null : readJsonFile(Path.of(dir, AUTO_LOCK_FILE));
    }

    /** The result of acquireAutoLock: ok, and the lock written (ok) or its holder (not ok, may be null). */
    public record LockResult(boolean ok, com.google.gson.JsonObject info) {
    }

    /** Takes the lock exclusively (CREATE_NEW); a stale lock is moved aside and taken only when the moved one is the stale one read. */
    public static LockResult acquireAutoLock(String dir, long pid, String host, long now, java.util.function.LongPredicate alive) {
        if (dir == null || dir.isEmpty()) {
            return new LockResult(false, null);
        }
        Path file = Path.of(dir, AUTO_LOCK_FILE);
        com.google.gson.JsonObject info = new com.google.gson.JsonObject();
        info.addProperty("pid", pid);
        info.addProperty("host", host);
        info.addProperty("startedAt", now);
        byte[] rnd = new byte[12];
        new java.security.SecureRandom().nextBytes(rnd);
        StringBuilder token = new StringBuilder();
        for (byte b : rnd) {
            token.append(String.format("%02x", b & 0xff));
        }
        info.addProperty("token", token.toString());
        try {
            mkdirPrivate(Path.of(dir));
        } catch (java.io.IOException | RuntimeException e) {
            return new LockResult(false, null);
        }
        for (int round = 0; round < 2; round++) {
            try {
                try {
                    Files.createFile(file, java.nio.file.attribute.PosixFilePermissions.asFileAttribute(
                            java.nio.file.attribute.PosixFilePermissions.fromString("rw-------")));
                } catch (UnsupportedOperationException e) {
                    Files.createFile(file);
                }
                Files.writeString(file, AUTO_GSON.toJson(info), java.nio.charset.StandardCharsets.UTF_8, java.nio.file.StandardOpenOption.WRITE);
                return new LockResult(true, info);
            } catch (java.nio.file.FileAlreadyExistsException e) {
                // below
            } catch (java.io.IOException | RuntimeException e) {
                return new LockResult(false, null);
            }
            com.google.gson.JsonObject held = readAutoLock(dir);
            if (autoLockHeld(held, now, alive) || round > 0) {
                return new LockResult(false, held);
            }
            Path aside = Path.of(dir, AUTO_LOCK_FILE + "." + token + ".stale");
            try {
                Files.move(file, aside, java.nio.file.StandardCopyOption.ATOMIC_MOVE);
            } catch (java.io.IOException | RuntimeException e) {
                continue;
            }
            com.google.gson.JsonObject moved = readJsonFile(aside);
            boolean same = moved == null && held == null
                    || moved != null && held != null && text(moved, "token").equals(text(held, "token")) && num(moved, "startedAt") == num(held, "startedAt");
            if (!same) {
                try {
                    Files.createLink(file, aside);
                } catch (java.io.IOException | RuntimeException e) {
                    // a newer lock is there already
                }
                try {
                    Files.deleteIfExists(aside);
                } catch (java.io.IOException | RuntimeException e) {
                    // gone
                }
                return new LockResult(false, moved);
            }
            try {
                Files.deleteIfExists(aside);
            } catch (java.io.IOException | RuntimeException e) {
                // gone
            }
        }
        return new LockResult(false, null);
    }

    /** Gives the lock back - only the lock this holder took (its token). */
    public static void releaseAutoLock(String dir, com.google.gson.JsonObject info) {
        if (dir == null || dir.isEmpty() || info == null) {
            return;
        }
        com.google.gson.JsonObject held = readAutoLock(dir);
        if (held != null && text(held, "token").equals(text(info, "token"))) {
            try {
                Files.deleteIfExists(Path.of(dir, AUTO_LOCK_FILE));
            } catch (java.io.IOException | RuntimeException e) {
                // gone
            }
        }
    }

    public static AutoState readAutoState(String dir) {
        com.google.gson.JsonObject o = dir == null || dir.isEmpty() ? null : readJsonFile(Path.of(dir, AUTO_STATE_FILE));
        if (o == null) {
            return AutoState.NONE;
        }
        String err = text(o, "lastError");
        String phase = text(o, "phase");
        String step = text(o, "step");
        return new AutoState((int) num(o, "attempts"), num(o, "lastAttemptAt"), err.length() > 2000 ? err.substring(0, 2000) : err,
                phase.length() > 16 ? phase.substring(0, 16) : phase, step.length() > 16 ? step.substring(0, 16) : step, (int) num(o, "interrupts"));
    }

    /** Writes the attempt record atomically; null removes it. Never throws (a folder that cannot be written only loses the limit). */
    public static void writeAutoState(String dir, AutoState state) {
        if (dir == null || dir.isEmpty()) {
            return;
        }
        Path file = Path.of(dir, AUTO_STATE_FILE);
        try {
            if (state == null) {
                Files.deleteIfExists(file);
                return;
            }
            mkdirPrivate(Path.of(dir));
            com.google.gson.JsonObject o = new com.google.gson.JsonObject();
            o.addProperty("attempts", state.attempts());
            o.addProperty("lastAttemptAt", state.lastAttemptAt());
            String err = state.lastError() == null ? "" : state.lastError();
            o.addProperty("lastError", err.length() > 2000 ? err.substring(0, 2000) : err);
            if (state.phase() != null && !state.phase().isEmpty()) {
                o.addProperty("phase", state.phase());
            }
            if (state.step() != null && !state.step().isEmpty()) {
                o.addProperty("step", state.step());
            }
            if (state.interrupts() > 0) {
                o.addProperty("interrupts", state.interrupts());
            }
            Path tmp = Files.createTempFile(Path.of(dir), AUTO_STATE_FILE + ".", ".tmp");
            Files.writeString(tmp, AUTO_GSON.toJson(o), java.nio.charset.StandardCharsets.UTF_8);
            Files.move(tmp, file, java.nio.file.StandardCopyOption.REPLACE_EXISTING, java.nio.file.StandardCopyOption.ATOMIC_MOVE);
        } catch (java.io.IOException | RuntimeException e) {
            // the record is a limit, not a duty
        }
    }
}
