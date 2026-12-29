// Microphone recording for the VS Code host. VS Code webviews cannot open the
// microphone, so the extension host records with a system tool (arecord on
// Linux, ffmpeg elsewhere) into a temporary WAV file. No shell is involved.
"use strict";
const { spawn, execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

function which(bin) {
  const exts = process.platform === "win32" ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, bin + ext.toLowerCase());
      const q = path.join(dir, bin + ext);
      for (const c of [p, q]) {
        try {
          fs.accessSync(c, fs.constants.X_OK);
          if (fs.statSync(c).isFile()) return c;
        } catch { /* not here */ }
      }
    }
  }
  return null;
}

/** The ffmpeg CorvinOS itself ships (the imageio-ffmpeg wheel): a fresh Windows or macOS has none on PATH. */
function bundledFfmpeg(roots, home = os.homedir(), env = process.env) {
  const all = [...roots, path.join(home, "CorvinOS"),
    path.join(env.APPDATA || path.join(home, ".local", "share"), "uv", "tools", "corvinos")].filter(Boolean);
  const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  for (const root of all) {
    for (const env_ of [path.join(root, ".venv"), root]) {
      const libs = [path.join(env_, "Lib"), ...ls(path.join(env_, "lib")).filter((n) => n.startsWith("python")).map((n) => path.join(env_, "lib", n))];
      for (const lib of libs) {
        const dir = path.join(lib, "site-packages", "imageio_ffmpeg", "binaries");
        const exe = ls(dir).find((n) => /^ffmpeg[\w.-]*?(\.exe)?$/i.test(n) && !/\.(md|py)$/i.test(n));
        if (exe) return path.join(dir, exe);
      }
    }
  }
  return null;
}

/** On a shared machine the port may belong to somebody else's console: only a program of this user or of the system, which nobody else can
 *  write, is started on its word. (Windows: no owner to read; the file rights of the profile folder apply.) */
function ownFile(file, uid = process.getuid ? process.getuid() : null) {
  try {
    const st = fs.statSync(file);
    return st.isFile() && (uid === null || ((st.uid === uid || st.uid === 0) && !(st.mode & 0o002)));
  } catch { return false; }
}

/** The ffmpeg to record with: one on PATH, else the one the running console names (`hint`, its /voice/status; CorvinOS can be installed
 *  anywhere), else a CorvinOS install in one of the known places. Only a file that is called ffmpeg is ever taken from the console. */
function findFfmpeg(roots = [], hint = "") {
  const named = typeof hint === "string" && path.isAbsolute(hint) && /^ffmpeg[\w.-]*$/i.test(path.basename(hint)) && ownFile(hint) ? hint : null;
  return which("ffmpeg") || named || bundledFfmpeg(roots);
}

// Asking Windows for the microphones takes about half a second: the first words of a person who speaks at once would be lost. The answer is
// kept, used at once and looked up again behind the recording; a device that is gone is noticed by the failing start, which looks again.
const DEVICE_FRESH_MS = 30_000;
let device_ = { ffmpeg: "", name: null, at: 0, asking: null };
function forgetDevice() { device_ = { ffmpeg: "", name: null, at: 0, asking: null }; }
function windowsAudioDevice(ffmpeg, ask = askWindowsAudioDevice) {
  if (device_.ffmpeg !== ffmpeg) device_ = { ffmpeg, name: null, at: 0, asking: null };
  const d = device_;
  if (!d.asking && (!d.name || Date.now() - d.at > DEVICE_FRESH_MS)) {
    d.asking = ask(ffmpeg).then((name) => { d.name = name; d.at = Date.now(); return name; }).finally(() => { d.asking = null; });
  }
  return d.name ? Promise.resolve(d.name) : d.asking ?? Promise.resolve(null);
}
function askWindowsAudioDevice(ffmpeg) {
  return new Promise((resolve) => {
    execFile(ffmpeg, ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"], { timeout: 8000, windowsHide: true }, (_e, _o, stderr) => {
      const m = /"([^"]+)"\s*\(audio\)/.exec(String(stderr || ""));
      resolve(m ? m[1] : null);
    });
  });
}

/** Returns a recorder spec or null when no tool is available. */
async function detect(device, roots = [], hint = "") {
  const dev = typeof device === "string" ? device.trim() : "";
  if (process.platform === "linux") {
    const arecord = which("arecord");
    if (arecord && !dev) {
      return { bin: arecord, args: (f, s) => ["-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "-d", String(s), "-t", "wav", f], stop: "SIGINT" };
    }
    const ffmpeg = findFfmpeg(roots, hint);
    if (ffmpeg) {
      return { bin: ffmpeg, args: (f, s) => ["-hide_banner", "-loglevel", "error", "-f", "pulse", "-i", dev || "default", "-t", String(s), "-ac", "1", "-ar", "16000", "-y", f], stop: "q" };
    }
    if (arecord) {
      return { bin: arecord, args: (f, s) => ["-q", "-D", dev, "-f", "S16_LE", "-r", "16000", "-c", "1", "-d", String(s), "-t", "wav", f], stop: "SIGINT" };
    }
    return null;
  }
  const ffmpeg = findFfmpeg(roots, hint);
  if (!ffmpeg) return null;
  if (process.platform === "darwin") {
    return { bin: ffmpeg, args: (f, s) => ["-hide_banner", "-loglevel", "error", "-f", "avfoundation", "-i", `:${dev || "0"}`, "-t", String(s), "-ac", "1", "-ar", "16000", "-y", f], stop: "q" };
  }
  if (process.platform === "win32") {
    const name = dev || (await windowsAudioDevice(ffmpeg));
    if (!name) return null;
    return { bin: ffmpeg, args: (f, s) => ["-hide_banner", "-loglevel", "error", "-f", "dshow", "-i", `audio=${name}`, "-t", String(s), "-ac", "1", "-ar", "16000", "-y", f], stop: "q" };
  }
  return null;
}

class Recorder {
  constructor() {
    this._claimed = false;
    this._abort = false;
    this.proc = null;
    this.dir = null;
    this.file = null;
    this._done = null;
    this._stopPromise = null;
  }

  // Busy from the first moment of start(): detecting the recorder can take seconds (Windows), and a
  // second start in that window would launch a second, hidden recording.
  get active() { return !!this.proc || this._claimed; }

  /** Starts recording; `onAutoStop` fires when the time limit ends the recording. */
  async start({ device, roots, ffmpeg, maxSeconds = 120, onAutoStop } = {}) {
    if (this.proc || this._claimed) throw new Error("Already recording");
    this._claimed = true;
    this._abort = false;
    try {
      await this._start({ device, roots, ffmpeg, maxSeconds, onAutoStop });
    } finally {
      this._claimed = false;
    }
  }

  /** True while start() is still looking for a recorder (no process yet). */
  get starting() { return this._claimed && !this.proc; }

  /** Stop or close during detection: the recording is never started. */
  cancelStart() {
    if (this._claimed && !this.proc) this._abort = true;
  }

  async _start(opts) {
    try {
      await this._record(opts);
    } catch (e) {
      // a remembered microphone that is gone (a headset unplugged): look again, once
      if (process.platform !== "win32" || !e.recorderFailed || (typeof opts.device === "string" && opts.device.trim())) throw e;
      forgetDevice();
      await this._record(opts);
    }
  }

  async _record({ device, roots, ffmpeg, maxSeconds, onAutoStop }) {
    const spec = await detect(device, roots, ffmpeg);
    if (this._abort) {
      this._abort = false;
      throw new Error("Recording cancelled.");
    }
    if (!spec) {
      throw new Error(process.platform === "linux"
        ? "No recorder found. Install alsa-utils (arecord) or ffmpeg."
        : "No recorder found. Install ffmpeg and make sure it is on PATH.");
    }
    const secs = Math.max(1, Math.min(600, Math.floor(Number(maxSeconds) || 120)));
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvinos-voice-"));
    this.file = path.join(this.dir, "speech.wav");
    this.spec = spec;
    let stderr = "";
    const proc = spawn(spec.bin, spec.args(this.file, secs), { stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
    proc.stderr.on("data", (d) => { if (stderr.length < 4000) stderr += d; });
    this.proc = proc;
    this._userStop = false;
    this._starting = true;
    this._done = new Promise((resolve) => {
      proc.on("error", (e) => resolve({ error: e }));
      proc.on("exit", (code) => resolve({ code, stderr }));
    });
    this._done.then(() => {
      if (this.proc === proc && !this._userStop && !this._starting) onAutoStop?.();
    });
    // A tool that fails at once (no device, no permission) is reported here.
    const early = await Promise.race([this._done, new Promise((r) => setTimeout(() => r(null), 400))]);
    this._starting = false;
    // An exit caused by the user's own stop is not a start failure; stop() owns that result.
    if (early && this._userStop) return;
    if (early) {
      this.proc = null;
      this._cleanup();
      const why = early.error ? early.error.message : (early.stderr || `exit ${early.code}`).trim().split("\n").pop();
      throw Object.assign(new Error(`Recording could not start: ${why}`), { recorderFailed: true });
    }
  }

  /** Stops recording and returns {data: Buffer, mime}. Two overlapping calls (a double click, a button and a
   * shortcut firing together) share one stop instead of each reading/removing the same temp file - the second
   * one in used to find it already gone (removed by the first's cleanup) and throw a wrong "empty recording". */
  stop() {
    if (this._stopPromise) return this._stopPromise;
    this._stopPromise = this._stopOnce().finally(() => { this._stopPromise = null; });
    return this._stopPromise;
  }

  async _stopOnce() {
    const proc = this.proc;
    const file = this.file;                                // a dispose() during the wait clears the field
    if (!proc) throw new Error("Not recording");
    const requested = proc.exitCode === null && proc.signalCode === null;
    this._userStop = true;
    if (proc.exitCode === null) {
      if (this.spec.stop === "q") {
        try { proc.stdin.write("q"); proc.stdin.end(); } catch { /* exited */ }
      } else {
        proc.kill("SIGINT");
      }
    }
    const killer = setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* gone */ } }, 4000);
    const result = await this._done;
    clearTimeout(killer);
    this.proc = null;
    // A recorder that failed on its own (no stop requested, non-zero exit) reports its own error.
    const failure = !requested && result && (result.error || result.code)
      ? (result.error ? result.error.message : String(result.stderr || `exit ${result.code}`).trim().split("\n").pop())
      : null;
    try {
      const data = fs.readFileSync(file);
      if (data.length < 2000) throw new Error(failure ? `Recording failed: ${failure}` : "The recording is empty. Check the microphone.");
      return { data, mime: "audio/wav" };
    } catch (e) {
      if (e.code === "ENOENT") throw new Error(failure ? `Recording failed: ${failure}` : "The recording is empty. Check the microphone.");
      throw e;
    } finally {
      this._cleanup();
    }
  }

  dispose() {
    this.cancelStart();
    if (this.proc) {
      this._userStop = true;
      try { this.proc.kill("SIGKILL"); } catch { /* gone */ }
      this.proc = null;
    }
    this._cleanup();
  }

  _cleanup() {
    if (this.dir) {
      const dir = this.dir;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // SIGKILL (dispose(), or stop()'s 4s watchdog) does not wait for the OS to release the WAV file's handle,
        // which on Windows can make this rmSync lose the race and leave the temp dir behind; one retry shortly
        // after is enough in practice and is not worth blocking cleanup on.
        const t = setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }, 500);
        t.unref?.();
      }
    }
    this.dir = null;
    this.file = null;
  }
}

module.exports = { Recorder, detect, which, windowsAudioDevice, forgetDevice, findFfmpeg, bundledFfmpeg };
