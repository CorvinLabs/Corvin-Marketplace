// Pure formatting for the "Active tasks" row (activeTasks.js, Corvin-Knowledge CONCEPT-0157): no `vscode` import,
// so it runs under plain Node (`node --test`, like tasks.js) as well as inside the extension host.
"use strict";

const PATH = "/v1/console/initiatives/tasks?finished_limit=1";      // the console refuses 0 (HTTP 422); finished runs are not drawn

/** Markdown-table-safe: one line, `|` escaped so a title or detail can never split a row. */
function esc(s) {
  return String(s ?? "").replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|").trim();
}
function num(v) { return typeof v === "number" && Number.isFinite(v) ? v : 0; }

/** Running: live from its start; otherwise the duration the console measured (mirrors tv-activity.js's duration()). */
function duration(r, nowMs) {
  if (r && r.status === "running") {
    const t = Date.parse(r.started_at || r.created_at || "");
    if (!Number.isNaN(t)) {
      const s = Math.max(0, Math.round((nowMs - t) / 1000));
      return `${Math.floor(s / 60)}m ${s % 60}s`;
    }
  }
  const s = r && typeof r.duration_s === "number" ? Math.max(0, Math.round(r.duration_s)) : null;
  return s === null ? "—" : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** The console's active runs (`GET` `PATH`'s answer) as Markdown - same fields tv-activity.js draws, one row per run. */
function render(data, now) {
  const totals = (data && typeof data === "object" && data.totals) || {};
  const active = Array.isArray(data && data.active) ? data.active : [];
  const lines = [
    "# Active tasks",
    "",
    `_${num(totals.active)} active · ${num(totals.running)} running · ${num(totals.stale)} stale · generated ${new Date(now).toLocaleTimeString()}_`,
    "",
  ];
  if (!active.length) {
    lines.push("Nothing is running.");
  } else {
    lines.push("| Type | Title | Status | Duration | Detail |", "| --- | --- | --- | --- | --- |");
    for (const r of active) {
      if (!r || typeof r !== "object") continue;
      const detail = [r.subtype, r.detail].filter(Boolean).map(esc).join(" · ");
      lines.push(`| ${esc(r.type_label || r.type || "other")} | ${esc(r.title) || "(untitled)"} | ${esc(r.raw_status || r.status || "unknown")} | ${duration(r, now)} | ${detail} |`);
    }
  }
  lines.push("", "_Read-only. Run “CorvinOS: Open Active Tasks” again, or wait - it refreshes itself while this tab is visible._");
  return lines.join("\n");
}

const ICONS = { running: "sync~spin", stale: "warning", paused: "debug-pause", pending: "clock", failed: "error" };

const oneLine = (v) => String(v ?? "").replace(/[\r\n]+/g, " ").trim();

/** The lines under one run: what the console knows about it, then its sub-steps. Empty values are left out. */
function details(r, now, id) {
  const started = Date.parse(r.started_at || r.created_at || "");
  const fields = [
    ["Status", r.raw_status || r.status || "unknown"],
    ["Duration", duration(r, now)],
    ["Started", Number.isNaN(started) ? "" : new Date(started).toLocaleString()],
    ["Kind", r.subtype],
    ["Detail", r.detail],
    ["Stale", r.stale_reason],
    ["ID", r.id],
  ];
  const rows = fields.filter(([, v]) => oneLine(v)).map(([k, v]) => ({ id: `${id}:${k}`, label: k, description: oneLine(v), tooltip: String(v) }));
  const steps = r.steps && Array.isArray(r.steps.items) ? r.steps.items : [];
  if (steps.length) {
    rows.push({
      id: `${id}:steps`,
      label: "Steps",
      description: `${num(r.steps.running)} running of ${num(r.steps.total)}`,
      children: steps.map((s, i) => ({
        id: `${id}:step:${i}`,
        label: oneLine(s.title) || "(untitled)",
        description: [s.agent_type, s.status, duration(s, now)].filter(Boolean).join(" · "),
        icon: ICONS[s.status] || "circle-outline",
      })),
    });
  }
  return rows;
}

/** The same active runs as tree rows: one group per kind of run, one row per run, its details below it. */
function groups(data, now) {
  const active = Array.isArray(data && data.active) ? data.active : [];
  const byKind = new Map();
  const stale = [];
  active.forEach((r, i) => {
    if (!r || typeof r !== "object") return;
    const kind = String(r.type_label || r.type || "other");
    const title = String(r.title || "(untitled)").replace(/[\r\n]+/g, " ").trim();
    const dead = r.status === "stale";      // a record nothing ended: kept apart, so it cannot bury what really runs
    if (!dead && !byKind.has(kind)) byKind.set(kind, []);
    const id = `run:${kind}:${r.id ?? i}`;      // no list position in it, so a collapsed run stays collapsed
    (dead ? stale : byKind.get(kind)).push({
      id,
      open: true,
      collapsed: dead,
      children: details(r, now, id),
      label: title,
      description: `${r.raw_status || r.status || "unknown"} · ${duration(r, now)}`,
      tooltip: [title, r.subtype, r.detail].filter(Boolean).join("\n"),
      icon: ICONS[r.status] || "circle-outline",
    });
  });
  const out = [...byKind].map(([kind, runs]) => ({ id: `kind:${kind}`, label: kind, description: String(runs.length), runs }));
  if (stale.length) out.push({ id: "stale", label: "Stale", description: `${stale.length} · no sign of life`, collapsed: true, runs: stale });
  return out;
}

module.exports = { render, groups, duration, esc, num, PATH };
