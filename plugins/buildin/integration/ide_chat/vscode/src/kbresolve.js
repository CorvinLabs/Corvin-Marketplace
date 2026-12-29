// The resolution rules both editors share (Corvin-Knowledge ADR-2351 decisions 4-6, kb_model.Index.resolve), kept free of `vscode` so the
// node tests and the JetBrains port (jetbrains/.../KbResolve.java) are held to ONE case file: tests/kb-nav-resolve-cases.json.
//   contextOrder(facts)            which knowledge bases are asked first for a bare id, in order
//   resolveId(kbs, order, id)      the winning knowledge base's entries for an id (a renumbered id through its former ids), the others
//   evidenceBase(...)              where a task's done_evidence path lies: the knowledge base's own repository, or a named repository
// Pure: no I/O. Entities are identified by their key (uid, or the id without one); the callers map keys back to their own objects.
"use strict";

const PID_RE = /^[a-z0-9][a-z0-9-]{0,27}$/;

/**
 * The knowledge bases to ask, in order (ADR-2351 decision 4):
 *   1. (qualified references never get here)
 *   2. docKbs      - the knowledge bases whose folder holds the document
 *   3. projectKbs  - registered projects whose folder holds the document; then repoMapKb - the repo map entry's `kb` for the document's
 *                    repository; then `corvin` when the document lies in Corvin's own source checkout
 *   4. fromProject - the project the reader shows; chatProject - the chat's project
 *   5. corvin
 */
function contextOrder(facts) {
  const f = facts || {};
  const order = [];
  const add = (pid) => { if (typeof pid === "string" && PID_RE.test(pid) && !order.includes(pid)) order.push(pid); };
  for (const p of f.docKbs || []) add(p);
  for (const p of f.projectKbs || []) add(p);
  add(f.repoMapKb);
  if (f.corvinSource === true) add("corvin");
  add(f.fromProject);
  add(f.chatProject);
  add("corvin");
  return order;
}

/**
 * kb_model.Index.resolve for one knowledge base: the id's entries (superseded twins drop out unless all are), else - only when NO entry
 * carries the id - the entries renumbered FROM it (renumbered_from / the anchor index's former_ids): the live id always wins.
 * kb: {byId(id) -> [{key, id, status}], byAlias(id) -> [{key, ...}]} (lookups, so a large knowledge base is not scanned per call).
 */
function resolveInKb(kb, id) {
  const hits = kb.byId(id) || [];
  if (hits.length) {
    const live = hits.filter((e) => e.status !== "superseded");
    return { keys: (live.length ? live : hits).map((e) => e.key), alias: null };
  }
  const byAlias = (kb.byAlias && kb.byAlias(id)) || [];
  return { keys: byAlias.map((e) => e.key), alias: byAlias.length ? id : null };
}

/** The lookups of resolveInKb from plain lists (the shared case file): ents [{key, id, status}], former {key: [ids]}. */
function fromLists(kb) {
  const ents = kb.ents || [];
  const former = kb.former || {};
  return { project: kb.project, byId: (id) => ents.filter((e) => e.id === id),
    byAlias: (id) => ents.filter((e) => Array.isArray(former[e.key]) && former[e.key].includes(id)) };
}

/**
 * kbs: [{project, byId, byAlias}] in the callers' own order (see resolveInKb); order: contextOrder(...).
 * Returns {winner: {project, keys, alias} | null, others: [{project, keys, alias}], ambiguous}. The first knowledge base of the order that
 * answers wins; every other one that answers is named, never hidden; when only a knowledge base outside the order answers, it wins.
 */
function resolveId(kbs, order, id) {
  const byProject = new Map((kbs || []).map((k) => [k.project, k]));
  const asked = [...order, ...[...byProject.keys()].filter((p) => !order.includes(p))];
  let winner = null;
  const others = [];
  for (const pid of asked) {
    const kb = byProject.get(pid);
    if (!kb) continue;
    const r = resolveInKb(kb, id);
    if (!r.keys.length) continue;
    const h = { project: pid, keys: r.keys, alias: r.alias };
    if (!winner && order.includes(pid)) winner = h;
    else others.push(h);
  }
  if (!winner && others.length) winner = others.shift();
  return { winner, others, ambiguous: !!winner && winner.keys.length > 1 };
}

/**
 * Where a task's done_evidence path is relative to (kb.py's _repo_dir): without a repository, or naming the knowledge base's own repository
 * (the folder name of its repo_path) or the knowledge base itself (its project id), the knowledge base's own repository -> {kb: true};
 * any other name -> {repo: <name>}. A `repo:<Repo>/` prefix on the path outranks the evidence's `repo` field (the caller splits it).
 */
function evidenceBase(evRepo, kbRepoPath, kbProject) {
  const repo = typeof evRepo === "string" && evRepo ? evRepo : null;
  if (!repo) return { kb: true };
  const base = typeof kbRepoPath === "string" && kbRepoPath ? kbRepoPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : null;
  if (base && repo.toLowerCase() === base.toLowerCase()) return { kb: true };
  if (kbProject && repo === kbProject) return { kb: true };
  return { repo };
}

const REPO_PREFIX_RE = /^repo:([A-Za-z0-9][A-Za-z0-9._-]{0,99})\//;

/**
 * A path a knowledge base writes (`paths:`, `docs:`, done_evidence; optionally `repo:<Repo>/<rest>`), checked by its TEXT before anything
 * touches the file system: backslashes read as `/`, then the rest must be relative and plain - not empty, no NUL, no leading `/` or `~`
 * (an absolute or UNC path: `//host/share` would make Windows contact that host), no drive (`C:`), no part with `:` (a drive later in the
 * path, an alternate data stream), no empty part inside (`a//b`) and no `..` part. Returns {repo, rest} or {refused: <why>}. The JetBrains host runs the same rule
 * (KbAnchorContract.safeKbPath) on the same cases (tests/kb-nav-path-cases.json).
 */
function safeKbPath(value) {
  if (typeof value !== "string" || !value) return { refused: "empty" };
  if (value.includes("\0")) return { refused: "NUL" };
  const v = value.replace(/\\/g, "/");
  const m = REPO_PREFIX_RE.exec(v);
  const repo = m ? m[1] : null;
  const rest = m ? v.slice(m[0].length) : v;
  if (!rest) return { refused: "empty" };
  if (/^[/~]/.test(rest)) return { refused: "absolute" };
  if (/^[A-Za-z]:/.test(rest)) return { refused: "drive" };
  const parts = rest.split("/");
  if (parts.some((x) => x.includes(":"))) return { refused: "colon" };
  if (parts.slice(0, -1).some((x) => x === "")) return { refused: "empty_part" };     // "a//b": only a trailing "/" may leave a part empty
  if (parts.includes("..")) return { refused: "parent" };
  return { repo, rest };
}

// ---- the frontmatter lists of a knowledge-base file (KB-file lenses / Code Vision) ----------------------------------------------------

/** Frontmatter lines looked at, and the longest line parsed (a longer one is skipped, never matched by a pattern). */
const FM_MAX_LINES = 2000;
const FM_MAX_LINE = 4096;
const isWs = (c) => c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v";
const trimWs = (t) => {
  let a = 0, b = t.length;
  while (a < b && isWs(t[a])) a++;
  while (b > a && isWs(t[b - 1])) b--;
  return t.slice(a, b);
};
const unquote = (v) => {
  const t = trimWs(v);
  return t.length >= 2 && ((t[0] === "'" && t[t.length - 1] === "'") || (t[0] === '"' && t[t.length - 1] === '"')) ? t.slice(1, -1) : t;
};

/**
 * One block-list item of a frontmatter line, parsed by hand (no regex - "  - a" + 100k blanks + "b" cost seconds per pass as
 * /^\s+-\s+(.+?)\s*$/): optional leading blanks, "-", at least one blank, the value; a comment from the first blank followed by "#" is cut;
 * the value is trimmed and unquoted. null when the line is no item or the value is empty. The JetBrains port is
 * KbAnchorContract.frontmatterItem; tests/kb-nav-frontmatter-cases.json pins both.
 */
function frontmatterItem(line) {
  if (typeof line !== "string" || line.length > FM_MAX_LINE) return null;
  let i = 0;
  while (i < line.length && isWs(line[i])) i++;
  if (line[i] !== "-") return null;
  i++;
  if (i >= line.length || !isWs(line[i])) return null;
  let rest = line.slice(i);
  for (let k = 1; k < rest.length; k++) {
    if (rest[k] === "#" && isWs(rest[k - 1])) {
      let c = k - 1;
      while (c > 0 && isWs(rest[c - 1])) c--;
      rest = rest.slice(0, c);
      break;
    }
  }
  const v = unquote(rest);
  return v ? v : null;
}

/** "key: rest" of a frontmatter line by hand ([A-Za-z_][\w-]*, then ":"), or null. */
const keyStart = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95;
const keyChar = (c) => keyStart(c) || (c >= 48 && c <= 57) || c === 45;
function frontmatterKey(line) {
  if (!line || !keyStart(line.charCodeAt(0))) return null;
  let i = 1;
  while (i < line.length && keyChar(line.charCodeAt(i))) i++;
  if (line[i] !== ":") return null;
  return { key: line.slice(0, i), rest: trimWs(line.slice(i + 1)) };
}

/**
 * The `paths:`, `docs:` and `commits:` lists of a knowledge-base file's frontmatter: {field: {line, items: [{value, line}]}} - block lists
 * ("- value") and inline lists ("[a, b]"). `lines` are the file's lines (the frontmatter starts with "---" on the first); at most
 * FM_MAX_LINES are read and a line longer than FM_MAX_LINE is skipped. The same function as KbAnchorContract.frontmatterLists.
 */
function frontmatterLists(lines) {
  const out = {};
  if (!Array.isArray(lines) || lines.length < 2 || trimWs(String(lines[0])) !== "---") return out;
  let cur = null;
  for (let i = 1; i < Math.min(lines.length, FM_MAX_LINES); i++) {
    const t = String(lines[i]);
    if (t.length > FM_MAX_LINE) continue;
    if (trimWs(t) === "---") break;
    const k = frontmatterKey(t);
    if (k) {
      cur = null;
      if (!["paths", "docs", "commits"].includes(k.key)) continue;
      const entry = { line: i, items: [] };
      out[k.key] = entry;
      if (k.rest.startsWith("[")) {
        let inner = k.rest.slice(1);
        if (inner.endsWith("]")) inner = inner.slice(0, -1);
        for (const x of inner.split(",").map(unquote).filter(Boolean)) entry.items.push({ value: x, line: i });
      } else if (!k.rest || k.rest[0] === "#") cur = entry;            // "paths:" or "paths:  # a comment": a block list follows
      continue;
    }
    const v = frontmatterItem(t);
    if (cur && v !== null) cur.items.push({ value: v, line: i });
    else if (cur && trimWs(t) && !isWs(t[0])) cur = null;
  }
  return out;
}

module.exports = { contextOrder, resolveInKb, fromLists, resolveId, evidenceBase, safeKbPath, frontmatterItem, frontmatterLists, FM_MAX_LINE, FM_MAX_LINES };
