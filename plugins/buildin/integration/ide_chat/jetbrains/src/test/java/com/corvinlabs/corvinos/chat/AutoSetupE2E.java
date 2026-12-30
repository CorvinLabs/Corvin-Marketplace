package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonObject;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.TimeUnit;

/**
 * The automatic setup's shared files (docs/ADR-0011) between the two IDEs on one computer: the lock taken by the PyCharm plugin keeps the
 * VS Code extension out and the other way round, a stale lock (holder ended) is taken over by either, and the attempt record one writes is
 * the other's. The Node side is the real shared/client/setup.mjs, run by `node` (args: the setup.mjs path, the node binary). The decision
 * and the sentences themselves are compared byte for byte by PrintPlans / tests/print-plans.mjs.
 */
public final class AutoSetupE2E {
    private static int failures;

    private static void check(boolean ok, String what) {
        System.out.println((ok ? "PASS " : "FAIL ") + what);
        if (!ok) {
            failures++;
        }
    }

    /** Runs a line of Node against setup.mjs (imported as m) and returns what it printed. */
    private static String node(String nodeBin, String setupMjs, String body) throws Exception {
        String code = "import(" + quote(Path.of(setupMjs).toUri().toString()) + ").then((m) => { " + body + " });";
        Process p = new ProcessBuilder(List.of(nodeBin, "-e", code)).redirectErrorStream(true).start();
        p.getOutputStream().close();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8).trim();
        p.waitFor(30, TimeUnit.SECONDS);
        return out;
    }

    private static String quote(String s) {
        return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }

    public static void main(String[] args) throws Exception {
        String setupMjs = args[0];
        String nodeBin = args[1];
        Path dir = Files.createTempDirectory("corvin-auto-jb-");
        String d = dir.resolve("state dir").toString();
        try {
            long me = ProcessHandle.current().pid();
            CorvinSetup.LockResult mine = CorvinSetup.acquireAutoLock(d, me, "jetbrains", System.currentTimeMillis(), CorvinSetup::pidAlive);
            check(mine.ok(), "the PyCharm plugin takes the lock");
            check(!CorvinSetup.acquireAutoLock(d, me, "jetbrains", System.currentTimeMillis(), CorvinSetup::pidAlive).ok(),
                    "a second panel of the same IDE does not get it");
            String fromNode = node(nodeBin, setupMjs, "const r = m.acquireAutoLock(" + quote(d) + ", { host: 'vscode' }); "
                    + "const h = m.readAutoLock(" + quote(d) + "); process.stdout.write((r.ok ? '1' : '0') + ' ' + h.host + ' ' + m.autoLockHeld(h));");
            check("0 jetbrains true".equals(fromNode), "VS Code (Node) sees the PyCharm lock as held and does not take it: " + fromNode);
            CorvinSetup.releaseAutoLock(d, mine.info());
            check(CorvinSetup.readAutoLock(d) == null, "given back");
            // Node takes it; its process ends: the lock is stale (its holder is gone) and PyCharm takes it over
            String took = node(nodeBin, setupMjs, "process.stdout.write(m.acquireAutoLock(" + quote(d) + ", { host: 'vscode' }).ok ? '1' : '0');");
            check("1".equals(took), "VS Code (Node) takes the free lock");
            JsonObject nodeLock = CorvinSetup.readAutoLock(d);
            check(nodeLock != null && "vscode".equals(nodeLock.get("host").getAsString()), "the lock file Node wrote reads in Java");
            check(!CorvinSetup.autoLockHeld(nodeLock, System.currentTimeMillis(), CorvinSetup::pidAlive), "its holder ended: stale");
            CorvinSetup.LockResult over = CorvinSetup.acquireAutoLock(d, me, "jetbrains", System.currentTimeMillis(), CorvinSetup::pidAlive);
            check(over.ok(), "PyCharm takes a stale lock over");
            try (var ls = Files.list(Path.of(d))) {
                check(ls.noneMatch(p -> p.getFileName().toString().endsWith(".stale")), "nothing is left beside it");
            }
            // a live holder of the other IDE is never taken over, however often it is asked
            String live = node(nodeBin, setupMjs, "let n = 0; for (let i = 0; i < 5; i++) if (m.acquireAutoLock(" + quote(d) + ", {}).ok) n++; process.stdout.write(String(n));");
            check("0".equals(live), "five attempts from Node against a live PyCharm lock: none succeeds");
            CorvinSetup.releaseAutoLock(d, over.info());
            // the attempt record: written by one, read by the other
            CorvinSetup.writeAutoState(d, new CorvinSetup.AutoState(3, 1_800_000_000_000L, "Café did not start: exit code 1."));
            String read = node(nodeBin, setupMjs, "process.stdout.write(JSON.stringify(m.readAutoState(" + quote(d) + ")));");
            check("{\"attempts\":3,\"lastAttemptAt\":1800000000000,\"lastError\":\"Café did not start: exit code 1.\",\"phase\":\"\",\"step\":\"\",\"interrupts\":0}".equals(read), "Node reads the record PyCharm wrote: " + read);
            node(nodeBin, setupMjs, "m.writeAutoState(" + quote(d) + ", { attempts: 4, lastAttemptAt: 1800000000001, lastError: 'from VS Code' });");
            CorvinSetup.AutoState st = CorvinSetup.readAutoState(d);
            check(st.attempts() == 4 && st.lastAttemptAt() == 1_800_000_000_001L && "from VS Code".equals(st.lastError()), "PyCharm reads the record VS Code wrote");
            // ADR-0042: an attempt cut off in one IDE is a cut-off attempt in the other - phase, step and resume count travel both ways
            CorvinSetup.writeAutoState(d, CorvinSetup.runningAttempt(CorvinSetup.AutoState.NONE, 1_800_000_000_002L, "install"));
            String running = node(nodeBin, setupMjs, "const s = m.readAutoState(" + quote(d) + "); process.stdout.write([s.phase, s.step, s.interrupts, m.attemptInterrupted(s), s.lastError === m.interruptedSentence('install')].join(','));");
            check("running,install,0,true,true".equals(running), "Node reads PyCharm's running attempt as cut off, with the same sentence: " + running);
            node(nodeBin, setupMjs, "m.writeAutoState(" + quote(d) + ", m.runningAttempt({ phase: 'running', interrupts: 2, attempts: 5 }, { now: 1800000000003, step: 'start' }));");
            CorvinSetup.AutoState vs = CorvinSetup.readAutoState(d);
            check("running".equals(vs.phase()) && "start".equals(vs.step()) && vs.interrupts() == 3 && vs.attempts() == 6 && !CorvinSetup.attemptInterrupted(vs)
                    && CorvinSetup.interruptedSentence("start").equals(vs.lastError()), "PyCharm reads VS Code's running attempt; the third resume in a row is the last");
            CorvinSetup.writeAutoState(d, null);
            check(CorvinSetup.readAutoState(d).attempts() == 0, "removed on success");
            if (!System.getProperty("os.name", "").toLowerCase().contains("win")) {
                check(Files.getPosixFilePermissions(Path.of(d)).toString().equals("[OWNER_READ, OWNER_WRITE, OWNER_EXECUTE]"), "the folder is the person's own (rwx------)");
            }
            // the decision on real facts: a running console, the setting off, a live lock
            CorvinSetup.AutoFacts base = new CorvinSetup.AutoFacts(true, false, true, false, false, false, true, "", false, CorvinSetup.AutoState.NONE,
                    System.currentTimeMillis(), false);
            check("install".equals(CorvinSetup.autoSetupPlan(base).action()), "nothing installed: install");
        } finally {
            try (var walk = Files.walk(dir)) {
                walk.sorted(java.util.Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
            }
        }
        if (failures > 0) {
            System.out.println(failures + " failed");
            System.exit(1);
        }
    }
}
