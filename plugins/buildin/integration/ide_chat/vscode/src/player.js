"use strict";
// Plays a voice summary OUTSIDE the webview. A webview may not start audio before the person has clicked into it
// (autoplay policy); a player process on the machine may. Used when the webview refused, and for the first greeting.
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const EXT = { "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg" };
const ffplay = (f) => ["ffplay", ["-nodisp", "-autoexit", "-loglevel", "error", f]];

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
  }

  stop() {
    this.gen++;
    if (this.child) { try { this.child.kill(); } catch { /* gone */ } this.child = null; }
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

  run(bin, args, file, onStart) {
    return new Promise((resolve) => {
      let child;
      try {
        child = this.spawn(bin, args, { stdio: "ignore", windowsHide: true, env: { ...process.env, CORVIN_AUDIO: file } });
      } catch { resolve(false); return; }
      this.child = child;
      child.once("spawn", () => onStart?.());
      child.once("error", () => resolve(false));
      child.once("exit", (code) => { if (this.child === child) this.child = null; resolve(code === 0); });
    });
  }
}

module.exports = { Player, commands };
