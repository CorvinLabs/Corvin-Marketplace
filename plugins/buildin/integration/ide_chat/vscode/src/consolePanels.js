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
const { createConsoleProxy, externalUrl, pagePath } = require("./console-proxy");

const PANEL_TYPE = "corvinos.consolePage";
const MAX_OPEN = 6;
/** A refusal of element control is an answer, not a crash: shown as it is (IdeControl prints "failed: ..." only for unexpected errors). */
const asAnswer = (e) => { if (e && typeof e === "object" && !e.ide) e.ide = true; throw e; };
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
    this.requests = new Map();    // element requests waiting for a page's answer (ADR-2370): id -> { panel, resolve, reject, timer }
  }

  onChange(fn) { this.listeners.add(fn); return { dispose: () => this.listeners.delete(fn) }; }
  changed() { for (const fn of this.listeners) { try { fn(); } catch { /* a listener's own problem */ } } }

  allowList() { const a = cfg().get("consolePanels.allow"); return Array.isArray(a) ? a.filter((x) => typeof x === "string") : []; }
  /** May this entry be offered as a window now? */
  offered(p) { return p.ide !== false && (!p.sensitive || this.allowList().includes(p.id)); }
  /** What the Windows list shows: the offered panels, and how many sensitive ones wait for an allow. */
  visible() { return { panels: this.catalog.filter((p) => this.offered(p)), held: this.catalog.filter((p) => p.ide !== false && p.sensitive && !this.offered(p)) }; }

  /** Reads the catalog again. Calls at the same moment for the same console share one request. */
  refresh() {
    this.closeForbidden();
    const client = this.getClient();
    if (!client) return Promise.resolve(this.catalog);
    if (this.refreshing && this.refreshing.client === client) return this.refreshing.promise;
    const mine = { client };
    mine.promise = this._refresh(client).finally(() => {
      if (this.refreshing === mine) this.refreshing = null;
      // Not part of the shared request: opening a window may itself ask for the catalog and would wait for itself.
      if (this.catalog.length) this.restorePending().catch((e) => this.log(`console panels: ${e.message}`));
    });
    this.refreshing = mine;
    return mine.promise;
  }

  /** A window whose panel the person no longer allows closes at once - that needs no answer from the console. */
  closeForbidden() {
    for (const [key, o] of [...this.open]) {
      const entry = this.catalog.find((p) => p.id === (o.id || key));
      if (entry && !this.offered(entry)) o.panel.dispose();
    }
  }

  /** Another console or tenant: its predecessor's list and windows say nothing about it. */
  forget() {
    for (const o of [...this.open.values()]) o.panel.dispose();
    this.catalog = [];
    this.reason = null;
    this.signature = null;
    this.changed();
  }

  async _refresh(client) {
    this.refreshedAt = Date.now();
    if (this.source && this.source.base !== client.baseUrl) { this.source = null; this.forget(); }
    try {
      const m = await client._request("GET", "/v1/console/capabilities/manifest");
      if (this.getClient() !== client) return this.catalog;       // connected elsewhere meanwhile: this answer is the old console's
      const source = { base: client.baseUrl, tenant: client.tenant || null };
      if (this.source && this.source.tenant !== source.tenant) this.forget();
      this.source = source;
      const pc = (m && m.panels_catalog) || {};
      // A console that is being rebuilt answers 200 with no list and a `reason`. That says nothing about the person's
      // windows: keep what is known, or a rebuild would close every console window they have open.
      if (!Array.isArray(pc.panels) || (pc.reason && this.catalog.length)) {
        this.log(`console panels: the console has no complete catalog right now (${pc.reason || "no panel list"})`);
        this.reason = pc.reason || "no panel list";
        if (this.catalog.length) return this.catalog;
      }
      this.catalog = (Array.isArray(pc.panels) ? pc.panels : []).filter((p) => p && typeof p.id === "string" && typeof p.route === "string"
        && /^\/app\/[A-Za-z0-9/_-]+$/.test(p.route) && p.ide !== false);
      this.reason = pc.reason || null;
    } catch (e) {
      this.log(`console panels: the catalog could not be read (${e.message})`);
      return this.catalog;
    }
    this.closeForbidden();
    for (const [key, o] of [...this.open]) {
      const entry = this.catalog.find((p) => p.id === (o.id || key));
      if (entry) { o.missing = 0; continue; }
      // Gone from the list: only the second complete answer in a row closes the window - one can be a hiccup of the plugin registry.
      o.missing = (o.missing || 0) + 1;
      if (o.missing > 1) o.panel.dispose();
    }
    // Redraw only when something differs: this runs after every turn and on a timer, and must not flicker the side bar.
    const signature = JSON.stringify([this.catalog, this.reason, this.allowList()]);
    if (signature !== this.signature) { this.signature = signature; this.changed(); }
    return this.catalog;
  }

  /** One at a time: two windows opened together share the pass-through instead of starting one each (the second would be lost, and stay). */
  ensureProxy() {
    if (!this._proxying) this._proxying = this._ensureProxy().finally(() => { this._proxying = null; });
    return this._proxying;
  }

  async _ensureProxy() {
    const base = await this.consoleBase();
    if (this.proxy && this.proxy.target === base) return this.proxy.p;
    await this.closeProxy();
    let themeScript = "";
    try { themeScript = fs.readFileSync(path.join(this.context.extensionPath, "media", "console-theme.js"), "utf8"); } catch { /* own colours */ }
    // only the catalogued loopback servers may be framed by these pages (T-0669): read per response, so a catalog change applies at once
    // only the catalogued loopback servers may be framed by these pages (T-0669); console-control.js answers element requests (ADR-2370)
    let controlScript = "";
    try { controlScript = fs.readFileSync(path.join(this.context.extensionPath, "media", "console-control.js"), "utf8"); } catch { /* no element control */ }
    const p = createConsoleProxy({ target: base, themeScript, frameOrigins: () => this.frameOrigins(), controlScript });
    this.lastPort = await p.listen(this.lastPort || this.context.globalState?.get?.("corvinos.consoleProxyPort") || 0);
    Promise.resolve(this.context.globalState?.update?.("corvinos.consoleProxyPort", this.lastPort)).catch(() => {});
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
  /**
   * Opens (or brings to the front) a console window. A call while the same window is still being opened - a double click on its row;
   * the open awaits the catalog and the pass-through before it creates the panel - joins that open instead of creating a second
   * window (plugin ADR-0035).
   */
  async openPanel(id, opts = {}) {
    const k = this.keyOf(id, opts.look).key;          // the window it becomes, however it was asked for
    if (!this._opening) this._opening = new Map();
    const running = this._opening.get(k);
    if (running) { const r = await running; return r ? { ...r, opened: false } : r; }
    const p = this._openPanel(id, opts).finally(() => { if (this._opening.get(k) === p) this._opening.delete(k); });
    this._opening.set(k, p);
    return p;
  }

  /** The panel, look and window key that `id` and `look` mean. */
  keyOf(id, look) {
    const base = String(id).replace(/#(classic|vscode)$/, "");
    const suffix = (/#(classic|vscode)$/.exec(String(id)) || [])[1];
    const lk = suffix || (look === "classic" || look === "vscode" ? look : this.defaultLook());
    const key = lk === "classic" && this.defaultLook() !== "classic" ? `${base}#classic` : lk === "vscode" && this.defaultLook() === "classic" ? `${base}#vscode` : base;
    return { base, lk, key };
  }

  async _openPanel(id, { column, look } = {}) {
    if (!this.catalog.length) await this.refresh();
    const { base, lk, key } = this.keyOf(id, look);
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
    const route = `/console${p.route}?embed=1`;
    let proxy = await this.ensureProxy();
    let ext = await vscode.env.asExternalUri(vscode.Uri.parse(proxy.entryUrl(route)));
    if (!this.proxy || this.proxy.p !== proxy) {          // the last other window was closed meanwhile and took the pass-through with it
      proxy = await this.ensureProxy();
      ext = await vscode.env.asExternalUri(vscode.Uri.parse(proxy.entryUrl(route)));
    }
    const title = key === base ? p.title : `${p.title} (${lk === "classic" ? "classic" : "VS Code look"})`;
    const panel = vscode.window.createWebviewPanel(PANEL_TYPE, title, column ?? this.dockColumn(), { enableScripts: true, retainContextWhenHidden: false });
    panel.__corvinConsolePanel = key;
    const secret = crypto.randomBytes(24).toString("base64url");          // this window's element-request secret (review finding 1)
    panel.webview.html = this.consoleHtml(crypto.randomBytes(16).toString("base64"), `${ext.scheme}://${ext.authority}`, ext.toString(true), lk, secret);
    const entry = { panel, shownAt: Date.now(), look: lk, id: base, key, secret };
    this.open.set(key, entry);
    panel.webview.onDidReceiveMessage((m) => {
      if (m && (m.look === "vscode" || m.look === "classic") && m.type === "look") { entry.look = m.look; this.changed(); }
      if (m && m.type === "location") this.moved(entry, m.path).catch((e) => this.log(`console panels: ${e.message}`));
      if (m && (m.type === "external" || m.type === "open")) this.openOutside(entry, m).catch((e) => this.log(`console panels: ${e.message}`));
      // a page's answer to an element request (ADR-2370) - only for a request THIS window has open
      if (m && m.type === "corvin-ide-control-result" && typeof m.id === "string") { const p = this.requests.get(m.id); if (p && p.panel === panel) { this.requests.delete(m.id); clearTimeout(p.timer); if (m.ok) p.resolve(m.result || {}); else p.reject(new Error(String(m.error || "the page refused"))); } }
    });
    panel.onDidChangeViewState(() => { if (panel.visible) entry.shownAt = Date.now(); this.changed(); });
    panel.onDidDispose(() => {
      if (this.open.get(key) === entry) this.open.delete(key);
      if (!this.open.size) this.closeProxy();          // the capability lives only while a console window is open
      this.changed();
    });
    this.changed();
    return { id, key, look: lk, opened: true };
  }

  /** The page in a window went to `path`. A sensitive page the person has not allowed is left again: a link must not open what the list holds back. */
  async moved(entry, path) {
    const at = pagePath(path);
    if (!at) return;
    entry.location = at;
    const route = at.slice("/console".length).split("?")[0];
    const p = this.catalog.find((x) => x.sensitive && (route === x.route || route.startsWith(`${x.route}/`)));
    if (!p || this.offered(p)) return;
    entry.location = null;
    entry.panel.webview.postMessage({ type: "corvin-ide-home" });
    const yes = await vscode.window.showWarningMessage(`"${p.title}" is a sensitive page and is not shown in VS Code until you allow it.`, "Allow and open", "Open in the browser");
    if (yes === "Allow and open") { await this.allow(p.id); await this.openPanel(p.id); }
    else if (yes === "Open in the browser") await this.openOutside(entry, { type: "open", path: at });
  }

  /** The window's "open in the browser", and links of the page that want a window of their own. */
  async openOutside(entry, m) {
    const p = this.catalog.find((x) => x.id === entry.id);
    const own = pagePath(m.path) || entry.location || (p ? `/console${p.route}` : "/console/");
    const to = externalUrl(m.type === "open" ? m : { path: own.replace(/([?&])embed=1&?/, "$1").replace(/[?&]$/, "") }, await this.consoleBase());
    if (to) await vscode.env.openExternal(vscode.Uri.parse(to, true));
  }

  /** Old and new side by side (operator 2026-12-21: "keep the old console panels so I can compare"): the VS Code look and the classic one. */
  async compare(id) {
    const a = await this.openPanel(id, { look: "vscode" });
    const b = await this.openPanel(id, { look: "classic", column: vscode.ViewColumn.Beside });
    return { vscode: a.key, classic: b.key };
  }

  // ---- element control (ADR-2370, plugin ADR-0031) ------------------------------------------------------------------------------------
  // A console window is addressed as `console:<panel-id>`. Only the panel's build-time declared elements (catalog `elements`) exist; a
  // sensitive panel has none and is refused outright; the page script (console-control.js) acts only on React-rendered matches of them.

  /** The checks before anything is asked or done. Returns { p, entry, rev }. */
  async consoleTarget(plugin, args, { change }) {
    const id = String(plugin).replace(/^console:/, "");
    if (!this.catalog.length) await this.refresh();
    const p = this.catalog.find((x) => x.id === id);
    if (!p) throw new Error(`no console panel "${id.slice(0, 60)}" for this session`);
    if (p.sensitive) { const e = new Error(`"${p.title}" is a sensitive panel: Corvin never operates it (ADR-2370)`); e.ide = true; e.bound = "sensitive"; throw e; }
    const elements = Array.isArray(p.elements) ? p.elements : [];
    if (!elements.length) throw new Error(`"${p.title}" declares no elements Corvin may operate`);
    const wins = this.windowsOf(id).sort((a, b) => b[1].shownAt - a[1].shownAt);
    if (!wins.length) throw new Error(`the console window "${p.title}" is not open: surface.open it first`);
    const entry = wins[0][1];
    const rev = crypto.createHash("sha256").update(JSON.stringify({ id, elements })).digest("hex").slice(0, 16);
    if (change && args.rev !== rev) throw new Error("the window changed since it was read (rev): read it again");
    return { p, entry, rev, elements };
  }

  /** One request to the window's page; a hidden window is shown first (a hidden console window holds no page). */
  async ask(entry, req) {
    // only a READ is repeated (a page that is still loading answers nothing yet); a fill or a press is sent exactly ONCE - a slow answer
    // must never turn into a second click
    const once = req.op !== "read";
    if (!entry.panel.visible) {
      entry.panel.reveal(entry.panel.viewColumn, true);
      // a hidden window held no page: load it with a read before a fill or press goes out (review N5) - the page then shows the state
      // it loads with, so an action planned on the old page is refused by its stamp instead of being lost
      if (once) await this.ask(entry, { op: "read", elements: req.elements });
    }
    const t0 = Date.now();
    for (;;) {
      try {
        return await new Promise((resolve, reject) => {
          const id = crypto.randomBytes(8).toString("hex");
          const timer = setTimeout(() => { this.requests.delete(id); reject(Object.assign(new Error("the page did not answer in time"), { timeout: true })); }, once ? 8000 : 2500);
          this.requests.set(id, { panel: entry.panel, resolve, reject, timer });
          // the window's secret (only its relay forwards it) and the route the page must still be on (findings 1 and 6)
          const p = this.catalog.find((x) => x.id === entry.id);
          entry.panel.webview.postMessage({ type: "corvin-ide-control", id, ...req, secret: entry.secret, route: p ? p.route : "" });
        });
      } catch (e) {
        if (once || !e.timeout || Date.now() - t0 > 15000) {
          throw e.timeout ? new Error(once ? "the console window did not confirm in time: it is not known whether it acted - read it again" : "the console window did not answer in time") : e;
        }
      }
    }
  }

  /** `surface.read` on a console window: its declared elements, their state on the page, and the rev to address them with. */
  async controlRead(plugin) { return this._controlRead(plugin).catch(asAnswer); }
  async _controlRead(plugin) {
    const { p, entry, rev, elements } = await this.consoleTarget(plugin, {}, { change: false });
    const snap = await this.ask(entry, { op: "read", elements });
    return { plugin: `console:${p.id}`, title: p.title, origin: "builtin", rev, elements: snap.elements };
  }

  /** Before the question: the element exists in the catalog AND on the page now. Same shape as SurfaceHost.controlPlan. */
  async controlPlan(plugin, op, args) { return this._controlPlan(plugin, op, args).catch(asAnswer); }
  async _controlPlan(plugin, op, args) {
    const { p, entry, elements } = await this.consoleTarget(plugin, args, { change: true });
    const name = op === "press" ? args.action : args.element;
    const d = elements.find((e) => e.id === name);
    if (!d) throw new Error(`no declared ${op === "press" ? "button" : "field"} "${String(name).slice(0, 60)}" in "${p.title}" (only declared elements can be operated)`);
    if (op === "press" ? d.kind !== "button" : d.kind !== "field") throw new Error(`"${d.label}" is a ${d.kind}, not a ${op === "press" ? "button" : "field"}`);
    if (op === "tool") throw new Error("console windows have no tools");
    const snap = await this.ask(entry, { op: "read", elements });
    const now = (snap.elements || []).find((e) => e.id === d.id);
    if (!now || !now.present) throw new Error(now && now.note ? now.note : `"${d.label}" is not on the page now`);
    if (now.enabled === false) throw new Error(`"${d.label}" is disabled now`);
    if (op === "fill" && now.sensitive) throw new Error(`"${d.label}" is a password field: Corvin never fills it in a console window`);
    const w = { plugin_id: `console:${p.id}`, title: p.title, origin: "builtin" };
    const el = { id: d.id, action: d.id, label: d.label, kind: d.kind, controllable: true, sensitive: now.sensitive === true, input: "text", max_length: 2000 };
    // the question of a press lists every value on the page (finding 2): the page's `kind` as the `type` the question reads
    const shown = (snap.elements || []).filter((e) => e.present).map((e) => ({ ...e, type: e.kind }));
    // the action runs in THIS window against THIS page state, or not at all (findings 3 and 4)
    return { w, el, snap: { elements: shown }, decl: { id: d.id, kind: "none", label: d.label, safe: d.safe === true },
      window: { key: entry.key, panel: entry.panel }, stamp: snap.stamp };
  }

  /** The agent's operation, after the person allowed it (or the armed level did): in the window and on the page state that was asked about. */
  async control(plugin, op, args, opts = {}) { return this._control(plugin, op, args, opts).catch(asAnswer); }
  async _control(plugin, op, args, { plan } = {}) {
    const { elements } = await this.consoleTarget(plugin, args, { change: true });
    if (!plan || !plan.window || typeof plan.stamp !== "string") throw new Error("no plan for this action - nothing was done");
    const entry = this.open.get(plan.window.key);
    if (!entry || entry.panel !== plan.window.panel) throw new Error("the console window the question was about is gone - nothing was done");
    return this.ask(entry, { op, element: op === "press" ? args.action : args.element, value: args.value, elements, expect: plan.stamp });
  }

  /** The open windows of one panel (its default-look window and its other-look window), for the Windows list. */
  windowsOf(id) { return [...this.open.entries()].filter(([k, o]) => o.id === id || k === id); }

  /** Where each open console window is (layout.js): id -> "tab" | "window". */
  snapshot() {
    const out = { ...(this.pending || {}) };          // saved windows that still wait for the console are not forgotten
    for (const [id, o] of this.open) out[id] = o.panel.__corvinFloating ? "window" : "tab";
    return out;
  }

  /** The saved places come back once the catalog is known (and only for panels still offered). */
  async restorePending() {
    const want = this.pending;
    if (!want || !this.catalog.length) return;
    if (this._restoring) return;
    this._restoring = true;
    try {
      for (const [id, place] of Object.entries(want)) {
        const p = this.catalog.find((x) => x.id === id.replace(/#(classic|vscode)$/, ""));
        if (p && this.offered(p) && !this.open.has(id)) {
          try {                                           // one window that fails must not keep the others closed
            const r = await this.openPanel(id);
            const o = r && this.open.get(r.key);
            if (o && place === "window" && this.intoOwnWindow) await this.intoOwnWindow(o.panel);
          } catch (e) { this.log(`console panels: "${id}" did not come back (${e.message})`); }
        }
        delete want[id];
      }
    } finally { this._restoring = false; if (this.pending === want) this.pending = null; }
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
