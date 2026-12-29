package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonElement;
import com.google.gson.JsonParser;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Is Claude Code installed and signed in? The CorvinOS chat runs on it. Only three facts leave this
 * class: installed, loggedIn and the version {@code claude --version} prints. `claude auth status` also prints the account's e-mail address and
 * organisation; those are never read, stored or sent anywhere.
 */
public final class ClaudeCheck {
    /** `unknown`: Claude Code is there but did not answer in time (a network wait, a prompt): neither "not installed" nor "signed out". */
    public record Status(boolean installed, boolean loggedIn, boolean broken, boolean unknown, String version) {
        public Status(boolean installed, boolean loggedIn, boolean broken, boolean unknown) {
            this(installed, loggedIn, broken, unknown, "");
        }
    }

    private static final java.util.regex.Pattern VERSION =
            java.util.regex.Pattern.compile("(?:^|\\s)v?(\\d+\\.\\d+(?:\\.\\d+)?(?:[-+][0-9A-Za-z.-]+)?)(?=\\s|$|\\))");

    /** "2.1.3 (Claude Code)" -> "2.1.3"; "" when the text names no version. Mirrors versionOf in vscode/src/claude.js. */
    public static String versionOf(String text) {
        java.util.regex.Matcher m = VERSION.matcher(text == null ? "" : text);
        return m.find() ? m.group(1) : "";
    }

    private ClaudeCheck() {
    }

    private record Result(int exit, String out, boolean timedOut) {
    }

    /**
     * The environment a child process of the IDE gets: the person's login shell environment (what the IDE read from it) over the IDE
     * process' own. An IDE started from the dock or a desktop file has a short PATH without nvm, volta or ~/.local/bin, so `claude`
     * (a `#!/usr/bin/env node` script under nvm) would not start from it even though it works in every terminal.
     *
     * @param processEnv the IDE process' environment (System.getenv())
     * @param shellEnv   the shell environment (EnvironmentUtil.getEnvironmentMap()); null or empty = none was read
     */
    public static Map<String, String> childEnvironment(Map<String, String> processEnv, Map<String, String> shellEnv) {
        Map<String, String> env = new LinkedHashMap<>();
        if (processEnv != null) {
            processEnv.forEach((k, v) -> {
                if (k != null && v != null) {
                    env.put(k, v);
                }
            });
        }
        if (shellEnv != null) {
            shellEnv.forEach((k, v) -> {
                if (k != null && v != null) {
                    env.put(k, v);
                }
            });
        }
        return env;
    }

    /**
     * Runs `bin args` with the given environment, reading stdout on a thread of {@code readers} (the IDE's shared pool, so this class
     * holds no thread of its own and the plugin can be unloaded), so the time limit holds even when the child never closes its output.
     */
    private static Result run(String bin, Map<String, String> env, ExecutorService readers, long seconds, String... args) {
        List<String> cmd = new java.util.ArrayList<>();
        cmd.add(bin);
        cmd.addAll(List.of(args));
        Process p = null;
        try {
            ProcessBuilder pb = new ProcessBuilder(cmd).redirectError(ProcessBuilder.Redirect.DISCARD);
            if (env != null) {
                pb.environment().clear();
                pb.environment().putAll(env);
            }
            p = pb.start();
            p.getOutputStream().close();
            Process proc = p;
            Future<byte[]> out = readers.submit(() -> {
                try (var in = proc.getInputStream()) {
                    return in.readNBytes(1 << 20);
                }
            });
            if (!p.waitFor(seconds, TimeUnit.SECONDS)) {
                kill(p);
                out.cancel(true);
                return new Result(-1, "", true);
            }
            try {
                return new Result(p.exitValue(), new String(out.get(5, TimeUnit.SECONDS), StandardCharsets.UTF_8), false);
            } catch (ExecutionException | TimeoutException e) {
                return new Result(p.exitValue(), "", false);
            }
        } catch (IOException e) {
            return new Result(-1, "", false);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            if (p != null) {
                kill(p);
            }
            return new Result(-1, "", true);
        }
    }

    /** The CLI may have started children (a node process, a browser for the sign-in): all of them go. */
    private static void kill(Process p) {
        p.descendants().forEach(ProcessHandle::destroyForcibly);
        p.destroyForcibly();
    }

    /** The PATH of an environment map (Windows spells it "Path"); null when there is none. */
    public static String pathOf(Map<String, String> env) {
        if (env == null) {
            return null;
        }
        for (Map.Entry<String, String> e : env.entrySet()) {
            if ("PATH".equalsIgnoreCase(e.getKey())) {
                return e.getValue();
            }
        }
        return null;
    }

    /** For tests and callers without the IDE: this process' environment, PATH searched as given (null = this process' PATH). */
    public static Status status(String pathVar) {
        ExecutorService readers = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "CorvinOS claude check");
            t.setDaemon(true);
            return t;
        });
        try {
            Map<String, String> env = new LinkedHashMap<>(System.getenv());
            if (pathVar != null) {
                env.keySet().removeIf(k -> "PATH".equalsIgnoreCase(k));
                env.put("PATH", pathVar);
            }
            return status(env, readers);
        } finally {
            readers.shutdownNow();
        }
    }

    /**
     * @param env     the environment `claude` runs with and whose PATH is searched (childEnvironment: the IDE's shell environment)
     * @param readers where the output is read (the IDE's application pool)
     */
    public static Status status(Map<String, String> env, ExecutorService readers) {
        String bin = CorvinSetup.findExecutable("claude", pathOf(env));
        if (bin == null) {
            return new Status(false, false, false, false);
        }
        Result v = run(bin, env, readers, 10, "--version");
        if (v.timedOut()) {
            return new Status(true, false, false, true);
        }
        if (v.exit() != 0) {
            return new Status(false, false, true, false);
        }
        String version = versionOf(v.out());
        Result a = run(bin, env, readers, 20, "auth", "status");
        if (a.timedOut()) {
            return new Status(true, false, false, true, version);
        }
        boolean in;
        try {
            JsonElement e = JsonParser.parseString(a.out());
            in = e.isJsonObject() && e.getAsJsonObject().has("loggedIn") && e.getAsJsonObject().get("loggedIn").getAsBoolean();
        } catch (RuntimeException e) {
            in = a.exit() == 0; // older CLIs print text: signed in means exit code 0
        }
        return new Status(true, in, false, false, version);
    }

    /** What to run (the shell, then its arguments) and what to show the person first. */
    public record Install(String shell, List<String> args, String display) {
        public List<String> command() {
            List<String> c = new java.util.ArrayList<>();
            c.add(shell);
            c.addAll(args);
            return c;
        }
    }

    /**
     * The vendor's own installer, as documented by Anthropic; shown to the person before it runs. Mirrors installCommand in
     * vscode/src/claude.js. It is wrapped so a failure is visible: a download that fails ends with a sentence and a non-zero exit
     * (a piped {@code curl | bash} would hand an empty script to bash and exit 0).
     */
    public static Install installCommand(boolean win) {
        if (win) {
            String script = "$ErrorActionPreference='Stop'; "
                    + "if ($PSVersionTable.PSVersion.Major -le 5) { $env:PSModulePath = \"$env:ProgramFiles\\WindowsPowerShell\\Modules;\" + \"$env:windir\\system32\\WindowsPowerShell\\v1.0\\Modules\" }; "
                    + "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; "
                    + "try { irm -TimeoutSec 60 https://claude.ai/install.ps1 | iex } "
                    + "catch { Write-Host ('Claude Code could not be installed: ' + $_.Exception.Message); Write-Host 'Check your network or proxy (HTTPS_PROXY), then try again.'; exit 1 }";
            return new Install("powershell.exe", List.of("-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script),
                    "irm https://claude.ai/install.ps1 | iex");
        }
        String script = "set -e; export PATH=\"${PATH:+$PATH:}$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin\"; "
                + "command -v curl >/dev/null 2>&1 || { echo 'curl was not found. Install curl, then try again.'; exit 1; }; "
                + "t=$(mktemp \"${TMPDIR:-/tmp}/claude-install.XXXXXX\"); trap 'rm -f \"$t\"' EXIT; "
                + "curl -fsSL --connect-timeout 20 --speed-limit 1000 --speed-time 30 https://claude.ai/install.sh -o \"$t\" || { echo 'Claude Code could not be downloaded: check your network or proxy (HTTPS_PROXY), then try again.'; exit 1; }; "
                + "bash \"$t\"";
        return new Install("/bin/sh", List.of("-c", script), "curl -fsSL https://claude.ai/install.sh | bash");
    }

    public static Install installCommand() {
        return installCommand(CorvinSetup.windows());
    }
}
