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
    private static final Map<String, Pattern> CACHE = new ConcurrentHashMap<>();
    private static final int CACHE_MAX = 4096;

    /** {repo or null, the rest}: {@code kb_nav_index._split_repo}. */
    static String[] splitRepo(String value) {
        Matcher m = REPO_PREFIX.matcher(value);
        return m.find() ? new String[]{m.group(1), value.substring(m.end())} : new String[]{null, value};
    }

    /** {@code kb_nav_index.glob_match_any(rel, patterns, anchor_repo=anchorRepo)}. */
    public static boolean matchAny(String rel, Iterable<String> patterns, String anchorRepo) {
        String r = rel.replace('\\', '/');
        String[] rs = splitRepo(r);
        String rRepo = rs[0];
        String rRest = rs[1];
        if (anchorRepo != null && anchorRepo.equals(rRepo)) {
            rRepo = null;
        }
        for (String pattern : patterns) {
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
            if (fnmatch(rRest, pRest)) {
                return true;
            }
        }
        return false;
    }

    /** Python's {@code fnmatch.fnmatch(name, pat)} on POSIX (no case folding): {@code re.match(translate(pat), name)}. */
    public static boolean fnmatch(String name, String pat) {
        Pattern p = CACHE.get(pat);
        if (p == null) {
            p = Pattern.compile(translate(pat));
            if (CACHE.size() < CACHE_MAX) {
                CACHE.put(pat, p);
            }
        }
        return p.matcher(name).matches();
    }

    private static void lit(StringBuilder b, char c) {
        if (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9') {
            b.append(c);
        } else {
            b.append("\\x{").append(Integer.toHexString(c)).append('}');
        }
    }

    /**
     * Python's {@code fnmatch.translate} as a java.util.regex pattern (full match, DOTALL). Every literal character is written as
     * {@code \x{..}}, so nothing in a pattern can become Java class syntax ({@code [} nests and {@code &&} intersects in Java, not in
     * Python). Consecutive {@code *} collapse; an unclosed {@code [} is a literal; an empty class never matches and {@code [!]} matches
     * any character, exactly as Python decides.
     */
    static String translate(String pat) {
        StringBuilder b = new StringBuilder("(?s)");
        int i = 0;
        int n = pat.length();
        boolean lastStar = false;
        while (i < n) {
            char c = pat.charAt(i);
            i++;
            if (c == '*') {
                if (!lastStar) {
                    b.append(".*");
                }
                lastStar = true;
                continue;
            }
            lastStar = false;
            if (c == '?') {
                b.append('.');
            } else if (c == '[') {
                int j = i;
                if (j < n && pat.charAt(j) == '!') {
                    j++;
                }
                if (j < n && pat.charAt(j) == ']') {
                    j++;
                }
                while (j < n && pat.charAt(j) != ']') {
                    j++;
                }
                if (j >= n) {
                    b.append("\\x{5b}");
                    continue;
                }
                List<String> chunks = new ArrayList<>();
                String stuff = pat.substring(i, j);
                if (stuff.indexOf('-') < 0) {
                    chunks.add(stuff);
                } else {
                    int k = pat.charAt(i) == '!' ? i + 2 : i + 1;
                    while (true) {
                        k = indexOf(pat, '-', k, j);
                        if (k < 0) {
                            break;
                        }
                        chunks.add(pat.substring(i, k));
                        i = k + 1;
                        k = k + 3;
                    }
                    String chunk = pat.substring(i, j);
                    if (!chunk.isEmpty()) {
                        chunks.add(chunk);
                    } else {
                        chunks.set(chunks.size() - 1, chunks.get(chunks.size() - 1) + "-");
                    }
                    // remove empty ranges (invalid in a regex)
                    for (int x = chunks.size() - 1; x > 0; x--) {
                        String prev = chunks.get(x - 1);
                        String cur = chunks.get(x);
                        if (prev.charAt(prev.length() - 1) > cur.charAt(0)) {
                            chunks.set(x - 1, prev.substring(0, prev.length() - 1) + cur.substring(1));
                            chunks.remove(x);
                        }
                    }
                }
                i = j + 1;
                String joined = String.join("-", chunks);
                if (joined.isEmpty()) {
                    b.append("(?!)");               // empty range: never match
                } else if (joined.equals("!")) {
                    b.append("(?:.)");              // negated empty range: any character
                } else {
                    b.append('[');
                    boolean neg = joined.charAt(0) == '!';
                    if (neg) {
                        b.append('^');
                    }
                    for (int x = 0; x < chunks.size(); x++) {
                        String ch = chunks.get(x);
                        if (x > 0) {
                            b.append('-');          // a range between the last character before and the first after
                        }
                        for (int y = (x == 0 && neg) ? 1 : 0; y < ch.length(); y++) {
                            lit(b, ch.charAt(y));
                        }
                    }
                    b.append(']');
                }
            } else {
                lit(b, c);
            }
        }
        return b.toString();
    }

    private static int indexOf(String s, char c, int from, int to) {
        for (int k = Math.max(from, 0); k < to; k++) {
            if (s.charAt(k) == c) {
                return k;
            }
        }
        return -1;
    }
}
