package com.corvinlabs.corvinos.chat;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;
import java.util.Set;

/**
 * Which addresses the embedded console may show, as pure functions (no IDE API, so test.sh covers them). The console is a page of this
 * machine: only http(s) on a loopback host is loaded inside the IDE, everything else goes to the system browser.
 */
public final class ConsoleTarget {
    private static final Set<String> LOOPBACK = Set.of("127.0.0.1", "localhost", "::1", "[::1]");

    private ConsoleTarget() {
    }

    /** True for http or https on 127.0.0.1, localhost or ::1, without credentials. */
    public static boolean isLoopbackWeb(String url) {
        if (url == null || url.isBlank()) {
            return false;
        }
        try {
            URI u = new URI(url.trim());
            String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
            if (!scheme.equals("http") && !scheme.equals("https")) {
                return false;
            }
            String host = u.getHost();
            return u.getRawUserInfo() == null && host != null && LOOPBACK.contains(host.toLowerCase(Locale.ROOT));
        } catch (URISyntaxException e) {
            return false;
        }
    }

    /**
     * The address of the console page for a configured console address: {@code <base>/console/}, or null when the base is not a plain
     * http address on this machine (the caller then opens the system browser instead).
     */
    public static String consoleUrl(String baseUrl) {
        if (baseUrl == null) {
            return null;
        }
        String b = baseUrl.trim();
        if (!b.toLowerCase(Locale.ROOT).startsWith("http://") || !isLoopbackWeb(b)) {
            return null;
        }
        while (b.endsWith("/")) {
            b = b.substring(0, b.length() - 1);
        }
        return b + "/console/";
    }

    /** What the person sees at the address the console would be opened at in the system browser (any http(s) base). */
    public static String browserUrl(String baseUrl) {
        String b = baseUrl == null ? "" : baseUrl.trim();
        while (b.endsWith("/")) {
            b = b.substring(0, b.length() - 1);
        }
        return b + "/console/";
    }

    /** A link in the embedded console: stays inside for loopback pages, otherwise it is for the system browser (web links and mail only). */
    public static boolean opensExternally(String url) {
        if (url == null || isLoopbackWeb(url)) {
            return false;
        }
        String l = url.trim().toLowerCase(Locale.ROOT);
        return l.startsWith("http://") || l.startsWith("https://") || l.startsWith("mailto:");
    }

    /** What the embedded console does with a navigation or a new window. */
    public enum Nav {
        /** load it inside the embedded console */
        LOAD,
        /** do nothing */
        CANCEL,
        /** hand it to the system browser */
        EXTERNAL
    }

    /** How long after a click or a key press a new window still counts as the person's own (Chromium's user activation lasts 5 s). */
    public static final long GESTURE_MS = 2000;

    private static String scheme(String url) {
        if (url == null) {
            return "";
        }
        int c = url.indexOf(':');
        return c <= 0 ? "" : url.substring(0, c).trim().toLowerCase(Locale.ROOT);
    }

    private static int port(URI u) {
        if (u.getPort() >= 0) {
            return u.getPort();
        }
        return "https".equalsIgnoreCase(u.getScheme()) ? 443 : 80;
    }

    /** True when {@code url} is on the configured console's own scheme, host and port (the only place the main frame may go). */
    public static boolean onConsoleOrigin(String url, String baseUrl) {
        String console = consoleUrl(baseUrl);
        if (console == null || url == null || !isLoopbackWeb(url)) {
            return false;
        }
        try {
            URI a = new URI(url.trim());
            URI b = new URI(console);
            return a.getScheme().equalsIgnoreCase(b.getScheme()) && a.getHost().equalsIgnoreCase(b.getHost()) && port(a) == port(b);
        } catch (URISyntaxException | RuntimeException e) {
            return false;
        }
    }

    private static boolean web(String scheme) {
        return scheme.equals("http") || scheme.equals("https") || scheme.equals("mailto");
    }

    /**
     * A navigation in the embedded console. A sub frame's own navigation (an HTML artifact, a plugin panel) stays inside the page: it
     * may load pages of this machine and its own inline content, never anything elsewhere, and it never opens the system browser. A
     * link with target=_top in a same-origin, non-sandboxed sub frame navigates the main frame instead; CEF reports that as a main-frame
     * navigation, so it is judged by the main-frame rule. The main frame stays on the configured console (scheme, host and port); a web
     * link elsewhere goes to the system browser only when the person clicked it. {@code file:} and every other scheme are refused.
     */
    public static Nav navigation(boolean mainFrame, boolean userGesture, String url, String consoleBase) {
        if (url == null || url.isBlank()) {
            return Nav.CANCEL;
        }
        String s = scheme(url);
        if (!mainFrame) {
            if (s.equals("http") || s.equals("https")) {
                return isLoopbackWeb(url) ? Nav.LOAD : Nav.CANCEL;
            }
            return s.equals("about") || s.equals("blob") || s.equals("data") ? Nav.LOAD : Nav.CANCEL;
        }
        if (onConsoleOrigin(url, consoleBase) || url.trim().equalsIgnoreCase("about:blank")) {
            return Nav.LOAD;
        }
        return userGesture && web(s) && (s.equals("mailto") || validUri(url)) ? Nav.EXTERNAL : Nav.CANCEL;
    }

    /** A new window (target=_blank, window.open): never from a sub frame, never without the person's click; a console page loads in place. */
    public static Nav popup(boolean mainFrame, boolean userGesture, String url, String consoleBase) {
        if (!mainFrame || !userGesture || url == null || url.isBlank()) {
            return Nav.CANCEL;
        }
        if (onConsoleOrigin(url, consoleBase)) {
            return Nav.LOAD;
        }
        String s = scheme(url);
        return web(s) && (s.equals("mailto") || validUri(url)) ? Nav.EXTERNAL : Nav.CANCEL;
    }

    /** Whether the last click in the console (epoch ms, 0 = none yet) is recent enough to count as the person's gesture. */
    public static boolean recentGesture(long lastInputMs, long nowMs) {
        return lastInputMs > 0 && nowMs >= lastInputMs && nowMs - lastInputMs <= GESTURE_MS;
    }

    /**
     * The person's own click in the console, as the plugin saw it. Only a mouse press counts (a key press does not), and one click lets at
     * most one outside page open: CEF's userGesture alone is a transient activation the page may reuse for up to 5 s.
     */
    public static final class Gesture {
        private long last;

        /** An AWT input event inside the console (its id and time, epoch ms). */
        public synchronized void input(int awtEventId, long nowMs) {
            if (awtEventId == java.awt.event.MouseEvent.MOUSE_PRESSED) {
                last = nowMs;
            }
        }

        synchronized boolean recent(long nowMs) {
            return recentGesture(last, nowMs);
        }

        synchronized boolean consume(long nowMs) {
            boolean ok = recentGesture(last, nowMs);
            if (ok) {
                last = 0;
            }
            return ok;
        }
    }

    /** A navigation as {@link #navigation(boolean, boolean, String, String)}; an outside page also needs (and uses up) the person's click. */
    public static Nav navigation(boolean mainFrame, boolean userGesture, String url, String consoleBase, Gesture gesture, long nowMs) {
        Nav nav = navigation(mainFrame, userGesture, url, consoleBase);
        return nav == Nav.EXTERNAL && !gesture.consume(nowMs) ? Nav.CANCEL : nav;
    }

    /** A new window as {@link #popup(boolean, boolean, String, String)}, gated by the person's own click, which an outside page uses up. */
    public static Nav popup(boolean mainFrame, String url, String consoleBase, Gesture gesture, long nowMs) {
        Nav nav = popup(mainFrame, gesture.recent(nowMs), url, consoleBase);
        if (nav == Nav.EXTERNAL) {
            gesture.consume(nowMs);
        }
        return nav;
    }

    private static boolean validUri(String url) {
        try {
            URI u = new URI(url.trim());
            return u.getHost() != null && u.getRawUserInfo() == null;
        } catch (URISyntaxException e) {
            return false;
        }
    }

    /** What may stand in the log for an address: scheme and host only (a path or query can carry a token or a file name). */
    public static String forLog(String url) {
        String s = scheme(url);
        if (s.isEmpty()) {
            return "(no address)";
        }
        try {
            URI u = new URI(url.trim());
            return u.getHost() == null ? s + ":" : s + "://" + u.getHost();
        } catch (URISyntaxException e) {
            return s + ":";
        }
    }

    /** Why the console is not shown inside the IDE for this configured address, or null when it is. */
    public static String notEmbeddedReason(String baseUrl) {
        if (consoleUrl(baseUrl) != null) {
            return null;
        }
        String b = baseUrl == null ? "" : baseUrl.trim();
        if (b.isEmpty()) {
            return "No console address is set (Settings | Tools | CorvinOS Chat).";
        }
        String s = scheme(b);
        if (s.equals("https") && isLoopbackWeb(b)) {
            return "The console address uses https. Inside the IDE only the plain http address of this machine is shown"
                    + " (the local console serves http), so the console opens in the browser.";
        }
        if ((s.equals("http") || s.equals("https")) && validUri(b)) {
            return "The console address is not on this machine, so the console opens in the browser.";
        }
        return "The console address in the settings is not a valid http address (Settings | Tools | CorvinOS Chat).";
    }

    /** A colour as the {@code #rrggbb} string the page's theme mapping reads; each part is clamped to 0..255. */
    public static String hex(int r, int g, int b) {
        return String.format(Locale.ROOT, "#%02x%02x%02x", Math.max(0, Math.min(255, r)), Math.max(0, Math.min(255, g)), Math.max(0, Math.min(255, b)));
    }

    /** "#ffffff" or "#000000", whichever is easier to read on the given colour (relative luminance, WCAG weights). */
    public static String readableOn(int r, int g, int b) {
        double lum = 0.2126 * r / 255.0 + 0.7152 * g / 255.0 + 0.0722 * b / 255.0;
        return lum > 0.5 ? "#000000" : "#ffffff";
    }

    private static String quote(String v) {
        StringBuilder q = new StringBuilder("\"");
        for (char c : v.toCharArray()) {
            if (c == '"' || c == '\\') {
                q.append('\\');
            }
            q.append(c < 0x20 ? ' ' : c);
        }
        return q.append('"').toString();
    }

    /**
     * The script that puts the IDE's colours on the console page: the shared theme mapping (console-theme.js) first, then
     * {@code CorvinConsoleTheme.apply(document, ide)}. Colours are written as JS string literals, never concatenated raw.
     */
    public static String themeScript(String themeJs, java.util.Map<String, String> ide) {
        StringBuilder o = new StringBuilder("{");
        for (var e : new java.util.TreeMap<>(ide).entrySet()) {
            if (!e.getKey().matches("[A-Za-z]{1,30}") || e.getValue() == null) {
                continue;
            }
            if (o.length() > 1) {
                o.append(',');
            }
            o.append(e.getKey()).append(':').append(quote(e.getValue()));
        }
        o.append('}');
        return "(function(){try{" + themeJs + "\n;if(window.CorvinConsoleTheme){window.CorvinConsoleTheme.apply(document," + o + ");}}catch(e){}})();";
    }
}
