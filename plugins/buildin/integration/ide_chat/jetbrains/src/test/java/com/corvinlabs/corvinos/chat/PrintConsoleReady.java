package com.corvinlabs.corvinos.chat;

import java.io.PrintStream;
import java.nio.charset.StandardCharsets;

/** Prints the same lines as tests/print-console-ready.mjs, from the Java port. jetbrains/test.sh diffs the two outputs. */
public final class PrintConsoleReady {
    private PrintConsoleReady() {
    }

    public static void main(String[] args) throws InterruptedException {
        if (args.length == 2 && "probe".equals(args[0])) {
            // a real probe over HTTP: java PrintConsoleReady probe http://127.0.0.1:8799
            ConsoleReady.Verdict v = ConsoleReady.probe(ConsoleReady.client(), args[1]);
            System.out.println(v.state() + "\t" + v.kind() + "\t" + v.status());
            return;
        }
        Integer N = null;
        Object[][] cases = {
                {"ready", 200, N, 200, "text/html; charset=utf-8"},
                {"ready upper-case type", 200, N, 200, "TEXT/HTML"},
                {"api-only 404", 200, N, 404, "application/json"},
                {"build failed 503", 200, N, 503, "text/html; charset=utf-8"},
                {"json page", 200, N, 200, "application/json"},
                {"no content type", 200, N, 200, ""},
                {"page 500", 200, N, 500, "text/html"},
                {"page timeout", 200, N, N, ""},
                {"not mounted", 404, 200, N, ""},
                {"gateway 404 too", 404, 404, N, ""},
                {"health 500, gateway 200", 500, 200, N, ""},
                {"nothing answers", N, N, N, ""},
                {"health 404, gateway down", 404, N, N, ""},
        };
        PrintStream out = new PrintStream(System.out, false, StandardCharsets.UTF_8);
        for (String platform : new String[]{"linux", "darwin", "win32"}) {
            for (boolean repair : new boolean[]{false, true}) {
                for (Object[] c : cases) {
                    ConsoleReady.Verdict v = ConsoleReady.classify((Integer) c[1], (Integer) c[2], (Integer) c[3], (String) c[4], platform, repair);
                    out.println(platform + "/" + (repair ? "repair" : "norepair") + "/" + c[0] + "\t" + v.state() + "\t" + v.kind() + "\t" + v.status()
                            + "\t" + v.reason() + "\t" + v.next() + "\t" + v.repair());
                }
            }
        }
        out.flush();
    }
}
