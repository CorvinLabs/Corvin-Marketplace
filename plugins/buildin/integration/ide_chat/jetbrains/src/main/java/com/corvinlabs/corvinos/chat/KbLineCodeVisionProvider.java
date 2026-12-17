package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonElement;
import com.intellij.codeInsight.codeVision.CodeVisionAnchorKind;
import com.intellij.codeInsight.codeVision.CodeVisionEntry;
import com.intellij.codeInsight.codeVision.CodeVisionRelativeOrdering;
import com.intellij.codeInsight.codeVision.ui.model.ClickableTextCodeVisionEntry;
import com.intellij.codeInsight.daemon.DaemonCodeAnalyzer;
import com.intellij.codeInsight.hints.codeVision.DaemonBoundCodeVisionProvider;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.editor.Document;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.ui.popup.JBPopupFactory;
import com.intellij.openapi.util.TextRange;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.psi.PsiFile;
import com.intellij.util.concurrency.AppExecutorUtil;
import kotlin.Pair;
import kotlin.Unit;
import org.jetbrains.annotations.NotNull;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Line-level Code Vision for the knowledge bases (Corvin-Knowledge ADR-2355; the JetBrains side of the VS Code line layer):
 * <ul>
 *   <li>on a code file, one entry above the first line of every anchored range - {@code ADR-0314 · title}, or {@code ADR-0314, ADR-2125 +2} -
 *   whose tooltip says how the line is bound (declared, named on the line, introduced by a bound commit); a click opens the entry, or offers
 *   the entries when several are bound;</li>
 *   <li>on a knowledge-base file, one entry above line 1 - {@code Code: n line ranges in m files} - whose click lists the code locations by
 *   kind and opens the chosen one at its line, only inside this window's folders.</li>
 * </ul>
 * The rows come from {@code GET .../code-anchors} and are read OFF the daemon's read action: a cache miss starts the read in the background
 * and restarts the daemon when it arrives, so Code Vision never waits for the network.
 */
public final class KbLineCodeVisionProvider implements DaemonBoundCodeVisionProvider {
    static final String ID = "corvinos.kb.lines";
    static final long TTL_MS = 45_000;
    static final long FAIL_TTL_MS = 20_000;
    static final int MAX_ENTRIES = 60;

    private record Cached(long at, List<KbLineRows.Row> rows, boolean ok) {
    }

    private static final Map<String, Cached> CACHE = new ConcurrentHashMap<>();
    private static final Map<String, Boolean> INFLIGHT = new ConcurrentHashMap<>();

    @Override
    public @NotNull String getName() {
        return "CorvinOS knowledge base (lines)";
    }

    @Override
    public @NotNull String getId() {
        return ID;
    }

    @Override
    public @NotNull List<CodeVisionRelativeOrdering> getRelativeOrderings() {
        // after the file-level entry: on line 1 the "N decisions · M concepts" entry of KbCodeVisionProvider stays first
        return List.of(new CodeVisionRelativeOrdering.CodeVisionRelativeOrderingAfter(KbCodeVisionProvider.ID));
    }

    @Override
    public @NotNull CodeVisionAnchorKind getDefaultAnchor() {
        return CodeVisionAnchorKind.Top;
    }

    /** The cached rows of one question, or null while they are being read (the read is started then). */
    static List<KbLineRows.Row> rows(KbNav nav, String key, String path) {
        Cached c = CACHE.get(key);
        long now = System.currentTimeMillis();
        if (c != null && now - c.at() < (c.ok() ? TTL_MS : FAIL_TTL_MS)) {
            return c.rows();
        }
        if (INFLIGHT.putIfAbsent(key, Boolean.TRUE) == null) {
            AppExecutorUtil.getAppExecutorService().execute(() -> {
                List<KbLineRows.Row> got = List.of();
                boolean ok = false;
                try {
                    JsonElement body = nav.codeAnchors(path);
                    got = KbLineRows.parse(body);
                    ok = true;
                    if (KbNav.E2E) {
                        KbNav.LOG.info("CorvinOS nav: code-anchors " + path + " -> " + got.size() + " rows");
                    }
                } catch (CorvinClient.CorvinException | RuntimeException e) {
                    KbNav.LOG.info("CorvinOS nav: code-anchors not read (" + e.getMessage() + ")");
                } finally {
                    CACHE.put(key, new Cached(System.currentTimeMillis(), got, ok));
                    INFLIGHT.remove(key);
                }
                if (!got.isEmpty()) {
                    ApplicationManager.getApplication().invokeLater(() -> recompute(nav), ModalityState.nonModal());
                }
            });
        }
        return c != null ? c.rows() : null;
    }

    /**
     * Code Vision of an UNCHANGED file is not recomputed by a daemon restart alone: the pass is skipped while the file's PSI modification
     * stamp equals the one it last ran on (measured in a real PyCharm: the rows arrived, the entry never showed). So the stamp the pass keeps
     * on each editor of this project is cleared, the daemon restarted and this provider invalidated. The stamp's key is internal API, looked
     * up once; when it is not there (another IDE version), the restart and the invalidation still run and the entry shows on the next edit.
     */
    static void recompute(KbNav nav) {
        if (nav.project().isDisposed()) {
            return;
        }
        com.intellij.openapi.util.Key<Object> stamp = stampKey();
        if (stamp != null) {
            for (Editor ed : com.intellij.openapi.editor.EditorFactory.getInstance().getAllEditors()) {
                if (nav.project().equals(ed.getProject())) {
                    ed.putUserData(stamp, null);
                }
            }
        }
        DaemonCodeAnalyzer.getInstance(nav.project()).restart("CorvinOS line anchors were read");
        try {
            com.intellij.codeInsight.codeVision.CodeVisionHost host =
                    nav.project().getService(com.intellij.codeInsight.codeVision.CodeVisionHost.class);
            if (host != null) {
                host.invalidateProvider(new com.intellij.codeInsight.codeVision.CodeVisionHost.LensInvalidateSignal(null, List.of(ID)));
            }
        } catch (RuntimeException | LinkageError e) {
            KbNav.LOG.info("CorvinOS nav: Code Vision invalidation not available (" + e + ")");
        }
    }

    private static volatile boolean stampLooked;
    private static com.intellij.openapi.util.Key<Object> stampKeyValue;

    @SuppressWarnings("unchecked")
    private static com.intellij.openapi.util.Key<Object> stampKey() {
        if (!stampLooked) {
            try {
                Object k = Class.forName("com.intellij.codeInsight.hints.codeVision.CodeVisionPassFactoryKt")
                        .getMethod("access$getPSI_MODIFICATION_STAMP$p").invoke(null);
                if (k instanceof com.intellij.openapi.util.Key<?>) {
                    stampKeyValue = (com.intellij.openapi.util.Key<Object>) k;
                }
            } catch (ReflectiveOperationException | RuntimeException | LinkageError e) {
                KbNav.LOG.info("CorvinOS nav: the Code Vision stamp key is not available (" + e + ")");
            }
            stampLooked = true;
        }
        return stampKeyValue;
    }

    static void clearCache() {
        CACHE.clear();
    }

    @Override
    public @NotNull List<Pair<TextRange, CodeVisionEntry>> computeForEditor(@NotNull Editor editor, @NotNull PsiFile file) {
        VirtualFile vf = file.getOriginalFile().getVirtualFile();
        if (vf == null || !vf.isInLocalFileSystem() || editor.getProject() == null) {
            return List.of();
        }
        KbNav nav = KbNav.get(editor.getProject());
        nav.touch();
        Document doc = editor.getDocument();
        if (!KbNav.scannable(vf, doc.getCharsSequence()) || doc.getLineCount() == 0) {
            return List.of();
        }
        KbNav.FileLink self = nav.entityOfFile(vf);
        List<Pair<TextRange, CodeVisionEntry>> out = self != null ? kbFileEntries(nav, self, doc) : codeFileEntries(nav, vf, doc);
        if (KbNav.E2E && !out.isEmpty()) {
            List<String> texts = new ArrayList<>();
            for (Pair<TextRange, CodeVisionEntry> p : out) {
                texts.add((doc.getLineNumber(p.getFirst().getStartOffset()) + 1) + ":" + ((ClickableTextCodeVisionEntry) p.getSecond()).getText());
            }
            KbNav.LOG.info("CorvinOS nav: line code vision " + vf.getPath() + " -> " + texts);
        }
        return out;
    }

    private static TextRange lineRange(Document doc, int line) {
        int l = Math.max(0, Math.min(line, doc.getLineCount() - 1));
        return new TextRange(doc.getLineStartOffset(l), doc.getLineEndOffset(l));
    }

    private static CodeVisionEntry entry(String text, String tooltip, Runnable click) {
        return new ClickableTextCodeVisionEntry(text, ID, (mouse, ed) -> {
            KbNav.LOG.info("CorvinOS nav: line code vision clicked: " + text);
            AppExecutorUtil.getAppExecutorService().execute(click);
            return Unit.INSTANCE;
        }, null, text, tooltip, List.of());
    }

    private static String titleOf(KbNav nav, String project, KbLineRows.Row r) {
        KbNav.Ent e = nav.entOf(project, r.u().isEmpty() ? r.e() : r.u());
        if (e == null) {
            e = nav.entOf(project, r.e());
        }
        return e == null ? "" : e.title();
    }

    /** A code file: one entry above the first line of every anchored range, per knowledge base in use. */
    private static List<Pair<TextRange, CodeVisionEntry>> codeFileEntries(KbNav nav, VirtualFile vf, Document doc) {
        Path p = KbNav.real(vf.toNioPath());
        Path root = nav.rootOf(p);
        if (root == null) {
            return List.of();
        }
        String rel = root.relativize(p).toString().replace('\\', '/');
        String repo = nav.repoNameOf(root);
        if (repo == null || repo.isEmpty()) {
            return List.of();
        }
        List<Pair<TextRange, CodeVisionEntry>> out = new ArrayList<>();
        for (String project : new ArrayList<>(nav.kbs().keySet())) {
            if (!KbNav.PID_RE.matcher(project).matches()) {
                continue;
            }
            List<KbLineRows.Row> rows = rows(nav, project + "\0" + repo + "\0" + rel, KbLineRows.filePath(project, repo, rel));
            if (rows == null || rows.isEmpty()) {
                continue;
            }
            Map<Integer, List<KbLineRows.Row>> byStart = new LinkedHashMap<>();
            for (KbLineRows.Row r : KbLineRows.lineRows(rows)) {
                byStart.computeIfAbsent(r.s(), k -> new ArrayList<>()).add(r);
            }
            List<Integer> starts = new ArrayList<>(byStart.keySet());
            starts.sort(Integer::compare);
            for (int start : starts) {
                if (out.size() >= MAX_ENTRIES) {
                    break;
                }
                List<KbLineRows.Row> at = byStart.get(start);
                String text = KbLineRows.lensTitle(at, r -> titleOf(nav, project, r));
                StringBuilder tip = new StringBuilder();
                for (KbLineRows.Row r : at) {
                    tip.append(r.e()).append(": ").append(KbLineRows.KIND_WORDS.getOrDefault(r.k(), r.k()))
                            .append(r.c().isEmpty() ? "" : ", commit " + r.c().substring(0, Math.min(9, r.c().length())))
                            .append(r.sym().isEmpty() ? "" : ", in " + r.sym()).append('\n');
                }
                out.add(new Pair<>(lineRange(doc, start - 1), entry(text, tip.toString().trim(), () -> chooseEntity(nav, project, start, rows))));
            }
        }
        return out;
    }

    /** The entries bound to a line: one opens at once, several are offered. */
    private static void chooseEntity(KbNav nav, String project, int line, List<KbLineRows.Row> rows) {
        List<KbLineRows.Row> at = new ArrayList<>();
        List<String> seen = new ArrayList<>();
        for (KbLineRows.Row r : KbLineRows.rowsAt(rows, line)) {
            if (!seen.contains(r.e())) {
                seen.add(r.e());
                at.add(r);
            }
        }
        if (at.size() == 1) {
            openEntity(nav, project, at.get(0));
            return;
        }
        List<String> labels = new ArrayList<>();
        for (KbLineRows.Row r : at) {
            labels.add(r.e() + "  " + titleOf(nav, project, r) + "  (" + KbLineRows.KIND_WORDS.getOrDefault(r.k(), r.k()) + ")");
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (nav.project().isDisposed()) {
                return;
            }
            JBPopupFactory.getInstance().createPopupChooserBuilder(labels)
                    .setTitle("Knowledge bound to line " + line)
                    .setItemChosenCallback(label -> AppExecutorUtil.getAppExecutorService().execute(
                            () -> openEntity(nav, project, at.get(labels.indexOf(label)))))
                    .createPopup().showCenteredInCurrentWindow(nav.project());
        }, ModalityState.nonModal());
    }

    private static void openEntity(KbNav nav, String project, KbLineRows.Row r) {
        KbNav.Ent e = nav.entOf(project, r.u().isEmpty() ? r.e() : r.u());
        if (e == null) {
            e = nav.entOf(project, r.e());
        }
        if (e == null) {
            nav.notify(r.e() + " is not in the graph of \"" + project + "\" any more.");
            return;
        }
        nav.openEntity(e, "line code vision " + r.e());
    }

    /** A knowledge-base file: "Code: n line ranges in m files" above line 1; the click lists the locations and opens one at its line. */
    private static List<Pair<TextRange, CodeVisionEntry>> kbFileEntries(KbNav nav, KbNav.FileLink self, Document doc) {
        String project = self.project();
        String key = self.anchor().key();
        List<KbLineRows.Row> rows = rows(nav, project + "\0entity\0" + key, KbLineRows.entityPath(project, key));
        if (rows == null || rows.isEmpty()) {
            return List.of();
        }
        int ranges = 0;
        java.util.Set<String> files = new java.util.HashSet<>();
        for (KbLineRows.Row r : rows) {
            files.add(r.r() + ":" + r.p());
            if (KbLineRows.LINE_KINDS.contains(r.k()) && r.s() > 0) {
                ranges++;
            }
        }
        String text = "Code: " + ranges + " line " + (ranges == 1 ? "range" : "ranges") + " in " + files.size() + " " + (files.size() == 1 ? "file" : "files");
        return List.of(new Pair<>(lineRange(doc, 0), entry(text, "Where this entry is bound to code", () -> chooseLocation(nav, project, rows))));
    }

    private static void chooseLocation(KbNav nav, String project, List<KbLineRows.Row> rows) {
        List<KbLineRows.Row> list = new ArrayList<>();
        for (KbLineRows.Row r : rows) {
            if (!r.k().equals("touched")) {
                list.add(r);
            }
        }
        list.sort((a, b) -> Integer.compare(KbLineRows.RANK.get(a.k()), KbLineRows.RANK.get(b.k())));
        List<String> labels = new ArrayList<>();
        for (KbLineRows.Row r : list) {
            labels.add(r.r() + ":" + r.p() + ":" + KbLineRows.range(r) + "  (" + KbLineRows.KIND_WORDS.getOrDefault(r.k(), r.k())
                    + (r.sym().isEmpty() ? "" : ", " + r.sym()) + ")");
        }
        if (labels.isEmpty()) {
            nav.notify("No code location is recorded for this entry.");
            return;
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (nav.project().isDisposed()) {
                return;
            }
            JBPopupFactory.getInstance().createPopupChooserBuilder(labels)
                    .setTitle("Code bound to this entry")
                    .setItemChosenCallback(label -> AppExecutorUtil.getAppExecutorService().execute(
                            () -> openRow(nav, project, list.get(labels.indexOf(label)))))
                    .createPopup().showCenteredInCurrentWindow(nav.project());
        }, ModalityState.nonModal());
    }

    /** Opens a row at its first line - only inside a folder of this window, after links are followed (ProjectPaths.resolveConfined). */
    static void openRow(KbNav nav, String project, KbLineRows.Row r) {
        KbNav.AnchorKb a = nav.anchors().get(project);
        Path base = a != null && r.r().equals(a.anchorRepo) ? nav.anchorFolder(a) : nav.folderForRepo(r.r());
        if (base == null) {
            nav.notify("The repository " + r.r() + " is not open in this window, so " + r.p() + " cannot be opened.");
            return;
        }
        ProjectPaths.Resolved res = ProjectPaths.resolveConfined(List.of(base), nav.roots(), r.p(), false);
        if (res.file() == null) {
            nav.notify(res.info());
            return;
        }
        nav.openFile(res.file(), Math.max(1, r.s()), 1, "line anchor " + r.e() + " " + KbLineRows.range(r));
    }
}
