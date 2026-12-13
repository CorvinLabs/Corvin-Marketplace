package com.corvinlabs.corvinos.chat;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;

/** Finding, starting and installing CorvinOS. Mirrors shared/client/setup.mjs. */
public final class CorvinSetup {
    public static final String REPO_URL = "https://github.com/CorvinLabs/CorvinOS.git";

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
        } else {
            dirs.add(Paths.get(home, ".local", "bin").toString());
            dirs.addAll(List.of("/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin"));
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

    private static final String GIT_MISSING = "git was not found. Install git, then try again.";
    private static final String GIT_UNUSABLE = "git is not usable yet. On macOS run: xcode-select --install, wait until it has finished, then try again.";
    private static final String NOT_PLAIN = "This folder has its own commits or an unfinished state that is not a plain download of CorvinOS, so nothing is changed in it. Delete it or choose another directory in the setting corvinos.install.directory.";
    private static final String NET_HINT = "GitHub is not reachable: check your network, proxy or TLS setup (HTTPS_PROXY, git config --global http.proxy), then try again.";
    private static final String OTHER_REPO = "This folder is a git repository of something else. Choose another directory in the setting corvinos.install.directory.";

    /** What to run and what to tell the person first. {@code command} is the shell followed by its arguments. */
    public record Plan(String target, boolean hasCheckout, boolean resumes, String shell, List<String> args, String display) {
        public List<String> command() {
            List<String> c = new ArrayList<>();
            c.add(shell);
            c.addAll(args);
            return c;
        }
    }

    private static boolean isEmptyDir(String p) {
        try (var ls = Files.list(Paths.get(p))) {
            return Files.isDirectory(Paths.get(p)) && ls.findAny().isEmpty();
        } catch (java.io.IOException | RuntimeException e) {
            return false;
        }
    }

    /** The path of a file in the target, the way the target's own platform writes it (backslash on Windows). */
    private static boolean existsIn(String target, String name, boolean win) {
        try {
            return Files.exists(Paths.get(win ? target + "\\" + name : target + "/" + name));
        } catch (RuntimeException e) {
            return false;
        }
    }

    /**
     * Builds the install script; mirrors installPlan in shared/client/setup.mjs STEP FOR STEP (tests/print-plans.mjs and PrintPlans
     * compare the two) so both IDEs run the same script. {@code dir} must be absolute. It does what the README says (clone the public
     * repository, run its installer) and stops with a plain sentence, never a bare exit code, when git is missing or unusable or GitHub
     * cannot be reached; a checkout that is already there is not cloned again, an interrupted clone is completed, an empty folder is cloned
     * into and any other folder is refused. {@code resumes} tells the host to say so in its confirmation.
     */
    public static Plan installPlan(String dir, boolean withClaudeCode, boolean win) {
        String target = dir == null || dir.isEmpty() ? defaultInstallDir() : dir;
        boolean abs = win ? target.matches("(?s)^([A-Za-z]:[\\\\/]|[\\\\/]).*") : target.startsWith("/");
        if (!abs) {
            throw new IllegalArgumentException("The install directory must be an absolute path");
        }
        if (target.matches("(?s).*[\0\r\n].*")) {
            throw new IllegalArgumentException("The install directory contains invalid characters");
        }
        // PowerShell also ends a single-quoted string at the typographic quotes U+2018..U+201B.
        if (win && target.matches("(?s).*[\u2018-\u201b].*")) {
            throw new IllegalArgumentException("The install directory contains a typographic quote. Choose another directory in the setting corvinos.install.directory.");
        }
        String installer = win ? "install.ps1" : "install.sh";
        boolean hasCheckout = existsIn(target, installer, win) && existsIn(target, "pyproject.toml", win);
        boolean partialClone = !hasCheckout && existsIn(target, ".git", win);
        boolean occupied = !hasCheckout && !partialClone && Files.exists(Paths.get(target)) && !isEmptyDir(target);
        if (occupied) {
            throw new IllegalArgumentException(target + " exists and is not a CorvinOS checkout. Choose another directory in the setting corvinos.install.directory.");
        }
        boolean resumes = partialClone;
        String claudeFlag = win ? (withClaudeCode ? "" : " -NoClaudeCode") : (withClaudeCode ? " --with-claude-code" : "");
        if (win) {
            String q = psQuote(target);
            String url = psQuote(REPO_URL);
            List<String> steps = new ArrayList<>();
            // Tools installed after the IDE started are not on its PATH: take the current machine and user PATH too.
            steps.add("$env:Path = $env:Path + ';' + [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:ProgramFiles + '\\Git\\cmd;' + ${env:ProgramFiles(x86)} + '\\Git\\cmd;' + $env:LOCALAPPDATA + '\\Programs\\Git\\cmd'");
            steps.add("[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12");
            steps.add("$env:GIT_TERMINAL_PROMPT = '0'; $env:GIT_HTTP_LOW_SPEED_LIMIT = '1000'; $env:GIT_HTTP_LOW_SPEED_TIME = '30'");
            steps.add("if (-not (Get-Command git -ErrorAction SilentlyContinue)) { " + say(GIT_MISSING, true) + "; exit 1 }");
            if (!hasCheckout) {
                steps.add("git ls-remote --exit-code " + url + " HEAD *> $null");
                steps.add("if ($LASTEXITCODE -ne 0) { " + say(NET_HINT, true) + "; exit 1 }");
                if (partialClone) {
                    steps.add("if ((git -C " + q + " remote get-url origin) -ne " + url + ") { " + say(OTHER_REPO, true) + "; exit 1 }");
                    steps.add("$h = git -C " + q + " rev-parse -q --verify HEAD 2>$null; $o = git -C " + q + " rev-parse -q --verify refs/remotes/origin/HEAD 2>$null; if ($h -and ($h -ne $o)) { " + say(NOT_PLAIN, true) + "; exit 1 }");
                    steps.add("git -C " + q + " fetch --depth 1 origin HEAD");
                    steps.add("if ($LASTEXITCODE -ne 0) { " + say("The download could not be completed.", true) + "; exit $LASTEXITCODE }");
                    steps.add("git -C " + q + " reset --hard FETCH_HEAD");
                    steps.add("if ($LASTEXITCODE -ne 0) { " + say("The download could not be completed.", true) + "; exit $LASTEXITCODE }");
                } else {
                    steps.add("git clone --depth 1 " + url + " " + q);
                    steps.add("if ($LASTEXITCODE -ne 0) { " + say("git clone failed. See the lines above.", true) + "; exit $LASTEXITCODE }");
                }
            }
            // Stop only from here on: a native command's stderr must not end the script before its exit code was read (Windows PowerShell 5.1).
            steps.add("$ErrorActionPreference = 'Stop'");
            steps.add("Set-Location -LiteralPath " + q);
            steps.add("& .\\install.ps1 -NoBrowser" + claudeFlag);
            steps.add("exit $LASTEXITCODE");
            List<String> shown = new ArrayList<>();
            if (!hasCheckout) {
                shown.add(partialClone ? "git -C " + q + " fetch --depth 1 origin HEAD; git -C " + q + " reset --hard FETCH_HEAD"
                        : "git clone --depth 1 " + url + " " + q);
            }
            shown.add("Set-Location -LiteralPath " + q);
            shown.add("& .\\install.ps1 -NoBrowser" + claudeFlag);
            return new Plan(target, hasCheckout, resumes, "powershell.exe",
                    List.of("-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", String.join("; ", steps)), String.join("\n", shown));
        }
        String q = shQuote(target);
        String url = shQuote(REPO_URL);
        List<String> steps = new ArrayList<>();
        // A GUI IDE's PATH is often shorter than the shell's (macOS Dock, snap, flatpak): the usual places are added AFTER it, so what
        // the person has on their PATH still wins; ${PATH:+...} keeps an empty PATH from turning into "the current directory".
        steps.add("export PATH=\"${PATH:+$PATH:}$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin\"");
        // no prompt, and a network that stalls ends the step instead of hanging the terminal
        steps.add("export GIT_TERMINAL_PROMPT=0 GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=30");
        steps.add("command -v git >/dev/null 2>&1 || { " + say(GIT_MISSING, false) + "; exit 1; }");
        // macOS: /usr/bin/git is a stub until the Command Line Tools exist; a Homebrew git, if there is one, is used instead
        steps.add("git --version >/dev/null 2>&1 || { for d in /opt/homebrew/bin /usr/local/bin; do if [ -x \"$d/git\" ]; then PATH=\"$d:$PATH\"; break; fi; done; git --version >/dev/null 2>&1; } || { " + say(GIT_UNUSABLE, false) + "; exit 1; }");
        if (!hasCheckout) {
            steps.add("git ls-remote --exit-code " + url + " HEAD >/dev/null 2>&1 || { " + say(NET_HINT, false) + "; exit 1; }");
            if (partialClone) {
                steps.add("[ \"$(git -C " + q + " remote get-url origin 2>/dev/null)\" = " + url + " ] || { " + say(OTHER_REPO, false) + "; exit 1; }");
                // Only a plain, unfinished download is completed: no commit yet, or HEAD is exactly the source's tip. A folder with commits of its
                // own (or any other state) is left alone: `reset --hard` would throw their work away.
                steps.add("h=$(git -C " + q + " rev-parse -q --verify HEAD 2>/dev/null || true); o=$(git -C " + q + " rev-parse -q --verify refs/remotes/origin/HEAD 2>/dev/null || true); if [ -n \"$h\" ] && [ \"$h\" != \"$o\" ]; then " + say(NOT_PLAIN, false) + "; exit 1; fi");
                steps.add("git -C " + q + " fetch --depth 1 origin HEAD");
                steps.add("git -C " + q + " reset --hard FETCH_HEAD");
            } else {
                steps.add("git clone --depth 1 " + url + " " + q);
            }
        }
        steps.add("cd " + q);
        steps.add("./install.sh --autostart" + claudeFlag);
        List<String> shown = new ArrayList<>();
        if (!hasCheckout) {
            shown.add(partialClone ? "git -C " + q + " fetch --depth 1 origin HEAD && git -C " + q + " reset --hard FETCH_HEAD"
                    : "git clone --depth 1 " + url + " " + q);
        }
        shown.add("cd " + q);
        shown.add("./install.sh --autostart" + claudeFlag);
        // Steps joined with ";" under `set -e`: a failing step ends the script. (With "&&" a failure
        // in the middle of the list does not trigger `set -e` and the success line would print.)
        return new Plan(target, hasCheckout, resumes, "/bin/sh",
                List.of("-c", "set -e; " + String.join("; ", steps) + "; echo; echo 'CorvinOS is installed. You can close this terminal.'"),
                String.join("\n", shown));
    }

    private static String say(String text, boolean win) {
        return win ? "Write-Host " + psQuote(text) : "echo " + shQuote(text);
    }

    public static Plan installPlan(String dir, boolean withClaudeCode) {
        return installPlan(dir, withClaudeCode, windows());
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
}
