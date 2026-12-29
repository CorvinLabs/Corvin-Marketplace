// "Windows" - the list under the CorvinOS icon in the activity bar (plugin ADR-0022, ADR-0023), one menu since 0.6.57 (ADR-0032):
// Chats (chat, side chat, chat windows) · Workspace (Tasks, Projects, Knowledge - the console's pages, ADR-0034 - Decision, Voice Summary)
// · Plugins (each plugin once: its IDE window or its console page - CorvinTV among them - and the Marketplace) · the console's own areas
// (Overview, Assistant, Build, Data, Messaging, System, ... - one root-level group per area, no longer nested under a "Console" wrapper -
// operator request 2026-12-24) · Settings. Every console page opens in the VS Code look (standing rule, ADR-0034).
// Nothing is offered twice: a console page a CorvinOS window already is (NATIVE_TWIN) is not listed. A click opens a window where `corvinos.windows.openIn` says - embedded in this VS Code
// window (side bar / tab, the default since 0.6.41, operator correction) or in a window of its own, only when chosen; every entry also has "Open in own window" and a docked counterpart as
// inline actions.
//
// The list is always shown, so the icon is always in the activity bar - whatever `corvinos.chat.location` says. One icon for all windows:
// VS Code gives an extension no way to add activity-bar icons at runtime, and one container keeps every window in one place.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const { openIn, intoOwnWindow, intoMainWindow, placeOfPanel } = require("./ownWindow");
// "settings" ("Console settings"), "api-keys", "connectors" and "quality" are settings/monitoring pages, not tools - operator 2026-12-22
// wants them out of this list and reachable only from the Settings window (settingsView.js), which is also where HIDDEN_FROM_WINDOWS lives
// (one id set, not a second hand-kept copy here).
const { HIDDEN_FROM_WINDOWS } = require("./settingsView");

// One menu (plugin ADR-0032, operator 2026-12-21: "clean up the side bar ... many are redundant ... use the VS Code version of the console ...
// one nice menu"). `home` says where a CorvinOS window sits: in Chats (the conversations), in Workspace (the IDE's own views) or as the last
// entry of the list (Settings). The ids are the ones every other part of the extension uses (layout, places, `core:<id>`).
const BUILT_IN = [
  { id: "chat", label: "Chat", description: "the conversation with the agent", icon: "comment-discussion", home: "chats" },
  { id: "side", label: "Side chat", description: "ask on the side, idea board", icon: "comment", home: "chats" },
  { id: "tasks", label: "Tasks", description: "initiatives, epics, tasks", icon: "checklist", home: "workspace" },
  // Corvin-Knowledge CONCEPT-0157: every active run (chat turns, background tasks, A2A, ACS, workflows - the same
  // set the Activity tab-switcher view already shows, plugin ADR-0007) as a read-only Markdown doc, one click away.
  // A plain command instead of the window/dock/tab places system (ownWindow.js): a Markdown doc is already a VS
  // Code editor tab, there is nothing to dock or window-ify. See `command` handling in coreItem() below.
  { id: "activeTasks", label: "Active tasks", description: "running now, as Markdown", icon: "pulse", home: "workspace", command: "corvinos.activeTasks.open" },
  { id: "projects", label: "Projects", description: "switch, open, create", icon: "folder-library", home: "workspace" },
  { id: "kb", label: "Knowledge", description: "decisions, concepts, plans, graph", icon: "type-hierarchy", home: "workspace" },
  { id: "decision", label: "Decision", description: "decisions next to the code", icon: "law", home: "workspace" },
  { id: "voice", label: "Voice Summary", description: "spoken summaries", icon: "unmute", home: "workspace" },
  // CorvinTV is a plugin: under Plugins as its console page; this IDE view is only the stand-in when the console offers no such page
  { id: "video", label: "CorvinTV", description: "short narrated videos", icon: "device-camera-video", home: "plugins" },
  { id: "settings", label: "Settings", description: "every CorvinOS setting", icon: "gear", home: "root" },
];

/**
 * The console's own page for a CorvinOS window (plugin ADR-0034, operator 2026-12-21: "use the console's panels for tasks, projects,
 * knowledge graph, CorvinTV - they are nicer - but in the VS Code style"). The list's row for Tasks / Projects / Knowledge (Workspace) and
 * CorvinTV (Plugins) opens THAT console page, in the VS Code look; the IDE-built view of the same id (`core:<id>`, WorkbenchPanel) is the
 * row only when the console offers no such page (not connected, plugin not installed). The IDE-built views stay what the chat's own
 * Tasks / Projects / Knowledge / CorvinTV tabs, the "Open Task Manager" command and the layout presets open - they keep opening files,
 * evidence and knowledge references in the editor, which a console page cannot.
 */
const CONSOLE_PAGE_OF = {
  tasks: { page: "initiatives", label: "Tasks", description: "initiatives, epics, tasks" },
  projects: { page: "projects", label: "Projects", description: "switch, open, create" },
  kb: { page: "plugin-corvin_knowledge", label: "Knowledge", description: "the knowledge graph" },
  video: { page: "plugin-video_producer", label: "CorvinTV", description: "short narrated videos" },
};
const PAGE_ROW = Object.fromEntries(Object.entries(CONSOLE_PAGE_OF).map(([core, m]) => [m.page, { core, ...m }]));
/** Console pages the list does not show in the console areas/Plugins: the chat (the Chats group is it), and those shown as a CorvinOS row above. */
const NATIVE_TWIN = { chat: "chat", initiatives: "tasks", projects: "projects", "plugin-corvin_knowledge": "kb", storage: "storage" };
/** Console pages that have no IDE-built twin but belong in Workspace: listed there whenever the console offers them. */
const WORKSPACE_PAGES = { storage: "documents, spreadsheets, presentations, files" };
/** Console pages whose own title would read like a CorvinOS window of the list: named after what they are. */
const CONSOLE_LABEL = { settings: "Console settings", rag: "Knowledge (RAG)" };

/** The memento key of which groups the person opened or closed (kept across restarts, like the window layout of ADR-0025). */
const GROUP_STATE_KEY = "corvinos.windows.groupState";
/**
 * Where a console panel sits: plugin pages and the Marketplace in Plugins (beside the plugins' IDE windows), everything else under its own
 * console sidebar group, each a root-level entry of the menu ("Overview" for the console's unnamed first one).
 */
const pluginSide = (p) => p.source === "plugin" || p.id === "marketplace";
const areaOf = (p) => (pluginSide(p) ? "Plugins" : !p.group || p.group === "primary" ? "Overview" : String(p.group));
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-");

class WindowsTree {
  constructor(host, chats, consolePanels = null, memento = null) {
    this.host = host;
    this.chats = chats || null;      // the open chat windows (extension.js ChatWindows, ADR-0024)
    this.consolePanels = consolePanels;      // every console panel as a window (ADR-2368, plugin ADR-0028)
    this.memento = memento;          // globalState: which group is open or closed (GROUP_STATE_KEY)
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
    host.onChange(() => this._emitter.fire());
    if (this.chats) this.chats.onChange(() => this._emitter.fire());
    if (this.consolePanels) this.consolePanels.onChange(() => this._emitter.fire());
  }

  /**
   * Which group is open or closed. Kept in a FILE (globalStorage/windows-groups.json, written at once and atomically) as the window layout
   * is (ADR-0025): VS Code writes globalState lazily and loses it when the window ends - the restart test showed exactly that.
   */
  groupState() {
    if (this._state) return this._state;
    let s = null;
    try { if (this.stateFile) s = JSON.parse(fs.readFileSync(this.stateFile, "utf8")); } catch { s = null; }
    if (!s || typeof s !== "object") s = (this.memento && this.memento.get(GROUP_STATE_KEY)) || {};
    this._state = s;
    return s;
  }
  /** The person opened or closed a group: remembered, and never overridden by a refresh. */
  async remember(id, open) {
    if (typeof id !== "string" || !id.startsWith("group:")) return;
    this._state = { ...this.groupState(), [id]: open ? "open" : "closed" };
    if (this.stateFile) {
      try {
        fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
        const tmp = `${this.stateFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(this._state));
        fs.renameSync(tmp, this.stateFile);
      } catch { /* the memento below still has it */ }
    }
    if (this.memento) await this.memento.update(GROUP_STATE_KEY, this._state);
  }
  /**
   * A collapsible group. Open or closed as the person left it; until then the default: open when it holds a window that is open right now
   * (or `defaultOpen`), closed otherwise - so a long list starts short.
   */
  group(id, label, { active = false, defaultOpen = false } = {}) {
    const st = this.groupState()[id];
    const open = st ? st === "open" : active || defaultOpen;
    const g = new vscode.TreeItem(label, open ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
    g.id = id;
    g.contextValue = "windows-group";
    return g;
  }

  /** How many console windows of a panel are open (any look; with id null: of every panel). */
  windowsIn(id) {
    return this.consolePanels ? [...this.consolePanels.open.entries()].filter(([k, o]) => id === null || (o.id || k) === id).length : 0;
  }

  /**
   * The console panels the list offers: every one the person may see, minus those a CorvinOS window already is (NATIVE_TWIN), and minus a
   * plugin's console page when that plugin has an IDE window of its own (that window is the IDE's version of the same thing).
   */
  offered() {
    if (!this.consolePanels) return { panels: [], held: [] };
    const v = this.consolePanels.visible();
    const surfaces = new Set([...this.host.windows.keys()].map((pid) => `plugin-${pid}`));
    // "api-keys" is a SENSITIVE_PANEL_IDS entry (held until explicitly allowed) - filtering only `panels` left it reachable through
    // the "N sensitive pages - allow..." row and the corvinos.consolePanel.allow quick-pick, a second, uncovered door to the exact
    // window this release removed the first door for.
    return { panels: v.panels.filter((p) => !NATIVE_TWIN[p.id] && !surfaces.has(p.id) && !HIDDEN_FROM_WINDOWS.has(p.id)), held: v.held.filter((p) => !HIDDEN_FROM_WINDOWS.has(p.id)) };
  }

  /**
   * The console's areas (Overview, Assistant, Build, Data, Messaging, System, ...) - each its own root-level group of the menu
   * (dissolved out of a single wrapping "Console" group, operator request 2026-12-24) - and the allow entry. Always opened in the
   * VS Code look (plugin ADR-0032).
   */
  consoleAreas() {
    const areas = new Map();
    for (const p of this.offered().panels.filter((x) => !pluginSide(x))) { const a = areaOf(p); if (!areas.has(a)) areas.set(a, []); areas.get(a).push(p); }
    const out = [...areas.entries()].map(([a, list]) => {
      const g = this.group(`group:console-vscode:${slug(a)}`, a, { active: list.some((p) => this.windowsIn(p.id) > 0) });
      g.description = `${list.length}`;
      g.consoleArea = a;
      // an icon, like every other root group (Chats, Workspace, Plugins) has one - without it a row's label sits one notch to the
      // left of its siblings (VS Code reserves the icon gutter only when a row has one), which is exactly what read as "the console
      // rows aren't indented the same" once the wrapping "Console" group was dissolved onto the root (operator 2026-12-24)
      g.iconPath = new vscode.ThemeIcon("dashboard");
      return g;
    });
    const retry = this.retryItem();
    const held = this.heldItem();
    return [...out, ...(retry ? [retry] : []), ...(held ? [held] : [])];
  }

  /**
   * One console page as a row. ALWAYS the VS Code look (standing rule, plugin ADR-0034: every panel taken over from the console appears in
   * the VS Code look); the classic look stays a per-window switch, never what a row opens.
   */
  consoleItem(p) {
    const row = PAGE_ROW[p.id];
    const t = new vscode.TreeItem(row ? row.label : CONSOLE_LABEL[p.id] || p.title, vscode.TreeItemCollapsibleState.None);
    const open = this.windowsIn(p.id) > 0;
    t.id = `console:${p.id}`;
    t.description = open ? "open" : row ? row.description : p.source === "plugin" ? "console page" : "";
    t.tooltip = `${p.title} - the console's ${p.route}${p.sensitive ? " (sensitive - allowed by you)" : ""}`;
    t.iconPath = new vscode.ThemeIcon(open ? "pass-filled" : p.sensitive ? "lock" : p.id === "marketplace" ? "extensions" : "window");
    t.command = { command: "corvinos.consolePanel.openVsLook", title: "Open", arguments: [p.id] };
    t.contextValue = open ? "consolepanel-open" : "consolepanel";
    t.consolePanelId = p.id;
    return t;
  }

  consoleItems(area) {
    return this.offered().panels.filter((p) => !pluginSide(p) && areaOf(p) === area).map((p) => this.consoleItem(p));
  }

  heldItem() {
    const held = this.offered().held;
    if (!held.length) return null;
    const h = new vscode.TreeItem(`${held.length} sensitive page${held.length === 1 ? "" : "s"} - allow...`, vscode.TreeItemCollapsibleState.None);
    h.id = "console:held";
    h.contextValue = "consoleheld";
    h.description = held.map((p) => p.title).join(", ");
    h.tooltip = "Backup, secrets, audit exports and the like are not shown in VS Code until you allow each one.";
    h.iconPath = new vscode.ThemeIcon("lock");
    h.command = { command: "corvinos.consolePanel.allow", title: "Allow a sensitive panel" };
    return h;
  }

  /**
   * Shown instead of any area when the catalog is empty (operator 2026-12-23: on a machine where the console does not come up by
   * itself, "Tasks"/"Knowledge" silently fall back to the IDE-built view with no visible way back except reopening the chat).
   * One click retries the same start/install path the chat's own setup card runs (corvinos.installCorvin -> ctl.setupNow()) without
   * switching away from this list; a successful connect refreshes this tree by itself (consolePanels.onChange, ADR-2368).
   */
  retryItem() {
    if (this.offered().panels.length || !this.consolePanels) return null;
    const r = new vscode.TreeItem("Retry connecting to the console", vscode.TreeItemCollapsibleState.None);
    r.id = "console:retry";
    r.contextValue = "consoleretry";
    r.description = this.consolePanels.reason || "no console panel was offered for this session";
    r.tooltip = "Starts or installs CorvinOS the same way the chat's own setup card does - Tasks, Knowledge and every other console page appear here as soon as it connects.";
    r.iconPath = new vscode.ThemeIcon("debug-restart");
    r.command = { command: "corvinos.installCorvin", title: "Retry" };
    return r;
  }

  /** The console page that stands for a CorvinOS window (CONSOLE_PAGE_OF), when the console offers it now; else null. */
  pageFor(coreId) {
    const m = CONSOLE_PAGE_OF[coreId];
    if (!m || !this.consolePanels) return null;
    return this.consolePanels.visible().panels.find((p) => p.id === m.page) || null;
  }

  /** The console pages of WORKSPACE_PAGES the console offers now, as Workspace rows. */
  workspacePages() {
    if (!this.consolePanels) return [];
    return this.consolePanels.visible().panels.filter((p) => WORKSPACE_PAGES[p.id]).map((p) => {
      const row = this.consoleItem(p);
      if (!this.windowsIn(p.id)) row.description = WORKSPACE_PAGES[p.id];
      return row;
    });
  }

  /** A Workspace row: the console page in the VS Code look where there is one (ADR-0034), else the IDE-built window. */
  rowFor(b) {
    const p = this.pageFor(b.id);
    return p ? this.consoleItem(p) : this.coreItem(b);
  }

  /**
   * A CorvinOS window as a row. `b.command` (e.g. "activeTasks"): a plain command instead of the window/dock/tab
   * places system - for a row that is not a window to place at all (a Markdown doc opened as an ordinary editor
   * tab has nothing to dock or window-ify).
   */
  coreItem(b) {
    const t = new vscode.TreeItem(b.label, vscode.TreeItemCollapsibleState.None);
    t.id = `core:${b.id}`;
    t.description = b.description;
    t.iconPath = new vscode.ThemeIcon(b.icon);
    t.command = b.command ? { command: b.command, title: `Open ${b.label}` } : { command: "corvinos.windows.open", title: `Open ${b.label}`, arguments: [`core:${b.id}`] };
    t.contextValue = "core";
    t.coreId = b.id;
    return t;
  }

  refresh() { this._emitter.fire(); }

  getTreeItem(el) { return el; }

  /**
   * The one menu (plugin ADR-0032): Chats · Workspace · Plugins · the console's own areas (Overview, Assistant, Build, Data, Messaging,
   * System, ...; a group per area, no wrapping "Console" entry any more) · Settings. Every group closes and opens on its own and
   * remembers it (ADR-0029); Chats and Workspace start open, Plugins and each console area only when they hold an open window. The
   * person's order of the first three (setting corvinos.windows.listOrder, ADR-0025) still holds; the console areas and Settings
   * always come last.
   */
  getChildren(el) {
    if (!el) {
      const workspace = this.group("group:core", "Workspace", { defaultOpen: true });
      workspace.description = openIn() === "window" ? "opens in its own window" : "opens as a tab";
      workspace.iconPath = new vscode.ThemeIcon("layout");
      const k = this.chats ? this.chats.list.length : 0;
      const chats = this.group("group:chats", "Chats", { defaultOpen: true });
      chats.description = k ? `${k + 1} chats` : "the chat, the side chat, more at once";
      chats.iconPath = new vscode.ThemeIcon("comment-discussion");
      const pv = this.pluginRows();
      const plugins = this.group("group:plugins", "Plugins", { active: pv.some((t) => /open$/.test(t.contextValue || "")) });
      const nw = this.host.windows.size;
      const np = pv.length - nw - (pv.some((t) => t.consolePanelId === "marketplace") ? 1 : 0);
      plugins.description = nw + np ? [nw ? `${nw} IDE window${nw === 1 ? "" : "s"}` : "", np ? `${np} console page${np === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ") : "none installed - Marketplace";
      plugins.iconPath = new vscode.ThemeIcon("extensions");
      const order = vscode.workspace.getConfiguration("corvinos").get("windows.listOrder") || "chats-corvinos-plugins";
      const byName = { corvinos: workspace, chats, plugins };
      const seq = order.split("-").map((x) => byName[x]).filter(Boolean);
      const out = seq.length === 3 ? seq : [chats, workspace, plugins];
      const settings = BUILT_IN.filter((b) => b.home === "root").map((b) => this.coreItem(b));
      return [...out, ...(this.consolePanels ? this.consoleAreas() : []), ...settings];
    }
    if (typeof el.consoleArea === "string" && this.consolePanels) return this.consoleItems(el.consoleArea);
    if (el.id === "group:chats") {
      const add = new vscode.TreeItem("New chat window", vscode.TreeItemCollapsibleState.None);
      add.id = "chats:new";
      add.description = "a new chat, beside the others";
      add.iconPath = new vscode.ThemeIcon("add");
      add.command = { command: "corvinos.openChatWindow", title: "New chat window" };
      const items = (this.chats ? this.chats.list : []).slice().sort((a, b) => a.ctl.title().localeCompare(b.ctl.title())).map((c) => {
        const t = new vscode.TreeItem(c.ctl.title(), vscode.TreeItemCollapsibleState.None);
        t.id = `chatwin:${c.id}`;
        t.description = c.ctl.connState !== "connected" ? c.ctl.connState : placeOfPanel(c.panel) === "window" ? "own window" : "tab";
        t.iconPath = new vscode.ThemeIcon("comment-discussion");
        t.command = { command: "corvinos.windows.open", title: "Show", arguments: [`chatwin:${c.id}`] };
        t.contextValue = "chatwin";
        t.chatWindowId = c.id;
        return t;
      });
      return [...BUILT_IN.filter((b) => b.home === "chats").map((b) => this.coreItem(b)), ...items, add];
    }
    if (el.id === "group:core") return [...BUILT_IN.filter((b) => b.home === "workspace").map((b) => this.rowFor(b)), ...this.workspacePages()];
    if (el.id === "group:plugins") return this.pluginRows();
    return [];
  }

  /** Plugins: each plugin once - its IDE window if it has one, else its console page - by name, then the Marketplace. */
  pluginRows() {
    const surfaces = [...this.host.windows.values()].map((w) => {
      const t = new vscode.TreeItem(w.title || w.plugin_id, vscode.TreeItemCollapsibleState.None);
      const at = this.host.placeOf(w.plugin_id);
      t.id = `surface:${w.plugin_id}`;
      t.description = { slot: `side bar ${at.slot}`, tab: "editor tab", window: "own window", closed: "closed" }[at.place];
      t.tooltip = `${w.plugin_id} (${w.origin || "plugin"})`;
      t.iconPath = new vscode.ThemeIcon(at.place === "closed" ? "window" : "pass-filled");
      t.command = { command: "corvinos.windows.open", title: "Open", arguments: [w.plugin_id] };
      t.contextValue = at.place === "closed" ? "surface-closed" : "surface-open";
      t.pluginId = w.plugin_id;
      return t;
    });
    const pages = this.offered().panels.filter((p) => pluginSide(p));
    const plugin = pages.filter((p) => p.id !== "marketplace").map((p) => this.consoleItem(p));
    // a CorvinOS plugin view whose console page is not offered (CorvinTV without a connected console): its IDE view stands in
    for (const b of BUILT_IN.filter((x) => x.home === "plugins")) if (!this.pageFor(b.id)) plugin.push(this.coreItem(b));
    const market = pages.filter((p) => p.id === "marketplace").map((p) => this.consoleItem(p));
    const byName = (a, b) => String(a.label).localeCompare(String(b.label));
    // no console page at all (not connected): the Marketplace and every plugin's own console page are both unreachable - say so and
    // offer the same retry the Console group does, instead of a Plugins group that only ever shows the few IDE-built stand-ins.
    const retry = !pages.length && !surfaces.length ? this.retryItem() : null;
    if (retry) retry.id = "console:retry:plugins";       // the same row stands at the root: every id once
    return [...[...surfaces, ...plugin].sort(byName), ...market, ...(retry ? [retry] : [])];
  }
}

/** The plugin id a command was called for: a list item, an id string, or the tab in front. */
function targetOf(host, arg) {
  if (typeof arg === "string" && !arg.startsWith("core:")) return arg;
  if (arg && typeof arg.pluginId === "string") return arg.pluginId;
  return host.activeTabPlugin();
}
const coreOf = (arg) => (typeof arg === "string" && arg.startsWith("core:") ? arg.slice(5) : arg && typeof arg.coreId === "string" ? arg.coreId : null);

const chatOf = (chats, arg) => {
  const id = typeof arg === "string" && arg.startsWith("chatwin:") ? arg.slice(8) : arg && typeof arg.chatWindowId === "string" ? arg.chatWindowId : null;
  return id && chats ? chats.find(id) : null;
};

/**
 * `places`: { <core id>: { window(), docked() } } from extension.js - how each CorvinOS window goes into its own window or docks.
 * `chats`: the open chat windows (ChatWindows) - each one floats, docks (its tab in the main window) or closes on its own.
 */
function register(context, host, places = {}, chats = null, consolePanels = null) {
  const tree = new WindowsTree(host, chats, consolePanels, context.globalState);
  if (context.globalStorageUri && context.globalStorageUri.fsPath) tree.stateFile = path.join(context.globalStorageUri.fsPath, "windows-groups.json");
  const chatWindow = async (arg, how) => {
    const c = chatOf(chats, arg);
    if (!c) return undefined;
    if (how === "window") return intoOwnWindow(c.panel);
    if (how === "dock") {
      return chats.dock(c);
    }
    if (how === "close") { c.panel.dispose(); return true; }
    c.panel.reveal(undefined, false);
    return true;
  };
  const pick = async (arg, verb) => {
    const pid = targetOf(host, arg);
    if (pid) return pid;
    const used = host.slots.filter(Boolean);
    if (used.length === 1) return used[0];
    const all = [...host.windows.values()];
    const p = await vscode.window.showQuickPick(all.map((w) => ({ label: w.title, description: host.placeOf(w.plugin_id).place, pid: w.plugin_id })), { placeHolder: `${verb} which window?` });
    return p ? p.pid : null;
  };
  /** The window a list argument names: a string id, or a row's pluginId / coreId / chatWindowId. */
  const keyOf = (arg) => (typeof arg === "string" ? arg : arg && (arg.pluginId || (arg.coreId && `core:${arg.coreId}`) || (arg.chatWindowId && `chatwin:${arg.chatWindowId}`))) || "?";
  const opening = new Map();
  /** One open per window at a time: a call while the same window is still opening gets that open's promise (plugin ADR-0035). */
  const joined = (arg, run) => {
    const k = keyOf(arg);
    if (opening.has(k)) return opening.get(k);
    const p = Promise.resolve().then(run).finally(() => { if (opening.get(k) === p) opening.delete(k); });
    opening.set(k, p);
    return p;
  };
  // a click in the list: where the person wants windows to open (corvinos.windows.openIn); an open window is brought to the front
  const openRow = async (arg) => {
    if (chatOf(chats, arg)) return chatWindow(arg, "show");
    const core = coreOf(arg);
    // already open somewhere (also in a window of its own, if chosen): brought to the front where it is
    if (core && places[core] && places[core].panel && places[core].panel()) { places[core].panel().reveal(undefined, false); return places[core].panel(); }
    // embedded (the default): a view of its own as a tab in the CorvinOS block of THIS window; the chat goes to its side-bar place
    if (core && places[core]) return openIn() === "window" ? places[core].window() : core !== "chat" && places[core].tab ? places[core].tab() : places[core].docked();
    const pid = targetOf(host, arg);
    if (!pid) return null;
    if (host.placeOf(pid).place !== "closed") return host.focus(pid);
    return openIn() === "window" ? host.toWindow(pid) : host.toSideBar(pid);
  };
  context.subscriptions.push(
    // a tree VIEW (not only a data provider): it tells which group the person opened or closed - remembered across restarts (ADR-0029)
    ...(vscode.window.createTreeView ? (() => { const view = vscode.window.createTreeView("corvinos.windows", { treeDataProvider: tree, showCollapseAll: true }); tree.view = view;
      return [view, view.onDidExpandElement((e) => tree.remember(e.element.id, true)), view.onDidCollapseElement((e) => tree.remember(e.element.id, false))]; })()
      : [vscode.window.registerTreeDataProvider("corvinos.windows", tree)]),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("corvinos.windows.openIn") || e.affectsConfiguration("corvinos.windows.listOrder")) tree.refresh(); }),
    vscode.commands.registerCommand("corvinos.windows.refresh", () => host.refresh()),
    // a click in the list: where the person wants windows to open (corvinos.windows.openIn, default: embedded in this window)
    // a click on a row whose window is still opening (a double click) joins that open - never a second window (plugin ADR-0035)
    vscode.commands.registerCommand("corvinos.windows.open", (arg) => joined(arg, () => openRow(arg))),
    vscode.commands.registerCommand("corvinos.windows.toWindow", async (arg) => {
      if (chatOf(chats, arg)) return chatWindow(arg, "window");
      const core = coreOf(arg);
      if (core && places[core]) return places[core].window();
      const pid = await pick(arg, "Open in its own window");
      return pid ? host.toWindow(pid) : null;
    }),
    vscode.commands.registerCommand("corvinos.windows.dock", async (arg) => {
      if (chatOf(chats, arg)) return chatWindow(arg, "dock");
      const core = coreOf(arg);
      if (core && places[core]) return places[core].docked();
      const pid = await pick(arg, "Dock");
      return pid ? host.toSideBar(pid) : null;
    }),
    vscode.commands.registerCommand("corvinos.surface.toSideBar", async (arg) => { const pid = await pick(arg, "Move"); return pid ? host.toSideBar(pid) : null; }),
    vscode.commands.registerCommand("corvinos.surface.toTab", async (arg) => { const pid = await pick(arg, "Open as tab"); return pid ? host.toTab(pid) : null; }),
    vscode.commands.registerCommand("corvinos.windows.closeChat", (arg) => chatWindow(arg, "close")),
    vscode.commands.registerCommand("corvinos.surface.close", async (arg) => { const pid = await pick(arg, "Close"); return pid ? host.close(pid) : null; }),
  );
  return tree;
}

module.exports = { register, WindowsTree, BUILT_IN, GROUP_STATE_KEY };
