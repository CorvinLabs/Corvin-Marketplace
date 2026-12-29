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
    public static final class Pat {
        final String repo;
        final String rest;
        final boolean folder;
        /** the pattern itself when it has no * ? [ (it IS its literal: never compiled) */
        final String lit;
        /** a literal last / first code point every matching name must have (-1: none) - checked before any compile */
        final int lastCp;
        final int firstCp;
        /** compiled on its first query ({@link Index#globFor}); NOT_YET until then, null when it is never to be compiled */
        volatile Object glob = NOT_YET;

        Pat(String repo, String rest) {
            this.repo = repo;
            this.rest = rest;
            this.folder = rest.endsWith("/");
            boolean wild = rest.indexOf('*') >= 0 || rest.indexOf('?') >= 0 || rest.indexOf('[') >= 0;
            this.lit = !folder && !wild ? rest : null;
            boolean any = !folder && lit == null && !rest.isEmpty();
            char last = any ? rest.charAt(rest.length() - 1) : 0;
            char first = any ? rest.charAt(0) : 0;
            this.lastCp = any && last != '*' && last != '?' && last != ']' ? rest.codePointBefore(rest.length()) : -1;
            this.firstCp = any && first != '*' && first != '?' && first != '[' ? rest.codePointAt(0) : -1;
        }

        public String repo() {
            return repo;
        }

        public String rest() {
            return rest;
        }

        public boolean folder() {
            return folder;
        }
    }

    static final Object NOT_YET = new Object();

    /**
     * {@link Pat} of a pattern (the same split as {@link #matchAny}). Nothing is compiled here (review 2026-12-16 round 8: compiling every
     * entry when the index was read cost 0.15-0.8 GB and 1.4 s on an 8 MiB index): see {@link Index#globFor}.
     */
    public static Pat prepare(String pattern) {
        String[] ps = splitRepo(pattern.replace('\\', '/'));
        return new Pat(ps[0], ps[1]);
    }

    /** Pattern characters one index compiles at most - the same as anchors.js MAX_COMPILED_CHARS. */
    public static final long MAX_COMPILED_CHARS = 2_000_000L;
    /**
     * Budget steps one compiled pattern character costs in an {@link Index} (anchors.js COMPILE_COST): a compile allocates, a match step
     * does not, so one query compiles at most STEP_BUDGET / COMPILE_COST characters and filling the cap takes several queries.
     */
    public static final long COMPILE_COST = 8;

    /** The compile account of one anchor index: lazily compiled patterns, at most MAX_COMPILED_CHARS characters. */
    public static final class Index {
        private long compiledChars;
        private volatile boolean capHit;

        public boolean capHit() {
            return capHit;
        }

        public synchronized long compiledChars() {
            return compiledChars;
        }

        /**
         * The compiled glob of a pattern: compiled on first use, charged its length to {@code budget}, then kept; past the index's cap it is
         * not compiled and never matches (capHit). null when the budget cannot pay (not kept: a later query may) or the cap is reached.
         */
        Compiled globFor(Pat p, Budget budget) {
            Object g = p.glob;
            if (g != NOT_YET) {
                return (Compiled) g;
            }
            synchronized (this) {
                g = p.glob;
                if (g != NOT_YET) {
                    return (Compiled) g;
                }
                if (p.rest.length() > MAX_GLOB) {
                    p.glob = null;
                    return null;
                }
                if (compiledChars + p.rest.length() > MAX_COMPILED_CHARS) {
                    capHit = true;
                    p.glob = null;
                    return null;
                }
                if (budget != null && !budget.spend((long) p.rest.length() * COMPILE_COST)) {
                    return null;
                }
                Compiled c = new Compiled(compile(p.rest));
                compiledChars += p.rest.length();
                p.glob = c;
                return c;
            }
        }
    }

    /**
     * {@link #matchAny} over prepared patterns: nothing is compiled per query (review 2026-12-16 round 7: 80 000 patterns were recompiled
     * on every Code Vision pass once the compile cache was full), every pattern charged to {@code budget}.
     */
    public static boolean matchAnyPrepared(String rel, List<Pat> patterns, String anchorRepo, Budget budget) {
        return matchAnyPrepared(rel, patterns, anchorRepo, budget, null);
    }

    /** {@link #matchAnyPrepared(String, List, String, Budget)} compiling through {@code index}'s account (null: a private one). */
    public static boolean matchAnyPrepared(String rel, List<Pat> patterns, String anchorRepo, Budget budget, Index index) {
        Index ix = index != null ? index : new Index();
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
            if (p.lit != null) {
                if (budget != null && !budget.spend(1)) {
                    return false;
                }
                if (rRest.equals(p.lit)) {
                    return true;
                }
                continue;
            }
            // before any compile: the literal last / first character (anchors.js does the same checks, charged 1)
            if (budget != null && !budget.spend(1)) {
                return false;
            }
            if ((p.lastCp >= 0 && (rRest.isEmpty() || rRest.codePointBefore(rRest.length()) != p.lastCp))
                    || (p.firstCp >= 0 && (rRest.isEmpty() || rRest.codePointAt(0) != p.firstCp))) {
                continue;
            }
            Compiled g = ix.globFor(p, budget);
            if (g != null && matchCompiled(rRest, g, budget)) {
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
        for (int si = 0, from = 0; si < g.segEnds.length; from = g.segEnds[si++]) {
            String seg = g.segText.substring(from, g.segEnds[si]);
            if (budget != null && !budget.spend((long) (limit - pos) + seg.length())) {
                return false;
            }
            int found = indexOf(name, limit, seg, pos);
            if (found < 0) {
                return false;
            }
            pos = found + seg.length();
        }
        int[] code = g.code;
        int n = code.length;
        int[] s = name.codePoints().toArray();
        int p = 0;
        int k = 0;
        int starP = -1;
        int starK = 0;
        while (k < s.length) {
            if (budget != null && !budget.spend(1)) {
                return false;
            }
            if (p < n && code[p] != Compiled.P_STAR && g.matches(code[p], s[k])) {
                p++;
                k++;
            } else if (p < n && code[p] == Compiled.P_STAR) {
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
        while (p < n && code[p] == Compiled.P_STAR) {
            p++;
        }
        return p == n;
    }

    /**
     * A compiled pattern, PACKED (review 2026-12-16 round 8: an object per token, class and literal run cost 0.15-0.8 GB on an 8 MiB index;
     * anchors.js packs the same way): an all-literal pattern keeps only its string; any other one int per token - a literal code point
     * (>= 0), STAR -1, ANY -2, NONE -3, a class -(4 + its offset in {@code setData}, where it is stored as negated(0/1), range count, then
     * lo, hi pairs) - the literal runs that must start and end a name, and the literal runs between them as ONE string with their end
     * offsets (a few bytes per pattern character, whatever the shape).
     */
    public static final class Compiled {
        static final int P_STAR = -1;
        static final int P_ANY = -2;
        static final int P_NONE = -3;
        final int[] code;
        final int[] setData;
        final String literal;
        final String prefix;
        final String suffix;
        /** The literal runs between the first and the last non-literal token, concatenated; run i ends at {@code segEnds[i]}. */
        final String segText;
        final int[] segEnds;

        Compiled(Tok[] toks) {
            int pre = 0;
            while (pre < toks.length && toks[pre].t == LIT) {
                pre++;
            }
            if (pre == toks.length) {
                this.literal = lits(toks, 0, pre);
                this.code = null;
                this.setData = null;
                this.prefix = null;
                this.suffix = null;
                this.segText = null;
                this.segEnds = null;
                return;
            }
            int suf = toks.length;
            while (suf > pre && toks[suf - 1].t == LIT) {
                suf--;
            }
            this.literal = null;
            this.prefix = lits(toks, 0, pre);
            this.suffix = lits(toks, suf, toks.length);
            StringBuilder segs = new StringBuilder();
            int[] ends = new int[16];
            int nSeg = 0;
            for (int q = pre; q < suf; ) {
                if (toks[q].t != LIT) {
                    q++;
                    continue;
                }
                while (q < suf && toks[q].t == LIT) {
                    segs.appendCodePoint(toks[q++].c);
                }
                if (nSeg == ends.length) {
                    ends = java.util.Arrays.copyOf(ends, nSeg * 2);
                }
                ends[nSeg++] = segs.length();
            }
            this.segText = segs.toString();
            this.segEnds = java.util.Arrays.copyOf(ends, nSeg);
            int[] c = new int[toks.length];
            int[] sd = new int[16];
            int nSd = 0;
            for (int i = 0; i < toks.length; i++) {
                Tok t = toks[i];
                if (t.t == SET) {
                    int need = 2 + t.ranges.length;
                    if (nSd + need > sd.length) {
                        sd = java.util.Arrays.copyOf(sd, Math.max(sd.length * 2, nSd + need));
                    }
                    c[i] = -(4 + nSd);
                    sd[nSd++] = t.neg ? 1 : 0;
                    sd[nSd++] = t.ranges.length / 2;
                    System.arraycopy(t.ranges, 0, sd, nSd, t.ranges.length);
                    nSd += t.ranges.length;
                } else {
                    c[i] = t.t == LIT ? t.c : t.t == STAR ? P_STAR : t.t == ANY ? P_ANY : P_NONE;
                }
            }
            this.code = c;
            this.setData = java.util.Arrays.copyOf(sd, nSd);
        }

        boolean matches(int code, int cp) {
            if (code >= 0) {
                return code == cp;
            }
            if (code == P_ANY) {
                return true;
            }
            if (code == P_NONE || code == P_STAR) {
                return false;
            }
            int o = -code - 4;
            boolean in = false;
            for (int r = o + 2, e = o + 2 + 2 * setData[o + 1]; r < e; r += 2) {
                if (cp >= setData[r] && cp <= setData[r + 1]) {
                    in = true;
                    break;
                }
            }
            return in != (setData[o] == 1);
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
