package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.JsonPrimitive;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The JetBrains port of the reference grammar (Corvin-Knowledge ADR-2351, task T-0608) against the SAME case fixture as the JavaScript
 * module: every case of tests/kb-refs-cases.json, the normalise / parseQualified / parseRef rules of tests/kb-refs.test.mjs and the speed
 * budget (5 ms per 1 000 lines). Run by jetbrains/test.sh; exit 1 on the first failed group, with every failed case named.
 */
public final class KbRefsE2E {
    private KbRefsE2E() {
    }

    private static int failed;

    private static void check(boolean ok, String what) {
        if (!ok) {
            failed++;
            System.out.println("FAIL " + what);
        }
    }

    private static JsonObject asJson(KbRefs.Ref r, String text) {
        JsonObject o = new JsonObject();
        for (Map.Entry<String, Object> e : r.fields().entrySet()) {
            if (e.getKey().equals("start") || e.getKey().equals("end")) {
                continue;
            }
            o.add(e.getKey(), e.getValue() instanceof Integer n ? new JsonPrimitive(n) : new JsonPrimitive(String.valueOf(e.getValue())));
        }
        o.addProperty("text", text);
        return o;
    }

    /** Deep equality with numbers compared by value (the fixture's 13 is a LazilyParsedNumber, ours an Integer). */
    private static boolean same(JsonElement a, JsonElement b) {
        if (a.isJsonObject() && b.isJsonObject()) {
            JsonObject x = a.getAsJsonObject();
            JsonObject y = b.getAsJsonObject();
            if (!x.keySet().equals(y.keySet())) {
                return false;
            }
            for (String k : x.keySet()) {
                if (!same(x.get(k), y.get(k))) {
                    return false;
                }
            }
            return true;
        }
        if (a.isJsonPrimitive() && b.isJsonPrimitive() && a.getAsJsonPrimitive().isNumber() && b.getAsJsonPrimitive().isNumber()) {
            return a.getAsLong() == b.getAsLong();
        }
        return a.equals(b);
    }

    public static void main(String[] args) throws Exception {
        Path fixture = Path.of(args.length > 0 ? args[0] : "../tests/kb-refs-cases.json");
        JsonArray cases = JsonParser.parseString(Files.readString(fixture, StandardCharsets.UTF_8)).getAsJsonArray();
        check(cases.size() >= 60, "the case fixture has at least 60 cases (" + cases.size() + ")");
        Set<String> kinds = new HashSet<>();
        Set<String> names = new HashSet<>();
        int passed = 0;
        for (JsonElement ce : cases) {
            JsonObject c = ce.getAsJsonObject();
            String name = c.get("name").getAsString();
            check(names.add(name), "case names are unique: " + name);
            String text = c.get("text").getAsString();
            String context = c.has("opts") && c.getAsJsonObject("opts").has("context") ? c.getAsJsonObject("opts").get("context").getAsString() : null;
            JsonArray expect = c.getAsJsonArray("expect");
            List<KbRefs.Ref> got = KbRefs.scan(text, context);
            boolean ok = got.size() == expect.size();
            List<String> why = new ArrayList<>();
            if (!ok) {
                why.add(got.size() + " references instead of " + expect.size() + ": " + got);
            }
            for (int i = 0; ok && i < got.size(); i++) {
                KbRefs.Ref r = got.get(i);
                JsonObject e = expect.get(i).getAsJsonObject();
                kinds.add(e.get("kind").getAsString());
                String slice = text.substring(r.start, r.end);
                if (!slice.equals(e.get("text").getAsString())) {
                    ok = false;
                    why.add("offsets cover " + slice + " instead of " + e.get("text"));
                }
                JsonObject mine = asJson(r, e.get("text").getAsString());
                if (!same(mine, e)) {
                    ok = false;
                    why.add(mine + " != " + e);
                }
            }
            check(ok, "case: " + name + " " + why);
            if (ok) {
                passed++;
            }
        }
        for (String k : List.of("id", "qualified", "uid", "path", "repoPath", "submodule", "symbol", "commit")) {
            check(kinds.contains(k), "a case for " + k);
        }
        System.out.println((passed == cases.size() ? "PASS" : "FAIL") + " kb-refs grammar: " + passed + "/" + cases.size()
                + " cases of tests/kb-refs-cases.json match in Java");

        // a Markdown link's target is never a reference, whatever its text says
        List<KbRefs.Ref> md = KbRefs.scan("[ADR-0264](https://example.org/x)");
        check(md.size() == 1 && md.get(0).kind.equals("id") && md.get(0).value.equals("ADR-0264"), "Markdown link text is the reference");
        check(KbRefs.scan("[x](https://example.org/ADR-0001)").isEmpty(), "Markdown link target is never a reference");
        // normalise and parseQualified follow the engine (kb_lib.norm_id, ULID_RE, the project id grammar)
        check("ADR-0264".equals(KbRefs.normalise("ADR-264")), "normalise ADR-264");
        check("ADR-0264".equals(KbRefs.normalise("adr-0264")), "normalise adr-0264");
        check("ADR-0264".equals(KbRefs.normalise("ADR-0264")), "normalise ADR-0264");
        check("T-0593".equals(KbRefs.normalise("T-0593")), "normalise T-0593");
        check("01KYYNRSD8SGBVQ1HPWD7V0YSS".equals(KbRefs.normalise("01KYYNRSD8SGBVQ1HPWD7V0YSS")), "normalise a uid");
        check(KbRefs.normalise("01KYYNRSD8SGBVQ1HPWD7V0YSI") == null, "I is not Crockford base32");
        check(KbRefs.normalise("hello") == null, "normalise hello");
        check(KbRefs.parseQualified("corvin://kb/demo/ADR-1") == null, "ADR-1 is no id");
        String[] q = KbRefs.parseQualified("corvin://kb/demo/ADR-264");
        check(q != null && q[0].equals("demo") && q[1].equals("ADR-0264"), "parseQualified pads");
        check(KbRefs.parseQualified("corvin://kb/Demo/ADR-0264") == null, "project ids are lower case");
        check(KbRefs.parseQualified("corvin://kb/demo/../ADR-0264") == null, "no traversal in a qualified id");
        // parseRef accepts exactly one reference that is the whole string
        check("ADR-0264".equals(KbRefs.parseRef("ADR-0264").value), "parseRef id");
        check("uid".equals(KbRefs.parseRef("  kb:01KYYNRSD8SGBVQ1HPWD7V0YSS ").kind), "parseRef uid");
        check(KbRefs.parseRef("ADR-0264 ADR-0001") == null, "parseRef two refs");
        check(KbRefs.parseRef("see ADR-0264") == null, "parseRef with text");
        check(KbRefs.parseRef("../../x") == null, "parseRef ../../x");
        check(KbRefs.parseRef("/etc/passwd:1") == null, "parseRef /etc/passwd:1");
        check("path".equals(KbRefs.parseRef("src/.env.local:1").kind), "a path is a reference (refused by kind, not by grammar)");
        check(KbRefs.parseRef("x".repeat(2049)) == null, "parseRef too long");
        check(KbRefs.isEntity(KbRefs.parseRef("corvin://kb/demo/ADR-0001")), "qualified is an entity");
        check(!KbRefs.isEntity(KbRefs.parseRef("repo:CorvinOS/x.py")), "repo path is no entity");

        // speed: 1 000 lines of mixed code scan in at most 5 ms (median of 30, after a warm-up)
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 1000; i++) {
            String[] forms = {
                    "    const value" + i + " = compute(input, " + i + "); // see ADR-0" + String.format("%03d", i % 1000) + " and core/projects/kb_layout.py:" + (i + 1),
                    "    if (x.y && z) { return foo_bar(baz); } // T-0" + (i % 900 + 100) + " https://example.org/a/b.py:" + i,
                    "    # repo:CorvinOS/core/x_" + i + ".py#L" + i + " kb:01KYYNRSD8SGBVQ1HPWD7V0YSS corvin://kb/demo/ADR-0001",
                    "    plain text without any reference at all, just words and numbers " + i + " " + (i * 7)};
            if (i > 0) {
                sb.append('\n');
            }
            sb.append(forms[i % 4]);
        }
        String big = sb.toString();
        for (int i = 0; i < 40; i++) {
            KbRefs.scan(big);
        }
        double[] runs = new double[30];
        for (int i = 0; i < runs.length; i++) {
            long t0 = System.nanoTime();
            KbRefs.scan(big);
            runs[i] = (System.nanoTime() - t0) / 1e6;
        }
        java.util.Arrays.sort(runs);
        double median = runs[runs.length / 2];
        System.out.printf("[kb-refs java] scan of 1 000 lines (%d chars): median %.2f ms, max %.2f ms%n", big.length(), median, runs[runs.length - 1]);
        check(median <= 5, "speed: median " + median + " ms <= 5 ms");
        if (failed > 0) {
            System.out.println("FAIL KbRefsE2E: " + failed + " check(s) failed");
            System.exit(1);
        }
        System.out.println("PASS KbRefsE2E: grammar rules, Markdown targets, normalise, parseQualified, parseRef, speed");
    }
}
