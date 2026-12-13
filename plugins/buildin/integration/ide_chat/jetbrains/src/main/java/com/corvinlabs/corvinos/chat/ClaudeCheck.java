package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonElement;
import com.google.gson.JsonParser;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Is Claude Code installed and signed in? The CorvinOS chat runs on it. Only two facts leave this
 * class: installed and loggedIn. `claude auth status` also prints the account's e-mail address and
 * organisation; those are never read, stored or sent anywhere.
 */
public final class ClaudeCheck {
    /** `unknown`: Claude Code is there but did not answer in time (a network wait, a prompt): neither "not installed" nor "signed out". */
    public record Status(boolean installed, boolean loggedIn, boolean broken, boolean unknown) {
    }

    private ClaudeCheck() {
    }

    private record Result(int exit, String out, boolean timedOut) {
    }

    private static final ExecutorService READERS = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "CorvinOS claude check");
        t.setDaemon(true);
        return t;
    });

    /** Runs `bin args`, reading stdout on its own thread, so the time limit holds even when the child never closes its output. */
    private static Result run(String bin, long seconds, String... args) {
        List<String> cmd = new java.util.ArrayList<>();
        cmd.add(bin);
        cmd.addAll(List.of(args));
        Process p = null;
        try {
            p = new ProcessBuilder(cmd).redirectError(ProcessBuilder.Redirect.DISCARD).start();
            p.getOutputStream().close();
            Process proc = p;
            Future<byte[]> out = READERS.submit(() -> {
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

    /** @param pathVar the PATH to search (the IDE's shell environment); null = this process' PATH */
    public static Status status(String pathVar) {
        String bin = CorvinSetup.findExecutable("claude", pathVar);
        if (bin == null) {
            return new Status(false, false, false, false);
        }
        Result v = run(bin, 10, "--version");
        if (v.timedOut()) {
            return new Status(true, false, false, true);
        }
        if (v.exit() != 0) {
            return new Status(false, false, true, false);
        }
        Result a = run(bin, 20, "auth", "status");
        if (a.timedOut()) {
            return new Status(true, false, false, true);
        }
        boolean in;
        try {
            JsonElement e = JsonParser.parseString(a.out());
            in = e.isJsonObject() && e.getAsJsonObject().has("loggedIn") && e.getAsJsonObject().get("loggedIn").getAsBoolean();
        } catch (RuntimeException e) {
            in = a.exit() == 0; // older CLIs print text: signed in means exit code 0
        }
        return new Status(true, in, false, false);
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
