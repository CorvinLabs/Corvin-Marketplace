// The team view of the task switcher (plugin ADR-0007), read-only: the member register of the project's knowledge base, who worked on what
// in an ISO week, and the history of one work item. It mirrors the console's Team view (team-parts.tsx / team-logic.ts) without any write:
// adding, verifying or assigning a member stays with the console and `kb`. Everything from the server is data and goes in via textContent.
(function () {
  "use strict";
  const TV = window.TaskViews;
  const { el, formatUtc } = TV;
  const FORMER = "former member";
  const WEEK_RE = /^(\d{4})-W(\d{2})$/;

  // ---- pure helpers, ported from team-logic.ts -------------------------------------------------------------------------------
  /** Monday 00:00 UTC of an ISO week, or null for a label that is not a real week. */
  function isoWeekStart(week) {
    const m = WEEK_RE.exec(week);
    if (!m) return null;
    const jan4 = new Date(Date.UTC(Number(m[1]), 0, 4));
    const day = (jan4.getUTCDay() + 6) % 7;
    const start = new Date(jan4.getTime() - day * 86400000 + (Number(m[2]) - 1) * 7 * 86400000);
    return isoWeek(start) === week ? start : null;
  }
  function isoWeek(d) {
    const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7) + 3);
    const firstThu = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
    const w = 1 + Math.round(((t.getTime() - firstThu.getTime()) / 86400000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
    return `${t.getUTCFullYear()}-W${String(w).padStart(2, "0")}`;
  }
  function shiftWeek(week, delta) {
    const s = isoWeekStart(week);
    return s ? isoWeek(new Date(s.getTime() + delta * 7 * 86400000)) : week;
  }
  /** The person an entry is attributed to: the member it was recorded for, else the raw actor. */
  function whoDid(h) {
    const s = (v) => (typeof v === "string" && v ? v : null);
    return s(h.member_login) || s(h.member) || s(h.actor) || "unknown";
  }
  const one = (v) => (typeof v === "string" || typeof v === "number" ? String(v) : "?");
  const list = (v) => (Array.isArray(v) ? (v.length ? v.map(one).join(", ") : "none") : v === null || v === undefined || v === "" ? "none" : one(v));
  /** One line per history entry, e.g. "status: open → in_progress". */
  function historyText(h) {
    if (!h || typeof h.op !== "string" || !h.op) return "unknown change";
    switch (h.op) {
      case "new": return "created";
      case "transition": return `status: ${list(h.from)} → ${list(h.to)}`;
      case "assign": return `${h.field || "assignee"}: ${list(h.from_login != null ? h.from_login : h.from)} → ${list(h.to_login != null ? h.to_login : h.to)}`;
      default: return h.field ? `${h.field} changed` : h.op.replace(/_/g, " ");
    }
  }
  const errMsg = (e) => (e && (e.message || (e.detail && e.detail.message))) || String(e || "failed");
  const isUnavailable = (e) => /\b404\b|not found|not available|no such|unavailable/i.test(errMsg(e));
  const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

  TV.team = { isoWeek, isoWeekStart, shiftWeek, whoDid, historyText };

  // The view is drawn again on every filter change; the team and its weeks are read once per project and kept until the person asks
  // for a fresh read (the refresh button, in any view: env.reloads counts them per project). A failed read is not kept.
  const cache = new Map();           // "<pid>|members" or "<pid>|<week>" -> Promise of the answer
  const seenReloads = new Map();     // pid -> env.reloads when its cache was last emptied
  function cached(env, key, path) {
    const k = `${env.pid}|${key}`;
    if (!cache.has(k)) {
      const p = env.api("GET", path);
      cache.set(k, p);
      p.catch(() => { if (cache.get(k) === p) cache.delete(k); });
    }
    return cache.get(k);
  }

  const weeks = new Map();           // project id -> the past week the person went to: a redraw stays there

  TV.register("team", (host, env) => {
    let alive = true;
    const pid = env.pid;
    const reloads = Number(env.reloads) || 0;
    if (seenReloads.has(pid) && seenReloads.get(pid) !== reloads) for (const k of [...cache.keys()]) if (k.startsWith(`${pid}|`)) cache.delete(k);
    seenReloads.set(pid, reloads);
    const scope = `scope=project:${pid}`;
    const needle = String(env.q || "").trim().toLowerCase();
    const has = (...parts) => !needle || parts.some((p) => String(p || "").toLowerCase().includes(needle));
    const root = el("div", "tvm");
    host.appendChild(root);
    const membersBox = el("section", "tvm-sec");
    const weekBox = el("section", "tvm-sec");
    const assignedBox = el("section", "tvm-sec");
    root.append(membersBox, weekBox, assignedBox);

    let members = [];
    let me = null;
    const byMemberId = new Map();
    const currentWeek = isoWeek(new Date(env.now));
    let week = weeks.get(pid) || currentWeek;
    let weekSeq = 0;

    const memberOf = (ref) => (ref ? members.find((m) => m.member_id === ref || (m.github_login && m.github_login === ref)) : null);
    /** The name shown for a login/id: an erased member is never named. */
    function shownName(ref) {
      const m = memberOf(ref);
      if (m && m.erased) return FORMER;
      if (ref === FORMER) return FORMER;
      return ref ? String(ref) : "unassigned";
    }
    function shownWho(h) {
      for (const k of ["member", "member_login"]) { const m = memberOf(h[k]); if (m && m.erased) return FORMER; }
      return whoDid(h);
    }

    // ---- history of one work item, inline under the row that was clicked ---------------------------------------------------
    function attachHistory(row, item) {
      if (!item || !ITEM_ID.test(String(item.id))) return;
      row.classList.add("tvm-click");
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      row.setAttribute("aria-expanded", "false");
      let panel = null;
      const toggle = () => {
        if (panel) { panel.remove(); panel = null; row.setAttribute("aria-expanded", "false"); return; }
        panel = el("div", "tvm-hist");
        panel.appendChild(el("div", "muted", "Reading the history..."));
        row.after(panel);
        row.setAttribute("aria-expanded", "true");
        const mine = panel;
        env.api("GET", `/v1/console/task-tracking/items/${encodeURIComponent(item.id)}/kb-history`).then((d) => {
          if (!alive || panel !== mine) return;
          mine.textContent = "";
          const rows = (Array.isArray(d && d.history) ? d.history : []).filter((h) => h && typeof h === "object").slice().reverse();
          if (!rows.length) { mine.appendChild(el("div", "muted", "No changes recorded in the knowledge base.")); return; }
          const ol = el("ol", "tvm-hlist");
          for (const h of rows) {
            const li = el("li", "tvm-hrow");
            const head = el("div", "tvm-hhead");
            head.append(el("span", "tvm-who", shownWho(h)), el("span", "muted", `${formatUtc(h.ts)}${h.via ? ` · via ${h.via}` : ""}`));
            li.append(head, el("div", "muted", historyText(h)));
            ol.appendChild(li);
          }
          mine.appendChild(ol);
        }, (e) => {
          if (!alive || panel !== mine) return;
          mine.textContent = "";
          mine.appendChild(el("div", "tvm-err", `Could not read the history: ${errMsg(e)}`));
        });
      };
      row.addEventListener("click", toggle);
      row.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggle(); } });
    }

    /** The work item behind a knowledge-base id such as T-0001, found by the "T-0001 · Title" the board shows. */
    function itemByKbId(kbId) {
      for (const it of env.items) if (env.shortId(it.title).id === kbId) return it;
      return null;
    }

    // ---- members -----------------------------------------------------------------------------------------------------------
    function drawMembers(state) {
      membersBox.textContent = "";
      const h = el("h3", "tvm-h", "Team");
      membersBox.appendChild(h);
      if (state.error) { membersBox.appendChild(el("div", "tvm-err", `Could not read the team: ${state.error}`)); return; }
      if (state.loading) { membersBox.appendChild(el("div", "muted", "Reading the team...")); return; }
      if (!members.length) { membersBox.appendChild(TV.empty("This project has no team yet. Add members in the console under Tasks > Team.")); return; }
      h.appendChild(el("span", "tvm-count", String(members.length)));
      const shown = members.filter((m) => m.erased ? !needle : has(m.github_login, m.display_name, m.member_id));
      const ul = el("ul", "tvm-members");
      for (const m of shown) {
        const li = el("li", `tvm-member${m.erased || !m.active ? " tvm-dim" : ""}`);
        const name = el("span", "tvm-name");
        if (m.erased) name.textContent = FORMER;
        else {
          name.textContent = m.github_login || m.member_id;
          if (m.display_name) name.appendChild(el("span", "muted", ` · ${m.display_name}`));
        }
        const tags = el("span", "tvm-tags");
        tags.appendChild(el("span", "tvm-tag", m.kind === "agent" ? "agent" : "human"));
        if (m.erased) tags.appendChild(el("span", "tvm-tag", "erased"));
        else if (!m.active) tags.appendChild(el("span", "tvm-tag", "inactive"));
        else if (m.verified) { const v = el("span", "tvm-tag tvm-ok", "✓ verified"); v.title = "Verified in a console or marked verified in the knowledge base"; tags.appendChild(v); }
        if (me && m.member_id === me && !m.erased) tags.appendChild(el("span", "tvm-tag tvm-you", "you"));
        li.append(name, tags);
        ul.appendChild(li);
      }
      if (!shown.length) membersBox.appendChild(el("div", "muted", "No member matches the filter."));
      else membersBox.appendChild(ul);
    }

    // ---- who worked on what in a week --------------------------------------------------------------------------------------
    function drawWeekFrame() {
      weekBox.textContent = "";
      const head = el("div", "tvm-weekhead");
      head.appendChild(el("h3", "tvm-h", "Who works on what"));
      const nav = el("span", "tvm-nav");
      const prev = el("button", "tvm-navbtn", "‹");
      prev.type = "button"; prev.title = "Previous week"; prev.setAttribute("aria-label", "Previous week");
      const label = el("span", "tvm-weeklabel", week);
      label.id = "tvm-week-label";
      const next = el("button", "tvm-navbtn", "›");
      next.type = "button"; next.title = "Next week"; next.setAttribute("aria-label", "Next week");
      next.disabled = week >= currentWeek;                  // ISO labels sort as text; the future is not offered
      prev.addEventListener("click", () => go(shiftWeek(week, -1)));
      next.addEventListener("click", () => { if (week < currentWeek) go(shiftWeek(week, 1)); });
      nav.append(prev, label, next);
      head.appendChild(nav);
      weekBox.appendChild(head);
      const body = el("div", "tvm-weekbody");
      weekBox.appendChild(body);
      return body;
    }
    function go(w) {
      if (!isoWeekStart(w) || w > currentWeek) return;
      week = w;
      if (w === currentWeek) weeks.delete(pid); else weeks.set(pid, w);
      loadWeek();
    }
    function loadWeek() {
      const mySeq = ++weekSeq;
      const body = drawWeekFrame();
      body.appendChild(el("div", "muted", "Reading the knowledge base..."));
      cached(env, week, `/v1/console/task-tracking/kb/week?${scope}&week=${encodeURIComponent(week)}`).then((d) => {
        if (!alive || mySeq !== weekSeq) return;
        body.textContent = "";
        const people = (Array.isArray(d && d.people) ? d.people : []).filter((p) => p && typeof p === "object");
        body.appendChild(el("div", "muted tvm-range", `${formatUtc(d && d.start)} to ${formatUtc(d && d.end)} (UTC)`));
        const wk = String((d && d.week) || week);
        const shown = people.filter((p) => has(p.login, ...(p.in_progress || []).map((t) => `${t.id} ${t.title}`), ...(p.done || []).map((t) => `${t.id} ${t.title}`)));
        if (!people.length) { body.appendChild(el("div", "muted tvm-weekempty", `Nothing was in progress or finished in ${wk}.`)); return; }
        if (!shown.length) { body.appendChild(el("div", "muted", "Nothing matches the filter.")); return; }
        for (const p of shown) {
          const card = el("div", "tvm-person");
          const ip = Array.isArray(p.in_progress) ? p.in_progress : [];
          const dn = Array.isArray(p.done) ? p.done : [];
          const who = memberOf(p.member_id) && memberOf(p.member_id).erased ? FORMER : shownName(p.login);
          const ph = el("div", "tvm-phead");
          ph.append(el("span", "tvm-who", who), el("span", "muted", `${ip.length} in progress · ${dn.length} finished`));
          card.appendChild(ph);
          const ul = el("ul", "tvm-tasks");
          const line = (t, finished, onlyFinished) => {
            const li = el("li", `tvm-task${onlyFinished ? " muted" : ""}`);
            li.append(el("span", "tvm-tid", String(t.id)), el("span", "tvm-ttl", t.title));
            if (finished) li.appendChild(el("span", "muted", "(finished)"));
            return li;
          };
          const doneIds = new Set(dn.map((t) => t.id));
          const seen = new Set(ip.map((t) => t.id));
          for (const t of ip) { const li = line(t, doneIds.has(t.id), false); ul.appendChild(li); attachHistory(li, itemByKbId(t.id)); }
          for (const t of dn) { if (seen.has(t.id)) continue; const li = line(t, true, true); ul.appendChild(li); attachHistory(li, itemByKbId(t.id)); }
          card.appendChild(ul);
          body.appendChild(card);
        }
      }, (e) => {
        if (!alive || mySeq !== weekSeq) return;
        body.textContent = "";
        body.appendChild(isUnavailable(e) ? el("div", "muted", "The weekly overview is not available for this project.") : el("div", "tvm-err", `Could not read the week: ${errMsg(e)}`));
      });
    }

    // ---- work items that have an assignee, with their history on click ----------------------------------------------------
    function drawAssigned() {
      assignedBox.textContent = "";
      const rows = env.items.filter((i) => i.assignee && (i.kind === "task" || i.kind === "subtask") && has(i.title, shownName(i.assignee)));
      if (!rows.length) return;
      assignedBox.appendChild(el("h3", "tvm-h", "Assigned work"));
      assignedBox.appendChild(el("div", "muted tvm-hint", "Click a task to see who changed what."));
      const ul = el("ul", "tvm-tasks");
      for (const it of rows.slice(0, 50)) {
        const { id, title } = env.shortId(it.title);
        const li = el("li", "tvm-task");
        li.append(TV.statusDot(it.status), el("span", "tvm-tid", id || ""), el("span", "tvm-ttl", title), el("span", "tvm-asg muted", shownName(it.assignee)));
        ul.appendChild(li);
        attachHistory(li, it);
      }
      assignedBox.appendChild(ul);
      if (rows.length > 50) assignedBox.appendChild(el("div", "muted", `+${rows.length - 50} more in the console`));
    }

    // ---- start -------------------------------------------------------------------------------------------------------------
    drawMembers({ loading: true });
    cached(env, "members", `/v1/console/task-tracking/team/members?${scope}`).then((d) => {
      if (!alive) return;
      members = (Array.isArray(d && d.members) ? d.members : []).filter((m) => m && typeof m === "object");
      for (const m of members) byMemberId.set(m.member_id, m);
      me = d && typeof d.me === "string" ? d.me : null;
      if (d && d.error) { drawMembers({ error: String(d.error) }); return; }
      drawMembers({});
      if (!members.length) return;
      loadWeek();
      drawAssigned();
    }, (e) => {
      if (!alive) return;
      if (isUnavailable(e)) { members = []; drawMembers({}); return; }
      drawMembers({ error: errMsg(e) });
    });

    return { dispose() { alive = false; } };
  });
})();
