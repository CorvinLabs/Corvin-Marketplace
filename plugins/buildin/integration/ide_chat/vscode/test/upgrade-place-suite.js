// Runs INSIDE a real VS Code, THREE times with ONE kept profile (test/run.js, CORVIN_E2E_SUITE=upgrade-place, CORVIN_E2E_PROFILE_DIR,
// CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR) against the console CORVIN_URL names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). The
// operator's real case (plugin ADR-0036 amendment 2): a profile WITH history, upgraded.
//   CORVIN_E2E_PHASE=old     - the OLD package (VSIX=... 0.6.73) with the operator's settings: workbench.sideBar.location "right" and the
//                              "right" an earlier choice wrote into corvinos.chat.location. The chat is in the other side bar - on the LEFT.
//   CORVIN_E2E_PHASE=upgrade - the same profile, the new code: on its first start the chat is moved once under the Windows menu in the
//                              right side bar, with a notice and Undo; the setting now says "left".
//   CORVIN_E2E_PHASE=restart - VS Code starts again: nothing moves a second time, the chat stays under Windows on the right.
// Cleanup: the empty chats each start made are removed (state file in the profile).
"use strict";
const vscode = require("vscode");
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, ms, what) {
  const t0 = Date.now();
  for (;;) {
    let v;
    try { v = await pred(); } catch { v = false; }
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await sleep(300);
  }
}

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  assert.ok(process.env.CORVIN_E2E_PROFILE_DIR && process.env.CORVIN_E2E_CDP_PORT, "a kept profile and CDP");
  const phase = process.env.CORVIN_E2E_PHASE;
  const stateFile = path.join(process.env.CORVIN_E2E_PROFILE_DIR, "upgrade-place-e2e.json");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  if (phase === "old") fs.writeFileSync(stateFile, JSON.stringify({ before: (await probe.listSessions({ includeSide: true })).map((s) => s.sid) }));
  const before = new Set(JSON.parse(fs.readFileSync(stateFile, "utf8")).before);
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  const cdp = require("./cdp");
  const page = await cdp.workbench();
  await page.setViewportSize({ width: 1600, height: 1000 });
  const conf = () => vscode.workspace.getConfiguration("corvinos");
  const where = () => page.evaluate(() => {
    const part = (sel) => { const e = document.querySelector(sel); if (!e || e.offsetParent === null) return null; const r = e.getBoundingClientRect();
      return { x: Math.round(r.x), title: ((e.querySelector(".composite.title h2") || {}).textContent || "").trim(),
        panes: [...e.querySelectorAll(".pane-header")].map((h) => ((h.querySelector(".title") || {}).textContent || "").trim()).filter(Boolean) }; };
    const ed = document.querySelector(".part.editor").getBoundingClientRect();
    return { editorX: Math.round(ed.x), sidebar: part(".part.sidebar"), aux: part(".part.auxiliarybar") };
  });
  try {
    console.log(`[up-e2e] phase ${phase}: extension ${ext.packageJSON.version}; settings: chat.location=${JSON.stringify(conf().inspect("chat.location").globalValue)}, sideBar.location=${vscode.workspace.getConfiguration("workbench").get("sideBar.location")}`);
    if (phase === "upgrade" || phase === "restart") {
      const moved = await ctl.chatPlaceMigration;
      console.log(`[up-e2e] the one-time move on this start: ${moved}`);
      assert.strictEqual(moved, phase === "upgrade" ? "moved" : null, phase === "upgrade" ? "the first start of the new version moves the chat" : "never a second time");
      assert.strictEqual(conf().inspect("chat.location").globalValue, "left", "the setting now says: with the Windows menu");
    }
    await vscode.commands.executeCommand("corvinos.openChat");
    await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "a connected chat");
    await sleep(2500);
    const w = await waitFor(async () => { const x = await where(); return (phase === "old" ? x.aux : x.sidebar) ? x : false; }, 15000, "the side bars drawn");
    console.log(`[up-e2e] side bars: ${JSON.stringify(w)}`);
    if (phase === "old") {
      assert.ok(w.aux && /corvinos/i.test(w.aux.title) && w.aux.x < w.editorX, "before: the chat is apart, in the other side bar on the LEFT");
      console.log("[up-e2e] old version: the chat stands apart on the left (the operator's report reproduced)");
      if (process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(1200); await cdp.shot("corvin-chat-upgrade-1-before-left-apart.png"); }
    } else {
      const sb = w.sidebar;
      assert.ok(sb && /corvinos/i.test(sb.title) && sb.x > w.editorX, `the CorvinOS side bar on the right: ${JSON.stringify(sb)}`);
      assert.ok(sb.panes.indexOf("Windows") >= 0 && sb.panes.indexOf("Windows") < sb.panes.indexOf("Chat"), `Windows, then the chat under it: ${sb.panes}`);
      // the left side bar, which held only the CorvinOS chat, is closed by the move - no chat of any kind left there
      assert.strictEqual(w.aux, null, `the left side bar is closed by the move${phase === "restart" ? " and stays closed after a restart" : ""}: ${JSON.stringify(w.aux)}`);
      assert.strictEqual(vscode.workspace.getConfiguration("workbench").get("secondarySideBar.defaultVisibility"), "hidden", "VS Code keeps that bar closed");
      assert.ok(!w.aux || !/corvinos/i.test(w.aux.title), `no CorvinOS chat apart on the left: ${JSON.stringify(w.aux)}`);
      console.log(`[up-e2e] ${phase}: the chat is under Windows in the right side bar (${sb.panes.join(" > ")}), nothing of CorvinOS on the left`);
      if (process.env.CORVIN_E2E_SHOT_DIR) {
        if (phase === "restart") await vscode.commands.executeCommand("notifications.clearAll");
        await sleep(1500);
        await cdp.shot(phase === "upgrade" ? "corvin-chat-upgrade-2-moved-under-windows.png" : "corvin-chat-upgrade-3-after-restart.png");
      }
    }
  } finally {
    await sleep(500);
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const left = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[up-e2e] cleanup: ${left.length} new chat(s) left`);
  }
  console.log("[up-e2e] done");
}

module.exports = { run };
