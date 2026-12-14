package com.corvinlabs.corvinos.chat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.List;

/**
 * Makes room for Corvin's knowledge base: the person's own docs/ is MOVED (renamed) to a free name next to it, after they confirm.
 * Nothing is deleted, nothing is overwritten (a target that exists is never used), no file content is read or changed, and git sees an
 * ordinary rename. Corvin's own source folder is refused: its docs/ is part of the code. Mirrors moveDocs and isCorvinSource in
 * vscode/src/extension.js. No IDE API: the host supplies the question (an EDT dialog) and the sentences go back through {@link Notes}.
 */
public final class DocsMove {
    /** Where a person's own docs/ goes: the first of these that does not exist yet. */
    public static final List<String> TARGETS = List.of("documentation", "project-docs", "docs-original");

    private DocsMove() {
    }

    /** The question for the person; true = go ahead. */
    public interface Confirm {
        boolean ask(String title, String detail);
    }

    /** What the person is told. */
    public interface Notes {
        void info(String message);

        void error(String message);

        /** docs/ was moved to {@code to}: the host refreshes these two folders (and nothing else) in its file system view. */
        default void moved(Path from, Path to) {
        }
    }

    /** Corvin's own source checkout: its docs/ belongs to the code, CI and the build, so it is never moved and the folder is never made a project. */
    public static boolean isCorvinSource(Path dir) {
        if (dir == null) {
            return false;
        }
        return Files.isRegularFile(dir.resolve("CLAUDE.md")) && Files.isDirectory(dir.resolve("core").resolve("console").resolve("corvin_console"))
                && Files.isDirectory(dir.resolve("corvin_operator"));
    }

    private static boolean exists(Path p) {
        return Files.exists(p, LinkOption.NOFOLLOW_LINKS);
    }

    /** @return true when the host should check the folder again. */
    public static boolean run(Path folder, Confirm confirm, Notes notes) {
        if (folder == null) {
            notes.info("Open a folder first.");
            return false;
        }
        if (isCorvinSource(folder)) {
            notes.info("This is the CorvinOS source folder: its docs/ folder belongs to the code and is not moved.");
            return false;
        }
        Path from = folder.resolve("docs");
        BasicFileAttributes st;
        try {
            st = Files.readAttributes(from, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        } catch (IOException e) {
            notes.info("There is no docs/ folder here (any more). Checking again.");
            return true;
        }
        if (!st.isDirectory() || st.isSymbolicLink()) {
            notes.info("docs is a link or a file, not a folder: it is left alone. Move it yourself, then check again.");
            return false;
        }
        String free = null;
        for (String n : TARGETS) {
            if (!exists(folder.resolve(n))) {
                free = n;
                break;
            }
        }
        if (free == null) {
            notes.info(String.join(", ", TARGETS) + " all exist already. Move your docs folder yourself, then check again.");
            return false;
        }
        long count = 0;
        try (var ls = Files.list(from)) {
            count = ls.count();
        } catch (IOException | RuntimeException e) {
            // the number is only for the question
        }
        String detail = count + " item" + (count == 1 ? "" : "s") + " at the top level of docs/ are moved as they are. Nothing is deleted or overwritten."
                + " Links in your files that point to docs/ keep the old name, so update them if you have any."
                + " Corvin then creates its own docs/ for the knowledge base and tasks.";
        if (!confirm.ask("Move the folder docs/ to " + free + "/?", detail)) {
            return false;
        }
        try {
            // no REPLACE_EXISTING: a target that appeared meanwhile makes this fail instead of being overwritten
            Files.move(from, folder.resolve(free));
        } catch (IOException | RuntimeException e) {
            notes.error("docs/ could not be moved: " + e.getMessage());
            return false;
        }
        notes.moved(from, folder.resolve(free));
        notes.info("Moved docs/ to " + free + "/. Nothing was deleted. Checking the folder again.");
        return true;
    }
}
