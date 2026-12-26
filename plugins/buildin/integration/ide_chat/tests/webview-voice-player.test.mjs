// Every voice summary is shown as an open player under its answer the moment it exists, and played (docs/ADR-0010).
// The built chat view in a real Chromium with a fake host. Needs Playwright (PLAYWRIGHT_DIR).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const html = () => readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

function wav(seconds) {
  const n = Math.floor(8000 * seconds) * 2;
  const b = Buffer.alloc(44 + n);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n, 40);
  return b.toString("base64");
}

async function open(t, state = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript((b64) => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => {
      window.__posted.push(m);
      if (m.type === "media") setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: window.__noMedia ? { type: "mediaResult", id: m.id, ok: false, error: "gone" } : { type: "mediaResult", id: m.id, ok: true, mime: "audio/wav", b64 } })), 5);
    } });
  }, wav(1));
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html() }));
  await page.goto("http://corvin.test/");
  const send = (m) => page.evaluate((d) => window.dispatchEvent(new MessageEvent("message", { data: d })), m);
  const event = (e) => send({ type: "event", event: e });
  const base = { type: "state", conn: "connected", sid: "s1", voiceIn: true, voiceOut: true, voiceClaims: true, speakDone: true, sessions: [{ sid: "s1", title: "c" }, { sid: "s2", title: "d" }], ...state };
  await send(base);
  const speaks = () => page.evaluate(() => window.__posted.filter((m) => m.type === "speak"));
  const ask = async (q) => { await page.fill("#input", q); await page.press("#input", "Enter"); };
  const answer = async (text) => { await event({ type: "delta", text }); await event({ type: "result", text }); await event({ type: "done" }); };
  // the players in the log: which answer each one sits under, and whether it is running
  const players = () => page.evaluate(() => [...document.querySelectorAll(".artifact.voice audio")].map((a) => ({
    under: a.closest(".msg.assistant")?.querySelector(".body")?.textContent.trim() ?? null, playing: !a.paused, open: a.getBoundingClientRect().height >= 20 && !!a.src })));
  return { page, send, event, base, speaks, ask, answer, players, errors };
}
const audio = (id, s = 2) => ({ type: "audio", mime: "audio/wav", base64: wav(s), id, autoplay: true });
const turn = (role, text, ...parts) => ({ role, parts: [{ kind: "text", text }, ...parts] });
const recording = (path) => ({ kind: "artifact", name: "v.mp3", path, mime: "audio/mpeg", size: 1000, label: "voice" });

test("the player opens under its answer and plays; a second question does not move it", { skip }, async (t) => {
  const v = await open(t);
  await v.ask("one"); await v.answer("First.");
  await v.ask("two"); await v.event({ type: "delta", text: "Sec" });
  await v.send(audio(1));
  assert.deepEqual(await v.players(), [{ under: "First.", playing: true, open: true }]);
  assert.deepEqual(v.errors, []);
});

test("an answer with narration and a tool call is spoken with the text the console files the recording under", { skip }, async (t) => {
  const v = await open(t);
  await v.ask("time?");
  await v.event({ type: "delta", text: "I look." });
  await v.event({ type: "tool_use", id: "t", name: "Bash", input: { command: "date" } });
  await v.event({ type: "result", text: "still working", interim: true });
  await v.event({ type: "delta", text: "It is noon." });
  await v.event({ type: "result", text: "It is noon." });
  await v.event({ type: "done" });
  assert.deepEqual((await v.speaks()).map((m) => m.text), ["It is noon."]);
});

test("a turn this view joined is spoken too, as a watcher; a replay of it is not; without claims it stays silent", { skip }, async (t) => {
  const joined = async (v) => { await v.event({ type: "turn_attach" }); await v.event({ type: "delta", text: "Joined." }); await v.event({ type: "result", text: "Joined." }); await v.event({ type: "done", attached: true }); };
  const v = await open(t);
  await joined(v); await joined(v);
  assert.deepEqual(await v.speaks(), [{ type: "speak", text: "Joined.", id: 1, origin: false }]);
  const old = await open(t, { voiceClaims: false });
  await joined(old);
  assert.deepEqual(await old.speaks(), []);
});

test("a history reload keeps the player, playing, once, in place of the console's own recording", { skip }, async (t) => {
  const v = await open(t);
  await v.ask("q"); await v.answer("Answer.");
  await v.send(audio(1, 3));
  await v.send({ type: "history", turns: [turn("user", "q"), turn("assistant", "Answer.", recording("voice/a.mp3"))] });
  await tick(300);
  assert.deepEqual(await v.players(), [{ under: "Answer.", playing: true, open: true }]);
  assert.equal(await v.page.evaluate(() => document.querySelector(".artifact.voice audio").currentTime > 0.1), true, "it went on, it did not start again");
  // the record may lag: the player just heard is not lost
  await v.send({ type: "history", turns: [turn("user", "q")] });
  assert.equal((await v.players()).length, 1);
});

test("the history brings the recording before the audio arrives: still one player, and it plays", { skip }, async (t) => {
  const v = await open(t);
  await v.event({ type: "turn_attach" }); await v.answer("Joined.");
  await v.send({ type: "history", turns: [turn("user", "q"), turn("assistant", "Joined.", recording("voice/j.mp3"))] });
  await tick(100);
  await v.send(audio(1));
  assert.deepEqual(await v.players(), [{ under: "Joined.", playing: true, open: true }]);
});

test("another chat: its history shows its own players only, and a summary of the chat left behind is heard but not shown there", { skip }, async (t) => {
  const v = await open(t);
  await v.ask("q"); await v.answer("Answer.");
  await v.send({ ...v.base, sid: "s2" });
  await v.send({ type: "history", turns: [turn("assistant", "Other.", recording("voice/b.mp3"))] });
  await v.send(audio(1));
  await tick(300);
  assert.deepEqual(await v.players(), [{ under: "Other.", playing: false, open: true }]);
  assert.equal(await v.page.evaluate(() => document.getElementById("speak").classList.contains("speaking")), true);
});

test("recordings in a history and a live one are open players; an outdated or muted summary is shown but silent", { skip }, async (t) => {
  const v = await open(t);
  await v.send({ type: "history", turns: [turn("user", "q"), turn("assistant", "Old.", recording("voice-summary/tasks/x.ogg"))] });
  await tick(300);
  assert.deepEqual(await v.players(), [{ under: "Old.", playing: false, open: true }]);
  await v.event({ type: "turn_attach" }); await v.answer("Live.");
  await v.event({ type: "voice", ...recording("voice/live.mp3") });
  await v.send({ type: "speakDone", id: 1 });
  await v.event({ type: "voice", ...recording("voice/live2.mp3") });
  await v.event({ type: "voice", ...recording("voice/live3.mp3") });
  await tick(300);
  assert.deepEqual((await v.players()).filter((p) => p.under === "Live."), [{ under: "Live.", playing: false, open: true }], "one player per answer, without a click");
  await v.ask("a"); await v.answer("A."); await v.ask("b"); await v.answer("B.");
  await v.send(audio(2));
  assert.deepEqual((await v.players()).filter((p) => p.under === "A."), [{ under: "A.", playing: false, open: true }], "a newer one is on its way");
  await v.page.click("#speak");
  await v.send(audio(3));
  assert.deepEqual((await v.players()).filter((p) => p.under === "B."), [{ under: "B.", playing: false, open: true }]);
});

test("an answer that ended while the connection was lost is spoken from the record; an unanswered or older question is not", { skip }, async (t) => {
  const v = await open(t);
  await v.ask("Was ist los?");
  await v.event({ type: "delta", text: "Ich" });
  await v.event({ type: "done", interrupted: true });
  await v.send({ type: "history", turns: [turn("user", "davor"), turn("assistant", "Alt."), turn("user", "Was ist los?")] });
  assert.deepEqual(await v.speaks(), [], "it still runs");
  await v.send({ type: "history", turns: [turn("user", "<ide-context>x</ide-context> Was ist los?"), { role: "assistant", parts: [{ kind: "text", text: "Ich schaue." }, { kind: "text", text: "Alles gut." }] }] });
  assert.deepEqual(await v.speaks(), [{ type: "speak", text: "Alles gut.", id: 1 }]);
  await v.send(audio(1));
  assert.deepEqual((await v.players()).map((p) => p.playing), [true]);
  await v.send({ type: "history", turns: [turn("user", "Was ist los?"), turn("assistant", "Alles gut.")] });
  assert.equal((await v.speaks()).length, 1, "asked once");
  const old = await open(t);
  await old.ask("neu"); await old.event({ type: "done", interrupted: true });
  await old.send({ type: "history", turns: [turn("user", "alt"), turn("assistant", "Alte Antwort.")] });
  assert.deepEqual(await old.speaks(), [], "the question never reached the console");
});

test("a player never moves under another answer: same ending, same text, a note after the result, a late announcement", { skip }, async (t) => {
  const v = await open(t);
  await v.ask("1"); await v.answer("Done.");
  await v.send(audio(1));
  await v.send({ type: "history", turns: [turn("user", "1"), turn("assistant", "Done."), turn("user", "2"), turn("assistant", "Tests pass. Done.", recording("voice/two.mp3"))] });
  await tick(200);
  assert.deepEqual((await v.players()).map((p) => p.under), ["Done.", "Tests pass. Done."]);
  const same = await open(t);
  await same.send({ type: "history", turns: [turn("assistant", "Done.", recording("voice/x.mp3")), turn("assistant", "Done.", recording("voice/x.mp3"))] });
  await tick(200);
  assert.equal((await same.players()).filter((p) => p.open).length, 2, "two answers with one text: a player each");
  const note = await open(t);
  await note.ask("q"); await note.answer("Fertig.");
  await note.send(audio(1));
  await note.send({ type: "history", turns: [turn("user", "q"), { role: "assistant", parts: [{ kind: "text", text: "Fertig." }, { kind: "text", text: "Note: a panel" }, recording("voice/n.mp3")] }] });
  assert.equal((await note.players()).length, 1);
  const late = await open(t);
  for (const n of [1, 2]) {
    await late.event({ type: "turn_attach" }); await late.event({ type: "delta", text: `A${n}.` });
    await late.event({ type: "result", text: `A${n}.`, turn_id: `t-${n}` }); await late.event({ type: "done", attached: true });
  }
  await late.send({ type: "speakDone", id: 1 }); await late.send({ type: "speakDone", id: 2 });
  for (const n of [1, 2]) await late.event({ type: "voice", ...recording(`voice/${n}.mp3`), turn_id: `t-${n}` });
  assert.deepEqual((await late.players()).map((p) => p.under), ["A1.", "A2."]);
});

test("a task's voice summary stands in: shown where no player is, played when speaking failed here, never beside another", { skip }, async (t) => {
  const v = await open(t);
  const recap = async () => v.event({ type: "voice_recap", ...recording("voice-summary/tasks/a.ogg"), completed_at: Date.now() / 1000 });
  await v.ask("q"); await v.answer("Answer.");
  await v.send({ type: "speakDone", id: 1, failed: true });
  await recap();
  await tick(300);
  assert.deepEqual(await v.players(), [{ under: "Answer.", playing: true, open: true }]);
  const ok = await open(t);
  await ok.ask("q"); await ok.answer("Answer.");
  await ok.send(audio(1));
  await ok.event({ type: "voice_recap", ...recording("voice-summary/tasks/a.ogg"), completed_at: Date.now() / 1000 });
  assert.equal((await ok.players()).length, 1);
});

test("blocked autoplay: the player's own button starts it and settles the note; dictation silences every player", { skip }, async (t) => {
  const v = await open(t);
  await v.page.evaluate(() => { const real = HTMLMediaElement.prototype.play; let first = true; HTMLMediaElement.prototype.play = function () { if (first) { first = false; return Promise.reject(new DOMException("x", "NotAllowedError")); } return real.call(this); }; });
  await v.ask("q"); await v.answer("Answer.");
  await v.send(audio(1, 4));
  await v.page.waitForSelector("text=starts with your next click");
  const own = (f) => v.page.evaluate((x) => { const a = document.querySelector(".artifact.voice audio"); return x === "play" ? a.play() : a.pause(); }, f);
  await own("play"); await tick(150);
  assert.equal(await v.page.locator("text=starts with your next click").count(), 0);
  await own("pause");
  await v.page.click("#input"); await tick(150);
  assert.equal((await v.players())[0].playing, false, "a click elsewhere does not start it again");
  await own("play"); await tick(100);
  await v.page.click("#mic");
  assert.equal((await v.players())[0].playing, false, "never into an open microphone");
});

test("when the view may not start audio and the host speaks: the player runs along, stops, and takes over", { skip }, async (t) => {
  const v = await open(t);
  await v.page.evaluate(() => { window.__real = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException("x", "NotAllowedError")); });
  const stops = () => v.page.evaluate(() => window.__posted.filter((m) => m.type === "stopAudio").length);
  const at = () => v.page.evaluate(() => document.querySelector(".artifact.voice audio").currentTime);
  const speaks = async (id) => {
    await v.ask("q"); await v.answer(`Answer ${id}.`);
    await v.send(audio(id, 8));
    await v.page.waitForFunction(() => window.__posted.some((m) => m.type === "playBlocked"));
    await v.send({ type: "nativePlaying", id, on: true });
  };
  await speaks(1);
  await tick(900);
  assert.ok((await at()) > 0.5, "the position runs with the host's voice");
  let before = await stops();
  await v.page.click(".voice-stop");
  assert.equal(await stops(), before + 1, "Stop ends the host's playback");
  assert.equal(await v.page.locator(".voice-stop").count(), 0);
  const stopped = await at();
  await tick(400);
  assert.equal(await at(), stopped, "and the position stays");
  // the next one: dragging the position hands the sound to the player
  await speaks(2);
  await tick(600);
  before = await stops();
  await v.page.evaluate(() => { HTMLMediaElement.prototype.play = window.__real; const a = [...document.querySelectorAll(".artifact.voice audio")].pop(); a.currentTime = 4; });
  await tick(500);
  assert.equal(await stops(), before + 1);
  const moved = await v.page.evaluate(() => { const a = [...document.querySelectorAll(".artifact.voice audio")].pop(); return { playing: !a.paused, at: a.currentTime }; });
  assert.ok(moved.playing && moved.at >= 4, JSON.stringify(moved));
  // the third: the host finishes by itself
  await v.page.evaluate(() => { HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException("x", "NotAllowedError")); });
  await speaks(3);
  await v.send({ type: "nativePlaying", id: 3, on: false });
  assert.equal(await v.page.locator(".voice-stop").count(), 0);
  assert.deepEqual(v.errors, []);
});

test("the player keeps room for its play button in the narrowest side bar and never widens the chat", { skip }, async (t) => {
  const v = await open(t);
  await v.ask("q"); await v.answer("Answer.");
  await v.send(audio(1));
  for (const [width, atLeast] of [[150, 110], [200, 150], [330, 240], [900, 280]]) {
    await v.page.setViewportSize({ width, height: 600 });
    const m = await v.page.evaluate(() => { const l = document.getElementById("log"); return { w: document.querySelector(".artifact.voice audio").getBoundingClientRect().width, over: l.scrollWidth - l.clientWidth }; });
    assert.ok(m.w >= atLeast, `${width} px: the player is ${m.w} px wide`);
    assert.equal(m.over, 0);
  }
});

test("one voice at a time: a player started by hand ends the one that speaks; its own pause button releases the voice button", { skip }, async (t) => {
  const v = await open(t);
  await v.send({ type: "history", turns: [turn("assistant", "Old.", recording("voice/o.mp3"))] });
  await tick(200);
  await v.ask("q"); await v.answer("New.");
  await v.send(audio(1, 4));
  await v.page.evaluate(() => document.querySelector(".artifact.voice audio").play());
  await tick(200);
  assert.deepEqual((await v.players()).map((p) => [p.under, p.playing]), [["Old.", true], ["New.", false]]);
  assert.equal(await v.page.evaluate(() => document.getElementById("speak").classList.contains("speaking")), false);
});

test("a summary that arrives during a recording is shown at once and spoken when the microphone has closed", { skip }, async (t) => {
  const v = await open(t);
  await v.ask("q"); await v.answer("Answer.");
  await v.send({ ...v.base, recording: true });
  await v.send(audio(1));
  assert.deepEqual(await v.players(), [{ under: "Answer.", playing: false, open: true }]);
  await v.send({ ...v.base, recording: false });
  await tick(150);
  assert.deepEqual(await v.players(), [{ under: "Answer.", playing: true, open: true }]);
});

test("a summary another client speaks: the console's announcement brings the player here", { skip }, async (t) => {
  const v = await open(t);
  await v.event({ type: "turn_attach" }); await v.answer("Theirs.");
  await v.send({ type: "speakDone", id: 1 });              // refused: the sender speaks it
  await v.event({ type: "voice", ...recording("voice/t.mp3") });
  await tick(300);
  assert.deepEqual(await v.players(), [{ under: "Theirs.", playing: false, open: true }]);
});

test("a recording that cannot be loaded says so and can be tried again", { skip }, async (t) => {
  const v = await open(t);
  await v.page.evaluate(() => { window.__noMedia = true; });
  await v.send({ type: "history", turns: [turn("assistant", "Old.", recording("voice/o.mp3"))] });
  await v.page.waitForSelector(".artifact.voice button");
  await v.page.evaluate(() => { window.__noMedia = false; });
  await v.page.click(".artifact.voice button");
  await v.page.waitForFunction(() => document.querySelector(".artifact.voice audio")?.src);
  assert.deepEqual(v.errors, []);
});
