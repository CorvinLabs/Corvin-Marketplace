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
                    long t0 = System.nanoTime();
                    // KbNav.linksForFile: one budget per knowledge base and file, every decision's paths: through matchAnyPrepared
                    for (List<KbGlob.Pat> ps : prepared) {
                        if (b.exhausted()) {
                            break;
                        }
                        KbGlob.matchAnyPrepared(path, ps, null, b);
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
        lines.forEach(l -> System.out.println("[worst case java] " + l));
        if (!bad.isEmpty()) {
            System.out.println("FAIL worst case: " + bad);
            System.exit(1);
        }
        System.out.println("PASS worst case: " + root.getAsJsonArray("frontmatter").size() + " frontmatter documents and "
                + root.getAsJsonArray("anchors").size() + " anchor-index queries each within " + budget + " ms on a 256 KB stack");
    }
}
