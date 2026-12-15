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

    /** state: ready | ui_unavailable | down. */
    public record Verdict(String state, String kind, int status, String reason, String next) {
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
            return o;
        }
    }

    private ConsoleReady() {
    }

    private static Verdict v(String state, String kind, int status, String reason, String next) {
        return new Verdict(state, kind, status, reason, next);
    }

    /** null status = no answer (refused, timed out). gateway / page are null when they were not asked. */
    public static Verdict classify(Integer health, Integer gateway, Integer page, String pageContentType) {
        if (health != null && health == 200) {
            String type = pageContentType == null ? "" : pageContentType.toLowerCase(Locale.ROOT);
            if (page != null && page == 200 && type.matches("^text/html(?:[;\\s].*)?$")) {
                return v("ready", "ready", 200, "", "");
            }
            if (page == null) {
                return v("ui_unavailable", "page_unreachable", 0, WHAT + " The page /console/ did not answer in time.", "Press Retry. If it stays this way, restart the console.");
            }
            if (page == 200) {
                String shown = type.isEmpty() ? "no content type" : type.split(";")[0];
                return v("ui_unavailable", "page_wrong_type", 200, WHAT + " /console/ answered, but not with a web page (" + shown + ").",
                        "Another program may be using this address. Check the console address in the settings, then press Retry.");
            }
            if (page == 503) {
                return v("ui_unavailable", "build_failed", 503, WHAT + " The console started without its built web interface (HTTP 503, \"build failed\").",
                        "Rebuild the web interface (scripts/console-deploy.sh in the CorvinOS folder), restart the console, then press Retry.");
            }
            if (page == 404) {
                return v("ui_unavailable", "page_missing", 404, WHAT + " /console/ answered \"Not Found\" (HTTP 404): the console runs in API-only mode, or its web interface is not mounted.",
                        "Restart the console without API-only mode, then press Retry.");
            }
            return v("ui_unavailable", "page_error", page, WHAT + " /console/ answered HTTP " + page + ".",
                    "Restart the console, then press Retry. The journal says why: journalctl --user -u corvin-webui.");
        }
        if (health != null && gateway != null && gateway == 200) {
            return v("ui_unavailable", "not_mounted", health, "The CorvinOS gateway answers, but the console is not loaded (the console's own health check answered HTTP " + health
                    + "). A console that failed to import is left out of the gateway.",
                    "Look for the reason: journalctl --user -u corvin-webui | grep 'failed to import'. Fix it, restart the console, then press Retry.");
        }
        return v("down", health == null ? "unreachable" : "not_a_console", health == null ? 0 : health, "", "");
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
        String b = base.replaceAll("/+$", "");
        Answer health = ask(http, b + "/v1/console/healthz", PROBE_TIMEOUT_MS);
        if (health.status() != null && health.status() == 200) {
            Answer page = ask(http, b + "/console/", PROBE_TIMEOUT_MS);
            return classify(200, null, page.status(), page.type());
        }
        if (health.status() == null) {
            return classify(null, null, null, "");
        }
        Answer gateway = ask(http, b + "/healthz", PROBE_TIMEOUT_MS);
        return classify(health.status(), gateway.status(), null, "");
    }

    /** A client for the probe: HTTP/1.1, redirects followed, no proxy (the console is on this computer). */
    public static HttpClient client() {
        return HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(2))
                .followRedirects(HttpClient.Redirect.NORMAL).proxy(HttpClient.Builder.NO_PROXY).build();
    }
}
