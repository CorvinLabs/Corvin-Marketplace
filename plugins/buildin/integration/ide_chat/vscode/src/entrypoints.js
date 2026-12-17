// The visible entry points of the code <-> knowledge base navigation (docs/ADR-0014 decision 1): what the status-bar item says and what
// the grouped list offers for one file. Pure data in, plain data out (no `vscode` import), so the node tests check the words and the
// grouping; kbnav.js turns the model into a QuickPick and extension.js into a status-bar item.
//   `found` is KbNav.anchorsForFile(uri): [{pid, title, constraining: [ent], tasks: {recorded: [{ent, why}], inferred: [{ent, why}]}}]
"use strict";

/** Counts across every knowledge base, each entity once. */
function counts(found) {
  const seen = new Set();
  const out = { decisions: 0, concepts: 0, recorded: 0, inferred: 0 };
  const once = (kind, pid, ent) => {
    const k = `${kind}\0${pid}\0${ent.key}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  };
  for (const f of Array.isArray(found) ? found : []) {
    for (const e of f.constraining || []) if (once("c", f.pid, e)) out[e.type === "concept" ? "concepts" : "decisions"]++;
    for (const t of (f.tasks && f.tasks.recorded) || []) if (once("r", f.pid, t.ent)) out.recorded++;
    for (const t of (f.tasks && f.tasks.inferred) || []) if (once("i", f.pid, t.ent)) out.inferred++;
  }
  out.knowledge = out.decisions + out.concepts;
  out.tasks = out.recorded + out.inferred;
  out.total = out.knowledge + out.tasks;
  return out;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * The status-bar item for the active file. mode "auto" (default): shown while something names the file; "always": also with 0; "never":
 * hidden. text uses the codicons book (decisions and concepts) and checklist (tasks).
 */
function statusModel(found, mode = "auto") {
  const c = counts(found);
  const m = mode === "always" || mode === "never" ? mode : "auto";
  const visible = m === "never" ? false : m === "always" ? true : c.total > 0;
  let text = `$(book) ${c.knowledge}`;
  if (c.tasks > 0) text += ` $(checklist) ${c.tasks}`;
  const lines = [
    c.knowledge === 1 ? "1 decision or concept names this file in its paths:" : `${c.knowledge} decisions and concepts name this file in their paths:`,
    c.tasks ? `${plural(c.tasks, "task touches", "tasks touch")} it (${c.recorded} recorded, ${c.inferred} inferred)` : "No task touches it",
    "Click for the list",
  ];
  return { visible, text, tooltip: lines.join("\n"), counts: c };
}

/**
 * The grouped list behind the status-bar item, the editor-title button, the explorer entry and the keyboard chord: Decisions, Concepts,
 * Tasks (recorded and inferred, never merged), then the actions that belong to the moment. Rows are plain data:
 *   {kind: "separator", label} | {kind: "entity", pid, ent, label, description, detail} | {kind: "action", action, label, description}
 * opts.line: the file is open in an editor (offers "the decision behind this line"); opts.guessed: the repository of the folder is a guess
 * from its name (offers to choose it).
 */
function listModel(found, opts = {}) {
  const rows = [];
  const seen = new Set();
  const groups = [
    ["Decisions", (f) => (f.constraining || []).filter((e) => e.type !== "concept").map((ent) => ({ ent, why: "" }))],
    ["Concepts", (f) => (f.constraining || []).filter((e) => e.type === "concept").map((ent) => ({ ent, why: "" }))],
    ["Tasks: the done evidence names this file", (f) => (f.tasks && f.tasks.recorded) || []],
    ["Tasks: inferred from a decision that constrains this file", (f) => (f.tasks && f.tasks.inferred) || []],
  ];
  for (const [label, pick] of groups) {
    const group = [];
    for (const f of Array.isArray(found) ? found : []) {
      for (const { ent, why } of pick(f)) {
        const k = `${label}\0${f.pid}\0${ent.key}`;
        if (seen.has(k)) continue;
        seen.add(k);
        group.push({ kind: "entity", pid: f.pid, ent, label: ent.id || ent.key, description: `${ent.status || ""} · ${f.title || f.pid}`.replace(/^ · /, ""),
          detail: why ? `${ent.title || ""}  -  ${why}` : ent.title || "" });
      }
    }
    if (group.length) rows.push({ kind: "separator", label: `${label} (${group.length})` }, ...group);
  }
  const actions = [];
  if (opts.line) actions.push({ kind: "action", action: "decisionForLine", label: "$(history) The decision behind the current line", description: "blame, then the ids of that commit" });
  if (opts.guessed) actions.push({ kind: "action", action: "pickRepo", label: "$(repo) Which repository is this folder?", description: "it was guessed from the folder name" });
  if (actions.length) rows.push({ kind: "separator", label: "Actions" }, ...actions);
  return rows;
}

/** Does a line of code carry a knowledge-base id (the lightbulb offers the decision behind it)? */
const ID_ON_LINE = /\b(?:(?:ADR|CONCEPT|IDEA|PLAN|REVIEW|NOTE)-\d{2,5}|[TE]-\d{2,5}|I-\d{2,3})\b/;
const lineHasId = (text) => typeof text === "string" && ID_ON_LINE.test(text);

module.exports = { counts, statusModel, listModel, lineHasId, ID_ON_LINE };
