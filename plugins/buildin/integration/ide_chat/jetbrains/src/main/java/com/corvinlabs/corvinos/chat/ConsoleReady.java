package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonObject;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Locale;

/**
 * Is the CorvinOS console REALLY there? The same decision and the same sentences as shared/client/console-ready.mjs (tests/print-console-ready.mjs
 * and PrintConsoleReady diff them byte for byte in jetbrains/test.sh). "Ready" = /v1/console/healthz is 200 AND GET /console/ is 200 text/html.
 * A console that answers its health check but not its page (API-only mode, a 503 "build failed" page, a console that failed to import and
 * left only the gateway's /healthz) is "ui_unavailable" with the reason and the next step; nothing answering is "down".
 */
public final class ConsoleReady {
    public static final int PROBE_TIMEOUT_MS = 2500;
    private static final String WHAT = "The console answers, but its web interface is not available.";

    // What the Repair CorvinOS action does (mirrors REPAIR in console-ready.mjs).
    private static final String REPAIR = "Press Repair CorvinOS: it runs the CorvinOS installer again in repair mode, which rebuilds what is broken (the web interface too) and restarts the console; your data is kept.";
    /** The verdicts a repair run can fix (mirrors REPAIRABLE). */
    public static final java.util.List<String> REPAIRABLE = java.util.List.of("build_failed", "page_missing", "page_error", "not_mounted");

    /** state: ready | ui_unavailable | down; repair = offer the Repair CorvinOS action for this verdict. */
    public record Verdict(String state, String kind, int status, String reason, String next, boolean repair) {
        public boolean ready() {
            return "ready".equals(state);
        }

        public boolean unavailable() {
            return "ui_unavailable".equals(state);
        }

        /** The facts the chat view receives (state.consoleUi). */
        public JsonObject toJson() {
            JsonObject o = new JsonObject();
            o.addProperty("state", state);
            o.addProperty("kind", kind);
            o.addProperty("status", status);
            o.addProperty("reason", reason);
            o.addProperty("next", next);
            o.addProperty("repair", repair);
            return o;
        }
    }

    private ConsoleReady() {
    }

    /** This computer as console-ready.mjs names platforms: "win32", "darwin" or "linux". */
    public static String platform() {
        String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
        return os.contains("win") ? "win32" : os.contains("mac") ? "darwin" : "linux";
    }

    private static String repairCommand(String platform) {
        return "win32".equals(platform) ? "install.ps1 -Repair" : "sh install.sh --repair";
    }

    private static String logHint(String platform) {
        if ("linux".equals(platform)) {
            return " The journal says why: journalctl --user -u corvin-webui.";
        }
        if ("win32".equals(platform)) {
            return " Its error log says why: console-stderr.log in %TEMP%\\corvinos-install-<time> (when the installer started it).";
        }
        return "";
    }

    /** The next step without the Repair action; mirrors manualNext (platform-correct commands only). */
    private static String manualNext(String kind, String platform) {
        boolean win = "win32".equals(platform);
        return switch (kind) {
            case "build_failed" -> win
                    ? "Run the CorvinOS installer again in repair mode (" + repairCommand(platform) + " in the CorvinOS folder), then press Retry."
                    : "Rebuild the web interface (scripts/console-deploy.sh in the CorvinOS folder), restart the console, then press Retry.";
            case "page_missing" -> "Run the CorvinOS installer again in repair mode (" + repairCommand(platform)
                    + " in the CorvinOS folder), or restart the console without API-only mode; then press Retry.";
            case "page_error" -> "Restart the console, then press Retry." + logHint(platform);
            case "not_mounted" -> "linux".equals(platform)
                    ? "Look for the reason: journalctl --user -u corvin-webui | grep 'failed to import'. Fix it, restart the console, then press Retry."
                    : win
                    ? "Look for \"failed to import\" in the console's error log (console-stderr.log in %TEMP%\\corvinos-install-<time> when the installer started it). Fix it, restart the console, then press Retry."
                    : "Look for \"failed to import\" in the console's log. Fix it, restart the console, then press Retry.";
            default -> "";
        };
    }

    private static Verdict v(String state, String kind, int status, String reason, String next, String platform, boolean repair) {
        if (!"ui_unavailable".equals(state) || !REPAIRABLE.contains(kind)) {
            return new Verdict(state, kind, status, reason, next, false);
        }
        String manual = manualNext(kind, platform);
        if (!repair) {
            return new Verdict(state, kind, status, reason, manual, false);
        }
        // build_failed / page_missing: the manual step IS a repair run; the others keep the manual step as the fallback
        String after = "page_missing".equals(kind) ? " A console started in API-only mode needs a restart without it instead."
                : "build_failed".equals(kind) ? "" : " If it stays this way: " + manual;
        return new Verdict(state, kind, status, reason, REPAIR + after, true);
    }

    /** null status = no answer (refused, timed out). gateway / page are null when they were not asked. This computer, no Repair action. */
    public static Verdict classify(Integer health, Integer gateway, Integer page, String pageContentType) {
        return classify(health, gateway, page, pageContentType, platform(), false);
    }

    /**
     * Mirrors classifyConsole: {@code platform} ("linux", "darwin", "win32") chooses the commands the next step names (never a .sh script
     * or journalctl on Windows); {@code repair} = the host can offer Repair CorvinOS (its install folder holds a CorvinOS checkout).
     */
    public static Verdict classify(Integer health, Integer gateway, Integer page, String pageContentType, String platform, boolean repair) {
        String pl = platform;
        boolean r = repair;
        if (health != null && health == 200) {
            String type = pageContentType == null ? "" : pageContentType.toLowerCase(Locale.ROOT);
            if (page != null && page == 200 && type.matches("^text/html(?:[;\\s].*)?$")) {
                return v("ready", "ready", 200, "", "", pl, r);
            }
            if (page == null) {
                return v("ui_unavailable", "page_unreachable", 0, WHAT + " The page /console/ did not answer in time.", "Press Retry. If it stays this way, restart the console.", pl, r);
            }
            if (page == 200) {
                String shown = type.isEmpty() ? "no content type" : type.split(";")[0];
                return v("ui_unavailable", "page_wrong_type", 200, WHAT + " /console/ answered, but not with a web page (" + shown + ").",
                        "Another program may be using this address. Check the console address in the settings, then press Retry.", pl, r);
            }
            if (page == 503) {
                return v("ui_unavailable", "build_failed", 503, WHAT + " The console started without its built web interface (HTTP 503, \"build failed\").", "", pl, r);
            }
            if (page == 404) {
                return v("ui_unavailable", "page_missing", 404, WHAT + " /console/ answered \"Not Found\" (HTTP 404): its web interface files are missing (an uninstall or a cleanup"
                        + " removed them while the console ran), the console runs in API-only mode, or its web interface is not mounted.", "", pl, r);
            }
            return v("ui_unavailable", "page_error", page, WHAT + " /console/ answered HTTP " + page + ".", "", pl, r);
        }
        if (health != null && gateway != null && gateway == 200) {
            return v("ui_unavailable", "not_mounted", health, "The CorvinOS gateway answers, but the console is not loaded (the console's own health check answered HTTP " + health
                    + "). A console that failed to import is left out of the gateway.", "", pl, r);
        }
        return v("down", health == null ? "unreachable" : "not_a_console", health == null ? 0 : health, "", "", pl, r);
    }

    private record Answer(Integer status, String type) {
    }

    private static Answer ask(HttpClient http, String url, int ms) throws InterruptedException {
        try {
            HttpResponse<Void> r = http.send(HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofMillis(ms)).GET().build(), HttpResponse.BodyHandlers.discarding());
            return new Answer(r.statusCode(), r.headers().firstValue("content-type").orElse(""));
        } catch (java.io.IOException | RuntimeException e) {
            return new Answer(null, "");
        }
    }

    /** Asks the console: /v1/console/healthz, then (200) /console/ with redirects followed, or (not 200) the gateway's /healthz. */
    public static Verdict probe(HttpClient http, String base) throws InterruptedException {
        return probe(http, base, platform(), false);
    }

    /** {@link #probe(HttpClient, String)} with the platform and whether the host can offer Repair CorvinOS (see classify). */
    public static Verdict probe(HttpClient http, String base, String platform, boolean repair) throws InterruptedException {
        String b = base.replaceAll("/+$", "");
        Answer health = ask(http, b + "/v1/console/healthz", PROBE_TIMEOUT_MS);
        if (health.status() != null && health.status() == 200) {
            Answer page = ask(http, b + "/console/", PROBE_TIMEOUT_MS);
            return classify(200, null, page.status(), page.type(), platform, repair);
        }
        if (health.status() == null) {
            return classify(null, null, null, "", platform, repair);
        }
        Answer gateway = ask(http, b + "/healthz", PROBE_TIMEOUT_MS);
        return classify(health.status(), gateway.status(), null, "", platform, repair);
    }

    /** A client for the probe: HTTP/1.1, redirects followed, no proxy (the console is on this computer). */
    public static HttpClient client() {
        return HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(2))
                .followRedirects(HttpClient.Redirect.NORMAL).proxy(HttpClient.Builder.NO_PROXY).build();
    }
}
