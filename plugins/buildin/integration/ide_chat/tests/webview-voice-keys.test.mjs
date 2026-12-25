// Holding Space (push-to-talk) and Enter alone operate voice input, and a blocked autoplay is handed to the host (ADR-0016).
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

async function open(t, init) {
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => { window.__posted = []; window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type !== "refreshEfficiency") window.__posted.push(m); } }); });
  if (init) await page.addInitScript(init);
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html() }));
  await page.goto("http://corvin.test/");
  const send = (m) => page.evaluate((d) => window.dispatchEvent(new MessageEvent("message", { data: d })), m);
  const types = () => page.evaluate(() => window.__posted.map((m) => m.type).filter((x) => /^(record|send|playBlocked|stopAudio)/.test(x)));
  const value = () => page.inputValue("#input");
  await send({ type: "state", conn: "connected", sid: "s1", voiceIn: true, voiceOut: true, sessions: [{ sid: "s1", title: "c" }] });
  return { page, send, types, value, errors };
}

test("holding Space speaks, releasing stops, holding again continues; Enter sends", { skip }, async (t) => {
  const { page, send, types, value, errors } = await open(t);
  await page.focus("#input");
  await page.keyboard.down("Space");
  await send({ type: "state", recording: true });
  await page.keyboard.up("Space");                       // release: stops
  await send({ type: "state", recording: false });
  await send({ type: "transcript", text: "erster Teil", autoSend: false });
  assert.equal(await value(), "erster Teil");
  await page.keyboard.down("Space");                     // hold again: continue
  await send({ type: "state", recording: true });
  await page.keyboard.press("Enter");                    // send while still held down
  await send({ type: "state", recording: false });
  await send({ type: "transcript", text: "zweiter Teil", autoSend: false });
  await page.keyboard.up("Space");                       // released after it was already stopped: no extra message
  assert.deepEqual(await types(), ["recordStart", "recordStop", "recordStart", "recordStop", "send"]);
  const sent = await page.evaluate(() => window.__posted.find((m) => m.type === "send").text);
  assert.equal(sent, "erster Teil zweiter Teil");
  assert.deepEqual(errors, []);
});

test("Space types a space while writing, and works with nothing focused", { skip }, async (t) => {
  const { page, types, value } = await open(t);
  await page.focus("#input");
  await page.keyboard.type("hallo welt");
  assert.equal(await value(), "hallo welt");
  assert.deepEqual(await types(), []);
  await page.fill("#input", "");
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.down("Space");
  assert.deepEqual(await types(), ["recordStart"]);
  await page.keyboard.up("Space");
  assert.deepEqual(await types(), ["recordStart", "recordStop"]);
});

test("a held Space whose keyup never arrives is stopped on window blur", { skip }, async (t) => {
  const { page, types } = await open(t);
  await page.focus("#input");
  await page.keyboard.down("Space");
  assert.deepEqual(await types(), ["recordStart"]);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  assert.deepEqual(await types(), ["recordStart", "recordStop"]);
  await page.keyboard.up("Space");                       // physically released afterwards: already stopped, no extra message
});

test("a blocked autoplay is handed to the host, which plays it without a click", { skip }, async (t) => {
  const { page, send, types } = await open(t, () => {
    HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException("blocked", "NotAllowedError"));
  });
  await send({ type: "audio", mime: "audio/mpeg", base64: "SUQz", id: 0, autoplay: true });
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "playBlocked"));
  await send({ type: "nativePlaying", id: 0, on: true });
  assert.equal(await page.getAttribute("#speak", "aria-busy"), "true");
  assert.equal(await page.locator("text=starts with your next click").count(), 0);
  await send({ type: "nativePlaying", id: 0, on: false });
  assert.equal(await page.getAttribute("#speak", "aria-busy"), "false");
  assert.deepEqual(await types(), ["playBlocked"]);
});

// play() resolves and the element says "playing", but the computer's audio output never advances (measured 2026-12-18 on Windows):
// no sound and no error. The view must say so instead of staying silent.
const stalled = (position) => `HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
  Object.defineProperty(HTMLMediaElement.prototype, "paused", { get: () => false });
  Object.defineProperty(HTMLMediaElement.prototype, "currentTime", { get: () => ${position}, set() {} });`;

// one second of silence as a valid WAV: a broken dummy would end in the decode error path instead
function wav() {
  const b = Buffer.alloc(44 + 16000);
  b.write("RIFF", 0); b.writeUInt32LE(36 + 16000, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(16000, 40);
  return b.toString("base64");
}

test("a playback that never advances is reported, not silent", { skip }, async (t) => {
  const { page, send, errors } = await open(t, stalled(0.03));
  await send({ type: "audio", mime: "audio/wav", base64: wav(), id: 0, autoplay: true });
  await page.locator("text=makes no sound").waitFor({ timeout: 8000 });
  assert.equal(await page.getAttribute("#speak", "aria-busy"), "false");
  assert.deepEqual(errors, []);
});

test("a playback that advances is not reported", { skip }, async (t) => {
  const { page, send } = await open(t, stalled(2.5));
  await send({ type: "audio", mime: "audio/wav", base64: wav(), id: 0, autoplay: true });
  await page.waitForTimeout(5000);
  assert.equal(await page.locator("text=makes no sound").count(), 0);
});

// A summary that autoplays successfully must leave the SAME visible, loaded player behind for
// a later replay - not an invisible one-shot Audio() that vanishes the moment it ends. Regression
// for the bug where only a disabled-autoplay summary got a visible row (ADR-0016's "can be stopped
// and replayed" was true only on that path).
test("an autoplayed summary shows its player at once, and the same player - loaded, unrevoked - stays after it ends", { skip }, async (t) => {
  const { page, send } = await open(t, () => {
    window.__revokes = 0;
    const real = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (u) => { window.__revokes++; real(u); };
    HTMLMediaElement.prototype.play = function () { this.dispatchEvent(new Event("play")); return Promise.resolve(); };
  });
  await send({ type: "audio", mime: "audio/wav", base64: wav(), id: 0, autoplay: true });
  const row = page.locator(".artifact.voice audio");
  await row.waitFor();
  assert.equal(await row.count(), 1);                         // one player, visible right away
  const srcBefore = await row.getAttribute("src");
  assert.ok(srcBefore && srcBefore.startsWith("blob:"));
  await page.evaluate(() => document.querySelector(".artifact.voice audio").dispatchEvent(new Event("ended")));
  await page.waitForTimeout(50);
  assert.equal(await row.count(), 1);                         // still there - not removed when playback ends
  assert.equal(await row.getAttribute("src"), srcBefore);      // same element, same source
  assert.equal(await page.evaluate(() => window.__revokes), 0);// ... and still playable: its blob was never revoked
});
