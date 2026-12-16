// The files of a folder as the editor's knowledge-base navigation sees them - ONE definition for both hosts (review 2026-12-16 round 10:
// VS Code walked with findFiles and a private exclude glob, JetBrains with Files.walk skipping only .git and node_modules, so in a real
// checkout .claude/worktrees, .venv and __pycache__ filled the file cap before a glob's own files). Java twin: KbWalk.java; both are held to
// tests/kb-nav-ignore-cases.json (checked against `git check-ignore` where git is installed) and to shared/nav/walk-skip.json.
//
// A walk starts at a folder below a root (a glob's literal prefix, or the root itself), never follows a folder link, skips the folders of
// walk-skip.json and everything the repository's .gitignore files (the root's, every nested one on the way, and .git/info/exclude) ignore,
// visits names in sorted order and stops after `max` files with `capped` set. Git's rules, implemented: comments, `!` negation, a trailing
// `/` for folders only, a `/` anywhere else anchors the rule to its .gitignore's folder, `*` `?` `[...]` within one path segment, `**/`,
// `/**/`, `/**`, backslash escapes, the deepest .gitignore and the last rule winning, nothing re-included below an ignored folder.
// Not implemented (a rule using them is dropped - the walk then sees MORE files than git, never fewer): POSIX classes such as [[:alpha:]],
// core.excludesFile and core.ignoreCase.
"use strict";

const fs = require("fs");
const path = require("path");

let SKIP;
try {
  SKIP = require("./kb-walk-skip.json");                       // vscode/lib/ (copied there by scripts/build.mjs)
} catch {
  SKIP = require("./walk-skip.json");                          // shared/nav/ (the source, for the Node tests)
}
const SKIP_NAMES = new Set(SKIP.names);
const SKIP_PATHS = new Set(SKIP.paths);

const MAX_IGNORE_BYTES = 256 * 1024;  // a larger .gitignore is not read (its folder is walked as if it had none)
const MAX_RULES = 2000;               // rules per .gitignore; the rest are dropped
const MAX_RULE = 1024;                // characters per rule; a longer one is dropped
const MAX_DEPTH = 32;                 // folders below the start

/** One segment pattern (no `/`) as tokens: {t:"lit",c} {t:"any"} {t:"star"} {t:"set",neg,ranges:[[lo,hi]]}; null when unsupported. */
function segTokens(p) {
  const out = [];
  for (let i = 0; i < p.length;) {
    const ch = p[i];
    if (ch === "\\") {
      if (i + 1 >= p.length) return null;                   // a trailing backslash: git's wildmatch never matches it
      out.push({ t: "lit", c: p.codePointAt(i + 1) });
      i += 1 + (p.codePointAt(i + 1) > 0xffff ? 2 : 1);
    } else if (ch === "*") {
      if (!out.length || out[out.length - 1].t !== "star") out.push({ t: "star" });
      i++;
    } else if (ch === "?") {
      out.push({ t: "any" });
      i++;
    } else if (ch === "[") {
      let j = i + 1;
      let neg = false;
      if (p[j] === "!" || p[j] === "^") { neg = true; j++; }
      const ranges = [];
      let first = true;
      let closed = false;
      while (j < p.length) {
        if (p[j] === "]" && !first) { closed = true; j++; break; }
        if (p[j] === "[" && p[j + 1] === ":") return null;      // a POSIX class: not supported, the rule is dropped
        let lo;
        if (p[j] === "\\") { if (j + 1 >= p.length) return null; lo = p.codePointAt(j + 1); j += 1 + (lo > 0xffff ? 2 : 1); }
        else { lo = p.codePointAt(j); j += lo > 0xffff ? 2 : 1; }
        let hi = lo;
        if (p[j] === "-" && j + 1 < p.length && p[j + 1] !== "]") {
          j++;
          if (p[j] === "\\") { if (j + 1 >= p.length) return null; hi = p.codePointAt(j + 1); j += 1 + (hi > 0xffff ? 2 : 1); }
          else { hi = p.codePointAt(j); j += hi > 0xffff ? 2 : 1; }
        }
        ranges.push([lo, hi]);
        first = false;
      }
      if (!closed) return null;                               // an unclosed class: wildmatch aborts, the rule never matches
      out.push({ t: "set", neg, ranges });
      i = j;
    } else {
      const c = p.codePointAt(i);
      out.push({ t: "lit", c });
      i += c > 0xffff ? 2 : 1;
    }
  }
  return out;
}

function tokOk(t, c) {
  if (t.t === "lit") return t.c === c;
  if (t.t === "any") return true;
  let inSet = false;
  for (const [lo, hi] of t.ranges) if (c >= lo && c <= hi) { inSet = true; break; }
  return inSet !== t.neg;
}

/** A name against segment tokens: one star back-track pointer, linear in practice and never exponential. */
function segMatch(toks, name) {
  const s = Array.from(name, (ch) => ch.codePointAt(0));
  let p = 0, k = 0, starP = -1, starK = 0;
  while (k < s.length) {
    if (p < toks.length && toks[p].t !== "star" && tokOk(toks[p], s[k])) { p++; k++; }
    else if (p < toks.length && toks[p].t === "star") { starP = p++; starK = k; }
    else if (starP >= 0) { p = starP + 1; k = ++starK; }
    else return false;
  }
  while (p < toks.length && toks[p].t === "star") p++;
  return p === toks.length;
}

/** One .gitignore line as a rule, or null (blank, comment, unsupported, too long). */
function parseRule(line) {
  let s = line.replace(/\r$/, "");
  if (!s || s.length > MAX_RULE || s.startsWith("#")) return null;
  // trailing blanks are dropped unless the last one is escaped
  let end = s.length;
  while (end > 0 && s[end - 1] === " " && !(end >= 2 && s[end - 2] === "\\")) end--;
  s = s.slice(0, end);
  if (!s) return null;
  let neg = false;
  if (s.startsWith("!")) { neg = true; s = s.slice(1); }
  else if (s.startsWith("\\!") || s.startsWith("\\#")) s = s.slice(1);
  let dirOnly = false;
  if (s.endsWith("/") && !s.endsWith("\\/")) { dirOnly = true; s = s.slice(0, -1); }
  if (!s) return null;
  const anchored = s.includes("/");
  if (s.startsWith("/")) s = s.slice(1);
  if (!s) return null;
  const segs = [];
  for (const g of s.split("/")) {
    if (g === "**") { if (!segs.length || segs[segs.length - 1] !== "**") segs.push("**"); continue; }
    if (g === "") return null;                                 // "a//b": git never matches it
    const t = segTokens(g);
    if (!t) return null;
    segs.push(t);
  }
  // cheap rejections before the segment matcher: the literal first segment, and how many segments a path needs at least
  const head = segs[0] !== "**" && segs[0].every((t) => t.t === "lit") ? String.fromCodePoint(...segs[0].map((t) => t.c)) : null;
  const minSegs = segs.filter((g) => g !== "**").length + (segs[segs.length - 1] === "**" ? 1 : 0);
  return { neg, dirOnly, anchored, segs, head, minSegs };
}

function parseIgnore(text) {
  const rules = [];
  for (const line of String(text).split("\n")) {
    const r = parseRule(line);
    if (r) rules.push(r);
    if (rules.length >= MAX_RULES) break;
  }
  return rules;
}

/** Pattern segments against path segments; `**` matches zero or more segments, a trailing `**` one or more. Dynamic programming. */
function segsMatch(ps, ts) {
  const P = ps.length, T = ts.length;
  // ok[j] = ps[i..] matches ts[j..], computed from the back
  let next = new Uint8Array(T + 1);
  next[T] = 1;                                               // the empty pattern matches the empty rest
  for (let i = P - 1; i >= 0; i--) {
    const cur = new Uint8Array(T + 1);
    if (ps[i] === "**") {
      const last = i === P - 1;
      // ** at i: matches ts[j..j+n) for n >= 0 (>= 1 when it is the last segment), then ps[i+1..] at j+n
      let any = 0;
      for (let j = T; j >= 0; j--) {
        if (!last && next[j]) any = 1;
        if (last && j < T) any = 1;                          // a trailing ** swallows the whole non-empty rest
        cur[j] = last ? (j < T ? 1 : 0) : any;
      }
    } else {
      for (let j = 0; j < T; j++) cur[j] = next[j + 1] && segMatch(ps[i], ts[j]) ? 1 : 0;
    }
    next = cur;
  }
  return next[0] === 1;
}

/** Does `rule` match `rel` (segments relative to its .gitignore's folder)? */
function ruleMatches(rule, relSegs, isDir) {
  if (rule.dirOnly && !isDir) return false;
  if (!rule.anchored) return rule.segs[0] === "**" || segMatch(rule.segs[0], relSegs[relSegs.length - 1]);
  if (relSegs.length < rule.minSegs || (rule.head !== null && relSegs[0] !== rule.head)) return false;
  return segsMatch(rule.segs, relSegs);
}

/** Ignored by the stack of .gitignore files [{dir: segments from the root, rules}] (root first; the last match wins). */
function ignoredBy(stack, relSegs, isDir) {
  let out = false;
  for (const g of stack) {
    if (g.dir.length >= relSegs.length) continue;
    let under = true;
    for (let i = 0; i < g.dir.length; i++) if (g.dir[i] !== relSegs[i]) { under = false; break; }
    if (!under) continue;
    const sub = relSegs.slice(g.dir.length);
    for (const r of g.rules) if (ruleMatches(r, sub, isDir)) out = !r.neg;
  }
  return out;
}

function skipDir(relSegs) {
  return SKIP_NAMES.has(relSegs[relSegs.length - 1]) || SKIP_PATHS.has(relSegs.join("/"));
}

async function readIgnore(file) {
  try {
    const st = await fs.promises.lstat(file);
    if (!st.isFile() || st.size > MAX_IGNORE_BYTES) return null;
    return parseIgnore(await fs.promises.readFile(file, "utf8"));
  } catch { return null; }
}

/**
 * The files below `root`/`startRel` (rel paths from root, "/"-separated): at most `max`, `capped` when more exist. `opts.token` (a
 * cancellation token) is checked per folder; `opts.cancelled` is set when it stopped the walk. Never throws for an unreadable folder.
 */
async function walk(root, startRel = "", opts = {}) {
  const max = opts.max ?? 2000;
  const token = opts.token;
  const out = { files: [], capped: false, cancelled: false, folders: 0 };
  const start = String(startRel || "").split("/").filter(Boolean);
  const stack = [];
  // .git/info/exclude and the root .gitignore, then every .gitignore on the way down to the start folder
  try {
    if ((await fs.promises.lstat(path.join(root, ".git"))).isDirectory()) {
      const r = await readIgnore(path.join(root, ".git", "info", "exclude"));
      if (r) stack.push({ dir: [], rules: r });
    }
  } catch { /* no .git folder */ }
  for (let d = 0; d <= start.length; d++) {
    const segs = start.slice(0, d);
    if (d > 0 && (skipDir(segs) || ignoredBy(stack, segs, true))) return out;   // the start lies in a skipped or ignored folder
    const r = await readIgnore(path.join(root, ...segs, ".gitignore"));
    if (r && r.length) stack.push({ dir: segs, rules: r });
  }
  let stop = false;
  const visit = async (segs, depth, ownStack) => {
    if (stop) return;
    if (token && token.isCancellationRequested) { out.cancelled = true; stop = true; return; }
    let entries;
    try { entries = await fs.promises.readdir(path.join(root, ...segs), { withFileTypes: true }); } catch { return; }
    out.folders++;
    let st = ownStack;
    if (segs.length > start.length) {
      const r = await readIgnore(path.join(root, ...segs, ".gitignore"));
      if (r && r.length) st = [...ownStack, { dir: segs, rules: r }];
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (stop) return;
      const child = [...segs, e.name];
      let isDir = e.isDirectory();
      let isFile = e.isFile();
      if (e.isSymbolicLink()) {
        // a link to a file is listed (the caller checks where it really leads); a folder link is never followed
        try { isFile = (await fs.promises.stat(path.join(root, ...child))).isFile(); } catch { isFile = false; }
        isDir = false;
      }
      if (isDir) {
        if (depth >= MAX_DEPTH || skipDir(child) || ignoredBy(st, child, true)) continue;
        await visit(child, depth + 1, st);
      } else if (isFile && !ignoredBy(st, child, false)) {
        if (out.files.length >= max) { out.capped = true; stop = true; return; }
        out.files.push(child.join("/"));
      }
    }
  };
  await visit(start, 0, stack);
  return out;
}

module.exports = { walk, parseIgnore, ignoredBy, segMatch, segTokens, SKIP, MAX_DEPTH, MAX_RULES, MAX_RULE, MAX_IGNORE_BYTES };
