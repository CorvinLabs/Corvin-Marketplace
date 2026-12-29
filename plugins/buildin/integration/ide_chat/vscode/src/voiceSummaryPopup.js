"use strict";
// The Voice Summary popup right above its status bar button (docs/ADR-0040). VS Code gives an extension no way to place a quick input
// or a window there; the one thing it anchors to a status bar button is the button's own hover. So the hover IS the popup: a trusted
// Markdown tooltip with command links, pinned open on a click by workbench.action.showHover (it shows the hover of the focused element,
// and a click focuses the button). A hover holds no text field: a typed question gets VS Code's input line.
const vscode = require("vscode");
const path = require("path");

const ACTION = "corvinos.voiceSummary.popupAction";
const MAX_ANSWER = 700;

/**
 * Text that stays text in Markdown: no link, no icon, no markup. MarkdownString.appendText does the same, but turns every space into a
 * fixed one, and a long answer would then run off in one line.
 */
const plain = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/[\\`*_{}[\]()#+\-.!~|>$]/g, "\\$&").replace(/\s*\n\s*/g, "  \n");

const clock = (sec) => { const s = Math.max(0, Math.round(sec)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/** Play, stop and 10 s jumps for the last spoken clip, through the shared native player. It reports no position: `position` is a clock. */
class ClipTransport {
  constructor({ player, clip, canSeek }) {
    this.player = player;
    this.clip = clip;                 // () => {data, mime} | null
    this.canSeek = canSeek;           // async () => boolean
    this.seekOk = null;               // null: not asked yet
    this.position = 0;
    this.startedAt = 0;
    this.listeners = new Set();
    this.unsubscribe = player.onPlayingChange(({ playing, ended }) => {
      if (playing) this.startedAt = Date.now();
      else this.position = ended ? 0 : this.position + (Date.now() - this.startedAt) / 1000;
      this.changed();
    });
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  changed() { for (const fn of this.listeners) fn(); }

  /** A new clip starts over at 0:00. */
  async reset() {
    this.position = 0;
    const clip = this.clip();
    if (clip) {
      try {
        if (this.seekOk === null) this.seekOk = await this.canSeek();
        if (this.seekOk) this.player.loadSeekable(clip.data, clip.mime);
      } catch { this.seekOk = false; }            // a full or locked temp folder: no jumps, plain play still works
    }
    this.changed();
  }

  async playFrom(sec) {
    const clip = this.clip();
    if (!clip) return;
    this.player.stop();
    this.position = Math.max(0, sec);
    try {
      if (this.seekOk) await this.player.seekTo(this.position, () => {});
      else { this.position = 0; await this.player.play(clip.data, clip.mime, () => {}); }
    } catch { /* a replay is best effort */ }
  }

  now() { return this.position + (this.player.isPlaying() ? (Date.now() - this.startedAt) / 1000 : 0); }
  jump(sec) { return this.playFrom(this.now() + sec); }
  toggle() { if (this.player.isPlaying()) this.player.stop(); else return this.playFrom(this.position); return undefined; }
  dispose() { this.unsubscribe(); this.player.stopSeekable(); }
}

class VoiceSummaryPopup {
  /** @param {{ctl: object, engine: object, transport: ClipTransport, changed: () => void}} deps `changed`: the button must draw itself again */
  constructor({ ctl, engine, transport, changed }) {
    Object.assign(this, { ctl, engine, transport, changed });
    this.recording = false;
    this.note = null;                 // { question, answer } or { error }, and the file it is about
    this.poster = (m) => this.onRecorder(m);
    transport.onChange(() => changed());
  }

  link(icon, label, action, title) {
    const text = [icon && `$(${icon})`, label].filter(Boolean).join(" ");
    return `[${text}](command:${ACTION}?${encodeURIComponent(JSON.stringify([action]))} "${title}")`;
  }

  /** The popup's content. File names and answers go through `plain`: a link in a model's answer must never become a command. */
  render() {
    const md = new vscode.MarkdownString("", true);
    md.isTrusted = { enabledCommands: [ACTION] };
    const target = this.engine.activeTarget();
    md.appendMarkdown("$(megaphone) **Voice Summary**  \n");
    md.appendMarkdown(plain(target ? path.basename(target.filePath) : "Open a file to use it."));
    md.appendMarkdown("\n\n---\n\n");
    if (this.engine.working) md.appendMarkdown(`$(loading~spin) ${this.engine.working}\n\n`);
    else if (this.recording) md.appendMarkdown(`$(record) Listening… ${this.link("check", "Stop and ask", "mic", "Stop recording and ask")}\n\n`);
    else if (target) {
      md.appendMarkdown(`${this.link("play", "**Read a new summary**", "new", "Summarise this file and read it aloud")}\n\n`);
      md.appendMarkdown(`${this.link("mic", "Ask by voice", "mic", "Ask a question about this file")} &nbsp;&nbsp; ${this.link("edit", "Type a question", "type", "Ask a question about this file")}\n\n`);
    }
    if (this.engine.lastClip) {
      const playing = this.transport.player.isPlaying();
      const t = this.transport;
      const row = [
        t.seekOk && this.link("debug-step-back", "10 s", "back", "Back 10 seconds"),
        playing ? this.link("debug-stop", "Stop", "toggle", "Stop") : this.link("unmute", t.position > 0 ? `Continue at ${clock(t.position)}` : "Play again", "toggle", "Play the last clip"),
        t.seekOk && this.link("debug-step-over", "10 s", "forward", "Forward 10 seconds"),
      ].filter(Boolean);
      md.appendMarkdown(`${row.join(" &nbsp;&nbsp; ")}\n\n`);
    }
    const n = this.engine.lengthMinutes();
    md.appendMarkdown(`$(clock) Length: ${n} min &nbsp; ${this.link("remove", "", "shorter", "1 minute shorter")} &nbsp; ${this.link("add", "", "longer", "1 minute longer")}`);
    if (this.note && (!this.note.file || (target && target.filePath === this.note.file))) {
      md.appendMarkdown("\n\n---\n\n");
      if (this.note.error) { md.appendMarkdown("$(warning) "); md.appendMarkdown(plain(this.note.error)); }
      else {
        md.appendMarkdown("$(comment) ");
        md.appendMarkdown(plain(this.note.question));
        md.appendMarkdown("\n\n");
        md.appendMarkdown(plain(this.note.answer.length > MAX_ANSWER ? `${this.note.answer.slice(0, MAX_ANSWER)}…` : this.note.answer));
      }
    }
    return md;
  }

  /**
   * Pins the button's hover open. Only right after a click on the button: the command shows the hover of whatever has the focus.
   * (Focusing the status bar first does not help: that focuses the bar, not the button, and no popup opens.)
   */
  async open() {
    this.changed();
    await vscode.commands.executeCommand("workbench.action.showHover");
  }

  async act(action) {
    switch (action) {
      case "new": return this.work(async () => {
        const clip = this.engine.lastClip;
        const ok = await this.engine.generateForActive({ force: true, speakStandalone: true });
        if (ok && this.engine.lastClip === clip) this.note = { error: "The summary is ready, but it could not be read aloud. Check the voice under CorvinOS > Voice." };
      });
      case "type": {
        const target = this.engine.activeTarget();
        const text = target && await vscode.window.showInputBox({ title: "Voice Summary", prompt: `Ask about ${path.basename(target.filePath)}`, ignoreFocusOut: true });
        return text && text.trim() ? this.ask(text.trim(), target) : undefined;
      }
      case "mic": return this.recording ? this.ctl.standaloneStopRecording(this.poster) : this.startRecording();
      case "toggle": return this.transport.toggle();
      case "back": return this.transport.jump(-10);
      case "forward": return this.transport.jump(10);
      case "shorter": case "longer":
        await this.engine.setLengthMinutes(this.engine.lengthMinutes() + (action === "longer" ? 1 : -1));
        return this.changed();
      default: return undefined;
    }
  }

  async work(fn) {
    if (this.engine.working) return;
    this.note = null;
    try { await fn(); } catch (e) { this.note = { error: String((e && e.message) || e) }; }
    this.changed();
  }

  async startRecording() {
    this.ctl.player.stop();           // never record the own voice
    this.asked = this.engine.activeTarget();
    if (!this.ctl.client) await this.engine.connect();
    await this.ctl.standaloneStartRecording(this.poster);
  }

  ask(question, target) {
    return this.work(async () => {
      const answer = await this.engine.askAbout(target, question, { speak: true });
      this.note = { question, answer, file: target.filePath };
    });
  }

  onRecorder(m) {
    if (m.type === "micTranscript") {
      const text = m.text.trim();
      if (text && this.asked) this.ask(text, this.asked); else this.note = { error: "Nothing was understood." };
    } else if (m.type === "micState") this.recording = !!(m.recording || m.starting);
    else if (m.type === "error") { this.recording = false; this.note = { error: m.message }; }
    this.changed();
  }
}

module.exports = { VoiceSummaryPopup, ClipTransport, ACTION, plain };
