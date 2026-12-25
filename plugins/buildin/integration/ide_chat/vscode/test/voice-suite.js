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
