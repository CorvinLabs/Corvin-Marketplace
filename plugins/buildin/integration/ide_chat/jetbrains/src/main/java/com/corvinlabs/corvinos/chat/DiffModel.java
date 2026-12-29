package com.corvinlabs.corvinos.chat;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The change a tool made, as the console reports it (unified-diff hunks with real file line numbers), turned back into the text the file
 * had BEFORE the change. A port of shared/client/diffmodel.mjs with the same rules; jetbrains/test.sh compares its output with Node's
 * (tests/print-diff.mjs). No IDE API and no file access: pure functions.
 */
public final class DiffModel {
    private static final Pattern HUNK = Pattern.compile("^@@ -(\\d+)(?:,(\\d+))? \\+(\\d+)(?:,(\\d+))? @@");

    private DiffModel() {
    }

    public record Line(char t, String s) {
    }

    public static final class Hunk {
        public final long oldStart;
        public final long oldLines;
        public final long newStart;
        public final long newLines;
        public final List<Line> lines = new ArrayList<>();

        Hunk(long oldStart, long oldLines, long newStart, long newLines) {
            this.oldStart = oldStart;
            this.oldLines = oldLines;
            this.newStart = newStart;
            this.newLines = newLines;
        }
    }

    /** ok = the text before the change; otherwise the reason it could not be rebuilt. */
    public record Result(boolean ok, String before, String reason) {
    }

    private static long num(String s, long dflt) {
        if (s == null) {
            return dflt;
        }
        try {
            return Long.parseLong(s);
        } catch (NumberFormatException e) {
            return Long.MAX_VALUE / 4;
        }
    }

    /** Parses "@@ -a,b +c,d @@" hunks whose lines start with a space, "+" or "-". Returns [] for anything that is not such a diff. */
    public static List<Hunk> parseUnified(String text) {
        List<Hunk> hunks = new ArrayList<>();
        Hunk cur = null;
        for (String ln : (text == null ? "" : text).split("\n", -1)) {
            Matcher h = HUNK.matcher(ln);
            if (h.find()) {
                cur = new Hunk(num(h.group(1), 0), num(h.group(2), 1), num(h.group(3), 0), num(h.group(4), 1));
                hunks.add(cur);
                continue;
            }
            if (cur == null || ln.startsWith("\\")) {
                continue;                                              // "\ No newline at end of file"
            }
            if (ln.isEmpty()) {
                // a context line that was trimmed to nothing - but only while the hunk still lacks one: the empty piece after the
                // diff's last newline is no line
                int oldSide = 0;
                int newSide = 0;
                for (Line l : cur.lines) {
                    if (l.t() != '+') oldSide++;
                    if (l.t() != '-') newSide++;
                }
                if (oldSide < cur.oldLines && newSide < cur.newLines) {
                    cur.lines.add(new Line(' ', ""));
                }
                continue;
            }
            char t = ln.charAt(0);
            if (t == '+' || t == '-' || t == ' ') {
                cur.lines.add(new Line(t, ln.substring(1)));
            }
        }
        return hunks;
    }

    /**
     * Undoes the hunks on the file as it is NOW. Every line the change added or left in place must still be in the file at the position
     * the console reported; if the file moved on since, the answer is not ok and the host opens the file at the line instead.
     */
    public static Result reverseApply(String current, List<Hunk> hunks) {
        if (hunks == null || hunks.isEmpty()) {
            return new Result(false, null, "no hunks");
        }
        String text = current == null ? "" : current;
        String eol = text.contains("\r\n") ? "\r\n" : "\n";
        List<String> lines = new ArrayList<>(List.of(text.split("\r?\n", -1)));
        boolean endsWithEol = lines.size() > 1 && lines.get(lines.size() - 1).isEmpty();
        if (endsWithEol) {
            lines.remove(lines.size() - 1);
        }
        List<Hunk> ordered = new ArrayList<>(hunks);
        ordered.sort((a, b) -> Long.compare(b.newStart, a.newStart));
        long prevStart = Long.MAX_VALUE;
        for (Hunk h : ordered) {
            List<String> after = new ArrayList<>();
            List<String> before = new ArrayList<>();
            for (Line l : h.lines) {
                if (l.t() != '-') {
                    after.add(l.s());
                }
                if (l.t() != '+') {
                    before.add(l.s());
                }
            }
            long at = after.isEmpty() ? h.newStart : h.newStart - 1;       // a hunk with no new-side lines sits AFTER line newStart
            if (at < 0 || at + after.size() > lines.size()) {
                return new Result(false, null, "outside the file");
            }
            if (at + after.size() > prevStart) {
                return new Result(false, null, "overlapping hunks");
            }
            int a = (int) at;
            for (int k = 0; k < after.size(); k++) {
                if (!lines.get(a + k).equals(after.get(k))) {
                    return new Result(false, null, "line " + (a + k + 1) + " differs");
                }
            }
            List<String> window = lines.subList(a, a + after.size());
            window.clear();
            lines.addAll(a, before);
            prevStart = at;
        }
        String body = String.join(eol, lines);
        boolean any = !lines.isEmpty() && (endsWithEol || !body.isEmpty());
        return new Result(true, any ? body + (endsWithEol && !lines.isEmpty() ? eol : "") : "", null);
    }

    /** First changed new-file line of a diff (where to put the cursor), or 1. */
    public static long firstChangedLine(List<Hunk> hunks) {
        if (hunks != null) {
            for (Hunk h : hunks) {
                long n = h.newStart;
                for (Line l : h.lines) {
                    if (l.t() == '+' || l.t() == '-') {
                        return Math.max(1, n);
                    }
                    n++;
                }
            }
        }
        return 1;
    }
}
