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
 * list) AND still only reachable as a live link to that console window - "settings", "api-keys" and "connectors" are NOT in this
 * set any more (operator 2026-12-22): they have native pages/properties now (the "Console" SECTIONS page, "API Keys", "Connectors"
 * below), and keeping them here too would leave two different paths to the same data, one of them stale. "quality" has no values
 * to set (a gates dashboard) and stays a live link - it is the one of the four with nothing to replace it with.
 */
const CONSOLE_SETTINGS_PAGES = new Set(["models", "voice", "bridges", "custom-provider", "tenant-backup", "memory", "quality"]);
/**
 * These four no longer get a window of their own in the Windows list - "settings" (labelled "Console settings" there), "api-keys",
 * "connectors" and "quality" are settings/monitoring, not tools, so they only appear in the Settings window now (as native pages/
 * properties for the first three, as a live link for "quality" - see CONSOLE_SETTINGS_PAGES above). Exported so windowsTree.js (and
 * extension.js's command-palette pickers) can filter the same four ids out of the Windows list without a second hand-kept list.
 */
const HIDDEN_FROM_WINDOWS = new Set(["settings", "api-keys", "connectors", "quality"]);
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
    this._liveGen = 0;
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
  async pushLive() {
    if (!this.panel) return;
    // Two round trips can now overlap (setSecret/deleteSecret/updateConnector, PLUS every consolePanels change since the 0.6.81
    // fix) - a generation counter means only the LATEST call to resolve ever posts, so a slower, now-stale fetch started before
    // a newer one can never overwrite that newer one's correct state (the classic ChatController._init() "gen" pattern).
    const gen = ++this._liveGen;
    const [secrets, connectors] = await Promise.all([this.bridge.listSecrets(), this.bridge.listConnectors()]);
    if (!this.panel || gen !== this._liveGen) return;
    this.panel.webview.postMessage({ type: "live", secrets: secrets.keys, secretsReachable: secrets.reachable, connectors: connectors.connectors, connectorsReachable: connectors.reachable });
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
      this.pushLive().catch(() => {});
      return;
    }
    if (m.type === "deleteSecret" && typeof m.keyName === "string") {
      try {
        await this.bridge.deleteSecret(m.keyName);
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not delete ${m.keyName} (${e && e.message || e}).`);
      }
      this.pushLive().catch(() => {});
      return;
    }
    if (m.type === "updateConnector" && typeof m.id === "string") {
      try {
        await this.bridge.updateConnector(m.id, { enabled: m.enabled !== false, apiKey: typeof m.apiKey === "string" && m.apiKey ? m.apiKey : undefined, extra: m.extra });
      } catch (e) {
        vscode.window.showErrorMessage(`CorvinOS Settings: could not update connector ${m.id} (${e && e.message || e}).`);
      }
      this.pushLive().catch(() => {});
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
        await vscode.workspace.getConfiguration().update(full, m.value, vscode.ConfigurationTarget.Global);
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
