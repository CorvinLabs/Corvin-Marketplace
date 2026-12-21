// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=sidebar, CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR) against the console CORVIN_URL
// names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Decision and Voice Summary left the chat's side bar (plugin ADR-0033):
//   1. the chat's side bar (VS Code's secondary side bar) shows the chat and no Decision / Voice Summary section - read from the
//      workbench's DOM, and the installed manifest registers no such view;
//   2. a real click on Workspace > Decision and Workspace > Voice Summary in the Windows list opens each as a tab in the main window;
//      a click on a knowledge reference puts a real decision, rendered, into the Decision tab; Voice Summary shows the active file;
//   3. "Open in own window" puts each into a VS Code window of its own; "Dock" brings each back as a tab in the main window.
// Cleanup: both panels closed, the empty chat of the first connect removed.
"use strict";
const vscode = require("vscode");
const assert = require("assert");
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
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  const cdp = require("./cdp");
  const page = await cdp.workbench();
  await page.setViewportSize({ width: 1600, height: 1000 });
  try {
    await vscode.commands.executeCommand("corvinos.openChat");
    await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "a connected chat");
    await sleep(1500);

    // 1. the chat's side bar holds the chat only
    const right = ext.packageJSON.contributes.views.corvinosRight.map((v) => v.id);
    assert.deepStrictEqual(right, ["corvinos.chatRight"], "the installed manifest: the chat's side bar is the chat only");
    const allViews = Object.values(ext.packageJSON.contributes.views).flat().map((v) => v.id);
    assert.ok(!allViews.includes("corvinos.decision") && !allViews.includes("corvinos.voiceSummary"), "no Decision / Voice Summary view anywhere");
    const aux = await waitFor(async () => {
      const r = await page.evaluate(() => {
        const bar = document.querySelector(".part.auxiliarybar");
        if (!bar || bar.offsetParent === null) return null;
        const heads = [...bar.querySelectorAll(".pane-header .title, .composite.title .title-label h2, .composite.title h2")].map((e) => e.textContent.trim()).filter(Boolean);
        return { heads, text: bar.innerText.slice(0, 4000) };
      });
      return r && r.heads.length ? r : false;
    }, 20000, "the chat's side bar on screen");
    console.log(`[sb-e2e] chat side bar titles: ${JSON.stringify(aux.heads)}`);
    assert.ok(aux.heads.some((h) => /chat/i.test(h)), "the chat is there");
    assert.ok(!aux.heads.some((h) => /decision|voice summary/i.test(h)), `no Decision / Voice Summary section: ${aux.heads}`);
    if (process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(800); await cdp.shot("corvin-chat-sidebar-chat-only.png"); }

    // 2. both from the Windows menu (Workspace), by a real click on their rows
    const doc = await vscode.workspace.openTextDocument(path.join(__dirname, "..", "..", "docs", "ADR-0033-decision-and-voice-summary-leave-the-chat-side-bar.md"));
    await vscode.window.showTextDocument(doc, { preview: false });
    const workspace = ctl.windowsTree.getChildren(ctl.windowsTree.getChildren().find((g) => g.id === "group:core")).map((t) => t.label);
    assert.ok(workspace.includes("Decision") && workspace.includes("Voice Summary"), `Workspace lists both: ${workspace}`);
    await vscode.commands.executeCommand("corvinos.windows.focus");
    await sleep(1200);
    const row = (label) => page.locator(".monaco-list-row").filter({ has: page.getByText(label, { exact: true }) }).first();
    const tabOf = (title) => vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.label === title);

    await row("Decision").click();
    await waitFor(() => ctl.decisionView.panel, 15000, "the Decision panel from its row");
    assert.ok(!ctl.decisionView.panel.__corvinFloating && tabOf("Decision"), "Decision opened as a tab in the main window");
    const ent = (await probe._request("GET", "/v1/console/plugins/corvin-knowledge/doc/ADR-2370?project=corvin").catch(() => null)) ? "ADR-2370" : null;
    assert.ok(ent, "the console serves ADR-2370 for the reference click");
    assert.strictEqual(await ctl.openEntityRendered({ id: ent, project: "corvin" }), true, "a knowledge reference is shown rendered");
    const decText = await waitFor(async () => {
      const r = await cdp.inWebviews("#d-root", (d) => `${(d.getElementById("d-title") || {}).innerText || ""} | ${((d.getElementById("d-body") || {}).innerText || "").slice(0, 160)}`);
      return r.find((x) => x && /2370|element/i.test(x)) || false;
    }, 30000, "the decision rendered in the Decision tab");
    console.log(`[sb-e2e] Workspace > Decision: a tab in the main window; the reference ADR-2370 rendered in it: "${decText.replace(/\s+/g, " ").slice(0, 140)}"`);

    await vscode.window.showTextDocument(doc, { preview: false });
    await vscode.commands.executeCommand("corvinos.windows.focus");
    await sleep(800);
    await row("Voice Summary").click();
    await waitFor(() => ctl.voiceSummaryView.panel, 15000, "the Voice Summary panel from its row");
    assert.ok(!ctl.voiceSummaryView.panel.__corvinFloating && tabOf("Voice Summary"), "Voice Summary opened as a tab in the main window");
    let seen = [];
    const vsText = await waitFor(async () => {
      seen = await cdp.inWebviews("#qa", (d) => `${(d.getElementById("file") || {}).innerText || ""} | ${(d.getElementById("status") || {}).innerText || ""}`);
      return seen.find((x) => x && /ADR-0033/.test(x)) || false;
    }, 30000, "Voice Summary showing the active file").catch((e) => { console.log(`[sb-e2e] Voice Summary page shows: ${JSON.stringify(seen)}; active target: ${JSON.stringify(ctl.voiceSummary.activeTarget() && ctl.voiceSummary.activeTarget().filePath)}`); throw e; });
    console.log(`[sb-e2e] Workspace > Voice Summary: a tab in the main window, showing the active file: "${vsText.replace(/\s+/g, " ").slice(0, 120)}"`);
    if (process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(1500); await cdp.shot("corvin-decision-voice-summary-as-tabs.png"); }

    // 3. own window and back
    const n0 = (await cdp.windows()).length;
    await vscode.commands.executeCommand("corvinos.windows.toWindow", "core:decision");
    await waitFor(async () => ctl.decisionView.panel && ctl.decisionView.panel.__corvinFloating && (await cdp.windows()).length > n0, 20000, "Decision in a window of its own");
    await vscode.commands.executeCommand("corvinos.windows.toWindow", "core:voice");
    await waitFor(async () => ctl.voiceSummaryView.panel && ctl.voiceSummaryView.panel.__corvinFloating && (await cdp.windows()).length > n0 + 1, 20000, "Voice Summary in a window of its own");
    console.log(`[sb-e2e] "Open in own window": both in VS Code windows of their own (windows: ${n0} -> ${(await cdp.windows()).length})`);
    await vscode.commands.executeCommand("corvinos.windows.dock", "core:decision");
    await vscode.commands.executeCommand("corvinos.windows.dock", "core:voice");
    await waitFor(async () => ctl.decisionView.panel && !ctl.decisionView.panel.__corvinFloating && ctl.voiceSummaryView.panel && !ctl.voiceSummaryView.panel.__corvinFloating
      && (await cdp.windows()).length === n0 && tabOf("Decision") && tabOf("Voice Summary"), 20000, "both back as tabs in the main window");
    const again = await waitFor(async () => (await cdp.inWebviews("#d-root", (d) => (d.getElementById("d-title") || {}).innerText || "")).find((x) => /2370|element/i.test(x || "")) || false, 20000, "the decision still shown after docking");
    console.log(`[sb-e2e] "Dock": both back as tabs in the main window (windows: ${(await cdp.windows()).length}); the Decision tab still shows "${again.trim().slice(0, 80)}"`);
  } finally {
    try { if (ctl.decisionView.panel) ctl.decisionView.panel.dispose(); } catch { /* gone */ }
    try { if (ctl.voiceSummaryView.panel) ctl.voiceSummaryView.panel.dispose(); } catch { /* gone */ }
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const left = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[sb-e2e] cleanup: ${left.length} new chat(s) left`);
  }
  console.log("[sb-e2e] done");
}

module.exports = { run };
