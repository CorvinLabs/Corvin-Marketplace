// The CorvinOS Decision panel (plugin ADR-0017): shows one decision, concept or task rendered as Markdown, next to the code. Since 0.6.62
// (plugin ADR-0033) it is an editor panel only - a tab in the main window or a window of its own, opened from the Windows menu
// (Workspace > Decision) or by a click on a knowledge reference; it no longer has a view stacked beside the chat. The view code below
// (`resolveWebviewView`) stays for a host that still registers one (the unit tests). It never fetches anything itself - the host
// pushes `{type: "show", entity, markdown, filePath}` through `show()`; a click inside the body posts back `openAt` / `openRef` /
// `revealPath`, handled the same way the chat's reader handles them (ChatController.openAt, KbNav.openRef).
//
// Free to move: besides being a view, the panel can be DETACHED into an editor tab (`detach()`), which VS Code lets the person drag to
// any editor group or out into its own floating window (`detach({ float: true })` does that move itself), and DOCKED back into its view
// (`dock()`). There is one content: `show()` goes to the detached panel while there is one, otherwise to the view.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PANEL_TYPE = "corvinos.decisionPanel";
const CTX_DETACHED = "corvinos.decisionDetached";

class DecisionViewProvider {
  constructor(context) {
    this.context = context;
    this.view = null;
    this.panel = null;    // the detached editor tab / floating window, while there is one
    this.ctl = null;      // set by activate() once the chat controller exists: owns openAt/resolveFolderOrFile
    this.nav = null;      // set by activate() once KbNav exists: owns openRef (Ctrl+click's own resolver)
    this.changed = null;  // set by activate(): another document is in front, or none
    this.pending = null;  // the last `show` payload; replayed on the next (re)load so a reopened view is not blank
  }

  html() {
    const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
    const tpl = fs.readFileSync(path.join(this.context.extensionPath, "media", "decision.html"), "utf8");
    return tpl.split("{{NONCE}}").join(nonce);
  }

  /** The rendered document, for a reader that wants its text (the Voice Summary); null while there is none. */
  document() {
    const p = this.pending;
    if (!this.panel || !p || !p.markdown.trim()) return null;
    const name = String(p.entity.id || p.entity.title || "document").replace(/[\\/]/g, "-");
    return { active: this.panel.active, visible: this.panel.visible, content: p.markdown, filePath: p.file || (/\.(md|markdown|mdown)$/i.test(name) ? name : `${name}.md`) };
  }

  /** The webviews that exist now: the view and/or the detached panel. */
  surfaces() { return [this.view, this.panel].filter(Boolean); }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.html = this.html();
    view.webview.onDidReceiveMessage((m) => { this.onMessage(m, view).catch(() => {}); });
    view.onDidDispose(() => { if (this.view === view) this.view = null; });
  }

  /** Takes a panel (new, or restored by VS Code after a reload) as the detached Decision panel. */
  adopt(panel) {
    if (this.panel && this.panel !== panel) { try { this.panel.dispose(); } catch { /* already gone */ } }
    this.panel = panel;
    panel.webview.options = { enableScripts: true, localResourceRoots: [] };
    panel.webview.html = this.html();
    panel.webview.onDidReceiveMessage((m) => { this.onMessage(m, panel).catch(() => {}); });
    panel.onDidDispose(() => {
      if (this.panel === panel) { this.panel = null; this.setDetachedContext(false); this.changed?.(); }
    });
    if (panel.onDidChangeViewState) panel.onDidChangeViewState(() => this.changed?.());
    this.setDetachedContext(true);
  }

  setDetachedContext(on) {
    try {
      const r = vscode.commands.executeCommand("setContext", CTX_DETACHED, !!on);
      if (r && typeof r.catch === "function") r.catch(() => {});
    } catch { /* a host without setContext */ }
  }

  /**
   * Moves the Decision panel out of its view into an editor tab (drag it to any group yourself) - or, with `float`, straight into its own
   * window. The view stays registered and empty; `dock()` brings the panel back.
   */
  async detach({ float = false } = {}) {
    if (this.panel) {
      this.panel.reveal(undefined, false);
    } else {
      const panel = vscode.window.createWebviewPanel(PANEL_TYPE, "Decision", { viewColumn: this.dockColumn ? this.dockColumn() : vscode.ViewColumn.Beside, preserveFocus: false },
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
      const icon = path.join(this.context.extensionPath, "media", "icon.png");
      if (vscode.Uri && vscode.Uri.file) panel.iconPath = vscode.Uri.file(icon);
      this.adopt(panel);
    }
    if (float) {
      try { await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow"); }
      catch { /* a VS Code without floating windows: the tab stays where it is */ }
    }
  }

  /**
   * Back into the main window as a tab (0.6.62, plugin ADR-0033: the panel no longer has a view beside the chat). A tab already in the
   * main window is only shown; one floating in a window of its own closes and opens again as a tab, with the same content.
   */
  async dock() {
    const panel = this.panel;
    if (panel && !panel.__corvinFloating) { try { panel.reveal(undefined, false); return panel; } catch { /* disposed meanwhile */ } }
    if (panel) { this.panel = null; this.setDetachedContext(false); try { panel.dispose(); } catch { /* already gone */ } }
    await this.detach();
    return this.panel;
  }

  async onMessage(m, from) {
    if (!m || typeof m !== "object") return;
    if (m.type === "ready") {
      if (this.pending) from.webview.postMessage(this.pending);
      return;
    }
    if (m.type === "openAt" && this.ctl) {
      const kbp = typeof m.kbProject === "string" && /^[a-z0-9][a-z0-9-]{0,27}$/.test(m.kbProject) ? m.kbProject : undefined;
      const base = this.pending && this.pending.file ? path.dirname(this.pending.file) : undefined;
      await this.ctl.openAt(typeof m.path === "string" ? m.path.slice(0, 1000) : "", Number(m.line) || 1, Number(m.col) || 1, kbp,
        { base, source: m.source === true, endLine: Number(m.endLine), anchor: typeof m.anchor === "string" ? m.anchor.slice(0, 200) : "" });
      return;
    }
    if (m.type === "openRef" && this.nav && typeof m.ref === "string" && m.ref.length <= 200) {
      await this.nav.openRef({ ref: m.ref });
      return;
    }
    if (m.type === "readAloud") { await vscode.commands.executeCommand("corvinos.voiceSummary.readAloud"); return; }
    if (m.type === "revealPath" && this.ctl && typeof m.path === "string") {
      const uri = await this.ctl.resolveFolderOrFile(m.path.slice(0, 1000), this.pending && this.pending.file ? path.dirname(this.pending.file) : undefined);
      if (uri) await (this.ctl.opener ? this.ctl.opener.reveal(uri) : vscode.commands.executeCommand("revealInExplorer", uri));
      return;
    }
    if (m.type === "openLink" && typeof m.url === "string" && /^(https?:|mailto:)/i.test(m.url)) {
      await vscode.env.openExternal(vscode.Uri.parse(m.url.slice(0, 4000), true));
    }
  }

  /**
   * Shows one entity, rendered: the detached panel takes it while there is one (revealed without taking the keyboard), otherwise the view is
   * revealed - and the chat next to it, should VS Code have it hidden (see ChatController.revealRightIfMissing). Replayed on the next (re)load
   * while still the newest.
   */
  async show({ entity, markdown, filePath, file, line, keep }) {
    // `file`: the document itself on this machine - links in it start from its folder; `line`: where to look; `keep`: a refresh, no jump
    this.pending = { type: "show", entity: entity || {}, markdown: String(markdown || ""), filePath: filePath || null,
      ...(file ? { file } : {}), ...(line ? { line } : {}), ...(keep ? { keep: true } : {}) };
    if (this.changed) setTimeout(() => this.changed?.(), 0);
    const title = String(this.pending.entity.id || this.pending.entity.title || "Decision").slice(0, 60);
    if (this.panel) {
      this.panel.title = title;
      try { this.panel.reveal(undefined, true); } catch { /* disposed meanwhile */ }
      this.panel.webview.postMessage(this.pending);
      return;
    }
    // no panel yet: it opens as a tab beside the code (0.6.62, ADR-0033 - no view beside the chat any more); the new page asks for
    // `pending` with its `ready`
    await this.detach();
    if (this.panel) this.panel.title = title;
  }
}

module.exports = { DecisionViewProvider, PANEL_TYPE, CTX_DETACHED };
