// CorvinTV (CONCEPT-0147): the video tab of the chat view. One stage, a composer that works like the chat's (files, a folder, voice, Enter
// sends), the videos being made with their progress, and the library. workbench.js mounts it and tells it when the tab is in front; everything
// goes through the host's relays (`api`, `videoMedia`, `videoAttach*`, ...), never to the console directly. DOM with textContent only;
// innerHTML takes static markup from chat.js's own icon table.
(function () {
  "use strict";

  const V = "/v1/console/video";
  const ENDED = new Set(["complete", "error", "cancelled"]);
  const FILM = "__film";
  const MAX_SOURCES = 4;
  const SOURCES_TOTAL = 40000;
  const POLL_MS = 2500;
  const LIST_MS = 15000;
  const TEMPLATE_ICON = {
    code_tour: "route", code_debugging: "bug", didactic: "cap", executive_brief: "briefcase", faq: "help", marketing: "megaphone",
    postmortem: "alert", release_notes: "tag", research: "flask", standard: "layers", tutorial: "steps", website: "globe", [FILM]: "film",
  };
  const CATEGORY_ICON = { engineer: "file-code", explain: "cap", persuade: "megaphone", format: "layers", research: "flask" };

  const store = {
    get(k) { try { return localStorage.getItem(`corvinos.tv.${k}`); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(`corvinos.tv.${k}`, v); } catch { /* remembered for this view only */ } },
  };
  const time = (s) => (Number(s) > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "");
  const size = (n) => (!(Number(n) > 0) ? "" : n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`);
  const loc = (o) => (o && (o.en || Object.values(o)[0])) || "";

  function mount(env) {
    const { $, el, btn, api, post, ui, ctx, errText, show, active } = env;
    const canVideo = () => !!(ctx.caps && ctx.caps.video);       // a host with the video relays (posters, files, save, delete)
    const iconEl = (cls, name) => { const s = el("span", cls); s.innerHTML = ui.icon(name); return s; };
    const iconBtn = (cls, name, title, fn) => { const b = btn(cls, "", title, fn); b.innerHTML = ui.icon(name); b.setAttribute("aria-label", title); return b; };

    const screen = $("tv-screen");
    const idleCard = screen.querySelector(".tv-idle");
    const stage = $("tv-stage");
    const qual = $("tv-quality-pop");
    const task = $("video-task");
    const start = $("video-start");
    const sel = $("video-template");
    const tplPop = $("tv-templates");

    let jobs = null;                         // the console's list: finished, failed and running ones, newest first
    const running = new Map();               // id -> {id, task, pct, text, fails, own}: the videos being made
    const finished = () => (jobs || []).filter((j) => j.status === "complete");
    const jobOf = (id) => (jobs || []).find((j) => j.id === id);
    const titleOf = (id) => { const j = jobOf(id) || running.get(id) || (cur && cur.id === id && cur); return (j && j.task) || id; };

    // ---- what is said to the person: a short line under the composer; the live region tells the progress --------------------------
    function note(text, cls) {
      const box = $("video-log");
      box.textContent = "";
      if (text) box.appendChild(el("div", `line ${cls || ""}`, text));
    }
    const say = (text) => { if ($("video-status").textContent !== text) $("video-status").textContent = text; };

    // ---- host relays ----------------------------------------------------------------------------------------------------------------
    let seq = 0;
    const waiting = new Map();
    /** A finished job's own bytes (the video or its first slide): {mime, b64}, never a direct URL (the view has no network). */
    function fetchMedia(jobId, kind) {
      return new Promise((resolve, reject) => {
        const id = `vm${++seq}`;
        const timer = setTimeout(() => { if (waiting.delete(id)) reject(new Error("The console did not answer in time.")); }, 130000);
        waiting.set(id, { resolve, reject, timer });
        post({ type: "videoMedia", id, jobId, ...(kind ? { kind } : {}) });
      });
    }
    function blobUrl(mime, b64) {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: mime }));
    }

    // ---- posters: the first slide of a video, read once, two at a time, only for cards that come into sight -----------------------
    const posters = new Map();               // job id -> blob URL, or null when it has none
    const posterQueue = [];
    const posterTries = new Map();
    let posterBusy = 0;
    function wantPoster(id) {
      if (!canVideo() || posters.has(id) || posterQueue.includes(id)) return;
      posterQueue.push(id);
      pumpPosters();
    }
    function pumpPosters() {
      while (posterBusy < 2 && posterQueue.length && active()) {
        const id = posterQueue.shift();
        posterBusy++;
        fetchMedia(id, "poster")
          .then(({ mime, b64 }) => { posters.set(id, /^image\//.test(mime) ? blobUrl(mime, b64) : null); }, (e) => {
            if (e && e.missing) { posters.set(id, null); return; }           // the console says that there is none
            const n = (posterTries.get(id) || 0) + 1;                        // anything else is a hiccup: the picture comes later
            posterTries.set(id, n);
            if (n < 4) setTimeout(() => { if (jobOf(id)) wantPoster(id); }, 10000 * n);
          })
          .finally(() => { posterBusy--; showPoster(id); pumpPosters(); });
      }
    }
    function showPoster(id) {
      const url = posters.get(id);
      const box = url && document.querySelector(`#video-mine-list [data-job="${id}"] .tv-thumb`);
      if (!box || box.querySelector("img")) return;
      const img = el("img");
      img.alt = "";
      img.src = url;
      box.prepend(img);
    }
    const sight = new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting) { sight.unobserve(e.target); wantPoster(e.target.dataset.job); }
    }, { root: $("view-video"), rootMargin: "200px" });

    // ---- the stage: one player for every video. `cur` is what is on it; the lists, the title and the buttons follow it -------------
    let stageUrl = null;
    let cur = null;
    let stageSeq = 0;                        // a later choice wins over a slower earlier one
    let pendingSeek = 0;

    function stageClear() {
      stageSeq++;
      if (stageUrl) { URL.revokeObjectURL(stageUrl); stageUrl = null; }
      screen.textContent = "";
    }
    /** Nothing to show: the CorvinOS mark, with the progress of the video being made. */
    function stageIdle() {
      stageClear();
      screen.appendChild(idleCard);
      cur = null;
      stageUpdate("");
      idleProgress();
    }
    function idleProgress() {
      const j = [...running.values()][0];
      idleCard.classList.toggle("busy", !!j);
      idleCard.querySelector(".tv-bar > span").style.width = `${j ? Math.max(3, j.pct) : 0}%`;
      idleCard.querySelector(".tv-ph").textContent = j ? "" : "Describe your video below";
    }
    function stageUpdate(title) {
      $("tv-title").textContent = title || "CorvinTV";
      $("tv-title").title = title || "";
      const many = !!cur && finished().length > 1;
      $("tv-prev").disabled = !many;
      $("tv-next").disabled = !many;
      const known = cur && jobOf(cur.id);
      const ready = !!cur && (known ? known.status === "complete" : !!cur.ready);
      $("tv-revise").hidden = !ready;
      $("tv-quality").hidden = !ready;
      $("tv-save").hidden = !ready || !canVideo();
      markRows();
    }
    function step(delta) {
      const list = finished();
      if (!cur || list.length < 2) return;
      const i = list.findIndex((x) => x.id === cur.id);
      const next = list[(i + delta + list.length) % list.length];   // wraps: a playlist to leave running, not a one-shot
      if (next) play(next.id);
    }
    function stageNote(title, text, id, actionText, action) {
      const name = id ? titleOf(id) : title;
      stageClear();
      closeQuality();
      const card = el("div", "tv-card");
      card.append(iconEl("tv-card-icon", "alert"), el("div", "tv-card-title", title));
      if (text) card.appendChild(el("p", "", text));
      if (action) card.appendChild(btn("primary", actionText, "", action));
      screen.appendChild(card);
      cur = id ? { id, task: name } : null;
      stageUpdate(name);
    }
    async function play(id, name) {
      const title = name || titleOf(id);
      stageClear();
      closeQuality();
      const mine = stageSeq;
      cur = { id, task: title };
      const wait = el("div", "tv-wait");                  // the row, the title and the first slide answer at once; the file follows
      if (posters.get(id)) { const img = el("img"); img.alt = ""; img.src = posters.get(id); wait.appendChild(img); }
      wait.appendChild(el("span", "tv-spin"));
      screen.appendChild(wait);
      stageUpdate(title);
      try {
        const { mime, b64 } = await fetchMedia(id);
        if (mine !== stageSeq) return;                    // another video was chosen meanwhile
        const v = el("video");
        v.controls = true;
        v.autoplay = active();                            // loaded while another tab is in front: it waits for the person
        stageUrl = blobUrl(mime || "video/mp4", b64);
        v.src = stageUrl;
        if (pendingSeek > 0) {
          const at = pendingSeek;
          pendingSeek = 0;
          v.addEventListener("loadedmetadata", () => { try { v.currentTime = at; } catch { /* a stream that cannot seek */ } }, { once: true });
        }
        v.addEventListener("ended", () => { if ($("video-mine-autoplay").checked) step(1); });
        screen.textContent = "";
        screen.appendChild(v);
        cur = { id, task: title, ready: true };
        stageUpdate(title);
      } catch (e) {
        if (mine === stageSeq) stageNote("This video could not be loaded", errText(e), id, "Try again", () => play(id));
      }
    }
    $("tv-prev").addEventListener("click", () => step(-1));
    $("tv-next").addEventListener("click", () => step(1));
    $("tv-save").addEventListener("click", () => { if (cur) save(cur.id); });
    $("tv-revise").addEventListener("click", () => { if (cur) revise(cur.id); });

    // full screen: the browser's own, else the host's (VS Code refuses the first), else the stage fills the panel
    const hostFull = () => document.body.classList.contains("fullscreen");
    /** What a new webview needs to carry on: the video and the place in it. */
    function snapshot() {
      const v = screen.querySelector("video");
      return cur ? { src: "mine", id: cur.id, t: v && Number.isFinite(v.currentTime) ? Math.floor(v.currentTime) : 0 } : null;
    }
    async function toggleFull() {
      if (document.fullscreenElement) { await document.exitFullscreen().catch(() => {}); return; }
      if (stage.classList.contains("tv-expanded") && !hostFull()) { stage.classList.remove("tv-expanded"); syncFull(); return; }
      if (hostFull()) { post({ type: "tvFullscreen", stage: snapshot() }); return; }
      try {
        await stage.requestFullscreen();
      } catch {
        if (ctx.caps && ctx.caps.fullscreen) { post({ type: "tvFullscreen", stage: snapshot() }); return; }
        stage.classList.add("tv-expanded");
      }
      syncFull();
    }
    function syncFull() {
      const on = !!document.fullscreenElement || stage.classList.contains("tv-expanded") || hostFull();
      const b = $("tv-full");
      const label = on ? "Leave full screen" : "Full screen";
      b.setAttribute("aria-pressed", String(on));
      b.innerHTML = ui.icon(on ? "minimize" : "maximize");
      b.setAttribute("aria-label", label);
      b.title = label;
    }
    $("tv-full").addEventListener("click", toggleFull);
    document.addEventListener("fullscreenchange", syncFull);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && stage.classList.contains("tv-expanded")) { stage.classList.remove("tv-expanded"); syncFull(); }
    });
    /** The host brought the chat to another place (its full screen): the same video at the same second, in the same tab. */
    async function restore(m) {
      if (!m || m.src !== "mine" || typeof m.id !== "string") return;
      show("video");
      pendingSeek = Number.isFinite(m.t) && m.t > 0 ? m.t : 0;
      if (m.expanded) stage.classList.add("tv-expanded");
      syncFull();
      await loadJobs();
      await play(m.id);
    }

    // ---- quality of the video on the stage: the console's measured checks ---------------------------------------------------------
    function closeQuality() { qual.hidden = true; $("tv-quality").setAttribute("aria-expanded", "false"); }
    $("tv-quality").addEventListener("click", async () => {
      if (!qual.hidden) { closeQuality(); return; }
      if (!cur) return;
      const id = cur.id;
      const still = () => !!cur && cur.id === id && !qual.hidden;
      qual.textContent = "Measuring...";
      qual.hidden = false;
      $("tv-quality").setAttribute("aria-expanded", "true");
      try {
        const q = await api("GET", `${V}/jobs/${id}/quality-metrics`);
        if (!still()) return;
        qual.textContent = "";
        const s = q.score || {};
        const sum = q.summary || {};
        qual.appendChild(el("div", "tv-q-head", [s.total ? `${s.passed} of ${s.total} checks passed` : "Nothing measured", time(sum.rendered_s), size(sum.size_bytes)].filter(Boolean).join("  ·  ")));
        for (const c of Array.isArray(q.checks) ? q.checks : []) {
          if (!c || !["pass", "warn", "fail"].includes(c.status)) continue;
          const row = el("div", `tv-q ${c.status}`);
          row.append(iconEl("tv-q-icon", c.status === "pass" ? "check" : "alert"), el("span", "", c.label));
          row.title = String(c.detail || "");
          qual.appendChild(row);
        }
      } catch (e) { if (still()) qual.textContent = errText(e); }
    });

    // ---- videos being made ----------------------------------------------------------------------------------------------------------
    // Every running job the console lists is followed, also one started elsewhere or before the tab was left. A read that fails says nothing
    // about the job: it is asked again, with growing pauses, until the console answers. Only the console's own "ended" ends it.
    let pollTimer = null;
    let polling = false;
    let listTimer = null;
    function stepText(j) {
      if (j.fails > 1) return "Waiting for the console...";
      return `${j.pct}%${j.text ? ` - ${j.text}` : ""}`;
    }
    function track(id, text, own) {
      if (!running.has(id)) running.set(id, { id, task: text, pct: 0, text: "", fails: 0, own: !!own });
      renderRunning();
      schedulePoll(0);
    }
    function schedulePoll(ms) {
      clearTimeout(pollTimer);
      pollTimer = active() && running.size && !polling ? setTimeout(poll, ms) : null;      // a tab that is not in front does not poll
    }
    async function poll() {
      pollTimer = null;
      polling = true;
      try { await Promise.all([...running.values()].map(readProgress)); } finally { polling = false; }
      renderRunning();
      const worst = Math.max(0, ...[...running.values()].map((j) => j.fails));
      schedulePoll(Math.min(30000, POLL_MS * 2 ** Math.min(worst, 4)));
    }
    async function readProgress(j) {
      let d;
      try {
        d = await api("GET", `${V}/jobs/${j.id}/progress`, undefined, 25000);
      } catch (e) {
        if (/HTTP 404/.test(String((e && e.message) || e))) {
          running.delete(j.id);
          if (j.own) note("This video no longer exists.", "err");
        } else j.fails++;
        return;
      }
      if (!d || !running.has(j.id)) return;
      j.fails = 0;
      if (Number.isFinite(d.encoding_progress)) j.pct = Math.max(0, Math.min(100, Math.round(d.encoding_progress)));
      j.text = String(d.current_step || "").replace(/\.+$/, "");
      if (d.total_scenes && d.current_scene && !/\d/.test(j.text)) j.text = `${j.text || "scene"} ${d.current_scene}/${d.total_scenes}`;
      if (ENDED.has(d.status)) ended(j, d);
    }
    function ended(j, d) {
      running.delete(j.id);
      if (d.status === "complete") {
        say("Done.");
        if (j.own) note("Done.", "ok");
        const v = screen.querySelector("video");
        const watching = !!v && !v.paused && !v.ended;
        if (j.own || (!cur && !watching)) play(j.id, j.task);
      } else if (d.status === "error") {
        say("");
        note(d.error_message || "The video could not be made. Open the studio for details.", "err");
      } else {
        say("Stopped.");
        note("");
      }
      loadJobs();
      loadStorage();
    }
    function renderRunning() {
      const box = $("tv-jobs");
      const list = [...running.values()];
      const key = list.map((j) => j.id).join();
      if ((box.dataset.key || "") !== key) {                                   // rows are built once and then only updated: nothing flickers
        box.dataset.key = key;
        box.textContent = "";
        for (const j of list) {
          const row = el("div", "tv-job");
          row.dataset.job = j.id;
          const main = el("div", "tv-job-main");
          const bar = el("div", "tv-bar");
          bar.appendChild(el("span"));
          main.append(el("div", "tv-job-title", j.task || j.id), bar, el("div", "tv-job-step"));
          row.append(el("span", "tv-spin"), main, iconBtn("icon sm", "x", "Stop this video", () => cancel(j.id)));
          box.appendChild(row);
        }
      }
      for (const j of list) {
        const row = box.querySelector(`[data-job="${j.id}"]`);
        row.querySelector(".tv-bar > span").style.width = `${Math.max(3, j.pct)}%`;
        row.querySelector(".tv-job-step").textContent = stepText(j);
      }
      if (list.length) say(`Working... ${stepText(list[0])}`);
      if (idleCard.isConnected) idleProgress();
    }
    async function cancel(id) {
      const j = running.get(id);
      if (!j) return;
      j.text = "stopping";
      renderRunning();
      try { await api("POST", `${V}/jobs/${id}/cancel`, {}); }
      catch (e) { if (!/already ended/i.test(errText(e))) note(errText(e), "err"); }
      schedulePoll(0);
    }

    // ---- my videos ------------------------------------------------------------------------------------------------------------------
    let listKey = "";
    let loading = null;
    /** Reads the list again; what is shown stays until the answer differs from it. */
    function loadJobs() {
      loading ??= (async () => {
        try {
          const d = await api("GET", `${V}/jobs?limit=50`, undefined, 30000);
          jobs = (Array.isArray(d && d.jobs) ? d.jobs : []).filter((j) => j && typeof j.id === "string");
          for (const j of jobs) {
            if (!ENDED.has(j.status) && !running.has(j.id)) running.set(j.id, { id: j.id, task: j.task, pct: Math.round(Number(j.percent)) || 0, text: "", fails: 0, own: false });
          }
          renderRunning();
          if (running.size && !pollTimer) schedulePoll(0);
          renderJobs();
        } catch (e) {
          if (jobs) return;                                   // a list is shown: the next round brings it up to date
          const box = $("video-mine-list");
          box.textContent = "";
          box.appendChild(el("p", "muted wb-err", errText(e)));
        } finally { loading = null; }
      })();
      return loading;
    }
    function scheduleList() {
      clearTimeout(listTimer);
      listTimer = active() ? setTimeout(async () => { if (!document.hidden) await loadJobs(); scheduleList(); }, LIST_MS) : null;
    }
    function markRows() {
      for (const r of document.querySelectorAll("#video-mine-list [data-job]")) {
        const on = !!cur && cur.id === r.dataset.job;
        r.classList.toggle("sel", on);
        r.classList.toggle("playing", on);
        if (on) r.setAttribute("aria-current", "true"); else r.removeAttribute("aria-current");
      }
    }
    function card(j) {
      const ok = j.status === "complete";
      const r = el("div", `wb-row tv-v${ok ? "" : " failed"}`);
      r.tabIndex = 0;
      r.dataset.job = j.id;
      r.title = j.task || "";
      const acts = el("span", "tv-acts");
      if (ok) acts.appendChild(iconBtn("icon xs", "pencil", "Change this video", () => revise(j.id)));
      else acts.appendChild(iconBtn("icon xs", "refresh", "Make it again", () => again(j)));
      if (canVideo()) {
        if (ok) acts.appendChild(iconBtn("icon xs", "download", "Save to this computer", () => save(j.id)));
        acts.appendChild(iconBtn("icon xs", "trash", "Delete this video", () => post({ type: "videoDelete", jobId: j.id, title: j.task || "" })));
      }
      const thumb = el("div", "tv-thumb");
      thumb.append(iconEl("tv-thumb-icon", ok ? "play" : j.status === "error" ? "alert" : "x"), acts);
      const when = Date.parse(j.created_at || "");
      const state = ok ? "" : j.status === "error" ? "Failed · " : "Stopped · ";
      r.append(thumb, el("span", "wb-title", j.task || j.id), el("span", "wb-mini", state + (Number.isFinite(when) ? new Date(when).toLocaleDateString() : "")));
      const go = () => (ok ? play(j.id) : showFailure(j));
      r.addEventListener("click", go);
      r.addEventListener("keydown", (e) => { if (e.target === r && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); go(); } });
      return r;
    }
    function renderJobs() {
      const list = (jobs || []).filter((j) => ENDED.has(j.status));
      $("tv-count-mine").textContent = jobs ? `(${finished().length})` : "";
      const key = JSON.stringify([!!jobs, canVideo(), list.map((j) => [j.id, j.status, j.task])]);
      if (key === listKey) return;
      listKey = key;
      const box = $("video-mine-list");
      box.textContent = "";
      if (!list.length) { box.appendChild(el("p", "muted wb-empty", jobs ? "Your videos appear here." : "")); return; }
      for (const j of list) {
        const c = card(j);
        box.appendChild(c);
        if (j.status !== "complete") continue;
        if (posters.get(j.id)) showPoster(j.id); else if (canVideo()) sight.observe(c);
      }
      stageUpdate(cur ? titleOf(cur.id) : "");
    }
    async function showFailure(j) {
      const head = j.status === "error" ? "This video could not be made" : "This video was stopped";
      stageNote(head, "", j.id, "Make it again", () => again(j));
      if (j.status !== "error") return;
      const mine = stageSeq;
      try {
        const d = await api("GET", `${V}/jobs/${j.id}/progress`, undefined, 25000);
        if (mine === stageSeq && d.error_message) stageNote(head, d.error_message, j.id, "Make it again", () => again(j));
      } catch { /* the title says enough */ }
    }
    /** The brief of a video that failed, back in the field; a change of a video is a change again. What stood there comes back with undo. */
    function again(j) {
      const base = j.revision_of && jobOf(j.revision_of);
      if (base && base.status === "complete") revise(base.id); else stopRevise();
      const draft = task.value.trim();
      const text = j.task || "";
      task.focus();
      task.select();
      if (!document.execCommand("insertText", false, text)) task.value = text;       // as if typed: the field's own undo knows it
      grow();
      note(draft && draft !== text.trim() ? "Your text was replaced. Undo (Ctrl+Z) brings it back." : "");
    }
    function save(id) { note("Saving..."); post({ type: "videoSave", jobId: id, title: titleOf(id) }); }

    let storageAt = 0;
    async function loadStorage() {
      if (!canVideo()) return;
      storageAt = Date.now();
      try {
        const s = ((await api("GET", `${V}/overview`)) || {}).storage;
        if (!s || !(s.quota_bytes > 0)) return;
        const b = $("tv-storage");
        b.textContent = size(s.used_bytes);
        b.title = `${size(s.used_bytes) || "0 MB"} of ${size(s.quota_bytes)} video storage used${s.full ? ": full, delete videos to make new ones" : ""}`;
        b.classList.toggle("warn", s.used_bytes / s.quota_bytes >= 0.8);
        b.hidden = false;
      } catch { /* an extra, not worth an error */ }
    }

    // ---- the composer -----------------------------------------------------------------------------------------------------------------
    let templates = null;
    let templatesFailed = false;
    let film = store.get("template") === FILM;
    let sources = [];                        // [{name, text, files, truncated}]
    let reading = 0;
    let revising = null;                     // {id, title}
    let starting = false;
    let fileInProject = store.get("project") !== "off";
    const opts = { filmMin: Number(store.get("filmMin")) || 3, filmLang: store.get("filmLang") || "", webMin: Number(store.get("webMin")) || 3, webLang: store.get("webLang") || "en" };
    /** The project the finished video is filed in; CorvinOS's own built-in project takes none. */
    const projectId = () => (ctx.pid && ctx.pid !== "corvin" && !revising ? ctx.pid : null);

    function grow() {
      task.style.height = "auto";
      // empty it is one line: the hint wraps in a narrow panel, and its height would count
      task.style.height = task.value ? `${Math.min(task.scrollHeight + 2, 200)}px` : "";
      start.disabled = starting || !task.value.trim();
    }
    task.addEventListener("input", grow);
    task.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      if (!ui.sendRecording()) $("video-form").requestSubmit();
    });

    const chosen = () => (templates || []).find((t) => t.id === sel.value);
    const isWebsite = () => !film && !revising && !!chosen() && chosen().mode === "website";
    const iconOf = (t) => TEMPLATE_ICON[t.id] || CATEGORY_ICON[t.category] || "video";
    const durOf = (t) => { const d = t.duration || {}; return !d.max_s ? "" : d.max_s <= 180 ? `${d.min_s}-${d.max_s} s` : `${Math.max(1, Math.round(d.min_s / 60))}-${Math.round(d.max_s / 60)} min`; };
    const filmTile = { id: FILM, name: { en: "Film" }, summary: { en: "A continuous animated film in acts instead of slides. It takes much longer to make." } };

    async function loadTemplates(force) {
      if (templates && !force) return;
      try {
        const d = await api("GET", `${V}/templates`);
        templates = (d.templates || []).filter((t) => t && typeof t.id === "string" && t.available !== false);
        const keep = sel.value || store.get("template");
        sel.textContent = "";
        for (const t of templates) { const o = el("option", "", loc(t.name) || t.id); o.value = t.id; sel.appendChild(o); }
        const pick = templates.find((t) => t.id === keep) || templates.find((t) => t.id === "code_tour") || templates[0];
        if (pick) sel.value = pick.id;
        if (!templates.length) note("No video template is available on this build.", "err");
        if (templatesFailed) { templatesFailed = false; note(""); }
      } catch (e) { if (!templates) { templatesFailed = true; note(errText(e), "err"); } }
      renderChoice();
      loadStyles();
    }
    async function loadStyles() {
      const s = $("tv-style");
      const chip = $("tv-style-chip");
      try {
        const d = await api("GET", `${V}/styles`);
        const list = (Array.isArray(d.styles) ? d.styles : []).filter((x) => x && x.id);
        const keep = s.value;
        s.textContent = "";
        const add = (v, t) => { const o = el("option", "", t); o.value = v; s.appendChild(o); };
        add("", "Default look");
        if (d.builtin && d.builtin.id) add(d.builtin.id, d.builtin.name || "CorvinTV look");
        for (const x of list) add(x.id, x.name || x.id);
        s.value = [...s.options].some((o) => o.value === keep) ? keep : "";
        chip.hidden = !list.length;
      } catch { chip.hidden = true; }
    }
    function choose(id) {
      film = id === FILM;
      if (!film) sel.value = id;
      store.set("template", id);
      toggleTemplates(false);
      renderChoice();
      task.focus();
    }
    /** Everything that follows from the choices: the template chip, the tiles, the options of a film or a website tour, the hint in the field. */
    function renderChoice() {
      const t = film ? filmTile : chosen();
      const c = $("tv-template");
      c.hidden = !t || !!revising;
      if (t) {
        c.querySelector(".tv-chip-icon").innerHTML = ui.icon(iconOf(t));
        c.querySelector(".tv-chip-text").textContent = loc(t.name) || t.id;
        c.title = `Template: ${loc(t.name)}. ${loc(t.summary)}`;
      }
      const grid = $("tv-tiles");
      grid.textContent = "";
      for (const x of [...(templates || []), filmTile]) {
        const on = film ? x.id === FILM : x.id === sel.value;
        const b = btn(`tv-tile${on ? " on" : ""}`, "", loc(x.summary), () => choose(x.id));
        b.dataset.template = x.id;
        b.setAttribute("role", "option");
        b.setAttribute("aria-selected", String(on));
        b.append(iconEl("tv-tile-icon", iconOf(x)), el("span", "tv-tile-name", loc(x.name) || x.id), el("span", "tv-tile-dur", x.id === FILM ? "1-30 min" : durOf(x)));
        const tell = () => { $("video-desc").textContent = loc(x.summary); };
        b.addEventListener("mouseenter", tell);
        b.addEventListener("focus", tell);
        grid.appendChild(b);
      }
      $("video-desc").textContent = t ? loc(t.summary) : "";
      renderOptions();
      const pid = projectId();
      const p = $("tv-project");
      p.hidden = !pid;
      p.classList.toggle("on", fileInProject);
      p.setAttribute("aria-pressed", String(fileInProject));
      p.title = fileInProject ? `The video is also filed in the project "${env.projectTitle(pid)}". Click to switch off.` : "The video stays in CorvinTV only. Click to file it in the project too.";
      task.placeholder = revising ? "What should change?" : isWebsite() ? "Page address, and what to show" : "Describe your video";
      grow();
    }
    function renderOptions() {
      const box = $("tv-options");
      const web = isWebsite();
      box.hidden = !!revising || !(film || web);
      box.textContent = "";
      if (box.hidden) return;
      const [minKey, langKey, max, langs] = film ? ["filmMin", "filmLang", 30, [["", "Auto"], ["en", "EN"], ["de", "DE"]]] : ["webMin", "webLang", 15, [["en", "EN"], ["de", "DE"]]];
      const range = el("input");
      range.type = "range";
      range.min = "1";
      range.max = String(max);
      range.value = String(Math.min(opts[minKey], max));
      opts[minKey] = Number(range.value);
      range.setAttribute("aria-label", "Length in minutes");
      const out = el("span", "tv-opt-val", `${range.value} min`);
      range.addEventListener("input", () => { opts[minKey] = Number(range.value); store.set(minKey, range.value); out.textContent = `${range.value} min`; });
      const seg = el("span", "seg");
      seg.setAttribute("role", "group");
      seg.setAttribute("aria-label", "Language of the narration");
      for (const [v, label] of langs) {
        const on = opts[langKey] === v;
        const b = btn(on ? "on" : "", label, "Language of the narration", () => { opts[langKey] = v; store.set(langKey, v); renderOptions(); });
        b.setAttribute("aria-pressed", String(on));
        seg.appendChild(b);
      }
      box.append(iconEl("tv-opt-icon", "clock"), range, out, seg);
    }
    function toggleTemplates(open) {
      if (tplPop.hidden === !open) return;
      tplPop.hidden = !open;
      $("tv-template").setAttribute("aria-expanded", String(open));
      const b = open && (tplPop.querySelector(".tv-tile.on") || tplPop.querySelector(".tv-tile"));
      if (b) b.focus({ preventScroll: true });
    }
    $("tv-template").addEventListener("click", (e) => { e.stopPropagation(); toggleTemplates(tplPop.hidden); });
    tplPop.addEventListener("keydown", (e) => {
      const tiles = [...tplPop.querySelectorAll(".tv-tile")];
      const i = tiles.indexOf(document.activeElement);
      const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1 }[e.key];
      if (e.key === "Escape") { e.preventDefault(); toggleTemplates(false); $("tv-template").focus(); }
      else if (to !== undefined && tiles.length) { e.preventDefault(); tiles[(to + tiles.length) % tiles.length].focus(); }
    });
    document.addEventListener("click", (e) => { if (!tplPop.hidden && !tplPop.contains(e.target)) toggleTemplates(false); });
    sel.addEventListener("change", () => { film = false; renderChoice(); });
    $("tv-project").addEventListener("click", () => { fileInProject = !fileInProject; store.set("project", fileInProject ? "on" : "off"); renderChoice(); });

    // attachments: the host reads the files (its secret rules) and hands back text; each chip is one source of the brief
    function renderSources() {
      const bar = $("tv-attach-bar");
      bar.textContent = "";
      bar.hidden = !sources.length && !reading && !revising;
      const chip = (icon, text, title, off) => {
        const c = el("span", "chip");
        c.title = title;
        c.append(iconEl("chip-icon", icon), el("span", "chip-name", text), iconBtn("chip-x icon xs", "x", `Remove ${text}`, off));
        bar.appendChild(c);
      };
      if (revising) chip("pencil", revising.title, "Your text changes this video; the original stays.", stopRevise);
      for (const s of sources) {
        chip(s.files > 1 || s.name.endsWith("/") ? "folder" : "file-code", s.name.endsWith("/") ? `${s.name} (${s.files})` : s.name,
          [s.truncated ? `${s.name}: long, so it is shortened for the video` : s.name, s.leftOut ? `${s.leftOut} files that are no text are left out` : ""].filter(Boolean).join(". "), () => { sources = sources.filter((x) => x !== s); renderSources(); });
      }
      if (reading) bar.appendChild(el("span", "muted", "Reading..."));
    }
    function room() {
      const left = MAX_SOURCES - sources.length;
      if (left <= 0) note(`A video takes up to ${MAX_SOURCES} attachments. A folder counts as one.`, "err");
      return left;
    }
    function ask(kind) {
      const left = room();
      if (left <= 0) return;
      reading++;
      renderSources();
      post({ type: "videoAttachPick", kind, room: left });
    }
    function onAttached(m) {
      reading = Math.max(0, reading - 1);
      const add = (Array.isArray(m.sources) ? m.sources : []).filter((s) => s && typeof s.name === "string" && typeof s.text === "string" && s.text);
      const failed = Array.isArray(m.failed) ? m.failed.slice() : [];
      for (const s of add) { if (sources.length < MAX_SOURCES) sources.push(s); else failed.push({ name: s.name, error: `a video takes up to ${MAX_SOURCES} attachments` }); }
      if (failed.length) note(failed.slice(0, 3).map((f) => `${f.name}: ${f.error}`).join("; ") + (failed.length > 3 ? ` (+${failed.length - 3} more)` : ""), "err");
      else if (add.length) note("");
      renderSources();
      if (active()) task.focus();
    }
    /** The sources as the console takes them: 40,000 characters in all, the longest ones cut first. */
    function packed() {
      const limit = new Map();
      let left = SOURCES_TOTAL;
      const sorted = [...sources].sort((a, b) => a.text.length - b.text.length);
      sorted.forEach((s, i) => { const n = Math.min(s.text.length, Math.floor(left / (sorted.length - i))); limit.set(s, n); left -= n; });
      return sources.map((s) => ({ name: s.name.slice(0, 120), text: s.text.slice(0, limit.get(s)) }));
    }
    $("tv-attach-files").addEventListener("click", () => ask("files"));
    $("tv-attach-folder").addEventListener("click", () => ask("folder"));
    /** Files dropped on the tab or pasted into the field: [{file, name}] as rich.js collects them. */
    async function addFiles(items) {
      const left = items.length ? room() : 0;
      if (left <= 0) return;
      reading++;
      renderSources();
      const files = [];
      const failed = [];
      for (const it of items) {
        if (it.file.size > 2 * 1024 * 1024) { failed.push({ name: it.name, error: "is larger than 2 MB" }); continue; }
        try { files.push({ name: it.name, folder: it.folder === true, b64: ui.toBase64(new Uint8Array(await it.file.arrayBuffer())) }); }
        catch { failed.push({ name: it.name, error: "could not be read" }); }
      }
      if (files.length) post({ type: "videoAttachData", files, room: left });
      else onAttached({ sources: [], failed });
    }
    task.addEventListener("paste", (e) => {
      const files = [...((e.clipboardData && e.clipboardData.files) || [])];
      if (!files.length || !canVideo()) return;
      if (!e.clipboardData.getData("text/plain")) e.preventDefault();
      addFiles(files.map((f) => ({ file: f, name: f.name || "pasted" })));
    });

    function revise(id) {
      revising = { id, title: titleOf(id) };
      renderSources();
      renderChoice();
      task.focus();
    }
    function stopRevise() { if (!revising) return; revising = null; renderSources(); renderChoice(); }

    /** Starts the job. An answer that got lost is no reason to make the video twice: the console's list says whether it took the order. */
    async function order(body) {
      const known = new Set([...(jobs || []).map((j) => j.id), ...running.keys()]);
      try {
        const job = await api("POST", `${V}/jobs`, body, 185000);
        if (!job || typeof job.job_id !== "string") throw new Error("The console did not name the new video.");
        return job.job_id;
      } catch (e) {
        const text = `${errText(e)} ${(e && e.message) || ""}`;
        if (body.project_id && /videos feature/i.test(text)) {       // this project files no videos: make it anyway, in CorvinTV only
          const rest = { ...body };
          delete rest.project_id;
          return order(rest);
        }
        if (!/in time|did not answer|not reachable/i.test(text)) throw e;
        // a busy console may list the video only a while later: saying "failed" too early makes the person order it twice
        const waits = /not reachable/i.test(text) ? [0] : [0, 5000, 10000, 20000, 25000];
        for (const ms of waits) {
          if (ms) { say("Waiting for the console..."); await new Promise((r) => setTimeout(r, ms)); }
          const d = await api("GET", `${V}/jobs?limit=50`, undefined, 30000).catch(() => null);
          const found = ((d && d.jobs) || []).find((j) => j && j.task === body.task && !known.has(j.id));
          if (found) return found.id;
        }
        throw e;
      }
    }
    $("video-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (starting) return;
      const text = task.value.trim();
      if (!text) { note("Describe what the video should be about.", "err"); task.focus(); return; }
      if (reading) { note("The attachments are still being read. Send again in a moment."); return; }
      if (isWebsite() && !/\w\.\w{2,}/.test(text)) { note("Put the address of the page into the text.", "err"); task.focus(); return; }
      const body = { task: text };
      if (revising) body.base_job_id = revising.id;
      else if (film) {
        body.mode = "cinematic";
        body.cinematic_minutes = opts.filmMin;
        if (opts.filmLang) body.cinematic_langs = [opts.filmLang];
      } else {
        if (sel.value) body.video_template = sel.value;
        if (isWebsite()) { body.website_langs = [opts.webLang]; body.website_minutes = opts.webMin; }
      }
      if (!$("tv-style-chip").hidden && $("tv-style").value) body.style_id = $("tv-style").value;
      const sent = { raw: task.value, sources: [...sources], revising };
      if (sources.length) body.sources = packed();
      if (fileInProject && projectId()) body.project_id = projectId();
      starting = true;
      start.classList.add("busy");
      grow();
      note("");
      say("Starting...");
      try {
        const id = await order(body);
        // only what was sent goes away: the person may have written or attached the next one meanwhile
        if (task.value === sent.raw) task.value = "";
        sources = sources.filter((s) => !sent.sources.includes(s));
        if (revising === sent.revising) revising = null;
        renderSources();
        renderChoice();
        track(id, text, true);
      } catch (err) {
        say("");
        note(errText(err), "err");                        // the text and the attachments stay for the next try
      } finally {
        starting = false;
        start.classList.remove("busy");
        grow();
      }
    });

    ui.addComposer("video", { input: task, mic: $("video-mic"), send: () => $("video-form").requestSubmit(), note });
    $("tv-studio").addEventListener("click", () => post({ type: "openConsole", page: "video", jobId: cur ? cur.id : "" }));

    function applyCaps() {
      for (const id of ["tv-attach", "tv-studio"]) $(id).hidden = !canVideo();
      renderJobs();
      stageUpdate(cur ? titleOf(cur.id) : "");
    }
    applyCaps();
    renderSources();

    return {
      /** The tab came to the front (or Refresh was pressed): what is known stays and is brought up to date. */
      async load(force) {
        renderChoice();
        scheduleList();
        schedulePoll(0);
        pumpPosters();
        loadJobs();
        if (force || Date.now() - storageAt > 120000) setTimeout(() => { if (active()) loadStorage(); }, 1200);
        await loadTemplates(force);
      },
      /** A hidden CorvinTV neither polls nor plays unseen. */
      leave() {
        clearTimeout(pollTimer);
        clearTimeout(listTimer);
        pollTimer = null;
        listTimer = null;
        toggleTemplates(false);
        const v = screen.querySelector("video");
        if (v) v.pause();
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        stage.classList.remove("tv-expanded");
        syncFull();
      },
      /** Asked every 2 s, and with `force` when the person comes back, the console answers again or a chat turn ended. */
      refresh(force) {
        if (!active()) return;
        if (!pollTimer) schedulePoll(0);
        if (!force) return;
        loadJobs();
        if (!templates) loadTemplates();
      },
      dropPending() {
        for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(new Error("The chat is open in another place.")); }
        waiting.clear();
      },
      context() { if (active()) renderChoice(); },
      accepts: () => active() && canVideo(),
      applyCaps, addFiles, restore, syncFull, note,
      handle(m) {
        if (m.type === "videoResult" && typeof m.id === "string") {
          const w = waiting.get(m.id);
          if (!w) return;
          waiting.delete(m.id);
          clearTimeout(w.timer);
          if (m.ok) w.resolve({ mime: String(m.mime || ""), b64: String(m.b64 || "") });
          else w.reject(Object.assign(new Error(String(m.error || "The video could not be loaded.")), { missing: m.missing === true }));
        } else if (m.type === "videoAttached") {
          onAttached(m);
        } else if (m.type === "videoNote") {
          note(String(m.message || ""), m.ok ? "ok" : "err");
        } else if (m.type === "videoDeleted" && typeof m.jobId === "string") {
          jobs = (jobs || []).filter((j) => j.id !== m.jobId);
          if (cur && cur.id === m.jobId) { closeQuality(); stageIdle(); }
          if (revising && revising.id === m.jobId) stopRevise();
          renderJobs();
          loadJobs();
          loadStorage();
        }
      },
    };
  }

  window.CorvinTV = { mount };
})();
