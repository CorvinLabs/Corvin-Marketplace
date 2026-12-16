package com.corvinlabs.corvinos.chat;

import com.intellij.codeInsight.codeVision.CodeVisionAnchorKind;
import com.intellij.codeInsight.codeVision.CodeVisionEntry;
import com.intellij.codeInsight.codeVision.CodeVisionRelativeOrdering;
import com.intellij.codeInsight.codeVision.ui.model.ClickableTextCodeVisionEntry;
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
import java.util.List;

/**
 * Code Vision for the knowledge bases (ADR-2352; the JetBrains side of T-0601/T-0603):
 * <ul>
 *   <li>on a code file, one entry above line 1 - "N decisions · M concepts · K tasks" - naming every decision and concept whose
 *   {@code paths:} match the file and every task that touches it, recorded (done_evidence) and inferred (epic implements a matching
 *   decision) labelled apart (ADR-2351 decision 8); a click lists them and opens the chosen entry's file;</li>
 *   <li>on a knowledge-base file, one entry per {@code paths:} item (open the file, reveal a folder, list a glob's matches) and per
 *   {@code docs:} item (open) - the two groups never merged.</li>
 * </ul>
 * It reads the anchor index in memory only; a click opens files only inside this window's folders ({@link KbNav#placeKbPath}).
 */
public final class KbCodeVisionProvider implements DaemonBoundCodeVisionProvider {
    static final String ID = "corvinos.kb";

    @Override
    public @NotNull String getName() {
        return "CorvinOS knowledge base";
    }

    @Override
    public @NotNull String getId() {
        return ID;
    }

    @Override
    public @NotNull List<CodeVisionRelativeOrdering> getRelativeOrderings() {
        return List.of();
    }

    @Override
    public @NotNull CodeVisionAnchorKind getDefaultAnchor() {
        return CodeVisionAnchorKind.Top;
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
            KbNav.LOG.info("CorvinOS nav: code vision " + vf.getPath() + " -> " + texts);
        }
        return out;
    }

    private static TextRange lineRange(Document doc, int line) {
        return new TextRange(doc.getLineStartOffset(line), doc.getLineEndOffset(line));
    }

    private static CodeVisionEntry entry(String text, String tooltip, Runnable click) {
        return new ClickableTextCodeVisionEntry(text, ID, (mouse, ed) -> {
            KbNav.LOG.info("CorvinOS nav: code vision clicked: " + text);
            AppExecutorUtil.getAppExecutorService().execute(click);
            return Unit.INSTANCE;
        }, null, text, tooltip, List.of());
    }

    private static String plural(int n, String one) {
        return n + " " + one + (n == 1 ? "" : "s");
    }

    /** A code file: the decisions, concepts and tasks that name it, in one entry above line 1. */
    private static List<Pair<TextRange, CodeVisionEntry>> codeFileEntries(KbNav nav, VirtualFile vf, Document doc) {
        List<KbNav.FileLink> links = nav.linksForFile(vf);
        if (links.isEmpty()) {
            return List.of();
        }
        int dec = 0;
        int con = 0;
        int rec = 0;
        int inf = 0;
        for (KbNav.FileLink l : links) {
            switch (l.how()) {
                case "decision" -> dec++;
                case "concept" -> con++;
                case "recorded task" -> rec++;
                default -> inf++;
            }
        }
        List<String> parts = new ArrayList<>();
        if (dec > 0) {
            parts.add(plural(dec, "decision"));
        }
        if (con > 0) {
            parts.add(plural(con, "concept"));
        }
        if (rec + inf > 0) {
            parts.add(plural(rec + inf, "task") + (inf > 0 ? " (" + rec + " recorded, " + inf + " inferred)" : ""));
        }
        String text = String.join(" · ", parts);
        return List.of(new Pair<>(lineRange(doc, 0), entry(text, "Knowledge-base entries that name this file", () -> choose(nav, links))));
    }

    /** The list of a file's entries; the chosen one's file opens. */
    private static void choose(KbNav nav, List<KbNav.FileLink> links) {
        List<String> labels = new ArrayList<>();
        for (KbNav.FileLink l : links) {
            labels.add(l.anchor().id() + "  " + l.anchor().title() + "  (" + l.how() + " · " + l.anchor().status() + " · " + l.project() + ")");
        }
        ApplicationManager.getApplication().invokeLater(() -> {
            if (nav.project().isDisposed()) {
                return;
            }
            JBPopupFactory.getInstance().createPopupChooserBuilder(labels)
                    .setTitle("Knowledge-base entries that name this file")
                    .setItemChosenCallback(label -> {
                        KbNav.FileLink l = links.get(labels.indexOf(label));
                        KbNav.Ent e = nav.entOf(l.project(), l.anchor().key());
                        if (e != null) {
                            AppExecutorUtil.getAppExecutorService().execute(() -> nav.openEntity(e, "code vision " + l.anchor().id()));
                        } else {
                            nav.notify(l.anchor().id() + " is not in the graph of \"" + l.project() + "\" any more.");
                        }
                    })
                    .createPopup().showCenteredInCurrentWindow(nav.project());
        }, ModalityState.nonModal());
    }

    /** A knowledge-base file: one entry per paths:/docs: item of its frontmatter (commits: are a JetBrains parity gap, see the README). */
    private static List<Pair<TextRange, CodeVisionEntry>> kbFileEntries(KbNav nav, KbNav.FileLink self, Document doc) {
        List<Pair<TextRange, CodeVisionEntry>> out = new ArrayList<>();
        if (doc.getLineCount() < 2 || !lineText(doc, 0).trim().equals("---")) {
            return out;
        }
        // the shared hand-written frontmatter parser (KbAnchorContract.frontmatterLists = kbresolve.js): no regex, at most FM_MAX_LINES
        // lines, a line longer than FM_MAX_LINE skipped (review 2026-12-16 round 6: the ITEM regex backtracked ~110 s on a long blank run)
        List<String> lines = new ArrayList<>();
        for (int line = 0; line < Math.min(doc.getLineCount(), KbAnchorContract.FM_MAX_LINES); line++) {
            int a = doc.getLineStartOffset(line);
            int b = doc.getLineEndOffset(line);
            lines.add(b - a > KbAnchorContract.FM_MAX_LINE ? longLine() : lineText(doc, line));
        }
        java.util.Map<String, KbAnchorContract.FmList> lists = KbAnchorContract.frontmatterLists(lines);
        List<Object[]> items = new ArrayList<>();         // {key, FmItem}, in line order (commits: are a JetBrains gap)
        for (String key : List.of("paths", "docs")) {
            KbAnchorContract.FmList l = lists.get(key);
            if (l != null) {
                for (KbAnchorContract.FmItem it : l.items()) {
                    items.add(new Object[]{key, it});
                }
            }
        }
        items.sort((x, y) -> Integer.compare(((KbAnchorContract.FmItem) x[1]).line(), ((KbAnchorContract.FmItem) y[1]).line()));
        for (Object[] kv : items) {
            if (out.size() >= 200) {
                break;
            }
            String key = (String) kv[0];
            int line = ((KbAnchorContract.FmItem) kv[1]).line();
            String item = ((KbAnchorContract.FmItem) kv[1]).value();
            String rest = KbGlob.splitRepo(item)[1];
            boolean glob = rest.contains("*") || rest.contains("?") || rest.contains("[");
            boolean folder = rest.endsWith("/");
            String verb = key.equals("docs") ? "open doc" : folder ? "reveal folder" : glob ? "list matches" : "open";
            String project = self.project();
            String what = (key.equals("docs") ? "explains: " : "implements: ") + item;
            out.add(new Pair<>(lineRange(doc, line), entry(verb, what, () -> {
                if (glob && !folder) {
                    listMatches(nav, project, item);
                    return;
                }
                Path p = nav.placeKbPath(project, item, null);
                if (p != null) {
                    nav.openFile(p, 1, 1, "code vision " + item);
                }
            })));
        }
        return out;
    }

    /** The files of the anchor folder a glob matches (kb_nav_index semantics), at most 200, offered in a list. */
    private static void listMatches(KbNav nav, String project, String glob) {
        KbNav.AnchorKb a = nav.anchors().get(project);
        String[] split = KbAnchorContract.safeKbPath(glob);          // the text first: nothing hostile reaches the file system
        if (split == null) {
            nav.notify(KbNav.cut(glob.replace("\0", ""), 200) + " is not a path inside a repository, so it is not listed.");
            return;
        }
        Path base = split[0] != null && (a == null || !split[0].equals(a.anchorRepo)) ? nav.folderForRepo(split[0]) : nav.anchorFolder(a);
        if (base == null) {
            nav.notify("The folder " + glob + " is relative to is not open in this window.");
            return;
        }
        ProjectPaths.Listing listing;
        try {
            // links are not followed into other folders, and a link to a file outside the folder is never listed (ProjectPaths.listGlob);
            // the walk runs under a cancellable progress, off the UI thread, and stops when the person cancels (round 11); git lists the
            // files in a trusted project only (round 12)
            String rest = split[1];
            listing = com.intellij.openapi.progress.ProgressManager.getInstance().runProcessWithProgressSynchronously(() -> {
                com.intellij.openapi.progress.ProgressIndicator ind = com.intellij.openapi.progress.ProgressManager.getInstance().getProgressIndicator();
                return ProjectPaths.listGlob(base, rest, 50_000, 200, () -> ind != null && ind.isCanceled(),
                        com.intellij.ide.trustedProjects.TrustedProjects.isProjectTrusted(nav.project()), nav.roots());
            }, "Listing " + KbNav.cut(glob, 80), true, nav.project());
        } catch (java.io.IOException | RuntimeException e) {
            nav.notify(glob + " could not be listed: " + e.getMessage());
            return;
        }
        List<Path> hits = listing.hits();
        String empty = listing.emptyNotice(glob, String.valueOf(base.getFileName()));
        if (empty != null) {
            nav.notify(empty);
            return;
        }
        List<String> labels = new ArrayList<>();
        for (Path h : hits) {
            labels.add(base.relativize(h).toString());
        }
        ApplicationManager.getApplication().invokeLater(() -> JBPopupFactory.getInstance().createPopupChooserBuilder(labels)
                .setTitle(listing.title(glob, plural(hits.size(), "file")))
                .setItemChosenCallback(label -> {
                    // checked again when chosen: the file must still be inside the folder after following links, and in an open folder
                    String rel = base.relativize(hits.get(labels.indexOf(label))).toString();
                    ProjectPaths.Resolved r = ProjectPaths.resolveConfined(List.of(base), nav.roots(), rel, false);
                    if (r.file() == null) {
                        nav.notify(r.info());
                        return;
                    }
                    nav.openFile(r.file(), 1, 1, "code vision " + glob);
                })
                .createPopup().showCenteredInCurrentWindow(nav.project()), ModalityState.nonModal());
    }

    /** A stand-in for a line too long to parse: longer than FM_MAX_LINE, so the shared parser skips it without reading the text. */
    private static String longLine() {
        return "x".repeat(KbAnchorContract.FM_MAX_LINE + 1);
    }

    private static String lineText(Document doc, int line) {
        return doc.getCharsSequence().subSequence(doc.getLineStartOffset(line), doc.getLineEndOffset(line)).toString();
    }
}
