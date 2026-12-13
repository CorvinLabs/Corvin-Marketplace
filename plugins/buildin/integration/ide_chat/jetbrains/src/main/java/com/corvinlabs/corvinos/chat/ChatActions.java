package com.corvinlabs.corvinos.chat;

import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.actionSystem.CommonDataKeys;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.vfs.VfsUtilCore;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.openapi.project.DumbAware;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowManager;
import org.jetbrains.annotations.NotNull;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/** Editor and Tools menu actions. */
public final class ChatActions {
    public static final String TOOL_WINDOW_ID = "CorvinOS";

    private ChatActions() {
    }

    static void withPanel(Project project, Consumer<ChatPanel> then) {
        ToolWindow tw = ToolWindowManager.getInstance(project).getToolWindow(TOOL_WINDOW_ID);
        if (tw == null) {
            return;
        }
        tw.activate(() -> {
            ChatPanel p = ChatPanel.forProject(project);
            if (p != null) {
                then.accept(p);
            }
        }, true, true);
    }

    abstract static class Base extends AnAction implements DumbAware {
        @Override
        public @NotNull ActionUpdateThread getActionUpdateThread() {
            return ActionUpdateThread.BGT;
        }

        @Override
        public void update(@NotNull AnActionEvent e) {
            e.getPresentation().setEnabledAndVisible(e.getProject() != null);
        }
    }

    public static final class AskSelection extends Base {
        @Override
        public void update(@NotNull AnActionEvent e) {
            Editor ed = e.getData(CommonDataKeys.EDITOR);
            e.getPresentation().setEnabledAndVisible(e.getProject() != null && ed != null && ed.getSelectionModel().hasSelection());
        }

        @Override
        public void actionPerformed(@NotNull AnActionEvent e) {
            if (e.getProject() != null) {
                withPanel(e.getProject(), p -> p.prefill("Explain the selected code."));
            }
        }
    }

    public static final class NewChat extends Base {
        @Override
        public void actionPerformed(@NotNull AnActionEvent e) {
            if (e.getProject() != null) {
                withPanel(e.getProject(), ChatPanel::newChat);
            }
        }
    }

    public static final class ToggleVoice extends Base {
        @Override
        public void actionPerformed(@NotNull AnActionEvent e) {
            if (e.getProject() != null) {
                withPanel(e.getProject(), ChatPanel::toggleRecording);
            }
        }
    }

    /** Project view and editor tab menus: puts the selected files and folders into the open chat as attachments. */
    public static final class AttachToChat extends Base {
        private static List<VirtualFile> selected(AnActionEvent e) {
            List<VirtualFile> out = new ArrayList<>();
            VirtualFile[] many = e.getData(CommonDataKeys.VIRTUAL_FILE_ARRAY);
            if (many != null) {
                for (VirtualFile f : many) {
                    if (f != null && f.isInLocalFileSystem()) {
                        out.add(f);
                    }
                }
            }
            VirtualFile one = e.getData(CommonDataKeys.VIRTUAL_FILE);
            if (out.isEmpty() && one != null && one.isInLocalFileSystem()) {
                out.add(one);
            }
            return out;
        }

        @Override
        public void update(@NotNull AnActionEvent e) {
            e.getPresentation().setEnabledAndVisible(e.getProject() != null && !selected(e).isEmpty());
        }

        @Override
        public void actionPerformed(@NotNull AnActionEvent e) {
            Project project = e.getProject();
            List<java.nio.file.Path> paths = new ArrayList<>();
            for (VirtualFile f : selected(e)) {
                paths.add(VfsUtilCore.virtualToIoFile(f).toPath());
            }
            if (project != null && !paths.isEmpty()) {
                withPanel(project, p -> p.attachFiles(paths));
            }
        }
    }
}
