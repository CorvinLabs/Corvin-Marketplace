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
