// The task views of the IDE chat (plugin ADR-0007): Board, Table, Timeline, Graph, Team and Activity next to the existing List. This file is the
// registry and the mappings they share; each view is its own file (tv-<name>.js) that calls TaskViews.register(name, draw).
//
//   TaskViews.register("board", (host, env) => { ...draw into host...; return { dispose() {} }; });
//
// env (given by workbench.js, rebuilt on every draw):
//   items      every item of the project, as the console returns them (kind, status, title, parent_id, priority, deadline, start_at,
//              completed_at, updated_at, progress, assignee, labels, overdue, rollup, external_ref, sort_key, child_ids, waiting_on ...)
//   byId       Map id -> item
//   now        ms since epoch
//   pid        the project id; projectTitle() its title
//   q, status  the text and status filter of the view bar; visible(item) applies both (an item is visible when it matches OR a descendant does)
//   open(item) read the item (the reader); ask(text) puts text into the chat input; api(method, path) the allowlisted, read-only console relay
//   shortId(title) -> {id, title} for "T-0001 · Title"; uidOf(item) -> the knowledge-base uid or null
//   refresh()  read everything again
//   reloads    how many reads the person asked for in this project (the refresh button, in any view); a view that caches drops its cache
//              when the number differs from the one it last saw (a refresh in Board is not used up before Team is drawn)
// A view is disposed when the Tasks tab is left or the reader opens over it, and drawn again on return; the filter redraws it once typing
// pauses (200 ms), so a view that reads from the console caches per project (tv-team.js) instead of reading on every drawing.
// A view is read-only: moving a task is the knowledge base's job (`kb task ...`), the IDE only shows and opens.
(function (root) {
  "use strict";

  const views = new Map();
  function register(name, draw) { views.set(name, draw); }

  // Status is the only data colour (the console's hues); "open" is a hollow mark, never a fill. Status never appears as colour alone:
  // every mark also has a label or an icon (accessibility, as in the console).
  const COLORS = {
    open: null, in_progress: "#c08a1e", blocked: "#b0306a", complete: "#2a78c6", archived: null,
    tier1: "#d6b171", tier2: "#ca9b49", tier3: "#775822", baseline: "#8a8a8a",
  };
  const STATUS_ORDER = ["open", "in_progress", "blocked", "complete", "archived"];
  const BOARD_COLUMNS = ["open", "in_progress", "blocked", "complete"];
  const STATUS_META = {
    open: { label: "Open", fill: null },
    in_progress: { label: "In progress", fill: COLORS.in_progress },
    blocked: { label: "Blocked", fill: COLORS.blocked },
    complete: { label: "Complete", fill: COLORS.complete },
    archived: { label: "Archived", fill: null },
  };
  // priority is ordinal: an amber ramp keyed on the tier, never on a measured value
  const PRIORITY_META = {
    critical: { label: "Critical", short: "P0", rank: 0, stripe: COLORS.tier3 },
    high: { label: "High", short: "P1", rank: 1, stripe: COLORS.tier2 },
    medium: { label: "Medium", short: "P2", rank: 2, stripe: COLORS.tier1 },
    low: { label: "Low", short: "P3", rank: 3, stripe: null },
  };
  const KIND_META = {
    initiative: { label: "Initiative", container: true }, epic: { label: "Epic", container: true }, story: { label: "Story", container: true },
    task: { label: "Task", container: false }, subtask: { label: "Subtask", container: false },
    issue: { label: "Issue", container: false }, proposal: { label: "Proposal", container: false },
  };
  // values come FROM THE STORE and may be anything: an unknown one renders as itself, neutrally (a bare lookup once took the console panel down)
  const statusMeta = (s) => STATUS_META[s] || { label: String(s || "Unknown"), fill: null };
  const priorityMeta = (p) => PRIORITY_META[p] || { label: String(p || "Unknown"), short: "P?", rank: 4, stripe: null };
  const kindMeta = (k) => KIND_META[k] || { label: String(k || "Unknown"), container: false };

  /** Progress shown for an item: the rollup for a parent, its own value for a leaf. */
  function displayProgress(it) {
    const kids = Array.isArray(it.child_ids) ? it.child_ids : [];
    if (kids.length > 0 && it.rollup && it.rollup.progress != null) return it.rollup.progress;
    if (it.status === "complete") return 100;
    return it.progress != null ? it.progress : 0;
  }

  /** Fixed en-US UTC date formatting (the console pins it so a screenshot reads the same everywhere). */
  function formatUtc(iso) {
    if (!iso) return "—";
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return "—";
    return `${new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" })} UTC`;
  }
  function formatDuration(seconds) {
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
    const s = Math.abs(Math.round(seconds));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m` : `${s}s`;
  }
  function formatAgo(seconds) {
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "never";
    return seconds < 60 ? "just now" : `${formatDuration(seconds)} ago`;
  }
  /** Countdown text for a deadline; past ones read "overdue by ...". */
  function formatCountdown(iso, nowMs) {
    if (!iso) return "—";
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return "—";
    const diff = t - nowMs;
    const s = Math.floor(Math.abs(diff) / 1000);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    const body = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
    return diff >= 0 ? body : `overdue by ${body}`;
  }

  /** DOM helper used by every view: text only (never innerHTML from data). */
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  /** A small round status mark: a hollow ring for open/archived, a filled dot for the rest, with the label as its tooltip. */
  function statusDot(status) {
    const m = statusMeta(status);
    const d = el("span", `tv-dot tv-st-${status}`);
    d.title = m.label;
    if (m.fill) d.style.background = m.fill;
    return d;
  }
  /** A thin progress bar (0-100). */
  function progressBar(value, status) {
    const bar = el("span", "tv-bar");
    const fill = el("span", "tv-bar-fill");
    fill.style.width = `${Math.max(0, Math.min(100, Number(value) || 0))}%`;
    const m = statusMeta(status);
    if (m.fill) fill.style.background = m.fill;
    bar.appendChild(fill);
    bar.title = `${Math.round(Number(value) || 0)}%`;
    return bar;
  }
  const empty = (text) => el("p", "tv-empty muted", text);

  root.TaskViews = {
    register, views,
    COLORS, STATUS_ORDER, BOARD_COLUMNS, STATUS_META, PRIORITY_META, KIND_META,
    statusMeta, priorityMeta, kindMeta, displayProgress,
    formatUtc, formatDuration, formatAgo, formatCountdown,
    el, statusDot, progressBar, empty,
  };
})(typeof window !== "undefined" ? window : globalThis);
