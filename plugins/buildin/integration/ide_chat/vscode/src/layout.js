// The saved window layout (plugin ADR-0025): "build your own CorvinOS" as an arrangement that is kept, not as a pixel layout engine.
//
// What is kept, per window: where it is - "window" (a VS Code window of its own), "tab" (the CorvinOS block of tabs in the main window),
// for a plugin window also "slot" (side bar under the CorvinOS icon) - for the CorvinOS windows (Task Manager, Projects, Knowledge,
// CorvinTV, side chat, voice summary, Decision, settings, the chat as a tab), every open chat window WITH ITS CHAT, and every plugin
// window. It is written whenever a place changes (debounced) to this VS Code installation's state (globalState), and put back when the
// extension starts (setting corvinos.windows.restoreLayout, default on). Pixel positions and sizes of floating windows are VS Code's own
// business - it keeps those itself.
//
// Presets (setting corvinos.windows.layoutPreset, command "CorvinOS: Apply window layout"): Focus (only the chat), Workbench (Task Manager
// and Knowledge as tabs beside the chat), Detached (Task Manager, Knowledge and the side chat each in a window of its own). Applying one
// changes the places once; what the person does afterwards is saved as before.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const { placeOfPanel } = require("./ownWindow");

const KEY = "corvinos.windows.layout.v1";
const CORE = ["chat", "tasks", "projects", "kb", "video", "side", "voice", "decision", "settings"];
const PRESETS = {
  focus: { tasks: "closed", projects: "closed", kb: "closed", video: "closed", side: "closed", voice: "closed", settings: "closed" },
  workbench: { tasks: "tab", kb: "tab", projects: "closed", video: "closed", side: "closed" },
  detached: { tasks: "window", kb: "window", side: "window", projects: "closed", video: "closed" },
};

const cfg = () => vscode.workspace.getConfiguration("corvinos");

class Layout {
  /** deps: { context, places (extension.js placesOf), chats (ChatWindows), host (SurfaceHost) } */
  constructor({ context, places, chats, host, consolePanels = null }) {
    this.context = context;
    this.places = places;
    this.chats = chats;
    this.host = host;
    this.consolePanels = consolePanels;      // console panels as windows (ADR-2368)
    this._timer = null;
    this.stopped = false;           // set on deactivate: panels VS Code disposes while it shuts down must not be saved as "closed"
    this.restoring = false;
  }

  /** What is open where, now. */
  snapshot() {
    const core = {};
    for (const id of CORE) {
      const p = this.places[id] && this.places[id].panel ? this.places[id].panel() : null;
      core[id] = placeOfPanel(p);
    }
    const chats = (this.chats ? this.chats.list : []).filter((c) => c.ctl.ownSid || c.ctl.sid)
      .map((c) => ({ sid: c.ctl.ownSid || c.ctl.sid, place: placeOfPanel(c.panel) }));
    const surfaces = { ...(this.pendingSurfaces || {}) };          // saved windows whose plugin is not there yet are not forgotten
    if (this.host) {
      for (const pid of this.host.windows.keys()) {
        const at = this.host.placeOf(pid);
        if (at.place !== "closed") surfaces[pid] = at.place;
      }
    }
    const consolePages = this.consolePanels ? this.consolePanels.snapshot() : {};
    return { version: 1, core, chats, surfaces, console: consolePages };
  }

  /**
   * The layout lives in a file of its own in this extension's global storage folder (written at once, atomically): VS Code writes its
   * globalState to disk lazily, and a VS Code that ends abruptly lost an arrangement kept only there.
   */
  file() {
    const dir = this.context.globalStorageUri && this.context.globalStorageUri.fsPath;
    return dir ? path.join(dir, "windows-layout.json") : null;
  }

  saved() {
    const f = this.file();
    let v = null;
    if (f) { try { v = JSON.parse(fs.readFileSync(f, "utf8")); } catch { v = null; } }
    if (!v) v = this.context.globalState.get(KEY) || null;      // older or storage-less hosts
    return v && v.version === 1 ? v : null;
  }

  write(snap) {
    const f = this.file();
    if (f) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const tmp = `${f}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snap));
      fs.renameSync(tmp, f);
    }
    return this.context.globalState.update(KEY, snap);
  }

  /** Saves the current places (debounced: several changes in a row are one write). */
  changed() {
    if (this.stopped || this.restoring || cfg().get("windows.restoreLayout") === false) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => { this.saveNow().catch(() => {}); }, 1200);
  }

  /** How many windows a snapshot has open (CorvinOS panels, chat windows, plugin windows). */
  static openCount(s) {
    if (!s) return 0;
    return Object.values(s.core || {}).filter((p) => p !== "closed").length + (s.chats || []).length + Object.keys(s.surfaces || {}).length
      + Object.keys(s.console || {}).length;
  }

  /**
   * Writes the current places. A change that closes two or more windows at once is what VS Code does when it quits (it disposes every
   * panel): such a state is written only if it still holds 6 s later - a quitting extension host never gets there, so the arrangement
   * survives the quit. `force` writes at once (a preset, "Save window layout now").
   */
  async saveNow({ force = false } = {}) {
    clearTimeout(this._timer);
    if (this.stopped || this.restoring) return null;
    const snap = this.snapshot();
    if (!force && Layout.openCount(this.saved()) - Layout.openCount(snap) >= 2) {
      this._timer = setTimeout(() => { this.saveNow({ force: true }).catch(() => {}); }, 6000);
      return null;
    }
    await this.write(snap);
    return snap;
  }

  stop() { this.stopped = true; clearTimeout(this._timer); }

  async put(id, place) {
    const p = this.places[id];
    if (!p) return;
    const now = placeOfPanel(p.panel ? p.panel() : null);
    if (now === place) return;
    if (place === "window") await p.window();
    else if (place === "tab" && p.tab) await p.tab();
    else if (place === "closed" && p.close) await p.close();
  }

  /**
   * Once per installation (0.6.41): until then the default put new windows into windows of their own, which the operator corrected to
   * "embedded". A saved layout made under the old default would bring those windows back floating at every start, so - unless the person
   * set "own window" themselves - its floating places become tabs in this window, once. Returns whether it changed anything.
   */
  async migrateToDocked() {
    const FLAG = "corvinos.windows.dockedDefault.v1";
    if (this.context.globalState.get(FLAG)) return false;
    await this.context.globalState.update(FLAG, true);
    const i = cfg().inspect ? cfg().inspect("windows.openIn") : null;
    const chosen = i && [i.globalValue, i.workspaceValue, i.workspaceFolderValue].includes("window");
    const s = this.saved();
    if (chosen || !s) return false;
    const dock = (p) => (p === "window" ? "tab" : p);
    const next = {
      ...s,
      core: Object.fromEntries(Object.entries(s.core || {}).map(([k, v]) => [k, dock(v)])),
      chats: (s.chats || []).map((c) => ({ ...c, place: dock(c.place) })),
      surfaces: Object.fromEntries(Object.entries(s.surfaces || {}).map(([k, v]) => [k, dock(v)])),
    };
    if (JSON.stringify(next) === JSON.stringify(s)) return false;
    await this.write(next);
    return true;
  }

  /** Puts back what was saved: the CorvinOS windows, the chat windows with their chats, and - once the console lists them - the plugin windows. */
  async restore() {
    await this.migrateToDocked().catch(() => false);
    const s = this.saved();
    if (!s || cfg().get("windows.restoreLayout") === false) return null;
    // once per start, and only while nothing was opened since: what the person did in the meantime wins over the saved state (Decision
    // and Settings are left out of that look - VS Code reopens those itself)
    const now = this.snapshot();
    const opened = Object.entries(now.core).some(([id, p]) => p !== "closed" && id !== "decision" && id !== "settings") || now.chats.length > 0;
    if (this.restoredOnce || this.touched || opened) return null;
    this.restoredOnce = true;
    this.restoring = true;
    try {
      // the tabs first (into the main window's CorvinOS block), then what floats
      for (const want of ["tab", "window"]) {
        for (const id of CORE) {
          if (s.core && s.core[id] === want) await this.put(id, want).catch(() => {});
        }
      }
      for (const c of Array.isArray(s.chats) ? s.chats : []) {
        if (typeof c.sid !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(c.sid)) continue;
        await this.chats.open({ sid: c.sid, float: c.place === "window" }).catch(() => {});
      }
      this.pendingSurfaces = s.surfaces && typeof s.surfaces === "object" ? s.surfaces : null;
      // console panels come back once the console's catalog is known (ConsolePanels.refresh -> restorePending)
      if (this.consolePanels && s.console && typeof s.console === "object") {
        this.consolePanels.pending = Object.fromEntries(Object.entries(s.console).filter(([k, v]) => /^[A-Za-z0-9_-]{1,80}(#(classic|vscode))?$/.test(k) && (v === "tab" || v === "window")));
        this.consolePanels.restorePending().catch(() => {});
      }
    } finally {
      this.restoring = false;
    }
    return s;
  }

  /** Plugin windows come back once the console lists them (SurfaceHost.refresh after the connection). */
  async restoreSurfaces() {
    const want = this.pendingSurfaces;
    if (!want || !this.host) return;
    this.pendingSurfaces = null;
    this.restoring = true;
    try {
      for (const [pid, place] of Object.entries(want)) {
        if (!this.host.windows.has(pid)) continue;
        if (place === "window") await this.host.toWindow(pid).catch(() => {});
        else if (place === "slot") await this.host.toSideBar(pid).catch(() => {});
        else if (place === "tab") await this.host.toTab(pid).catch(() => {});
      }
    } finally {
      this.restoring = false;
    }
  }

  /** A preset changes the places once (and is then saved like any other arrangement). */
  async apply(name) {
    const preset = PRESETS[name];
    if (!preset) return false;
    this.touched = true;
    for (const [id, place] of Object.entries(preset)) await this.put(id, place).catch(() => {});
    if (name === "focus") await this.places.chat.docked();
    await this.saveNow({ force: true });
    return true;
  }
}

module.exports = { Layout, KEY, PRESETS, CORE };
