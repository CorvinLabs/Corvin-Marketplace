// The chat page's workbench views in panels of their own (plugin ADR-0023, ADR-0024): the Task Manager (Tasks, with Projects / Knowledge /
// CorvinTV as tabs beside it) and, each on its own, Projects, Knowledge and CorvinTV. Every one is an editor panel that can float in a VS Code
// window of its own. Before 0.6.38 these views existed only as tabs INSIDE the chat view, so they could not leave the chat.
//
// It is the same page (media/chat.html) in "panel mode": the chat tab and the chat's header are hidden; a single-view panel hides the tab
// row as well. It is NOT a second chat - the ChatController keeps exactly one live chat surface. The panel's own requests (a whitelist:
// console reads through the host's API relay, opening files, knowledge references, task evidence, CorvinTV's media and saves) run
// through the controller's handlers with their replies routed back to THIS panel (ChatController.relayFrom); `ready`, sending, recording
// and everything that opens a connection are never relayed.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { intoOwnWindow, track, dockColumn, focusMain, once } = require("./ownWindow");

const PANEL_TYPE = "corvinos.tasksPanel";
const VIEWS = {
  tasks: { type: PANEL_TYPE, title: "CorvinOS Tasks", single: false },
  projects: { type: "corvinos.projectsPanel", title: "CorvinOS Projects", single: true },
  kb: { type: "corvinos.knowledgePanel", title: "CorvinOS Knowledge", single: true },
  video: { type: "corvinos.corvintvPanel", title: "CorvinTV", single: true },
};
const RELAYED = new Set(["api", "wbContext", "openKbFile", "attachProjectId", "openAt", "resolveRef", "navEvidenceGet", "openEvidence",
  "gotoSymbol", "openLink", "openDiff", "revealPath", "pickParentFolder", "openFolder",
  // CorvinTV (its media, saving, deleting after the host's own question, attaching a video to the chat, the console page)
  "videoMedia", "videoAttachPick", "videoAttachData", "videoSave", "videoDelete", "openConsole"]);

class WorkbenchPanel {
  /** `view`: tasks (the Task Manager), projects, kb or video. */
  constructor(context, ctl, view = "tasks") {
    this.context = context;
    this.ctl = ctl;
    this.panel = null;
    this.kind = VIEWS[view] ? view : "tasks";
    this.view = this.kind;
    this.spec = VIEWS[this.kind];
  }

  html() {
    const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
    const tpl = fs.readFileSync(path.join(this.context.extensionPath, "media", "chat.html"), "utf8");
    return tpl.split("{{NONCE}}").join(nonce).split("{{THEME_CSS}}").join("");
  }

  adopt(panel) {
    if (this.panel && this.panel !== panel) { try { this.panel.dispose(); } catch { /* gone */ } }
    this.panel = panel;
    track(panel);
    panel.webview.options = { enableScripts: true, localResourceRoots: [] };
    panel.webview.html = this.html();
    panel.iconPath = vscode.Uri.file(path.join(this.context.extensionPath, "media", "icon.png"));
    panel.webview.onDidReceiveMessage((m) => { this.onMessage(m).catch(() => {}); });
    panel.onDidDispose(() => { if (this.panel === panel) this.panel = null; this.ctl.extraSurfaces.delete(panel.webview); this.onChange?.(); });
    this.ctl.extraSurfaces.add(panel.webview);
    this.onChange?.();
  }

  mode() { return { type: "panelMode", view: this.view, single: this.spec.single }; }

  /** Opens (or shows) the panel; `float` moves it into a window of its own. The Task Manager may be opened on another of its tabs (`view`). */
  async open({ float = false, view } = {}) {
    if (view && !this.spec.single) this.view = view;
    if (!this.panel) {
      // one panel, also for a double click (plugin ADR-0035): a second call while this one awaits focusMain joins it
      await once(this, "_creating", async () => {
        await focusMain();                              // a docked panel opens in the main window, not a floating one
        if (this.panel) return;
        const panel = vscode.window.createWebviewPanel(this.spec.type, this.spec.title, { viewColumn: dockColumn(), preserveFocus: false },
          { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
        this.adopt(panel);
      });
      if (!this.panel) return null;
    } else {
      this.panel.webview.postMessage(this.mode());
    }
    if (float) await intoOwnWindow(this.panel);
    else this.panel.reveal(undefined, false);
    return this.panel;
  }

  close() { if (this.panel) this.panel.dispose(); }

  async onMessage(m) {
    if (!m || typeof m !== "object" || typeof m.type !== "string" || !this.panel) return;
    const webview = this.panel.webview;
    if (m.type === "ready") {
      webview.postMessage({ type: "caps", caps: { fullscreen: false, video: this.kind === "video" || this.kind === "tasks", openKbFile: true, pickFolder: true,
        resolveRef: !!this.ctl.nav, navChips: !!this.ctl.nav } });
      webview.postMessage(this.ctl.statePayload());
      webview.postMessage(this.mode());
      return;
    }
    if (RELAYED.has(m.type)) await this.ctl.relayFrom(webview, m);
  }
}

module.exports = { WorkbenchPanel, PANEL_TYPE, VIEWS, RELAYED };
