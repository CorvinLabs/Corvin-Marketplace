// Runs INSIDE a real VS Code, TWICE with one profile (test/run.js, CORVIN_E2E_SUITE=windows-groups, CORVIN_E2E_PROFILE_DIR, CORVIN_E2E_CDP_PORT
// + PLAYWRIGHT_DIR) against the console CORVIN_URL names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). The Windows list in collapsible
// groups (plugin ADR-0029), one menu since 0.6.57 (ADR-0032), the console's own areas dissolved out of a wrapping "Console" entry onto the
// root since 0.7.x (operator request 2026-12-24):
//   CORVIN_E2E_PHASE=arrange - Chats, Workspace, Plugins, then the console's own areas (Overview, Messaging, Assistant, Build, Data,
//     System, ... - each its own root-level group, no "Console" wrapper), Settings in that order; no label twice in the whole menu; the
//     console pages a CorvinOS window already is are not listed. Real clicks on the rows: the "Build" area opened directly, Workflows
//     opened from its row (VS Code look), Plugins opened, Chats closed - stored.
//   CORVIN_E2E_PHASE=restore - VS Code starts again: Chats is still closed, Plugins / the area still open.
// Cleanup: the empty chat of the first connect is removed in the restore phase (state file in the profile); the opened console window is closed.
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
const LEAF = vscode.TreeItemCollapsibleState.None;
// the console page a CorvinOS window already is (windowsTree.js NATIVE_TWIN): the chat. Tasks / Projects / Knowledge / CorvinTV ARE
// console pages in the list since 0.6.63 (ADR-0034) - once each, the "nothing twice" check below holds that
const NATIVE_TWIN = ["chat"];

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
  const leaves = (el) => tree.getChildren(el).flatMap((c) => (c.collapsibleState === LEAF ? [c] : leaves(c)));
  const cdp = require("./cdp");
  const page = await cdp.workbench();
  await page.setViewportSize({ width: 1600, height: 1400 });      // tall enough that the open groups are drawn (the tree draws only what is in view)
  await vscode.commands.executeCommand("corvinos.windows.focus");
  await sleep(1500);
  // a row by its exact label ("Console" must not hit "Console settings")
  const row = (label) => page.locator(".monaco-list-row").filter({ has: page.getByText(label, { exact: true }) }).first();

  if (phase === "arrange") {
    // one menu (ADR-0032): Chats, Workspace, Plugins, then the console's own areas (root-level, no "Console" wrapper), Settings
    const r = roots();
    const areas = Object.values(r).filter((g) => g.consoleArea);
    const held = r["console:held"];
    assert.ok(areas.length >= 2, `at least the Overview area and one more: ${areas.map((g) => g.label).join(", ")}`);
    const areaIds = areas.map((g) => g.id);
    assert.deepStrictEqual(Object.keys(r), ["group:chats", "group:core", "group:plugins", ...areaIds, ...(held ? ["console:held"] : []), "core:settings"]);
    assert.deepStrictEqual(Object.values(r).map((g) => g.label), ["Chats", "Workspace", "Plugins", ...areas.map((g) => g.label), ...(held ? [held.label] : []), "Settings"]);
    assert.ok(!("group:console" in r) && !("group:console-vscode" in r), "no wrapping (or second, classic) console group any more");
    assert.strictEqual(r["group:chats"].collapsibleState, OPEN, "Chats starts open");
    assert.strictEqual(r["group:core"].collapsibleState, OPEN, "Workspace starts open");
    for (const id of ["group:plugins", ...areaIds]) assert.strictEqual(r[id].collapsibleState, CLOSED, `${id} starts closed`);
    assert.deepStrictEqual(tree.getChildren(r["group:chats"]).map((t) => t.label).slice(0, 2), ["Chat", "Side chat"]);
    assert.deepStrictEqual(tree.getChildren(r["group:core"]).map((t) => t.label), ["Tasks", "Projects", "Knowledge", "Decision", "Voice Summary"]);

    // nothing twice: every row of the whole menu, every area expanded
    const all = Object.values(r).flatMap((g) => (g.collapsibleState === LEAF ? [g] : leaves(g))).filter((t) => t.id !== "chats:new" && !/^chatwin:/.test(t.id));
    const labels = all.map((t) => String(t.label));
    const twice = labels.filter((l, i) => labels.indexOf(l) !== i);
    assert.deepStrictEqual(twice, [], `a label twice in the menu: ${twice.join(", ")}`);
    const consoleIds = all.filter((t) => t.consolePanelId).map((t) => t.consolePanelId);
    for (const id of NATIVE_TWIN) assert.ok(!consoleIds.includes(id), `the console page ${id} is not listed - a CorvinOS window does that`);
    assert.ok(labels.includes("Console settings") && labels.includes("Knowledge (RAG)"), "console pages named after what they are");
    const plugins = tree.getChildren(r["group:plugins"]);
    assert.ok(plugins.length >= 2 && plugins[plugins.length - 1].consolePanelId === "marketplace", `Plugins ends with the Marketplace: ${plugins.map((t) => t.label)}`);
    assert.ok(plugins.some((t) => /^plugin-/.test(t.consolePanelId || "")), "the plugins' console pages are in Plugins");
    assert.strictEqual(areas[0].label, "Overview");
    assert.ok(labels.includes("Audit & Compliance") || (held && /sensitive page/.test(held.label)), "Audit & Compliance is in Overview, or held back as sensitive until allowed");
    assert.ok(!areas.some((g) => g.label === "Plugins"), "no Plugins area at the root - plugins have their own group");
    assert.ok(all.every((t) => !t.command || t.command.command !== "corvinos.consolePanel.openClassic"), "every console row opens the VS Code look");
    console.log(`[wg-e2e] one menu: ${Object.values(r).map((g) => `${g.label}${g.description ? ` (${g.description})` : ""}`).join(" | ")}`);
    console.log(`[wg-e2e] Workspace: ${tree.getChildren(r["group:core"]).map((t) => t.label).join(", ")}; Plugins: ${plugins.map((t) => t.label).join(", ")}`);
    console.log(`[wg-e2e] console areas at the root: ${areas.map((g) => `${g.label} (${g.description})`).join(", ")}; ${all.length} rows, none twice; not listed (a CorvinOS window does it): ${NATIVE_TWIN.join(", ")}`);

    // the person clicks: the "Build" area opened directly (no "Console" wrapper to open first), Workflows opened from the list
    // (VS Code look), Plugins open, Chats closed
    const build = areas.find((g) => g.label === "Build") || areas[1];
    await row(build.label).click();
    await waitFor(() => tree.groupState()[build.id] === "open", 10000, `${build.label} opened by a click`);
    await sleep(600);
    await row("Workflows").click();
    await waitFor(() => [...ctl.consolePanels.open.entries()].some(([k, o]) => (o.id || k) === "workflows" && (o.look || "vscode") === "vscode"), 20000, "Workflows opened from the list in the VS Code look");
    await waitFor(() => areas.flatMap((g) => leaves(g)).find((t) => t.consolePanelId === "workflows").description === "open", 10000, "its row says open");
    await vscode.commands.executeCommand("corvinos.windows.focus");
    await sleep(800);
    await row("Plugins").click();
    await waitFor(() => tree.groupState()["group:plugins"] === "open", 10000, "Plugins opened by a click");
    await sleep(600);
    await row("Chats").click();
    await waitFor(() => tree.groupState()["group:chats"] === "closed", 10000, "Chats closed by a click - remembered");
    tree.refresh();
    await sleep(1200);
    const r2 = roots();
    assert.strictEqual(r2["group:chats"].collapsibleState, CLOSED, "a refresh keeps what the person closed");
    assert.strictEqual(r2[build.id].collapsibleState, OPEN, "a refresh keeps what the person opened");
    console.log(`[wg-e2e] clicks: area "${build.label}" opened directly, Workflows opened from its row (VS Code look, row "open"), Plugins opened, Chats closed; stored ${JSON.stringify(tree.groupState())}`);
    if (process.env.CORVIN_E2E_SHOT_DIR) {
      // a wider side bar, as a person drags it, so the screenshot shows the descriptions
      await page.mouse.move(218, 400); await page.mouse.down(); await page.mouse.move(520, 400, { steps: 12 }); await page.mouse.up();
      await vscode.commands.executeCommand("notifications.clearAll"); await sleep(2500); await cdp.shot("corvin-windows-menu-cleaned-up.png");
    }
    for (const [, o] of [...ctl.consolePanels.open]) o.panel.dispose();
    fs.writeFileSync(stateFile, JSON.stringify({ before: [...before], area: build.id }));
    return;
  }

  // restore: a new start - the person's open/closed state is back
  const area = JSON.parse(fs.readFileSync(stateFile, "utf8")).area;
  const r = roots();
  assert.strictEqual(r["group:chats"].collapsibleState, CLOSED, "Chats is still closed after the restart");
  assert.strictEqual(r["group:plugins"].collapsibleState, OPEN, "Plugins is still open after the restart");
  const a = r[area];
  assert.ok(a && a.collapsibleState === OPEN, `the area ${area} is still open`);
  console.log(`[wg-e2e] restore: after a real restart Chats is still closed, Plugins and the area "${a.label}" still open (${JSON.stringify(tree.groupState())})`);
  if (process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(800); await cdp.shot("corvin-windows-menu-after-restart.png"); }
  await sleep(500);
  for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
  const left = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
  console.log(`[wg-e2e] cleanup: ${left.length} new chat(s) left`);
  assert.strictEqual(left.length, 0, "everything this run made is gone again");
  console.log("[wg-e2e] done");
}

module.exports = { run };
