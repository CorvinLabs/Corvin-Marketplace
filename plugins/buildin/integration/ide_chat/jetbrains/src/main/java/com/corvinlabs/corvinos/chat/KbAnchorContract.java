package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The parts of the anchor-index contract (Corvin-Knowledge ADR-2352, CorvinOS core/console/tests/fixtures/kb_nav/anchors.schema.json)
 * that both IDE hosts must answer the same way, kept free of IntelliJ classes so {@code jetbrains/test.sh} runs them against the shared
 * cases: the evidence kinds of a task card's chip, {@code kb.skipped_reasons}, and the notice a person sees when the index is not
 * usable. The VS Code side is {@code vscode/src/anchors.js} ({@code EVIDENCE_KINDS}, {@code SKIP_REASONS}, {@code anchorsNotice}).
 */
public final class KbAnchorContract {
    private KbAnchorContract() {
    }

    /** Why the console skipped entity rows ({@code kb.skipped_reasons}, in the schema's order; they sum to {@code kb.skipped}). */
    public static final List<String> SKIP_REASONS = List.of("no_path", "not_found", "outside_kb", "not_markdown", "too_large", "unreadable",
            "frontmatter", "duplicate");
    /** Reasons a console between two builds may not send yet (read as 0). */
    static final List<String> SKIP_OPTIONAL = List.of("duplicate");
    /**
     * The evidence kinds of {@code openEvidence {uid, kind}} - the task's done_evidence keys and nothing else. The webview sends exactly
     * these (shared/webview/tv-board.js), and both hosts accept exactly these; another word (for example the chip labels "code", "test")
     * is ignored.
     */
    public static final List<String> EVIDENCE_KINDS = List.of("call_site", "e2e_test", "commit");

    public static boolean isEvidenceKind(String kind) {
        return kind != null && EVIDENCE_KINDS.contains(kind);
    }

    /**
     * Whether a task's done_evidence path is relative to the knowledge base's OWN repository (kb.py's _repo_dir): no repository named, the
     * name of the knowledge base's repository folder ({@code kbRepoPath}'s last part, case-insensitive), or the knowledge base's id. Any
     * other name is a repository of its own. The same rule as VS Code's kbresolve.evidenceBase (tests/kb-nav-resolve-cases.json).
     */
    public static boolean evidenceInKbRepo(String evRepo, String kbRepoPath, String kbProject) {
        if (evRepo == null || evRepo.isEmpty()) {
            return true;
        }
        if (kbRepoPath != null && !kbRepoPath.isEmpty()) {
            String t = kbRepoPath.replaceAll("[\\\\/]+$", "");
            String base = t.substring(Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\')) + 1);
            if (!base.isEmpty() && evRepo.equalsIgnoreCase(base)) {
                return true;
            }
        }
        return kbProject != null && evRepo.equals(kbProject);
    }

    private static final java.util.regex.Pattern REPO_PREFIX = java.util.regex.Pattern.compile("^repo:([A-Za-z0-9][A-Za-z0-9._-]{0,99})/");

    /**
     * A path a knowledge base writes ({@code paths:}, {@code docs:}, done_evidence; optionally {@code repo:<Repo>/<rest>}), checked by its
     * TEXT before anything touches the file system - the same rule as kbresolve.js {@code safeKbPath} on the same cases
     * (tests/kb-nav-path-cases.json): backslashes read as {@code /}; the rest must not be empty, hold a NUL, start with {@code /} or
     * {@code ~} (absolute or UNC: {@code //host/share} makes Windows contact that host), start with a drive, have a part with {@code :}, an
     * empty part inside ({@code a//b}) or a {@code ..} part. Returns {repo (or null), rest}, or null when refused.
     */
    public static String[] safeKbPath(String value) {
        return refusal(value) == null ? split(value) : null;
    }

    /** Why {@link #safeKbPath} refuses a value ("empty", "NUL", "absolute", "drive", "colon", "empty_part", "parent"), or null. */
    public static String refusal(String value) {
        if (value == null || value.isEmpty()) {
            return "empty";
        }
        if (value.indexOf('\0') >= 0) {
            return "NUL";
        }
        String rest = split(value)[1];
        if (rest.isEmpty()) {
            return "empty";
        }
        if (rest.startsWith("/") || rest.startsWith("~")) {
            return "absolute";
        }
        if (rest.matches("(?s)^[A-Za-z]:.*")) {
            return "drive";
        }
        for (String part : rest.split("/", -1)) {
            if (part.contains(":")) {
                return "colon";
            }
        }
        String[] parts = rest.split("/", -1);
        for (int i = 0; i < parts.length - 1; i++) {
            if (parts[i].isEmpty()) {
                return "empty_part";          // "a//b": only a trailing "/" may leave a part empty
            }
        }
        for (String part : parts) {
            if (part.equals("..")) {
                return "parent";
            }
        }
        return null;
    }

    private static String[] split(String value) {
        String v = value.replace('\\', '/');
        java.util.regex.Matcher m = REPO_PREFIX.matcher(v);
        return m.find() ? new String[]{m.group(1), v.substring(m.end())} : new String[]{null, v};
    }

    /** A non-negative integer field, or -1 (absent, not a number, negative or fractional). */
    public static int count(JsonObject o, String k) {
        JsonElement e = o == null ? null : o.get(k);
        if (e == null || !e.isJsonPrimitive() || !e.getAsJsonPrimitive().isNumber()) {
            return -1;
        }
        double d = e.getAsDouble();
        return d >= 0 && d == Math.rint(d) && d <= Integer.MAX_VALUE ? (int) d : -1;
    }

    /**
     * {@code kb.skipped_reasons} when served complete (seven non-negative counts) and consistent (summing to {@code skipped}); otherwise
     * null - also for a console that predates the field. Unknown extra reasons are ignored, not copied.
     */
    public static Map<String, Integer> skippedReasons(JsonObject kb, int skipped) {
        if (kb == null || !kb.has("skipped_reasons") || !kb.get("skipped_reasons").isJsonObject()) {
            return null;
        }
        JsonObject r = kb.getAsJsonObject("skipped_reasons");
        Map<String, Integer> m = new LinkedHashMap<>();
        int sum = 0;
        for (String k : SKIP_REASONS) {
            int n = !r.has(k) && SKIP_OPTIONAL.contains(k) ? 0 : count(r, k);
            if (n < 0) {
                return null;
            }
            m.put(k, n);
            sum += n;
        }
        return sum == skipped ? Collections.unmodifiableMap(m) : null;
    }

    /**
     * The sentence shown when the anchor index is not usable, was served truncated, or skipped many entries - the same wording as
     * {@code anchors.js anchorsNotice}, both pinned by tests/kb-nav-notice-cases.json. null = nothing to say. "Many" = at least 10 rows,
     * or at least a quarter of the rows the graph had; the reasons are the console's counts, largest first, zero counts left out. Order:
     * error, then truncated, then skipped rows.
     */
    public static String notice(String project, String graphState, int indexed, int skipped, Map<String, Integer> reasons, boolean truncated) {
        return notice(project, graphState, null, indexed, skipped, reasons, truncated);
    }

    /** {@code errorReason} = {@code kb.error_reason} ("all_skipped", "budget_exceeded", or null). */
    public static String notice(String project, String graphState, String errorReason, int indexed, int skipped, Map<String, Integer> reasons,
                                boolean truncated) {
        int sk = Math.max(skipped, 0);
        int total = sk + Math.max(indexed, 0);
        String why = "";
        if (reasons != null) {
            List<String> keys = new ArrayList<>();
            for (String k : SKIP_REASONS) {
                Integer n = reasons.get(k);
                if (n != null && n > 0) {
                    keys.add(k);
                }
            }
            keys.sort((a, b) -> {
                int c = Integer.compare(reasons.get(b), reasons.get(a));
                return c != 0 ? c : Integer.compare(SKIP_REASONS.indexOf(a), SKIP_REASONS.indexOf(b));
            });
            StringBuilder sb = new StringBuilder();
            for (String k : keys) {
                sb.append(sb.length() == 0 ? " (" : ", ").append(k.replace('_', ' ')).append(": ").append(reasons.get(k));
            }
            why = sb.length() == 0 ? "" : sb.append(')').toString();
        }
        if ("error".equals(graphState)) {
            if ("budget_exceeded".equals(errorReason)) {
                return "Corvin links for " + project + ": the console stopped indexing this knowledge base - the build exceeded its work budget" + why
                        + "; file lenses and evidence chips are off.";
            }
            if (errorReason != null && !"all_skipped".equals(errorReason)) {
                // a reason this editor does not know yet (graph_unreadable, a later one): named as the console wrote it
                return "Corvin links for " + project + ": the console could not index this knowledge base (" + errorReason.replace('_', ' ') + ")" + why
                        + "; file lenses and evidence chips are off.";
            }
            return sk > 0
                    ? "Corvin links for " + project + ": the console could not index this knowledge base - all " + sk + " entries were skipped" + why + "."
                    : "Corvin links for " + project + ": the console could not read this knowledge base's graph.";
        }
        if (truncated) {
            return "Corvin links for " + project + ": the knowledge base is too large for the anchor index - its entries come without paths, docs,"
                    + " commits and evidence, so file lenses and evidence chips are off.";
        }
        if (sk > 0 && (sk >= 10 || sk * 4 >= total)) {
            return "Corvin links for " + project + ": " + sk + " of " + total + " knowledge-base entries were skipped by the console" + why
                    + "; links to them will not work.";
        }
        return null;
    }

    /**
     * The delay before the ONE retry of an anchor index the console answered 503 with Retry-After ("being built, no cache yet"): the
     * header's whole seconds, clamped to 1..30; an HTTP date, a missing or unreadable value: 5. Same rule as anchors.js retryAfterSeconds.
     */
    public static int retryAfterSeconds(String header) {
        String t = header == null ? "" : header.trim();
        if (!t.matches("[0-9]{1,6}")) {
            return 5;
        }
        return Math.min(30, Math.max(1, Integer.parseInt(t)));
    }

    /** The sentence for a 413: the console refuses an index that is still too large after truncation (same wording as anchors.js). */
    public static String tooLargeNotice(String project) {
        return "Corvin links for " + project + ": the console refuses this knowledge base's anchor index as too large, so file lenses and evidence"
                + " chips are off (links by id still work).";
    }

    /** {@link #notice} from a served {@code kb} object and the body's {@code truncated} flag. */
    public static String notice(JsonObject kb, boolean truncated) {
        String project = kb != null && kb.has("project") && kb.get("project").isJsonPrimitive() ? kb.get("project").getAsString() : "";
        String state = kb != null && kb.has("graph_state") && kb.get("graph_state").isJsonPrimitive() ? kb.get("graph_state").getAsString() : "";
        int skipped = Math.max(count(kb, "skipped"), 0);
        return notice(project, state, errorReason(kb), Math.max(count(kb, "entities"), 0), skipped, skippedReasons(kb, skipped), truncated);
    }

    /**
     * {@code kb.error_reason} as the notice shows it: ANY string (the console adds reasons - graph_unreadable, later ones - and an unknown one
     * never breaks the editor), characters other than letters, digits, {@code _ . -} and space removed, at most 40; anything else null.
     * The same as anchors.js {@code errorReasonOf}.
     */
    public static String errorReason(JsonObject kb) {
        JsonElement e = kb == null ? null : kb.get("error_reason");
        if (e == null || !e.isJsonPrimitive() || !e.getAsJsonPrimitive().isString()) {
            return null;
        }
        String t = e.getAsString().replaceAll("[^A-Za-z0-9_ .-]", "");
        t = t.length() > 40 ? t.substring(0, 40) : t;
        return t.isEmpty() ? null : t;
    }

    // ---- the frontmatter lists of a knowledge-base file (Code Vision on a KB file) - the same functions as kbresolve.js ---------------

    /** Frontmatter lines looked at, and the longest line parsed (a longer one is skipped). */
    public static final int FM_MAX_LINES = 2000;
    public static final int FM_MAX_LINE = 4096;

    /** One list entry: its value and the (0-based) line it is on. */
    public record FmItem(String value, int line) {
    }

    /** One list key: its line and its entries. */
    public record FmList(int line, List<FmItem> items) {
    }

    private static boolean ws(char c) {
        return c == ' ' || c == '\t' || c == '\r' || c == '\f' || c == '\u000B';
    }

    static String trimWs(String t) {
        int a = 0;
        int b = t.length();
        while (a < b && ws(t.charAt(a))) {
            a++;
        }
        while (b > a && ws(t.charAt(b - 1))) {
            b--;
        }
        return t.substring(a, b);
    }

    static String unquote(String v) {
        String t = trimWs(v);
        return t.length() >= 2 && ((t.charAt(0) == '\'' && t.charAt(t.length() - 1) == '\'') || (t.charAt(0) == '"' && t.charAt(t.length() - 1) == '"'))
                ? t.substring(1, t.length() - 1) : t;
    }

    /**
     * One block-list item of a frontmatter line, by hand (the regex it replaces backtracked: "  - a" + 200k blanks + "b" took ~110 s in a
     * read action): optional blanks, "-", a blank, the value; a comment from the first blank followed by "#" is cut; trimmed and unquoted.
     * null when the line is no item, the value is empty or the line is longer than FM_MAX_LINE. kbresolve.js frontmatterItem.
     */
    public static String frontmatterItem(String line) {
        if (line == null || line.length() > FM_MAX_LINE) {
            return null;
        }
        int i = 0;
        while (i < line.length() && ws(line.charAt(i))) {
            i++;
        }
        if (i >= line.length() || line.charAt(i) != '-') {
            return null;
        }
        i++;
        if (i >= line.length() || !ws(line.charAt(i))) {
            return null;
        }
        String rest = line.substring(i);
        for (int k = 1; k < rest.length(); k++) {
            if (rest.charAt(k) == '#' && ws(rest.charAt(k - 1))) {
                int c = k - 1;
                while (c > 0 && ws(rest.charAt(c - 1))) {
                    c--;
                }
                rest = rest.substring(0, c);
                break;
            }
        }
        String v = unquote(rest);
        return v.isEmpty() ? null : v;
    }

    private static boolean keyStart(char c) {
        return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c == '_';
    }

    private static boolean keyChar(char c) {
        return keyStart(c) || c >= '0' && c <= '9' || c == '-';
    }

    /** {key, rest} of a "key: rest" frontmatter line, by hand; null when the line is no key. */
    static String[] frontmatterKey(String line) {
        if (line == null || line.isEmpty() || !keyStart(line.charAt(0))) {
            return null;
        }
        int i = 1;
        while (i < line.length() && keyChar(line.charAt(i))) {
            i++;
        }
        if (i >= line.length() || line.charAt(i) != ':') {
            return null;
        }
        return new String[]{line.substring(0, i), trimWs(line.substring(i + 1))};
    }

    /**
     * The paths:, docs: and commits: lists of a knowledge-base file's frontmatter (block and inline lists), from its lines - the same
     * answer as kbresolve.js frontmatterLists (tests/kb-nav-frontmatter-cases.json). At most FM_MAX_LINES lines; a longer line is skipped.
     */
    public static Map<String, FmList> frontmatterLists(List<String> lines) {
        Map<String, FmList> out = new LinkedHashMap<>();
        if (lines == null || lines.size() < 2 || !trimWs(lines.get(0)).equals("---")) {
            return out;
        }
        FmList cur = null;
        for (int i = 1; i < Math.min(lines.size(), FM_MAX_LINES); i++) {
            String t = lines.get(i);
            if (t.length() > FM_MAX_LINE) {
                continue;
            }
            if (trimWs(t).equals("---")) {
                break;
            }
            String[] k = frontmatterKey(t);
            if (k != null) {
                cur = null;
                if (!k[0].equals("paths") && !k[0].equals("docs") && !k[0].equals("commits")) {
                    continue;
                }
                FmList entry = new FmList(i, new ArrayList<>());
                out.put(k[0], entry);
                if (k[1].startsWith("[")) {
                    String inner = k[1].substring(1);
                    if (inner.endsWith("]")) {
                        inner = inner.substring(0, inner.length() - 1);
                    }
                    for (String x : inner.split(",", -1)) {
                        String v = unquote(x);
                        if (!v.isEmpty()) {
                            entry.items().add(new FmItem(v, i));
                        }
                    }
                } else if (k[1].isEmpty() || k[1].charAt(0) == '#') {
                    cur = entry;
                }
                continue;
            }
            String v = frontmatterItem(t);
            if (cur != null && v != null) {
                cur.items().add(new FmItem(v, i));
            } else if (cur != null && !trimWs(t).isEmpty() && !ws(t.charAt(0))) {
                cur = null;
            }
        }
        return out;
    }
}
