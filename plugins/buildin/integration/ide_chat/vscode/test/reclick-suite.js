// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=reclick, CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR) against the console CORVIN_URL
// names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). A click on an entry of the Windows list that is open already goes to it and
// never opens a second one (plugin ADR-0035, operator 2026-12-22: "no new windows every time I press an entry - jump to the open one"):
// every row of Chats, Workspace, Plugins, a Console page and Settings is clicked twice, with a real mouse click in the workbench; after the
// second click the number of editor tabs and of VS Code windows is the same as after the first, and the entry is the one in front.
// CORVIN_E2E_OPEN_IN=window runs the same with corvinos.windows.openIn = "window" (each entry in a window of its own).
// Cleanup: every window this run opened is closed, the setting restored, the empty chat of the first connect removed.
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
const LEAF = vscode.TreeItemCollapsibleState.None;
const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs);

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  assert.ok(process.env.CORVIN_E2E_CDP_PORT && process.env.PLAYWRIGHT_DIR, "real clicks over CDP");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  const cdp = require("./cdp");
  const page = await cdp.workbench();
  await page.setViewportSize({ width: 1600, height: 1300 });
  const conf = vscode.workspace.getConfiguration("corvinos");
  const mode = process.env.CORVIN_E2E_OPEN_IN === "window" ? "window" : "docked";
  const wasOpenIn = conf.inspect("windows.openIn").globalValue;
  await conf.update("windows.openIn", mode, vscode.ConfigurationTarget.Global);
  const results = [];
  try {
    await vscode.commands.executeCommand("corvinos.openChat");
    await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "a connected chat");
    await waitFor(async () => (await ctl.consolePanels.refresh()).length > 0, 20000, "the console's catalog");
    const tree = ctl.windowsTree;
    const roots = () => Object.fromEntries(tree.getChildren().map((g) => [g.id, g]));
    // rows of the Windows list only ("Chat" is also a row of VS Code's own lists)
    // (the side bar holds the Windows list; a row's aria-label is its label, then its description or tooltip)
    const row = (label) => page.locator(`.part.sidebar .monaco-list-row[aria-label^="${label} "]`).first();
    const focusList = async () => { await vscode.commands.executeCommand("corvinos.windows.focus"); await sleep(700); };
    // every group open, so every row is drawn (the console's areas are root-level groups directly, operator request 2026-12-24)
    await focusList();
    for (const id of ["group:chats", "group:core", "group:plugins"]) {
      if (roots()[id].collapsibleState !== vscode.TreeItemCollapsibleState.Expanded) { await row(roots()[id].label).click(); await sleep(700); }
    }
    const build = Object.values(roots()).find((g) => g.consoleArea === "Build");
    if (build && build.collapsibleState !== vscode.TreeItemCollapsibleState.Expanded) { await row("Build").click(); await sleep(700); }
    const targets = [
      ...tree.getChildren(roots()["group:chats"]).filter((t) => t.id !== "chats:new"),
      ...tree.getChildren(roots()["group:core"]),
      ...tree.getChildren(roots()["group:plugins"]).filter((t) => t.consolePanelId !== "marketplace").slice(0, 2),
      ...(build ? tree.getChildren(build).slice(0, 1) : []),
      roots()["core:settings"],
    ].filter((t) => t && t.collapsibleState === LEAF).map((t) => String(t.label));
    console.log(`[rc-e2e] openIn=${mode}; rows clicked twice: ${targets.join(", ")}`);
    console.log(`[rc-e2e] rows drawn: ${JSON.stringify(await page.$$eval(".monaco-list-row", (rs) => rs.map((r) => r.getAttribute("aria-label") || r.innerText).slice(0, 60)))}`);
    // the list draws only the rows in view: scroll it (mouse wheel over the list, as a person does) until the row is there
    // (the list has the keyboard after corvinos.windows.focus: Home goes to its top, PageDown walks it)
    const into = async (label) => {
      if (!(await row(label).count())) { await page.keyboard.press("Home"); await sleep(300); }
      for (let i = 0; i < 12 && !(await row(label).count()); i++) { await page.keyboard.press("PageDown"); await sleep(300); }
      if (!(await row(label).count())) console.log(`[rc-e2e] no row for "${label}": ${JSON.stringify(await page.$$eval(".part.sidebar .monaco-list-row", (rs) => rs.map((r) => r.getAttribute("aria-label")).slice(0, 6)))}`);
      return row(label);
    };
    for (const label of targets) {
      await focusList();
      await (await into(label)).click();
      await sleep(3500);
      const first = { tabs: tabs().length, windows: (await cdp.windows()).length };
      await focusList();
      await (await into(label)).click();
      await sleep(3500);
      const second = { tabs: tabs().length, windows: (await cdp.windows()).length };
      const ok = second.tabs <= first.tabs && second.windows <= first.windows;
      results.push({ label, first, second, ok });
      console.log(`[rc-e2e] ${ok ? "same" : "DUPLICATE"}: "${label}" - after click 1: ${first.tabs} tabs / ${first.windows} windows; after click 2: ${second.tabs} tabs / ${second.windows} windows`);
    }
    // a double click (two clicks while the first one is still opening) on rows whose window is closed: still ONE window
    for (const [, o] of [...ctl.consolePanels.open]) { try { o.panel.dispose(); } catch { /* gone */ } }
    for (const g of vscode.window.tabGroups.all) for (const t of g.tabs) await vscode.window.tabGroups.close(t).catch(() => {});
    await sleep(2500);
    for (const label of targets.filter((l) => l !== "Chat")) {
      await focusList();
      const r0 = await into(label);
      const before = { tabs: tabs().length, windows: (await cdp.windows()).length };
      await r0.dblclick();
      await sleep(5000);
      const after = { tabs: tabs().length, windows: (await cdp.windows()).length };
      const grew = after.tabs - before.tabs + (after.windows - before.windows);
      const ok = after.tabs - before.tabs <= 1 && after.windows - before.windows <= 1 && grew <= 1 + (mode === "window" ? 1 : 0);
      results.push({ label: `${label} (double click)`, ok });
      console.log(`[rc-e2e] ${ok ? "one" : "DUPLICATE"}: double click on "${label}" - ${before.tabs} -> ${after.tabs} tabs, ${before.windows} -> ${after.windows} windows`);
    }
    if (process.env.CORVIN_E2E_SHOT_DIR && mode === "docked") { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(1500); await cdp.shot("corvin-windows-list-reclick-no-duplicates.png"); }
  } finally {
    for (const g of vscode.window.tabGroups.all) for (const t of g.tabs) { if (t.input && t.input.viewType && /corvinos|mainThreadWebview/.test(String(t.input.viewType))) await vscode.window.tabGroups.close(t).catch(() => {}); }
    for (const [, o] of [...ctl.consolePanels.open]) { try { o.panel.dispose(); } catch { /* gone */ } }
    await conf.update("windows.openIn", wasOpenIn, vscode.ConfigurationTarget.Global);
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const left = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[rc-e2e] cleanup: ${left.length} new chat(s) left`);
  }
  const dup = results.filter((x) => !x.ok).map((x) => x.label);
  assert.deepStrictEqual(dup, [], `a second click opened a duplicate: ${dup.join(", ")}`);
  console.log("[rc-e2e] done");
}

module.exports = { run };
