// The IDE workbench (plugin ADR-0006): Tasks, Knowledge and Projects next to the chat, and a reader for any knowledge entity.
// Everything is READ through the host's `api` relay (an allowlist of GET routes, scoped to one project); every item leads into the
// code through the host's own navigation (`openAt`, `openKbFile`). This file builds DOM with textContent only, never markup from data.
(function () {
  "use strict";

  const ui = window.CorvinChatUi;
  if (!ui) return;
  const $ = (id) => document.getElementById(id);
  const post = ui.post;
  const PID_RE = /^[a-z0-9][a-z0-9-]{0,27}$/;
  const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function btn(cls, text, title, fn) {
    const b = el("button", cls, text);
    b.type = "button";
    if (title) b.title = title;
    if (fn) b.addEventListener("click", (e) => { e.stopPropagation(); fn(e); });
    return b;
  }
  function iconBtn(name, title, fn) {
    const b = btn("icon sm", undefined, title, fn);
    b.innerHTML = ui.icon(name);                  // static markup from chat.js's own table
    b.setAttribute("aria-label", title);
    return b;
  }

  // ---- host API relay (ids "w<n>"; onboard.js uses "a<n>") ----------------------------------------------------------------------
  let seq = 0;
  const pending = new Map();
  function api(method, path, body) {
    return new Promise((resolve, reject) => {
      const id = `w${++seq}`;
      pending.set(id, { resolve, reject });
      post({ type: "api", id, method, path, body });
      setTimeout(() => { if (pending.delete(id)) reject(new Error("The console did not answer in time.")); }, 90000);
    });
  }
  const model = window.CorvinOnboardModel;
  const human = (t) => (model ? model.humanError(t) : t);
  const errText = (e) => human((e && (e.message || (e.detail && e.detail.message))) || String(e || "failed"));
  /** Whether the chat can be attached to a project (its state), and why not; a project without state fields is attachable. */
  const canAttach = (p) => (model ? model.attachability(p) : { ok: true, reason: "" });

  // ---- context: which project, what the host can do ---------------------------------------------------------------------------
  const ctx = { attached: null, folder: null, caps: {}, projects: [], pid: null, chosen: false, sep: "/" };
  function defaultPid() {
    const known = new Set(ctx.projects.map((p) => p.id));
    for (const c of [ctx.attached && ctx.attached.id, ctx.folder && ctx.folder.id]) if (c && known.has(c)) return c;
    return ctx.projects.length ? (known.has("corvin") ? "corvin" : ctx.projects[0].id) : null;
  }
  function projectTitle(pid) {
    const p = ctx.projects.find((x) => x.id === pid);
    return p ? (p.title || p.id) : pid || "";
  }
  function fillProjectSelects() {
    for (const sel of document.querySelectorAll(".wb-project")) {
      sel.textContent = "";
      for (const p of ctx.projects) {
        const o = el("option", "", `${p.title || p.id}${ctx.attached && ctx.attached.id === p.id ? "  (this chat)" : ""}`);
        o.value = p.id;
        sel.appendChild(o);
      }
      sel.value = ctx.pid || "";
      sel.disabled = !ctx.projects.length;
    }
    // the pin: pressed (and nothing to do) when the project shown is the one the chat works in; otherwise one click makes it that
    const pinned = !!(ctx.pid && ctx.attached && ctx.attached.id === ctx.pid);
    const shown = ctx.projects.find((p) => p.id === ctx.pid);
    const able = shown ? canAttach(shown) : { ok: true, reason: "" };
    for (const b of document.querySelectorAll(".wb-pin")) {
      b.setAttribute("aria-pressed", String(pinned));
      b.classList.toggle("on", pinned);
      b.disabled = pinned || !ctx.pid || !able.ok;
      b.title = pinned ? "This is the project the chat works in" : able.ok ? "Use this project in the chat" : `This project cannot be used in the chat yet. ${able.reason}`;
    }
    renderChip();
  }
  async function loadProjects() {
    const d = await api("GET", "/v1/console/projects");
    ctx.projects = (Array.isArray(d && d.projects) ? d.projects : []).filter((p) => p && PID_RE.test(String(p.id)));
    if (!ctx.chosen || !ctx.projects.some((p) => p.id === ctx.pid)) ctx.pid = defaultPid();
    fillProjectSelects();
  }
  for (const b of document.querySelectorAll(".wb-pin")) {
    b.addEventListener("click", () => {
      if (!ctx.pid || (ctx.attached && ctx.attached.id === ctx.pid)) return;
      const shown = ctx.projects.find((p) => p.id === ctx.pid);
      if (shown && !canAttach(shown).ok) return;
      ctx.chosen = false;          // from now on the views follow the chat's project; the host answers with wbContext
      post({ type: "attachProjectId", pid: ctx.pid });
    });
  }
  for (const sel of document.querySelectorAll(".wb-project")) {
    sel.addEventListener("change", () => {
      if (!PID_RE.test(sel.value)) return;
      ctx.pid = sel.value;
      ctx.chosen = true;
      fillProjectSelects();
      refresh(false);
    });
  }

  // ---- views ------------------------------------------------------------------------------------------------------------------
  const sections = { tasks: $("view-tasks"), kb: $("view-kb"), projects: $("view-projects"), video: $("view-video") };
  const reader = $("reader");
  const tabs = [...document.querySelectorAll("#tabs [data-view]")];
  const chatDot = document.querySelector('#tabs [data-view="chat"] .tab-dot');
  let view = "chat";
  let readerFrom = null;

  function show(next) {
    view = next;
    document.body.dataset.view = next;
    for (const t of tabs) {
      const on = t.dataset.view === next;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;                      // one tab stop for the row; the arrow keys move between the tabs
    }
    for (const [k, s] of Object.entries(sections)) s.hidden = k !== next;
    if (!reader.hidden) readerSeq++;                  // a request still on its way must not fill a reader that was left
    reader.hidden = true;
    if (next !== "tasks") disposeTaskView();          // a hidden view must not keep polling or listening; it is drawn again on return
    if (next !== "video") { stopVideoPoll(); pauseVideoPlayers(); }   // a hidden CorvinTV tab must not poll or play unseen (CONCEPT-0147 D1)
    if (next === "chat") {
      if (chatDot) chatDot.hidden = true;
      requestAnimationFrame(() => ui.scrollDown());
      return;
    }
    refresh(false);
  }
  for (const t of tabs) {
    t.addEventListener("click", () => show(t.dataset.view));
    // the tab row is one control: Left/Right (wrapping), Home and End move to a tab and open it
    t.addEventListener("keydown", (e) => {
      const i = tabs.indexOf(t);
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      const next = tabs[(to + tabs.length) % tabs.length];
      next.focus();
      show(next.dataset.view);
    });
  }
  for (const t of tabs) t.tabIndex = t.getAttribute("aria-selected") === "true" ? 0 : -1;

  // A narrow side bar shows the tabs as symbols only (each keeps its name as aria-label and tooltip): measured, not guessed, so a
  // longer label or a bigger font switches too.
  const tabRow = $("tabs");
  function fitTabs() {
    tabRow.classList.remove("compact");
    if (tabRow.scrollWidth > tabRow.clientWidth + 1) tabRow.classList.add("compact");
  }
  new ResizeObserver(fitTabs).observe(tabRow);
  fitTabs();

  // A new answer while another view is shown: a dot on the Chat tab.
  new MutationObserver((recs) => {
    if (view === "chat" || !chatDot) return;
    if (recs.some((r) => [...r.addedNodes].some((n) => n.classList && n.classList.contains("msg")))) chatDot.hidden = false;
  }).observe(ui.log, { childList: true });

  /**
   * The chat's project or the folder's project changed (a folder just made a CorvinOS project, "Use in this chat", another chat). The
   * views follow it at once: a project the list does not know yet is read again first, and the Tasks or Knowledge view that is shown
   * is drawn for the new project (it kept the old project's data until a manual refresh). A project the person picked in the selector
   * stays picked, unless it is the chat's own project that changed.
   */
  let projectsStale = false;
  function followContext(before) {
    const attached = ctx.attached && ctx.attached.id;
    const folder = ctx.folder && ctx.folder.id;
    if (attached === before.attached && folder === before.folder) {
      fillProjectSelects();
      return;
    }
    if (attached !== before.attached) ctx.chosen = false;
    const known = new Set(ctx.projects.map((p) => p.id));
    if ((attached && !known.has(attached)) || (folder && !known.has(folder))) projectsStale = true;
    const pid0 = ctx.pid;
    if (!ctx.chosen) ctx.pid = defaultPid() || ctx.pid;
    fillProjectSelects();
    if (attached && attached !== before.attached) {
      // a project that was just set up (or completed) has new tasks and entries: read again, never from an earlier visit
      taskCache.delete(attached);
      graphCache.delete(attached);
    }
    if (view === "projects") {
      if (projectsStale) refresh(false); else renderProjects();
    } else if ((view === "tasks" || view === "kb") && (projectsStale || ctx.pid !== pid0 || ctx.pid === attached)) {
      refresh(false);
    }
  }

  async function refresh(force) {
    const v = view;
    if (v === "chat") return;
    let pid0 = null;
    try {
      if (force || projectsStale || !ctx.projects.length) {
        projectsStale = false;
        await loadProjects();
      }
      pid0 = ctx.pid;
      if (v === "tasks") await loadTasks(force);
      else if (v === "kb") await loadKb(force);
      else if (v === "projects") renderProjects();
      else if (v === "video") {
        await loadVideoTemplates(force);
        // "My videos" and the CorvinOS channel are side content next to the form above: a failure in either is shown in
        // its own box (loadMyVideos/loadYoutubeChannel never throw), never as a whole-tab "could not read from the console".
        loadMyVideos(force);
        loadYoutubeChannel(force);
      }
    } catch (e) {
      // the error belongs to the view (and project) it was read for; the person may have moved on meanwhile
      if (view !== v || (pid0 !== null && ctx.pid !== pid0 && v !== "projects")) return;
      let box = v === "kb" ? $("kb-list") : v === "projects" ? $("proj-list") : v === "video" ? $("video-log") : $("tasks-list");
      if (v === "tasks" && taskView !== "list") {
        disposeTaskView();
        $("tasks-list").hidden = true;
        box = $("tasks-host");
        box.hidden = false;
      }
      box.textContent = "";
      box.appendChild(el("div", "wb-err", `Could not read from the console: ${errText(e)}`));
    }
  }
  for (const b of document.querySelectorAll(".wb-refresh")) b.addEventListener("click", () => refresh(true));

  function askInChat(text) {
    show("chat");
    const input = ui.input;
    input.value = text + (input.value ? `\n${input.value}` : "");
    input.dispatchEvent(new Event("input"));
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  // ---- tasks ------------------------------------------------------------------------------------------------------------------
  const STATUS = { open: "open", in_progress: "doing", blocked: "blocked", complete: "done", done: "done", cancelled: "cancelled", archived: "archived" };
  const norm = (s) => (s === "complete" ? "done" : String(s || "open"));
  const taskCache = new Map();
  // evidence chips on task cards (T-0604): per project, uid -> {call_site?, e2e_test?, commit?} labels from the host (caps.navChips)
  const navEvidence = new Map();
  let taskFilter = "";
  let taskStatus = "";
  // The task views (plugin ADR-0007): the list is drawn here, every other view by its own tv-<name>.js through TaskViews.
  const TASK_VIEWS = ["list", "board", "table", "timeline", "graph", "team", "activity"];
  let taskView = (() => { try { const v = localStorage.getItem("corvinos.tasks.view"); return TASK_VIEWS.includes(v) ? v : "list"; } catch { return "list"; } })();
  let tvHandle = null;
  // per project: how many reads the person asked for (the refresh button, in any view). A view that caches (Team) compares it with the count
  // it last saw, so a refresh asked for in Board or List is not used up before Team is drawn again.
  const tvReloads = new Map();

  function disposeTaskView() {
    if (tvHandle && typeof tvHandle.dispose === "function") { try { tvHandle.dispose(); } catch { /* a view's cleanup must not stop the next draw */ } }
    tvHandle = null;
  }

  function drawTaskView() {
    const items = taskCache.get(ctx.pid) || [];
    const host = $("tasks-host");
    const list = $("tasks-list");
    disposeTaskView();
    host.textContent = "";
    for (const b of document.querySelectorAll("#tasks-views [data-tv]")) {
      const on = b.dataset.tv === taskView;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
    if (taskView === "list") { host.hidden = true; list.hidden = false; renderTasks(items); return; }
    list.hidden = true;
    host.hidden = false;
    const draw = window.TaskViews && window.TaskViews.views.get(taskView);
    if (!draw) { host.appendChild(el("div", "wb-err", `The ${taskView} view is not available in this build.`)); return; }
    renderTaskSummary(items);                                   // the counts stay above every view
    const q = taskFilter.toLowerCase();
    const byId = new Map(items.map((i) => [i.id, i]));
    const kids = new Map();
    for (const i of items) if (i.parent_id && byId.has(i.parent_id)) (kids.get(i.parent_id) || kids.set(i.parent_id, []).get(i.parent_id)).push(i);
    const hit = (i) => (!q || String(i.title || "").toLowerCase().includes(q)) && (!taskStatus || norm(i.status) === taskStatus);
    const memo = new Map();
    const visible = (i) => {
      if (memo.has(i.id)) return memo.get(i.id);
      memo.set(i.id, false);
      const v = hit(i) || (kids.get(i.id) || []).some(visible);
      memo.set(i.id, v);
      return v;
    };
    const env = {
      items, byId, now: Date.now(), pid: ctx.pid, projectTitle: () => projectTitle(ctx.pid),
      q: taskFilter, status: taskStatus, visible,
      open: (i) => (uidOf(i) ? openDoc(uidOf(i), ctx.pid) : openPlain(i)),
      ask: (text) => askInChat(text), api, refresh: () => loadTasks(true), shortId, uidOf, reloads: tvReloads.get(ctx.pid) || 0,
      // the chips a card shows: only with a host that opens them (caps.navChips); a click sends the uid and the kind, never a path
      evidenceChips: (i) => { if (!ctx.caps.navChips) return null; const u = uidOf(i); const m = navEvidence.get(ctx.pid); return (u && m && m[u]) || null; },
      openEvidence: (uid, kind) => post({ type: "openEvidence", uid, kind }),
    };
    try {
      tvHandle = draw(host, env) || null;
    } catch (e) {
      host.textContent = "";
      host.appendChild(el("div", "wb-err", `The ${taskView} view failed: ${errText(e)}`));
    }
  }
  for (const b of document.querySelectorAll("#tasks-views [data-tv]")) {
    b.addEventListener("click", () => {
      if (!TASK_VIEWS.includes(b.dataset.tv)) return;
      taskView = b.dataset.tv;
      try { localStorage.setItem("corvinos.tasks.view", taskView); } catch { /* remembered for this view only */ }
      drawTaskView();
    });
  }

  async function loadTasks(force) {
    const pid = ctx.pid;
    const list = $("tasks-list");
    if (!pid) {
      const none = "No CorvinOS project yet. Create one in Projects.";
      list.textContent = none;
      $("tasks-host").textContent = taskView === "list" ? "" : none;
      $("tasks-summary").textContent = "";
      return;
    }
    if (force || !taskCache.has(pid)) {
      list.textContent = "Reading the tasks...";
      if (taskView !== "list") {
        disposeTaskView();
        list.hidden = true;
        $("tasks-host").hidden = false;
        $("tasks-host").textContent = "Reading the tasks...";
      }
      if (ctx.caps.navChips) post({ type: "navEvidenceGet", project: pid });
      const d = await api("GET", `/v1/console/task-tracking/items?scope=project:${pid}`);
      taskCache.set(pid, (Array.isArray(d && d.items) ? d.items : []).filter((i) => i && !i.deleted_at && i.status !== "archived"));
      if (force) tvReloads.set(pid, (tvReloads.get(pid) || 0) + 1);
    }
    // drawn only while the Tasks tab is what the person sees (a view drawn behind another tab would poll unseen)
    if (pid === ctx.pid && view === "tasks" && reader.hidden) drawTaskView();
  }

  function shortId(title) {
    const m = /^((?:[A-Z]+-)?[A-Z]+-\d+|[TEI]-\d+)\s+·\s+(.*)$/.exec(String(title || ""));
    return m ? { id: m[1], title: m[2] } : { id: "", title: String(title || "") };
  }
  function uidOf(item) {
    const m = /^kb:([0-9A-Z]{26})(?:@|$)/.exec(String(item.external_ref || ""));
    return m ? m[1] : null;
  }

  /** A list row that opens something: focusable, Enter or Space opens it, and it carries a key to find it again after a redraw. */
  function keyRow(r, key, go, label) {
    r.tabIndex = 0;
    r.dataset.key = key;
    if (label) { r.setAttribute("role", "button"); r.setAttribute("aria-label", label); }   // a row with buttons of its own stays a plain group
    r.addEventListener("click", go);
    r.addEventListener("keydown", (e) => {
      if (e.target !== r || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      go();
    });
  }

  function renderTaskSummary(items) {
    const sum = $("tasks-summary");
    sum.textContent = "";
    const tasks = items.filter((i) => i.kind === "task" || i.kind === "subtask");
    const counts = { open: 0, in_progress: 0, blocked: 0, done: 0 };
    for (const t of tasks) { const s = norm(t.status); if (s in counts) counts[s]++; }
    const total = counts.open + counts.in_progress + counts.blocked + counts.done;
    const live = counts.open + counts.in_progress + counts.blocked;
    $("tab-tasks-count").textContent = live ? String(live) : "";
    fitTabs();
    const pct = total ? Math.round((100 * counts.done) / total) : 0;
    const bar = el("div", "wb-progress");
    const fill = el("span");
    fill.style.width = `${pct}%`;
    bar.appendChild(fill);
    sum.append(
      el("span", "pill st-open", `${counts.open} open`), el("span", "pill st-in_progress", `${counts.in_progress} doing`),
      el("span", "pill st-blocked", `${counts.blocked} blocked`), el("span", "pill st-done", `${counts.done} done`),
      el("span", "muted", `${pct}% of ${total} in ${projectTitle(ctx.pid)}`), bar);
  }

  function renderTasks(items) {
    const list = $("tasks-list");
    list.textContent = "";
    renderTaskSummary(items);
    if (!items.length) { list.appendChild(el("div", "muted wb-empty", "This project has no tasks yet. Ask the chat to plan some, e.g. \"plan the next steps as tasks\".")); return; }

    const byId = new Map(items.map((i) => [i.id, i]));
    const kids = new Map();
    const roots = [];
    for (const i of items) {
      if (i.parent_id && byId.has(i.parent_id)) {
        if (!kids.has(i.parent_id)) kids.set(i.parent_id, []);
        kids.get(i.parent_id).push(i);
      } else roots.push(i);
    }
    const q = taskFilter.toLowerCase();
    const hit = (i) => (!q || String(i.title || "").toLowerCase().includes(q)) && (!taskStatus || norm(i.status) === taskStatus);
    const memo = new Map();
    const visible = (i) => {
      if (memo.has(i.id)) return memo.get(i.id);
      memo.set(i.id, false);
      const v = hit(i) || (kids.get(i.id) || []).some(visible);
      memo.set(i.id, v);
      return v;
    };
    const order = (a, b) => (a.sort_key ?? 0) - (b.sort_key ?? 0) || String(a.title).localeCompare(String(b.title), undefined, { numeric: true });
    const filtering = !!(q || taskStatus);
    let shown = 0;
    const row = (i, depth) => {
      const { id, title } = shortId(i.title);
      const r = el("div", `wb-row task k-${i.kind}`);
      r.style.paddingLeft = `${6 + depth * 14}px`;
      const s = norm(i.status);
      r.append(el("span", `pill st-${s}`, STATUS[s] || s));
      if (id) r.append(el("span", "wb-id", id));
      r.append(el("span", "wb-title", title));
      if (i.rollup && i.rollup.descendants) {
        const p = el("span", "wb-mini", `${i.rollup.progress ?? 0}%`);
        p.title = Object.entries(i.rollup.counts || {}).map(([k, v]) => `${v} ${STATUS[k] || k}`).join(", ");
        r.append(p);
      }
      const acts = el("span", "wb-acts");
      if (uidOf(i)) acts.append(iconBtn("book", "Read it", () => openDoc(uidOf(i), ctx.pid)));
      acts.append(iconBtn("chat", "Work on it in the chat", () => askInChat(`${id ? id + " " : ""}"${title}": `)));
      r.append(acts);
      const go = () => (uidOf(i) ? openDoc(uidOf(i), ctx.pid) : openPlain(i));
      keyRow(r, `task:${i.id}`, go, null);
      shown++;
      return r;
    };
    const walk = (i, depth, parent) => {
      if (!visible(i)) return;
      const children = (kids.get(i.id) || []).slice().sort(order);
      if (!children.length) { parent.appendChild(row(i, depth)); return; }
      const d = el("details", "wb-group");
      d.open = filtering || depth > 0 || items.length < 80 || norm(i.status) === "in_progress";
      const s = el("summary");
      s.appendChild(row(i, depth));
      d.appendChild(s);
      for (const c of children) walk(c, depth + 1, d);
      parent.appendChild(d);
    };
    for (const r of roots.slice().sort(order)) walk(r, 0, list);
    if (!shown) list.appendChild(el("div", "muted wb-empty", "No task matches the filter."));
  }
  // The filter is applied once typing pauses (each drawing of a view may read from the console); Enter applies it at once.
  const FILTER_MS = 200;
  let filterTimer = null;
  function applyFilter() {
    clearTimeout(filterTimer);
    filterTimer = null;
    const q = $("tasks-filter").value.trim();
    if (q === taskFilter) return;
    taskFilter = q;
    if (taskCache.has(ctx.pid) && view === "tasks" && reader.hidden) drawTaskView();
  }
  $("tasks-filter").addEventListener("input", () => { clearTimeout(filterTimer); filterTimer = setTimeout(applyFilter, FILTER_MS); });
  $("tasks-filter").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); applyFilter(); } });
  for (const b of document.querySelectorAll("#tasks-status [data-st]")) {
    b.addEventListener("click", () => {
      taskStatus = b.dataset.st;
      for (const x of document.querySelectorAll("#tasks-status [data-st]")) x.classList.toggle("on", x === b);
      if (taskCache.has(ctx.pid)) drawTaskView();
    });
  }

  // ---- knowledge: list, search, graph -----------------------------------------------------------------------------------------
  const TYPE_COLORS = {
    decision: "#4e8cff", concept: "#c678dd", idea: "#e5c07b", plan: "#e5a03b", review: "#d19a66", note: "#8f96a3",
    initiative: "#e06c75", epic: "#2bb3a3", task: "#5fb865",
  };
  const TYPE_LABEL = { decision: "ADR", concept: "Concept", idea: "Idea", plan: "Plan", review: "Review", note: "Note", initiative: "Initiative", epic: "Epic", task: "Task" };
  const graphCache = new Map();
  const kbState = { types: new Set(["decision", "concept", "plan", "idea", "review", "note"]), q: "", selected: null };

  async function graphOf(pid, force) {
    if (force || !graphCache.has(pid)) {
      const d = await api("GET", `/v1/console/plugins/corvin-knowledge/graph?project=${pid}`);
      const ents = (Array.isArray(d && d.entities) ? d.entities : []).filter((e) => e && typeof e.id === "string");
      const byId = new Map(ents.map((e) => [e.id, e]));
      const rels = (Array.isArray(d && d.relations) ? d.relations : []).filter((r) => r && byId.has(r.from_id) && byId.has(r.to_id));
      const adj = new Map();
      for (const r of rels) {
        for (const [a, b] of [[r.from_id, r.to_id], [r.to_id, r.from_id]]) {
          if (!adj.has(a)) adj.set(a, new Set());
          adj.get(a).add(b);
        }
      }
      graphCache.set(pid, { ents, byId, rels, adj, state: d && d.graph_state, error: d && d.graph_error, repo: d && d.repo_path });
    }
    return graphCache.get(pid);
  }

  async function loadKb(force) {
    const pid = ctx.pid;
    const list = $("kb-list");
    if (!pid) { list.textContent = "No CorvinOS project yet. Create one in Projects."; return; }
    if (force || !graphCache.has(pid)) list.textContent = "Reading the knowledge base...";
    const g = await graphOf(pid, force);
    if (pid !== ctx.pid) return;
    renderKb(g);
  }

  function labelNum(e) { const m = /(\d+)$/.exec(e.label || ""); return m ? +m[1] : 0; }

  function renderKb(g) {
    // type chips with counts
    const chips = $("kb-types");
    chips.textContent = "";
    const counts = {};
    for (const e of g.ents) counts[e.type] = (counts[e.type] || 0) + 1;
    for (const t of Object.keys(TYPE_LABEL).filter((t) => counts[t])) {
      const c = btn(`chip${kbState.types.has(t) ? " on" : ""}`, `${TYPE_LABEL[t]} ${counts[t]}`, `Show or hide ${TYPE_LABEL[t]} entries`, () => {
        if (kbState.types.has(t)) kbState.types.delete(t); else kbState.types.add(t);
        renderKb(g);
      });
      const dot = el("span", "chip-dot");
      dot.style.background = TYPE_COLORS[t] || "#888";
      c.prepend(dot);
      chips.appendChild(c);
    }
    const list = $("kb-list");
    list.textContent = "";
    if (g.state === "error") list.appendChild(el("div", "wb-err", `The knowledge graph could not be built: ${g.error || "unknown error"}`));
    const q = kbState.q.toLowerCase();
    const pool = g.ents.filter((e) => kbState.types.has(e.type));
    let res = pool.filter((e) => !q || String(e.label || "").toLowerCase().includes(q) || String(e.title || "").toLowerCase().includes(q));
    res.sort((a, b) => {
      const ea = String(a.label).toLowerCase() === q, eb = String(b.label).toLowerCase() === q;
      if (ea !== eb) return ea ? -1 : 1;
      return labelNum(b) - labelNum(a) || String(a.label).localeCompare(String(b.label));
    });
    if (!g.ents.length) list.appendChild(el("div", "muted wb-empty", "The knowledge base is empty. Ask the chat to record a decision, e.g. \"write an ADR for ...\"."));
    else if (!res.length) list.appendChild(el("div", "muted wb-empty", "Nothing matches."));
    const MAX = 200;
    for (const e of res.slice(0, MAX)) {
      const r = el("div", `wb-row${kbState.selected === e.id ? " sel" : ""}`);
      const dot = el("span", "chip-dot");
      dot.style.background = TYPE_COLORS[e.type] || "#888";
      r.append(dot, el("span", "wb-id", e.label || ""), el("span", "wb-title", e.title || ""));
      if (e.status) r.append(el("span", `pill st-${e.status}`, e.status));
      keyRow(r, `kb:${e.id}`, () => { kbState.selected = e.id; drawGraph(); openDoc(e.id, ctx.pid); }, `${e.label || ""} ${e.title || ""}`.trim());
      list.appendChild(r);
    }
    if (res.length > MAX) list.appendChild(el("div", "muted wb-empty", `${res.length - MAX} more: narrow the search.`));
    kbState.lastResults = res;
    drawGraph();
  }
  $("kb-search").addEventListener("input", (e) => {
    kbState.q = e.target.value.trim();
    const g = graphCache.get(ctx.pid);
    if (g) renderKb(g);
  });

  // The graph on a canvas, laid out in islands like the console's (graph-layout.js): the whole (filtered) graph up to 250 nodes, otherwise the two-hop neighbourhood of the
  // selected entity, or the links among the top search results. Click a node to read it; drag to pan; wheel to zoom.
  const canvas = $("kb-graph");
  const gview = { nodes: [], edges: [], layout: null, scale: 1, ox: 0, oy: 0, hover: null, needsFit: true, key: null, mode: "2d", yaw: 0.6, pitch: -0.4 };
  try { if (localStorage.getItem("corvinos.kbgraph.mode") === "3d") gview.mode = "3d"; } catch { /* unavailable: flat view */ }
  const NODE_CAP = 250;

  function pickSubgraph(g) {
    const pool = g.ents.filter((e) => kbState.types.has(e.type) || e.id === kbState.selected);
    let ids;
    let note = "";
    if (pool.length <= NODE_CAP && !kbState.q) {
      ids = new Set(pool.map((e) => e.id));
    } else if (kbState.selected && g.byId.has(kbState.selected)) {
      ids = new Set([kbState.selected]);
      let frontier = [kbState.selected];
      for (let hop = 0; hop < 2 && ids.size < 150; hop++) {
        const next = [];
        for (const id of frontier) for (const n of g.adj.get(id) || []) {
          if (ids.size >= 150) break;
          if (!ids.has(n)) { ids.add(n); next.push(n); }
        }
        frontier = next;
      }
      note = `Neighbourhood of ${g.byId.get(kbState.selected).label} (two steps).`;
    } else {
      ids = new Set((kbState.lastResults || []).slice(0, 80).map((e) => e.id));
      note = pool.length > NODE_CAP ? `${pool.length} entries: showing the top ${ids.size} matches. Select one to see its neighbourhood.` : "";
    }
    const nodes = [...ids].map((id) => g.byId.get(id)).filter(Boolean);
    const edges = g.rels.filter((r) => ids.has(r.from_id) && ids.has(r.to_id));
    return { nodes, edges, note };
  }

  function cssVar(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  // Colour = status, as in the Corvin console's graph (the same hues); the shape says the kind: an ADR is a rounded square, the rest dots.
  const STATUS_COLORS = {
    proposed: "#ca9b49", accepted: "#d6b171", frozen: "#775822", rejected: "#b0306a", superseded: "#8a8a8a",
    open: "#8a8a8a", in_progress: "#c08a1e", blocked: "#b0306a", done: "#2a78c6", cancelled: "#775822",
  };
  const STATUS_ORDER = ["proposed", "accepted", "frozen", "rejected", "superseded", "open", "in_progress", "blocked", "done", "cancelled"];
  const statusColor = (e) => STATUS_COLORS[e.status] || STATUS_COLORS.superseded;
  const GL = window.CorvinGraphLayout;
  const FIT_PAD = 22;          // pixels kept free around the whole graph
  const MAX_FIT_SCALE = 1.4;   // a small graph is not blown up past this
  const MIN_SCALE = 0.04;
  const MAX_SCALE = 8;

  function drawGraph() {
    const g = graphCache.get(ctx.pid);
    const wrap = $("kb-graph-wrap");
    if (!g || !g.ents.length) { wrap.hidden = true; return; }
    wrap.hidden = false;
    const { nodes, edges, note } = pickSubgraph(g);
    $("kb-graph-note").textContent = note;
    renderLegend(nodes);
    const key = `${ctx.pid}|${nodes.map((x) => x.id).join(",")}`;
    if (gview.key !== key) {
      const lay = GL.islandLayout(nodes, edges);
      gview.layout = lay;
      gview.nodes = nodes.map((e) => ({ e, ...lay.positions.get(e.id) }));
      gview.edges = edges;
      gview.key = key;
      gview.needsFit = true;
    }
    paint();
  }

  function renderLegend(nodes) {
    const box = $("kb-legend");
    if (!box) return;
    box.textContent = "";
    const seen = new Set(nodes.map((n) => n.status));
    for (const st of STATUS_ORDER) {
      if (!seen.has(st)) continue;
      const item = document.createElement("span");
      item.className = "kb-key";
      const dot = document.createElement("span");
      dot.className = "kb-dot";
      dot.style.background = STATUS_COLORS[st];
      item.append(dot, st.replace("_", " "));
      box.appendChild(item);
    }
  }

  // Fit everything: every island ring, every node and the islands' names inside the view, centred, with padding. The view's size is the
  // canvas's own (not a guess), so this is right in a narrow side bar and in full screen alike.
  function fitView() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!gview.layout || !w || !h) return;
    const box = GL.worldBox(gview.layout, 12, 26);
    const t = GL.fitTransform(box, w, h, FIT_PAD, MAX_FIT_SCALE);
    gview.scale = t.scale; gview.ox = t.ox; gview.oy = t.oy;
    gview.needsFit = false;
  }

  function zoomAt(x, y, f) {
    const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, gview.scale * f));
    const k = s / gview.scale;
    gview.ox = x - (x - gview.ox) * k; gview.oy = y - (y - gview.oy) * k; gview.scale = s;
    paint();
  }

  function shorten(c, text, max) {
    if (c.measureText(text).width <= max) return text;
    let t = text;
    while (t.length > 1 && c.measureText(`${t}…`).width > max) t = t.slice(0, -1);
    return `${t}…`;
  }

  // ---- 3D view: the same layout as the flat one, with one depth layer per kind of entry, turned by dragging (perspective, painter's order) ----
  const PERSP = 900;
  const LAYER_GAP = 150;
  function hashUnit(id) { let h = 2166136261; for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 1000) / 1000; }
  /** Screen position and depth factor of every node under the current turn, scale and pan; the world is centred on the middle of the graph. */
  function project3d() {
    const pts = gview.nodes;
    if (!pts.length) return [];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const kinds = [...new Set(pts.map((p) => p.e.type))].sort();
    const sx0 = cx * gview.scale + gview.ox, sy0 = cy * gview.scale + gview.oy;
    const cyaw = Math.cos(gview.yaw), syaw = Math.sin(gview.yaw), cp = Math.cos(gview.pitch), sp = Math.sin(gview.pitch);
    return pts.map((p) => {
      const z = (kinds.indexOf(p.e.type) - (kinds.length - 1) / 2) * LAYER_GAP + (hashUnit(p.e.id) - 0.5) * 60;
      const ax = p.x - cx, ay = p.y - cy;
      const bx = ax * cyaw + z * syaw, bz = -ax * syaw + z * cyaw;
      const by = ay * cp - bz * sp, bz2 = ay * sp + bz * cp;
      const k = PERSP / Math.max(200, PERSP + bz2);
      return { p, x: sx0 + bx * k * gview.scale, y: sy0 + by * k * gview.scale, k, z: bz2 };
    });
  }

  function paint3d(dpr, w, h) {
    const c = canvas.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const fg = cssVar("--vscode-foreground", "#ccc");
    const muted = cssVar("--vscode-descriptionForeground", "#888");
    const bg = getComputedStyle(document.body).backgroundColor || "#1e1e1e";
    const font = getComputedStyle(document.body).fontFamily || "sans-serif";
    const proj = project3d();
    gview.proj = proj;
    const at = new Map(proj.map((q) => [q.p.e.id, q]));
    const sel = kbState.selected;
    const hov = gview.hover ? gview.hover.e.id : null;
    const near = sel ? new Set([sel, ...((graphCache.get(ctx.pid) || {}).adj?.get(sel) || [])]) : null;
    c.lineWidth = 1;
    for (const r of gview.edges) {
      const a = at.get(r.from_id), b = at.get(r.to_id);
      if (!a || !b) continue;
      const lit = (sel && (r.from_id === sel || r.to_id === sel)) || (hov && (r.from_id === hov || r.to_id === hov));
      c.strokeStyle = lit ? fg : muted;
      c.globalAlpha = lit ? 0.8 : near ? 0.1 : 0.28;
      c.lineWidth = lit ? 1.4 : 1;
      c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke();
    }
    c.lineWidth = 1;
    const base = Math.min(9, Math.max(3.2, 2.6 + gview.scale * 4));
    c.font = `10px ${font}`;
    for (const q of [...proj].sort((m, n) => n.z - m.z)) {            // the farthest first
      const { p } = q;
      if (q.x < -20 || q.y < -20 || q.x > w + 20 || q.y > h + 20) continue;
      const isSel = p.e.id === sel, isHover = p.e.id === hov;
      const dim = near && !near.has(p.e.id);
      c.globalAlpha = (dim ? 0.28 : 1) * Math.min(1, Math.max(0.45, q.k));
      const k = base * q.k * (isSel ? 1.45 : isHover ? 1.25 : 1);
      c.fillStyle = statusColor(p.e);
      c.strokeStyle = bg;
      c.lineWidth = 1.5;
      c.beginPath();
      if (p.e.type === "decision") c.roundRect(q.x - k, q.y - k, 2 * k, 2 * k, Math.max(1.5, k * 0.3));
      else c.arc(q.x, q.y, k * 0.85, 0, Math.PI * 2);
      c.fill(); c.stroke();
      if (isSel) { c.strokeStyle = fg; c.lineWidth = 2; c.stroke(); }
      c.lineWidth = 1;
      if (isSel || isHover || (near && near.has(p.e.id)) || (gview.nodes.length <= 40 && q.k > 0.9)) {
        const text = isHover ? `${p.e.label || ""} ${String(p.e.title || "").slice(0, 48)}`.trim() : (p.e.label || "");
        const tw = c.measureText(text).width;
        const right = q.x + k + 4 + tw <= w - 3;
        c.fillStyle = isSel || isHover ? fg : muted;
        c.fillText(text, right ? q.x + k + 4 : Math.max(3, q.x - k - 4 - tw), Math.min(h - 3, Math.max(10, q.y + 3.5)));
      }
    }
    c.globalAlpha = 1;
  }

  function paint() {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    if (gview.needsFit) fitView();
    if (gview.mode === "3d") { paint3d(dpr, w, h); return; }
    const c = canvas.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const fg = cssVar("--vscode-foreground", "#ccc");
    const muted = cssVar("--vscode-descriptionForeground", "#888");
    const bg = getComputedStyle(document.body).backgroundColor || "#1e1e1e";
    const font = getComputedStyle(document.body).fontFamily || "sans-serif";
    const byId = new Map(gview.nodes.map((p) => [p.e.id, p]));
    const S = (p) => [p.x * gview.scale + gview.ox, p.y * gview.scale + gview.oy];
    const sel = kbState.selected;
    const hov = gview.hover ? gview.hover.e.id : null;
    const near = sel ? new Set([sel, ...((graphCache.get(ctx.pid) || {}).adj?.get(sel) || [])]) : null;
    const lay = gview.layout;

    // islands: a faint ring (dashed for the unlinked ones) and the island's name above it, kept inside the view
    c.lineWidth = 1;
    c.textBaseline = "alphabetic";
    c.font = `600 10.5px ${font}`;
    for (const i of lay.islands) {
      const cx = i.cx * gview.scale + gview.ox, cy = i.cy * gview.scale + gview.oy;
      const r = (i.r + GL.RING_MARGIN) * gview.scale;
      if (cx + r < 0 || cx - r > w || cy + r < 0 || cy - r > h) continue;
      c.globalAlpha = 0.3;
      c.strokeStyle = muted;
      c.setLineDash(i.loose ? [5, 4] : []);
      c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.stroke();
      c.setLineDash([]);
      c.globalAlpha = 0.85;
      c.fillStyle = muted;
      // the name is no wider than its own ring, so neighbouring islands' names do not run into each other
      const label = shorten(c, `${i.name} (${i.count})`, Math.min(Math.max(w - 12, 40), Math.max(64, r * 2.1)));
      const tw = c.measureText(label).width;
      const lx = Math.min(Math.max(cx - tw / 2, 6), Math.max(6, w - tw - 6));
      const ly = Math.min(Math.max(cy - r - 6, 13), h - 5);
      c.fillText(label, lx, ly);
    }

    // links: inside an island always; between islands only for the selected or hovered entry (they would cross the whole picture)
    for (const r of gview.edges) {
      const a = byId.get(r.from_id), b = byId.get(r.to_id);
      if (!a || !b) continue;
      const same = lay.islandOf.get(r.from_id) === lay.islandOf.get(r.to_id);
      const lit = (sel && (r.from_id === sel || r.to_id === sel)) || (hov && (r.from_id === hov || r.to_id === hov));
      if (!same && !lit) continue;
      const [x1, y1] = S(a), [x2, y2] = S(b);
      c.strokeStyle = lit ? fg : muted;
      c.globalAlpha = lit ? 0.75 : near ? 0.12 : 0.32;
      c.lineWidth = lit ? 1.4 : 1;
      c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
    }
    c.lineWidth = 1;
    c.globalAlpha = 1;

    // entries
    const size = Math.min(9, Math.max(3.2, 2.6 + gview.scale * 4));
    const showLabels = gview.nodes.length <= 40 || gview.scale >= 0.75;
    c.font = `10px ${font}`;
    for (const p of gview.nodes) {
      const [x, y] = S(p);
      if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
      const isSel = p.e.id === sel, isHover = p.e.id === hov;
      const dim = near && !near.has(p.e.id);
      c.globalAlpha = dim ? 0.28 : 1;
      const k = isSel ? size * 1.45 : isHover ? size * 1.25 : size;
      c.fillStyle = statusColor(p.e);
      c.strokeStyle = bg;
      c.lineWidth = 1.5;
      c.beginPath();
      if (p.e.type === "decision") c.roundRect(x - k, y - k, 2 * k, 2 * k, Math.max(1.5, k * 0.3));
      else c.arc(x, y, k * 0.85, 0, Math.PI * 2);
      c.fill(); c.stroke();
      if (isSel) { c.strokeStyle = fg; c.lineWidth = 2; c.stroke(); }
      c.lineWidth = 1;
      if (showLabels || isSel || isHover || (near && near.has(p.e.id))) {
        const text = isHover ? `${p.e.label || ""} ${String(p.e.title || "").slice(0, 48)}`.trim() : (p.e.label || "");
        const tw = c.measureText(text).width;
        const right = x + k + 4 + tw <= w - 3;                  // keep the text inside the view: flip to the left at the right edge
        c.fillStyle = isSel || isHover ? fg : muted;
        c.fillText(text, right ? x + k + 4 : Math.max(3, x - k - 4 - tw), Math.min(h - 3, Math.max(10, y + 3.5)));
      }
    }
    c.globalAlpha = 1;
  }

  function nodeAt(ev) {
    const r = canvas.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    let best = null, bd = 144;
    if (gview.mode === "3d") {
      for (const q of project3d()) {
        const dx = q.x - x, dy = q.y - y;
        const d = dx * dx + dy * dy - (q.k > 1 ? 30 : 0);     // a node nearer to the viewer wins a close call
        if (d < bd) { bd = d; best = q.p; }
      }
      return best;
    }
    for (const p of gview.nodes) {
      const dx = p.x * gview.scale + gview.ox - x, dy = p.y * gview.scale + gview.oy - y;
      const d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }
  let drag = null;
  canvas.addEventListener("mousedown", (ev) => { drag = { x: ev.clientX, y: ev.clientY, ox: gview.ox, oy: gview.oy, yaw: gview.yaw, pitch: gview.pitch, moved: false }; });
  window.addEventListener("mouseup", (ev) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.moved) return;
    const p = nodeAt(ev);
    if (p) { kbState.selected = p.e.id; drawGraph(); openDoc(p.e.id, ctx.pid); }
  });
  canvas.addEventListener("mousemove", (ev) => {
    if (drag) {
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (gview.mode === "3d") {
        gview.yaw = drag.yaw + dx * 0.01;
        gview.pitch = Math.max(-1.35, Math.min(1.35, drag.pitch + dy * 0.01));
      } else { gview.ox = drag.ox + dx; gview.oy = drag.oy + dy; }
      paint();
      return;
    }
    const p = nodeAt(ev);
    if (p !== gview.hover) { gview.hover = p; canvas.style.cursor = p ? "pointer" : "grab"; paint(); }
  });
  canvas.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const r = canvas.getBoundingClientRect();
    zoomAt(ev.clientX - r.left, ev.clientY - r.top, ev.deltaY < 0 ? 1.15 : 1 / 1.15);
  }, { passive: false });
  canvas.addEventListener("dblclick", () => { fitView(); paint(); });
  const centre = () => [canvas.clientWidth / 2, canvas.clientHeight / 2];
  $("kb-zoom-in").addEventListener("click", () => { const [x, y] = centre(); zoomAt(x, y, 1.3); });
  $("kb-zoom-out").addEventListener("click", () => { const [x, y] = centre(); zoomAt(x, y, 1 / 1.3); });
  $("kb-fit").addEventListener("click", () => { fitView(); paint(); });
  const btn3d = $("kb-3d");
  function sync3dButton() {
    const on = gview.mode === "3d";
    btn3d.setAttribute("aria-pressed", String(on));
    btn3d.classList.toggle("on", on);
    btn3d.title = on ? "Back to the flat view" : "Show the graph in 3D (drag to turn it); press again for the flat view";
    btn3d.setAttribute("aria-label", on ? "Flat view" : "3D view");
    canvas.setAttribute("aria-label", on ? "Knowledge graph in 3D: drag to turn, wheel to zoom, double-click to fit" : "Knowledge graph: drag to move, wheel to zoom, double-click to fit");
  }
  btn3d.addEventListener("click", () => {
    gview.mode = gview.mode === "3d" ? "2d" : "3d";
    try { localStorage.setItem("corvinos.kbgraph.mode", gview.mode); } catch { /* unavailable: this view only */ }
    sync3dButton();
    paint();
  });
  sync3dButton();
  // A new size (the side bar was resized, full screen was switched, the tab became visible) fits the picture again.
  new ResizeObserver(() => { if (view === "kb" && graphCache.has(ctx.pid)) { gview.needsFit = true; paint(); } }).observe($("kb-graph-wrap"));

  // ---- foldable groups: every block of a view folds to its title (the choice is remembered), the title carries a symbol ----------
  const chatUi = window.CorvinChatUi;
  function foldable(id, key, label, iconName) {
    const body = $(id);
    if (!body || !chatUi || body.parentElement.classList.contains("wb-fold")) return;
    const wrap = document.createElement("div");
    wrap.className = "wb-fold";
    const head = document.createElement("button");
    head.type = "button";
    head.className = "wb-fold-head";
    head.title = `${label}: click to fold or unfold`;
    head.innerHTML = `<span class="wb-fold-chev">${chatUi.icon("chevron")}</span><span class="wb-fold-ico">${chatUi.icon(iconName)}</span><span class="wb-fold-title"></span>`;
    head.querySelector(".wb-fold-title").textContent = label;
    body.parentNode.insertBefore(wrap, body);
    wrap.append(head, body);
    chatUi.fold(wrap, `wb.${key}`, head);
  }
  foldable("proj-list", "projects", "Projects", "projects");
  foldable("tasks-list", "tasks", "Tasks", "tasks");
  foldable("kb-graph-wrap", "kbgraph", "Graph", "graph");
  foldable("kb-list", "kblist", "Entries", "list");

  // ---- reader -----------------------------------------------------------------------------------------------------------------
  let readerDoc = null;
  let readerSeq = 0;                 // only the newest request may fill the reader; closing it ends every request in flight
  let readerReturn = null;           // where the focus goes back to when the reader closes: { el, key }
  function openReaderShell() {
    if (reader.hidden) {
      readerFrom = view === "chat" ? "chat" : view;
      const a = document.activeElement;
      readerReturn = a && a !== document.body ? { el: a, key: a.dataset ? a.dataset.key : null } : null;
      disposeTaskView();             // the task view behind the reader is drawn again when the reader closes
    }
    for (const s of Object.values(sections)) s.hidden = true;
    reader.hidden = false;
    document.body.dataset.view = "reader";
    reader.scrollTop = 0;
    $("reader-back").focus({ preventScroll: true });
    return ++readerSeq;
  }
  function closeReader() {
    reader.hidden = true;
    readerDoc = null;
    readerSeq++;
    const back = readerReturn;
    readerReturn = null;
    show(readerFrom || "kb");
    // back to the row that opened it (redrawn by show(), so found by its key), else the tab of the view
    let target = back && back.el && back.el.isConnected && back.el.offsetParent !== null ? back.el : null;
    if (!target && back && back.key) target = [...document.querySelectorAll("[data-key]")].find((n) => n.dataset.key === back.key && n.offsetParent !== null) || null;
    if (!target) target = tabs.find((t) => t.dataset.view === view) || null;
    if (target) target.focus({ preventScroll: true });
  }
  $("reader-back").addEventListener("click", closeReader);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !reader.hidden && !e.defaultPrevented) { e.preventDefault(); closeReader(); }
  });

  async function openDoc(key, pid) {
    if (!KEY_RE.test(String(key)) || !PID_RE.test(String(pid))) return;
    const my = openReaderShell();
    const body = $("reader-body");
    body.textContent = "Reading...";
    $("reader-id").textContent = "";
    try {
      const d = await api("GET", `/v1/console/plugins/corvin-knowledge/doc/${encodeURIComponent(key)}?project=${pid}`);
      if (my !== readerSeq) return;            // a newer entry was opened, or the reader was closed, meanwhile
      readerDoc = { ...d, pid };
      renderDoc(d, pid);
    } catch (e) {
      if (my !== readerSeq) return;
      body.textContent = "";
      body.appendChild(el("div", "wb-err", `This entry could not be read: ${errText(e)}`));
    }
  }

  function openPlain(item) {
    openReaderShell();
    readerDoc = null;
    const { id, title } = shortId(item.title);
    $("reader-id").textContent = id || "Task";
    const body = $("reader-body");
    body.textContent = "";
    body.append(el("h2", "rd-title", title), el("span", `pill st-${norm(item.status)}`, STATUS[norm(item.status)] || item.status));
    const md = el("div", "md");
    ui.renderMarkdown(md, String(item.description || "No description."));
    body.appendChild(md);
    $("reader-file").hidden = true;
    $("reader-graph").hidden = true;
  }

  function listOfPaths(fm) {
    const raw = fm && (fm.paths || fm.path);
    const arr = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
    return arr.filter((p) => typeof p === "string" && p && p.length < 400 && !p.includes("\0")).slice(0, 60);
  }

  function renderDoc(d, pid) {
    const ent = d.entity || {};
    const fm = d.frontmatter && typeof d.frontmatter === "object" ? d.frontmatter : {};
    $("reader-id").textContent = `${ent.label || ""} · ${TYPE_LABEL[ent.type] || ent.type || ""}`;
    $("reader-file").hidden = !ctx.caps.openKbFile;
    $("reader-graph").hidden = false;
    const body = $("reader-body");
    body.textContent = "";
    body.appendChild(el("h2", "rd-title", ent.title || fm.title || ent.label || ""));
    const meta = el("div", "rd-meta");
    if (ent.status || fm.status) meta.appendChild(el("span", `pill st-${ent.status || fm.status}`, ent.status || fm.status));
    if (ent.realization) meta.appendChild(el("span", "pill", `built: ${ent.realization}`));
    if (fm.created || fm.date) meta.appendChild(el("span", "muted", String(fm.created || fm.date).slice(0, 10)));
    meta.appendChild(el("span", "muted", projectTitle(pid)));
    body.appendChild(meta);

    const paths = listOfPaths(fm);
    if (paths.length) {
      const box = el("div", "rd-box");
      box.appendChild(el("div", "rd-h", "In the code"));
      for (const p of paths) {
        const dir = /[\\/]$/.test(p);
        const b = btn("file-ref", p, dir ? `Show ${p} in the project tree` : `Open ${p} in the editor`,
          () => post(dir ? { type: "revealPath", path: p.replace(/[\\/]+$/, "") } : { type: "openAt", path: p, line: 1, kbProject: pid }));
        box.appendChild(b);
      }
      body.appendChild(box);
    }
    const rels = (title, arr) => {
      if (!Array.isArray(arr) || !arr.length) return;
      const box = el("div", "rd-box");
      box.appendChild(el("div", "rd-h", title));
      for (const r of arr.slice(0, 80)) {
        if (!r || typeof r.id !== "string") continue;
        const b = btn("rd-rel", undefined, r.title || r.label, () => openDoc(r.id, pid));
        const dot = el("span", "chip-dot");
        dot.style.background = TYPE_COLORS[r.type] || "#888";
        b.append(dot, el("span", "rd-rel-kind", String(r.relation || "").replace(/_/g, " ")), el("span", "wb-id", r.label || ""), el("span", "wb-title", r.title || ""));
        box.appendChild(b);
      }
      body.appendChild(box);
    };
    const md = el("div", "md rd-md");
    ui.renderMarkdown(md, String(d.markdown || ""));
    body.appendChild(md);
    rels("Links to", d.outgoing);
    rels("Linked from", d.incoming);
  }

  $("reader-ask").addEventListener("click", () => {
    const ent = readerDoc && readerDoc.entity;
    const label = ent ? ent.label : $("reader-id").textContent.split(" · ")[0];
    askInChat(`${label}${ent && ent.title ? ` ("${ent.title}")` : ""}: `);
  });
  $("reader-file").addEventListener("click", () => {
    const ent = readerDoc && readerDoc.entity;
    if (ent && ent.id) post({ type: "openKbFile", project: readerDoc.pid, uid: ent.id });
  });
  $("reader-graph").addEventListener("click", () => {
    const ent = readerDoc && readerDoc.entity;
    if (!ent) return;
    ctx.pid = readerDoc.pid;
    kbState.selected = ent.id;
    if (!kbState.types.has(ent.type)) kbState.types.add(ent.type);
    fillProjectSelects();
    show("kb");
  });
  // links inside the reader behave like links in the chat
  $("reader-body").addEventListener("click", (e) => {
    const t = e.target.closest ? e.target : e.target.parentElement;
    if (!t || !t.closest) return;
    const ref = t.closest(".file-ref[data-path]");
    if (ref) { e.preventDefault(); post({ type: "openAt", path: ref.dataset.path, line: Number(ref.dataset.line) || 1 }); return; }
    const sym = t.closest(".sym-ref");
    if (sym && sym.dataset.symbol) { post({ type: "gotoSymbol", name: sym.dataset.symbol }); return; }
    const kb = t.closest(".kb-ref");
    if (kb && kb.dataset.kbid) { openId(kb.dataset.kbid); return; }
    const a = t.closest("a.md-link");
    if (a) {
      e.preventDefault();
      if (a.dataset.kbid) { openId(a.dataset.kbid); return; }
      const msg = window.CorvinMarkdown.linkMessage(a);
      // a file link inside a knowledge document is looked up in that project's folder first (the host falls back to the open folders)
      if (msg && msg.type === "openAt" && readerDoc && readerDoc.pid) msg.kbProject = readerDoc.pid;
      if (msg) post(msg);
    }
  });

  // ---- the host's resolver (ADR-2351 decision 9): the same order and the same "never guess" pick as a Ctrl+click in the editor ----
  let refSeq = 0;
  const refWaits = new Map();
  function resolveRef(ref, project) {
    return new Promise((resolve) => {
      const rid = ++refSeq;
      refWaits.set(rid, resolve);
      post({ type: "resolveRef", rid, ref, ...(project ? { project } : {}) });
      setTimeout(() => { if (refWaits.delete(rid)) resolve(null); }, 60000);   // a pick may stay open a while; then the old search runs
    });
  }

  /**
   * Opens a reference such as ADR-0042, T-0007, corvin://kb/<project>/ADR-0001 or kb:<uid>. A host that announces `resolveRef` (VS Code)
   * resolves it like the editor does: the project shown here, then the chat's, then Corvin's, a pick when two live entries carry the id,
   * and the other knowledge bases that know it are named. Any other host: the current project's knowledge base first, then the built-in
   * Corvin one (the search this view always did).
   */
  async function openId(label) {
    const refs = window.CorvinKbRefs;
    const r = refs ? refs.parseRef(String(label)) : null;
    if (ctx.caps.resolveRef) {
      const res = await resolveRef(String(label), ctx.pid || (ctx.attached && ctx.attached.id) || null);
      if (res) {
        if (!res.hits.length) { notice(`${label} was not found in any knowledge base this chat can read.`); return; }
        if (res.chosen === null || res.chosen === undefined) return;          // the person closed the pick
        const hit = res.hits[res.chosen];
        if (!hit || !KEY_RE.test(String(hit.key)) || !PID_RE.test(String(hit.project))) return;
        await openDoc(hit.key, hit.project);
        const others = [...new Set(res.hits.filter((h) => h.project !== hit.project).map((h) => projectTitle(h.project) || h.project))];
        if (others.length) notice(`${hit.id} is also in: ${others.join(", ")}.`);
        return;
      }
    }
    try {
      if (!ctx.projects.length) await loadProjects();
      // an explicit corvin://kb/<project>/ names its knowledge base; kb:<uid> is looked up by its uid
      const named = r && r.kind === "qualified" ? r.project : null;
      const order = (named ? [named] : [ctx.pid, "corvin"]).filter((p, i, a) => p && a.indexOf(p) === i && ctx.projects.some((x) => x.id === p));
      const want = r && r.kind === "qualified" ? r.ref : r && r.kind === "uid" ? r.value : r && r.value ? r.value : label;
      for (const pid of order) {
        const g = await graphOf(pid, false);
        const hits = g.ents.filter((e) => e.label === want || e.id === want);
        if (hits.length) {
          // two files with one number (a superseded sibling): the live one first
          hits.sort((a, b) => (a.status === "superseded") - (b.status === "superseded"));
          await openDoc(hits[0].id, pid);
          return;
        }
      }
      notice(`${label} was not found in the knowledge base of ${order.map(projectTitle).join(" or ") || "any project"}.`);
    } catch (e) {
      notice(`${label} could not be opened: ${errText(e)}`);
    }
  }

  /** A short message shown where the person is looking: the reader, the open view, or the chat. */
  function notice(text) {
    if (view === "chat" && reader.hidden) { ui.line("muted", text); return; }
    const where = !reader.hidden ? $("reader-body") : sections[view];
    if (!where) { ui.line("muted", text); return; }
    let n = where.querySelector(":scope > .wb-notice");
    if (!n) {
      n = el("div", "wb-notice muted");
      n.setAttribute("role", "status");
      if (where === sections[view]) where.insertBefore(n, where.children[1] || null);
      else where.prepend(n);
    }
    n.textContent = text;
  }

  // ---- projects ---------------------------------------------------------------------------------------------------------------
  function renderProjects() {
    const list = $("proj-list");
    list.textContent = "";
    if (!ctx.projects.length) { list.appendChild(el("div", "muted wb-empty", "No projects yet. Create the first one above.")); return; }
    const sorted = ctx.projects.slice().sort((a, b) => {
      const rank = (p) => (ctx.attached && ctx.attached.id === p.id ? 0 : ctx.folder && ctx.folder.id === p.id ? 1 : 2);
      return rank(a) - rank(b) || String(a.title || a.id).localeCompare(String(b.title || b.id));
    });
    for (const p of sorted) {
      const card = el("div", "wb-card");
      const head = el("div", "wb-card-head");
      head.append(el("strong", "", p.title || p.id), el("span", "wb-id", p.id));
      if (ctx.attached && ctx.attached.id === p.id) head.append(el("span", "pill st-in_progress", "this chat"));
      if (ctx.folder && ctx.folder.id === p.id) head.append(el("span", "pill", "this folder"));
      if (p.state && p.state !== "ok" && p.state !== "active") head.append(el("span", "pill st-blocked", p.state));
      const able = canAttach(p);
      card.appendChild(head);
      card.appendChild(el("div", "muted wb-card-path", `${p.template || ""}${p.template ? " · " : ""}${p.display_path || p.path || ""}`));
      const acts = el("div", "wb-card-acts");
      acts.append(
        btn("", "Tasks", "Show this project's tasks", () => { ctx.pid = p.id; ctx.chosen = true; fillProjectSelects(); show("tasks"); }),
        btn("", "Knowledge", "Show this project's knowledge base", () => { ctx.pid = p.id; ctx.chosen = true; kbState.selected = null; fillProjectSelects(); show("kb"); }),
      );
      if (!(ctx.attached && ctx.attached.id === p.id)) {
        const use = btn("", "Use in this chat", able.ok ? "The chat works in this project from now on" : `This project cannot be used in the chat yet. ${able.reason}`, () => post({ type: "attachProjectId", pid: p.id }));
        use.disabled = !able.ok;
        acts.append(use);
      }
      if (typeof p.path === "string" && p.path && !(ctx.folder && ctx.folder.id === p.id)) acts.append(btn("", "Open folder", "Open the project's folder in this IDE", () => post({ type: "openFolder", path: p.path })));
      card.appendChild(acts);
      if (!able.ok && able.reason) card.appendChild(el("div", "muted wb-card-path", able.reason));
      list.appendChild(card);
    }
  }

  // new project from a template
  const form = $("proj-form");
  let templates = [];
  let parent = null;
  function slug(s) {
    return String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "project";
  }
  function plogLine(text, cls) { const d = el("div", `line ${cls || ""}`, text); $("proj-log").appendChild(d); }
  $("proj-new").addEventListener("click", async () => {
    form.hidden = !form.hidden;
    if (form.hidden) return;
    $("proj-log").textContent = "";
    $("proj-name").focus();
    if (templates.length) return;
    try {
      const d = await api("GET", "/v1/console/projects/templates");
      templates = (d.templates || []).filter((t) => t && t.available !== false);
      const sel = $("proj-template");
      sel.textContent = "";
      for (const t of templates) { const o = el("option", "", t.title || t.id); o.value = t.id; sel.appendChild(o); }
      sel.value = (templates.find((t) => t.id === "software-development") || templates[0] || {}).id || "";
      sel.dispatchEvent(new Event("change"));
      if (!templates.length) plogLine("The console offers no project templates. Enable the Project Templates plugin in CorvinOS.", "err");
    } catch (e) { plogLine(errText(e), "err"); }
  });
  $("proj-template").addEventListener("change", () => {
    const t = templates.find((x) => x.id === $("proj-template").value);
    $("proj-desc").textContent = t ? `${t.description || ""}${Array.isArray(t.features) ? `  Includes: ${t.features.filter((f) => f !== "core").join(", ")}.` : ""}` : "";
  });
  const where = () => {
    const n = $("proj-name").value.trim();
    $("proj-where").textContent = parent ? `${parent}${ctx.sep}${slug(n || "project")}` : "CorvinOS chooses (its projects folder)";
  };
  $("proj-name").addEventListener("input", where);
  $("proj-pick").addEventListener("click", () => { pickIntent = "parent"; post({ type: "pickParentFolder" }); });
  // Open a folder as a project: the folder chooser of the host, then the console registers the folder (POST /projects/adopt); a folder that is
  // already a project is simply used. Same handshake as "Choose..." above, told apart by the intent set when the button was pressed.
  let pickIntent = "parent";
  $("proj-folder").addEventListener("click", () => { pickIntent = "adopt"; post({ type: "pickParentFolder", mode: "adopt" }); });
  async function adoptFolder(path) {
    form.hidden = true;
    $("proj-log").textContent = "";
    form.hidden = false;
    const name = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "project";
    plogLine(`Registering ${name} as a project...`);
    try {
      let proj;
      try {
        proj = await api("POST", "/v1/console/projects/adopt", { location: path, title: name.slice(0, 120) });
      } catch (e) {
        const d = (e && e.detail) || {};
        const rc = d.reason_class || "";
        if ((rc === "id_taken" || rc === "already_registered") && d.same_folder !== false && d.project_id) {
          proj = { id: d.project_id };
          plogLine("That folder is already a project; using it.");
        } else throw e;
      }
      await loadProjects().catch(() => {});
      renderProjects();
      const pid = proj && (proj.id || proj.project_id);
      if (pid) post({ type: "attachProjectId", pid });
      plogLine("Done. The folder is a CorvinOS project and this chat works in it.", "ok");
    } catch (err) {
      plogLine(errText(err), "err");
    }
  }
  $("proj-cancel").addEventListener("click", () => { form.hidden = true; });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = $("proj-name").value.trim();
    const t = $("proj-template").value;
    if (!title || !t) { plogLine("Give the project a name and choose a template.", "err"); return; }
    const run = $("proj-create");
    run.disabled = true;
    $("proj-log").textContent = "";
    try {
      plogLine("Planning the project...");
      const body = { template: t, title, assistant_access: $("proj-write").checked ? "write" : "read" };
      if (parent) body.location = `${parent}${ctx.sep}${slug(title)}`;
      const plan = await api("POST", "/v1/console/projects/plan", body);
      if (plan.conflicts && plan.conflicts.length) throw new Error("The plan has conflicts: " + JSON.stringify(plan.conflicts).slice(0, 300));
      plogLine(`Creating ${plan.project_id} at ${plan.location || "the projects folder"}...`);
      const made = await api("POST", "/v1/console/projects", { plan_id: plan.plan_id });
      plogLine("Done. Opening the new project in the IDE.", "ok");
      await loadProjects().catch(() => {});
      renderProjects();
      post({ type: "openFolder", path: made.path || plan.location });
    } catch (err) {
      plogLine(errText(err), "err");
    } finally {
      run.disabled = false;
    }
  });

  // ---- CorvinTV (CONCEPT-0147 D1): a short narrated video made from your code -----------------------------------------------
  // A minimal first pass: template pick, a free-text brief (no editor-selection/commit/kb-entry source picker yet - D3 names
  // those as later work) and the project the chat currently works in (D2; a job without one is produced in the tenant's own
  // folder only). The host's allowlist (corvin-client.mjs) is the real gate; this view only shapes the one request it is
  // allowed to make. Errors (including "no Claude login" - D4) surface as the host's own message, same pattern as proj-form.
  let videoTemplates = null;                            // loaded once per session: templates rarely change while the view is open
  let videoJobId = null;
  let videoPollTimer = null;
  let videoMediaSeq = 0;
  const videoMediaWaiting = new Map();
  function vlogLine(text, cls) {
    const d = el("div", `line ${cls || ""}`, text);
    $("video-log").appendChild(d);
    if (cls === "err") $("tv-make").open = true;           // the form's own box is folded away: an error must not stay unseen inside it
  }
  function stopVideoPoll() { if (videoPollTimer) { clearTimeout(videoPollTimer); videoPollTimer = null; } }
  /** The finished job's own file (host relay, CSP media-src blob:): {mime, data} as a base64 round trip, never a direct URL. */
  function fetchVideoBlob(jobId) {
    return new Promise((resolve, reject) => {
      const id = `vm${++videoMediaSeq}`;
      const timer = setTimeout(() => { if (videoMediaWaiting.delete(id)) reject(new Error("The console did not answer in time.")); }, 120000);
      videoMediaWaiting.set(id, { resolve, reject, timer });
      post({ type: "videoMedia", id, jobId });
    });
  }
  /** base64 bytes -> a `<video controls>` whose `src` is a locally-built blob: URL (never the console's own download URL -
   * the webview has no connect-src at all, see chat.html's CSP). */
  function buildVideoEl(mime, b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: mime || "video/mp4" });
    const url = URL.createObjectURL(blob);
    const v = el("video");
    v.controls = true;
    v.src = url;
    return { v, url };
  }

  // ---- THE player: one full-width stage on top of the tab for every video (a just-finished job, My videos, the CorvinOS channel). ----
  // `stageCur` is what is on it ({src: "mine" | "yt", id}); the lists, the title bar and the previous/next buttons all follow it.
  let stageBlobUrl = null;
  let stageCur = null;
  let stageSeq = 0;                                       // a later choice wins over a slower earlier one
  let sourceShown = "mine";
  let myVideos = null;
  let youtubeVideos = null;
  function stageClear() {
    stageSeq++;
    if (stageBlobUrl) { URL.revokeObjectURL(stageBlobUrl); stageBlobUrl = null; }
    $("tv-screen").textContent = "";
  }
  function stageList(src) { return (src === "yt" ? youtubeVideos : myVideos) || []; }
  function stageUpdate(title) {
    $("tv-title").textContent = title || "Nothing playing";
    const list = stageCur ? stageList(stageCur.src) : [];
    const many = list.length > 1;
    $("tv-prev").disabled = !many;
    $("tv-next").disabled = !many;
    $("tv-open").hidden = !(stageCur && stageCur.src === "yt");
    renderMyVideos();
    renderYoutubeList();
  }
  function stageStep(delta) {
    if (!stageCur) return;
    const list = stageList(stageCur.src);
    if (list.length < 2) return;
    const i = list.findIndex((x) => x.id === stageCur.id);
    const next = list[(i + delta + list.length) % list.length];   // wraps: a playlist to leave running, not a one-shot
    if (next) (stageCur.src === "yt" ? playYoutubeVideo(next.id) : playMyVideo(next.id));
  }
  /** What a new webview needs to carry on: the video and the place in it. */
  function stageSnapshot() {
    const v = $("tv-screen").querySelector("video");
    return stageCur ? { src: stageCur.src, id: stageCur.id, t: v && Number.isFinite(v.currentTime) ? Math.floor(v.currentTime) : 0 } : null;
  }
  const hostFullscreen = () => document.body.classList.contains("fullscreen");
  async function stageFullscreen() {
    const st = $("tv-stage");
    if (document.fullscreenElement) { await document.exitFullscreen().catch(() => {}); return; }
    if (st.classList.contains("tv-expanded") && !hostFullscreen()) { st.classList.remove("tv-expanded"); syncFullButton(); return; }
    if (hostFullscreen()) { post({ type: "tvFullscreen", stage: stageSnapshot() }); return; }       // leave the host's full screen
    try { await st.requestFullscreen(); }
    catch {
      // This webview may not take the whole screen (VS Code's: the Fullscreen API is refused). Where the host has its own full screen
      // (the chat moves to a maximized editor tab), use that and carry the video over; elsewhere the stage fills the panel.
      if (ctx.caps && ctx.caps.fullscreen) { post({ type: "tvFullscreen", stage: stageSnapshot() }); return; }
      st.classList.add("tv-expanded");
    }
    syncFullButton();
  }
  function syncFullButton() {
    const on = !!document.fullscreenElement || $("tv-stage").classList.contains("tv-expanded") || hostFullscreen();
    const b = $("tv-full");
    b.setAttribute("aria-pressed", on ? "true" : "false");
    b.innerHTML = ui.icon(on ? "minimize" : "maximize");     // static markup from chat.js's own table
    b.setAttribute("aria-label", on ? "Leave full screen" : "Full screen");
    b.title = on ? "Leave full screen" : "Full screen";
  }
  let pendingSeek = 0;
  /** The host brought the chat to another place (its full screen): show the same video at the same second, in the same tab. */
  async function restoreStage(m) {
    if (!m || (m.src !== "mine" && m.src !== "yt") || typeof m.id !== "string") return;
    show("video");
    showSource(m.src);
    pendingSeek = Number.isFinite(m.t) && m.t > 0 ? m.t : 0;
    if (m.expanded) $("tv-stage").classList.add("tv-expanded");
    syncFullButton();
    if (m.src === "mine") { await loadMyVideos(false); await playMyVideo(m.id); }
    else { await loadYoutubeChannel(false); playYoutubeVideo(m.id); }
  }
  $("tv-full").addEventListener("click", () => { stageFullscreen(); });
  document.addEventListener("fullscreenchange", syncFullButton);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("tv-stage").classList.contains("tv-expanded")) { $("tv-stage").classList.remove("tv-expanded"); syncFullButton(); }
  });
  $("tv-prev").addEventListener("click", () => stageStep(-1));
  $("tv-next").addEventListener("click", () => stageStep(1));
  $("tv-open").addEventListener("click", () => { if (stageCur && stageCur.src === "yt") post({ type: "openLink", url: `https://www.youtube.com/watch?v=${encodeURIComponent(stageCur.id)}` }); });
  function showSource(src) {
    sourceShown = src === "yt" ? "yt" : "mine";
    for (const [k, tab, list] of [["mine", "tv-src-mine", "tv-list-mine"], ["yt", "tv-src-yt", "tv-list-yt"]]) {
      $(tab).setAttribute("aria-selected", k === sourceShown ? "true" : "false");
      $(list).hidden = k !== sourceShown;
    }
  }
  $("tv-src-mine").addEventListener("click", () => showSource("mine"));
  $("tv-src-yt").addEventListener("click", () => showSource("yt"));
  function stageVideo(mime, b64, title, cur, autoplay) {
    if (stageBlobUrl) URL.revokeObjectURL(stageBlobUrl);
    const { v, url } = buildVideoEl(mime, b64);
    stageBlobUrl = url;
    v.autoplay = autoplay !== false;
    if (pendingSeek > 0) { const at = pendingSeek; pendingSeek = 0; v.addEventListener("loadedmetadata", () => { try { v.currentTime = at; } catch { /* a stream that cannot seek */ } }, { once: true }); }
    v.addEventListener("ended", () => {
      if (cur.src !== "mine" || !$("video-mine-autoplay").checked) return;
      stageStep(1);
    });
    const screen = $("tv-screen");
    screen.textContent = "";
    screen.appendChild(v);
    stageCur = cur;
    stageUpdate(title);
  }
  function stageNote(title, lines, cur, actionText, action) {
    stageClear();
    const card = el("div", "tv-card");
    card.appendChild(el("div", "tv-card-title", title));
    for (const t of lines) card.appendChild(el("p", "", t));
    if (action) { const b = el("button", "primary", actionText); b.type = "button"; b.addEventListener("click", action); card.appendChild(b); }
    $("tv-screen").appendChild(card);
    stageCur = cur;
    stageUpdate(title);
  }

  /** A just-finished job goes straight onto the stage (and into the list of my videos). */
  async function renderVideoPlayer(jobId) {
    showSource("mine");
    await playMyVideo(jobId, true);
    loadMyVideos(true);
  }

  // ---- "My videos": the tenant's own finished CorvinTV jobs, replayed through the same blob relay as a just-finished job. ----
  async function loadMyVideos(force) {
    if (myVideos && !force) { renderMyVideos(); return; }
    const box = $("video-mine-list");
    try {
      const d = await api("GET", "/v1/console/video/jobs?limit=20");
      myVideos = (d.jobs || []).filter((j) => j && j.status === "complete" && typeof j.id === "string");
      renderMyVideos();
      if (stageCur) stageUpdate($("tv-title").textContent);
    } catch (e) {
      box.textContent = "";
      box.appendChild(el("p", "muted wb-err", errText(e)));
    }
  }
  function videoRow(item, src, title, mini) {
    const row = el("div", "wb-row");
    row.tabIndex = 0;
    const on = !!stageCur && stageCur.src === src && stageCur.id === item.id;
    row.classList.toggle("sel", on);
    row.classList.toggle("playing", on);
    if (on) row.setAttribute("aria-current", "true");
    row.appendChild(el("span", "wb-title", title));
    if (mini) row.appendChild(el("span", "wb-mini", mini));
    const play = () => (src === "yt" ? playYoutubeVideo(item.id) : playMyVideo(item.id));
    row.addEventListener("click", play);
    row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); play(); } });
    return row;
  }
  function renderMyVideos() {
    const box = $("video-mine-list");
    box.textContent = "";
    $("tv-count-mine").textContent = myVideos ? `(${myVideos.length})` : "";
    if (!myVideos || !myVideos.length) { box.appendChild(el("p", "muted wb-empty", "No finished videos yet. Open \"Make a video\" below.")); return; }
    for (const j of myVideos) {
      const created = Date.parse(j.created_at || "");
      box.appendChild(videoRow(j, "mine", j.task || j.id, Number.isFinite(created) ? new Date(created).toLocaleDateString() : ""));
    }
  }
  function myVideoTitle(jobId) { const j = (myVideos || []).find((x) => x.id === jobId); return (j && j.task) || jobId; }
  async function playMyVideo(jobId, fromJob) {
    const mine = ++stageSeq;
    stageCur = { src: "mine", id: jobId };
    stageUpdate(myVideoTitle(jobId));                     // the row and the title answer at once; the file follows
    try {
      const { mime, b64 } = await fetchVideoBlob(jobId);
      if (mine !== stageSeq) return;                      // another video was chosen meanwhile
      stageVideo(mime, b64, myVideoTitle(jobId), { src: "mine", id: jobId }, true);
      stageSeq = mine;
    } catch (e) {
      if (mine !== stageSeq) return;
      stageNote("This video could not be loaded", [errText(e)], { src: "mine", id: jobId });
    }
  }

  // ---- CorvinOS channel (YouTube): the host fetches the playlist feed (real network access, never the webview - see
  // chat.html's CSP) and relays {id, title, published} rows; only a click on one embeds youtube-nocookie.com, never all
  // of them at once. The ONE external network contact this webview makes, and only after that explicit click. ----
  let youtubeSeq = 0;
  const youtubeWaiting = new Map();
  function fetchYoutubePlaylist() {
    return new Promise((resolve, reject) => {
      const id = `yt${++youtubeSeq}`;
      const timer = setTimeout(() => { if (youtubeWaiting.delete(id)) reject(new Error("The console did not answer in time.")); }, 20000);
      youtubeWaiting.set(id, { resolve, reject, timer });
      post({ type: "youtubePlaylist", id });
    });
  }
  async function loadYoutubeChannel(force) {
    if (youtubeVideos && !force) { renderYoutubeList(); return; }
    const box = $("video-yt-list");
    try {
      youtubeVideos = await fetchYoutubePlaylist();
      renderYoutubeList();
    } catch (e) {
      box.textContent = "";
      box.appendChild(el("p", "muted wb-err", errText(e)));
    }
  }
  function renderYoutubeList() {
    const box = $("video-yt-list");
    box.textContent = "";
    $("tv-count-yt").textContent = youtubeVideos ? `(${youtubeVideos.length})` : "";
    if (!youtubeVideos || !youtubeVideos.length) { box.appendChild(el("p", "muted wb-empty", "The channel list is not available right now.")); return; }
    for (const yv of youtubeVideos) box.appendChild(videoRow(yv, "yt", yv.title || yv.id, ""));
  }
  const YT_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;                 // never build an embed URL from an unvalidated id
  // YouTube streams its audio as AAC (mp4a) or Opus and its video as H.264, VP9 or AV1. A webview's Chromium is not always built with
  // those decoders: VS Code 1.151's Electron decodes H.264 only (no AAC, no Opus, no VP9, no AV1), where the embed shows "Error 153"
  // or a black frame and never plays. So the embed is made only where the webview can decode YouTube's audio; anywhere else the stage
  // says so and offers the video in the person's browser, which can. The check is the browser's own answer, not a list of hosts.
  function canPlayYoutubeInline() {
    try {
      const ms = typeof MediaSource !== "undefined" && MediaSource.isTypeSupported;
      if (!ms) return false;
      const audio = MediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.2"') || MediaSource.isTypeSupported('audio/webm; codecs="opus"');
      const video = MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"') || MediaSource.isTypeSupported('video/webm; codecs="vp9"');
      return audio && video;
    } catch { return false; }
  }
  function playYoutubeVideo(videoId) {
    if (!YT_ID_RE.test(videoId)) return;
    const yv = (youtubeVideos || []).find((x) => x.id === videoId);
    const title = (yv && yv.title) || videoId;
    const watch = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    const cur = { src: "yt", id: videoId };
    if (!canPlayYoutubeInline()) {
      stageNote(title, ["This editor's built-in player cannot decode YouTube's audio.", "The video plays in your browser."], cur, "Watch in the browser", () => post({ type: "openLink", url: watch }));
      return;
    }
    stageClear();
    const f = document.createElement("iframe");
    f.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?rel=0`;
    f.title = "YouTube video player";
    // YouTube refuses a frame that sends no referrer at all (error 153); the origin alone is what its own embed code sends
    f.referrerPolicy = "strict-origin-when-cross-origin";
    f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    f.allowFullscreen = true;
    $("tv-screen").appendChild(f);
    stageCur = cur;
    stageUpdate(title);
  }
  /** Leaving the CorvinTV tab must not keep something playing unseen: pause the video, drop a YouTube iframe outright (there is no
   * postMessage control over an arbitrary embed - removing it is the only sure way to silence it). What was chosen stays highlighted. */
  function pauseVideoPlayers() {
    const v = $("tv-screen").querySelector("video");
    if (v) v.pause();
    const f = $("tv-screen").querySelector("iframe");
    if (f) { f.remove(); $("tv-screen").appendChild(el("p", "tv-ph", "Paused. Pick the video again to continue.")); }
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    $("tv-stage").classList.remove("tv-expanded");
    syncFullButton();
  }
  async function loadVideoTemplates(force) {
    if (videoTemplates && !force) { renderVideoTemplates(); return; }
    try {
      const d = await api("GET", "/v1/console/video/templates");
      videoTemplates = (d.templates || []).filter((t) => t && t.available !== false);
      renderVideoTemplates();
      if (!videoTemplates.length) { $("video-log").textContent = ""; vlogLine("No video template is available on this build.", "err"); }
    } catch (e) {
      $("video-log").textContent = "";
      vlogLine(errText(e), "err");
    }
  }
  function renderVideoTemplates() {
    const sel = $("video-template");
    sel.textContent = "";
    for (const t of (videoTemplates || [])) {
      const name = (t.name && (t.name.en || Object.values(t.name)[0])) || t.id;
      const o = el("option", "", name);
      o.value = t.id;
      sel.appendChild(o);
    }
    const preferred = (videoTemplates || []).find((t) => t.id === "code_tour") || (videoTemplates || [])[0];
    if (preferred) sel.value = preferred.id;
    sel.dispatchEvent(new Event("change"));
  }
  $("video-template").addEventListener("change", () => {
    const t = (videoTemplates || []).find((x) => x.id === $("video-template").value);
    if (!t) { $("video-desc").textContent = ""; return; }
    const dur = t.duration || {};
    const summary = (t.summary && (t.summary.en || Object.values(t.summary)[0])) || "";
    $("video-desc").textContent = `${dur.min_s ? `${dur.min_s}-${dur.max_s}s. ` : ""}${summary}`.trim();
  });
  function pollVideoJob(jobId) {
    stopVideoPoll();
    const tick = async () => {
      if (view !== "video" || videoJobId !== jobId) return;        // the person left the tab, or started another job
      try {
        const d = await api("GET", `/v1/console/video/jobs/${jobId}/progress`);
        if (view !== "video" || videoJobId !== jobId) return;      // the view moved on while the read was in flight
        const pct = Number.isFinite(d.encoding_progress) ? d.encoding_progress : 0;
        const step = d.current_step ? ` - ${d.current_step}` : "";
        if (d.status === "complete") {
          $("video-status").textContent = "Done.";
          vlogLine(ctx.pid ? "Done. Find it in the project's Videos tab." : "Done. Open the console to download it.", "ok");
          renderVideoPlayer(jobId);
          return;
        }
        if (d.status === "error") {
          $("video-status").textContent = "";
          // the real reason (e.g. "Chromium cannot start: the playwright package is not installed...; fix: ...")
          // already lives on the job (JobDetailResponse.error_message); a console pre-dating this field, or a
          // job that failed before any reason was recorded, still falls back to the old generic line
          vlogLine(d.error_message || "The video could not be made. Open the console for details.", "err");
          return;
        }
        if (d.status === "cancelled") { $("video-status").textContent = "Cancelled."; return; }
        $("video-status").textContent = `Working... ${pct}%${step}`;
        videoPollTimer = setTimeout(tick, 2500);
      } catch (e) {
        vlogLine(errText(e), "err");
      }
    };
    tick();
  }
  $("video-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const task = $("video-task").value.trim();
    if (!task) { $("video-log").textContent = ""; vlogLine("Describe what the video should be about.", "err"); return; }
    const run = $("video-start");
    run.disabled = true;
    $("video-log").textContent = "";
    $("video-status").textContent = "";
    $("tv-make").open = true;                          // the player on top keeps playing while the new video is made
    try {
      const body = { task, video_template: $("video-template").value || undefined };
      if (ctx.pid) body.project_id = ctx.pid;
      const job = await api("POST", "/v1/console/video/jobs", body);
      videoJobId = job.job_id;
      vlogLine("Started.");
      pollVideoJob(job.job_id);
    } catch (e) {
      vlogLine(errText(e), "err");
    } finally {
      run.disabled = false;
    }
  });

  // ---- project picker in the chat (the composer row) ------------------------------------------------------------------------
  // The chat's project in one click, also with many projects: a search field, the chat's project first and marked, the open folder's
  // next; a project the console cannot attach yet (still being set up) is listed disabled with the reason instead of failing.
  const chip = $("proj-chip");
  const pop = $("proj-pop");
  const popList = $("proj-pop-list");
  const popFilter = $("proj-pop-filter");
  let popSel = -1;
  function renderChip() {
    if (!chip) return;
    const t = chip.querySelector(".pc-text");
    const a = ctx.attached;
    const known = a && ctx.projects.find((p) => p.id === a.id);
    t.textContent = a ? (known ? known.title || known.id : a.title || a.id) : "No project";
    chip.classList.toggle("set", !!a);
    chip.title = a ? `This chat works in the project "${t.textContent}". Click to choose another.` : "This chat runs without a project. Click to choose one.";
    // an open list follows the chat's project (another chat, an attach elsewhere): its marks must never be stale
    if (pop && !pop.hidden) renderPop();
  }
  function popItems() { return [...popList.querySelectorAll(".pp-item")]; }
  // the keyboard's place in the list, told to assistive technology too (the focus stays in the search field)
  function setActive(b) {
    for (const x of popItems()) x.classList.toggle("sel", x === b);
    if (b) { popFilter.setAttribute("aria-activedescendant", b.id); b.scrollIntoView({ block: "nearest" }); }
    else popFilter.removeAttribute("aria-activedescendant");
  }
  function renderPop() {
    if (!model) return;
    const items = model.projectChoices(ctx.projects, { attached: ctx.attached && ctx.attached.id, folder: ctx.folder && ctx.folder.id, filter: popFilter.value });
    popList.textContent = "";
    popSel = -1;
    setActive(null);
    if (!items.length) {
      popList.appendChild(el("div", "muted pp-empty", ctx.projects.length ? "No project matches." : "No projects yet. Create one under Projects."));
    }
    for (const it of items) {
      const b = el("button", "pp-item");
      b.type = "button";
      b.setAttribute("role", "option");
      b.dataset.pid = it.id;
      b.id = `proj-opt-${it.id}`;
      b.setAttribute("aria-selected", String(it.current));
      // aria-disabled, not disabled: a disabled button swallows the press, the focus falls to the page and the list would close
      if (!it.attachable) { b.setAttribute("aria-disabled", "true"); b.tabIndex = -1; }
      const top = el("span", "pp-top");
      top.append(el("span", "pp-title", it.title));
      if (it.current) top.append(el("span", "pp-tag cur", "this chat"));
      if (it.folder) top.append(el("span", "pp-tag", "this folder"));
      if (it.readOnly) top.append(el("span", "pp-tag", "read only"));
      b.append(top, el("span", "pp-sub", it.path ? `${it.id} · ${it.path}` : it.id));
      if (!it.attachable) b.append(el("span", "pp-why", it.reason));
      b.title = it.attachable ? (it.current ? "The project this chat works in" : `Use "${it.title}" in this chat`) : it.reason;
      b.addEventListener("click", () => choose(it));
      popList.appendChild(b);
    }
    $("proj-pop-none").hidden = !ctx.attached;
  }
  function choose(it) {
    if (!it.attachable) return;
    closePop();
    // the chat's project NOW, not when the list was drawn: the chat (or its project) may have changed while the list was open
    if (ctx.attached && ctx.attached.id === it.id) return;
    ctx.chosen = false;
    post({ type: "attachProjectId", pid: it.id });
  }
  async function openPop() {
    pop.hidden = false;
    chip.setAttribute("aria-expanded", "true");
    popFilter.setAttribute("aria-expanded", "true");
    popFilter.value = "";
    renderPop();
    popFilter.focus();
    try {
      await loadProjects();
      if (!pop.hidden) renderPop();
    } catch (e) {
      if (pop.hidden) return;
      popList.textContent = "";
      popList.appendChild(el("div", "wb-err pp-empty", `Could not read the projects: ${errText(e)}`));
    }
  }
  function closePop() {
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    chip.setAttribute("aria-expanded", "false");
    popFilter.setAttribute("aria-expanded", "false");
    setActive(null);
  }
  if (chip && pop) {
    chip.addEventListener("click", (e) => { e.stopPropagation(); if (pop.hidden) openPop(); else closePop(); });
    popFilter.addEventListener("input", renderPop);
    popFilter.addEventListener("keydown", (e) => {
      const items = popItems().filter((b) => b.getAttribute("aria-disabled") !== "true");
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!items.length) return;
        popSel = (popSel + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        setActive(items[popSel]);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const b = items[popSel >= 0 ? popSel : 0];
        if (b) b.click();
      }
    });
    // Escape anywhere in the popup (the search field, a project, the links below) closes it and returns to the chip
    pop.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); closePop(); chip.focus(); } });
    // the focus leaving the popup (Tab, a click into the chat) closes it; moving inside it, or back to the chip, does not
    pop.addEventListener("focusout", (e) => {
      const to = e.relatedTarget;
      if (to && (pop.contains(to) || to === chip)) return;
      setTimeout(() => { if (!pop.contains(document.activeElement)) closePop(); }, 0);
    });
    // a press on a part that takes no focus (a disabled project, the gaps) keeps the focus where it is, so the popup stays open
    pop.addEventListener("mousedown", (e) => { if (!(e.target.closest && e.target.closest('button:not(:disabled):not([aria-disabled="true"]), input'))) e.preventDefault(); });
    $("proj-pop-none").addEventListener("click", () => { closePop(); post({ type: "detachProject" }); });
    $("proj-pop-manage").addEventListener("click", () => { closePop(); show("projects"); });
    document.addEventListener("click", (e) => { if (!pop.hidden && !pop.contains(e.target) && e.target !== chip) closePop(); });
    renderChip();
  }

  // ---- full screen ------------------------------------------------------------------------------------------------------------
  const fsBtn = $("fullscreen");
  if (fsBtn) fsBtn.addEventListener("click", () => post({ type: "fullscreen" }));

  // ---- messages from the host -------------------------------------------------------------------------------------------------
  let lastSid = null;
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.type === "state" && typeof m.conn === "string" && chip) {
      // the picker reads the console's projects: usable only while the chat is connected
      chip.disabled = m.conn !== "connected";
      if (chip.disabled) closePop();
    }
    if (m.type === "openDoc" && KEY_RE.test(String(m.key)) && PID_RE.test(String(m.pid))) {
      // a decision/concept/task opened from the editor (plugin ADR-0017, corvinos.decisionView: "chat"): the same reader a
      // knowledge-entity link inside the chat opens, pushed here instead of fetched on a click
      openDoc(m.key, m.pid);
    } else if (m.type === "apiResult" && typeof m.id === "string" && m.id.startsWith("w")) {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.data); else p.reject(m.error || new Error("failed"));
    } else if (m.type === "videoResult" && typeof m.id === "string" && m.id.startsWith("vm")) {
      const w = videoMediaWaiting.get(m.id);
      if (!w) return;
      videoMediaWaiting.delete(m.id);
      clearTimeout(w.timer);
      if (m.ok) w.resolve({ mime: m.mime, b64: m.b64 }); else w.reject(new Error(String(m.error || "The video could not be loaded.")));
    } else if (m.type === "youtubePlaylistResult" && typeof m.id === "string" && m.id.startsWith("yt")) {
      const w = youtubeWaiting.get(m.id);
      if (!w) return;
      youtubeWaiting.delete(m.id);
      clearTimeout(w.timer);
      if (m.ok) w.resolve(Array.isArray(m.videos) ? m.videos : []); else w.reject(new Error(String(m.error || "failed")));
    } else if (m.type === "wbContext") {
      const before = { attached: ctx.attached && ctx.attached.id, folder: ctx.folder && ctx.folder.id };
      ctx.attached = m.attached && PID_RE.test(String(m.attached.id)) ? { id: m.attached.id, title: String(m.attached.title || m.attached.id) } : null;
      ctx.folder = m.folder && PID_RE.test(String(m.folder.id)) ? { id: m.folder.id } : null;
      if (typeof m.sep === "string" && (m.sep === "/" || m.sep === "\\")) ctx.sep = m.sep;
      followContext(before);
    } else if (m.type === "caps" && m.caps && typeof m.caps === "object") {
      ctx.caps = { fullscreen: m.caps.fullscreen === true, openKbFile: m.caps.openKbFile === true, pickFolder: m.caps.pickFolder === true,
        resolveRef: m.caps.resolveRef === true, navChips: m.caps.navChips === true };
      if (fsBtn) fsBtn.hidden = !ctx.caps.fullscreen;
      $("proj-pick").hidden = !ctx.caps.pickFolder;
      $("proj-folder").hidden = !ctx.caps.pickFolder;
    } else if (m.type === "navEvidence" && PID_RE.test(String(m.project)) && m.items && typeof m.items === "object") {
      // which tasks carry done evidence (T-0604): per uid the chip labels only (file names, a short commit id) - never a path
      const items = {};
      for (const [uid, c] of Object.entries(m.items).slice(0, 5000)) {
        if (!/^[0-9A-Z]{26}$/.test(uid) || !c || typeof c !== "object") continue;
        const one = {};
        for (const k of ["call_site", "e2e_test", "commit"]) if (typeof c[k] === "string" && c[k]) one[k] = c[k].slice(0, 80);
        if (Object.keys(one).length) items[uid] = one;
      }
      const before = JSON.stringify(navEvidence.get(m.project) || {});
      navEvidence.set(m.project, items);
      if (m.project === ctx.pid && view === "tasks" && reader.hidden && taskView === "board" && JSON.stringify(items) !== before) drawTaskView();
    } else if (m.type === "refResolved" && Number.isSafeInteger(m.rid)) {
      const done = refWaits.get(m.rid);
      if (!done) return;
      refWaits.delete(m.rid);
      const hits = Array.isArray(m.hits) ? m.hits.filter((h) => h && typeof h === "object").slice(0, 50).map((h) => ({
        project: String(h.project || ""), key: String(h.key || ""), id: String(h.id || ""), title: String(h.title || ""), status: String(h.status || "") })) : [];
      done({ hits, chosen: Number.isSafeInteger(m.chosen) && m.chosen >= 0 && m.chosen < hits.length ? m.chosen : null, ambiguous: m.ambiguous === true });
    } else if (m.type === "tvRestore") {
      restoreStage(m);
    } else if (m.type === "fullscreen") {
      queueMicrotask(syncFullButton);
      if (fsBtn) {
        fsBtn.setAttribute("aria-pressed", String(!!m.on));
        fsBtn.innerHTML = ui.icon(m.on ? "minimize" : "maximize");
        fsBtn.title = m.on ? "Leave full screen" : "Full screen: the chat fills the window (press again to restore)";
      }
      document.body.classList.toggle("fullscreen", !!m.on);
    } else if (m.type === "pickedParentFolder" && typeof m.path === "string" && m.path) {
      if (pickIntent === "adopt") { pickIntent = "parent"; adoptFolder(m.path); return; }
      parent = m.path.replace(/[\\/]+$/, "");
      where();
    } else if (m.type === "state" && m.sid && m.sid !== lastSid) {
      if (lastSid !== null) closePop();          // another chat: the list was opened for the old one
      lastSid = m.sid;
      post({ type: "wbContext" });
    } else if (m.type === "showView" && typeof m.view === "string") {
      if (m.view === "newProject") { show("projects"); if (form.hidden) $("proj-new").click(); }
      else if (m.view in sections) show(m.view);
    } else if (m.type === "settings") {
      const pid = m.project && PID_RE.test(String(m.project.id)) ? m.project.id : null;
      if ((ctx.attached && ctx.attached.id) !== pid) {
        const before = { attached: ctx.attached && ctx.attached.id, folder: ctx.folder && ctx.folder.id };
        ctx.attached = pid ? { id: pid, title: String(m.project.title || pid) } : null;
        followContext(before);
      }
    }
  });
  post({ type: "wbContext" });

  window.CorvinWorkbench = { openId, openDoc, show };
})();
