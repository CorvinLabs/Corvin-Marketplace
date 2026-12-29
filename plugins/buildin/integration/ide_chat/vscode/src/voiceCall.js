"use strict";
// Voice call of one chat (main or side chat): the microphone streams to CorvinOS's local engine (CorvinOS voice_call.py),
// answers are played by a player process. A webview gets no microphone, so both run here. No echo cancellation on this
// side: the microphone is not sent while Corvin speaks (half duplex).
const cp = require("node:child_process");
const { which, findFfmpeg, windowsAudioDevice } = require("./recorder");
const { Player } = require("./player");

const ECHO_TAIL_MS = 400;

/** Command that writes raw PCM16 mono 16 kHz to stdout, or null when this machine has no recorder. */
async function captureSpec({ device, roots = [], ffmpeg = "", platform = process.platform } = {}) {
  const dev = typeof device === "string" ? device.trim() : "";
  if (platform === "linux") {
    const arecord = which("arecord");
    if (arecord) return { bin: arecord, args: ["-q", ...(dev ? ["-D", dev] : []), "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1"] };
  }
  const bin = findFfmpeg(roots, ffmpeg);
  if (!bin) return null;
  let input;
  if (platform === "linux") input = ["-f", "pulse", "-i", dev || "default"];
  else if (platform === "darwin") input = ["-f", "avfoundation", "-i", `:${dev || "0"}`];
  else {
    const name = dev || (await windowsAudioDevice(bin));
    if (!name) return null;
    input = ["-f", "dshow", "-audio_buffer_size", "50", "-i", `audio=${name}`];
  }
  return { bin, args: ["-hide_banner", "-loglevel", "error", ...input, "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"] };
}

class VoiceCall {
  /**
   * `client`: CorvinClient; `onState({phase, heard})`: phase off|connecting|listening|thinking|speaking;
   * `onDelegate(text)`: send this as a chat message; `onError(message)`.
   */
  constructor({ client, sid, onState, onDelegate, onError, spawn = cp.spawn, player = new Player(), spec = captureSpec }) {
    Object.assign(this, { client, sid, onState, onDelegate, onError, spawn, player, spec });
    this.ws = null;
    this.mic = null;
    this.queue = [];
    this.playing = false;
    this.deafUntil = 0;
    this.hangup = false;
    this.closed = false;
    this.heard = "";
  }

  state(phase) { if (!this.closed || phase === "off") this.onState({ phase, heard: this.heard }); }

  async start(recorderOptions = {}) {
    this.state("connecting");
    const spec = await this.spec(recorderOptions);
    if (this.closed) return;
    if (!spec) return this.fail("No recorder found. Install alsa-utils (arecord) or ffmpeg.");
    if (!this.client.cookie) await this.client.login();
    if (this.closed) return;
    this.ws = this.client.openVoiceCall(this.sid, {
      onEvent: (ev) => this.onEvent(ev, spec),
      onClose: () => { if (!this.closed) this.fail("The voice call ended unexpectedly. A CorvinOS update or restart may be needed."); },
    });
  }

  onEvent(ev, spec) {
    if (this.closed) return;
    if (ev.type === "ready") {
      this.listen(spec);
    } else if (ev.type === "listening") {
      this.state("listening");
    } else if (ev.type === "transcript") {
      this.heard = String(ev.text ?? "").slice(0, 300);
      this.state("thinking");
    } else if (ev.type === "delegate" && typeof ev.text === "string") {
      this.onDelegate(ev.text.slice(0, 20000));
    } else if (ev.type === "audio" && typeof ev.wav === "string") {
      this.queue.push(Buffer.from(ev.wav, "base64"));
      this.playQueue().catch((e) => this.fail(e.message));
    } else if (ev.type === "hangup") {
      this.hangup = true;
    } else if (ev.type === "error") {
      this.onError(String(ev.message ?? "Voice call error."));
    }
  }

  listen(spec) {
    if (this.mic) return;
    const mic = this.spawn(spec.bin, spec.args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    this.mic = mic;
    mic.on("error", (e) => this.fail(`The microphone could not be opened: ${e.message}`));
    mic.on("exit", () => { if (this.mic === mic && !this.closed) this.fail("The microphone stopped. Check that it is connected and free."); });
    mic.stdout.on("data", (chunk) => {
      if (this.playing || Date.now() < this.deafUntil || this.ws?.readyState !== 1) return;
      for (let i = 0; i < chunk.length; i += 32000) this.ws.send(chunk.subarray(i, i + 32000));
    });
    this.state("listening");
  }

  async playQueue() {
    if (this.playing) return;
    this.playing = true;
    try {
      while (this.queue.length && !this.closed) {
        this.state("speaking");
        if (!(await this.player.play(this.queue.shift(), "audio/wav"))) {
          this.onError("No audio player found on this computer (ffplay, paplay or aplay).");
        }
      }
    } finally {
      this.playing = false;
      this.deafUntil = Date.now() + ECHO_TAIL_MS;
    }
    if (this.hangup) this.stop();
    else this.state("listening");
  }

  /** Has a finished chat answer spoken. */
  announce(text) {
    if (!this.closed && this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type: "announce", text: String(text).slice(0, 20000) }));
  }

  fail(message) {
    this.onError(message);
    this.stop();
  }

  stop() {
    if (this.closed) return;
    this.closed = true;
    this.queue.length = 0;
    this.player.stop();
    const mic = this.mic;
    this.mic = null;
    try { mic?.kill(); } catch { /* gone */ }
    try { this.ws?.close(1000); } catch { /* gone */ }
    this.heard = "";
    this.state("off");
  }
}

module.exports = { VoiceCall, captureSpec };
