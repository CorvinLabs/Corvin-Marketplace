package com.corvinlabs.corvinos.chat;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonObject;

import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.List;

/** Prints the same lines as tests/print-diff.mjs, from the Java port. jetbrains/test.sh diffs the two outputs. */
public final class PrintDiff {
    private static final Gson GSON = new GsonBuilder().serializeNulls().disableHtmlEscaping().create();

    private PrintDiff() {
    }

    public static void main(String[] args) {
        String[][] cases = {
                {"replace one line", "a\nb2\nc\nd\ne\n", "@@ -1,3 +1,3 @@\n a\n-b\n+b2\n c"},
                {"new file", "new file\nline2\n", "@@ -0,0 +1,2 @@\n+new file\n+line2"},
                {"deletion only", "x\ny\n", "@@ -1,3 +1,2 @@\n x\n-gone\n y"},
                {"file moved on", "changed since\n", "@@ -1,3 +1,3 @@\n a\n-b\n+b2\n c"},
                {"crlf kept", "a\r\nb2\r\nc\r\n", "@@ -1,3 +1,3 @@\n a\n-b\n+b2\n c"},
                {"two hunks", "a\nB\nc\nd\ne\nf\nG\nh\n", "@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n@@ -5,4 +5,4 @@\n e\n f\n-g\n+G\n h"},
                {"hunks out of order", "a\nB\nc\nd\ne\nf\nG\nh\n", "@@ -5,4 +5,4 @@\n e\n f\n-g\n+G\n h\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c"},
                {"overlapping hunks", "a\nB\nc\n", "@@ -1,2 +1,2 @@\n a\n-b\n+B\n@@ -2,2 +2,2 @@\n B\n-c\n+c"},
                {"no trailing eol", "a\nb2", "@@ -1,2 +1,2 @@\n a\n-b\n+b2\n\\ No newline at end of file"},
                {"all lines added to empty before", "only\n", "@@ -0,0 +1 @@\n+only"},
                {"all lines removed", "", "@@ -1,2 +0,0 @@\n-one\n-two"},
                {"deletion at end", "a\n", "@@ -1,2 +1 @@\n a\n-b"},
                {"context trimmed to nothing", "a\n\nc2\n", "@@ -1,3 +1,3 @@\n a\n\n-c\n+c2"},
                {"not a diff", "a\n", "hello\nworld"},
                {"empty diff", "a\n", ""},
                {"unicode", "grüße\nneu 报告\n", "@@ -1,2 +1,2 @@\n grüße\n-alt\n+neu 报告"},
        };
        PrintStream out = new PrintStream(System.out, false, StandardCharsets.UTF_8);
        for (String[] c : cases) {
            List<DiffModel.Hunk> hunks = DiffModel.parseUnified(c[2]);
            DiffModel.Result r = DiffModel.reverseApply(c[1], hunks);
            JsonObject o = new JsonObject();
            o.addProperty("hunks", hunks.size());
            o.addProperty("first", DiffModel.firstChangedLine(hunks));
            o.addProperty("ok", r.ok());
            o.addProperty("before", r.before());
            o.addProperty("reason", r.reason());
            out.println(c[0] + "\t" + GSON.toJson(o));
        }
        out.flush();
    }
}
