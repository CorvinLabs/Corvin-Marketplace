// What "the same file" means across Linux, macOS, Windows, WSL and remote windows (docs/ADR-0014). Pure: no `vscode` import, the file
// system is injected, so the node tests drive every rule on every platform from one catalogue (tests/kb-nav-pathid-cases.json).
//   realpath(p, fsx)                  the true path (native on Windows: real casing, 8.3 names expanded), `\\?\` stripped
//   normaliseRel(p)                   a repository-relative path: `/`, NFC, no `.`/`..`, no trailing `/` - or {refused}
//   windowsProblem(rel)               a Windows-only hazard in a name (reserved device, trailing dot/space, stream) or null
//   probeCaseInsensitive(root, fsx)   whether the volume of `root` compares names without case (probed, never guessed from the OS)
//   foldKey(rel, insensitive)         the comparison key of a repository-relative path
//   chooseRepo(facts)                 the repository identity of a folder, by a fixed order, with how sure it is
//   readMarker(dir, fsx)              the repository name a committed `.corvin-repo` file gives
//   parseRenames(text) / followRenames(pairs, rel)   where git moved a file to
"use strict";

const fs = require("node:fs");
const cp = require("node:child_process");
const A = require("./anchors");

/** The marker file a repository may commit to name itself (no remote, a fork, a mirror). */
const MARKER_FILE = ".corvin-repo";
const MARKER_MAX = 256;

// ---- real path --------------------------------------------------------------------------------------------------------------------

/** `\\?\C:\x` -> `C:\x`, `\\?\UNC\host\share\x` -> `\\host\share\x`; anything else unchanged. */
function stripExtended(p) {
  if (typeof p !== "string") return p;
  if (/^\\\\\?\\UNC\\/i.test(p)) return `\\\\${p.slice(8)}`;
  if (/^\\\\\?\\[A-Za-z]:/.test(p)) return p.slice(4);
  return p;
}

/**
 * The true path of an existing file or folder: the platform's native resolver (on Windows it returns the spelling stored on disk and
 * expands 8.3 short names), falling back to the plain one, and the input unchanged when the path does not exist. Never throws.
 */
function realpath(p, fsx = fs) {
  try {
    const native = fsx.realpathSync && fsx.realpathSync.native;
    return stripExtended(native ? native(p) : fsx.realpathSync(p));
  } catch {
    try { return stripExtended(fsx.realpathSync(p)); } catch { return stripExtended(p); }
  }
}

// ---- repository-relative paths ----------------------------------------------------------------------------------------------------

/** `a\b/./c//d/` -> `a/b/c/d` in Unicode form C; {refused: "empty"|"nul"|"absolute"|"parent"} for what must never reach the file system. */
function normaliseRel(p) {
  if (typeof p !== "string" || !p) return { refused: "empty" };
  if (p.includes("\0")) return { refused: "nul" };
  let v = p.replace(/\\/g, "/").normalize("NFC");
  if (/^[/~]/.test(v) || /^[A-Za-z]:/.test(v)) return { refused: "absolute" };
  const parts = [];
  for (const part of v.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return { refused: "parent" };
    parts.push(part);
  }
  if (!parts.length) return { refused: "empty" };
  return { rel: parts.join("/") };
}

const WIN_RESERVED = /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\..*)?$/i;

/**
 * Names Windows treats specially: a reserved device name (also with an extension: `nul.txt`), a name ending in a dot or a space (the
 * file system drops it, so it names ANOTHER file), an alternate data stream (`a.txt:stream`). Returns the reason or null. Asked only for
 * a Windows host (a Linux repository may hold a file called `con`).
 */
function windowsProblem(rel) {
  if (typeof rel !== "string") return "empty";
  for (const part of rel.replace(/\\/g, "/").split("/")) {
    if (!part) continue;
    if (part.includes(":")) return "stream";
    if (/[. ]$/.test(part)) return "trailing_dot_or_space";
    if (WIN_RESERVED.test(part)) return "reserved_name";
  }
  return null;
}

// ---- case folding by volume -------------------------------------------------------------------------------------------------------

/** Every letter's case swapped (`/Home/Me/Repo` -> `/hOME/mE/rEPO`); the same string when it has no cased letter. */
function swapCase(s) {
  let out = "";
  for (const ch of s) {
    const lo = ch.toLowerCase();
    const up = ch.toUpperCase();
    out += ch === lo ? (up.length === ch.length ? up : ch) : (lo.length === ch.length ? lo : ch);
  }
  return out;
}

/**
 * Does the volume holding `root` compare names without case? Probed: stat the root, stat the same path with its case swapped, and call it
 * insensitive only when the second exists and is the SAME file (device and inode). The operating system is no proxy: a case-sensitive
 * APFS volume, a case-insensitive directory on ext4, WSL working on /mnt/c and per-directory case sensitivity on NTFS all differ from it.
 * Returns null when the root's path has no cased letter to swap (the caller then keeps the exact comparison).
 */
function probeCaseInsensitive(root, fsx = fs) {
  if (typeof root !== "string" || !root) return null;
  const swapped = swapCase(root);
  if (swapped === root) return null;
  let a;
  try { a = fsx.statSync(root); } catch { return null; }
  let b;
  try { b = fsx.statSync(swapped); } catch { return false; }
  // a file system that reports no inode (ino 0) cannot tell two files from one: only then fall back to "it resolved"
  if (!a.ino || !b.ino) return a.ino === b.ino && a.dev === b.dev;
  return a.dev === b.dev && a.ino === b.ino;
}

/** The comparison key of a repository-relative path: Unicode form C, lower-cased when the volume is case-insensitive. */
function foldKey(rel, insensitive) {
  const n = typeof rel === "string" ? rel.normalize("NFC") : "";
  return insensitive === true ? n.toLowerCase() : n;
}

// ---- repository identity ----------------------------------------------------------------------------------------------------------

/**
 * One line from a committed `.corvin-repo` file: the repository's name. Only a small regular file counts (no symlink, no device), the
 * first line, a name the anchor index could also have (A.REPO_NAME_RE). null otherwise.
 */
function readMarker(dir, fsx = fs) {
  try {
    const f = `${String(dir).replace(/[\\/]+$/, "")}/${MARKER_FILE}`;
    const st = fsx.lstatSync(f);
    if (!st.isFile() || st.size === 0 || st.size > MARKER_MAX) return null;
    const first = String(fsx.readFileSync(f, "utf8")).split(/\r?\n/)[0].trim();
    return A.REPO_NAME_RE.test(first) ? first : null;
  } catch {
    return null;
  }
}

/**
 * The repository a checkout folder is, by a fixed order (docs/ADR-0014 decision 4), with how sure the answer is:
 *   1. "remote"       one of the folder's remotes (any, not only origin; https and ssh spellings equal) is a remote of a map entry
 *   2. "marker"       the repository names itself in a committed `.corvin-repo`
 *   3. "remote-name"  the last segment of a remote is a map entry's name
 *   4. "folder-name"  the folder's own name is a map entry's name - a guess
 *   5. "pick"         the person's remembered choice
 *   6. "source"       Corvin's own source checkout
 * facts: {names: [{name, remotes}], remotes: [url], marker, folderName, pick, corvinSource: name|null}. Returns {name, source, verified}
 * or null; `verified` is false only for the guess (4), so the card can say the identity was guessed.
 */
function chooseRepo(facts) {
  const f = facts || {};
  const names = Array.isArray(f.names) ? f.names : [];
  const remotes = (Array.isArray(f.remotes) ? f.remotes : []).map((u) => A.normaliseRemote(u)).filter(Boolean).map((r) => r.toLowerCase());
  for (const r of remotes) {
    const e = names.find((n) => (n.remotes || []).some((x) => ((A.normaliseRemote(x) || String(x)).toLowerCase()) === r));
    if (e) return { name: e.name, source: "remote", verified: true };
  }
  if (typeof f.marker === "string" && A.REPO_NAME_RE.test(f.marker)) return { name: f.marker, source: "marker", verified: true };
  for (const r of remotes) {
    const last = r.split("/").pop();
    const e = names.find((n) => n.name.toLowerCase() === last);
    if (e) return { name: e.name, source: "remote-name", verified: true };
  }
  const base = String(f.folderName || "").toLowerCase();
  const byFolder = base && names.find((n) => n.name.toLowerCase() === base);
  if (byFolder) return { name: byFolder.name, source: "folder-name", verified: false };
  if (typeof f.pick === "string" && A.REPO_NAME_RE.test(f.pick)) return { name: f.pick, source: "pick", verified: true };
  if (typeof f.corvinSource === "string" && f.corvinSource) return { name: f.corvinSource, source: "source", verified: true };
  return null;
}

// ---- moved files ------------------------------------------------------------------------------------------------------------------

/**
 * `git log --diff-filter=R -M --name-status --format=` output -> [[old, new], ...], newest first. Quoted names (a path git had to escape)
 * are skipped, never guessed at.
 */
function parseRenames(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^R\d*\t([^\t]+)\t([^\t]+)$/.exec(line);
    if (!m || m[1].startsWith('"') || m[2].startsWith('"')) continue;
    out.push([m[1], m[2]]);
  }
  return out;
}

/**
 * Where `rel` went: pairs are newest first, so the chain is followed from the oldest to the newest (a file moved twice ends at its latest
 * name). At most `max` hops; a cycle ends the chain. null when nothing moved it.
 */
function followRenames(pairs, rel, max = 8) {
  let cur = rel;
  let hops = 0;
  const seen = new Set([cur]);
  for (;;) {
    let next = null;
    for (const [from, to] of pairs) {
      if (from === cur) { next = to; break; }      // the newest rename away from `cur` that is still ahead of it: pairs are newest first
    }
    if (next === null || seen.has(next) || hops >= max) break;
    seen.add(next);
    cur = next;
    hops++;
  }
  return cur === rel ? null : cur;
}

/** git's environment with every GIT_* variable dropped (no hook, config or dir injected from outside) and no prompt, no lazy fetch. */
function gitEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v;
  env.GIT_NO_LAZY_FETCH = "1";
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

/**
 * Where git moved `rel` to, or null: the renames of the last `limit` commits (`git log --diff-filter=R -M`), followed from `rel` to its newest
 * name. Bounded in time and output; any failure is null (the caller then says nothing is known, never guesses). The caller checks that the
 * answer exists and stays inside its folder. `exec` is injectable for the tests.
 */
function movedTo(gitBin, dir, rel, { exec = cp.execFile, timeoutMs = 4000, limit = 300 } = {}) {
  return new Promise((resolve) => {
    if (!gitBin || !dir || typeof rel !== "string" || !rel) { resolve(null); return; }
    const args = ["-c", "core.quotepath=false", "-C", dir, "log", "--diff-filter=R", "-M", "--name-status", "--format=", "-n", String(limit)];
    try {
      exec(gitBin, args, { timeout: timeoutMs, maxBuffer: 2 << 20, windowsHide: true, env: gitEnv() }, (err, out) => {
        resolve(err ? null : followRenames(parseRenames(out), rel));
      });
    } catch { resolve(null); }
  });
}

module.exports = { MARKER_FILE, stripExtended, realpath, normaliseRel, windowsProblem, swapCase, probeCaseInsensitive, foldKey, readMarker,
  chooseRepo, parseRenames, followRenames, movedTo, gitEnv };
