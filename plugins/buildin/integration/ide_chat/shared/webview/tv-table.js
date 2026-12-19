// The table view of the task switcher (plugin ADR-0007): every visible item as a sortable row, read-only. A row opens through env.open.
// Ported from the console's TableView (pages/tasks/views.tsx).
(function () {
  "use strict";
  const TV = window.TaskViews;
  const { el } = TV;
  const COLS = [
    ["title", "Title"], ["kind", "Kind"], ["status", "Status"], ["priority", "Priority"],
    ["assignee", "Assignee"], ["deadline", "Deadline"], ["progress", "Progress"], ["updated_at", "Updated"],
  ];
  const STATUS_RANK = ["blocked", "in_progress", "open", "complete", "archived"];
  const time = (s) => { const t = Date.parse(s); return Number.isNaN(t) ? null : t; };

  function priorityChip(p) {
    const m = TV.priorityMeta(p);
    const chip = el("span", "tvtb-prio");
    const sw = el("span", "tvtb-swatch");
    sw.setAttribute("aria-hidden", "true");
    if (m.stripe) sw.style.background = m.stripe;
    chip.append(sw, document.createTextNode(m.short));
    chip.title = `${m.label} priority`;
    return chip;
  }
  function sortValue(it, key) {
    switch (key) {
      case "priority": return TV.priorityMeta(it.priority).rank;
      case "status": { const i = STATUS_RANK.indexOf(it.status); return i < 0 ? STATUS_RANK.length : i; }
      case "progress": return TV.displayProgress(it);
      case "deadline": { const t = time(it.deadline); return t === null ? Infinity : t; }
      case "updated_at": { const t = time(it.updated_at); return t === null ? -Infinity : t; }
      case "title": return String(it.title || "").toLowerCase();
      default: return String(it[key] == null ? "" : it[key]).toLowerCase();
    }
  }

  const remembered = new Map();      // project id -> {key, dir}: a redraw (new data, the filter) keeps the order the person chose

  TV.register("table", (host, env) => {
    const rows = env.items.filter((i) => env.visible(i));
    if (!rows.length) { host.appendChild(TV.empty("No items match these filters.")); return { dispose() {} }; }
    let sort = remembered.get(env.pid) || { key: "deadline", dir: 1 };
    const scroller = el("div", "tvtb-scroll");
    host.appendChild(scroller);

    function draw() {
      const sorted = rows.map((it, n) => ({ it, n })).sort((a, b) => {
        const x = sortValue(a.it, sort.key), y = sortValue(b.it, sort.key);
        return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || a.n - b.n;
      }).map((r) => r.it);
      scroller.textContent = "";
      const table = el("table", "tvtb");
      const tr = el("tr");
      for (const [key, label] of COLS) {
        const th = el("th");
        th.setAttribute("aria-sort", sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none");
        const b = el("button", "tvtb-sort");
        b.type = "button";
        b.dataset.key = key;
        b.append(document.createTextNode(label), el("span", "tvtb-arrow", sort.key === key ? (sort.dir === 1 ? "▲" : "▼") : ""));
        b.addEventListener("click", () => { sort = { key, dir: sort.key === key ? -sort.dir : 1 }; remembered.set(env.pid, sort); draw(); const nb = scroller.querySelector(`button[data-key="${key}"]`); if (nb) nb.focus(); });
        th.appendChild(b);
        tr.appendChild(th);
      }
      const thead = el("thead");
      thead.appendChild(tr);
      table.appendChild(thead);
      const tbody = el("tbody");
      for (const it of sorted) tbody.appendChild(row(it));
      table.appendChild(tbody);
      scroller.appendChild(table);
    }

    function row(it) {
      const { id, title } = env.shortId(it.title);
      const r = el("tr", "tvtb-row");
      r.tabIndex = 0;
      r.dataset.itemId = String(it.id);
      r.setAttribute("aria-label", `${id ? id + " " : ""}${title}`);
      const t = el("td", "tvtb-title");
      const inner = el("div", "tvtb-title-in");
      if (id) inner.append(el("span", "tvtb-id", id), document.createTextNode(" "));
      inner.appendChild(document.createTextNode(title));
      inner.title = String(it.title || "");
      t.appendChild(inner);
      const st = el("td");
      const stIn = el("div", "tvtb-status");
      stIn.append(TV.statusDot(it.status), el("span", null, TV.statusMeta(it.status).label));
      st.appendChild(stIn);
      const dl = el("td", "tvtb-deadline" + (it.overdue ? " overdue" : ""));
      if (it.deadline) {
        const isClosed = it.status === "complete" || it.status === "archived";
        dl.textContent = isClosed ? TV.formatUtc(it.deadline) : (it.overdue ? "⚠ " : "") + TV.formatCountdown(it.deadline, env.now);
        dl.title = String(it.deadline);
      } else dl.textContent = "—";
      const pr = el("td");
      pr.appendChild(priorityChip(it.priority));
      const pg = el("td");
      const pgIn = el("div", "tvtb-prog");
      const pv = TV.displayProgress(it);
      pgIn.append(TV.progressBar(pv, it.status), el("span", "tvtb-pct", `${Math.round(Number(pv) || 0)}%`));
      pg.appendChild(pgIn);
      r.append(t, el("td", "tvtb-kind", TV.kindMeta(it.kind).label), st, pr, el("td", "tvtb-assignee", it.assignee || "—"), dl, pg,
        el("td", "tvtb-updated", TV.formatUtc(it.updated_at)));
      const go = () => env.open(it);
      r.addEventListener("click", go);
      r.addEventListener("keydown", (e) => { if (e.target === r && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); go(); } });
      return r;
    }
    draw();
    return { dispose() {} };
  });
})();
