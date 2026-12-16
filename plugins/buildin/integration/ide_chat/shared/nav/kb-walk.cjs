// The files of a folder as the editor's knowledge-base navigation sees them - ONE definition for both hosts (Java twin: KbWalk.java),
// review 2026-12-16 round 12: no own .gitignore engine any more.
//
// (a) A trusted window, a git work tree and a working git: git lists the files itself -
//       git --literal-pathspecs -c core.fsmonitor=false -c core.hooksPath=<null device> -c core.untrackedCache=false
//           -c protocol.allow=never ls-files -z --stage --cached --others --exclude-standard -- <prefix>
//     run without a shell, cwd = the folder, GIT_* variables removed, GIT_NO_LAZY_FETCH=1, GIT_OPTIONAL_LOCKS=0, GIT_TERMINAL_PROMPT=0, at
//     most GIT_TIMEOUT_MS (then the whole process tree is killed) and GIT_MAX_BYTES of output. That is git's view: tracked files (also
//     tracked-but-ignored ones) and untracked files no .gitignore, .git/info/exclude or global excludes file ignores. A submodule (a
//     gitlink, mode 160000) or a nested repository is listed the same way from its own work tree (at most MAX_NESTING deep); one that is
//     not checked out is walked plainly (and the list is labelled). Names git reports that are absolute, hold a `..` segment, a
//     backslash or a drive prefix are dropped (a hand-made .git/index can name anything).
//     What is guaranteed, and how: the git executable is resolved from PATH as an absolute path outside the workspace folders (never the
//     current directory) - resolveGit(); ls-files reads the index and the folders and runs no hooks, filters, textconv or diff drivers;
//     the programs a repository can still name are the fsmonitor hook (switched off by -c, which outranks every config file) and, in a
//     partial clone, a lazy fetch of a missing .gitignore blob through the repository's transport (upload-pack, ssh command, credential
//     helper) - switched off twice: GIT_NO_LAZY_FETCH=1 and protocol.allow=never (no transport at all). Not guaranteed: anything the git
//     binary itself does; config files the repository includes are read (as data). tests/kb-nav-walk.test.mjs and KbWalkE2E plant
//     core.fsmonitor and a promisor remote (file:// upload-pack and ssh variants) and check that none of them ran.
// (b) Otherwise (Restricted Mode / untrusted project, not a work tree, git missing, failed or timed out): a plain walk that skips only
//     the never-source folders of walk-skip.json, parses no .gitignore, and is labelled `mode: "walk"` ("may include ignored files").
//     A start folder whose path holds a link, or that is no folder, gives an empty list; a start inside a skip-list folder is reported
//     (`startSkipped`). Folder links are never followed. At most MAX_ENTRIES entries are looked at (then `capped`).
// Both: at most `max` files (then `capped`); the cancellation token is read before every entry and the walk yields every YIELD_EVERY.
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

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

const MAX_NESTING = 3;                 // submodules / nested repositories listed from their own work trees, this deep

/** The arguments of the git call (exported so both hosts' tests can pin them). */
function gitArgs(prefix) {
  return ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", `core.hooksPath=${NULL_DEVICE}`, "-c", "core.untrackedCache=false",
    "-c", "protocol.allow=never", "ls-files", "-z", "--stage", "--cached", "--others", "--exclude-standard", "--", prefix || "."];
}

function gitEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v;
  env.GIT_NO_LAZY_FETCH = "1";
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

function insideAny(p, folders) {
  return folders.some((f) => { const r = path.relative(path.resolve(f), path.resolve(p)); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); });
}

/**
 * The git executable as an absolute path: `preferred` when it is absolute, a file and outside `exclude` (the workspace folders), else
 * the first `git` (Windows: git.exe) on PATH whose folder is absolute and outside `exclude` - never the current directory. null: none.
 */
function resolveGit(exclude = [], preferred = null) {
  const exe = process.platform === "win32" ? "git.exe" : "git";
  const ok = (f) => {
    try {
      if (!path.isAbsolute(f) || insideAny(f, exclude) || !fs.statSync(f).isFile()) return false;
      if (process.platform !== "win32") fs.accessSync(f, fs.constants.X_OK);
      return true;
    } catch { return false; }
  };
  if (preferred && ok(preferred)) return preferred;
  for (const dir of String(process.env.PATH || process.env.Path || "").split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const f = path.join(dir, exe);
    if (ok(f)) return f;
  }
  return null;
}

/** A name git reported that may be used: relative, no `..` or empty segment, no backslash, no drive prefix. */
function safeName(n) {
  return !!n && !n.startsWith("/") && !n.includes("\\") && !/^[A-Za-z]:/.test(n) && !n.split("/").some((g, i, a) => g === ".." || (g === "" && i < a.length - 1));
}

/** Kill a process and everything it started (POSIX: its process group; Windows: taskkill /T). */
function killTree(child) {
  try {
    if (process.platform === "win32") require("child_process").execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
    else process.kill(-child.pid, "SIGKILL");
  } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } }
}

/**
 * git's list below root/prefix: {files, nested, over} - `nested` the gitlinks and nested repositories (listed from their own work trees
 * by listFiles) - or null when git cannot answer (not a work tree, missing, failed, timed out, cancelled).
 */
function gitList(root, prefix, opts = {}) {
  return new Promise((resolve) => {
    const bin = opts.gitBin || resolveGit(opts.exclude || []);
    if (!bin) { resolve(null); return; }
    let child;
    try {
      child = spawn(bin, gitArgs(prefix), { cwd: root, env: gitEnv(), windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "ignore"] });
    } catch { resolve(null); return; }
    const max = opts.maxBytes ?? GIT_MAX_BYTES;
    const chunks = [];
    let size = 0, over = false, done = false;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); if (sub) sub.dispose(); resolve(v); };
    const timer = setTimeout(() => { killTree(child); finish(null); }, opts.timeout ?? GIT_TIMEOUT_MS);
    const sub = opts.token && opts.token.onCancellationRequested ? opts.token.onCancellationRequested(() => { killTree(child); finish(null); }) : null;
    child.on("error", () => finish(null));
    child.stdout.on("data", (b) => {
      if (over) return;
      if (size + b.length > max) { chunks.push(b.subarray(0, max - size)); size = max; over = true; killTree(child); return; }
      chunks.push(b); size += b.length;
    });
    child.on("close", (code) => {
      if (!over && code !== 0) { finish(null); return; }
      const parts = Buffer.concat(chunks).toString("utf8").split("\0");
      parts.pop();                                              // "" after the last NUL, or a name the output cap cut
      const files = new Set(), nested = new Set();
      for (const e of parts) {
        const m = /^([0-7]{6}) [0-9a-f]{40,64} [0-3]\t([\s\S]*)$/.exec(e);
        let name = m ? m[2] : e;
        const gitlink = m && m[1] === "160000";
        const dir = !m && name.endsWith("/");                  // an untracked nested repository: "dir/"
        if (dir) name = name.slice(0, -1);
        if (!safeName(name)) continue;
        if (gitlink || dir) nested.add(name); else files.add(name);
      }
      finish({ files: [...files], nested: [...nested], over });
    });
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

/** Does root/rel hold a work tree of its own (a `.git` folder or file), reached through real folders only (no link on the way)? */
async function hasGitDir(root, rel) {
  const segs = rel.split("/").filter(Boolean);
  try {
    for (let d = 1; d <= segs.length; d++) {
      const st = await fs.promises.lstat(path.join(root, ...segs.slice(0, d)));
      if (!st.isDirectory() || st.isSymbolicLink()) return false;
    }
    await fs.promises.lstat(path.join(root, ...segs, ".git"));
    return true;
  } catch { return false; }
}

/**
 * The files below root/startRel ("/"-separated, relative to root): {files, capped, cancelled, mode: "git" | "walk", approx,
 * startSkipped} - `approx` when any part was walked without git ("may include ignored files"). opts: max, token, trusted (git only when
 * true), gitBin, exclude (folders the git executable must not come from).
 */
async function listFiles(root, startRel, opts = {}) {
  const max = opts.max ?? 2000;
  const start = String(startRel || "").split("/").filter(Boolean);
  if (!opts.trusted) return withApprox(await plainWalk(root, start.join("/"), opts));
  // a start inside a submodule or nested repository: git lists it from that work tree (the outer one refuses such a pathspec)
  for (let d = start.length - 1; d >= 1 && (opts.depth || 0) < MAX_NESTING; d--) {
    const head = start.slice(0, d).join("/");
    if (await hasGitDir(root, head)) {
      const r = await listFiles(path.join(root, ...start.slice(0, d)), start.slice(d).join("/"), { ...opts, depth: (opts.depth || 0) + 1 });
      return { ...r, files: r.files.map((f) => `${head}/${f}`) };
    }
  }
  const g = await gitList(root, start.join("/"), opts);
  if (opts.token && opts.token.isCancellationRequested) return { files: [], capped: false, cancelled: true, mode: "git", approx: false, startSkipped: false };
  if (!g) return withApprox(await plainWalk(root, start.join("/"), opts));
  const out = { files: [...g.files], capped: g.over, cancelled: false, mode: "git", approx: false, startSkipped: false };
  for (const n of g.nested.sort()) {
    if (out.files.length >= max) { out.capped = true; break; }
    let sub;
    if ((opts.depth || 0) < MAX_NESTING && (await hasGitDir(root, n))) {
      sub = await listFiles(path.join(root, ...n.split("/")), "", { ...opts, max: max - out.files.length, depth: (opts.depth || 0) + 1 });
      sub = { ...sub, files: sub.files.map((f) => `${n}/${f}`) };
    } else {
      sub = withApprox(await plainWalk(root, n, { ...opts, max: max - out.files.length }));   // not checked out: walked, labelled
      if (!sub.files.length) sub.approx = false;                                         // an empty, uninitialised submodule
    }
    out.files.push(...sub.files);
    out.capped ||= sub.capped;
    out.approx ||= sub.approx;
    if (sub.cancelled) { out.cancelled = true; break; }
  }
  if (out.files.length > max) { out.files.length = max; out.capped = true; }
  return out;
}

function withApprox(r) {
  return { ...r, approx: r.mode === "walk" };
}

module.exports = { listFiles, plainWalk, gitList, gitArgs, resolveGit, safeName, SKIP, MAX_ENTRIES, MAX_NESTING, GIT_TIMEOUT_MS, GIT_MAX_BYTES };
