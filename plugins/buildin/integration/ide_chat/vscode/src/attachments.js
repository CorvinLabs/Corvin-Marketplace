// Files and folders for the chat's attachments (VS Code host). Pure Node, no vscode import, so it runs under `node --test`.
// A folder is flattened into files the way the console's own chat does it: `src/app/main.ts` picked as the folder `src` becomes the
// attachment `src__app__main.ts`. Links are never followed, the usual build folders are skipped, and known secret files are left out (named
// in the result) - inside a folder only: a file the person picks on its own is theirs to send.
"use strict";
const fs = require("fs");
const path = require("path");

const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".idea", ".vscode", ".gradle"]); // same list as the webview
// Secrets a folder attachment never uploads (the JetBrains host and the webview's folder drop apply the same rule; tests/secret-rule.json
// checks all three). Names are compared case-insensitively.
const SECRET_DIRS = new Set([".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker"]);
const SECRET_FILES = new Set([".env", ".npmrc", ".pypirc", ".netrc", ".pgpass", "credentials.json", ".envrc", ".git-credentials", ".vault-token",
  "application_default_credentials.json", ".htpasswd", ".dev.vars", "kubeconfig", "secrets.yaml", "secrets.yml"]);
const ENV_EXAMPLES = new Set([".env.example", ".env.sample", ".env.template"]);
const SECRET_EXT = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".tfvars", ".tfvars.json", ".tfstate", ".tfstate.backup", ".ppk", ".kdbx"];
const SECRET_LEFT_OUT = "left out: may hold a secret (attach it on its own if you mean to send it)";
// A secret folder (.ssh, .aws, ...) the person attached AS the folder: the folder rule holds for it too, nothing in it is sent.
const SECRET_FOLDER_LEFT_OUT = "left out: a folder that holds secrets is never sent as a whole (attach single files from it if you mean to send them)";
/** True for a file name that typically holds credentials or a private key. */
function isSecretName(name) {
  const n = String(name).toLowerCase();
  if (SECRET_FILES.has(n)) return true;
  if (n.startsWith(".env.") && !ENV_EXAMPLES.has(n)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(n) && !n.endsWith(".pub")) return true;
  if (SECRET_EXT.some((e) => n.endsWith(e))) return true;
  return /^service-account.*\.json$/.test(n);
}
/** True for a folder (below the picked one) that holds credentials: its contents are never walked. */
function isSecretDir(name) { return SECRET_DIRS.has(String(name).toLowerCase()); }
/** True when a path (its folder names from the top) runs through a secret folder: one of SECRET_DIRS, or `gh` right below `.config`. */
function isSecretPath(parts) {
  const p = [...parts].map((x) => String(x).toLowerCase());
  return p.some((n, i) => isSecretDir(n) || (n === "gh" && p[i - 1] === ".config"));
}
// A file with more than one name on disk (a hard link) may be a secret under an innocent name: left out of a folder as well.
const HARDLINK_LEFT_OUT = "left out: a hard link (the same file may be a secret under another name; attach it on its own if you mean to send it)";
const MAX_FILES = 200;
const MAX_BYTES = 50 * 1024 * 1024;
const BATCH = 10;

const MIME = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  pdf: "application/pdf", json: "application/json", csv: "text/csv", html: "text/html", htm: "text/html", md: "text/markdown",
  txt: "text/plain", log: "text/plain", xml: "application/xml", yaml: "text/yaml", yml: "text/yaml", toml: "text/plain",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  zip: "application/zip", gz: "application/gzip", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  py: "text/x-python", js: "text/javascript", mjs: "text/javascript", ts: "text/plain", tsx: "text/plain", java: "text/x-java", kt: "text/plain",
  go: "text/plain", rs: "text/plain", c: "text/x-c", h: "text/x-c", cpp: "text/x-c++", cs: "text/plain", sh: "text/x-shellscript",
};
function mimeFor(name) {
  const ext = String(name).toLowerCase().split(".").pop();
  return MIME[ext] || "application/octet-stream";
}

/** One name for the console: the directory parts joined with "__". */
function flatten(parts) {
  return parts.filter(Boolean).join("__");
}

/**
 * Every file below `root` as {abs, name}, in a stable order. `name` starts with the folder's own name. Symbolic links and the
 * skipped folders are left out; the walk stops at `maxFiles` and reports it.
 */
function walkFolder(root, { maxFiles = MAX_FILES } = {}) {
  const top = path.basename(path.resolve(root));
  const files = [];
  const skipped = [];
  let truncated = false;
  const visit = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { skipped.push({ name: flatten([top, ...rel]), error: e.code || "unreadable" }); return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (files.length >= maxFiles) { truncated = true; return; }
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (isSecretPath([top, ...rel, e.name])) skipped.push({ name: flatten([top, ...rel, e.name]), error: SECRET_LEFT_OUT });
        else if (!SKIP_DIRS.has(e.name)) visit(path.join(dir, e.name), [...rel, e.name]);
      } else if (e.isFile()) {
        if (isSecretName(e.name)) { skipped.push({ name: flatten([top, ...rel, e.name]), error: SECRET_LEFT_OUT }); continue; }
        let links = 1;
        try { links = fs.lstatSync(path.join(dir, e.name)).nlink; } catch { /* gone meanwhile: the read reports it */ }
        if (links > 1) { skipped.push({ name: flatten([top, ...rel, e.name]), error: HARDLINK_LEFT_OUT }); continue; }
        files.push({ abs: path.join(dir, e.name), name: flatten([top, ...rel, e.name]) });
      }
    }
  };
  // every folder on the way to the picked one counts (~/.aws/sso lies inside .aws), not only its own name
  if (isSecretPath(path.resolve(root).split(/[\\/]+/).filter(Boolean))) {
    skipped.push({ name: top, error: SECRET_FOLDER_LEFT_OUT });
    return { files, skipped, truncated };
  }
  visit(path.resolve(root), []);
  return { files, skipped, truncated };
}

/** The items {abs, name} for a list of picked paths (files and folders), with what could not be taken. */
function collect(paths) {
  const items = [];
  const skipped = [];
  let truncated = false;
  for (const p of paths) {
    let st;
    try { st = fs.lstatSync(p); } catch (e) { skipped.push({ name: path.basename(String(p)), error: e.code === "ENOENT" ? "does not exist" : "cannot be read" }); continue; }
    if (st.isSymbolicLink()) { skipped.push({ name: path.basename(p), error: "is a link" }); continue; }
    if (st.isDirectory()) {
      const w = walkFolder(p, { maxFiles: MAX_FILES - items.length });
      items.push(...w.files);
      skipped.push(...w.skipped);
      if (w.truncated) truncated = true;
    } else if (st.isFile()) {
      items.push({ abs: p, name: path.basename(p) });
    } else {
      skipped.push({ name: path.basename(p), error: "is not a regular file" });
    }
    if (items.length >= MAX_FILES) { truncated = true; break; }
  }
  return { items, skipped, truncated };
}

/** Reads one item into {name, data, mime}; throws an Error whose message is shown to the person. */
function readItem(item) {
  const st = fs.lstatSync(item.abs);
  if (!st.isFile()) throw new Error("is not a regular file");
  if (st.size === 0) throw new Error("is empty");
  if (st.size > MAX_BYTES) throw new Error(`is larger than ${MAX_BYTES / 1024 / 1024} MB`);
  return { name: item.name, data: new Uint8Array(fs.readFileSync(item.abs)), mime: mimeFor(item.name) };
}

/**
 * Uploads picked paths through `client.uploadAttachments(sid, files)` in groups of ten (so only ten files are in memory at once).
 * Returns {files: [{name,size,mime,path}], failed: [{name,error}]}; one bad file never stops the others.
 */
async function uploadPaths(client, sid, paths) {
  const { items, skipped, truncated } = collect(paths);
  const failed = [...skipped];
  const stored = [];
  for (let i = 0; i < items.length; i += BATCH) {
    const read = [];
    for (const it of items.slice(i, i + BATCH)) {
      try { read.push(readItem(it)); } catch (e) { failed.push({ name: it.name, error: e.message }); }
    }
    if (!read.length) continue;
    try {
      stored.push(...(await client.uploadAttachments(sid, read)));
    } catch (e) {
      for (const r of read) failed.push({ name: r.name, error: e.message });
    }
  }
  if (truncated) failed.push({ name: "folder", error: `only the first ${MAX_FILES} files were attached` });
  return { files: stored, failed };
}

/**
 * The file name offered in the Save dialog of a chat file: the name the view gives, else the last part of its path, else "file". The same
 * rule as ProjectPaths.saveName in the JetBrains host (tests/save-name.json): separators, Windows' reserved characters, control and
 * invisible ones become "_"; the name is trimmed and cut to 120 characters; trailing dots and spaces go (Windows drops them silently);
 * a name Windows reserves for a device (CON, PRN, AUX, NUL, COM1-9, LPT1-9, with or without an extension) gets a "_" in front; a name
 * of dots only becomes "file". Applied on every system, so a saved file opens on any other.
 */
function saveName(name, p) {
  const raw = name || String(p || "").split("/").pop() || "file";
  let safe = raw.replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/g, "_").trim().slice(0, 120).replace(/[. ]+$/, "");
  if (/^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\.|$)/i.test(safe)) safe = "_" + safe;
  return !safe || /^\.+$/.test(safe) ? "file" : safe;
}

module.exports = { saveName, walkFolder, collect, readItem, uploadPaths, mimeFor, flatten, isSecretName, isSecretDir, isSecretPath, SECRET_LEFT_OUT, SECRET_FOLDER_LEFT_OUT, HARDLINK_LEFT_OUT, MAX_FILES, MAX_BYTES, SKIP_DIRS };
