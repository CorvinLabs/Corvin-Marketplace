package com.corvinlabs.corvinos.chat;

import com.intellij.openapi.options.Configurable;
import com.intellij.openapi.options.ConfigurationException;
import com.intellij.ui.components.JBCheckBox;
import com.intellij.ui.components.JBTextField;
import com.intellij.util.ui.FormBuilder;
import org.jetbrains.annotations.Nls;

import javax.swing.JComponent;
import javax.swing.JPanel;
import javax.swing.JSpinner;
import javax.swing.SpinnerNumberModel;

/** Settings | Tools | CorvinOS Chat. */
public final class CorvinSettingsConfigurable implements Configurable {
    private JBTextField url;
    private JBTextField language;
    private JBCheckBox autoSend;
    private JSpinner maxSeconds;
    private JBTextField installDir;
    private JBCheckBox autoInstall;
    private JBCheckBox voiceAutoplay;
    private JBCheckBox consoleInBrowser;

    @Nls
    @Override
    public String getDisplayName() {
        return "CorvinOS Chat";
    }

    @Override
    public JComponent createComponent() {
        url = new JBTextField();
        language = new JBTextField();
        autoSend = new JBCheckBox("Send the transcript as soon as a recording ends");
        maxSeconds = new JSpinner(new SpinnerNumberModel(120, 5, 600, 5));
        installDir = new JBTextField();
        autoInstall = new JBCheckBox("Set CorvinOS up by itself: start it, or install it in the Run window, when no console runs");
        autoInstall.setToolTipText("<html>When a project opens and no CorvinOS console answers on this computer, the plugin starts the installed CorvinOS,"
                + " or installs it from github.com/CorvinLabs/CorvinOS (with the Claude Code CLI when it is missing) in the Run window, without a question."
                + "<br>One attempt at a time; after a failed one the next automatic attempt waits an hour (Retry in the chat tries at once)."
                + " Never in an untrusted project or a remote-development backend.<br>Off: CorvinOS is installed only after a confirmation.</html>");
        voiceAutoplay = new JBCheckBox("Play every voice summary immediately");
        voiceAutoplay.setToolTipText("<html>On: every finished answer is read to you as a short spoken summary.<br>Off: the summary is still made and added to the chat"
                + " as an audio message you can play later (the speaker button in the chat switches the summary off completely).</html>");
        consoleInBrowser = new JBCheckBox("Open the console in the system browser instead of the IDE");
        JPanel panel = FormBuilder.createFormBuilder()
                .addLabeledComponent("Console address (this machine only):", url)
                .addLabeledComponent("Speech language (empty = IDE language):", language)
                .addComponent(autoSend)
                .addComponent(voiceAutoplay)
                .addLabeledComponent("Longest recording (seconds):", maxSeconds)
                .addComponent(consoleInBrowser)
                .addComponent(autoInstall)
                .addLabeledComponent("Install directory (empty = CorvinOS in your home folder):", installDir)
                .addComponentFillVertically(new JPanel(), 0)
                .getPanel();
        reset();
        return panel;
    }

    @Override
    public boolean isModified() {
        CorvinSettings.Data d = CorvinSettings.get().data();
        return !url.getText().trim().equals(d.consoleUrl)
                || !language.getText().trim().equals(d.voiceLanguage)
                || autoSend.isSelected() != d.voiceAutoSend
                || ((Number) maxSeconds.getValue()).intValue() != d.voiceMaxSeconds
                || !installDir.getText().trim().equals(d.installDirectory)
                || autoInstall.isSelected() != d.autoInstall
                || voiceAutoplay.isSelected() != d.voiceAutoplay
                || consoleInBrowser.isSelected() != "browser".equals(d.consoleOpenIn);
    }

    @Override
    public void apply() throws ConfigurationException {
        String u = url.getText().trim();
        try {
            CorvinClient.validateBaseUrl(u);
        } catch (CorvinClient.CorvinException e) {
            throw new ConfigurationException(e.getMessage());
        }
        String lang = language.getText().trim();
        if (!lang.isEmpty() && !lang.matches("[a-zA-Z]{2,8}")) {
            throw new ConfigurationException("The speech language must be a code like de or en.");
        }
        String dir = installDir.getText().trim();
        if (!dir.isEmpty() && !new java.io.File(dir).isAbsolute()) {
            throw new ConfigurationException("The install directory must be an absolute path.");
        }
        CorvinSettings.Data d = CorvinSettings.get().data();
        boolean urlChanged = !u.equals(d.consoleUrl);
        d.consoleUrl = u;
        d.voiceLanguage = lang;
        d.voiceAutoSend = autoSend.isSelected();
        d.voiceMaxSeconds = ((Number) maxSeconds.getValue()).intValue();
        d.installDirectory = dir;
        d.autoInstall = autoInstall.isSelected();
        d.voiceAutoplay = voiceAutoplay.isSelected();
        d.consoleOpenIn = consoleInBrowser.isSelected() ? "browser" : "ide";
        if (urlChanged) {
            ChatPanel.reconnectAll();
        }
        ConsoleToolWindowFactory.settingsChanged();     // an open console window follows the address (and "open in") now, not on its next show
    }

    @Override
    public void reset() {
        CorvinSettings.Data d = CorvinSettings.get().data();
        url.setText(d.consoleUrl);
        language.setText(d.voiceLanguage);
        autoSend.setSelected(d.voiceAutoSend);
        maxSeconds.setValue(Math.max(5, Math.min(600, d.voiceMaxSeconds)));
        installDir.setText(d.installDirectory);
        autoInstall.setSelected(d.autoInstall);
        voiceAutoplay.setSelected(d.voiceAutoplay);
        consoleInBrowser.setSelected("browser".equals(d.consoleOpenIn));
    }
}
