// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=console-panels) against the console CORVIN_URL names (8765 only with
// CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Every console panel as a VS Code window (ADR-2368; T-0669, T-0671), nothing stood in:
//   - the list is the running console's panels_catalog (its build's NAV_GROUPS + plugin panels), shown under "Console panels";
//   - Workflows, Forge and a plugin panel open as editor tabs showing the console's page in its embed form (no sidebar, no header) - read
//     over CDP inside the page itself, which is served through the window's own pass-through;
//   - a sensitive panel (API Keys) is held back until the person allows it; removing the allow closes its window;
//   - at most 6 console windows; a 7th closes the one hidden longest; hidden tabs keep no page (retainContextWhenHidden off);
//   - the layout records their places;
//   - the CorvinOS Settings window lists Editor, CorvinOS and Plugins; a click on a CorvinOS page opens it as a console window.
// Needs CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR (pages are read over CDP); CORVIN_E2E_SHOT_DIR takes the screenshots.
// Cleanup: every window closed, the allow list reset, the empty chat of the first connect removed.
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

/** Runs fn in the console page (an out-of-process frame) whose URL holds `route`; null when none is loaded. */
async function inConsolePage(route, fn) {
  const port = process.env.CORVIN_E2E_CDP_PORT;
  const WS = require(path.join(__dirname, "..", "..", "node_modules", "ws"));
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const out = [];
  for (const t of list) {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/console\//.test(t.url || "") || !t.url.includes(route) || !t.webSocketDebuggerUrl) continue;
    const res = await new Promise((resolve) => {
      const ws = new WS(t.webSocketDebuggerUrl, { perMessageDeflate: false });
      const done = (v) => { try { ws.close(); } catch { /* closed */ } resolve(v); };
      ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `(${fn.toString()})()`, returnByValue: true, awaitPromise: true } })));
      ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.id === 1) done(m.result && m.result.result ? m.result.result.value : null); });
      ws.on("error", () => done(null));
      setTimeout(() => done(null), 8000);
    });
    if (res) out.push({ url: t.url, ...res });
  }
  return out;
}
const loadedConsolePages = async () => {
  const list = await (await fetch(`http://127.0.0.1:${process.env.CORVIN_E2E_CDP_PORT}/json/list`)).json();
  return list.filter((t) => /^http:\/\/127\.0\.0\.1:\d+\/console\/app\//.test(t.url || "")).map((t) => t.url);
};

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  assert.ok(process.env.CORVIN_E2E_CDP_PORT && process.env.PLAYWRIGHT_DIR, "the pages are read over CDP");
  const conf = () => vscode.workspace.getConfiguration("corvinos");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  await conf().update("consolePanels.allow", [], vscode.ConfigurationTarget.Global);
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "a connected chat");
  const cp = ctl.consolePanels;
  const cdp = require("./cdp");
  const page = await cdp.workbench();
  await page.setViewportSize({ width: 1600, height: 960 });
  try {
    await waitFor(async () => (await cp.refresh()).length > 0, 20000, "the console's catalog");
    const ids = cp.catalog.map((p) => p.id);
    assert.ok(ids.length >= 20 && ids.includes("workflows") && ids.includes("forge") && !ids.includes("chat"), ids.join(","));
    const plugin = cp.catalog.find((p) => p.source === "plugin");
    assert.ok(plugin, "a plugin panel is in the catalog");
    console.log(`[cp-e2e] catalog from the running console: ${ids.length} panels (${cp.catalog.filter((p) => p.source === "plugin").length} plugin panels), sensitive: ${cp.catalog.filter((p) => p.sensitive).map((p) => p.id).join(", ")}`);

    // the Windows list - the console's areas are root-level groups directly (no wrapping "Console" entry, operator request 2026-12-24)
    const tree = ctl.windowsTree;
    const roots = tree.getChildren();
    const areaGroups = roots.filter((r) => r.consoleArea);
    assert.ok(areaGroups.length, "the Windows list has console-area groups directly at the root (ADR-0032)");
    const held = roots.find((r) => r.id === "console:held");
    const items = [...areaGroups.flatMap((g) => tree.getChildren(g)), ...(held ? [held] : [])];     // the areas' panels (ADR-0029)
    const labels = items.map((i) => String(i.label));
    assert.ok(labels.includes("Workflows") && labels.includes("Forge") && !labels.includes("API Keys"), labels.join(","));
    // API Keys is offered nowhere in the list (HIDDEN_FROM_WINDOWS), the other sensitive pages are named as held back
    assert.ok(items.some((i) => i.id === "console:held" && /Backup/.test(i.description) && !/API Keys/.test(i.description)), "sensitive pages are held back and said so");
    console.log(`[cp-e2e] Windows list: console areas at the root with ${labels.length - 1} entries; held back: ${items.find((i) => i.id === "console:held").description}`);

    // sensitive: refused before the allow
    await assert.rejects(cp.openPanel("api-keys"), /sensitive panel: allow it first/);

    // three windows, the console page in its embed form
    for (const id of ["workflows", "forge", plugin.id]) await vscode.commands.executeCommand("corvinos.consolePanel.open", id);
    assert.deepStrictEqual([...cp.open.keys()], ["workflows", "forge", plugin.id]);
    await vscode.commands.executeCommand("corvinos.consolePanel.open", "workflows");        // to the front
    const embedded = await waitFor(async () => {
      const r = await inConsolePage("/console/app/workflows", () => ({ embed: !!document.querySelector('[data-embed="1"]'), aside: document.querySelectorAll("aside").length,
        header: !!document.querySelector("header.sticky"), text: (document.body.innerText || "").slice(0, 80) }));
      return r.find((x) => x.embed && x.text.length > 3) || null;
    }, 30000, "the Workflows page embedded");
    assert.strictEqual(embedded.aside, 0, "no console sidebar");
    assert.strictEqual(embedded.header, false, "no console header");
    console.log(`[cp-e2e] Workflows window shows the console page embedded (no sidebar, no header): "${embedded.text.replace(/\s+/g, " ").slice(0, 60)}"`);
    const stats = cp.proxy && cp.proxy.p.stats;
    assert.ok(stats, "the windows share one pass-through");
    if (process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(1500); await cdp.shot("corvin-console-panel-as-vscode-window.png"); }

    // hidden tabs keep no page
    const loaded = await loadedConsolePages();
    assert.ok(!loaded.some((u) => u.includes("/app/forge")), `a hidden console window keeps no page: ${loaded.join(", ")}`);
    console.log(`[cp-e2e] loaded console pages now: ${loaded.length} (hidden Forge and ${plugin.title} hold none)`);

    // the plugin panel renders inside its window
    await vscode.commands.executeCommand("corvinos.consolePanel.open", plugin.id);
    const pr = await waitFor(async () => (await inConsolePage(plugin.route, () => ({ embed: !!document.querySelector('[data-embed="1"]'), text: (document.body.innerText || "").slice(0, 80),
      frames: [...document.querySelectorAll("iframe")].map((f) => f.src).slice(0, 3) }))).find((x) => x.embed) || null, 30000, `the ${plugin.title} page`);
      // (plugin routes mount once the console's manifest is in: until then the console shows its own "Page not found" - wait for the page)
    assert.ok(pr.embed, JSON.stringify(pr));
    console.log(`[cp-e2e] plugin panel "${plugin.title}" embedded: "${pr.text.replace(/\s+/g, " ").slice(0, 50)}"${pr.frames.length ? `; inner frames: ${pr.frames.join(", ")}` : ""}`);

    // the TRADING AGENT as its own window, with its nested iframe on its own server (127.0.0.1:8780) - allowed because the catalog
    // names it; an uncatalogued loopback frame in the same page is refused by the pass-through's frame-src
    const trading = cp.catalog.find((p) => p.id === "plugin-trading_agent");
    if (!trading) console.log("[cp-e2e] SKIPPED: the Trading Agent plugin is not installed in this console (its nested iframe is not checked)");
    else {
    assert.ok((trading.frame_origins || []).includes("http://127.0.0.1:8780"), `the catalog names the trading server: ${JSON.stringify(trading)}`);
    await vscode.commands.executeCommand("corvinos.consolePanel.open", trading.id);
    const tradingFrame = await waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${process.env.CORVIN_E2E_CDP_PORT}/json/list`)).json();
      const t = list.find((x) => /^http:\/\/127\.0\.0\.1:8780\//.test(x.url || ""));
      if (!t) return null;
      const r = await inConsolePage(trading.route, () => ({ frames: [...document.querySelectorAll("iframe")].map((f) => f.src) }));
      return r[0] && r[0].frames.some((s) => s.startsWith("http://127.0.0.1:8780")) ? { url: t.url, frames: r[0].frames } : null;
    }, 40000, "the trading server's iframe loaded inside the console window");
    const inner = await waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${process.env.CORVIN_E2E_CDP_PORT}/json/list`)).json();
      const t = list.find((x) => /^http:\/\/127\.0\.0\.1:8780\//.test(x.url || "") && x.webSocketDebuggerUrl);
      if (!t) return null;
      const WS = require(path.join(__dirname, "..", "..", "node_modules", "ws"));
      return new Promise((resolve) => {
        const ws = new WS(t.webSocketDebuggerUrl, { perMessageDeflate: false });
        ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "(document.body && document.body.innerText || '').slice(0, 120)", returnByValue: true } })));
        ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.id === 1) { ws.close(); resolve((m.result && m.result.result && m.result.result.value) || null); } });
        ws.on("error", () => resolve(null));
        setTimeout(() => resolve(null), 8000);
      });
    }, 30000, "the trading page's own content");
    const blocked = (await inConsolePage(trading.route, () => new Promise((resolve) => {
      const seen = [];
      document.addEventListener("securitypolicyviolation", (e) => seen.push(`${e.effectiveDirective} ${e.blockedURI}`));
      const f = document.createElement("iframe");
      f.src = "http://127.0.0.1:8765/console/";
      document.body.appendChild(f);
      setTimeout(() => { f.remove(); resolve({ seen }); }, 2500);
    })))[0];
    assert.ok(blocked && blocked.seen.some((s) => /frame-src http:\/\/127\.0\.0\.1:8765/.test(s)), `an uncatalogued loopback frame is refused: ${JSON.stringify(blocked)}`);
    console.log(`[cp-e2e] Trading Agent window: nested iframe ${tradingFrame.frames.find((s) => s.startsWith("http://127.0.0.1:8780")).replace(/([?&]t=)[^&]+/, "$1...")} loaded, content: "${String(inner).replace(/\s+/g, " ").slice(0, 60)}"; an uncatalogued frame (127.0.0.1:8765) was refused: ${blocked.seen[0]}`);
    if (process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(2500); await cdp.shot("corvin-trading-agent-as-vscode-window.png"); }
    }

    // allow a sensitive one, then take the allow back
    await conf().update("consolePanels.allow", ["api-keys"], vscode.ConfigurationTarget.Global);
    await waitFor(() => cp.visible().panels.some((p) => p.id === "api-keys"), 10000, "API Keys offered after the allow");
    await cp.openPanel("api-keys");
    assert.ok(cp.open.has("api-keys"));
    await conf().update("consolePanels.allow", [], vscode.ConfigurationTarget.Global);
    await waitFor(() => !cp.open.has("api-keys"), 10000, "the window closed when the allow was removed");
    console.log("[cp-e2e] sensitive: API Keys refused before the allow, opened after it, closed when the allow was taken back");

    // at most 6
    for (const id of ["dashboard", "projects", "memory", "files"]) await cp.openPanel(id);
    assert.strictEqual(cp.open.size, 6, [...cp.open.keys()].join(","));
    await cp.openPanel("compute");
    assert.ok(cp.open.size <= 6 && cp.open.has("compute"), `at most 6: ${[...cp.open.keys()].join(",")}`);
    console.log(`[cp-e2e] a 7th window closed the one hidden longest: ${[...cp.open.keys()].join(", ")}`);

    // the layout records them
    const snap = ctl.layout.snapshot();
    assert.ok(snap.console && snap.console.compute === "tab" && Object.keys(snap.console).length === cp.open.size, JSON.stringify(snap.console));
    console.log(`[cp-e2e] layout snapshot: ${JSON.stringify(snap.console)}`);

    // the one settings menu
    for (const o of [...cp.open.values()]) o.panel.dispose();
    await vscode.commands.executeCommand("corvinos.openSettings");
    await sleep(2500);
    const menu = await cdp.inWebview("#openNative", (d) => ({ roots: [...d.querySelectorAll("nav.cats .root")].map((x) => x.textContent),
      corvinos: [...d.querySelectorAll("#area-corvinos [data-console-id]")].map((b) => b.dataset.consoleId),
      plugins: [...d.querySelectorAll("#area-plugins [data-console-id]")].map((b) => b.dataset.consoleId) }));
    assert.deepStrictEqual(menu.roots, ["Editor", "CorvinOS", "Plugins"]);
    assert.ok(menu.corvinos.includes("models") && menu.corvinos.includes("settings") && menu.plugins.includes(plugin.id), JSON.stringify(menu));
    console.log(`[cp-e2e] settings menu: ${menu.roots.join(" / ")}; CorvinOS pages: ${menu.corvinos.join(", ")}; plugins: ${menu.plugins.length}`);
    // the console's settings are one page of the menu since 0.6.47 (ADR-0030): open that page, then its "Models" link
    await cdp.inWebview("#openNative", (d) => { d.querySelector('nav.cats button[data-target="area-corvinos"]').click(); return true; });
    if (process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(800); await cdp.shot("corvin-one-settings-menu.png"); }
    await cdp.inWebview("#openNative", (d) => { d.querySelector('#area-corvinos [data-console-id="models"]').click(); return true; });
    await waitFor(() => cp.open.has("models"), 15000, "Models opened from the settings menu");
    console.log("[cp-e2e] a click on Models in the settings menu opened the console's Models page as a window");

    // the chat's popup holds no setting of its own any more - only this chat's actions and the way to the one menu
    const settingsTabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.label === "CorvinOS Settings");
    await vscode.window.tabGroups.close(settingsTabs());
    await vscode.commands.executeCommand("corvinos.openChat");
    await sleep(1500);
    await cdp.inWebview("#open-settings", (d) => { d.getElementById("open-settings").click(); return true; });     // the person opens the popup
    await waitFor(async () => (await cdp.inWebview("#set-open-settings", (d) => !d.getElementById("set-place-row").hidden)), 10000, "the popup filled");
    const popup = await cdp.inWebview("#set-open-settings", (d) => ({ place: d.querySelectorAll("#settings [data-place]").length,
      rows: [...d.querySelectorAll("#settings .set-label")].map((x) => x.textContent), shown: !d.getElementById("set-place-row").hidden }));
    assert.strictEqual(popup.place, 0, "no 'Chat opens in' switch in the popup");
    assert.deepStrictEqual(popup.rows, ["Settings", "Project", "Chat"]);
    assert.ok(popup.shown, "the way to the settings is shown in VS Code");
    assert.strictEqual(settingsTabs().length, 0, "no settings tab before the click");
    await cdp.inWebview("#set-open-settings", (d) => { d.getElementById("set-open-settings").click(); return true; });
    await waitFor(() => settingsTabs().length === 1, 10000, "CorvinOS Settings opened from the popup");
    console.log(`[cp-e2e] chat popup: rows ${popup.rows.join(" / ")}, no setting switch; its link opened CorvinOS Settings`);
  } finally {
    for (const o of [...cp.open.values()]) o.panel.dispose();
    await conf().update("consolePanels.allow", undefined, vscode.ConfigurationTarget.Global).catch(() => {});
    await sleep(1000);
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const leftC = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[cp-e2e] cleanup: ${cp.open.size} console window(s), ${leftC.length} new chat(s) left`);
    assert.strictEqual(leftC.length + cp.open.size, 0, "everything this run made is gone again");
  }
  console.log("[cp-e2e] done");
}

module.exports = { run };
