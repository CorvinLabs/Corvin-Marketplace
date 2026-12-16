package com.corvinlabs.corvinos.chat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Which file a path from the chat view may open: only a regular file inside one of the project folders, never through a {@code ..} part
 * or a link that leads out. Pure java.nio, no IDE API (the host opens the answer). Mirrors resolveFile in vscode/src/extension.js.
 */
public final class ProjectPaths {
    private static final Pattern NAME = Pattern.compile("^[\\w$]+$");
    private static final Pattern WIN_ABS = Pattern.compile("^[A-Za-z]:[\\\\/].*");

    private ProjectPaths() {
    }

    /** Exactly one of {@code file} and {@code info} is set; {@code info} is the sentence for the person. */
    public record Resolved(Path file, String info) {
    }

    /**
     * Every file-system call of this class goes through {@link #real}, {@link #isFile} or {@link #isDir} and is counted here, so a test can
     * prove a hostile path (absolute, UNC, a drive, NUL) is refused by its text BEFORE anything touches the file system - on Windows a
     * {@code toRealPath()} of {@code \\\\host\\share} already contacts that host (SMB, an NTLM hash).
     */
    static final java.util.concurrent.atomic.AtomicLong FS_CALLS = new java.util.concurrent.atomic.AtomicLong();
    /** The paths handed to the file system while {@link #RECORD} is on (tests only). */
    static final java.util.Queue<String> FS_SEEN = new java.util.concurrent.ConcurrentLinkedQueue<>();
    static volatile boolean RECORD;

    private static void touch(Path p) {
        FS_CALLS.incrementAndGet();
        if (RECORD) {
            FS_SEEN.add(String.valueOf(p));
        }
    }

    private static boolean isFile(Path p) {
        touch(p);
        return Files.isRegularFile(p);
    }

    private static boolean isDir(Path p) {
        touch(p);
        return Files.isDirectory(p);
    }

    /** A path that names another machine or a drive by its text: {@code //host}, {@code \\\\host}, {@code \\\\?\\}, {@code C:}, a NUL. */
    static boolean hostileText(String p) {
        String v = p.replace('\\', '/');
        return p.indexOf('\0') >= 0 || v.startsWith("//") || v.matches("(?s)^[A-Za-z]:(?![/]).*");
    }

    private static Path real(Path p) {
        touch(p);
        try {
            return p.toRealPath();
        } catch (IOException | RuntimeException e) {
            return p.toAbsolutePath().normalize();
        }
    }

    private static boolean inside(Path root, Path abs) {
        Path rel;
        try {
            rel = real(root).relativize(real(abs));
        } catch (IllegalArgumentException e) {
            return false;
        }
        String s = rel.toString();
        return !s.isEmpty() && !rel.startsWith("..") && !rel.isAbsolute();
    }

    public static Resolved resolve(List<Path> roots, String p) {
        return resolve(roots, p, false);
    }

    /**
     * For a path a knowledge base wrote, against bases that take RELATIVE paths only (a repository's folder, a knowledge base's folder):
     * refused by its text (KbAnchorContract.safeKbPath: absolute, UNC, a drive, a part with ":", "..", NUL) before any file-system call;
     * otherwise {@link #resolve} / {@link #resolveEntry}.
     */
    public static Resolved resolveRelative(List<Path> bases, String p, boolean allowDirectory) {
        String why = KbAnchorContract.refusal(p);
        if (why != null || KbAnchorContract.safeKbPath(p)[0] != null) {
            return new Resolved(null, (p == null ? "" : p.replace("\0", "")) + " is not a path inside a repository.");
        }
        return resolve(bases, p, allowDirectory);
    }

    /** Same rules as {@link #resolve(List, String)} (inside the open folders, never ".."), but a folder is accepted too: it is shown, not opened. */
    public static Resolved resolveEntry(List<Path> roots, String p) {
        return resolve(roots, p, true);
    }

    private static Resolved resolve(List<Path> roots, String p, boolean allowDirectory) {
        if (p == null || p.isEmpty() || p.indexOf('\0') >= 0 || p.length() > 1000 || roots == null || roots.isEmpty()) {
            return new Resolved(null, roots == null || roots.isEmpty() ? "Open a folder first: there is no project folder to look in." : "That path is not a file.");
        }
        if (hostileText(p)) {
            // another machine (UNC), a drive-relative path or a NUL: refused by its text, before any file-system call
            return new Resolved(null, p.replace("\0", "") + " is outside the open folders, so it is not opened from here.");
        }
        boolean absolute = p.startsWith("/") || p.startsWith("\\") || WIN_ABS.matcher(p).matches();
        List<Path> candidates = new ArrayList<>();
        for (Path root : roots) {
            if (absolute) {
                try {
                    Path abs = Path.of(p).normalize();
                    // lexically inside the folder first (no file-system call for a path elsewhere), then after following links
                    Path lexRoot = root.toAbsolutePath().normalize();
                    if (!p.replace('\\', '/').contains("/../") && (abs.startsWith(lexRoot) || abs.startsWith(real(root))) && inside(root, abs)) {
                        candidates.add(abs);
                    }
                } catch (RuntimeException ignored) {
                    // not a path of this platform
                }
            } else {
                String[] parts = p.replace('\\', '/').split("/");
                boolean bad = false;
                for (String part : parts) {
                    bad |= part.contains(":");       // a drive or a stream later in the path: Path.resolve would leave the folder
                }
                if (bad) {
                    continue;
                }
                List<String[]> variants = new ArrayList<>();
                variants.add(parts);
                Path name = root.getFileName();
                if (name != null && parts.length > 1 && parts[0].equals(name.toString())) {
                    variants.add(java.util.Arrays.copyOfRange(parts, 1, parts.length));    // a multi-root path starts with the folder's name
                }
                for (String[] rel : variants) {
                    if (java.util.Arrays.asList(rel).contains("..")) {
                        continue;
                    }
                    try {
                        Path c = root;
                        for (String part : rel) {
                            if (!part.isEmpty()) {
                                c = c.resolve(part);
                            }
                        }
                        candidates.add(c);
                    } catch (RuntimeException ignored) {
                        // an invalid name on this platform
                    }
                }
            }
        }
        for (Path c : candidates) {
            for (Path root : roots) {
                if (c.toAbsolutePath().normalize().startsWith(root.toAbsolutePath().normalize()) && (isFile(c) || (allowDirectory && isDir(c)))
                        && inside(root, c)) {
                    return new Resolved(c, null);
                }
            }
        }
        return new Resolved(null, absolute && candidates.isEmpty()
                ? p + " is outside the open folders, so it is not opened from here."
                : p + " does not exist (any more) in the open folders.");
    }

    /**
     * A path of a knowledge base's folder ({@code bases}: a registered project folder, Corvin's checkout), kept ONLY when the folders open
     * in this window accept the same file too (Corvin-Knowledge ADR-2353 rule 2): a registered project folder that is not open, or the
     * part of it that is not open, is never reached through a knowledge-base path. VS Code confines the same way (open workspace folders).
     */
    public static Resolved resolveConfined(List<Path> bases, List<Path> openRoots, String p, boolean allowDirectory) {
        Resolved r = resolveRelative(bases, p, allowDirectory);
        if (r.file() == null) {
            return r;
        }
        String notOpen = p + " is not in a folder open in this window, so it is not opened from here.";
        if (openRoots == null || openRoots.isEmpty()) {
            return new Resolved(null, notOpen);
        }
        Resolved o = resolve(openRoots, real(r.file()).toString(), allowDirectory);
        return o.file() != null ? r : new Resolved(null, notOpen);
    }

    /**
     * The files under {@code base} whose path relative to it matches the glob {@code globRest} (Python fnmatch, {@link KbGlob#fnmatch}) - for
     * a {@code paths:} entry with wildcards. The files are those {@link KbWalk} lists below the glob's literal prefix (folder links not
     * followed; the folders of shared/nav/walk-skip.json and .gitignore'd files skipped), and a hit is kept only when its REAL path lies
     * inside the real {@code base}: a link to a file elsewhere (docs/notes.md -> ../../outside/id_rsa) is never listed, as VS Code's
     * expandEntry and placeKbPath already refuse it (review 2026-12-16 round 5). At most {@code maxSeen} files are looked at and
     * {@code maxHits} returned.
     */
    public static Listing listGlob(Path base, String globRest, int maxSeen, int maxHits) throws IOException {
        return listGlob(base, globRest, maxSeen, maxHits, null, false);
    }

    /**
     * {@link #listGlob(Path, String, int, int)} that stops when {@code cancelled} says so (the progress of the click), with git's own file
     * list when {@code trusted} (a trusted project) - KbWalk.
     */
    public static Listing listGlob(Path base, String globRest, int maxSeen, int maxHits, java.util.function.BooleanSupplier cancelled, boolean trusted)
            throws IOException {
        return listGlob(base, globRest, maxSeen, maxHits, cancelled, trusted, List.of());
    }

    /** ... with the project's folders, which the git executable is never taken from (KbWalk.resolveGit). */
    public static Listing listGlob(Path base, String globRest, int maxSeen, int maxHits, java.util.function.BooleanSupplier cancelled, boolean trusted,
                                   List<Path> exclude) throws IOException {
        // a user's click, off the EDT, but still bounded: 20 per-query budgets of glob work across the whole list
        return listGlob(base, globRest, maxSeen, maxHits, new KbGlob.Budget(20 * KbGlob.STEP_BUDGET), cancelled, trusted, exclude);
    }

    /** The literal folder a glob's files must lie in: its leading segments up to the first one with a wildcard (VS Code expandEntry). */
    static String literalPrefix(String globRest) {
        String[] segs = globRest.split("/", -1);
        List<String> lit = new ArrayList<>();
        for (int i = 0; i < segs.length - 1; i++) {
            if (segs[i].matches(".*[*?\\[].*")) {
                break;
            }
            lit.add(segs[i]);
        }
        return String.join("/", lit);
    }

    static Listing listGlob(Path base, String globRest, int maxSeen, int maxHits, KbGlob.Budget budget) throws IOException {
        return listGlob(base, globRest, maxSeen, maxHits, budget, null, false, List.of());
    }

    /**
     * {@link #listGlob(Path, String, int, int)} charged to {@code budget}: the files {@link KbWalk} lists below the glob's literal prefix
     * (git's view in a trusted project, else the plain walk - the listing is then {@code approx}, "may include ignored files"), each
     * matched with {@link KbGlob#fnmatch}, kept when it is a file whose real path lies inside {@code base}.
     */
    static Listing listGlob(Path base, String globRest, int maxSeen, int maxHits, KbGlob.Budget budget, java.util.function.BooleanSupplier cancelled,
                            boolean trusted, List<Path> exclude) throws IOException {
        Path realBase = real(base);
        List<Path> hits = new ArrayList<>();
        String stopped = null;
        String prefix = literalPrefix(globRest);
        KbWalk.Result w = KbWalk.list(base, prefix, maxSeen, cancelled, trusted, exclude);
        for (String rel : w.files()) {
            Path p = base.resolve(rel);
            // a file is left: say why the listing stops before it (review 2026-12-16 round 8 - it used to stop silently)
            if (hits.size() >= maxHits) {
                stopped = "the list stops at the first " + maxHits + " matches";
                break;
            }
            if (budget.exhausted()) {
                stopped = "too much to look through at once";
                break;
            }
            // git also lists a tracked file deleted in the working tree: only existing files
            if (KbGlob.fnmatch(rel, globRest, budget) && Files.isRegularFile(p) && inside(realBase, p)) {
                hits.add(p);
            } else if (budget.exhausted()) {
                stopped = "too much to look through at once";     // this file's match could not be finished
                break;
            }
        }
        if (stopped == null && w.cancelled()) {
            stopped = "cancelled";
        } else if (stopped == null && w.capped()) {
            stopped = "only the first " + maxSeen + " files were looked at";
        } else if (stopped == null && w.startSkipped()) {
            stopped = "not looked into: " + prefix;          // a folder the plain walk never enters (shared/nav/walk-skip.json)
        }
        return new Listing(hits, stopped, w.approx());
    }

    /**
     * The files a glob lists and, when the walk stopped before the last file (the match budget ran out, or the file or hit cap was
     * reached), why: {@code stopped} is null only for a complete list. A stopped empty list is never "matches no file".
     */
    public record Listing(List<Path> hits, String stopped, boolean approx) {
        public Listing(List<Path> hits, String stopped) {
            this(hits, stopped, false);
        }

        public boolean incomplete() {
            return stopped != null;
        }

        /** What Code Vision says when there is nothing to list (null when there are hits). */
        public String emptyNotice(String glob, String folder) {
            if (!hits.isEmpty()) {
                return null;
            }
            return stopped == null ? glob + " matches no file in " + folder + (approx ? " (looked up without git, so ignored files were included)" : "") + "."
                    : glob + ": no file found before the lookup stopped (" + stopped + ") - the list is incomplete, not empty.";
        }

        /** The title of the list. */
        public String title(String glob, String files) {
            String t = stopped == null ? glob + ": " + files : glob + ": " + files + " (incomplete - " + stopped + ")";
            return approx ? t + " (may include ignored files)" : t;
        }
    }

    /** True when {@code home} is one of the open folders or lies inside one (after following links). */
    public static boolean insideOpen(Path home, List<Path> openRoots) {
        if (home == null || openRoots == null) {
            return false;
        }
        Path h = real(home);
        for (Path r : openRoots) {
            Path rr = real(r);
            if (h.equals(rr) || inside(rr, h)) {
                return true;
            }
        }
        return false;
    }

    /** The word to search for: the last part of a dotted name ({@code Foo.bar()} gives {@code bar}); null for anything that is not a plain name. */
    public static String symbolQuery(String name) {
        if (name == null || name.isEmpty() || name.length() > 200 || !name.matches("[\\w$.()]+")) {
            return null;
        }
        String full = name.endsWith("()") ? name.substring(0, name.length() - 2) : name;
        String[] parts = full.split("\\.", -1);
        String last = parts[parts.length - 1];
        return NAME.matcher(last).matches() ? last : null;
    }

    /** A 1-based line or column from the page: anything that is not a sensible number becomes 1. */
    public static int position(double v) {
        if (Double.isNaN(v) || Double.isInfinite(v) || v < 1) {
            return 1;
        }
        return v > 10_000_000 ? 10_000_000 : (int) v;
    }

    /** Characters a saved file name never keeps: path separators, Windows' reserved ones, control and invisible (zero-width, BOM) ones. */
    private static final java.util.regex.Pattern UNSAFE_NAME = java.util.regex.Pattern.compile("[\\\\/:*?\"<>|\\u0000-\\u001f\\u007f\\u200b-\\u200f\\u2028\\u2029\\ufeff]");
    /** Trailing dots and spaces: Windows silently drops them, so the name would not be the one that was asked for. */
    private static final java.util.regex.Pattern TRAILING = java.util.regex.Pattern.compile("[. ]+$");
    /** The device names Windows reserves, before the first dot: CON, PRN, AUX, NUL, COM0-9, LPT0-9 (also with the superscript digits). */
    private static final java.util.regex.Pattern RESERVED = java.util.regex.Pattern.compile(
            "^(?i:con|prn|aux|nul|com[0-9\\u00b9\\u00b2\\u00b3]|lpt[0-9\\u00b9\\u00b2\\u00b3])(?:\\.|$)");
    /** What JavaScript's String.prototype.trim removes (Java's strip() misses U+00A0 and U+FEFF). */
    private static final java.util.regex.Pattern JS_SPACE = java.util.regex.Pattern.compile(
            "^[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+|[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+$");

    /**
     * The file name offered in the save dialog for a file of the chat's folder: the name the view gives, else the last part of its path,
     * else "file". The same rule as saveName in vscode/src/attachments.js (tests/save-name.json holds the cases both follow): the characters
     * above become "_", the name is trimmed and cut to 120 characters, trailing dots and spaces go (Windows drops them silently), a name
     * Windows reserves for a device (CON, PRN, AUX, NUL, COM1-9, LPT1-9, with or without an extension) gets a "_" in front, and a name of
     * dots only ("..", ".") becomes "file". The rule is applied on every system so a file saved on one machine opens on any other.
     */
    public static String saveName(String name, String path) {
        String p = path == null ? "" : path;
        String last = p.substring(p.lastIndexOf('/') + 1);
        String raw = name != null && !name.isEmpty() ? name : !last.isEmpty() ? last : "file";
        String safe = JS_SPACE.matcher(UNSAFE_NAME.matcher(raw).replaceAll("_")).replaceAll("");
        if (safe.length() > 120) {
            safe = safe.substring(0, 120);
        }
        safe = TRAILING.matcher(safe).replaceAll("");
        if (RESERVED.matcher(safe).find()) {
            safe = "_" + safe;
        }
        return safe.isEmpty() || safe.matches("\\.+") ? "file" : safe;
    }
}
