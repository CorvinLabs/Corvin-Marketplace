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
 * KbWalk against tests/kb-nav-ignore-cases.json (git's own answers; the same cases shared/nav/kb-walk.cjs answers in tests/kb-nav-walk.test.mjs)
 * and against a realistically large checkout (round 10): big sibling folders .claude/worktrees, .venv, __pycache__, node_modules next to the
 * glob's files - ProjectPaths.listGlob must find them without a "files were looked at" cut.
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

    private static Path materialise(JsonObject files) throws Exception {
        Path d = Files.createTempDirectory("kb-walk-");
        Files.createDirectories(d.resolve(".git").resolve("info"));
        for (Map.Entry<String, JsonElement> e : files.entrySet()) {
            Path f = d.resolve(e.getKey());
            Files.createDirectories(f.getParent());
            Files.writeString(f, e.getValue().getAsString(), StandardCharsets.UTF_8,
                    java.nio.file.StandardOpenOption.CREATE, java.nio.file.StandardOpenOption.APPEND);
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
        JsonObject root = JsonParser.parseString(Files.readString(Path.of(args[0]), StandardCharsets.UTF_8)).getAsJsonObject();
        int n = 0;
        for (JsonElement te : root.getAsJsonArray("trees")) {
            JsonObject t = te.getAsJsonObject();
            Path d = materialise(t.getAsJsonObject("files"));
            try {
                for (Map.Entry<String, JsonElement> e : t.getAsJsonObject("expect").entrySet()) {
                    List<String> exp = new ArrayList<>();
                    e.getValue().getAsJsonArray().forEach(x -> exp.add(x.getAsString()));
                    KbWalk.Result r = KbWalk.walk(d, e.getKey(), 10_000, null);
                    List<String> git = new ArrayList<>();
                    t.getAsJsonObject("git").getAsJsonArray(e.getKey()).forEach(x -> git.add(x.getAsString()));
                    if (!r.files().equals(exp) || r.capped() || !exp.containsAll(git)) {
                        check(false, t.get("name").getAsString() + " from \"" + e.getKey() + "\": " + r.files() + " != " + exp);
                    }
                    n++;
                }
            } finally {
                rm(d);
            }
        }
        check(n >= 20, "the walk lists exactly the pinned files (git's, never fewer) in the " + n + " shared walks (tests/kb-nav-ignore-cases.json)");
        // round 11: 2 000 rules like *aaa...ab over 300 long names took 9 s and ignored a cancel
        Path h = Files.createTempDirectory("kb-walk-h-");
        try {
            StringBuilder g = new StringBuilder();
            for (int i = 0; i < 2000; i++) {
                g.append('*').append("a".repeat(115)).append('b').append(i % 10 == 0 ? "c" : "").append('\n');
            }
            Files.writeString(h.resolve(".gitignore"), g);
            for (int i = 0; i < 300; i++) {
                Files.writeString(h.resolve("a".repeat(250) + String.format("%03d", i)), "x");
            }
            long t0 = System.nanoTime();
            KbWalk.Result all = KbWalk.walk(h, "", 20_000, null);
            long ms = (System.nanoTime() - t0) / 1_000_000;
            check(ms < 3000 && all.steps() <= KbWalk.STEP_BUDGET + 1000 && (all.files().size() == 301 || (all.capped() && all.budget())),
                    "a hostile .gitignore: " + ms + " ms, " + all.steps() + " steps, " + all.files().size() + " files, capped=" + all.capped() + " budget=" + all.budget());
            long[] t1 = {System.nanoTime()};
            KbWalk.Result c = KbWalk.walk(h, "", 20_000, () -> System.nanoTime() - t1[0] > 20_000_000L, Long.MAX_VALUE);
            long cms = (System.nanoTime() - t1[0]) / 1_000_000;
            check(c.cancelled() && cms < 500, "a cancel is heard between entries: " + cms + " ms");
            KbWalk.Result small = KbWalk.walk(h, "", 20_000, null, 1000);
            check(small.capped() && small.budget() && small.files().size() < 301, "a spent budget is a cut, never a complete list");
            KbWalk.Result cut = KbWalk.walk(h, "", 100, null, Long.MAX_VALUE);
            check(cut.files().size() == 100 && cut.capped() && !cut.budget(), "the walk stops at its cap and says so");
        } finally {
            rm(h);
        }
        // round 11: skip-list folders are reported, never silently empty; tracked build outputs are walked
        Path k = Files.createTempDirectory("kb-walk-k-");
        try {
            for (String f : new String[]{"node_modules/m/i.js", "src/node_modules/n.js", "src/a.py", "build/x.whl", "ign/node_modules/z.js"}) {
                Files.createDirectories(k.resolve(f).getParent());
                Files.writeString(k.resolve(f), "");
            }
            Files.writeString(k.resolve(".gitignore"), "ign/\n");
            KbWalk.Result top = KbWalk.walk(k, "node_modules", 100, null);
            KbWalk.Result src = KbWalk.walk(k, "src", 100, null);
            KbWalk.Result all = KbWalk.walk(k, "", 100, null);
            check(top.files().isEmpty() && top.skipped().equals(List.of("node_modules")) && src.files().equals(List.of("src/a.py"))
                    && src.skipped().equals(List.of("src/node_modules")) && all.skipped().equals(List.of("node_modules", "src/node_modules"))
                    && all.files().contains("build/x.whl"), "skipped folders are reported (" + all.skipped() + "), build/ is walked");
            ProjectPaths.Listing l = ProjectPaths.listGlob(k, "node_modules/**", 50_000, 200);
            check(l.hits().isEmpty() && l.incomplete() && l.emptyNotice("node_modules/**", "k").contains("not looked into: node_modules"),
                    "a glob into a skipped folder is incomplete, not empty: " + l.emptyNotice("node_modules/**", "k"));
        } finally {
            rm(k);
        }
        // a folder entry is walked into only when it is a plain folder whose real path is where its name says (no link, no junction)
        Path lex = Path.of("/r/a");
        check(KbWalk.descend(true, false, false, lex, lex) && !KbWalk.descend(false, false, true, lex, lex) && !KbWalk.descend(true, true, false, lex, lex)
                        && !KbWalk.descend(true, false, false, lex, Path.of("/elsewhere")) && !KbWalk.descend(true, false, false, lex, null),
                "descend: a plain folder yes; a reparse point (\"other\"), a link, a real path elsewhere or unreadable: no");
        Path j = Files.createTempDirectory("kb-walk-j-");
        Path out = Files.createTempDirectory("kb-walk-out-");
        try {
            Files.writeString(out.resolve("secret.txt"), "x");
            Files.createDirectories(j.resolve("in"));
            Files.writeString(j.resolve("in/a.txt"), "x");
            Files.createSymbolicLink(j.resolve("link"), out);
            KbWalk.Result r = KbWalk.walk(j, "", 100, null);
            check(r.files().equals(List.of("in/a.txt")), "a folder link is not walked into: " + r.files());
        } finally {
            rm(j);
            rm(out);
        }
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
            KbWalk.Result whole = KbWalk.walk(big, "", 20_000, null);
            check(!whole.capped() && whole.files().size() == 162 && whole.files().stream().noneMatch(f -> f.startsWith(".claude/") || f.contains("__pycache__") || f.startsWith(".venv/")),
                    "the whole checkout is 162 files once the skipped and ignored folders are left out: " + whole.files().size());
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
