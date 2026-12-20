// "Windows" - the list under the CorvinOS icon in the activity bar (plugin ADR-0022). Every CorvinOS window is reachable from that one icon:
// the chat, the side chat, the Decision panel, the voice summary, the settings and every Corvin plugin window (CONCEPT-0152) with the
// place it is in now (side-bar slot, editor tab, closed). A click opens it; a plugin window has inline actions to move it into the side
// bar under the icon, out into an editor tab, or to close it.
//
// The list is always shown, so the icon is always in the activity bar - whatever `corvinos.chat.location` says (before, the icon's
// container held only the left-hand chat and was hidden with every other choice). One icon for all windows: VS Code gives an extension
// no way to add activity-bar icons at runtime, and one container keeps every window in one place (CONCEPT-0152 open question, decided).
"use strict";
const vscode = require("vscode");

const BUILT_IN = [
  { id: "chat", label: "Chat", description: "the conversation with the agent", command: "corvinos.openChat", icon: "comment-discussion" },
  { id: "side", label: "Side chat", description: "ask on the side, idea board", command: "corvinos.sideChat.focus", icon: "comment" },
  { id: "decision", label: "Decision", description: "decisions next to the code", command: "corvinos.showDecisionPanel", icon: "law" },
  { id: "voice", label: "Voice Summary", description: "spoken summaries", command: "corvinos.voiceSummary.focus", icon: "unmute" },
  { id: "settings", label: "Settings", description: "every CorvinOS setting", command: "corvinos.openSettings", icon: "gear" },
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
        t.command = { command: b.command, title: `Open ${b.label}` };
        t.contextValue = "core";
        return t;
      });
    }
    if (el.id === "group:plugins") {
      return [...this.host.windows.values()].sort((a, b) => String(a.title).localeCompare(String(b.title))).map((w) => {
        const t = new vscode.TreeItem(w.title || w.plugin_id, vscode.TreeItemCollapsibleState.None);
        const at = this.host.placeOf(w.plugin_id);
        t.id = `surface:${w.plugin_id}`;
        t.description = at.place === "slot" ? `side bar ${at.slot}` : at.place === "tab" ? "editor tab" : "closed";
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

/** The plugin id a command was called for: a list item, an id string, the slot view whose title bar was used, or the tab in front. */
function targetOf(host, arg) {
  if (typeof arg === "string") return arg;
  if (arg && typeof arg.pluginId === "string") return arg.pluginId;
  return host.activeTabPlugin();
}

function register(context, host) {
  const tree = new WindowsTree(host);
  const slotOfView = () => {
    // a slot view's own title-bar button: the focused slot is not reported by VS Code, so the action asks when more than one slot is used
    const used = host.slots.map((pid, i) => ({ pid, i })).filter((x) => x.pid);
    return used;
  };
  const pickOpen = async (arg, verb) => {
    let pid = targetOf(host, arg);
    if (pid) return pid;
    const used = slotOfView();
    if (used.length === 1) return used[0].pid;
    const all = [...host.windows.values()];
    const pick = await vscode.window.showQuickPick(all.map((w) => ({ label: w.title, description: host.placeOf(w.plugin_id).place, pid: w.plugin_id })), { placeHolder: `${verb} which window?` });
    return pick ? pick.pid : null;
  };
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider("corvinos.windows", tree),
    vscode.commands.registerCommand("corvinos.windows.refresh", () => host.refresh()),
    vscode.commands.registerCommand("corvinos.windows.open", async (pid) => {
      if (host.placeOf(pid).place !== "closed") return host.focus(pid);
      return host.toSideBar(pid);                      // from the list under the icon, a window opens under the icon
    }),
    vscode.commands.registerCommand("corvinos.surface.toSideBar", async (arg) => { const pid = await pickOpen(arg, "Move"); return pid ? host.toSideBar(pid) : null; }),
    vscode.commands.registerCommand("corvinos.surface.toTab", async (arg) => { const pid = await pickOpen(arg, "Open as tab"); return pid ? host.toTab(pid) : null; }),
    vscode.commands.registerCommand("corvinos.surface.close", async (arg) => { const pid = await pickOpen(arg, "Close"); return pid ? host.close(pid) : null; }),
  );
  return tree;
}

module.exports = { register, WindowsTree, BUILT_IN };
