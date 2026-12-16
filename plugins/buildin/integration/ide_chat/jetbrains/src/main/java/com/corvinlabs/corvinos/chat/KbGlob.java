package com.corvinlabs.corvinos.chat;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The glob rule of the anchor index (Corvin-Knowledge ADR-2352): which file a {@code paths:} / {@code docs:} entry names. An exact port of
 * the console's {@code kb_nav_index.glob_match_any} - {@code scripts/adr_graph.py} {@code _glob_match_any} semantics (Python's
 * {@code fnmatch.fnmatch}, POSIX: {@code *} crosses {@code /}, {@code ?} is one character, {@code [...]} a class with {@code !} negation)
 * plus its two extensions: a pattern ending in {@code /} names a folder and matches everything under it, and {@code repo:<Repo>/} selects
 * the repository ({@code repo:<anchor_repo>/} counts as unqualified). Pinned by {@code tests/kb-nav-glob-cases.json} (a copy of the
 * console's {@code core/console/tests/fixtures/kb_nav/glob_cases.json}) in {@code KbGlobE2E}, and against the Python implementation
 * itself by {@code PrintKbGlob} when jetbrains/test.sh finds a CorvinOS checkout.
 */
public final class KbGlob {
    private KbGlob() {
    }

    private static final Pattern REPO_PREFIX = Pattern.compile("^repo:([A-Za-z0-9][A-Za-z0-9._-]{0,99})/");
    private static final Map<String, Compiled> CACHE = new ConcurrentHashMap<>();
    private static final int CACHE_MAX = 4096;

    /** {repo or null, the rest}: {@code kb_nav_index._split_repo}. */
    static String[] splitRepo(String value) {
        Matcher m = REPO_PREFIX.matcher(value);
        return m.find() ? new String[]{m.group(1), value.substring(m.end())} : new String[]{null, value};
    }

    /** {@code kb_nav_index.glob_match_any(rel, patterns, anchor_repo=anchorRepo)}. */
    public static boolean matchAny(String rel, Iterable<String> patterns, String anchorRepo) {
        return matchAny(rel, patterns, anchorRepo, null);
    }

    /** One {@code paths:} entry prepared ONCE when the anchor index is read: its repository, rest and compiled glob (null for a folder). */
    public record Pat(String repo, String rest, boolean folder, Compiled glob) {
    }

    /** {@link Pat} of a pattern (the same split as {@link #matchAny}; a pattern above MAX_GLOB is kept but never matches). */
    public static Pat prepare(String pattern) {
        String[] ps = splitRepo(pattern.replace('\\', '/'));
        boolean folder = ps[1].endsWith("/");
        return new Pat(ps[0], ps[1], folder, folder || ps[1].length() > MAX_GLOB ? null : new Compiled(compile(ps[1])));
    }

    /**
     * {@link #matchAny} over prepared patterns: nothing is compiled per query (review 2026-12-16 round 7: 80 000 patterns were recompiled
     * on every Code Vision pass once the compile cache was full), every pattern charged to {@code budget}.
     */
    public static boolean matchAnyPrepared(String rel, List<Pat> patterns, String anchorRepo, Budget budget) {
        String r = rel.replace('\\', '/');
        String[] rs = splitRepo(r);
        String rRepo = anchorRepo != null && anchorRepo.equals(rs[0]) ? null : rs[0];
        String rRest = rs[1];
        for (Pat p : patterns) {
            if (budget != null && budget.exhausted) {
                return false;
            }
            String pRepo = anchorRepo != null && anchorRepo.equals(p.repo()) ? null : p.repo();
            if (!java.util.Objects.equals(pRepo, rRepo)) {
                continue;
            }
            if (p.folder()) {
                if (rRest.startsWith(p.rest())) {
                    return true;
                }
                continue;
            }
            if (p.glob() != null && matchCompiled(rRest, p.glob(), budget)) {
                return true;
            }
        }
        return false;
    }

    /** {@link #matchAny(String, Iterable, String)} charged to {@code budget} (null: unlimited); an exhausted budget answers false. */
    public static boolean matchAny(String rel, Iterable<String> patterns, String anchorRepo, Budget budget) {
        String r = rel.replace('\\', '/');
        String[] rs = splitRepo(r);
        String rRepo = rs[0];
        String rRest = rs[1];
        if (anchorRepo != null && anchorRepo.equals(rRepo)) {
            rRepo = null;
        }
        for (String pattern : patterns) {
            if (budget != null && budget.exhausted) {
                return false;
            }
            if (pattern == null || pattern.isEmpty()) {
                continue;
            }
            String[] ps = splitRepo(pattern.replace('\\', '/'));
            String pRepo = ps[0];
            String pRest = ps[1];
            if (anchorRepo != null && anchorRepo.equals(pRepo)) {
                pRepo = null;
            }
            if (!java.util.Objects.equals(pRepo, rRepo)) {
                continue;
            }
            if (pRest.endsWith("/")) {
                if (rRest.startsWith(pRest)) {
                    return true;
                }
                continue;
            }
            if (fnmatch(rRest, pRest, budget)) {
                return true;
            }
        }
        return false;
    }

    /** The work one query (one file, one Code Vision pass) may spend on globs - the same number as anchors.js GLOB_STEP_BUDGET. */
    public static final long STEP_BUDGET = 2_000_000L;

    /** A step budget for one query; {@code exhausted} once a charge did not fit (then every further match answers false). */
    public static final class Budget {
        long left;
        boolean exhausted;

        public Budget() {
            this(STEP_BUDGET);
        }

        public Budget(long steps) {
            this.left = steps;
        }

        boolean spend(long n) {
            if (exhausted || left < n) {
                exhausted = true;
                left = 0;
                return false;
            }
            left -= n;
            return true;
        }

        public boolean exhausted() {
            return exhausted;
        }
    }

    /** The first index of {@code needle} in {@code hay[0, limit)} at or after {@code from} - KMP, linear (anchors.js kmpIndexOf). */
    static int indexOf(String hay, int limit, String needle, int from) {
        int m = needle.length();
        if (m == 0) {
            return from <= limit ? from : -1;
        }
        int[] fail = new int[m];
        for (int i = 1, k = 0; i < m; i++) {
            while (k > 0 && needle.charAt(i) != needle.charAt(k)) {
                k = fail[k - 1];
            }
            if (needle.charAt(i) == needle.charAt(k)) {
                k++;
            }
            fail[i] = k;
        }
        for (int i = from, k = 0; i < limit; i++) {
            while (k > 0 && hay.charAt(i) != needle.charAt(k)) {
                k = fail[k - 1];
            }
            if (hay.charAt(i) == needle.charAt(k)) {
                k++;
            }
            if (k == m) {
                return i - m + 1;
            }
        }
        return -1;
    }

    /**
     * A pattern longer than this many UTF-16 units never matches - the console's MAX_STRING_CHARS, KbNav.MAX_ENTRY and anchors.js (2 *
     * MAX_GLOB); the per-query step budget ({@link Budget}) bounds the cost of shorter ones.
     */
    static final int MAX_GLOB = 2048;

    /**
     * Python's {@code fnmatch.fnmatch(name, pat)} on POSIX (no case folding) WITHOUT a backtracking regex (review 2026-12-16 round 5: the
     * old translation into java.util.regex backtracked - {@code "*a" x 10 + "*b"} cost 16 s): the pattern is parsed exactly as Python's
     * {@code fnmatch.translate} (3.11/3.12) parses it into one-character tokens and stars ({@link #compile}), and matched with a single
     * star back-track pointer - O(len(name) * len(pat)), no recursion, code points like Python's str. The same algorithm as
     * {@code vscode/src/anchors.js} {@code compileGlob}/{@code fnmatch}; both are held to Python by tests/kb-nav-glob-cases.json, the fuzz
     * of tests/glob-fuzz.py and tests/kb-nav-glob-perf.json.
     */
    public static boolean fnmatch(String name, String pat) {
        return fnmatch(name, pat, null);
    }

    /**
     * {@link #fnmatch(String, String)} charged to {@code budget} (null: unlimited) exactly as anchors.js charges it: 1 per call, the text
     * length plus the segment length per literal-segment search, 1 per step of the star matcher; an exhausted budget answers false.
     */
    public static boolean fnmatch(String name, String pat, Budget budget) {
        if (name == null || pat == null || pat.length() > MAX_GLOB) {
            return false;
        }
        Compiled g = CACHE.get(pat);
        if (g == null) {
            // a one-off compile is charged its pattern length (an index never compiles per query: prepare/matchAnyPrepared)
            if (budget != null && !budget.spend(pat.length())) {
                return false;
            }
            g = new Compiled(compile(pat));
            if (CACHE.size() >= CACHE_MAX) {
                CACHE.clear();
            }
            CACHE.put(pat, g);
        }
        return matchCompiled(name, g, budget);
    }

    /** One compiled pattern against a name, charged as anchors.js fnmatch charges it. */
    static boolean matchCompiled(String name, Compiled g, Budget budget) {
        if (budget != null && !budget.spend(1)) {
            return false;
        }
        // fast paths that never change the answer (the same as anchors.js): an all-literal pattern is one comparison; the literal run
        // before the first and after the last non-literal token must start and end the name; every literal run between must occur in order
        if (g.literal != null) {
            return name.equals(g.literal);
        }
        if (!name.startsWith(g.prefix) || !name.endsWith(g.suffix) || name.length() < g.prefix.length() + g.suffix.length()) {
            return false;
        }
        int pos = g.prefix.length();
        int limit = name.length() - g.suffix.length();
        for (String seg : g.segments) {
            if (budget != null && !budget.spend((long) (limit - pos) + seg.length())) {
                return false;
            }
            int found = indexOf(name, limit, seg, pos);
            if (found < 0) {
                return false;
            }
            pos = found + seg.length();
        }
        Tok[] toks = g.toks;
        int[] s = name.codePoints().toArray();
        int p = 0;
        int k = 0;
        int starP = -1;
        int starK = 0;
        while (k < s.length) {
            if (budget != null && !budget.spend(1)) {
                return false;
            }
            if (p < toks.length && toks[p].t != STAR && toks[p].matches(s[k])) {
                p++;
                k++;
            } else if (p < toks.length && toks[p].t == STAR) {
                starP = p;
                starK = k;
                p++;
            } else if (starP >= 0) {
                p = starP + 1;
                starK++;
                k = starK;
            } else {
                return false;
            }
        }
        while (p < toks.length && toks[p].t == STAR) {
            p++;
        }
        return p == toks.length;
    }

    /** A compiled pattern: its tokens, the whole pattern when it has no wildcard, and the literal runs that must start and end a name. */
    public static final class Compiled {
        final Tok[] toks;
        final String literal;
        final String prefix;
        final String suffix;
        final List<String> segments;

        Compiled(Tok[] toks) {
            this.toks = toks;
            int pre = 0;
            while (pre < toks.length && toks[pre].t == LIT) {
                pre++;
            }
            int suf = toks.length;
            while (suf > pre && toks[suf - 1].t == LIT) {
                suf--;
            }
            this.prefix = lits(toks, 0, pre);
            this.suffix = lits(toks, suf, toks.length);
            this.literal = pre == toks.length ? prefix : null;
            List<String> segs = new ArrayList<>();
            for (int q = pre; q < suf; ) {
                if (toks[q].t != LIT) {
                    q++;
                    continue;
                }
                int e = q;
                while (e < suf && toks[e].t == LIT) {
                    e++;
                }
                segs.add(lits(toks, q, e));
                q = e;
            }
            this.segments = segs;
        }

        private static String lits(Tok[] toks, int from, int to) {
            StringBuilder b = new StringBuilder();
            for (int i = from; i < to; i++) {
                b.appendCodePoint(toks[i].c);
            }
            return b.toString();
        }
    }

    static final int STAR = 0;
    static final int ANY = 1;
    static final int LIT = 2;
    static final int SET = 3;
    static final int NONE = 4;

    /** One token: a star, any one code point, a literal code point, a class (ranges, negated or not), or nothing (an empty class). */
    static final class Tok {
        final int t;
        final int c;
        final boolean neg;
        final int[] ranges;          // lo, hi, lo, hi, ...

        Tok(int t, int c, boolean neg, int[] ranges) {
            this.t = t;
            this.c = c;
            this.neg = neg;
            this.ranges = ranges;
        }

        boolean matches(int cp) {
            switch (t) {
                case ANY:
                    return true;
                case LIT:
                    return c == cp;
                case SET: {
                    boolean in = false;
                    for (int r = 0; r < ranges.length; r += 2) {
                        if (cp >= ranges[r] && cp <= ranges[r + 1]) {
                            in = true;
                            break;
                        }
                    }
                    return in != neg;
                }
                default:
                    return false;
            }
        }
    }

    /** Python's {@code fnmatch.translate} parse of {@code pat} (code points) into tokens. */
    static Tok[] compile(String patStr) {
        int[] pat = patStr.codePoints().toArray();
        int n = pat.length;
        List<Tok> toks = new ArrayList<>();
        int i = 0;
        while (i < n) {
            int c = pat[i];
            i++;
            if (c == '*') {
                if (toks.isEmpty() || toks.get(toks.size() - 1).t != STAR) {
                    toks.add(new Tok(STAR, 0, false, null));
                }
            } else if (c == '?') {
                toks.add(new Tok(ANY, 0, false, null));
            } else if (c == '[') {
                int j = i;
                if (j < n && pat[j] == '!') {
                    j++;
                }
                if (j < n && pat[j] == ']') {
                    j++;
                }
                while (j < n && pat[j] != ']') {
                    j++;
                }
                if (j >= n) {
                    toks.add(new Tok(LIT, '[', false, null));
                    continue;
                }
                // the class text translate() builds ("stuff"), as code points; an escape is the pair '\\' + the character
                List<Integer> stuff = new ArrayList<>();
                boolean dash = false;
                for (int q = i; q < j; q++) {
                    dash |= pat[q] == '-';
                }
                if (!dash) {
                    for (int q = i; q < j; q++) {
                        addEsc(stuff, pat[q], false);
                    }
                } else {
                    List<List<Integer>> chunks = new ArrayList<>();
                    int k = pat[i] == '!' ? i + 2 : i + 1;
                    while (true) {
                        int f = -1;
                        for (int q = k; q < j; q++) {
                            if (pat[q] == '-') {
                                f = q;
                                break;
                            }
                        }
                        k = f;
                        if (k < 0) {
                            break;
                        }
                        chunks.add(slice(pat, i, k));
                        i = k + 1;
                        k = k + 3;
                    }
                    List<Integer> chunk = slice(pat, i, j);
                    if (!chunk.isEmpty()) {
                        chunks.add(chunk);
                    } else {
                        chunks.get(chunks.size() - 1).add((int) '-');
                    }
                    for (int m = chunks.size() - 1; m > 0; m--) {
                        List<Integer> prev = chunks.get(m - 1);
                        List<Integer> cur = chunks.get(m);
                        if (prev.get(prev.size() - 1) > cur.get(0)) {
                            List<Integer> merged = new ArrayList<>(prev.subList(0, prev.size() - 1));
                            merged.addAll(cur.subList(1, cur.size()));
                            chunks.set(m - 1, merged);
                            chunks.remove(m);
                        }
                    }
                    for (int x = 0; x < chunks.size(); x++) {
                        if (x > 0) {
                            stuff.add((int) '-');
                        }
                        for (int y : chunks.get(x)) {
                            addEsc(stuff, y, true);
                        }
                    }
                }
                i = j + 1;
                if (stuff.isEmpty()) {
                    toks.add(new Tok(NONE, 0, false, null));       // empty range: never match
                    continue;
                }
                if (stuff.size() == 1 && stuff.get(0) == '!') {
                    toks.add(new Tok(ANY, 0, false, null));        // negated empty range: any character
                    continue;
                }
                if (stuff.get(0) == '!') {
                    stuff.set(0, (int) '^');
                } else if (stuff.get(0) == '^' || stuff.get(0) == '[') {
                    stuff.add(0, (int) '\\');
                }
                toks.add(parseClass(stuff));
            } else {
                toks.add(new Tok(LIT, c, false, null));
            }
        }
        return toks.toArray(new Tok[0]);
    }

    private static List<Integer> slice(int[] a, int from, int to) {
        List<Integer> out = new ArrayList<>();
        for (int q = from; q < to; q++) {
            out.add(a[q]);
        }
        return out;
    }

    /** translate()'s escaping: a backslash always, "-" inside a chunk (hyphenated stuff only), and the set operators & ~ |. */
    private static void addEsc(List<Integer> stuff, int cp, boolean chunked) {
        if (cp == '\\' || (chunked && cp == '-') || cp == '&' || cp == '~' || cp == '|') {
            stuff.add((int) '\\');
        }
        stuff.add(cp);
    }

    /** Python's class syntax (sre_parse) on that text: a leading "^" negates, "\\x" is x, "a-b" a range, a trailing "-" a literal. */
    private static Tok parseClass(List<Integer> st) {
        int i = 0;
        boolean neg = false;
        if (st.get(0) == '^') {
            neg = true;
            i = 1;
        }
        List<Integer> r = new ArrayList<>();
        while (i < st.size()) {
            int lo;
            if (st.get(i) == '\\' && i + 1 < st.size()) {
                lo = st.get(i + 1);
                i += 2;
            } else {
                lo = st.get(i);
                i++;
            }
            if (i + 1 < st.size() && st.get(i) == '-') {
                i++;
                int hi;
                if (st.get(i) == '\\' && i + 1 < st.size()) {
                    hi = st.get(i + 1);
                    i += 2;
                } else {
                    hi = st.get(i);
                    i++;
                }
                r.add(lo);
                r.add(hi);
            } else {
                r.add(lo);
                r.add(lo);
            }
        }
        int[] ranges = new int[r.size()];
        for (int q = 0; q < ranges.length; q++) {
            ranges[q] = r.get(q);
        }
        return new Tok(SET, 0, neg, ranges);
    }
}
