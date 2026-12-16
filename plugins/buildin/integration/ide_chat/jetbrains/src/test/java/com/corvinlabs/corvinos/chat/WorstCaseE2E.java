package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Worst-case inputs for the JetBrains entry points that process knowledge-base text in a read action (tests/kb-nav-worst-case.json, the
 * file tests/worst-case.test.mjs runs in Node): the frontmatter parser of Code Vision on a knowledge-base file, and the anchor index's glob
 * matching for one file with its per-query step budget ({@link KbGlob.Budget}). Each case within its budget, on a 256 KB stack.
 */
public final class WorstCaseE2E {
    private WorstCaseE2E() {
    }

    private static String build(JsonArray parts, int i) {
        StringBuilder sb = new StringBuilder();
        for (JsonElement pe : parts) {
            JsonArray p = pe.getAsJsonArray();
            sb.append(p.get(0).getAsString().replace("{i}", String.valueOf(i)).repeat(p.get(1).getAsInt()));
        }
        return sb.toString();
    }

    private static long used() {
        Runtime rt = Runtime.getRuntime();
        for (int g = 0; g < 4; g++) {
            System.gc();
        }
        return rt.totalMemory() - rt.freeMemory();
    }

    /**
     * The `index` shapes (review 2026-12-16 round 8: preparing every paths: entry compiled it, 0.15-0.8 GB and up to 1.4 s for an ~8 MiB
     * index): what KbNav.AnchorKb keeps when the index is read, and 20 Code Vision queries through one {@link KbGlob.Index}. The heap the
     * prepared index adds (measured after the pattern texts exist, as they do once the JSON is parsed) and the read/query times are bounded.
     */
    private static void indexShapes(JsonObject root, List<String> lines, List<String> bad) {
        long mbBudget = root.get("index_budget_mb").getAsLong();
        long msBudget = root.get("index_budget_ms").getAsLong();
        for (JsonElement se : root.getAsJsonArray("index")) {
            JsonObject sh = se.getAsJsonObject();
            String name = sh.get("name").getAsString();
            String piece = sh.get("piece").getAsString();
            boolean wild = sh.has("wild") && sh.get("wild").getAsBoolean();
            String tail = sh.has("tail") ? sh.get("tail").getAsString() : null;
            List<String> pats = new ArrayList<>();
            long size = 0;
            for (int n = 0; size < 8L * 1024 * 1024 - 5000; n++) {
                String pt = ((wild ? "*x" + n + "/" : "x" + n + "/") + piece.repeat(2100)).substring(0, 2040);
                if (tail != null) {
                    pt = pt.substring(0, pt.length() - tail.length()) + tail;
                }
                pats.add(pt);
                size += pt.length() + 60;
            }
            long h0 = used();
            long t0 = System.nanoTime();
            List<List<KbGlob.Pat>> idx = new ArrayList<>(pats.size());
            for (String pt : pats) {
                idx.add(List.of(KbGlob.prepare(pt)));
            }
            KbGlob.Index gi = new KbGlob.Index();
            double readMs = (System.nanoTime() - t0) / 1e6;
            double maxQ = 0;
            for (int q = 0; q < 20; q++) {
                String rel = q % 2 == 1 ? "src/main" + q + ".py" : "x" + q + "/" + "a".repeat(30);
                KbGlob.Budget b = new KbGlob.Budget();
                long t1 = System.nanoTime();
                for (List<KbGlob.Pat> ps : idx) {
                    if (b.exhausted()) {
                        break;
                    }
                    KbGlob.matchAnyPrepared(rel, ps, null, b, gi);
                }
                maxQ = Math.max(maxQ, (System.nanoTime() - t1) / 1e6);
            }
            double mb = (used() - h0) / 1048576.0;
            lines.add(String.format(java.util.Locale.ROOT, "%9.1f MB  index: %s (%d entries, read %.0f ms, query <= %.0f ms, compiled %d%s)", mb,
                    name, pats.size(), readMs, maxQ, gi.compiledChars(), gi.capHit() ? ", cap reached" : ""));
            if (mb > mbBudget || readMs > msBudget || maxQ > msBudget || gi.compiledChars() > KbGlob.MAX_COMPILED_CHARS) {
                bad.add(name + ": " + Math.round(mb) + " MB, read " + Math.round(readMs) + " ms, query " + Math.round(maxQ) + " ms");
            }
            if (idx.size() != pats.size()) {
                bad.add(name + ": lost entries");   // also keeps both alive until after the measurement
            }
        }
    }

    public static void main(String[] args) throws Exception {
        JsonObject root = JsonParser.parseString(Files.readString(Path.of(args[0]), StandardCharsets.UTF_8)).getAsJsonObject();
        long budget = root.get("budget_ms").getAsLong();
        List<String> bad = new ArrayList<>();
        List<String> lines = new ArrayList<>();
        Runnable work = () -> {
            for (int round = 0; round < 2; round++) {
                for (JsonElement ce : root.getAsJsonArray("frontmatter")) {
                    JsonObject c = ce.getAsJsonObject();
                    List<String> doc = new ArrayList<>();
                    for (JsonElement le : c.getAsJsonArray("lines")) {
                        doc.add(build(le.getAsJsonArray(), 0));
                    }
                    long t0 = System.nanoTime();
                    KbAnchorContract.frontmatterLists(doc);
                    double ms = (System.nanoTime() - t0) / 1e6;
                    if (round == 1) {
                        lines.add(String.format(java.util.Locale.ROOT, "%9.1f ms  frontmatter: %s", ms, c.get("name").getAsString()));
                        if (ms > (c.has("budget_ms") ? c.get("budget_ms").getAsLong() : budget)) {
                            bad.add(c.get("name").getAsString() + ": " + Math.round(ms) + " ms");
                        }
                    }
                }
                for (JsonElement ce : root.getAsJsonArray("anchors")) {
                    JsonObject c = ce.getAsJsonObject();
                    // the index is read once (KbNav.AnchorKb prepares every paths: entry), then one query = one file's Code Vision pass
                    List<List<KbGlob.Pat>> prepared = new ArrayList<>();
                    for (int i = 0; i < c.get("count").getAsInt(); i++) {
                        prepared.add(List.of(KbGlob.prepare(build(c.getAsJsonArray("pattern"), i))));
                    }
                    String path = build(c.getAsJsonArray("path"), 0);
                    KbGlob.Budget b = new KbGlob.Budget();
                    KbGlob.Index gi = new KbGlob.Index();
                    long t0 = System.nanoTime();
                    // KbNav.linksForFile: one budget per knowledge base and file, every decision's paths: through matchAnyPrepared
                    for (List<KbGlob.Pat> ps : prepared) {
                        if (b.exhausted()) {
                            break;
                        }
                        KbGlob.matchAnyPrepared(path, ps, null, b, gi);
                    }
                    double ms = (System.nanoTime() - t0) / 1e6;
                    if (round == 1) {
                        lines.add(String.format(java.util.Locale.ROOT, "%9.1f ms  anchors: %s (budget %s)", ms, c.get("name").getAsString(),
                                b.exhausted() ? "exhausted" : "left"));
                        if (ms > (c.has("budget_ms") ? c.get("budget_ms").getAsLong() : budget)) {
                            bad.add(c.get("name").getAsString() + ": " + Math.round(ms) + " ms");
                        }
                        if (c.has("expect_exhausted") && !c.get("expect_exhausted").getAsBoolean() && b.exhausted()) {
                            bad.add(c.get("name").getAsString() + ": an ordinary index ran out of the budget");
                        }
                    }
                }
            }
        };
        Thread t = new Thread(null, work, "worst-case", 256 * 1024);
        t.setUncaughtExceptionHandler((th, e) -> bad.add("uncaught " + e));
        t.start();
        t.join();
        indexShapes(root, lines, bad);
        lines.forEach(l -> System.out.println("[worst case java] " + l));
        if (!bad.isEmpty()) {
            System.out.println("FAIL worst case: " + bad);
            System.exit(1);
        }
        System.out.println("PASS worst case: " + root.getAsJsonArray("frontmatter").size() + " frontmatter documents and "
                + root.getAsJsonArray("anchors").size() + " anchor-index queries each within " + budget + " ms on a 256 KB stack; "
                + root.getAsJsonArray("index").size() + " ~8 MiB anchor indexes each within " + root.get("index_budget_mb").getAsLong() + " MB and "
                + root.get("index_budget_ms").getAsLong() + " ms");
    }
}
