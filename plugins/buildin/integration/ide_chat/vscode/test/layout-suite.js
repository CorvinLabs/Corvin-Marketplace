// Runs INSIDE a real VS Code twice with the SAME profile (test/run.js with CORVIN_E2E_PROFILE_DIR, CORVIN_E2E_SUITE=layout) against the
// console CORVIN_URL names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). The saved window layout (ADR-0025):
//
//   CORVIN_E2E_PHASE=arrange - the person arranges: preset "Workbench" (Task Manager + Knowledge as tabs), then the Task Manager into its
//     own window, the side chat into its own window, a chat window (own window) with its own new chat, the Windows list ordered "chats
//     first"; the layout is saved; VS Code ends.
//   CORVIN_E2E_PHASE=restore - VS Code starts again with that profile: the Task Manager is back in its own window, Knowledge as a tab, the
//     side chat in its own window, the chat window with THE SAME chat in its own window, the list still "chats first"; screenshots of the
//     Settings (Windows & Layout) and of the windows; everything this test made is removed.
// The phases share <profile>/layout-e2e.json (the chats that existed before, the chat window's chat).
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const cdp = require("./cdp");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitFor(pred, ms, what) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => {
      let v;
      try { v = await pred(); } catch { v = false; }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting for ${what}`));
      setTimeout(tick, 300);
    };
    tick();
  });
}

async function run() {
  assert.ok(process.env.CORVIN_URL && process.env.CORVIN_E2E_PROFILE_DIR, "CORVIN_URL and CORVIN_E2E_PROFILE_DIR are set");
  const stateFile = path.join(process.env.CORVIN_E2E_PROFILE_DIR, "layout-e2e.json");
  const phase = process.env.CORVIN_E2E_PHASE;
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  if (phase === "arrange") fs.writeFileSync(stateFile, JSON.stringify({ before: (await probe.listSessions({ includeSide: true })).map((s) => s.sid) }));
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "the main chat");
  const page = await cdp.workbench();
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
  const P = ctl.layout.places;
  // this suite arranges windows of their own on purpose (the default is embedded since 0.6.41)
  if (phase === "arrange") await vscode.workspace.getConfiguration("corvinos").update("windows.openIn", "window", vscode.ConfigurationTarget.Global);
  const placeOf = (id) => (P[id].panel() ? (P[id].panel().__corvinFloating ? "window" : "tab") : "closed");

  if (phase === "arrange") {
    try { await arrange(); } catch (e) {
      // a failed first start removes what it made at once (the restore phase that would do it does not run then)
      const before = new Set(state.before || []);
      for (const w of [...ctl.chatWindows.list]) w.panel.dispose();
      await sleep(1000);
      for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
      throw e;
    }
    return;
  }
  async function arrange() {
    assert.strictEqual(ctl.layout.saved(), null, "a fresh profile has no saved layout");
    await ctl.layoutRestored;                           // the start's own restore (nothing to restore here) is over
    await vscode.commands.executeCommand("corvinos.applyLayout", "workbench");
    assert.deepStrictEqual([placeOf("tasks"), placeOf("kb")], ["tab", "tab"], "the Workbench preset: Task Manager and Knowledge as tabs");
    const moved = await vscode.commands.executeCommand("corvinos.windows.toWindow", "core:tasks");
    console.log(`[layout-e2e] task manager move: ${JSON.stringify(moved === undefined ? "undefined" : typeof moved === "object" ? "panel" : moved)}; tasks=${placeOf("tasks")} kb=${placeOf("kb")}; groups: ${vscode.window.tabGroups.all.map((g) => `${g.viewColumn}:[${g.tabs.map((t) => t.label).join(",")}]`).join(" ")}`);
    const tasksPanel0 = P.tasks.panel();
    await vscode.commands.executeCommand("corvinos.windows.toWindow", "core:side");
    console.log(`[layout-e2e] after side: tasks=${placeOf("tasks")} same panel=${P.tasks.panel() === tasksPanel0}`);
    await vscode.commands.executeCommand("corvinos.openChatWindow");
    console.log(`[layout-e2e] after chat window: tasks=${placeOf("tasks")} same panel=${P.tasks.panel() === tasksPanel0}`);
    const cw = ctl.chatWindows.list[0];
    await waitFor(() => cw.ctl.connState === "connected" && cw.ctl.sid, 40000, "the chat window connected");
    await vscode.workspace.getConfiguration("corvinos").update("windows.listOrder", "chats-corvinos-plugins", vscode.ConfigurationTarget.Global);
    await sleep(2000);
    const snap = await ctl.layout.saveNow();
    console.log(`[layout-e2e] saved: ${JSON.stringify(snap)}`);
    assert.deepStrictEqual([snap.core.tasks, snap.core.kb, snap.core.side], ["window", "tab", "window"]);
    assert.deepStrictEqual(snap.chats, [{ sid: cw.ctl.sid, place: "window" }]);
    fs.writeFileSync(stateFile, JSON.stringify({ ...state, chatSid: cw.ctl.sid }));
    await sleep(1500);                                  // the state reaches the profile before VS Code ends
    console.log("[layout-e2e] arranged and saved; VS Code ends now");
  }

  // restore
  try {
    const restored = await ctl.layoutRestored;
    console.log(`[layout-e2e] at the start: saved=${JSON.stringify(ctl.layout.saved())} restored=${!!restored} now=${JSON.stringify(ctl.layout.snapshot())} touched=${ctl.layout.touched} once=${ctl.layout.restoredOnce}`);
    await waitFor(() => placeOf("tasks") === "window" && placeOf("kb") === "tab" && placeOf("side") === "window", 30000, "the CorvinOS windows back in place");
    const cw = await waitFor(() => ctl.chatWindows.list[0], 20000, "the chat window back");
    await waitFor(() => cw.ctl.connState === "connected" && cw.ctl.sid, 40000, "the chat window connected");
    assert.strictEqual(cw.ctl.sid, state.chatSid, "the chat window has its own chat again");
    assert.strictEqual(cw.panel.__corvinFloating, true, "in a window of its own again");
    const groups = ctl.windowsTree.getChildren().map((g) => g.id).filter((id) => ["group:chats", "group:core", "group:plugins"].includes(id));
    assert.deepStrictEqual(groups, ["group:chats", "group:core", "group:plugins"], "the Windows list keeps its order");
    // the tab is in the MAIN window (its tab strip), not in a floating one
    const mainTabs = async () => (await page.locator(".tabs-container .tab .label-name").allInnerTexts()).map((x) => x.trim());
    await waitFor(async () => (await mainTabs()).includes("CorvinOS Knowledge"), 15000, "Knowledge as a tab in the main window");
    const n = (await cdp.windows()).length;
    console.log(`[layout-e2e] restored after the restart: tasks=window, kb=tab, side=window, chat window ${cw.ctl.sid} in its own window, list chats-first; VS Code windows: ${n}`);
    assert.ok(n >= 4, "the main window and three windows of their own");

    if (process.env.CORVIN_E2E_SHOT_DIR) {
      fs.mkdirSync(process.env.CORVIN_E2E_SHOT_DIR, { recursive: true });
      await vscode.commands.executeCommand("notifications.clearAll").catch(() => {});
      // the settings, on its "Windows & Layout" category, in the main window beside the CorvinOS list
      await vscode.commands.executeCommand("corvinos.openSettings");
      await vscode.commands.executeCommand("workbench.view.extension.corvinos");
      await sleep(1500);
      await cdp.inWebviews("nav.cats", (d) => {
        const b = [...d.querySelectorAll("nav.cats button")].find((x) => /Windows/.test(x.textContent));
        if (b) b.click();
        return !!b;
      });
      await sleep(800);
      await cdp.shot("corvin-settings-windows-and-layout.png");
      let i = 0;
      for (const p of await cdp.windows()) {
        i++;
        if (i === 1) continue;
        await p.setViewportSize({ width: 900, height: 650 }).catch(() => {});
        await sleep(800);
        const file = path.join(process.env.CORVIN_E2E_SHOT_DIR, `layout-win-${i}.png`);
        await p.screenshot({ path: file }).catch(() => {});
        console.log(`[cdp] window ${i}: ${await p.title().catch(() => "?")} -> ${file}`);
      }
    }
    // "Dock" brings a floating chat window back into the main window (VS Code's "Restore Editors into Main Window")
    const before = (await cdp.windows()).length;
    await vscode.commands.executeCommand("corvinos.windows.dock", `chatwin:${cw.id}`);
    await waitFor(async () => (await mainTabs()).some((t) => t.startsWith("Chat:")), 15000, "the chat window as a tab in the main window").catch(async (e) => {
      console.log(`[layout-e2e] after dock: main tabs ${JSON.stringify(await mainTabs())}; windows ${JSON.stringify(await Promise.all((await cdp.windows()).map((p) => p.title())))}; panel title ${cw.panel.title}`);
      throw e;
    });
    await waitFor(async () => (await cdp.windows()).length === before - 1, 15000, "its floating window gone");
    assert.ok(!cw.panel.__corvinFloating, "the chat window no longer floats");
    console.log(`[layout-e2e] docked: the chat window is a tab in the main window again; VS Code windows: ${(await cdp.windows()).length}`);
  } finally {
    for (const w of [...ctl.chatWindows.list]) w.panel.dispose();
    ctl.layout.stop();
    if (state.chatSid) await probe.deleteSession(state.chatSid).catch(() => {});
    await sleep(1000);
    const before = new Set(state.before || []);
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const left = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[layout-e2e] cleanup: ${left.length} new chat(s) left`);
    assert.strictEqual(left.length, 0, "every chat this test made is gone again");
  }
  console.log("[layout-e2e] done");
}

module.exports = { run };
