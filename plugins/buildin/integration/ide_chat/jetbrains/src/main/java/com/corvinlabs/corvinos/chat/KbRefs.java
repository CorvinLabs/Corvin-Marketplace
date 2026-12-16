package com.corvinlabs.corvinos.chat;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The reference grammar of plugin-wide navigation (Corvin-Knowledge ADR-2351) for the JetBrains host: which text names a knowledge
 * entity, a file, a symbol or a commit. A line-by-line port of {@code shared/webview/kb-refs.js} (the webview and the VS Code host use
 * that file); both are pinned by the same case fixture {@code tests/kb-refs-cases.json}, which {@code jetbrains/test.sh} runs through
 * this class ({@code KbRefsE2E}) and diffs against Node ({@code tests/print-kb-refs.mjs} / {@code PrintKbRefs}).
 *
 * <p>Pure functions, no I/O and no IDE class. A reference is only ever derived from the text it matched: a Markdown link target or any
 * other URL is masked and never becomes a reference (ADR-2353 rule 4).
 *
 * <p>Porting notes (the reasons the patterns are not copied verbatim): JavaScript's {@code \s} and {@code trim()} include the Unicode
 * spaces, Java's do not, so {@link #JS_SPACE} stands in for both; JavaScript's {@code \b} before a letter is written as a look-behind
 * for a non-word character; every whole-string test uses {@link Matcher#matches()} because Java's {@code $} also matches before a final
 * line break. {@code \w} and {@code \d} are ASCII in both runtimes (no UNICODE_CHARACTER_CLASS here), and string offsets are UTF-16
 * code units in both.
 */
public final class KbRefs {
    private KbRefs() {
    }

    /** JavaScript's {@code \s} (and what {@code String.prototype.trim} removes): ASCII blanks, NBSP, the Unicode space separators, BOM. */
    static final String JS_SPACE = "\\t\\n\\x0B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF";

    static final String ULID = "[0-9A-HJKMNP-TV-Z]{26}";
    public static final Pattern ULID_RE = Pattern.compile(ULID);
    static final String ID_SRC = "(?:ADR|CONCEPT|IDEA|PLAN|REVIEW|NOTE)-\\d{3,5}|[TE]-\\d{3,5}|I-\\d{2,3}";
    static final Pattern ID_RE = Pattern.compile("(?:" + ID_SRC + ")");
    public static final Pattern PROJECT_RE = Pattern.compile("[a-z0-9][a-z0-9-]{0,27}");
    public static final Pattern REPO_RE = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._-]{0,99}");
    /** The entity type an id prefix names (the directory kb.py writes it to). */
    public static final Map<String, String> TYPE_OF = Map.of("ADR", "decision", "CONCEPT", "concept", "IDEA", "idea", "PLAN", "plan",
            "REVIEW", "review", "NOTE", "note", "T", "task", "E", "epic", "I", "initiative");
    /** Bare T-/E-/I- ids collide with part numbers and error codes: callers link them only when a knowledge base knows them. */
    public static final java.util.Set<String> NEEDS_KNOWN = java.util.Set.of("T", "E", "I");

    // a path segment, a file name with an extension, and the two line-suffix forms (:line[:col] and #Lnn[-Lmm])
    static final String SEG = "[\\w.@~+-]+";
    // "*+": possessive, so java.util.regex repeats the group in a loop instead of recursing once per repetition (a/ x 5 000 overflowed the
    // stack). Same matches as kb-refs.js's greedy "*": a segment holds no separator, so giving a "seg/" back can never let the rest match.
    static final String FILE = "(?:[A-Za-z]:[\\\\/])?(?:" + SEG + "[\\\\/])*+" + SEG + "\\.[A-Za-z][A-Za-z0-9]{0,7}";
    static final String SUFFIX = "(?:#L(\\d{1,7})(?:-L(\\d{1,7}))?|:(\\d{1,7})(?::(\\d{1,5}))?)";

    // Masks: text inside them is never a reference. A URL (only a well-formed corvin://kb/ reference escapes it) and a Markdown link
    // target "](...)".
    static final Pattern URL_RE = Pattern.compile("(?<![A-Za-z0-9_])[A-Za-z][A-Za-z0-9+.-]{1,31}://[^" + JS_SPACE + "<>\"'`]+");
    static final Pattern MD_TARGET_RE = Pattern.compile("\\]\\(([^()" + JS_SPACE + "]*+(?:\\([^()" + JS_SPACE + "]*+\\)[^()" + JS_SPACE + "]*+)*+)\\)");

    /**
     * One grammar form; {@code prio} decides between two matches that start at the same offset (lower wins). {@code start} is a cheap
     * test of the first character and the one before it that every match of {@code re} passes (it restates the pattern's own leading
     * look-behind and first character class): only positions passing it are tried, with {@link Matcher#lookingAt()} on a transparent
     * region, which finds exactly the matches {@link Matcher#find()} finds - the speed budget (5 ms per 1 000 lines) is not reachable
     * with java.util.regex trying the look-behind at every offset.
     */
    private record Form(String kind, int prio, String needle, Pattern notAfter, Pattern re, StartTest start, boolean needsExt) {
        Form(String kind, int prio, String needle, Pattern notAfter, Pattern re, StartTest start) {
            this(kind, prio, needle, notAfter, re, start, false);
        }
    }

    /**
     * Whether the run of path characters from {@code i} (SEG characters, separators, a drive colon) holds a "." followed by a letter:
     * FILE cannot match without one (its last segment is {@code SEG\\.[A-Za-z]}), so the path and symbol forms skip such a start.
     */
    private static boolean hasExtension(String s, int i) {
        int n = s.length();
        for (int j = i; j < n; j++) {
            char c = s.charAt(j);
            if (c == '.' && j + 1 < n && letter(s.charAt(j + 1))) {
                return true;
            }
            if (!(segChar(c) || c == '/' || c == '\\' || (c == ':' && j == i + 1))) {
                return false;
            }
        }
        return false;
    }

    @FunctionalInterface
    private interface StartTest {
        boolean ok(char c, int prev);
    }

    private static boolean word(int c) {
        return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_';
    }

    private static boolean letter(char c) {
        return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z';
    }

    /** A character of SEG ({@code [\w.@~+-]}). */
    private static boolean segChar(char c) {
        return word(c) || c == '.' || c == '@' || c == '~' || c == '+' || c == '-';
    }

    /**
     * The look-behind of the path and symbol forms: {@code (?<![\w./:\\@~+-])} - EVERY path-segment character and the separators, so a
     * run of them is tried once from its start (with "@ ~ +" left out, a run of n "@" cost n^2: review 2026-12-16 round 3).
     */
    private static boolean pathBoundary(int prev) {
        return prev < 0 || !(word(prev) || prev == '.' || prev == '/' || prev == ':' || prev == '\\' || prev == '-' || prev == '@' || prev == '~'
                || prev == '+');
    }

    private static boolean idBoundary(int prev) {
        return prev < 0 || !(word(prev) || prev == '-');
    }

    private static final List<Form> FORMS = List.of(
            new Form("qualified", 0, "corvin://kb/", null,
                    Pattern.compile("corvin://kb/([a-z0-9][a-z0-9-]{0,27})/(" + ULID + "|(?:" + ID_SRC + "))(?![\\w-])"), null),
            new Form("uid", 1, "kb:", Pattern.compile("[\\w-]"),
                    Pattern.compile("kb:(" + ULID + ")(?:@(" + ID_SRC + "))?(?![\\w-])"), null),
            new Form("repoPath", 2, "repo:", Pattern.compile("[\\w/.:-]"),
                    Pattern.compile("repo:([A-Za-z0-9][A-Za-z0-9._-]{0,99})/((?:" + SEG + "/)*+(?:" + SEG + ")?)" + SUFFIX + "?"), null),
            // the folder prefix ((?:[\w.-]+/)* before corvin_decisions/) is found by walking back by hand (submodulePrefix): as a regex
            // it was tried from every "/" of a long a/a/a/... run (n^2) and recursed per repetition
            new Form("submodule", 3, "corvin_decisions/", null,
                    Pattern.compile("corvin_decisions/decisions/(ADR-\\d{3,5})(?:-[\\w.-]*)?\\.md(?![\\w/])"), null),
            new Form("symbol", 4, "::", null,
                    Pattern.compile("(?<![\\w./:\\\\@~+-])(" + FILE + ")::([A-Za-z_][\\w]*+(?:(?:::|\\.)[A-Za-z_][\\w]*+)*+)"),
                    (c, prev) -> segChar(c) && pathBoundary(prev), true),
            new Form("path", 5, ".", null, Pattern.compile("(?<![\\w./:\\\\@~+-])(" + FILE + ")" + SUFFIX + "?(?![\\w/])"),
                    (c, prev) -> segChar(c) && pathBoundary(prev), true),
            new Form("commit", 6, "commit:", Pattern.compile("[\\w-]"), Pattern.compile("commit:([0-9a-f]{7,40})(?![\\w-])"), null),
            new Form("sha", 7, null, null, Pattern.compile("(?<![\\w-])([0-9a-f]{7,40})(?![\\w-])"),
                    (c, prev) -> (c >= '0' && c <= '9' || c >= 'a' && c <= 'f') && idBoundary(prev)),
            new Form("id", 8, "-", null, Pattern.compile("(?<![\\w-])(" + ID_SRC + ")(?![\\w-])"),
                    (c, prev) -> "ACINPRTE".indexOf(c) >= 0 && idBoundary(prev)));

    private static final Pattern SYMBOL_RE = Pattern.compile("[A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*(?:\\(\\))?");
    private static final Pattern SYMBOL_HINT = Pattern.compile("[_.]|\\(\\)$|[a-z][A-Z]|^[A-Z][a-z]+[A-Z]");
    private static final Pattern ADR_NUM = Pattern.compile("adr-(\\d{3,4})", Pattern.CASE_INSENSITIVE);
    private static final Pattern QUALIFIED = Pattern.compile("corvin://kb/([^/]+)/([^/]+)");
    private static final Pattern SEP = Pattern.compile("[\\\\/]");
    private static final Pattern TRAILING_DOTS = Pattern.compile("[.]+$");
    private static final Pattern PREFIX = Pattern.compile("^([A-Z]+)-");

    /**
     * One reference. {@code start}/{@code end} are UTF-16 offsets into the scanned text (end exclusive); the other fields are set only
     * for the kinds that carry them, exactly as the JavaScript objects do (null = the key is absent there).
     */
    public static final class Ref {
        public final int start;
        public final int end;
        public final String kind;
        public final String value;
        public String prefix;
        public String project;
        public String ref;
        public String id;
        public String repo;
        public String path;
        public String name;
        public Integer line;
        public Integer lineEnd;
        public Integer col;

        Ref(int start, int end, String kind, String value) {
            this.start = start;
            this.end = end;
            this.kind = kind;
            this.value = value;
        }

        /** The same reference moved by {@code by} characters (a line's reference into document offsets). */
        public Ref shifted(int by) {
            Ref s = new Ref(start + by, end + by, kind, value);
            s.prefix = prefix;
            s.project = project;
            s.ref = ref;
            s.id = id;
            s.repo = repo;
            s.path = path;
            s.name = name;
            s.line = line;
            s.lineEnd = lineEnd;
            s.col = col;
            return s;
        }

        /** The fields of the JavaScript object, in its key order (start and end first); absent keys are left out. */
        public Map<String, Object> fields() {
            Map<String, Object> m = new java.util.LinkedHashMap<>();
            m.put("start", start);
            m.put("end", end);
            m.put("kind", kind);
            m.put("value", value);
            put(m, "prefix", prefix);
            put(m, "project", project);
            put(m, "ref", ref);
            put(m, "id", id);
            put(m, "repo", repo);
            put(m, "path", path);
            put(m, "name", name);
            put(m, "line", line);
            put(m, "lineEnd", lineEnd);
            put(m, "col", col);
            return m;
        }

        private static void put(Map<String, Object> m, String k, Object v) {
            if (v != null) {
                m.put(k, v);
            }
        }

        @Override
        public String toString() {
            return fields().toString();
        }
    }

    /** JavaScript's {@code String.prototype.trim}. */
    static String jsTrim(String s) {
        int a = 0;
        int b = s.length();
        while (a < b && isJsSpace(s.charAt(a))) {
            a++;
        }
        while (b > a && isJsSpace(s.charAt(b - 1))) {
            b--;
        }
        return s.substring(a, b);
    }

    private static boolean isJsSpace(char c) {
        return c == '\t' || c == '\n' || c == 0x0B || c == '\f' || c == '\r' || c == ' ' || c == 0xA0 || c == 0x1680
                || (c >= 0x2000 && c <= 0x200A) || c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000 || c == 0xFEFF;
    }

    /** An inline-code name that is worth a symbol search: snake_case, qualified, a call, camelCase or PascalCase (the chat's old rule). */
    public static boolean looksLikeSymbol(String t) {
        if (t == null || t.length() < 3 || t.length() > 80 || !SYMBOL_RE.matcher(t).matches()) {
            return false;
        }
        return SYMBOL_HINT.matcher(t).find();
    }

    /** An entity id as the engine stores it (kb_lib.norm_id): ADR- with 3-4 digits is zero-padded to four; a uid is returned unchanged. */
    public static String normalise(String id) {
        if (id == null) {
            return null;
        }
        String s = jsTrim(id);
        if (ULID_RE.matcher(s).matches()) {
            return s;
        }
        Matcher adr = ADR_NUM.matcher(s);
        if (adr.matches()) {
            String n = adr.group(1);
            return "ADR-" + "0".repeat(Math.max(0, 4 - n.length())) + n;
        }
        return ID_RE.matcher(s).matches() ? s : null;
    }

    /** {@code corvin://kb/<project>/<id-or-uid>} as {project, ref}, or null. */
    public static String[] parseQualified(String s) {
        Matcher m = QUALIFIED.matcher(s == null ? "" : jsTrim(s));
        if (!m.matches() || !PROJECT_RE.matcher(m.group(1)).matches()) {
            return null;
        }
        String ref = normalise(m.group(2));
        return ref == null ? null : new String[]{m.group(1), ref};
    }

    private static boolean hasDotDot(String p) {
        for (String part : SEP.split(p, -1)) {
            if ("..".equals(part)) {
                return true;
            }
        }
        return false;
    }

    private static Integer num(String v) {
        return v == null ? null : Integer.valueOf(v);
    }

    private static Ref build(Form form, Matcher m, boolean commits) {
        int start = m.start();
        String text = m.group();
        int end = start + text.length();
        switch (form.kind) {
            case "qualified": {
                String ref = normalise(m.group(2));
                if (ref == null) {
                    return null;
                }
                Ref r = new Ref(start, end, "qualified", ref);
                r.project = m.group(1);
                r.ref = ref;
                return r;
            }
            case "uid": {
                Ref r = new Ref(start, end, "uid", m.group(1));
                if (m.group(2) != null) {
                    r.id = normalise(m.group(2));
                }
                return r;
            }
            case "repoPath": {
                String p = m.group(2);
                int e = end;
                boolean suffixed = m.group(3) != null || m.group(5) != null;
                if (!suffixed) {           // a sentence's full stop is not part of it
                    String t = TRAILING_DOTS.matcher(p).replaceFirst("");
                    e -= p.length() - t.length();
                    p = t;
                }
                if (p.isEmpty() || hasDotDot(p) || !REPO_RE.matcher(m.group(1)).matches()) {
                    return null;
                }
                Ref r = new Ref(start, e, "repoPath", "repo:" + m.group(1) + "/" + p);
                r.repo = m.group(1);
                r.path = p;
                lineSuffix(r, m, 3);
                return r;
            }
            case "submodule": {
                Ref r = new Ref(start, end, "submodule", normalise(m.group(1)));
                r.path = text;
                return r;
            }
            case "symbol": {
                if (hasDotDot(m.group(1))) {
                    return null;
                }
                Ref r = new Ref(start, end, "symbol", m.group(1) + "::" + m.group(2));
                r.path = m.group(1);
                r.name = m.group(2);
                return r;
            }
            case "path": {
                String p = m.group(1);
                boolean suffixed = m.group(2) != null || m.group(4) != null;
                if (!SEP.matcher(p).find() && !suffixed) {
                    return null;            // "v1.2" or "e.g": a dot alone is not a file
                }
                if (hasDotDot(p)) {
                    return null;            // never a link target outside the folder (ADR-2351)
                }
                Ref r = new Ref(start, end, "path", p);
                r.path = p;
                lineSuffix(r, m, 2);
                return r;
            }
            case "commit":
                return new Ref(start, end, "commit", m.group(1));
            case "sha": {
                // a bare SHA is a commit only where the text IS a list of commits: commits:, done_evidence.commit, a commit message
                String v = m.group(1);
                boolean digit = v.chars().anyMatch(Character::isDigit);
                boolean letter = v.chars().anyMatch(c -> c >= 'a' && c <= 'f');
                return commits && digit && letter ? new Ref(start, end, "commit", v) : null;
            }
            case "id": {
                String v = normalise(m.group(1));
                if (v == null) {
                    return null;
                }
                Ref r = new Ref(start, end, "id", v);
                r.prefix = v.split("-")[0];
                return r;
            }
            default:
                return null;
        }
    }

    /** The two suffix forms, groups g/g+1 (#Lnn[-Lmm]) and g+2/g+3 (:line[:col]). */
    private static void lineSuffix(Ref r, Matcher m, int g) {
        if (m.group(g) != null) {
            r.line = num(m.group(g));
            r.lineEnd = num(m.group(g + 1));
        }
        if (m.group(g + 2) != null) {
            r.line = num(m.group(g + 2));
            r.col = num(m.group(g + 3));
        }
    }

    private record Found(Ref r, int prio) {
    }

    /** Every reference in {@code text}: {@link #scan(String, String)} without a context. */
    public static List<Ref> scan(String text) {
        return scan(text, null);
    }

    /**
     * Every reference in {@code text}, in order and without overlaps. {@code context}: "inline-code" also takes a whole-text name such as
     * {@code Parser.run} as a symbol; "commits" (a commits: list, done_evidence.commit or a commit message) also takes a bare 7-40 hex SHA
     * as a commit.
     */
    public static List<Ref> scan(String text, String context) {
        boolean commits = "commits".equals(context);
        String s = text == null ? "" : text;
        if (s.isEmpty()) {
            return List.of();
        }
        List<int[]> masks = new ArrayList<>();
        for (int[] u : urls(s)) {
            masks.add(u);
        }
        Matcher mm = MD_TARGET_RE.matcher(s);
        while (mm.find()) {
            masks.add(new int[]{mm.start() + 2, mm.end() - 1});
        }
        // merged into disjoint, sorted spans, so one binary search answers "does [a, b) touch a mask"
        masks.sort((a, b) -> Integer.compare(a[0], b[0]));
        List<int[]> spans = new ArrayList<>();
        for (int[] m : masks) {
            int[] top = spans.isEmpty() ? null : spans.get(spans.size() - 1);
            if (top != null && m[0] <= top[1]) {
                top[1] = Math.max(top[1], m[1]);
            } else {
                spans.add(new int[]{m[0], m[1]});
            }
        }
        List<Found> found = new ArrayList<>();
        for (Form form : FORMS) {
            if ("sha".equals(form.kind) && !commits) {
                continue;
            }
            if (form.needle != null && !s.contains(form.needle)) {
                continue;
            }
            try {
                scanForm(form, s, commits, spans, found);
            } catch (StackOverflowError e) {
                // backstop: no pattern here recurses per repetition any more (possessive groups, the submodule prefix by hand), but a line
                // no case foresaw must cost this one form, never the IDE's highlighting thread
                found.removeIf(f -> f.prio == form.prio);
            }
        }
        return finish(found, s, context);
    }

    private static void scanForm(Form form, String s, boolean commits, List<int[]> spans, List<Found> found) {
        {
            Matcher m = form.re.matcher(s).useTransparentBounds(true).useAnchoringBounds(false);
            int pos = 0;
            int floor = 0;
            while (next(form, m, s, pos)) {
                pos = m.end() > m.start() ? m.end() : m.start() + 1;
                if (m.group().isEmpty()) {
                    continue;
                }
                if ("submodule".equals(form.kind)) {
                    int st = submodulePrefix(s, m.start(), floor);
                    if (st < 0) {
                        continue;
                    }
                    floor = m.end();
                    Ref r = new Ref(st, m.end(), "submodule", normalise(m.group(1)));
                    r.path = s.substring(st, m.end());
                    if (!masked(spans, r.start, r.end)) {
                        found.add(new Found(r, form.prio));
                    }
                    continue;
                }
                if (form.notAfter != null && m.start() > 0 && form.notAfter.matcher(String.valueOf(s.charAt(m.start() - 1))).matches()) {
                    continue;
                }
                Ref r = build(form, m, commits);
                // a well-formed corvin://kb/ reference is the one URL that IS a reference; every other URL (a malformed one too) is masked
                if (r != null && ("qualified".equals(r.kind) || !masked(spans, r.start, r.end))) {
                    found.add(new Found(r, form.prio));
                }
            }
        }
    }

    /**
     * The start of a submodule match whose corvin_decisions/ begins at {@code k}: the leftmost start the old pattern
     * {@code (?<![\w-])(?:[\w.-]+/)*corvin_decisions/...} found - walk back over "segment/" pairs (a segment is a maximal run of
     * {@code [\w.-]}), never below {@code floor} (where the previous match ended); -1 when the look-behind fails. Linear, no regex. The
     * same walk as kb-refs.js submodulePrefix.
     */
    static int submodulePrefix(String s, int k, int floor) {
        int st = k;
        while (st - 1 >= floor && s.charAt(st - 1) == '/') {
            int j = st - 1;
            while (j - 1 >= floor && (word(s.charAt(j - 1)) || s.charAt(j - 1) == '.' || s.charAt(j - 1) == '-')) {
                j--;
            }
            if (j == st - 1) {
                break;                     // an empty segment ("//"): the chain ends at the "/"
            }
            st = j;
        }
        return st > 0 && (word(s.charAt(st - 1)) || s.charAt(st - 1) == '-') ? -1 : st;
    }

    private static List<Ref> finish(List<Found> found, String s, String context) {
        found.sort((a, b) -> a.r.start != b.r.start ? Integer.compare(a.r.start, b.r.start)
                : a.prio != b.prio ? Integer.compare(a.prio, b.prio) : Integer.compare(b.r.end, a.r.end));
        List<Ref> out = new ArrayList<>();
        int last = 0;
        for (Found f : found) {
            if (f.r.start < last) {
                continue;
            }
            out.add(f.r);
            last = f.r.end;
        }
        if ("inline-code".equals(context) && looksLikeSymbol(jsTrim(s))) {
            boolean whole = false;
            for (Ref r : out) {
                if (r.start == 0 && r.end == s.length()) {
                    whole = true;
                    break;
                }
            }
            if (!whole) {
                String nm = jsTrim(s);
                if (nm.endsWith("()")) {
                    nm = nm.substring(0, nm.length() - 2);
                }
                Ref r = new Ref(0, s.length(), "symbol", nm);
                r.name = nm;
                return List.of(r);
            }
        }
        return Collections.unmodifiableList(out);
    }

    /** The next match at or after {@code from}: {@link Matcher#find(int)}, or for a form with a start test only the positions passing it. */
    private static boolean next(Form form, Matcher m, String s, int from) {
        int n = s.length();
        if (from > n) {
            return false;
        }
        if (form.start == null) {
            m.region(from, n);
            return m.find();
        }
        for (int i = from; i < n; i++) {
            if (form.start.ok(s.charAt(i), i > 0 ? s.charAt(i - 1) : -1) && (!form.needsExt || hasExtension(s, i))) {
                m.region(i, n);
                if (m.lookingAt()) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * The spans URL_RE finds, left to right without overlaps. A URL needs "://" at most 32 characters after its start, so only those
     * starts are tried (same matches as {@code URL_RE.matcher(s).find()} in a loop, without trying the look-behind at every offset).
     */
    private static List<int[]> urls(String s) {
        List<int[]> out = new ArrayList<>();
        if (!s.contains("://")) {
            return out;
        }
        Matcher m = URL_RE.matcher(s).useTransparentBounds(true).useAnchoringBounds(false);
        int n = s.length();
        int pos = 0;
        int k = s.indexOf("://");
        while (k >= 0) {
            boolean hit = false;
            for (int i = Math.max(pos, k - 32); i < k; i++) {
                if (letter(s.charAt(i)) && (i == 0 || !word(s.charAt(i - 1)))) {
                    m.region(i, n);
                    if (m.lookingAt()) {
                        out.add(new int[]{m.start(), m.end()});
                        pos = m.end();
                        hit = true;
                        break;
                    }
                }
            }
            k = s.indexOf("://", hit ? pos : k + 1);
        }
        return out;
    }

    private static boolean masked(List<int[]> spans, int a, int b) {
        int lo = 0;
        int hi = spans.size();
        while (lo < hi) {
            int mid = (lo + hi) >>> 1;
            if (spans.get(mid)[0] < b) {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        return lo > 0 && spans.get(lo - 1)[1] > a;
    }

    /** The single reference that IS the whole string (surrounding blanks allowed), or null: how a message or a URI names one target. */
    public static Ref parseRef(String s) {
        return parseRef(s, null);
    }

    public static Ref parseRef(String s, String context) {
        if (s == null) {
            return null;
        }
        String t = jsTrim(s);
        if (t.isEmpty() || t.length() > 2048) {
            return null;
        }
        List<Ref> refs = scan(t, context);
        return refs.size() == 1 && refs.get(0).start == 0 && refs.get(0).end == t.length() ? refs.get(0) : null;
    }

    /** True for the kinds that name a knowledge entity (and resolve through a knowledge base, not the file system). */
    public static boolean isEntity(Ref r) {
        return r != null && ("id".equals(r.kind) || "qualified".equals(r.kind) || "uid".equals(r.kind) || "submodule".equals(r.kind));
    }

    /** The id prefix of an entity reference's id ("ADR", "T", ...), or "" for a uid. */
    public static String prefixOf(String id) {
        Matcher m = PREFIX.matcher(id == null ? "" : id);
        return m.find() ? m.group(1) : "";
    }
}
