// The voice summary starts BY ITSELF, also in a view the person has not used yet. A real Chromium with the strict autoplay policy
// (document user activation required) opens the built chat view with a fake host. Nothing touches the page before the first summary
// arrives (every host message is scheduled by a timer inside the page: a Playwright call from outside would itself count as a user
// gesture and hide the very case this is about). HTMLMediaElement.play is wrapped only to RECORD what the browser answered.
// Needs Playwright: PLAYWRIGHT_DIR names a directory whose node_modules has it.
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

const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8")
  .split("{{NONCE}}").join("testnonce123").split("{{THEME_CSS}}").join("");

/** A real, decodable WAV: `seconds` of a quiet tone, as base64 (what the console's audio looks like to the page, whatever its container). */
function wav(seconds = 0.6) {
  const rate = 16000;
  const n = Math.floor(rate * seconds);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin(i / 8)), 44 + i * 2);
  return b.toString("base64");
}

/** `schedule`: [[ms, message]...] delivered by the page itself. Returns helpers; no Playwright call touches the page until the test does. */
async function open(t, schedule) {
  const browser = await chromium.launch({
    headless: true,
    ignoreDefaultArgs: ["--autoplay-policy=no-user-gesture-required"],      // Playwright switches the policy off by default: put it back
    args: ["--autoplay-policy=document-user-activation-required"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript((plan) => {
    window.__posted = [];
    window.__plays = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type !== "refreshEfficiency") window.__posted.push(m); } });
    const realPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...a) {
      const p = realPlay.apply(this, a);
      p.then(() => window.__plays.push("played"), (e) => window.__plays.push(e.name));
      return p;
    };
    for (const [ms, data] of plan) setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data })), ms);
  }, schedule);
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const plays = () => page.evaluate(() => window.__plays.slice());
  const posted = () => page.evaluate(() => window.__posted.filter((m) => m.type !== "refreshEfficiency"));
  const hint = () => page.evaluate(() => [...document.querySelectorAll(".line.muted")].map((n) => n.textContent).join(" | "));
  const speaking = () => page.evaluate(() => document.getElementById("speak").classList.contains("speaking"));
  return { page, plays, posted, hint, speaking, errors };
}
const STATE = { type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }], voiceOut: true };
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test("a summary that arrives before the view was ever used waits and starts at the next key press - no 'click twice'", { skip, timeout: 60000 }, async (t) => {
  const audio = { type: "audio", mime: "audio/wav", base64: wav(0.6) };
  const v = await open(t, [[250, STATE], [500, audio]]);
  await tick(1300);
  assert.deepEqual(await v.plays(), ["NotAllowedError"], "the strict policy refused it: nothing was heard, which is the situation under test");
  const said = await v.hint();
  assert.match(said, /starts with your next click or key press/);
  assert.doesNotMatch(said, /twice|could not start/i, "no instruction to click twice");
  assert.equal(await v.speaking(), true, "the voice button shows a summary is on its way");
  await v.page.keyboard.press("a");                            // any gesture at all
  await tick(400);
  assert.deepEqual(await v.plays(), ["NotAllowedError", "played"], "the same gesture started it");
  assert.equal(await v.hint(), "", "the note is gone");
  await tick(900);                                             // 0.6 s of audio has ended
  assert.equal(await v.speaking(), false);
  assert.deepEqual(v.errors, []);
});

test("the click on the Voice summary button starts the waiting summary and does NOT switch the voice off", { skip, timeout: 60000 }, async (t) => {
  const v = await open(t, [[250, STATE], [500, { type: "audio", mime: "audio/wav", base64: wav(1.2) }]]);
  await tick(1200);
  assert.deepEqual(await v.plays(), ["NotAllowedError"]);
  await v.page.click("#speak");
  await tick(400);
  assert.deepEqual(await v.plays(), ["NotAllowedError", "played"]);
  assert.equal((await v.posted()).filter((m) => m.type === "setVoiceOut").length, 0, "the click was the gesture, not a switch");
  assert.equal(await v.page.getAttribute("#speak", "aria-pressed"), "true");
  await v.page.click("#speak");                                // a second, ordinary click switches it off and stops what plays
  await tick(300);
  assert.deepEqual((await v.posted()).filter((m) => m.type === "setVoiceOut"), [{ type: "setVoiceOut", on: false }]);
  assert.equal(await v.speaking(), false);
  assert.equal(await v.hint(), "");
});

test("once the view has been used, a summary plays at once", { skip, timeout: 60000 }, async (t) => {
  const v = await open(t, [[250, STATE]]);
  await tick(700);
  await v.page.click("#input");                                // the person uses the view
  await v.page.evaluate((b64) => window.dispatchEvent(new MessageEvent("message", { data: { type: "audio", mime: "audio/wav", base64: b64 } })), wav(0.5));
  await tick(300);
  assert.deepEqual(await v.plays(), ["played"]);
  assert.equal(await v.hint(), "");
});

test("a newer summary replaces the one that speaks; the interrupted one is no failure", { skip, timeout: 60000 }, async (t) => {
  const v = await open(t, [[250, STATE]]);
  await tick(700);
  await v.page.click("#input");
  const send = (b64) => v.page.evaluate((x) => window.dispatchEvent(new MessageEvent("message", { data: { type: "audio", mime: "audio/wav", base64: x } })), b64);
  await send(wav(2));
  await tick(150);
  await send(wav(0.5));                                        // the first is cut off: its play() promise rejects with AbortError... or resolved already
  await tick(900);
  assert.doesNotMatch(await v.hint(), /could not|twice/i);
  assert.equal(await v.page.locator(".line.error").count(), 0, "no error line");
  assert.equal(await v.speaking(), false, "the second ended and cleared the state");
});

test("audio the page cannot decode ends with the reason, not with silence or a stuck button", { skip, timeout: 60000 }, async (t) => {
  const v = await open(t, [[250, STATE]]);
  await tick(700);
  await v.page.click("#input");
  await v.page.evaluate(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "audio", mime: "audio/mpeg", base64: "AAAA" } })));
  await tick(1200);
  const err = await v.page.locator(".line.error").allTextContents();
  assert.equal(err.length, 1, JSON.stringify(err));
  assert.match(err[0], /voice summary could not be played \(/);
  assert.equal(await v.speaking(), false);
});

test("the recorded voice summary is one slim line: at most 40 px high before and after it is loaded (it was 75 px)", { skip, timeout: 60000 }, async (t) => {
  const v = await open(t, [[250, STATE], [400, { type: "event", event: { type: "voice", path: "voice/answer.wav" } }]]);
  await tick(900);
  const box = (sel) => v.page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return Math.round(r.height); }, sel);
  assert.ok((await box(".artifact.voice")) <= 40, "the open player, before its audio is there");
  await v.page.waitForFunction(() => window.__posted.some((m) => m.type === "media"));
  const req = (await v.posted()).find((m) => m.type === "media");
  await v.page.evaluate(([id, b64]) => window.dispatchEvent(new MessageEvent("message", { data: { type: "mediaResult", id, ok: true, mime: "audio/wav", b64 } })), [req.id, wav(2)]);
  await v.page.waitForFunction(() => document.querySelector(".artifact.voice audio").src);
  assert.ok((await box(".artifact.voice")) <= 40, `the card with the player was ${await box(".artifact.voice")} px`);
  assert.ok((await box(".artifact.voice audio")) <= 30, "the media control itself");
  assert.deepEqual(v.errors, []);
});

test("automatic playback off (setting): the summary is still made and stays in the chat as an audio message, and nothing plays by itself", { skip, timeout: 60000 }, async (t) => {
  const v = await open(t, [[250, STATE], [500, { type: "audio", mime: "audio/wav", base64: wav(0.6), autoplay: false }]]);
  await tick(1200);
  assert.deepEqual(await v.plays(), [], "play() was never called");
  assert.equal(await v.page.locator(".artifact.voice audio").count(), 1, "one audio message in the chat");
  assert.equal(await v.speaking(), false, "the voice button does not wait for a playback that will not start");
  assert.equal(await v.hint(), "", "no 'starts with your next click' note");
  const box = await v.page.evaluate(() => Math.round(document.querySelector(".artifact.voice").getBoundingClientRect().height));
  assert.ok(box <= 40, `the row is slim (${box} px)`);
  // the person plays it later, by hand
  await v.page.evaluate(() => document.querySelector(".artifact.voice audio").play());
  await tick(300);
  assert.deepEqual(await v.plays(), ["played"]);
  assert.deepEqual(v.errors, []);
});

test("automatic playback on (default, and a host that says nothing): the summary plays as before, and its own row stays for a later replay", { skip, timeout: 60000 }, async (t) => {
  const v = await open(t, [[250, STATE]]);
  await tick(600);
  await v.page.click("#input");
  await v.page.evaluate((b64) => window.dispatchEvent(new MessageEvent("message", { data: { type: "audio", mime: "audio/wav", base64: b64 } })), wav(0.5));
  await tick(300);
  assert.deepEqual(await v.plays(), ["played"]);
  // The row that autoplayed is the SAME one left behind - not a second, invisible player
  // that vanishes once it ends (the bug this guards against: a spoken summary had nothing
  // to look at or replay).
  assert.equal(await v.page.locator(".artifact.voice").count(), 1, "the row that played stays, for a later replay");
});

test("a voice notice shows as one muted line with the console's reason; the summary itself still plays", { skip, timeout: 60000 }, async (t) => {
  const text = "The German answer was read by an offline voice of another language, because no German voice could be used. Why: the online voice did not answer in time.";
  const v = await open(t, [[250, STATE], [400, { type: "voiceNotice", kind: "other_language_voice", text }], [450, { type: "audio", mime: "audio/wav", base64: wav(0.4), autoplay: false }]]);
  await tick(900);
  const lines = await v.page.locator('.line.muted[data-voice-notice="other_language_voice"]').allTextContents();
  assert.deepEqual(lines, [text]);
  assert.equal(await v.page.locator(".artifact.voice audio").count(), 1, "the summary is there too");
  await v.page.evaluate(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "voiceNotice", kind: "x", text: "" } })));
  await v.page.evaluate(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "voiceNotice", kind: "x", text: 42 } })));
  assert.equal(await v.page.locator(".line.muted[data-voice-notice]").count(), 1, "an empty or non-text notice adds nothing");
  assert.deepEqual(v.errors, []);
});
