// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=voice; VSIX=<package> tests the package itself) against the voice sandbox
// console CORVIN_URL names (CorvinOS core/console/tests/voice_sandbox_console.py, VOICE_SB_TURN_S=3): real MP3 audio, real webview, real
// autoplay policy. Needs CORVIN_E2E_CDP_PORT. docs/ADR-0010, end to end:
//   1. a question typed into the chat: the summary's player opens under the answer and the summary is heard (webview or host player);
//   2. the chat is opened again while the answer runs: the same;
//   3. the window's view is built again from the console's record: every answer still has its open player.
"use strict";
const vscode = require("vscode");
const path = require("path");
const assert = require("assert");
const cdp = require("./cdp");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, ms, what) {
  const t0 = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await sleep(200);
  }
}
const players = () => cdp.inWebview("#input", (d) => [...d.querySelectorAll("#log .msg.assistant")].map((m) => [...m.querySelectorAll(".artifact.voice audio")]
  .map((a) => (a.src || a.scrollIntoView(), { height: Math.round(a.getBoundingClientRect().height), width: Math.round(a.getBoundingClientRect().width), seconds: Math.round(a.duration), at: a.currentTime, error: a.error && a.error.message }))));
const say = (text) => waitFor(() => cdp.inWebview("#input", (d, q) => {
  if (d.getElementById("send").disabled || d.getElementById("send").dataset.state === "stop") return false;
  const i = d.getElementById("input");
  i.value = q;
  i.dispatchEvent(new Event("input", { bubbles: true }));
  d.getElementById("send").click();
  return true;
}, text), 15000, "a composer that sends");

async function run() {
  const target = require(path.join(__dirname, "..", "..", "tests", "live-console.cjs")).liveConsoleTarget();
  assert.ok(target.base, target.refused || target.skip);
  const ctl = (await vscode.extensions.getExtension("corvinos.corvinos-chat").activate()).controller;
  const page = await cdp.workbench();                  // a headless window is 400 x 270: the chat would be covered
  await (await page.context().newCDPSession(page)).send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid && ctl.conn, 60000, "a connected chat");
  const posts = [];
  const post = ctl.post.bind(ctl);
  ctl.post = (m) => { posts.push(m); return post(m); };
  let native = 0;                   // playbacks by the host that really started
  const play = ctl.player.play.bind(ctl.player);
  ctl.player.play = (data, mime, onStart) => play(data, mime, () => { native++; onStart?.(); });
  const got = [];
  const onMessage = ctl.onMessage.bind(ctl);
  ctl.onMessage = (m) => { got.push(m.type); return onMessage(m); };
  await ctl.newChat();
  await waitFor(() => ctl.conn && ctl.conn.connected, 30000, "the new chat's connection");
  const sid = ctl.sid;
  const inChat = (fn) => cdp.inWebview("#input", fn);
  const playerState = () => inChat((d) => {
    const a = [...d.querySelectorAll(".artifact.voice audio")].pop();
    return a ? { at: a.currentTime, paused: a.paused, stop: !!d.querySelector(".voice-stop") } : { at: 0, paused: true, stop: false };
  });
  // a chat nobody has clicked into: the host speaks, and the player in the chat stops it with one real click
  const remote = async () => {
    const n = 16000 * 8;
    const b = Buffer.alloc(44 + n);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n, 40);
    await sleep(4000);                                  // the greeting of a new installation
    ctl._lastAudio = { id: 0, data: b, mime: "audio/wav" };
    ctl.post({ type: "audio", mime: "audio/wav", base64: b.toString("base64"), id: 0, autoplay: true });
    const run = await waitFor(async () => { const s = await playerState(); return s.stop && s.at > 0.8 && ctl.player.isPlaying() && s; }, 20000, "the host speaking with the player running along");
    await (await cdp.frameWith("#input")).click(".voice-stop");
    await waitFor(() => !ctl.player.isPlaying(), 5000, "the host's voice stopped");
    const s = await playerState();
    assert.ok(!s.stop && s.paused && s.at >= run.at, JSON.stringify(s));
    console.log(`[voice-e2e] host speaking, stopped from the chat at ${s.at.toFixed(1)} s`);
  };
  await remote();
  const open = async (n, what) => {
    const all = await waitFor(async () => { const p = await players(); return p.length === n && p.every((x) => x.length === 1 && x[0].seconds > 0) && p; }, 30000, `${n} open player(s): ${what}`)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await players())}`); });
    for (const [p] of all) { assert.ok(p.height === 28 && p.width >= 100, JSON.stringify(p)); assert.strictEqual(p.error, null); }
    console.log(`[voice-e2e] ${what}: ${JSON.stringify(all)} native=${native}`);
    return all;
  };
  const heard = (p, before) => p.at > 0 || native > before;
  try {
    const first = native;             // the greeting of a new installation does not count
    await say("What time is it?");
    await waitFor(() => posts.some((m) => m.type === "audio"), 30000, "the summary's audio")
      .catch((e) => { throw new Error(`${e.message}; view -> host: ${got.join(" ")}; host -> view: ${posts.map((m) => m.event ? m.event.type : m.type).join(" ")}`); });
    await sleep(1500);
    let all = await open(1, "after a question");
    assert.ok(heard(all[0][0], first), "the summary was heard");
    await vscode.commands.executeCommand("notifications.clearAll");
    if (process.env.CORVIN_E2E_SHOT_DIR) await cdp.shot("voice-player.png");

    const before = native;
    posts.length = 0;
    await say("And again?");
    await waitFor(() => ctl.conn && ctl.conn.busy, 10000, "the running answer");
    await sleep(700);
    await ctl.openChat(sid);
    await waitFor(() => posts.some((m) => m.type === "audio"), 60000, "the summary of the answer the reopened chat joined");
    await sleep(1500);
    all = await open(2, "the chat was opened again while the answer ran");
    assert.ok(heard(all[1][0], before), "it was heard");

    await ctl.openChat(sid);
    await open(2, "rebuilt from the console's record");
  } finally {
    await ctl.client.deleteSession(sid).catch(() => {});
  }
}

module.exports = { run };
