// "Own window" for every CorvinOS window (plugin ADR-0023) and one place for the docked ones (ADR-0025).
//
// VS Code floats only editors, never side-bar views: a window that should run in its own OS window is first an editor panel (webview
// panel) and is then moved out with VS Code's own "Move Editor into New Window" (workbench.action.moveEditorToNewWindow) - the same
// mechanism the Decision panel's "float" always used (decisionView.js).
//
// Docked CorvinOS tabs open together: every CorvinOS panel is registered here, and a new docked one opens in the editor group of the
// CorvinOS panels already open (`dockColumn`), so they form one block beside the code instead of a new split each time. Whether a panel
// floats is known for the ones CorvinOS moved (`floating`); the saved layout (layout.js) reads it.
"use strict";
const vscode = require("vscode");

const panels = new Set();
const listeners = new Set();

/**
 * Where a window opens when it is opened without a place: "docked" (embedded in this VS Code window - a tab in the CorvinOS block or its
 * side-bar place; the default since 0.6.41, operator correction) or "window" (a VS Code window of its own, only when chosen).
 */
function openIn() {
  const v = vscode.workspace.getConfiguration("corvinos").get("windows.openIn");
  return v === "window" ? "window" : "docked";
}

function changed() { for (const fn of listeners) { try { fn(); } catch { /* a listener's own problem */ } } }
function onPlacesChange(fn) { listeners.add(fn); return { dispose: () => listeners.delete(fn) }; }

/** Every CorvinOS editor panel is registered: its place is tracked and it is told apart from the person's own editors. */
function track(panel) {
  if (!panel || panels.has(panel)) return panel;
  panels.add(panel);
  try { panel.onDidDispose(() => { panels.delete(panel); changed(); }); } catch { /* a stub without events */ }
  changed();
  return panel;
}

/** "window" for a panel CorvinOS moved into a window of its own, "tab" for one in the main window, "closed" without one. */
function placeOfPanel(panel) {
  if (!panel) return "closed";
  return panel.__corvinFloating ? "window" : "tab";
}

/**
 * The editor group of the docked CorvinOS panels (one block beside the code). With none open yet: the second column - beside the code in
 * the MAIN window - or the first when the main window shows no editor. A fixed column, never "Beside"/"Active": those follow the active
 * window, which may be a floating one (and switching windows by command depends on the window manager's focus).
 */
function dockColumn() {
  for (const p of panels) {
    if (!p.__corvinFloating && typeof p.viewColumn === "number") return p.viewColumn;
  }
  const first = vscode.window.tabGroups && vscode.window.tabGroups.all.find((g) => g.viewColumn === vscode.ViewColumn.One);
  return first && first.tabs.length ? vscode.ViewColumn.Two : vscode.ViewColumn.One;
}

/** Moves `panel` into a new VS Code window of its own. Returns false where VS Code has no floating windows (the tab stays). */
async function intoOwnWindow(panel) {
  try { panel.reveal(undefined, false); } catch { return false; }
  await new Promise((r) => setTimeout(r, 200));       // the panel must be the active editor when the move runs
  try {
    await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow");
    panel.__corvinFloating = true;
    track(panel);
    changed();
    return true;
  } catch {
    return false;
  }
}

/**
 * Makes the main VS Code window the active one, so a docked CorvinOS tab opens THERE and not in a window that floats ("Beside" and
 * "Active" are relative to the active window). VS Code's own "Switch to Main Window".
 */
async function focusMain() {
  try { await vscode.commands.executeCommand("workbench.action.switchToMainWindow"); } catch { return; /* a VS Code without floating windows */ }
  await new Promise((r) => setTimeout(r, 250));     // the switch is a focus change: "Active" follows it a moment later
}

/**
 * Back into the main VS Code window: VS Code's own "Restore Editors into Main Window" for the floating window the panel is in (a window
 * CorvinOS floated holds just that one panel). There is no command that moves ONE editor back (verified against VS Code's command list:
 * moveEditorToMainWindow does not exist).
 */
async function intoMainWindow(panel) {
  if (!panel) return false;
  try { panel.reveal(undefined, false); } catch { return false; }
  changed();
  return true;
}

/**
 * Docks a floating panel for good: its owner opens it anew in the main window's CorvinOS block (`reopen`, which must not depend on the old
 * panel) and the floating copy closes. VS Code's own "Restore Editors into Main Window" acts on the window that has the focus, which a
 * command cannot rely on; reopening does not depend on focus at all.
 */
async function redock(panel, reopen) {
  if (panel && !panel.__corvinFloating) { panel.reveal(dockColumn(), false); return panel; }
  if (panel) { try { panel.dispose(); } catch { /* gone */ } }
  const next = await reopen();
  changed();
  return next;
}

/**
 * Runs `make` at most once at a time per `owner[slot]`: a call while one is still running gets that same promise (plugin ADR-0035). An
 * open that awaits anything before it creates its panel (switching to the main window, starting the console pass-through) would
 * otherwise create TWO when the person double-clicks a list row - VS Code runs a row's command on every click.
 */
function once(owner, slot, make) {
  if (owner[slot]) return owner[slot];
  const p = Promise.resolve().then(make).finally(() => { if (owner[slot] === p) owner[slot] = null; });
  owner[slot] = p;
  return p;
}

/**
 * Gives a webview-view provider a detached panel of the same page (`html()` + `onMessage(m)` of the provider): `post()` reaches the view
 * and the panel alike, so both show the same state. Used by the side chat and the voice summary.
 */
function detachable(provider, { type, title, iconPath }) {
  provider.panel = null;
  provider.detach = async ({ float = false } = {}) => {
    // one panel, also for a double click: a second call while the first is still creating it joins that creation (plugin ADR-0035)
    if (!provider.panel) await once(provider, "_creating", async () => {
      await focusMain();
      if (provider.panel) return;
      const panel = vscode.window.createWebviewPanel(type, title, { viewColumn: dockColumn(), preserveFocus: false },
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
      if (iconPath) panel.iconPath = iconPath;
      panel.webview.options = { enableScripts: true, localResourceRoots: [] };
      panel.webview.html = provider.html(panel.webview);
      panel.webview.onDidReceiveMessage((m) => { Promise.resolve(provider.onMessage(m)).catch(() => {}); });
      panel.onDidDispose(() => { if (provider.panel === panel) provider.panel = null; });
      provider.panel = track(panel);
    });
    if (!provider.panel) return null;
    if (float) await intoOwnWindow(provider.panel);
    else provider.panel.reveal(undefined, false);
    return provider.panel;
  };
  return provider;
}

module.exports = { openIn, intoOwnWindow, intoMainWindow, redock, focusMain, detachable, track, placeOfPanel, dockColumn, onPlacesChange, once };
