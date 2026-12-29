package com.corvinlabs.corvinos.chat;

import com.intellij.codeInsight.daemon.DaemonCodeAnalyzer;
import com.intellij.execution.process.ProcessHandler;
import com.intellij.execution.ui.ConsoleView;
import com.intellij.openapi.project.Project;

import java.lang.reflect.Method;

/**
 * The three platform calls that differ between 2025.2 (the last standalone PyCharm Community) and 2026.3+. One ZIP serves
 * both, so each is looked up at run time; scripts and tests verify the ZIP with the Plugin Verifier against both.
 */
final class Compat {
    private Compat() {
    }

    /** Highlighting runs again; newer platforms want to know why. */
    static void restartHighlighting(Project project, String reason) {
        DaemonCodeAnalyzer analyzer = DaemonCodeAnalyzer.getInstance(project);
        try {
            DaemonCodeAnalyzer.class.getMethod("restart", Object.class).invoke(analyzer, reason);
            return;
        } catch (ReflectiveOperationException older) {
            // no reason parameter of that shape
        }
        try {
            DaemonCodeAnalyzer.class.getMethod("restart", String.class).invoke(analyzer, reason);
        } catch (ReflectiveOperationException older) {
            try {
                DaemonCodeAnalyzer.class.getMethod("restart").invoke(analyzer);
            } catch (ReflectiveOperationException none) {
                throw new IllegalStateException("DaemonCodeAnalyzer.restart is not there", none);
            }
        }
    }

    /** A real terminal showing `handler`'s process. */
    static ConsoleView terminal(Project project, ProcessHandler handler) {
        try {
            Class<?> builder = Class.forName("com.intellij.terminal.TerminalExecutionConsoleBuilder");
            Object b = builder.getConstructor(Project.class).newInstance(project);
            return (ConsoleView) builder.getMethod("build").invoke(b);
        } catch (ReflectiveOperationException noBuilder) {
            try {
                Class<?> console = Class.forName("com.intellij.terminal.TerminalExecutionConsole");
                return (ConsoleView) console.getConstructor(Project.class, ProcessHandler.class).newInstance(project, handler);
            } catch (ReflectiveOperationException none) {
                throw new IllegalStateException("this IDE has no terminal console", none);
            }
        }
    }

    /**
     * True in the backend of a remote-development session. A platform that can answer neither way counts as remote
     * (fail-closed: nothing is installed or started unasked).
     */
    static boolean remoteBackend() {
        for (String[] probe : new String[][] {
                {"com.intellij.platform.ide.productMode.IdeProductMode", "isBackend"},
                {"com.intellij.idea.AppMode", "isRemoteDevHost"}}) {
            try {
                Method m = Class.forName(probe[0]).getMethod(probe[1]);
                return (Boolean) m.invoke(null);
            } catch (ReflectiveOperationException | LinkageError other) {
                // not on this platform
            }
        }
        return true;
    }
}
