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

    private static Path real(Path p) {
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

    /** Same rules as {@link #resolve(List, String)} (inside the open folders, never ".."), but a folder is accepted too: it is shown, not opened. */
    public static Resolved resolveEntry(List<Path> roots, String p) {
        return resolve(roots, p, true);
    }

    private static Resolved resolve(List<Path> roots, String p, boolean allowDirectory) {
        if (p == null || p.isEmpty() || p.indexOf('\0') >= 0 || p.length() > 1000 || roots == null || roots.isEmpty()) {
            return new Resolved(null, roots == null || roots.isEmpty() ? "Open a folder first: there is no project folder to look in." : "That path is not a file.");
        }
        boolean absolute = p.startsWith("/") || WIN_ABS.matcher(p).matches();
        List<Path> candidates = new ArrayList<>();
        for (Path root : roots) {
            if (absolute) {
                try {
                    Path abs = Path.of(p).normalize();
                    if (!p.replace('\\', '/').contains("/../") && inside(root, abs)) {
                        candidates.add(abs);
                    }
                } catch (RuntimeException ignored) {
                    // not a path of this platform
                }
            } else {
                String[] parts = p.replace('\\', '/').split("/");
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
                if ((Files.isRegularFile(c) || (allowDirectory && Files.isDirectory(c))) && inside(root, c)) {
                    return new Resolved(c, null);
                }
            }
        }
        return new Resolved(null, absolute && candidates.isEmpty()
                ? p + " is outside the open folders, so it is not opened from here."
                : p + " does not exist (any more) in the open folders.");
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
}
