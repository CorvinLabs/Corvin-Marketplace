package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The anchor-index contract as the JetBrains host reads it ({@link KbAnchorContract}), against the files the VS Code side is tested
 * with: args = plugin root. (1) every case of tests/kb-nav-notice-cases.json gives the same sentence as anchors.js anchorsNotice;
 * (2) SKIP_REASONS is the schema's required list of kb.skipped_reasons (tests/fixtures/kb_nav/anchors.schema.json); (3) the evidence
 * kinds are exactly the ones the webview sends (shared/webview/tv-board.js) and the VS Code host accepts (vscode/src/anchors.js), and the
 * chip labels "code"/"test" are not kinds; (4) skipped_reasons that do not add up, or are absent, give null. Exit 1 on any difference.
 */
public final class KbAnchorContractE2E {
    private KbAnchorContractE2E() {
    }

    private static int bad;

    private static void check(boolean ok, String what) {
        if (!ok) {
            bad++;
            System.out.println("FAIL " + what);
        }
    }

    private static JsonObject json(Path p) throws Exception {
        return JsonParser.parseString(Files.readString(p, StandardCharsets.UTF_8)).getAsJsonObject();
    }

    private static List<String> quoted(String s) {
        List<String> out = new ArrayList<>();
        Matcher m = Pattern.compile("\"([a-z_0-9]+)\"").matcher(s);
        while (m.find()) {
            out.add(m.group(1));
        }
        return out;
    }

    public static void main(String[] args) throws Exception {
        Path root = Path.of(args[0]);
        // (1) the notice
        int n = 0;
        for (JsonElement ce : json(root.resolve("tests/kb-nav-notice-cases.json")).getAsJsonArray("cases")) {
            JsonObject c = ce.getAsJsonObject();
            boolean truncated = c.has("truncated") && c.get("truncated").getAsBoolean();
            String want = c.get("expected").isJsonNull() ? null : c.get("expected").getAsString();
            String got = KbAnchorContract.notice(c.getAsJsonObject("kb"), truncated);
            check(java.util.Objects.equals(want, got), "notice case " + c + " -> " + got);
            n++;
        }
        check(n >= 10, "at least 10 notice cases (" + n + ")");
        int r = 0;
        for (JsonElement ce : json(root.resolve("tests/kb-nav-notice-cases.json")).getAsJsonArray("retry_after")) {
            JsonArray c = ce.getAsJsonArray();
            String h = c.get(0).isJsonNull() ? null : c.get(0).getAsString();
            int got = KbAnchorContract.retryAfterSeconds(h);
            check(got == c.get(1).getAsInt(), "retry-after " + h + " -> " + got + ", want " + c.get(1));
            r++;
        }
        check(r >= 10, "at least 10 retry-after cases (" + r + ")");
        // (2) the reasons are the schema's
        JsonArray req = json(root.resolve("tests/fixtures/kb_nav/anchors.schema.json")).getAsJsonObject("properties").getAsJsonObject("kb")
                .getAsJsonObject("properties").getAsJsonObject("skipped_reasons").getAsJsonArray("required");
        List<String> schema = new ArrayList<>();
        req.forEach(e -> schema.add(e.getAsString()));
        check(schema.equals(KbAnchorContract.SKIP_REASONS), "SKIP_REASONS " + KbAnchorContract.SKIP_REASONS + " vs the schema's " + schema);
        // (3) the evidence kinds: the webview's chip list and the VS Code host's list
        String board = Files.readString(root.resolve("shared/webview/tv-board.js"), StandardCharsets.UTF_8);
        Matcher bm = Pattern.compile("for \\(const \\[kind, label, what\\] of \\[(.*?)\\]\\) \\{").matcher(board);
        List<String> sent = new ArrayList<>();
        if (bm.find()) {
            for (Matcher t = Pattern.compile("\\[\"([a-z0-9_]+)\",").matcher(bm.group(1)); t.find(); ) {
                sent.add(t.group(1));
            }
        }
        check(sent.equals(KbAnchorContract.EVIDENCE_KINDS), "the webview sends kinds " + sent + ", the host accepts " + KbAnchorContract.EVIDENCE_KINDS);
        String anchorsJs = Files.readString(root.resolve("vscode/src/anchors.js"), StandardCharsets.UTF_8);
        Matcher vm = Pattern.compile("const EVIDENCE_KINDS = \\[(.*?)\\];").matcher(anchorsJs);
        List<String> vs = vm.find() ? quoted(vm.group(1)) : List.of();
        check(vs.equals(KbAnchorContract.EVIDENCE_KINDS), "VS Code accepts kinds " + vs + ", JetBrains " + KbAnchorContract.EVIDENCE_KINDS);
        for (String k : KbAnchorContract.EVIDENCE_KINDS) {
            check(KbAnchorContract.isEvidenceKind(k), k + " is a kind");
        }
        for (String k : new String[]{"code", "test", "path", "", "CALL_SITE", null}) {
            check(!KbAnchorContract.isEvidenceKind(k), k + " is not a kind");
        }
        // (4) skipped_reasons
        JsonObject kb = JsonParser.parseString("{\"skipped\":3,\"skipped_reasons\":{\"no_path\":0,\"not_found\":2,\"outside_kb\":0,"
                + "\"not_markdown\":0,\"too_large\":0,\"unreadable\":0,\"frontmatter\":1,\"later\":5}}").getAsJsonObject();
        check(KbAnchorContract.skippedReasons(kb, 3) != null && KbAnchorContract.skippedReasons(kb, 3).get("not_found") == 2
                && !KbAnchorContract.skippedReasons(kb, 3).containsKey("later"), "complete reasons are read, an unknown one is not copied");
        check(KbAnchorContract.skippedReasons(kb, 4) == null, "reasons that do not sum to skipped give null");
        kb.getAsJsonObject("skipped_reasons").remove("frontmatter");
        check(KbAnchorContract.skippedReasons(kb, 2) == null, "a missing reason gives null");
        kb.remove("skipped_reasons");
        check(KbAnchorContract.skippedReasons(kb, 0) == null, "a console that predates skipped_reasons gives null");
        if (bad > 0) {
            System.out.println("FAIL KbAnchorContractE2E: " + bad + " checks failed");
            System.exit(1);
        }
        System.out.println("PASS anchor contract: " + n + " notice cases as in anchors.js, the 503 retry delay, the schema's " + KbAnchorContract.SKIP_REASONS.size() + " skip reasons, evidence kinds "
                + KbAnchorContract.EVIDENCE_KINDS + " = the webview's = VS Code's");
    }
}
