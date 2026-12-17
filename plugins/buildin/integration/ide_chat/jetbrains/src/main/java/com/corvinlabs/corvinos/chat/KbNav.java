package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.intellij.codeInsight.daemon.DaemonCodeAnalyzer;
import com.intellij.ide.util.PropertiesComponent;
import com.intellij.notification.NotificationGroupManager;
import com.intellij.notification.NotificationType;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.components.Service;
import com.intellij.openapi.diagnostic.Logger;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.editor.EditorFactory;
import com.intellij.openapi.editor.event.CaretEvent;
import com.intellij.openapi.editor.event.CaretListener;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.fileEditor.FileEditorManagerEvent;
import com.intellij.openapi.fileEditor.FileEditorManagerListener;
import com.intellij.openapi.fileEditor.OpenFileDescriptor;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.roots.ProjectRootManager;
import com.intellij.openapi.ui.popup.JBPopup;
import com.intellij.openapi.ui.popup.JBPopupFactory;
import com.intellij.openapi.ui.popup.JBPopupListener;
import com.intellij.openapi.ui.popup.LightweightWindowEvent;
import com.intellij.openapi.util.TextRange;
import com.intellij.openapi.vfs.LocalFileSystem;
import com.intellij.openapi.vfs.VfsUtilCore;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.openapi.wm.StatusBar;
import com.intellij.psi.PsiDocumentManager;
import com.intellij.psi.PsiElement;
import com.intellij.psi.PsiFile;
import com.intellij.psi.PsiManager;
import com.intellij.util.concurrency.AppExecutorUtil;
import org.jetbrains.annotations.NotNull;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Navigation between code and the knowledge bases inside a JetBrains IDE (Corvin-Knowledge CONCEPT-0146, ADR-2351, ADR-2352, ADR-2353):
 * the index and resolver behind Ctrl+click / Go to Declaration ({@link KbReferenceContributor}, {@link KbGotoDeclarationHandler}), Quick
 * Documentation ({@link KbDocumentationTargetProvider}), Code Vision ({@link KbCodeVisionProvider}), the "Corvin KB" Search Everywhere tab
 * ({@link KbSearchContributor}), the chat webview's {@code resolveRef} / {@code openEvidence} ({@link ChatPanel}) and the navigate-only
 * protocol entry ({@link NavProtocolCommand}). The JetBrains counterpart of vscode/src/kbnav.js; what text IS a reference is decided by
 * {@link KbRefs} (the port of the shared grammar), this class decides WHICH entity or file it names.
 *
 * <p>Data: the console's read-only routes only, through the relay allowlist of {@link CorvinClient}: {@code GET /v1/console/projects},
 * {@code .../corvin-knowledge/graph?project=<id>}, {@code .../anchors?project=<id>} (with its ETag) and {@code .../ide-nav/repos}. Held in
 * memory; providers read the memory and never call the console while answering. A background refresh runs on first use, when the data
 * is older than 60 s, and on "Refresh knowledge-base links". Nothing here writes a file, sends a chat message or starts a process.
 */
@Service(Service.Level.PROJECT)
public final class KbNav implements Disposable {
    static final Logger LOG = Logger.getInstance(KbNav.class);
    static final String NOTIFY_GROUP = "CorvinOS Navigation";
    static final Pattern PID_RE = Pattern.compile("[a-z0-9][a-z0-9-]{0,27}");
    private static final Pattern FILE_RE = Pattern.compile("[\\w.-]{1,200}\\.md");
    /** Where kb.py writes each type (sources.yaml of the template); the same table ChatPanel.openKbFile uses. */
    static final Map<String, String[]> DIRS = Map.of(
            "decision", new String[]{"decisions"}, "concept", new String[]{"concepts"}, "idea", new String[]{"ideas"},
            "plan", new String[]{"implementation-plans", "implementation"}, "review", new String[]{"adversarial-reviews", "reviews"},
            "note", new String[]{"notes"}, "initiative", new String[]{"kb/initiatives"}, "epic", new String[]{"kb/epics"}, "task", new String[]{"kb/tasks"});
    static final int MAX_SCAN_CHARS = 1 << 20;
    private static final long STALE_MS = 60_000;
    static final int URI_REF_MAX = 2048;
    /** Set by the real-IDE harness (jetbrains/test/ide-e2e.sh): log the selected editor and caret positions so xdotool can aim. */
    static final boolean E2E = Boolean.getBoolean("corvinos.nav.e2e");

    /** One entity of a knowledge base's graph: key = uid (or the id without one), id = the human id, file = its Markdown file name. */
    public record Ent(String key, String id, String type, String title, String status, String file, String project) {
    }

    /** One knowledge base as the graph route serves it. */
    static final class Kb {
        final String project;
        final String title;
        final String repo;
        final String home;
        final List<Ent> ents = new ArrayList<>();
        final Map<String, List<Ent>> byId = new HashMap<>();
        final Map<String, Ent> byKey = new HashMap<>();

        Kb(String project, String title, String repo, String home) {
            this.project = project;
            this.title = title;
            this.repo = repo;
            this.home = home;
        }
    }

    /** done_evidence of a task, as the anchor index serves it. */
    public record Evidence(String callSite, String e2eTest, String commit, String repo) {
    }

    /** One entity of the anchor index (ADR-2352 decision 2): only the anchor fields, never a body or an assignee. */
    public record Anchor(String key, String id, String type, String status, String title, List<String> formerIds, List<String> paths,
                         List<String> docs, List<String> commits, Evidence evidence, String parent, List<String> implementsRel) {
    }

    /** One knowledge base's anchor index with the ETag it was served under (the ETag is opaque: nav1, nav2, ... are all fine). */
    static final class AnchorKb {
        final String project;
        final String anchorRepo;
        final String etag;
        final boolean truncated;
        final List<Anchor> ents;
        /** kb.graph_state ("ok", "empty", "missing", "error"; "" from a console without it), the counts, and the reasons (null = not served). */
        String graphState = "";
        int indexed;
        int skipped;
        /** list entries the console dropped above its per-list cap (0 from a console that predates kb.capped) */
        int capped;
        /** kb.error_reason ("all_skipped", "budget_exceeded") when graph_state is "error" because of the build, else null */
        String errorReason;
        Map<String, Integer> skippedReasons;

        /** Each entity's paths: prepared ONCE (same index as {@link #ents}; nothing compiled yet - see {@link #globs}). */
        final List<List<KbGlob.Pat>> pathGlobs;
        /** The lazy compile account of this index (KbGlob.Index: at most MAX_COMPILED_CHARS characters, then capHit). */
        final KbGlob.Index globs = new KbGlob.Index();

        AnchorKb(String project, String anchorRepo, String etag, boolean truncated, List<Anchor> ents) {
            this.project = project;
            this.anchorRepo = anchorRepo;
            this.etag = etag;
            this.truncated = truncated;
            this.ents = ents;
            List<List<KbGlob.Pat>> pg = new ArrayList<>(ents.size());
            for (Anchor e : ents) {
                List<KbGlob.Pat> ps = new ArrayList<>(e.paths().size());
                for (String p : e.paths()) {
                    ps.add(KbGlob.prepare(p));
                }
                pg.add(ps);
            }
            this.pathGlobs = pg;
        }
    }

    /** One entry of the tenant's repo map: a repository name, its normalised remotes, the knowledge base that governs it. */
    public record RepoEntry(String name, List<String> remotes, String kb) {
    }

    /** {winner: the KB that answers, others: every other KB that also knows the id (never hidden), ambiguous: two live files}. */
    public record Hits(String project, String title, List<Ent> hits, String alias) {
        /** A live id's entries (no alias). */
        public Hits(String project, String title, List<Ent> hits) {
            this(project, title, hits, null);
        }
    }

    public record Resolution(Hits winner, List<Hits> others, boolean ambiguous) {
        static final Resolution NONE = new Resolution(null, List.of(), false);
    }

    private final Project project;
    private volatile Map<String, Kb> kbs = Map.of();
    private volatile Map<String, AnchorKb> anchors = Map.of();
    private volatile List<JsonObject> projects = List.of();
    private volatile List<RepoEntry> repoMap = List.of();
    private volatile String chatProject;
    private volatile long loadedAt;
    private volatile String lastError;
    private volatile CompletableFuture<Void> loading;
    private volatile CorvinClient client;
    private volatile String clientUrl;
    private volatile boolean disposed;
    private final Map<String, String> folderRemote = new java.util.concurrent.ConcurrentHashMap<>();
    private long lastUri;

    public KbNav(@NotNull Project project) {
        this.project = project;
        if (E2E) {
            installE2eProbes();
        }
    }

    public static KbNav get(Project project) {
        return project.getService(KbNav.class);
    }

    public Project project() {
        return project;
    }

    @Override
    public void dispose() {
        disposed = true;
    }

    // ---- data ----------------------------------------------------------------------------------------------------------------------

    private synchronized CorvinClient client() throws CorvinClient.CorvinException {
        String url = CorvinSettings.get().data().consoleUrl;
        if (client == null || !java.util.Objects.equals(url, clientUrl)) {
            client = new CorvinClient(url);
            clientUrl = url;
        }
        return client;
    }

    /** Reads the projects, the graphs and anchor indexes of the knowledge bases in use and the repo map; one run at a time. */
    public synchronized CompletableFuture<Void> refresh(String reason) {
        CompletableFuture<Void> running = loading;
        if (running != null && !running.isDone()) {
            return running;
        }
        CompletableFuture<Void> f = CompletableFuture.runAsync(() -> load(reason), AppExecutorUtil.getAppExecutorService());
        loading = f;
        return f;
    }

    private void load(String reason) {
        long t0 = System.nanoTime();
        try {
            CorvinClient c = client();
            List<JsonObject> list = new ArrayList<>();
            for (JsonObject p : c.listProjects()) {
                if (PID_RE.matcher(str(p, "id")).matches()) {
                    list.add(p);
                }
            }
            projects = Collections.unmodifiableList(list);
            Map<String, Kb> next = new LinkedHashMap<>();
            Map<String, AnchorKb> nextAnchors = new LinkedHashMap<>();
            for (String pid : wantedProjects(list)) {
                try {
                    Kb kb = makeKb(pid, c.api("GET", "/v1/console/plugins/corvin-knowledge/graph?project=" + pid, null));
                    if (kb != null) {
                        next.put(pid, kb);
                    }
                } catch (CorvinClient.CorvinException | RuntimeException e) {
                    LOG.info("CorvinOS nav: the graph of " + pid + " could not be read: " + e.getMessage());
                }
                AnchorKb a = fetchAnchors(c, pid);
                if (a != null) {
                    nextAnchors.put(pid, a);
                }
            }
            try {
                repoMap = parseRepoMap(c.api("GET", "/v1/console/plugins/corvin-knowledge/ide-nav/repos", null));
            } catch (CorvinClient.CorvinException | RuntimeException e) {
                repoMap = List.of();             // an older console without the route: folder names only
            }
            kbs = Collections.unmodifiableMap(next);
            anchors = Collections.unmodifiableMap(nextAnchors);
            lastError = null;
            StringBuilder sb = new StringBuilder();
            for (Kb kb : next.values()) {
                AnchorKb a = nextAnchors.get(kb.project);
                sb.append(' ').append(kb.project).append('(').append(kb.ents.size()).append(" entities, ")
                        .append(a == null ? "no anchor index" : a.ents.size() + " anchored, anchor repo " + a.anchorRepo).append(')');
            }
            LOG.info("CorvinOS nav: index ready (" + reason + ", " + (System.nanoTime() - t0) / 1_000_000 + " ms):" + sb
                    + "; repo map " + repoMap.size() + " entr" + (repoMap.size() == 1 ? "y" : "ies"));
        } catch (CorvinClient.CorvinException | RuntimeException e) {
            lastError = e.getMessage();
            LOG.info("CorvinOS nav: the console could not be read (" + reason + "): " + e.getMessage());
        } finally {
            loadedAt = System.currentTimeMillis();
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (!disposed && !project.isDisposed()) {
                DaemonCodeAnalyzer.getInstance(project).restart("CorvinOS knowledge-base links were read");
            }
        }, ModalityState.nonModal());
    }

    /** {@code GET anchors?project=<pid>} with the ETag of the index in memory (a 304 keeps it); null on 404 (an older console). */
    private AnchorKb fetchAnchors(CorvinClient c, String pid) {
        AnchorKb held = anchors.get(pid);
        try {
            CorvinClient.Conditional r = c.apiGetIfNoneMatch("/v1/console/plugins/corvin-knowledge/anchors?project=" + pid,
                    held == null ? null : held.etag);
            if (r.status() == 304 && held != null) {
                return held;
            }
            anchorsRetry.remove(pid, Boolean.FALSE);   // an answer: a later 503 may retry again (a pending retry stays pending)
            AnchorKb a = parseAnchors(pid, r.body(), r.etag());
            anchorsNoticeOnce(pid, anchorsNotice(a));
            return a;
        } catch (CorvinClient.NotReady e) {
            // 503 + Retry-After: the console is still building the index - not an error: keep what is held, no notice, ONE retry
            scheduleAnchorsRetry(pid, e.retryAfter);
            return held;
        } catch (CorvinClient.CorvinException e) {
            LOG.info("CorvinOS nav: the anchor index of " + pid + " could not be read: " + e.getMessage());
            if (e.status == 413) {
                // the console refuses an index that is too large even truncated: say so once, and drop the held copy (it is stale)
                anchorsNoticeOnce(pid, KbAnchorContract.tooLargeNotice(pid));
                return null;
            }
            return held;
        } catch (RuntimeException e) {
            LOG.info("CorvinOS nav: the anchor index of " + pid + " could not be read: " + e.getMessage());
            return held;
        }
    }

    static AnchorKb parseAnchors(String pid, JsonElement body, String etag) {
        if (body == null || !body.isJsonObject()) {
            return null;
        }
        JsonObject o = body.getAsJsonObject();
        JsonObject kb = o.has("kb") && o.get("kb").isJsonObject() ? o.getAsJsonObject("kb") : new JsonObject();
        String anchorRepo = str(kb, "anchor_repo");
        List<Anchor> ents = new ArrayList<>();
        JsonArray arr = o.has("entities") && o.get("entities").isJsonArray() ? o.getAsJsonArray("entities") : new JsonArray();
        for (JsonElement e : arr) {
            if (!e.isJsonObject()) {
                continue;
            }
            JsonObject x = e.getAsJsonObject();
            String key = str(x, "key");
            if (key.isEmpty() || key.length() > 64) {
                continue;
            }
            Evidence ev = null;
            if (x.has("evidence") && x.get("evidence").isJsonObject()) {
                JsonObject v = x.getAsJsonObject("evidence");
                ev = new Evidence(entryPath(nul(v, "call_site")), entryPath(nul(v, "e2e_test")), nul(v, "commit"), nul(v, "repo"));
            }
            JsonObject rels = x.has("rels") && x.get("rels").isJsonObject() ? x.getAsJsonObject("rels") : new JsonObject();
            ents.add(new Anchor(key, cut(str(x, "id"), 40), cut(str(x, "type"), 20), cut(str(x, "status"), 30), cut(str(x, "title"), 300),
                    strings(x, "former_ids"), strings(x, "paths"), strings(x, "docs"), strings(x, "commits"), ev, nul(x, "parent"),
                    strings(rels, "implements")));
        }
        boolean truncated = o.has("truncated") && o.get("truncated").isJsonPrimitive() && o.get("truncated").getAsBoolean();
        String tag = etag != null ? etag : str(o, "etag");
        AnchorKb out = new AnchorKb(pid, anchorRepo.isEmpty() || !KbRefs.REPO_RE.matcher(anchorRepo).matches() ? null : anchorRepo,
                tag.isEmpty() ? null : tag, truncated, Collections.unmodifiableList(ents));
        out.graphState = cut(str(kb, "graph_state"), 20);
        out.indexed = Math.max(KbAnchorContract.count(kb, "entities"), 0);
        out.skipped = Math.max(KbAnchorContract.count(kb, "skipped"), 0);
        out.capped = Math.max(KbAnchorContract.count(kb, "capped"), 0);
        out.skippedReasons = KbAnchorContract.skippedReasons(kb, out.skipped);
        out.errorReason = KbAnchorContract.errorReason(kb);
        return out;
    }

    static String anchorsNotice(AnchorKb a) {
        return a == null ? null : KbAnchorContract.notice(a.project, a.graphState, a.errorReason, a.indexed, a.skipped, a.skippedReasons, a.truncated);
    }

    private final Map<String, String> anchorsNoticed = new java.util.concurrent.ConcurrentHashMap<>();
    /** pid -> TRUE while a retry after a 503 is pending, FALSE once it ran (no second retry until an answer arrives). */
    private final Map<String, Boolean> anchorsRetry = new java.util.concurrent.ConcurrentHashMap<>();

    /** One retry of a knowledge base's anchor index after a 503 "not ready yet" (delay from Retry-After, 1..30 s); never a second one. */
    private void scheduleAnchorsRetry(String pid, String retryAfter) {
        if (anchorsRetry.putIfAbsent(pid, Boolean.TRUE) != null) {
            return;
        }
        int s = KbAnchorContract.retryAfterSeconds(retryAfter);
        LOG.info("CorvinOS nav: the anchor index of " + pid + " is not ready yet; one retry in " + s + " s");
        AppExecutorUtil.getAppScheduledExecutorService().schedule(() -> {
            anchorsRetry.put(pid, Boolean.FALSE);
            if (disposed || project.isDisposed()) {
                return;
            }
            try {
                AnchorKb a = fetchAnchors(client(), pid);
                if (a != null) {
                    Map<String, AnchorKb> na = new LinkedHashMap<>(anchors);
                    na.put(pid, a);
                    anchors = Collections.unmodifiableMap(na);
                }
            } catch (CorvinClient.CorvinException | RuntimeException e) {
                LOG.info("CorvinOS nav: the retry of " + pid + "'s anchor index failed: " + e.getMessage());
            }
        }, s, TimeUnit.SECONDS);
    }

    /** A warning about one knowledge base's anchor index, once per distinct sentence (a 304 or the same state again stays quiet). */
    private void anchorsNoticeOnce(String pid, String message) {
        if (message == null) {
            anchorsNoticed.remove(pid);
            return;
        }
        if (message.equals(anchorsNoticed.put(pid, message))) {
            return;
        }
        notify(message, NotificationType.WARNING);
    }

    static List<RepoEntry> parseRepoMap(JsonElement body) {
        List<RepoEntry> out = new ArrayList<>();
        if (body == null || !body.isJsonObject() || !body.getAsJsonObject().has("repos") || !body.getAsJsonObject().get("repos").isJsonArray()) {
            return out;
        }
        for (JsonElement e : body.getAsJsonObject().getAsJsonArray("repos")) {
            if (!e.isJsonObject()) {
                continue;
            }
            JsonObject x = e.getAsJsonObject();
            String name = str(x, "name");
            String kb = str(x, "kb");
            if (!KbRefs.REPO_RE.matcher(name).matches()) {
                continue;
            }
            out.add(new RepoEntry(name, strings(x, "remotes"), PID_RE.matcher(kb).matches() ? kb : null));
            if (out.size() >= 64) {
                break;
            }
        }
        return Collections.unmodifiableList(out);
    }

    /** Starts a refresh in the background when nothing was read yet or the data is older than a minute; never waits. */
    public void touch() {
        CompletableFuture<Void> running = loading;
        if ((running == null || running.isDone()) && (loadedAt == 0 || System.currentTimeMillis() - loadedAt > STALE_MS)) {
            refresh("stale");
        }
    }

    /** Waits (off the EDT) for data: the first read, or a running one. */
    public void ready() {
        try {
            if (loadedAt == 0) {
                refresh("first use").get(20, TimeUnit.SECONDS);
            } else {
                CompletableFuture<Void> running = loading;
                if (running != null) {
                    running.get(20, TimeUnit.SECONDS);
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (java.util.concurrent.ExecutionException | java.util.concurrent.TimeoutException e) {
            LOG.info("CorvinOS nav: waiting for the knowledge bases failed: " + e.getMessage());
        }
    }

    /** corvin, the chat's project, and every registered project whose folder is (or holds, or lies in) one of this window's folders. */
    private List<String> wantedProjects(List<JsonObject> list) {
        Set<String> out = new LinkedHashSet<>();
        out.add("corvin");
        if (chatProject != null) {
            out.add(chatProject);
        }
        List<Path> roots = roots();
        for (JsonObject p : list) {
            String pid = str(p, "id");
            String path = str(p, "path");
            if (pid.equals("corvin") || path.isEmpty()) {
                continue;
            }
            Path pp = real(Path.of(path));
            for (Path r : roots) {
                if (insideOrSame(r, pp) || insideOrSame(pp, r)) {
                    out.add(pid);
                }
            }
        }
        List<String> res = new ArrayList<>();
        for (String pid : out) {
            for (JsonObject p : list) {
                if (pid.equals(str(p, "id"))) {
                    res.add(pid);
                    break;
                }
            }
        }
        return res;
    }

    private Kb makeKb(String pid, JsonElement g) {
        if (g == null || !g.isJsonObject() || !g.getAsJsonObject().has("entities") || !g.getAsJsonObject().get("entities").isJsonArray()) {
            return null;
        }
        JsonObject proj = projectById(pid);
        String title = proj == null ? pid : cut(str(proj, "title").isEmpty() ? pid : str(proj, "title"), 80);
        Kb kb = new Kb(pid, title, str(g.getAsJsonObject(), "repo_path"), proj == null ? "" : str(proj, "path"));
        for (JsonElement e : g.getAsJsonObject().getAsJsonArray("entities")) {
            if (!e.isJsonObject()) {
                continue;
            }
            JsonObject x = e.getAsJsonObject();
            String key = str(x, "id");
            String label = str(x, "label");
            if (key.isEmpty() || label.isEmpty()) {
                continue;
            }
            Ent ent = new Ent(cut(key, 64), cut(label, 40), cut(str(x, "type"), 20), cut(str(x, "title"), 300), cut(str(x, "status"), 30),
                    cut(str(x, "file"), 220), pid);
            kb.ents.add(ent);
            kb.byKey.put(ent.key(), ent);
            String id = KbRefs.normalise(ent.id());
            kb.byId.computeIfAbsent(id == null ? ent.id() : id, k -> new ArrayList<>()).add(ent);
        }
        return kb;
    }

    /** The project's knowledge base, read now if it is registered and not in memory yet (an explicit corvin://kb/<project>/ ref). Off the EDT. */
    Kb ensureKb(String pid) {
        Kb have = kbs.get(pid);
        if (have != null) {
            return have;
        }
        ready();
        have = kbs.get(pid);
        if (have != null || projectById(pid) == null) {
            return have;
        }
        try {
            Kb kb = makeKb(pid, client().api("GET", "/v1/console/plugins/corvin-knowledge/graph?project=" + pid, null));
            if (kb != null) {
                Map<String, Kb> next = new LinkedHashMap<>(kbs);
                next.put(pid, kb);
                kbs = Collections.unmodifiableMap(next);
                AnchorKb a = fetchAnchors(client(), pid);
                if (a != null) {
                    Map<String, AnchorKb> na = new LinkedHashMap<>(anchors);
                    na.put(pid, a);
                    anchors = Collections.unmodifiableMap(na);
                }
            }
            return kb;
        } catch (CorvinClient.CorvinException | RuntimeException e) {
            return null;
        }
    }

    public void setChatProject(String pid) {
        String next = pid != null && PID_RE.matcher(pid).matches() ? pid : null;
        if (java.util.Objects.equals(next, chatProject)) {
            return;
        }
        chatProject = next;
        if (next != null && !kbs.containsKey(next) && loadedAt != 0) {
            AppExecutorUtil.getAppExecutorService().execute(() -> ensureKb(next));
        }
    }

    JsonObject projectById(String pid) {
        for (JsonObject p : projects) {
            if (pid != null && pid.equals(str(p, "id"))) {
                return p;
            }
        }
        return null;
    }

    /** A fresh project list from the console (the URI entry trusts no cached list). Off the EDT; null when the console is unreachable. */
    List<String> listProjectIdsNow() {
        try {
            List<String> ids = new ArrayList<>();
            for (JsonObject p : client().listProjects()) {
                ids.add(str(p, "id"));
            }
            return ids;
        } catch (CorvinClient.CorvinException | RuntimeException e) {
            return null;
        }
    }

    Map<String, Kb> kbs() {
        return kbs;
    }

    /** ADR-2355: one read of the line-level anchors (an {@link KbLineRows} path); the relay allowlist admits exactly those shapes. */
    JsonElement codeAnchors(String path) throws CorvinClient.CorvinException {
        return client().api("GET", path, null);
    }

    Map<String, AnchorKb> anchors() {
        return anchors;
    }

    String lastError() {
        return lastError;
    }

    boolean loaded() {
        return loadedAt != 0;
    }

    /** True when a knowledge base in use knows this id (bare T-/E-/I- ids are links only then, ADR-2351 decision 3). */
    public boolean knows(String id) {
        for (Kb kb : kbs.values()) {
            if (kb.byId.containsKey(id)) {
                return true;
            }
        }
        return false;
    }

    // ---- resolution (ADR-2351 decisions 4-6) ---------------------------------------------------------------------------------------

    /** The knowledge bases to ask, in order, for a reference written in {@code from} / shown in {@code fromProject} ({@link KbResolve#contextOrder}). */
    List<String> contextOrder(VirtualFile from, String fromProject) {
        List<String> docKbs = new ArrayList<>();
        List<String> projectKbs = new ArrayList<>();
        String repoMapKb = null;
        boolean corvinSource = false;
        if (from != null && from.isInLocalFileSystem()) {
            Path p = real(from.toNioPath());
            // 2. the KB the containing document belongs to
            for (Kb kb : kbs.values()) {
                if (!kb.repo.isEmpty() && inside(real(Path.of(kb.repo)), p)) {
                    docKbs.add(kb.project);
                }
            }
            // 3. the KB of the code repo the document lives in: a registered project folder, the repo map's KB for this folder's repository,
            //    Corvin's own source checkout -> corvin
            for (JsonObject pr : projects) {
                String pid = str(pr, "id");
                String path = str(pr, "path");
                if (!pid.equals("corvin") && !path.isEmpty() && inside(real(Path.of(path)), p)) {
                    projectKbs.add(pid);
                }
            }
            Path root = rootOf(p);
            if (root != null) {
                RepoEntry e = repoEntryOf(root);
                if (e != null && e.kb() != null) {
                    repoMapKb = e.kb();
                }
                corvinSource = DocsMove.isCorvinSource(root);
            }
        }
        return KbResolve.contextOrder(new KbResolve.Facts(docKbs, projectKbs, repoMapKb, corvinSource, fromProject, chatProject));
    }

    /** The lookups {@link KbResolve#resolveInKb} asks of one knowledge base: by id (graph), by former id (the anchor index's former_ids). */
    private record AliasCache(Kb kb, AnchorKb anchors, Map<String, List<KbResolve.E>> map) {
    }

    private final Map<String, AliasCache> aliasCache = new java.util.concurrent.ConcurrentHashMap<>();

    KbResolve.Kb lookups(Kb kb) {
        AnchorKb a = anchors.get(kb.project);
        AliasCache c = aliasCache.get(kb.project);
        Map<String, List<KbResolve.E>> alias;
        if (c != null && c.kb() == kb && c.anchors() == a) {
            alias = c.map();             // rebuilt only when the graph or the anchor index was reread
        } else {
            alias = new HashMap<>();
            fillAliases(kb, a, alias);
            aliasCache.put(kb.project, new AliasCache(kb, a, alias));
        }
        return lookupsWith(kb, alias);
    }

    private static void fillAliases(Kb kb, AnchorKb a, Map<String, List<KbResolve.E>> alias) {
        if (a != null) {
            for (Anchor x : a.ents) {
                Ent g = kb.byKey.get(x.key());
                if (g == null) {
                    continue;
                }
                for (String f : x.formerIds()) {
                    String n = KbRefs.normalise(f);
                    alias.computeIfAbsent(n == null ? f : n, k -> new ArrayList<>()).add(new KbResolve.E(g.key(), g.id(), g.status()));
                }
            }
        }
    }

    private static KbResolve.Kb lookupsWith(Kb kb, Map<String, List<KbResolve.E>> alias) {
        return new KbResolve.Kb(kb.project, id -> {
            List<KbResolve.E> out = new ArrayList<>();
            for (Ent e : kb.byId.getOrDefault(id, List.of())) {
                out.add(new KbResolve.E(e.key(), e.id(), e.status()));
            }
            return out;
        }, id -> alias.getOrDefault(id, List.of()));
    }

    private Hits hitsOf(KbResolve.Hit h) {
        Kb kb = kbs.get(h.project());
        List<Ent> ents = new ArrayList<>();
        for (String k : h.keys()) {
            Ent e = kb == null ? null : kb.byKey.get(k);
            if (e != null) {
                ents.add(e);
            }
        }
        return new Hits(h.project(), kb == null ? h.project() : kb.title, ents, h.alias());
    }

    /** Resolves an entity reference synchronously from memory. */
    public Resolution resolve(KbRefs.Ref r, VirtualFile from, String fromProject) {
        if (r == null || !KbRefs.isEntity(r)) {
            return Resolution.NONE;
        }
        Map<String, Kb> all = kbs;
        if (r.kind.equals("uid") || (r.kind.equals("qualified") && KbRefs.ULID_RE.matcher(r.ref).matches())) {
            String key = r.kind.equals("uid") ? r.value : r.ref;
            List<Kb> order = new ArrayList<>();
            if (r.kind.equals("qualified")) {
                if (all.containsKey(r.project)) {
                    order.add(all.get(r.project));
                }
            } else {
                order.addAll(all.values());
            }
            for (Kb kb : order) {
                Ent e = kb.byKey.get(key);
                if (e != null) {
                    return new Resolution(new Hits(kb.project, kb.title, List.of(e)), List.of(), false);
                }
            }
            return Resolution.NONE;
        }
        String id = r.kind.equals("qualified") ? r.ref : r.value;
        if (r.kind.equals("qualified")) {
            Kb kb = all.get(r.project);
            if (kb == null) {
                return Resolution.NONE;
            }
            Hits h = hitsOf(KbResolve.resolveInKb(lookups(kb), id));
            return h.hits().isEmpty() ? Resolution.NONE : new Resolution(h, List.of(), h.hits().size() > 1);
        }
        // the shared rule (KbResolve.resolveId = kbresolve.resolveId): the first KB of the order that answers wins, a renumbered id
        // through its former ids
        List<KbResolve.Kb> ls = new ArrayList<>();
        for (Kb kb : all.values()) {
            ls.add(lookups(kb));
        }
        KbResolve.Result out = KbResolve.resolveId(ls, contextOrder(from, fromProject), id);
        if (out.winner() == null) {
            return Resolution.NONE;
        }
        Hits winner = hitsOf(out.winner());
        List<Hits> others = new ArrayList<>();
        for (KbResolve.Hit h : out.others()) {
            others.add(hitsOf(h));
        }
        return winner.hits().isEmpty() ? Resolution.NONE : new Resolution(winner, others, winner.hits().size() > 1);
    }

    /** Same, after making sure the data (and an explicitly named project's KB) is there. Off the EDT. */
    public Resolution resolveAsync(KbRefs.Ref r, VirtualFile from, String fromProject) {
        ready();
        if (r != null && r.kind.equals("qualified")) {
            ensureKb(r.project);
        }
        if (fromProject != null && PID_RE.matcher(fromProject).matches()) {
            ensureKb(fromProject);
        }
        return resolve(r, from, fromProject);
    }

    /**
     * The entity's own Markdown file on this machine, or null: inside the knowledge base's folder (the graph's repo_path) AND inside
     * the registered project folder after following links (openKbFile's containment rule).
     */
    Path locateKbFile(Ent ent) {
        Kb kb = kbs.get(ent.project());
        if (kb == null || !FILE_RE.matcher(ent.file()).matches() || kb.repo.isEmpty() || kb.home.isEmpty()) {
            return null;
        }
        Path repo = Path.of(kb.repo);
        Path home = Path.of(kb.home);
        if (!repo.isAbsolute() || !home.isAbsolute()) {
            return null;
        }
        Path root = real(repo);
        Path own = real(home);
        for (String d : DIRS.getOrDefault(ent.type(), new String[0])) {
            Path cand = repo.resolve(d).resolve(ent.file());
            if (!Files.isRegularFile(cand)) {
                continue;
            }
            Path realCand = real(cand);
            if (!inside(root, realCand) || !insideOrSame(own, realCand)) {
                continue;
            }
            return realCand;
        }
        return null;
    }

    VirtualFile kbVirtualFile(Ent ent) {
        Path p = locateKbFile(ent);
        return p == null ? null : LocalFileSystem.getInstance().findFileByNioFile(p);
    }

    /** PSI targets for an entity resolution (the KB files that exist here), for Ctrl+click / Go to Declaration. In a read action. */
    List<PsiElement> targetsOf(Resolution res) {
        List<PsiElement> out = new ArrayList<>();
        if (res.winner() == null) {
            return out;
        }
        for (Ent e : res.winner().hits()) {
            VirtualFile vf = kbVirtualFile(e);
            PsiFile pf = vf == null ? null : PsiManager.getInstance(project).findFile(vf);
            if (pf != null) {
                out.add(pf);
            }
        }
        return out;
    }

    /**
     * The navigation targets of a reference written in {@code from}, without any notice (providers ask this on every Ctrl+hover): the KB
     * files of an entity (two for an ambiguous id - the IDE then lets the person choose), or the element at the named line of a file
     * inside this window's folders. In a read action.
     */
    PsiElement[] targetsFor(KbRefs.Ref r, VirtualFile from) {
        List<PsiElement> out;
        if (KbRefs.isEntity(r)) {
            out = targetsOf(resolve(r, from, null));
        } else {
            Path file = null;
            if (r.kind.equals("repoPath")) {
                Path base = folderForRepo(r.repo);
                file = base == null || r.path.endsWith("/") ? null : ProjectPaths.resolve(List.of(base), r.path).file();
            } else if (r.kind.equals("path") || (r.kind.equals("symbol") && r.path != null)) {
                Path root = from != null && from.isInLocalFileSystem() ? rootOf(real(from.toNioPath())) : null;
                file = root == null ? null : ProjectPaths.resolve(List.of(root), r.path).file();
                if (file == null) {
                    file = ProjectPaths.resolve(roots(), r.path).file();
                }
            }
            out = new ArrayList<>();
            VirtualFile vf = file == null ? null : LocalFileSystem.getInstance().findFileByNioFile(file);
            PsiFile pf = vf == null ? null : PsiManager.getInstance(project).findFile(vf);
            if (pf != null) {
                PsiElement at = pf;
                com.intellij.openapi.editor.Document d = PsiDocumentManager.getInstance(project).getDocument(pf);
                if (d != null && r.line != null && r.line > 1 && d.getLineCount() > 0) {
                    int line = Math.min(r.line - 1, d.getLineCount() - 1);
                    PsiElement e = pf.findElementAt(d.getLineStartOffset(line));
                    if (e != null) {
                        at = e;
                    }
                }
                out.add(at);
            }
        }
        return out.toArray(PsiElement.EMPTY_ARRAY);
    }

    // ---- folders and repositories ---------------------------------------------------------------------------------------------------

    /** The folders of this window: the project folder and the content roots (as ChatPanel.projectRoots). */
    List<Path> roots() {
        return ApplicationManager.getApplication().runReadAction((com.intellij.openapi.util.Computable<List<Path>>) () -> {
            List<Path> out = new ArrayList<>();
            if (project.isDisposed()) {
                return out;
            }
            String base = project.getBasePath();
            if (base != null) {
                out.add(real(Path.of(base)));
            }
            for (VirtualFile r : ProjectRootManager.getInstance(project).getContentRoots()) {
                if (r.isInLocalFileSystem() && r.isDirectory()) {
                    Path p = real(r.toNioPath());
                    if (!out.contains(p)) {
                        out.add(p);
                    }
                }
            }
            return out;
        });
    }

    /** The deepest folder of this window that holds {@code p}, or null. */
    Path rootOf(Path p) {
        Path best = null;
        for (Path r : roots()) {
            if (insideOrSame(r, p) && (best == null || r.getNameCount() > best.getNameCount())) {
                best = r;
            }
        }
        return best;
    }

    /**
     * A git remote as the repo map stores it: {@code host[:port]/owner/repo} - scheme, userinfo and a trailing {@code .git} removed; the
     * scp form {@code git@host:owner/repo} becomes {@code host/owner/repo}. Null when it does not have that shape.
     */
    static String normaliseRemote(String url) {
        if (url == null) {
            return null;
        }
        String v = url.trim();
        if (v.isEmpty() || v.length() > 300) {
            return null;            // as anchors.js normaliseRemote; also keeps the (/segment){2,} check below far from any stack limit
        }
        Matcher m = Pattern.compile("^[A-Za-z][A-Za-z0-9+.-]*://(.*)$").matcher(v);
        if (m.matches()) {
            v = m.group(1);
            int at = v.indexOf('@');
            int slash = v.indexOf('/');
            if (at >= 0 && (slash < 0 || at < slash)) {
                v = v.substring(at + 1);          // user information is only dropped for this local comparison, never sent
            }
        } else {
            Matcher scp = Pattern.compile("^(?:[^@/\\s]+@)?([^:/\\s]+):(?!//)(.+)$").matcher(v);
            if (scp.matches()) {
                v = scp.group(1) + "/" + scp.group(2);
            }
        }
        v = v.replaceAll("/+$", "");
        if (v.endsWith(".git")) {
            v = v.substring(0, v.length() - 4);
        }
        int slash = v.indexOf('/');
        if (slash <= 0) {
            return null;
        }
        v = v.substring(0, slash).toLowerCase(Locale.ROOT) + v.substring(slash);
        return v.matches("[a-z0-9][a-z0-9.-]*(:[0-9]{1,5})?(/[A-Za-z0-9._~-]+){2,}") ? v : null;
    }

    /** The origin remote of a folder, read from its .git/config (a file read, no process; a worktree's .git file is followed). */
    static String originUrl(Path dir) {
        try {
            Path git = dir.resolve(".git");
            if (Files.isRegularFile(git)) {
                if (Files.size(git) > 1 << 16) {
                    return null;    // a worktree's .git file is one line
                }
                Matcher m = Pattern.compile("(?m)^gitdir:\\s*(.+)$").matcher(Files.readString(git, StandardCharsets.UTF_8));
                if (!m.find()) {
                    return null;
                }
                git = dir.resolve(m.group(1).trim()).normalize();
                Path common = git.resolve("commondir");
                if (Files.isRegularFile(common)) {
                    git = git.resolve(Files.readString(common, StandardCharsets.UTF_8).trim()).normalize();
                }
            }
            Path conf = git.resolve("config");
            if (!Files.isRegularFile(conf) || Files.size(conf) > 1 << 20) {
                return null;
            }
            Matcher m = Pattern.compile("\\[remote \"origin\"\\][^\\[]*?\\burl\\s*=\\s*(\\S+)").matcher(Files.readString(conf, StandardCharsets.UTF_8));
            return m.find() ? m.group(1) : null;
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    private String remoteOf(Path root) {
        return folderRemote.computeIfAbsent(root.toString(), k -> {
            String n = normaliseRemote(originUrl(root));
            return n == null ? "" : n;
        });
    }

    /** The key of the person's manual pick for a folder (PropertiesComponent of this project). */
    static String pickKey(Path root) {
        return "corvinos.kbnav.repo." + Integer.toHexString(root.toString().hashCode());
    }

    /**
     * The repo map entry of a folder (ADR-2352 decision 5): by its normalised git remote, then by its folder name, then by the person's
     * remembered pick. Null when none fits.
     */
    RepoEntry repoEntryOf(Path root) {
        List<RepoEntry> map = repoMap;
        String remote = remoteOf(root);
        if (!remote.isEmpty()) {
            for (RepoEntry e : map) {
                for (String r : e.remotes()) {
                    if (remote.equalsIgnoreCase(r)) {
                        return e;
                    }
                }
            }
        }
        String folder = root.getFileName() == null ? "" : root.getFileName().toString();
        for (RepoEntry e : map) {
            if (e.name().equalsIgnoreCase(folder)) {
                return e;
            }
        }
        String pick = PropertiesComponent.getInstance(project).getValue(pickKey(root));
        if (pick != null) {
            for (RepoEntry e : map) {
                if (e.name().equals(pick)) {
                    return e;
                }
            }
        }
        return null;
    }

    /** The repository name of a folder: its repo map entry, else its remote's last segment, else the folder name. */
    String repoNameOf(Path root) {
        RepoEntry e = repoEntryOf(root);
        if (e != null) {
            return e.name();
        }
        String remote = remoteOf(root);
        if (!remote.isEmpty()) {
            return remote.substring(remote.lastIndexOf('/') + 1);
        }
        return root.getFileName() == null ? "" : root.getFileName().toString();
    }

    /** The open folder that is a checkout of repository {@code name}, or null. */
    Path folderForRepo(String name) {
        for (Path r : roots()) {
            if (repoNameOf(r).equalsIgnoreCase(name)) {
                return r;
            }
        }
        return null;
    }

    List<RepoEntry> repoMap() {
        return repoMap;
    }

    /** The folder an anchor KB's unqualified paths are relative to: a project KB's own registered folder, or the folder of its anchor repo. */
    Path anchorFolder(AnchorKb a) {
        if (a == null) {
            return null;
        }
        if (!"corvin".equals(a.project)) {
            JsonObject p = projectById(a.project);
            String path = p == null ? "" : str(p, "path");
            if (!path.isEmpty()) {
                Path home = real(Path.of(path));
                // only a project folder that lies in (or is) a folder open in this window (ADR-2353 rule 2): an open SUBfolder of the
                // project does not make the rest of the project folder reachable
                if (ProjectPaths.insideOpen(home, roots())) {
                    return home;
                }
            }
        }
        return a.anchorRepo == null ? null : folderForRepo(a.anchorRepo);
    }

    // ---- code -> knowledge (anchors, ADR-2352) --------------------------------------------------------------------------------------

    /** One knowledge entry that names a file: how it does (decision/concept path, recorded or inferred task). */
    public record FileLink(Anchor anchor, String project, String how) {
    }

    /**
     * Every decision and concept whose {@code paths:} match the file, and every task that touches it: "recorded" (its done_evidence names
     * the file) and "inferred" (under an epic that implements a matching decision) - never merged without the label (ADR-2351 decision 8).
     */
    public List<FileLink> linksForFile(VirtualFile vf) {
        List<FileLink> out = new ArrayList<>();
        if (vf == null || !vf.isInLocalFileSystem()) {
            return out;
        }
        Path p = real(vf.toNioPath());
        Path root = rootOf(p);
        if (root == null) {
            return out;
        }
        String rel = root.relativize(p).toString().replace('\\', '/');
        String repoName = repoNameOf(root);
        for (AnchorKb a : anchors.values()) {
            Path af = anchorFolder(a);
            boolean covered = af != null && af.equals(root);
            // the file inside the knowledge base's own repository (evidence without a repository is relative to it, kb.py's rule)
            Kb kbOf = kbs.get(a.project);
            String kbRepo = kbOf == null ? null : kbOf.repo;
            String kbRel = null;
            if (kbRepo != null && !kbRepo.isEmpty() && Path.of(kbRepo).isAbsolute()) {
                Path kr = real(Path.of(kbRepo));
                if (inside(kr, p)) {
                    kbRel = kr.relativize(p).toString().replace('\\', '/');
                }
            }
            String relRef = covered ? rel : "repo:" + repoName + "/" + rel;
            // one glob budget per knowledge base and file (KbGlob.STEP_BUDGET, the same as VS Code's): a crafted paths: list cannot stall
            // the Code Vision read action; when it runs out the entries found so far stay and one notice says the list is incomplete
            KbGlob.Budget budget = new KbGlob.Budget();
            Set<String> matched = new LinkedHashSet<>();
            for (int ei = 0; ei < a.ents.size(); ei++) {
                Anchor e = a.ents.get(ei);
                if (budget.exhausted()) {
                    break;
                }
                if ((e.type().equals("decision") || e.type().equals("concept"))
                        && KbGlob.matchAnyPrepared(relRef, a.pathGlobs.get(ei), a.anchorRepo, budget, a.globs)) {
                    out.add(new FileLink(e, a.project, e.type()));
                    matched.add(e.id());
                    matched.add(e.key());
                }
            }
            if (budget.exhausted()) {
                globBudgetNotice(a.project, p);
            }
            if (a.globs.capHit() && globNoticed.add(a.project + "\0cap")) {
                notify("Corvin links for " + a.project + ": the knowledge base holds more paths: patterns than the editor compiles ("
                        + KbGlob.MAX_COMPILED_CHARS + " characters) - some decisions and tasks are not shown on files.", NotificationType.WARNING);
            }
            Set<String> epics = new LinkedHashSet<>();
            for (Anchor e : a.ents) {
                if (e.type().equals("epic")) {
                    for (String d : e.implementsRel()) {
                        if (matched.contains(d) || matched.contains(KbRefs.normalise(d))) {
                            epics.add(e.id());
                            epics.add(e.key());
                        }
                    }
                }
            }
            for (Anchor e : a.ents) {
                if (!e.type().equals("task")) {
                    continue;
                }
                Evidence ev = e.evidence();
                boolean recorded = ev != null && (evidenceNames(ev.callSite(), ev.repo(), a, kbRepo, kbRel, rel, repoName)
                        || evidenceNames(ev.e2eTest(), ev.repo(), a, kbRepo, kbRel, rel, repoName));
                if (recorded) {
                    out.add(new FileLink(e, a.project, "recorded task"));
                } else if (e.parent() != null && epics.contains(e.parent())) {
                    out.add(new FileLink(e, a.project, "inferred task"));
                }
            }
        }
        return out;
    }

    private static boolean evidenceNames(String path, String evRepo, AnchorKb a, String kbRepo, String kbRel, String rel, String repoName) {
        if (path == null || path.isEmpty()) {
            return false;
        }
        String[] split = KbGlob.splitRepo(path.replace('\\', '/'));
        String repo = split[0] != null ? split[0] : evRepo;
        String rest = split[1];
        if (KbAnchorContract.evidenceInKbRepo(repo, kbRepo, a.project)) {
            return kbRel != null && rest.equals(kbRel);       // the knowledge base's own repository (kb.py), not the anchor folder
        }
        return repo.equalsIgnoreCase(repoName) && rest.equals(rel);
    }

    private final Set<String> globNoticed = java.util.concurrent.ConcurrentHashMap.newKeySet();

    /** One notice per knowledge base and file when its paths: globs ran out of the step budget (the Code Vision entry is incomplete). */
    private void globBudgetNotice(String pid, Path file) {
        if (globNoticed.add(pid + "\0" + file)) {
            notify("Corvin links for " + pid + ": the knowledge base's paths: patterns are too costly to check against " + file.getFileName()
                    + " in full - the decisions and tasks shown for it may be incomplete.", NotificationType.WARNING);
        }
    }

    /** The anchor entry of a knowledge-base file (the file IS an entity's Markdown), or null. */
    public FileLink entityOfFile(VirtualFile vf) {
        if (vf == null || !vf.isInLocalFileSystem() || !vf.getName().endsWith(".md")) {
            return null;
        }
        Path p = real(vf.toNioPath());
        for (Kb kb : kbs.values()) {
            if (kb.repo.isEmpty() || !inside(real(Path.of(kb.repo)), p)) {
                continue;
            }
            for (Ent e : kb.ents) {
                if (e.file().equals(vf.getName())) {
                    Path loc = locateKbFile(e);
                    if (loc != null && loc.equals(p)) {
                        AnchorKb a = anchors.get(kb.project);
                        if (a != null) {
                            for (Anchor x : a.ents) {
                                if (x.key().equals(e.key())) {
                                    return new FileLink(x, kb.project, "self");
                                }
                            }
                        }
                        return new FileLink(new Anchor(e.key(), e.id(), e.type(), e.status(), e.title(), List.of(), List.of(), List.of(),
                                List.of(), null, null, List.of()), kb.project, "self");
                    }
                }
            }
        }
        return null;
    }

    /** The graph entity of an anchor entry (same key), for opening its file. */
    Ent entOf(String project, String key) {
        Kb kb = kbs.get(project);
        return kb == null ? null : kb.byKey.get(key);
    }

    /**
     * A path a knowledge entry names ({@code paths:}, {@code docs:}, evidence), resolved inside the folder it is relative to: a
     * {@code repo:<Repo>/} path in that repository's open folder, an unqualified one in the KB's anchor folder. Never outside an open
     * folder, never through "..". Null (and one notice) when it cannot be placed.
     */
    Path placeKbPath(String project, String entry, String evidenceRepo) {
        // the TEXT first (KbAnchorContract.safeKbPath = kbresolve.safeKbPath): an absolute, UNC, drive, ":" or ".." path never reaches the
        // file system - on Windows a toRealPath() of //host/share already contacts that host
        String[] safe = KbAnchorContract.safeKbPath(entry);
        if (safe == null) {
            notify(cut(entry.replace("\0", ""), 200) + " is not a path inside a repository, so it is not opened.");
            return null;
        }
        String repo = safe[0] != null ? safe[0] : evidenceRepo;
        String rest = safe[1];
        AnchorKb a = anchors.get(project);
        Path base = repo == null || (a != null && repo.equals(a.anchorRepo)) ? anchorFolder(a) : folderForRepo(repo);
        if (base == null) {
            notify((repo == null ? "The folder of the knowledge base \"" + project + "\"" : repo) + " is not open in this window, so "
                    + entry + " cannot be opened here.");
            return null;
        }
        List<String> parts = List.of(rest.split("/"));
        if (rest.isEmpty() || parts.contains("..")) {
            return null;
        }
        boolean folder = rest.endsWith("/");
        String q = folder ? rest.substring(0, rest.length() - 1) : rest;
        ProjectPaths.Resolved r = ProjectPaths.resolveConfined(List.of(base), roots(), q, folder);
        if (r.file() == null) {
            notify(ProjectPaths.resolve(List.of(base), q).file() != null ? r.info() : entry + " does not exist in " + base.getFileName() + ".");
            return null;
        }
        return r.file();
    }

    /**
     * A task's done_evidence path (call site, test): relative to the knowledge base's OWN repository when the evidence names no repository,
     * that repository's name or the knowledge base itself (kb.py's _repo_dir; {@link KbAnchorContract#evidenceInKbRepo}, the same rule as
     * VS Code's kbresolve.evidenceBase); otherwise in the open folder of the named repository. The KB repository is opened like VS Code
     * does (its own files, links followed and contained); a named repository only inside the open folders.
     */
    Path placeEvidencePath(String project, String entry, String evidenceRepo) {
        String[] safe = KbAnchorContract.safeKbPath(entry);       // the text first: nothing hostile reaches the file system
        if (safe == null) {
            notify(cut(entry.replace("\0", ""), 200) + " is not a path inside a repository, so it is not opened.");
            return null;
        }
        String repo = safe[0] != null ? safe[0] : evidenceRepo;
        String rest = safe[1];
        Kb kb = kbs.get(project);
        if (!KbAnchorContract.evidenceInKbRepo(repo, kb == null ? null : kb.repo, project)) {
            return placeKbPath(project, "repo:" + repo + "/" + rest, null);
        }
        if (kb == null || kb.repo.isEmpty() || !Path.of(kb.repo).isAbsolute()) {
            notify("The knowledge base \"" + project + "\" is not on this machine, so " + rest + " cannot be opened here.");
            return null;
        }
        if (rest.isEmpty() || List.of(rest.split("/")).contains("..")) {
            return null;
        }
        Path base = real(Path.of(kb.repo));
        ProjectPaths.Resolved r = ProjectPaths.resolveRelative(List.of(base), rest, false);
        if (r.file() == null) {
            notify(rest + " does not exist in " + base.getFileName() + " (moved or deleted since the task was done).");
            return null;
        }
        return r.file();
    }

    // ---- opening -------------------------------------------------------------------------------------------------------------------

    void notify(String message) {
        notify(message, NotificationType.INFORMATION);
    }

    void notify(String message, NotificationType type) {
        LOG.info("CorvinOS nav notice: " + message);
        ApplicationManager.getApplication().invokeLater(() -> {
            if (!project.isDisposed()) {
                NotificationGroupManager.getInstance().getNotificationGroup(NOTIFY_GROUP).createNotification(message, type).notify(project);
            }
        }, ModalityState.any());
    }

    /** Opens a file at a line (1-based) in this window, on the EDT; logs the navigation (the real-IDE harness asserts it). */
    void openFile(Path file, int line, int col, String why) {
        VirtualFile vf = LocalFileSystem.getInstance().refreshAndFindFileByNioFile(file);
        if (vf == null) {
            notify(file.getFileName() + " does not exist (any more).");
            return;
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed()) {
                return;
            }
            if (vf.isDirectory()) {
                com.intellij.ide.projectView.ProjectView.getInstance(project).select(null, vf, true);
                LOG.info("CorvinOS nav: revealed " + vf.getPath() + " for " + why);
                return;
            }
            new OpenFileDescriptor(project, vf, Math.max(line - 1, 0), Math.max(col - 1, 0)).navigate(true);
            LOG.info("CorvinOS nav: opened " + vf.getPath() + ":" + Math.max(line, 1) + " for " + why);
        }, ModalityState.nonModal());
    }

    void openEntity(Ent ent, String why) {
        Path p = locateKbFile(ent);
        if (p == null) {
            notify(ent.id() + " (" + ent.title() + ") is in the knowledge base of \"" + ent.project()
                    + "\", but its file is not on this machine or not inside the registered folder.");
            return;
        }
        openFile(p, 1, 1, why);
    }

    /** Picks one of several live entities that carry one id; never guesses (ADR-2351 decision 5). Completes with null on cancel. EDT-safe. */
    CompletableFuture<Ent> pick(List<Ent> hits, String id) {
        CompletableFuture<Ent> out = new CompletableFuture<>();
        List<String> labels = new ArrayList<>();
        for (Ent h : hits) {
            labels.add(h.id() + "  " + h.title() + "  (" + h.status() + " · " + h.project() + " · " + h.file() + ")");
        }
        LOG.info("CorvinOS nav: " + hits.size() + " live entries carry " + id + "; asking which one: " + labels);
        ApplicationManager.getApplication().invokeLater(() -> {
            if (project.isDisposed()) {
                out.complete(null);
                return;
            }
            AtomicReference<Ent> chosen = new AtomicReference<>();
            JBPopup popup = JBPopupFactory.getInstance().createPopupChooserBuilder(labels)
                    .setTitle(hits.size() + " live entries carry " + id + ": which one?")
                    .setItemChosenCallback(label -> chosen.set(hits.get(labels.indexOf(label))))
                    .addListener(new JBPopupListener() {
                        @Override
                        public void onClosed(@NotNull LightweightWindowEvent event) {
                            out.complete(chosen.get());
                        }
                    })
                    .createPopup();
            popup.showCenteredInCurrentWindow(project);
        }, ModalityState.any());
        return out;
    }

    /**
     * What a link, Go to Declaration's own fallback, the chat or the protocol entry runs: {@code ref} is the matched text, {@code from} the
     * file it was written in, {@code fromProject} the project a view shows. Opens, picks on ambiguity, or says why not (one notice). Off the EDT.
     */
    public boolean openRef(String ref, VirtualFile from, String fromProject, String why) {
        KbRefs.Ref r = ref != null && ref.length() <= URI_REF_MAX ? KbRefs.parseRef(ref) : null;
        if (r == null) {
            notify("That is not a Corvin reference.");
            return false;
        }
        if (KbRefs.isEntity(r)) {
            Resolution res = resolveAsync(r, from, fromProject);
            String shown = r.kind.equals("qualified") ? "corvin://kb/" + r.project + "/" + r.ref : r.kind.equals("uid") ? "kb:" + r.value : r.value;
            if (res.winner() == null) {
                List<String> names = new ArrayList<>();
                for (Kb kb : kbs.values()) {
                    names.add(kb.title);
                }
                notify(shown + " is unknown in the open knowledge bases (" + (names.isEmpty() ? "none could be read" : String.join(", ", names)) + ").");
                return false;
            }
            Ent ent = res.ambiguous() ? pick(res.winner().hits(), shown).join() : res.winner().hits().get(0);
            if (ent == null) {
                return false;
            }
            openEntity(ent, why + " " + shown);
            return true;
        }
        if (r.kind.equals("repoPath")) {
            Path base = folderForRepo(r.repo);
            if (base == null) {
                notify(r.repo + " is not open in this window, so " + r.value + " cannot be opened here.");
                return false;
            }
            Path p = placeKbPathIn(base, r.path, r.value);
            if (p != null) {
                openFile(p, r.line == null ? 1 : r.line, r.col == null ? 1 : r.col, why + " " + r.value);
            }
            return p != null;
        }
        if (r.kind.equals("path") || (r.kind.equals("symbol") && r.path != null)) {
            Path p = placeRelative(r.path, from);
            if (p == null) {
                return false;
            }
            openFile(p, r.line == null ? 1 : r.line, r.col == null ? 1 : r.col, why + " " + r.value);
            return true;
        }
        notify(ref + " cannot be opened from here.");
        return false;
    }

    private Path placeKbPathIn(Path base, String rel, String shown) {
        if (KbAnchorContract.safeKbPath(rel) == null || KbAnchorContract.safeKbPath(rel)[0] != null) {
            notify(cut(shown.replace("\0", ""), 200) + " is not a path inside a repository, so it is not opened.");
            return null;
        }
        boolean folder = rel.endsWith("/");
        String clean = folder ? rel.substring(0, rel.length() - 1) : rel;
        ProjectPaths.Resolved res = ProjectPaths.resolveRelative(List.of(base), clean, folder);
        if (res.file() == null) {
            notify(shown + " does not exist in " + base.getFileName() + ".");
        }
        return res.file();
    }

    /** A relative path from a file: the folder of that file first, then every open folder (never "..", never outside). */
    Path placeRelative(String p, VirtualFile from) {
        if (p == null || p.replace('\\', '/').contains("../") || p.equals("..")) {
            return null;
        }
        if (from != null && from.isInLocalFileSystem()) {
            Path root = rootOf(real(from.toNioPath()));
            if (root != null) {
                ProjectPaths.Resolved r = ProjectPaths.resolve(List.of(root), p);
                if (r.file() != null) {
                    return r.file();
                }
            }
        }
        ProjectPaths.Resolved r = ProjectPaths.resolve(roots(), p);
        if (r.file() == null) {
            notify(r.info());
        }
        return r.file();
    }

    /** The webview's resolver call: {hits, chosen, ambiguous}; on ambiguity the person picks here, in the IDE (ADR-2351). Off the EDT. */
    public JsonObject resolveForView(String refText, String fromProject) {
        JsonObject out = new JsonObject();
        out.add("hits", new JsonArray());
        out.add("chosen", com.google.gson.JsonNull.INSTANCE);
        out.addProperty("ambiguous", false);
        KbRefs.Ref r = refText != null && refText.length() <= 200 ? KbRefs.parseRef(refText) : null;
        if (r == null || !KbRefs.isEntity(r)) {
            return out;
        }
        Resolution res = resolveAsync(r, null, fromProject != null && PID_RE.matcher(fromProject).matches() ? fromProject : null);
        if (res.winner() == null) {
            LOG.info("CorvinOS nav: resolveRef " + refText + " -> no hit");
            return out;
        }
        List<Ent> all = new ArrayList<>(res.winner().hits());
        for (Hits o : res.others()) {
            all.addAll(o.hits());
        }
        JsonArray hits = new JsonArray();
        for (Ent h : all) {
            JsonObject x = new JsonObject();
            x.addProperty("project", h.project());
            x.addProperty("key", h.key());
            x.addProperty("id", h.id());
            x.addProperty("type", h.type());
            x.addProperty("title", h.title());
            x.addProperty("status", h.status());
            hits.add(x);
        }
        out.add("hits", hits);
        if (!res.ambiguous()) {
            out.addProperty("chosen", 0);
            LOG.info("CorvinOS nav: resolveRef " + refText + " (project " + fromProject + ") -> " + all.get(0).project() + "/" + all.get(0).id()
                    + " of " + all.size() + " hit(s)");
            return out;
        }
        out.addProperty("ambiguous", true);
        Ent ent = pick(res.winner().hits(), r.value).join();
        if (ent != null) {
            out.addProperty("chosen", all.indexOf(ent));
        }
        return out;
    }

    /**
     * The task board's chips (T-0604 contract {@code navEvidenceGet} -> {@code navEvidence}): per task uid the chip labels only - the
     * file names of the call site and the end-to-end test, never a path. No {@code commit} chip: commit diffs are a JetBrains gap
     * (README "Parity"), and a chip that can only say so is not offered. Off the EDT.
     */
    public JsonObject evidenceChips(String pid) {
        JsonObject out = new JsonObject();
        if (pid == null || !PID_RE.matcher(pid).matches()) {
            return out;
        }
        ensureKb(pid);
        AnchorKb a = anchors.get(pid);
        if (a == null) {
            return out;
        }
        for (Anchor e : a.ents) {
            if (!"task".equals(e.type()) || e.evidence() == null || !KbRefs.ULID_RE.matcher(e.key()).matches()) {
                continue;
            }
            JsonObject c = new JsonObject();
            if (e.evidence().callSite() != null) {
                c.addProperty("call_site", cut(baseName(e.evidence().callSite()), 80));
            }
            if (e.evidence().e2eTest() != null) {
                c.addProperty("e2e_test", cut(baseName(e.evidence().e2eTest()), 80));
            }
            if (c.size() > 0) {
                out.add(e.key(), c);
            }
        }
        return out;
    }

    private static String baseName(String p) {
        String s = p.replace('\\', '/');
        int i = s.lastIndexOf('/', s.endsWith("/") ? s.length() - 2 : s.length());
        return i < 0 ? s : s.substring(i + 1);
    }

    /**
     * The chat's evidence chip (T-0604 contract {@code {type: "openEvidence", uid, kind}}): the uid is looked up in the anchor index and
     * the path comes from there - never from the webview. {@code kind} is one of {@link KbAnchorContract#EVIDENCE_KINDS} ({@code call_site},
     * {@code e2e_test}, {@code commit} - the webview's and the VS Code host's set; anything else is ignored). Off the EDT.
     */
    public void openEvidence(String uid, String kind) {
        if (uid == null || !KbRefs.ULID_RE.matcher(uid).matches() || !KbAnchorContract.isEvidenceKind(kind)) {
            return;
        }
        ready();
        for (AnchorKb a : anchors.values()) {
            for (Anchor e : a.ents) {
                if (!e.key().equals(uid)) {
                    continue;
                }
                Evidence ev = e.evidence();
                if (ev == null) {
                    notify(e.id() + " records no evidence.");
                    return;
                }
                String k = kind;
                if ("commit".equals(k)) {
                    notify("Commit " + ev.commit() + " of " + e.id() + ": commit diffs are not available in JetBrains IDEs yet (see the README's parity list).");
                    return;
                }
                String path = "call_site".equals(k) ? ev.callSite() : "e2e_test".equals(k) ? ev.e2eTest() : null;
                if (path == null || path.isEmpty()) {
                    notify(e.id() + " records no " + ("e2e_test".equals(k) ? "test" : "call site") + ".");
                    return;
                }
                Path p = placeEvidencePath(a.project, path, ev.repo());
                if (p != null) {
                    openFile(p, 1, 1, "evidence " + k + " of " + e.id());
                }
                return;
            }
        }
        notify("That task is not in the anchor index of the open knowledge bases.");
    }

    /**
     * The protocol entry (ADR-2353): {@code jetbrains://<product>/corvinos/open?ref=<entity reference>[&project=<id>]}. Navigate only: an
     * entity id, a {@code corvin://kb/<project>/} reference or {@code kb:<uid>}, never a path, repo: path, symbol or commit; {@code project}
     * must be one the console lists for this session. One navigation per second; a status bar message says a link did it. Returns the
     * refusal sentence, or null when the navigation started. Off the EDT.
     */
    public String handleUri(String target, Map<String, String> params) {
        long now = System.currentTimeMillis();
        synchronized (this) {
            if (now - lastUri < 1000) {
                return refuse("only one link per second is followed.");
            }
            lastUri = now;
        }
        if (!"open".equals(target)) {
            return refuse("unknown link " + cut(String.valueOf(target), 80) + ".");
        }
        for (String k : params.keySet()) {
            if (!k.equals("ref") && !k.equals("project")) {
                return refuse("the link carries other parameters than ref and project.");
            }
        }
        String ref = params.get("ref");
        if (ref == null || ref.isEmpty() || ref.length() > URI_REF_MAX) {
            return refuse("the link names no reference.");
        }
        KbRefs.Ref r = KbRefs.parseRef(ref);
        if (r == null || !(r.kind.equals("id") || r.kind.equals("qualified") || r.kind.equals("uid"))) {
            return refuse(cut(ref, 120) + " is not a knowledge-base entry (a link may only name an entry, never a file).");
        }
        String pid = params.get("project");
        List<String> listed = null;
        if (pid != null || r.kind.equals("qualified")) {
            listed = listProjectIdsNow();
            if (listed == null) {
                return refuse("the console did not answer, so the project could not be checked.");
            }
        }
        if (pid != null) {
            if (!PID_RE.matcher(pid).matches()) {
                return refuse("the project name is not valid.");
            }
            if (!listed.contains(pid)) {
                return refuse("the project \"" + pid + "\" is not one of your projects.");
            }
        }
        if (r.kind.equals("qualified") && !listed.contains(r.project)) {
            return refuse("the project \"" + r.project + "\" is not one of your projects.");
        }
        String shown = cut(ref, 120);
        LOG.info("CorvinOS nav: link accepted: " + shown);
        ApplicationManager.getApplication().invokeLater(() -> {
            if (!project.isDisposed()) {
                StatusBar.Info.set("Opened from a link: " + shown, project);
                AppExecutorUtil.getAppScheduledExecutorService().schedule(() -> ApplicationManager.getApplication().invokeLater(() -> {
                    if (!project.isDisposed()) {
                        StatusBar.Info.set("", project);
                    }
                }, ModalityState.any()), 5, TimeUnit.SECONDS);
            }
        }, ModalityState.any());
        openRef(ref, null, pid, "link");
        return null;
    }

    private String refuse(String why) {
        String msg = "A link asked to open something in the IDE and was refused: " + why;
        notify(msg, NotificationType.WARNING);
        return msg;
    }

    // ---- the real-IDE harness ------------------------------------------------------------------------------------------------------

    /** Logs the selected editor and the caret's screen position (only with -Dcorvinos.nav.e2e=true, set by jetbrains/test/ide-e2e.sh). */
    private void installE2eProbes() {
        project.getMessageBus().connect(this).subscribe(FileEditorManagerListener.FILE_EDITOR_MANAGER, new FileEditorManagerListener() {
            @Override
            public void selectionChanged(@NotNull FileEditorManagerEvent event) {
                VirtualFile f = event.getNewFile();
                LOG.info("CorvinOS nav e2e: selected " + (f == null ? "-" : f.getPath()));
            }
        });
        EditorFactory.getInstance().getEventMulticaster().addCaretListener(new CaretListener() {
            @Override
            public void caretPositionChanged(@NotNull CaretEvent event) {
                Editor ed = event.getEditor();
                if (ed.getProject() != project || !ed.getContentComponent().isShowing()) {
                    return;
                }
                VirtualFile f = com.intellij.openapi.fileEditor.FileDocumentManager.getInstance().getFile(ed.getDocument());
                java.awt.Point xy = ed.visualPositionToXY(ed.getCaretModel().getVisualPosition());
                java.awt.Point on = ed.getContentComponent().getLocationOnScreen();
                com.intellij.openapi.editor.LogicalPosition lp = ed.getCaretModel().getLogicalPosition();
                LOG.info("CorvinOS nav e2e: caret " + (f == null ? "-" : f.getPath()) + ":" + (lp.line + 1) + ":" + (lp.column + 1)
                        + " screen=" + (on.x + xy.x) + "," + (on.y + xy.y) + " lineHeight=" + ed.getLineHeight());
            }
        }, this);
        // the selected editor right now (the IDE may have restored one before this service existed)
        ApplicationManager.getApplication().invokeLater(() -> {
            if (!project.isDisposed()) {
                VirtualFile[] sel = FileEditorManager.getInstance(project).getSelectedFiles();
                LOG.info("CorvinOS nav e2e: selected " + (sel.length == 0 ? "-" : sel[0].getPath()));
            }
        }, ModalityState.any());
    }

    // ---- helpers -------------------------------------------------------------------------------------------------------------------

    /** The reference under an offset of a document's text: the grammar run over that one line. */
    static KbRefs.Ref refAt(CharSequence text, int offset) {
        int n = text.length();
        if (offset < 0 || offset > n) {
            return null;
        }
        int a = offset;
        while (a > 0 && text.charAt(a - 1) != '\n') {
            a--;
        }
        int b = offset;
        while (b < n && text.charAt(b) != '\n') {
            b++;
        }
        if (b - a > 20_000) {
            return null;
        }
        String line = text.subSequence(a, b).toString();
        for (KbRefs.Ref r : KbRefs.scan(line)) {
            if (offset - a >= r.start && offset - a <= r.end) {
                return r.shifted(a);
            }
        }
        return null;
    }

    /** Whether a scanned reference becomes a link in the editor. */
    boolean linkable(KbRefs.Ref r) {
        if (KbRefs.isEntity(r)) {
            return !r.kind.equals("id") || !KbRefs.NEEDS_KNOWN.contains(r.prefix) || knows(r.value);
        }
        if (r.kind.equals("path")) {
            return r.line != null;                // a bare path in code is left to the language's own links
        }
        if (r.kind.equals("repoPath")) {
            return true;
        }
        return r.kind.equals("symbol") && r.path != null;
    }

    /** Whether a file is scanned at all: not too large, not minified, not in node_modules/.git/dist. */
    static boolean scannable(VirtualFile vf, CharSequence text) {
        if (text.length() > MAX_SCAN_CHARS) {
            return false;
        }
        if (vf != null) {
            String p = vf.getPath();
            if (p.matches(".*[\\\\/](?:node_modules|\\.git|dist)(?:[\\\\/].*)?") || p.matches(".*\\.min\\.(?:js|css|mjs)$")) {
                return false;
            }
        }
        int lines = 1;
        for (int i = 0; i < text.length(); i++) {
            if (text.charAt(i) == '\n') {
                lines++;
            }
        }
        return text.length() / lines <= 1000;
    }

    /** The text range of a reference inside a PSI element's text. */
    static TextRange rangeOf(KbRefs.Ref r) {
        return new TextRange(r.start, r.end);
    }

    static String str(JsonObject o, String k) {
        JsonElement e = o == null ? null : o.get(k);
        return e != null && e.isJsonPrimitive() && e.getAsJsonPrimitive().isString() ? e.getAsString() : "";
    }

    /** The longest path entry taken from the anchor index - the console's MAX_STRING_CHARS; longer ones are dropped (anchors.js MAX_ENTRY). */
    static final int MAX_ENTRY = 2048;

    static String entryPath(String v) {
        return v != null && v.length() <= MAX_ENTRY ? v : null;
    }

    static String nul(JsonObject o, String k) {
        String s = str(o, k);
        return s.isEmpty() ? null : s;
    }

    static List<String> strings(JsonObject o, String k) {
        List<String> out = new ArrayList<>();
        JsonElement e = o == null ? null : o.get(k);
        if (e != null && e.isJsonArray()) {
            for (JsonElement x : e.getAsJsonArray()) {
                // an entry over MAX_ENTRY (the console's MAX_STRING_CHARS, 2 048) is DROPPED, never cut: a cut glob is a different glob
                // (anchors.js drops at the same length)
                if (x.isJsonPrimitive() && x.getAsJsonPrimitive().isString() && !x.getAsString().isEmpty() && x.getAsString().length() <= MAX_ENTRY) {
                    out.add(x.getAsString());
                }
            }
        }
        return Collections.unmodifiableList(out);
    }

    static String cut(String s, int n) {
        return s == null ? "" : s.length() > n ? s.substring(0, n) : s;
    }

    static Path real(Path p) {
        try {
            return p.toRealPath();
        } catch (IOException | RuntimeException e) {
            return p.toAbsolutePath().normalize();
        }
    }

    static boolean inside(Path base, Path p) {
        try {
            Path r = base.relativize(p);
            return !r.toString().isEmpty() && !r.startsWith("..") && !r.isAbsolute();
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    static boolean insideOrSame(Path base, Path p) {
        return p.equals(base) || inside(base, p);
    }

    /** The document of a PSI file is committed when providers run; this returns the text the grammar reads. */
    static CharSequence textOf(PsiFile file) {
        com.intellij.openapi.editor.Document d = PsiDocumentManager.getInstance(file.getProject()).getDocument(file);
        return d != null ? d.getCharsSequence() : file.getViewProvider().getContents();
    }

    static String pathOf(VirtualFile vf) {
        return vf == null ? "" : VfsUtilCore.virtualToIoFile(vf).getPath();
    }
}
