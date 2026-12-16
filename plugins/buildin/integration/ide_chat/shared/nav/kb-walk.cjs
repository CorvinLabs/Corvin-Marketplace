// The files of a folder as the editor's knowledge-base navigation sees them - ONE definition for both hosts (Java twin: KbWalk.java),
// review 2026-12-16 round 12: no own .gitignore engine any more.
//
// (a) A trusted window, a git work tree and a working git: git lists the files itself -
//       git --literal-pathspecs -c core.fsmonitor=false -c core.hooksPath=<null device> -c core.untrackedCache=false
//           ls-files -z --cached --others --exclude-standard -- <prefix>
//     run without a shell, cwd = the folder, GIT_* variables removed, GIT_OPTIONAL_LOCKS=0, GIT_TERMINAL_PROMPT=0, at most GIT_TIMEOUT_MS
//     and GIT_MAX_BYTES of output. That is exactly git's view: tracked files (also tracked-but-ignored ones), untracked files that no
//     .gitignore, .git/info/exclude or global excludes file ignores. Why no repository-controlled program runs: ls-files reads the index
//     and the folders; the one program it could start is the fsmonitor hook (core.fsmonitor), which the command line switches off (a -c
//     setting outranks every config file); it runs no hooks (and hooksPath points at nothing), no clean/smudge filters, textconv or diff
//     drivers (it never reads file contents), no credential helper or ssh (no remote). tests/kb-nav-walk.test.mjs and KbWalkE2E plant
//     core.fsmonitor in a repository and check that it never ran.
// (b) Otherwise (Restricted Mode / untrusted project, not a work tree, git missing, failed or timed out): a plain walk that skips only
//     the never-source folders of walk-skip.json, parses no .gitignore, and is labelled `mode: "walk"` ("may include ignored files").
//     A start folder whose path holds a link, or that is no folder, gives an empty list; a start inside a skip-list folder is reported
//     (`startSkipped`). Folder links are never followed. At most MAX_ENTRIES entries are looked at (then `capped`).
// Both: at most `max` files (then `capped`); the cancellation token is read before every entry and the walk yields every YIELD_EVERY.
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

let SKIP;
try {
  SKIP = require("./kb-walk-skip.json");                       // vscode/lib/ (copied there by scripts/build.mjs)
} catch {
  SKIP = require("./walk-skip.json");                          // shared/nav/ (the source, for the Node tests)
}
const SKIP_NAMES = new Set(SKIP.names);
const SKIP_PATHS = new Set(SKIP.paths);

const GIT_TIMEOUT_MS = 5000;
const GIT_MAX_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 200000;           // the plain walk: folder entries looked at in all
const MAX_DEPTH = 32;
const YIELD_EVERY = 64;

const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";

/** The arguments of the git call (exported so both hosts' tests can pin them). */
function gitArgs(prefix) {
  return ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", `core.hooksPath=${NULL_DEVICE}`, "-c", "core.untrackedCache=false",
    "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", prefix || "."];
}

function gitEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v;
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

/** git's file list below root/prefix, or null when git cannot answer (not a work tree, missing, failed, timed out). */
function gitList(root, prefix, opts = {}) {
  return new Promise((resolve) => {
    let child;
    let sub = null;
    try {
      child = execFile(opts.gitBin || "git", gitArgs(prefix), {
        cwd: root, env: gitEnv(), timeout: opts.timeout ?? GIT_TIMEOUT_MS, maxBuffer: opts.maxBytes ?? GIT_MAX_BYTES, windowsHide: true,
        encoding: "buffer",
      }, (err, stdout) => {
        if (sub) sub.dispose();
        const over = err && err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        if (err && !over) return resolve(null);
        const parts = Buffer.from(stdout || []).toString("utf8").split("\0");
        if (over || parts[parts.length - 1] !== "") parts.pop();   // an output cut mid-name: drop the partial name
        resolve({ files: [...new Set(parts.filter(Boolean))], over: !!over });
      });
    } catch { resolve(null); return; }
    sub = opts.token && opts.token.onCancellationRequested ? opts.token.onCancellationRequested(() => { try { child.kill(); } catch { /* gone */ } }) : null;
  });
}

function skipDir(relSegs) {
  return SKIP_NAMES.has(relSegs[relSegs.length - 1]) || SKIP_PATHS.has(relSegs.join("/"));
}

/** The plain walk (b). */
async function plainWalk(root, startRel, opts = {}) {
  const max = opts.max ?? 2000;
  const token = opts.token;
  const out = { files: [], capped: false, cancelled: false, mode: "walk", startSkipped: false };
  const start = String(startRel || "").split("/").filter(Boolean);
  for (let d = 1; d <= start.length; d++) {
    const segs = start.slice(0, d);
    if (skipDir(segs)) { out.startSkipped = true; return out; }
    try {
      const st = await fs.promises.lstat(path.join(root, ...segs));
      if (!st.isDirectory() || st.isSymbolicLink()) return out;   // a link or a file on the way: nothing below it is listed
    } catch { return out; }
  }
  let entries = 0;
  let stop = false;
  const visit = async (segs, depth) => {
    let list;
    try { list = await fs.promises.readdir(path.join(root, ...segs), { withFileTypes: true }); } catch { return; }
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of list) {
      if (stop) return;
      if (token && token.isCancellationRequested) { out.cancelled = true; stop = true; return; }
      if (++entries % YIELD_EVERY === 0) await new Promise((r) => setImmediate(r));
      if (entries > MAX_ENTRIES) { out.capped = true; stop = true; return; }
      const child = [...segs, e.name];
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && !skipDir(child)) await visit(child, depth + 1);
      } else {
        let isFile = e.isFile();
        if (e.isSymbolicLink()) { try { isFile = (await fs.promises.stat(path.join(root, ...child))).isFile(); } catch { isFile = false; } }
        if (!isFile) continue;                                  // a folder link is never followed
        if (out.files.length >= max) { out.capped = true; stop = true; return; }
        out.files.push(child.join("/"));
      }
    }
  };
  await visit(start, 0);
  return out;
}

/**
 * The files below root/startRel ("/"-separated, relative to root): {files, capped, cancelled, mode: "git" | "walk", startSkipped}.
 * opts: max, token, trusted (git only when true), gitBin.
 */
async function listFiles(root, startRel, opts = {}) {
  const max = opts.max ?? 2000;
  if (opts.trusted) {
    const g = await gitList(root, String(startRel || ""), opts);
    if (opts.token && opts.token.isCancellationRequested) return { files: [], capped: false, cancelled: true, mode: "git", startSkipped: false };
    if (g) return { files: g.files.slice(0, max), capped: g.over || g.files.length > max, cancelled: false, mode: "git", startSkipped: false };
  }
  return plainWalk(root, startRel, opts);
}

module.exports = { listFiles, plainWalk, gitList, gitArgs, SKIP, MAX_ENTRIES, GIT_TIMEOUT_MS, GIT_MAX_BYTES };
