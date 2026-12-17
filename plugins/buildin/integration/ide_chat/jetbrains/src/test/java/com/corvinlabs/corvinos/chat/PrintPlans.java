package com.corvinlabs.corvinos.chat;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Prints the same install plans, confirmations and end-of-install decisions as tests/print-plans.mjs, in the same order and format,
 * for a root folder the Node script created. jetbrains/test.sh diffs the two outputs: equal text means both IDEs run the same scripts
 * and show the same texts. The "v-*" cases answer the file checks from the same fixed table as the Node script.
 */
public final class PrintPlans {
    private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();
    private static final PrintStream OUT = new PrintStream(System.out, false, StandardCharsets.UTF_8);

    private PrintPlans() {
    }

    private static void out(String name, JsonObject o) {
        OUT.println(name + "\t" + GSON.toJson(o));
    }

    private static JsonObject error(String message) {
        JsonObject o = new JsonObject();
        o.addProperty("error", message);
        return o;
    }

    private static JsonObject plan(String dir, boolean claude, boolean win, int port, CorvinSetup.Probe probe) {
        try {
            CorvinSetup.Plan p = CorvinSetup.installPlan(dir, claude, win, port, probe);
            JsonObject o = new JsonObject();
            o.addProperty("shell", p.shell());
            JsonArray a = new JsonArray();
            p.args().forEach(a::add);
            o.add("args", a);
            o.addProperty("display", p.display());
            o.addProperty("resumes", p.resumes());
            o.addProperty("hasCheckout", p.hasCheckout());
            return o;
        } catch (IllegalArgumentException e) {
            return error(e.getMessage());
        }
    }

    private static CorvinSetup.Probe virtualProbe(String base, String sep) {
        Set<String> files = new HashSet<>();
        String[][] table = {
                {"checkout", "install.ps1", "install.sh", "pyproject.toml", ".corvin_repo", ".git"},
                {"nomarker", "install.ps1", "install.sh", "pyproject.toml"},
                {"zip", "install.ps1", "install.sh", "pyproject.toml", ".corvin_repo"},
                {"foreign", "install.ps1", "install.sh", "pyproject.toml", ".git"},
                {"partial", ".git"},
                {"empty"},
                {"occupied", "notes.txt"}};
        for (String[] row : table) {
            files.add(base + sep + row[0]);
            for (int i = 1; i < row.length; i++) {
                files.add(base + sep + row[0] + sep + row[i]);
            }
        }
        return new CorvinSetup.Probe() {
            @Override
            public boolean exists(String path) {
                return files.contains(path);
            }

            @Override
            public boolean isEmptyDir(String path) {
                return path.equals(base + sep + "empty");
            }
        };
    }

    public static void main(String[] args) {
        String root = args.length > 0 ? args[0] : "/tmp/corvin-plan-parity";
        String[][] dirs = {
                {"fresh", "fresh"}, {"space", "with space"}, {"umlaut", "Übersicht äöü"}, {"apostrophe", "apos'trophe"},
                {"checkout", "checkout"}, {"zip", "zip"}, {"nomarker", "nomarker"}, {"partial", "partial"}, {"empty", "empty"}, {"occupied", "occupied"},
                {"typographic", "‘quoted’"}};
        for (String platform : new String[]{"linux", "win32"}) {
            boolean win = platform.equals("win32");
            for (boolean claude : new boolean[]{false, true}) {
                String tag = platform + "/" + (claude ? "claude" : "noclaude") + "/";
                for (String[] d : dirs) {
                    out(tag + d[0], plan(Path.of(root, d[1]).toString(), claude, win, CorvinSetup.DEFAULT_PORT, CorvinSetup.REAL_PROBE));
                }
                out(tag + "relative", plan("relative/dir", claude, win, CorvinSetup.DEFAULT_PORT, CorvinSetup.REAL_PROBE));
            }
        }
        String[][] virtual = {{"win32", "C:\\Users\\Jörg O'Brien\\parity", "\\"}, {"linux", "/v/parity", "/"}};
        List<String> vcases = List.of("fresh", "checkout", "zip", "nomarker", "foreign", "partial", "empty", "occupied");
        for (String[] v : virtual) {
            boolean win = v[0].equals("win32");
            CorvinSetup.Probe probe = virtualProbe(v[1], v[2]);
            for (boolean claude : new boolean[]{false, true}) {
                for (int port : new int[]{8765, 8799}) {
                    for (String c : vcases) {
                        out("v-" + v[0] + "/" + (claude ? "claude" : "noclaude") + "/" + port + "/" + c, plan(v[1] + v[2] + c, claude, win, port, probe));
                    }
                }
            }
            for (boolean claudeMissing : new boolean[]{false, true}) {
                for (int port : new int[]{8765, 8799}) {
                    for (String place : new String[]{"terminal", "Run window"}) {
                        for (String c : List.of("fresh", "checkout", "zip", "partial", "occupied")) {
                            String name = "dialog/" + v[0] + "/" + (claudeMissing ? "noclaude" : "claude") + "/" + port + "/" + place + "/" + c;
                            try {
                                CorvinSetup.Dialog dl = CorvinSetup.installDialog(v[1] + v[2] + c, win, port, claudeMissing, place, probe);
                                JsonObject o = new JsonObject();
                                o.addProperty("title", dl.title());
                                o.addProperty("message", dl.message());
                                JsonArray b = new JsonArray();
                                for (CorvinSetup.Button bt : dl.buttons()) {
                                    JsonObject x = new JsonObject();
                                    x.addProperty("label", bt.label());
                                    x.addProperty("withClaudeCode", bt.withClaudeCode());
                                    b.add(x);
                                }
                                o.add("buttons", b);
                                out(name, o);
                            } catch (IllegalArgumentException e) {
                                out(name, error(e.getMessage()));
                            }
                        }
                    }
                }
            }
        }
        for (String platform : new String[]{"linux", "win32"}) {
            for (Integer code : new Integer[]{0, 1, 2, 3, 4, 130, null}) {
                for (String place : new String[]{"terminal", "Run window"}) {
                    CorvinSetup.Ended e = CorvinSetup.installEnded(code, platform.equals("win32"), place);
                    JsonObject o = new JsonObject();
                    o.addProperty("kind", e.kind());
                    o.addProperty("waitMinutes", e.waitMinutes());
                    o.addProperty("hint", e.hint());
                    out("ended/" + platform + "/" + code + "/" + place, o);
                }
            }
        }
        for (String url : new String[]{"http://127.0.0.1:8765", "http://127.0.0.1:8799", "http://localhost", "https://127.0.0.1", "not a url", " http://127.0.0.1:8799 ",
                "\thttp://localhost:8799/console/", "http://h_x:8799", "http://h:0", "http://h:99999", "http://h:-5", "http://h:65535", "http://h:1", "HTTPS://h",
                "http://[::1]:8800/", "http://u:p@h:8801", "ftp://h", "", "http://h:080", "http://h:8799x"}) {
            int port = CorvinSetup.portOf(url);
            JsonObject o = new JsonObject();
            o.addProperty("port", port);
            JsonArray a = new JsonArray();
            CorvinSetup.startArgs(port).forEach(a::add);
            o.add("args", a);
            o.addProperty("failed", CorvinSetup.startFailedHint(1, port));
            out("start/" + url, o);
        }
        for (String[] v : virtual) {
            CorvinSetup.Probe probe = virtualProbe(v[1], v[2]);
            for (String c : vcases) {
                JsonObject o = new JsonObject();
                o.addProperty("checkout", CorvinSetup.checkoutPresent(v[1] + v[2] + c, v[0].equals("win32"), probe));
                out("progress/" + v[0] + "/" + c, o);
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
            OUT.println("claude-installer/" + platform + "\t" + GSON.toJson(o));
        }
        for (String v : new String[]{"2.1.3 (Claude Code)", "claude v1.0.44", "1.2.3-beta.1 (Claude Code)", "no version", "", "  10.20 \n"}) {
            JsonObject o = new JsonObject();
            o.addProperty("version", ClaudeCheck.versionOf(v));
            out("claude-version/" + GSON.toJson(v), o);
        }
        java.util.Map<String, Throwable> transport = new java.util.LinkedHashMap<>();
        transport.put("refused", new java.net.ConnectException("Connection refused"));
        transport.put("tls-version", new javax.net.ssl.SSLException("Unsupported or unrecognized SSL message"));
        transport.put("tls-handshake", new java.io.IOException(new javax.net.ssl.SSLHandshakeException("Remote host terminated the handshake")));
        transport.put("tls-cert", new javax.net.ssl.SSLHandshakeException("PKIX path building failed"));
        transport.put("connect-timeout", new java.net.http.HttpConnectTimeoutException("HTTP connect timed out"));
        transport.put("request-timeout", new java.net.http.HttpTimeoutException("request timed out"));
        transport.put("aggregate-timeout-refused", new java.io.IOException(new java.net.ConnectException("Connection refused")));
        transport.put("connect-etimedout", new java.net.ConnectException("Connection timed out"));
        transport.put("headers-timeout", new java.net.http.HttpTimeoutException("request timed out"));
        for (var e : transport.entrySet()) {
            JsonObject o = new JsonObject();
            String code = CorvinClient.transportCode(e.getValue());
            o.addProperty("code", code);
            o.addProperty("kind", CorvinSetup.errorKindOf(code));
            out("transport/" + e.getKey(), o);
        }
        for (String c : new String[]{"", "unreachable", "tls", "bad_url", "not_loopback", "timeout", "login_failed", "login_refused", "http_500", "bad_answer"}) {
            JsonObject o = new JsonObject();
            o.addProperty("kind", CorvinSetup.errorKindOf(c.isEmpty() ? null : c));
            out("error-kind/" + c, o);
        }
        for (int st : new int[]{0, 404, 502}) {
            JsonObject o = new JsonObject();
            o.addProperty("kind", CorvinSetup.errorKindOf(null, st));
            out("error-kind-status/" + st, o);
        }
        // 0.5.5: Repair CorvinOS, its confirmation, the end of a run the boot tripwire refused, the uninstaller and the run's output sources
        for (String[] v : virtual) {
            boolean win = v[0].equals("win32");
            CorvinSetup.Probe probe = virtualProbe(v[1], v[2]);
            for (String c : vcases) {
                String name = "repair/v-" + v[0] + "/" + c;
                try {
                    CorvinSetup.Plan p = CorvinSetup.installPlan(v[1] + v[2] + c, false, win, 8799, probe, true);
                    JsonObject o = new JsonObject();
                    o.addProperty("shell", p.shell());
                    JsonArray a = new JsonArray();
                    p.args().forEach(a::add);
                    o.add("args", a);
                    o.addProperty("display", p.display());
                    o.addProperty("resumes", p.resumes());
                    o.addProperty("hasCheckout", p.hasCheckout());
                    o.addProperty("repair", p.repair());
                    out(name, o);
                } catch (IllegalArgumentException e) {
                    out(name, error(e.getMessage()));
                }
            }
            for (String place : new String[]{"terminal", "Run window"}) {
                for (String c : List.of("checkout", "fresh", "partial")) {
                    String name = "repair-dialog/" + v[0] + "/" + place + "/" + c;
                    try {
                        CorvinSetup.Dialog dl = CorvinSetup.installDialog(v[1] + v[2] + c, win, 8799, true, place, probe, true);
                        JsonObject o = new JsonObject();
                        o.addProperty("title", dl.title());
                        o.addProperty("message", dl.message());
                        JsonArray b = new JsonArray();
                        for (CorvinSetup.Button bt : dl.buttons()) {
                            JsonObject x = new JsonObject();
                            x.addProperty("label", bt.label());
                            x.addProperty("withClaudeCode", bt.withClaudeCode());
                            b.add(x);
                        }
                        o.add("buttons", b);
                        out(name, o);
                    } catch (IllegalArgumentException e) {
                        out(name, error(e.getMessage()));
                    }
                }
            }
            String[] logs = {"", "The boot tripwire refused to start: the audit chain under CORVIN_HOME does", "TripwireError: audit_chain_intact: chain_replaced", "Address already in use"};
            for (Integer code : new Integer[]{0, 1, 2, 3, null}) {
                for (int i = 0; i < logs.length; i++) {
                    for (boolean repair : new boolean[]{false, true}) {
                        CorvinSetup.Ended e = CorvinSetup.installEnded(code, win, "terminal", logs[i], v[1] + v[2] + "checkout", repair);
                        JsonObject o = new JsonObject();
                        o.addProperty("kind", e.kind());
                        o.addProperty("waitMinutes", e.waitMinutes());
                        o.addProperty("hint", e.hint());
                        out("ended-log/" + v[0] + "/" + code + "/" + i + "/" + (repair ? "repair" : "install"), o);
                    }
                }
            }
            JsonObject u = new JsonObject();
            u.addProperty("target", CorvinSetup.uninstallCommand(v[1] + v[2] + "checkout", win));
            u.addProperty("none", CorvinSetup.uninstallCommand("", win));
            out("uninstall/" + v[0], u);
        }
        for (String log : new String[]{"", "chain_replaced", "x tail_truncated", "boot tripwire refused", "tripwire", "CHAIN_REPLACED"}) {
            JsonObject o = new JsonObject();
            o.addProperty("refused", CorvinSetup.chainRefused(log));
            out("chain-refused/" + GSON.toJson(log), o);
        }
        List<java.util.Map<String, String>> envs = List.of(java.util.Map.of(), java.util.Map.of("TEMP", "C:\\T"), java.util.Map.of("TMP", "C:\\U"),
                java.util.Map.of("CORVIN_INSTALL_LOG", "/x/log"), java.util.Map.of("XDG_STATE_HOME", "/s"));
        for (String platform : new String[]{"linux", "win32"}) {
            for (int i = 0; i < envs.size(); i++) {
                java.util.Map<String, String> env = envs.get(i);
                for (String home : new String[]{"/home/a", ""}) {
                    JsonArray a = new JsonArray();
                    for (CorvinSetup.LogSource ls : CorvinSetup.installLogSources(platform.equals("win32"), env::get, home)) {
                        JsonObject x = new JsonObject();
                        if (ls.file() != null) {
                            x.addProperty("file", ls.file());
                        } else {
                            x.addProperty("dir", ls.dir());
                            x.addProperty("prefix", ls.prefix());
                            x.addProperty("suffix", ls.suffix());
                        }
                        a.add(x);
                    }
                    JsonObject o = new JsonObject();
                    o.add("sources", a);
                    out("log-sources/" + platform + "/" + i + "/" + (home.isEmpty() ? "nohome" : home), o);
                }
            }
        }
        // readRunLog on the real files the Node script wrote (the same names, contents and times)
        String logs = Path.of(root, "logs").toString();
        List<CorvinSetup.LogSource> dirSrc = List.of(new CorvinSetup.LogSource(logs, "corvinos-setup-", ".log", null));
        String[][] runLogs = {
                {"run-log/dir-since-run", "dir", "1800000000000"},
                {"run-log/dir-too-late", "dir", "1900000000000"},
                {"run-log/file", "file", "1800000000000"},
                {"run-log/missing", "missing", "0"}};
        for (String[] c : runLogs) {
            List<CorvinSetup.LogSource> src = switch (c[1]) {
                case "dir" -> dirSrc;
                case "file" -> List.of(new CorvinSetup.LogSource(null, null, null, Path.of(logs, "install.log").toString()));
                default -> List.of(new CorvinSetup.LogSource(null, null, null, Path.of(logs, "nope.log").toString()),
                        new CorvinSetup.LogSource(Path.of(root, "nodir").toString(), "a", "b", null));
            };
            JsonObject o = new JsonObject();
            o.addProperty("log", CorvinSetup.readRunLog(src, Long.parseLong(c[2])));
            out(c[0], o);
        }
        // 0.6.3, docs/ADR-0011: the automatic setup (the same cases as tests/print-plans.mjs, in the same order)
        long now = 1_800_000_000_000L;
        Object[][] states = {{"none", CorvinSetup.AutoState.NONE}, {"recent", new CorvinSetup.AutoState(2, now - 59 * 60_000L, "x")},
                {"old", new CorvinSetup.AutoState(2, now - 61 * 60_000L, "x")}};
        boolean[] bs = {false, true};
        for (boolean enabled : bs) for (boolean manual : bs) for (boolean trusted : bs) for (boolean remote : bs) for (boolean consoleUp : bs)
            for (boolean serve : bs) for (boolean git : bs) for (String folder : new String[]{"", "F"}) for (boolean lockHeld : bs)
                for (boolean triedStart : bs) for (boolean scheduledRetry : bs) for (Object[] st : states) {
                    StringBuilder bits = new StringBuilder();
                    for (boolean b : new boolean[]{enabled, manual, trusted, remote, consoleUp, serve, git, !folder.isEmpty(), lockHeld, triedStart, scheduledRetry}) {
                        bits.append(b ? '1' : '0');
                    }
                    CorvinSetup.AutoPlan pl = CorvinSetup.autoSetupPlan(new CorvinSetup.AutoFacts(enabled, manual, trusted, remote, consoleUp, serve, git,
                            folder, lockHeld, (CorvinSetup.AutoState) st[1], now, triedStart, scheduledRetry));
                    JsonObject o = new JsonObject();
                    o.addProperty("action", pl.action());
                    o.addProperty("reason", pl.reason());
                    out("auto-plan/" + bits + "/" + st[0], o);
                }
        String[] reasons = {"untrusted-workspace", "remote-window", "attempt-in-progress", "no-lock", "backoff", "git-missing", "folder-refused", "running", "disabled", "not-installed"};
        String[] errs = {"", "x", "Ends with a dot.", "  spaced out!  ", "Two lines\nhere?"};
        long[] ago = {0, 1, 59 * 60_000L + 1, 60 * 60_000L, 3 * 60 * 60_000L};
        for (String reason : reasons) {
            for (int i = 0; i < errs.length; i++) {
                for (long a : ago) {
                    CorvinSetup.AutoHint h = CorvinSetup.autoSetupHint(new CorvinSetup.AutoPlan("none", reason), errs[i], "The folder F is refused.", now, now - a);
                    JsonObject o = new JsonObject();
                    if (h == null) {
                        o.addProperty("none", true);
                    } else {
                        JsonObject x = new JsonObject();
                        x.addProperty("hint", h.hint());
                        x.addProperty("kind", h.kind());
                        o.add("h", x);
                    }
                    out("auto-hint/" + reason + "/" + i + "/" + a, o);
                }
            }
        }
        List<java.util.Map<String, String>> envs2 = List.of(java.util.Map.of(), java.util.Map.of("LOCALAPPDATA", "C:\\Users\\a b\\AppData\\Local"),
                java.util.Map.of("XDG_STATE_HOME", "/s"), java.util.Map.of("XDG_STATE_HOME", "rel"), java.util.Map.of("XDG_STATE_HOME", ""));
        for (String platform : new String[]{"linux", "darwin", "win32"}) {
            for (int i = 0; i < envs2.size(); i++) {
                java.util.Map<String, String> env = envs2.get(i);
                for (String home : new String[]{"/home/a b", "C:\\Users\\a", ""}) {
                    JsonObject o = new JsonObject();
                    o.addProperty("dir", CorvinSetup.autoStateDir(platform, env::get, home));
                    out("auto-dir/" + platform + "/" + i + "/" + (home.isEmpty() ? "nohome" : home), o);
                }
            }
        }
        for (String[] v : virtual) {
            boolean win = v[0].equals("win32");
            CorvinSetup.Probe probe = virtualProbe(v[1], v[2]);
            for (String c : vcases) {
                JsonObject o = new JsonObject();
                o.addProperty("problem", CorvinSetup.installFolderProblem(v[1] + v[2] + c, win, 8799, probe));
                out("auto-folder/" + v[0] + "/" + c, o);
            }
            JsonObject o = new JsonObject();
            o.addProperty("problem", CorvinSetup.installFolderProblem("relative", win, 8799, probe));
            out("auto-folder/" + v[0] + "/relative", o);
        }
        OUT.flush();
    }
}
