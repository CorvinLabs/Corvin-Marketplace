// The timeline view of the task switcher (plugin ADR-0007): the console's TimelineView (tasks/views.tsx, encodings.ts buildTimeline / itemSpan /
// timeTicks) as plain DOM. Read-only: a click or Enter on a row or a bar reads the item (env.open); nothing is written.
// The model (rows in tree order, one shared domain, positions 0..1, ticks) has no DOM and is exported as TaskViews.timelineModel so it can be tested.
(function (root) {
  "use strict";
  const TV = root.TaskViews;
  const DAY = 86400000;

  // ---- model ------------------------------------------------------------------------------------------------------------------
  /** ISO string -> ms; a bare date is the start of that day, or its last second when it is a deadline. Anything unparseable is null. */
  function ts(iso, endOfDay) {
    if (!iso || typeof iso !== "string") return null;
    const t = Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
    if (Number.isNaN(t)) return null;
    return iso.length === 10 && endOfDay ? t + DAY - 1000 : t;
  }
  /** The span an item occupies: start (or created) -> deadline (or completion). */
  function itemSpan(it) {
    const end = ts(it.deadline, true) ?? (it.status === "complete" ? ts(it.completed_at) : null);
    const start = ts(it.start_at) ?? (end !== null ? ts(it.created_at) : null);
    return { start, end };
  }
  const isPointItem = (it) => it.category === "gate" || it.category === "checkpoint";

  /** Day/week/month ticks for the domain: at most about 8, labels en-US UTC. */
  function timeTicks(lo, hi) {
    const span = hi - lo;
    const steps = [DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 91 * DAY, 182 * DAY];
    let step = steps.find((s) => span / s <= 8) ?? 365 * DAY;
    while (span / step > 8) step *= 2;
    const out = [];
    for (let t = Math.ceil(lo / DAY) * DAY; t <= hi; t += step) {
      out.push({ at: t, label: new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) });
    }
    return out;
  }

  /** Tree rows with depth: roots (and items whose parent is unknown) by sort_key then natural title, children below them, indented. */
  function treeRows(items, visible) {
    const byId = new Map();
    for (const i of items) byId.set(i.id, i);
    const kids = new Map();
    for (const i of items) {
      const p = i.parent_id && byId.has(i.parent_id) && i.parent_id !== i.id ? i.parent_id : null;
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(i);
    }
    const order = (a, b) => (a.sort_key ?? 0) - (b.sort_key ?? 0) || String(a.title).localeCompare(String(b.title), undefined, { numeric: true });
    const rows = [];
    const seen = new Set();
    const walk = (it, depth) => {
      if (seen.has(it.id) || depth > 64) return;       // a parent cycle in the data must not loop
      seen.add(it.id);
      if (!visible || visible(it)) rows.push({ item: it, depth });
      for (const c of (kids.get(it.id) || []).slice().sort(order)) walk(c, depth + 1);
    };
    for (const r of (kids.get(null) || []).slice().sort(order)) walk(r, 0);
    return rows;
  }

  /** Rows in tree order with positions on one shared domain. Below two dated items there is no axis: domain stays null. */
  function build(items, nowMs, visible) {
    const base = treeRows(items || [], visible);
    const spans = base.map((r) => ({ r, ...itemSpan(r.item) }));
    const blank = (r) => ({ item: r.item, depth: r.depth, x0: null, x1: null, point: null, pointKind: null });
    const pts = [];
    for (const s of spans) {
      if (s.end !== null) pts.push(s.end);
      if (s.start !== null && !isPointItem(s.r.item)) pts.push(s.start);
    }
    const datable = spans.filter((s) => s.end !== null).length;
    if (datable < 2 || pts.length < 2) return { domain: null, now: null, rows: base.map(blank), ticks: [], datable };
    let lo = Math.min(...pts, nowMs), hi = Math.max(...pts, nowMs);
    const pad = Math.max((hi - lo) * 0.03, DAY / 2);
    lo -= pad; hi += pad;
    const x = (t) => (t - lo) / (hi - lo);
    const rows = spans.map(({ r, start, end }) => {
      if (end === null) return blank(r);
      if (isPointItem(r.item)) return { ...blank(r), point: x(end), pointKind: "milestone" };
      if (start === null || start >= end) return { ...blank(r), point: x(end), pointKind: "deadline" };
      return { ...blank(r), x0: x(start), x1: x(end) };
    });
    return { domain: [lo, hi], now: x(nowMs), rows, ticks: timeTicks(lo, hi).map((t) => ({ ...t, x: x(t.at) })), datable };
  }

  // ---- view -------------------------------------------------------------------------------------------------------------------
  const pct = (v) => `${(v * 100).toFixed(3)}%`;

  function legend() {
    const { el } = TV;
    const lg = el("div", "tvt-legend muted");
    lg.setAttribute("aria-label", "Legend");
    const entry = (swatchCls, label, fill) => {
      const e = el("span", "tvt-leg");
      const s = el("span", `tvt-sw ${swatchCls}`);
      if (fill) s.style.background = fill;
      e.append(s, document.createTextNode(label));
      return e;
    };
    lg.appendChild(entry("tvt-sw-open", "Open"));
    for (const s of ["in_progress", "blocked", "complete"]) lg.appendChild(entry("tvt-sw-bar", TV.statusMeta(s).label, TV.statusMeta(s).fill));
    lg.append(entry("tvt-sw-gate", "Gate"), entry("tvt-sw-due", "Deadline, no start"), entry("tvt-sw-now", "Now"));
    return lg;
  }

  function tipLines(it) {
    const lines = [TV.statusMeta(it.status).label];
    if (it.start_at) lines.push(`Start ${TV.formatUtc(it.start_at)}`);
    if (it.deadline) lines.push(`Due ${TV.formatUtc(it.deadline)}`);
    else if (it.completed_at) lines.push(`Completed ${TV.formatUtc(it.completed_at)}`);
    lines.push(`Progress ${Math.round(TV.displayProgress(it))}%`);
    return lines;
  }

  function draw(host, env) {
    const { el } = TV;
    const visible = (i) => (typeof env.visible === "function" ? env.visible(i) : true);
    const tl = build(env.items, env.now, visible);
    if (tl.rows.length === 0) { host.appendChild(TV.empty("No items match these filters.")); return { dispose() {} }; }
    if (!tl.domain) {
      host.appendChild(TV.empty("Not enough dated items for a timeline - give at least two items a deadline. The list view shows everything."));
      return { dispose() {} };
    }

    const wrap = el("div", "tvt");
    wrap.dataset.testid = "timeline-view";
    wrap.appendChild(legend());
    const scroller = el("div", "tvt-scroll");
    const grid = el("div", "tvt-grid");
    grid.setAttribute("role", "list");

    // the header: a label cell and the axis with its ticks (edge ticks are aligned inward so no label is cut off)
    const head = el("div", "tvt-row tvt-head");
    head.appendChild(el("div", "tvt-title tvt-title-head", "Item"));
    const axis = el("div", "tvt-axis");
    for (const t of tl.ticks) {
      const lab = el("span", `tvt-tick${t.x < 0.07 ? " tvt-tick-l" : t.x > 0.93 ? " tvt-tick-r" : ""}`, t.label);
      lab.style.left = pct(t.x);
      axis.appendChild(lab);
    }
    head.appendChild(axis);
    grid.appendChild(head);

    // one tooltip overlay for every mark: fixed, clamped to the viewport
    let tip = null;
    const hideTip = () => { if (tip) { tip.remove(); tip = null; } };
    const showTip = (it, cx, cy) => {
      hideTip();
      tip = el("div", "tvt-tip");
      tip.setAttribute("role", "tooltip");
      tip.appendChild(el("div", "tvt-tip-title", it.title));
      for (const l of tipLines(it)) tip.appendChild(el("div", "tvt-tip-line", l));
      host.appendChild(tip);
      const w = tip.offsetWidth, h = tip.offsetHeight;
      const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
      let left = cx + 12, top = cy + 14;
      if (left + w > vw - 4) left = cx - w - 12;           // flip to the other side of the pointer first
      if (top + h > vh - 4) top = cy - h - 14;
      tip.style.left = `${Math.max(4, Math.min(left, vw - w - 4))}px`;
      tip.style.top = `${Math.max(4, Math.min(top, vh - h - 4))}px`;
    };
    const tipAtElement = (it, node) => { const r = node.getBoundingClientRect(); showTip(it, r.left + r.width / 2, r.bottom); };

    for (const r of tl.rows) {
      const it = r.item;
      const container = TV.kindMeta(it.kind).container;
      const fill = TV.statusMeta(it.status).fill;
      const row = el("div", "tvt-row tvt-item");
      row.setAttribute("role", "listitem");
      row.tabIndex = 0;
      row.dataset.id = it.id;
      const openIt = () => env.open(it);
      row.addEventListener("click", openIt);
      row.addEventListener("keydown", (e) => {
        if ((e.key === "Enter" || e.key === " ") && e.target === row) { e.preventDefault(); openIt(); }
      });
      row.addEventListener("focus", () => tipAtElement(it, row));
      row.addEventListener("blur", hideTip);

      const title = el("div", `tvt-title${container ? " tvt-container" : ""}`);
      title.style.paddingLeft = `${6 + Math.min(r.depth, 6) * 10}px`;
      title.title = String(it.title || "");
      title.append(TV.statusDot(it.status), el("span", "tvt-name", it.title));
      row.appendChild(title);

      const lane = el("div", "tvt-lane");
      for (const t of tl.ticks) { const g = el("span", "tvt-grid-line"); g.style.left = pct(t.x); lane.appendChild(g); }
      const bind = (m) => {
        m.addEventListener("mouseenter", (e) => showTip(it, e.clientX, e.clientY));
        m.addEventListener("mousemove", (e) => showTip(it, e.clientX, e.clientY));
        m.addEventListener("mouseleave", hideTip);
      };
      const label = `${it.title}: ${TV.statusMeta(it.status).label}`;
      if (r.x0 !== null && r.x1 !== null) {
        const bar = el("span", `tvt-mark tvt-span${container ? " tvt-span-container" : ""}${fill ? "" : " tvt-hollow"}${it.overdue ? " tvt-overdue" : ""}`);
        bar.setAttribute("role", "img");
        bar.setAttribute("aria-label", label);
        bar.dataset.bar = it.id;
        bar.style.left = pct(r.x0);
        bar.style.width = `max(4px, ${pct(r.x1 - r.x0)})`;
        if (fill) bar.style.background = fill;
        bind(bar);
        lane.appendChild(bar);
      }
      if (r.point !== null) {
        const pt = el("span", `tvt-mark tvt-point ${r.pointKind === "milestone" ? "tvt-gate" : "tvt-due"}${fill ? "" : " tvt-hollow"}${it.overdue ? " tvt-overdue" : ""}`);
        pt.setAttribute("role", "img");
        pt.setAttribute("aria-label", label);
        pt.dataset.point = it.id;
        pt.style.left = pct(r.point);
        if (fill) pt.style.background = fill;
        bind(pt);
        lane.appendChild(pt);
      }
      if (tl.now !== null) { const n = el("span", "tvt-now"); n.setAttribute("aria-hidden", "true"); n.style.left = pct(tl.now); lane.appendChild(n); }
      row.appendChild(lane);
      grid.appendChild(row);
    }

    scroller.appendChild(grid);
    wrap.appendChild(scroller);
    wrap.appendChild(el("p", "tvt-foot muted", `${tl.datable} of ${tl.rows.length} items are dated; undated items are listed without a bar.`));
    host.appendChild(wrap);
    return { dispose() { hideTip(); } };
  }

  TV.timelineModel = { build, itemSpan, timeTicks, treeRows, ts };
  TV.register("timeline", draw);
})(window);
