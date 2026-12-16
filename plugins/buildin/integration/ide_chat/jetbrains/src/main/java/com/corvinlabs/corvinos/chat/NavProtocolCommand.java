package com.corvinlabs.corvinos.chat;

import com.intellij.openapi.application.JBProtocolCommand;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.project.ProjectManager;
import com.intellij.openapi.wm.IdeFocusManager;
import com.intellij.openapi.wm.IdeFrame;
import com.intellij.util.concurrency.AppExecutorUtil;
import kotlin.coroutines.Continuation;
import org.jetbrains.annotations.NotNull;

import java.util.Map;

/**
 * The navigate-only entry from outside the IDE (Corvin-Knowledge ADR-2353 decision 7):
 * {@code jetbrains://<product>/corvinos/open?ref=<entity reference>[&project=<id>]}, routed by JetBrains Toolbox (or handed to a
 * running IDE by its own launcher). Exactly the rules of the VS Code URI handler ({@link KbNav#handleUri}): an entity id, a
 * {@code corvin://kb/<project>/} id or {@code kb:<uid>} only - never a path, so a page cannot put a workspace file on screen; a
 * {@code project} the console lists for this session; one link per second; a status-bar notice; it opens the entry's KB file or asks
 * which one. It never writes, sends, runs or installs anything. No HTTP handler on the IDE's built-in server (ADR-2353): this protocol
 * command is the only door.
 */
public final class NavProtocolCommand extends JBProtocolCommand {
    public NavProtocolCommand() {
        super("corvinos");
    }

    @Override
    protected Object execute(String target, @NotNull Map<String, String> parameters, String fragment,
                             @NotNull Continuation<? super String> continuation) {
        Map<String, String> params = new java.util.LinkedHashMap<>(parameters);
        params.remove(FRAGMENT_PARAM_NAME);       // the platform's own key for "#..."; a link with a fragment is refused below
        Project project = activeProject();
        KbNav.LOG.info("CorvinOS nav: protocol link target=" + KbNav.cut(String.valueOf(target), 40) + " keys=" + params.keySet()
                + (fragment == null || fragment.isEmpty() ? "" : " fragment"));
        if (project == null) {
            return "Open a project window first: a CorvinOS link opens knowledge-base entries in a project.";
        }
        KbNav nav = KbNav.get(project);
        if (fragment != null && !fragment.isEmpty()) {
            params.put("#", fragment);           // counts as an extra key: refused with the same notice
        }
        AppExecutorUtil.getAppExecutorService().execute(() -> nav.handleUri(target, params));
        return null;
    }

    private static Project activeProject() {
        IdeFrame frame = IdeFocusManager.getGlobalInstance().getLastFocusedFrame();
        Project p = frame == null ? null : frame.getProject();
        if (p != null && !p.isDisposed()) {
            return p;
        }
        Project[] open = ProjectManager.getInstance().getOpenProjects();
        return open.length == 0 ? null : open[0];
    }
}
