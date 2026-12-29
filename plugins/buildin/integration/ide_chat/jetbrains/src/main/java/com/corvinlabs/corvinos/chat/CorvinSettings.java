package com.corvinlabs.corvinos.chat;

import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.components.PersistentStateComponent;
import com.intellij.openapi.components.State;
import com.intellij.openapi.components.Storage;
import org.jetbrains.annotations.NotNull;

/** Application-wide settings. Stored per machine, never in a project. */
@State(name = "CorvinOSChatSettings", storages = @Storage("corvinos-chat.xml"))
public final class CorvinSettings implements PersistentStateComponent<CorvinSettings.Data> {
    public static final class Data {
        public String consoleUrl = "http://127.0.0.1:8765";
        public String voiceLanguage = "";
        public boolean voiceAutoSend = false;
        public int voiceMaxSeconds = 120;
        public String installDirectory = "";
        /**
         * The automatic setup (docs/ADR-0011): when no console answers, start the installed CorvinOS or install it in the Run window, without
         * a question. Off: an installation runs only after a confirmation.
         */
        public boolean autoInstall = true;
        /** Where the console opens: "ide" (a tool window, the default) or "browser" (the system browser). */
        public String consoleOpenIn = "ide";
        public String lastSid = "";
        // The voice summary is the product's signature: on from the first start.
        public boolean voiceOut = true;
        /** Play the summary by itself; off: it is still made and added to the chat as an audio message. */
        public boolean voiceAutoplay = true;
        public boolean includeContext = true;
    }

    private Data data = new Data();

    public static CorvinSettings get() {
        return ApplicationManager.getApplication().getService(CorvinSettings.class);
    }

    public Data data() {
        return data;
    }

    @Override
    public Data getState() {
        return data;
    }

    @Override
    public void loadState(@NotNull Data state) {
        data = state;
    }

    /** Language for speech INPUT: only the setting. Empty = the speech recognition hears the language itself. */
    public String speechInputLanguage() {
        String v = data.voiceLanguage == null ? "" : data.voiceLanguage.trim();
        return v.matches("[a-zA-Z]{2,8}") ? v.toLowerCase(java.util.Locale.ROOT) : "";
    }

    /** Language for speech: the setting, else the IDE locale. */
    public String voiceLanguage() {
        String v = data.voiceLanguage == null ? "" : data.voiceLanguage.trim();
        if (!v.matches("[a-zA-Z]{2,8}")) {
            v = java.util.Locale.getDefault().getLanguage();
        }
        return v == null || v.isEmpty() ? "en" : v.toLowerCase(java.util.Locale.ROOT);
    }
}
