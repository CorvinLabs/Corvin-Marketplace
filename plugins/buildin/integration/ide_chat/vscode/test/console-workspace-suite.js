// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=console-workspace, CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR) against the console
// CORVIN_URL names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Tasks, Projects, Knowledge and CorvinTV are the console's own pages in
// the VS Code look (plugin ADR-0034):
//   1. the Windows list: Workspace = Tasks, Projects, Knowledge (console pages), Decision, Voice Summary (IDE-built); CorvinTV is under
//      Plugins as its console page; none of the four is also listed under one of the console's own areas (root-level groups);
//   2. a real click on each of the four rows opens the console's page in a window, and the page itself (read over CDP) runs in the
//      VS Code look (data-ide-look="vscode") with its content;
//   3. the IDE-built Task Manager is still there for what a console page cannot do (files, evidence, knowledge references in the
//      editor): "CorvinOS: Open Task Manager" opens it.
// Cleanup: every window this run opened is closed; the empty chat of the first connect is removed.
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
/** Evaluates `fn` in every console page (a frame of a console window) whose URL carries `route`, over CDP. */
async function pages(route, fn) {
  const port = process.env.CORVIN_E2E_CDP_PORT;
  const WS = require(path.join(__dirname, "..", "..", "node_modules", "ws"));
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const out = [];
  for (const t of list) {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/console\//.test(t.url || "") || !t.url.includes(route) || !t.webSocketDebuggerUrl) continue;
    out.push(await new Promise((resolve) => {
      const ws = new WS(t.webSocketDebuggerUrl, { perMessageDeflate: false });
      const done = (v) => { try { ws.close(); } catch { /* closed */ } resolve(v); };
      ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `(${fn.toString()})()`, returnByValue: true, awaitPromise: true } })));
      ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.id === 1) done(m.result && m.result.result ? m.result.result.value : null); });
      ws.on("error", () => done(null));
      setTimeout(() => done(null), 8000);
    }));
  }
  return out.filter(Boolean);
}
const lookOf = () => ({ look: document.documentElement.getAttribute("data-ide-look"), text: (document.body.innerText || "").replace(/\s+/g, " ").trim().slice(0, 160) });
const LEAF = vscode.TreeItemCollapsibleState.None;

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  assert.ok(process.env.CORVIN_E2E_CDP_PORT && process.env.PLAYWRIGHT_DIR, "pages are read over CDP");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  const cdp = require("./cdp");
  const page = await cdp.workbench();
  await page.setViewportSize({ width: 1600, height: 1100 });
  const cp = ctl.consolePanels;
  try {
    await vscode.commands.executeCommand("corvinos.openChat");
    await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "a connected chat");
    await waitFor(async () => (await cp.refresh()).length > 0, 20000, "the console's catalog");
    const tree = ctl.windowsTree;
    const roots = () => Object.fromEntries(tree.getChildren().map((g) => [g.id, g]));
    const leaves = (el) => tree.getChildren(el).flatMap((c) => (c.collapsibleState === LEAF ? [c] : leaves(c)));

    // 1. the list
    const r = roots();
    const ws = tree.getChildren(r["group:core"]);
    assert.deepStrictEqual(ws.map((t) => t.label), ["Tasks", "Projects", "Knowledge", "Decision", "Voice Summary"]);
    assert.deepStrictEqual(ws.map((t) => t.consolePanelId || t.coreId), ["initiatives", "projects", "plugin-corvin_knowledge", "decision", "voice"],
      "Tasks / Projects / Knowledge are the console's pages; Decision and Voice Summary stay IDE-built");
    const plugins = tree.getChildren(r["group:plugins"]);
    const tv = plugins.find((t) => t.label === "CorvinTV");
    assert.ok(tv && tv.consolePanelId === "plugin-video_producer", `CorvinTV is under Plugins as its console page: ${plugins.map((t) => `${t.label}:${t.consolePanelId || t.coreId}`)}`);
    const inConsole = Object.values(r).filter((g) => g.consoleArea).flatMap((g) => leaves(g)).map((t) => t.consolePanelId);
    for (const id of ["initiatives", "projects", "plugin-corvin_knowledge", "plugin-video_producer"]) assert.ok(!inConsole.includes(id), `${id} is not listed twice`);
    const all = Object.values(r).flatMap((g) => (g.collapsibleState === LEAF ? [g] : leaves(g))).filter((t) => t.id !== "chats:new" && !/^chatwin:/.test(t.id)).map((t) => String(t.label));
    assert.deepStrictEqual(all.filter((l, i) => all.indexOf(l) !== i), [], "no label twice in the menu");
    console.log(`[cw-e2e] Workspace: ${ws.map((t) => `${t.label} (${t.consolePanelId ? `console page ${t.consolePanelId}` : "IDE-built"})`).join(", ")}`);
    console.log(`[cw-e2e] Plugins: ${plugins.map((t) => t.label).join(", ")} - CorvinTV is the console page plugin-video_producer`);

    // 2. a real click on each row: the console page, in the VS Code look
    await vscode.commands.executeCommand("corvinos.windows.focus");
    await sleep(1200);
    const row = (label) => page.locator(".monaco-list-row").filter({ has: page.getByText(label, { exact: true }) }).first();
    if (r["group:plugins"].collapsibleState !== vscode.TreeItemCollapsibleState.Expanded) { await row("Plugins").click(); await sleep(800); }
    const routeOf = (id) => cp.catalog.find((p) => p.id === id).route;
    for (const [label, id] of [["Tasks", "initiatives"], ["Projects", "projects"], ["Knowledge", "plugin-corvin_knowledge"], ["CorvinTV", "plugin-video_producer"]]) {
      await vscode.commands.executeCommand("corvinos.windows.focus");
      await sleep(700);
      await row(label).click();
      await waitFor(() => [...cp.open.entries()].some(([k, o]) => (o.id || k) === id && (o.look || "vscode") === "vscode"), 20000, `${label}: its console window`);
      let last = [];
      const seen = await waitFor(async () => { last = await pages(routeOf(id), lookOf); return last.find((x) => x.look === "vscode" && x.text.length > 30 && !/Page not found/i.test(x.text)) || false; },
        40000, `${label}: the console page (not a 404) in the VS Code look`).catch((e) => { console.log(`[cw-e2e] ${label}: the page shows ${JSON.stringify(last)}`); throw e; });
      console.log(`[cw-e2e] click "${label}" -> console ${routeOf(id)} in the VS Code look (data-ide-look=${seen.look}): "${seen.text.slice(0, 110)}"`);
      if (label === "Tasks" && process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(2500); await cdp.shot("corvin-workspace-tasks-console-page-vscode-look.png"); }
      if (label === "CorvinTV" && process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(2500); await cdp.shot("corvin-plugins-corvintv-console-page-vscode-look.png"); }
    }
    const listed = tree.getChildren(roots()["group:core"]).filter((t) => t.consolePanelId).map((t) => `${t.label}: ${t.description}`);
    assert.ok(listed.every((x) => /: open$/.test(x)), `the rows say open: ${listed}`);

    // 3. the IDE-built Task Manager is still reachable for the editor-side work
    await vscode.commands.executeCommand("corvinos.openTaskManager");
    await waitFor(() => ctl.tasksPanel.panel, 15000, "the IDE-built Task Manager");
    console.log("[cw-e2e] \"CorvinOS: Open Task Manager\" still opens the IDE-built Task Manager (files, evidence and knowledge references open in the editor)");
  } finally {
    try { if (ctl.tasksPanel.panel) ctl.tasksPanel.panel.dispose(); } catch { /* gone */ }
    for (const [, o] of [...cp.open]) { try { o.panel.dispose(); } catch { /* gone */ } }
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const left = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[cw-e2e] cleanup: ${left.length} new chat(s) left, ${cp.open.size} console window(s) open`);
  }
  console.log("[cw-e2e] done");
}

module.exports = { run };
