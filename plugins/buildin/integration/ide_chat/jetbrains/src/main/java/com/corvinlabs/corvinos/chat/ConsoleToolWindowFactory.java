package com.corvinlabs.corvinos.chat;

import com.intellij.icons.AllIcons;
import com.intellij.ide.BrowserUtil;
import com.intellij.ide.ui.LafManagerListener;
import com.intellij.openapi.actionSystem.AnAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.diagnostic.Logger;
import com.intellij.openapi.project.DumbAware;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.util.Disposer;
import com.intellij.openapi.util.text.StringUtil;
import com.intellij.openapi.wm.ex.ToolWindowManagerListener;
import com.intellij.util.concurrency.AppExecutorUtil;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowManager;
import com.intellij.openapi.wm.ToolWindowFactory;
import com.intellij.ui.components.JBLabel;
import com.intellij.ui.content.Content;
import com.intellij.ui.content.ContentFactory;
import com.intellij.ui.jcef.JBCefApp;
import com.intellij.ui.JBColor;
import com.intellij.ui.jcef.JBCefBrowser;
import com.intellij.util.ui.JBUI;
import com.intellij.util.ui.NamedColorUtil;
import com.intellij.util.ui.UIUtil;
import org.cef.browser.CefBrowser;
import org.cef.browser.CefFrame;
import org.cef.handler.CefLifeSpanHandlerAdapter;
import org.cef.handler.CefLoadHandlerAdapter;
import org.cef.handler.CefRequestHandlerAdapter;
import org.cef.network.CefRequest;
import org.jetbrains.annotations.NotNull;

import javax.swing.BoxLayout;
import javax.swing.JButton;
import javax.swing.JComponent;
import javax.swing.JPanel;
import javax.swing.SwingConstants;
import javax.swing.SwingUtilities;
import java.awt.AWTEvent;
import java.awt.BorderLayout;
import java.awt.Color;
import java.awt.Component;
import java.awt.GridBagLayout;
import java.awt.Toolkit;
import java.awt.event.AWTEventListener;
import java.awt.event.MouseEvent;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.time.Duration;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/**
 * The real CorvinOS console as a tool window: one embedded browser per project window, built once and released with the window. The
 * console is a first-party page here (a top-level page of this machine), so its local login works as in a browser. The main frame stays
 * on the configured console; a clicked link elsewhere opens in the system browser. A sub frame's own navigation (an HTML artifact, a
 * plugin panel) never opens the system browser; a top-level navigation it causes (a target=_top link in a same-origin sub frame) is a
 * main-frame navigation and needs the person's own click like any other (ConsoleTarget.navigation/popup). Only scheme and host of an
 * address are logged. No credentials are handled and nothing is written to settings.
 */
public final class ConsoleToolWindowFactory implements ToolWindowFactory, DumbAware {
    public static final String ID = "CorvinOS Console";
    private static final Logger LOG = Logger.getInstance(ConsoleToolWindowFactory.class);
    /** The console tool windows that exist now (one per project window), told when the settings are applied. */
    private static final java.util.Set<View> VIEWS = java.util.concurrent.ConcurrentHashMap.newKeySet();

    /** The settings were applied (Settings | Tools | CorvinOS Chat): every open console window takes the address and "open in" at once. */
    public static void settingsChanged() {
        for (View v : VIEWS) {
            ApplicationManager.getApplication().invokeLater(v::refresh, ModalityState.any());
        }
    }

    @Override
    public void createToolWindowContent(@NotNull Project project, @NotNull ToolWindow toolWindow) {
        View view = new View(project, toolWindow);
        Disposer.register(toolWindow.getDisposable(), view);
        VIEWS.add(view);
        Content content = ContentFactory.getInstance().createContent(view.holder, "", false);
        toolWindow.getContentManager().addContent(content);
        // the setting "open the console in: browser" and the address can change while the window exists: checked each time it is shown
        project.getMessageBus().connect(toolWindow.getDisposable()).subscribe(ToolWindowManagerListener.TOPIC, new ToolWindowManagerListener() {
            @Override
            public void toolWindowShown(@NotNull ToolWindow shown) {
                if (shown == toolWindow) {
                    view.refresh();
                }
            }
        });
        ApplicationManager.getApplication().getMessageBus().connect(toolWindow.getDisposable()).subscribe(LafManagerListener.TOPIC,
                (LafManagerListener) source -> ApplicationManager.getApplication().invokeLater(view::themeChanged, ModalityState.any()));
        toolWindow.setTitleActions(List.<AnAction>of(
                new DumbAwareAction("Reload", "Reload the console", AllIcons.Actions.Refresh) {
                    @Override
                    public void actionPerformed(@NotNull AnActionEvent e) {
                        view.reload();
                    }
                },
                new DumbAwareAction("Open in Browser", "Open the console in the system browser", AllIcons.Ide.External_link_arrow) {
                    @Override
                    public void actionPerformed(@NotNull AnActionEvent e) {
                        openInBrowser();
                    }
                }));
        view.refresh();
    }

    /**
     * What the tool window shows: the embedded console, or a sentence with buttons when it cannot or should not be embedded (the person
     * chose the browser, the address is not a plain http address of this machine, the console does not answer). Only the EDT touches it.
     */
    private static final class View implements Disposable {
        final JPanel holder = new JPanel(new BorderLayout());
        private final ToolWindow toolWindow;
        private final Project project;
        private JBCefBrowser browser;
        private volatile String loaded;     // the console address the browser was pointed at (read by the 5-s probe)
        private final ConsoleTarget.Gesture gesture = new ConsoleTarget.Gesture();    // the person's last click inside the console
        private ScheduledFuture<?> probe;
        private HttpClient probeHttp;       // the probe's own client, closed with the probe (its selector thread ends with it)
        private AWTEventListener inputListener;
        private boolean disposed;

        View(Project project, ToolWindow toolWindow) {
            this.project = project;
            this.toolWindow = toolWindow;
        }

        /** Decides between the console and a sentence, from the settings as they are now. */
        void refresh() {
            if (disposed) {
                return;
            }
            CorvinSettings.Data d = CorvinSettings.get().data();
            if ("browser".equals(d.consoleOpenIn)) {
                dropBrowser();
                showNote("The console is set to open in the system browser (Settings | Tools | CorvinOS Chat).", false);
                return;
            }
            String reason = ConsoleTarget.notEmbeddedReason(d.consoleUrl);
            if (reason == null && !JBCefApp.isSupported()) {
                reason = "This IDE has no embedded browser, so the console opens in the browser.";
            }
            if (reason != null) {
                dropBrowser();
                showNote(reason, false);
                return;
            }
            String target = ConsoleTarget.consoleUrl(d.consoleUrl);
            if (browser == null) {
                createBrowser();
            }
            if (!target.equals(loaded)) {
                loaded = target;
                stopProbe();
                browser.loadURL(target);
            }
            if (probe == null) {
                show(browser.getComponent());
            }
        }

        /** Reload, Retry and the 5-s probe: the address is taken from the settings first, so a changed address is loaded, never the old one. */
        void reload() {
            String before = loaded;
            refresh();
            if (disposed || browser == null || loaded == null || !loaded.equals(before)) {
                return;             // a sentence is shown, or refresh() just pointed the browser at the new address
            }
            stopProbe();
            show(browser.getComponent());
            // the same address again: Chromium treats loadURL to the page it already shows as a no-op (Reload did nothing), so the
            // page is reloaded as such, past the cache; a page that never loaded (the console was down) is loaded again
            String now = browser.getCefBrowser().getURL();
            if (now != null && ConsoleTarget.onConsoleOrigin(now, currentBase())) {
                browser.getCefBrowser().reloadIgnoreCache();
            } else {
                browser.loadURL(loaded);
            }
        }

        void themeChanged() {
            if (browser != null && !browser.isDisposed()) {
                browser.setPageBackgroundColor(ChatPanel.hex(UIUtil.getPanelBackground()));
                applyTheme(browser);
            }
        }

        private void show(JComponent c) {
            holder.removeAll();
            holder.add(c, BorderLayout.CENTER);
            holder.revalidate();
            holder.repaint();
        }

        /** A sentence, "Open in Browser" and (for a console that does not answer) "Retry". */
        private void showNote(String text, boolean retry) {
            showNote(text, retry, false);
        }

        /** {@code repair}: also Repair CorvinOS (the console answers without its web interface and the install folder holds the checkout). */
        private void showNote(String text, boolean retry, boolean repair) {
            JPanel p = new JPanel(new GridBagLayout());
            JPanel col = new JPanel();
            col.setLayout(new BoxLayout(col, BoxLayout.Y_AXIS));
            JBLabel label = new JBLabel("<html><div style='text-align:center;width:320px'>" + StringUtil.escapeXmlEntities(text) + "</div></html>", SwingConstants.CENTER);
            label.setAlignmentX(0.5f);
            col.add(label);
            JPanel buttons = new JPanel();
            if (repair) {
                // the same run as the chat's button: the chat shows its progress, so it is brought to the front
                JButton rp = new JButton("Repair CorvinOS");
                rp.addActionListener(e -> {
                    ToolWindow chat = ToolWindowManager.getInstance(project).getToolWindow("CorvinOS");
                    if (chat != null) {
                        chat.activate(null);
                    }
                    ChatPanel.requestRepair(project);
                });
                buttons.add(rp);
            }
            if (retry) {
                JButton r = new JButton("Retry");
                r.addActionListener(e -> reload());
                buttons.add(r);
            }
            JButton open = new JButton("Open in Browser");
            open.addActionListener(e -> openInBrowser());
            buttons.add(open);
            buttons.setAlignmentX(0.5f);
            col.add(buttons);
            p.add(col);
            show(p);
        }

        private void createBrowser() {
            JBCefBrowser b = JBCefBrowser.createBuilder().build();
            browser = b;
            Disposer.register(this, b);
            // No flash of the console's own colours: the page behind it already has the IDE's background.
            b.setPageBackgroundColor(ChatPanel.hex(UIUtil.getPanelBackground()));
            // An outside page needs the person's click. Clicks reach the off-screen console as AWT events; they are only timed here (a mouse
            // press only: a key press is not a click).
            inputListener = ev -> {
                if (ev.getID() == MouseEvent.MOUSE_PRESSED && ev.getSource() instanceof Component c && SwingUtilities.isDescendingFrom(c, b.getComponent())) {
                    gesture.input(ev.getID(), System.currentTimeMillis());
                }
            };
            Toolkit.getDefaultToolkit().addAWTEventListener(inputListener, AWTEvent.MOUSE_EVENT_MASK);
            b.getJBCefClient().addLoadHandler(new CefLoadHandlerAdapter() {
                @Override
                public void onLoadEnd(CefBrowser cb, CefFrame frame, int httpStatusCode) {
                    if (frame.isMain()) {
                        // a page the console did not serve (404 API-only mode / not mounted, 503 build failed) is Chromium showing the console's
                        // error body: the reason is asked for and said, never a "Not Found" page left in the window
                        if (httpStatusCode >= 400) {
                            LOG.info("CorvinOS console: the console page answered HTTP " + httpStatusCode);
                            ApplicationManager.getApplication().invokeLater(View.this::consoleDown, ModalityState.any());
                            return;
                        }
                        applyTheme(b);          // also after every navigation: the console reloads itself after its login redirect
                    }
                }

                @Override
                public void onLoadError(CefBrowser cb, CefFrame frame, ErrorCode errorCode, String errorText, String failedUrl) {
                    // a navigation this window stopped itself is ERR_ABORTED: not a console that is down
                    if (frame.isMain() && errorCode != ErrorCode.ERR_ABORTED) {
                        LOG.info("CorvinOS console: the console did not load (" + errorCode + ") at " + ConsoleTarget.forLog(failedUrl));
                        ApplicationManager.getApplication().invokeLater(View.this::consoleDown, ModalityState.any());
                    }
                }
            }, b.getCefBrowser());
            b.getJBCefClient().addRequestHandler(new CefRequestHandlerAdapter() {
                @Override
                public boolean onBeforeBrowse(CefBrowser cb, CefFrame frame, CefRequest request, boolean userGesture, boolean isRedirect) {
                    String url = request.getURL();
                    // an outside page needs CEF's gesture AND the person's own click in the console, which it uses up (one click, one page)
                    ConsoleTarget.Nav nav = ConsoleTarget.navigation(frame == null || frame.isMain(), userGesture, url, currentBase(), gesture, System.currentTimeMillis());
                    if (nav == ConsoleTarget.Nav.EXTERNAL) {
                        LOG.info("CorvinOS console: a clicked link to " + ConsoleTarget.forLog(url) + " opens in the system browser");
                        BrowserUtil.browse(url);
                    } else if (nav == ConsoleTarget.Nav.CANCEL) {
                        LOG.info("CorvinOS console: a navigation to " + ConsoleTarget.forLog(url) + " was stopped ("
                                + (frame == null || frame.isMain() ? "main frame" : "sub frame") + ", gesture=" + userGesture + ")");
                    }
                    return nav != ConsoleTarget.Nav.LOAD;
                }
            }, b.getCefBrowser());
            b.getJBCefClient().addLifeSpanHandler(new CefLifeSpanHandlerAdapter() {
                @Override
                public boolean onBeforePopup(CefBrowser cb, CefFrame frame, String targetUrl, String targetFrameName) {
                    // a new window is never opened inside the IDE: a clicked outside link goes to the browser, a console page loads here
                    ConsoleTarget.Nav nav = ConsoleTarget.popup(frame == null || frame.isMain(), targetUrl, currentBase(), gesture, System.currentTimeMillis());
                    if (nav == ConsoleTarget.Nav.EXTERNAL) {   // the click is used up: one click, one window
                        LOG.info("CorvinOS console: a new window for " + ConsoleTarget.forLog(targetUrl) + " opens in the system browser");
                        BrowserUtil.browse(targetUrl);
                    } else if (nav == ConsoleTarget.Nav.LOAD) {
                        b.loadURL(targetUrl);
                    } else {
                        LOG.info("CorvinOS console: a new window for " + ConsoleTarget.forLog(targetUrl) + " was refused ("
                                + (frame == null || frame.isMain() ? "main frame" : "sub frame") + ")");
                    }
                    return true;
                }
            }, b.getCefBrowser());
        }

        private static String currentBase() {
            return CorvinSettings.get().data().consoleUrl;
        }

        /**
         * The console did not load (it does not answer, or it answers without its web interface): a sentence instead of Chromium's error
         * page, naming the real reason and the next step (ConsoleReady), and a new check every five seconds while it is shown; the page is
         * loaded again the moment the console serves /console/.
         */
        private void consoleDown() {
            if (disposed || browser == null || loaded == null) {
                return;
            }
            showNote("The CorvinOS console at " + ConsoleTarget.browserUrl(currentBase()) + " is not available yet. Checking...", true);
            if (probe != null) {
                return;
            }
            String startedOn = loaded;
            HttpClient http = ConsoleReady.client();
            probeHttp = http;
            probe = AppExecutorUtil.getAppScheduledExecutorService().scheduleWithFixedDelay(() -> {
                if (disposed || !toolWindow.isVisible()) {
                    return;             // nobody looks at it: no request
                }
                // the address the settings hold now: changed since the console went down, the window follows it instead of waiting for the old one
                String base = currentBase();
                String now = ConsoleTarget.notEmbeddedReason(base) == null ? ConsoleTarget.consoleUrl(base) : null;
                if (now == null || !now.equals(startedOn)) {
                    ApplicationManager.getApplication().invokeLater(this::reload, ModalityState.any());
                    return;
                }
                try {
                    String dir = CorvinSettings.get().data().installDirectory;
                    boolean repairable = CorvinSetup.checkoutPresent(dir == null ? null : dir.trim(), CorvinSetup.windows(), CorvinSetup.REAL_PROBE);
                    ConsoleReady.Verdict v = ConsoleReady.probe(http, now.replaceFirst("/console/$", ""), ConsoleReady.platform(), repairable);
                    if (v.ready()) {
                        ApplicationManager.getApplication().invokeLater(this::reload, ModalityState.any());
                    } else {
                        String text = v.unavailable()
                                ? v.reason() + " " + v.next() + " This window opens the console by itself as soon as it serves its web interface."
                                : "The CorvinOS console at " + ConsoleTarget.browserUrl(base) + " does not answer. Start it, or wait: this window tries again every 5 seconds.";
                        boolean offerRepair = v.unavailable() && v.repair();
                        ApplicationManager.getApplication().invokeLater(() -> {
                            if (!disposed && probe != null) {
                                showNote(text, true, offerRepair);
                            }
                        }, ModalityState.any());
                    }
                } catch (RuntimeException ignored) {
                    // still down
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }, 0, 5, TimeUnit.SECONDS);
        }

        private void stopProbe() {
            ScheduledFuture<?> p = probe;
            probe = null;
            if (p != null) {
                p.cancel(false);
            }
            HttpClient h = probeHttp;
            probeHttp = null;
            if (h != null) {
                h.shutdownNow();
            }
        }

        private void dropBrowser() {
            stopProbe();
            if (inputListener != null) {
                Toolkit.getDefaultToolkit().removeAWTEventListener(inputListener);
                inputListener = null;
            }
            if (browser != null) {
                Disposer.dispose(browser);
                browser = null;
                loaded = null;
            }
        }

        @Override
        public void dispose() {
            disposed = true;
            VIEWS.remove(this);
            dropBrowser();
        }
    }

    private static volatile String themeJs;

    private static String themeJs() {
        String t = themeJs;
        if (t == null) {
            try (InputStream in = ConsoleToolWindowFactory.class.getResourceAsStream("/webview/console-theme.js")) {
                t = in == null ? "" : new String(in.readAllBytes(), StandardCharsets.UTF_8);
            } catch (IOException e) {
                t = "";
            }
            themeJs = t;
        }
        return t;
    }

    /** The IDE's colours, taken from the same sources as the chat's own theme (ChatPanel.themeCss). */
    static Map<String, String> ideColors() {
        Color action = JBUI.CurrentTheme.Button.defaultButtonColorStart();
        Map<String, String> m = new LinkedHashMap<>();
        m.put("background", ChatPanel.hex(UIUtil.getPanelBackground()));
        m.put("foreground", ChatPanel.hex(UIUtil.getLabelForeground()));
        m.put("muted", ChatPanel.hex(NamedColorUtil.getInactiveTextColor()));
        m.put("border", ChatPanel.hex(JBColor.border()));
        m.put("accent", ChatPanel.hex(action));
        m.put("accentForeground", ChatPanel.readableOn(action));
        m.put("error", ChatPanel.hex(NamedColorUtil.getErrorForeground()));
        m.put("input", ChatPanel.hex(UIUtil.getTextFieldBackground()));
        return m;
    }

    /** Puts the IDE's colours on the page that is showing now (a no-op while no page has loaded). */
    private static void applyTheme(JBCefBrowser browser) {
        String js = themeJs();
        if (js.isEmpty()) {
            return;
        }
        if (browser.isDisposed()) {
            return;
        }
        String url = browser.getCefBrowser().getURL();
        if (url == null || !ConsoleTarget.onConsoleOrigin(url, CorvinSettings.get().data().consoleUrl)) {
            return;
        }
        browser.getCefBrowser().executeJavaScript(ConsoleTarget.themeScript(js, ideColors()), url, 0);
    }

    /** The console in the system browser, at the configured address. */
    public static void openInBrowser() {
        String url = ConsoleTarget.browserUrl(CorvinSettings.get().data().consoleUrl);
        LOG.info("CorvinOS console: opening it in the system browser at " + ConsoleTarget.forLog(url));
        BrowserUtil.browse(url);
    }
}
