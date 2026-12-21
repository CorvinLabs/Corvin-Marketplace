// "Own window" for every CorvinOS window (plugin ADR-0023). VS Code floats only editors, never side-bar views: a window that should run in
// its own OS window is first an editor panel (webview panel) and is then moved out with VS Code's own "Move Editor into New Window"
// (workbench.action.moveEditorToNewWindow) - the same mechanism the Decision panel's "float" always used (decisionView.js). Docking back
// is VS Code's own too ("Move Editor back into Main Window", or close it and open it in the side bar).
"use strict";
const vscode = require("vscode");

/** Where a window opens when it is opened without a place: "window" (its own window, the default) or "docked" (side bar or tab). */
function openIn() {
  const v = vscode.workspace.getConfiguration("corvinos").get("windows.openIn");
  return v === "docked" ? "docked" : "window";
}

/** Moves `panel` into a new VS Code window of its own. Returns false where VS Code has no floating windows (the tab stays). */
async function intoOwnWindow(panel) {
  try { panel.reveal(undefined, false); } catch { return false; }
  await new Promise((r) => setTimeout(r, 200));       // the panel must be the active editor when the move runs
  try {
    await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow");
    return true;
  } catch {
    return false;
  }
}

/**
 * Gives a webview-view provider a detached panel of the same page (`html()` + `onMessage(m)` of the provider): `post()` reaches the view
 * and the panel alike, so both show the same state. Used by the side chat and the voice summary.
 */
function detachable(provider, { type, title, iconPath }) {
  provider.panel = null;
  provider.detach = async ({ float = false } = {}) => {
    if (!provider.panel) {
      const panel = vscode.window.createWebviewPanel(type, title, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
      if (iconPath) panel.iconPath = iconPath;
      panel.webview.options = { enableScripts: true, localResourceRoots: [] };
      panel.webview.html = provider.html(panel.webview);
      panel.webview.onDidReceiveMessage((m) => { Promise.resolve(provider.onMessage(m)).catch(() => {}); });
      panel.onDidDispose(() => { if (provider.panel === panel) provider.panel = null; });
      provider.panel = panel;
    }
    if (float) await intoOwnWindow(provider.panel);
    else provider.panel.reveal(undefined, false);
    return provider.panel;
  };
  return provider;
}

module.exports = { openIn, intoOwnWindow, detachable };
