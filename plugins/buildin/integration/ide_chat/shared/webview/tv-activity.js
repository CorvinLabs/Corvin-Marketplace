// The activity view of the task switcher (plugin ADR-0007), read-only: every run on the console (chat turns, background tasks, A2A, ACS,
// workflows ...) typed, with the totals, a type filter, the active runs above the finished ones. It mirrors the console's Activity view
// (activity-parts.tsx, run-encodings.ts) and re-reads every few seconds while it is open and visible. Run data is only ever put in
// with textContent; a run is never linked, opened as HTML or acted on.
(function () {
  "use strict";
  const TV = window.TaskViews;
  const { el, formatDuration, formatAgo } = TV;
  const SHOW = 50;
  const FINISHED_LIMIT = 100;
  const PATH = `/v1/console/initiatives/tasks?finished_limit=${FINISHED_LIMIT}`;
  // status is text AND colour; an unknown status renders as itself, neutrally
  const STATUS = {
    queued: { label: "Queued", tone: "muted" }, running: { label: "Running", tone: "run" }, paused: { label: "Paused", tone: "muted" },
    scheduled: { label: "Scheduled", tone: "muted" }, done: { label: "Done", tone: "ok" }, failed: { label: "Failed", tone: "bad" },
    cancelled: { label: "Cancelled", tone: "muted" }, stale: { label: "Stale", tone: "warn" },
  };
  const TYPE_RE = /^[a-z_]{1,40}$/;
  const errMsg = (e) => (e && (e.message || (e.detail && e.detail.message))) || String(e || "failed");
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const pollMs = () => { const v = TV.activityPollMs; return typeof v === "number" && v > 0 ? v : 8000; };

  // one request at a time, shared by every drawing (the filter box redraws the view; a redraw must not start a second request)
  let inflight = null;
  let last = null;                 // { pid, data } the newest answer, drawn at once on a redraw
  function read(env) {
    if (inflight) return inflight;
    const p = env.api("GET", PATH).then((d) => { inflight = null; last = { pid: env.pid, data: d }; return d; }, (e) => { inflight = null; throw e; });
    inflight = p;
    return p;
  }

  function runStart(r) { const t = Date.parse(r.started_at || r.created_at || ""); return Number.isNaN(t) ? null : t; }
  function runEnd(r) { const t = Date.parse(r.ended_at || r.started_at || r.created_at || ""); return Number.isNaN(t) ? null : t; }
  /** Running: live from its start; otherwise the duration the server measured. */
  function duration(r, nowMs) {
    if (r.status === "running") { const s = runStart(r); if (s !== null) return formatDuration(Math.max(0, (nowMs - s) / 1000)); }
    return r.duration_s === null || r.duration_s === undefined ? "—" : formatDuration(r.duration_s);
  }
  function typeChip(type, label) {
    const safe = TYPE_RE.test(String(type)) ? type : "other";
    return el("span", `tva-type tva-type-${safe}`, label || String(type || "other"));
  }

  TV.register("activity", (host, env) => {
    let alive = true;
    let timer = null;
    let data = last && last.pid === env.pid ? last.data : null;
    let failure = null;
    const selected = new Set();
    const needle = String(env.q || "").trim().toLowerCase();
    const root = el("div", "tva");
    host.appendChild(root);

    function draw() {
      root.textContent = "";
      if (!data) { root.appendChild(failure ? el("div", "tva-err", `Could not read the activity: ${failure}`) : el("div", "muted", "Reading the activity...")); return; }
      const now = Date.now();
      const totals = data.totals || {};
      const head = el("div", "tva-totals");
      const stat = (n, label, tone) => { const s = el("span", `tva-stat${tone ? ` tva-t-${tone}` : ""}`); s.append(el("b", "", num(n)), el("span", "muted", ` ${label}`)); return s; };
      head.append(stat(totals.active, "active"), stat(totals.running, "running", "run"), stat(totals.stale, "stale", num(totals.stale) ? "warn" : ""),
        stat(totals.finished_24h, "finished 24 h", ""), stat(totals.failed_24h, "failed 24 h", num(totals.failed_24h) ? "bad" : ""));
      root.appendChild(head);
      if (failure) root.appendChild(el("div", "tva-err", `The last refresh failed: ${failure}`));

      const types = (Array.isArray(data.types) ? data.types : []).filter((t) => t && typeof t === "object" && t.type);
      if (types.length) {
        const chips = el("div", "tva-chips");
        chips.setAttribute("role", "group");
        chips.setAttribute("aria-label", "Task types");
        const all = el("button", `tva-chip tva-all${selected.size === 0 ? " on" : ""}`, "All types");
        all.type = "button";
        all.setAttribute("aria-pressed", String(selected.size === 0));
        all.addEventListener("click", () => { selected.clear(); draw(); });
        chips.appendChild(all);
        for (const t of types) {
          const n = num(t.active) + num(t.stale) + num(t.finished);
          const on = selected.has(t.type);
          const b = el("button", `tva-chip tva-type tva-type-${TYPE_RE.test(String(t.type)) ? t.type : "other"}${on ? " on" : ""}${n === 0 && !on ? " tva-faint" : ""}`);
          b.type = "button";
          b.dataset.type = String(t.type);
          b.setAttribute("aria-pressed", String(on));
          if (t.note || t.error) b.title = String(t.note || t.error);
          b.append(el("span", "", t.label || t.type), el("b", "tva-n", n));
          if (t.error) b.appendChild(el("span", "tva-warnmark", "!"));
          b.addEventListener("click", () => { if (selected.has(t.type)) selected.delete(t.type); else selected.add(t.type); draw(); });
          chips.appendChild(b);
        }
        root.appendChild(chips);
        const notes = types.filter((t) => t.note || t.error);
        for (const t of notes) root.appendChild(el("div", "muted tva-note", `${t.label || t.type}: ${t.error ? `could not be read — ${t.error}` : t.note}`));
      }

      const keep = (r) => r && typeof r === "object" && (!selected.size || selected.has(r.type)) && (!needle || `${r.title || ""} ${r.detail || ""}`.toLowerCase().includes(needle));
      const active = (Array.isArray(data.active) ? data.active : []).filter(keep);
      const finished = (Array.isArray(data.finished) ? data.finished : []).filter(keep);
      section("Active", active, now, "Nothing is running.");
      section("Finished", finished, now, "Nothing finished yet.", num(data.finished_total));
    }

    function section(title, runs, now, emptyText, serverTotal) {
      const sec = el("section", "tva-sec");
      const h = el("h3", "tva-h", title);
      h.appendChild(el("span", "tva-count", runs.length));
      sec.appendChild(h);
      if (!runs.length) sec.appendChild(el("div", "muted tva-none", emptyText));
      const ul = el("ul", "tva-runs");
      for (const r of runs.slice(0, SHOW)) ul.appendChild(runRow(r, now));
      if (runs.length) sec.appendChild(ul);
      const more = runs.length - SHOW;
      const hiddenOnServer = serverTotal && !selected.size && !needle ? serverTotal - runs.length : 0;
      const extra = Math.max(0, more) + Math.max(0, hiddenOnServer);
      if (extra > 0) sec.appendChild(el("div", "muted tva-more", `+${extra} more in the console`));
      root.appendChild(sec);
    }

    function runRow(r, now) {
      const st = STATUS[r.status] || { label: String(r.status || "Unknown"), tone: "muted" };
      const li = el("li", `tva-run tva-st-${st.tone}`);
      const top = el("div", "tva-top");
      top.append(typeChip(r.type, r.type_label), el("span", "tva-title", r.title || "(untitled)"));
      li.appendChild(top);
      const meta = el("div", "tva-meta");
      const s = el("span", "tva-status");
      s.append(el("span", "tva-sdot"), el("span", "", st.label));
      if (r.raw_status) s.title = `source status: ${r.raw_status}`;
      const e = runEnd(r);
      meta.append(s, el("span", "tva-dur", duration(r, now)), el("span", "muted", e === null ? "" : formatAgo(Math.max(0, (now - e) / 1000))));
      li.appendChild(meta);
      const detail = [r.subtype, r.detail].filter(Boolean).join(" · ");
      if (detail) li.appendChild(el("div", "muted tva-detail", detail));
      if (r.stale_reason) li.appendChild(el("div", "tva-stale", r.stale_reason));
      return li;
    }

    function visible() { return typeof document === "undefined" || !document.hidden; }
    function schedule() {
      if (!alive) return;
      clearTimeout(timer);
      timer = setTimeout(tick, pollMs());
    }
    function tick() {
      timer = null;
      if (!alive) return;
      if (!visible()) return;                  // resumes on visibilitychange; no request while hidden
      load();
    }
    function load() {
      read(env).then((d) => { if (!alive) return; data = d; failure = null; draw(); }, (e) => { if (!alive) return; failure = errMsg(e); draw(); })
        .then(() => schedule());
    }
    const onVisible = () => { if (alive && visible() && timer === null) load(); };
    document.addEventListener("visibilitychange", onVisible);

    draw();
    if (visible()) load();
    return {
      dispose() {
        alive = false;
        clearTimeout(timer);
        timer = null;
        document.removeEventListener("visibilitychange", onVisible);
      },
    };
  });
})();
