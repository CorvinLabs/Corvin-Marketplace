package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.io.IOException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Files and folders for the chat's attachments (JetBrains host). Mirrors vscode/src/attachments.js and uses no IDE API,
 * so it runs under test.sh. A folder is flattened into files the way the console's own chat does it: {@code src/app/main.ts}
 * picked as the folder {@code src} becomes {@code src__app__main.ts}. Links are never followed and the usual build folders are
 * skipped. Everything here blocks: call it from a pooled thread, never from the EDT.
 */
public final class Attachments {
    public static final Set<String> SKIP_DIRS = Set.of(".git", "node_modules", ".venv", "venv", "__pycache__", ".idea", ".vscode", ".gradle");
    public static final int MAX_FILES = 200;
    /** Folders that hold keys and cloud credentials: never uploaded as part of a folder attachment (the same rule as the VS Code host). */
    public static final Set<String> SECRET_DIRS = Set.of(".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker");
    private static final Set<String> SECRET_NAMES = Set.of(".npmrc", ".pypirc", ".netrc", ".pgpass", "credentials.json", ".envrc", ".git-credentials",
            ".vault-token", "application_default_credentials.json", ".htpasswd", ".dev.vars", "kubeconfig", "secrets.yaml", "secrets.yml");
    private static final Set<String> ENV_EXAMPLES = Set.of(".env.example", ".env.sample", ".env.template");
    private static final List<String> SECRET_EXTENSIONS = List.of(".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".tfvars", ".tfvars.json", ".tfstate",
            ".tfstate.backup", ".ppk", ".kdbx");
    private static final List<String> KEY_PREFIXES = List.of("id_rsa", "id_dsa", "id_ecdsa", "id_ed25519");
    /** What the person reads for a file or folder that was left out of a folder attachment. */
    public static final String SECRET_SKIPPED = "skipped: it may hold secrets (keys, tokens, credentials)";
    /** A secret folder (.ssh, .aws, ...) the person attached AS the folder: the folder rule holds for it too, nothing in it is sent. */
    /** A file with more than one name on disk (a hard link) may be a secret under an innocent name: left out of a folder as well. */
    public static final String HARDLINK_SKIPPED = "skipped: a hard link (the same file may be a secret under another name; attach it on its own if you mean to send it)";
    public static final String SECRET_FOLDER_SKIPPED = "skipped: a folder that holds secrets is never sent as a whole (attach single files from it if you mean to send them)";
    /** What the person reads for dropped data that could not be used. */
    public static final String DROP_TOO_LARGE = "is too large to attach this way (use Files... to attach it)";
    public static final int BATCH = 10;

    private static final Map<String, String> MIME = Map.ofEntries(
            Map.entry("png", "image/png"), Map.entry("jpg", "image/jpeg"), Map.entry("jpeg", "image/jpeg"), Map.entry("gif", "image/gif"),
            Map.entry("webp", "image/webp"), Map.entry("svg", "image/svg+xml"), Map.entry("pdf", "application/pdf"),
            Map.entry("json", "application/json"), Map.entry("csv", "text/csv"), Map.entry("html", "text/html"), Map.entry("htm", "text/html"),
            Map.entry("md", "text/markdown"), Map.entry("txt", "text/plain"), Map.entry("log", "text/plain"), Map.entry("xml", "application/xml"),
            Map.entry("yaml", "text/yaml"), Map.entry("yml", "text/yaml"), Map.entry("toml", "text/plain"), Map.entry("mp3", "audio/mpeg"),
            Map.entry("wav", "audio/wav"), Map.entry("ogg", "audio/ogg"), Map.entry("mp4", "video/mp4"), Map.entry("webm", "video/webm"),
            Map.entry("mov", "video/quicktime"), Map.entry("zip", "application/zip"), Map.entry("gz", "application/gzip"),
            Map.entry("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
            Map.entry("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
            Map.entry("pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
            Map.entry("py", "text/x-python"), Map.entry("js", "text/javascript"), Map.entry("mjs", "text/javascript"), Map.entry("ts", "text/plain"),
            Map.entry("tsx", "text/plain"), Map.entry("java", "text/x-java"), Map.entry("kt", "text/plain"), Map.entry("go", "text/plain"),
            Map.entry("rs", "text/plain"), Map.entry("c", "text/x-c"), Map.entry("h", "text/x-c"), Map.entry("cpp", "text/x-c++"),
            Map.entry("cs", "text/plain"), Map.entry("sh", "text/x-shellscript"));

    private Attachments() {
    }

    public record Item(Path abs, String name) {
    }

    public record Failure(String name, String error) {
    }

    /** What an upload produced: the stored files and what could not be attached. */
    public record Result(List<CorvinClient.Stored> files, List<Failure> failed) {
        public JsonArray filesJson() {
            JsonArray a = new JsonArray();
            files.forEach(f -> a.add(f.toJson()));
            return a;
        }

        public JsonArray failedJson() {
            JsonArray a = new JsonArray();
            for (Failure f : failed) {
                JsonObject o = new JsonObject();
                o.addProperty("name", f.name());
                o.addProperty("error", f.error());
                a.add(o);
            }
            return a;
        }
    }

    public static String mimeFor(String name) {
        String n = name == null ? "" : name.toLowerCase(Locale.ROOT);
        String ext = n.contains(".") ? n.substring(n.lastIndexOf('.') + 1) : n;
        return MIME.getOrDefault(ext, "application/octet-stream");
    }

    /** One name for the console: the directory parts joined with "__". */
    public static String flatten(List<String> parts) {
        List<String> keep = new ArrayList<>();
        for (String p : parts) {
            if (p != null && !p.isEmpty()) {
                keep.add(p);
            }
        }
        return String.join("__", keep);
    }

    /**
     * A file inside an attached FOLDER that is left out because it typically holds secrets. Case-insensitive: {@code .env},
     * {@code .env.*} (not .env.example/.sample/.template), .npmrc, .pypirc, .netrc, .pgpass, SSH private keys (id_rsa*, id_dsa*,
     * id_ecdsa*, id_ed25519*, but not *.pub), *.pem, *.key, *.p12, *.pfx, *.keystore, *.jks, credentials.json, service-account*.json,
     * .envrc, .git-credentials, .vault-token, application_default_credentials.json, .htpasswd, .dev.vars, kubeconfig, secrets.yaml/.yml,
     * *.tfvars(.json), *.tfstate(.backup), *.ppk, *.kdbx. The same list as vscode/src/attachments.js and the webview (tests/secret-rule.json).
     * A file the person picked one by one is theirs to send and is never checked.
     */
    public static boolean isSecretFile(String name) {
        if (name == null) {
            return false;
        }
        String n = name.toLowerCase(Locale.ROOT);
        if (n.equals(".env") || (n.startsWith(".env.") && !ENV_EXAMPLES.contains(n))) {
            return true;
        }
        if (SECRET_NAMES.contains(n)) {
            return true;
        }
        for (String k : KEY_PREFIXES) {
            if (n.startsWith(k) && !n.endsWith(".pub")) {
                return true;
            }
        }
        for (String e : SECRET_EXTENSIONS) {
            if (n.endsWith(e)) {
                return true;
            }
        }
        return n.startsWith("service-account") && n.endsWith(".json");
    }

    /** A folder inside an attached FOLDER that is left out whole (.ssh, .gnupg, .aws, .azure, .kube, .docker; case-insensitive). */
    public static boolean isSecretDir(String name) {
        return name != null && SECRET_DIRS.contains(name.toLowerCase(Locale.ROOT));
    }

    /** Whether a path (its folder names from the top) runs through a secret folder: one of SECRET_DIRS, or {@code gh} right below {@code .config}. */
    public static boolean isSecretPath(List<String> parts) {
        String prev = "";
        for (String part : parts) {
            String n = part == null ? "" : part.toLowerCase(Locale.ROOT);
            if (isSecretDir(n) || (n.equals("gh") && prev.equals(".config"))) {
                return true;
            }
            prev = n;
        }
        return false;
    }

    private static List<String> segments(Path p) {
        List<String> out = new ArrayList<>();
        for (Path part : p.toAbsolutePath().normalize()) {
            out.add(part.toString());
        }
        return out;
    }

    /** The number of names a file has on disk where the platform reports it (unix:nlink); 1 where it does not. */
    private static int links(Path p) {
        try {
            Object n = Files.getAttribute(p, "unix:nlink", LinkOption.NOFOLLOW_LINKS);
            return n instanceof Number x ? x.intValue() : 1;
        } catch (UnsupportedOperationException | IllegalArgumentException | IOException | SecurityException e) {
            return 1;
        }
    }

    /**
     * Whether a drag over the chat may go on: files (the view reads and uploads a drop itself), never a link, a text or an HTML fragment
     * (the page would treat it as nothing, or the browser as a navigation).
     */
    public static boolean dragAllowed(boolean isFile, int fileNames) {
        return isFile || fileNames > 0;
    }

    private static String top(Path root) {
        Path n = root.toAbsolutePath().normalize().getFileName();
        return n == null ? "folder" : n.toString();
    }

    /** What a collection of picked paths came to. */
    public record Collected(List<Item> items, List<Failure> skipped, boolean truncated) {
    }

    private static final class Walk {
        final List<Item> files = new ArrayList<>();
        final List<Failure> skipped = new ArrayList<>();
        boolean truncated;
        final int max;

        Walk(int max) {
            this.max = max;
        }
    }

    private static void visit(Walk w, Path dir, List<String> rel, String top) {
        List<Path> entries = new ArrayList<>();
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(dir)) {
            ds.forEach(entries::add);
        } catch (IOException | RuntimeException e) {
            List<String> parts = new ArrayList<>(List.of(top));
            parts.addAll(rel);
            w.skipped.add(new Failure(flatten(parts), "cannot be read"));
            return;
        }
        entries.sort(Comparator.comparing(p -> p.getFileName().toString()));
        for (Path e : entries) {
            if (w.files.size() >= w.max) {
                w.truncated = true;
                return;
            }
            String name = e.getFileName().toString();
            BasicFileAttributes at;
            try {
                at = Files.readAttributes(e, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            } catch (IOException | RuntimeException x) {
                continue;
            }
            if (at.isSymbolicLink()) {
                continue;
            }
            List<String> parts = new ArrayList<>(List.of(top));
            parts.addAll(rel);
            parts.add(name);
            if (at.isDirectory()) {
                if (isSecretPath(parts)) {
                    w.skipped.add(new Failure(String.join("/", parts) + "/", SECRET_SKIPPED));
                } else if (!SKIP_DIRS.contains(name)) {
                    List<String> next = new ArrayList<>(rel);
                    next.add(name);
                    visit(w, e, next, top);
                }
            } else if (at.isRegularFile()) {
                if (isSecretFile(name)) {
                    w.skipped.add(new Failure(String.join("/", parts), SECRET_SKIPPED));
                } else if (links(e) > 1) {
                    w.skipped.add(new Failure(String.join("/", parts), HARDLINK_SKIPPED));
                } else {
                    w.files.add(new Item(e, flatten(parts)));
                }
            }
        }
    }

    /** The items for a list of picked paths (files and folders), with what could not be taken. */
    public static Collected collect(List<Path> paths) {
        List<Item> items = new ArrayList<>();
        List<Failure> skipped = new ArrayList<>();
        boolean truncated = false;
        for (Path p : paths) {
            String base = p.getFileName() == null ? p.toString() : p.getFileName().toString();
            BasicFileAttributes at;
            try {
                at = Files.readAttributes(p, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            } catch (java.nio.file.NoSuchFileException e) {
                skipped.add(new Failure(base, "does not exist"));
                continue;
            } catch (IOException | RuntimeException e) {
                skipped.add(new Failure(base, "cannot be read"));
                continue;
            }
            if (at.isSymbolicLink()) {
                skipped.add(new Failure(base, "is a link"));
                continue;
            }
            // every folder on the way to the picked one counts (~/.aws/sso lies inside .aws), not only its own name
            if (at.isDirectory() && isSecretPath(segments(p))) {
                skipped.add(new Failure(top(p) + "/", SECRET_FOLDER_SKIPPED));
            } else if (at.isDirectory()) {
                Walk w = new Walk(MAX_FILES - items.size());
                visit(w, p.toAbsolutePath().normalize(), List.of(), top(p));
                items.addAll(w.files);
                skipped.addAll(w.skipped);
                truncated |= w.truncated;
            } else if (at.isRegularFile()) {
                items.add(new Item(p, base));
            } else {
                skipped.add(new Failure(base, "is not a regular file"));
            }
            if (items.size() >= MAX_FILES) {
                truncated = true;
                break;
            }
        }
        return new Collected(items, skipped, truncated);
    }

    /** Reads one item; throws an exception whose message is shown to the person. */
    static CorvinClient.Upload readItem(Item it) throws IOException {
        BasicFileAttributes at = Files.readAttributes(it.abs(), BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        if (!at.isRegularFile()) {
            throw new IOException("is not a regular file");
        }
        if (at.size() == 0) {
            throw new IOException("is empty");
        }
        if (at.size() > CorvinClient.ATTACH_BYTES) {
            throw new IOException("is larger than " + CorvinClient.ATTACH_BYTES / 1024 / 1024 + " MB");
        }
        return new CorvinClient.Upload(it.name(), Files.readAllBytes(it.abs()), mimeFor(it.name()));
    }

    /**
     * Uploads picked paths in groups of ten (so only ten files are in memory at once). One bad file never stops the others.
     */
    public static Result uploadPaths(CorvinClient client, String sid, List<Path> paths) {
        Collected c = collect(paths);
        List<Failure> failed = new ArrayList<>(c.skipped());
        List<CorvinClient.Stored> stored = new ArrayList<>();
        for (int i = 0; i < c.items().size(); i += BATCH) {
            List<CorvinClient.Upload> read = new ArrayList<>();
            for (Item it : c.items().subList(i, Math.min(c.items().size(), i + BATCH))) {
                try {
                    read.add(readItem(it));
                } catch (IOException | RuntimeException e) {
                    String m = e.getMessage() == null ? "cannot be read" : e.getMessage();
                    failed.add(new Failure(it.name(), e instanceof java.nio.file.NoSuchFileException ? "does not exist" : m.startsWith("is ") ? m : "cannot be read"));
                }
            }
            if (read.isEmpty()) {
                continue;
            }
            try {
                stored.addAll(client.uploadAttachments(sid, read));
            } catch (CorvinClient.CorvinException e) {
                for (CorvinClient.Upload u : read) {
                    failed.add(new Failure(u.name(), e.getMessage()));
                }
            }
        }
        if (c.truncated()) {
            failed.add(new Failure("folder", "only the first " + MAX_FILES + " files were attached"));
        }
        return new Result(stored, failed);
    }

    /** The {@code attached} message: exactly one per pick or drop; {@code sid} is the chat the files went into. */
    public static JsonObject attachedMessage(JsonArray files, JsonArray failed, String sid) {
        JsonObject o = new JsonObject();
        o.addProperty("type", "attached");
        o.add("files", files);
        o.add("failed", failed);
        o.addProperty("sid", sid);
        return o;
    }

    /** Files the view read itself (a drop, a pasted image): items to upload, and the empty ones reported one by one. */
    public record Dropped(List<CorvinClient.Upload> items, JsonArray failed) {
    }

    /** The longest base64 text one dropped file may have (about 22 MB of data; the view sends at most 20 MB a file). */
    public static final int MAX_B64 = 30_000_000;

    /**
     * Files the view read itself. Nothing is dropped in silence: a file that is too large, not valid base64, empty or without a name,
     * or beyond the console's ten files per request, comes back as a {@code failed} entry with its reason.
     */
    public static Dropped fromData(JsonElement files) {
        List<CorvinClient.Upload> items = new ArrayList<>();
        JsonArray failed = new JsonArray();
        if (files != null && files.isJsonArray()) {
            for (JsonElement e : files.getAsJsonArray()) {
                if (!e.isJsonObject()) {
                    continue;           // not a file at all
                }
                JsonObject f = e.getAsJsonObject();
                String name = text(f, "name", 200);
                String shown = name.isEmpty() ? "(a file without a name)" : name;
                if (items.size() >= CorvinClient.ATTACH_FILES) {
                    if (failed.size() < MAX_FILES) {
                        failed.add(failure(shown, "was not attached: at most " + CorvinClient.ATTACH_FILES + " files at once"));
                    }
                    continue;
                }
                JsonElement raw = f.get("b64");
                boolean isText = raw != null && raw.isJsonPrimitive() && raw.getAsJsonPrimitive().isString();
                if (isText && raw.getAsString().length() > MAX_B64) {
                    failed.add(failure(shown, DROP_TOO_LARGE));
                    continue;
                }
                if (name.isEmpty()) {
                    failed.add(failure(shown, "has no name"));
                    continue;
                }
                if (!isText) {
                    failed.add(failure(name, "could not be read"));
                    continue;
                }
                byte[] data;
                try {
                    data = java.util.Base64.getDecoder().decode(raw.getAsString());
                } catch (IllegalArgumentException bad) {
                    failed.add(failure(name, "could not be read (the data was damaged on the way)"));
                    continue;
                }
                if (data.length == 0) {
                    // one empty file must not fail the whole group (the console refuses an empty upload for all of them)
                    failed.add(failure(name, "is empty"));
                } else {
                    items.add(new CorvinClient.Upload(name, data, text(f, "mime", 100)));
                }
            }
        }
        return new Dropped(items, failed);
    }

    private static JsonObject failure(String name, String error) {
        JsonObject o = new JsonObject();
        o.addProperty("name", name);
        o.addProperty("error", error);
        return o;
    }

    private static String text(JsonObject o, String key, int max) {
        JsonElement e = o.get(key);
        if (e == null || !e.isJsonPrimitive() || !e.getAsJsonPrimitive().isString()) {
            return "";
        }
        String s = e.getAsString();
        return s.length() > max ? s.substring(0, max) : s;
    }
}
