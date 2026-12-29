package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Reads the lines tests/print-kb-glob.py printed from the console's own kb_nav_index.glob_match_any and Python's fnmatch.fnmatch, and
 * answers every line again with {@link KbGlob}; any difference is printed and fails the run (exit 1). jetbrains/test.sh runs it when a
 * CorvinOS checkout is at hand (CORVIN_SRC).
 */
public final class PrintKbGlob {
    private PrintKbGlob() {
    }

    public static void main(String[] args) throws Exception {
        int n = 0;
        int bad = 0;
        for (String line : Files.readAllLines(Path.of(args[0]), StandardCharsets.UTF_8)) {
            if (line.isBlank()) {
                continue;
            }
            JsonObject o = JsonParser.parseString(line).getAsJsonObject();
            String rel = o.get("rel").getAsString();
            List<String> pats = new ArrayList<>();
            for (JsonElement e : o.getAsJsonArray("patterns")) {
                pats.add(e.getAsString());
            }
            String anchor = o.get("anchor_repo") == null || o.get("anchor_repo").isJsonNull() ? null : o.get("anchor_repo").getAsString();
            boolean want = o.get("result").getAsBoolean();
            boolean got = "fnmatch".equals(o.get("op").getAsString()) ? KbGlob.fnmatch(rel, pats.get(0)) : KbGlob.matchAny(rel, pats, anchor);
            n++;
            if (got != want) {
                bad++;
                System.out.println("DIFF " + line + " -> java " + got);
            }
        }
        if (bad > 0 || n == 0) {
            System.out.println("FAIL glob parity: " + bad + " of " + n + " answers differ from Python");
            System.exit(1);
        }
        System.out.println("PASS glob parity: " + n + " answers of kb_nav_index.glob_match_any / fnmatch.fnmatch are identical in Java");
    }
}
