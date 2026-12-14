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
import com.intellij.openapi.util.Disposer;
import com.intellij.openapi.wm.ToolWindow;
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

import javax.swing.SwingConstants;
import java.awt.Color;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The real CorvinOS console as a tool window: one embedded browser per project window, built once and released with the window. The
 * console is a first-party page here (a top-level page of this machine), so its local login works as in a browser. Links to other
 * hosts are not loaded inside; they open in the system browser. No credentials are handled and nothing is written to settings.
 */
public final class ConsoleToolWindowFactory implements ToolWindowFactory, DumbAware {
    public static final String ID = "CorvinOS Console";
    private static final Logger LOG = Logger.getInstance(ConsoleToolWindowFactory.class);

    @Override
    public void createToolWindowContent(@NotNull Project project, @NotNull ToolWindow toolWindow) {
        String target = ConsoleTarget.consoleUrl(CorvinSettings.get().data().consoleUrl);
        if (!JBCefApp.isSupported() || target == null) {
            String why = target == null ? "The console address is not on this machine." : "This IDE has no embedded browser.";
            Content c = ContentFactory.getInstance().createContent(
                    new JBLabel("<html><center>" + why + "<br>The console is opened in the browser.</center></html>", SwingConstants.CENTER), "", false);
            toolWindow.getContentManager().addContent(c);
            openInBrowser();
            return;
        }
        JBCefBrowser browser = JBCefBrowser.createBuilder().build();
        Disposer.register(toolWindow.getDisposable(), browser);
        // No flash of the console's own colours: the page behind it already has the IDE's background.
        browser.setPageBackgroundColor(ChatPanel.hex(UIUtil.getPanelBackground()));
        browser.getJBCefClient().addLoadHandler(new CefLoadHandlerAdapter() {
            @Override
            public void onLoadEnd(CefBrowser b, CefFrame frame, int httpStatusCode) {
                if (frame.isMain()) {
                    applyTheme(browser);          // also after every navigation: the console reloads itself after its login redirect
                }
            }
        }, browser.getCefBrowser());
        ApplicationManager.getApplication().getMessageBus().connect(toolWindow.getDisposable()).subscribe(LafManagerListener.TOPIC,
                (LafManagerListener) source -> ApplicationManager.getApplication().invokeLater(() -> {
                    browser.setPageBackgroundColor(ChatPanel.hex(UIUtil.getPanelBackground()));
                    applyTheme(browser);
                }, ModalityState.any()));
        browser.getJBCefClient().addRequestHandler(new CefRequestHandlerAdapter() {
            @Override
            public boolean onBeforeBrowse(CefBrowser b, CefFrame frame, CefRequest request, boolean userGesture, boolean isRedirect) {
                String url = request.getURL();
                if (ConsoleTarget.opensExternally(url)) {
                    LOG.info("CorvinOS console: opening a link to another host in the system browser: " + url);
                    BrowserUtil.browse(url);
                    return true;
                }
                return false;
            }
        }, browser.getCefBrowser());
        browser.getJBCefClient().addLifeSpanHandler(new CefLifeSpanHandlerAdapter() {
            @Override
            public boolean onBeforePopup(CefBrowser b, CefFrame frame, String targetUrl, String targetFrameName) {
                // a new window is never opened inside the IDE: an outside link goes to the browser, a page of the console loads here
                if (ConsoleTarget.opensExternally(targetUrl)) {
                    LOG.info("CorvinOS console: opening a link to another host in the system browser: " + targetUrl);
                    BrowserUtil.browse(targetUrl);
                } else if (ConsoleTarget.isLoopbackWeb(targetUrl)) {
                    browser.loadURL(targetUrl);
                }
                return true;
            }
        }, browser.getCefBrowser());
        Content content = ContentFactory.getInstance().createContent(browser.getComponent(), "", false);
        toolWindow.getContentManager().addContent(content);
        toolWindow.setTitleActions(List.<AnAction>of(
                new DumbAwareAction("Reload", "Reload the console", AllIcons.Actions.Refresh) {
                    @Override
                    public void actionPerformed(@NotNull AnActionEvent e) {
                        String u = ConsoleTarget.consoleUrl(CorvinSettings.get().data().consoleUrl);
                        if (u != null) {
                            browser.loadURL(u);
                        }
                    }
                },
                new DumbAwareAction("Open in Browser", "Open the console in the system browser", AllIcons.Ide.External_link_arrow) {
                    @Override
                    public void actionPerformed(@NotNull AnActionEvent e) {
                        openInBrowser();
                    }
                }));
        browser.loadURL(target);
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
        String url = browser.getCefBrowser().getURL();
        if (url == null || !ConsoleTarget.isLoopbackWeb(url)) {
            return;
        }
        browser.getCefBrowser().executeJavaScript(ConsoleTarget.themeScript(js, ideColors()), url, 0);
    }

    /** The console in the system browser, at the configured address. */
    public static void openInBrowser() {
        String url = ConsoleTarget.browserUrl(CorvinSettings.get().data().consoleUrl);
        LOG.info("CorvinOS console: opening it in the system browser: " + url);
        BrowserUtil.browse(url);
    }
}
