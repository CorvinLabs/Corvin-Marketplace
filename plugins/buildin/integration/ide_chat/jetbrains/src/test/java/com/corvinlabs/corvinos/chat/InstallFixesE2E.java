package com.corvinlabs.corvinos.chat;

import com.intellij.execution.configurations.GeneralCommandLine;
import com.intellij.execution.configurations.PtyCommandLine;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

/**
 * Offline checks of the install-path fixes that need the IDE's own classes (util.jar): Claude Code's sign-in runs in a pseudo terminal
 * by its absolute path, and ChatPanel wires the Claude Code install and sign-in, the CorvinOS install and Start through the shared
 * decisions (call-site pins on its source, since ChatPanel itself needs a running IDE). Run by jetbrains/test.sh.
 */
public final class InstallFixesE2E {
    private static int failures;

    private InstallFixesE2E() {
    }

    private static void check(boolean ok, String what) {
        System.out.println((ok ? "PASS " : "FAIL ") + what);
        if (!ok) {
            failures++;
        }
    }

    public static void main(String[] args) throws Exception {
        String bin = CorvinSetup.windows() ? "C:\\Users\\me\\.local\\bin\\claude.exe" : "/home/me/.local/bin/claude";
        GeneralCommandLine cl = PtyRun.loginCommandLine(bin, Map.of("PATH", "/usr/bin", "HOME", "/home/me"), "/home/me");
        check(cl instanceof PtyCommandLine, "claude auth login is a PtyCommandLine: it starts in a pseudo terminal (Ink needs a TTY)");
        check(cl.getExePath().equals(bin), "it runs the ABSOLUTE path findExecutable resolved, never a name a shell looks up: " + cl.getExePath());
        check(cl.getParametersList().getList().equals(List.of("auth", "login")), "with fixed arguments: " + cl.getParametersList().getList());
        check(cl.getParentEnvironmentType() == GeneralCommandLine.ParentEnvironmentType.NONE
                        && "/usr/bin".equals(cl.getEnvironment().get("PATH")) && "xterm-256color".equals(cl.getEnvironment().get("TERM")),
                "in the shell environment the IDE read, with a TERM for the terminal program: " + cl.getEnvironment());
        check("/home/me".equals(String.valueOf(cl.getWorkDirectory())), "started in the home folder, not the project");
        GeneralCommandLine own = PtyRun.loginCommandLine(bin, Map.of("TERM", "dumb"), null);
        check("dumb".equals(own.getEnvironment().get("TERM")), "a TERM of the person's own is kept");

        Path src = Path.of(args.length > 0 ? args[0] : "src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java");
        String panel = Files.readString(src, StandardCharsets.UTF_8);
        check(panel.contains("runVisible(\"Claude sign-in\", PtyRun.loginCommandLine(bin, shellEnvironment()"),
                "ChatPanel signs in through PtyRun (pseudo terminal, absolute path)");
        check(panel.contains("new TerminalExecutionConsoleBuilder(project).build()") && panel.contains("console.attachToProcess(handler)"), "a pseudo-terminal command is shown in a terminal emulator in the Run window");
        check(panel.contains("public void processTerminated(@NotNull ProcessEvent event)") && panel.contains("runVisible(\"Claude Code install\", ci.command(), code -> {")
                        && panel.contains("claudeInstalling = false;") && !panel.contains("30, TimeUnit.MINUTES"),
                "a failed Claude Code install unlocks its button when the installer ends (no 30-minute lock)");
        check(panel.contains("CorvinSetup.installDialog(target, win, port, claudeMissing, INSTALL_PLACE")
                        && panel.contains("CorvinSetup.installEnded(code, win, INSTALL_PLACE, log, plan.target(), repair)") && panel.contains("case \"consoleDown\""),
                "the CorvinOS install asks the shared dialog and acts on the shared end decision (console down: Start CorvinOS)");
        check(panel.contains("CorvinSetup.startArgs(port)") && panel.contains("CorvinSetup.startFailedHint(pr.exitValue(), port)") && !panel.contains("8765"),
                "Start CorvinOS uses the port of the console address; no 8765 is written into the panel");
        check(CorvinSetup.portOf("http://127.0.0.1:8799") == 8799 && CorvinSetup.startArgs(8799).equals(List.of("--no-browser", "--port", "8799")),
                "corvinos-serve gets --port from the console address");
        if (failures > 0) {
            System.out.println(failures + " install check(s) failed");
            System.exit(1);
        }
    }
}
