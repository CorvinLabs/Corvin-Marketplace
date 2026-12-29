package com.corvinlabs.corvinos.chat;

import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.List;
import java.util.Map;

/**
 * 0.5.5 (a field report on Windows): the Java side of the repair flow against a REAL fake console (the JDK's HttpServer). A console whose
 * web interface files were deleted while it ran answers its API and 404s /console/: the verdict offers Repair CorvinOS (when the install
 * folder holds the checkout), names no .sh script or journalctl on Windows, and turns ready once the page serves. The end of a run reads the
 * run's real log file: the boot tripwire's words make it "chainRefused" with the uninstaller named, never Start. The same cases run in Node
 * (tests/repair-update.test.mjs); tests/print-plans.mjs and PrintPlans compare the texts byte for byte.
 */
public final class RepairFlowE2E {
    private static int failures;

    private static void check(boolean ok, String what) {
        System.out.println((ok ? "PASS " : "FAIL ") + what);
        if (!ok) {
            failures++;
        }
    }

    private static volatile boolean pageServed;

    private static HttpServer fake() throws IOException {
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        s.createContext("/", ex -> {
            String path = ex.getRequestURI().getPath();
            int status;
            String type = "application/json";
            String body;
            if (path.equals("/v1/console/healthz") || path.equals("/healthz")) {
                status = 200;
                body = "{}";
            } else if (path.equals("/console/") && pageServed) {
                status = 200;
                type = "text/html; charset=utf-8";
                body = "<!doctype html><title>Corvin</title>";
            } else {
                status = 404;
                body = "{\"detail\":\"Not Found\"}";
            }
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", type);
            ex.sendResponseHeaders(status, b.length);
            try (OutputStream o = ex.getResponseBody()) {
                o.write(b);
            }
            ex.close();
        });
        s.start();
        return s;
    }

    public static void main(String[] args) throws Exception {
        HttpServer s = fake();
        HttpClient http = ConsoleReady.client();
        try {
            String base = "http://127.0.0.1:" + s.getAddress().getPort();
            ConsoleReady.Verdict v = ConsoleReady.probe(http, base, "win32", true);
            check(v.unavailable() && "page_missing".equals(v.kind()), "API answers, /console/ 404: ui_unavailable page_missing (" + v.kind() + ")");
            check(v.repair(), "with a checkout in the install folder Repair CorvinOS is offered");
            check(v.next().startsWith("Press Repair CorvinOS"), "the next step names the button");
            check(!v.next().matches("(?s).*(\\.sh\\b|journalctl|systemctl).*"), "Windows: no .sh script, journalctl or systemctl: " + v.next());
            check(v.reason().contains("an uninstall or a cleanup removed them while the console ran"), "the 404 reason names the uninstall case");
            check("true".equals(v.toJson().get("repair").getAsString()), "the view receives the repair flag");
            ConsoleReady.Verdict none = ConsoleReady.probe(http, base, "win32", false);
            check(!none.repair() && none.next().contains("install.ps1 -Repair"), "without a checkout no Repair button, the Windows command is named");
            ConsoleReady.Verdict linux = ConsoleReady.probe(http, base, "linux", false);
            check(linux.next().contains("sh install.sh --repair"), "Linux names its own command");
            pageServed = true;
            ConsoleReady.Verdict ready = ConsoleReady.probe(http, base, "win32", true);
            check(ready.ready() && !ready.repair(), "the page serves: ready, nothing to repair");
        } finally {
            http.shutdownNow();
            s.stop(0);
        }

        Path d = Files.createTempDirectory("corvin-runlog-");
        try {
            long now = System.currentTimeMillis();
            Path old = d.resolve("corvinos-setup-old.log");
            Files.writeString(old, "chain_replaced from yesterday");
            Files.setLastModifiedTime(old, FileTime.fromMillis(now - 86_400_000L));
            List<CorvinSetup.LogSource> src = CorvinSetup.installLogSources(true, Map.of("TEMP", d.toString())::get, "");
            check(CorvinSetup.readRunLog(src, now).isEmpty(), "a log of an earlier run is not this run's");
            Files.write(d.resolve("corvinos-setup-now.log"), "Reason: The boot tripwire refused to start".getBytes(StandardCharsets.UTF_16LE));
            String log = CorvinSetup.readRunLog(src, now);
            CorvinSetup.Ended e = CorvinSetup.installEnded(3, true, "Run window", log, "C:\\Users\\a\\CorvinOS", false);
            check("chainRefused".equals(e.kind()), "exit 3 with the tripwire's words (a UTF-16 transcript): chainRefused (" + e.kind() + ")");
            check(e.hint().contains("powershell -ExecutionPolicy Bypass -File \"C:\\Users\\a\\CorvinOS\\uninstall.ps1\"") && !e.hint().contains("Start CorvinOS"),
                    "the uninstaller is named, Start is not offered");
            check(e.waitMinutes() == 0, "no polling for a console that cannot start");
            CorvinSetup.Ended down = CorvinSetup.installEnded(3, true, "Run window", "Address already in use", "C:\\x", false);
            check("consoleDown".equals(down.kind()), "without those words exit 3 stays console down");
            check(Files.exists(d.resolve("corvinos-setup-now.log")), "the log is only read");
        } finally {
            try (var ls = Files.list(d)) {
                for (Path p : ls.toList()) {
                    Files.deleteIfExists(p);
                }
            }
            Files.deleteIfExists(d);
        }

        CorvinSetup.Probe co = new CorvinSetup.Probe() {
            @Override
            public boolean exists(String path) {
                return path.startsWith("C:\\co");
            }

            @Override
            public boolean isEmptyDir(String path) {
                return false;
            }
        };
        CorvinSetup.Plan p = CorvinSetup.installPlan("C:\\co", false, true, 8799, co, true);
        check(p.repair() && p.display().endsWith("-Port 8799 -NoClaudeCode -Repair"), "the repair plan runs install.ps1 -Repair on its port");
        check(p.args().get(p.args().size() - 1).contains("merge --ff-only --quiet FETCH_HEAD"), "the checkout is fast-forwarded first (only when safe)");
        try {
            CorvinSetup.installPlan("C:\\empty", false, true, 8799, new CorvinSetup.Probe() {
                @Override
                public boolean exists(String path) {
                    return false;
                }

                @Override
                public boolean isEmptyDir(String path) {
                    return true;
                }
            }, true);
            check(false, "Repair without a checkout is refused");
        } catch (IllegalArgumentException ex) {
            check(ex.getMessage().contains("holds no CorvinOS checkout"), "Repair without a checkout is refused: " + ex.getMessage());
        }
        if (failures > 0) {
            System.out.println(failures + " repair-flow check(s) FAILED");
            System.exit(1);
        }
        System.out.println("repair flow: all checks passed");
    }
}
