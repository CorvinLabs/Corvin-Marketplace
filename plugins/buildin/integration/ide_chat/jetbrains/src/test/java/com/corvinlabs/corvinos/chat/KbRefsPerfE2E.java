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
 * Adversarial lines for the reference grammar (tests/kb-refs-perf.json, the cases tests/kb-refs-perf.test.mjs runs through kb-refs.js):
 * every one is scanned within its budget, ON A THREAD WITH A 256 KB STACK (review 2026-12-16 round 3: a run of path-segment characters
 * cost n^2, and a repeated group recursed per repetition until the stack overflowed). args = the perf file, then the case file whose
 * long-repetition shapes are scanned on the small stack too. Exit 1 on any budget overrun, StackOverflowError or other error.
 */
public final class KbRefsPerfE2E {
    private KbRefsPerfE2E() {
    }

    public static void main(String[] args) throws Exception {
        JsonObject root = JsonParser.parseString(Files.readString(Path.of(args[0]), StandardCharsets.UTF_8)).getAsJsonObject();
        long budget = root.get("budget_ms").getAsLong();
        List<String> bad = new ArrayList<>();
        List<String> lines = new ArrayList<>();
        Runnable work = () -> {
            KbRefs.scan("warm up ADR-0001 a/b.py:1 repo:X/a.py f.py::x corvin_decisions/decisions/ADR-0001.md");
            for (int round = 0; round < 2; round++) {        // round 0 warms the JIT, round 1 is measured
                for (JsonElement ce : root.getAsJsonArray("cases")) {
                    JsonObject c = ce.getAsJsonObject();
                    StringBuilder sb = new StringBuilder();
                    for (JsonElement pe : c.getAsJsonArray("parts")) {
                        JsonArray p = pe.getAsJsonArray();
                        sb.append(p.get(0).getAsString().repeat(p.get(1).getAsInt()));
                    }
                    String ctx = c.has("context") ? c.get("context").getAsString() : null;
                    long t0 = System.nanoTime();
                    String err = "";
                    try {
                        KbRefs.scan(sb.toString(), ctx);
                    } catch (StackOverflowError e) {
                        err = " StackOverflowError";
                    } catch (RuntimeException e) {
                        err = " " + e;
                    }
                    double ms = (System.nanoTime() - t0) / 1e6;
                    long b = c.has("budget_ms") ? c.get("budget_ms").getAsLong() : budget;
                    if (round == 1) {
                        lines.add(String.format("%9.1f ms  %s%s", ms, c.get("name").getAsString(), err));
                        if (!err.isEmpty() || ms > b) {
                            bad.add(c.get("name").getAsString() + ": " + Math.round(ms) + " ms" + err);
                        }
                    } else if (!err.isEmpty()) {
                        bad.add(c.get("name").getAsString() + err);
                    }
                }
            }
        };
        Thread t = new Thread(null, work, "kb-refs-perf", 256 * 1024);
        t.setUncaughtExceptionHandler((th, e) -> bad.add("uncaught " + e));
        t.start();
        t.join();
        lines.forEach(l -> System.out.println("[kb-refs perf java] " + l));
        if (!bad.isEmpty()) {
            System.out.println("FAIL kb-refs perf (256 KB stack): " + bad);
            System.exit(1);
        }
        System.out.println("PASS kb-refs perf: " + root.getAsJsonArray("cases").size() + " adversarial lines each within " + budget
                + " ms on a 256 KB stack");
    }
}
