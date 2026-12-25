// The "Running" side bar section under "Side chat": every active task and agent run, grouped by kind. Read-only, same
// read as "Active tasks" (activeTasks.js); it polls only while the section is visible.
"use strict";
const vscode = require("vscode");
const { groups, PATH } = require("./activeTasksFormat");

const VIEW_ID = "corvinos.running";
const POLL_MS = 5000;

/** @param {{client: any, connState: string}} ctl ChatController - only `.client` and `.connState` are read */
function register(context, ctl) {
  let rows = [];
  let timer = null;
  let busy = false;
  const changed = new vscode.EventEmitter();
  const view = vscode.window.createTreeView(VIEW_ID, {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getChildren: (el) => (el ? el.runs || el.children || [] : rows),
      getTreeItem: (el) => {
        const kids = el.runs || el.children;
        const state = !kids || !kids.length ? vscode.TreeItemCollapsibleState.None
          : !el.collapsed && (el.runs || el.open) ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed;
        const item = new vscode.TreeItem(el.label, state);
        item.id = el.id;
        item.description = el.description;
        item.tooltip = el.tooltip;
        if (el.icon) item.iconPath = new vscode.ThemeIcon(el.icon);
        if (el.open) item.command = { command: "corvinos.activeTasks.open", title: "Open details" };
        return item;
      },
    },
  });

  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      if (!ctl.client || ctl.connState !== "connected") {
        rows = [];
        view.message = "Not connected to the console.";
      } else {
        rows = groups(await ctl.client.api("GET", PATH), Date.now());
        view.message = rows.length ? undefined : "Nothing is running.";
      }
    } catch (e) {
      rows = [];
      view.message = `Could not read the running tasks: ${e && e.message ? e.message : String(e)}`;
    } finally {
      busy = false;
      changed.fire();
    }
  }

  async function tick() {
    clearTimeout(timer);
    if (!view.visible) return;
    await refresh();
    clearTimeout(timer);
    if (view.visible) timer = setTimeout(tick, POLL_MS);
  }

  context.subscriptions.push(
    view,
    view.onDidChangeVisibility(() => tick()),
    vscode.commands.registerCommand("corvinos.running.refresh", () => refresh()),
    { dispose: () => clearTimeout(timer) },
  );
  tick();
}

module.exports = { register, VIEW_ID };
