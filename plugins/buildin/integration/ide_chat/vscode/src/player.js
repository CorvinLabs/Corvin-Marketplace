"use strict";
// Plays a voice summary OUTSIDE the webview. A webview may not start audio before the person has clicked into it
// (autoplay policy); a player process on the machine may. Used when the webview refused, and for the first greeting.
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const EXT = { "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg" };
// `startSec` seeks via ffplay's own `-ss` (must precede the input, which here is the last positional arg) -
// the only backend below with a CLI seek flag at all; every other one (afplay/mpg123/paplay/aplay, the
// Windows PowerShell path) has none, so `seekTo()` refuses to use them rather than silently ignoring the offset.
const ffplay = (f, startSec = 0) => ["ffplay", [...(startSec > 0 ? ["-ss", String(startSec)] : []), "-nodisp", "-autoexit", "-loglevel", "error", f]];

/** The commands that can play this kind of file here, best first. */
function commands(platform, ext, file) {
  if (platform === "win32") {
    const list = [ffplay(file)];
    if (ext !== "ogg") {                       // Windows' own player has no Ogg/Opus decoder
      // The path travels in an environment variable, never inside the script text.
      const ps = "Add-Type -AssemblyName PresentationCore; $p = New-Object System.Windows.Media.MediaPlayer;"
        + " $p.Open([Uri]$env:CORVIN_AUDIO);"
        + " for ($i = 0; -not $p.NaturalDuration.HasTimeSpan -and $i -lt 100; $i++) { Start-Sleep -Milliseconds 50 };"
        + " if (-not $p.NaturalDuration.HasTimeSpan) { exit 1 }; $p.Play();"
        + " Start-Sleep -Milliseconds ([int]$p.NaturalDuration.TimeSpan.TotalMilliseconds + 300); $p.Close()";
      list.push(["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps]]);
    }
    return list;
  }
  if (platform === "darwin") return [...(ext === "ogg" ? [] : [["afplay", [file]]]), ffplay(file)];
  return [ffplay(file), ...(ext === "mp3" ? [["mpg123", ["-q", file]]] : [["paplay", [file]]]), ...(ext === "wav" ? [["aplay", ["-q", file]]] : [])];
}

class Player {
  constructor({ platform = process.platform, spawn = cp.spawn } = {}) {
    this.platform = platform;
    this.spawn = spawn;
    this.child = null;
    this.gen = 0;
    this._playing = false;
    /** Every actual playing/not-playing transition (never redundantly, and never on every `stop()` call -
     * most of those no-op because nothing was running) - e.g. a status bar item animating "something is being
     * read aloud right now" AND a popup's own play/stop icon both subscribe here instead of each tracking
     * (and risking drifting out of sync with) their own copy of "is the shared native player currently busy".
     * Several listeners at once, since the status bar item is always subscribed while a popup may be too. */
    this._listeners = new Set();
    this._seekDir = null;
    this._seekFile = null;
  }

  isPlaying() { return this._playing; }

  /** Returns an unsubscribe function. `fn({ playing, ended })` on every transition; `ended`: it played to the end, nobody stopped it. */
  onPlayingChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }

  _setPlaying(playing, ended = false) {
    if (this._playing === playing) return;
    this._playing = playing;
    for (const fn of this._listeners) { try { fn({ playing, ended }); } catch { /* a listener's own bug, not ours */ } }
  }

  stop() {
    this.gen++;
    if (this.child) { try { this.child.kill(); } catch { /* gone */ } this.child = null; }
    this._setPlaying(false);
  }

  /**
   * Plays the bytes. `onStart` is called once a player is running; the promise resolves to true when it played to the end
   * (or was stopped after starting) and false when no player on this machine could play it.
   */
  async play(data, mime, onStart) {
    this.stop();
    const gen = this.gen;
    const ext = EXT[String(mime).split(";")[0].trim()];
    if (!ext || !data?.length) return false;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvinos-play-"));
    try {
      const file = path.join(dir, `summary.${ext}`);
      fs.writeFileSync(file, data);
      for (const [bin, args] of commands(this.platform, ext, file)) {
        if (gen !== this.gen) return true;      // stopped or replaced: not a failure
        const ok = await this.run(bin, args, file, onStart);
        if (ok || gen !== this.gen) return true;
      }
      return false;
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* still open: the OS cleans temp */ }
    }
  }

  /** Writes `data` to a fresh temp file kept around for repeated offset-restarts, replacing whatever a prior
   * call left on disk (CONCEPT-0149, user feedback 2026-12-24: "vor und zurück spulen" for the quickpick
   * popup's replay row). Does not start playback - call `seekTo()` for that. False (nothing to play) if `mime`
   * isn't a known extension. */
  loadSeekable(data, mime) {
    this._cleanupSeekable();
    const ext = EXT[String(mime).split(";")[0].trim()];
    if (!ext || !data?.length) return false;
    this._seekDir = fs.mkdtempSync(path.join(os.tmpdir(), "corvinos-seek-"));
    this._seekFile = path.join(this._seekDir, `summary.${ext}`);
    fs.writeFileSync(this._seekFile, data);
    return true;
  }

  /** Plays the file `loadSeekable` prepared, starting `startSec` seconds in, through ffplay - the only backend
   * here with a start-offset flag at all. Caller must have confirmed ffplay can even be spawned here first
   * (`ffplayAvailable()`) before offering seek controls - this does not fall back to anything else, because
   * every fallback binary would just silently restart from 0 instead of actually seeking. */
  async seekTo(startSec, onStart) {
    this.stop();
    if (!this._seekFile) return false;
    const gen = this.gen;
    const [bin, args] = ffplay(this._seekFile, Math.max(0, startSec));
    if (gen !== this.gen) return true;
    return this.run(bin, args, this._seekFile, onStart);
  }

  /** Stops playback and deletes the temp file `loadSeekable` kept around. Safe to call even when nothing was
   * ever made seekable - the quickpick popup calls this unconditionally on close. */
  stopSeekable() {
    this.stop();
    this._cleanupSeekable();
  }

  _cleanupSeekable() {
    if (this._seekDir) { try { fs.rmSync(this._seekDir, { recursive: true, force: true }); } catch { /* still open: the OS cleans temp */ } }
    this._seekDir = null;
    this._seekFile = null;
  }

  run(bin, args, file, onStart) {
    return new Promise((resolve) => {
      let child;
      try {
        child = this.spawn(bin, args, { stdio: "ignore", windowsHide: true, env: { ...process.env, CORVIN_AUDIO: file } });
      } catch { resolve(false); return; }
      this.child = child;
      child.once("spawn", () => { this._setPlaying(true); onStart?.(); });
      // A post-spawn "error" (the process could not be killed, a stdio failure) is not guaranteed to also fire
      // "exit" - without this, `_playing`/`this.child` would stay stuck reporting "still playing" forever, which
      // every `onPlayingChange` subscriber (a status-bar indicator, the Voice Summary quickpick's play/stop icon)
      // would show as speech that never ends.
      child.once("error", () => { if (this.child === child) { this.child = null; this._setPlaying(false); } resolve(false); });
      child.once("exit", (code) => { if (this.child === child) { this.child = null; this._setPlaying(false, code === 0); } resolve(code === 0); });
    });
  }
}

/** Cheap, cached (process-lifetime) probe for whether `ffplay` can be spawned here at all - the only backend
 * `seekTo()` uses, so a caller (the quickpick's replay row) can decide whether to even show seek buttons
 * instead of offering ones that would silently do nothing on a machine without ffplay installed. */
let _ffplayProbe = null;
function ffplayAvailable(spawn = cp.spawn) {
  if (!_ffplayProbe) {
    _ffplayProbe = new Promise((resolve) => {
      let child;
      try { child = spawn("ffplay", ["-version"], { stdio: "ignore" }); } catch { resolve(false); return; }
      child.once("error", () => resolve(false));
      child.once("exit", (code) => resolve(code === 0));
    });
  }
  return _ffplayProbe;
}

module.exports = { Player, commands, ffplayAvailable };
