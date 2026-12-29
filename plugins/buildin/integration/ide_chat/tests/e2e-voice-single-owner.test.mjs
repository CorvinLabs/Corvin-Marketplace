// The voice summary of one turn is played by exactly ONE client, whichever clients watch the chat (plugin ADR-0010).
// Real parts: the console (a sandbox console, CORVIN_URL, started by core/console/tests/voice_sandbox_console.py with a scripted
// turn and counted synthesis), the console SPA in a real Chromium (the same page a browser tab or the editor tab's iframe shows),
// the IDE chat webview in a second Chromium page, driven by the real VS Code host class (ChatController) with a stubbed `vscode`.
// Counted: every HTMLMediaElement.play() of each page, and every synthesis the console really ran.
// Skipped without Playwright (PLAYWRIGHT_DIR) or without that sandbox console. Never point CORVIN_URL at the live console.
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CorvinClient } from "../shared/client/corvin-client.mjs";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
import liveConsole from "./live-console.cjs";
// only a console CORVIN_URL names, never 8765 without CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 (tests/live-console.cjs)
const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const base = target.base ?? "";
const synthLog = process.env.VOICE_SB_SYNTH_LOG ?? "";
const up = base ? await fetch(`${base}/v1/console/healthz`).then((r) => r.ok, () => false) : false;
const skip = !chromium ? "playwright not available (set PLAYWRIGHT_DIR)" : !up || !synthLog ? "no sandbox console (CORVIN_URL, VOICE_SB_SYNTH_LOG)" : false;
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (pred, ms = 15000, what = "condition") => { const t0 = Date.now(); while (!(await pred())) { if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`); await tick(50); } };
// Syntheses the sandbox console really ran for this chat (the log also holds other tests' lines when the console is shared).
const synths = (sid) => (existsSync(synthLog) ? readFileSync(synthLog, "utf8").split("\n").filter((l) => l.includes(` sid=${sid} `)).length : 0);

// ── the IDE side: the real host class with a stubbed vscode module ─────────────────────────────────────────────
const vscodeStub = {
  workspace: { getConfiguration: () => ({ get: (k) => (k === "consoleUrl" ? base : undefined), update: async () => {} }), workspaceFolders: [], onDidChangeConfiguration: () => ({ dispose() {} }), asRelativePath: (p) => String(p) },
  env: { language: "en" }, commands: {}, extensions: {}, ViewColumn: { Active: -1 },
  window: { showInformationMessage: async () => undefined, showErrorMessage: async () => undefined, showWarningMessage: async () => undefined, activeTextEditor: undefined },
};
let ext = null;
function loadExtension() {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
  try { return require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
}
const chatHtml = () => readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");

// Every play() of the page; the muted silent clip that unlocks audio on a first gesture is filtered out when counting.
const COUNT_PLAYS = () => {
  window.__plays = [];
  const real = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { window.__plays.push({ t: Date.now(), src: String(this.src).slice(0, 40) }); return real.call(this).catch(() => {}); };
};

async function openConsole(browser, sid, { voiceOut = true } = {}) {
  const ctx = await browser.newContext();       // its own storage: the console in the editor tab's iframe and a browser tab are separate browsers
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(COUNT_PLAYS);
  await page.addInitScript((on) => localStorage.setItem("corvin.chat.voiceOut", String(on)), voiceOut);
  const open = async () => { await page.goto(`${base}/console/app/chat/${sid}`); await page.waitForSelector("textarea", { timeout: 30000 }); };
  await open();
  return {
    page, errors, reload: async () => { await page.evaluate(() => { window.__plays = []; }); await open(); },
    plays: () => page.evaluate(() => window.__plays.filter((p) => !p.src.startsWith("data:")).length),
    say: async (text) => { await page.fill("textarea", text); await page.keyboard.press("Enter"); },
  };
}

async function openIde(browser, sid, { voiceOut = true } = {}) {
  ext ??= loadExtension();
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(COUNT_PLAYS);
  await page.addInitScript(() => { window.acquireVsCodeApi = () => ({ postMessage: (m) => window.__toHost(m) }); });
  const ctl = new ext.ChatController({ globalState: { get: (k, d) => (k === "corvinos.voiceOut" ? voiceOut : d), update: async () => {} }, subscriptions: [] });
  await page.exposeFunction("__toHost", (m) => { ctl.onMessage(m).catch(() => {}); });
  ctl.view = { visible: true, webview: { postMessage: async (m) => { await page.evaluate((x) => window.dispatchEvent(new MessageEvent("message", { data: x })), m).catch(() => {}); return true; } }, onDidDispose: () => ({ dispose() {} }) };
  ctl.surfaces.add(ctl.view);
  await page.route("http://ide.test/", (r) => r.fulfill({ contentType: "text/html", body: chatHtml() }));
  await page.goto("http://ide.test/");
  await page.waitForSelector("#input", { timeout: 10000 });
  await ctl.onMessage({ type: "ready" });
  await ctl.openChat(sid);                      // the chat under test, not the one the host picks on its own
  await until(async () => ctl.conn?.connected, 15000, "ide connected");
  return { page, ctl, errors, plays: () => page.evaluate(() => window.__plays.filter((p) => !p.src.startsWith("data:")).length), say: async (text) => { await page.fill("#input", text); await page.press("#input", "Enter"); }, leave: () => ctl.dropConnection() };
}

async function newChat() {
  const c = new CorvinClient({ baseUrl: base });
  await c.login();
  const s = await c.createSession("voice single owner");
  return { sid: s.sid, drop: () => c.deleteSession(s.sid).catch(() => {}) };
}

/** Runs one scenario with the given clients on one fresh chat; resolves the play counts once the turn is over and quiet. */
async function scenario(t, make, ask) {
  const { sid, drop } = await newChat();
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const clients = [];
  t.after(async () => {
    for (const c of clients) c.leave?.();          // an open IDE connection keeps the process alive
    await browser.close();
    await drop();
  });
  const made = await make(browser, sid);
  for (const c of Object.values(made)) clients.push(c);
  await tick(1500);                              // every socket is attached before the turn starts
  await ask(made);
  await tick(5000);                              // the scripted turn takes 0.3 s; the claim, the synthesis and the play follow
  const plays = {};
  for (const [name, c] of Object.entries(made)) plays[name] = await c.plays();
  const total = Object.values(plays).reduce((a, b) => a + b, 0);
  for (const [name, c] of Object.entries(made)) assert.deepEqual(c.errors, [], `${name} page errors`);
  return { plays, total, syntheses: synths(sid), clients: made, browser, sid };
}

test("a turn asked in the IDE chat is played once there, not also by a console tab on the same chat", { skip, timeout: 120000 }, async (t) => {
  const r = await scenario(t, async (b, sid) => ({ ide: await openIde(b, sid), console: await openConsole(b, sid) }), (c) => c.ide.say("Wie spaet ist es?"));
  assert.deepEqual(r.plays, { ide: 1, console: 0 });
  assert.equal(r.syntheses, 1, "and only one synthesis ran");
});

test("a turn asked in the console is played once there, not also by the IDE chat or a second console tab", { skip, timeout: 120000 }, async (t) => {
  const r = await scenario(t, async (b, sid) => ({ console: await openConsole(b, sid), other: await openConsole(b, sid), ide: await openIde(b, sid) }), (c) => c.console.say("Wie spaet ist es?"));
  assert.deepEqual(r.plays, { console: 1, other: 0, ide: 0 });
  assert.equal(r.syntheses, 1);
});

test("the IDE chat alone, and the console alone, each play their own turn once (the other path is absent)", { skip, timeout: 120000 }, async (t) => {
  const a = await scenario(t, async (b, sid) => ({ ide: await openIde(b, sid) }), (c) => c.ide.say("Frage"));
  assert.deepEqual(a.plays, { ide: 1 });
  const b = await scenario(t, async (b2, sid) => ({ console: await openConsole(b2, sid) }), (c) => c.console.say("Frage"));
  assert.deepEqual(b.plays, { console: 1 });
});

// The answer the sandbox console gives has narration and a tool call before the closing text (voice_sandbox_console.py).
const players = (page) => page.evaluate(() => [...document.querySelectorAll(".msg.assistant .artifact.voice audio")]
  .map((a) => ({ height: Math.round(a.getBoundingClientRect().height), src: a.src.slice(0, 5), duration: Math.round(a.duration), error: a.error && a.error.code })));
const OPEN_PLAYER = [{ height: 28, src: "blob:", duration: 2, error: null }];

test("the IDE chat shows the summary's player under the answer and plays it; the player is still there after a restart", { skip, timeout: 120000 }, async (t) => {
  const r = await scenario(t, async (b, sid) => ({ ide: await openIde(b, sid) }), (c) => c.ide.say("Frage"));
  assert.deepEqual(r.plays, { ide: 1 });
  assert.deepEqual(await players(r.clients.ide.page), OPEN_PLAYER);
  const again = await openIde(r.browser, r.sid);          // a new window: nothing but the console's record is left
  t.after(() => again.leave());
  await tick(1500);
  assert.deepEqual(await players(again.page), OPEN_PLAYER, "found again under its answer");
  assert.equal(await again.plays(), 0, "a restart does not read old answers aloud");
});

test("the chat is opened again while the answer runs: the summary is still made, shown and played, once", { skip: skip || !process.env.VOICE_SB_SLOW && "needs a slow turn (VOICE_SB_TURN_S=3, VOICE_SB_SLOW=1)", timeout: 120000 }, async (t) => {
  const r = await scenario(t, async (b, sid) => ({ ide: await openIde(b, sid) }), async (c) => {
    await c.ide.say("Frage");
    await until(() => c.ide.ctl.conn?.busy, 5000, "sent");
    await tick(500);
    await c.ide.ctl.openChat(c.ide.ctl.sid);               // what a chat switch and back, or a window reload, does
    await tick(4000);
  });
  assert.deepEqual(r.plays, { ide: 1 });
  assert.equal(r.syntheses, 1);
  assert.deepEqual(await players(r.clients.ide.page), OPEN_PLAYER, "the history reload at the end of a joined turn keeps the one player");
});

test("failover: the IDE chat that asked closes at once - the console tab speaks it, once, so the turn is not silent", { skip, timeout: 120000 }, async (t) => {
  const r = await scenario(t, async (b, sid) => ({ ide: await openIde(b, sid), console: await openConsole(b, sid) }), async (c) => {
    await c.ide.say("Frage");
    await until(() => c.ide.ctl.conn?.busy, 5000, "sent");
    await tick(200);                             // the console has started the turn (it takes 0.3 s); the window then closes
    c.ide.leave();
  });
  assert.deepEqual(r.plays, { ide: 0, console: 1 });
  assert.equal(r.syntheses, 1);
});

test("mute is respected: a muted IDE chat lets the console speak; everything muted stays silent", { skip, timeout: 120000 }, async (t) => {
  const a = await scenario(t, async (b, sid) => ({ ide: await openIde(b, sid, { voiceOut: false }), console: await openConsole(b, sid) }), (c) => c.ide.say("Frage"));
  assert.deepEqual(a.plays, { ide: 0, console: 1 }, "the IDE did not claim the voice, the watcher with Voice on speaks");
  const b = await scenario(t, async (b2, sid) => ({ ide: await openIde(b2, sid, { voiceOut: false }), console: await openConsole(b2, sid, { voiceOut: false }) }), (c) => c.ide.say("Frage"));
  assert.deepEqual(b.plays, { ide: 0, console: 0 });
  assert.equal(b.syntheses, 0);
});

test("a reload does not replay a summary that was already spoken", { skip, timeout: 120000 }, async (t) => {
  const r = await scenario(t, async (b, sid) => ({ console: await openConsole(b, sid) }), (c) => c.console.say("Frage"));
  assert.deepEqual(r.plays, { console: 1 });
  await r.clients.console.reload();
  await tick(4000);
  assert.equal(await r.clients.console.plays(), 0, "the reloaded page plays nothing");
  assert.equal(r.syntheses, 1);
});
