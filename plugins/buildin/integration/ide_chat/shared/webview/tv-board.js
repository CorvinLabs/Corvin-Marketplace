// The board view of the task switcher (plugin ADR-0007): one column per status, read-only. Moving a task is the knowledge base's job
// (`kb task ...`), so a card only opens (env.open) and there is no drag and drop. Ported from the console's BoardView (pages/tasks/views.tsx).
(function () {
  "use strict";
  const TV = window.TaskViews;
  const { el } = TV;

  function approvalText(state) {
    return ({ pending: "Decision pending", suggested: "Suggested", approved: "Go", rejected: "No-go" })[state] || null;
  }
  function evidenceText(ev, conflict) {
    if (!ev) return null;
    if (conflict) return "Evidence disagrees";
    if (ev.state === "ok") return "Verified";
    if (ev.state === "unverified") return "Unverified";
    return `Evidence ${ev.score_pct != null ? ev.score_pct : 0}%`;
  }
  /** The topmost ancestor of an item (guarded against a cycle). */
  function topOf(it, byId) {
    let cur = it.parent_id ? byId.get(it.parent_id) : undefined;
    for (let i = 0; cur && cur.parent_id && i < 64; i++) cur = byId.get(cur.parent_id);
    return cur;
  }
  const closed = (it) => it.status === "complete" || it.status === "archived";

    function priorityChip(p) {
    const m = TV.priorityMeta(p);
    const chip = el("span", "tvb-prio" + (p === "critical" ? " crit" : ""));
    const sw = el("span", "tvb-swatch");
    sw.setAttribute("aria-hidden", "true");
    if (m.stripe) sw.style.background = m.stripe;
    chip.append(sw, document.createTextNode(m.short));
    chip.title = `${m.label} priority`;
    return chip;
  }

  function card(it, env) {
    const { id, title } = env.shortId(it.title);
    const m = TV.priorityMeta(it.priority);
    const c = el("div", "tvb-card");
    c.tabIndex = 0;
    c.setAttribute("role", "button");
    c.dataset.itemId = String(it.id);
    c.setAttribute("aria-label", `${id ? id + " " : ""}${title}, ${TV.statusMeta(it.status).label}, ${m.label} priority`);
    if (m.stripe) c.style.borderLeftColor = m.stripe;
    const head = el("div", "tvb-head");
    const t = el("div", "tvb-title");
    if (id) t.append(el("span", "tvb-id", id), document.createTextNode(" "));
    t.append(document.createTextNode(title));
    head.append(t, priorityChip(it.priority));
    c.appendChild(head);
    const root = topOf(it, env.byId);
    if (root) c.appendChild(el("div", "tvb-root", env.shortId(root.title).title));
    const meta = el("div", "tvb-meta");
    meta.appendChild(el("span", "tvb-kind", TV.kindMeta(it.kind).label));
    const left = it.deadline && !closed(it) ? TV.formatCountdown(it.deadline, env.now) : "—";
    if (left !== "—") {
      const d = el("span", "tvb-deadline" + (it.overdue ? " overdue" : ""), (it.overdue ? "⚠ " : "due in ") + left);
      d.title = String(it.deadline);
      meta.appendChild(d);
    }
    if (it.assignee) meta.appendChild(el("span", "tvb-assignee", "@" + it.assignee));
    const ap = approvalText(it.approval_state);
    if (ap) meta.appendChild(el("span", "tvb-tag", ap));
    const ev = evidenceText(it.evidence, it.claim_conflict);
    if (ev) meta.appendChild(el("span", "tvb-tag" + (it.claim_conflict ? " bad" : it.evidence && it.evidence.state === "ok" ? " good" : ""), ev));
    if (Array.isArray(it.labels) && it.labels.includes("ready")) {
      const r = el("span", "tvb-tag good", "Ready");
      r.title = "Ready to implement: the decisions this work implements are ready to build";
      meta.appendChild(r);
    }
    c.appendChild(meta);
    // evidence chips (Corvin-Knowledge T-0604): where a finished task's work lives - the host opens it from its own anchor index
    const chips = env.evidenceChips ? env.evidenceChips(it) : null;
    const uid = chips && env.uidOf ? env.uidOf(it) : null;
    if (chips && uid) {
      const row = el("div", "tvb-chips");
      for (const [kind, label, what] of [["call_site", "code", "the call site"], ["e2e_test", "test", "the end-to-end test"], ["commit", "commit", "the commit"]]) {
        if (!chips[kind]) continue;
        const b = el("button", "tvb-chip", label);
        b.type = "button";
        b.dataset.kind = kind;
        b.title = `Open ${what}: ${chips[kind]}`;
        b.setAttribute("aria-label", `Open ${what} ${chips[kind]}`);
        b.addEventListener("click", (e) => { e.stopPropagation(); env.openEvidence(uid, kind); });
        b.addEventListener("keydown", (e) => e.stopPropagation());
        row.appendChild(b);
      }
      if (row.childNodes.length) c.appendChild(row);
    }
    if (it.status === "in_progress" && it.progress != null) {
      const row = el("div", "tvb-prog");
      row.append(TV.progressBar(it.progress, it.status), el("span", "tvb-pct", `${Math.round(Number(it.progress) || 0)}%`));
      c.appendChild(row);
    }
    const go = () => env.open(it);
    c.addEventListener("click", go);
    c.addEventListener("keydown", (e) => {
      if (e.target !== c) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
    });
    return c;
  }

  TV.register("board", (host, env) => {
    const dl = (i) => (i.deadline && !Number.isNaN(Date.parse(i.deadline)) ? Date.parse(i.deadline) : Infinity);
    const cols = {};
    for (const s of TV.BOARD_COLUMNS) cols[s] = [];
    let other = 0, shown = 0;
    for (const it of env.items) {
      if (TV.kindMeta(it.kind).container || !env.visible(it)) continue;
      if (cols[it.status]) { cols[it.status].push(it); shown++; } else other++;     // a status outside the four has no lane (the table shows it)
    }
    if (shown === 0 && other === 0) { host.appendChild(TV.empty("No items match these filters.")); return { dispose() {} }; }
    for (const s of TV.BOARD_COLUMNS) {
      cols[s].sort((a, b) => Number(!!b.overdue) - Number(!!a.overdue) || TV.priorityMeta(a.priority).rank - TV.priorityMeta(b.priority).rank || dl(a) - dl(b));
    }
    const wrap = el("div", "tvb-board");
    const wide = window.matchMedia("(min-width: 720px)");
    const sections = [];
    for (const s of TV.BOARD_COLUMNS) {
      const m = TV.statusMeta(s);
      const sec = el("details", "tvb-col");
      sec.dataset.status = s;
      const sum = el("summary", "tvb-col-head");
      sum.append(TV.statusDot(s), el("span", "tvb-col-name", m.label), el("span", "tvb-count", String(cols[s].length)));
      sec.appendChild(sum);
      const body = el("div", "tvb-col-body");
      if (!cols[s].length) body.appendChild(el("p", "tvb-none muted", "Nothing here"));
      for (const it of cols[s]) body.appendChild(card(it, env));
      sec.appendChild(body);
      sec.open = cols[s].length > 0 && !(s === "complete" && !wide.matches);
      sections.push(sec);
      wrap.appendChild(sec);
    }
    // side by side every column is always open (the summary is then not a control); stacked, each one collapses
    const sync = () => { if (wide.matches) for (const sec of sections) sec.open = true; };
    sync();
    if (wide.addEventListener) wide.addEventListener("change", sync);
    host.appendChild(wrap);
    if (other) host.appendChild(el("p", "tvb-note muted", `${other} item${other === 1 ? "" : "s"} with another status ${other === 1 ? "is" : "are"} not on the board; the table lists everything.`));
    return { dispose() { if (wide.removeEventListener) wide.removeEventListener("change", sync); } };
  });
})();
