"use strict";
// Wires the Voice Summary core (voiceSummary.js, vscode-free and unit-tested) to the running extension: the active editor, the
// shared CorvinClient/ChatConnection the main chat already authenticates (ctl.client), the sidebar view, and the CodeLens.
const vscode = require("vscode");
const path = require("path");
const {
  PROFILES, DEFAULT_PROFILE, kindOf,
  DEFAULT_LENGTH_MINUTES, MIN_LENGTH_MINUTES, MAX_LENGTH_MINUTES,
  detectKind, isExcluded, cacheKey, buildPrompt, buildQuestionPrompt, parseSections,
  VoiceSummaryCache, VoiceSummarySession,
} = require("./voiceSummary");

/** The profile lives in VS Code's own settings (CONCEPT-0149 Abschnitt 2: "a VS Code user setting"), not in internal state,
 * so it is visible and editable from the Settings UI like any other corvinos.* setting. */
function cfg() { return vscode.workspace.getConfiguration("corvinos"); }

class VoiceSummaryEngine {
  /** @param {{context: import("vscode").ExtensionContext, ctl: object, view: import("./voiceSummaryView").VoiceSummaryViewProvider, lens: import("./voiceSummaryLens").VoiceSummaryLens, loadClient: Function}} opts */
  constructor({ context, ctl, view, lens, loadClient }) {
    this.context = context;
    this.ctl = ctl;
    this.view = view;
    this.lens = lens;
    this.loadClient = loadClient;
    this.cache = new VoiceSummaryCache();
    this.session = null;
    this._generation = 0;
    /** The last spoken clip ({mime, data: Buffer, at: ms}), from whichever caller last went through
     * `postAudio` - lets a standalone-style popup (the quickpick) offer a replay without a second TTS call. */
    this.lastClip = null;
    /** Optional callback, set by whichever standalone popup is currently open, fired every time `postAudio`
     * stores a new `lastClip` - so that popup's own replay row can refresh without polling. At most one
     * popup is ever open through this engine, so a single slot (not a list) is enough; the popup clears it
     * on close. */
    this.onClip = null;
    /** The CorvinOS Markdown panel (decisionView.js): a decision or document rendered there is as good a subject as an open file. */
    this.markdownView = null;
    /** What is being prepared right now ("" when nothing is), and who wants to know when that changes. */
    this.working = "";
    this.onWorking = null;
  }

  async _work(what, fn) {
    this.working = what;
    this.onWorking?.();
    try { return await fn(); } finally { this.working = ""; this.onWorking?.(); }
  }

  profile() {
    const stored = cfg().get("voiceSummary.profile");
    return typeof stored === "string" && PROFILES[stored] ? stored : DEFAULT_PROFILE;
  }

  setProfile(p) {
    if (!PROFILES[p]) return;
    cfg().update("voiceSummary.profile", p, vscode.ConfigurationTarget.Global);
    this.lens.invalidate();
    this.renderActive();
  }

  /** Target length in minutes (user feedback 2026-12-24: "die länge der voice summary soll einstellbar
   * sein... in minuten"), clamped the same way whether it came from Settings or the quickpick's own +/-
   * buttons - an out-of-range or non-numeric stored value falls back to the default rather than reaching
   * the model as something like "about -3 minutes". */
  lengthMinutes() {
    const n = Number(cfg().get("voiceSummary.lengthMinutes"));
    return Number.isFinite(n) ? Math.max(MIN_LENGTH_MINUTES, Math.min(MAX_LENGTH_MINUTES, Math.round(n))) : DEFAULT_LENGTH_MINUTES;
  }

  setLengthMinutes(n) {
    const clamped = Math.max(MIN_LENGTH_MINUTES, Math.min(MAX_LENGTH_MINUTES, Math.round(n)));
    const saved = cfg().update("voiceSummary.lengthMinutes", clamped, vscode.ConfigurationTarget.Global);
    this.lens.invalidate();
    this.renderActive();
    return saved;
  }

  /** The language set under CorvinOS > Voice ("" = none set). */
  language() { return String(vscode.workspace.getConfiguration("corvinos").get("voice.language") || "").trim(); }

  // the language is part of the key: changing the setting never shows a summary written in the old one
  cacheKeyFor({ filePath, profile, content, lengthMinutes }) { return cacheKey({ filePath, profile: `${profile}|${this.language()}`, content, lengthMinutes }); }

  activeTarget() {
    // The file in front - or, while Voice Summary's own tab (or another webview) is the active editor, the file still visible beside
    // it (0.6.62, ADR-0033: Voice Summary is a tab now, not a side-bar view, and opening it makes it the active editor; without this
    // it showed "No file open"). The last file it showed wins among several visible ones.
    // A document rendered in the CorvinOS Markdown panel counts like an open file while it is in front, or was the last one in front.
    const shown = this.markdownView && this.markdownView.document();
    const editor = vscode.window.activeTextEditor;
    if (shown && (shown.active || (!editor && shown.visible && this._lastUri === "panel"))) {
      this._lastUri = "panel";
      return { uri: null, filePath: shown.filePath, content: shown.content, kind: detectKind(shown.filePath, shown.content) };
    }
    const preview = !editor && this._previewed();
    if (preview) return { uri: preview.uri, filePath: preview.uri.fsPath, content: preview.getText(), kind: detectKind(preview.uri.fsPath, preview.getText()) };
    let ed = editor;
    if (!ed || ed.document.uri.scheme !== "file") {
      const visible = (vscode.window.visibleTextEditors || []).filter((e) => e && e.document && e.document.uri.scheme === "file");
      ed = visible.find((e) => this._lastUri && e.document.uri.toString() === this._lastUri) || visible[0] || null;
    }
    if (!ed || ed.document.uri.scheme !== "file") return null;
    this._lastUri = ed.document.uri.toString();
    const filePath = ed.document.uri.fsPath;
    if (isExcluded(filePath)) return null;
    const content = ed.document.getText();
    return { uri: ed.document.uri, filePath, content, kind: detectKind(filePath, content) };
  }

  /** The Markdown file whose built-in VS Code preview is in front, or null. The preview tab names the file only in its label. */
  _previewed() {
    const tab = vscode.window.tabGroups && vscode.window.tabGroups.activeTabGroup && vscode.window.tabGroups.activeTabGroup.activeTab;
    const input = tab && tab.input;
    if (!input) return null;
    const docs = (vscode.workspace.textDocuments || []).filter((d) => d.uri.scheme === "file" && d.languageId === "markdown");
    if (input.uri && input.viewType) return docs.find((d) => d.uri.toString() === input.uri.toString()) || null;
    if (!/markdown\.preview$/.test(input.viewType || "")) return null;
    const named = docs.filter((d) => tab.label.endsWith(path.basename(d.uri.fsPath)));
    return named.length === 1 ? named[0] : null;
  }

  /** Pushes the current state of the active file into the sidebar view, without generating anything. Bumps
   * `_generation` first: the editor has moved on (a file switch, a project switch), so a `generate()` still in
   * flight for whatever was active before must not paint its result over this file once it resolves (it was
   * racing a `generateForActive()` whose target `generate()` already captured by value - switching away and back
   * before it resolves is harmless, see `generate()`'s cache; switching away and never back must not show the
   * wrong file, which is what happened before this guard: onDidChangeActiveTextEditor calls this method, and the
   * stale call's `myGen === this._generation` check used to still pass). */
  renderActive() {
    this._generation++;
    const t = this.activeTarget();
    const profile = this.profile();
    if (!t) { this.view.show({ filePath: null, status: "idle" }); return; }
    const key = this.cacheKeyFor({ filePath: t.filePath, profile, content: t.content, lengthMinutes: this.lengthMinutes() });
    const hit = this.cache.get(key);
    if (hit) this.view.show({ filePath: t.filePath, kind: t.kind, profile, status: "ready", sections: hit.sections });
    else this.view.show({ filePath: t.filePath, kind: t.kind, profile, status: "idle" });
  }

  /** The console connection the chat uses, started here when nothing did yet. */
  async connect() {
    // whenReady() only waits for a connection already under way (ctl.conn): it never starts one. Every OTHER
    // caller in extension.js that hits this same "no client yet" case (e.g. ChatController._newChat's
    // `if (!this.client) return this.init();`) kicks off ctl.init() itself first - Voice Summary never did,
    // so it threw "Not connected to a CorvinOS console" whenever its button/panel was used before the main
    // chat view had ever been opened (and so had never triggered that first connect on its own). E2E
    // verification 2026-12-21 reproduced this exactly: a fresh profile, Voice Summary clicked first, no chat
    // view ever opened - timed out after 15s with that same error.
    if (!this.ctl.client && typeof this.ctl.init === "function") this.ctl.init().catch(() => {});
    await this.ctl.whenReady();
    if (!this.ctl.client) throw new Error("Not connected to a CorvinOS console");
  }

  async _ensureSession() {
    if (this.session) return this.session;
    await this.connect();
    const { ChatConnection } = await this.loadClient();
    this.session = new VoiceSummarySession({ client: this.ctl.client, ChatConnection, title: "Voice Summary",
      mayCreate: () => (typeof this.ctl.confirmRoomForNewChat === "function" ? this.ctl.confirmRoomForNewChat() : true) });
    return this.session;
  }

  /** Generates (or returns the cached) summary for `target` at `profile`; always updates the view and the lens. */
  async generate(target, { force = false } = {}) {
    const profile = this.profile();
    const lengthMinutes = this.lengthMinutes();
    const key = this.cacheKeyFor({ filePath: target.filePath, profile, content: target.content, lengthMinutes });
    if (!force) {
      const hit = this.cache.get(key);
      if (hit) { this.view.show({ filePath: target.filePath, kind: target.kind, profile, status: "ready", sections: hit.sections }); return hit; }
    }
    const { headings } = kindOf(target.kind);
    this.view.show({ filePath: target.filePath, kind: target.kind, profile, status: "loading" });
    const myGen = ++this._generation;
    let text;
    try {
      const session = await this._ensureSession();
      const prompt = buildPrompt({ kind: target.kind, profile, filePath: target.filePath, content: target.content, lengthMinutes, language: this.language() });
      text = await session.ask(prompt);
    } catch (e) {
      // A generation the person has since switched away from (renderActive bumped `_generation`) must not pop an
      // error toast for a file they are no longer looking at - only its OWN view update is guarded here; the
      // rethrow carries `voiceSummaryStale` so generateForActive's showErrorMessage can skip it too.
      const stale = myGen !== this._generation;
      if (!stale) this.view.show({ filePath: target.filePath, kind: target.kind, profile, status: "error", error: String(e && e.message || e) });
      if (e && typeof e === "object") e.voiceSummaryStale = stale;
      throw e;
    }
    const sections = parseSections(text, headings);
    const entry = { sections, raw: text, generatedAt: new Date().toISOString(), profile, kind: target.kind };
    this.cache.set(key, entry);
    this.lens.invalidate();
    if (myGen === this._generation) this.view.show({ filePath: target.filePath, kind: target.kind, profile, status: "ready", sections });
    return entry;
  }

  /** @param {{force?: boolean, speak?: boolean, speakStandalone?: boolean}} opts `speak`: read the (newly generated or
   * cached) summary aloud through the chat's own TTS path (`ctl.speak`) - only audible while the chat view is the one
   * currently resolved. `speakStandalone`: the same text, through `ctl.speakStandalone` instead (native player, no
   * webview dependency) - what the Voice Summary panel's own button uses, since it must not depend on the chat view
   * being open. At most one of the two is meaningful per call. */
  async generateForActive({ force = false, speak = false, speakStandalone = false } = {}) {
    // The master on/off switch (user feedback 2026-12-24: "die voice summary soll auch abschaltbar sein") -
    // every entry point (CodeLens, status bar, chat megaphone, the quickpick's own empty+Enter) calls this one
    // method, so gating it here is the single place that actually turns the feature off, rather than hiding
    // the triggers (which it ALSO does - see the status bar item and the CodeLens provider) and leaving the
    // commands themselves still live underneath.
    if (cfg().get("voiceSummary.enabled") === false) {
      vscode.window.showInformationMessage("Voice Summary is turned off (corvinos.voiceSummary.enabled).");
      return;
    }
    const t = this.activeTarget();
    if (!t) { vscode.window.showInformationMessage("Open a file to generate a Voice Summary."); return; }
    try {
      return await this._work("Preparing the summary…", async () => {
        const entry = await this.generate(t, { force });
        if (entry && entry.raw) {
          if (speak && typeof this.ctl.speak === "function") await this.ctl.speak(entry.raw, Date.now());
          else if (speakStandalone && typeof this.ctl.speakStandalone === "function") {
            const heard = await this.ctl.speakStandalone(entry.raw);
            this.postAudio(heard);
          }
        }
        return entry;
      });
    } catch (e) { if (!(e && e.voiceSummaryStale)) vscode.window.showErrorMessage(`Voice Summary: ${String(e && e.message || e)}`); }
  }

  /** Forwards a spoken clip to the view's thin replay player (user feedback 2026-12-21: "wenn die Voice Summary
   * fertig ist soll ein kleiner Mediaplayer... aufgehen, damit User sich die Voice Summary nochmal anhören
   * können") and stashes it as `lastClip` for a standalone popup's own replay row (user feedback 2026-12-23: same
   * request for the quickpick style, which has no webview to show the view's player in) - `heard` is exactly what
   * ctl.speakStandalone already fetched for the one-time native playback, so this costs no second TTS call in
   * either case. Silently does nothing without a clip (speak was off, or it failed) - `lastClip`/`onClip` are
   * then left untouched, so a popup's replay row keeps showing whatever it last had. */
  postAudio(heard) {
    if (!heard || !heard.data) return;
    this.lastClip = { mime: heard.mime, data: heard.data, at: Date.now() };
    this.onClip?.(this.lastClip);
    this.view.post({ type: "audio", mime: heard.mime, base64: Buffer.from(heard.data).toString("base64") });
  }

  /** A follow-up question about `target`, on the same hidden session as its summary (Abschnitt 6's embedded mini chat). Never
   * cached. `speak`: read the answer aloud via `ctl.speakStandalone` (fire-and-forget - the text answer is what the caller
   * awaits; the spoken read-out runs alongside it, not before it). */
  async askAbout(target, question, { speak = false } = {}) {
    const prompt = buildQuestionPrompt({ kind: target.kind, filePath: target.filePath, content: target.content, question, language: this.language() });
    const answer = await this._work("Answering…", async () => (await this._ensureSession()).ask(prompt));
    if (speak && answer && typeof this.ctl.speakStandalone === "function") {
      this.ctl.speakStandalone(answer).then((heard) => this.postAudio(heard)).catch(() => {});
    }
    return answer;
  }

  async askAboutActive(question, opts) {
    if (cfg().get("voiceSummary.enabled") === false) throw Object.assign(new Error("Voice Summary is turned off (corvinos.voiceSummary.enabled)."), { voiceSummaryDisabled: true });
    const t = this.activeTarget();
    if (!t) throw new Error("Open a file to ask about it.");
    return this.askAbout(t, question, opts);
  }

  async dispose() { if (this.session) await this.session.dispose(); }
}

module.exports = { VoiceSummaryEngine, PROFILES };
