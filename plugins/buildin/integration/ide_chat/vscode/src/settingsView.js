"use strict";
// The CorvinOS Settings panel: one structured place for every setting this extension contributes - grouped the same way
// `contributes.configuration` in package.json already groups them ("CorvinOS", "CorvinOS > Voice", "CorvinOS > Voice Summary"),
// with a search box and a left-hand category list, like VS Code's own Settings editor. package.json stays the single source
// of truth for id, type, default, enum and description: this view only reads it (via `context.extension.packageJSON`, never
// a second hand-written copy) and layers live values + a reset-to-default action on top. Nothing here replaces the native
// Settings editor (still one click away); it exists so every CorvinOS/voice setting is reachable from inside the plugin's
// own surface, not scattered across a search in the generic VS Code settings UI.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { ConsoleSettingsBridge, KNOWN_BYOK_KEYS } = require("./consoleSettingsBridge");

const PANEL_TYPE = "corvinos.settings";
/**
 * ADR-2368: which of the console's core pages are SETTINGS pages (the rest are tools, listed under "Console panels" in the Windows
 * list) AND still only reachable as a live link to that console window - "settings", "api-keys", "connectors", "quality" and "ldd"
 * are NOT in this set any more (operator 2026-12-22, three times: first the three with real values, then "Quality soll auch in
 * settings integreirt werden" for the read-only gates dashboard, then "dieses fenster für Quaility soll in settings integriert
 * werden und aus dem menü raus" for the "AI Quality Settings" page, console panel id "ldd" - same console nav label "Quality" as
 * the gates dashboard, which is why it took a second round to notice they are two different pages): all five have native pages
 * now (the "Console" SECTIONS page, "API Keys", "Connectors", "Quality" - read-only, nothing to set - and "AI Quality Settings"
 * below, shown here directly rather than as a link to the live console window), and keeping any of them here too would leave two
 * different paths to the same data, one stale.
 */
const CONSOLE_SETTINGS_PAGES = new Set(["models", "voice", "bridges", "custom-provider", "tenant-backup", "memory"]);
/**
 * These five no longer get a window of their own in the Windows list - "settings" (labelled "Console settings" there), "api-keys",
 * "connectors", "quality" and "ldd" ("AI Quality Settings") are settings/monitoring, not tools, so they only appear in the
 * Settings window now, as native pages (see CONSOLE_SETTINGS_PAGES above). Exported so windowsTree.js (and extension.js's
 * command-palette pickers) can filter the same five ids out of the Windows list without a second hand-kept list.
 */
const HIDDEN_FROM_WINDOWS = new Set(["settings", "api-keys", "connectors", "quality", "ldd"]);
const NS = "corvinos.";

/** "CorvinOS > Voice" -> "Voice"; "CorvinOS" -> "General". Mirrors the nesting already declared in package.json. */
function groupTitle(title) {
  const t = String(title || "CorvinOS");
  const parts = t.split(">").map((s) => s.trim());
  return parts.length > 1 ? parts[parts.length - 1] : "General";
}

/** "voice.autoSend" -> "Auto Send"; "consoleUrl" -> "Console Url". */
function humanize(key) {
  const last = String(key).split(".").pop() || key;
  return last
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase())
    .trim();
}

/**
 * The pages of the one settings window (operator 2026-12-21: "users always look in the settings first - divide them, not one long page"). A
 * setting lands on the first page whose test matches its key; whatever no page claims lands on "Advanced", so a new setting is never lost.
 */
const SECTIONS = [
  ["General", "The connection to CorvinOS, setting it up, the status bar.", (k) => /^(consoleUrl|install\.|autoInstall|statusBar|reviewPrompt)/.test(k)],
  // Operator 2026-12-22: the former "Console Settings" window-list entry - auto-update, the always-on service, the delegation budget.
  // Real corvinos.console.* properties (package.json), kept in sync with the tenant by ConsoleSettingsBridge, not a link to a live window.
  // Named keys only (never a bare /^console\./ prefix test): corvinos.console.openIn is a pre-existing, purely local editor-vs-browser
  // preference that is NOT synced with the tenant - lumping it in here would mislabel it under this page's "written to your tenant" copy.
  ["Console", "What used to be the \"Console settings\" window: update, the always-on service, the delegation budget. Read from and written to your CorvinOS tenant.", (k) => /^console\.(autoUpdate|alwaysOnService|delegationBudget\.)/.test(k)],
  ["Chat & Voice", "Where the chat opens, speech input, spoken summaries.", (k) => /^(chat\.|voice\.|voiceSummary\.)/.test(k)],
  ["Windows & Layout", "Where windows open, the saved layout, the Windows list, console panels.", (k) => /^(windows\.|consolePanels\.|console\.openIn$)/.test(k)],
  ["IDE control & Autonomy", "What Corvin may do in this VS Code, and how far without asking.", (k) => /^ide\./.test(k)],
  ["Knowledge & Navigation", "Links into the knowledge base, the decisions behind your code.", (k) => /^(kbNavigation|kbStatusBar|decisionView)/.test(k)],
  ["Advanced", "Everything else.", () => true],
];

/** Builds the schema the webview renders: package.json's declared properties + this window's current values, on the pages of SECTIONS. */
function buildGroups(context) {
  const pages = SECTIONS.map(([title, description]) => ({ title, description, properties: [] }));
  for (const row of buildGroupsByBlock(context).flatMap((g) => g.properties)) pages[SECTIONS.findIndex(([, , test]) => test(row.key))].properties.push(row);
  return pages.filter((p) => p.properties.length);
}

function buildGroupsByBlock(context) {
  const pkg = context.extension && context.extension.packageJSON;
  const blocks = (pkg && pkg.contributes && pkg.contributes.configuration) || [];
  const list = Array.isArray(blocks) ? blocks : [blocks];
  const cfg = vscode.workspace.getConfiguration();
  const groups = new Map();
  for (const block of list) {
    const title = groupTitle(block.title);
    const props = block.properties || {};
    const rows = [];
    for (const [key, decl] of Object.entries(props)) {
      if (!key.startsWith(NS)) continue;
      const shortKey = key.slice(NS.length);
      const inspect = cfg.inspect(key) || {};
      const value = cfg.get(key);
      const isDefault = JSON.stringify(value) === JSON.stringify(decl.default);
      rows.push({
        key: shortKey,
        fullKey: key,
        label: humanize(shortKey),
        type: decl.type || "string",
        enum: Array.isArray(decl.enum) ? decl.enum : null,
        enumDescriptions: Array.isArray(decl.enumDescriptions) ? decl.enumDescriptions : null,
        minimum: typeof decl.minimum === "number" ? decl.minimum : null,
        maximum: typeof decl.maximum === "number" ? decl.maximum : null,
        pattern: typeof decl.pattern === "string" ? decl.pattern : null,
        description: decl.description || decl.markdownDescription || "",
        deprecated: decl.markdownDeprecationMessage || decl.deprecationMessage || null,
        default: decl.default,
        value,
        isDefault,
        scope: decl.scope || "window",
      });
    }
    if (!rows.length) continue;
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title).push(...rows);
  }
  // "General" first, then alphabetical - matches the left nav order a person expects (overview, then specifics).
  const order = (t) => (t === "General" ? "" : t);
  return [...groups.entries()]
    .sort((a, b) => order(a[0]).localeCompare(order(b[0])))
    .map(([title, properties]) => ({ title, properties }));
}

class SettingsPanelProvider {
  /** deps: { getClient(): CorvinClient|null, log(line) } - same accessors every other bridge in this extension takes (ConsolePanels among them). */
  constructor(context, deps = {}) {
    this.context = context;
    this.panel = null;
    this._sub = null;
    this._pushTimer = null;
    this._liveGen = { secrets: 0, connectors: 0, quality: 0, lddQuality: 0 };
    this.bridge = new ConsoleSettingsBridge({ getClient: deps.getClient, log: deps.log });
    // the bridge's own onDidChangeConfiguration subscription had no owner that ever disposed it - tie its lifetime to the extension's
    context.subscriptions.push({ dispose: () => this.bridge.dispose() });
  }

  html() {
    const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
    const tpl = fs.readFileSync(path.join(this.context.extensionPath, "media", "settings.html"), "utf8");
    return tpl.split("{{NONCE}}").join(nonce);
  }

  push() {
    if (!this.panel) return;
    this.panel.webview.postMessage({ type: "schema", groups: buildGroups(this.context), console: this.consoleAreas() });
  }

  /** Secrets (BYOK) and connector status - fetched live, never cached beyond this one push (ADR-0047: no plaintext, ever, at rest here). */
  /** `want`: which of the three live pages to actually re-fetch - a secret save/delete or a connector update only ever changes
   * ITS OWN page, so the other two (especially Quality: two round trips including a GROUP BY aggregation over gate_events) would
   * otherwise be re-queried on every one of those saves for no reason. Fields not in `want` simply keep whatever the webview's
   * own `lastLive` cache already has (see settings.html's "live" handler), not re-sent as empty/missing. */
  async pushLive(want) {
    if (!this.panel) return;
    // A default PARAMETER only applies when `want` is omitted entirely - a future call passing a partial object (e.g.
    // `{ quality: true }`, meaning "also quality, leave the others as they were") would otherwise read secrets/connectors as
    // `undefined` (falsy) and silently skip them, since JS does not deep-merge partial arguments onto a default. Merging here
    // means every key not explicitly set to `false` still gets fetched - the safe default for a caller who forgot a key.
    want = { secrets: true, connectors: true, quality: true, lddQuality: true, ...want };
    // Two round trips of the SAME field can now overlap (setSecret/deleteSecret/updateConnector, PLUS every consolePanels
    // change since the 0.6.81 fix) - a generation counter per field (not one shared counter) means only the latest call to
    // resolve for THAT field ever posts it. One shared counter looked right before `want` existed (every call fetched the
    // same full set, so "latest wins" was safe everywhere) but a smaller, later call (e.g. updateConnector's connectors-only
    // fetch) would otherwise invalidate an earlier, still-in-flight, unrelated call (e.g. setSecret's secrets-only fetch) and
    // silently drop its result - the classic ChatController._init() "gen" pattern, just one counter per independent field.
    const myGen = {};
    for (const k of ["secrets", "connectors", "quality", "lddQuality"]) if (want[k]) myGen[k] = ++this._liveGen[k];
    const [secrets, connectors, quality, lddQuality] = await Promise.all([
      want.secrets ? this.bridge.listSecrets() : null,
      want.connectors ? this.bridge.listConnectors() : null,
      want.quality ? this.bridge.getQuality() : null,
      want.lddQuality ? this.bridge.getLddQuality() : null,
    ]);
    if (!this.panel) return;
    const msg = { type: "live" };
    if (secrets && myGen.secrets === this._liveGen.secrets) Object.assign(msg, { secrets: secrets.keys, secretsReachable: secrets.reachable });
    if (connectors && myGen.connectors === this._liveGen.connectors) Object.assign(msg, { connectors: connectors.connectors, connectorsReachable: connectors.reachable });
    if (quality && myGen.quality === this._liveGen.quality) Object.assign(msg, { quality: quality.gates, qualityTotal: quality.gatesTotal, qualityEvents: quality.eventsTotal, qualityFailures: quality.failures, qualityReachable: quality.reachable });
    if (lddQuality && myGen.lddQuality === this._liveGen.lddQuality) Object.assign(msg, { lddQuality });
    if (Object.keys(msg).length > 1) this.panel.webview.postMessage(msg);   // every field this call fetched was superseded by a later one - nothing of its own left to send
  }

  /**
   * ADR-2368 (T-0671): the CorvinOS and Plugins areas of the one settings menu - the console's settings pages and the plugin panels from the
   * running console's catalog, opened as console windows. Derived, never hand-listed beyond which core pages ARE settings pages.
   */
  consoleAreas() {
    const cp = this.consolePanels;
    if (!cp || !cp.catalog.length) return null;
    const held = new Set(cp.visible().held.map((p) => p.id));
    const item = (p) => ({ id: p.id, title: p.title, held: held.has(p.id) });
    const listed = cp.catalog.filter((p) => p.ide !== false);
    return {
      core: listed.filter((p) => p.source === "core" && CONSOLE_SETTINGS_PAGES.has(p.id)).map(item),
      plugins: listed.filter((p) => p.source === "plugin").map(item),
    };
  }

  open() {
    if (this.panel) {
      this.panel.reveal(this.panel.viewColumn ?? vscode.ViewColumn.Active);
      this.push();
      return;
    }
    const panel = vscode.window.createWebviewPanel(PANEL_TYPE, "CorvinOS Settings", this.dockColumn ? this.dockColumn() : vscode.ViewColumn.Active,   // dockColumn: set by activate (ADR-0025)
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
    const icon = path.join(this.context.extensionPath, "media", "icon.png");
    if (vscode.Uri && vscode.Uri.file) panel.iconPath = vscode.Uri.file(icon);
    this.adopt(panel);
  }

  adopt(panel) {
    if (this.panel && this.panel !== panel) { try { this.panel.dispose(); } catch { /* already gone */ } }
    this.panel = panel;
    panel.webview.options = { enableScripts: true, localResourceRoots: [] };
    panel.webview.html = this.html();
    panel.webview.onDidReceiveMessage((m) => { this.onMessage(m).catch(() => {}); });
    if (!this._sub) {
      this._sub = vscode.workspace.onDidChangeConfiguration((e) => {
        if (!this.panel || !e.affectsConfiguration("corvinos")) return;
        // bridge.refresh() alone writes up to 8 corvinos.console.* keys, one cfg().update() at a time (no batch API in VS Code) -
        // without this debounce, opening the Settings panel re-ran buildGroups() and re-rendered the whole webview up to 8 times
        // in a row for that one refresh, on top of the two explicit push() calls the "ready" handler already makes.
        clearTimeout(this._pushTimer);
        this._pushTimer = setTimeout(() => this.push(), 30);
      });
      this.context.subscriptions.push(this._sub);
    }
    panel.onDidDispose(() => { if (this.panel === panel) this.panel = null; });
  }

  async onMessage(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "ready") {
      this.push();
      await this.bridge.refresh().catch(() => {});   // pulls the live console.* values into the local settings before the next push
      this.push();
      this.pushLive().catch(() => {});
      return;
    }
    if (m.type === "openNative") { await vscode.commands.executeCommand("workbench.action.openSettings", "corvinos."); return; }
    if (m.type === "setSecret" && typeof m.keyName === "string" && typeof m.value === "string") {
      if (!m.value.trim()) { vscode.window.showErrorMessage("CorvinOS Settings: enter a value first."); return; }
      try {
        await this.bridge.setSecret(m.keyName, m.value);
        vscode.window.showInformationMessage(`CorvinOS Settings: ${m.keyName} saved.`);
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not save ${m.keyName} (${e && e.message || e}).`);
      }
      this.pushLive({ secrets: true, connectors: false, quality: false, lddQuality: false }).catch(() => {});
      return;
    }
    if (m.type === "deleteSecret" && typeof m.keyName === "string") {
      try {
        await this.bridge.deleteSecret(m.keyName);
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not delete ${m.keyName} (${e && e.message || e}).`);
      }
      this.pushLive({ secrets: true, connectors: false, quality: false, lddQuality: false }).catch(() => {});
      return;
    }
    if (m.type === "updateConnector" && typeof m.id === "string") {
      try {
        await this.bridge.updateConnector(m.id, { enabled: m.enabled !== false, apiKey: typeof m.apiKey === "string" && m.apiKey ? m.apiKey : undefined, extra: m.extra });
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not update connector ${m.id} (${e && e.message || e}).`);
      }
      this.pushLive({ secrets: false, connectors: true, quality: false, lddQuality: false }).catch(() => {});
      return;
    }
    if (m.type === "setLddMaster" && typeof m.enabled === "boolean") {
      try {
        await this.bridge.setLddMaster(m.enabled);
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not set the LDD master switch (${e && e.message || e}).`);
      }
      this.pushLive({ secrets: false, connectors: false, quality: false, lddQuality: true }).catch(() => {});
      return;
    }
    if (m.type === "setLddLayer" && typeof m.layer === "string" && typeof m.enabled === "boolean") {
      try {
        await this.bridge.setLddLayer(m.layer, m.enabled);
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not set ${m.layer} (${e && e.message || e}).`);
      }
      this.pushLive({ secrets: false, connectors: false, quality: false, lddQuality: true }).catch(() => {});
      return;
    }
    if (m.type === "applyLddPreset" && typeof m.name === "string") {
      try {
        await this.bridge.applyLddPreset(m.name);
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not apply preset '${m.name}' (${e && e.message || e}).`);
      }
      this.pushLive({ secrets: false, connectors: false, quality: false, lddQuality: true }).catch(() => {});
      return;
    }
    if (m.type === "setQualityLayerMaster" && typeof m.enabled === "boolean") {
      try {
        await this.bridge.setQualityLayerMaster(m.enabled);
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not set the Quality Gate & Disciplines master switch (${e && e.message || e}).`);
      }
      this.pushLive({ secrets: false, connectors: false, quality: false, lddQuality: true }).catch(() => {});
      return;
    }
    if (m.type === "setQualityLayer" && typeof m.layer === "string" && typeof m.enabled === "boolean") {
      try {
        await this.bridge.setQualityLayer(m.layer, m.enabled);
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not set ${m.layer} (${e && e.message || e}).`);
      }
      this.pushLive({ secrets: false, connectors: false, quality: false, lddQuality: true }).catch(() => {});
      return;
    }
    if (m.type === "openConsolePanel" && typeof m.id === "string" && this.consolePanels) {
      // a sensitive page: this click is the person's allow (the settings window shows no text of Corvin's), then it opens
      const held = this.consolePanels.visible().held.some((p) => p.id === m.id);
      await vscode.commands.executeCommand(held ? "corvinos.consolePanel.allow" : "corvinos.consolePanel.open", m.id);
      this.push();
      return;
    }
    if (m.type === "update" && typeof m.key === "string" && m.key.startsWith(NS) === false) {
      const full = NS + m.key;
      try {
        // a list is edited as text ("a, b"): saved as the list it is, or every reader of it finds nothing
        const isList = Array.isArray(vscode.workspace.getConfiguration().inspect?.(full)?.defaultValue);
        const value = isList && typeof m.value === "string" ? m.value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean) : m.value;
        await vscode.workspace.getConfiguration().update(full, value, vscode.ConfigurationTarget.Global);
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not set ${full} (${e && e.message || e}).`);
      }
      this.push();
      return;
    }
    if (m.type === "reset" && typeof m.key === "string") {
      const full = NS + m.key;
      try {
        await vscode.workspace.getConfiguration().update(full, undefined, vscode.ConfigurationTarget.Global);
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not reset ${full} (${e && e.message || e}).`);
      }
      this.push();
    }
  }
}

module.exports = { SettingsPanelProvider, PANEL_TYPE, CONSOLE_SETTINGS_PAGES, HIDDEN_FROM_WINDOWS, KNOWN_BYOK_KEYS };
