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
        dirs.add(Paths.get(home, ".local", "bin").toString());
        if (!windows()) {
            dirs.add("/usr/local/bin");
            dirs.add("/opt/homebrew/bin");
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

    /** The install command line: [shell, args...]. Throws when the directory is unusable. */
    public static List<String> installCommand(String dir, boolean withClaudeCode) {
        String target = dir == null || dir.isBlank() ? defaultInstallDir() : dir.trim();
        if (!new File(target).isAbsolute()) {
            throw new IllegalArgumentException("The install directory must be an absolute path");
        }
        if (target.indexOf('\0') >= 0 || target.indexOf('\n') >= 0 || target.indexOf('\r') >= 0) {
            throw new IllegalArgumentException("The install directory contains invalid characters");
        }
        // PowerShell also ends a single-quoted string at the typographic quotes U+2018..U+201B.
        if (windows() && target.matches("(?s).*[\u2018-\u201b].*")) {
            throw new IllegalArgumentException("The install directory contains a typographic quote. Choose another install directory in the settings.");
        }
        String installer = windows() ? "install.ps1" : "install.sh";
        boolean hasCheckout = Files.isRegularFile(Paths.get(target, installer)) && Files.isRegularFile(Paths.get(target, "pyproject.toml"));
        if (!hasCheckout && Files.exists(Paths.get(target))) {
            throw new IllegalArgumentException(target + " exists and is not a CorvinOS checkout. Choose another install directory in the settings.");
        }
        List<String> steps = new ArrayList<>();
        if (windows()) {
            if (!hasCheckout) {
                steps.add("git clone --depth 1 " + psQuote(REPO_URL) + " " + psQuote(target));
                steps.add("if ($LASTEXITCODE -ne 0) { throw 'git clone failed' }");
            }
            steps.add("Set-Location -LiteralPath " + psQuote(target));
            steps.add("& .\\install.ps1" + (withClaudeCode ? "" : " -NoClaudeCode"));
            return List.of("powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
                    "$ErrorActionPreference='Stop'; " + String.join("; ", steps));
        }
        if (!hasCheckout) {
            steps.add("git clone --depth 1 " + shQuote(REPO_URL) + " " + shQuote(target));
        }
        steps.add("cd " + shQuote(target));
        steps.add("./install.sh --autostart" + (withClaudeCode ? " --with-claude-code" : ""));
        // ";" under set -e: a failing step ends the script ("&&" would hide a failure from set -e).
        return List.of("/bin/sh", "-c", "set -e; " + String.join("; ", steps) + "; echo; echo 'CorvinOS is installed.'");
    }
}
