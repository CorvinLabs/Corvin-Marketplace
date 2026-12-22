// E2E in REAL VS Code (Electron) with this repo's extension loaded (--extensionDevelopmentPath), against a running console: the CorvinTV tab plays a
// finished video and its narration is DECODED, not just its picture. Measured 2026-12-18 on VS Code 1.151 / Electron 43: the webview decodes H.264
// but has no AAC, no Opus, no VP9, no AV1 - a video with an AAC track played silent.
// CorvinTV left the chat's own tab row (plugin ADR-0037): opened here through the Windows tree row, like Decision and
// Voice Summary already are (ADR-0033), not by clicking a tab inside the chat webview.
// Skipped without VSCODE_EXE (path of Code.exe / code), PLAYWRIGHT_DIR and CORVIN_URL (the console; see tests/live-console.cjs). Needs one finished job.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import liveConsole from "./live-console.cjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let electron = null;
try { electron = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright")._electron; } catch { /* skipped below */ }
const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const exe = process.env.VSCODE_EXE;
const up = !!target.base && (await fetch(`${target.base}/console/`).then((r) => r.ok, () => false));
const skip = !electron ? "playwright not available (set PLAYWRIGHT_DIR)" : !exe ? "set VSCODE_EXE to Code.exe" : !target.base ? target.skip || target.refused : !up && "no console running";

test("in real VS Code the CorvinTV tab plays a finished video with its narration decoded (not a silent picture)", { skip, timeout: 240000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "vsc-e2e-"));
  // the console under test: without this setting the extension talks to its default, the operator's own console, and opens a chat there
  mkdirSync(join(dir, "ud", "User"), { recursive: true });
  writeFileSync(join(dir, "ud", "User", "settings.json"), JSON.stringify({ "corvinos.consoleUrl": target.base, "corvinos.install.auto": false }));
  const app = await electron.launch({
    executablePath: exe, timeout: 90000,
    args: [`--user-data-dir=${dir}/ud`, `--extensions-dir=${dir}/ex`, `--extensionDevelopmentPath=${join(root, "vscode")}`, "--disable-workspace-trust", "--new-window", process.env.VSCODE_FOLDER || root],
  });
  t.after(() => app.close().catch(() => {}));
  const win = await app.firstWindow();
  await win.waitForTimeout(6000);
  await win.getByText("Continue without Signing In").click({ timeout: 8000 }).catch(() => {});   // a fresh profile's first-run dialog
  await win.keyboard.press("Escape");
  await win.waitForTimeout(500);
  // Nothing is opened by hand: in a folder opened for the first time the chat stands in the right side bar on its own.
  let chat = null;
  for (let i = 0; i < 40 && !chat; i++) {
    await win.waitForTimeout(1000);
    for (const f of win.frames()) { try { if (await f.locator("#tab-chat").count()) { chat = f; break; } } catch { /* frame gone */ } }
  }
  if (!chat && process.env.CORVIN_E2E_SHOT) await win.screenshot({ path: process.env.CORVIN_E2E_SHOT });
  assert.ok(chat, "the CorvinOS chat webview is mounted in VS Code");
  const place = await win.evaluate(() => {
    const bar = document.querySelector(".part.auxiliarybar").getBoundingClientRect();
    return { left: bar.left, right: bar.right, w: bar.width, win: innerWidth, leftIcon: [...document.querySelectorAll(".part.activitybar .action-item a")].filter((a) => /CorvinOS/.test(a.getAttribute("aria-label") || "")).length,
      rightTitle: document.querySelector(".part.auxiliarybar").textContent.includes("CorvinOS") || [...document.querySelectorAll(".part.auxiliarybar [aria-label]")].some((e) => /CorvinOS/.test(e.getAttribute("aria-label"))) };
  });
  console.log("place:", JSON.stringify(place));
  assert.ok(place.w > 100 && place.left > place.win / 2, "the right side bar is open");
  assert.ok(place.rightTitle, "and CorvinOS is in it");
  assert.equal(place.leftIcon, 0, "no CorvinOS icon on the left unless the person chose the left side bar");
  if (process.env.CORVIN_E2E_SHOT) await win.screenshot({ path: process.env.CORVIN_E2E_SHOT.replace(/\.png$/, "-right.png") });
  // CorvinTV: the Windows tree row, not a chat tab (ADR-0037) - opens its own webview, found the same way as the chat above.
  await win.getByRole("treeitem", { name: /CorvinTV/ }).click();
  let tv = null;
  for (let i = 0; i < 40 && !tv; i++) {
    await win.waitForTimeout(1000);
    for (const f of win.frames()) { try { if (await f.locator("#view-video").count()) { tv = f; break; } } catch { /* frame gone */ } }
  }
  if (!tv && process.env.CORVIN_E2E_SHOT) await win.screenshot({ path: process.env.CORVIN_E2E_SHOT });
  assert.ok(tv, "the CorvinTV webview opened from the Windows tree");
  chat = tv;    // reuse the rest of this test's locators against the CorvinTV panel instead of the chat
  try {
    await chat.locator("#video-mine-list .wb-row").first().waitFor({ timeout: 30000 });   // a finished job is needed (run e2e-live-corvintv first)
  } catch (e) {
    if (process.env.CORVIN_E2E_SHOT) await win.screenshot({ path: process.env.CORVIN_E2E_SHOT });
    throw e;
  }
  await chat.locator("#video-mine-list .wb-row").first().click();
  try {
    await chat.locator("#tv-screen video").waitFor({ timeout: 60000 });
  } catch (e) {
    if (process.env.CORVIN_E2E_SHOT) await win.screenshot({ path: process.env.CORVIN_E2E_SHOT });
    throw new Error(`no player on the stage: ${JSON.stringify(await chat.evaluate(() => ({ stage: document.getElementById("tv-screen").innerHTML.slice(0, 300), title: document.getElementById("tv-title").textContent, note: document.getElementById("video-log").textContent })))}`, { cause: e });
  }
  await win.waitForTimeout(4000);
  const r = await chat.evaluate(async () => {
    const v = document.querySelector("#tv-screen video");
    if (v.paused) { try { await v.play(); } catch { /* reported below */ } await new Promise((x) => setTimeout(x, 3000)); }
    const ok = (type) => MediaSource.isTypeSupported(type);
    return { t: v.currentTime, paused: v.paused, muted: v.muted, audioBytes: v.webkitAudioDecodedByteCount, videoBytes: v.webkitVideoDecodedByteCount, err: v.error && v.error.code,
             aac: ok('audio/mp4; codecs="mp4a.40.2"'), opus: ok('audio/webm; codecs="opus"') };
  });
  console.log("real VS Code:", JSON.stringify(r));
  assert.equal(r.err, null);
  assert.ok(r.videoBytes > 0 && r.t > 0.5, "the picture plays");
  assert.equal(r.muted, false);
  assert.ok(r.audioBytes > 0, `the narration is decoded (${r.audioBytes} bytes); 0 here means the track's codec is one this webview cannot decode (AAC was)`);
  // the player is the first thing in the tab, full width, 16:9
  const geo = await chat.evaluate(() => { const vw = document.getElementById("view-video"); const view = vw.getBoundingClientRect(); const sc = document.getElementById("tv-screen").getBoundingClientRect(); return { viewW: vw.clientWidth, w: sc.width, h: sc.height, top: sc.top - view.top }; });
  console.log("stage geometry:", JSON.stringify(geo));
  assert.ok(Math.abs(geo.w - geo.viewW) < 2 && Math.abs(geo.w / geo.h - 16 / 9) < 0.05, "full width, 16:9");
  // full screen: VS Code's webview refuses the Fullscreen API, so the host's own full screen is used (the chat moves to a maximized editor
  // tab). The video must come along - same video, same second, playing - and fill the whole window; pressed again it returns to the sidebar.
  const findFrame = async (selector, ms = 30000) => {
    for (let i = 0; i < ms / 500; i++) {
      for (const f of win.frames()) { try { if (await f.locator(selector).count()) return f; } catch { /* frame gone */ } }
      await win.waitForTimeout(500);
    }
    return null;
  };
  const before = await chat.evaluate(() => document.querySelector("#tv-screen video").currentTime);
  await chat.locator("#tv-full").click();
  const big = await findFrame("#tv-stage.tv-expanded");
  assert.ok(big, "a webview with the stage filling it comes up (the host's full screen)");
  await big.locator("#tv-screen video").waitFor({ timeout: 30000 });
  await win.waitForTimeout(4000);
  const fs = await big.evaluate(() => { const st = document.getElementById("tv-stage"); const b = st.getBoundingClientRect(); const v = document.querySelector("#tv-screen video"); return { w: b.width, h: b.height, vw: innerWidth, vh: innerHeight, t: v.currentTime, paused: v.paused, audio: v.webkitAudioDecodedByteCount, title: document.getElementById("tv-title").textContent }; });
  console.log("full screen:", JSON.stringify(fs), "was at", before);
  assert.ok(fs.vw > 700, `a window-sized webview, not the sidebar (${fs.vw}px)`);
  assert.ok(fs.w >= fs.vw - 2 && fs.h >= fs.vh - 2, "the stage fills the whole webview");
  assert.ok(fs.t >= Math.floor(before), `the video carried on from where it was (${fs.t}s, was ${before}s)`);
  // A webview that has had no click yet may not start media on its own (autoplay policy): it waits on the same second. A person's click
  // (here Playwright's) is the activation, and the player's play control then starts it.
  await big.locator("#tv-stage").click();
  const playing = await big.evaluate(async () => {
    const v = document.querySelector("#tv-screen video");
    let started = "ok";
    try { await v.play(); } catch (e) { started = String(e); }
    await new Promise((x) => setTimeout(x, 2500));
    return { started, t: v.currentTime, paused: v.paused, audio: v.webkitAudioDecodedByteCount };
  });
  console.log("after the click:", JSON.stringify(playing));
  assert.equal(playing.started, "ok");
  assert.equal(playing.paused, false, "it plays");
  assert.ok(playing.t > fs.t, "from where it stood");
  assert.ok(playing.audio > 0, "with sound");
  await big.locator("#tv-full").click();
  chat = await findFrame("#tv-screen video");
  assert.ok(chat, "back in the sidebar the video is on the stage again");
  assert.equal(await chat.evaluate(() => document.getElementById("tv-stage").classList.contains("tv-expanded")), false, "no longer full screen");
});
