// Runs INSIDE a real VS Code, TWICE with one profile (test/run.js, CORVIN_E2E_SUITE=windows-groups, CORVIN_E2E_PROFILE_DIR, CORVIN_E2E_CDP_PORT
// + PLAYWRIGHT_DIR) against the console CORVIN_URL names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). The Windows list in collapsible
// groups (plugin ADR-0029):
//   CORVIN_E2E_PHASE=arrange - defaults: CorvinOS open, Chats / Plugin windows / Console panels closed (nothing open in them); the console
//     panels are grouped by their console area. Real clicks on the rows in the workbench: Console panels opened, CorvinOS closed - stored.
//   CORVIN_E2E_PHASE=restore - VS Code starts again: CorvinOS is still closed and Console panels still open, as the person left them.
// Cleanup: the empty chat of the first connect is removed in the restore phase (state file in the profile).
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
const OPEN = vscode.TreeItemCollapsibleState.Expanded;
const CLOSED = vscode.TreeItemCollapsibleState.Collapsed;

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  assert.ok(process.env.CORVIN_E2E_PROFILE_DIR && process.env.CORVIN_E2E_CDP_PORT, "a kept profile and CDP for the clicks");
  const phase = process.env.CORVIN_E2E_PHASE;
  const stateFile = path.join(process.env.CORVIN_E2E_PROFILE_DIR, "windows-groups-e2e.json");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  if (phase === "arrange") fs.writeFileSync(stateFile, JSON.stringify({ before: (await probe.listSessions({ includeSide: true })).map((s) => s.sid) }));
  const before = new Set(JSON.parse(fs.readFileSync(stateFile, "utf8")).before);
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "a connected chat");
  await waitFor(async () => (await ctl.consolePanels.refresh()).length > 0, 20000, "the console's catalog");
  const tree = ctl.windowsTree;
  const roots = () => Object.fromEntries(tree.getChildren().map((g) => [g.id, g]));
  const cdp = require("./cdp");
  const page = await cdp.workbench();
  await page.setViewportSize({ width: 1600, height: 1400 });      // tall enough that both console groups are drawn (the tree draws only what is in view)
  await vscode.commands.executeCommand("corvinos.windows.focus");
  await sleep(1500);
  const row = (label) => page.locator(".monaco-list-row", { hasText: label }).first();

  if (phase === "arrange") {
    const r = roots();
    assert.deepStrictEqual(Object.keys(r), ["group:core", "group:chats", "group:plugins", "group:console-vscode", "group:console"]);
    assert.strictEqual(r["group:core"].collapsibleState, OPEN, "CorvinOS starts open");
    assert.strictEqual(r["group:console-vscode"].collapsibleState, OPEN, "the VS Code look group starts open - seen at the first glance");
    assert.strictEqual(r["group:console-vscode"].label, "Console panels (VS Code look)");
    assert.strictEqual(r["group:console"].label, "Console panels (classic)");
    for (const id of ["group:chats", "group:plugins", "group:console"]) assert.strictEqual(r[id].collapsibleState, CLOSED, `${id} starts closed`);
    const areas = tree.getChildren(r["group:console-vscode"]).filter((g) => g.consoleArea);
    const classicAreas = tree.getChildren(r["group:console"]).filter((g) => g.consoleArea);
    assert.deepStrictEqual(areas.map((g) => `${g.label} ${g.description}`), classicAreas.map((g) => `${g.label} ${g.description}`), "the same areas with the same panels in both");
    assert.ok(areas.length >= 4 && areas.every((g) => g.collapsibleState === CLOSED), areas.map((g) => g.label).join(","));
    assert.ok(areas.some((g) => g.label === "Plugins"), "plugin panels have their own area");
    console.log(`[wg-e2e] defaults: CorvinOS and "Console panels (VS Code look)" open; Chats, Plugin windows, "Console panels (classic)" closed; the same areas in both: ${areas.map((g) => `${g.label} (${g.description})`).join(", ")}`);

    // the person clicks: the classic group open, then one area of the VS Code look group open, CorvinOS closed
    await row("Console panels (classic)").click();
    await waitFor(() => tree.groupState()["group:console"] === "open", 10000, "Console panels (classic) opened by a click - remembered");
    const first = areas.find((g) => g.label === "Plugins") || areas[0];
    await sleep(600);
    await row(first.label).click();
    await waitFor(() => tree.groupState()[first.id] === "open", 10000, `${first.label} opened by a click`);
    await row("CorvinOS").first().click();
    await waitFor(() => tree.groupState()["group:core"] === "closed", 10000, "CorvinOS closed by a click - remembered");
    tree.refresh();
    await sleep(1200);
    const r2 = roots();
    assert.strictEqual(r2["group:core"].collapsibleState, CLOSED, "a refresh keeps what the person closed");
    assert.strictEqual(r2["group:console"].collapsibleState, OPEN, "a refresh keeps what the person opened");
    console.log(`[wg-e2e] clicks: "Console panels (classic)" and the VS Code look area "${first.label}" opened, CorvinOS closed; stored ${JSON.stringify(tree.groupState())}; a refresh keeps it`);
    if (process.env.CORVIN_E2E_SHOT_DIR) {
      // a wider side bar, as a person drags it, so the screenshot shows the descriptions
      await page.mouse.move(218, 400); await page.mouse.down(); await page.mouse.move(470, 400, { steps: 12 }); await page.mouse.up();
      await vscode.commands.executeCommand("notifications.clearAll"); await sleep(1000); await cdp.shot("corvin-windows-list-collapsible-groups.png");
    }
    fs.writeFileSync(stateFile, JSON.stringify({ before: [...before], area: first.id }));
    return;
  }

  // restore: a new start - the person's open/closed state is back
  const area = JSON.parse(fs.readFileSync(stateFile, "utf8")).area;
  const r = roots();
  assert.strictEqual(r["group:core"].collapsibleState, CLOSED, "CorvinOS is still closed after the restart");
  assert.strictEqual(r["group:console"].collapsibleState, OPEN, "Console panels is still open after the restart");
  const a = tree.getChildren(r["group:console-vscode"]).find((g) => g.id === area);
  assert.ok(a && a.collapsibleState === OPEN, `the area ${area} is still open`);
  await waitFor(async () => (await row("Workflows").count()) === 0 || true, 1000, "");
  console.log(`[wg-e2e] restore: after a real restart CorvinOS is still closed, "Console panels (classic)" and the VS Code look area "${a.label}" still open (${JSON.stringify(tree.groupState())})`);
  if (process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(800); await cdp.shot("corvin-windows-list-after-restart.png"); }
  await sleep(500);
  for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
  const left = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
  console.log(`[wg-e2e] cleanup: ${left.length} new chat(s) left`);
  assert.strictEqual(left.length, 0, "everything this run made is gone again");
  console.log("[wg-e2e] done");
}

module.exports = { run };
