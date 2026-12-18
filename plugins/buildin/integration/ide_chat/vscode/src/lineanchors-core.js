"use strict";
// The parts of the line-level anchors (Corvin-Knowledge ADR-2355) that need no editor: the request url, which rows carry a line, which
// rows cover a line, the lens title. Kept apart from lineanchors.js so node's own test runner can load them without `vscode`.

const LINE_KINDS = new Set(["declared", "mention", "blame"]);
const RANK = { declared: 0, mention: 1, blame: 2, evidence: 3, path: 4, touched: 5 };
const KIND_WORDS = {
  declared: "declared by the entry", mention: "named on this line", blame: "introduced by a bound commit",
  evidence: "task evidence", path: "named in paths:", touched: "touched by a bound commit",
};
const QUALITY_WORDS = {
  ambiguous: "the id is shared by two entries", former: "the id was renumbered", stale: "the lines no longer exist",
  edited: "the lines were edited since", shifted: "the lines moved since", unpinned: "no commit is pinned", gone: "the file is gone",
  rewritten: "the lines were rewritten", bulk: "a mass commit",
};

// text from a repository in a hover: angle brackets are replaced (never merely escaped - no tag shape reaches the hover at all), the rest escaped
const mdEscape = (s) => String(s).replace(/</g, "\u2039").replace(/>/g, "\u203a").replace(/[\\`*_{}[\]()#+\-.!|~&]/g, "\\$&");

/** The url of one question; every part is encoded, so the relay allowlist (an exact shape) admits exactly these. */
function codeAnchorsPath(pid, q) {
  const base = `/v1/console/plugins/corvin-knowledge/code-anchors?project=${pid}`;
  if (q.entity) return `${base}&entity=${encodeURIComponent(q.entity)}`;
  return `${base}&repo=${encodeURIComponent(q.repo)}&path=${encodeURIComponent(q.path)}`;
}

/** Rows that carry a line (not file-level ones), strongest kind first, one per (entity, start line, kind). */
function lineRows(rows) {
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    if (!LINE_KINDS.has(r.k) || !(r.s > 0)) continue;
    const key = `${r.u || r.e}\0${r.s}\0${r.k}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out.sort((a, b) => (RANK[a.k] - RANK[b.k]) || (a.s - b.s) || String(a.e).localeCompare(String(b.e)));
}

/** The rows whose range covers `line` (1-based). */
function rowsAt(rows, line) {
  return lineRows(rows).filter((r) => r.s <= line && line <= r.s + Math.max(r.n, 1) - 1);
}

/** The lens title for the entities anchored at one line: `ADR-0314 · title`, or `ADR-0314, ADR-2125 +2`. */
function lensTitle(rows, titleOf) {
  const ids = [];
  for (const r of rows) if (!ids.includes(r.e)) ids.push(r.e);
  if (ids.length === 1) {
    const t = titleOf(rows[0]);
    return t ? `$(lightbulb) ${ids[0]} · ${t.length > 48 ? `${t.slice(0, 47)}…` : t}` : `$(lightbulb) ${ids[0]}`;
  }
  return `$(lightbulb) ${ids.slice(0, 2).join(", ")}${ids.length > 2 ? ` +${ids.length - 2}` : ""}`;
}

/** The first `limit` characters of the section headed `## <name>` of a Markdown body ("" when there is none). */
function extractSection(markdown, name, limit = 500) {
  const text = String(markdown || "");
  const m = new RegExp(`^#{2,3}\\s+${name}\\b[^\\n]*\\n([\\s\\S]*?)(?=^#{1,3}\\s|(?![\\s\\S]))`, "mi").exec(text);
  if (!m) return "";
  const body = m[1].replace(/<[^>]*>/g, "").replace(/\n{2,}/g, "\n").trim();
  return body.length > limit ? `${body.slice(0, limit - 1)}…` : body;
}

/**
 * The chat prefill for "ask about this line": where the line is, and for each entity bound to it its id, status, the kind of binding,
 * the commit, and the core of what it decides - so the answer starts from the recorded decision, not from a guess. Superseded entries are
 * labelled as such. At most `maxEntries` entries and `maxChars` characters; what was cut is said.
 */
function composePrompt({ repo, path: p, line, entries }, maxEntries = 6, maxChars = 3600) {
  const head = `Explain the code at ${p}:${line} (${repo}). The knowledge base binds these entries to that line:`;
  const out = [head];
  let cut = 0;
  entries.forEach((e, i) => {
    if (i >= maxEntries) { cut += 1; return; }
    const how = [e.kind, e.commit ? `commit ${String(e.commit).slice(0, 9)}` : "", e.sym ? `in ${e.sym}` : ""].filter(Boolean).join(", ");
    let block = `- ${e.id}${e.status ? ` (${e.status})` : ""} ${e.title || ""} [${how}]`;
    if (e.status === "superseded") block += " - SUPERSEDED: follow its successor before relying on it";
    if (e.decision) block += `\n  Decides: ${e.decision.replace(/\n/g, "\n  ")}`;
    if (e.dependsOn && e.dependsOn.length) block += `\n  Depends on: ${e.dependsOn.slice(0, 6).join(", ")}`;
    out.push(block);
  });
  if (cut) out.push(`(${cut} more not shown)`);
  let text = out.join("\n");
  if (text.length > maxChars) text = `${text.slice(0, maxChars - 1)}…`;
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}

module.exports = { extractSection, composePrompt, LINE_KINDS, RANK, KIND_WORDS, QUALITY_WORDS, mdEscape, codeAnchorsPath, lineRows, rowsAt, lensTitle };
