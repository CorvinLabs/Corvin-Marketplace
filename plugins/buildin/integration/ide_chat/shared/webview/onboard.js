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
  let workspace = { name: "", path: null, projectId: null, docsOccupied: false };
  const DOCS_OCCUPIED = "This folder already has its own docs/ folder with files in it. Corvin keeps a project's knowledge base in docs/ and never mixes it with your files, so the project cannot be set up here as it is. Rename or move your docs folder (for example to documentation/), then check again.";
  let busyFix = null;

  function renderCard() {
    const open = items.some((i) => i.state !== "ok");
    card.hidden = !open && wiz.hidden;
    list.textContent = "";
    for (const it of items) {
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
            // The button stays locked while the person works in the terminal; a closed terminal must not lock it for good.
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

  function logLine(text, cls) {
    const d = document.createElement("div");
    d.className = cls || "";
    d.textContent = text;
    wLog.appendChild(d);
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

  async function openWizard() {
    wiz.hidden = false;
    card.hidden = false;
    wLog.textContent = "";
    wRun.disabled = true;
    const hasFolder = !!workspace.path;
    mode = hasFolder ? "retrofit" : "new";
    wMode.textContent = hasFolder
      ? `Set up the open folder "${workspace.name}" as a Corvin project. Your files stay as they are; Corvin adds project.yaml, a knowledge base with tasks, and rules for the assistant, and commits what it creates.`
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
    try {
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
      wRun.disabled = templates.length === 0;
      if (!templates.length) logLine("The console offers no project templates. Enable the Project Templates plugin in CorvinOS.", "err");
    } catch (e) {
      logLine(explain(e), "err");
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
            // The host resolved the project of this folder (links, drive-letter case); a plain path comparison is the fallback.
            project = workspace.projectId ? { id: workspace.projectId } : null;
            if (!project) {
              const all = await api("GET", "/v1/console/projects");
              project = (all.projects || []).find((p) => p.path === workspace.path);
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
  wRun.addEventListener("click", run);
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

  window.CorvinOnboard = { openWizard };
})();
