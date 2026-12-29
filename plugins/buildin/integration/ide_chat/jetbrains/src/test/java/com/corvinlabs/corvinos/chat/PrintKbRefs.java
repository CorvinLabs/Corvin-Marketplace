package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Reads the lines tests/print-kb-refs.mjs printed (one input per line), scans each text with {@link KbRefs} and prints the same line from
 * Java: {"context":..,"refs":[..],"text":..}, sorted keys, serialised exactly like JavaScript's JSON.stringify. jetbrains/test.sh diffs
 * the two outputs, so the Java grammar is known to find the same references as kb-refs.js byte for byte.
 */
public final class PrintKbRefs {
    private PrintKbRefs() {
    }

    public static void main(String[] args) throws Exception {
        PrintStream out = new PrintStream(System.out, false, StandardCharsets.UTF_8);
        for (String line : Files.readAllLines(Path.of(args[0]), StandardCharsets.UTF_8)) {
            if (line.isEmpty()) {
                continue;
            }
            JsonObject in = JsonParser.parseString(line).getAsJsonObject();
            JsonElement ctx = in.get("context");
            String context = ctx == null || ctx.isJsonNull() ? null : ctx.getAsString();
            String text = in.get("text").getAsString();
            List<KbRefs.Ref> refs = KbRefs.scan(text, context);
            StringBuilder sb = new StringBuilder("{\"context\":");
            sb.append(context == null ? "null" : quote(context)).append(",\"refs\":[");
            for (int i = 0; i < refs.size(); i++) {
                if (i > 0) {
                    sb.append(',');
                }
                Map<String, Object> f = new TreeMap<>(refs.get(i).fields());
                sb.append('{');
                boolean first = true;
                for (Map.Entry<String, Object> e : f.entrySet()) {
                    if (!first) {
                        sb.append(',');
                    }
                    first = false;
                    sb.append(quote(e.getKey())).append(':');
                    sb.append(e.getValue() instanceof Integer n ? String.valueOf(n) : quote(String.valueOf(e.getValue())));
                }
                sb.append('}');
            }
            sb.append("],\"text\":").append(quote(text)).append('}');
            out.println(sb);
        }
        out.flush();
    }

    /** JSON.stringify of a string: \" \\ \b \f \n \r \t, other controls as \\u00XX, lone surrogates as \\uXXXX, everything else raw. */
    static String quote(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> b.append("\\\"");
                case '\\' -> b.append("\\\\");
                case '\b' -> b.append("\\b");
                case '\f' -> b.append("\\f");
                case '\n' -> b.append("\\n");
                case '\r' -> b.append("\\r");
                case '\t' -> b.append("\\t");
                default -> {
                    boolean lone = Character.isHighSurrogate(c) ? !(i + 1 < s.length() && Character.isLowSurrogate(s.charAt(i + 1)))
                            : Character.isLowSurrogate(c) && !(i > 0 && Character.isHighSurrogate(s.charAt(i - 1)));
                    if (c < 0x20 || lone) {
                        b.append(String.format("\\u%04x", (int) c));
                    } else {
                        b.append(c);
                    }
                }
            }
        }
        return b.append('"').toString();
    }
}
