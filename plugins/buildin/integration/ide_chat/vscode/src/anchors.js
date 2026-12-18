// The anchor index of one knowledge base, as the console serves it (Corvin-Knowledge ADR-2352: GET
// /v1/console/plugins/corvin-knowledge/anchors?project=<id>), and the questions the editor asks it: which decisions and concepts
// constrain this file (their `paths:`), which tasks touch it (recorded = a task's done_evidence names it; inferred = the task's epic
// implements a decision whose `paths:` match), which entities list a commit. Pure: no `vscode`, no I/O - the node tests, the P2/P3
// measurement (test/nav-sample.mjs) and the extension host all run this same code.
//
// Glob semantics are the console's `kb_nav_index.glob_match_any` exactly: `scripts/adr_graph.py` `_glob_match_any` (Python
// fnmatch.fnmatch on POSIX: case-sensitive, `*` crosses `/`, `?`, `[...]` sets with `!`; matched WITHOUT a backtracking regex, see
// compileGlob) plus two extensions - a pattern ending in `/`
// names a folder and matches everything under it; `repo:<Repo>/` selects the repository (a qualified pattern matches only a path of
// the same repository, an unqualified one only an unqualified path; `repo:<anchor_repo>/` counts as unqualified). Pinned by
// tests/anchors.test.mjs against the console's own glob_cases.json and against python3's fnmatch.
"use strict";

const REPO_PREFIX_RE = /^repo:([A-Za-z0-9][A-Za-z0-9._-]{0,99})\//;
const PID_RE = /^[a-z0-9][a-z0-9-]{0,27}$/;
const REPO_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SHA_RE = /^[0-9a-f]{7,40}$/;
// the ETag is opaque to the editor (the console's builder version may change: nav1, nav2, ...): a short printable string, compared only
const ETAG_RE = /^[\x21-\x7e]{1,128}$/;
// why the console skipped entity rows (anchors.schema.json kb.skipped_reasons; they sum to kb.skipped)
const SKIP_REASONS = ["no_path", "not_found", "outside_kb", "not_markdown", "too_large", "unreadable", "frontmatter", "duplicate"];
// "duplicate" came last (a console between the two builds does not send it: read as 0)
const SKIP_OPTIONAL = new Set(["duplicate"]);
const ABS_RE = /^(?:[/\\~]|[A-Za-z]:[/\\])/;
const GRAPH_STATES = new Set(["ok", "empty", "missing", "error"]);
const EVIDENCE_KINDS = ["call_site", "e2e_test", "commit"];
const LIVE = (e) => e.status !== "superseded" && e.status !== "rejected";

function splitRepo(value) {
  const m = REPO_PREFIX_RE.exec(value);
  return m ? [m[1], value.slice(m[0].length)] : [null, value];
}

/**
 * Python's fnmatch.fnmatch(name, pat) on POSIX (case-sensitive) WITHOUT a backtracking regex (review 2026-12-16 round 5: a crafted
 * `paths:` glob such as "*a" x 10 + "*b" cost seconds per lens pass): the pattern is parsed exactly as Python's fnmatch.translate (3.11/
 * 3.12) parses it - `*`, `?`, `[...]` / `[!...]`, an unclosed `[`, `-` ranges with Python's chunk rules, empty and reversed ranges
 * dropped, an empty set that never matches, `[!]` that matches any character - into one-character tokens and stars, and matched with a
 * single star back-track pointer: O(len(name) * len(pat)), no recursion. Code points, like Python's str (a `?` is one code point).
 */
const STAR = 0, ANY = 1, LIT = 2, SET = 3, NONE = 4;

/** Python's class syntax on the `stuff` fnmatch.translate builds (sre_parse: escapes, "a-b" ranges, a leading or trailing "-" literal). */
function parseClass(stuff) {
  let i = 0;
  let neg = false;
  if (stuff[0] === "^") { neg = true; i = 1; }
  const ranges = [];
  const start = i;
  const item = () => {                       // one class item: an escape or a character, as its code point
    if (stuff[i] === "\\") { i += 2; return stuff[i - 1].codePointAt(0); }
    i += 1;
    return stuff[i - 1].codePointAt(0);
  };
  while (i < stuff.length) {
    if (stuff[i] === "]" && i > start) break;  // (not reached: the caller passes the inside only)
    const lo = item();
    if (stuff[i] === "-" && i + 1 < stuff.length) {
      i += 1;
      const hi = item();
      ranges.push([lo, hi]);
    } else {
      ranges.push([lo, lo]);
    }
  }
  return { neg, ranges };
}

function compileGlob(patStr) {
  const pat = Array.from(patStr);
  const n = pat.length;
  const toks = [];
  let i = 0;
  while (i < n) {
    const c = pat[i];
    i += 1;
    if (c === "*") {
      if (!toks.length || toks[toks.length - 1].t !== STAR) toks.push({ t: STAR });
    } else if (c === "?") {
      toks.push({ t: ANY });
    } else if (c === "[") {
      let j = i;
      if (j < n && pat[j] === "!") j += 1;
      if (j < n && pat[j] === "]") j += 1;
      while (j < n && pat[j] !== "]") j += 1;
      if (j >= n) { toks.push({ t: LIT, c: "[".codePointAt(0) }); continue; }
      let stuffArr;
      const slice = (a, b) => pat.slice(a, b);
      if (!slice(i, j).includes("-")) {
        stuffArr = slice(i, j).map((x) => (x === "\\" ? "\\\\" : x));
      } else {
        const chunks = [];
        let k = pat[i] === "!" ? i + 2 : i + 1;
        for (;;) {
          k = (() => { for (let q = k; q < j; q++) if (pat[q] === "-") return q; return -1; })();
          if (k < 0) break;
          chunks.push(slice(i, k));
          i = k + 1;
          k += 3;
        }
        const chunk = slice(i, j);
        if (chunk.length) chunks.push(chunk);
        else chunks[chunks.length - 1] = [...chunks[chunks.length - 1], "-"];
        for (let m = chunks.length - 1; m > 0; m--) {
          const prev = chunks[m - 1];
          if (prev[prev.length - 1].codePointAt(0) > chunks[m][0].codePointAt(0)) {
            chunks[m - 1] = [...prev.slice(0, -1), ...chunks[m].slice(1)];
            chunks.splice(m, 1);
          }
        }
        stuffArr = [];
        chunks.forEach((ch, x) => {
          if (x > 0) stuffArr.push("-");
          for (const y of ch) stuffArr.push(y === "\\" ? "\\\\" : y === "-" ? "\\-" : y);
        });
      }
      stuffArr = stuffArr.map((x) => (x === "&" || x === "~" || x === "|" ? `\\${x}` : x));
      i = j + 1;
      // flatten to single code-point units again ("\\\\" is two items: \ \)
      const stuff = stuffArr.flatMap((x) => Array.from(x));
      if (!stuff.length) { toks.push({ t: NONE }); continue; }
      if (stuff.length === 1 && stuff[0] === "!") { toks.push({ t: ANY }); continue; }
      let s = stuff;
      if (s[0] === "!") s = ["^", ...s.slice(1)];
      else if (s[0] === "^" || s[0] === "[") s = ["\\", ...s];
      const { neg, ranges } = parseClass(s);
      toks.push({ t: SET, neg, ranges });
    } else {
      toks.push({ t: LIT, c: c.codePointAt(0) });
    }
  }
  return toks;
}

/**
 * A compiled pattern is PACKED (review 2026-12-16 rounds 8/9: an object per token, and then per class, cost 0.15-0.8 GB and 154 MB on an
 * 8 MiB index; the same layout as KbGlob.Compiled): one Int32 per token - a literal code point (>= 0), STAR -1, ANY -2, NONE -3, a class
 * -(4 + its offset in `setData`), where it is stored as negated (0/1), range count, then lo, hi pairs - so all classes of a pattern are
 * one Int32Array.
 */
const P_STAR = -1, P_ANY = -2, P_NONE = -3;
function packMatches(code, setData, cp) {
  if (code >= 0) return code === cp;
  if (code === P_ANY) return true;
  if (code === P_NONE || code === P_STAR) return false;
  const o = -code - 4;
  let inSet = false;
  for (let r = o + 2, e = o + 2 + 2 * setData[o + 1]; r < e; r += 2) if (cp >= setData[r] && cp <= setData[r + 1]) { inSet = true; break; }
  return inSet !== (setData[o] === 1);
}

// a pattern longer than 2 * MAX_GLOB UTF-16 units never matches - the same 2 048 as MAX_ENTRY (the console's MAX_STRING_CHARS: a longer
// path entry is dropped when the index is read) and as KbGlob.MAX_GLOB; the per-query step budget bounds the cost of shorter ones
const MAX_GLOB = 1024;
const globCache = new Map();
/**
 * One pattern compiled: an all-literal pattern is kept as its string only; any other as packed tokens (see packMatches) plus the literal
 * fast paths (the run before the first and after the last non-literal token, the literal segments between, searched with KMP).
 */
function globOf(pat) {
  const toks = compileGlob(pat);
  let pre = 0;
  while (pre < toks.length && toks[pre].t === LIT) pre++;
  const str = (a, b) => String.fromCodePoint(...toks.slice(a, b).map((t) => t.c));
  if (pre === toks.length) return { glob: true, pat, literal: str(0, pre) };
  let suf = toks.length;
  while (suf > pre && toks[suf - 1].t === LIT) suf--;
  // the literal runs between the first and the last non-literal token as ONE string with their end offsets (no string per run)
  let segText = "";
  const ends = [];
  for (let q = pre; q < suf;) {
    if (toks[q].t !== LIT) { q++; continue; }
    let e = q;
    while (e < suf && toks[e].t === LIT) e++;
    segText += str(q, e);
    ends.push(segText.length);
    q = e;
  }
  const code = new Int32Array(toks.length);
  let need = 0;
  for (const t of toks) if (t.t === SET) need += 2 + 2 * t.ranges.length;
  const setData = new Int32Array(need);
  let o = 0;
  toks.forEach((t, k) => {
    if (t.t === LIT) code[k] = t.c;
    else if (t.t === STAR) code[k] = P_STAR;
    else if (t.t === ANY) code[k] = P_ANY;
    else if (t.t === NONE) code[k] = P_NONE;
    else {
      code[k] = -(4 + o);
      setData[o++] = t.neg ? 1 : 0;
      setData[o++] = t.ranges.length;
      for (const [lo, hi] of t.ranges) { setData[o++] = lo; setData[o++] = hi; }
    }
  });
  return { glob: true, pat, literal: null, code, setData, prefix: str(0, pre), suffix: str(suf, toks.length),
    segText: segText.length ? flat(segText) : "", segEnds: Int32Array.from(ends), astral: /[\uD800-\uDFFF]/.test(pat) };
}

/** A flat copy of a string built by concatenation (V8 keeps `a += b` as a rope of nodes; a slice of a fresh string is flat). */
function flat(t) {
  return (" " + t).slice(1);
}

/**
 * The compiled form of a pattern string for a one-off match (expandEntry, globMatchAny): from a bounded cache; a compile is charged its
 * pattern length to `budget` (an index never compiles per query - it keeps globOf() per entry; review 2026-12-16 round 7: 80 000
 * patterns recompiled on every lens pass once the cache overflowed). null when the budget cannot pay for the compile.
 */
function compiledGlob(pat, budget) {
  let g = globCache.get(pat);
  if (!g) {
    if (!spend(budget, pat.length)) return null;
    g = globOf(pat);
    if (globCache.size > 20000) globCache.clear();
    globCache.set(pat, g);
  }
  return g;
}

/** The first index of `needle` in `hay` at or after `from` (KMP: linear, the same in Java - KbGlob.indexOf). */
function kmpIndexOf(hay, needle, from) {
  const m = needle.length;
  if (m === 0) return from <= hay.length ? from : -1;
  const fail = new Int32Array(m);
  for (let i = 1, k = 0; i < m; i++) {
    while (k > 0 && needle.charCodeAt(i) !== needle.charCodeAt(k)) k = fail[k - 1];
    if (needle.charCodeAt(i) === needle.charCodeAt(k)) k++;
    fail[i] = k;
  }
  for (let i = from, k = 0; i < hay.length; i++) {
    while (k > 0 && hay.charCodeAt(i) !== needle.charCodeAt(k)) k = fail[k - 1];
    if (hay.charCodeAt(i) === needle.charCodeAt(k)) k++;
    if (k === m) return i - m + 1;
  }
  return -1;
}

/** The work one query (one file, one lens pass) may spend on globs; the same number in Java (KbGlob.STEP_BUDGET). */
const GLOB_STEP_BUDGET = 2000000;
/** Pattern characters one anchor index compiles at most (a few bytes each once packed); the same number in KbGlob.MAX_COMPILED_CHARS. */
const MAX_COMPILED_CHARS = 2000000;
/** Budget steps one compiled pattern character costs in an index (the same number in KbGlob.COMPILE_COST). */
const COMPILE_COST = 8;
/** A fresh budget for one query: pass it to every fnmatch/matching call of that query. */
const globBudget = () => ({ left: GLOB_STEP_BUDGET, exhausted: false });
const spend = (budget, n) => {
  if (!budget) return true;
  if (budget.exhausted || budget.left < n) { budget.exhausted = true; budget.left = 0; return false; }
  budget.left -= n;
  return true;
};

/**
 * fnmatch.fnmatch on POSIX: a full, case-sensitive match (see compileGlob). `budget` (globBudget()), when given, is charged for the
 * work - 1 per comparison and fast path, the text length plus the segment length per literal-segment search, 1 per step of the star
 * matcher - and an exhausted budget answers false and stays exhausted (review 2026-12-16 round 6: 1 000 near-miss patterns against a
 * long path cost seconds per lens pass). The charges are the same in KbGlob.fnmatch.
 */
function fnmatch(name, pat, budget) {
  const pre = pat && typeof pat === "object" && pat.glob === true;       // a globOf() an index compiled once
  if (typeof name !== "string" || (!pre && typeof pat !== "string") || (pre ? pat.pat : pat).length > MAX_GLOB * 2) return false;
  if (!spend(budget, 1)) return false;
  const g = pre ? pat : compiledGlob(pat, budget);
  if (!g) return false;
  if (g.literal !== null) return name === g.literal;
  if (!name.startsWith(g.prefix) || !name.endsWith(g.suffix) || name.length < g.prefix.length + g.suffix.length) return false;
  let pos = g.prefix.length;
  const limit = name.length - g.suffix.length;
  for (let si = 0, from = 0; si < g.segEnds.length; from = g.segEnds[si++]) {
    const seg = g.segText.slice(from, g.segEnds[si]);
    if (!spend(budget, (limit - pos) + seg.length)) return false;
    const found = kmpIndexOf(name.slice(0, limit), seg, pos);
    if (found < 0) return false;
    pos = found + seg.length;
  }
  const code = g.code;
  const sets = g.setData;
  const n = code.length;
  // code points: a UTF-16 unit is one when neither side holds a surrogate (the common case, no array is built)
  const plain = !g.astral && !/[\uD800-\uDFFF]/.test(name);
  const s = plain ? null : Array.from(name, (ch) => ch.codePointAt(0));
  const len = plain ? name.length : s.length;
  const at = plain ? (k) => name.charCodeAt(k) : (k) => s[k];
  let p = 0, k = 0, starP = -1, starK = 0;
  while (k < len) {
    if (budget && !spend(budget, 1)) return false;
    if (p < n && code[p] !== P_STAR && packMatches(code[p], sets, at(k))) { p++; k++; }
    else if (p < n && code[p] === P_STAR) { starP = p; starK = k; p++; }
    else if (starP >= 0) { p = starP + 1; starK++; k = starK; }
    else return false;
  }
  while (p < n && code[p] === P_STAR) p++;
  return p === n;
}

/** kb_nav_index.glob_match_any, exactly (see the header). */
function globMatchAny(rel, patterns, { anchorRepo = null } = {}) {
  if (typeof rel !== "string") return false;
  rel = rel.replace(/\\/g, "/");
  let [rRepo, rRest] = splitRepo(rel);
  if (anchorRepo !== null && anchorRepo !== undefined && rRepo === anchorRepo) rRepo = null;
  for (const pattern of patterns || []) {
    if (typeof pattern !== "string" || !pattern) continue;
    let [pRepo, pRest] = splitRepo(pattern.replace(/\\/g, "/"));
    if (anchorRepo !== null && anchorRepo !== undefined && pRepo === anchorRepo) pRepo = null;
    if (pRepo !== rRepo) continue;
    if (pRest.endsWith("/")) {
      if (rRest.startsWith(pRest)) return true;
      continue;
    }
    if (fnmatch(rRest, pRest)) return true;
  }
  return false;
}

/**
 * A git remote as `host[:port]/owner/repo` for COMPARISON only (the console's normalise_remote, kb_nav_index.py, made lenient: user
 * information and the scp form `git@host:owner/repo` are dropped here instead of refused, because a remote read from a local .git/config
 * is never stored or sent). Host lower-cased; null when it does not look like a remote.
 */
function normaliseRemote(remote) {
  if (typeof remote !== "string") return null;
  let v = remote.trim();
  if (!v || v.length > 300) return null;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/.exec(v);
  if (scheme) {
    if (!["https", "http", "ssh", "git"].includes(scheme[1].toLowerCase())) return null;
    v = scheme[2];
    v = v.replace(/^[^/@]*@/, "");                  // user[:token]@
  } else {
    const scp = /^(?:[^@/:]+@)?([^/:]+):(?!\d+\/)(.+)$/.exec(v);   // git@host:owner/repo (not host:port/...)
    if (scp) v = `${scp[1]}/${scp[2]}`;
    else v = v.replace(/^[^/@]*@/, "");
  }
  if (/[?#@]/.test(v)) return null;
  v = v.replace(/\/+$/, "");
  if (v.endsWith(".git")) v = v.slice(0, -4);
  const parts = v.split("/");
  if (parts.length < 3) return null;
  const host = parts[0].toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]*(?::\d{1,5})?$/.test(host)) return null;
  if (!parts.slice(1).every((s) => /^[A-Za-z0-9._~-]+$/.test(s) && s !== "." && s !== "..")) return null;
  return [host, ...parts.slice(1)].join("/");
}

/** Every `url = ...` of every `[remote "..."]` section of a .git/config text, origin first. */
function remotesOfGitConfig(text) {
  const out = [];
  let section = null;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    const sec = /^\[\s*remote\s+"([^"]*)"\s*\]$/.exec(line);
    if (sec) { section = sec[1]; continue; }
    if (/^\[/.test(line)) { section = null; continue; }
    if (section === null) continue;
    const m = /^url\s*=\s*(.+)$/.exec(line);
    if (m) out.push({ name: section, url: m[1].trim() });
  }
  out.sort((a, b) => (a.name === "origin" ? -1 : b.name === "origin" ? 1 : 0));
  return out;
}

// ---- the payload ---------------------------------------------------------------------------------------------------------------------

class AnchorsInvalid extends Error {}

/**
 * The longest path entry (paths:, docs:, done evidence) the editor takes - the console's MAX_STRING_CHARS (2 048). A longer entry is
 * DROPPED, never cut: a cut glob is a different glob (the hosts cut at 500 and 1 000 before and so disagreed). The same in KbNav.java.
 */
const MAX_ENTRY = 2048;
const str = (v, max = 400) => (typeof v === "string" ? v.slice(0, max) : null);
/** A list of strings, each at most `max` characters - a longer one is left out (an id, a sha or a path cut short would be another). */
const strings = (v, max = MAX_ENTRY) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x && x.length <= max).slice(0, 5000) : []);
const relpaths = (v) => strings(v, MAX_ENTRY).filter((x) => !ABS_RE.test(x));
const entryPath = (v) => (typeof v === "string" && v.length <= MAX_ENTRY ? v : null);

/**
 * Checks a 200 body against the contract (anchors.schema.json) and returns a cleaned copy. Throws AnchorsInvalid on a shape that is
 * not the contract (a foreign console, a wrong type or a missing field) - the caller then falls back to the P1 behaviour. Fields the
 * contract adds later are ignored, not refused (the console's schema grows additively; a strict reader broke on kb.skipped_reasons),
 * and they are not copied. The ETag is opaque. `kb.skipped_reasons` is checked when present (seven counts summing to kb.skipped); a
 * console that predates it gives `null`; `kb.capped` (list entries dropped above the console's per-list cap) likewise. A truncated index
 * carries no paths, docs, commits, evidence, former_ids or rels: missing or empty lists are read as empty. Absolute paths never enter the
 * index.
 */
function parseAnchors(body) {
  const bad = (why) => { throw new AnchorsInvalid(`the anchor index is not in the expected form: ${why}`); };
  if (!body || typeof body !== "object" || Array.isArray(body)) bad("not an object");
  const kb = body.kb;
  if (!kb || typeof kb !== "object" || Array.isArray(kb)) bad("no kb");
  if (typeof kb.project !== "string" || !PID_RE.test(kb.project)) bad("kb.project");
  if (kb.anchor_repo !== null && (typeof kb.anchor_repo !== "string" || !REPO_NAME_RE.test(kb.anchor_repo))) bad("kb.anchor_repo");
  if (!GRAPH_STATES.has(kb.graph_state)) bad("kb.graph_state");
  for (const k of ["entities", "anchors", "skipped"]) if (!Number.isInteger(kb[k]) || kb[k] < 0) bad(`kb.${k}`);
  if (kb.built_at !== null && typeof kb.built_at !== "string") bad("kb.built_at");
  let reasons = null;
  if (kb.skipped_reasons !== undefined) {
    const r = kb.skipped_reasons;
    if (!r || typeof r !== "object" || Array.isArray(r)) bad("kb.skipped_reasons");
    reasons = {};
    let sum = 0;
    for (const k of SKIP_REASONS) {
      const v = r[k] === undefined && SKIP_OPTIONAL.has(k) ? 0 : r[k];
      if (!Number.isInteger(v) || v < 0) bad(`kb.skipped_reasons.${k}`);
      reasons[k] = v;
      sum += v;
    }
    if (sum !== kb.skipped) bad("kb.skipped_reasons do not sum to kb.skipped");
  }
  // list entries the console dropped above its per-list cap; absent from a console that predates it
  if (kb.capped !== undefined && (!Number.isInteger(kb.capped) || kb.capped < 0)) bad("kb.capped");
  // why graph_state is "error" because of the build ("all_skipped", "budget_exceeded", "graph_unreadable", ...): ANY string is accepted
  // (the console adds reasons; an unknown one is shown generically), anything that is not a string reads as no reason - never a refusal
  if (body.etag !== null && (typeof body.etag !== "string" || !ETAG_RE.test(body.etag))) bad("etag");
  if (typeof body.truncated !== "boolean") bad("truncated");
  if (!Array.isArray(body.entities)) bad("entities");
  const ents = [];
  for (const e of body.entities) {
    if (!e || typeof e !== "object" || typeof e.key !== "string" || !e.key) continue;
    const ev = e.evidence && typeof e.evidence === "object" ? {
      call_site: entryPath(e.evidence.call_site), e2e_test: entryPath(e.evidence.e2e_test), commit: typeof e.evidence.commit === "string" && e.evidence.commit.length <= 64 ? e.evidence.commit : null,
      repo: typeof e.evidence.repo === "string" && e.evidence.repo.length <= 100 ? e.evidence.repo : null,
    } : null;
    if (ev) for (const k of ["call_site", "e2e_test"]) if (ev[k] && ABS_RE.test(ev[k])) ev[k] = null;
    const rels = e.rels && typeof e.rels === "object" ? e.rels : {};
    ents.push({
      key: e.key.slice(0, 64), id: str(e.id, 40), type: str(e.type, 20) || "", status: str(e.status, 30) || "", title: str(e.title, 300) || "",
      realization: str(e.realization, 30), formerIds: strings(e.former_ids, 40), paths: relpaths(e.paths), docs: relpaths(e.docs),
      commits: strings(e.commits, 64).map((s) => s.trim().toLowerCase()), evidence: ev, parent: str(e.parent, 64),
      rels: { implements: strings(rels.implements, 64), depends_on: strings(rels.depends_on, 64), supersedes: strings(rels.supersedes, 64) },
    });
  }
  const kbOut = { project: kb.project, anchor_repo: kb.anchor_repo, graph_state: kb.graph_state, built_at: kb.built_at,
    entities: kb.entities, anchors: kb.anchors, skipped: kb.skipped, skipped_reasons: reasons, capped: kb.capped === undefined ? null : kb.capped,
    error_reason: errorReasonOf(kb.error_reason) };
  return { kb: kbOut, etag: body.etag, truncated: body.truncated, entities: ents };
}

/** The last code point of a non-empty string (a surrogate pair counts as one). */
function lastCodePoint(t) {
  const lo = t.charCodeAt(t.length - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && t.length >= 2) {
    const hi = t.charCodeAt(t.length - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return t.codePointAt(t.length - 2);
  }
  return lo;
}

/**
 * The cheap facts of a pattern's rest (before any compile): its first literal segment (the bucket), whether it names a folder, whether it is
 * itself a literal, and its first and last code point when those are literals - so a file is tested against few patterns.
 */
function shape(rest) {
  const first = rest.split("/")[0];
  const literal = first && !/[*?[]/.test(first) && rest.includes("/") ? first : null;
  const folder = rest.endsWith("/");
  // nothing is compiled while the index is read (review 2026-12-16 round 8: compiling every entry cost 0.15-0.8 GB and 1.4 s on an
  // 8 MiB index): a pattern without * ? [ IS its literal; any other is compiled on its first query, charged to that query's budget and
  // kept (AnchorIndex.globFor), within the index's compile cap
  const lit = !folder && !/[*?[]/.test(rest) ? rest : null;
  // before any compile: a pattern's last character is a literal unless it is "*", "?" or "]" (a class needs a "]" after its members),
  // and its first unless it is "*", "?" or "[" - a name must end / start with it (one comparison, no compile)
  const lastCp = !folder && lit === null && rest && !/[*?\]]$/.test(rest) ? lastCodePoint(rest) : -1;
  const firstCp = !folder && lit === null && rest && !/^[*?[]/.test(rest) ? rest.codePointAt(0) : -1;
  return { first: literal, folder, lit, lastCp, firstCp };
}

/** One compiled pattern (Unicode form C: a name typed composed matches the decomposed one a macOS volume returns). */
function compile(pattern, ent, field, anchorRepo) {
  let [repo, rest] = splitRepo(pattern.replace(/\\/g, "/").normalize("NFC"));
  if (anchorRepo && repo === anchorRepo) repo = null;
  return { pattern, repo, rest, ...shape(rest), ent, field, glob: undefined };
}

/** The same pattern for a case-insensitive volume (docs/ADR-0014 decision 3): lower-cased, shapes recomputed, compiled on its own first use. */
function foldedOf(c) {
  const rest = c.rest.toLowerCase();
  return { ...c, rest, ...shape(rest), glob: undefined, folded: true };
}

class AnchorIndex {
  /** @param {ReturnType<typeof parseAnchors>} parsed */
  constructor(parsed) {
    this.kb = parsed.kb;
    this.project = parsed.kb.project;
    this.anchorRepo = parsed.kb.anchor_repo;
    this.etag = parsed.etag;
    this.truncated = parsed.truncated;
    this.entities = parsed.entities;
    this.byKey = new Map();
    this.byId = new Map();
    this.buckets = new Map();          // "<repo or ''>\0<first segment or *>" -> [entries]  (paths: and docs:)
    this.compiledChars = 0;            // pattern characters compiled so far (globFor), at most MAX_COMPILED_CHARS
    this.compileCapHit = false;
    this.commits = new Map();          // sha prefix as written (7..40 hex) -> [entities]
    this.evidence = new Map();         // "<repo lower or ''>\0<path>" -> [{ent, kind}]
    this.children = new Map();         // parent id -> [entities]
    this.implementers = new Map();     // decision id/key -> [entities whose rels.implements name it]
    let anchors = 0;
    for (const e of this.entities) {
      this.byKey.set(e.key, e);
      for (const id of [e.id, ...e.formerIds]) {
        if (!id) continue;
        if (!this.byId.has(id)) this.byId.set(id, []);
        this.byId.get(id).push(e);
      }
      for (const field of ["paths", "docs"]) {
        for (const p of e[field]) {
          const c = compile(p, e, field, this.anchorRepo);
          const key = `${c.repo || ""}\0${c.first || "*"}`;
          if (!this.buckets.has(key)) this.buckets.set(key, []);
          this.buckets.get(key).push(c);
          anchors++;
        }
      }
      for (const sha of e.commits) {
        if (!SHA_RE.test(sha)) continue;
        if (!this.commits.has(sha)) this.commits.set(sha, []);
        this.commits.get(sha).push(e);
      }
      if (e.evidence) {
        for (const kind of ["call_site", "e2e_test"]) {
          const p = e.evidence[kind];
          if (!p) continue;
          const k = `${(e.evidence.repo || "").toLowerCase()}\0${p.replace(/\\/g, "/").normalize("NFC")}`;
          if (!this.evidence.has(k)) this.evidence.set(k, []);
          this.evidence.get(k).push({ ent: e, kind });
        }
      }
      if (e.parent) {
        if (!this.children.has(e.parent)) this.children.set(e.parent, []);
        this.children.get(e.parent).push(e);
      }
      for (const t of e.rels.implements) {
        if (!this.implementers.has(t)) this.implementers.set(t, []);
        this.implementers.get(t).push(e);
      }
    }
    this.anchorCount = anchors;
  }

  /**
   * The candidate repo-relative form of a file for THIS knowledge base. `loc` is computed by the caller for this KB:
   * `repo`/`repoRel` = the repository the file's folder maps to (repo map: remote, folder name, pick) and the path inside it;
   * `homeRel` = the path inside the project's own registered folder (a project KB is anchored there, ADR-2352 decision 2);
   * `kbRel` = the path inside the knowledge base's own repository (done_evidence without a repo is relative to it, as kb.py reads it).
   * Returns `rel` (unqualified) for the anchor repository or the project folder, `repo:<Repo>/<rel>` for another named repository, or
   * null when the file has no place in this KB's terms.
   */
  relFor(loc) {
    if (!loc) return null;
    const clean = (v) => (typeof v === "string" && v ? v.replace(/\\/g, "/").normalize("NFC") : null);
    const homeRel = clean(loc.homeRel);
    const repoRel = clean(loc.repoRel);
    if (homeRel && !this.anchorRepo) return homeRel;
    if (loc.repo && repoRel && this.anchorRepo && loc.repo === this.anchorRepo) return repoRel;
    if (loc.repo && repoRel) return `repo:${loc.repo}/${repoRel}`;
    return null;
  }

  /**
   * Entities whose `paths:` (field "paths") or `docs:` (field "docs") match the file; each entity once. `budget` (globBudget()) bounds the
   * glob work of the whole query: when it runs out, matching stops and the entities found so far are returned (budget.exhausted says so).
   */
  matching(loc, field = "paths", budget = null) {
    const rel = this.relFor(loc);
    if (!rel) return [];
    let [repo, rest] = splitRepo(rel);
    if (this.anchorRepo && repo === this.anchorRepo) repo = null;
    // a file on a case-insensitive volume (loc.insensitive, probed by the caller) is looked up in the folded view: both sides lower-cased
    const ci = !!loc && loc.insensitive === true;
    if (ci) rest = rest.toLowerCase();
    const buckets = ci ? this.foldedBuckets() : this.buckets;
    const first = rest.split("/")[0];
    const out = [];
    const seen = new Set();
    for (const key of [`${repo || ""}\0${first}`, `${repo || ""}\0*`]) {
      for (const c of buckets.get(key) || []) {
        if (budget && budget.exhausted) return out;
        if (c.field !== field || seen.has(c.ent.key)) continue;
        let hit;
        if (c.folder) hit = rest.startsWith(c.rest);
        else if (c.lit !== null) hit = spend(budget, 1) && rest === c.lit;
        else if (!spend(budget, 1) || (c.lastCp >= 0 && (!rest || lastCodePoint(rest) !== c.lastCp)) || (c.firstCp >= 0 && rest.codePointAt(0) !== c.firstCp)) hit = false;
        else { const g = this.globFor(c, budget); hit = g ? fnmatch(rest, g, budget) : false; }
        if (hit) { seen.add(c.ent.key); out.push(c.ent); }
      }
    }
    return out;
  }

  /** The buckets of the folded view, built on first use (only a case-insensitive volume asks): same entities, lower-cased patterns. */
  foldedBuckets() {
    if (this._folded) return this._folded;
    const m = new Map();
    for (const list of this.buckets.values()) {
      for (const c of list) {
        const f = foldedOf(c);
        const key = `${f.repo || ""}\0${f.first || "*"}`;
        if (!m.has(key)) m.set(key, []);
        m.get(key).push(f);
      }
    }
    this._folded = m;
    return m;
  }

  /** The recorded evidence, keyed lower-case (a case-insensitive volume), built on first use. */
  foldedEvidence() {
    if (this._foldedEvidence) return this._foldedEvidence;
    const m = new Map();
    for (const [k, v] of this.evidence) m.set(k.toLowerCase(), (m.get(k.toLowerCase()) || []).concat(v));
    this._foldedEvidence = m;
    return m;
  }

  /**
   * The compiled glob of a bucket entry: compiled on first use, charged its length to `budget`, then kept. The whole index compiles at
   * most MAX_COMPILED_CHARS characters of patterns; past that a pattern is not compiled, never matches, and compileCapHit says so
   * (the caller shows one notice). null when the budget cannot pay or the cap is reached.
   */
  globFor(c, budget) {
    if (c.glob !== undefined) return c.glob;
    if (c.rest.length > MAX_GLOB * 2) { c.glob = null; return null; }
    if (this.compiledChars + c.rest.length > MAX_COMPILED_CHARS) { this.compileCapHit = true; c.glob = null; return null; }
    // a compile is charged COMPILE_COST steps per character (it allocates; a match step does not), so one query compiles at most
    // GLOB_STEP_BUDGET / COMPILE_COST characters (about 14 ms) and filling the cap takes several queries - not kept: the next may pay
    if (!spend(budget, c.rest.length * COMPILE_COST)) return null;
    c.glob = globOf(c.rest);
    this.compiledChars += c.rest.length;
    return c.glob;
  }

  /** Decisions and concepts whose `paths:` match the file (ADR-2351 decision 7: `paths:` = implements; `docs:` stays apart). */
  constraining(loc, budget = null) {
    return this.matching(loc, "paths", budget).filter((e) => e.type === "decision" || e.type === "concept");
  }

  /**
   * Tasks that touch the file: recorded (a task's done_evidence names it as call_site or e2e_test; evidence without a repo is the
   * knowledge base's own repository, as the kb engine reads it) and inferred (the task or its epic implements a decision whose `paths:`
   * match). Never merged: two lists, each entry with the reason (ADR-2351 decision 8).
   * @param {{repo?: string|null, repoRel?: string, homeRel?: string, kbRel?: string, kbRepoName?: string}} loc (see relFor)
   */
  tasksFor(loc, budget = null) {
    const recorded = [];
    const seen = new Set();
    const clean = (v) => (typeof v === "string" && v ? v.replace(/\\/g, "/").normalize("NFC") : null);
    const repoRel = clean(loc && loc.repoRel);
    const kbRel = clean(loc && loc.kbRel);
    const ci = !!loc && loc.insensitive === true;
    const evidence = ci ? this.foldedEvidence() : this.evidence;
    const keys = [];
    if (repoRel && loc.repo) keys.push(`${loc.repo.toLowerCase()}\0${repoRel}`, `\0repo:${loc.repo}/${repoRel}`);
    // evidence relative to the knowledge base's own repository (kbresolve.evidenceBase): no repo, the KB's id, or its repository's name
    if (kbRel) {
      keys.push(`\0${kbRel}`, `${String(this.project || "").toLowerCase()}\0${kbRel}`);
      if (loc.kbRepoName) keys.push(`${loc.kbRepoName.toLowerCase()}\0${kbRel}`);
    }
    for (const key of keys) {
      const k = ci ? key.toLowerCase() : key;
      for (const { ent, kind } of evidence.get(k) || []) {
        if (ent.type !== "task" || seen.has(ent.key)) continue;
        seen.add(ent.key);
        recorded.push({ ent, why: kind === "call_site" ? "its evidence names this file as the call site" : "its evidence names this file as the end-to-end test" });
      }
    }
    const inferred = [];
    for (const d of this.constraining(loc, budget).filter((e) => e.type === "decision")) {
      const names = [d.id, d.key, ...d.formerIds].filter(Boolean);
      const direct = names.flatMap((n) => this.implementers.get(n) || []);
      for (const x of direct) {
        if (x.type === "task" && !seen.has(x.key)) { seen.add(x.key); inferred.push({ ent: x, why: `implements ${d.id}` }); }
        if (x.type === "epic") {
          for (const t of [...(this.children.get(x.id) || []), ...(this.children.get(x.key) || [])]) {
            if (t.type !== "task" || seen.has(t.key)) continue;
            seen.add(t.key);
            inferred.push({ ent: t, why: `inferred from ${x.id || x.key} (implements ${d.id})` });
          }
        }
      }
    }
    return { recorded, inferred };
  }

  /** Entities whose `commits:` list this commit (an entry may be a prefix of 7..40 hex characters). */
  forCommit(sha) {
    const s = String(sha || "").toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(s) && !SHA_RE.test(s)) return [];
    const out = [];
    const seen = new Set();
    for (let len = 7; len <= s.length; len++) {
      for (const e of this.commits.get(s.slice(0, len)) || []) if (!seen.has(e.key)) { seen.add(e.key); out.push(e); }
    }
    // a shorter sha asked for (7..39) also finds the longer entries it is a prefix of
    if (s.length < 40) for (const [k, es] of this.commits) if (k.length > s.length && k.startsWith(s)) for (const e of es) if (!seen.has(e.key)) { seen.add(e.key); out.push(e); }
    return out;
  }

  /** Entities that implement an entity (the reverse of rels.implements), by id, key or a former id. */
  implementersOf(ent) {
    const out = [];
    const seen = new Set();
    for (const n of [ent.id, ent.key, ...(ent.formerIds || [])].filter(Boolean)) {
      for (const x of this.implementers.get(n) || []) if (!seen.has(x.key)) { seen.add(x.key); out.push(x); }
    }
    return out;
  }

  /** The tasks whose evidence belongs to a decision: tasks implementing it, and the tasks under epics implementing it. */
  tasksOf(ent) {
    const out = [];
    const seen = new Set();
    for (const x of this.implementersOf(ent)) {
      const list = x.type === "epic" ? [...(this.children.get(x.id) || []), ...(this.children.get(x.key) || [])] : [x];
      for (const t of list) if (t.type === "task" && !seen.has(t.key)) { seen.add(t.key); out.push(t); }
    }
    return out;
  }
}

/** Line-1 lens titles (the same text the editor shows and the measurement reads): constrain + tasks. */
function lensTitles(constraining, tasks) {
  const live = constraining.filter(LIVE);
  const byId = (a, b) => String(a.id || a.key).localeCompare(String(b.id || b.key));
  const dec = live.filter((e) => e.type === "decision").sort(byId);
  const con = live.filter((e) => e.type === "concept").sort(byId);
  const out = {};
  if (constraining.length) {
    const ids = [...dec, ...con].map((e) => e.id || e.key);
    const head = [dec.length ? `${dec.length} decision${dec.length === 1 ? "" : "s"}` : "", con.length ? `${con.length} concept${con.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
    const old = constraining.length - live.length;
    out.constrain = `$(lightbulb) ${head || "no live decision"} ${live.length === 1 ? "constrains" : "constrain"} this file${ids.length ? `: ${ids.slice(0, 3).join(", ")}${ids.length > 3 ? ` +${ids.length - 3}` : ""}` : ""}${old ? ` (${old} superseded)` : ""}`;
  }
  if (tasks && (tasks.recorded.length || tasks.inferred.length)) {
    out.tasks = `$(lightbulb) ${tasks.recorded.length} task${tasks.recorded.length === 1 ? "" : "s"} recorded · ${tasks.inferred.length} inferred`;
  }
  return out;
}

/**
 * The sentence an editor shows when the anchor index is not usable, was served truncated, or skipped many entries (one wording for
 * both hosts: the JetBrains port is KbNav.anchorsNotice, both pinned by tests/kb-nav-notice-cases.json). null = nothing to say. "Many" =
 * at least 10 rows, or at least a quarter of the rows the graph had. The reasons are the console's own counts, largest first, zero counts
 * left out. Order: error, then truncated, then skipped rows.
 */
/**
 * The delay before the ONE retry of an anchor index the console answered 503 with Retry-After ("being built, no cache yet"): the header's
 * whole seconds, clamped to 1..30; an HTTP date, a missing or unreadable value: 5. Same rule as KbAnchorContract.retryAfterSeconds.
 */
function retryAfterSeconds(header) {
  const t = typeof header === "string" ? header.trim() : "";
  if (!/^[0-9]{1,6}$/.test(t)) return 5;
  return Math.min(30, Math.max(1, Number(t)));
}

/** The sentence for a 413: the console refuses an index that is still too large after truncation (same wording as KbAnchorContract). */
function anchorsTooLargeNotice(project) {
  return `Corvin links for ${project}: the console refuses this knowledge base's anchor index as too large, so file lenses and evidence chips are off (links by id still work).`;
}

/** kb.error_reason as the notice shows it: any string, control characters out, at most 40 characters; anything else null. Same as Java. */
function errorReasonOf(v) {
  if (typeof v !== "string") return null;
  const t = v.replace(/[^A-Za-z0-9_ .-]/g, "").slice(0, 40);
  return t || null;
}

function anchorsNotice(kb, truncated = false) {
  if (!kb || typeof kb !== "object") return null;
  const why = () => {
    const r = kb.skipped_reasons;
    if (!r) return "";
    const parts = SKIP_REASONS.map((k, i) => [k, r[k] || 0, i]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1] || a[2] - b[2]);
    return parts.length ? ` (${parts.map(([k, n]) => `${k.replace(/_/g, " ")}: ${n}`).join(", ")})` : "";
  };
  const skipped = Number.isInteger(kb.skipped) ? kb.skipped : 0;
  const total = skipped + (Number.isInteger(kb.entities) ? kb.entities : 0);
  if (kb.graph_state === "error") {
    const er = errorReasonOf(kb.error_reason);
    if (er === "budget_exceeded") {
      return `Corvin links for ${kb.project}: the console stopped indexing this knowledge base - the build exceeded its work budget${why()}; file lenses and evidence chips are off.`;
    }
    if (er && er !== "all_skipped") {
      // a reason this editor does not know yet (graph_unreadable, a later one): named as the console wrote it
      return `Corvin links for ${kb.project}: the console could not index this knowledge base (${er.replace(/_/g, " ")})${why()}; file lenses and evidence chips are off.`;
    }
    return skipped > 0
      ? `Corvin links for ${kb.project}: the console could not index this knowledge base - all ${skipped} entries were skipped${why()}.`
      : `Corvin links for ${kb.project}: the console could not read this knowledge base's graph.`;
  }
  if (truncated === true) {
    return `Corvin links for ${kb.project}: the knowledge base is too large for the anchor index - its entries come without paths, docs, commits and evidence, so file lenses and evidence chips are off.`;
  }
  if (skipped > 0 && (skipped >= 10 || skipped * 4 >= total)) {
    return `Corvin links for ${kb.project}: ${skipped} of ${total} knowledge-base entries were skipped by the console${why()}; links to them will not work.`;
  }
  return null;
}

module.exports = { compileGlob, globOf, fnmatch, globBudget, GLOB_STEP_BUDGET, MAX_COMPILED_CHARS, COMPILE_COST, MAX_ENTRY, kmpIndexOf, globMatchAny, normaliseRemote, remotesOfGitConfig, parseAnchors, AnchorIndex, AnchorsInvalid, lensTitles,
  splitRepo, EVIDENCE_KINDS, SHA_RE, PID_RE, REPO_NAME_RE, LIVE, SKIP_REASONS, anchorsNotice, anchorsTooLargeNotice, retryAfterSeconds, errorReasonOf };
