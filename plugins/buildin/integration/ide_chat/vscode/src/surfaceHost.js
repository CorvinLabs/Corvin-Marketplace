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
/** How long the host waits for a window page to confirm an element operation (ADR-2367). */
const CONTROL_WAIT_MS = 5000;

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
    this.pending = new Map();    // element operations waiting for the page's confirmation (ADR-2367)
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
    // Read again after every answer: tell the lists only when something differs.
    const signature = JSON.stringify([[...this.windows.values()], this.slots]);
    if (signature !== this.signature) { this.signature = signature; this.changed(); }
    return [...this.windows.values()];
  }

  wire(webview, getPluginId) {
    webview.onDidReceiveMessage((m) => { this.onMessage(webview, getPluginId(), m).catch((e) => webview.postMessage({ type: "error", message: e.message })); });
  }

  /** A window's action, from a click or from Corvin's `surface.press`: the console audits first, records a learning run, answers. */
  async runAction(webview, pluginId, action, values, { quiet = false } = {}) {
    const client = this.getClient();
    if (!client) { webview.postMessage({ type: "offline" }); throw new Error("CorvinOS is not connected"); }
    try {
      // only the inputs the action declares: a window may hold more fields than one action takes (the console refuses the rest)
      const decl = ((this.windows.get(pluginId) || {}).actions || []).find((a) => a.id === action);
      const wanted = decl && decl.inputs ? Object.keys(decl.inputs) : null;
      const sent = wanted && values && typeof values === "object" ? Object.fromEntries(Object.entries(values).filter(([k]) => wanted.includes(k))) : values;
      const r = await client.surfaceInvoke(pluginId, String(action || ""), sent);
      const prompt = r.kind === "chat_prompt" && typeof r.prompt === "string";
      // into the chat's input box - sending stays with the person. Corvin's press (quiet): no focus, a draft is never overwritten.
      if (prompt && this.chat) await (quiet && typeof this.chat.prefillQuietly === "function" ? this.chat.prefillQuietly(r.prompt) : this.chat.reveal(r.prompt));
      webview.postMessage({ type: "invokeResult", ok: true, kind: r.kind, run_id: r.run_id, learning_skill: r.learning_skill });
      return { kind: r.kind, run_id: r.run_id, prompt_in_chat_box: prompt };
    } catch (e) {
      webview.postMessage({ type: "invokeResult", ok: false, error: e.message });
      throw e;
    }
  }

  // ---- element control by the agent (ADR-2367) ---------------------------------------------------------------------------------
  /** The window's current declaration as a short hash: an element address is only valid for the declaration it was read from. */
  revOf(w) {
    const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(",")}]`
      : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v));
    // the origin counts too: a relist that turns a window from builtin into community invalidates what was read (review finding 9)
    return crypto.createHash("sha256").update(canon({ content: w.content, actions: w.actions || [], origin: w.origin || "community" })).digest("hex").slice(0, 16);
  }

  /** The webview of an OPEN window (a tab, a side-bar slot), or null. */
  pageOf(pluginId) {
    const tab = this.tabs.get(pluginId);
    if (tab) return tab.webview;
    const i = this.slots.indexOf(pluginId);
    return i >= 0 && this.slotViews[i] ? this.slotViews[i].webview : null;
  }

  /** One request to the window's page; the answer is what the page really did. No answer in time: not applied. */
  ask(webview, op, args) {
    const id = crypto.randomBytes(8).toString("hex");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("the window did not confirm in time: nothing is known to have changed")); }, CONTROL_WAIT_MS);
      this.pending.set(id, { resolve, reject, timer });
      webview.postMessage({ type: "control", id, op, args });
    });
  }

  /**
   * The checks before anything is asked or done: an open spec/tool window of this tenant that its author left open to Corvin, and - for
   * a change - the same declaration (`rev`) the agent read. Returns { w, page, rev }.
   */
  async target(pluginId, args, { change }) {
    if (typeof pluginId !== "string" || !pluginId) throw new Error("plugin must name a plugin window");
    if (!this.windows.has(pluginId)) await this.refresh();
    const w = this.windows.get(pluginId);
    if (!w) throw new Error(`no plugin window ${JSON.stringify(pluginId.slice(0, 80))} (only plugin windows can be controlled; the chat, the rating and dialogs never)`);
    const kind = w.content && w.content.kind;
    if (kind !== "spec" && kind !== "tool") throw new Error(`a ${kind || "unknown"} window cannot be controlled (only declared spec and tool windows)`);
    if (w.agent_control === false) throw new Error(`the window "${w.title}" is not open to Corvin (its author excluded it)`);
    const page = this.pageOf(pluginId);
    if (!page) throw new Error(`the window "${w.title}" is not open: surface.open it first`);
    const rev = this.revOf(w);
    if (change && args.rev !== rev) throw new Error("the window changed since it was read (rev): read it again");
    return { w, page, rev };
  }

  /** `surface.read`: the declared elements and the rev to address them with. */
  async controlRead(pluginId) {
    const { w, page, rev } = await this.target(pluginId, {}, { change: false });
    const snap = await this.ask(page, "read", {});
    return { plugin: pluginId, title: w.title, origin: w.origin || "community", rev, elements: snap.elements };
  }

  /** Before the question: what exactly would happen, checked against the page's declared elements. */
  async controlPlan(pluginId, op, args) {
    const { w, page } = await this.target(pluginId, args, { change: true });
    const snap = await this.ask(page, "read", {});
    const els = snap.elements || [];
    const name = op === "press" ? args.action : args.element;
    const el = els.find((e) => (op === "press" ? e.type === "button" && e.action === name : e.id === name && e.type === (op === "fill" ? "field" : "tool")));
    if (!el) throw new Error(`no ${op === "press" ? "button for the action" : op === "fill" ? "field" : "tool element"} "${String(name).slice(0, 60)}" in "${w.title}"`);
    if (!el.controllable) throw new Error(`"${el.label}" in "${w.title}" is not open to Corvin`);
    if (op === "tool" && !(el.ops || []).some((o) => o.op === args.op)) throw new Error(`the tool offers ${(el.ops || []).map((o) => o.op).join(", ")}`);
    return { w, el, snap };
  }

  /** The agent's operation, after the person allowed it. */
  async control(pluginId, op, args, { quiet = false } = {}) {
    const { page } = await this.target(pluginId, args, { change: op !== "tool" || args.op !== "get" });
    const out = await this.ask(page, op, args);
    if (op !== "press") return out;
    const run = await this.runAction(page, pluginId, out.action, out.values, { quiet });        // exactly the path of a click
    return { action: out.action, ...run };
  }

  async onMessage(webview, pluginId, m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "ready") {
      const w = this.windows.get(pluginId);
      if (w) webview.postMessage({ type: "surface", window: w });
      return;
    }
    if (["openAt", "openRef", "openLink", "revealPath"].includes(m.type)) { if (this.chat && this.chat.followLink) await this.chat.followLink(m); return; }
    if (m.type === "controlResult" && typeof m.id === "string") {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.result || {}); else p.reject(new Error(String(m.error || "the window refused")));
      return;
    }
    const client = this.getClient();
    if (!client) { webview.postMessage({ type: "offline" }); return; }
    if (m.type === "invoke" && m.plugin === pluginId) {
      await this.runAction(webview, pluginId, m.action, m.values).catch(() => {});
    } else if (m.type === "rate" && m.plugin === pluginId && m.run_id && m.skill) {
      try { await client.rateRun(m.skill, m.rating, m.run_id); } catch (e) { webview.postMessage({ type: "error", message: e.message }); }
    }
  }

  /** Open a window at a place it declared (default: its default place). Returns where it went. */
  async open(pluginId, place) {
    if (!this.windows.has(pluginId)) await this.refresh();
    const w = this.windows.get(pluginId);
    if (!w) throw new Error(`no plugin window ${pluginId}`);
    // opened without a place: a window of its own only when the person chose that (corvinos.windows.openIn, not the default - see
    // ownWindow.openIn()), else the place the window declared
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
      p.agent_control === false ? "Corvin may not operate its fields and buttons." : "Corvin may operate its fields and buttons; each change is asked here first.",
      p.update_of ? `Replaces the installed version ${p.update_of}.` : "",
      `sha256 ${p.sha256.slice(0, 16)}...`,
    ].filter(Boolean);
    const pick = await vscode.window.showInformationMessage(`Install this Corvin window?\n\n${lines.join("\n")}`, { modal: true }, "Install");
    return pick === "Install";
  }
}

module.exports = { SurfaceHost, SLOTS, PANEL_TYPE };
