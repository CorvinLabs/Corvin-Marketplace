package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * tests/kb-nav-resolve-cases.json through the Java port (KbResolve, KbAnchorContract.evidenceInKbRepo) - the same cases
 * tests/kb-resolve.test.mjs runs through vscode/src/kbresolve.js, so the hosts cannot diverge. args = plugin root. Exit 1 on any difference.
 */
public final class KbResolveE2E {
    private KbResolveE2E() {
    }

    private static int bad;

    private static void check(boolean ok, String what) {
        if (!ok) {
            bad++;
            System.out.println("FAIL " + what);
        }
    }

    private static String s(JsonObject o, String k) {
        return o.has(k) && !o.get(k).isJsonNull() ? o.get(k).getAsString() : null;
    }

    private static List<String> list(JsonArray a) {
        List<String> out = new ArrayList<>();
        if (a != null) {
            a.forEach(e -> out.add(e.getAsString()));
        }
        return out;
    }

    private static JsonElement hit(KbResolve.Hit h) {
        if (h == null) {
            return com.google.gson.JsonNull.INSTANCE;
        }
        JsonObject o = new JsonObject();
        o.addProperty("project", h.project());
        JsonArray k = new JsonArray();
        h.keys().forEach(k::add);
        o.add("keys", k);
        if (h.alias() == null) {
            o.add("alias", com.google.gson.JsonNull.INSTANCE);
        } else {
            o.addProperty("alias", h.alias());
        }
        return o;
    }

    public static void main(String[] args) throws Exception {
        JsonObject root = JsonParser.parseString(Files.readString(Path.of(args[0]).resolve("tests/kb-nav-resolve-cases.json"),
                StandardCharsets.UTF_8)).getAsJsonObject();
        int no = 0;
        for (JsonElement ce : root.getAsJsonArray("order")) {
            JsonObject c = ce.getAsJsonObject();
            JsonObject f = c.getAsJsonObject("facts");
            KbResolve.Facts facts = new KbResolve.Facts(list(f.has("docKbs") ? f.getAsJsonArray("docKbs") : null),
                    list(f.has("projectKbs") ? f.getAsJsonArray("projectKbs") : null), s(f, "repoMapKb"),
                    f.has("corvinSource") && f.get("corvinSource").getAsBoolean(), s(f, "fromProject"), s(f, "chatProject"));
            List<String> got = KbResolve.contextOrder(facts);
            check(got.equals(list(c.getAsJsonArray("expected"))), "order '" + s(c, "name") + "': " + got);
            no++;
        }
        int nr = 0;
        for (JsonElement ce : root.getAsJsonArray("resolve")) {
            JsonObject c = ce.getAsJsonObject();
            List<KbResolve.Kb> kbs = new ArrayList<>();
            for (JsonElement ke : c.getAsJsonArray("kbs")) {
                JsonObject k = ke.getAsJsonObject();
                List<KbResolve.E> ents = new ArrayList<>();
                for (JsonElement ee : k.getAsJsonArray("ents")) {
                    JsonArray t = ee.getAsJsonArray();
                    ents.add(new KbResolve.E(t.get(0).getAsString(), t.get(1).getAsString(), t.get(2).getAsString()));
                }
                Map<String, List<String>> former = new LinkedHashMap<>();
                for (Map.Entry<String, JsonElement> fe : k.getAsJsonObject("former").entrySet()) {
                    former.put(fe.getKey(), list(fe.getValue().getAsJsonArray()));
                }
                kbs.add(KbResolve.fromLists(s(k, "project"), ents, former));
            }
            KbResolve.Result r = KbResolve.resolveId(kbs, list(c.getAsJsonArray("order")), s(c, "id"));
            JsonObject got = new JsonObject();
            got.add("winner", hit(r.winner()));
            JsonArray others = new JsonArray();
            r.others().forEach(h -> others.add(hit(h)));
            got.add("others", others);
            got.addProperty("ambiguous", r.ambiguous());
            check(got.equals(c.getAsJsonObject("expected")), "resolve '" + s(c, "name") + "': " + got);
            nr++;
        }
        int ne = 0;
        for (JsonElement ce : root.getAsJsonArray("evidence")) {
            JsonObject c = ce.getAsJsonObject();
            boolean got = KbAnchorContract.evidenceInKbRepo(s(c, "repo"), s(c, "kb_repo"), s(c, "project"));
            check(got == c.get("kb").getAsBoolean(), "evidence '" + s(c, "name") + "': " + got);
            ne++;
        }
        if (bad > 0 || no < 5 || nr < 9 || ne < 10) {
            System.out.println("FAIL KbResolveE2E: " + bad + " differences (" + no + " order, " + nr + " resolve, " + ne + " evidence cases)");
            System.exit(1);
        }
        System.out.println("PASS resolution parity: " + no + " order, " + nr + " resolve and " + ne + " evidence cases of tests/kb-nav-resolve-cases.json"
                + " give the same answers in Java as in kbresolve.js");
    }
}
