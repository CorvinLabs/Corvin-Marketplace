package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.BooleanSupplier;

/**
 * The files of a folder as the knowledge-base navigation sees them - the Java twin of shared/nav/kb-walk.cjs (review 2026-12-16 round 10:
 * listGlob walked the whole repository with Files.walk, skipping only .git and node_modules, so in a real checkout .claude/worktrees, .venv
 * and __pycache__ filled the 50 000-file cap before a glob's own files). A walk starts at a folder below a root, never follows a folder
 * link, skips the folders of shared/nav/walk-skip.json (resource kbnav/walk-skip.json) and everything the repository's .gitignore files
 * (the root's, the nested ones, .git/info/exclude) ignore, visits names in sorted order and stops after {@code max} files with
 * {@code capped}. The same rules, limits and unsupported constructs as kb-walk.cjs; both are held to tests/kb-nav-ignore-cases.json.
 */
public final class KbWalk {
    private KbWalk() {
    }

    static final int MAX_IGNORE_BYTES = 256 * 1024;
    static final int MAX_RULES = 2000;
    static final int MAX_RULE = 1024;
    static final int MAX_DEPTH = 32;

    static final Set<String> SKIP_NAMES = new HashSet<>();
    static final Set<String> SKIP_PATHS = new HashSet<>();

    static {
        try (InputStream in = KbWalk.class.getResourceAsStream("/kbnav/walk-skip.json")) {
            if (in == null) {
                throw new IllegalStateException("kbnav/walk-skip.json is missing from the plugin");
            }
            JsonObject o = JsonParser.parseString(new String(in.readAllBytes(), StandardCharsets.UTF_8)).getAsJsonObject();
            for (JsonElement e : o.getAsJsonArray("names")) {
                SKIP_NAMES.add(e.getAsString());
            }
            for (JsonElement e : o.getAsJsonArray("paths")) {
                SKIP_PATHS.add(e.getAsString());
            }
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The result of a walk: rel paths from the root ("/"-separated), whether more files were left, whether a cancel stopped it. */
    public record Result(List<String> files, boolean capped, boolean cancelled) {
    }

    // ---- segment tokens: LIT c, ANY, STAR, SET (neg, ranges lo,hi,...) ----
    private static final int LIT = 0;
    private static final int ANY = 1;
    private static final int STAR = 2;
    private static final int SET = 3;

    private record Tok(int t, int c, boolean neg, int[] ranges) {
        boolean ok(int cp) {
            if (t == LIT) {
                return c == cp;
            }
            if (t == ANY) {
                return true;
            }
            boolean in = false;
            for (int r = 0; r < ranges.length; r += 2) {
                if (cp >= ranges[r] && cp <= ranges[r + 1]) {
                    in = true;
                    break;
                }
            }
            return in != neg;
        }
    }

    /** A segment pattern as tokens; null when unsupported (the rule is dropped). */
    static Tok[] segTokens(String p) {
        List<Tok> out = new ArrayList<>();
        int i = 0;
        while (i < p.length()) {
            char ch = p.charAt(i);
            if (ch == '\\') {
                if (i + 1 >= p.length()) {
                    return null;
                }
                int c = p.codePointAt(i + 1);
                out.add(new Tok(LIT, c, false, null));
                i += 1 + Character.charCount(c);
            } else if (ch == '*') {
                if (out.isEmpty() || out.get(out.size() - 1).t != STAR) {
                    out.add(new Tok(STAR, 0, false, null));
                }
                i++;
            } else if (ch == '?') {
                out.add(new Tok(ANY, 0, false, null));
                i++;
            } else if (ch == '[') {
                int j = i + 1;
                boolean neg = false;
                if (j < p.length() && (p.charAt(j) == '!' || p.charAt(j) == '^')) {
                    neg = true;
                    j++;
                }
                List<Integer> ranges = new ArrayList<>();
                boolean first = true;
                boolean closed = false;
                while (j < p.length()) {
                    if (p.charAt(j) == ']' && !first) {
                        closed = true;
                        j++;
                        break;
                    }
                    if (p.charAt(j) == '[' && j + 1 < p.length() && p.charAt(j + 1) == ':') {
                        return null;
                    }
                    int lo;
                    if (p.charAt(j) == '\\') {
                        if (j + 1 >= p.length()) {
                            return null;
                        }
                        lo = p.codePointAt(j + 1);
                        j += 1 + Character.charCount(lo);
                    } else {
                        lo = p.codePointAt(j);
                        j += Character.charCount(lo);
                    }
                    int hi = lo;
                    if (j < p.length() && p.charAt(j) == '-' && j + 1 < p.length() && p.charAt(j + 1) != ']') {
                        j++;
                        if (p.charAt(j) == '\\') {
                            if (j + 1 >= p.length()) {
                                return null;
                            }
                            hi = p.codePointAt(j + 1);
                            j += 1 + Character.charCount(hi);
                        } else {
                            hi = p.codePointAt(j);
                            j += Character.charCount(hi);
                        }
                    }
                    ranges.add(lo);
                    ranges.add(hi);
                    first = false;
                }
                if (!closed) {
                    return null;
                }
                out.add(new Tok(SET, 0, neg, ranges.stream().mapToInt(Integer::intValue).toArray()));
                i = j;
            } else {
                int c = p.codePointAt(i);
                out.add(new Tok(LIT, c, false, null));
                i += Character.charCount(c);
            }
        }
        return out.toArray(new Tok[0]);
    }

    static boolean segMatch(Tok[] toks, String name) {
        int[] s = name.codePoints().toArray();
        int p = 0;
        int k = 0;
        int starP = -1;
        int starK = 0;
        while (k < s.length) {
            if (p < toks.length && toks[p].t != STAR && toks[p].ok(s[k])) {
                p++;
                k++;
            } else if (p < toks.length && toks[p].t == STAR) {
                starP = p++;
                starK = k;
            } else if (starP >= 0) {
                p = starP + 1;
                k = ++starK;
            } else {
                return false;
            }
        }
        while (p < toks.length && toks[p].t == STAR) {
            p++;
        }
        return p == toks.length;
    }

    /** One rule: segs holds Tok[] per segment, or null for a {@code **} segment. */
    record Rule(boolean neg, boolean dirOnly, boolean anchored, Tok[][] segs, String head, int minSegs) {
    }

    static Rule parseRule(String line) {
        String s = line.endsWith("\r") ? line.substring(0, line.length() - 1) : line;
        if (s.isEmpty() || s.length() > MAX_RULE || s.startsWith("#")) {
            return null;
        }
        int end = s.length();
        while (end > 0 && s.charAt(end - 1) == ' ' && !(end >= 2 && s.charAt(end - 2) == '\\')) {
            end--;
        }
        s = s.substring(0, end);
        if (s.isEmpty()) {
            return null;
        }
        boolean neg = false;
        if (s.startsWith("!")) {
            neg = true;
            s = s.substring(1);
        } else if (s.startsWith("\\!") || s.startsWith("\\#")) {
            s = s.substring(1);
        }
        boolean dirOnly = false;
        if (s.endsWith("/") && !s.endsWith("\\/")) {
            dirOnly = true;
            s = s.substring(0, s.length() - 1);
        }
        if (s.isEmpty()) {
            return null;
        }
        boolean anchored = s.contains("/");
        if (s.startsWith("/")) {
            s = s.substring(1);
        }
        if (s.isEmpty()) {
            return null;
        }
        List<Tok[]> segs = new ArrayList<>();
        for (String g : s.split("/", -1)) {
            if (g.equals("**")) {
                if (segs.isEmpty() || segs.get(segs.size() - 1) != null) {
                    segs.add(null);
                }
                continue;
            }
            if (g.isEmpty()) {
                return null;
            }
            Tok[] t = segTokens(g);
            if (t == null) {
                return null;
            }
            segs.add(t);
        }
        Tok[][] a = segs.toArray(new Tok[0][]);
        String head = null;
        if (a[0] != null && Arrays.stream(a[0]).allMatch(t -> t.t == LIT)) {
            StringBuilder b = new StringBuilder();
            for (Tok t : a[0]) {
                b.appendCodePoint(t.c);
            }
            head = b.toString();
        }
        int min = (int) Arrays.stream(a).filter(x -> x != null).count() + (a[a.length - 1] == null ? 1 : 0);
        return new Rule(neg, dirOnly, anchored, a, head, min);
    }

    static List<Rule> parseIgnore(String text) {
        List<Rule> rules = new ArrayList<>();
        for (String line : text.split("\n", -1)) {
            Rule r = parseRule(line);
            if (r != null) {
                rules.add(r);
            }
            if (rules.size() >= MAX_RULES) {
                break;
            }
        }
        return rules;
    }

    static boolean segsMatch(Tok[][] ps, List<String> ts) {
        int nP = ps.length;
        int nT = ts.size();
        boolean[] next = new boolean[nT + 1];
        next[nT] = true;
        for (int i = nP - 1; i >= 0; i--) {
            boolean[] cur = new boolean[nT + 1];
            if (ps[i] == null) {
                boolean last = i == nP - 1;
                boolean any = false;
                for (int j = nT; j >= 0; j--) {
                    if (!last && next[j]) {
                        any = true;
                    }
                    cur[j] = last ? j < nT : any;
                }
            } else {
                for (int j = 0; j < nT; j++) {
                    cur[j] = next[j + 1] && segMatch(ps[i], ts.get(j));
                }
            }
            next = cur;
        }
        return next[0];
    }

    static boolean ruleMatches(Rule r, List<String> rel, boolean isDir) {
        if (r.dirOnly && !isDir) {
            return false;
        }
        if (!r.anchored) {
            return r.segs[0] == null || segMatch(r.segs[0], rel.get(rel.size() - 1));
        }
        if (rel.size() < r.minSegs || (r.head != null && !rel.get(0).equals(r.head))) {
            return false;
        }
        return segsMatch(r.segs, rel);
    }

    record Ignore(List<String> dir, List<Rule> rules) {
    }

    static boolean ignoredBy(List<Ignore> stack, List<String> rel, boolean isDir) {
        boolean out = false;
        for (Ignore g : stack) {
            if (g.dir.size() >= rel.size() || !rel.subList(0, g.dir.size()).equals(g.dir)) {
                continue;
            }
            List<String> sub = rel.subList(g.dir.size(), rel.size());
            for (Rule r : g.rules) {
                if (ruleMatches(r, sub, isDir)) {
                    out = !r.neg;
                }
            }
        }
        return out;
    }

    static boolean skipDir(List<String> rel) {
        return SKIP_NAMES.contains(rel.get(rel.size() - 1)) || SKIP_PATHS.contains(String.join("/", rel));
    }

    private static List<Rule> readIgnore(Path f) {
        try {
            BasicFileAttributes a = Files.readAttributes(f, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            if (!a.isRegularFile() || a.size() > MAX_IGNORE_BYTES) {
                return null;
            }
            return parseIgnore(new String(Files.readAllBytes(f), StandardCharsets.UTF_8));
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    private static Path at(Path root, List<String> segs) {
        Path p = root;
        for (String s : segs) {
            p = p.resolve(s);
        }
        return p;
    }

    /** The walk (see the class comment); {@code cancelled} is asked per folder (null: never). */
    public static Result walk(Path root, String startRel, int max, BooleanSupplier cancelled) {
        List<String> files = new ArrayList<>();
        List<String> start = new ArrayList<>();
        for (String s : (startRel == null ? "" : startRel).split("/")) {
            if (!s.isEmpty()) {
                start.add(s);
            }
        }
        List<Ignore> stack = new ArrayList<>();
        if (Files.isDirectory(root.resolve(".git"), LinkOption.NOFOLLOW_LINKS)) {
            List<Rule> r = readIgnore(root.resolve(".git").resolve("info").resolve("exclude"));
            if (r != null) {
                stack.add(new Ignore(List.of(), r));
            }
        }
        for (int d = 0; d <= start.size(); d++) {
            List<String> segs = List.copyOf(start.subList(0, d));
            if (d > 0 && (skipDir(segs) || ignoredBy(stack, segs, true))) {
                return new Result(files, false, false);
            }
            List<Rule> r = readIgnore(at(root, segs).resolve(".gitignore"));
            if (r != null && !r.isEmpty()) {
                stack.add(new Ignore(segs, r));
            }
        }
        boolean[] state = {false, false};   // capped, cancelled
        visit(root, start, 0, stack, start.size(), max, cancelled, files, state);
        return new Result(files, state[0], state[1]);
    }

    private static boolean visit(Path root, List<String> segs, int depth, List<Ignore> own, int startLen, int max, BooleanSupplier cancelled,
                                 List<String> files, boolean[] state) {
        if (cancelled != null && cancelled.getAsBoolean()) {
            state[1] = true;
            return false;
        }
        Path dir = at(root, segs);
        List<Path> entries = new ArrayList<>();
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(dir)) {
            for (Path p : ds) {
                entries.add(p);
            }
        } catch (IOException | RuntimeException e) {
            return true;
        }
        List<Ignore> st = own;
        if (segs.size() > startLen) {
            List<Rule> r = readIgnore(dir.resolve(".gitignore"));
            if (r != null && !r.isEmpty()) {
                st = new ArrayList<>(own);
                st.add(new Ignore(List.copyOf(segs), r));
            }
        }
        entries.sort((a, b) -> a.getFileName().toString().compareTo(b.getFileName().toString()));
        for (Path e : entries) {
            List<String> child = new ArrayList<>(segs);
            child.add(e.getFileName().toString());
            BasicFileAttributes a;
            try {
                a = Files.readAttributes(e, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            } catch (IOException | RuntimeException x) {
                continue;
            }
            boolean isDir = a.isDirectory();
            boolean isFile = a.isRegularFile();
            if (a.isSymbolicLink()) {
                isFile = Files.isRegularFile(e);       // a link to a file is listed; a folder link is never followed
                isDir = false;
            }
            if (isDir) {
                if (depth >= MAX_DEPTH || skipDir(child) || ignoredBy(st, child, true)) {
                    continue;
                }
                if (!visit(root, child, depth + 1, st, startLen, max, cancelled, files, state)) {
                    return false;
                }
            } else if (isFile && !ignoredBy(st, child, false)) {
                if (files.size() >= max) {
                    state[0] = true;
                    return false;
                }
                files.add(String.join("/", child));
            }
        }
        return true;
    }
}
