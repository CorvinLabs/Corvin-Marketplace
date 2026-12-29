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
        p.getOutputStream().close();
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

    /** Review round 13: lazy fetch, a hanging git, submodules, a hand-made index, where the git executable comes from. */
    private static void round13(Path tests) throws Exception {
        boolean posix = !System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT).contains("win");
        if (posix) {
            for (String kind : new String[]{"file", "ssh"}) {
                Path d = Files.createTempDirectory("kb-promisor-");
                try {
                    Path repo = d.resolve("r");
                    Path marker = d.resolve("PWNED");
                    int rc = new ProcessBuilder("sh", tests.resolve("kb-nav-promisor.sh").toString(), repo.toString(), kind, marker.toString())
                            .redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).start().waitFor();
                    KbWalk.Result r = KbWalk.list(repo, "sub", 100, null, true);
                    boolean ours = Files.exists(marker);
                    git(repo, "ls-files", "-z", "--others", "--exclude-standard", "--", "sub");
                    check(rc == 0 && "git".equals(r.mode()) && !ours && Files.exists(marker),
                            kind + ": a partial clone's lazy fetch never runs the repository's transport program from our call (plain git does)");
                } finally {
                    rm(d);
                }
            }
            Path h = Files.createTempDirectory("kb-hang-");
            try {
                Path fake = h.resolve("git");
                Files.writeString(fake, "#!/bin/sh\n(sleep 1; touch '" + h.resolve("grandchild-ran") + "') &\nsleep 30\n");
                fake.toFile().setExecutable(true);
                long t0 = System.nanoTime();
                KbWalk.GitList g = KbWalk.gitList(h, "", fake.toString(), 200, KbWalk.GIT_MAX_BYTES, null);
                long ms = (System.nanoTime() - t0) / 1_000_000;
                Thread.sleep(1500);
                check(g == null && ms < 2000 && !Files.exists(h.resolve("grandchild-ran")), "a hanging git is killed with everything it started (" + ms + " ms)");
            } finally {
                rm(h);
            }
        }
        // a real submodule: its files, its own .gitignore; a start inside it; not checked out
        Path d = Files.createTempDirectory("kb-sub-");
        try {
            Path lib = d.resolve("lib");
            Path top = d.resolve("top");
            for (Path r : new Path[]{lib, top}) {
                Files.createDirectories(r);
                git(r, "init", "-q");
                git(r, "config", "user.email", "t@t");
                git(r, "config", "user.name", "t");
            }
            Files.createDirectories(lib.resolve("decisions"));
            Files.writeString(lib.resolve("decisions/ADR-0001.md"), "x");
            Files.writeString(lib.resolve(".gitignore"), "*.tmp\n");
            Files.writeString(lib.resolve("decisions/x.tmp"), "");
            git(lib, "add", ".");
            git(lib, "commit", "-qm", "t");
            Files.writeString(top.resolve("a.md"), "");
            git(top, "add", ".");
            git(top, "commit", "-qm", "t");
            git(top, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib.toString(), "kb");
            git(top, "commit", "-qm", "sub");
            List<String> all = new ArrayList<>(KbWalk.list(top, "", 100, null, true).files());
            java.util.Collections.sort(all);
            List<String> inside = KbWalk.list(top, "kb/decisions", 100, null, true).files();
            git(top, "submodule", "deinit", "-q", "-f", "kb");
            List<String> gone = new ArrayList<>(KbWalk.list(top, "", 100, null, true).files());
            java.util.Collections.sort(gone);
            check(all.equals(List.of(".gitmodules", "a.md", "kb/.gitignore", "kb/decisions/ADR-0001.md")) && inside.equals(List.of("kb/decisions/ADR-0001.md"))
                    && gone.equals(List.of(".gitmodules", "a.md")), "a submodule is listed from its own work tree: " + all + " / " + inside + " / " + gone);
        } finally {
            rm(d);
        }
        // a hand-made .git/index naming files outside the folder
        Path x = Files.createTempDirectory("kb-idx-");
        try {
            Path repo = x.resolve("r");
            Files.createDirectories(repo);
            git(repo, "init", "-q");
            Files.writeString(x.resolve("outside.md"), "ADR-0001");
            handIndex(repo, List.of("../outside.md", "/etc/hostname", "a\\b.md", "C:x.md", "ok.md", "x/../../y.md"));
            String raw = git(repo, "ls-files", "-z", "--cached");
            List<String> files = KbWalk.list(repo, "", 100, null, true).files();
            check(raw.contains("../outside.md") && files.equals(List.of("ok.md")), "names that lead outside the folder are dropped: " + files);
        } finally {
            rm(x);
        }
        // the git executable: from PATH outside the project's folders, never the current folder
        if (posix) {
            Path w = Files.createTempDirectory("kb-path-");
            try {
                Path bin = w.resolve("workspace/bin");
                Files.createDirectories(bin);
                Files.writeString(bin.resolve("git"), "#!/bin/sh\n");
                bin.resolve("git").toFile().setExecutable(true);
                String path = bin + ":.::" + System.getenv("PATH");
                String g = KbWalk.resolveGit(List.of(w.resolve("workspace")), null, path);
                String pref = KbWalk.resolveGit(List.of(w.resolve("workspace")), bin.resolve("git").toString(), path);
                String none = KbWalk.resolveGit(List.of(w.resolve("workspace")), null, bin + ":.");
                check(g != null && !g.startsWith(w.toString()) && g.startsWith("/") && g.equals(pref) && none == null,
                        "the git executable comes from PATH outside the project's folders: " + g);
            } finally {
                rm(w);
            }
        }
    }

    /** A .git/index written by hand (version 2) with the given names, each pointing at the empty blob. */
    private static void handIndex(Path repo, List<String> names) throws Exception {
        byte[] sha = java.util.HexFormat.of().parseHex("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
        java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
        java.io.DataOutputStream o = new java.io.DataOutputStream(b);
        o.writeBytes("DIRC");
        o.writeInt(2);
        o.writeInt(names.size());
        List<String> sorted = new ArrayList<>(names);
        java.util.Collections.sort(sorted);
        for (String n : sorted) {
            byte[] nb = n.getBytes(StandardCharsets.UTF_8);
            int start = b.size();
            for (int i = 0; i < 6; i++) {
                o.writeInt(0);
            }
            o.writeInt(0100644);
            o.writeInt(0);
            o.writeInt(0);
            o.writeInt(0);
            o.write(sha);
            o.writeShort(Math.min(nb.length, 0xfff));
            o.write(nb);
            int len = b.size() - start;
            o.write(new byte[8 - (len % 8)]);
        }
        o.flush();
        byte[] body = b.toByteArray();
        byte[] sum = java.security.MessageDigest.getInstance("SHA-1").digest(body);
        java.io.ByteArrayOutputStream all = new java.io.ByteArrayOutputStream();
        all.write(body);
        all.write(sum);
        Files.write(repo.resolve(".git/index"), all.toByteArray());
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
                        "core.untrackedCache=false", "-c", "protocol.allow=never", "ls-files", "-z", "--stage", "--cached", "--others", "--exclude-standard",
                        "--", "core")), "the git arguments are fixed");
            } finally {
                rm(d);
            }
        } else {
            System.out.println("SKIP the git-backed cases: git is not installed");
        }
        if (git) {
            round13(Path.of(args[0]).getParent());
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
