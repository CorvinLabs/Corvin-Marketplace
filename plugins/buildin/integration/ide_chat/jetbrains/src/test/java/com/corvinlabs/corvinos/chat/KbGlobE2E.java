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
 * The glob cases the console pins for kb_nav_index.glob_match_any (tests/kb-nav-glob-cases.json, a byte-identical copy of CorvinOS
 * core/console/tests/fixtures/kb_nav/glob_cases.json; jetbrains/test.sh compares the two when a checkout is at hand) through the Java
 * port. Exit 1 on any difference.
 */
public final class KbGlobE2E {
    private KbGlobE2E() {
    }

    public static void main(String[] args) throws Exception {
        JsonObject root = JsonParser.parseString(Files.readString(Path.of(args[0]), StandardCharsets.UTF_8)).getAsJsonObject();
        int n = 0;
        int bad = 0;
        for (JsonElement ce : root.getAsJsonArray("cases")) {
            JsonObject c = ce.getAsJsonObject();
            List<String> pats = new ArrayList<>();
            for (JsonElement e : c.getAsJsonArray("patterns")) {
                pats.add(e.getAsString());
            }
            String anchor = c.has("anchor_repo") && !c.get("anchor_repo").isJsonNull() ? c.get("anchor_repo").getAsString() : null;
            boolean got = KbGlob.matchAny(c.get("rel").getAsString(), pats, anchor);
            n++;
            if (got != c.get("expected").getAsBoolean()) {
                bad++;
                System.out.println("FAIL glob case " + c + " -> " + got);
            }
        }
        if (bad > 0 || n == 0) {
            System.out.println("FAIL KbGlobE2E: " + bad + " of " + n + " glob cases differ");
            System.exit(1);
        }
        System.out.println("PASS glob cases: " + n + "/" + n + " cases of the console's glob_cases.json match in Java");
    }
}
