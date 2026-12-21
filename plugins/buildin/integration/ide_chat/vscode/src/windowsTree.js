// "Windows" - the list under the CorvinOS icon in the activity bar (plugin ADR-0022, ADR-0023). Every CorvinOS window is reachable from that
// one icon: the chat, the Task Manager, the side chat, the Decision panel, the voice summary, the settings and every Corvin plugin window
// (CONCEPT-0152) with the place it is in now. A click opens a window where `corvinos.windows.openIn` says - in a window of its own (the
// default) or docked (side bar / tab); every entry also has "Open in own window" and a docked counterpart as inline actions.
//
// The list is always shown, so the icon is always in the activity bar - whatever `corvinos.chat.location` says. One icon for all windows:
// VS Code gives an extension no way to add activity-bar icons at runtime, and one container keeps every window in one place.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const { openIn, intoOwnWindow, intoMainWindow, placeOfPanel } = require("./ownWindow");

const BUILT_IN = [
  { id: "chat", label: "Chat", description: "the conversation with the agent", icon: "comment-discussion" },
  { id: "tasks", label: "Task Manager", description: "tasks, projects, knowledge", icon: "checklist" },
  { id: "projects", label: "Projects", description: "switch, open, create", icon: "folder-library" },
  { id: "kb", label: "Knowledge", description: "decisions, concepts, plans, graph", icon: "type-hierarchy" },
  { id: "video", label: "CorvinTV", description: "short narrated videos", icon: "device-camera-video" },
  { id: "side", label: "Side chat", description: "ask on the side, idea board", icon: "comment" },
  { id: "decision", label: "Decision", description: "decisions next to the code", icon: "law" },
  { id: "voice", label: "Voice Summary", description: "spoken summaries", icon: "unmute" },
  { id: "settings", label: "Settings", description: "every CorvinOS setting", icon: "gear" },
];

/** The memento key of which groups the person opened or closed (kept across restarts, like the window layout of ADR-0025). */
const GROUP_STATE_KEY = "corvinos.windows.groupState";
/** A console panel's area in the list: its sidebar group in the console, "General" for the unnamed first one, "Plugins" for plugin panels. */
const areaOf = (p) => (p.source === "plugin" ? "Plugins" : !p.group || p.group === "primary" ? "General" : String(p.group));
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

  /**
   * Two equal root groups with the same panels in the same areas (operator 2026-12-21: "the new ones too, arranged the same, under another tab
   * at the root"): "Console panels (VS Code look)" opens every panel restyled to VS Code, "Console panels (classic)" as the console always looked
   * (plugin ADR-0030/0031). The VS Code look group starts OPEN so it is seen at the first glance; the classic one keeps its stored state.
   */
  consoleGroup(look) {
    const vs = look === "vscode";
    const g = this.group(vs ? "group:console-vscode" : "group:console", vs ? "Console panels (VS Code look)" : "Console panels (classic)",
      { active: this.windowsIn(null, look) > 0, defaultOpen: vs });
    const v = this.consolePanels.visible();
    g.description = v.panels.length ? `${v.panels.length} from the console${vs ? " - restyled to VS Code" : " - as in the browser"}${v.held.length ? `, ${v.held.length} sensitive held back` : ""}`
      : this.consolePanels.reason || "connect the chat to list them";
    g.iconPath = new vscode.ThemeIcon(vs ? "sparkle" : "history");
    g.consoleLook = look;
    return g;
  }

  /** How many windows of this look are open (of one panel, or of all with id null). */
  windowsIn(id, look) {
    return [...this.consolePanels.open.entries()].filter(([k, o]) => (id === null || (o.id || k) === id) && (o.look || "vscode") === look).length;
  }

  /** The console panels by their area in the console (General, Agents, Data, System, Plugins, ...) - each area its own group, per look. */
  consoleAreas(look) {
    const v = this.consolePanels.visible();
    const areas = new Map();
    for (const p of v.panels) { const a = areaOf(p); if (!areas.has(a)) areas.set(a, []); areas.get(a).push(p); }
    const prefix = look === "vscode" ? "group:console-vscode" : "group:console";
    const out = [...areas.entries()].map(([a, list]) => {
      const g = this.group(`${prefix}:${slug(a)}`, a, { active: list.some((p) => this.windowsIn(p.id, look) > 0) });
      g.description = `${list.length}`;
      g.consoleArea = a;
      g.consoleLook = look;
      return g;
    });
    return [...out, ...this.consoleItems(null, look).filter((t) => t.contextValue === "consoleheld")];
  }

  consoleItems(area, look = "vscode") {
    const v = this.consolePanels.visible();
    const vs = look === "vscode";
    const items = v.panels.filter((p) => area === null || areaOf(p) === area).map((p) => {
      const t = new vscode.TreeItem(p.title, vscode.TreeItemCollapsibleState.None);
      const open = this.windowsIn(p.id, look) > 0;
      t.id = `${vs ? "consolevs" : "console"}:${p.id}`;
      t.description = open ? "open" : p.source === "plugin" ? "plugin panel" : "";
      t.tooltip = `${p.route} - ${vs ? "VS Code look" : "classic look"}${p.sensitive ? " (sensitive - allowed by you)" : ""}`;
      t.iconPath = new vscode.ThemeIcon(open ? "pass-filled" : p.sensitive ? "lock" : vs ? "sparkle" : "browser");
      t.command = { command: vs ? "corvinos.consolePanel.openVsLook" : "corvinos.consolePanel.openClassic", title: "Open", arguments: [p.id] };
      t.contextValue = open ? "consolepanel-open" : "consolepanel";
      t.consolePanelId = p.id;
      t.consoleLook = look;
      return t;
    });
    if (v.held.length && area === null) {
      const h = new vscode.TreeItem(`${v.held.length} sensitive panel${v.held.length === 1 ? "" : "s"} - allow...`, vscode.TreeItemCollapsibleState.None);
      h.id = `${vs ? "consolevs" : "console"}:held`;
      h.contextValue = "consoleheld";
      h.description = v.held.map((p) => p.title).join(", ");
      h.tooltip = "Backup, secrets, audit exports and the like are not shown in VS Code until you allow each one.";
      h.iconPath = new vscode.ThemeIcon("lock");
      h.command = { command: "corvinos.consolePanel.allow", title: "Allow a sensitive panel" };
      items.push(h);
    }
    return items;
  }

  refresh() { this._emitter.fire(); }

  getTreeItem(el) { return el; }

  getChildren(el) {
    if (!el) {
      // every group closes and opens on its own (ADR-0029); the CorvinOS windows start open, the rest only when they hold an open window
      const core = this.group("group:core", "CorvinOS", { defaultOpen: true });
      core.description = openIn() === "window" ? "open in their own window" : "open docked";
      const n = this.host.windows.size;
      const plugins = this.group("group:plugins", "Plugin windows", { active: [...this.host.windows.keys()].some((pid) => this.host.placeOf(pid).place !== "closed") });
      plugins.description = n ? `${n} installed` : "none installed - CorvinOS: Import surface...";
      const k = this.chats ? this.chats.list.length : 0;
      const chats = this.group("group:chats", "Chats", { active: k > 0 });
      chats.description = k ? `${k} chat window${k === 1 ? "" : "s"} open` : "several chats at once";
      // the order of the three groups is the person's (setting corvinos.windows.listOrder, ADR-0025)
      const order = vscode.workspace.getConfiguration("corvinos").get("windows.listOrder") || "corvinos-chats-plugins";
      const byName = { corvinos: core, chats, plugins };
      const seq = order.split("-").map((k) => byName[k]).filter(Boolean);
      const out = seq.length === 3 ? seq : [core, chats, plugins];
      return this.consolePanels ? [...out, this.consoleGroup("vscode"), this.consoleGroup("classic")] : out;
    }
    if ((el.id === "group:console" || el.id === "group:console-vscode") && this.consolePanels) return this.consoleAreas(el.consoleLook);
    if (typeof el.consoleArea === "string" && this.consolePanels) return this.consoleItems(el.consoleArea, el.consoleLook);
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
      return [add, ...items];
    }
    if (el.id === "group:core") {
      return BUILT_IN.map((b) => {
        const t = new vscode.TreeItem(b.label, vscode.TreeItemCollapsibleState.None);
        t.id = `core:${b.id}`;
        t.description = b.description;
        t.iconPath = new vscode.ThemeIcon(b.icon);
        t.command = { command: "corvinos.windows.open", title: `Open ${b.label}`, arguments: [`core:${b.id}`] };
        t.contextValue = "core";
        t.coreId = b.id;
        return t;
      });
    }
    if (el.id === "group:plugins") {
      return [...this.host.windows.values()].sort((a, b) => String(a.title).localeCompare(String(b.title))).map((w) => {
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
    }
    return [];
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
  context.subscriptions.push(
    // a tree VIEW (not only a data provider): it tells which group the person opened or closed - remembered across restarts (ADR-0029)
    ...(vscode.window.createTreeView ? (() => { const view = vscode.window.createTreeView("corvinos.windows", { treeDataProvider: tree, showCollapseAll: true }); tree.view = view;
      return [view, view.onDidExpandElement((e) => tree.remember(e.element.id, true)), view.onDidCollapseElement((e) => tree.remember(e.element.id, false))]; })()
      : [vscode.window.registerTreeDataProvider("corvinos.windows", tree)]),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("corvinos.windows.openIn") || e.affectsConfiguration("corvinos.windows.listOrder")) tree.refresh(); }),
    vscode.commands.registerCommand("corvinos.windows.refresh", () => host.refresh()),
    // a click in the list: where the person wants windows to open (corvinos.windows.openIn, default: a window of its own)
    vscode.commands.registerCommand("corvinos.windows.open", async (arg) => {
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
    }),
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
