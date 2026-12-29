"use strict";
// The Voice Summary sidebar view (CONCEPT-0149): shows the active file's didactic summary, a profile picker, and underneath it a
// collapsed-by-default question field. Modelled on DecisionViewProvider (decisionView.js): the host pushes state, the webview never
// fetches anything itself.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

class VoiceSummaryViewProvider {
  constructor(context) {
    this.context = context;
    this.view = null;
    this.engine = null; // set by activate(): { generate(uri), profile, setProfile, askAboutActive(question) } from extension.js
    this.pending = null;
  }

  html() {
    const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
    const tpl = fs.readFileSync(path.join(this.context.extensionPath, "media", "voiceSummary.html"), "utf8");
    return tpl.split("{{NONCE}}").join(nonce);
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.html = this.html();
    view.webview.onDidReceiveMessage((m) => { this.onMessage(m).catch(() => {}); });
    view.onDidDispose(() => { if (this.view === view) this.view = null; });
  }

  // the view and, once detached into a window of its own (ownWindow.detachable, ADR-0023), its panel
  post(msg) { for (const s of [this.view, this.panel]) if (s) s.webview.postMessage(msg); }

  /** { filePath, kind, profile, status: "idle"|"loading"|"ready"|"stale"|"error", sections?, error? } */
  show(state) {
    this.pending = { type: "state", ...state };
    this.post(this.pending);
  }

  /** The recorder knows its owner by this function: start and stop must pass the same one, or the stop is ignored. */
  micPoster() { return (this._micPoster ||= (msg) => this.post(msg)); }

  async onMessage(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "ready") { if (this.pending) this.post(this.pending); return; }
    if (m.type === "setProfile" && this.engine && typeof m.profile === "string") { this.engine.setProfile(m.profile); return; }
    // speakStandalone (native player, no webview round-trip): the panel's own button must autoplay regardless of
    // whether the chat view happens to be the currently resolved one (it usually isn't, while this panel is open).
    if (m.type === "generate" && this.engine) { await this.engine.generateForActive({ force: !!m.force, speakStandalone: true }); return; }
    // Voice input for the embedded mini chat (user feedback 2026-12-21): the same recording pipeline the main chat's
    // mic button uses, but reporting here instead - see ChatController.standaloneStartRecording/standaloneStopRecording.
    if (m.type === "micStart" && this.engine) { await this.engine.ctl.standaloneStartRecording(this.micPoster()); return; }
    if (m.type === "micStop" && this.engine) { await this.engine.ctl.standaloneStopRecording(this.micPoster()); return; }
    if (m.type === "ask" && typeof m.text === "string" && m.text.trim() && this.engine) {
      // The embedded mini chat (CONCEPT-0149 Abschnitt 6): answered right here, on the same hidden session as the file's
      // summary, instead of handing off to the main chat view. `token` just lets the webview match a reply to its request
      // if more than one is ever in flight (there is no queueing here - each call is its own turn).
      const question = m.text.trim();
      const token = m.token;
      try {
        const answer = await this.engine.askAboutActive(question, { speak: true });
        this.post({ type: "qaAnswer", token, question, answer });
      } catch (e) {
        this.post({ type: "qaAnswer", token, question, error: String(e && e.message || e) });
      }
    }
  }
}

module.exports = { VoiceSummaryViewProvider };
