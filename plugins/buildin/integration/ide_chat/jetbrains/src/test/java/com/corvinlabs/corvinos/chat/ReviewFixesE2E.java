package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpServer;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Offline tests for the review findings of the JetBrains host (2026-12-14): navigation of the embedded console, Claude Code's
 * environment, secrets in folder attachments, dropped data, the drag decision, the /btw notice, the save name, the speak queue and the
 * streamed save. Plain main(), no IDE and no console needed (the save runs against a local fake console on a random port).
 */
public final class ReviewFixesE2E {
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

    private static void deleteTree(Path root) {
        try (var walk = Files.walk(root)) {
            walk.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
        } catch (java.io.IOException ignored) {
            // temp folder
        }
    }

    public static void main(String[] args) throws Exception {
        offlineConsoleNavigation();
        externalOpenNeedsOwnClick();
        claudeEnvironment();
        secretsAndDrops();
        secretRuleSharedList();
        dragAndBtw();
        saveName();
        speakQueue();
        streamedSave();
        System.out.println(failures == 0 ? "REVIEW FIXES: ALL " + passes + " PASSED" : "REVIEW FIXES: " + failures + " FAILED");
        System.exit(failures == 0 ? 0 : 1);
    }


    /**
     * B6 (review 2026-12-14): an outside page opened from the console must follow the person's own mouse click in the console, once. CEF's
     * userGesture (a transient activation reusable for up to 5 s) alone is not enough, and a key press is not a click.
     */
    private static void externalOpenNeedsOwnClick() {
        String base = "http://127.0.0.1:8765";
        String out = "https://example.invalid/";
        ConsoleTarget.Nav ext = ConsoleTarget.Nav.EXTERNAL;
        ConsoleTarget.Nav cancel = ConsoleTarget.Nav.CANCEL;
        ConsoleTarget.Gesture g = new ConsoleTarget.Gesture();
        check(ConsoleTarget.navigation(true, true, out, base, g, 1000) == cancel, "CEF's userGesture without a click of the person: no outside page");
        g.input(java.awt.event.KeyEvent.KEY_PRESSED, 1000);
        check(ConsoleTarget.navigation(true, true, out, base, g, 1200) == cancel
                && ConsoleTarget.popup(true, out, base, g, 1200) == cancel, "a key press is not a click: neither a link nor a new window goes out");
        g.input(java.awt.event.MouseEvent.MOUSE_PRESSED, 2000);
        check(ConsoleTarget.navigation(true, false, out, base, g, 2100) == cancel, "a click, but CEF saw no gesture: no outside page");
        check(ConsoleTarget.navigation(true, true, out, base, g, 2200) == ext, "a click and CEF's gesture: the outside page opens");
        check(ConsoleTarget.navigation(true, true, out, base, g, 2300) == cancel
                && ConsoleTarget.popup(true, out, base, g, 2300) == cancel, "one click opens one outside page: the next one needs a new click");
        g.input(java.awt.event.MouseEvent.MOUSE_PRESSED, 3000);
        check(ConsoleTarget.popup(true, out, base, g, 3100) == ext && ConsoleTarget.popup(true, out, base, g, 3200) == cancel,
                "a new window: one per click");
        g.input(java.awt.event.MouseEvent.MOUSE_PRESSED, 4000);
        check(ConsoleTarget.popup(true, "http://127.0.0.1:8765/console/#/x", base, g, 4100) == ConsoleTarget.Nav.LOAD
                && ConsoleTarget.navigation(true, true, out, base, g, 4200) == ext, "a console page loading in place does not use up the click");
        check(ConsoleTarget.navigation(true, true, out, base, g, 7000 + ConsoleTarget.GESTURE_MS) == cancel, "an old click does not count");
    }

    /** Review finding 1: a sub frame (HTML artifact, plugin panel) must never reach the system browser, and nothing opens without a click. */
    private static void offlineConsoleNavigation() {
        String base = "http://127.0.0.1:8765";
        ConsoleTarget.Nav load = ConsoleTarget.Nav.LOAD;
        ConsoleTarget.Nav cancel = ConsoleTarget.Nav.CANCEL;
        ConsoleTarget.Nav ext = ConsoleTarget.Nav.EXTERNAL;
        // sub frames: never external, with or without a gesture
        for (boolean g : new boolean[]{false, true}) {
            check(ConsoleTarget.navigation(false, g, "https://example.invalid/", base) == cancel
                    && ConsoleTarget.navigation(false, g, "http://example.invalid/x?token=1", base) == cancel
                    && ConsoleTarget.navigation(false, g, "mailto:a@example.invalid", base) == cancel,
                    "a sub frame that navigates to another host is stopped, never opened in the browser (gesture=" + g + ")");
        }
        check(ConsoleTarget.navigation(false, false, "http://127.0.0.1:8765/v1/console/plugins/x/panel", base) == load
                && ConsoleTarget.navigation(false, false, "http://localhost:3000/", base) == load
                && ConsoleTarget.navigation(false, false, "about:srcdoc", base) == load
                && ConsoleTarget.navigation(false, false, "blob:http://127.0.0.1:8765/abc", base) == load
                && ConsoleTarget.navigation(false, false, "data:text/html,hi", base) == load,
                "a sub frame may load pages of this machine and inline content");
        check(ConsoleTarget.navigation(false, true, "file:///etc/passwd", base) == cancel
                && ConsoleTarget.navigation(false, true, "javascript:alert(1)", base) == cancel
                && ConsoleTarget.navigation(false, true, "vscode://x", base) == cancel, "a sub frame may not load file:, javascript: or other schemes");
        // main frame
        check(ConsoleTarget.navigation(true, false, "http://127.0.0.1:8765/console/#/chat", base) == load
                && ConsoleTarget.navigation(true, false, "HTTP://127.0.0.1:8765/v1/console/auth/local-login", base) == load
                && ConsoleTarget.navigation(true, false, "about:blank", base) == load, "the main frame loads the configured console (any path, a redirect)");
        check(ConsoleTarget.navigation(true, false, "https://example.invalid/", base) == cancel
                && ConsoleTarget.navigation(true, true, "https://example.invalid/", base) == ext
                && ConsoleTarget.navigation(true, true, "mailto:a@example.invalid", base) == ext,
                "the main frame opens another host in the browser only after a click");
        check(ConsoleTarget.navigation(true, true, "file:///etc/passwd", base) == cancel
                && ConsoleTarget.navigation(true, true, "file:///jbcefbrowser/x.html", base) == cancel
                && ConsoleTarget.navigation(true, false, "http://127.0.0.1:9999/", base) == cancel
                && ConsoleTarget.navigation(true, false, "http://localhost:8765/console/", base) == cancel
                && ConsoleTarget.navigation(true, false, "https://127.0.0.1:8765/console/", base) == cancel
                && ConsoleTarget.navigation(true, true, "https://u:p@example.invalid/", base) == cancel
                && ConsoleTarget.navigation(true, true, "", base) == cancel && ConsoleTarget.navigation(true, true, null, base) == cancel,
                "the main frame never loads file:, another port, another loopback name or https; credentials in a link are refused");
        check(ConsoleTarget.navigation(true, false, "http://127.0.0.1/console/", "http://127.0.0.1") == load
                && ConsoleTarget.navigation(true, false, "http://127.0.0.1:80/console/", "http://127.0.0.1") == load,
                "the default port counts as the configured port");
        // new windows
        check(ConsoleTarget.popup(false, true, "https://example.invalid/", base) == cancel
                && ConsoleTarget.popup(false, true, "http://127.0.0.1:8765/console/", base) == cancel, "a sub frame never opens a window");
        check(ConsoleTarget.popup(true, false, "https://example.invalid/", base) == cancel
                && ConsoleTarget.popup(true, false, "http://127.0.0.1:8765/console/", base) == cancel, "no window without a click");
        check(ConsoleTarget.popup(true, true, "https://example.invalid/", base) == ext
                && ConsoleTarget.popup(true, true, "http://127.0.0.1:8765/console/#/x", base) == load
                && ConsoleTarget.popup(true, true, "file:///etc/passwd", base) == cancel
                && ConsoleTarget.popup(true, true, "http://127.0.0.1:9999/", base) == ext, "after a click: another host goes to the browser, a console page loads in place, file: is refused");
        check(ConsoleTarget.recentGesture(1000, 2500) && !ConsoleTarget.recentGesture(1000, 3001) && !ConsoleTarget.recentGesture(0, 10)
                && !ConsoleTarget.recentGesture(5000, 4000), "a click counts for two seconds");
        // the log gets scheme and host only
        check(ConsoleTarget.forLog("https://example.invalid/path/secret?token=abc#frag").equals("https://example.invalid")
                && ConsoleTarget.forLog("mailto:someone@example.invalid").equals("mailto:")
                && ConsoleTarget.forLog("file:///home/x/.ssh/id_rsa").equals("file:")
                && ConsoleTarget.forLog(null).equals("(no address)") && !ConsoleTarget.forLog("https://u:p@h.invalid/x").contains("p@"),
                "the log names only scheme and host");
        // finding 2: honest reasons
        check(ConsoleTarget.notEmbeddedReason("http://127.0.0.1:8765") == null, "a loopback http console is embedded");
        check(ConsoleTarget.notEmbeddedReason("https://127.0.0.1:8765").contains("uses https")
                && !ConsoleTarget.notEmbeddedReason("https://localhost:8765").contains("not on this machine"),
                "https on this machine is named as such, not as 'not on this machine'");
        check(ConsoleTarget.notEmbeddedReason("http://example.invalid:8765").contains("not on this machine")
                && ConsoleTarget.notEmbeddedReason("").contains("No console address")
                && ConsoleTarget.notEmbeddedReason("ftp://127.0.0.1").contains("not a valid"), "other addresses get their own reason");
        check(ConsoleTarget.onConsoleOrigin("http://127.0.0.1:8765/x", base) && !ConsoleTarget.onConsoleOrigin("http://127.0.0.1:8766/x", base)
                && !ConsoleTarget.onConsoleOrigin("http://127.0.0.1:8765/x", "https://example.invalid"), "console origin: scheme, host and port");
    }


    /** Finding 4: an IDE started from the dock has a short PATH; `claude` under nvm is `#!/usr/bin/env node` and needs the shell's PATH. */
    private static void claudeEnvironment() throws Exception {
        if (CorvinSetup.windows()) {
            System.out.println("SKIP claude environment: needs a POSIX shebang");
            return;
        }
        Path root = Files.createTempDirectory("corvin-claude-env");
        try {
            Path bin = Files.createDirectories(root.resolve("claude-bin"));
            Path nvm = Files.createDirectories(root.resolve("nvm-bin"));
            Path claude = bin.resolve("claude");
            Files.writeString(claude, "#!/usr/bin/env corvin-fake-node\n");
            Path node = nvm.resolve("corvin-fake-node");
            Files.writeString(node, "#!/bin/sh\nshift\ncase \"$1\" in\n  --version) echo 2.0.0;;\n  auth) echo '{\"loggedIn\": true}';;\nesac\n");
            claude.toFile().setExecutable(true);
            node.toFile().setExecutable(true);
            Map<String, String> ide = new LinkedHashMap<>();
            ide.put("PATH", bin + ":/usr/bin:/bin");
            ide.put("HOME", System.getProperty("user.home"));
            ide.put("ONLY_IN_IDE", "1");
            Map<String, String> shell = new LinkedHashMap<>();
            shell.put("PATH", bin + ":" + nvm + ":/usr/bin:/bin");
            shell.put("NVM_DIR", root.toString());
            Map<String, String> child = ClaudeCheck.childEnvironment(ide, shell);
            check(child.get("PATH").contains(nvm.toString()) && "1".equals(child.get("ONLY_IN_IDE")) && root.toString().equals(child.get("NVM_DIR")),
                    "the child environment is the shell environment over the IDE's own (PATH from the shell, the rest kept)");
            check(ClaudeCheck.childEnvironment(ide, null).equals(ide) && ClaudeCheck.childEnvironment(ide, Map.of()).equals(ide),
                    "no shell environment read: the IDE's own is used");
            Map<String, String> win = new LinkedHashMap<>();
            win.put("Path", "C:\\x");
            check("C:\\x".equals(ClaudeCheck.pathOf(win)) && ClaudeCheck.pathOf(null) == null, "PATH is found whatever its spelling (Windows: Path)");
            ExecutorService pool = Executors.newCachedThreadPool();
            try {
                ClaudeCheck.Status before = ClaudeCheck.status(ide, pool);
                check(before.broken() && !before.installed(),
                        "with the IDE's own environment (the old behaviour) claude does not start: env finds no node (broken=" + before.broken() + ")");
                ClaudeCheck.Status after = ClaudeCheck.status(child, pool);
                check(after.installed() && after.loggedIn() && !after.broken(),
                        "with the shell environment claude starts and reports signed in");
            } finally {
                pool.shutdownNow();
            }
        } finally {
            deleteTree(root);
        }
    }

    /** Finding 7: secrets stay out of folder attachments, and dropped data never disappears in silence. */
    private static void secretsAndDrops() throws Exception {
        Path root = Files.createTempDirectory("corvin-secrets");
        try {
            Path f = Files.createDirectories(root.resolve("proj"));
            for (String n : new String[]{"app.py", ".env", ".ENV.local", ".env.example", ".env.sample", ".env.template", ".npmrc", ".pypirc",
                "id_rsa", "id_rsa.pub", "id_ed25519_work", "ID_ECDSA", "server.pem", "tls.KEY", "store.p12", "x.pfx", "a.keystore", "b.jks",
                "credentials.json", "service-account-prod.json", "service-account.json", "settings.json", ".netrc", ".pgpass", "id_dsa.pub", "keys.md"}) {
                Files.writeString(f.resolve(n), "x");
            }
            for (String d : new String[]{".ssh", ".gnupg", ".aws", ".AZURE", ".kube", ".docker"}) {
                Files.createDirectories(f.resolve(d));
                Files.writeString(f.resolve(d).resolve("config"), "secret");
            }
            Files.createDirectories(f.resolve("sub"));
            Files.writeString(f.resolve("sub/.env.production"), "x");
            Files.writeString(f.resolve("sub/ok.txt"), "x");
            Attachments.Collected c = Attachments.collect(List.of(f));
            List<String> names = c.items().stream().map(Attachments.Item::name).sorted().toList();
            check(names.equals(List.of("proj__.env.example", "proj__.env.sample", "proj__.env.template", "proj__app.py", "proj__id_dsa.pub",
                    "proj__id_rsa.pub", "proj__keys.md", "proj__settings.json", "proj__sub__ok.txt")),
                    "a folder attachment leaves out .env*, keys, certificates, credential files and secret folders: " + names);
            List<String> skipped = c.skipped().stream().filter(x -> x.error().equals(Attachments.SECRET_SKIPPED)).map(Attachments.Failure::name).sorted().toList();
            check(skipped.size() == 25 && skipped.contains("proj/.env") && skipped.contains("proj/.ssh/") && skipped.contains("proj/sub/.env.production")
                    && skipped.contains("proj/.AZURE/") && skipped.contains("proj/credentials.json"),
                    "every left-out file and folder is named as skipped with its reason (" + skipped.size() + "): " + skipped);
            Attachments.Collected single = Attachments.collect(List.of(f.resolve(".env")));
            check(single.items().size() == 1 && single.skipped().isEmpty(), "a single file the person picked is theirs to send (the rule is for folders only)");
            // A secret folder attached ITSELF (~/.ssh): the folder rule holds for it too, nothing in it is sent, and it is named.
            Attachments.Collected own = Attachments.collect(List.of(f.resolve(".ssh"), f.resolve(".AZURE"), f.resolve("sub")));
            List<String> ownNames = own.items().stream().map(Attachments.Item::name).sorted().toList();
            List<String> ownSkipped = own.skipped().stream().map(x -> x.name() + "=" + x.error()).toList();
            check(ownNames.equals(List.of("sub__ok.txt")) && ownSkipped.equals(List.of(".ssh/=" + Attachments.SECRET_FOLDER_SKIPPED,
                    ".AZURE/=" + Attachments.SECRET_FOLDER_SKIPPED, "sub/.env.production=" + Attachments.SECRET_SKIPPED)),
                    "a picked .ssh or .AZURE folder is left out whole and named: " + ownNames + " " + ownSkipped);
            check(Attachments.isSecretFile("ID_RSA") && !Attachments.isSecretFile("id_rsa.PUB") && Attachments.isSecretFile(".Env")
                    && !Attachments.isSecretFile(".env.EXAMPLE") && !Attachments.isSecretFile("environment.md") && !Attachments.isSecretFile(null)
                    && Attachments.isSecretDir(".SSH") && !Attachments.isSecretDir("ssh"), "the rule is case-insensitive and exact");
        } finally {
            deleteTree(root);
        }
        // dropped data
        JsonArray files = new JsonArray();
        files.add(drop("ok.txt", java.util.Base64.getEncoder().encodeToString("hello".getBytes(StandardCharsets.UTF_8))));
        files.add(drop("broken.bin", "!!!not base64!!!"));
        files.add(drop("huge.bin", "A".repeat(Attachments.MAX_B64 + 4)));
        files.add(drop("", "aGk="));
        files.add(drop("empty.txt", ""));
        JsonObject noData = new JsonObject();
        noData.addProperty("name", "nodata.txt");
        files.add(noData);
        Attachments.Dropped d = Attachments.fromData(files);
        Map<String, String> why = new LinkedHashMap<>();
        d.failed().forEach(e -> why.put(e.getAsJsonObject().get("name").getAsString(), e.getAsJsonObject().get("error").getAsString()));
        check(d.items().size() == 1 && d.items().get(0).name().equals("ok.txt"), "a good dropped file is uploaded");
        check(why.getOrDefault("broken.bin", "").contains("could not be read") && why.getOrDefault("huge.bin", "").contains("too large")
                && why.containsKey("(a file without a name)") && "is empty".equals(why.get("empty.txt")) && why.containsKey("nodata.txt"),
                "damaged, too large, nameless, empty and data-less drops each come back as failed with a reason: " + why);
        JsonArray many = new JsonArray();
        for (int i = 0; i < 12; i++) {
            many.add(drop("f" + i + ".txt", "aGk="));
        }
        Attachments.Dropped dm = Attachments.fromData(many);
        check(dm.items().size() == 10 && dm.failed().size() == 2 && dm.failed().get(0).getAsJsonObject().get("error").getAsString().contains("at most 10"),
                "files beyond ten in one drop are reported, not dropped");
    }

    /** The secret rule's shared case list (tests/secret-rule.json), found from the folder the tests run in or one of its parents. */
    private static Path secretCases() {
        for (Path d = Path.of("").toAbsolutePath(); d != null; d = d.getParent()) {
            for (String rel : new String[]{"tests/secret-rule.json", "plugins/buildin/integration/ide_chat/tests/secret-rule.json", "../tests/secret-rule.json"}) {
                Path f = d.resolve(rel).normalize();
                if (Files.isRegularFile(f)) {
                    return f;
                }
            }
        }
        return null;
    }

    private static List<String> strings(JsonArray a) {
        List<String> out = new ArrayList<>();
        a.forEach(x -> out.add(x.getAsString()));
        return out;
    }

    /**
     * B4 (review 2026-12-14): the JetBrains rule is the same as the VS Code host's and the webview's (one case list for all three), plus
     * .config/gh inside a folder, a folder picked INSIDE a secret folder (every part of its path counts) and hard links.
     */
    private static void secretRuleSharedList() throws Exception {
        Path f = secretCases();
        check(f != null, "the shared secret case list is found (tests/secret-rule.json)");
        if (f == null) {
            return;
        }
        JsonObject c = JsonParser.parseString(Files.readString(f)).getAsJsonObject();
        List<String> wrong = new ArrayList<>();
        strings(c.getAsJsonArray("secretFiles")).forEach(n -> { if (!Attachments.isSecretFile(n)) wrong.add("missed " + n); });
        strings(c.getAsJsonArray("keptFiles")).forEach(n -> { if (Attachments.isSecretFile(n)) wrong.add("caught " + n); });
        c.getAsJsonArray("secretPaths").forEach(p -> { if (!Attachments.isSecretPath(strings(p.getAsJsonArray()))) wrong.add("missed path " + p); });
        c.getAsJsonArray("keptPaths").forEach(p -> { if (Attachments.isSecretPath(strings(p.getAsJsonArray()))) wrong.add("caught path " + p); });
        check(wrong.isEmpty(), "every secret name, folder and path of the shared list is caught, the ordinary ones are not " + wrong);
        Path root = Files.createTempDirectory("ide-sec2-");
        try {
            Path p = root.resolve("proj");
            Files.createDirectories(p.resolve(".config").resolve("gh"));
            Files.createDirectories(p.resolve("src"));
            Files.writeString(p.resolve(".config").resolve("gh").resolve("hosts.yml"), "oauth_token: s");
            Files.writeString(p.resolve(".config").resolve("other.txt"), "k");
            Files.writeString(p.resolve("src").resolve("a.txt"), "k");
            Files.createDirectories(root.resolve(".ssh"));
            Files.writeString(root.resolve(".ssh").resolve("id_rsa"), "PRIVATE");
            boolean linked = true;
            try {
                Files.createLink(p.resolve("src").resolve("notes.txt"), root.resolve(".ssh").resolve("id_rsa"));
            } catch (UnsupportedOperationException | java.io.IOException e) {
                linked = false;
            }
            Attachments.Collected col = Attachments.collect(List.of(p));
            List<String> names = col.items().stream().map(Attachments.Item::name).sorted().toList();
            List<String> skipped = col.skipped().stream().map(x -> x.name() + "=" + x.error()).sorted().toList();
            check(names.equals(List.of("proj__.config__other.txt", "proj__src__a.txt")), ".config/gh and a hard link are not sent: " + names);
            check(skipped.contains("proj/.config/gh/=" + Attachments.SECRET_SKIPPED)
                    && (!linked || skipped.contains("proj/src/notes.txt=" + Attachments.HARDLINK_SKIPPED)), "and both are named: " + skipped);
            Files.createDirectories(root.resolve(".aws").resolve("sso").resolve("cache"));
            Files.writeString(root.resolve(".aws").resolve("sso").resolve("cache").resolve("token.json"), "s");
            Attachments.Collected inside = Attachments.collect(List.of(root.resolve(".aws").resolve("sso")));
            check(inside.items().isEmpty() && inside.skipped().size() == 1
                    && inside.skipped().get(0).error().equals(Attachments.SECRET_FOLDER_SKIPPED), "a folder picked inside .aws is refused as a whole");
            check(Attachments.collect(List.of(root.resolve(".ssh").resolve("id_rsa"))).items().size() == 1, "a single file picked on its own still goes");
        } finally {
            deleteTree(root);
        }
    }

    private static JsonObject drop(String name, String b64) {
        JsonObject o = new JsonObject();
        o.addProperty("name", name);
        o.addProperty("b64", b64);
        o.addProperty("mime", "text/plain");
        return o;
    }

    /** Findings 3 and 9. */
    private static void dragAndBtw() {
        check(Attachments.dragAllowed(true, 0) && Attachments.dragAllowed(false, 2), "a drag with files may go on (the view uploads the drop)");
        check(!Attachments.dragAllowed(false, 0), "a link, text or HTML fragment is refused");
        check(CorvinClient.btwNotice(JsonParser.parseString("{\"status\":\"no_active_stream\",\"reason\":\"no turn is running\"}"))
                .equals("Note not delivered (no_active_stream: no turn is running)."), "a refused note says why");
        check(CorvinClient.btwNotice(JsonParser.parseString("{\"status\":\"rejected\"}")).equals("Note not delivered (rejected)."), "without a reason: the status alone");
        check(CorvinClient.btwNotice(JsonParser.parseString("{}")) == null && CorvinClient.btwNotice(JsonParser.parseString("{\"ok\":true}")) == null,
                "an answer without a status says nothing (as in VS Code)");
        check(CorvinClient.btwNotice(JsonParser.parseString("{\"status\":null,\"reason\":null}")) == null
                && CorvinClient.btwNotice(JsonParser.parseString("{\"status\":{\"a\":1}}")) == null && CorvinClient.btwNotice(JsonNull.INSTANCE) == null
                && CorvinClient.btwNotice(null) == null, "JSON null or an object as status throws nothing and says nothing");
        check(CorvinClient.btwNotice(JsonParser.parseString("{\"status\":\"injected\"}")) == null
                && CorvinClient.btwNotice(JsonParser.parseString("{\"status\":\"queued\",\"reason\":\"x\"}")) == null, "a delivered note says nothing");
    }

    /** Finding 15: the same rule as saveMedia in vscode/src/extension.js (expected values computed with that regex in Node). */
    private static void saveName() {
        String[][] cases = {
            {"", "attachments/chart.png", "chart.png"}, {"..", "x", "file"}, {"a/../b", "x", "a_.._b"},
            {"\u00a0 rep\u200bort\u0007.pdf \ufeff", "", "rep_ort_.pdf _"}, {"", "", "file"}, {"", "dir/", "file"},
            {"C:\\evil\\x.txt", "x", "C__evil_x.txt"}, {"x".repeat(130), "", "x".repeat(120)}, {".", "", "file"}, {"...", "", "file"},
            {"normal name.txt", "x", "normal name.txt"}, {"\u2028line", "", "_line"}};
        for (String[] c : cases) {
            String got = ProjectPaths.saveName(c[0], c[1]);
            check(got.equals(c[2]), "save name " + new com.google.gson.Gson().toJson(c[0]) + " -> " + new com.google.gson.Gson().toJson(got));
        }
    }

    /** Finding 8: every pending summary ends in audio or speakDone. */
    private static void speakQueue() throws Exception {
        List<JsonObject> out = new CopyOnWriteArrayList<>();
        AtomicBoolean voice = new AtomicBoolean(true);
        java.util.concurrent.CountDownLatch inTts = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            SpeakQueue q = new SpeakQueue(pool, out::add, voice::get);
            q.request("first", 1L, t -> {
                inTts.countDown();
                release.await();
                return new CorvinClient.Audio("audio/mpeg", new byte[]{1, 2, 3});
            });
            inTts.await();
            q.request("second", 2L, t -> new CorvinClient.Audio("audio/mpeg", new byte[]{4}));
            voice.set(false);           // switched off while "second" waits
            release.countDown();
            waitUntil(() -> out.size() >= 2);
            check(types(out).equals(List.of("audio:1", "speakDone:2")),
                    "a waiting summary discarded because voice output was switched off is released with speakDone: " + types(out));
            out.clear();
            voice.set(true);
            q.request("third", 3L, t -> {
                throw new CorvinClient.CorvinException("no engine");
            });
            waitUntil(() -> out.size() >= 2);
            check(types(out).equals(List.of("info", "speakDone:3")) && out.get(0).get("message").getAsString().contains("no engine"),
                    "a failed speech says why and sends speakDone with its id: " + types(out));
            out.clear();
            q.request("again", 4L, t -> new CorvinClient.Audio("audio/mpeg", new byte[]{5}));
            waitUntil(() -> out.size() >= 1);
            check(types(out).equals(List.of("audio:4")), "after a failure the queue is free again");
            out.clear();
            q.request("  ", 5L, t -> new CorvinClient.Audio("audio/mpeg", new byte[]{5}));
            q.request("text", 6L, null);
            check(types(out).equals(List.of("speakDone:5", "speakDone:6")), "nothing to say or no connection: released at once");
        } finally {
            pool.shutdownNow();
        }
    }

    private static List<String> types(List<JsonObject> msgs) {
        List<String> t = new ArrayList<>();
        for (JsonObject m : msgs) {
            t.add(m.get("type").getAsString() + (m.has("id") ? ":" + m.get("id").getAsLong() : ""));
        }
        return t;
    }

    private static void waitUntil(java.util.function.BooleanSupplier c) throws InterruptedException {
        long until = System.currentTimeMillis() + 5000;
        while (!c.getAsBoolean() && System.currentTimeMillis() < until) {
            Thread.sleep(20);
        }
    }

    /** Finding 6: "Save..." streams into the file, stops at the limit or on cancel, and never leaves a partial file. */
    private static void streamedSave() throws Exception {
        HttpServer srv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        int size = 3 * 1024 * 1024 + 17;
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
            boolean declared = ex.getRequestURI().getPath().endsWith("/declared.bin");
            ex.getResponseHeaders().add("Content-Type", "application/octet-stream");
            ex.sendResponseHeaders(200, declared ? size : 0);     // 0 = chunked: the length is only known by reading
            byte[] chunk = new byte[8192];
            java.util.Arrays.fill(chunk, (byte) 'z');
            try (OutputStream o = ex.getResponseBody()) {
                for (int sent = 0; sent < size; ) {
                    int n = Math.min(chunk.length, size - sent);
                    o.write(chunk, 0, n);
                    sent += n;
                }
            } catch (java.io.IOException ignored) {
                // the client stopped reading
            }
            ex.close();
        });
        srv.start();
        Path dir = Files.createTempDirectory("corvin-save");
        try {
            CorvinClient c = new CorvinClient("http://127.0.0.1:" + srv.getAddress().getPort());
            String sid = "abcdef0123456789";
            Path target = dir.resolve("out.bin");
            long n = c.saveWorkdirFile(sid, "attachments/big.bin", target, 500L * 1024 * 1024, () -> false);
            check(n == size && Files.size(target) == size, "a file of " + size + " bytes (chunked) is streamed to disk whole");
            if (!CorvinSetup.windows()) {
                Path probe = Files.createFile(dir.resolve("probe"));
                boolean same = Files.getPosixFilePermissions(probe).equals(Files.getPosixFilePermissions(target));
                Files.delete(probe);
                check(same, "the saved copy has the permissions of any new file (not owner-only)");
            }
            Files.writeString(target, "keep me");
            for (String what : new String[]{"big.bin", "declared.bin"}) {
                try {
                    c.saveWorkdirFile(sid, "attachments/" + what, target, 1024 * 1024, () -> false);
                    check(false, "a file over the limit is refused (" + what + ")");
                } catch (CorvinClient.CorvinException e) {
                    check("too_large".equals(e.code) && Files.readString(target).equals("keep me"),
                            "a file over the limit is refused and the existing target stays as it was (" + what + ", " + e.getMessage() + ")");
                }
            }
            int[] asked = {0};
            try {
                c.saveWorkdirFile(sid, "attachments/big.bin", target, 500L * 1024 * 1024, () -> ++asked[0] > 3);
                check(false, "a stopped save stops");
            } catch (CorvinClient.CorvinException e) {
                check("cancelled".equals(e.code) && Files.readString(target).equals("keep me"), "a stopped save stops and leaves the target untouched");
            }
            try (var ls = Files.list(dir)) {
                List<String> left = ls.map(p -> p.getFileName().toString()).toList();
                check(left.equals(List.of("out.bin")), "no partial or temporary file is left behind: " + left);
            }
            try {
                c.saveWorkdirFile(sid, "../etc/passwd", target, 100, () -> false);
                check(false, "a path out of the chat folder is refused");
            } catch (CorvinClient.CorvinException e) {
                check("bad_path".equals(e.code), "a path out of the chat folder is refused before any request");
            }
        } finally {
            srv.stop(0);
            deleteTree(dir);
        }
    }
}
