package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.intellij.execution.ui.ConsoleView;
import com.intellij.execution.ExecutionException;
import com.intellij.execution.RunContentExecutor;
import com.intellij.execution.configurations.GeneralCommandLine;
import com.intellij.execution.executors.DefaultRunExecutor;
import com.intellij.execution.process.KillableProcessHandler;
import com.intellij.execution.process.OSProcessHandler;
import com.intellij.execution.process.ProcessHandler;
import com.intellij.execution.ui.RunContentDescriptor;
import com.intellij.execution.ui.RunContentManager;
import com.intellij.execution.process.ProcessEvent;
import com.intellij.execution.process.ProcessListener;
import com.intellij.ide.BrowserUtil;
import com.intellij.util.EnvironmentUtil;
import com.google.gson.JsonNull;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.command.WriteCommandAction;
import com.intellij.openapi.diagnostic.Logger;
import com.intellij.openapi.editor.Document;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.editor.EditorFactory;
import com.intellij.openapi.editor.SelectionModel;
import com.intellij.openapi.editor.event.SelectionEvent;
import com.intellij.openapi.editor.event.SelectionListener;
import com.intellij.openapi.fileChooser.FileChooserDescriptor;
import com.intellij.openapi.fileChooser.FileChooserFactory;
import com.intellij.openapi.fileChooser.FileSaverDescriptor;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.fileEditor.FileEditorManagerEvent;
import com.intellij.openapi.fileEditor.FileEditorManagerListener;
import com.intellij.ide.ui.LafManagerListener;
import com.intellij.ide.util.PropertiesComponent;
import com.intellij.openapi.ide.CopyPasteManager;
import com.intellij.openapi.ui.popup.JBPopupFactory;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.project.ProjectUtil;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowManager;
import com.intellij.openapi.util.Disposer;
import com.intellij.openapi.vfs.VfsUtil;
import com.intellij.openapi.vfs.VfsUtilCore;
import com.intellij.openapi.progress.ProgressIndicator;
import com.intellij.openapi.progress.Task;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.openapi.editor.colors.EditorColorsManager;
import com.intellij.ui.JBColor;
import com.intellij.ui.jcef.JBCefBrowser;
import com.intellij.ui.jcef.JBCefBrowserBase;
import com.intellij.ui.jcef.JBCefJSQuery;
import com.intellij.util.concurrency.AppExecutorUtil;
import com.intellij.util.ui.JBUI;
import com.intellij.util.ui.NamedColorUtil;
import com.intellij.util.ui.UIUtil;
import org.cef.browser.CefBrowser;
import org.cef.browser.CefFrame;
import org.cef.callback.CefDragData;
import org.cef.handler.CefDragHandler;
import org.cef.handler.CefLifeSpanHandlerAdapter;
import org.cef.handler.CefLoadHandlerAdapter;
import org.cef.handler.CefRequestHandlerAdapter;
import org.cef.network.CefRequest;
import org.jetbrains.annotations.NotNull;

import javax.swing.JComponent;
import java.awt.Color;
import java.awt.datatransfer.StringSelection;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * The CorvinOS chat tool window for one project: hosts the shared webview in
 * JCEF and relays between it and the local console. Mirrors the VS Code host
 * (vscode/src/extension.js); the message contract is docs/PROTOCOL.md.
 */
public final class ChatPanel implements Disposable {
    private static final Logger LOG = Logger.getInstance(ChatPanel.class);
    private static final Set<ChatPanel> PANELS = ConcurrentHashMap.newKeySet();
    private static final String DEFAULT_TITLE = "IDE chat";
    /**
     * The console keeps at most this many chats per tenant and deletes the oldest one, for good, when
     * a new one is created at the limit. The plugin never lets that happen silently.
     */
    private static final int CHAT_CAP = 50;
    /**
     * A chat is created without asking only below this count, so several IDE windows starting at the
     * same moment cannot reach the limit together (the console has no atomic "create if there is room").
     */
    private static final int AUTO_CREATE_BELOW = CHAT_CAP - 5;

    /** Session with the newest (newest=true) or oldest last activity, or null. */
    private static JsonObject byActivity(JsonArray list, boolean newest) {
        return byActivity(list, newest, null);
    }

    private static JsonObject byActivity(JsonArray list, boolean newest, String skipSid) {
        JsonObject pick = null;
        double best = 0;
        for (JsonElement e : list) {
            if (!e.isJsonObject()) {
                continue;
            }
            JsonObject o = e.getAsJsonObject();
            if (skipSid != null && o.has("sid") && skipSid.equals(o.get("sid").getAsString())) {
                continue;
            }
            double t = o.has("last_active_at") && !o.get("last_active_at").isJsonNull() ? o.get("last_active_at").getAsDouble() : 0;
            if (pick == null || (newest ? t > best : t < best)) {
                pick = o;
                best = t;
            }
        }
        return pick;
    }

    private final Project project;
    private final JBCefBrowser browser;
    private final JBCefJSQuery query;
    private final ExecutorService serial = AppExecutorUtil.createBoundedApplicationPoolExecutor("CorvinOS chat", 1);
    private final VoiceRecorder recorder = new VoiceRecorder();

    private volatile CorvinClient client;
    private volatile ChatConnection conn;
    private volatile String sid;
    private volatile VoiceCall call;
    /** The console's id of the last answered turn (result.turn_id), null when the console sends none. */
    private volatile String turnId;
    private volatile String shownSid;           // the chat whose history the view shows
    private volatile JsonArray sessions = new JsonArray();
    private volatile String connState = "connecting";
    /** What the last check of the console's web interface found (ConsoleReady facts); null = not asked yet. */
    private volatile ConsoleReady.Verdict consoleUi;
    private ScheduledFuture<?> uiPoll;
    private volatile boolean transcribing;
    /**
     * Set the instant a "recordStop" message is dispatched, cleared only once stopRecording() has actually
     * finished - the dispatch itself only SUBMITS stopRecording() to the shared pool (pool()) and returns at
     * once, while "recordStart" runs startRecording() directly on the single-thread serial dispatch queue. A
     * recordStop immediately followed by a recordStart could otherwise have startRecording() observe
     * recorder.active() still true (the pooled stop has not run yet) and silently no-op the person's second
     * dictation attempt instead of waiting for the first stop to actually finish.
     */
    private volatile boolean stoppingRecording;
    private final SpeakQueue speech = new SpeakQueue(AppExecutorUtil.getAppExecutorService(), this::post,
            () -> CorvinSettings.get().data().voiceOut, () -> CorvinSettings.get().data().voiceAutoplay);
    private volatile boolean voiceIn = true;
    private volatile JsonObject setup;
    private volatile String setupBusy;
    /** The run the onboarding view shows (startedAt, terminal, platform, target) and how far the setup has come (checkout, serve, consoleUp). */
    private volatile JsonObject setupRun;
    private volatile JsonObject setupProgress = new JsonObject();
    private volatile ScheduledFuture<?> poll;
    private volatile String pendingPrefill;
    private volatile String attachedKey;
    private volatile ScheduledFuture<?> claudeWatch;
    private volatile boolean disposed;
    private final Object connLock = new Object();
    /** URL of our own page once it has loaded; the bridge exists only on that page. */
    private volatile String pageUrl;
    private int initToken;
    private final TaskWatcher tasks = new TaskWatcher(new TaskWatcher.Host() {
        @Override
        public CorvinClient client() {
            return client;
        }

        @Override
        public String sid() {
            return sid;
        }

        @Override
        public List<String> sids() {
            List<String> out = new ArrayList<>();
            for (JsonElement e : sessions) {
                if (e.isJsonObject() && e.getAsJsonObject().has("sid")) {
                    out.add(e.getAsJsonObject().get("sid").getAsString());
                }
            }
            return out;
        }

        @Override
        public void post(JsonObject msg) {
            ChatPanel.this.post(msg);
        }

        @Override
        public boolean active() {
            ToolWindow tw = project.isDisposed() ? null : ToolWindowManager.getInstance(project).getToolWindow(ChatActions.TOOL_WINDOW_ID);
            return !disposed && tw != null && tw.isVisible();
        }
    }, AppExecutorUtil.getAppScheduledExecutorService(), AppExecutorUtil.getAppExecutorService(), System::currentTimeMillis);

    public ChatPanel(@NotNull Project project) {
        this.project = project;
        this.browser = JBCefBrowser.createBuilder().build();
        this.query = JBCefJSQuery.create((JBCefBrowserBase) browser);
        Disposer.register(this, browser);
        Disposer.register(this, query);
        query.addHandler(raw -> {
            runSerial(() -> handle(raw));
            return null;
        });
        // The panel only ever shows its own page: no navigation away from it (links open in the
        // system browser through the host), no dropped URLs or text (dropped files are read by the
        // page itself), and the bridge is injected into, and messages are accepted from, that page alone.
        browser.getJBCefClient().addRequestHandler(new CefRequestHandlerAdapter() {
            @Override
            public boolean onBeforeBrowse(CefBrowser b, CefFrame frame, CefRequest request, boolean userGesture, boolean isRedirect) {
                String url = request.getURL();
                String own = pageUrl;
                boolean allowed = own == null ? url != null && url.startsWith("file:///jbcefbrowser/") : own.equals(url);
                return !allowed;
            }
        }, browser.getCefBrowser());
        browser.getJBCefClient().addLifeSpanHandler(new CefLifeSpanHandlerAdapter() {
            @Override
            public boolean onBeforePopup(CefBrowser b, CefFrame frame, String targetUrl, String targetFrameName) {
                return true;
            }
        }, browser.getCefBrowser());
        browser.getJBCefClient().addDragHandler(new CefDragHandler() {
            @Override
            public boolean onDragEnter(CefBrowser b, CefDragData dragData, int mask) {
                // files may be dropped (the view reads and uploads them itself, rich.js); a link, text or HTML fragment is refused
                java.util.Vector<String> names = new java.util.Vector<>();
                boolean isFile = dragData.isFile();
                try {
                    dragData.getFileNames(names);
                } catch (RuntimeException ignored) {
                    // no file list: decided by isFile alone
                }
                return !Attachments.dragAllowed(isFile, names.size());
            }
        }, browser.getCefBrowser());
        browser.getJBCefClient().addLoadHandler(new CefLoadHandlerAdapter() {
            @Override
            public void onLoadEnd(CefBrowser b, CefFrame frame, int httpStatusCode) {
                if (!frame.isMain()) {
                    return;
                }
                String url = b.getURL();
                if (pageUrl == null && url != null && url.startsWith("file:///jbcefbrowser/")) {
                    pageUrl = url;
                }
                if (pageUrl != null && pageUrl.equals(url)) {
                    String js = "window.corvinHostPost = function(s) { " + query.inject("s") + " };"
                            + "window.dispatchEvent(new Event('corvin-host-ready'));";
                    b.executeJavaScript(js, url, 0);
                }
            }
        }, browser.getCefBrowser());
        installFileDrop();
        browser.loadHTML(pageHtml());
        listenToEditors();
        PANELS.add(this);
        // A change of the IDE theme while the chat is open: the page follows at once. Tied to this panel's disposal, so nothing is left behind.
        ApplicationManager.getApplication().getMessageBus().connect(this).subscribe(LafManagerListener.TOPIC,
                (LafManagerListener) source -> ApplicationManager.getApplication().invokeLater(this::postThemeVars, ModalityState.any()));
        // The full screen button follows the IDE: the person can restore (or maximize) the tool window with the IDE's own action or a
        // double click on its header, which never goes through toggleFullscreen. Posted only when the state really changed.
        project.getMessageBus().connect(this).subscribe(com.intellij.openapi.wm.ex.ToolWindowManagerListener.TOPIC,
                new com.intellij.openapi.wm.ex.ToolWindowManagerListener() {
                    @Override
                    public void stateChanged(@NotNull ToolWindowManager m) {
                        ApplicationManager.getApplication().invokeLater(() -> {
                            if (!disposed && !project.isDisposed() && maximizedNow() != lastFullscreen) {
                                postFullscreen();
                            }
                        }, ModalityState.any());
                    }
                });
    }

    /**
     * Work for the IDE's shared pool. A RuntimeException in it is logged as a warning and told to the page; it never escapes to the
     * pool (where the IDE would report it as a plugin error).
     */
    private void pool(String what, Runnable r) {
        try {
            AppExecutorUtil.getAppExecutorService().execute(() -> {
                if (disposed || project.isDisposed()) {
                    return;             // the window closed while this waited
                }
                try {
                    r.run();
                } catch (RuntimeException e) {
                    if (gone(e)) {
                        return;
                    }
                    LOG.warn("CorvinOS chat: " + what + " failed", e);
                    info("error", what + " did not work (" + e.getClass().getSimpleName() + ").");
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException ignored) {
            // the IDE is shutting down
        }
    }

    /**
     * Files dragged onto the chat (from the Project view or a file manager). In off-screen mode (the default) the page never sees an AWT
     * drag, so the host takes the file list itself and uploads it like "Attach to Chat" (folders with the same walk and secret rule).
     * Anything that is not a file list is refused, as onDragEnter does for native drags.
     */
    private void installFileDrop() {
        java.awt.dnd.DropTargetAdapter listener = new java.awt.dnd.DropTargetAdapter() {
            private void decide(java.awt.dnd.DropTargetDragEvent e) {
                if (Attachments.dragAllowed(com.intellij.ide.dnd.FileCopyPasteUtil.isFileListFlavorAvailable(e.getCurrentDataFlavors()), 0)) {
                    e.acceptDrag(java.awt.dnd.DnDConstants.ACTION_COPY);
                } else {
                    e.rejectDrag();
                }
            }

            @Override
            public void dragEnter(java.awt.dnd.DropTargetDragEvent e) {
                decide(e);
            }

            @Override
            public void dragOver(java.awt.dnd.DropTargetDragEvent e) {
                decide(e);
            }

            @Override
            public void drop(java.awt.dnd.DropTargetDropEvent e) {
                if (!com.intellij.ide.dnd.FileCopyPasteUtil.isFileListFlavorAvailable(e.getCurrentDataFlavors())) {
                    e.rejectDrop();
                    return;
                }
                e.acceptDrop(java.awt.dnd.DnDConstants.ACTION_COPY);
                List<java.nio.file.Path> paths = new ArrayList<>();
                try {
                    List<java.io.File> files = com.intellij.ide.dnd.FileCopyPasteUtil.getFileList(e.getTransferable());
                    if (files != null) {
                        files.forEach(f -> paths.add(f.toPath()));
                    }
                } catch (RuntimeException x) {
                    warn("CorvinOS chat: the dropped files could not be read", x);
                }
                e.dropComplete(!paths.isEmpty());
                if (!paths.isEmpty()) {
                    attachFiles(paths);
                }
            }
        };
        new java.awt.dnd.DropTarget(browser.getComponent(), java.awt.dnd.DnDConstants.ACTION_COPY, listener, true);
    }

    /**
     * True for an exception that only says "stop" (the IDE or the project is shutting down, a cancelled read action): the platform
     * forbids logging those, and there is nobody left to tell.
     */
    private boolean gone(Throwable e) {
        return e instanceof com.intellij.openapi.diagnostic.ControlFlowException || disposed || project.isDisposed();
    }

    /** A warning in idea.log, never for a control-flow exception or a closed window (see gone). */
    private void warn(String message, Throwable e) {
        if (!gone(e)) {
            LOG.warn(message, e);
        }
    }

    private void runSerial(Runnable r) {
        if (disposed) {
            return;
        }
        try {
            serial.execute(r);
        } catch (java.util.concurrent.RejectedExecutionException ignored) {
            // the panel is being disposed
        }
    }

    public JComponent getComponent() {
        return browser.getComponent();
    }

    public static void reconnectAll() {
        for (ChatPanel p : PANELS) {
            p.runSerial(p::init);
        }
    }

    public static ChatPanel forProject(Project project) {
        for (ChatPanel p : PANELS) {
            if (p.project == project) {
                return p;
            }
        }
        return null;
    }

    // ---- page ---------------------------------------------------------------

    static String hex(Color c) {
        return ConsoleTarget.hex(c.getRed(), c.getGreen(), c.getBlue());
    }

    /** "#ffffff" or "#000000", whichever is easier to read on {@code bg} (relative luminance, WCAG weights). */
    static String readableOn(Color bg) {
        return ConsoleTarget.readableOn(bg.getRed(), bg.getGreen(), bg.getBlue());
    }

    /** The theme variables the page reads (names as in the VS Code host), from the IDE's current colours and fonts. */
    static java.util.Map<String, String> themeVars() {
        java.util.Map<String, String> v = new java.util.LinkedHashMap<>();
        String font = UIUtil.getLabelFont().getFamily().replaceAll("[^A-Za-z0-9 _-]", "");
        int size = UIUtil.getLabelFont().getSize();
        v.put("--vscode-sideBar-background", hex(UIUtil.getPanelBackground()));
        v.put("--vscode-foreground", hex(UIUtil.getLabelForeground()));
        v.put("--vscode-descriptionForeground", hex(NamedColorUtil.getInactiveTextColor()));
        v.put("--vscode-panel-border", hex(JBColor.border()));
        v.put("--vscode-input-background", hex(UIUtil.getTextFieldBackground()));
        v.put("--vscode-input-foreground", hex(UIUtil.getTextFieldForeground()));
        v.put("--vscode-textCodeBlock-background", hex(UIUtil.getTextFieldBackground()));
        v.put("--vscode-textLink-foreground", hex(JBUI.CurrentTheme.Link.Foreground.ENABLED));
        v.put("--vscode-errorForeground", hex(NamedColorUtil.getErrorForeground()));
        // The IDE's own action colour (the default button) becomes the chat's accent; the text on it is whichever of white and black reads better.
        Color action = JBUI.CurrentTheme.Button.defaultButtonColorStart();
        v.put("--vscode-button-background", hex(action));
        v.put("--vscode-button-foreground", readableOn(action));
        v.put("--vscode-focusBorder", hex(JBUI.CurrentTheme.Focus.focusColor()));
        // Code is shown in the editor's font, not the UI font.
        String mono = EditorColorsManager.getInstance().getGlobalScheme().getEditorFontName().replaceAll("[^A-Za-z0-9 _-]", "");
        if (!mono.isBlank()) {
            v.put("--vscode-editor-font-family", "'" + mono + "', monospace");
        }
        v.put("--vscode-font-family", "'" + font + "', system-ui, sans-serif");
        v.put("--vscode-font-size", size + "px");
        return v;
    }

    private static String themeCss() {
        return ThemeCss.css(themeVars());
    }

    /** After a theme change: the page gets the same variables at once, without a reload. */
    private void postThemeVars() {
        if (disposed) {
            return;
        }
        JsonObject vars = new JsonObject();
        themeVars().forEach(vars::addProperty);
        JsonObject m = msg("themeVars");
        m.add("vars", vars);
        post(m);
    }

    private static String pageHtml() {
        String tpl;
        try (InputStream in = ChatPanel.class.getResourceAsStream("/webview/chat.html")) {
            if (in == null) {
                throw new IOException("missing resource");
            }
            tpl = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return "<html><body>CorvinOS Chat could not load its view: " + e.getMessage() + "</body></html>";
        }
        byte[] n = new byte[18];
        new SecureRandom().nextBytes(n);
        String nonce = Base64.getEncoder().encodeToString(n).replaceAll("[^A-Za-z0-9]", "");
        return tpl.replace("{{NONCE}}", nonce).replace("{{THEME_CSS}}", themeCss());
    }

    private boolean onOwnPage() {
        String own = pageUrl;
        return own != null && !browser.isDisposed() && own.equals(browser.getCefBrowser().getURL());
    }

    /**
     * Hands a message to the page. Called from any thread, also late (a pooled task that finishes after the window closed): the
     * Disposer releases the browser BEFORE this panel's dispose() runs, so the browser's own state is checked, and a browser released
     * between the check and the call is caught here rather than reaching the IDE's error dialog.
     */
    private void post(JsonObject msg) {
        if (disposed || browser.isDisposed() || !onOwnPage()) {
            return;
        }
        try {
            postNow(msg);
        } catch (RuntimeException e) {
            if (!gone(e) && !browser.isDisposed()) {
                LOG.warn("CorvinOS chat: a message could not be handed to the page", e);
            }
        }
    }

    private void postNow(JsonObject msg) {
        String json = msg.toString();
        if (json.length() <= POST_CHUNK) {
            browser.getCefBrowser().executeJavaScript("window.dispatchEvent(new MessageEvent('message', { data: " + json + " }));", pageUrl, 0);
            return;
        }
        // A big message (a picture, a recorded summary) is handed over in pieces, each as a JSON string literal, so no quote or
        // line break in it can end the script, then parsed once in the page. The piece never ends inside a surrogate pair.
        String key = "k" + Long.toString(chunkSeq.incrementAndGet(), 36);
        String jsKey = "window.__corvinChunks";
        browser.getCefBrowser().executeJavaScript(jsKey + " = " + jsKey + " || {}; " + jsKey + "['" + key + "'] = [];", pageUrl, 0);
        for (int i = 0; i < json.length(); ) {
            int end = Math.min(json.length(), i + POST_CHUNK);
            if (end < json.length() && Character.isHighSurrogate(json.charAt(end - 1))) {
                end--;
            }
            browser.getCefBrowser().executeJavaScript(jsKey + "['" + key + "'].push(" + GSON.toJson(json.substring(i, end)) + ");", pageUrl, 0);
            i = end;
        }
        browser.getCefBrowser().executeJavaScript("(function(){ var p = " + jsKey + "['" + key + "']; delete " + jsKey + "['" + key + "'];"
                + " window.dispatchEvent(new MessageEvent('message', { data: JSON.parse(p.join('')) })); })();", pageUrl, 0);
    }

    private static final String DOCS_OCCUPIED = "This folder already has its own docs/ folder with files in it. Corvin keeps a project's knowledge base in docs/ and never mixes it with your files. Move your docs folder to documentation/ (nothing is deleted or overwritten), then the project can be set up.";
    private static final int POST_CHUNK = 512 * 1024;
    private static final com.google.gson.Gson GSON = new com.google.gson.Gson();
    private static final java.util.concurrent.atomic.AtomicLong chunkSeq = new java.util.concurrent.atomic.AtomicLong();

    private static JsonObject msg(String type) {
        JsonObject o = new JsonObject();
        o.addProperty("type", type);
        return o;
    }

    /** What became of a note the view sent: "undelivered" (the view sends it as a message) or "refused". */
    private void noteState(String clientId, String status, String reason) {
        JsonObject o = msg("btwState");
        o.addProperty("clientId", clientId);
        o.addProperty("status", status);
        o.addProperty("reason", reason);
        post(o);
    }

    private void info(String type, String text) {
        JsonObject o = msg(type);
        o.addProperty("message", text);
        post(o);
    }

    private void postState() {
        JsonObject o = msg("state");
        CorvinSettings.Data d = CorvinSettings.get().data();
        o.addProperty("conn", connState);
        o.addProperty("sid", sid);
        JsonArray list = new JsonArray();
        for (JsonElement e : sessions) {
            if (!e.isJsonObject()) {
                continue;
            }
            JsonObject s = e.getAsJsonObject();
            JsonObject t = new JsonObject();
            t.add("sid", s.get("sid"));
            t.add("title", s.get("title"));
            list.add(t);
        }
        o.add("sessions", list);
        o.addProperty("recording", recorder.active());
        o.addProperty("transcribing", transcribing);
        o.addProperty("voiceOut", d.voiceOut);
        o.addProperty("voiceClaims", true);     // speak() passes origin, so the view may ask for a turn it only watched
        o.addProperty("speakDone", true);       // SpeakQueue releases every summary without audio with speakDone: no text fallback in the view
        o.addProperty("voiceIn", voiceIn);
        o.addProperty("includeContext", d.includeContext);
        o.addProperty("consoleUrl", d.consoleUrl == null ? "" : d.consoleUrl);
        ConsoleReady.Verdict ui = consoleUi;
        o.add("consoleUi", ui == null ? JsonNull.INSTANCE : ui.toJson());
        if (setupShown() && setup != null) {
            JsonObject s = setup.deepCopy();
            s.addProperty("autoInstall", d.autoInstall);        // the automatic setup is on: the card shows states and no button, the panel tries again by itself (docs/ADR-0011)
            s.addProperty("busy", setupBusy);
            JsonObject run = setupRun;
            if (run != null) {
                for (var e : run.entrySet()) {
                    // a failed run still names its Run window tab (and whether it was a repair); when and what runs only while it runs
                    if (setupBusy != null || "terminal".equals(e.getKey()) || "platform".equals(e.getKey()) || "repair".equals(e.getKey())) {
                        s.add(e.getKey(), e.getValue());
                    }
                }
            }
            s.add("progress", setupProgress.deepCopy());
            o.add("setup", s);
        } else {
            // always sent, like VS Code: a view must never keep an old run's setup (and its clock) once the chat is connecting or connected
            o.add("setup", JsonNull.INSTANCE);
        }
        post(o);
    }

    /** A repair run (Repair CorvinOS) is going on: it runs while the console answers its API, so the chat may connect meanwhile. */
    private boolean repairRunning() {
        JsonObject run = setupRun;
        return "installing".equals(setupBusy) && run != null && run.has("repair") && run.get("repair").getAsBoolean();
    }

    /**
     * Whether the view gets the setup facts: offline, while a start / install / repair runs, and after a repair run while the web interface
     * is still missing (its result is said there). Mirrors setupShown in the VS Code host.
     */
    private boolean setupShown() {
        if ("offline".equals(connState) || setupBusy != null) {
            return true;
        }
        JsonObject run = setupRun;
        ConsoleReady.Verdict ui = consoleUi;
        return run != null && run.has("repair") && run.get("repair").getAsBoolean() && ui != null && ui.unavailable();
    }

    // ---- connection ---------------------------------------------------------

    private void init() {
        int token = ++initToken;
        readinessGen.incrementAndGet();     // a check for the old console must not post or attach after this
        closeConn();
        connState = "connecting";
        consoleUi = null;                   // "ready" is said only after the web interface was asked for again
        postState();
        CorvinClient c;
        JsonArray list;
        try {
            c = new CorvinClient(CorvinSettings.get().data().consoleUrl);
            c.login();
            list = c.listSessions();
        } catch (CorvinClient.CorvinException e) {
            if (token == initToken && !disposed) {
                goOffline(e);
            }
            return;
        } catch (RuntimeException e) {
            // an answer of a shape nobody checked must not escape the serial pool (it swallows it) and leave the chat at "connecting"
            LOG.warn("CorvinOS: unexpected answer while connecting", e);
            if (token == initToken && !disposed) {
                goOffline(new CorvinClient.CorvinException("The console returned an unreadable answer", 0, "bad_answer"));
            }
            return;
        }
        if (token != initToken || disposed) {
            return;
        }
        client = c;
        autoChecked = true;                 // a console answered: the automatic setup has nothing to do for this panel
        autoHint = null;
        tasks.reset();
        tasks.start();
        projectInfo = null;
        attachedKey = null;
        sessions = list;
        // a repair run goes on while the chat connects: it ends when the web interface serves (waitForConsole) or the installer ends
        if (!repairRunning()) {
            setupBusy = null;
            cancelPoll();
        }
        String remembered = CorvinSettings.get().data().lastSid;
        String pick = null;
        for (JsonElement e : sessions) {
            if (e.isJsonObject() && remembered != null && remembered.equals(e.getAsJsonObject().get("sid").getAsString())) {
                pick = remembered;
            }
        }
        try {
            if (pick == null && sessions.size() >= AUTO_CREATE_BELOW) {
                // A new chat would delete the oldest one; open the most recent instead.
                JsonObject recent = byActivity(sessions, true);
                if (recent != null) {
                    pick = recent.get("sid").getAsString();
                    info("info", "Opened your most recent chat. The console holds at most " + CHAT_CAP
                            + " chats; use New to start another.");
                }
            }
            if (pick == null) {
                pick = createChat();
            }
            if (token != initToken || disposed) {
                return;
            }
            openChat(pick);
        } catch (RuntimeException e) {
            // the same for the chat's creation and opening: a terminal state with Retry, never "connecting" for good
            LOG.warn("CorvinOS: unexpected answer while opening the chat", e);
            info("error", "The console returned an unreadable answer");
            if (token == initToken && !disposed) {
                closeConn();
                goOffline(new CorvinClient.CorvinException("The console returned an unreadable answer", 0, "bad_answer"));
            }
            return;
        } catch (CorvinClient.CorvinException e) {
            // The console answered the login but the chat could not be created or opened: a terminal state with Retry, never a chat
            // left at "Connecting..." for good.
            info("error", e.getMessage());
            if (token == initToken && !disposed) {
                closeConn();
                goOffline(e.code == null || e.code.isEmpty() && e.status == 0
                        ? new CorvinClient.CorvinException(e.getMessage(), 0, "bad_answer") : e);
            }
            return;
        }
        voiceIn = VoiceRecorder.available();
        postState();
        postContext();
        refreshReadiness();
        checkConsoleUi();
        for (Runnable r : pendingActions) {
            pendingActions.remove(r);
            r.run();
        }
    }

    /** Shows the setup card: what runs, what failed and when the next automatic attempt comes (there is no Retry button). */
    private void goOffline(CorvinClient.CorvinException err) {
        readinessGen.incrementAndGet();     // a late result must not paint a ready card over the offline state
        connState = "offline";
        String serve = findTool("corvinos-serve");
        String git = findTool("git");
        if (poll == null) {
            setupBusy = null;
        }
        JsonObject s = new JsonObject();
        s.addProperty("canStart", serve != null);
        s.addProperty("canInstall", git != null);
        s.addProperty("place", INSTALL_PLACE);
        boolean unreachable = err == null || "unreachable".equals(err.code);
        // what the automatic setup said last (another window installs, the hourly limit, an attempt that failed): kept while nothing answers
        CorvinSetup.AutoHint auto = unreachable && autoHint != null && !autoHint.hint().isEmpty() ? autoHint : null;
        String hint = auto != null ? auto.hint() : unreachable
                ? (git == null && serve == null ? "Installing needs git. Install git; CorvinOS notices it within half a minute and goes on by itself." : "")
                : err.getMessage();
        s.addProperty("hint", hint);
        // what the hint is about, as in VS Code: "precheck" (nothing ran), "run" (a start or install ended without a console),
        // "connection" (a console answered with an error; errorKind says which)
        s.addProperty("hintKind", auto != null ? auto.kind() : unreachable ? "precheck" : "connection");
        s.addProperty("needsConsent", auto != null && auto.needsConsent());
        // the panel's own next attempt and whether it stopped trying (scheduleAutoRetry): kept across the card's rebuilds
        JsonObject before = setup;
        s.addProperty("nextAttemptAt", before != null && before.has("nextAttemptAt") ? before.get("nextAttemptAt").getAsLong() : 0L);
        s.addProperty("gaveUp", before != null && before.has("gaveUp") && before.get("gaveUp").getAsBoolean());
        // "unreachable": no console answers (a setup question); "api": a console answered but refused or failed the chat's login or
        // request (not a setup problem: Start or Install would not change it); "address": the address setting itself is not usable
        s.addProperty("errorKind", CorvinSetup.errorKindOf(err == null ? null : err.code, err == null ? 0 : err.status));
        setup = s;
        refreshProgress(false);
        postState();
        checkConsoleUi();                   // a console that answers but whose chat API is gone is told apart from one that is not there
        armRecheck();                       // no Retry button: the panel looks again by itself
        // The automatic setup (docs/ADR-0011): this panel's first look at the console found none - it starts or installs CorvinOS. Only the
        // first one starts it; after a failed attempt the panel tries again by itself (scheduleAutoRetry), a console that goes away later is
        // said on the card and found again by armRecheck.
        if (!autoChecked) {
            autoChecked = true;
            if (unreachable) {
                pool("Setting up CorvinOS", () -> autoSetup(false));
            }
        }
    }

    /**
     * Asks the console whether it REALLY serves (ConsoleReady: /v1/console/healthz 200 AND /console/ 200 text/html) and remembers the answer
     * for the view. While the web interface is missing it is asked again every 3 s, so the view recovers by itself.
     */
    private ConsoleReady.Verdict probeConsole(HttpClient http) throws InterruptedException {
        String base;
        try {
            base = CorvinClient.validateBaseUrl(CorvinSettings.get().data().consoleUrl);
        } catch (CorvinClient.CorvinException e) {
            return ConsoleReady.classify(null, null, null, "");
        }
        // Repair CorvinOS is offered only when the install folder holds the CorvinOS checkout (else it would have nothing to run)
        ConsoleReady.Verdict v = ConsoleReady.probe(http, base, ConsoleReady.platform(), repairPossible());
        noteConsoleUi(v);
        return v;
    }

    /** Repair runs the installer on the install folder: only when it holds the CorvinOS download. */
    private static boolean repairPossible() {
        String dir = CorvinSettings.get().data().installDirectory;
        return CorvinSetup.checkoutPresent(dir == null ? null : dir.trim(), CorvinSetup.windows(), CorvinSetup.REAL_PROBE);
    }

    /** Repair CorvinOS asked for from outside the chat (the console tool window's button): the same run as the chat's own button. */
    public static void requestRepair(Project project) {
        ChatPanel p = forProject(project);
        if (p != null) {
            p.pool("Repairing CorvinOS", () -> p.repairCorvin());
        }
    }

    private void repairCorvin() {
        if (!repairPossible()) {
            info("info", "Repair runs the installer in the install folder (Settings | Tools | CorvinOS Chat), and that folder holds no"
                    + " CorvinOS download. Nothing was changed.");
            if (refreshProgress(false)) {
                postState();
            }
            return;
        }
        installCorvin(true);
    }

    private void noteConsoleUi(ConsoleReady.Verdict v) {
        ConsoleReady.Verdict before = consoleUi;
        consoleUi = v;
        if (v.unavailable()) {
            if (uiPoll == null && !disposed) {
                uiPoll = AppExecutorUtil.getAppScheduledExecutorService().scheduleWithFixedDelay(this::checkConsoleUi, 3, 3, TimeUnit.SECONDS);
            }
        } else {
            ScheduledFuture<?> p = uiPoll;
            uiPoll = null;
            if (p != null) {
                p.cancel(false);
            }
        }
        if (!v.equals(before)) {
            postState();
        }
    }

    /** The check, off the UI thread; when the web interface came back and the chat is offline, it connects. */
    private void checkConsoleUi() {
        if (disposed) {
            return;
        }
        pool("Checking the console", () -> {
            HttpClient http = ConsoleReady.client();
            try {
                ConsoleReady.Verdict before = consoleUi;
                ConsoleReady.Verdict v = probeConsole(http);
                if (before != null && before.unavailable() && v.ready() && "offline".equals(connState) && setupBusy == null && !disposed) {
                    runSerial(this::init);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                http.shutdownNow();
            }
        });
    }

    private String createChat() throws CorvinClient.CorvinException {
        JsonObject s = client.createSession(DEFAULT_TITLE);
        sessions = client.listSessions();
        return s.get("sid").getAsString();
    }

    private void closeConn() {
        endCall();                      // the call belongs to the chat that goes
        ChatConnection c;
        synchronized (connLock) {
            c = conn;
            conn = null;
            turnId = null;
        }
        if (c != null) {
            c.close();
        }
    }

    private void reloadHistory(String forSid) {
        CorvinClient cl = client;
        if (cl == null) {
            return;
        }
        try {
            JsonArray turns = cl.turns(forSid);
            ChatConnection c = conn;
            // Never replace the view while a turn runs: it would drop the question just sent.
            if (forSid.equals(sid) && (c == null || !c.isBusy())) {
                JsonObject h = msg("history");
                h.add("turns", turns);
                post(h);
            }
        } catch (CorvinClient.CorvinException ignored) {
            // the live view stays
        }
    }

    private void openChat(String newSid) throws CorvinClient.CorvinException {
        CorvinClient.assertSid(newSid);
        closeConn();
        sid = newSid;
        CorvinSettings.get().data().lastSid = newSid;
        postState();
        JsonObject h = msg("history");
        boolean read = true;
        try {
            h.add("turns", client.turns(newSid));
        } catch (CorvinClient.CorvinException e) {
            read = false;
            h.add("turns", new JsonArray());
            info("error", "History could not be loaded: " + e.getMessage());
        }
        if (disposed || !newSid.equals(sid)) {
            return;
        }
        if (read || !newSid.equals(shownSid)) {
            post(h);                    // a failed read never empties the chat on screen
        }
        shownSid = newSid;
        AtomicReference<ChatConnection> self = new AtomicReference<>();
        // After a reconnect the record may hold an answer that finished while the socket was down;
        // reload it unless the console replays a still-running turn (turn_attach follows ready).
        java.util.concurrent.atomic.AtomicInteger readies = new java.util.concurrent.atomic.AtomicInteger();
        AtomicReference<ScheduledFuture<?>> reload = new AtomicReference<>();
        ChatConnection c = new ChatConnection(client, newSid, AppExecutorUtil.getAppScheduledExecutorService(),
                ev -> {
                    if (conn != self.get()) {
                        return;
                    }
                    String evType = ev.get("type").getAsString();
                    if (evType.equals("ready") && readies.getAndIncrement() > 0) {
                        reload.set(AppExecutorUtil.getAppScheduledExecutorService().schedule(() -> {
                            ChatConnection me = self.get();
                            if (conn == me && me != null && !me.isBusy()) {
                                reloadHistory(newSid);
                            }
                        }, 800, TimeUnit.MILLISECONDS));
                    }
                    // The console's id for the turn: the voice summary is claimed under it (one client speaks a turn). Only a `result`
                    // that carries it proves the console knows the claim: an older console refuses a request with the extra fields.
                    if (evType.equals("turn_started") || evType.equals("turn_attach")) {
                        turnId = ev.has("turn_id") && ev.get("turn_id").isJsonPrimitive() ? ev.get("turn_id").getAsString() : null;
                    }
                    if (evType.equals("result")) {
                        turnId = ev.has("turn_id") && ev.get("turn_id").isJsonPrimitive() ? ev.get("turn_id").getAsString() : null;
                    }
                    if (evType.equals("turn_attach")) {
                        ScheduledFuture<?> f = reload.getAndSet(null);
                        if (f != null) {
                            f.cancel(false);
                        }
                    }
                    JsonObject m = msg("event");
                    m.add("event", ev);
                    post(m);
                    VoiceCall onCall = call;
                    if (onCall != null && evType.equals("result") && newSid.equals(onCall.sid)) {
                        onCall.hear(ev);
                    }
                    if (evType.equals("done") || evType.equals("result")) {
                        tasks.poke();
                    }
                    // A turn this view joined (reconnect, or started elsewhere) is reconciled with the record.
                    if (ev.has("attached") && "done".equals(ev.get("type").getAsString())) {
                        pool("Reloading the history", () -> reloadHistory(newSid));
                    }
                },
                st -> {
                    if (conn != self.get()) {
                        return;
                    }
                    if (st.equals("offline")) {
                        if (!"offline".equals(connState)) {
                            // Re-checked on the serial thread: the connection may be back by then.
                            runSerial(() -> {
                                ChatConnection me = self.get();
                                if (conn == me && me != null && !me.connected() && !"offline".equals(connState)) {
                                    goOffline(me.lastLoginError());
                                }
                            });
                        }
                        return;
                    }
                    // While offline the connection retries in the background; the card stays until it connects.
                    if ("offline".equals(connState) && !st.equals("connected") && !st.equals("gone")) {
                        return;
                    }
                    connState = st;
                    postState();
                },
                () -> runSerial(() -> {
                    if (conn != self.get() || disposed) {
                        return;
                    }
                    info("info", "This chat was deleted in the console. Opening another one.");
                    try {
                        sessions = client.listSessions();
                        String next = sessions.size() > 0 ? sessions.get(0).getAsJsonObject().get("sid").getAsString() : createChat();
                        openChat(next);
                    } catch (CorvinClient.CorvinException e) {
                        info("error", e.getMessage());
                    }
                }));
        self.set(c);
        synchronized (connLock) {
            if (disposed) {
                return;
            }
            conn = c;
        }
        c.start();
        ensureAttached();
        String prefill = pendingPrefill;
        if (prefill != null) {
            pendingPrefill = null;
            JsonObject p = msg("prefill");
            p.addProperty("text", prefill);
            post(p);
        }
    }

    // ---- messages from the page -------------------------------------------

    private static String str(JsonObject m, String key, int max) {
        JsonElement e = m.get(key);
        if (e == null || !e.isJsonPrimitive() || !e.getAsJsonPrimitive().isString()) {
            return "";
        }
        String s = e.getAsString();
        return s.length() > max ? s.substring(0, max) : s;
    }

    private static double number(JsonObject m, String key) {
        JsonElement e = m.get(key);
        if (e == null || !e.isJsonPrimitive() || !e.getAsJsonPrimitive().isNumber()) {
            return 1;
        }
        return e.getAsDouble();
    }

    private static boolean bool(JsonObject m, String key) {
        JsonElement e = m.get(key);
        return e != null && e.isJsonPrimitive() && e.getAsJsonPrimitive().isBoolean() && e.getAsBoolean();
    }

    private boolean knownSid(String s) {
        for (JsonElement e : sessions) {
            if (e.isJsonObject() && s.equals(e.getAsJsonObject().get("sid").getAsString())) {
                return true;
            }
        }
        return false;
    }

    private void handle(String raw) {
        if (disposed || !onOwnPage()) {
            return;
        }
        JsonObject m;
        try {
            JsonElement e = JsonParser.parseString(raw);
            if (!e.isJsonObject() || !e.getAsJsonObject().has("type")) {
                return;
            }
            m = e.getAsJsonObject();
        } catch (RuntimeException e) {
            return;
        }
        try {
            dispatch(str(m, "type", 40), m);
        } catch (CorvinClient.CorvinException e) {
            info("error", e.getMessage());
        } catch (RuntimeException e) {
            if (gone(e)) {
                return;
            }
            LOG.warn("CorvinOS chat message failed", e);
            info("error", "Unexpected error: " + e.getClass().getSimpleName());
        }
    }

    private void dispatch(String type, JsonObject m) throws CorvinClient.CorvinException {
        CorvinSettings.Data d = CorvinSettings.get().data();
        switch (type) {
            case "ready", "retry" -> {
                if ("ready".equals(type)) {
                    postCaps();
                }
                init();
            }
            case "wbContext" -> pool("Reading the project context", this::postWorkbenchContext);
            case "fullscreen" -> toggleFullscreen();
            case "openKbFile" -> {
                String pid = str(m, "project", 28);
                String uid = str(m, "uid", 64);
                pool("Opening the file", () -> openKbFile(pid, uid));
            }
            case "revealPath" -> {
                String path = str(m, "path", 1000);
                pool("Showing the folder", () -> revealPath(path));
            }
            case "pickParentFolder" -> pickParentFolder();
            case "attachProjectId" -> {
                String pid = str(m, "pid", 28);
                pool("Choosing the project", () -> attachProjectId(pid));
            }
            case "send" -> {
                String text = str(m, "text", CorvinClient.PROMPT_CHARS);
                int[] given = {0};
                List<CorvinClient.Stored> attachments = parseAttachments(m, given);
                // an attachment the host cannot vouch for is said, never dropped in silence
                if (attachments.size() < given[0]) {
                    info("info", (given[0] - attachments.size()) + " attachment(s) were not sent: the name was not one the console stores.");
                }
                if (text.isBlank() && attachments.isEmpty()) {
                    return;
                }
                ChatConnection c = conn;
                if (c == null || !c.connected()) {
                    JsonObject err = msg("event");
                    JsonObject ev = msg("error");
                    ev.addProperty("message", "Not connected to CorvinOS. The message was not sent.");
                    err.add("event", ev);
                    post(err);
                    JsonObject done = msg("event");
                    done.add("event", msg("done"));
                    post(done);
                    if (!attachments.isEmpty()) {
                        // they are uploaded: keep them for the retry
                        JsonObject keep = msg("restoreAttachments");
                        JsonArray list = new JsonArray();
                        attachments.forEach(a -> list.add(a.toJson()));
                        keep.add("attachments", list);
                        keep.addProperty("sid", sid);
                        post(keep);
                    }
                    return;
                }
                // The console's attachment block comes first (the server looks for it at the start of the message), then the editor context.
                String base = bool(m, "includeContext") && !text.isBlank() ? withEditorContext(text) : text;
                turnId = null;                  // a command's reply has no turn: it must not be claimed as the turn before
                c.send(CorvinClient.withAttachments(base, attachments), d.voiceOut);
            }
            case "cancel" -> {
                ChatConnection c = conn;
                if (c != null) {
                    c.cancel();
                }
            }
            case "btw" -> {
                String text = str(m, "text", 4000).trim();
                String s = sid;
                if (text.isEmpty() || s == null || client == null) {
                    return;
                }
                CorvinClient cl = client;
                String clientId = str(m, "clientId", 64);
                pool("The note", () -> {
                    try {
                        JsonObject answer = cl.btw(s, text, clientId);
                        if (CorvinClient.btwNotice(answer) != null) {
                            // no answer is running any more: the view sends it as an ordinary message
                            String status = answer.get("status").getAsString();
                            noteState(clientId, "no_active_stream".equals(status) ? "undelivered" : "refused", status);
                        }
                    } catch (CorvinClient.CorvinException e) {
                        noteState(clientId, "refused", e.getMessage());
                        info("error", e.getMessage());
                    }
                });
            }
            case "newChat" -> {
                if (client == null) {
                    init();
                    return;
                }
                sessions = client.listSessions();
                if (sessions.size() >= CHAT_CAP) {
                    // At the limit the console deletes its least recently used chat that is not answering
                    // right now. The plugin cannot see other windows' running turns, so it names the likely
                    // one and leaves the choice (which spares running turns) to the console.
                    ChatConnection live = conn;
                    JsonObject likely = byActivity(sessions, false, live != null && live.isBusy() ? sid : null);
                    String name = likely != null && likely.has("title") && !likely.get("title").getAsString().isBlank()
                            ? likely.get("title").getAsString() : "Untitled chat";
                    String text = "The console holds at most " + CHAT_CAP + " chats. A new chat permanently deletes your least"
                            + " recently used chat that is not answering right now"
                            + (likely != null ? " (most likely \"" + name + "\")" : "") + ".";
                    boolean[] ok = {false};
                    ApplicationManager.getApplication().invokeAndWait(() -> ok[0] = Messages.showYesNoDialog(project,
                            text, "New Chat", "Create and Delete the Oldest", "Cancel", Messages.getWarningIcon()) == Messages.YES,
                            ModalityState.any());
                    if (!ok[0]) {
                        return;
                    }
                }
                openChat(createChat());
            }
            case "switchChat" -> {
                String s = str(m, "sid", 128);
                if (knownSid(s) && !s.equals(sid)) {
                    openChat(s);
                }
            }
            case "deleteChat" -> {
                String s = str(m, "sid", 128);
                if (!knownSid(s)) {
                    return;
                }
                boolean[] ok = {false};
                ApplicationManager.getApplication().invokeAndWait(() -> ok[0] = Messages.showYesNoDialog(project,
                        "Delete this chat? It is also removed from the CorvinOS console.", "Delete Chat",
                        "Delete", "Cancel", Messages.getWarningIcon()) == Messages.YES, ModalityState.any());
                if (!ok[0]) {
                    return;
                }
                boolean current = s.equals(sid);
                client.deleteSession(s);
                if (current) {
                    closeConn();
                }
                sessions = client.listSessions();
                if (current) {
                    openChat(sessions.size() > 0 ? sessions.get(0).getAsJsonObject().get("sid").getAsString() : createChat());
                } else {
                    postState();
                }
            }
            case "refreshChats" -> {
                if (client != null) {
                    sessions = client.listSessions();
                    postState();
                }
            }
            case "openAt" -> {
                String path = str(m, "path", 1000);
                int line = ProjectPaths.position(number(m, "line"));
                int col = ProjectPaths.position(number(m, "col"));
                String kbp = str(m, "kbProject", 28);
                pool("Opening the file", () -> openAt(path, line, col, KbNav.PID_RE.matcher(kbp).matches() ? kbp : null));
            }
            case "resolveRef" -> {
                // the Knowledge reader asks the editor's resolver (ADR-2351 decision 9): same order, same "never guess" pick as a Ctrl+click
                JsonElement ridE = m.get("rid");
                if (ridE == null || !ridE.isJsonPrimitive() || !ridE.getAsJsonPrimitive().isNumber()) {
                    return;
                }
                double ridD = ridE.getAsDouble();
                if (ridD != Math.rint(ridD) || Math.abs(ridD) > 9007199254740991d) {
                    return;
                }
                long rid = (long) ridD;
                String ref = str(m, "ref", 201);
                String pid = str(m, "project", 28);
                pool("Resolving " + KbNav.cut(ref, 40), () -> {
                    JsonObject out;
                    KbRefs.Ref parsed = ref.length() <= 200 ? KbRefs.parseRef(ref) : null;
                    if (parsed == null || !KbRefs.isEntity(parsed)) {
                        out = new JsonObject();
                        out.add("hits", new JsonArray());
                        out.add("chosen", JsonNull.INSTANCE);
                        out.addProperty("ambiguous", false);
                    } else {
                        out = KbNav.get(project).resolveForView(ref, KbNav.PID_RE.matcher(pid).matches() ? pid : null);
                    }
                    JsonObject o = msg("refResolved");
                    o.addProperty("rid", rid);
                    for (String k : out.keySet()) {
                        o.add(k, out.get(k));
                    }
                    post(o);
                });
            }
            case "navEvidenceGet" -> {
                // the task board asks which of a project's tasks carry done evidence (T-0604): file names only, never paths
                String pid = str(m, "project", 28);
                if (KbNav.PID_RE.matcher(pid).matches()) {
                    pool("Reading the task evidence", () -> {
                        JsonObject o = new JsonObject();
                        o.addProperty("type", "navEvidence");
                        o.addProperty("project", pid);
                        o.add("items", KbNav.get(project).evidenceChips(pid));
                        post(o);
                    });
                }
            }
            case "openEvidence" -> {
                // an evidence chip of a task card (T-0604 contract): the uid only; the path comes from the anchor index, never from the page
                String uid = str(m, "uid", 26);
                String kind = str(m, "kind", 12);
                if (KbRefs.ULID_RE.matcher(uid).matches() && KbAnchorContract.isEvidenceKind(kind)) {
                    pool("Opening the evidence", () -> KbNav.get(project).openEvidence(uid, kind));
                }
            }
            case "openDiff" -> {
                String path = str(m, "path", 1000);
                String diff = str(m, "diff", 200_000);
                boolean truncated = bool(m, "truncated");
                int line = ProjectPaths.position(number(m, "line"));
                pool("Opening the change", () -> openDiff(path, diff, truncated, line));
            }
            case "gotoSymbol" -> gotoSymbol(str(m, "name", 200));
            case "moveDocs" -> pool("Moving docs/", this::moveDocs);
            case "attachBuiltin" -> pool("Choosing the project", this::attachBuiltin);
            case "settingsOpen" -> pool("Reading the settings", this::postSettings);
            case "refreshEfficiency" -> pool("Reading the cost", this::postEfficiency);
            case "setLocation" -> {
                // the IDE moves its tool windows itself (canPlace is false): nothing to do
            }
            case "attachProjectPick" -> pool("Choosing the project", this::pickProject);
            case "detachProject" -> pool("Choosing the project", () -> chooseProject(null));
            case "attachPick" -> attachPick("folder".equals(str(m, "kind", 10)));
            case "attachData" -> attachData(m.get("files"));
            case "media" -> fetchMedia(str(m, "id", 20), str(m, "path", 512));
            case "saveMedia" -> saveMedia(str(m, "path", 512), str(m, "name", 200));
            case "cancelTask" -> {
                String s = str(m, "sid", 128);
                String taskId = str(m, "taskId", 128);
                CorvinClient cl = client;
                if (cl == null || !knownSid(s)) {
                    return;
                }
                pool("Cancelling the task", () -> {
                    try {
                        cl.cancelTask(s, taskId);
                    } catch (CorvinClient.CorvinException e) {
                        info("info", "The task could not be cancelled: " + e.getMessage());
                    }
                    tasks.poke();
                });
            }
            case "recordStart" -> startRecording();
            case "callToggle" -> toggleCall();
            case "recordStop" -> stopRecordingAsync();
            case "setVoiceOut" -> {
                d.voiceOut = bool(m, "on");
                postState();
            }
            case "setContext" -> d.includeContext = bool(m, "on");
            case "speak" -> speak(str(m, "text", 50_000), m.has("id") && m.get("id").isJsonPrimitive() && m.get("id").getAsJsonPrimitive().isNumber() ? m.get("id").getAsLong() : null,
                    !m.has("origin") || bool(m, "origin"));
            case "copy" -> {
                String text = str(m, "text", 1_000_000);
                ApplicationManager.getApplication().invokeLater(() -> CopyPasteManager.getInstance().setContents(new StringSelection(text)));
            }
            case "insert" -> insert(str(m, "text", 1_000_000));
            case "openLink" -> {
                String url = str(m, "url", 4000);
                if (url.matches("(?i)^(https?:|mailto:).*")) {
                    BrowserUtil.browse(url);
                }
            }
            case "openConsole" -> openConsole();
            case "checkSetup" -> refreshReadiness();
            case "fix" -> fix(str(m, "id", 40));
            case "projectDone" -> {
                attachedKey = null;
                refreshReadiness();
            }
            case "api" -> relayApi(m);
            case "openFolder" -> openFolder(str(m, "path", 1000));
            case "installCorvin" -> {
                // Repair runs the installer on the install folder in repair mode: only when it holds the CorvinOS download (else a second
                // copy is cloned). Otherwise it is Retry / Install on the setup card: the setup decision, pressed by the person (ADR-0011).
                if (m.has("repair") && m.get("repair").isJsonPrimitive() && m.get("repair").getAsBoolean()) {
                    repairCorvin();
                } else {
                    setupNow();
                }
            }
            case "showInstaller" -> showInstaller();
            default -> {
            }
        }
    }

    /** One summary at a time, the newest waits; every pending one ends in audio or speakDone (SpeakQueue). */
    private void speak(String text, Long id, boolean origin) {
        CorvinClient cl = client;
        String s = sid;
        String turn = turnId;               // the turn this summary is for, read now: a newer turn may arrive while it waits
        // The view that sent the turn speaks it unless a claim was made already; a watcher only when the sender is gone (docs/ADR-0010).
        // Without a turn id the console cannot decide who speaks it, so a watcher stays silent.
        speech.request(text, id, cl == null || (!origin && turn == null) ? null
                : t -> cl.tts(t, CorvinSettings.get().voiceLanguage(), s, turn, origin));
    }

    // ---- attachments, media -------------------------------------------------

    private static List<CorvinClient.Stored> parseAttachments(JsonObject m, int[] given) {
        List<CorvinClient.Stored> out = new ArrayList<>();
        JsonElement arr = m.get("attachments");
        if (arr == null || !arr.isJsonArray()) {
            return out;
        }
        int seen = 0;
        for (JsonElement e : arr.getAsJsonArray()) {
            if (seen >= Attachments.MAX_FILES) {
                break;
            }
            seen++;
            if (!e.isJsonObject()) {
                continue;
            }
            JsonObject a = e.getAsJsonObject();
            String path = str(a, "path", 400);
            if (!CorvinClient.isAttachmentPath(path)) {
                continue;               // only a file the console's own upload stored
            }
            long size = 0;
            try {
                size = a.has("size") && a.get("size").isJsonPrimitive() ? (long) a.get("size").getAsDouble() : 0;
            } catch (RuntimeException ignored) {
                // not a number
            }
            out.add(new CorvinClient.Stored(str(a, "name", 255), size, CorvinClient.safeMime(str(a, "mime", 100)), path));
        }
        given[0] = seen;
        return out;
    }

    /** Exactly one reply per pick or drop: the page counts "Uploading..." by these. */
    private void attachedReply(JsonArray files, JsonArray failed, String forSid) {
        post(Attachments.attachedMessage(files, failed, forSid));          // sid: the chat the files were uploaded into
    }

    private void attachedFailure(String name, String error) {
        JsonArray f = new JsonArray();
        JsonObject o = new JsonObject();
        o.addProperty("name", name);
        o.addProperty("error", error);
        f.add(o);
        attachedReply(new JsonArray(), f, sid);
    }

    /** Uploads picked paths into the open chat on a pooled thread and tells the view what the console stored. */
    public void attachPaths(List<java.nio.file.Path> paths, boolean announce) {
        CorvinClient cl = client;
        String s = sid;
        if (cl == null || s == null) {
            attachedFailure("files", "CorvinOS is not connected");
            return;
        }
        if (announce) {
            post(msg("attaching"));         // an upload the view did not start itself (project view menu): it counts it
        }
        pool("Attaching", () -> {
            try {
                Attachments.Result r = Attachments.uploadPaths(cl, s, paths);
                attachedReply(r.filesJson(), r.failedJson(), s);
            } catch (RuntimeException e) {
                warn("CorvinOS attach failed", e);
                attachedFailure("files", "The files could not be attached");
            }
        });
    }

    /** Public entry for the project view action: shows the answer in the open chat. */
    public void attachFiles(List<java.nio.file.Path> paths) {
        whenReady(() -> attachPaths(paths, true));
    }

    private void attachPick(boolean folder) {
        VirtualFile start = projectDir();
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                attachedReply(new JsonArray(), new JsonArray(), sid);
                return;
            }
            List<java.nio.file.Path> paths = new ArrayList<>();
            try {
                FileChooserDescriptor d = new FileChooserDescriptor(!folder, folder, false, false, false, true)
                        .withTitle(folder ? "Attach a Folder to the CorvinOS Chat" : "Attach Files to the CorvinOS Chat");
                VirtualFile[] picked = FileChooserFactory.getInstance().createFileChooser(d, project, null).choose(project, start);
                for (VirtualFile f : picked) {
                    java.io.File io = f.isInLocalFileSystem() ? VfsUtilCore.virtualToIoFile(f) : null;
                    if (io != null) {
                        paths.add(io.toPath());
                    }
                }
            } catch (RuntimeException e) {
                warn("CorvinOS file chooser failed", e);
            }
            if (paths.isEmpty()) {
                attachedReply(new JsonArray(), new JsonArray(), sid);      // cancelled: the view stops showing "Uploading..."
            } else {
                attachPaths(paths, false);
            }
        }, ModalityState.any());
    }

    /** Files the view read itself (a drop, a pasted image): [{name, mime, b64}]. */
    private void attachData(JsonElement files) {
        CorvinClient cl = client;
        String s = sid;
        if (cl == null || s == null) {
            attachedFailure("files", "CorvinOS is not connected");
            return;
        }
        Attachments.Dropped dropped = Attachments.fromData(files);
        List<CorvinClient.Upload> items = dropped.items();
        JsonArray failed = dropped.failed();
        if (items.isEmpty()) {
            if (failed.size() == 0) {
                attachedFailure("files", "nothing to attach");
            } else {
                attachedReply(new JsonArray(), failed, s);
            }
            return;
        }
        pool("Attaching", () -> {
            try {
                JsonArray stored = new JsonArray();
                cl.uploadAttachments(s, items).forEach(a -> stored.add(a.toJson()));
                attachedReply(stored, failed, s);
            } catch (CorvinClient.CorvinException | RuntimeException e) {
                if (!(e instanceof CorvinClient.CorvinException)) {
                    warn("CorvinOS attach failed", e);
                }
                JsonArray all = failed.deepCopy();
                for (CorvinClient.Upload u : items) {
                    JsonObject o = new JsonObject();
                    o.addProperty("name", u.name());
                    o.addProperty("error", e instanceof CorvinClient.CorvinException ? e.getMessage() : "could not be attached");
                    all.add(o);
                }
                attachedReply(new JsonArray(), all, s);
            }
        });
    }

    private void fetchMedia(String id, String path) {
        CorvinClient cl = client;
        String s = sid;
        if (id.isEmpty()) {
            return;
        }
        if (cl == null || s == null) {
            mediaFailure(id, "CorvinOS is not connected");
            return;
        }
        pool("Loading the file", () -> {
            try {
                CorvinClient.Media media = cl.workdirFile(s, path, CorvinClient.MEDIA_BYTES);
                JsonObject o = msg("mediaResult");
                o.addProperty("id", id);
                o.addProperty("ok", true);
                o.addProperty("mime", media.mime());
                o.addProperty("b64", Base64.getEncoder().encodeToString(media.data()));
                post(o);
            } catch (CorvinClient.CorvinException e) {
                mediaFailure(id, e.getMessage());
            } catch (RuntimeException e) {
                warn("CorvinOS media failed", e);
                mediaFailure(id, "The file could not be loaded (" + e.getClass().getSimpleName() + ")");
            }
        });
    }

    private void mediaFailure(String id, String error) {
        JsonObject o = msg("mediaResult");
        o.addProperty("id", id);
        o.addProperty("ok", false);
        o.addProperty("error", error);
        post(o);
    }

    /** The largest file "Save..." writes (the same limit as the VS Code host). */
    private static final long SAVE_BYTES = 500L * 1024 * 1024;

    private void saveMedia(String path, String name) {
        CorvinClient cl = client;
        String s = sid;
        if (cl == null || s == null || path.isEmpty()) {
            return;
        }
        String fileName = ProjectPaths.saveName(name, path);
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            com.intellij.openapi.vfs.VirtualFileWrapper target = FileChooserFactory.getInstance()
                    .createSaveFileDialog(new FileSaverDescriptor("Save a Copy", "Save a copy of this file"), project)
                    .save(java.nio.file.Path.of(System.getProperty("user.home")), fileName);
            if (target == null) {
                return;
            }
            java.nio.file.Path out = target.getFile().toPath();
            // streamed into the file with a progress bar that can be stopped; never the whole file in memory
            new Task.Backgroundable(project, "Saving " + out.getFileName(), true) {
                @Override
                public void run(@NotNull ProgressIndicator indicator) {
                    indicator.setIndeterminate(true);
                    try {
                        cl.saveWorkdirFile(s, path, out, SAVE_BYTES, indicator::isCanceled);
                        info("info", "Saved " + out.getFileName() + ".");
                        VirtualFile parent = com.intellij.openapi.vfs.LocalFileSystem.getInstance().findFileByNioFile(out.getParent());
                        if (parent != null) {
                            VfsUtil.markDirtyAndRefresh(true, false, true, parent);
                        }
                    } catch (CorvinClient.CorvinException e) {
                        info("cancelled".equals(e.code) ? "info" : "error",
                                "cancelled".equals(e.code) ? "Saving was stopped; nothing was written." : "The file could not be saved: " + e.getMessage());
                    } catch (RuntimeException e) {
                        warn("CorvinOS save failed", e);
                        info("error", "The file could not be saved (" + e.getClass().getSimpleName() + ").");
                    }
                }
            }.queue();
        }, ModalityState.any());
    }

    // ---- open a file, a diff, a symbol --------------------------------------

    /** The folders a path from the view may point into: the project folder and the content roots. */
    private List<java.nio.file.Path> projectRoots() {
        return ApplicationManager.getApplication().runReadAction((com.intellij.openapi.util.Computable<List<java.nio.file.Path>>) this::projectRootsInRead);
    }

    private List<java.nio.file.Path> projectRootsInRead() {
        if (project.isDisposed()) {
            return new ArrayList<>();
        }
        List<java.nio.file.Path> roots = new ArrayList<>();
        VirtualFile base = projectDir();
        if (base != null && base.isInLocalFileSystem()) {
            roots.add(VfsUtilCore.virtualToIoFile(base).toPath());
        }
        for (VirtualFile r : com.intellij.openapi.roots.ProjectRootManager.getInstance(project).getContentRoots()) {
            if (r.isInLocalFileSystem() && r.isDirectory()) {
                java.nio.file.Path p = VfsUtilCore.virtualToIoFile(r).toPath();
                if (!roots.contains(p)) {
                    roots.add(p);
                }
            }
        }
        return roots;
    }

    private VirtualFile resolveFile(String path) {
        return resolveFile(path, null);
    }

    /** The folders a name lookup never walks: shared/nav/walk-skip.json (ONE list for both hosts, KbWalk) plus the IDE's own .idea. */
    private static final java.util.Set<String> SKIP_DIRS = skipDirs();

    private static java.util.Set<String> skipDirs() {
        java.util.Set<String> s = new java.util.HashSet<>(KbWalk.SKIP_NAMES);
        s.add(".idea");
        return java.util.Set.copyOf(s);
    }

    /**
     * A bare file name looked up in the open folders. The console shortens the file of a tool card to its NAME (its own privacy rule), so
     * {@code limits.py} may live in any sub folder. Several files with that name: when the change is known only those that still contain it
     * at the reported place are kept; of what is left the most recently changed one wins, and the person is told.
     */
    private java.nio.file.Path findByName(String name, String diffText) {
        if (!name.matches("[\\w.@+ -]{1,200}")) {
            return null;
        }
        List<java.nio.file.Path> all = new ArrayList<>();
        int[] seen = {0};
        for (java.nio.file.Path root : projectRoots()) {
            try {
                java.nio.file.Files.walkFileTree(root, new java.nio.file.SimpleFileVisitor<>() {
                    @Override
                    public java.nio.file.FileVisitResult preVisitDirectory(java.nio.file.Path dir, java.nio.file.attribute.BasicFileAttributes a) {
                        java.nio.file.Path n = dir.getFileName();
                        boolean skip = !dir.equals(root) && (a.isSymbolicLink() || (n != null && SKIP_DIRS.contains(n.toString()))
                                || KbWalk.SKIP_PATHS.contains(root.relativize(dir).toString().replace('\\', '/')));
                        return skip ? java.nio.file.FileVisitResult.SKIP_SUBTREE : java.nio.file.FileVisitResult.CONTINUE;
                    }

                    @Override
                    public java.nio.file.FileVisitResult visitFile(java.nio.file.Path f, java.nio.file.attribute.BasicFileAttributes a) {
                        if (++seen[0] > 100_000 || all.size() >= 40) {
                            return java.nio.file.FileVisitResult.TERMINATE;
                        }
                        if (a.isRegularFile() && name.equals(String.valueOf(f.getFileName()))) {
                            all.add(f);
                        }
                        return java.nio.file.FileVisitResult.CONTINUE;
                    }

                    @Override
                    public java.nio.file.FileVisitResult visitFileFailed(java.nio.file.Path f, IOException e) {
                        return java.nio.file.FileVisitResult.CONTINUE;
                    }
                });
            } catch (IOException | RuntimeException ignored) {
                // an unreadable root: the others are still searched
            }
        }
        if (all.isEmpty()) {
            return null;
        }
        List<java.nio.file.Path> hits = all;
        if (diffText != null && hits.size() > 1) {
            List<DiffModel.Hunk> hunks = DiffModel.parseUnified(diffText);
            List<java.nio.file.Path> fits = new ArrayList<>();
            for (java.nio.file.Path h : hits) {
                try {
                    if (!hunks.isEmpty() && DiffModel.reverseApply(new String(java.nio.file.Files.readAllBytes(h), StandardCharsets.UTF_8), hunks).ok()) {
                        fits.add(h);
                    }
                } catch (IOException | RuntimeException ignored) {
                    // unreadable: not a candidate
                }
            }
            if (!fits.isEmpty()) {
                hits = fits;
            }
        }
        if (hits.size() == 1) {
            return hits.get(0);
        }
        java.nio.file.Path newest = null;
        long best = Long.MIN_VALUE;
        for (java.nio.file.Path h : hits) {
            try {
                long t = java.nio.file.Files.getLastModifiedTime(h).toMillis();
                if (t > best) {
                    best = t;
                    newest = h;
                }
            } catch (IOException ignored) {
                // gone meanwhile
            }
        }
        if (newest != null) {
            info("info", hits.size() + " files are called " + name + "; opened the most recently changed one (" + newest + ").");
        }
        return newest;
    }

    private VirtualFile resolveFile(String path, String diffText) {
        ProjectPaths.Resolved r = ProjectPaths.resolve(projectRoots(), path);
        if (r.file() == null && path != null && !path.isEmpty() && !path.contains("/") && !path.contains("\\")) {
            java.nio.file.Path found = findByName(path, diffText);
            if (found != null) {
                r = new ProjectPaths.Resolved(found, null);
            }
        }
        if (r.file() == null) {
            info("info", r.info());
            return null;
        }
        VirtualFile vf = com.intellij.openapi.vfs.LocalFileSystem.getInstance().refreshAndFindFileByNioFile(r.file());
        if (vf == null || vf.isDirectory()) {
            info("info", path + " does not exist (any more) in the open folders.");
            return null;
        }
        return vf;
    }

    /** Opens the file with the cursor on the line and the line in the middle of the editor; the breadcrumbs follow the caret. */
    private void openAt(String path, int line, int col) {
        VirtualFile vf = resolveFile(path);
        if (vf != null) {
            openEditorAt(vf, line, col);
        }
    }

    /**
     * {@code openAt} with the reader's {@code kbProject} (ADR-2351: a path from a knowledge base is never resolved against "any open
     * folder" when the reference names a KB): a {@code repo:<Repo>/} path only in that repository's folder; a relative path first in the
     * folder of the project the knowledge base belongs to (its registered folder, or for {@code corvin} the folders the repo map gives
     * it), then - said - in the open folders.
     */
    private void openAt(String path, int line, int col, String kbProject) {
        KbNav nav = KbNav.get(project);
        if (path.startsWith("repo:")) {
            KbRefs.Ref r = KbRefs.parseRef(path);
            if (r == null || !r.kind.equals("repoPath")) {
                info("info", path + " is not a path this window can open.");
                return;
            }
            nav.ready();
            nav.openRef(path, null, kbProject, "openAt");
            return;
        }
        if (kbProject == null || path.isEmpty() || path.startsWith("/") || path.matches("^[A-Za-z]:[\\\\/].*")) {
            openAt(path, line, col);
            return;
        }
        nav.ready();
        List<java.nio.file.Path> bases = kbProjectBases(nav, kbProject);
        if (bases != null && !path.replace('\\', '/').contains("../")) {
            // ADR-2353 rule 2: a file of the project's folder opens only when a folder open in this window holds it too
            ProjectPaths.Resolved r = bases.isEmpty()
                    ? new ProjectPaths.Resolved(null, "the folder of \"" + kbProject + "\" is not in a folder open in this window")
                    : ProjectPaths.resolveConfined(bases, projectRoots(), path, false);
            if (KbNav.E2E) {
                KbNav.LOG.info("CorvinOS nav e2e: openAt kbProject=" + kbProject + " bases=" + bases + " open=" + projectRoots() + " -> "
                        + (r.file() != null ? r.file() : r.info()));
            }
            if (r.file() != null) {
                VirtualFile vf = com.intellij.openapi.vfs.LocalFileSystem.getInstance().refreshAndFindFileByNioFile(r.file());
                if (vf != null && !vf.isDirectory()) {
                    openEditorAt(vf, line, col);
                    return;
                }
            }
        }
        info("info", bases == null ? "The project \"" + kbProject + "\" is not registered here; " + path + " was resolved in the open folders."
                : bases.isEmpty() ? "The folder of \"" + kbProject + "\" is not open in this window; " + path + " was resolved in the open folders."
                : path + " is not in the folder of \"" + kbProject + "\" here; it was resolved in the open folders.");
        openAt(path, line, col);
    }

    /** The folders a path of {@code pid}'s knowledge base is relative to; null when the console does not list the project. */
    private List<java.nio.file.Path> kbProjectBases(KbNav nav, String pid) {
        List<java.nio.file.Path> out = new ArrayList<>();
        if ("corvin".equals(pid)) {
            for (java.nio.file.Path r : projectRoots()) {
                KbNav.RepoEntry e = nav.repoEntryOf(KbNav.real(r));
                if ((e != null && "corvin".equals(e.kb())) || DocsMove.isCorvinSource(r)) {
                    out.add(r);
                }
            }
            return out;
        }
        JsonObject p = nav.projectById(pid);
        if (p == null) {
            return null;
        }
        String home = KbNav.str(p, "path");
        // only a project folder that is, or lies in, a folder open in this window (an open subfolder does not open the rest of it)
        if (!home.isEmpty() && java.nio.file.Path.of(home).isAbsolute() && ProjectPaths.insideOpen(java.nio.file.Path.of(home), projectRoots())) {
            out.add(java.nio.file.Path.of(home));
        }
        return out;
    }

    private void openEditorAt(VirtualFile vf, int line, int col) {
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            try {
                new com.intellij.openapi.fileEditor.OpenFileDescriptor(project, vf, Math.max(line - 1, 0), Math.max(col - 1, 0)).navigate(true);
                Editor ed = FileEditorManager.getInstance(project).getSelectedTextEditor();
                if (ed != null && !vf.equals(FileDocumentManager.getInstance().getFile(ed.getDocument()))) {
                    ed = null;
                }
                if (ed == null) {
                    // the selected tab may be a diff or another view of the file: take the file's own text editor
                    for (com.intellij.openapi.fileEditor.FileEditor fe : FileEditorManager.getInstance(project).getAllEditors(vf)) {
                        if (fe instanceof com.intellij.openapi.fileEditor.TextEditor te) {
                            ed = te.getEditor();
                            break;
                        }
                    }
                }
                if (ed == null) {
                    return;             // not a text file: the descriptor above opened it in its own viewer
                }
                Document doc = ed.getDocument();
                int l = Math.min(Math.max(line - 1, 0), Math.max(doc.getLineCount() - 1, 0));
                int len = doc.getLineEndOffset(l) - doc.getLineStartOffset(l);
                int c = Math.min(Math.max(col - 1, 0), len);
                ed.getCaretModel().moveToLogicalPosition(new com.intellij.openapi.editor.LogicalPosition(l, c));
                ed.getScrollingModel().scrollToCaret(com.intellij.openapi.editor.ScrollType.CENTER);
            } catch (RuntimeException e) {
                warn("CorvinOS open file failed", e);
                info("info", vf.getName() + " could not be opened.");
            }
        }, ModalityState.any());
    }

    /** The change as the IDE's side-by-side diff: before (rebuilt from the console's hunks) on the left, the file as it is now on the right. */
    private void openDiff(String path, String diffText, boolean truncated, int line) {
        VirtualFile vf = resolveFile(path, truncated ? null : diffText);
        if (vf == null) {
            return;
        }
        List<DiffModel.Hunk> hunks = truncated ? List.of() : DiffModel.parseUnified(diffText);
        long first = DiffModel.firstChangedLine(hunks);
        DiffModel.Result rebuilt = new DiffModel.Result(false, null, truncated ? "the console shortened this change" : "no change to show");
        if (!hunks.isEmpty()) {
            try {
                String now = new String(java.nio.file.Files.readAllBytes(VfsUtilCore.virtualToIoFile(vf).toPath()), StandardCharsets.UTF_8);
                rebuilt = DiffModel.reverseApply(now, hunks);
            } catch (IOException | RuntimeException e) {
                rebuilt = new DiffModel.Result(false, null, "the file could not be read");
            }
        }
        if (!rebuilt.ok()) {
            info("info", "The side-by-side view is not available (" + rebuilt.reason() + "); the file is opened at the change.");
            openEditorAt(vf, line > 1 ? line : (int) Math.min(first, Integer.MAX_VALUE), 1);
            return;
        }
        String before = rebuilt.before();
        int at = (int) Math.min(first, Integer.MAX_VALUE);
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            try {
                com.intellij.diff.DiffContentFactory f = com.intellij.diff.DiffContentFactory.getInstance();
                com.intellij.diff.requests.SimpleDiffRequest req = new com.intellij.diff.requests.SimpleDiffRequest(
                        vf.getName() + " (before the change \u2194 now)",
                        f.create(project, before, vf.getFileType()), f.create(project, vf), "Before the change", "Now");
                req.putUserData(com.intellij.diff.util.DiffUserDataKeys.SCROLL_TO_LINE,
                        com.intellij.openapi.util.Pair.create(com.intellij.diff.util.Side.RIGHT, Math.max(at - 1, 0)));
                com.intellij.diff.DiffManager.getInstance().showDiff(project, req);
            } catch (RuntimeException e) {
                warn("CorvinOS diff failed", e);
                info("info", "The side-by-side view is not available (" + e.getClass().getSimpleName() + "); the file is opened at the change.");
                openEditorAt(vf, at, 1);
            }
        }, ModalityState.any());
    }

    /** Go to a name from the answer with the IDE's own symbol search, prefilled. */
    private void gotoSymbol(String name) {
        String q = ProjectPaths.symbolQuery(name);
        if (q == null) {
            return;
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            try {
                com.intellij.openapi.actionSystem.AnActionEvent e = com.intellij.openapi.actionSystem.AnActionEvent.createEvent(
                        com.intellij.openapi.actionSystem.impl.SimpleDataContext.getProjectContext(project), null, "CorvinOS",
                        com.intellij.openapi.actionSystem.ActionUiKind.NONE, null);
                com.intellij.ide.actions.searcheverywhere.SearchEverywhereManager.getInstance(project)
                        .show("SymbolSearchEverywhereContributor", q, e);
            } catch (RuntimeException | LinkageError e) {
                warn("CorvinOS symbol search failed", e);
                info("info", "The symbol search could not be opened. Search for " + q + " with Navigate | Symbol.");
            }
        }, ModalityState.any());
    }

    // ---- editor -------------------------------------------------------------

    private String relative(VirtualFile f) {
        VirtualFile base = projectDir();
        String rel = base != null ? VfsUtilCore.getRelativePath(f, base) : null;
        return rel != null ? rel : f.getName();
    }

    /** Last selected line; a selection ending at the start of a line does not include that line. */
    private static int lastLine(Document doc, SelectionModel sm) {
        int startLine = doc.getLineNumber(sm.getSelectionStart());
        int endLine = doc.getLineNumber(sm.getSelectionEnd());
        if (endLine > startLine && doc.getLineStartOffset(endLine) == sm.getSelectionEnd()) {
            return endLine - 1;
        }
        return endLine;
    }

    private String withEditorContext(String text) {
        AtomicReference<String> out = new AtomicReference<>(text);
        // ModalityState.any() runs without the IDE's write-intent lock: documents and files are read inside a read action
        ApplicationManager.getApplication().invokeAndWait(() -> ApplicationManager.getApplication().runReadAction((Runnable) () -> {
            if (project.isDisposed()) {
                return;
            }
            FileEditorManager fem = FileEditorManager.getInstance(project);
            Editor ed = fem.getSelectedTextEditor();
            List<String> open = new ArrayList<>();
            for (VirtualFile f : fem.getOpenFiles()) {
                open.add(relative(f));
            }
            String file = null;
            String lang = null;
            String selection = null;
            String range = null;
            if (ed != null) {
                Document doc = ed.getDocument();
                VirtualFile vf = FileDocumentManager.getInstance().getFile(doc);
                file = vf != null ? relative(vf) : "untitled";
                lang = vf != null ? vf.getFileType().getName().toLowerCase() : "";
                SelectionModel sm = ed.getSelectionModel();
                if (sm.hasSelection()) {
                    selection = sm.getSelectedText();
                    range = "lines " + (doc.getLineNumber(sm.getSelectionStart()) + 1) + "-" + (lastLine(doc, sm) + 1);
                }
            }
            out.set(CorvinClient.withContext(text, file, lang, selection, range, new ArrayList<>(new LinkedHashSet<>(open))));
        }), ModalityState.any());
        return out.get();
    }

    private void postContext() {
        ApplicationManager.getApplication().invokeLater(() -> ApplicationManager.getApplication().runReadAction((Runnable) () -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            Editor ed = FileEditorManager.getInstance(project).getSelectedTextEditor();
            JsonObject o = msg("context");
            if (ed != null) {
                o.addProperty("line", ed.getCaretModel().getLogicalPosition().line + 1);
                VirtualFile vf = FileDocumentManager.getInstance().getFile(ed.getDocument());
                if (vf != null) {
                    o.addProperty("file", relative(vf));
                }
                SelectionModel sm = ed.getSelectionModel();
                if (sm.hasSelection()) {
                    Document doc = ed.getDocument();
                    o.addProperty("selectionLines", lastLine(doc, sm) - doc.getLineNumber(sm.getSelectionStart()) + 1);
                }
            }
            post(o);
        }));
    }

    private volatile ScheduledFuture<?> contextTimer;

    private void scheduleContext() {
        ScheduledFuture<?> t = contextTimer;
        if (t != null) {
            t.cancel(false);
        }
        contextTimer = AppExecutorUtil.getAppScheduledExecutorService().schedule(this::postContext, 150, TimeUnit.MILLISECONDS);
    }

    private void listenToEditors() {
        project.getMessageBus().connect(this).subscribe(FileEditorManagerListener.FILE_EDITOR_MANAGER, new FileEditorManagerListener() {
            @Override
            public void selectionChanged(@NotNull FileEditorManagerEvent event) {
                scheduleContext();
            }
        });
        EditorFactory.getInstance().getEventMulticaster().addSelectionListener(new SelectionListener() {
            @Override
            public void selectionChanged(@NotNull SelectionEvent e) {
                if (e.getEditor().getProject() == project) {
                    scheduleContext();
                }
            }
        }, this);
    }

    private void insert(String text) {
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed()) {
                return;
            }
            Editor ed = FileEditorManager.getInstance(project).getSelectedTextEditor();
            if (ed == null || !ed.getDocument().isWritable()) {
                Messages.showInfoMessage(project, "Open a writable editor to insert the code.", "CorvinOS Chat");
                return;
            }
            WriteCommandAction.runWriteCommandAction(project, "Insert from CorvinOS", null, () -> {
                SelectionModel sm = ed.getSelectionModel();
                int start = sm.hasSelection() ? sm.getSelectionStart() : ed.getCaretModel().getOffset();
                int end = sm.hasSelection() ? sm.getSelectionEnd() : start;
                ed.getDocument().replaceString(start, end, text);
                ed.getCaretModel().moveToOffset(start + text.length());
                sm.removeSelection();
            });
        });
    }

    // ---- voice --------------------------------------------------------------

    /** Starts or ends the voice call of the open chat. */
    private void toggleCall() {
        VoiceCall running = call;
        if (running != null) {
            running.stop();
            return;
        }
        CorvinClient cl = client;
        String chat = sid;
        if (cl == null || chat == null || recorder.active()) {
            info("error", recorder.active() ? "Stop the recording first." : "Not connected to CorvinOS.");
            postCallState("off", "");
            return;
        }
        VoiceCall[] self = new VoiceCall[1];
        self[0] = new VoiceCall(cl, chat, new VoiceCall.Listener() {
            @Override
            public void state(String phase, String heard) {
                if ("off".equals(phase) && call == self[0]) {
                    call = null;
                }
                postCallState(phase, heard);
            }

            @Override
            public void delegate(String text) {
                JsonObject m = msg("callDelegate");
                m.addProperty("text", text);
                post(m);
            }

            @Override
            public void error(String message) {
                info("error", message);
            }
        });
        call = self[0];
        pool("Starting the voice call", self[0]::start);
    }

    private void postCallState(String phase, String heard) {
        JsonObject m = msg("callState");
        m.addProperty("phase", phase);
        m.addProperty("heard", heard);
        post(m);
    }

    private void endCall() {
        VoiceCall running = call;
        if (running != null) {
            running.stop();
        }
    }

    private void startRecording() {
        if (call != null || recorder.active() || transcribing || stoppingRecording) {
            return;
        }
        ChatConnection c = conn;
        if (c == null || !c.connected()) {
            info("error", "Not connected to CorvinOS.");
            return;
        }
        try {
            recorder.start(CorvinSettings.get().data().voiceMaxSeconds, () -> stopRecordingAsync());
        } catch (IOException e) {
            info("error", e.getMessage());
        }
        postState();
    }

    /** Hands stopRecording() to the shared pool, marking it in flight FIRST (on the caller's own thread) so a
     *  "recordStart" dispatched right after - on the single-thread serial queue, which this submission does not
     *  block - cannot observe recorder.active() still true from the not-yet-run pooled stop and silently no-op. */
    private void stopRecordingAsync() {
        stoppingRecording = true;
        pool("Stopping the recording", this::stopRecording);
    }

    private void stopRecording() {
        try {
            byte[] wav;
            try {
                wav = recorder.stop();
            } catch (IOException e) {
                info("error", e.getMessage());
                postState();
                return;
            }
            if (wav == null) {
                return; // the other stop (time limit or button) already took this recording
            }
            transcribing = true;
            postState();
            try {
                CorvinClient cl = client;
                if (cl == null) {
                    throw new CorvinClient.CorvinException("Not connected to CorvinOS. The recording was discarded.");
                }
                String text = cl.transcribe(wav, "audio/wav", CorvinSettings.get().speechInputLanguage());
                JsonObject o = msg("transcript");
                o.addProperty("text", text);
                o.addProperty("autoSend", CorvinSettings.get().data().voiceAutoSend);
                post(o);
            } catch (CorvinClient.CorvinException e) {
                info("error", e.getMessage());
            } finally {
                transcribing = false;
                postState();
            }
        } finally {
            stoppingRecording = false;
        }
    }

    public void toggleRecording() {
        whenReady(() -> {
            if (recorder.active()) {
                stopRecordingAsync();
            } else {
                startRecording();
            }
        });
    }

    public void prefill(String text) {
        ChatConnection c = conn;
        if (c == null) {
            pendingPrefill = text;
            return;
        }
        JsonObject p = msg("prefill");
        p.addProperty("text", text);
        post(p);
    }

    /** Actions from menus that arrive before the page and the chat are ready run after init. */
    private final java.util.List<Runnable> pendingActions = new java.util.concurrent.CopyOnWriteArrayList<>();

    private void whenReady(Runnable action) {
        runSerial(() -> {
            ChatConnection c = conn;
            if (onOwnPage() && c != null) {
                action.run();
            } else {
                pendingActions.add(action);
            }
        });
    }

    public void newChat() {
        whenReady(() -> handle("{\"type\":\"newChat\"}"));
    }

    // ---- readiness and project ---------------------------------------------

    private static JsonObject item(String id, String label, String state, String detail, String actionId, String actionLabel) {
        JsonObject o = new JsonObject();
        o.addProperty("id", id);
        o.addProperty("label", label);
        o.addProperty("state", state);
        o.addProperty("detail", detail);
        if (actionId != null) {
            JsonObject a = new JsonObject();
            a.addProperty("id", actionId);
            a.addProperty("label", actionLabel);
            o.add("action", a);
        }
        return o;
    }

    /** The environment for a child process: the person's shell environment over the IDE's own (nvm, volta, ~/.local/bin on PATH). */
    private static java.util.Map<String, String> shellEnvironment() {
        return ClaudeCheck.childEnvironment(System.getenv(), EnvironmentUtil.getEnvironmentMap());
    }

    /** Claude Code's state, run with the shell environment (a `#!/usr/bin/env node` CLI under nvm needs its PATH) on the IDE's pool. */
    private static ClaudeCheck.Status claudeStatus() {
        return ClaudeCheck.status(shellEnvironment(), AppExecutorUtil.getAppExecutorService());
    }

    /** Resolves a tool against the IDE's shell environment, where nvm, volta and npm-global installs are on PATH. */
    private static String findTool(String name) {
        return CorvinSetup.findExecutable(name, EnvironmentUtil.getValue("PATH"));
    }

    /**
     * The folder of the open project. The project's own base path comes first: guessProjectDir() answers with a MODULE's content root
     * when the project has one module, and a module attached from elsewhere (another project added to this window) can lie in a
     * folder that is not this project at all (measured 2026-12-13: a module under /tmp made setup refuse "a system folder").
     */
    private VirtualFile projectDir() {
        return ApplicationManager.getApplication().runReadAction((com.intellij.openapi.util.Computable<VirtualFile>) this::projectDirInRead);
    }

    private VirtualFile projectDirInRead() {
        if (project.isDisposed()) {
            return null;
        }
        String base = project.getBasePath();
        if (base != null) {
            VirtualFile f = com.intellij.openapi.vfs.LocalFileSystem.getInstance().findFileByPath(base);
            if (f != null && f.isDirectory()) {
                return f;
            }
        }
        return ProjectUtil.guessProjectDir(project);
    }

    private String workspacePath() {
        VirtualFile base = projectDir();
        return base != null && base.isInLocalFileSystem() ? base.getPath() : null;
    }

    private final java.util.concurrent.atomic.AtomicInteger readinessGen = new java.util.concurrent.atomic.AtomicInteger();

    /**
     * What must be true for the chat to work well, with one action per open item. The checks (Claude Code can take seconds, or
     * hang) run on a pooled thread, never on the 'serial' queue that carries the person's messages; only the newest result is shown.
     */
    private void refreshReadiness() {
        CorvinClient cl = client;
        if (cl == null || disposed || "offline".equals(connState)) {
            return;
        }
        int gen = readinessGen.incrementAndGet();
        String folder = workspacePath();
        AppExecutorUtil.getAppExecutorService().execute(() -> {
            try {
                computeReadiness(cl, folder, gen);
            } catch (RuntimeException e) {
                if (!gone(e)) {
                    LOG.warn("CorvinOS setup check failed", e);
                }
            }
        });
    }

    private void computeReadiness(CorvinClient cl, String folder, int gen) {
        JsonArray items = new JsonArray();
        String folderName = folder == null ? "" : java.util.Objects.toString(java.nio.file.Path.of(folder).getFileName(), folder);
        ClaudeCheck.Status st = claudeStatus();
        if (st.unknown()) {
            items.add(item("claude", "Claude Code", "warn", "did not answer in time, so its state is unknown. Check it in a terminal (claude auth status).", null, null));
        } else if (!st.installed()) {
            items.add(item("claude", "Claude Code", "todo", st.broken() ? "does not start. Reinstall it." : "is not installed. The chat runs on it. One click runs Anthropic\u2019s installer (" + ClaudeCheck.installCommand().display() + ").",
                    "claude_install", "Install Claude Code"));
        } else if (!st.loggedIn()) {
            items.add(item("claude", "Claude Code", "todo", "is installed but not signed in.", "claude_login", "Sign in"));
        } else {
            items.add(item("claude", "Claude Code", "ok", "is ready.", null, null));
        }
        if (st.version() != null && !st.version().isEmpty()) {
            items.get(items.size() - 1).getAsJsonObject().addProperty("version", st.version());   // the connection row names it
        }
        try {
            JsonObject v = cl.api("GET", "/v1/console/voice/status", null).getAsJsonObject();
            boolean tts = anyReady(v, "tts");
            boolean stt = anyReady(v, "stt");
            items.add(tts && stt
                    ? item("voice", "Voice summary", "ok", "and speech input are ready.", null, null)
                    : item("voice", "Voice summary", tts ? "warn" : "todo",
                    tts ? "is ready; speech input is not (set it up in the console under Voice)."
                            : "has no speech engine ready (set one up in the console under Voice).", null, null));
        } catch (CorvinClient.CorvinException | RuntimeException ignored) {
            // the console is up; voice status is optional
        }
        JsonObject proj = null;
        boolean projectKnown = true;
        boolean docsOccupied = false;
        JsonObject builtinPending = null;
        if (folder == null) {
            items.add(item("project", "Project", "warn", "No folder is open.", "project", "New project..."));
        } else {
            boolean source = DocsMove.isCorvinSource(java.nio.file.Path.of(folder));
            try {
                // Corvin's own source folder is no project: its knowledge and tasks live in the built-in Corvin project, which this chat gets instead.
                if (source) {
                    JsonObject b = builtinProject(cl);
                    if (b != null && b.has("state") && "pending".equals(b.get("state").getAsString())) {
                        builtinPending = b;
                    } else {
                        proj = b;
                    }
                } else {
                    proj = cl.projectAt(folder);
                }
            } catch (CorvinClient.CorvinException e) {
                // A console that cannot answer is not "this folder is not a project": no setup is offered on a guess.
                projectKnown = false;
                items.add(item("project", "Project", "warn", "The project status could not be read: " + e.getMessage(), null, null));
            }
            docsOccupied = projectKnown && !source && "occupied".equals(CorvinSetup.docsState(folder))
                    && !(proj != null && proj.has("kb") && proj.get("kb").isJsonPrimitive() && proj.get("kb").getAsBoolean());
            if (projectKnown && docsOccupied) {
                items.add(item("project", "Project", "warn", DOCS_OCCUPIED, "recheck", "Check again"));
            } else if (projectKnown) {
                if (proj == null && source) {
                    String why = builtinPending != null && builtinPending.has("reason") && builtinPending.get("reason").isJsonPrimitive()
                            ? builtinPending.get("reason").getAsString()
                            : "The console has no built-in Corvin project, so this chat cannot be connected to Corvin's knowledge and tasks.";
                    items.add(item("project", "Project", "warn", why, null, null));
                } else if (proj == null) {
                    items.add(item("project", "Project", "warn", "\"" + folderName + "\" is not a Corvin project yet: no knowledge base, tasks or rules.",
                            "project", "Set up project"));
                } else {
                    String title = proj.has("title") && proj.get("title").isJsonPrimitive() ? proj.get("title").getAsString() : proj.get("id").getAsString();
                    boolean kb = proj.has("kb") && proj.get("kb").isJsonPrimitive() && proj.get("kb").getAsBoolean();
                    boolean write = proj.has("assistant_access") && "write".equals(proj.get("assistant_access").getAsString());
                    boolean builtin = proj.has("builtin") && proj.get("builtin").isJsonPrimitive() && proj.get("builtin").getAsBoolean();
                    if (builtin) {
                        items.add(item("project", "Project", "ok", "\"" + title + "\" is attached to this chat: Corvin's own knowledge base and tasks.", null, null));
                    } else if (!kb) {
                        items.add(item("project", "Project", "warn", "\"" + title + "\" has no knowledge base yet.", "project", "Complete setup"));
                    } else if (!write) {
                        items.add(item("project", "Project", "warn", "\"" + title + "\" is set up, but Corvin may only read it. Allowing edits lets the assistant create and change files in this folder; the console\u2019s data rules still apply.", "allow_write", "Allow Corvin to edit files"));
                    } else {
                        items.add(item("project", "Project", "ok", "\"" + title + "\" is set up with a knowledge base and tasks.", null, null));
                    }
                }
            }
        }
        if (gen != readinessGen.get() || disposed || cl != client) {
            return; // a newer check is on its way, or the console was replaced meanwhile
        }
        if (projectKnown) {
            projectInfo = proj;
        }
        JsonObject m = msg("readiness");
        m.add("items", items);
        JsonObject ws = new JsonObject();
        ws.addProperty("name", folderName);
        if (folder != null) {
            ws.addProperty("path", folder);
        } else {
            ws.add("path", JsonNull.INSTANCE);
        }
        ws.addProperty("projectId", proj != null && proj.has("id") && proj.get("id").isJsonPrimitive() ? proj.get("id").getAsString() : null);
        ws.addProperty("docsOccupied", docsOccupied);
        boolean corvinSource = folder != null && DocsMove.isCorvinSource(java.nio.file.Path.of(folder));
        ws.addProperty("canConvert", folder != null && projectKnown && proj == null && !docsOccupied && !corvinSource);
        ws.addProperty("corvinSource", corvinSource);
        m.add("workspace", ws);
        post(m);
        ensureAttached();
    }

    private volatile JsonObject projectInfo;

    private static boolean anyReady(JsonObject v, String group) {
        if (!v.has(group) || !v.get(group).isJsonObject()) {
            return false;
        }
        for (var e : v.getAsJsonObject(group).entrySet()) {
            if (e.getValue().isJsonObject() && e.getValue().getAsJsonObject().has("ready")
                    && e.getValue().getAsJsonObject().get("ready").isJsonPrimitive()
                    && e.getValue().getAsJsonObject().get("ready").getAsBoolean()) {
                return true;
            }
        }
        return false;
    }

    /** Connects the open chat to the folder's Corvin project, so the assistant sees its rules and files. */
    private static String projectChoice(String forSid) {
        return forSid == null ? null : PropertiesComponent.getInstance().getValue("corvinos.project." + forSid);
    }

    /** The cost and efficiency figures of the chat on screen for its chip. A failed read clears the chip (data: null): a figure is never invented. */
    private void postEfficiency() {
        CorvinClient cl = client;
        String s = sid;
        if (cl == null || s == null) return;
        JsonElement data = JsonNull.INSTANCE;
        try {
            data = cl.chatEfficiency(s);
        } catch (CorvinClient.CorvinException ignored) {
            // a console without the route, or offline: no chip
        }
        if (!s.equals(sid)) return;   // another chat came on screen meanwhile
        JsonObject o = msg("efficiency");
        o.addProperty("sid", s);
        o.add("data", data);
        post(o);
    }

    /** What the Settings area shows: which project this chat works in (the location is the IDE's business here). */
    private void postSettings() {
        CorvinClient cl = client;
        String s = sid;
        JsonObject project = null;
        if (cl != null && s != null) {
            try {
                JsonObject a = cl.chatAttachment(s);
                if (a.has("project_id") && a.get("project_id").isJsonPrimitive() && a.get("project_id").getAsJsonPrimitive().isString()) {
                    String id = a.get("project_id").getAsString();
                    project = new JsonObject();
                    project.addProperty("id", id);
                    project.addProperty("title", a.has("title") && a.get("title").isJsonPrimitive() && !a.get("title").getAsString().isEmpty()
                            ? a.get("title").getAsString() : id);
                }
            } catch (CorvinClient.CorvinException ignored) {
                // shown as "none"
            }
        }
        JsonObject o = msg("settings");
        o.addProperty("location", "left");
        o.addProperty("canPlace", false);
        if (project != null) {
            o.add("project", project);
        } else {
            o.add("project", JsonNull.INSTANCE);
        }
        o.addProperty("folderIsProject", projectInfo != null);
        o.addProperty("hasFolder", workspacePath() != null);
        post(o);
    }

    // ---- workbench (plugin ADR-0006): project context, full screen, knowledge files, folders ----------------------------------

    /** What this host can do; the view hides the rest. */
    private void postCaps() {
        JsonObject caps = new JsonObject();
        caps.addProperty("fullscreen", true);
        caps.addProperty("openKbFile", true);
        caps.addProperty("pickFolder", true);
        // IDE navigation (ADR-2351/2352): the Knowledge reader asks this host's resolver, and evidence chips open through the anchor index
        caps.addProperty("resolveRef", true);
        caps.addProperty("navChips", true);
        JsonObject o = msg("caps");
        o.add("caps", caps);
        post(o);
        ApplicationManager.getApplication().invokeLater(this::postFullscreen, ModalityState.any());
    }

    private static String idOf(JsonObject o) {
        return o != null && o.has("id") && o.get("id").isJsonPrimitive() && o.get("id").getAsJsonPrimitive().isString() ? o.get("id").getAsString() : null;
    }

    /** The project of this chat, the project of the open folder and the path separator, for the Tasks, Knowledge and Projects views. */
    private void postWorkbenchContext() {
        CorvinClient cl = client;
        String s = sid;
        JsonElement attached = JsonNull.INSTANCE;
        if (cl != null && s != null) {
            try {
                JsonObject a = cl.chatAttachment(s);
                if (a.has("project_id") && a.get("project_id").isJsonPrimitive() && a.get("project_id").getAsJsonPrimitive().isString()) {
                    String id = a.get("project_id").getAsString();
                    JsonObject p = new JsonObject();
                    p.addProperty("id", id);
                    p.addProperty("title", a.has("title") && a.get("title").isJsonPrimitive() && !a.get("title").getAsString().isEmpty()
                            ? a.get("title").getAsString() : id);
                    attached = p;
                }
                KbNav.get(project).setChatProject(attached.isJsonObject() ? attached.getAsJsonObject().get("id").getAsString() : null);
            } catch (CorvinClient.CorvinException ignored) {
                // shown as none
            }
        }
        JsonObject o = msg("wbContext");
        o.add("attached", attached);
        String folderId = idOf(projectInfo);
        if (folderId != null) {
            JsonObject f = new JsonObject();
            f.addProperty("id", folderId);
            o.add("folder", f);
        } else {
            o.add("folder", JsonNull.INSTANCE);
        }
        o.addProperty("sep", java.io.File.separator);
        post(o);
    }

    private void attachProjectId(String pid) {
        CorvinClient cl = client;
        if (cl == null || !pid.matches("[a-z0-9][a-z0-9-]{0,27}")) {
            return;
        }
        try {
            boolean known = false;
            for (JsonObject p : cl.listProjects()) {
                known |= pid.equals(idOf(p));
            }
            if (!known) {
                return;
            }
        } catch (CorvinClient.CorvinException e) {
            info("error", "The projects could not be listed: " + e.getMessage());
            return;
        }
        chooseProject(pid);
        postWorkbenchContext();
    }

    /** The full screen state last posted to the view (EDT only); the IDE's tool window listener posts again only when it differs. */
    private boolean lastFullscreen;

    /** Whether the chat tool window fills the IDE window now; read from the IDE, never kept here. EDT only. */
    private boolean maximizedNow() {
        if (project.isDisposed()) {
            return false;
        }
        ToolWindowManager m = ToolWindowManager.getInstance(project);
        ToolWindow tw = m.getToolWindow(ChatActions.TOOL_WINDOW_ID);
        return tw != null && tw.isVisible() && m.isMaximized(tw);
    }

    private void postFullscreen() {
        if (disposed) {
            return;
        }
        JsonObject f = msg("fullscreen");
        lastFullscreen = maximizedNow();
        f.addProperty("on", lastFullscreen);
        post(f);
    }

    /** Full screen: the chat tool window fills the IDE window (the IDE's own "Maximize Tool Window"); pressed again, it is restored. */
    private void toggleFullscreen() {
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            try {
                ToolWindow tw = ToolWindowManager.getInstance(project).getToolWindow(ChatActions.TOOL_WINDOW_ID);
                com.intellij.openapi.actionSystem.AnAction action = com.intellij.openapi.actionSystem.ActionManager.getInstance().getAction("MaximizeToolWindow");
                if (tw == null || action == null) {
                    info("info", "Full screen is not available in this IDE.");
                    return;
                }
                tw.activate(() -> {
                    com.intellij.openapi.actionSystem.DataContext dc = com.intellij.openapi.actionSystem.impl.SimpleDataContext.builder()
                            .add(com.intellij.openapi.actionSystem.CommonDataKeys.PROJECT, project)
                            .add(com.intellij.openapi.actionSystem.PlatformDataKeys.TOOL_WINDOW, tw)
                            .build();
                    com.intellij.openapi.actionSystem.AnActionEvent e = com.intellij.openapi.actionSystem.AnActionEvent.createEvent(
                            dc, null, "CorvinOS", com.intellij.openapi.actionSystem.ActionUiKind.NONE, null);
                    com.intellij.openapi.actionSystem.ex.ActionUtil.performAction(action, e);
                    // the state is read back from the IDE (the person can also restore the window with the IDE's own action)
                    ApplicationManager.getApplication().invokeLater(this::postFullscreen, ModalityState.any());
                });
            } catch (RuntimeException e) {
                warn("CorvinOS full screen failed", e);
                info("info", "Full screen did not work here (" + e.getClass().getSimpleName() + ").");
            }
        }, ModalityState.any());
    }

    private static final java.util.Map<String, String[]> KB_DIRS = java.util.Map.of(
            "decision", new String[]{"decisions"}, "concept", new String[]{"concepts"}, "idea", new String[]{"ideas"},
            "plan", new String[]{"implementation-plans", "implementation"}, "review", new String[]{"adversarial-reviews", "reviews"},
            "note", new String[]{"notes"}, "initiative", new String[]{"kb/initiatives"}, "epic", new String[]{"kb/epics"}, "task", new String[]{"kb/tasks"});

    private static boolean insidePath(java.nio.file.Path base, java.nio.file.Path p) {
        java.nio.file.Path r = base.relativize(p);
        return !r.toString().isEmpty() && !r.startsWith("..") && !r.isAbsolute();
    }

    /**
     * Opens a knowledge entity's own Markdown file. The folder is the console's knowledge base of that project (its repo_path), the file name
     * comes from the graph; the result must lie inside that knowledge base AND inside the registered project folder.
     */
    private void openKbFile(String pid, String uid) {
        CorvinClient cl = client;
        if (cl == null || !pid.matches("[a-z0-9][a-z0-9-]{0,27}") || !uid.matches("[0-9A-Z]{26}")) {
            return;
        }
        try {
            String home = null;
            for (JsonObject p : cl.listProjects()) {
                if (pid.equals(idOf(p)) && p.has("path") && p.get("path").isJsonPrimitive()) {
                    home = p.get("path").getAsString();
                }
            }
            if (home == null) {
                throw new CorvinClient.CorvinException("the project is not registered");
            }
            JsonObject g = cl.api("GET", "/v1/console/plugins/corvin-knowledge/graph?project=" + pid, null).getAsJsonObject();
            JsonObject ent = null;
            if (g.has("entities") && g.get("entities").isJsonArray()) {
                for (JsonElement e : g.getAsJsonArray("entities")) {
                    if (e.isJsonObject() && uid.equals(idOf(e.getAsJsonObject()))) {
                        ent = e.getAsJsonObject();
                    }
                }
            }
            String file = ent == null ? "" : str(ent, "file", 200);
            if (ent == null || !file.matches("[\\w.-]{1,200}\\.md")) {
                throw new CorvinClient.CorvinException("the entry has no file");
            }
            String repo = str(g, "repo_path", 1000);
            java.nio.file.Path repoPath = java.nio.file.Path.of(repo);
            if (repo.isEmpty() || !repoPath.isAbsolute()) {
                throw new CorvinClient.CorvinException("the knowledge base has no folder");
            }
            java.nio.file.Path root = repoPath.toRealPath();
            java.nio.file.Path homeReal = java.nio.file.Path.of(home).toRealPath();
            String[] dirs = KB_DIRS.getOrDefault(str(ent, "type", 20), new String[0]);
            for (String d : dirs) {
                java.nio.file.Path cand = repoPath.resolve(d).resolve(file);
                if (!java.nio.file.Files.isRegularFile(cand)) {
                    continue;
                }
                java.nio.file.Path real = cand.toRealPath();
                if (!insidePath(root, real) || !(insidePath(homeReal, real) || real.equals(homeReal))) {
                    continue;
                }
                VirtualFile vf = com.intellij.openapi.vfs.LocalFileSystem.getInstance().refreshAndFindFileByNioFile(real);
                if (vf != null && !vf.isDirectory()) {
                    openEditorAt(vf, 1, 1);
                    return;
                }
            }
            throw new CorvinClient.CorvinException(file + " was not found in the knowledge base");
        } catch (CorvinClient.CorvinException | IOException | RuntimeException e) {
            info("info", "The file could not be opened: " + e.getMessage());
        }
    }

    /** A folder named in an ADR's paths: it is shown in the Project view, since there is no line to jump to. */
    private void revealPath(String path) {
        ProjectPaths.Resolved r = ProjectPaths.resolveEntry(projectRoots(), path);
        if (r.file() == null) {
            info("info", r.info());
            return;
        }
        VirtualFile vf = com.intellij.openapi.vfs.LocalFileSystem.getInstance().refreshAndFindFileByNioFile(r.file());
        if (vf == null) {
            info("info", path + " does not exist (any more) in the open folders.");
            return;
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            if (!vf.isDirectory()) {
                openEditorAt(vf, 1, 1);
                return;
            }
            com.intellij.ide.projectView.ProjectView.getInstance(project).select(null, vf, true);
            ToolWindow pv = ToolWindowManager.getInstance(project).getToolWindow("Project");
            if (pv != null) {
                pv.activate(null);
            }
        }, ModalityState.any());
    }

    /** The parent folder of a new project, chosen with the IDE's folder chooser. */
    private void pickParentFolder() {
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            FileChooserDescriptor d = new FileChooserDescriptor(false, true, false, false, false, false)
                    .withTitle("Create the project in this folder");
            VirtualFile start = projectDir();
            VirtualFile[] picked = FileChooserFactory.getInstance().createFileChooser(d, project, null).choose(project, start);
            if (picked.length > 0 && picked[0].isInLocalFileSystem()) {
                JsonObject o = msg("pickedParentFolder");
                o.addProperty("path", picked[0].getPath());
                post(o);
            }
        }, ModalityState.any());
    }

    /** The new project opens in the IDE (a new window, so the open one is not closed). */
    private void openFolder(String path) {
        if (path.isEmpty() || !java.nio.file.Path.of(path).isAbsolute()) {
            return;
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            try {
                com.intellij.ide.impl.ProjectUtil.openOrImport(java.nio.file.Path.of(path), null, true);
            } catch (RuntimeException e) {
                warn("CorvinOS open project failed", e);
                info("info", "Created at " + path + ". Open it with File > Open.");
            }
        }, ModalityState.any());
    }

    private record Choice(String pid, String label) {
        @Override
        public String toString() {
            return label;
        }
    }

    /** Lets the person pick any project of the console (or none) for the open chat. */
    private void pickProject() {
        CorvinClient cl = client;
        if (cl == null || sid == null) {
            return;
        }
        List<JsonObject> list;
        try {
            list = cl.listProjects();
        } catch (CorvinClient.CorvinException e) {
            info("error", "The projects could not be listed: " + e.getMessage());
            return;
        }
        List<Choice> items = new ArrayList<>();
        items.add(new Choice(null, "No project"));
        for (JsonObject p : list) {
            String id = idOf(p);
            if (id == null) {
                continue;               // an entry without an id cannot be chosen
            }
            String title = p.has("title") && p.get("title").isJsonPrimitive() && !p.get("title").getAsString().isEmpty() ? p.get("title").getAsString() : id;
            items.add(new Choice(id, title.equals(id) ? id : title + "  (" + id + ")"));
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            JBPopupFactory.getInstance().createPopupChooserBuilder(items)
                    .setTitle("Which Corvin project should this chat work in?")
                    .setItemChosenCallback(c -> pool("Choosing the project", () -> chooseProject(c.pid())))
                    .createPopup().showCenteredInCurrentWindow(project);
        }, ModalityState.any());
    }

    /** The console's built-in Corvin project (listed with builtin: true), or null when the console has none. */
    private static JsonObject builtinProject(CorvinClient cl) throws CorvinClient.CorvinException {
        for (JsonObject p : cl.listProjects()) {
            boolean builtin = p.has("builtin") && p.get("builtin").isJsonPrimitive() && p.get("builtin").getAsJsonPrimitive().isBoolean() && p.get("builtin").getAsBoolean();
            if (builtin || "corvin".equals(idOf(p))) {
                return p;
            }
        }
        return null;
    }

    /** The built-in Corvin project (its knowledge and tasks) for this chat, instead of turning the source folder into a project. */
    private void attachBuiltin() {
        CorvinClient cl = client;
        if (cl == null || sid == null) {
            return;
        }
        List<JsonObject> list;
        try {
            list = cl.listProjects();
        } catch (CorvinClient.CorvinException e) {
            info("error", "The projects could not be listed: " + e.getMessage());
            return;
        }
        for (JsonObject p : list) {
            boolean builtin = p.has("builtin") && p.get("builtin").isJsonPrimitive() && p.get("builtin").getAsJsonPrimitive().isBoolean() && p.get("builtin").getAsBoolean();
            String id = idOf(p);
            if (id != null && (builtin || "corvin".equals(id))) {
                chooseProject(id);
                return;
            }
        }
        info("info", "The console has no built-in Corvin project.");
    }

    /** Moves the person's own docs/ out of the way (after they confirm), so Corvin can keep its knowledge base there. */
    private void moveDocs() {
        String folder = workspacePath();
        java.nio.file.Path[] movedTo = {null};
        boolean recheck = DocsMove.run(folder == null ? null : java.nio.file.Path.of(folder), (title, detail) -> {
            boolean[] ok = {false};
            ApplicationManager.getApplication().invokeAndWait(() -> ok[0] = Messages.showDialog(project, detail, title,
                    new String[]{"Move", "Cancel"}, 0, Messages.getWarningIcon()) == 0, ModalityState.any());
            return ok[0];
        }, new DocsMove.Notes() {
            @Override
            public void info(String message) {
                ChatPanel.this.info("info", message);
            }

            @Override
            public void error(String message) {
                ChatPanel.this.info("error", message);
            }

            @Override
            public void moved(java.nio.file.Path from, java.nio.file.Path to) {
                movedTo[0] = to;
            }
        });
        if (movedTo[0] != null) {
            // the IDE learns of the rename at once (Project view, VCS), not at its next file system scan: the folder's own listing (docs/
            // is gone, the new name is there) and the moved tree; never the whole project, and nothing at all when nothing moved
            com.intellij.openapi.vfs.LocalFileSystem lfs = com.intellij.openapi.vfs.LocalFileSystem.getInstance();
            VirtualFile parent = lfs.refreshAndFindFileByNioFile(movedTo[0].getParent());
            if (parent != null) {
                VfsUtil.markDirtyAndRefresh(true, false, true, parent);
            }
            VirtualFile to = lfs.refreshAndFindFileByNioFile(movedTo[0]);
            if (to != null) {
                VfsUtil.markDirtyAndRefresh(true, true, true, to);
            }
        }
        if (recheck) {
            refreshReadiness();
        }
    }

    private void chooseProject(String pid) {
        CorvinClient cl = client;
        String s = sid;
        if (cl == null || s == null) {
            return;
        }
        try {
            if (pid != null) {
                cl.attachProject(pid, s);
            } else {
                cl.detachProject(s);
            }
            PropertiesComponent.getInstance().setValue("corvinos.project." + s, pid == null ? "none" : pid);
            attachedKey = pid == null ? null : s + ":" + pid;
            info("info", pid != null ? "This chat now works in the project \"" + pid + "\"." : "This chat now runs without a project.");
        } catch (CorvinClient.CorvinException e) {
            // the project's own facts go along, so the view can say why it cannot be attached (being set up, or its own reason)
            JsonObject proj = null;
            if (pid != null) {
                try {
                    for (JsonObject p : cl.listProjects()) {
                        if (pid.equals(idOf(p))) {
                            proj = p;
                        }
                    }
                } catch (CorvinClient.CorvinException | RuntimeException ignored) {
                    // the console text alone
                }
            }
            postWithProject("error", "The project could not be changed: " + e.getMessage(), proj);
        }
        postSettings();
    }

    /** An error or info line with the project's facts (id, title, state, its own reason), as VS Code's projectFacts. */
    private void postWithProject(String type, String text, JsonObject p) {
        JsonObject o = msg(type);
        o.addProperty("message", text);
        if (p != null) {
            JsonObject f = new JsonObject();
            f.addProperty("id", capped(p, "id", 28));
            f.addProperty("title", capped(p, "title", 120));
            f.addProperty("state", capped(p, "state", 40));
            String reason = capped(p, "reason", 400);
            f.addProperty("reason", reason.isEmpty() ? capped(p, "state_reason", 400) : reason);
            JsonElement st = p.get("stale");
            f.addProperty("stale", st != null && st.isJsonPrimitive() && st.getAsJsonPrimitive().isBoolean() && st.getAsBoolean());
            o.add("project", f);
        }
        post(o);
    }

    private static String capped(JsonObject p, String key, int max) {
        JsonElement e = p.get(key);
        String v = e != null && e.isJsonPrimitive() && e.getAsJsonPrimitive().isString() ? e.getAsString() : "";
        return v.length() > max ? v.substring(0, max) : v;
    }

    private void ensureAttached() {
        JsonObject p = projectInfo;
        String s = sid;
        CorvinClient cl = client;
        if (p == null || s == null || cl == null) {
            return;
        }
        if (projectChoice(s) != null) {
            return;             // the person chose for this chat (a project or none): never override it
        }
        String pid = idOf(p);
        if (pid == null) {
            return;
        }
        String key = s + ":" + pid;
        if (key.equals(attachedKey)) {
            return;
        }
        try {
            cl.attachProject(pid, s);
            attachedKey = key;
        } catch (CorvinClient.CorvinException e) {
            postWithProject("info", "The chat could not be connected to the project: " + e.getMessage(), p);
            return;
        } catch (RuntimeException e) {
            warn("CorvinOS attach project failed", e);
            info("info", "The chat could not be connected to the project (" + e.getClass().getSimpleName() + ").");
            return;
        }
        // The views follow the chat's new project at once (a folder just made a CorvinOS project showed the old project's tasks until a
        // manual refresh): the page learns the attachment and the settings name it.
        if (s.equals(sid)) {
            postWorkbenchContext();
            postSettings();
        }
    }

    /** The console: its own tool window by default, the system browser when the person chose that (or the address is not on this machine). */
    private void openConsole() {
        CorvinSettings.Data d = CorvinSettings.get().data();
        String base = client != null ? client.baseUrl() : d.consoleUrl;
        if ("browser".equals(d.consoleOpenIn) || ConsoleTarget.consoleUrl(base) == null) {
            LOG.info("CorvinOS chat: opening the console in the system browser: " + ConsoleTarget.browserUrl(base));
            BrowserUtil.browse(ConsoleTarget.browserUrl(base));
            return;
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            ToolWindow tw = ToolWindowManager.getInstance(project).getToolWindow(ConsoleToolWindowFactory.ID);
            if (tw != null) {
                tw.activate(null);
            }
        }, ModalityState.any());
    }

    private void relayApi(JsonObject m) {
        String id = str(m, "id", 20);
        String method = str(m, "method", 8);
        String path = str(m, "path", 300);
        JsonElement body = m.has("body") && m.get("body").isJsonObject() ? m.get("body") : null;
        CorvinClient cl = client;
        pool("A console request", () -> {
            JsonObject r = msg("apiResult");
            r.addProperty("id", id);
            try {
                if (cl == null) {
                    throw new CorvinClient.CorvinException("Not connected to CorvinOS");
                }
                r.addProperty("ok", true);
                r.add("data", cl.api(method, path, body));
            } catch (CorvinClient.CorvinException e) {
                r.addProperty("ok", false);
                JsonObject err = new JsonObject();
                err.addProperty("message", e.getMessage());
                if (e.detail != null) {
                    err.add("detail", e.detail);
                }
                r.add("error", err);
            } catch (RuntimeException e) {
                warn("CorvinOS console request failed", e);
                r = msg("apiResult");
                r.addProperty("id", id);
                r.addProperty("ok", false);
                JsonObject err = new JsonObject();
                err.addProperty("message", "The answer could not be read (" + e.getClass().getSimpleName() + ")");
                r.add("error", err);
            }
            post(r);
        });
    }

    /** Re-checks every few seconds until Claude Code is installed and signed in (or 15 minutes pass). */
    private void watchClaude() {
        ScheduledFuture<?> old = claudeWatch;
        if (old != null) {
            old.cancel(false);
        }
        long until = System.currentTimeMillis() + 15 * 60_000L;
        claudeWatch = AppExecutorUtil.getAppScheduledExecutorService().scheduleWithFixedDelay(() -> {
            if (disposed || System.currentTimeMillis() > until) {
                ScheduledFuture<?> f = claudeWatch;
                if (f != null) {
                    f.cancel(false);
                }
                return;
            }
            ClaudeCheck.Status st = claudeStatus();
            if (st.installed() && st.loggedIn()) {
                ScheduledFuture<?> f = claudeWatch;
                if (f != null) {
                    f.cancel(false);
                }
                runSerial(this::refreshReadiness);
            }
        }, 5, 5, TimeUnit.SECONDS);
    }

    /** Where this host runs the installer: the setup card and the shared install texts name it. */
    static final String INSTALL_PLACE = "Run window";

    /**
     * Runs a command in the IDE's Run window, visible to the person. {@code onExit} gets the exit code, or null when the person stopped
     * it. {@code terminal}: the command line is a PtyCommandLine and is shown in a terminal emulator (TerminalExecutionConsole), so an
     * interactive program gets a TTY and its screen is drawn; otherwise the plain Run console.
     */
    private void runVisible(String title, GeneralCommandLine cmd, boolean terminal, java.util.function.Consumer<Integer> onExit) {
        runVisible(title, cmd, terminal, null, onExit);
    }

    /** {@code output}: also keeps what the process prints (the Run window shows it either way). */
    private void runVisible(String title, GeneralCommandLine cmd, boolean terminal, RunOutput output, java.util.function.Consumer<Integer> onExit) {
        OSProcessHandler handler;
        try {
            handler = terminal ? new KillableProcessHandler(cmd) : new OSProcessHandler(cmd);
        } catch (ExecutionException e) {
            info("error", title + " could not be started: " + e.getMessage());
            if (onExit != null) {
                onExit.accept(-1);
            }
            return;
        }
        if (output != null) {
            handler.addProcessListener(new ProcessListener() {
                @Override
                @SuppressWarnings("rawtypes")       // the platform's own signature takes a raw Key
                public void onTextAvailable(@NotNull ProcessEvent event, @NotNull com.intellij.openapi.util.Key outputType) {
                    output.add(event.getText());
                }
            });
        }
        if (onExit != null) {
            handler.addProcessListener(new ProcessListener() {
                @Override
                public void processTerminated(@NotNull ProcessEvent event) {
                    boolean stopped = Boolean.TRUE.equals(event.getProcessHandler().getUserData(ProcessHandler.TERMINATION_REQUESTED));
                    onExit.accept(stopped ? null : event.getExitCode());
                }
            });
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                handler.destroyProcess();
                return;
            }
            if (!terminal) {
                new RunContentExecutor(project, handler).withTitle(title).withActivateToolWindow(true).run();
                return;
            }
            ConsoleView console = Compat.terminal(project, handler);
            console.attachToProcess(handler);
            RunContentDescriptor descriptor = new RunContentDescriptor(console, handler, console.getComponent(), title);
            RunContentManager.getInstance(project).showRunContent(DefaultRunExecutor.getRunExecutorInstance(), descriptor);
            handler.startNotify();
        });
    }

    private void runVisible(String title, List<String> cmd, java.util.function.Consumer<Integer> onExit) {
        runVisible(title, new GeneralCommandLine(cmd).withParentEnvironmentType(GeneralCommandLine.ParentEnvironmentType.CONSOLE), false, onExit);
    }

    private volatile boolean claudeInstalling;

    private void fix(String id) {
        switch (id) {
            case "claude_install" -> {
                if (claudeInstalling) {
                    return;             // one installer at a time
                }
                claudeInstalling = true;
                ClaudeCheck.Install ci = ClaudeCheck.installCommand();
                // No second question: the person pressed "Install Claude Code" and the row names the exact installer command.
                // The listener unlocks the button as soon as the installer ends: a failure says so at once (it used to lock it for 30 min).
                runVisible("Claude Code install", ci.command(), code -> {
                    claudeInstalling = false;
                    if (code == null) {
                        info("error", "The Claude Code install was stopped before it finished. Press Install Claude Code to start it again.");
                    } else if (code != 0) {
                        info("error", "Claude Code could not be installed (exit code " + code + "). The Run window says why (network, proxy); fix that, then press Install Claude Code again.");
                    }
                    refreshReadiness();
                });
                watchClaude();
            }
            case "claude_login" -> {
                String bin = findTool("claude");
                if (bin == null) {
                    refreshReadiness();
                    return;
                }
                // In a pseudo terminal (Ink needs a TTY), by its absolute path with fixed arguments: see PtyRun.
                runVisible("Claude sign-in", PtyRun.loginCommandLine(bin, shellEnvironment(), System.getProperty("user.home")), true, code -> refreshReadiness());
                watchClaude();
            }
            case "allow_write" -> {
                JsonObject p = projectInfo;
                String pid = idOf(p);
                if (p == null || pid == null) {
                    return;
                }
                String title = p.has("title") && p.get("title").isJsonPrimitive() ? p.get("title").getAsString() : pid;
                // No dialog: pressing "Allow Corvin to edit files" is the explicit choice; the console still gets its own confirm: true.
                boolean[] ok = {true};
                CorvinClient cl = client;
                if (ok[0] && cl == null) {
                    info("error", "Not connected to CorvinOS. Nothing was changed.");
                } else if (ok[0]) {
                    try {
                        JsonObject body = new JsonObject();
                        body.addProperty("assistant_access", "write");
                        body.addProperty("confirm", true);
                        cl.api("PUT", "/v1/console/projects/" + pid + "/settings", body);
                    } catch (CorvinClient.CorvinException e) {
                        info("error", e.getMessage());
                    }
                }
                attachedKey = null;
                refreshReadiness();
            }
            case "recheck" -> refreshReadiness();
            default -> {
            }
        }
    }

    // ---- setup --------------------------------------------------------------

    private void cancelPoll() {
        ScheduledFuture<?> p = poll;
        poll = null;
        if (p != null) {
            p.cancel(false);
        }
    }

    /**
     * {@code needReady} (a repair run): until the console REALLY serves its web interface - it answers its API all along, so "answers" would
     * end the repair at once and leave the view on the missing web interface.
     */
    private void waitForConsole(int maxMinutes, boolean needReady) {
        cancelPoll();
        String base;
        try {
            base = CorvinClient.validateBaseUrl(CorvinSettings.get().data().consoleUrl);
        } catch (CorvinClient.CorvinException e) {
            // no poll can ever find a console at this address: the run must not stay busy waiting for one
            setupBusy = null;
            setupField("errorKind", "address");
            setupHint(e.getMessage() + " (Settings | Tools | CorvinOS Chat)", "precheck");
            return;
        }
        long until = System.currentTimeMillis() + maxMinutes * 60_000L;
        HttpClient http = ConsoleReady.client();
        poll = AppExecutorUtil.getAppScheduledExecutorService().scheduleWithFixedDelay(() -> {
            if (disposed) {
                cancelPoll();
                return;
            }
            if (System.currentTimeMillis() > until) {
                cancelPoll();
                setupBusy = null;
                setupHint("The console did not come up. Check the output; the setup tries again by itself.", "run");
                return;
            }
            boolean up = false;
            boolean done = false;
            try {
                // the full check (healthz AND /console/): something of CorvinOS answers - ready or not, the view says which
                ConsoleReady.Verdict v = probeConsole(http);
                up = !v.state().equals("down");
                done = needReady ? v.ready() : up;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
            // every tick, also while the console is still down: the onboarding steps (download, install) move while the installer runs
            if (refreshProgress(up)) {
                postState();
            }
            if (done) {
                cancelPoll();
                setupBusy = null;   // the run is over: what init() meets now is a connection error, never a run still "starting"
                if ("connected".equals(connState)) {
                    postState();
                } else {
                    runSerial(this::init);
                }
            }
        }, 3, 3, TimeUnit.SECONDS);
    }

    /** Polls the console until something of CorvinOS answers, then connects. */
    private void waitForConsole(int maxMinutes) {
        waitForConsole(maxMinutes, false);
    }

    /** Re-reads how far the setup has come (download complete, corvinos-serve installed, console answering); true when it changed. */
    private boolean refreshProgress(boolean consoleUp) {
        String dir = CorvinSettings.get().data().installDirectory;
        JsonObject next = new JsonObject();
        next.addProperty("checkout", CorvinSetup.checkoutPresent(dir == null ? null : dir.trim(), CorvinSetup.windows(), CorvinSetup.REAL_PROBE));
        next.addProperty("serve", findTool("corvinos-serve") != null);
        next.addProperty("consoleUp", consoleUp);
        boolean changed = !next.equals(setupProgress);
        setupProgress = next;
        return changed;
    }

    private static JsonObject runInfo(String terminal, String target) {
        JsonObject r = new JsonObject();
        r.addProperty("startedAt", System.currentTimeMillis());
        r.addProperty("auto", false);
        r.addProperty("terminal", terminal);
        r.addProperty("platform", ConsoleReady.platform());
        if (target != null) {
            r.addProperty("target", target);
        }
        return r;
    }

    /** The onboarding view's "Show the Run window": the Run tool window, where the installer's output is. */
    private void showInstaller() {
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed() || disposed) {
                return;
            }
            ToolWindow tw = ToolWindowManager.getInstance(project).getToolWindow("Run");
            if (tw != null) {
                tw.activate(null);
            } else {
                info("info", "The Run window is not available. Install CorvinOS again to see the installer's output.");
            }
        });
    }

    /** Replaces one field of the setup card. The object is never changed in place (postState copies it). */
    private synchronized void setupField(String key, Object value) {
        JsonObject next = setup == null ? new JsonObject() : setup.deepCopy();
        if (value instanceof Boolean b) {
            next.addProperty(key, b);
        } else {
            next.addProperty(key, String.valueOf(value));
        }
        setup = next;
    }

    private void setupHint(String hint, String kind) {
        setupField("hintKind", kind);
        setupHint(hint);
    }

    private void setupHint(String hint) {
        setupField("hint", hint);
        postState();
    }

    /** The port of the console address setting (the installer and corvinos-serve are told to use it). */
    private static int consolePort() {
        return CorvinSetup.portOf(CorvinSettings.get().data().consoleUrl);
    }

    /** Recomputes what the setup card can offer (after an install, corvinos-serve exists: Retry starts it). */
    private void refreshSetup(String hint) {
        setupField("canStart", findTool("corvinos-serve") != null);
        setupField("canInstall", findTool("git") != null);
        setupHint(hint, "run");
    }

    /**
     * Install and Start wait for the console at the address setting: an address that cannot be used (not this machine, not http/https)
     * is said before anything runs, so no run is left waiting forever for a console it can never reach. True when it is usable.
     */
    private boolean consoleAddressUsable() {
        try {
            CorvinClient.validateBaseUrl(CorvinSettings.get().data().consoleUrl);
            return true;
        } catch (CorvinClient.CorvinException e) {
            setupField("errorKind", "address");
            setupHint(e.getMessage() + " (Settings | Tools | CorvinOS Chat)", "precheck");
            return false;
        }
    }

    private void installCorvin(boolean repair) {
        installCorvin(repair, false);
    }

    /**
     * {@code auto}: the automatic setup (docs/ADR-0011) - no question, the plan is the same one the confirmed path runs, with the Claude Code
     * CLI when it is missing (install.sh --with-claude-code; install.ps1 cannot install it, the card offers it once CorvinOS runs).
     */
    private void installCorvin(boolean repair, boolean auto) {
        if (setupBusy != null || !consoleAddressUsable()) {
            return;
        }
        if (findTool("git") == null) {
            setupHint("Installing needs git. Install git; CorvinOS notices it within half a minute and goes on by itself.", "precheck");
            return;
        }
        boolean claudeMissing = findTool("claude") == null;
        String dir = CorvinSettings.get().data().installDirectory;
        String target = dir == null || dir.isBlank() ? CorvinSetup.defaultInstallDir() : dir.trim();
        int port = consolePort();
        boolean win = CorvinSetup.windows();
        // The plan first: a folder that does not fit is reported before anything is asked, and the question shows what really runs.
        CorvinSetup.Dialog dialog;
        try {
            dialog = CorvinSetup.installDialog(target, win, port, claudeMissing, INSTALL_PLACE, CorvinSetup.REAL_PROBE, repair);
        } catch (IllegalArgumentException e) {
            setupHint(e.getMessage() + " (Settings | Tools | CorvinOS Chat)", "precheck");
            return;
        }
        boolean withClaudeCode;
        if (auto) {
            withClaudeCode = claudeMissing && !win && !repair;
        } else {
            List<String> options = new ArrayList<>();
            dialog.buttons().forEach(b -> options.add(b.label()));
            options.add("Cancel");
            int[] choice = {-1};
            ApplicationManager.getApplication().invokeAndWait(() -> choice[0] = Messages.showDialog(project, dialog.message(),
                    dialog.title(), options.toArray(new String[0]), 0, Messages.getQuestionIcon()), ModalityState.any());
            if (choice[0] < 0 || choice[0] >= dialog.buttons().size()) {
                return;
            }
            withClaudeCode = dialog.buttons().get(choice[0]).withClaudeCode();
        }
        CorvinSetup.Plan plan;
        try {
            plan = CorvinSetup.installPlan(target, withClaudeCode, win, port, CorvinSetup.REAL_PROBE, repair);
        } catch (IllegalArgumentException e) {
            setupHint(e.getMessage() + " (Settings | Tools | CorvinOS Chat)", "precheck");
            return;
        }
        String title = repair ? "CorvinOS repair" : "CorvinOS install";
        setupBusy = "installing";
        setupField("errorKind", "unreachable");   // what fails from here on is the run, not an earlier connection error
        setupField("hint", "");
        setupField("hintKind", "run");
        JsonObject run = runInfo(title, plan.target());
        run.addProperty("repair", repair);
        run.addProperty("auto", auto);
        setupRun = run;
        long startedAt = run.get("startedAt").getAsLong();
        refreshProgress(false);
        postState();
        // What the run prints, kept (its last 256 KiB) so its end can be read: the boot tripwire's refusal is named, never acted on.
        RunOutput output = new RunOutput();
        // installEnded (shared with VS Code) decides: installed or "installed, console down" keep polling; a failure or a stop unlocks the card.
        runVisible(title, new GeneralCommandLine(plan.command())
                .withParentEnvironmentType(GeneralCommandLine.ParentEnvironmentType.CONSOLE), false, output, code -> {
            if (!"installing".equals(setupBusy)) {
                return;
            }
            String log = output.text() + "\n" + CorvinSetup.readRunLog(CorvinSetup.installLogSources(win, System::getenv, System.getProperty("user.home", "")), startedAt);
            CorvinSetup.Ended end = CorvinSetup.installEnded(code, win, INSTALL_PLACE, log, plan.target(), repair);
            switch (end.kind()) {
                case "installed" -> waitForConsole(end.waitMinutes(), repair);
                case "consoleDown" -> {
                    setupBusy = null;
                    waitForConsole(end.waitMinutes());
                    refreshSetup(end.hint());
                }
                default -> {
                    cancelPoll();
                    setupBusy = null;
                    setupHint(end.hint(), "run");
                }
            }
        });
        waitForConsole(CorvinSetup.INSTALL_WAIT_MINUTES, repair);
    }

    /** The last 256 KiB of a run's output (the Run window shows all of it). */
    static final class RunOutput {
        private final StringBuilder text = new StringBuilder();

        synchronized void add(String s) {
            text.append(s);
            if (text.length() > 256 * 1024) {
                text.delete(0, text.length() - 256 * 1024);
            }
        }

        synchronized String text() {
            return text.toString();
        }
    }

    private void startCorvin() {
        if (setupBusy != null || !consoleAddressUsable()) {
            return;
        }
        String serve = findTool("corvinos-serve");
        if (serve == null) {
            setupField("canStart", false);
            postState();
            return;
        }
        int port = consolePort();
        try {
            // On the port of the console address setting: the console the chat looks for.
            List<String> cmd = new ArrayList<>();
            cmd.add(serve);
            cmd.addAll(CorvinSetup.startArgs(port));
            ProcessBuilder pb = new ProcessBuilder(cmd)
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .redirectError(ProcessBuilder.Redirect.DISCARD)
                    .redirectInput(ProcessBuilder.Redirect.PIPE);
            pb.environment().clear();
            pb.environment().putAll(shellEnvironment());
            Process proc = pb.start();
            proc.getOutputStream().close();
            proc.onExit().thenAccept(pr -> {
                if (pr.exitValue() != 0 && "starting".equals(setupBusy)) {
                    cancelPoll();
                    setupBusy = null;
                    setupHint(CorvinSetup.startFailedHint(pr.exitValue(), port), "run");
                }
            });
        } catch (IOException e) {
            setupHint("CorvinOS could not be started: " + e.getMessage(), "run");
            return;
        }
        setupBusy = "starting";
        setupField("errorKind", "unreachable");   // what fails from here on is the run, not an earlier connection error
        JsonObject run = runInfo("", null);
        run.addProperty("auto", autoRun);
        setupRun = run;
        postState();
        waitForConsole(CorvinSetup.START_WAIT_MINUTES);
    }

    // ---- the automatic setup (docs/ADR-0011) -------------------------------------------------------------------------------------------

    /** Retry and Install on the setup card: the setup decision, pressed by the person (its own thread: a run waits for minutes). */
    private void setupNow() {
        pool("Setting up CorvinOS", () -> autoSetup(true));
    }

    private final java.util.concurrent.atomic.AtomicBoolean autoBusy = new java.util.concurrent.atomic.AtomicBoolean();
    /** This panel looked at the console once (its first offline state starts the automatic setup; a later one does not). */
    private volatile boolean autoChecked;
    /** The automatic setup's last sentence for the card (kept for goOffline). */
    private volatile CorvinSetup.AutoHint autoHint;
    /** The lock this panel holds while its run goes on (released at the end and on dispose). */
    private volatile JsonObject autoLock;
    /** The start of the current run is an automatic one (the onboarding view's title). */
    private volatile boolean autoRun;

    /** The install folder (the setting, default ~/CorvinOS). */
    private static String installTarget() {
        String dir = CorvinSettings.get().data().installDirectory;
        return dir == null || dir.isBlank() ? CorvinSetup.defaultInstallDir() : dir.trim();
    }

    /** Whether this project may run anything unasked: a trusted project, not the backend of a remote-development session. */
    static boolean projectTrusted(Project project) {
        try {
            return com.intellij.ide.trustedProjects.TrustedProjects.isProjectTrusted(project);
        } catch (RuntimeException | LinkageError e) {
            return false;               // the check itself is unavailable: nothing runs unasked
        }
    }

    /**
     * True in the backend (host) process of a remote-development session: nothing may be installed or started unasked there. The platform's
     * own product mode answers it (Compat); one that cannot answer is treated as remote (the card then offers the confirmed path).
     */
    static boolean remoteWindow() {
        return Compat.remoteBackend();
    }

    /** The decision (CorvinSetup.autoSetupPlan, the same as VS Code's) on this computer's facts. */
    static CorvinSetup.AutoPlan autoPlan(Project project, boolean manual, boolean triedStart, String stateDir) {
        return autoPlan(project, manual, triedStart, stateDir, false);
    }

    static CorvinSetup.AutoPlan autoPlan(Project project, boolean manual, boolean triedStart, String stateDir, boolean scheduledRetry) {
        int port = CorvinSetup.portOf(CorvinSettings.get().data().consoleUrl);
        return CorvinSetup.autoSetupPlan(new CorvinSetup.AutoFacts(CorvinSettings.get().data().autoInstall, manual, projectTrusted(project),
                remoteWindow(), false, findTool("corvinos-serve") != null, findTool("git") != null,
                CorvinSetup.installFolderProblem(installTarget(), CorvinSetup.windows(), port, CorvinSetup.REAL_PROBE),
                !triedStart && CorvinSetup.autoLockHeld(CorvinSetup.readAutoLock(stateDir), System.currentTimeMillis(), CorvinSetup::pidAlive),
                CorvinSetup.readAutoState(stateDir), System.currentTimeMillis(), triedStart, scheduledRetry));
    }

    private static final long[] AUTO_RETRY_DELAYS_MS = {30_000L, 60_000L, 120_000L, 300_000L, 600_000L};
    /** Automatic attempts of one panel, about an hour and a half (mirrors VS Code's autoRetryMax); then the card offers "Set CorvinOS up now". */
    private static final int AUTO_RETRY_MAX = 12;
    private static final long RECHECK_MS = 15_000L;
    private volatile int autoRetryCount;
    private volatile ScheduledFuture<?> autoRetryTimer;
    private volatile ScheduledFuture<?> recheckTimer;

    private static void cancelTimer(ScheduledFuture<?> t) {
        if (t != null) {
            t.cancel(false);
        }
    }

    /**
     * After an automatic attempt that did not bring a console up the panel tries again by itself - 30 s, 1, 2, 5 and then every 10 minutes - instead
     * of leaving a Retry button (mirrors VS Code's scheduleAutoRetry). The card shows when the next attempt comes (nextAttemptAt). Returns false when
     * the attempts are used up: the card then offers "Set CorvinOS up now" (gaveUp), never a Retry.
     */
    private boolean scheduleAutoRetry() {
        if (disposed) {
            return false;
        }
        if (autoRetryCount >= AUTO_RETRY_MAX) {
            setupField("gaveUp", true);
            setupField("nextAttemptAt", 0L);
            postState();
            return false;
        }
        long ms = AUTO_RETRY_DELAYS_MS[Math.min(autoRetryCount++, AUTO_RETRY_DELAYS_MS.length - 1)];
        cancelTimer(autoRetryTimer);
        autoRetryTimer = AppExecutorUtil.getAppScheduledExecutorService().schedule(
                () -> pool("Setting up CorvinOS", () -> autoSetup(false, true)), ms, TimeUnit.MILLISECONDS);
        setupField("nextAttemptAt", System.currentTimeMillis() + ms);
        setupField("gaveUp", false);
        postState();
        return true;
    }

    /**
     * The setup card has no Retry button: while it shows "offline" the panel looks again by itself - every 15 s it asks whether a console answers
     * now (the autostart, another IDE, a slow start), and for what only the person could fix (git installed, a corrected address or folder) it asks
     * the automatic setup to look again, silently. Mirrors VS Code's armRecheck.
     */
    private void armRecheck() {
        if (disposed || (recheckTimer != null && !recheckTimer.isDone())) {
            return;
        }
        recheckTimer = AppExecutorUtil.getAppScheduledExecutorService().schedule(() -> {
            if (disposed || !"offline".equals(connState)) {
                return;
            }
            try {
                JsonObject s = setup;
                boolean precheck = s != null && s.has("hintKind") && "precheck".equals(s.get("hintKind").getAsString())
                        && !(s.has("needsConsent") && s.get("needsConsent").getAsBoolean());
                if (setupBusy == null && !autoBusy.get()) {
                    if (consoleAnswers(ConsoleReady.client())) {
                        runSerial(this::init);                    // connects; goOffline arms the next look when it fails again
                    } else if (precheck && CorvinSettings.get().data().autoInstall) {
                        autoSetup(false, true);
                    }
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            } catch (RuntimeException e) {
                // the next look
            }
            if (!disposed && "offline".equals(connState)) {
                armRecheck();
            }
        }, RECHECK_MS, TimeUnit.MILLISECONDS);
    }

    /** One run at a time in this panel; the lock file guards the other panels, windows and the VS Code extension. */
    private void autoSetup(boolean manual) {
        autoSetup(manual, false);
    }

    /** `retry`: the panel's own follow-up of a failed attempt (scheduleAutoRetry) or look-again (armRecheck): the hourly limit does not bind it. */
    private void autoSetup(boolean manual, boolean retry) {
        if (!autoBusy.compareAndSet(false, true)) {
            return;
        }
        // an attempt is starting: the time of the next one that the card named belongs to the attempt that just ended
        setupField("nextAttemptAt", 0L);
        try {
            autoSetupRun(manual, retry);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            autoBusy.set(false);
        }
    }

    private boolean consoleAnswers(HttpClient http) throws InterruptedException {
        return !"down".equals(probeConsole(http).state());
    }

    /** The card's sentence for a plan that runs nothing (CorvinSetup.autoSetupHint). */
    private void sayAutoPlan(CorvinSetup.AutoPlan plan, CorvinSetup.AutoState state) {
        String folder = "folder-refused".equals(plan.reason())
                ? CorvinSetup.installFolderProblem(installTarget(), CorvinSetup.windows(), consolePort(), CorvinSetup.REAL_PROBE) + " (Settings | Tools | CorvinOS Chat)"
                : "";
        CorvinSetup.AutoHint h = CorvinSetup.autoSetupHint(plan, state.lastError(), folder, System.currentTimeMillis(), state.lastAttemptAt());
        // what only a "yes" of the person starts: an untrusted project, a remote window, no lock to write (the card offers "Set CorvinOS up now")
        boolean consent = "untrusted-workspace".equals(plan.reason()) || "remote-window".equals(plan.reason()) || "no-lock".equals(plan.reason());
        autoHint = h == null ? null : new CorvinSetup.AutoHint(h.hint(), h.kind(), consent);
        if (h != null) {
            setupField("needsConsent", consent);
            setupHint(h.hint(), h.kind());
        }
    }

    private void autoSetupRun(boolean manual, boolean retry) throws InterruptedException {
        try {
            CorvinClient.validateBaseUrl(CorvinSettings.get().data().consoleUrl);
        } catch (CorvinClient.CorvinException e) {
            if (manual) {
                consoleAddressUsable();     // the card says why
            }
            return;
        }
        HttpClient http = ConsoleReady.client();
        String stateDir = CorvinSetup.autoStateDir();
        if (consoleAnswers(http)) {
            autoRetryCount = 0;
            cancelTimer(autoRetryTimer);
            if (CorvinSetup.readAutoState(stateDir).attempts() > 0) {
                CorvinSetup.writeAutoState(stateDir, null);       // healthy again: the next failure counts afresh
            }
            if (manual && !"connected".equals(connState)) {
                runSerial(this::init);
            }
            return;
        }
        if (setupBusy != null) {
            return;                                               // a start or an install of this panel runs
        }
        CorvinSetup.AutoState state = CorvinSetup.readAutoState(stateDir);
        CorvinSetup.AutoPlan plan = autoPlan(project, manual, false, stateDir, retry);
        if ("ask".equals(plan.action())) {
            // Retry where nothing may run unasked: as before 0.6.3 - the installed CorvinOS is started, an installation asks first
            if (findTool("corvinos-serve") != null) {
                startCorvin();
            } else {
                installCorvin(false, false);
            }
            return;
        }
        if ("none".equals(plan.action()) || "blocked".equals(plan.action())) {
            sayAutoPlan(plan, state);
            if ("blocked".equals(plan.action()) && !manual && !retry) {
                CorvinSetup.AutoHint h = autoHint;
                // said once an hour at most: the attempt record makes the next automatic start "backoff" (the card keeps the reason)
                CorvinSetup.writeAutoState(stateDir, new CorvinSetup.AutoState(state.attempts() + 1, System.currentTimeMillis(), h == null ? "" : h.hint()));
                notifySetup("CorvinOS could not be set up automatically. " + (h == null ? "" : h.hint()), com.intellij.notification.NotificationType.WARNING);
            }
            if ("attempt-in-progress".equals(plan.reason())) {
                waitForConsole(CorvinSetup.INSTALL_WAIT_MINUTES + CorvinSetup.AFTER_INSTALL_WAIT_MINUTES);
            }
            return;
        }
        autoHint = null;
        CorvinSetup.LockResult lock = CorvinSetup.acquireAutoLock(stateDir, ProcessHandle.current().pid(), "jetbrains", System.currentTimeMillis(),
                CorvinSetup::pidAlive);
        if (!lock.ok() && lock.info() != null) {
            sayAutoPlan(new CorvinSetup.AutoPlan("none", "attempt-in-progress"), state);
            waitForConsole(CorvinSetup.INSTALL_WAIT_MINUTES + CorvinSetup.AFTER_INSTALL_WAIT_MINUTES);
            return;
        }
        // The lock cannot be written at all (no user folder, no rights): nothing runs on its own; a Retry the person pressed runs anyway.
        if (!lock.ok() && !manual) {
            sayAutoPlan(new CorvinSetup.AutoPlan("none", "no-lock"), state);
            return;
        }
        autoLock = lock.info();
        boolean ok = false;
        // "running" while it goes on (setup.mjs runningAttempt): an attempt cut off by a closed IDE is resumed at the next start, not waited
        // out for an hour; every way it ends writes what really happened over it.
        CorvinSetup.AutoState attempt = CorvinSetup.runningAttempt(state, System.currentTimeMillis(), plan.action());
        try {
            CorvinSetup.writeAutoState(stateDir, attempt);
            if (!manual) {
                noticeOnce();
            }
            for (int round = 0; round < 2 && !ok && !disposed; round++) {
                if (round > 0) {
                    plan = autoPlan(project, manual, true, stateDir);
                    if (!"install".equals(plan.action())) {
                        sayAutoPlan(plan, state);
                        break;
                    }
                    attempt = new CorvinSetup.AutoState(attempt.attempts(), attempt.lastAttemptAt(), CorvinSetup.interruptedSentence(plan.action()),
                            "running", plan.action(), attempt.interrupts());
                    CorvinSetup.writeAutoState(stateDir, attempt);
                }
                autoRun = true;
                try {
                    if ("start".equals(plan.action())) {
                        startCorvin();
                    } else {
                        installCorvin(false, true);
                    }
                } finally {
                    autoRun = false;
                }
                ok = waitForAutoRun(http, plan.action());
                if (!ok && !"start".equals(plan.action())) {
                    break;
                }
            }
            JsonObject sNow = setup;
            String why = sNow != null && sNow.has("hint") && !sNow.get("hint").getAsString().isEmpty() ? sNow.get("hint").getAsString() : "The console did not come up.";
            CorvinSetup.writeAutoState(stateDir, ok ? null : attempt.failed(why));
            autoHint = ok ? null : new CorvinSetup.AutoHint(why, "run");
            // the card says what failed and when the panel tries again; a notification waits for the last failure
            if (!ok && !manual && !disposed && !scheduleAutoRetry()) {
                notifySetup("CorvinOS could not be set up automatically. " + why, com.intellij.notification.NotificationType.ERROR);
            }
        } catch (RuntimeException e) {
            // an error of the setup itself: said with its message, never left behind a "running" record
            String why = "The setup stopped on an unexpected error: " + e;
            CorvinSetup.writeAutoState(stateDir, attempt.failed(why));
            autoHint = new CorvinSetup.AutoHint(why, "run");
            notifySetup(why, com.intellij.notification.NotificationType.ERROR);
        } finally {
            CorvinSetup.releaseAutoLock(stateDir, lock.info());
            autoLock = null;
        }
    }

    /** Waits until the start or the installer brought a console up, or ended without one (setupBusy cleared). */
    private boolean waitForAutoRun(HttpClient http, String action) throws InterruptedException {
        long until = System.currentTimeMillis() + ("start".equals(action) ? CorvinSetup.START_WAIT_MINUTES
                : CorvinSetup.INSTALL_WAIT_MINUTES + CorvinSetup.AFTER_INSTALL_WAIT_MINUTES) * 60_000L;
        while (System.currentTimeMillis() < until && !disposed) {
            if ("connected".equals(connState) || consoleAnswers(http)) {
                return true;
            }
            if (setupBusy == null) {
                break;                  // the start or the installer ended without a console
            }
            Thread.sleep(2000);
        }
        return "connected".equals(connState) || consoleAnswers(http);
    }

    /** Once per IDE installation: what the automatic setup does and how to turn it off (a balloon, nothing waits for it). */
    private void noticeOnce() {
        PropertiesComponent props = PropertiesComponent.getInstance();
        String key = "corvinos.autoSetupNoticeShown";
        if (props.getBoolean(key, false)) {
            return;
        }
        props.setValue(key, true);
        notifySetup("CorvinOS sets itself up: no CorvinOS console runs on this computer, so the plugin starts it, or installs it from"
                + " github.com/CorvinLabs/CorvinOS in the Run window. To turn this off, clear \"Set CorvinOS up by itself\" in Settings | Tools |"
                + " CorvinOS Chat.", com.intellij.notification.NotificationType.INFORMATION);
    }

    private void notifySetup(String text, com.intellij.notification.NotificationType type) {
        if (project.isDisposed()) {
            return;
        }
        com.intellij.notification.Notification n = com.intellij.notification.NotificationGroupManager.getInstance()
                .getNotificationGroup(SETUP_NOTIFY_GROUP).createNotification(text, type);
        n.addAction(com.intellij.notification.NotificationAction.createSimpleExpiring("Open CorvinOS chat", () -> {
            ToolWindow tw = project.isDisposed() ? null : ToolWindowManager.getInstance(project).getToolWindow(ChatActions.TOOL_WINDOW_ID);
            if (tw != null) {
                tw.activate(null);
            }
        }));
        n.addAction(com.intellij.notification.NotificationAction.createSimple("Settings", () ->
                com.intellij.openapi.options.ShowSettingsUtil.getInstance().showSettingsDialog(project, CorvinSettingsConfigurable.class)));
        n.notify(project);
    }

    static final String SETUP_NOTIFY_GROUP = "CorvinOS Setup";

    @Override
    public void dispose() {
        JsonObject held = autoLock;
        if (held != null) {
            CorvinSetup.releaseAutoLock(CorvinSetup.autoStateDir(), held);    // a closed project leaves no lock behind for the others
        }
        synchronized (connLock) {
            disposed = true;
        }
        PANELS.remove(this);
        endCall();
        tasks.stop();
        cancelPoll();
        ScheduledFuture<?> ui = uiPoll;
        uiPoll = null;
        if (ui != null) {
            ui.cancel(false);
        }
        // timers of the IDE's shared scheduler hold this panel (and so the plugin's class loader) until they run: ended here, so an
        // uninstall or update can unload the plugin at once
        for (ScheduledFuture<?> f : new ScheduledFuture<?>[]{claudeWatch, contextTimer, autoRetryTimer, recheckTimer}) {
            if (f != null) {
                f.cancel(false);
            }
        }
        closeConn();
        recorder.dispose();
        serial.shutdownNow();
    }
}
