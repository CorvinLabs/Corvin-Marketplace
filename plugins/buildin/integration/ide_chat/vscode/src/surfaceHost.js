"use strict";
// The generic host for Corvin plugins' own IDE windows (Corvin-Knowledge CONCEPT-0152, ADR-2365/2366; T-0661, T-0663).
//
// A plugin declares `ide_surface`; the console lists the tenant's enabled windows (GET /v1/console/ide/surfaces). This host shows each
// one where it may appear - an editor tab (created at runtime, as many as needed) or one of SLOTS side-bar views declared statically in
// package.json (`corvinos.surface.1..6`, hidden by a `corvinos.surface.N.used` context key until assigned; VS Code cannot create
// side-bar views at runtime) - and relays the page's intents: `invoke` -> POST .../invoke (the console audits first and records a
// learning run), `rate` -> the skill rating route (ADR-0534 gate). A `chat_prompt` result goes into the main chat's message box for the
// person to send; nothing is sent on their behalf. The page holds no credentials and calls nothing itself (plugin ADR-0001).
//
// Sharing (T-0663): "Share window..." saves the console's corvin.surface export; "Import surface..." (or a .corvin-surface.json opened
// with the command) shows the console's preview - everything the window shows, does and asks for - and installs only on "Install",
// with the previewed hash.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { intoOwnWindow, intoMainWindow, track, dockColumn, focusMain } = require("./ownWindow");

const SLOTS = 6;
const PANEL_TYPE = "corvinos.surfaceTab";
const SUPPORTED_PROTOCOL = 1;

class SurfaceHost {
  /** deps: { context, getClient(): CorvinClient|null, chat: { reveal(prefill) }, log(msg) } */
  constructor(deps) {
    this.context = deps.context;
    this.getClient = deps.getClient;
    this.chat = deps.chat;
    this.log = deps.log || (() => {});
    this.windows = new Map();    // plugin_id -> window description from the console
    this.tabs = new Map();       // plugin_id -> WebviewPanel
    this.slots = new Array(SLOTS).fill(null);   // slot index -> plugin_id
    this.slotViews = new Array(SLOTS).fill(null);
    this.listeners = new Set();  // told after every change of the list or of a window's place (the "Windows" list under the icon)
    this.floating = new Set();   // plugin windows whose tab was moved into a window of their own (ADR-0023)
    this.openIn = () => "docked"; // set by activate(): where a window opens without a place ("window" | "docked", corvinos.windows.openIn)
  }

  onChange(fn) { this.listeners.add(fn); return { dispose: () => this.listeners.delete(fn) }; }
  changed() { for (const fn of this.listeners) { try { fn(); } catch { /* a listener's own problem */ } } }

  /** Where a window is now: "tab", "slot" (with its number) or "closed". */
  placeOf(pluginId) {
    const i = this.slots.indexOf(pluginId);
    if (i >= 0) return { place: "slot", slot: i + 1 };
    if (this.tabs.has(pluginId)) return this.floating.has(pluginId) ? { place: "window" } : { place: "tab" };
    return { place: "closed" };
  }

  /** The plugin window of the editor tab in front, if it is one. */
  activeTabPlugin() {
    for (const [pid, panel] of this.tabs) if (panel.active) return pid;
    return null;
  }

  /** Puts a window into a side-bar slot under the CorvinOS icon (closing its editor tab), whatever place it declared first. */
  async toSideBar(pluginId) {
    this.floating.delete(pluginId);
    const tab = this.tabs.get(pluginId);
    if (tab) tab.dispose();
    if (!this.windows.has(pluginId)) await this.refresh();
    const r = await this.openInSlot(pluginId);
    this.changed();
    return r;
  }

  /** A window of its own (ADR-0023): an editor tab moved out with VS Code's "Move Editor into New Window". */
  async toWindow(pluginId) {
    await this.toTab(pluginId);
    const tab = this.tabs.get(pluginId);
    const floated = tab ? await intoOwnWindow(tab) : false;
    if (floated) this.floating.add(pluginId);
    this.changed();
    return { plugin: pluginId, place: floated ? "window" : "tab" };
  }

  /** Takes a window out of its slot into an editor tab. */
  async toTab(pluginId) {
    this.floating.delete(pluginId);
    const floated = this.tabs.get(pluginId);
    if (floated && floated.__corvinFloating) { floated.dispose(); this.tabs.delete(pluginId); }      // from its own window back: opened anew in the main window below
    const i = this.slots.indexOf(pluginId);
    if (i >= 0) await this.clearSlot(i);
    if (!this.windows.has(pluginId)) await this.refresh();
    await this.openTab(pluginId);
    this.changed();
    return { plugin: pluginId, place: "tab" };
  }

  html(webview) {
    const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
    webview.options = { enableScripts: true, localResourceRoots: [] };
    return fs.readFileSync(path.join(this.context.extensionPath, "media", "surface.html"), "utf8").split("{{NONCE}}").join(nonce);
  }

  /** The console's current list; windows the host cannot draw (newer protocol) are kept out and said so in the log. */
  async refresh() {
    const client = this.getClient();
    if (!client) return [];
    let res;
    try {
      res = await client.ideSurfaces();
    } catch (e) {
      this.log(`plugin windows: list failed (${e.message})`);
      for (const p of this.tabs.values()) p.webview.postMessage({ type: "offline" });
      return [...this.windows.values()];
    }
    this.windows.clear();
    for (const w of res.surfaces || []) {
      if ((w.protocol || 1) > SUPPORTED_PROTOCOL) { this.log(`plugin window ${w.plugin_id} needs a newer CorvinOS extension`); continue; }
      this.windows.set(w.plugin_id, w);
    }
    // a window that is gone is closed; an open one gets its new description
    for (const [pid, panel] of [...this.tabs]) {
      if (!this.windows.has(pid)) panel.dispose(); else panel.webview.postMessage({ type: "surface", window: this.windows.get(pid) });
    }
    for (let i = 0; i < SLOTS; i++) {
      const pid = this.slots[i];
      if (pid && !this.windows.has(pid)) await this.clearSlot(i);
      else if (pid && this.slotViews[i]) this.slotViews[i].webview.postMessage({ type: "surface", window: this.windows.get(pid) });
    }
    this.changed();
    return [...this.windows.values()];
  }

  wire(webview, getPluginId) {
    webview.onDidReceiveMessage((m) => { this.onMessage(webview, getPluginId(), m).catch((e) => webview.postMessage({ type: "error", message: e.message })); });
  }

  async onMessage(webview, pluginId, m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "ready") {
      const w = this.windows.get(pluginId);
      if (w) webview.postMessage({ type: "surface", window: w });
      return;
    }
    const client = this.getClient();
    if (!client) { webview.postMessage({ type: "offline" }); return; }
    if (m.type === "invoke" && m.plugin === pluginId) {
      try {
        const r = await client.surfaceInvoke(pluginId, String(m.action || ""), m.values);
        if (r.kind === "chat_prompt" && typeof r.prompt === "string" && this.chat) await this.chat.reveal(r.prompt);
        webview.postMessage({ type: "invokeResult", ok: true, kind: r.kind, run_id: r.run_id, learning_skill: r.learning_skill });
      } catch (e) {
        webview.postMessage({ type: "invokeResult", ok: false, error: e.message });
      }
    } else if (m.type === "rate" && m.plugin === pluginId && m.run_id && m.skill) {
      try { await client.rateRun(m.skill, m.rating, m.run_id); } catch (e) { webview.postMessage({ type: "error", message: e.message }); }
    }
  }

  /** Open a window at a place it declared (default: its default place). Returns where it went. */
  async open(pluginId, place) {
    if (!this.windows.has(pluginId)) await this.refresh();
    const w = this.windows.get(pluginId);
    if (!w) throw new Error(`no plugin window ${pluginId}`);
    // opened without a place: a window of its own when that is the person's choice (the default), else the place it declared
    if (!place && this.openIn() === "window" && (w.places || []).includes("tab")) return this.toWindow(pluginId);
    const where = place || w.default_place || "tab";
    if (!(w.places || []).includes(where)) throw new Error(`${pluginId} may appear in: ${(w.places || []).join(", ")}`);
    if (where === "slot") return this.openInSlot(pluginId);
    if (where === "chat_tool") { await this.openTab(pluginId); return { plugin: pluginId, place: "tab" }; }  // the chat tool opens the window beside the chat
    await this.openTab(pluginId);
    return { plugin: pluginId, place: "tab" };
  }

  async openTab(pluginId) {
    const existing = this.tabs.get(pluginId);
    if (existing) { existing.reveal(existing.viewColumn, false); return existing; }
    const w = this.windows.get(pluginId);
    await focusMain();
    const panel = vscode.window.createWebviewPanel(PANEL_TYPE, w.title || pluginId, { viewColumn: dockColumn(), preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true });
    panel.webview.html = this.html(panel.webview);
    this.wire(panel.webview, () => pluginId);
    panel.onDidDispose(() => { if (this.tabs.get(pluginId) === panel) { this.tabs.delete(pluginId); this.floating.delete(pluginId); this.changed(); } });
    track(panel);
    this.tabs.set(pluginId, panel);
    this.changed();
    return panel;
  }

  async openInSlot(pluginId) {
    let i = this.slots.indexOf(pluginId);
    if (i < 0) i = this.slots.indexOf(null);
    if (i < 0) { await this.openTab(pluginId); return { plugin: pluginId, place: "tab", note: "all side-bar slots are in use" }; }
    this.slots[i] = pluginId;
    await vscode.commands.executeCommand("setContext", `corvinos.surface.${i + 1}.used`, true);
    await vscode.commands.executeCommand(`corvinos.surface.${i + 1}.focus`);
    const view = this.slotViews[i];
    if (view) {
      view.title = this.windows.get(pluginId).title;
      view.webview.postMessage({ type: "surface", window: this.windows.get(pluginId) });
    }
    this.changed();
    return { plugin: pluginId, place: "slot", slot: i + 1 };
  }

  async clearSlot(i) {
    this.slots[i] = null;
    await vscode.commands.executeCommand("setContext", `corvinos.surface.${i + 1}.used`, false);
    this.changed();
  }

  async focus(pluginId) {
    const tab = this.tabs.get(pluginId);
    if (tab) { tab.reveal(tab.viewColumn, false); return { plugin: pluginId, place: "tab" }; }
    const i = this.slots.indexOf(pluginId);
    if (i >= 0) { await vscode.commands.executeCommand(`corvinos.surface.${i + 1}.focus`); return { plugin: pluginId, place: "slot" }; }
    throw new Error(`${pluginId} is not open`);
  }

  async close(pluginId) {
    const tab = this.tabs.get(pluginId);
    if (tab) tab.dispose();
    const i = this.slots.indexOf(pluginId);
    if (i >= 0) await this.clearSlot(i);
    return { plugin: pluginId, closed: !!tab || i >= 0 };
  }

  /** The WebviewViewProvider for slot `i` (0-based). */
  slotProvider(i) {
    return {
      resolveWebviewView: (view) => {
        this.slotViews[i] = view;
        view.webview.html = this.html(view.webview);
        this.wire(view.webview, () => this.slots[i]);
        if (this.slots[i]) view.title = this.windows.get(this.slots[i])?.title || view.title;
        view.onDidDispose(() => { if (this.slotViews[i] === view) this.slotViews[i] = null; });
      },
    };
  }

  // ---- commands ------------------------------------------------------------------------------------------------------------------
  async pickAndOpen() {
    const list = await this.refresh();
    if (!list.length) { vscode.window.showInformationMessage("No Corvin plugin windows are installed. Import one with \"CorvinOS: Import surface...\"."); return; }
    const pick = await vscode.window.showQuickPick(list.map((w) => ({ label: w.title, description: `${w.plugin_id} (${w.origin})`, w })),
      { placeHolder: "Open a Corvin plugin window" });
    if (pick) await this.open(pick.w.plugin_id);
  }

  async shareWindow() {
    const client = this.getClient();
    if (!client) { vscode.window.showInformationMessage("CorvinOS is not connected."); return; }
    const list = await this.refresh();
    const shareable = list.filter((w) => w.content && (w.content.kind === "spec" || w.content.kind === "tool"));
    if (!shareable.length) { vscode.window.showInformationMessage("No shareable windows are installed."); return; }
    const pick = shareable.length === 1 ? { w: shareable[0] }
      : await vscode.window.showQuickPick(shareable.map((w) => ({ label: w.title, description: w.plugin_id, w })), { placeHolder: "Share which window?" });
    if (!pick) return;
    const { name, text } = await client.surfaceExport(pick.w.plugin_id);
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const target = await vscode.window.showSaveDialog({ defaultUri: folder ? vscode.Uri.joinPath(folder, name) : undefined,
      filters: { "Corvin window": ["json"] }, saveLabel: "Share window" });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(text, "utf8"));
    vscode.window.showInformationMessage(`Saved ${path.basename(target.fsPath)} - send it to anyone with CorvinOS; they import it after a preview.`);
    return target;
  }

  /** Preview a file, then install it only on "Install" with the previewed hash. `uri` optional (else a file picker). */
  async importFile(uri, { confirm } = {}) {
    const client = this.getClient();
    if (!client) { vscode.window.showInformationMessage("CorvinOS is not connected."); return null; }
    if (!uri) {
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { "Corvin window": ["json"] }, openLabel: "Preview" });
      if (!picked?.length) return null;
      uri = picked[0];
    }
    const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
    let preview;
    try {
      preview = (await client.surfaceImport(text, "preview")).preview;
    } catch (e) {
      vscode.window.showErrorMessage(`This window cannot be imported: ${e.message}`);
      return null;
    }
    const ok = confirm ? await confirm(preview) : await this.askInstall(preview);
    if (!ok) return null;
    const res = await client.surfaceImport(text, "confirm", preview.sha256);
    await this.refresh();
    await this.open(res.plugin_id).catch(() => {});
    return res;
  }

  async askInstall(p) {
    const lines = [
      `"${p.title}" (${p.plugin_id}) - shows: ${p.content_kind === "tool" ? `the ${p.tool} tool` : p.elements.join(", ")}`,
      ...p.actions.map((a) => `Action "${a.label || a.id}" (${a.kind})${a.template ? `: ${a.template}` : ""}`),
      `Reads from the editor: ${p.context.length ? p.context.join(", ") : "nothing"}. IDE actions: ${p.ide_actions.length ? p.ide_actions.join(", ") : "none"}.`,
      p.update_of ? `Replaces the installed version ${p.update_of}.` : "",
      `sha256 ${p.sha256.slice(0, 16)}...`,
    ].filter(Boolean);
    const pick = await vscode.window.showInformationMessage(`Install this Corvin window?\n\n${lines.join("\n")}`, { modal: true }, "Install");
    return pick === "Install";
  }
}

module.exports = { SurfaceHost, SLOTS, PANEL_TYPE };
