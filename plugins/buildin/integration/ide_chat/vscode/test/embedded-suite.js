// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=embedded, CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR) against the console CORVIN_URL
// names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). The default since 0.6.41 (operator correction): every further view opens
// EMBEDDED in the same VS Code window - no new OS window:
//
//   a second chat ("New chat window"), the Task Manager, Knowledge and CorvinTV from the Windows list, and a plugin window opened without a
//   place: each is a tab in the main window's tab strip (or, for the plugin window, its side-bar slot), the number of VS Code windows stays
//   1, and they form one block (one editor group). Screenshot (CORVIN_E2E_SHOT_DIR): corvin-views-embedded-in-one-window.png.
// It installs one plugin window of its own (e2e- id) and removes it; its chats are removed again.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const assert = require("assert");
const cdp = require("./cdp");

const SKETCH = path.join(__dirname, "..", "..", "..", "sketch_window", "sketch_window.corvin-surface.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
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
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "the main chat");
  await ctl.layoutRestored;
  const page = await cdp.workbench();
  await page.setViewportSize({ width: 1500, height: 900 }).catch(() => {});
  const mainTabs = async () => (await page.locator(".tabs-container .tab .label-name").allInnerTexts()).map((x) => x.trim());
  let pid = null;
  try {
    assert.strictEqual(vscode.workspace.getConfiguration("corvinos").get("windows.openIn"), "docked", "the default is embedded");
    const n0 = (await cdp.windows()).length;
    assert.strictEqual(n0, 1, "one VS Code window at the start");

    // a second chat, the Task Manager, Knowledge and CorvinTV - the way a person opens them
    await vscode.commands.executeCommand("corvinos.openChatWindow");
    const cw = ctl.chatWindows.list[0];
    await waitFor(() => cw.ctl.connState === "connected" && cw.ctl.sid, 40000, "the second chat connected");
    await vscode.commands.executeCommand("corvinos.openTaskManager");
    await vscode.commands.executeCommand("corvinos.windows.open", "core:kb");
    await vscode.commands.executeCommand("corvinos.windows.open", "core:video");
    // a plugin window opened without a place: its declared place, embedded (the sketch window declares a tab)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvin-embedded-"));
    const shipped = JSON.parse(fs.readFileSync(SKETCH, "utf8"));
    const doc = { ...shipped, surface: { ...shipped.surface, id: "e2e-sketch-embedded", title: "Sketch an idea" } };
    delete doc.integrity;
    doc.integrity = { sha256: crypto.createHash("sha256").update(canonical(doc), "utf8").digest("hex") };
    fs.writeFileSync(path.join(dir, "s.corvin-surface.json"), JSON.stringify(doc));
    pid = (await ctl.surfaceHost.importFile(vscode.Uri.file(path.join(dir, "s.corvin-surface.json")), { confirm: async () => true })).plugin_id;
    await sleep(2500);

    const tabs = await mainTabs();
    for (const want of ["CorvinOS Tasks", "CorvinOS Knowledge", "CorvinTV", "Sketch an idea"]) assert.ok(tabs.includes(want), `"${want}" is a tab in this window: ${JSON.stringify(tabs)}`);
    assert.ok(tabs.some((t) => t.startsWith("Chat:")), `the second chat is a tab in this window: ${JSON.stringify(tabs)}`);
    const n1 = (await cdp.windows()).length;
    assert.strictEqual(n1, 1, `no new VS Code window opened (windows: ${n1})`);
    assert.strictEqual(ctl.surfaceHost.placeOf(pid).place, "tab");
    assert.ok(!cw.panel.__corvinFloating && !ctl.tasksPanel.panel.__corvinFloating, "nothing floats");
    // one block: every CorvinOS tab in the same editor group
    const cols = new Set([cw.panel, ctl.tasksPanel.panel, ctl.viewPanels.kb.panel, ctl.viewPanels.video.panel, ctl.surfaceHost.tabs.get(pid)].map((p) => p.viewColumn));
    assert.strictEqual(cols.size, 1, `one block (editor group): ${[...cols]}`);
    console.log(`[embedded-e2e] default docked; second chat, Task Manager, Knowledge, CorvinTV and a plugin window are tabs in ONE window (VS Code windows: ${n1}), one editor group; tabs: ${tabs.join(" | ")}`);

    if (process.env.CORVIN_E2E_SHOT_DIR) {
      await vscode.commands.executeCommand("workbench.view.extension.corvinos");
      ctl.tasksPanel.panel.reveal(undefined, false);
      await vscode.commands.executeCommand("notifications.clearAll").catch(() => {});
      await sleep(2500);
      await cdp.shot("corvin-views-embedded-in-one-window.png");
    }
  } finally {
    for (const w of [...ctl.chatWindows.list]) w.panel.dispose();
    for (const p of [ctl.tasksPanel, ...Object.values(ctl.viewPanels || {})]) p.close();
    if (pid) {
      await ctl.surfaceHost.close(pid).catch(() => {});
      await probe._request("POST", `/v1/console/plugins/${pid}/disable`).catch(() => {});
      await probe._request("DELETE", `/v1/console/plugins/${pid}`).catch(() => {});
    }
    await sleep(1500);
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid))) {
      if ((s.turn_count ?? 0) === 0) await probe.deleteSession(s.sid).catch(() => {});
    }
    const leftC = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    const leftW = ((await probe.ideSurfaces()).surfaces || []).filter((s) => s.plugin_id.startsWith("surface-e2e-"));
    console.log(`[embedded-e2e] cleanup: ${leftC.length} new chat(s), ${leftW.length} e2e window(s) left`);
    assert.strictEqual(leftC.length + leftW.length, 0, "everything this run made is gone again");
  }
  console.log("[embedded-e2e] done");
}

module.exports = { run };
