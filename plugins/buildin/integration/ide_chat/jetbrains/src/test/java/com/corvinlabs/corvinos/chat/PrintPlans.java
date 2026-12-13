package com.corvinlabs.corvinos.chat;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;

/**
 * Prints the same install plans as tests/print-plans.mjs, in the same order and format, for a root folder the Node script created.
 * jetbrains/test.sh diffs the two outputs: equal text means both IDEs run the same scripts.
 */
public final class PrintPlans {
    private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();

    private PrintPlans() {
    }

    private static JsonObject plan(String dir, boolean claude, boolean win) {
        JsonObject o = new JsonObject();
        try {
            CorvinSetup.Plan p = CorvinSetup.installPlan(dir, claude, win);
            o.addProperty("shell", p.shell());
            JsonArray a = new JsonArray();
            p.args().forEach(a::add);
            o.add("args", a);
            o.addProperty("display", p.display());
            o.addProperty("resumes", p.resumes());
            o.addProperty("hasCheckout", p.hasCheckout());
        } catch (IllegalArgumentException e) {
            o = new JsonObject();
            o.addProperty("error", e.getMessage());
        }
        return o;
    }

    public static void main(String[] args) {
        String root = args.length > 0 ? args[0] : "/tmp/corvin-plan-parity";
        String[][] dirs = {
                {"fresh", "fresh"}, {"space", "with space"}, {"umlaut", "Übersicht äöü"}, {"apostrophe", "apos'trophe"},
                {"checkout", "checkout"}, {"partial", "partial"}, {"empty", "empty"}, {"occupied", "occupied"},
                {"typographic", "‘quoted’"}};
        PrintStream out = new PrintStream(System.out, false, StandardCharsets.UTF_8);
        for (String platform : new String[]{"linux", "win32"}) {
            boolean win = platform.equals("win32");
            for (boolean claude : new boolean[]{false, true}) {
                String tag = platform + "/" + (claude ? "claude" : "noclaude") + "/";
                for (String[] d : dirs) {
                    out.println(tag + d[0] + "\t" + GSON.toJson(plan(Path.of(root, d[1]).toString(), claude, win)));
                }
                out.println(tag + "relative\t" + GSON.toJson(plan("relative/dir", claude, win)));
            }
        }
        for (String platform : new String[]{"linux", "win32"}) {
            ClaudeCheck.Install c = ClaudeCheck.installCommand(platform.equals("win32"));
            JsonObject o = new JsonObject();
            o.addProperty("shell", c.shell());
            JsonArray a = new JsonArray();
            c.args().forEach(a::add);
            o.add("args", a);
            o.addProperty("display", c.display());
            out.println("claude-installer/" + platform + "\t" + GSON.toJson(o));
        }
        out.flush();
    }
}
