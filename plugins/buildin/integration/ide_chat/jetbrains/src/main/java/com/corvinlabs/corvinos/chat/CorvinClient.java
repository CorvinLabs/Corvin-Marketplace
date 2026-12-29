package com.corvinlabs.corvinos.chat;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Thin client for the CorvinOS console chat API, used by the JetBrains host. It
 * mirrors shared/client/corvin-client.mjs: no chat logic, only login, chats,
 * the streaming socket and audio transport. It depends on the JDK and Gson only.
 */
public final class CorvinClient {
    public static final String CLIENT_NAME = "CorvinOS-IDE-Chat";
    public static final String CLIENT_VERSION = "0.6.125";
    public static final int SELECTION_CHARS = 20_000;
    public static final int OPEN_FILES = 20;
    public static final int PROMPT_CHARS = 100_000;
    public static final int AUDIO_BYTES = 25 * 1024 * 1024;

    private static final String COOKIE = "corvin_console_sid";
    private static final Set<String> LOOPBACK = Set.of("127.0.0.1", "localhost", "::1", "[::1]");
    private static final Pattern SID = Pattern.compile("[A-Za-z0-9_-]{1,128}");
    private static final Pattern TURN = Pattern.compile("[A-Za-z0-9_:.-]{1,128}");
    private static final Pattern LANG = Pattern.compile("[a-zA-Z]{2,8}(-[a-zA-Z0-9]{1,8})*");

    public static class CorvinException extends Exception {
        public final int status;
        public final String code;
        /** The console's structured reason ({message, reason_class}) when it sent one, else null. */
        public final JsonObject detail;

        public CorvinException(String message, int status, String code, JsonObject detail) {
            super(message);
            this.status = status;
            this.code = code;
            this.detail = detail;
        }

        public CorvinException(String message, int status, String code) {
            this(message, status, code, null);
        }

        public CorvinException(String message) {
            this(message, 0, "");
        }
    }

    /** A 503 of a conditional read: the console has no answer YET; {@code retryAfter} is its raw Retry-After header (or null). */
    public static final class NotReady extends CorvinException {
        public final String retryAfter;

        public NotReady(String message, String retryAfter) {
            super(message, 503, "http_503");
            this.retryAfter = retryAfter;
        }
    }

    public static final class Audio {
        public final String mime;
        public final byte[] data;

        Audio(String mime, byte[] data) {
            this.mime = mime;
            this.data = data;
        }
    }

    private final String baseUrl;
    private final HttpClient http;
    private final Gson gson = new Gson();
    /** Cookie, CSRF token and tenant of one login, published together and never blanked. */
    private record Session(String cookie, String csrf, String tenant) {
    }

    private volatile Session session;
    /** Set when the console rejected the voice claim fields (it predates them): speak without them from then on. */
    private volatile boolean claimUnsupported;

    public CorvinClient(String baseUrl) throws CorvinException {
        this.baseUrl = validateBaseUrl(baseUrl);
        this.http = HttpClient.newBuilder()
                .version(HttpClient.Version.HTTP_1_1)
                .followRedirects(HttpClient.Redirect.NEVER)
                .connectTimeout(Duration.ofSeconds(5))
                .proxy(HttpClient.Builder.NO_PROXY)
                .build();
    }

    public String baseUrl() {
        return baseUrl;
    }

    public String tenant() {
        Session s = session;
        return s == null ? null : s.tenant();
    }

    /** Only a console on this machine is accepted: the console grants sessions to loopback peers only. */
    public static String validateBaseUrl(String raw) throws CorvinException {
        URI u;
        try {
            u = new URI(raw == null ? "" : raw.trim());
        } catch (URISyntaxException e) {
            throw new CorvinException("Invalid console URL: " + raw, 0, "bad_url");
        }
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) {
            throw new CorvinException("The console URL must use http or https", 0, "bad_url");
        }
        if (u.getRawUserInfo() != null) {
            throw new CorvinException("The console URL must not carry credentials", 0, "bad_url");
        }
        String host = u.getHost();
        if (host == null || !LOOPBACK.contains(host.toLowerCase(Locale.ROOT))) {
            throw new CorvinException("The console URL must point at this machine (127.0.0.1, localhost or ::1)", 0, "not_loopback");
        }
        return scheme + "://" + host + (u.getPort() > 0 ? ":" + u.getPort() : "");
    }

    public static String assertSid(String sid) throws CorvinException {
        if (sid == null || !SID.matcher(sid).matches()) {
            throw new CorvinException("Invalid chat id", 0, "bad_sid");
        }
        return sid;
    }

    /** Single-line field: no line breaks and no angle brackets, so it cannot close the context block. */
    private static String oneLine(String s, int max) {
        String t = s == null ? "" : s.replaceAll("[\\r\\n\\u2028\\u2029]+", " ").replace('<', '\u2039').replace('>', '\u203a');
        return t.length() > max ? t.substring(0, max) : t;
    }

    private static int longestBacktickRun(String s) {
        int best = 0;
        int run = 0;
        for (int i = 0; i < s.length(); i++) {
            if (s.charAt(i) == '`') {
                run++;
                best = Math.max(best, run);
            } else {
                run = 0;
            }
        }
        return best;
    }

    /**
     * Folds editor context into the prompt text, exactly like the VS Code host. The question always
     * arrives whole (up to the limit); the context shrinks to fit beside it: first the open-editors
     * list goes, then the selection is cut, then the context is left out.
     */
    public static String withContext(String prompt, String file, String language, String selection,
                                     String selectionRange, List<String> openFiles) {
        String text = prompt == null ? "" : prompt;
        // A console command must stay first in the text, or the console treats it as a question.
        if (text.stripLeading().startsWith("/")) {
            return text;
        }
        String question = text.length() > PROMPT_CHARS ? text.substring(0, PROMPT_CHARS) : text;
        int room = PROMPT_CHARS - question.length();
        String block = contextBlock(file, language, selection, selectionRange, openFiles, SELECTION_CHARS, true);
        if (block.length() > room) {
            block = contextBlock(file, language, selection, selectionRange, openFiles, SELECTION_CHARS, false);
        }
        if (block.length() > room && selection != null && !selection.isEmpty()) {
            String without = contextBlock(file, language, null, null, openFiles, 0, false);
            int fit = room - without.length() - 200;
            block = fit >= 200 ? contextBlock(file, language, selection, selectionRange, openFiles, fit, false) : without;
        }
        if (block.length() > room) {
            block = "";
        }
        return block + question;
    }

    private static String contextBlock(String file, String language, String selection, String selectionRange,
                                       List<String> openFiles, int selectionChars, boolean withOpenFiles) {
        List<String> parts = new ArrayList<>();
        if (file != null && !file.isEmpty()) {
            parts.add("Active file: " + oneLine(file, 500)
                    + (language != null && !language.isEmpty() ? " (" + oneLine(language, 40) + ")" : ""));
        }
        if (selection != null && !selection.isEmpty()) {
            String sel = selection;
            String note = "";
            if (sel.length() > selectionChars) {
                sel = sel.substring(0, selectionChars);
                note = " (truncated to " + selectionChars + " characters)";
            }
            String fence = "`".repeat(Math.max(3, longestBacktickRun(sel) + 1));
            String where = selectionRange != null && !selectionRange.isEmpty() ? " " + oneLine(selectionRange, 60) : "";
            parts.add("Selected text" + where + note + ":\n" + fence + oneLine(language, 40) + "\n" + sel + "\n" + fence);
        }
        if (withOpenFiles && openFiles != null && !openFiles.isEmpty()) {
            List<String> names = new ArrayList<>();
            for (String f : openFiles.subList(0, Math.min(OPEN_FILES, openFiles.size()))) {
                names.add(oneLine(f, 200));
            }
            parts.add("Open editors: " + String.join(", ", names));
        }
        return parts.isEmpty() ? "" : "<ide-context>\n" + String.join("\n", parts) + "\n</ide-context>\n\n";
    }

    private HttpRequest.Builder request(String path, String cookie) {
        // corvin-client.mjs (the VS Code port) sends the byte-identical User-Agent, so the
        // console cannot tell the two plugins apart from that alone - this header is what
        // the stats page's per-IDE adoption numbers (corvin-labs.com/stats) are keyed on.
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(baseUrl + path))
                .timeout(Duration.ofSeconds(120))
                .header("User-Agent", CLIENT_NAME + "/" + CLIENT_VERSION)
                .header("X-Corvin-IDE-Kind", "jetbrains");
        if (cookie != null) {
            b.header("Cookie", COOKIE + "=" + cookie);
        }
        return b;
    }

    private static final String PID = "[a-z0-9][a-z0-9-]{0,27}";
    private static final List<Object[]> API_ALLOW = List.of(
            new Object[]{"GET", Pattern.compile("^/v1/console/projects$")},
            new Object[]{"GET", Pattern.compile("^/v1/console/projects/templates$")},
            new Object[]{"GET", Pattern.compile("^/v1/console/projects/" + PID + "$")},
            new Object[]{"GET", Pattern.compile("^/v1/console/projects/" + PID + "/health$")},
            new Object[]{"GET", Pattern.compile("^/v1/console/voice/status$")},
            new Object[]{"GET", Pattern.compile("^/v1/console/setup/status$")},
            new Object[]{"POST", Pattern.compile("^/v1/console/projects/plan$")},
            new Object[]{"POST", Pattern.compile("^/v1/console/projects$")},
            new Object[]{"POST", Pattern.compile("^/v1/console/projects/adopt$")},
            new Object[]{"POST", Pattern.compile("^/v1/console/projects/" + PID + "/repair$")},
            new Object[]{"PUT", Pattern.compile("^/v1/console/projects/" + PID + "/features$")},
            new Object[]{"PUT", Pattern.compile("^/v1/console/projects/" + PID + "/settings$")},
            // the workbench views (plugin ADR-0006): one project's board, knowledge graph and one entity, read-only
            new Object[]{"GET", Pattern.compile("^/v1/console/task-tracking/items\\?scope=project:" + PID + "$")},
            new Object[]{"GET", Pattern.compile("^/v1/console/plugins/corvin-knowledge/graph\\?project=" + PID + "$")},
            new Object[]{"GET", Pattern.compile("^/v1/console/plugins/corvin-knowledge/doc/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\\?project=" + PID + "$")},
            // IDE navigation (Corvin-Knowledge ADR-2352 decision 7): one knowledge base's anchor index and the tenant's repo map, read-only.
            // The same two rules as the JavaScript list in shared/client/corvin-client.mjs; the repo map's PUT is never relayed.
            new Object[]{"GET", Pattern.compile("^/v1/console/plugins/corvin-knowledge/anchors\\?project=" + PID + "$")},
            new Object[]{"GET", Pattern.compile("^/v1/console/plugins/corvin-knowledge/ide-nav/repos$")},
            // line-level anchors (ADR-2355): the rows of ONE file or of ONE entry, read-only - the same shape as API_ALLOW in corvin-client.mjs
            new Object[]{"GET", Pattern.compile("^/v1/console/plugins/corvin-knowledge/code-anchors\\?project=" + PID
                    + "&(?:repo=[A-Za-z0-9][A-Za-z0-9._-]{0,99}&path=[A-Za-z0-9._~%-]{1,3072}|entity=[A-Za-z0-9._%-]{1,200})$")},
            // the task views (plugin ADR-0007), all read-only: team, one week of work, one card's history, the console's runs
            new Object[]{"GET", Pattern.compile("^/v1/console/task-tracking/team/members\\?scope=project:" + PID + "$")},
            new Object[]{"GET", Pattern.compile("^/v1/console/task-tracking/kb/week\\?(?:week=\\d{4}-W\\d{2}&)?scope=project:" + PID + "(?:&week=\\d{4}-W\\d{2})?$")},
            new Object[]{"GET", Pattern.compile("^/v1/console/task-tracking/items/[A-Za-z0-9][A-Za-z0-9._:-]{0,79}/kb-history$")},
            new Object[]{"GET", Pattern.compile("^/v1/console/initiatives/tasks(?:\\?(?:types=[a-z_,]{0,200}|finished_limit=\\d{1,4}|finished_since=\\d{1,12}(?:\\.\\d+)?)"
                    + "(?:&(?:types=[a-z_,]{0,200}|finished_limit=\\d{1,4}|finished_since=\\d{1,12}(?:\\.\\d+)?)){0,2})?$")});

    /**
     * The only console calls the chat view may make through the host: reading templates, projects and
     * readiness, and setting up a project. No deletes, no commits of the person's own files, no chats.
     */
    public static boolean isAllowedApi(String method, String path) {
        if (method == null || path == null) {
            return false;
        }
        for (Object[] rule : API_ALLOW) {
            if (rule[0].equals(method) && ((Pattern) rule[1]).matcher(path).matches()) {
                return true;
            }
        }
        return false;
    }

    /** A call the chat view asked for. Refuses anything outside the allowlist. */
    public JsonElement api(String method, String path, JsonElement body) throws CorvinException {
        if (!isAllowedApi(method, path)) {
            throw new CorvinException("Not allowed: " + method + " " + path, 0, "not_allowed");
        }
        return send(method, path, body, true);
    }

    private static String realPath(String p) {
        try {
            return java.nio.file.Path.of(p).toRealPath().toString();
        } catch (IOException | RuntimeException e) {
            return p;
        }
    }

    /** The Corvin project registered at a folder, or null. Paths are compared after resolving links. */
    public JsonObject projectAt(String folder) throws CorvinException {
        String want = realPath(folder);
        JsonElement d = send("GET", "/v1/console/projects", null, true);
        if (d.isJsonObject() && d.getAsJsonObject().has("projects") && d.getAsJsonObject().get("projects").isJsonArray()) {
            for (JsonElement e : d.getAsJsonObject().getAsJsonArray("projects")) {
                if (e.isJsonObject() && e.getAsJsonObject().has("path") && e.getAsJsonObject().get("path").isJsonPrimitive()
                        && realPath(e.getAsJsonObject().get("path").getAsString()).equals(want)) {
                    return e.getAsJsonObject();
                }
            }
        }
        return null;
    }

    /** Connects a chat to a project (the assistant then sees the project's rules and, with write access, its files). */
    public void attachProject(String projectId, String sid) throws CorvinException {
        if (projectId == null || !Pattern.compile("^" + PID + "$").matcher(projectId).matches()) {
            throw new CorvinException("Invalid project id", 0, "bad_project");
        }
        JsonObject body = new JsonObject();
        body.addProperty("session_id", assertSid(sid));
        send("POST", "/v1/console/projects/" + projectId + "/attach", body, true);
    }

    /** Cost and token-efficiency of one chat (console ADR-2324): the figures the cost chip shows. */
    public JsonObject chatEfficiency(String sid) throws CorvinException {
        JsonElement d = send("GET", "/v1/console/chat/sessions/" + assertSid(sid) + "/efficiency", null, true);
        return d.isJsonObject() ? d.getAsJsonObject() : new JsonObject();
    }

    /** Which project a chat works in: {project_id, title, ...}; project_id is absent or null when it has none. */
    public JsonObject chatAttachment(String sid) throws CorvinException {
        JsonElement d = send("GET", "/v1/console/projects/chat-attachment?session_id=" + assertSid(sid), null, true);
        return d.isJsonObject() ? d.getAsJsonObject() : new JsonObject();
    }

    /** The projects this tenant has (the person may attach any of them to a chat). */
    public List<JsonObject> listProjects() throws CorvinException {
        JsonElement d = send("GET", "/v1/console/projects", null, true);
        List<JsonObject> out = new ArrayList<>();
        if (d.isJsonObject() && d.getAsJsonObject().has("projects") && d.getAsJsonObject().get("projects").isJsonArray()) {
            for (JsonElement e : d.getAsJsonObject().getAsJsonArray("projects")) {
                if (e.isJsonObject() && e.getAsJsonObject().has("id") && e.getAsJsonObject().get("id").isJsonPrimitive()
                        && e.getAsJsonObject().get("id").getAsJsonPrimitive().isString()) {
                    out.add(e.getAsJsonObject());
                }
            }
        }
        return out;
    }

    /** Takes the project off a chat; the chat then runs without one. */
    public void detachProject(String sid) throws CorvinException {
        JsonObject body = new JsonObject();
        body.addProperty("session_id", assertSid(sid));
        send("POST", "/v1/console/projects/detach", body, true);
    }

    /**
     * What kind of failure a request that got no HTTP answer was: "timeout" (the console took too long: a connection error, not
     * "nothing runs here"), "tls" (the TLS handshake failed: an https:// address whose console speaks plain http, or a certificate) or "unreachable" (nothing
     * answers; this includes an http:// address whose console speaks https, which closes the connection without an HTTP answer).
     * The exception and its causes are walked. Mirrors transportCode in shared/client/corvin-client.mjs (PrintPlans compares them).
     */
    public static String transportCode(Throwable e) {
        // the same order as Node: refused / no route first, then TLS, then a console that took the connection and did not answer in
        // time; a connect that timed out is a connect that never happened ("unreachable"), as Node's ETIMEDOUT / UND_ERR_CONNECT_TIMEOUT
        int i = 0;
        for (Throwable x = e; x != null && i < 6; x = x.getCause(), i++) {
            if (x instanceof java.net.ConnectException || x instanceof java.net.http.HttpConnectTimeoutException
                    || x instanceof java.net.NoRouteToHostException || x instanceof java.net.UnknownHostException) {
                return "unreachable";
            }
        }
        i = 0;
        for (Throwable x = e; x != null && i < 6; x = x.getCause(), i++) {
            if (x instanceof javax.net.ssl.SSLException) {
                return "tls";
            }
        }
        i = 0;
        for (Throwable x = e; x != null && i < 6; x = x.getCause(), i++) {
            if (x instanceof java.net.http.HttpTimeoutException || x instanceof java.net.SocketTimeoutException) {
                return "timeout";
            }
        }
        return "unreachable";
    }

    private static CorvinException transportError(Throwable e, String where) {
        String code = transportCode(e);
        String why = e.getClass().getSimpleName();
        if ("timeout".equals(code)) {
            return new CorvinException("The CorvinOS console" + where + " did not answer in time (" + why + ").", 0, code);
        }
        if ("tls".equals(code)) {
            return new CorvinException("The console address" + where + " does not speak the expected protocol (" + why
                    + "). Check http:// or https:// in the address.", 0, code);
        }
        return new CorvinException("CorvinOS console not reachable" + where + " (" + why + ")", 0, code);
    }

    /** The string value of a field, or null when it is missing, null or not a string. */
    private static String stringOf(JsonObject o, String key) {
        JsonElement e = o == null ? null : o.get(key);
        return e != null && e.isJsonPrimitive() && e.getAsJsonPrimitive().isString() ? e.getAsString() : null;
    }

    /** Localhost auto-login: cookie from the 302, CSRF token from whoami. */
    public synchronized JsonObject login() throws CorvinException {
        HttpResponse<String> r;
        try {
            r = http.send(request("/v1/console/auth/local-login", null).GET().build(), HttpResponse.BodyHandlers.ofString());
        } catch (IOException e) {
            throw transportError(e, " at " + baseUrl);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new CorvinException("Interrupted", 0, "interrupted");
        }
        if (r.statusCode() == 403) {
            throw new CorvinException("The console refused the local login (CORVIN_LOCAL_AUTOLOGIN=0, or not a loopback address)", 403, "login_refused");
        }
        String sid = null;
        Pattern p = Pattern.compile("(?:^|[;,\\s])" + COOKIE + "=([^;]+)");
        for (String c : r.headers().allValues("set-cookie")) {
            Matcher m = p.matcher(" " + c);
            if (m.find()) {
                sid = m.group(1);
                break;
            }
        }
        if (sid == null) {
            throw new CorvinException("Login failed (HTTP " + r.statusCode() + "): no session cookie", r.statusCode(), "login_failed");
        }
        HttpResponse<byte[]> w = exchange(request("/v1/console/auth/whoami", sid).GET().build());
        // the same codes as the Node client: an HTTP error is http_<status>, an unreadable answer bad_answer, no CSRF token login_failed
        if (w.statusCode() < 200 || w.statusCode() > 299) {
            throw httpError("GET", "/v1/console/auth/whoami", w.statusCode(), w.body());
        }
        JsonElement parsed;
        String whoText = new String(w.body(), StandardCharsets.UTF_8).trim();
        try {
            parsed = JsonParser.parseString(whoText);
        } catch (RuntimeException e) {
            throw new CorvinException("The console returned an unreadable answer", w.statusCode(), "bad_answer");
        }
        // Gson reads leniently ("<html>" becomes a string); strict JSON (what Node's JSON.parse accepts) quotes every string
        if (parsed != null && parsed.isJsonPrimitive() && parsed.getAsJsonPrimitive().isString() && !whoText.startsWith("\"")) {
            throw new CorvinException("The console returned an unreadable answer", w.statusCode(), "bad_answer");
        }
        // The shape is checked, never assumed (a null or a number where a string belongs threw past every catch and left the chat at
        // "connecting"): a missing or non-string CSRF token is login_failed, as in Node; a tenant that is not a string is no tenant.
        JsonObject who = parsed != null && parsed.isJsonObject() ? parsed.getAsJsonObject() : new JsonObject();
        String csrf = stringOf(who, "csrf_token");
        if (csrf == null || csrf.isEmpty()) {
            throw new CorvinException("Login failed: no CSRF token", w.statusCode(), "login_failed");
        }
        session = new Session(sid, csrf, stringOf(who, "tenant_id"));
        return who;
    }

    private HttpResponse<byte[]> exchange(HttpRequest req) throws CorvinException {
        try {
            return http.send(req, HttpResponse.BodyHandlers.ofByteArray());
        } catch (IOException e) {
            throw transportError(e, "");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new CorvinException("Interrupted", 0, "interrupted");
        }
    }

    public boolean loggedIn() {
        return session != null;
    }

    /** A read with an entity tag: 304 (body null) when the console's copy still carries {@code etag}. */
    public record Conditional(int status, JsonElement body, String etag) {
    }

    /**
     * {@code GET path} with {@code If-None-Match: etag} (when given), for the anchor index (ADR-2352): the same allowlist as {@link #api},
     * the same login retry; a 304 is an answer, not an error.
     */
    public Conditional apiGetIfNoneMatch(String path, String etag) throws CorvinException {
        if (!isAllowedApi("GET", path)) {
            throw new CorvinException("Not allowed: GET " + path, 0, "not_allowed");
        }
        for (int attempt = 0; ; attempt++) {
            Session sess = session;
            if (sess == null) {
                login();
                sess = session;
            }
            HttpRequest.Builder b = request(path, sess.cookie()).GET();
            if (etag != null && etag.matches("\"[A-Za-z0-9._-]{1,80}\"")) {
                b.header("If-None-Match", etag);
            }
            HttpResponse<byte[]> r = exchange(b.build());
            if ((r.statusCode() == 401 || r.statusCode() == 403) && attempt == 0) {
                synchronized (this) {
                    if (session == sess) {
                        login();
                    }
                }
                continue;
            }
            String tag = r.headers().firstValue("etag").orElse(null);
            if (r.statusCode() == 304) {
                return new Conditional(304, null, tag == null ? etag : tag);
            }
            if (r.statusCode() == 503) {
                // "not ready yet" (the anchor index is being built, no cache): the caller retries once after Retry-After
                String ra = r.headers().firstValue("retry-after").orElse(null);
                CorvinException e = httpError("GET", path, r.statusCode(), r.body());
                throw new NotReady(e.getMessage(), ra == null ? null : (ra.length() > 64 ? ra.substring(0, 64) : ra));
            }
            if (r.statusCode() < 200 || r.statusCode() >= 300) {
                throw httpError("GET", path, r.statusCode(), r.body());
            }
            try {
                return new Conditional(r.statusCode(), JsonParser.parseString(new String(r.body(), StandardCharsets.UTF_8)), tag);
            } catch (RuntimeException e) {
                throw new CorvinException("The console returned an unreadable answer", 0, "bad_answer");
            }
        }
    }

    private HttpResponse<byte[]> raw(String method, String path, HttpRequest.BodyPublisher body, String contentType, boolean retry)
            throws CorvinException {
        return raw(method, path, body, contentType, retry, 120);
    }

    private HttpResponse<byte[]> raw(String method, String path, HttpRequest.BodyPublisher body, String contentType, boolean retry,
                                     int timeoutSeconds) throws CorvinException {
        Session sess = session;
        if (sess == null) {
            login();
            sess = session;
        }
        HttpRequest.Builder b = request(path, sess.cookie()).timeout(Duration.ofSeconds(timeoutSeconds))
                .method(method, body == null ? HttpRequest.BodyPublishers.noBody() : body);
        if (!method.equals("GET")) {
            b.header("x-csrf-token", sess.csrf());
        }
        if (contentType != null) {
            b.header("Content-Type", contentType);
        }
        HttpResponse<byte[]> r = exchange(b.build());
        if ((r.statusCode() == 401 || r.statusCode() == 403) && retry) {
            // Log in again unless another thread already replaced the session we used.
            synchronized (this) {
                if (session == sess) {
                    login();
                }
            }
            return raw(method, path, body, contentType, false, timeoutSeconds);
        }
        if (r.statusCode() < 200 || r.statusCode() >= 300) {
            throw httpError(method, path, r.statusCode(), r.body());
        }
        return r;
    }

    private static CorvinException httpError(String method, String path, int status, byte[] body) {
        String detail = "";
        JsonObject structured = null;
        try {
            JsonElement e = JsonParser.parseString(new String(body, StandardCharsets.UTF_8));
            if (e.isJsonObject() && e.getAsJsonObject().has("detail")) {
                JsonElement d = e.getAsJsonObject().get("detail");
                if (d.isJsonObject()) {
                    JsonObject o = d.getAsJsonObject();
                    structured = new JsonObject();
                    String msg = o.has("message") && o.get("message").isJsonPrimitive() ? o.get("message").getAsString() : "";
                    String rc = o.has("reason_class") && o.get("reason_class").isJsonPrimitive() ? o.get("reason_class").getAsString() : "";
                    structured.addProperty("message", msg.length() > 400 ? msg.substring(0, 400) : msg);
                    structured.addProperty("reason_class", rc.length() > 60 ? rc.substring(0, 60) : rc);
                    detail = msg;
                } else {
                    detail = d.isJsonPrimitive() ? d.getAsString() : d.toString();
                }
            }
        } catch (RuntimeException ignored) {
            // not JSON
        }
        if (detail.length() > 300) {
            detail = detail.substring(0, 300);
        }
        return new CorvinException(structured != null && !detail.isEmpty() ? detail
                : method + " " + path + " failed: HTTP " + status + (detail.isEmpty() ? "" : " (" + detail + ")"),
                status, "http_" + status, structured);
    }

    private JsonElement send(String method, String path, Object body, boolean retry) throws CorvinException {
        HttpRequest.BodyPublisher pub = body == null ? null : HttpRequest.BodyPublishers.ofString(gson.toJson(body), StandardCharsets.UTF_8);
        HttpResponse<byte[]> r = raw(method, path, pub, body == null ? null : "application/json", retry);
        if (r.statusCode() == 204 || r.body().length == 0) {
            return new JsonObject();
        }
        try {
            return JsonParser.parseString(new String(r.body(), StandardCharsets.UTF_8));
        } catch (RuntimeException e) {
            throw new CorvinException("The console returned an unreadable answer", 0, "bad_answer");
        }
    }

    public JsonArray listSessions() throws CorvinException {
        JsonElement d = send("GET", "/v1/console/chat/sessions", null, true);
        if (d.isJsonObject() && d.getAsJsonObject().has("sessions") && d.getAsJsonObject().get("sessions").isJsonArray()) {
            return d.getAsJsonObject().getAsJsonArray("sessions");
        }
        return new JsonArray();
    }

    public JsonObject createSession(String title) throws CorvinException {
        JsonObject body = new JsonObject();
        body.addProperty("title", title.length() > 120 ? title.substring(0, 120) : title);
        JsonElement d = send("POST", "/v1/console/chat/sessions", body, true);
        // {"session":{}}, {"session":null}, {"session":{"sid":null}}, {"session":"x"}: all bad_answer, as in Node, never an unchecked crash
        JsonElement se = d != null && d.isJsonObject() ? d.getAsJsonObject().get("session") : null;
        JsonObject s = se != null && se.isJsonObject() ? se.getAsJsonObject() : null;
        String newSid = s == null ? null : stringOf(s, "sid");
        if (newSid == null || !SID.matcher(newSid).matches()) {
            throw new CorvinException("The console returned no chat id", 0, "bad_answer");
        }
        return s;
    }

    public void deleteSession(String sid) throws CorvinException {
        send("DELETE", "/v1/console/chat/sessions/" + assertSid(sid), null, true);
    }

    public JsonArray turns(String sid) throws CorvinException {
        JsonElement d = send("GET", "/v1/console/chat/sessions/" + assertSid(sid) + "/turns?limit=500&voice_recaps=true", null, true);
        if (d.isJsonObject() && d.getAsJsonObject().has("turns") && d.getAsJsonObject().get("turns").isJsonArray()) {
            return d.getAsJsonObject().getAsJsonArray("turns");
        }
        return new JsonArray();
    }

    public JsonObject btw(String sid, String instruction) throws CorvinException {
        return btw(sid, instruction, null);
    }

    /** `clientId` (8-64 of [A-Za-z0-9_-]) names the note in `btw_flushed` / `btw_undelivered`. */
    public JsonObject btw(String sid, String instruction, String clientId) throws CorvinException {
        String t = instruction == null ? "" : instruction.trim();
        if (t.isEmpty()) {
            throw new CorvinException("Empty note");
        }
        JsonObject body = new JsonObject();
        body.addProperty("instruction", t.length() > 4000 ? t.substring(0, 4000) : t);
        body.addProperty("via", "text");
        if (clientId != null && clientId.matches("[A-Za-z0-9_-]{8,64}")) {
            body.addProperty("client_id", clientId);
        }
        JsonElement d = send("POST", "/v1/console/chat/sessions/" + assertSid(sid) + "/btw", body, true);
        return d.isJsonObject() ? d.getAsJsonObject() : new JsonObject();
    }

    /**
     * The sentence for a /btw answer, or null when there is nothing to say: only a status that is set and is neither "injected" nor
     * "queued" is reported, with its reason when the console gives one (as the VS Code host does). Never throws on an odd answer.
     */
    public static String btwNotice(JsonElement answer) {
        if (answer == null || !answer.isJsonObject()) {
            return null;
        }
        JsonObject r = answer.getAsJsonObject();
        String status = plain(r.get("status"));
        if (status == null || status.isEmpty() || status.equals("injected") || status.equals("queued")) {
            return null;
        }
        String reason = plain(r.get("reason"));
        return "Note not delivered (" + status + (reason == null || reason.isEmpty() ? "" : ": " + reason) + ").";
    }

    private static String plain(JsonElement e) {
        if (e == null || !e.isJsonPrimitive()) {
            return null;            // JSON null, an object or an array: not a status
        }
        String v = e.getAsString();
        return v.length() > 300 ? v.substring(0, 300) : v;
    }

    public String transcribe(byte[] audio, String mime, String lang) throws CorvinException {
        if (audio == null || audio.length == 0) {
            throw new CorvinException("No audio was recorded");
        }
        if (audio.length > AUDIO_BYTES) {
            throw new CorvinException("The recording is too long");
        }
        String boundary = "----corvin" + UUID.randomUUID().toString().replace("-", "");
        ByteArrayOutputStream out = new ByteArrayOutputStream(audio.length + 512);
        String head = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"speech.wav\"\r\n"
                + "Content-Type: " + mime + "\r\n\r\n";
        out.writeBytes(head.getBytes(StandardCharsets.UTF_8));
        out.writeBytes(audio);
        out.writeBytes("\r\n".getBytes(StandardCharsets.UTF_8));
        if (lang != null && lang.matches("[a-zA-Z]{2,8}")) {
            out.writeBytes(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"lang\"\r\n\r\n" + lang + "\r\n")
                    .getBytes(StandardCharsets.UTF_8));
        }
        out.writeBytes(("--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
        byte[] body = out.toByteArray();
        HttpResponse<byte[]> r = raw("POST", "/v1/console/voice/transcribe", HttpRequest.BodyPublishers.ofByteArray(body),
                "multipart/form-data; boundary=" + boundary, true);
        try {
            JsonObject o = JsonParser.parseString(new String(r.body(), StandardCharsets.UTF_8)).getAsJsonObject();
            return o.has("text") && !o.get("text").isJsonNull() ? o.get("text").getAsString() : "";
        } catch (RuntimeException e) {
            throw new CorvinException("The console returned an unreadable transcript", 0, "bad_answer");
        }
    }

    public Audio tts(String text, String lang, String sid) throws CorvinException {
        return tts(text, lang, sid, null, false);
    }

    /**
     * With a turn id (the console's {@code result.turn_id}) the console lets ONE client of the chat speak the turn (plugin ADR-0010):
     * the answer is {@code null} when another client speaks it - nothing was synthesised and this client stays silent.
     */
    public Audio tts(String text, String lang, String sid, String turnId, boolean origin) throws CorvinException {
        try {
            return ttsOnce(text, lang, sid, turnId, origin);
        } catch (CorvinException e) {
            // once more, like the VS Code host: a hiccup of the engine or the connection must not cost the summary. The claim is spent.
            boolean lost = "unreachable".equals(e.code);
            if (text == null || text.isBlank() || !(lost || e.status >= 500 || "bad_answer".equals(e.code))) {
                throw e;
            }
            if (lost && !origin) {
                return null;            // nobody knows whether the claim was granted: a watcher stays silent
            }
            try {
                Thread.sleep(600);
            } catch (InterruptedException i) {
                Thread.currentThread().interrupt();
                throw e;
            }
            return ttsOnce(text, lang, sid, null, true);
        }
    }

    private Audio ttsOnce(String text, String lang, String sid, String turnId, boolean origin) throws CorvinException {
        String t = text == null ? "" : text.trim();
        if (t.isEmpty()) {
            throw new CorvinException("Nothing to speak");
        }
        JsonObject body = new JsonObject();
        body.addProperty("text", t.length() > 50_000 ? t.substring(0, 50_000) : t);
        body.addProperty("lang", lang != null && LANG.matcher(lang).matches() ? lang : "de");
        // With the chat's id the console also keeps the audio in the chat, so the console shows a player for it.
        boolean named = sid != null && SID.matcher(sid).matches();
        if (named) {
            body.addProperty("sid", sid);
        }
        if (!origin && turnId != null && claimUnsupported) {
            return null;
        }
        HttpResponse<byte[]> r = null;
        boolean fellBack = false;
        if (named && !claimUnsupported && turnId != null && TURN.matcher(turnId).matches()) {
            JsonObject claimed = body.deepCopy();
            claimed.addProperty("turn_id", turnId);
            claimed.addProperty("origin", origin);
            try {
                r = raw("POST", "/v1/console/voice/tts",
                        HttpRequest.BodyPublishers.ofString(gson.toJson(claimed), StandardCharsets.UTF_8), "application/json", true);
            } catch (CorvinException e) {
                // A console that predates the claim rejects the unknown fields (HTTP 422, extra=forbid): speak without them, as
                // before, and remember it, so there is neither silence nor a rejected request per turn.
                if (e.status != 422) {
                    throw e;
                }
                if (!origin) {
                    return null;        // a watcher never speaks unasked: without claims two clients would
                }
                fellBack = true;
            }
        }
        if (r == null) {
            r = raw("POST", "/v1/console/voice/tts",
                    HttpRequest.BodyPublishers.ofString(gson.toJson(body), StandardCharsets.UTF_8), "application/json", true);
            claimUnsupported |= fellBack;   // only once the plain request worked: the claim fields were the problem
        }
        if (r.statusCode() == 204 && "other".equals(r.headers().firstValue("x-corvin-voice-owner").orElse(""))) {
            return null;
        }
        String mime = r.headers().firstValue("content-type").orElse("audio/mpeg").split(";")[0].trim();
        if (!mime.startsWith("audio/") || r.body().length == 0) {
            throw new CorvinException("The console returned no audio", 0, "bad_answer");
        }
        return new Audio(mime, r.body());
    }

    /** Opens the streaming socket. Text frames are reassembled and handed to onEvent as JSON objects. */
    public CompletableFuture<WebSocket> openSocket(String sid, Consumer<JsonObject> onEvent, Consumer<Integer> onClose)
            throws CorvinException {
        return open(sid, "stream", onEvent, onClose);
    }

    /** The voice call of one chat: microphone frames up, events with WAV audio down. */
    public CompletableFuture<WebSocket> openVoiceCall(String sid, Consumer<JsonObject> onEvent, Consumer<Integer> onClose)
            throws CorvinException {
        return open(sid, "voice-call", onEvent, onClose);
    }

    private CompletableFuture<WebSocket> open(String sid, String kind, Consumer<JsonObject> onEvent, Consumer<Integer> onClose)
            throws CorvinException {
        assertSid(sid);
        String ws = baseUrl.replaceFirst("^http", "ws") + "/v1/console/chat/sessions/" + sid + "/" + kind;
        WebSocket.Listener listener = new WebSocket.Listener() {
            private final StringBuilder buf = new StringBuilder();
            private volatile boolean closed;

            @Override
            public CompletionStage<?> onText(WebSocket socket, CharSequence data, boolean last) {
                buf.append(data);
                if (buf.length() > 32 * 1024 * 1024) {
                    buf.setLength(0);
                    socket.abort();
                    return null;
                }
                if (last) {
                    String s = buf.toString();
                    buf.setLength(0);
                    try {
                        JsonElement e = JsonParser.parseString(s);
                        if (e.isJsonObject() && e.getAsJsonObject().has("type")) {
                            onEvent.accept(e.getAsJsonObject());
                        }
                    } catch (RuntimeException ignored) {
                        // not an event
                    }
                }
                socket.request(1);
                return null;
            }

            @Override
            public CompletionStage<?> onClose(WebSocket socket, int statusCode, String reason) {
                if (!closed) {
                    closed = true;
                    onClose.accept(statusCode);
                }
                return null;
            }

            @Override
            public void onError(WebSocket socket, Throwable error) {
                if (!closed) {
                    closed = true;
                    onClose.accept(1006);
                }
            }
        };
        WebSocket.Builder b = http.newWebSocketBuilder()
                .connectTimeout(Duration.ofSeconds(10))
                .header("User-Agent", CLIENT_NAME + "/" + CLIENT_VERSION)
                .header("X-Corvin-IDE-Kind", "jetbrains");
        Session sess = session;
        if (sess != null) {
            b.header("Cookie", COOKIE + "=" + sess.cookie());
        }
        return b.buildAsync(URI.create(ws), listener);
    }

    // ---- attachments, media, tasks ------------------------------------------

    /** The console's own caps (attachments_common.py): 50 MB a file, 10 files a request. */
    public static final int ATTACH_BYTES = 50 * 1024 * 1024;
    public static final int ATTACH_FILES = 10;
    /** How much of a generated file the chat shows inline (it travels through the host as base64). */
    public static final int MEDIA_BYTES = 25 * 1024 * 1024;
    public static final String ATTACH_HEADER = "[Files in the session workdir — read them with the Read or Bash tool]";
    private static final Pattern WORKDIR_PATH = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._/-]{0,511}$");
    private static final Pattern TASK_ID = Pattern.compile("^[A-Za-z0-9_.:-]{1,128}$");
    private static final Pattern SAFE_MIME = Pattern.compile("^[\\w.+-]{1,60}/[\\w.+-]{1,60}$");
    private static final Pattern BAD_NAME_CHARS = Pattern.compile("[/\\\\\\x00-\\x1f\\u2028\\u2029]");

    /** A mime type that can stand in the attachment block: anything else (a newline, a space) would let a stored value write into the prompt. */
    public static String safeMime(String m) {
        return m != null && SAFE_MIME.matcher(m).matches() ? m : "application/octet-stream";
    }

    /** The path the console answers for a stored attachment: one name below attachments/, any language, no separators or control characters. */
    public static boolean isAttachmentPath(String p) {
        if (p == null || !p.startsWith("attachments/")) {
            return false;
        }
        String name = p.substring("attachments/".length());
        return name.length() >= 1 && name.length() <= 255 && !BAD_NAME_CHARS.matcher(name).find() && !name.equals(".") && !name.equals("..");
    }

    /** One file to upload. */
    public record Upload(String name, byte[] data, String mime) {
    }

    /** What the console stored for one upload. */
    public record Stored(String name, long size, String mime, String path) {
        public JsonObject toJson() {
            JsonObject o = new JsonObject();
            o.addProperty("name", name);
            o.addProperty("size", size);
            o.addProperty("mime", mime);
            o.addProperty("path", path);
            return o;
        }
    }

    /** A file of the chat's working folder. */
    public record Media(String mime, byte[] data) {
    }

    /** The block the console's chat page puts in front of a message with attachments; the server recognises exactly this shape. */
    public static String withAttachments(String text, List<Stored> attachments) {
        List<String> lines = new ArrayList<>();
        for (Stored a : attachments == null ? List.<Stored>of() : attachments) {
            if (a != null && isAttachmentPath(a.path())) {
                lines.add("- " + a.path() + " (" + String.format(Locale.ROOT, "%.1f", a.size() / 1024.0) + " KB, " + safeMime(a.mime()) + ")");
            }
        }
        String t = text == null ? "" : text;
        if (lines.isEmpty()) {
            return t;
        }
        String header = ATTACH_HEADER + "\n" + String.join("\n", lines);
        return t.isBlank() ? header : header + "\n\n" + t;
    }

    /** A folder's files as flat attachment names (``src/app.ts`` becomes ``src__app.ts``). */
    public static String flattenAttachmentName(String relativePath) {
        List<String> parts = new ArrayList<>();
        for (String p : (relativePath == null ? "" : relativePath).split("[\\\\/]+")) {
            if (!p.isEmpty()) {
                parts.add(p);
            }
        }
        return String.join("__", parts);
    }

    private static byte[] ascii(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }

    /**
     * Uploads files into the chat's working folder (POST /chat/sessions/{sid}/attachments, multipart, ten files a request).
     * The body has a known length (the console requires Content-Length, chunked encoding is refused). Returns what the console stored.
     */
    public List<Stored> uploadAttachments(String sid, List<Upload> files) throws CorvinException {
        assertSid(sid);
        if (files == null || files.isEmpty()) {
            throw new CorvinException("There is nothing to attach");
        }
        for (Upload f : files) {
            if (f.data() == null || f.data().length == 0) {
                throw new CorvinException((f.name() == null || f.name().isEmpty() ? "A file" : f.name()) + " is empty", 0, "empty");
            }
            if (f.data().length > ATTACH_BYTES) {
                throw new CorvinException(f.name() + " is larger than " + ATTACH_BYTES / 1024 / 1024 + " MB", 0, "too_large");
            }
        }
        List<Stored> stored = new ArrayList<>();
        for (int i = 0; i < files.size(); i += ATTACH_FILES) {
            List<Upload> batch = files.subList(i, Math.min(files.size(), i + ATTACH_FILES));
            String boundary = "----corvin" + UUID.randomUUID().toString().replace("-", "");
            List<byte[]> parts = new ArrayList<>();
            long length = 0;
            for (Upload f : batch) {
                String name = f.name().replace("\"", "%22").replace("\r", "%0D").replace("\n", "%0A");
                String mime = f.mime() == null || f.mime().isBlank() ? "application/octet-stream" : f.mime().replaceAll("[\\r\\n]", "");
                byte[] head = ascii("--" + boundary + "\r\nContent-Disposition: form-data; name=\"files\"; filename=\"" + name
                        + "\"\r\nContent-Type: " + mime + "\r\n\r\n");
                byte[] tail = ascii("\r\n");
                parts.add(head);
                parts.add(f.data());
                parts.add(tail);
                length += head.length + f.data().length + tail.length;
            }
            byte[] end = ascii("--" + boundary + "--\r\n");
            parts.add(end);
            length += end.length;
            HttpRequest.BodyPublisher pub = HttpRequest.BodyPublishers.fromPublisher(HttpRequest.BodyPublishers.ofByteArrays(parts), length);
            HttpResponse<byte[]> r = raw("POST", "/v1/console/chat/sessions/" + sid + "/attachments", pub,
                    "multipart/form-data; boundary=" + boundary, true, 180);
            try {
                JsonObject o = JsonParser.parseString(new String(r.body(), StandardCharsets.UTF_8)).getAsJsonObject();
                if (o.has("attachments") && o.get("attachments").isJsonArray()) {
                    for (JsonElement e : o.getAsJsonArray("attachments")) {
                        JsonObject a = e.getAsJsonObject();
                        if (a.has("path") && a.get("path").isJsonPrimitive()) {
                            stored.add(new Stored(a.has("name") ? a.get("name").getAsString() : "",
                                    a.has("size") ? a.get("size").getAsLong() : 0,
                                    a.has("mime") ? a.get("mime").getAsString() : "", a.get("path").getAsString()));
                        }
                    }
                }
            } catch (RuntimeException e) {
                throw new CorvinException("The console returned an unreadable answer", 0, "bad_answer");
            }
        }
        return stored;
    }

    /** A file the chat's working folder holds (a generated image, a recorded voice summary, an upload). */
    public Media workdirFile(String sid, String relPath, int maxBytes) throws CorvinException {
        HttpResponse<java.io.InputStream> r = workdirResponse(workdirPath(sid, relPath), true);
        try (java.io.InputStream in = r.body()) {
            long declared = r.headers().firstValueAsLong("content-length").orElse(-1);
            if (declared > maxBytes) {
                throw new CorvinException("This file is too large to show here", 0, "too_large");
            }
            byte[] data = in.readNBytes(maxBytes + 1);      // never reads more than the limit plus one byte
            if (data.length > maxBytes) {
                throw new CorvinException("This file is too large to show here", 0, "too_large");
            }
            String mime = r.headers().firstValue("content-type").orElse("application/octet-stream").split(";")[0].trim();
            return new Media(mime, data);
        } catch (IOException e) {
            throw new CorvinException("The file could not be read (" + e.getClass().getSimpleName() + ")");
        }
    }

    /**
     * Saves a file of the chat's working folder to {@code target}, streamed (never held in memory whole). It is written to a temporary
     * file next to the target first and moved over it only when complete, so a stopped, failed or too large download leaves the target
     * as it was and no partial file behind. {@code cancelled} is asked between pieces and every 100 ms while a read waits (the stream is closed then). Returns the number of bytes written.
     */
    public long saveWorkdirFile(String sid, String relPath, java.nio.file.Path target, long maxBytes,
                                java.util.function.BooleanSupplier cancelled) throws CorvinException {
        HttpResponse<java.io.InputStream> r = workdirResponse(workdirPath(sid, relPath), true);
        java.nio.file.Path dir = target.toAbsolutePath().getParent();
        if (dir == null) {
            closeQuietly(r.body());
            throw new CorvinException("There is no folder to save into", 0, "bad_target");
        }
        java.nio.file.Path tmp = null;
        // "Stop" must also end a read that waits for a console sending nothing: a watcher asks every 100 ms and closes the stream,
        // which ends the blocked read (the loop then reports the stop, not a read error).
        java.util.concurrent.atomic.AtomicBoolean stopped = new java.util.concurrent.atomic.AtomicBoolean();
        java.util.concurrent.atomic.AtomicBoolean finished = new java.util.concurrent.atomic.AtomicBoolean();
        java.io.InputStream body = r.body();
        Thread watcher = cancelled == null ? null : Thread.ofVirtual().name("corvin-save-cancel").start(() -> {
            while (!finished.get()) {
                if (cancelled.getAsBoolean()) {
                    stopped.set(true);
                    closeQuietly(body);
                    return;
                }
                try {
                    Thread.sleep(100);
                } catch (InterruptedException e) {
                    return;
                }
            }
        });
        try (java.io.InputStream in = body) {
            long declared = r.headers().firstValueAsLong("content-length").orElse(-1);
            if (declared > maxBytes) {
                throw new CorvinException("This file is larger than " + maxBytes / 1024 / 1024 + " MB and was not saved", 0, "too_large");
            }
            // CREATE_NEW, not createTempFile: the copy gets the usual permissions of a new file (createTempFile makes it owner-only)
            tmp = dir.resolve(".corvin-save-" + UUID.randomUUID() + ".part");
            long total = 0;
            byte[] buf = new byte[64 * 1024];
            try (java.io.OutputStream out = java.nio.file.Files.newOutputStream(tmp, java.nio.file.StandardOpenOption.CREATE_NEW,
                    java.nio.file.StandardOpenOption.WRITE)) {
                int n;
                while ((n = in.read(buf)) >= 0) {
                    if (stopped.get() || (cancelled != null && cancelled.getAsBoolean())) {
                        throw new CorvinException("Saving was stopped", 0, "cancelled");
                    }
                    total += n;
                    if (total > maxBytes) {
                        throw new CorvinException("This file is larger than " + maxBytes / 1024 / 1024 + " MB and was not saved", 0, "too_large");
                    }
                    out.write(buf, 0, n);
                }
            }
            if (stopped.get()) {                    // a closed stream may read as its end: never moved over the target as complete
                throw new CorvinException("Saving was stopped", 0, "cancelled");
            }
            try {
                java.nio.file.Files.move(tmp, target, java.nio.file.StandardCopyOption.REPLACE_EXISTING, java.nio.file.StandardCopyOption.ATOMIC_MOVE);
            } catch (java.nio.file.AtomicMoveNotSupportedException e) {
                java.nio.file.Files.move(tmp, target, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
            }
            tmp = null;
            return total;
        } catch (IOException e) {
            if (stopped.get()) {
                throw new CorvinException("Saving was stopped", 0, "cancelled");
            }
            throw new CorvinException("The file could not be saved (" + e.getClass().getSimpleName() + ")");
        } finally {
            finished.set(true);
            if (watcher != null) {
                watcher.interrupt();
            }
            if (tmp != null) {
                try {
                    java.nio.file.Files.deleteIfExists(tmp);
                } catch (IOException ignored) {
                    // a leftover temporary file is the lesser evil
                }
            }
        }
    }

    private static void closeQuietly(java.io.InputStream in) {
        try {
            in.close();
        } catch (IOException ignored) {
            // nothing to do
        }
    }

    private static String workdirPath(String sid, String relPath) throws CorvinException {
        assertSid(sid);
        String rel = (relPath == null ? "" : relPath).replaceFirst("^/+", "");
        if (!WORKDIR_PATH.matcher(rel).matches() || List.of(rel.split("/", -1)).contains("..")) {
            throw new CorvinException("This file cannot be shown here", 0, "bad_path");
        }
        StringBuilder url = new StringBuilder("/v1/console/chat/sessions/" + sid + "/workdir");
        for (String seg : rel.split("/", -1)) {
            url.append('/').append(java.net.URLEncoder.encode(seg, StandardCharsets.UTF_8).replace("+", "%20"));
        }
        return url.toString();
    }

    /** The open answer for a workdir file (status 2xx), after one new login on 401/403; the caller closes the body. */
    private HttpResponse<java.io.InputStream> workdirResponse(String path, boolean retry) throws CorvinException {
        Session sess = session;
        if (sess == null) {
            login();
            sess = session;
        }
        HttpResponse<java.io.InputStream> r;
        try {
            r = http.send(request(path, sess.cookie()).timeout(Duration.ofSeconds(120)).GET().build(),
                    HttpResponse.BodyHandlers.ofInputStream());
        } catch (IOException e) {
            throw transportError(e, "");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new CorvinException("Interrupted", 0, "interrupted");
        }
        int status = r.statusCode();
        if (status >= 200 && status < 300) {
            return r;
        }
        byte[] body;
        try (java.io.InputStream in = r.body()) {
            body = in.readNBytes(8192);
        } catch (IOException e) {
            body = new byte[0];
        }
        if ((status == 401 || status == 403) && retry) {
            synchronized (this) {
                if (session == sess) {
                    login();
                }
            }
            return workdirResponse(path, false);
        }
        throw httpError("GET", path, status, body);
    }

    /** Background and queued tasks of one chat (view=summary): {now, tasks:[{task_id, status, ...}]}. */
    public JsonObject tasks(String sid, int limit) throws CorvinException {
        assertSid(sid);
        JsonElement d = send("GET", "/v1/console/chat/sessions/" + sid + "/tasks?view=summary&limit="
                + Math.max(1, Math.min(limit <= 0 ? 20 : limit, 100)), null, true);
        JsonObject out = new JsonObject();
        JsonArray list = new JsonArray();
        long now = 0;
        if (d.isJsonObject()) {
            JsonObject o = d.getAsJsonObject();
            if (o.has("now") && o.get("now").isJsonPrimitive()) {
                try {
                    now = (long) o.get("now").getAsDouble();
                } catch (RuntimeException ignored) {
                    // not a number
                }
            }
            if (o.has("tasks") && o.get("tasks").isJsonArray()) {
                for (JsonElement e : o.getAsJsonArray("tasks")) {
                    if (e.isJsonObject() && e.getAsJsonObject().has("task_id") && e.getAsJsonObject().get("task_id").isJsonPrimitive()
                            && e.getAsJsonObject().get("task_id").getAsJsonPrimitive().isString()) {
                        list.add(e);
                    }
                }
            }
        }
        out.addProperty("now", now);
        out.add("tasks", list);
        return out;
    }

    /** Cancels one task of a chat. */
    public void cancelTask(String sid, String taskId) throws CorvinException {
        assertSid(sid);
        if (taskId == null || !TASK_ID.matcher(taskId).matches()) {
            throw new CorvinException("Invalid task id", 0, "bad_task");
        }
        send("DELETE", "/v1/console/chat/sessions/" + sid + "/tasks/" + java.net.URLEncoder.encode(taskId, StandardCharsets.UTF_8), null, true);
    }

    public static String json(JsonObject o) {
        return o.toString();
    }
}
