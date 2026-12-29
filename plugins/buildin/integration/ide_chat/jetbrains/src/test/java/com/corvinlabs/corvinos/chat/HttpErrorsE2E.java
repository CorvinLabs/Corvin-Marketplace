package com.corvinlabs.corvinos.chat;

import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

/**
 * Review round 5: the Java client against a REAL fake console (the JDK's HttpServer on a free loopback port) that logs the chat in and
 * then answers with HTTP errors or garbage. The codes must be the Node client's (tests/setup-sequence.test.mjs runs the same cases):
 * http_<status> for an HTTP error, bad_answer for an unreadable answer, and CorvinSetup.errorKindOf must read all of them as "api" -
 * a running console's 500 is never "the console did not come up".
 */
public final class HttpErrorsE2E {
    private static int failures;

    private static void check(boolean ok, String what) {
        System.out.println((ok ? "PASS " : "FAIL ") + what);
        if (!ok) {
            failures++;
        }
    }

    private static String createBody;

    private static HttpServer fake(int whoami, String whoamiBody, int list, int create) throws IOException {
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        s.createContext("/", ex -> {
            String path = ex.getRequestURI().getPath();
            int status;
            String body;
            if (path.startsWith("/v1/console/auth/local-login")) {
                ex.getResponseHeaders().add("Set-Cookie", "corvin_console_sid=abc; Path=/");
                ex.getResponseHeaders().add("Location", "/");
                status = 302;
                body = "";
            } else if (path.startsWith("/v1/console/auth/whoami")) {
                status = whoami;
                body = whoamiBody != null ? whoamiBody : whoami == 200 ? "{\"csrf_token\":\"t\",\"tenant_id\":\"_default\"}" : "{\"detail\":\"Internal Server Error\"}";
            } else if (path.startsWith("/v1/console/chat/sessions") && "GET".equals(ex.getRequestMethod())) {
                status = list;
                body = list == 200 ? "{\"sessions\":[]}" : "{\"detail\":\"Service Unavailable\"}";
            } else if (path.startsWith("/v1/console/chat/sessions")) {
                status = create;
                body = create == 200 ? (createBody != null ? createBody : "not json") : "{\"detail\":\"Service Unavailable\"}";
            } else {
                status = 404;
                body = "{\"detail\":\"nope\"}";
            }
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(status, b.length == 0 ? -1 : b.length);
            if (b.length > 0) {
                try (OutputStream o = ex.getResponseBody()) {
                    o.write(b);
                }
            }
            ex.close();
        });
        s.start();
        return s;
    }

    private interface Call {
        void run(CorvinClient c) throws CorvinClient.CorvinException;
    }

    private static void expect(String what, int whoami, String whoamiBody, int list, int create, Call call, String wantCode) throws Exception {
        HttpServer s = fake(whoami, whoamiBody, list, create);
        try {
            CorvinClient c = new CorvinClient("http://127.0.0.1:" + s.getAddress().getPort());
            String code = null;
            int status = 0;
            try {
                call.run(c);
            } catch (CorvinClient.CorvinException e) {
                code = e.code;
                status = e.status;
            } catch (RuntimeException e) {
                code = "crash " + e.getClass().getSimpleName();
            }
            check(wantCode.equals(code), what + ": code " + code + " (want " + wantCode + ")");
            check("api".equals(CorvinSetup.errorKindOf(code, status)), what + ": the view's kind is api");
        } finally {
            s.stop(0);
        }
    }


    /** A console for the voice claim: {@code knowsClaim} false answers 422 to turn_id/origin like a console that predates ADR-2349. */
    private static HttpServer voiceConsole(boolean knowsClaim, boolean refuse, java.util.List<String> seen) throws IOException {
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        s.createContext("/", ex -> {
            String path = ex.getRequestURI().getPath();
            int status = 404;
            byte[] b = "{\"detail\":\"nope\"}".getBytes(StandardCharsets.UTF_8);
            String type = "application/json";
            if (path.startsWith("/v1/console/auth/local-login")) {
                ex.getResponseHeaders().add("Set-Cookie", "corvin_console_sid=abc; Path=/");
                ex.getResponseHeaders().add("Location", "/");
                status = 302;
                b = new byte[0];
            } else if (path.startsWith("/v1/console/auth/whoami")) {
                status = 200;
                b = "{\"csrf_token\":\"t\",\"tenant_id\":\"_default\"}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/v1/console/voice/tts")) {
                String body = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                seen.add(body);
                boolean claimed = body.contains("turn_id") || body.contains("origin");
                if (claimed && !knowsClaim) {
                    status = 422;
                    b = "{\"detail\":[{\"type\":\"extra_forbidden\"}]}".getBytes(StandardCharsets.UTF_8);
                } else if (claimed && refuse) {
                    ex.getResponseHeaders().add("X-Corvin-Voice-Owner", "other");
                    status = 204;
                    b = new byte[0];
                } else {
                    status = 200;
                    type = "audio/ogg";
                    b = new byte[]{1, 2, 3};
                }
            }
            ex.getResponseHeaders().add("Content-Type", type);
            ex.sendResponseHeaders(status, b.length == 0 ? -1 : b.length);
            if (b.length > 0) {
                try (OutputStream o = ex.getResponseBody()) {
                    o.write(b);
                }
            }
            ex.close();
        });
        s.start();
        return s;
    }

    private static void voiceClaim() throws Exception {
        java.util.List<String> seen = new java.util.concurrent.CopyOnWriteArrayList<>();
        HttpServer old = voiceConsole(false, false, seen);
        try {
            CorvinClient c = new CorvinClient("http://127.0.0.1:" + old.getAddress().getPort());
            c.login();
            CorvinClient.Audio a = c.tts("hello", "en", "abc123", "t-1", true);
            check(a != null && a.data.length == 3, "voice claim: a console that predates it (422) still plays the summary");
            check(seen.size() == 2 && seen.get(0).contains("turn_id") && !seen.get(1).contains("turn_id"), "voice claim: one retry without the fields (" + seen + ")");
            c.tts("again", "en", "abc123", "t-2", true);
            check(seen.size() == 3 && !seen.get(2).contains("turn_id"), "voice claim: the next turn does not send the fields again");
        } finally {
            old.stop(0);
        }
        seen.clear();
        HttpServer fresh = voiceConsole(true, true, seen);
        try {
            CorvinClient c = new CorvinClient("http://127.0.0.1:" + fresh.getAddress().getPort());
            c.login();
            check(c.tts("hello", "en", "abc123", "t-1", false) == null && seen.size() == 1, "voice claim: a refused claim (204, owner other) is silence, no retry");
        } finally {
            fresh.stop(0);
        }
    }

    public static void main(String[] args) throws Exception {
        voiceClaim();
        Call loginList = c -> {
            c.login();
            c.listSessions();
        };
        expect("sessions answer 500", 200, null, 500, 200, loginList, "http_500");
        expect("sessions answer 503", 200, null, 503, 200, loginList, "http_503");
        expect("whoami answers 500", 500, null, 200, 200, loginList, "http_500");
        expect("whoami answers garbage", 200, "<html>", 200, 200, loginList, "bad_answer");
        Call create = c -> {
            c.login();
            c.createSession("t");
        };
        expect("creating a chat answers 503", 200, null, 200, 503, create, "http_503");
        expect("creating a chat answers garbage", 200, null, 200, 200, create, "bad_answer");
        // review round 6: answers of the wrong shape (the reviewer's table). Node gives the same codes (tests/setup-sequence.test.mjs).
        for (String b : new String[]{"{\"session\":{}}", "{\"session\":null}", "{\"session\":{\"sid\":null}}", "{\"session\":\"x\"}"}) {
            createBody = b;
            expect("creating a chat answers " + b, 200, null, 200, 200, create, "bad_answer");
        }
        createBody = null;
        expect("whoami answers {\"csrf_token\":null}", 200, "{\"csrf_token\":null}", 200, 200, loginList, "login_failed");
        HttpServer s = fake(200, "{\"csrf_token\":\"t\",\"tenant_id\":null}", 200, 200);
        try {
            CorvinClient c = new CorvinClient("http://127.0.0.1:" + s.getAddress().getPort());
            String err = null;
            try {
                c.login();
                c.listSessions();
            } catch (CorvinClient.CorvinException | RuntimeException e) {
                err = e.getClass().getSimpleName() + ": " + e.getMessage();
            }
            check(err == null, "whoami answers {\"csrf_token\":\"t\",\"tenant_id\":null}: logs in normally (" + err + ")");
        } finally {
            s.stop(0);
        }
        check("api".equals(CorvinSetup.errorKindOf(null, 502)) && "unreachable".equals(CorvinSetup.errorKindOf(null, 0)),
                "errorKindOf: an error with an HTTP status but no code is api, without either unreachable");
        System.out.println(failures == 0 ? "HttpErrorsE2E: all passed" : "HttpErrorsE2E: " + failures + " failed");
        System.exit(failures == 0 ? 0 : 1);
    }
}
