"use strict";
// Every console panel as a VS Code window (Corvin-Knowledge ADR-2368, CONCEPT-0152 Amendment 3; T-0669; plugin ADR-0028).
//
// The list comes from the RUNNING console: `panels_catalog` of GET /v1/console/capabilities/manifest - the served build's own catalog
// (derived from its NAV_GROUPS at build time) merged with the plugin panels, gated for this session. Nothing is hand-listed here.
// A window shows the console's page in its embed form (`/console/app/<route>?embed=1`: no sidebar, no header) through a loopback
// pass-through of its own (console-proxy.js: a capability token, frame-ancestors, 127.0.0.1 only) - the console renders, decides and
// audits everything as in the browser; this module never re-implements a panel.
//
//   - a panel the catalog marks `ide: false` never appears;
//   - a SENSITIVE panel (secrets, backup/restore, audit exports, users/roles, licence, consent) appears only after the person allows it
//     in `corvinos.consolePanels.allow` - deny by default, never an author opt-out;
//   - a hidden tab keeps no page (retainContextWhenHidden off): only what is visible is loaded, so memory stays bounded however many
//     panels are open (MAX_OPEN windows at most - the 7th closes the one hidden longest);
//   - element control never reaches into these windows (ADR-2367: they are not declared elements).
const vscode = require("vscode");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { createConsoleProxy } = require("./console-proxy");

const PANEL_TYPE = "corvinos.consolePage";
const MAX_OPEN = 6;
const cfg = () => vscode.workspace.getConfiguration("corvinos");

class ConsolePanels {
  /** deps: { context, getClient(): CorvinClient|null, consoleBase(): Promise<string>, consoleHtml(nonce, frame, url), dockColumn(), log(line) } */
  constructor(deps) {
    Object.assign(this, { context: deps.context, getClient: deps.getClient, consoleBase: deps.consoleBase, consoleHtml: deps.consoleHtml,
      dockColumn: deps.dockColumn || (() => vscode.ViewColumn.Active), log: deps.log || (() => {}) });
    this.catalog = [];            // the session's panels_catalog entries (ide !== false)
    this.reason = null;
    this.open = new Map();        // id -> { panel, shownAt }
    this.proxy = null;            // { target, p }
    this.listeners = new Set();
    this.pending = null;          // places to restore once the catalog is known (layout.js)
  }

  onChange(fn) { this.listeners.add(fn); return { dispose: () => this.listeners.delete(fn) }; }
  changed() { for (const fn of this.listeners) { try { fn(); } catch { /* a listener's own problem */ } } }

  allowList() { const a = cfg().get("consolePanels.allow"); return Array.isArray(a) ? a.filter((x) => typeof x === "string") : []; }
  /** May this entry be offered as a window now? */
  offered(p) { return p.ide !== false && (!p.sensitive || this.allowList().includes(p.id)); }
  /** What the Windows list shows: the offered panels, and how many sensitive ones wait for an allow. */
  visible() { return { panels: this.catalog.filter((p) => this.offered(p)), held: this.catalog.filter((p) => p.ide !== false && p.sensitive && !this.offered(p)) }; }

  async refresh() {
    const client = this.getClient();
    if (!client) return this.catalog;
    try {
      const m = await client._request("GET", "/v1/console/capabilities/manifest");
      const pc = (m && m.panels_catalog) || {};
      this.catalog = (Array.isArray(pc.panels) ? pc.panels : []).filter((p) => p && typeof p.id === "string" && typeof p.route === "string"
        && /^\/app\/[A-Za-z0-9/_-]+$/.test(p.route) && p.ide !== false);
      this.reason = pc.reason || null;
    } catch (e) {
      this.log(`console panels: the catalog could not be read (${e.message})`);
    }
    for (const [key, o] of [...this.open]) if (!this.catalog.some((p) => p.id === (o.id || key) && this.offered(p))) o.panel.dispose();     // gone or no longer allowed
    this.changed();
    await this.restorePending();
    return this.catalog;
  }

  async ensureProxy() {
    const base = await this.consoleBase();
    if (this.proxy && this.proxy.target === base) return this.proxy.p;
    await this.closeProxy();
    let themeScript = "";
    try { themeScript = fs.readFileSync(path.join(this.context.extensionPath, "media", "console-theme.js"), "utf8"); } catch { /* own colours */ }
    // only the catalogued loopback servers may be framed by these pages (T-0669): read per response, so a catalog change applies at once
    const p = createConsoleProxy({ target: base, themeScript, frameOrigins: () => this.frameOrigins() });
    await p.listen();
    this.proxy = { target: base, p };
    return p;
  }

  /** Every loopback server a catalogued, offered panel may frame (its `frame_origins`). */
  frameOrigins() {
    return [...new Set(this.catalog.filter((p) => this.offered(p)).flatMap((p) => (Array.isArray(p.frame_origins) ? p.frame_origins : [])))];
  }

  async closeProxy() { const old = this.proxy; this.proxy = null; if (old) await old.p.close().catch(() => {}); }

  /** The look a window opens in when none is asked for (setting corvinos.consolePanels.look, plugin ADR-0030). */
  defaultLook() { return cfg().get("consolePanels.look") === "classic" ? "classic" : "vscode"; }

  /**
   * Opens (or shows) the console panel `id` as a window. `look`: "vscode" (the console's React page restyled to VS Code) or "classic" (the
   * console as it always looked). The two are separate windows, so the old and the new look can be compared side by side: a classic window
   * is keyed `<id>#classic`. Returns { id, key, look, opened }.
   */
  async openPanel(id, { column, look } = {}) {
    if (!this.catalog.length) await this.refresh();
    const base = String(id).replace(/#(classic|vscode)$/, "");
    const suffix = (/#(classic|vscode)$/.exec(String(id)) || [])[1];
    const lk = suffix || (look === "classic" || look === "vscode" ? look : this.defaultLook());
    const key = lk === "classic" && this.defaultLook() !== "classic" ? `${base}#classic` : lk === "vscode" && this.defaultLook() === "classic" ? `${base}#vscode` : base;
    id = base;
    const p = this.catalog.find((x) => x.id === id);
    if (!p) throw new Error(`no console panel "${id}" for this session`);
    if (!this.offered(p)) throw new Error(`"${p.title}" is a sensitive panel: allow it first (Settings > CorvinOS > Console Panels: Allow)`);
    const have = this.open.get(key);
    if (have) { have.panel.reveal(have.panel.viewColumn ?? column ?? this.dockColumn()); have.shownAt = Date.now(); return { id, key, look: lk, opened: false }; }
    if (this.open.size >= MAX_OPEN) {
      // the one hidden longest makes room; a visible one is never closed under the person's eyes
      const hidden = [...this.open.entries()].filter(([, o]) => !o.panel.visible).sort((a, b) => a[1].shownAt - b[1].shownAt)[0];
      if (!hidden) throw new Error(`at most ${MAX_OPEN} console panels at once - close one first`);
      hidden[1].panel.dispose();
    }
    const proxy = await this.ensureProxy();
    const route = `/console${p.route}?embed=1`;
    const ext = await vscode.env.asExternalUri(vscode.Uri.parse(proxy.entryUrl(route)));
    const title = key === base ? p.title : `${p.title} (${lk === "classic" ? "classic" : "VS Code look"})`;
    const panel = vscode.window.createWebviewPanel(PANEL_TYPE, title, column ?? this.dockColumn(), { enableScripts: true, retainContextWhenHidden: false });
    panel.__corvinConsolePanel = key;
    panel.webview.html = this.consoleHtml(crypto.randomBytes(16).toString("base64"), `${ext.scheme}://${ext.authority}`, ext.toString(true), lk);
    const entry = { panel, shownAt: Date.now(), look: lk, id: base };
    this.open.set(key, entry);
    panel.webview.onDidReceiveMessage((m) => { if (m && (m.look === "vscode" || m.look === "classic") && m.type === "look") { entry.look = m.look; this.changed(); } });
    panel.onDidChangeViewState(() => { if (panel.visible) entry.shownAt = Date.now(); this.changed(); });
    panel.onDidDispose(() => {
      if (this.open.get(key) === entry) this.open.delete(key);
      if (!this.open.size) this.closeProxy();          // the capability lives only while a console window is open
      this.changed();
    });
    this.changed();
    return { id, key, look: lk, opened: true };
  }

  /** Old and new side by side (operator 2026-12-21: "keep the old console panels so I can compare"): the VS Code look and the classic one. */
  async compare(id) {
    const a = await this.openPanel(id, { look: "vscode" });
    const b = await this.openPanel(id, { look: "classic", column: vscode.ViewColumn.Beside });
    return { vscode: a.key, classic: b.key };
  }

  /** The open windows of one panel (its default-look window and its other-look window), for the Windows list. */
  windowsOf(id) { return [...this.open.entries()].filter(([k, o]) => o.id === id || k === id); }

  /** Where each open console window is (layout.js): id -> "tab" | "window". */
  snapshot() {
    const out = {};
    for (const [id, o] of this.open) out[id] = o.panel.__corvinFloating ? "window" : "tab";
    return out;
  }

  /** The saved places come back once the catalog is known (and only for panels still offered). */
  async restorePending() {
    const want = this.pending;
    if (!want || !this.catalog.length) return;
    this.pending = null;
    for (const [id, place] of Object.entries(want)) {
      const p = this.catalog.find((x) => x.id === id.replace(/#(classic|vscode)$/, ""));
      if (!p || !this.offered(p) || this.open.has(id)) continue;
      await this.openPanel(id).catch(() => {});
      if (place === "window" && this.intoOwnWindow) await this.intoOwnWindow(this.open.get(id).panel).catch(() => {});
    }
  }

  /** "Allow in VS Code" for a sensitive panel - the person's act (a command or the settings window, never a message from Corvin). */
  async allow(id) {
    const list = this.allowList();
    if (!list.includes(id)) await cfg().update("consolePanels.allow", [...list, id], vscode.ConfigurationTarget.Global);
    this.changed();
  }

  dispose() { for (const o of this.open.values()) o.panel.dispose(); this.closeProxy(); }
}

module.exports = { ConsolePanels, PANEL_TYPE, MAX_OPEN };
