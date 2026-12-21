// "Windows" - the list under the CorvinOS icon in the activity bar (plugin ADR-0022, ADR-0023). Every CorvinOS window is reachable from that
// one icon: the chat, the Task Manager, the side chat, the Decision panel, the voice summary, the settings and every Corvin plugin window
// (CONCEPT-0152) with the place it is in now. A click opens a window where `corvinos.windows.openIn` says - in a window of its own (the
// default) or docked (side bar / tab); every entry also has "Open in own window" and a docked counterpart as inline actions.
//
// The list is always shown, so the icon is always in the activity bar - whatever `corvinos.chat.location` says. One icon for all windows:
// VS Code gives an extension no way to add activity-bar icons at runtime, and one container keeps every window in one place.
"use strict";
const vscode = require("vscode");
const { openIn } = require("./ownWindow");

const BUILT_IN = [
  { id: "chat", label: "Chat", description: "the conversation with the agent", icon: "comment-discussion" },
  { id: "tasks", label: "Task Manager", description: "tasks, projects, knowledge", icon: "checklist" },
  { id: "side", label: "Side chat", description: "ask on the side, idea board", icon: "comment" },
  { id: "decision", label: "Decision", description: "decisions next to the code", icon: "law" },
  { id: "voice", label: "Voice Summary", description: "spoken summaries", icon: "unmute" },
  { id: "settings", label: "Settings", description: "every CorvinOS setting", icon: "gear" },
];

class WindowsTree {
  constructor(host) {
    this.host = host;
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
    host.onChange(() => this._emitter.fire());
  }

  refresh() { this._emitter.fire(); }

  getTreeItem(el) { return el; }

  getChildren(el) {
    if (!el) {
      const core = new vscode.TreeItem("CorvinOS", vscode.TreeItemCollapsibleState.Expanded);
      core.id = "group:core";
      core.description = openIn() === "window" ? "open in their own window" : "open docked";
      const plugins = new vscode.TreeItem("Plugin windows", vscode.TreeItemCollapsibleState.Expanded);
      plugins.id = "group:plugins";
      const n = this.host.windows.size;
      plugins.description = n ? `${n} installed` : "none installed - CorvinOS: Import surface...";
      return [core, plugins];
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

/** `places`: { <core id>: { window(), docked() } } from extension.js - how each CorvinOS window goes into its own window or docks. */
function register(context, host, places = {}) {
  const tree = new WindowsTree(host);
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
    vscode.window.registerTreeDataProvider("corvinos.windows", tree),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("corvinos.windows.openIn")) tree.refresh(); }),
    vscode.commands.registerCommand("corvinos.windows.refresh", () => host.refresh()),
    // a click in the list: where the person wants windows to open (corvinos.windows.openIn, default: a window of its own)
    vscode.commands.registerCommand("corvinos.windows.open", async (arg) => {
      const core = coreOf(arg);
      if (core && places[core]) return openIn() === "window" ? places[core].window() : places[core].docked();
      const pid = targetOf(host, arg);
      if (!pid) return null;
      if (host.placeOf(pid).place !== "closed") return host.focus(pid);
      return openIn() === "window" ? host.toWindow(pid) : host.toSideBar(pid);
    }),
    vscode.commands.registerCommand("corvinos.windows.toWindow", async (arg) => {
      const core = coreOf(arg);
      if (core && places[core]) return places[core].window();
      const pid = await pick(arg, "Open in its own window");
      return pid ? host.toWindow(pid) : null;
    }),
    vscode.commands.registerCommand("corvinos.windows.dock", async (arg) => {
      const core = coreOf(arg);
      if (core && places[core]) return places[core].docked();
      const pid = await pick(arg, "Dock");
      return pid ? host.toSideBar(pid) : null;
    }),
    vscode.commands.registerCommand("corvinos.surface.toSideBar", async (arg) => { const pid = await pick(arg, "Move"); return pid ? host.toSideBar(pid) : null; }),
    vscode.commands.registerCommand("corvinos.surface.toTab", async (arg) => { const pid = await pick(arg, "Open as tab"); return pid ? host.toTab(pid) : null; }),
    vscode.commands.registerCommand("corvinos.surface.close", async (arg) => { const pid = await pick(arg, "Close"); return pid ? host.close(pid) : null; }),
  );
  return tree;
}

module.exports = { register, WindowsTree, BUILT_IN };
