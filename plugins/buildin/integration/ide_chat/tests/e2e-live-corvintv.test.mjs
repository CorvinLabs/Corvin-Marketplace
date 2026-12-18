// E2E against a RUNNING CorvinOS console named by CORVIN_URL (skipped without it; see tests/live-console.cjs): the real built
// chat.html in real Chromium, a host that relays the webview's api/videoMedia messages to the real console through the real
// CorvinClient (the same calls extension.js makes), a fictional task, a real render, and real playback of the finished file.
// Then the CorvinOS channel list through the host's real YouTube fetch and a real embed over the real network, no stub. Creates one video job (no chats). Needs Playwright (PLAYWRIGHT_DIR).
// CORVIN_E2E_YOUTUBE=0 skips the network part.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CorvinClient } from "../shared/client/corvin-client.mjs";
const { fetchPlaylist } = createRequire(import.meta.url)("../vscode/src/youtube.js");
import liveConsole from "./live-console.cjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try { chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium; } catch { /* skipped below */ }
const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const base = target.base;
const up = !!base && (await fetch(`${base}/console/`).then((r) => r.ok, () => false));
const skip = !chromium ? "playwright not available (set PLAYWRIGHT_DIR)" : !base ? target.skip || target.refused : !up && "no console running";
const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("testnonce123").split("{{THEME_CSS}}").join("");

async function open(t) {
  const client = new CorvinClient({ baseUrl: base });
  await client.login();
  const browser = await chromium.launch({ headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 560, height: 1700 } });
  const errors = [];
  const csp = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) csp.push(m.text()); });
  await page.addInitScript(() => { window.__posted = []; window.acquireVsCodeApi = () => ({ postMessage: (m) => window.__posted.push(m) }); });
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent("message", { data: d })), data);
  const seen = new Set();
  const pump = setInterval(async () => {
    try {
      for (const m of await page.evaluate(() => window.__posted.slice())) {
        if (seen.has(m.id) || (m.type !== "api" && m.type !== "videoMedia" && m.type !== "youtubePlaylist")) continue;
        seen.add(m.id);
        if (m.type === "api") {
          try { await send({ type: "apiResult", id: m.id, ok: true, data: await client.api(m.method, m.path, m.body) }); }
          catch (e) { await send({ type: "apiResult", id: m.id, ok: false, error: { message: e.message } }); }
        } else if (m.type === "youtubePlaylist") {
          await send({ type: "youtubePlaylistResult", id: m.id, ...(await fetchPlaylist()) });
        } else {
          try { const { mime, data } = await client.videoFile(m.jobId); await send({ type: "videoResult", id: m.id, ok: true, mime, b64: Buffer.from(data).toString("base64") }); }
          catch (e) { await send({ type: "videoResult", id: m.id, ok: false, error: e.message }); }
        }
      }
    } catch { /* page closed */ }
  }, 100);
  t.after(() => clearInterval(pump));
  await send({ type: "caps", caps: { fullscreen: true } });
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  return { page, errors, csp };
}

test("a fictional task is rendered by the real console and the finished video plays in the CorvinTV tab", { skip, timeout: 420000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.click("#tv-make > summary");                            // the form is folded below the player
  await v.page.locator("#video-template option").first().waitFor({ state: "attached", timeout: 15000 });
  await v.page.fill("#video-task", "A 20-second tour of a fictional login flow: the user enters an email, receives a magic link and lands on the dashboard.");
  await v.page.click("#video-start");
  await v.page.locator("#video-log").getByText("Started.").waitFor({ timeout: 15000 });
  await v.page.locator("#video-status").getByText("Done.").waitFor({ timeout: 360000 });
  await v.page.locator("#tv-screen video").waitFor({ state: "attached", timeout: 60000 });
  const r = await v.page.evaluate(async () => {
    const el = document.querySelector("#tv-screen video");
    await new Promise((res) => (el.readyState >= 1 ? res() : el.addEventListener("loadedmetadata", res, { once: true })));
    el.muted = false;          // the narration must be heard, so it is never muted here
    await el.play();
    await new Promise((res) => setTimeout(res, 3000));
    return { src: el.src.slice(0, 5), duration: el.duration, currentTime: el.currentTime, w: el.videoWidth, h: el.videoHeight, error: el.error && el.error.code, audioBytes: el.webkitAudioDecodedByteCount };
  });
  console.log("playback:", JSON.stringify(r));
  assert.equal(r.src, "blob:");
  assert.equal(r.error, null, "the browser decoded the file");
  assert.ok(r.duration > 5, `a real duration (${r.duration})`);
  assert.ok(r.currentTime > 0.5, `playback advanced (${r.currentTime})`);
  assert.ok(r.w > 0 && r.h > 0, "video frames were decoded");
  assert.ok(r.audioBytes > 0, `the audio track was decoded, not just the picture (${r.audioBytes} bytes)`);
  assert.deepEqual(v.errors, []);
});

test("a CorvinOS channel video loads and plays in the CorvinTV tab over the network (no player error, no CSP block)", { skip: skip || process.env.CORVIN_E2E_YOUTUBE === "0", timeout: 120000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.click("#tv-src-yt");
  await v.page.locator("#video-yt-list .wb-row").first().waitFor({ timeout: 30000 });
  await v.page.locator("#video-yt-list .wb-row").first().click();
  const frame = await (await v.page.locator("#tv-screen iframe").elementHandle()).contentFrame();
  await frame.waitForSelector("video, .ytp-error", { timeout: 45000 });
  const state = () => frame.evaluate(() => {
    const el = document.querySelector("video");
    return { ready: el ? el.readyState : 0, time: el ? el.currentTime : 0, paused: el ? el.paused : true, text: document.body.innerText.slice(0, 160).replace(/\n/g, " | ") };
  });
  const playing = (x) => x.ready >= 3 && x.time >= 1 && !x.paused;
  let s = await state();
  // The overlay button exists before YouTube's script has bound its handler, so a first click can be lost: click again until playing.
  for (let attempt = 0; attempt < 5 && !playing(s); attempt++) {
    await frame.locator(".ytmCuedOverlayPlayButton, .ytp-large-play-button").first().click({ timeout: 5000 }).catch(() => {});
    for (let i = 0; i < 24 && !playing(s); i++) { await v.page.waitForTimeout(500); s = await state(); }
  }
  console.log("youtube frame:", JSON.stringify(s));
  await v.page.screenshot({ path: process.env.CORVIN_E2E_SHOT || "tv-youtube.png" });
  assert.doesNotMatch(s.text, /Fehler 153|Error 153|configuration/i, "the player is configured (error 153 = the embed got no usable referrer)");
  assert.deepEqual(v.csp, [], "no CSP violation");
  assert.ok(playing(s), `the video plays (${JSON.stringify(s)})`);
});
