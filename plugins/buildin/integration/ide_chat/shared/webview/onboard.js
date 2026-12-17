// Setup card and project assistant of the IDE chat. The host supplies the facts (is Claude Code
// installed and signed in, is voice ready, is this folder a Corvin project) as a `readiness`
// message; this file shows them with one action per open item, and drives the console's own
// project API (templates, adopt, features, settings, plan, create) through the host's `api` relay.
// Nothing here decides anything the console does not already decide.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const card = $("onboard");
  const list = $("onboard-list");
  const wiz = $("wizard");
  if (!card || !wiz) return;
  const post = (m) => (window.__corvinPost ? window.__corvinPost(m) : undefined);
  const ui = window.CorvinChatUi;
  const conv = $("convert");
  const foldBtn = $("onboard-fold");
  if (ui && foldBtn) ui.fold(card, "onboard", foldBtn);

  // ---- host API relay ----------------------------------------------------
  let seq = 0;
  const pending = new Map();
  function api(method, path, body) {
    return new Promise((resolve, reject) => {
      const id = `a${++seq}`;
      pending.set(id, { resolve, reject });
      post({ type: "api", id, method, path, body });
      setTimeout(() => {
        if (pending.delete(id)) reject(new Error("The console did not answer in time."));
      }, 120000);
    });
  }

  function explain(err) {
    const raw = (() => {
      if (!err) return "Something went wrong.";
      if (typeof err === "string") return err;
      const d = err.detail ?? err;
      if (typeof d === "string") return d;
      if (d && typeof d.message === "string") return d.message;
      return err.message || "Something went wrong.";
    })();
    // The knowledge-base scaffold refuses a docs/ it did not create; say what that means and what to do.
    if (/was not created by the Knowledge Graph plugin/i.test(raw)) return DOCS_OCCUPIED;
    return raw;
  }

  // ---- setup card --------------------------------------------------------
  let items = [];
  let workspace = { name: "", path: null, projectId: null, docsOccupied: false, canConvert: false, corvinSource: false };
  // Corvin keeps a project's knowledge base in docs/ and never mixes it with a person's files: their own docs/ has to make room first.
  const DOCS_OCCUPIED = "This folder already has its own docs/ folder with files in it. Corvin keeps a project's knowledge base in docs/ and never mixes it with your files. Move your docs folder to documentation/ (nothing is deleted or overwritten), then the project can be set up.";
  const CORVIN_SOURCE = "This is the CorvinOS source folder itself. Its docs/ folder belongs to the code and the build, so it is not moved and the folder is not turned into a project. Its knowledge and tasks live in the built-in Corvin project: attach that one to this chat instead.";
  let busyFix = null;

  // The banner above the chat takes over the "set this folder up" step, so the card does not repeat it.
  const shownItems = () => items.filter((i) => !(i.id === "project" && (workspace.canConvert || (workspace.corvinSource && !workspace.projectId) || (workspace.docsOccupied && workspace.path))));

  function renderConvert() {
    if (!conv) return;
    const src = workspace.corvinSource && !!workspace.path && !workspace.projectId;
    const docs = !src && workspace.docsOccupied && !!workspace.path && !workspace.projectId;
    conv.hidden = !(workspace.canConvert || docs || src);
    conv.classList.toggle("docs", docs || src);
    if (conv.hidden) return;
    const text = conv.querySelector(".cv-text");
    const run = $("convert-run");
    const alt = $("convert-alt");
    alt.hidden = !docs;
    if (src) {
      text.textContent = CORVIN_SOURCE;
      run.textContent = "Attach the Corvin project";
      conv.querySelector(".cv-opts").hidden = true;
    } else if (docs) {
      text.textContent = DOCS_OCCUPIED;
      run.textContent = "Move docs/ to documentation/";
      conv.querySelector(".cv-opts").hidden = true;
    } else {
      text.textContent = "";
      const b = document.createElement("strong");
      b.textContent = `"${workspace.name}" is not a CorvinOS project yet.`;
      const m = document.createElement("span");
      m.className = "muted";
      m.textContent = " One click adds a knowledge base, tasks and rules. Your files stay as they are.";
      text.append(b, m);
      run.textContent = "Make it a CorvinOS project";
      conv.querySelector(".cv-opts").hidden = false;
    }
    run.disabled = running;
  }

  function renderCard() {
    renderConvert();
    const shown = shownItems();
    const open = shown.some((i) => i.state !== "ok");
    card.hidden = !open && wiz.hidden;
    card.classList.toggle("wiz-open", !wiz.hidden);
    const ready = shown.filter((i) => i.state === "ok").length;
    const sum = $("onboard-sum");
    if (sum) sum.textContent = `Setup: ${ready} of ${shown.length} ready`;
    const dots = $("onboard-dots");
    if (dots) {
      dots.textContent = "";
      for (const it of shown) {
        const d = document.createElement("span");
        d.className = `ob-dot ${it.state}`;
        dots.appendChild(d);
      }
    }
    list.textContent = "";
    for (const it of shown) {
      const row = document.createElement("div");
      row.className = `ob-row ${it.state}`;
      const dot = document.createElement("span");
      dot.className = "ob-dot";
      dot.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.className = "ob-text";
      const strong = document.createElement("strong");
      strong.textContent = it.label;
      text.appendChild(strong);
      if (it.detail) text.appendChild(document.createTextNode(` ${it.detail}`));
      row.append(dot, text);
      if (it.action) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = it.action.label;
        b.disabled = busyFix === it.action.id;
        b.addEventListener("click", () => {
          if (it.action.id === "project") {
            openWizard();
          } else {
            busyFix = it.action.id;
            renderCard();
            post({ type: "fix", id: it.action.id });
            // The button stays locked while the person works in the terminal or Run window; a closed one must not lock it for good.
            setTimeout(() => { if (busyFix === it.action.id) { busyFix = null; renderCard(); } }, 30000);
          }
        });
        row.appendChild(b);
      }
      list.appendChild(row);
    }
  }

  // ---- project assistant -------------------------------------------------
  const wTitle = $("wizard-title");
  const wTemplate = $("wizard-template");
  const wDesc = $("wizard-desc");
  const wAccess = $("wizard-access");
  const wRun = $("wizard-run");
  const wCancel = $("wizard-cancel");
  const wLog = $("wizard-log");
  const wName = $("wizard-name");
  const wMode = $("wizard-mode");
  let templates = [];
  let mode = "retrofit"; // retrofit: this folder; new: a new project in the console's projects folder
  let running = false;

  let logTarget = wLog;
  function logLine(text, cls) {
    const d = document.createElement("div");
    d.className = cls || "";
    d.textContent = text;
    logTarget.appendChild(d);
  }

  function pickedTemplate() {
    return templates.find((t) => t.id === wTemplate.value);
  }

  function fillDescription() {
    const t = pickedTemplate();
    wDesc.textContent = t
      ? `${t.title || t.id}: ${(t.features || []).filter((f) => f !== "core").join(", ")}`
      : "";
  }

  // forceNew: a NEW project although a folder is open (the open folder is left alone; the new project opens in a window of its own).
  async function openWizard(forceNew) {
    wiz.hidden = false;
    card.hidden = false;
    wLog.textContent = "";
    wRun.disabled = true;
    const hasFolder = !!workspace.path && forceNew !== true;
    mode = hasFolder ? "retrofit" : "new";
    wMode.textContent = hasFolder
      ? `Set up the open folder "${workspace.name}" as a Corvin project. Your files stay as they are; Corvin adds project.yaml, a knowledge base with tasks, and rules for the assistant, and commits what it creates.`
      : workspace.path
        ? "Create a new Corvin project. It is placed in your CorvinOS projects folder and opens in a new window; the open folder stays as it is."
        : "No folder is open. Create a new Corvin project; it is placed in your CorvinOS projects folder and opened afterwards.";
    wName.hidden = hasFolder;
    wName.value = "";
    if (hasFolder && workspace.docsOccupied) {
      logLine(DOCS_OCCUPIED, "err");
      const again = document.createElement("button");
      again.type = "button";
      again.textContent = "Check again";
      again.addEventListener("click", () => post({ type: "fix", id: "recheck" }));
      wLog.appendChild(again);
      wRun.disabled = true;
      return;
    }
    logTarget = wLog;
    try {
      await loadTemplates();
      wRun.disabled = templates.length === 0;
    } catch (e) {
      logLine(explain(e), "err");
    }
  }

  // The templates the console offers; the software-development one is the default (the person is a developer in an IDE).
  async function loadTemplates() {
    const data = await api("GET", "/v1/console/projects/templates");
    templates = (data.templates || []).filter((t) => t.available !== false);
    wTemplate.textContent = "";
    for (const t of templates) {
      const o = document.createElement("option");
      o.value = t.id;
      o.textContent = t.title || t.id;
      wTemplate.appendChild(o);
    }
    const dflt = templates.find((t) => t.id === "software-development") || templates[0];
    if (dflt) wTemplate.value = dflt.id;
    fillDescription();
    if (!templates.length) logLine("The console offers no project templates. Enable the Project Templates plugin in CorvinOS.", "err");
  }

  // One click: the default template, the person's visible choice about editing, progress shown in the banner itself.
  async function quick() {
    if (running) return;
    const cLog = $("convert-log");
    cLog.textContent = "";
    logTarget = cLog;
    mode = "retrofit";
    wAccess.checked = $("convert-write").checked;
    $("convert-run").disabled = true;
    try {
      if (!templates.length) await loadTemplates();
      if (templates.length) await run();
    } catch (e) {
      logLine(explain(e), "err");
    } finally {
      $("convert-run").disabled = false;
      logTarget = wLog;
    }
  }

  function closeWizard() {
    wiz.hidden = true;
    renderCard();
  }

  async function run() {
    if (running) return;
    running = true;
    wRun.disabled = true;
    wLog.textContent = "";
    const t = pickedTemplate();
    const write = wAccess.checked;
    try {
      if (!t) throw new Error("Choose a template first.");
      if (mode === "retrofit") {
        logLine("Registering the folder as a project...");
        let project;
        try {
          project = await api("POST", "/v1/console/projects/adopt", { location: workspace.path, title: workspace.name.slice(0, 120) });
        } catch (e) {
          const rc = (e && e.detail && e.detail.reason_class) || "";
          if (rc === "id_taken" || rc === "already_registered") {
            // A console that names the holder of the id says whether it is THIS folder: then that project is completed (by its id, no path
            // comparison); when ANOTHER folder holds the id, its sentence (which folder, what to do) is the answer.
            const d = (e && e.detail) || {};
            if (d.same_folder === false) throw e;
            // Otherwise the host resolved the project of this folder (links, drive-letter case); a plain path comparison is the last fallback.
            project = d.same_folder === true && d.project_id ? { id: d.project_id } : (workspace.projectId ? { id: workspace.projectId } : null);
            if (!project) {
              const all = await api("GET", "/v1/console/projects");
              const win = /^[A-Za-z]:[\\/]/.test(workspace.path || "");                  // a Windows path: separators and case do not tell folders apart
              const norm = (x) => { const t = String(x || "").replace(/[\\/]+$/, ""); return win ? t.replace(/\\/g, "/").toLowerCase() : t; };
              project = (all.projects || []).find((p) => norm(p.path) === norm(workspace.path));
            }
            if (!project) throw e;
            logLine("The folder is already a project; completing it.");
          } else {
            throw e;
          }
        }
        const features = {};
        for (const f of t.features || []) if (f !== "core") features[f] = true;
        if (Object.keys(features).length) {
          logLine(`Adding ${Object.keys(features).join(", ")}...`);
          await api("PUT", `/v1/console/projects/${encodeURIComponent(project.id)}/features`, { set: features, accept_dependencies: true });
        }
        if (write) {
          logLine("Allowing Corvin to edit files in this project...");
          await api("PUT", `/v1/console/projects/${encodeURIComponent(project.id)}/settings`, { assistant_access: "write", confirm: true });
        }
        logLine("Done. The project is set up and this chat is connected to it.", "ok");
        post({ type: "projectDone" });
      } else {
        const title = wName.value.trim();
        if (!title) throw new Error("Give the project a name.");
        logLine("Planning the project...");
        const plan = await api("POST", "/v1/console/projects/plan", {
          template: t.id, title, assistant_access: write ? "write" : "read",
        });
        if (plan.conflicts && plan.conflicts.length) throw new Error("The plan has conflicts: " + JSON.stringify(plan.conflicts).slice(0, 300));
        logLine(`Creating ${plan.project_id}...`);
        const made = await api("POST", "/v1/console/projects", { plan_id: plan.plan_id });
        logLine("Done. Opening the new project.", "ok");
        post({ type: "openFolder", path: made.path || plan.location });
      }
    } catch (e) {
      logLine(explain(e), "err");
    } finally {
      running = false;
      wRun.disabled = false;
    }
  }

  wTemplate.addEventListener("change", fillDescription);
  wRun.addEventListener("click", () => { logTarget = wLog; run(); });
  if (conv) {
    $("convert-run").addEventListener("click", () => {
      if (workspace.corvinSource && !workspace.projectId) post({ type: "attachBuiltin" });
      else if (workspace.docsOccupied && !workspace.canConvert) post({ type: "moveDocs" });
      else quick();
    });
    $("convert-alt").addEventListener("click", () => post({ type: "fix", id: "recheck" }));
    $("convert-options").addEventListener("click", () => { $("convert-log").textContent = ""; openWizard(); wAccess.checked = $("convert-write").checked; });
    $("convert-new").addEventListener("click", () => { $("convert-log").textContent = ""; openWizard(true); });
  }
  wCancel.addEventListener("click", closeWizard);

  // ---- messages from the host --------------------------------------------
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.type === "readiness") {
      items = Array.isArray(m.items) ? m.items.filter((i) => i && typeof i.label === "string") : [];
      if (m.workspace && typeof m.workspace === "object") {
        workspace = {
          name: String(m.workspace.name || ""),
          path: typeof m.workspace.path === "string" ? m.workspace.path : null,
          projectId: typeof m.workspace.projectId === "string" ? m.workspace.projectId : null,
          docsOccupied: m.workspace.docsOccupied === true,
          canConvert: m.workspace.canConvert === true,
          corvinSource: m.workspace.corvinSource === true,
        };
      }
      busyFix = null;
      renderCard();
    } else if (m.type === "apiResult" && typeof m.id === "string") {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.data);
      else p.reject(m.error || new Error("failed"));
    } else if (m.type === "wizard") {
      openWizard();
    }
  });

  // ---- first steps ---------------------------------------------------------
  // A project that is set up and a chat with no message yet: three one-click prompts (onboard-model.js, startersView). A click puts the
  // prompt into the composer and presses Send, so it is an ordinary message in the ordinary path (slash handling, attachments, context).
  const st = $("starters");
  function renderStarters() {
    if (!st || !ui || !window.CorvinOnboardModel) return;
    const proj = items.find((i) => i.id === "project");
    const empty = !ui.log.querySelector(".msg");
    const v = window.CorvinOnboardModel.startersView({
      connected: ui.state.conn === "connected",
      projectOk: !!proj && proj.state === "ok",
      writeOk: true,                       // the Project row is "ok" only when Corvin may edit; read-only is a warning row
      empty,
      busy: !!ui.state.busy,
      title: workspace.name,
    });
    st.hidden = !v;
    if (!v) return;
    st.querySelector(".st-title").textContent = v.title;
    st.querySelector(".st-text").textContent = v.text;
    const box = st.querySelector(".st-chips");
    box.textContent = "";
    for (const c of v.chips) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = c.label;
      b.addEventListener("click", () => {
        ui.input.value = c.prompt;
        ui.input.dispatchEvent(new Event("input", { bubbles: true }));
        $("send").click();
        st.hidden = true;
      });
      box.appendChild(b);
    }
  }
  if (st && ui) {
    new MutationObserver(renderStarters).observe(ui.log, { childList: true });
    window.addEventListener("message", (e) => {
      const m = e.data;
      if (m && (m.type === "readiness" || m.type === "state")) setTimeout(renderStarters, 0);
    });
  }

  window.CorvinOnboard = { openWizard: () => openWizard() };
})();
