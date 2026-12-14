package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonObject;
import com.sun.net.httpserver.HttpServer;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Offline tests for the second review round of the JetBrains host (2026-12-14): J2 the speech queue survives an Error, J3 a stopped save
 * ends while the console sends nothing, J5 the moved docs/ is reported so only it is refreshed. J1 (the console tool window follows an
 * address change) and J4 (the full screen button follows the IDE) need a running IDE: their wiring is pinned on the source. Plain main(),
 * no IDE and no console needed. Args: the source folder of the plugin's Java files.
 */
public final class ReviewRound2E2E {
    private static int failures;
    private static int passes;

    private static void check(boolean ok, String what) {
        System.out.println((ok ? "PASS " : "FAIL ") + what);
        if (ok) {
            passes++;
        } else {
            failures++;
        }
    }

    public static void main(String[] args) throws Exception {
        Path src = Path.of(args.length > 0 ? args[0] : "src/main/java/com/corvinlabs/corvinos/chat");
        speakQueueSurvivesError();
        stoppedSaveEndsWhileStalled();
        docsMoveReportsTheMove();
        sourcePins(src);
        System.out.println(failures == 0 ? "REVIEW ROUND 2: ALL " + passes + " PASSED" : "REVIEW ROUND 2: " + failures + " FAILED");
        System.exit(failures == 0 ? 0 : 1);
    }

    private static void waitUntil(java.util.function.BooleanSupplier c, long ms) throws InterruptedException {
        long until = System.currentTimeMillis() + ms;
        while (!c.getAsBoolean() && System.currentTimeMillis() < until) {
            Thread.sleep(20);
        }
    }

    private static List<String> types(List<JsonObject> out) {
        List<String> t = new ArrayList<>();
        for (JsonObject o : out) {
            t.add(o.get("type").getAsString() + (o.has("id") ? ":" + o.get("id").getAsLong() : ""));
        }
        return t;
    }

    /** J2: an Error (not an Exception) out of the speech engine must not leave the queue "speaking" for ever. */
    private static void speakQueueSurvivesError() throws Exception {
        ExecutorService pool = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r);
            t.setDaemon(true);
            t.setUncaughtExceptionHandler((th, e) -> { /* the Error is expected here */ });
            return t;
        });
        try {
            List<JsonObject> out = new CopyOnWriteArrayList<>();
            SpeakQueue q = new SpeakQueue(pool, out::add, () -> true);
            q.request("one", 1L, t -> {
                throw new LinkageError("boom");
            });
            waitUntil(() -> !out.isEmpty(), 2000);
            q.request("two", 2L, t -> new CorvinClient.Audio("audio/mpeg", new byte[]{1}));
            waitUntil(() -> types(out).contains("audio:2"), 2000);
            check(types(out).contains("speakDone:1"), "J2: the summary whose speech threw an Error is released with speakDone: " + types(out));
            check(types(out).contains("audio:2"), "J2: the next summary is spoken (the queue is not stuck in 'speaking'): " + types(out));
        } finally {
            pool.shutdownNow();
        }
    }

    /** J3: "Stop" ends a save at once, also while the console sends nothing (cancel was only asked between reads). */
    private static void stoppedSaveEndsWhileStalled() throws Exception {
        HttpServer srv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        srv.setExecutor(Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r);
            t.setDaemon(true);
            return t;
        }));
        srv.createContext("/v1/console/auth/local-login", ex -> {
            ex.getResponseHeaders().add("Set-Cookie", "corvin_console_sid=fake; Path=/; HttpOnly");
            ex.getResponseHeaders().add("Location", "/console/");
            ex.sendResponseHeaders(302, -1);
            ex.close();
        });
        srv.createContext("/v1/console/auth/whoami", ex -> {
            byte[] b = "{\"csrf_token\":\"t\",\"tenant_id\":\"_default\"}".getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(200, b.length);
            ex.getResponseBody().write(b);
            ex.close();
        });
        srv.createContext("/v1/console/chat/sessions/", ex -> {
            ex.getResponseHeaders().add("Content-Type", "application/octet-stream");
            ex.sendResponseHeaders(200, 0);
            try (OutputStream o = ex.getResponseBody()) {
                o.write(new byte[16 * 1024]);
                o.flush();
                Thread.sleep(8000);          // the console stalls
                o.write(new byte[16]);
            } catch (java.io.IOException | InterruptedException ignored) {
                // the client went away
            }
            ex.close();
        });
        srv.start();
        Path dir = Files.createTempDirectory("corvin-save2");
        try {
            CorvinClient c = new CorvinClient("http://127.0.0.1:" + srv.getAddress().getPort());
            Path target = dir.resolve("out.bin");
            long t0 = System.currentTimeMillis();
            long stopAt = t0 + 400;
            String code = null;
            try {
                c.saveWorkdirFile("abcdef0123456789", "attachments/slow.bin", target, 1024 * 1024, () -> System.currentTimeMillis() > stopAt);
            } catch (CorvinClient.CorvinException e) {
                code = e.code;
            }
            long took = System.currentTimeMillis() - t0;
            check("cancelled".equals(code) && took < 2500, "J3: a save stopped while the console sends nothing ends within 2.5 s (took " + took + " ms, " + code + ")");
            try (var ls = Files.list(dir)) {
                List<String> left = ls.map(p -> p.getFileName().toString()).toList();
                check(left.isEmpty(), "J3: nothing is left behind: " + left);
            }
        } finally {
            srv.stop(0);
            try (var walk = Files.walk(dir)) {
                walk.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
            }
        }
    }

    /** J5: the host is told what moved (and only then), so it refreshes those folders instead of the whole project after a "Cancel". */
    private static void docsMoveReportsTheMove() throws Exception {
        Path d = Files.createTempDirectory("corvin-docs2");
        try {
            Files.createDirectories(d.resolve("docs"));
            Files.writeString(d.resolve("docs").resolve("a.md"), "a");
            List<String> moved = new ArrayList<>();
            DocsMove.Notes notes = new DocsMove.Notes() {
                @Override
                public void info(String message) {
                }

                @Override
                public void error(String message) {
                }

                @Override
                public void moved(Path from, Path to) {
                    moved.add(d.relativize(from) + "->" + d.relativize(to));
                }
            };
            DocsMove.run(d, (t, x) -> false, notes);
            check(moved.isEmpty(), "J5: a cancelled move reports nothing moved");
            DocsMove.run(d, (t, x) -> true, notes);
            check(moved.equals(List.of("docs->documentation")), "J5: a done move reports docs -> documentation: " + moved);
        } finally {
            try (var walk = Files.walk(d)) {
                walk.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
            }
        }
    }

    private static String between(String s, String from, String to) {
        int a = s.indexOf(from);
        if (a < 0) {
            return "";
        }
        int b = s.indexOf(to, a + from.length());
        return b < 0 ? s.substring(a) : s.substring(a, b);
    }

    private static void sourcePins(Path src) throws Exception {
        String panel = Files.readString(src.resolve("ChatPanel.java"), StandardCharsets.UTF_8);
        String move = between(panel, "private void moveDocs()", "private void chooseProject(");
        check(move.contains("public void moved(") && !move.contains("refreshAndFindFileByNioFile(java.nio.file.Path.of(folder))")
                        && !move.contains("VfsUtil.markDirtyAndRefresh(true, true, true, dir)"),
                "J5: ChatPanel refreshes only what DocsMove reports as moved, never the whole project folder recursively");
        check(panel.contains("ToolWindowManagerListener.TOPIC") && between(panel, "ToolWindowManagerListener.TOPIC", "});").contains("postFullscreen"),
                "J4: ChatPanel listens to the IDE's tool window state and posts the full screen state when the IDE changes it");
        String console = Files.readString(src.resolve("ConsoleToolWindowFactory.java"), StandardCharsets.UTF_8);
        String reload = between(console, "void reload() {", "void themeChanged()");
        check(reload.indexOf("refresh();") >= 0 && reload.indexOf("refresh();") < reload.indexOf("if (") && reload.indexOf("refresh();") < reload.indexOf("browser.loadURL("),
                "J1: Reload/Retry/the 5-s probe first take the address from the settings (refresh()), then reload");
        String probe = between(console, "private void consoleDown()", "private void stopProbe()");
        check(probe.contains("currentBase()") && probe.contains("scheduleWithFixedDelay") && between(probe, "scheduleWithFixedDelay", "TimeUnit.SECONDS").contains("currentBase()"),
                "J1: the 5-s probe checks the address the settings hold now, not the one it started with");
        String conf = Files.readString(src.resolve("CorvinSettingsConfigurable.java"), StandardCharsets.UTF_8);
        check(between(conf, "public void apply()", "public void reset()").contains("ConsoleToolWindowFactory.settingsChanged()"),
                "J1: applying the settings tells the open console tool windows at once");
    }
}
