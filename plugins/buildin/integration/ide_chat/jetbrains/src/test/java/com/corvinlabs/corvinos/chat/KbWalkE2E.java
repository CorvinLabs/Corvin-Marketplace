package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;

/**
 * KbWalk against tests/kb-nav-files-cases.json (the same cases shared/nav/kb-walk.cjs answers in tests/kb-nav-walk.test.mjs): git's own list
 * in a trusted work tree (checked against real git, skipped without it; a planted core.fsmonitor must not run), the pinned plain walk
 * otherwise, and a realistically large checkout (round 10) where the glob's files are found without a "files were looked at" cut.
 */
public final class KbWalkE2E {
    private KbWalkE2E() {
    }

    private static int failures;

    private static void check(boolean ok, String what) {
        System.out.println((ok ? "PASS " : "FAIL ") + what);
        if (!ok) {
            failures++;
        }
    }

    private static boolean hasGit() {
        try {
            return new ProcessBuilder("git", "--version").redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).start().waitFor() == 0;
        } catch (Exception e) {
            return false;
        }
    }

    private static String git(Path d, String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of("git", "-C", d.toString()));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd).redirectError(ProcessBuilder.Redirect.DISCARD).start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        p.waitFor();
        return out;
    }

    /** tests/kb-nav-files-cases.json as a folder (a git repository with the `tracked` files committed when {@code withGit}). */
    private static Path materialise(JsonObject c, boolean withGit) throws Exception {
        Path d = Files.createTempDirectory("kb-files-");
        if (withGit) {
            git(d, "init", "-q");
            git(d, "config", "user.email", "t@t");
            git(d, "config", "user.name", "t");
        }
        for (Map.Entry<String, JsonElement> e : c.getAsJsonObject("files").entrySet()) {
            Path f = d.resolve(e.getKey());
            Files.createDirectories(f.getParent());
            Files.writeString(f, e.getValue().getAsString(), StandardCharsets.UTF_8);
        }
        for (Map.Entry<String, JsonElement> e : c.getAsJsonObject("links").entrySet()) {
            Files.createSymbolicLink(d.resolve(e.getKey()), d.resolve(e.getValue().getAsString()));
        }
        if (withGit) {
            List<String> add = new ArrayList<>(List.of("add", "-f"));
            c.getAsJsonArray("tracked").forEach(x -> add.add(x.getAsString()));
            git(d, add.toArray(new String[0]));
            git(d, "commit", "-qm", "t");
        }
        return d;
    }

    private static void rm(Path d) throws Exception {
        try (var s = Files.walk(d)) {
            for (Path p : s.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(p);
            }
        }
    }

    /** A checkout like CorvinOS: the glob's folders plus big siblings that are skipped by name or ignored by .gitignore. */
    static Path bigTree(int perSibling) throws Exception {
        Path d = Files.createTempDirectory("kb-walk-big-");
        Files.createDirectories(d.resolve(".git"));
        Files.writeString(d.resolve(".gitignore"), ".claude/*\n!.claude/skills/\n.ldd/\n*.pyc\n__pycache__/\n**/.venv\nbacktests/\n");
        String[] siblings = {".claude/worktrees/w1/core/console/tests", ".claude/worktrees/w2/core/plugins/corvin_plugins", ".venv/lib/python3.12/site-packages/x",
                "core/console/tests/__pycache__", "node_modules/pkg/lib", ".ldd/heartbeats", "backtests/runs", ".claude/projects/p"};
        for (String s : siblings) {
            Path dir = d.resolve(s);
            Files.createDirectories(dir);
            for (int i = 0; i < perSibling; i++) {
                Files.writeString(dir.resolve("test_f" + i + (s.contains("__pycache__") ? ".cpython-312.pyc" : ".py")), "x");
            }
        }
        for (String s : new String[]{"core/console/tests", "core/plugins/corvin_plugins/sub", "core/plugins/plugin_builder", "core/awpkg"}) {
            Files.createDirectories(d.resolve(s));
            for (int i = 0; i < 40; i++) {
                Files.writeString(d.resolve(s).resolve((s.endsWith("tests") ? "test_" : "m") + i + ".py"), "x");
            }
        }
        Files.writeString(d.resolve("core/console/tests/helper.py"), "x");
        return d;
    }

    public static void main(String[] args) throws Exception {
        JsonObject c = JsonParser.parseString(Files.readString(Path.of(args[0]), StandardCharsets.UTF_8)).getAsJsonObject();
        List<String> starts = new ArrayList<>();
        c.getAsJsonArray("starts").forEach(x -> starts.add(x.getAsString()));
        boolean git = hasGit();
        if (git) {
            // a trusted git work tree: exactly git's own list from every start (tracked-but-ignored files included)
            Path d = materialise(c, true);
            try {
                int n = 0;
                for (String s : starts) {
                    List<String> exp = new ArrayList<>();
                    for (String f : git(d, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", s.isEmpty() ? "." : s).split("\0")) {
                        if (!f.isEmpty()) {
                            exp.add(f);
                        }
                    }
                    java.util.Collections.sort(exp);
                    KbWalk.Result r = KbWalk.list(d, s, 10_000, null, true);
                    List<String> got = new ArrayList<>(r.files());
                    java.util.Collections.sort(got);
                    if (!got.equals(exp) || !"git".equals(r.mode()) || r.capped()) {
                        check(false, "git list from \"" + s + "\": " + got + " != " + exp + " (" + r.mode() + ")");
                    }
                    n++;
                }
                check(n == starts.size() && KbWalk.list(d, "", 10_000, null, true).files().contains("bridges/discord/package-lock.json"),
                        "a trusted git work tree lists exactly git's files from all " + n + " starts, tracked-but-ignored files included");
                KbWalk.Result small = KbWalk.list(d, "", 2, null, true);
                KbWalk.Result over = KbWalk.list(d, "", 10_000, null, true, "git", 40);
                KbWalk.Result cancelled = KbWalk.list(d, "", 10_000, () -> true, true);
                check(small.capped() && small.files().size() == 2 && over.capped() && "git".equals(over.mode()) && cancelled.cancelled(),
                        "the file cap and the output cap are cuts, a cancel is reported");
                // the repository names a program (core.fsmonitor): our git call never runs it; plain `git status` does (positive control)
                Path marker = d.resolveSibling(d.getFileName() + "-fsmonitor-ran");
                Path evil = d.resolveSibling(d.getFileName() + "-evil.sh");
                Files.writeString(evil, "#!/bin/sh\ntouch '" + marker + "'\n");
                evil.toFile().setExecutable(true);
                git(d, "config", "core.fsmonitor", evil.toString());
                KbWalk.Result r = KbWalk.list(d, "", 10_000, null, true);
                boolean ranOurs = Files.exists(marker);
                git(d, "status", "--porcelain");
                check("git".equals(r.mode()) && !ranOurs && Files.exists(marker), "a planted core.fsmonitor never runs from our git call (and does from git status)");
                Files.deleteIfExists(marker);
                Files.deleteIfExists(evil);
                check(KbWalk.gitArgs("core").equals(List.of("--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", KbWalk.gitArgs("").get(4), "-c",
                        "core.untrackedCache=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "core")), "the git arguments are fixed");
            } finally {
                rm(d);
            }
        } else {
            System.out.println("SKIP the git-backed cases: git is not installed");
        }
        // no git answer (untrusted, not a work tree, git missing): the plain walk, labelled, pinned by the shared cases
        Object[][] modes = {{false, true, "git"}, {true, false, "git"}, {true, true, "/nonexistent/git"}};
        for (Object[] m : modes) {
            if ((boolean) m[0] && !git) {
                continue;
            }
            Path d = materialise(c, (boolean) m[0]);
            try {
                for (String s : starts) {
                    List<String> exp = new ArrayList<>();
                    c.getAsJsonObject("walk").getAsJsonArray(s).forEach(x -> exp.add(x.getAsString()));
                    boolean skipped = false;
                    for (JsonElement x : c.getAsJsonArray("startSkipped")) {
                        skipped |= x.getAsString().equals(s);
                    }
                    KbWalk.Result r = KbWalk.list(d, s, 10_000, null, (boolean) m[1], (String) m[2], KbWalk.GIT_MAX_BYTES);
                    if (!r.files().equals(exp) || !r.approx() || r.startSkipped() != skipped) {
                        check(false, "walk from \"" + s + "\" (git=" + m[0] + " trusted=" + m[1] + "): " + r.files() + " != " + exp);
                    }
                }
            } finally {
                rm(d);
            }
        }
        check(true, "without a git answer the plain walk lists exactly the pinned files, labelled, in every mode");
        Path w = materialise(c, false);
        try {
            for (int i = 0; i < 500; i++) {
                Files.writeString(w.resolve("core/f" + i + ".py"), "");
            }
            int[] n = {0};
            KbWalk.Result cut = KbWalk.list(w, "", 10_000, () -> ++n[0] > 50, false);
            check(cut.cancelled() && cut.files().size() < 60, "the plain walk reads the cancel before every entry (" + cut.files().size() + " files)");
        } finally {
            rm(w);
        }
        // a folder entry is walked into only when it is a plain folder whose real path is where its name says (no link, no junction)
        Path lex = Path.of("/r/a");
        check(KbWalk.descend(true, false, false, lex, lex) && !KbWalk.descend(false, false, true, lex, lex) && !KbWalk.descend(true, true, false, lex, lex)
                        && !KbWalk.descend(true, false, false, lex, Path.of("/elsewhere")) && !KbWalk.descend(true, false, false, lex, null),
                "descend: a plain folder yes; a reparse point (\"other\"), a link, a real path elsewhere or unreadable: no");
        // round 10: a realistically large checkout - the glob's files are found, no false "incomplete"
        Path big = bigTree(Integer.parseInt(System.getenv().getOrDefault("KB_WALK_SIBLING_FILES", "8000")));
        try {
            String[][] globs = {{"core/console/tests/test_*.py", "40"}, {"core/plugins/corvin_plugins/**", "40"}, {"core/plugins/plugin_builder/**", "40"}, {"core/awpkg/**", "40"}};
            for (String[] gl : globs) {
                long t0 = System.nanoTime();
                ProjectPaths.Listing l = ProjectPaths.listGlob(big, gl[0], 50_000, 200);
                long ms = (System.nanoTime() - t0) / 1_000_000;
                check(l.hits().size() == Integer.parseInt(gl[1]) && !l.incomplete(), gl[0] + " in a checkout with 64 000 files in .claude/worktrees, .venv, __pycache__, node_modules, .ldd: "
                        + l.hits().size() + " files, " + (l.incomplete() ? "INCOMPLETE (" + l.stopped() + ")" : "complete") + ", " + ms + " ms");
            }
        } finally {
            rm(big);
        }
        if (failures > 0) {
            System.out.println("FAIL kb walk: " + failures);
            System.exit(1);
        }
        System.out.println("PASS kb walk");
    }
}
