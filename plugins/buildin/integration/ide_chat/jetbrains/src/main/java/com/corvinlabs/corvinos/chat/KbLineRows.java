package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * The parts of the line-level anchors (Corvin-Knowledge ADR-2355) that need no IDE: the request path, the rows a console answer may carry,
 * which rows carry a line, which rows cover a line, and the Code Vision text. The Java twin of {@code vscode/src/lineanchors-core.js}: the
 * same rules, tested on the same cases ({@code KbLineRowsE2E}).
 */
public final class KbLineRows {
    private KbLineRows() {
    }

    /** One row of {@code GET .../code-anchors}: entity id/uid/type, repo, path, first line and count (0 = file level), kind, commit, ... */
    public record Row(String e, String u, String t, String r, String p, int s, int n, String k, String c, String via, String q, String sym) {
    }

    static final Map<String, Integer> RANK = Map.of("declared", 0, "mention", 1, "blame", 2, "evidence", 3, "path", 4, "touched", 5);
    static final Set<String> LINE_KINDS = Set.of("declared", "mention", "blame");
    static final Map<String, String> KIND_WORDS = Map.of(
            "declared", "declared by the entry", "mention", "named on this line", "blame", "introduced by a bound commit",
            "evidence", "task evidence", "path", "named in paths:", "touched", "touched by a bound commit");
    private static final Pattern REPO = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._-]{0,99}");
    private static final Pattern COMMIT = Pattern.compile("[0-9a-f]{7,40}");
    static final int MAX_ROWS = 2000;

    /** {@code /v1/console/plugins/corvin-knowledge/code-anchors?project=<pid>&repo=<repo>&path=<rel>} - every part percent-encoded. */
    public static String filePath(String pid, String repo, String rel) {
        return "/v1/console/plugins/corvin-knowledge/code-anchors?project=" + pid + "&repo=" + enc(repo) + "&path=" + enc(rel);
    }

    /** {@code ...code-anchors?project=<pid>&entity=<id or uid>}. */
    public static String entityPath(String pid, String entity) {
        return "/v1/console/plugins/corvin-knowledge/code-anchors?project=" + pid + "&entity=" + enc(entity);
    }

    /** encodeURIComponent's output: URLEncoder writes a space as '+' and leaves '*' alone, both of which the relay does not admit. */
    static String enc(String s) {
        return URLEncoder.encode(s, StandardCharsets.UTF_8).replace("+", "%20").replace("*", "%2A").replace("%7E", "~");
    }

    private static boolean plainRel(String p) {
        if (p == null || p.isEmpty() || p.length() > 1024 || p.indexOf('\0') >= 0 || p.indexOf('\\') >= 0) {
            return false;
        }
        if (p.startsWith("/") || p.startsWith("~") || (p.length() > 1 && p.charAt(1) == ':')) {
            return false;
        }
        for (String seg : p.split("/", -1)) {
            if (seg.equals("..")) {
                return false;
            }
        }
        return true;
    }

    private static String str(JsonObject o, String k) {
        JsonElement v = o.get(k);
        if (v == null || v.isJsonNull()) {
            return "";
        }
        if (!v.isJsonPrimitive() || !v.getAsJsonPrimitive().isString()) {
            return null;
        }
        String s = v.getAsString();
        return s.length() > 1024 ? null : s;
    }

    private static int num(JsonObject o, String k) {
        JsonElement v = o.get(k);
        if (v == null || !v.isJsonPrimitive() || !v.getAsJsonPrimitive().isNumber()) {
            return -1;
        }
        double d = v.getAsDouble();
        return d >= 0 && d <= 10_000_000 && d == Math.floor(d) ? (int) d : -1;
    }

    /** The rows of an answer, each checked again (the console already drops hostile rows; the editor does not rely on that). */
    public static List<Row> parse(JsonElement body) {
        List<Row> out = new ArrayList<>();
        if (body == null || !body.isJsonObject() || !body.getAsJsonObject().has("rows") || !body.getAsJsonObject().get("rows").isJsonArray()) {
            return out;
        }
        for (JsonElement el : body.getAsJsonObject().getAsJsonArray("rows")) {
            if (out.size() >= MAX_ROWS || !el.isJsonObject()) {
                continue;
            }
            JsonObject o = el.getAsJsonObject();
            String e = str(o, "e"), u = str(o, "u"), t = str(o, "t"), r = str(o, "r"), p = str(o, "p"), k = str(o, "k"), c = str(o, "c");
            String via = str(o, "via"), q = str(o, "q"), sym = str(o, "sym");
            int s = num(o, "s"), n = num(o, "n");
            if (e == null || e.isEmpty() || u == null || t == null || r == null || !REPO.matcher(r).matches() || !plainRel(p) || k == null
                    || !RANK.containsKey(k) || c == null || (!c.isEmpty() && !COMMIT.matcher(c).matches()) || via == null || q == null
                    || sym == null || s < 0 || n < 0) {
                continue;
            }
            out.add(new Row(e, u, t, r, p, s, n, k, c, via, q, sym));
        }
        return out;
    }

    /** Rows that carry a line, strongest kind first, one per (entity, start line, kind). */
    public static List<Row> lineRows(List<Row> rows) {
        Set<String> seen = new HashSet<>();
        List<Row> out = new ArrayList<>();
        for (Row r : rows) {
            if (!LINE_KINDS.contains(r.k()) || r.s() <= 0) {
                continue;
            }
            if (seen.add((r.u().isEmpty() ? r.e() : r.u()) + "\0" + r.s() + "\0" + r.k())) {
                out.add(r);
            }
        }
        out.sort((a, b) -> {
            int x = Integer.compare(RANK.get(a.k()), RANK.get(b.k()));
            if (x != 0) {
                return x;
            }
            x = Integer.compare(a.s(), b.s());
            return x != 0 ? x : a.e().compareTo(b.e());
        });
        return out;
    }

    /** The rows whose range covers {@code line} (1-based). */
    public static List<Row> rowsAt(List<Row> rows, int line) {
        List<Row> out = new ArrayList<>();
        for (Row r : lineRows(rows)) {
            if (r.s() <= line && line <= r.s() + Math.max(r.n(), 1) - 1) {
                out.add(r);
            }
        }
        return out;
    }

    /** {@code ADR-0314 · title} for one entity, {@code ADR-0314, ADR-2125 +2} for several. */
    public static String lensTitle(List<Row> rows, java.util.function.Function<Row, String> titleOf) {
        List<String> ids = new ArrayList<>();
        for (Row r : rows) {
            if (!ids.contains(r.e())) {
                ids.add(r.e());
            }
        }
        if (ids.isEmpty()) {
            return "";
        }
        if (ids.size() == 1) {
            String t = titleOf.apply(rows.get(0));
            if (t == null || t.isEmpty()) {
                return ids.get(0);
            }
            return ids.get(0) + " · " + (t.length() > 48 ? t.substring(0, 47) + "…" : t);
        }
        return String.join(", ", ids.subList(0, 2)) + (ids.size() > 2 ? " +" + (ids.size() - 2) : "");
    }

    /** "12-15", or "file" for a file-level row. */
    public static String range(Row r) {
        return r.s() > 0 ? r.s() + (r.n() > 1 ? "-" + (r.s() + r.n() - 1) : "") : "file";
    }
}
