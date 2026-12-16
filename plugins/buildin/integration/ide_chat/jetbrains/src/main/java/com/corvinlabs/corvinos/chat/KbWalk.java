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
 * no own .gitignore engine any more). In a trusted project, a git work tree and with a working git: git's own list ({@link #gitArgs},
 * {@code ls-files --cached --others --exclude-standard}, no shell, cwd = the folder, GIT_* variables removed, fsmonitor and hooks off, at
 * most {@link #GIT_TIMEOUT_MS} and {@link #GIT_MAX_BYTES}) - exactly git's view, tracked-but-ignored files included; why no
 * repository-controlled program can run is written in kb-walk.cjs. Otherwise a plain walk that skips only shared/nav/walk-skip.json
 * (resource kbnav/walk-skip.json), parses no .gitignore and is labelled {@code walk} ("may include ignored files"): a start folder whose
 * path holds a link or junction gives an empty list, a start inside a skip-list folder is reported, folder links and junctions are never
 * entered ({@link #descend}), at most {@link #MAX_ENTRIES} entries. Both: at most {@code max} files ({@code capped}), {@code cancelled}
 * asked before every entry. Held to tests/kb-nav-files-cases.json with kb-walk.cjs.
 */
public final class KbWalk {
    private KbWalk() {
    }

    static final long GIT_TIMEOUT_MS = 5000;
    static final int GIT_MAX_BYTES = 32 * 1024 * 1024;
    static final int MAX_ENTRIES = 200_000;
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

    /** {@code mode} is "git" (git's own list) or "walk" (the plain walk: may include files .gitignore ignores). */
    public record Result(List<String> files, boolean capped, boolean cancelled, String mode, boolean startSkipped) {
        public boolean approx() {
            return "walk".equals(mode);
        }
    }

    /** The arguments after the git binary (kb-walk.cjs gitArgs). */
    static List<String> gitArgs(String prefix) {
        String nul = System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT).contains("win") ? "NUL" : "/dev/null";
        return List.of("--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + nul, "-c", "core.untrackedCache=false",
                "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", prefix == null || prefix.isEmpty() ? "." : prefix);
    }

    /** git's list below root/prefix, or null when git cannot answer; {@code over} when the output cap cut it. */
    record GitList(List<String> files, boolean over) {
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
                        proc.destroyForcibly();
                        return;
                    }
                    proc.waitFor(20, TimeUnit.MILLISECONDS);
                }
            } catch (InterruptedException e) {
                proc.destroyForcibly();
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
                    p.destroyForcibly();
                    break;
                }
                buf.write(b, 0, n);
            }
            if (!over && (!p.waitFor(Math.max(1, (deadline - System.nanoTime()) / 1_000_000L), TimeUnit.MILLISECONDS) || p.exitValue() != 0)) {
                p.destroyForcibly();
                return null;
            }
        } catch (IOException | InterruptedException | RuntimeException e) {
            p.destroyForcibly();
            return null;
        }
        String out = buf.toString(StandardCharsets.UTF_8);
        String[] parts = out.split("\0", -1);
        int keep = parts.length - 1;                       // the last part is "" after a final NUL, or a name the cap cut: dropped
        Set<String> files = new LinkedHashSet<>();
        for (int i = 0; i < keep; i++) {
            if (!parts[i].isEmpty()) {
                files.add(parts[i]);
            }
        }
        return new GitList(new ArrayList<>(files), over);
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

    /** The files below root/startRel; git's list only when {@code trusted}. */
    public static Result list(Path root, String startRel, int max, BooleanSupplier cancelled, boolean trusted) {
        return list(root, startRel, max, cancelled, trusted, "git", GIT_MAX_BYTES);
    }

    static Result list(Path root, String startRel, int max, BooleanSupplier cancelled, boolean trusted, String gitBin, int maxBytes) {
        String start = startRel == null ? "" : startRel;
        if (trusted) {
            GitList g = gitList(root, start, gitBin, GIT_TIMEOUT_MS, maxBytes, cancelled);
            if (cancelled != null && cancelled.getAsBoolean()) {
                return new Result(List.of(), false, true, "git", false);
            }
            if (g != null) {
                List<String> f = g.files().size() > max ? g.files().subList(0, max) : g.files();
                return new Result(new ArrayList<>(f), g.over() || g.files().size() > max, false, "git", false);
            }
        }
        return plainWalk(root, start, max, cancelled);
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
