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

module.exports = { render, duration, esc, num, PATH };
