package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonParser;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The line-level anchors in Java ({@link KbLineRows}, Corvin-Knowledge ADR-2355) on the same cases as tests/lineanchors.test.mjs for
 * vscode/src/lineanchors-core.js: the request paths and the relay that admits exactly them, the rows an answer may carry, which rows carry
 * a line and cover one, the Code Vision text. Exit 1 on any difference.
 */
public final class KbLineRowsE2E {
    private KbLineRowsE2E() {
    }

    private static int bad;
    private static int ok;

    private static void check(boolean cond, String what) {
        if (cond) {
            ok++;
        } else {
            bad++;
            System.out.println("FAIL " + what);
        }
    }

    private static KbLineRows.Row row(String e, String k, int s, int n) {
        return new KbLineRows.Row(e, "U" + e, "decision", "CorvinOS", "src/a.py", s, n, k, "", "", "", "");
    }

    public static void main(String[] args) {
        // the request paths: encoded like encodeURIComponent, admitted by the relay
        String f = KbLineRows.filePath("corvin", "CorvinOS", "core/console/x y/ü.py");
        check(f.equals("/v1/console/plugins/corvin-knowledge/code-anchors?project=corvin&repo=CorvinOS&path=core%2Fconsole%2Fx%20y%2F%C3%BC.py"), "file path " + f);
        check(CorvinClient.isAllowedApi("GET", f), "relay admits " + f);
        check(CorvinClient.isAllowedApi("GET", KbLineRows.entityPath("demo", "01MA0ZCMJFPTS339VSPCFSZMSM")), "relay admits an entity by uid");
        check(CorvinClient.isAllowedApi("GET", KbLineRows.entityPath("corvin", "ADR-0264")), "relay admits an entity by id");
        check(CorvinClient.isAllowedApi("GET", KbLineRows.filePath("corvin", "CorvinOS", "a*b~c.py")), "relay admits an encoded * and a ~");
        String base = "/v1/console/plugins/corvin-knowledge/code-anchors";
        for (String no : new String[]{base, base + "?project=corvin", base + "?project=corvin&path=a.py", base + "?project=corvin&repo=R",
                base + "?project=corvin&repo=R&path=a.py&line=3", base + "?project=corvin&entity=ADR-1&repo=R&path=a.py",
                base + "?project=Corvin&entity=ADR-1", base + "?project=corvin&entity=ADR 1", base + "?project=corvin&entity=a/b",
                base + "?project=corvin&repo=../R&path=a.py", base + "?project=corvin&repo=R&path=../../etc/passwd",
                base + "/x?project=corvin&entity=ADR-1", base + "?project=corvin&entity=ADR-1&x=1"}) {
            check(!CorvinClient.isAllowedApi("GET", no), "relay refuses " + no);
        }
        for (String m : new String[]{"POST", "PUT", "DELETE", "PATCH"}) {
            check(!CorvinClient.isAllowedApi(m, base + "?project=corvin&entity=ADR-1"), "relay refuses " + m);
        }
        // the rows an answer may carry
        List<KbLineRows.Row> parsed = KbLineRows.parse(JsonParser.parseString("{\"rows\": ["
                + "{\"e\":\"ADR-1\",\"u\":\"U1\",\"t\":\"decision\",\"r\":\"CorvinOS\",\"p\":\"src/a.py\",\"s\":10,\"n\":5,\"k\":\"blame\",\"c\":\"" + "a".repeat(40) + "\"},"
                + "{\"e\":\"ADR-1\",\"r\":\"CorvinOS\",\"p\":\"/etc/passwd\",\"s\":1,\"n\":1,\"k\":\"blame\"},"
                + "{\"e\":\"ADR-1\",\"r\":\"CorvinOS\",\"p\":\"a/../../b\",\"s\":1,\"n\":1,\"k\":\"blame\"},"
                + "{\"e\":\"ADR-1\",\"r\":\"CorvinOS\",\"p\":\"C:\\\\x\",\"s\":1,\"n\":1,\"k\":\"blame\"},"
                + "{\"e\":\"ADR-1\",\"r\":\"../R\",\"p\":\"a.py\",\"s\":1,\"n\":1,\"k\":\"blame\"},"
                + "{\"e\":\"ADR-1\",\"r\":\"CorvinOS\",\"p\":\"a.py\",\"s\":1,\"n\":1,\"k\":\"exec\"},"
                + "{\"e\":\"ADR-1\",\"r\":\"CorvinOS\",\"p\":\"a.py\",\"s\":-1,\"n\":1,\"k\":\"blame\"},"
                + "{\"e\":\"ADR-1\",\"r\":\"CorvinOS\",\"p\":\"a.py\",\"s\":1,\"n\":1,\"k\":\"blame\",\"c\":\"not-a-hash\"},"
                + "{\"e\":\"\",\"r\":\"CorvinOS\",\"p\":\"a.py\",\"s\":1,\"n\":1,\"k\":\"blame\"}, 7, \"x\"]}"));
        check(parsed.size() == 1 && parsed.get(0).s() == 10, "only the well-formed row survives: " + parsed);
        check(KbLineRows.parse(JsonParser.parseString("{\"kb\":{}}")).isEmpty(), "an answer without rows has none");
        // which rows carry a line, strongest first, duplicates collapsed
        List<KbLineRows.Row> rows = new ArrayList<>(List.of(row("ADR-1", "path", 0, 0), row("ADR-1", "touched", 3, 1), row("ADR-1", "evidence", 0, 0),
                row("ADR-1", "blame", 20, 3), row("ADR-1", "mention", 22, 1), row("ADR-1", "blame", 20, 3), row("ADR-1", "declared", 40, 2)));
        List<String> order = new ArrayList<>();
        for (KbLineRows.Row r : KbLineRows.lineRows(rows)) {
            order.add(r.k() + ":" + r.s());
        }
        check(order.equals(List.of("declared:40", "mention:22", "blame:20")), "line rows " + order);
        // which rows cover a line
        List<KbLineRows.Row> two = List.of(row("ADR-1", "blame", 10, 5), row("ADR-2", "mention", 12, 1));
        check(KbLineRows.rowsAt(two, 9).isEmpty(), "line 9 is not covered");
        check(KbLineRows.rowsAt(two, 10).size() == 1, "line 10 is the first of the range");
        check(KbLineRows.rowsAt(two, 12).size() == 2 && KbLineRows.rowsAt(two, 12).get(0).e().equals("ADR-2"), "line 12: the mention first");
        check(KbLineRows.rowsAt(two, 14).size() == 1 && KbLineRows.rowsAt(two, 15).isEmpty(), "line 14 is the last, 15 is out");
        // the Code Vision text
        Map<String, String> titles = Map.of("ADR-1", "The first decision", "ADR-2", "x".repeat(80));
        check(KbLineRows.lensTitle(List.of(row("ADR-1", "blame", 1, 1)), r -> titles.get(r.e())).equals("ADR-1 · The first decision"), "one entity");
        check(KbLineRows.lensTitle(List.of(row("ADR-2", "blame", 1, 1)), r -> titles.get(r.e())).equals("ADR-2 · " + "x".repeat(47) + "…"), "a long title is cut");
        check(KbLineRows.lensTitle(List.of(row("ADR-1", "blame", 1, 1), row("ADR-2", "mention", 1, 1), row("ADR-3", "blame", 1, 1)),
                r -> titles.get(r.e())).equals("ADR-1, ADR-2 +1"), "several entities");
        check(KbLineRows.range(row("A", "blame", 12, 4)).equals("12-15") && KbLineRows.range(row("A", "path", 0, 0)).equals("file"), "ranges");
        System.out.println((bad == 0 ? "PASS" : "FAIL") + " line anchors (KbLineRows): " + ok + " checks, " + bad + " failed");
        System.exit(bad == 0 ? 0 : 1);
    }
}
