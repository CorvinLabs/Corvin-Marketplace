package com.corvinlabs.corvinos.chat;

import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.project.DumbAware;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.startup.ProjectActivity;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowManager;
import com.intellij.util.concurrency.AppExecutorUtil;
import kotlin.Unit;
import kotlin.coroutines.Continuation;
import org.jetbrains.annotations.NotNull;

/**
 * The automatic setup when a project opens (docs/ADR-0011): when no CorvinOS console answers and the shared decision says start or install,
 * the CorvinOS chat is shown - its panel runs the setup (ChatPanel.autoSetup) and its onboarding view shows every step. Nothing runs here
 * itself, and nothing at all when the setting is off, the project is not trusted, the window is a remote-development backend, another window
 * sets CorvinOS up or the last automatic attempt failed less than an hour ago.
 */
public final class CorvinAutoStart implements ProjectActivity, DumbAware {
    @Override
    public Object execute(@NotNull Project project, @NotNull Continuation<? super Unit> continuation) {
        if (CorvinSettings.get().data().autoInstall && !ApplicationManager.getApplication().isUnitTestMode()) {
            try {
                AppExecutorUtil.getAppExecutorService().execute(() -> check(project));
            } catch (java.util.concurrent.RejectedExecutionException ignored) {
                // the IDE is shutting down
            }
        }
        return Unit.INSTANCE;
    }

    private static void check(Project project) {
        if (project.isDisposed()) {
            return;
        }
        String base;
        try {
            base = CorvinClient.validateBaseUrl(CorvinSettings.get().data().consoleUrl);
        } catch (CorvinClient.CorvinException e) {
            return;
        }
        try {
            ConsoleReady.Verdict v = ConsoleReady.probe(ConsoleReady.client(), base, ConsoleReady.platform(), false);
            if (!"down".equals(v.state())) {
                return;
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return;
        }
        CorvinSetup.AutoPlan plan = ChatPanel.autoPlan(project, false, false, CorvinSetup.autoStateDir());
        if (!"start".equals(plan.action()) && !"install".equals(plan.action()) && !"blocked".equals(plan.action())) {
            return;
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed()) {
                return;
            }
            ToolWindow tw = ToolWindowManager.getInstance(project).getToolWindow(ChatActions.TOOL_WINDOW_ID);
            if (tw != null && !tw.isVisible()) {
                tw.show(null);
            }
        }, ModalityState.nonModal());
    }
}
