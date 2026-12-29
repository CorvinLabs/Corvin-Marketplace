package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/**
 * The files of a folder as the knowledge-base navigation sees them - the Java twin of shared/nav/kb-walk.cjs (review 2026-12-16 round 12:
 * no own .gitignore engine; round 13: lazy fetch off, process tree killed, submodules, unsafe names dropped, git resolved outside the
 * workspace). In a trusted project, a git work tree and with a usable git: git's own list ({@link #gitArgs}, no shell, cwd = the folder,
 * GIT_* variables removed, GIT_NO_LAZY_FETCH=1, at most {@link #GIT_TIMEOUT_MS} - then the process and all it started are killed - and
 * {@link #GIT_MAX_BYTES}); submodules and nested repositories from their own work trees ({@link #MAX_NESTING} deep). What is guaranteed
 * and how is written in kb-walk.cjs. Otherwise a plain walk that skips only shared/nav/walk-skip.json (resource kbnav/walk-skip.json),
 * parses no .gitignore and is labelled {@code walk} ("may include ignored files"): a start folder whose path holds a link or junction
 * gives an empty list, a start inside a skip-list folder is reported, folder links and junctions are never entered ({@link #descend}), at
 * most {@link #MAX_ENTRIES} entries. Both: at most {@code max} files ({@code capped}), {@code cancelled} asked before every entry. Held
 * to tests/kb-nav-files-cases.json with kb-walk.cjs.
 */
public final class KbWalk {
    private KbWalk() {
    }

    static final long GIT_TIMEOUT_MS = 5000;
    static final int GIT_MAX_BYTES = 32 * 1024 * 1024;
    static final int MAX_ENTRIES = 200_000;
    static final int MAX_DEPTH = 32;
    static final int MAX_NESTING = 3;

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

    /** {@code mode} is "git" (git's own list) or "walk" (the plain walk: may include files .gitignore ignores). */
    public record Result(List<String> files, boolean capped, boolean cancelled, String mode, boolean startSkipped, boolean approx) {
        Result(List<String> files, boolean capped, boolean cancelled, String mode, boolean startSkipped) {
            this(files, capped, cancelled, mode, startSkipped, "walk".equals(mode));
        }
    }

    /** The arguments after the git binary (kb-walk.cjs gitArgs). */
    static List<String> gitArgs(String prefix) {
        String nul = System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT).contains("win") ? "NUL" : "/dev/null";
        return List.of("--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + nul, "-c", "core.untrackedCache=false",
                "-c", "protocol.allow=never", "ls-files", "-z", "--stage", "--cached", "--others", "--exclude-standard", "--",
                prefix == null || prefix.isEmpty() ? "." : prefix);
    }

    private static boolean windows() {
        return System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT).contains("win");
    }

    private static boolean insideAny(Path p, List<Path> folders) {
        Path a = p.toAbsolutePath().normalize();
        for (Path f : folders) {
            if (a.startsWith(f.toAbsolutePath().normalize())) {
                return true;
            }
        }
        return false;
    }

    /**
     * The git executable as an absolute path (kb-walk.cjs resolveGit): {@code preferred} when absolute, a file and outside {@code exclude}
     * (the project's folders), else the first git (Windows: git.exe) in an absolute PATH folder outside {@code exclude} - never the current
     * folder. Null: none.
     */
    static String resolveGit(List<Path> exclude, String preferred, String pathEnv) {
        List<Path> ex = exclude == null ? List.of() : exclude;
        java.util.function.Predicate<Path> ok = f -> f.isAbsolute() && !insideAny(f, ex) && Files.isRegularFile(f) && (windows() || Files.isExecutable(f));
        if (preferred != null && !preferred.isEmpty()) {
            try {
                Path p = Path.of(preferred);
                if (ok.test(p)) {
                    return p.toString();
                }
            } catch (RuntimeException ignored) {
                // not a path
            }
        }
        for (String dir : (pathEnv == null ? "" : pathEnv).split(java.io.File.pathSeparator)) {
            try {
                if (dir.isEmpty() || !Path.of(dir).isAbsolute()) {
                    continue;
                }
                Path f = Path.of(dir).resolve(windows() ? "git.exe" : "git");
                if (ok.test(f)) {
                    return f.toString();
                }
            } catch (RuntimeException ignored) {
                // a malformed PATH entry
            }
        }
        return null;
    }

    /** A name git reported that may be used: relative, no {@code ..} or empty segment, no backslash, no drive prefix. */
    static boolean safeName(String n) {
        if (n == null || n.isEmpty() || n.startsWith("/") || n.contains("\\") || n.matches("^[A-Za-z]:.*")) {
            return false;
        }
        String[] segs = n.split("/", -1);
        for (int i = 0; i < segs.length; i++) {
            if (segs[i].equals("..") || (segs[i].isEmpty() && i < segs.length - 1)) {
                return false;
            }
        }
        return true;
    }

    /** End a process and everything it started. */
    private static void killTree(Process p) {
        try {
            p.descendants().forEach(ProcessHandle::destroyForcibly);
        } catch (RuntimeException ignored) {
            // no handle
        }
        p.destroyForcibly();
    }

    /** git's list below root/prefix, or null when git cannot answer; {@code over} when the output cap cut it. */
    record GitList(List<String> files, List<String> nested, boolean over) {
    }

    static GitList gitList(Path root, String prefix, String gitBin, long timeoutMs, int maxBytes, BooleanSupplier cancelled) {
        List<String> cmd = new ArrayList<>();
        cmd.add(gitBin == null ? "git" : gitBin);
        cmd.addAll(gitArgs(prefix));
        Process p;
        try {
            ProcessBuilder pb = new ProcessBuilder(cmd).directory(root.toFile()).redirectError(ProcessBuilder.Redirect.DISCARD)
                    .redirectInput(ProcessBuilder.Redirect.PIPE);
            Map<String, String> env = pb.environment();
            env.keySet().removeIf(k -> k.toUpperCase(java.util.Locale.ROOT).startsWith("GIT_"));
            env.put("GIT_NO_LAZY_FETCH", "1");
            env.put("GIT_OPTIONAL_LOCKS", "0");
            env.put("GIT_TERMINAL_PROMPT", "0");
            p = pb.start();
            p.getOutputStream().close();
        } catch (IOException | RuntimeException e) {
            return null;
        }
        long deadline = System.nanoTime() + timeoutMs * 1_000_000L;
        Process proc = p;
        // a watchdog: the timeout and a cancel end the process, which ends the read below
        Thread dog = new Thread(() -> {
            try {
                while (proc.isAlive()) {
                    if (System.nanoTime() > deadline || (cancelled != null && cancelled.getAsBoolean())) {
                        killTree(proc);
                        return;
                    }
                    proc.waitFor(20, TimeUnit.MILLISECONDS);
                }
            } catch (InterruptedException e) {
                killTree(proc);
            }
        }, "kb-walk-git");
        dog.setDaemon(true);
        dog.start();
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        boolean over = false;
        try (InputStream in = p.getInputStream()) {
            byte[] b = new byte[65536];
            int n;
            while ((n = in.read(b)) > 0) {
                if (buf.size() + n > maxBytes) {
                    buf.write(b, 0, maxBytes - buf.size());
                    over = true;
                    killTree(p);
                    break;
                }
                buf.write(b, 0, n);
            }
            if (!over && (!p.waitFor(Math.max(1, (deadline - System.nanoTime()) / 1_000_000L), TimeUnit.MILLISECONDS) || p.exitValue() != 0)) {
                killTree(p);
                return null;
            }
        } catch (IOException | InterruptedException | RuntimeException e) {
            killTree(p);
            return null;
        }
        String out = buf.toString(StandardCharsets.UTF_8);
        String[] parts = out.split("\0", -1);
        int keep = parts.length - 1;                       // the last part is "" after a final NUL, or a name the cap cut: dropped
        Set<String> files = new LinkedHashSet<>();
        Set<String> nested = new LinkedHashSet<>();
        java.util.regex.Pattern stage = java.util.regex.Pattern.compile("^([0-7]{6}) [0-9a-f]{40,64} [0-3]\t(.*)$", java.util.regex.Pattern.DOTALL);
        for (int i = 0; i < keep; i++) {
            String e = parts[i];
            java.util.regex.Matcher m = stage.matcher(e);
            String name = m.matches() ? m.group(2) : e;
            boolean gitlink = m.matches() && m.group(1).equals("160000");
            boolean dir = !m.matches() && name.endsWith("/");       // an untracked nested repository: "dir/"
            if (dir) {
                name = name.substring(0, name.length() - 1);
            }
            if (!safeName(name)) {
                continue;
            }
            (gitlink || dir ? nested : files).add(name);
        }
        return new GitList(new ArrayList<>(files), new ArrayList<>(nested), over);
    }

    static boolean skipDir(List<String> rel) {
        return SKIP_NAMES.contains(rel.get(rel.size() - 1)) || SKIP_PATHS.contains(String.join("/", rel));
    }

    /**
     * Whether a folder entry is walked into: a plain folder only - never a link, never a Windows junction or other reparse point (which
     * NIO reports as "other", not as a link), and never anything whose real path is not where its name says it is.
     */
    static boolean descend(boolean isDir, boolean isLink, boolean isOther, Path lexicalReal, Path real) {
        return isDir && !isLink && !isOther && real != null && real.equals(lexicalReal);
    }

    private static Path at(Path root, List<String> segs) {
        Path p = root;
        for (String s : segs) {
            p = p.resolve(s);
        }
        return p;
    }

    /** {@link #list(Path, String, int, BooleanSupplier, boolean, List)} with no folders to keep the git executable out of. */
    public static Result list(Path root, String startRel, int max, BooleanSupplier cancelled, boolean trusted) {
        return list(root, startRel, max, cancelled, trusted, List.of());
    }

    /** The files below root/startRel; git's list only when {@code trusted}; the git executable never from inside {@code exclude}. */
    public static Result list(Path root, String startRel, int max, BooleanSupplier cancelled, boolean trusted, List<Path> exclude) {
        String g = trusted ? resolveGit(exclude, null, System.getenv("PATH")) : null;
        return list(root, startRel, max, cancelled, trusted && g != null, g, GIT_MAX_BYTES, 0);
    }

    static Result list(Path root, String startRel, int max, BooleanSupplier cancelled, boolean trusted, String gitBin, int maxBytes) {
        return list(root, startRel, max, cancelled, trusted, gitBin, maxBytes, 0);
    }

    /** Does root/rel hold a work tree of its own (a .git folder or file), reached through real folders only? */
    static boolean hasGitDir(Path root, List<String> rel) {
        Path p = root;
        for (String s : rel) {
            p = p.resolve(s);
            try {
                BasicFileAttributes a = Files.readAttributes(p, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
                if (!a.isDirectory() || a.isSymbolicLink() || a.isOther()) {
                    return false;
                }
            } catch (IOException | RuntimeException e) {
                return false;
            }
        }
        return Files.exists(p.resolve(".git"), LinkOption.NOFOLLOW_LINKS);
    }

    private static List<String> segs(String rel) {
        List<String> out = new ArrayList<>();
        for (String s : (rel == null ? "" : rel).split("/")) {
            if (!s.isEmpty()) {
                out.add(s);
            }
        }
        return out;
    }

    private static List<String> prefixed(String head, List<String> files) {
        List<String> out = new ArrayList<>(files.size());
        for (String f : files) {
            out.add(head + "/" + f);
        }
        return out;
    }

    static Result list(Path root, String startRel, int max, BooleanSupplier cancelled, boolean trusted, String gitBin, int maxBytes, int depth) {
        List<String> start = segs(startRel);
        if (!trusted) {
            return plainWalk(root, String.join("/", start), max, cancelled);
        }
        // a start inside a submodule or nested repository: git lists it from that work tree
        for (int d = start.size() - 1; d >= 1 && depth < MAX_NESTING; d--) {
            if (hasGitDir(root, start.subList(0, d))) {
                String head = String.join("/", start.subList(0, d));
                Result r = list(root.resolve(head), String.join("/", start.subList(d, start.size())), max, cancelled, true, gitBin, maxBytes, depth + 1);
                return new Result(prefixed(head, r.files()), r.capped(), r.cancelled(), r.mode(), r.startSkipped(), r.approx());
            }
        }
        GitList g = gitList(root, String.join("/", start), gitBin, GIT_TIMEOUT_MS, maxBytes, cancelled);
        if (cancelled != null && cancelled.getAsBoolean()) {
            return new Result(List.of(), false, true, "git", false, false);
        }
        if (g == null) {
            return plainWalk(root, String.join("/", start), max, cancelled);
        }
        List<String> files = new ArrayList<>(g.files());
        boolean capped = g.over();
        boolean approx = false;
        boolean cancel = false;
        List<String> nested = new ArrayList<>(g.nested());
        java.util.Collections.sort(nested);
        for (String n : nested) {
            if (files.size() >= max) {
                capped = true;
                break;
            }
            Result sub;
            if (depth < MAX_NESTING && hasGitDir(root, segs(n))) {
                Result r = list(root.resolve(n), "", max - files.size(), cancelled, true, gitBin, maxBytes, depth + 1);
                sub = new Result(prefixed(n, r.files()), r.capped(), r.cancelled(), r.mode(), r.startSkipped(), r.approx());
            } else {
                Result r = plainWalk(root, n, max - files.size(), cancelled);   // not checked out: walked, labelled
                sub = new Result(r.files(), r.capped(), r.cancelled(), r.mode(), r.startSkipped(), !r.files().isEmpty());
            }
            files.addAll(sub.files());
            capped |= sub.capped();
            approx |= sub.approx();
            if (sub.cancelled()) {
                cancel = true;
                break;
            }
        }
        if (files.size() > max) {
            files = new ArrayList<>(files.subList(0, max));
            capped = true;
        }
        return new Result(files, capped, cancel, "git", false, approx);
    }

    private static final class State {
        final List<String> files = new ArrayList<>();
        int entries;
        boolean capped;
        boolean cancelled;
        Path realRoot;
    }

    static Result plainWalk(Path root, String startRel, int max, BooleanSupplier cancelled) {
        State st = new State();
        List<String> start = new ArrayList<>();
        for (String s : startRel.split("/")) {
            if (!s.isEmpty()) {
                start.add(s);
            }
        }
        try {
            st.realRoot = root.toRealPath();
        } catch (IOException | RuntimeException e) {
            return new Result(List.of(), false, false, "walk", false);
        }
        for (int d = 1; d <= start.size(); d++) {
            List<String> segs = start.subList(0, d);
            if (skipDir(segs)) {
                return new Result(List.of(), false, false, "walk", true);
            }
            try {
                BasicFileAttributes a = Files.readAttributes(at(root, segs), BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
                if (!a.isDirectory() || a.isSymbolicLink() || a.isOther()) {
                    return new Result(List.of(), false, false, "walk", false);   // a link, junction or file on the way: nothing below
                }
            } catch (IOException | RuntimeException e) {
                return new Result(List.of(), false, false, "walk", false);
            }
        }
        visit(root, new ArrayList<>(start), 0, max, cancelled, st);
        return new Result(st.files, st.capped, st.cancelled, "walk", false);
    }

    private static boolean visit(Path root, List<String> segs, int depth, int max, BooleanSupplier cancelled, State state) {
        List<Path> entries = new ArrayList<>();
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(at(root, segs))) {
            for (Path p : ds) {
                entries.add(p);
            }
        } catch (IOException | RuntimeException e) {
            return true;
        }
        entries.sort((a, b) -> a.getFileName().toString().compareTo(b.getFileName().toString()));
        for (Path e : entries) {
            if (cancelled != null && cancelled.getAsBoolean()) {
                state.cancelled = true;
                return false;
            }
            if (++state.entries > MAX_ENTRIES) {
                state.capped = true;
                return false;
            }
            List<String> child = new ArrayList<>(segs);
            child.add(e.getFileName().toString());
            BasicFileAttributes a;
            try {
                a = Files.readAttributes(e, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            } catch (IOException | RuntimeException x) {
                continue;
            }
            if (a.isDirectory() || a.isOther()) {
                if (depth >= MAX_DEPTH || skipDir(child)) {
                    continue;
                }
                Path real;
                try {
                    real = e.toRealPath();
                } catch (IOException | RuntimeException x) {
                    real = null;
                }
                if (descend(a.isDirectory(), a.isSymbolicLink(), a.isOther(), at(state.realRoot, child), real)
                        && !visit(root, child, depth + 1, max, cancelled, state)) {
                    return false;
                }
            } else if (a.isRegularFile() || (a.isSymbolicLink() && Files.isRegularFile(e))) {
                if (state.files.size() >= max) {
                    state.capped = true;
                    return false;
                }
                state.files.add(String.join("/", child));
            }
        }
        return true;
    }
}
