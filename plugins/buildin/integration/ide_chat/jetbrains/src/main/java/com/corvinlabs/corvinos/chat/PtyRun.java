package com.corvinlabs.corvinos.chat;

import com.intellij.execution.configurations.GeneralCommandLine;
import com.intellij.execution.configurations.PtyCommandLine;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Command lines for programs that need a terminal. Claude Code's sign-in ({@code claude auth login}) is an interactive Ink program: it
 * needs a TTY, which the Run window's plain console (pipes) does not give it. A {@link PtyCommandLine} starts it in a pseudo terminal,
 * and ChatPanel shows it in a TerminalExecutionConsole (a terminal emulator in the Run window) so its screen and keys work.
 */
public final class PtyRun {
    private PtyRun() {
    }

    /**
     * {@code claude auth login} by the ABSOLUTE path findExecutable resolved, with fixed arguments: no shell looks the name up again
     * (Windows cmd would try the project folder first, a stale PATH would find nothing). {@code env} is the child environment
     * (ClaudeCheck.childEnvironment); TERM is set when it has none, so the terminal program knows what it may draw.
     */
    public static GeneralCommandLine loginCommandLine(String bin, Map<String, String> env, String workDir) {
        Map<String, String> e = new LinkedHashMap<>(env == null ? Map.of() : env);
        e.putIfAbsent("TERM", "xterm-256color");
        PtyCommandLine cl = new PtyCommandLine(List.of(bin, "auth", "login"));
        cl.withConsoleMode(false);
        cl.withInitialColumns(120);
        cl.withInitialRows(32);
        cl.withParentEnvironmentType(GeneralCommandLine.ParentEnvironmentType.NONE);
        cl.withEnvironment(e);
        if (workDir != null && !workDir.isEmpty()) {
            cl.withWorkDirectory(workDir);
        }
        return cl;
    }
}
