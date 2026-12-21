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
    const expect = process.env.CORVIN_E2E_EXPECT === "one-area";
    // the person's starting point: the chat in front (in the new layout: the chat section open, the Windows menu folded under it)
    await vscode.commands.executeCommand(expect ? "corvinos.chat.focus" : "corvinos.windows.focus");
    await sleep(1500);
    const groups = vscode.window.tabGroups.all.map((g) => `column ${g.viewColumn}: ${g.tabs.map((t) => t.label).join(", ")}`);
    const measure = () => page.evaluate(() => {
      const vis = (sel) => { const e = document.querySelector(sel); return !!(e && e.offsetParent !== null && e.getBoundingClientRect().width > 0); };
      const box = (sel) => { const e = document.querySelector(sel); if (!e || e.offsetParent === null) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; };
      const panes = (sel) => [...document.querySelectorAll(`${sel} .pane-header`)].map((h) => ({ title: ((h.querySelector(".title") || {}).textContent || "").trim(), open: h.getAttribute("aria-expanded") === "true" })).filter((p) => p.title);
      const head = (sel) => ((document.querySelector(`${sel} .composite.title h2`) || {}).textContent || "").trim();
      return { sidebar: vis(".part.sidebar") ? { ...box(".part.sidebar"), title: head(".part.sidebar"), panes: panes(".part.sidebar") } : null,
        auxiliarybar: vis(".part.auxiliarybar") ? { ...box(".part.auxiliarybar"), title: head(".part.auxiliarybar"), panes: panes(".part.auxiliarybar") } : null,
        editor: box(".part.editor") };
    });
    const parts = await measure();
    const windows = (await cdp.windows()).length;
    console.log(`[ld-e2e] settings: ${process.env.CORVIN_E2E_SETTINGS || "defaults"}`);
    console.log(`[ld-e2e] OS windows: ${windows}; editor columns: ${groups.length} -> ${groups.join(" | ")}`);
    console.log(`[ld-e2e] parts: ${JSON.stringify(parts)}`);
    if (expect) {
      // ONE main area, ONE window, the chat and the Windows menu in ONE side bar (plugin ADR-0036)
      assert.strictEqual(windows, 1, "one VS Code window");
      assert.strictEqual(groups.length, 1, `one main editor area: ${groups.join(" | ")}`);
      const sb = parts.sidebar;
      assert.ok(sb && /corvinos/i.test(sb.title), `the CorvinOS side bar is shown: ${JSON.stringify(sb)}`);
      const pane = (t) => sb.panes.find((p) => p.title === t);
      // Windows on top, the chat under it, both open - ordinary sections (0.6.73)
      const order = sb.panes.map((p) => p.title);
      assert.ok(order.indexOf("Windows") >= 0 && order.indexOf("Windows") < order.indexOf("Chat"), `Windows on top, the chat under it: ${order}`);
      assert.ok(pane("Windows").open && pane("Chat").open, "both sections open");
      // (the other side bar may show VS Code's own built-in "Chat" - not CorvinOS's: its container is titled "CorvinOS: Chat")
      const cvView = vscode.extensions.getExtension("corvinos.corvinos-chat").packageJSON.contributes.views.corvinosRight.find((v) => v.id === "corvinos.chatRight");
      assert.ok(!parts.auxiliarybar || !/corvinos/i.test(parts.auxiliarybar.title), `no CorvinOS chat in the other side bar: ${JSON.stringify(parts.auxiliarybar)}`);
      assert.strictEqual(cvView.when, "config.corvinos.chat.location == 'right'", "the right chat view exists only when chosen");
      if (/"right"/.test(process.env.CORVIN_E2E_SETTINGS || "")) assert.ok(sb.x > parts.editor.x, "the side bar with chat and menu is on the right");
      console.log(`[ld-e2e] one area: 1 window, 1 editor column; the side bar "${sb.title}" at x=${sb.x} holds ${sb.panes.map((p) => `${p.title}${p.open ? " (open)" : " (folded)"}`).join(", ")}`);
      if (process.env.CORVIN_E2E_SHOT_DIR && process.env.CORVIN_E2E_SHOT_NAME) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(1500); await cdp.shot(process.env.CORVIN_E2E_SHOT_NAME); }
      // a row of the menu works
      // (the list draws only the rows in view, and the open section shares the side bar with the chat: walk it with the keyboard)
      const projects = page.locator('.part.sidebar .monaco-list-row[aria-label^="Projects "]').first();
      await vscode.commands.executeCommand("corvinos.windows.focus");
      await sleep(600);
      await page.keyboard.press("Home");
      for (let i = 0; i < 20 && !(await projects.count()); i++) { await page.keyboard.press("ArrowDown"); await sleep(150); }
      await projects.click();
      await waitFor(() => [...ctl.consolePanels.open.entries()].some(([k, o]) => (o.id || k) === "projects"), 20000, "Projects opened from the menu");
      await sleep(2500);
      const g2 = vscode.window.tabGroups.all;
      assert.strictEqual(g2.length, 1, "still one main editor area after opening from the menu");
      console.log(`[ld-e2e] Projects opened from the menu into the same editor area (${g2[0].tabs.map((t) => t.label).join(", ")})`);

      // the chat folds like every other section: a real click on its header hides its content, a second one shows it again
      const chatSurface = () => [...ctl.surfaces].find((s) => s.viewType === "corvinos.chat");
      const chatBody = () => page.evaluate(() => {
        const h = [...document.querySelectorAll(".part.sidebar .pane-header")].find((x) => ((x.querySelector(".title") || {}).textContent || "").trim() === "Chat");
        const body = h && h.parentElement && h.parentElement.querySelector(".pane-body");
        return { open: h && h.getAttribute("aria-expanded") === "true", bodyHeight: body ? Math.round(body.getBoundingClientRect().height) : 0, bodyShown: !!(body && body.offsetParent !== null && body.getBoundingClientRect().height > 0) };
      });
      const header = page.locator(".part.sidebar .pane-header").filter({ has: page.locator(".title", { hasText: /^Chat$/ }) }).first();
      const before2 = await chatBody();
      assert.ok(before2.open && before2.bodyShown && chatSurface() && chatSurface().visible, `the chat is open first: ${JSON.stringify(before2)}`);
      await header.click();
      await waitFor(async () => { const b = await chatBody(); return !b.open && !b.bodyShown; }, 10000, "the chat folded by a click on its header");
      await waitFor(() => chatSurface() && chatSurface().visible === false, 10000, "the chat's content hidden (its view not visible)");
      const folded = await chatBody();
      console.log(`[ld-e2e] a click on the "Chat" header folded it like the other sections: header open=${folded.open}, content height ${before2.bodyHeight} -> ${folded.bodyHeight}, view visible=${chatSurface().visible}`);
      if (process.env.CORVIN_E2E_SHOT_DIR && process.env.CORVIN_E2E_SHOT_NAME) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(1500); await cdp.shot(process.env.CORVIN_E2E_SHOT_NAME.replace(/\.png$/, "-chat-folded.png")); }
      await header.click();
      await waitFor(async () => { const b = await chatBody(); return b.open && b.bodyShown; }, 10000, "the chat opened again by a second click");
      await waitFor(() => chatSurface() && chatSurface().visible === true, 10000, "the chat's content shown again");
      assert.strictEqual(ctl.connState, "connected", "the chat kept its connection while folded");
      console.log(`[ld-e2e] a second click opened the chat again; still connected (${ctl.connState})`);
    } else if (process.env.CORVIN_E2E_SHOT_DIR && process.env.CORVIN_E2E_SHOT_NAME) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(1500); await cdp.shot(process.env.CORVIN_E2E_SHOT_NAME); }
  } finally {
    for (const g of vscode.window.tabGroups.all) for (const t of g.tabs) await vscode.window.tabGroups.close(t).catch(() => {});
    for (const [, o] of [...ctl.consolePanels.open]) { try { o.panel.dispose(); } catch { /* gone */ } }
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
  }
  console.log("[ld-e2e] done");
}

module.exports = { run };
