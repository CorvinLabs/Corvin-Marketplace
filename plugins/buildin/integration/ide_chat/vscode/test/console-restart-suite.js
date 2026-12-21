// Runs INSIDE a real VS Code, TWICE with the same profile (test/run.js with CORVIN_E2E_PROFILE_DIR; CORVIN_E2E_SUITE=console-restart), against
// the console CORVIN_URL names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Console windows survive a real restart (ADR-2368, T-0669):
//   CORVIN_E2E_PHASE=arrange - Workflows as an editor tab, Forge in a window of its own; the layout is saved; VS Code quits.
//   CORVIN_E2E_PHASE=restore - VS Code starts again: once the console's catalog is known, Workflows is back as a tab and Forge in its own
//                              window, each showing its console page embedded (read over CDP when CORVIN_E2E_CDP_PORT is set).
// The phases share <profile>/console-restart-e2e.json (the chats that existed before). Cleanup in the restore phase.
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
  assert.ok(process.env.CORVIN_E2E_PROFILE_DIR, "a profile that outlives the run");
  const phase = process.env.CORVIN_E2E_PHASE;
  assert.ok(phase === "arrange" || phase === "restore", "CORVIN_E2E_PHASE is arrange or restore");
  const stateFile = path.join(process.env.CORVIN_E2E_PROFILE_DIR, "console-restart-e2e.json");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  if (phase === "arrange") fs.writeFileSync(stateFile, JSON.stringify({ before: (await probe.listSessions({ includeSide: true })).map((s) => s.sid) }));
  const before = new Set(JSON.parse(fs.readFileSync(stateFile, "utf8")).before);
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "a connected chat");
  const cp = ctl.consolePanels;

  if (phase === "arrange") {
    await waitFor(async () => (await cp.refresh()).length > 0, 20000, "the console's catalog");
    await vscode.commands.executeCommand("corvinos.consolePanel.open", "workflows");
    await vscode.commands.executeCommand("corvinos.consolePanel.open", "forge");
    const floated = await cp.intoOwnWindow(cp.open.get("forge").panel);
    assert.ok(floated, "Forge moved into a window of its own");
    await sleep(1500);
    const saved = await ctl.layout.saveNow({ force: true });
    const snap = ctl.layout.snapshot();
    assert.deepStrictEqual(snap.console, { workflows: "tab", forge: "window" });
    console.log(`[cr-e2e] arrange: Workflows as a tab, Forge in its own window; saved ${JSON.stringify((saved && saved.console) || snap.console)} - VS Code quits now`);
    return;
  }

  // restore: nothing is opened by hand - only the saved layout brings them back
  const back = await waitFor(() => cp.open.has("workflows") && cp.open.has("forge") ? true : null, 60000, "both console windows back after the restart");
  assert.ok(back);
  await sleep(1500);
  assert.ok(cp.open.get("forge").panel.__corvinFloating, "Forge is in its own window again");
  assert.ok(!cp.open.get("workflows").panel.__corvinFloating, "Workflows is a tab again");
  console.log(`[cr-e2e] restore: after a real restart Workflows is back as a tab and Forge in its own window (${JSON.stringify(ctl.layout.snapshot().console)})`);
  if (process.env.CORVIN_E2E_CDP_PORT) {
    cp.open.get("workflows").panel.reveal();
    const port = process.env.CORVIN_E2E_CDP_PORT;
    const ok = await waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      return list.some((t) => /^http:\/\/127\.0\.0\.1:\d+\/console\/app\/workflows\?embed=1/.test(t.url || "")) ? true : null;
    }, 30000, "the Workflows page loaded embedded after the restart");
    assert.ok(ok);
    console.log("[cr-e2e] restore: the Workflows window shows its console page (embed form) again");
  }
  for (const o of [...cp.open.values()]) o.panel.dispose();
  await ctl.layout.saveNow({ force: true });
  await sleep(1000);
  for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
  const left = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
  console.log(`[cr-e2e] cleanup: ${cp.open.size} console window(s), ${left.length} new chat(s) left`);
  assert.strictEqual(left.length + cp.open.size, 0, "everything this run made is gone again");
  console.log("[cr-e2e] done");
}

module.exports = { run };
