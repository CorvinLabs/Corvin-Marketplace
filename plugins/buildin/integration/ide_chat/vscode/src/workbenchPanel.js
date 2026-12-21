// The Task Manager in a panel of its own (plugin ADR-0023): the chat page's workbench (Tasks, and from there Projects, Knowledge, CorvinTV)
// without the chat, in an editor panel that can float in its own window. Before, the task board existed only as a tab INSIDE the chat
// view, so it could not leave the chat.
//
// It is the same page (media/chat.html) in "panel mode" (the chat tab and the chat's header are hidden). It is NOT a second chat: the
// ChatController keeps exactly one live chat surface. The panel's own requests (a whitelist: console reads through the host's API relay,
// opening files, knowledge references, task evidence) run through the controller's handlers with their replies routed back to THIS panel
// (ChatController.relayFrom); `ready`, sending, recording and everything that opens a connection are never relayed.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { intoOwnWindow } = require("./ownWindow");

const PANEL_TYPE = "corvinos.tasksPanel";
const RELAYED = new Set(["api", "wbContext", "openKbFile", "attachProjectId", "openAt", "resolveRef", "navEvidenceGet", "openEvidence",
  "gotoSymbol", "openLink", "openDiff", "revealPath", "pickParentFolder", "openFolder"]);

class WorkbenchPanel {
  constructor(context, ctl) {
    this.context = context;
    this.ctl = ctl;
    this.panel = null;
    this.view = "tasks";
  }

  html() {
    const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
    const tpl = fs.readFileSync(path.join(this.context.extensionPath, "media", "chat.html"), "utf8");
    return tpl.split("{{NONCE}}").join(nonce).split("{{THEME_CSS}}").join("");
  }

  adopt(panel) {
    if (this.panel && this.panel !== panel) { try { this.panel.dispose(); } catch { /* gone */ } }
    this.panel = panel;
    panel.webview.options = { enableScripts: true, localResourceRoots: [] };
    panel.webview.html = this.html();
    panel.iconPath = vscode.Uri.file(path.join(this.context.extensionPath, "media", "icon.png"));
    panel.webview.onDidReceiveMessage((m) => { this.onMessage(m).catch(() => {}); });
    panel.onDidDispose(() => { if (this.panel === panel) this.panel = null; this.ctl.extraSurfaces.delete(panel.webview); });
    this.ctl.extraSurfaces.add(panel.webview);
  }

  /** Opens (or shows) the Task Manager; `float` moves it into a window of its own. `view`: tasks (default), kb, projects, video. */
  async open({ float = false, view } = {}) {
    if (view) this.view = view;
    if (!this.panel) {
      const panel = vscode.window.createWebviewPanel(PANEL_TYPE, "CorvinOS Tasks", { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
      this.adopt(panel);
    } else {
      this.panel.webview.postMessage({ type: "panelMode", view: this.view });
    }
    if (float) await intoOwnWindow(this.panel);
    else this.panel.reveal(undefined, false);
    return this.panel;
  }

  async onMessage(m) {
    if (!m || typeof m !== "object" || typeof m.type !== "string" || !this.panel) return;
    const webview = this.panel.webview;
    if (m.type === "ready") {
      webview.postMessage({ type: "caps", caps: { fullscreen: false, video: false, openKbFile: true, pickFolder: true, resolveRef: !!this.ctl.nav, navChips: !!this.ctl.nav } });
      webview.postMessage(this.ctl.statePayload());
      webview.postMessage({ type: "panelMode", view: this.view });
      return;
    }
    if (RELAYED.has(m.type)) await this.ctl.relayFrom(webview, m);
  }
}

module.exports = { WorkbenchPanel, PANEL_TYPE, RELAYED };
