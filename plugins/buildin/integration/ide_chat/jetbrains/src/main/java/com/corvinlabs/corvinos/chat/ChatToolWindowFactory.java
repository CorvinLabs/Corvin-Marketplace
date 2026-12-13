package com.corvinlabs.corvinos.chat;

import com.intellij.openapi.project.DumbAware;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.util.Disposer;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowFactory;
import com.intellij.ui.components.JBLabel;
import com.intellij.ui.content.Content;
import com.intellij.ui.content.ContentFactory;
import com.intellij.ui.jcef.JBCefApp;
import org.jetbrains.annotations.NotNull;

import javax.swing.SwingConstants;

/** Creates the CorvinOS tool window with one chat panel per project. */
public final class ChatToolWindowFactory implements ToolWindowFactory, DumbAware {
    @Override
    public void createToolWindowContent(@NotNull Project project, @NotNull ToolWindow toolWindow) {
        Content content;
        if (!JBCefApp.isSupported()) {
            JBLabel label = new JBLabel("<html><center>CorvinOS Chat needs the embedded browser (JCEF),<br>"
                    + "which this IDE does not provide.<br>Choose a JetBrains Runtime with JCEF.</center></html>", SwingConstants.CENTER);
            content = ContentFactory.getInstance().createContent(label, "", false);
        } else {
            ChatPanel panel = new ChatPanel(project);
            content = ContentFactory.getInstance().createContent(panel.getComponent(), "", false);
            Disposer.register(content, panel);
        }
        toolWindow.getContentManager().addContent(content);
    }
}
