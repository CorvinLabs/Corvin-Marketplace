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
 * The glob matcher against Python itself and against adversarial patterns (review 2026-12-16 round 5).
 * {@code fuzz <file>}: every line of tests/glob-fuzz.py's output ({"name", "pat", "result": Python's fnmatch.fnmatchcase}) must get the same
 * answer from {@link KbGlob#fnmatch}. {@code perf <tests/kb-nav-glob-perf.json>}: every adversarial pattern answers within its budget on a
 * 256 KB stack. Exit 1 on any difference or overrun.
 */
public final class KbGlobFuzzE2E {
    private KbGlobFuzzE2E() {
    }

    private static String build(JsonArray parts) {
        StringBuilder sb = new StringBuilder();
        for (JsonElement pe : parts) {
            JsonArray p = pe.getAsJsonArray();
            sb.append(p.get(0).getAsString().repeat(p.get(1).getAsInt()));
        }
        return sb.toString();
    }

    public static void main(String[] args) throws Exception {
        List<String> bad = new ArrayList<>();
        if (args[0].equals("fuzz")) {
            int n = 0;
            for (String line : Files.readAllLines(Path.of(args[1]), StandardCharsets.UTF_8)) {
                if (line.isEmpty()) {
                    continue;
                }
                JsonObject c = JsonParser.parseString(line).getAsJsonObject();
                boolean want = c.get("result").getAsBoolean();
                boolean got = KbGlob.fnmatch(c.get("name").getAsString(), c.get("pat").getAsString());
                n++;
                if (got != want && bad.size() < 20) {
                    bad.add(line + " -> " + got);
                }
            }
            if (!bad.isEmpty() || n < 1000) {
                System.out.println("FAIL glob fuzz: " + bad.size() + " of " + n + " differ from Python's fnmatch: " + bad);
                System.exit(1);
            }
            System.out.println("PASS glob fuzz: " + n + " random pattern/path pairs give Python's fnmatch answer in Java");
            return;
        }
        JsonObject root = JsonParser.parseString(Files.readString(Path.of(args[1]), StandardCharsets.UTF_8)).getAsJsonObject();
        long budget = root.get("budget_ms").getAsLong();
        List<String> lines = new ArrayList<>();
        Runnable work = () -> {
            for (int round = 0; round < 2; round++) {
                for (JsonElement ce : root.getAsJsonArray("cases")) {
                    JsonObject c = ce.getAsJsonObject();
                    String pat = build(c.getAsJsonArray("pattern"));
                    String path = build(c.getAsJsonArray("path"));
                    long t0 = System.nanoTime();
                    String err = "";
                    try {
                        if (c.has("patterns")) {
                            List<String> pats = new ArrayList<>();
                            for (int i = 0; i < c.get("patterns").getAsInt(); i++) {
                                pats.add(pat + i);
                            }
                            KbGlob.matchAny(path, pats, null);
                        } else {
                            KbGlob.fnmatch(path, pat);
                        }
                    } catch (StackOverflowError | RuntimeException e) {
                        err = " " + e;
                    }
                    double ms = (System.nanoTime() - t0) / 1e6;
                    long b = c.has("budget_ms") ? c.get("budget_ms").getAsLong() : budget;
                    if (round == 1) {
                        lines.add(String.format(java.util.Locale.ROOT, "%9.1f ms  %s%s", ms, c.get("name").getAsString(), err));
                        if (!err.isEmpty() || ms > b) {
                            bad.add(c.get("name").getAsString() + ": " + Math.round(ms) + " ms" + err);
                        }
                    }
                }
            }
        };
        Thread t = new Thread(null, work, "glob-perf", 256 * 1024);
        t.start();
        t.join();
        lines.forEach(l -> System.out.println("[glob perf java] " + l));
        if (!bad.isEmpty()) {
            System.out.println("FAIL glob perf (256 KB stack): " + bad);
            System.exit(1);
        }
        System.out.println("PASS glob perf: " + root.getAsJsonArray("cases").size() + " adversarial patterns each within " + budget + " ms");
    }
}
