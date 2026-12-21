// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=layout-diag, CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR) against the console
// CORVIN_URL names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Diagnosis of the window layout the operator sees (plugin ADR-0036):
// a code file open, then Tasks, Decision and Voice Summary opened from the Windows list as a person does; it reports the OS windows,
// the editor groups (columns) and which side bar holds the chat and the Windows list, and takes a picture (CORVIN_E2E_SHOT_NAME).
// CORVIN_E2E_SETTINGS carries the settings to diagnose (e.g. the operator's workbench.sideBar.location). Cleanup: tabs closed.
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
    await waitFor(async () => (await ctl.consolePanels.refresh()).length > 0, 20000, "the console's catalog");
    const doc = await vscode.workspace.openTextDocument(path.join(__dirname, "..", "src", "windowsTree.js"));
    await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.One });
    for (const arg of ["core:decision", "core:voice"]) { await vscode.commands.executeCommand("corvinos.windows.open", arg); await sleep(1500); }
    await vscode.commands.executeCommand("corvinos.consolePanel.openVsLook", "initiatives");
    await sleep(4000);
    await vscode.commands.executeCommand("corvinos.windows.focus");
    await sleep(1500);
    const groups = vscode.window.tabGroups.all.map((g) => `column ${g.viewColumn}: ${g.tabs.map((t) => t.label).join(", ")}`);
    const parts = await page.evaluate(() => {
      const vis = (sel) => { const e = document.querySelector(sel); return !!(e && e.offsetParent !== null && e.getBoundingClientRect().width > 0); };
      const box = (sel) => { const e = document.querySelector(sel); if (!e || e.offsetParent === null) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; };
      const titles = (sel) => [...document.querySelectorAll(`${sel} .pane-header .title, ${sel} .composite.title h2`)].map((e) => e.textContent.trim()).filter(Boolean);
      return { sidebar: vis(".part.sidebar") ? { ...box(".part.sidebar"), views: titles(".part.sidebar") } : null,
        auxiliarybar: vis(".part.auxiliarybar") ? { ...box(".part.auxiliarybar"), views: titles(".part.auxiliarybar") } : null,
        editor: box(".part.editor") };
    });
    const windows = (await cdp.windows()).length;
    console.log(`[ld-e2e] settings: ${process.env.CORVIN_E2E_SETTINGS || "defaults"}`);
    console.log(`[ld-e2e] OS windows: ${windows}; editor columns: ${groups.length} -> ${groups.join(" | ")}`);
    console.log(`[ld-e2e] parts: ${JSON.stringify(parts)}`);
    const cmds = (await vscode.commands.getCommands(true)).filter((c) => /^(workbench|views?)\./.test(c) && /(collapse|expand|maximi|toggleView|moveView|pane)/i.test(c));
    console.log(`[ld-e2e] commands: ${cmds.join(", ")}`);
    if (process.env.CORVIN_E2E_SHOT_DIR && process.env.CORVIN_E2E_SHOT_NAME) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(1500); await cdp.shot(process.env.CORVIN_E2E_SHOT_NAME); }
  } finally {
    for (const g of vscode.window.tabGroups.all) for (const t of g.tabs) await vscode.window.tabGroups.close(t).catch(() => {});
    for (const [, o] of [...ctl.consolePanels.open]) { try { o.panel.dispose(); } catch { /* gone */ } }
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
  }
  console.log("[ld-e2e] done");
}

module.exports = { run };
