// The CorvinOS Decision panel (plugin ADR-0017): a dockable view (drag it to any side bar or the panel area, like any VS Code view)
// that shows one decision, concept or task rendered as Markdown, next to the code. It never fetches anything itself - the host
// pushes `{type: "show", entity, markdown, filePath}` through `show()`; a click inside the body posts back `openAt` / `openRef` /
// `revealPath`, handled the same way the chat's reader handles them (ChatController.openAt, KbNav.openRef).
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

class DecisionViewProvider {
  constructor(context) {
    this.context = context;
    this.view = null;
    this.ctl = null;      // set by activate() once the chat controller exists: owns openAt/resolveFolderOrFile
    this.nav = null;      // set by activate() once KbNav exists: owns openRef (Ctrl+click's own resolver)
    this.pending = null;  // the last `show` payload; replayed on the next (re)load so a reopened view is not blank
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
    const tpl = fs.readFileSync(path.join(this.context.extensionPath, "media", "decision.html"), "utf8");
    view.webview.html = tpl.split("{{NONCE}}").join(nonce);
    view.webview.onDidReceiveMessage((m) => { this.onMessage(m).catch(() => {}); });
    view.onDidDispose(() => { if (this.view === view) this.view = null; });
  }

  async onMessage(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "ready") {
      if (this.pending && this.view) this.view.webview.postMessage(this.pending);
      return;
    }
    if (m.type === "openAt" && this.ctl) {
      const kbp = typeof m.kbProject === "string" && /^[a-z0-9][a-z0-9-]{0,27}$/.test(m.kbProject) ? m.kbProject : undefined;
      await this.ctl.openAt(typeof m.path === "string" ? m.path.slice(0, 1000) : "", Number(m.line) || 1, Number(m.col) || 1, kbp);
      return;
    }
    if (m.type === "openRef" && this.nav && typeof m.ref === "string" && m.ref.length <= 200) {
      await this.nav.openRef({ ref: m.ref });
      return;
    }
    if (m.type === "revealPath" && this.ctl && typeof m.path === "string") {
      const uri = await this.ctl.resolveFolderOrFile(m.path.slice(0, 1000));
      if (uri) await vscode.commands.executeCommand("revealInExplorer", uri);
    }
  }

  /** Shows one entity, rendered: reveals the view and pushes the content; replayed on the next (re)load while still the newest. */
  async show({ entity, markdown, filePath }) {
    this.pending = { type: "show", entity: entity || {}, markdown: String(markdown || ""), filePath: filePath || null };
    try { await vscode.commands.executeCommand("corvinos.decision.focus"); } catch { /* the view container may be hidden; it still gets the content once shown */ }
    if (this.view) this.view.webview.postMessage(this.pending);
  }
}

module.exports = { DecisionViewProvider };
