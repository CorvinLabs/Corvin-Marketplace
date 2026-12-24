// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=console-look, CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR) against the console CORVIN_URL
// names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Plugin ADR-0030:
//   - "Compare" opens the SAME console page twice side by side: the VS Code look (the React page restyled: VS Code's font, no serif heading,
//     square corners) and the classic look (the console as it always was) - read inside each page over CDP;
//   - the switch in a window's bar flips its look live;
//   - the Windows list shows both looks open on the panel's entry;
//   - the CorvinOS Settings window shows ONE page at a time (General, Chat & Voice, Windows & Layout, IDE control & Autonomy, ...), a click
//     changes the page, a search finds settings across every page.
// Cleanup: windows closed, the empty chat of the first connect removed.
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
const lookOf = () => {
  const h = document.querySelector("h1") || document.querySelector(".font-serif");
  const card = document.querySelector('[class*="rounded-xl"],[class*="rounded-lg"]');
  return { look: document.documentElement.getAttribute("data-ide-look"), body: getComputedStyle(document.body).fontFamily,
    heading: h ? getComputedStyle(h).fontFamily : null, headingSize: h ? getComputedStyle(h).fontSize : null,
    radius: card ? getComputedStyle(card).borderTopLeftRadius : null, text: (document.body.innerText || "").slice(0, 40) };
};

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  assert.ok(process.env.CORVIN_E2E_CDP_PORT && process.env.PLAYWRIGHT_DIR, "pages are read over CDP");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "a connected chat");
  const cp = ctl.consolePanels;
  const cdp = require("./cdp");
  const page = await cdp.workbench();
  await page.setViewportSize({ width: 1700, height: 980 });
  try {
    await waitFor(async () => (await cp.refresh()).length > 0, 20000, "the console's catalog");

    // old and new side by side
    const r = await vscode.commands.executeCommand("corvinos.consolePanel.compare", "workflows");
    assert.deepStrictEqual(r, { vscode: "workflows", classic: "workflows#classic" });
    const both = await waitFor(async () => {
      const p = await pages("/console/app/workflows", lookOf);
      return p.length >= 2 && p.some((x) => x.look === "vscode") && p.some((x) => x.look === "classic") && p.every((x) => x.heading) ? p : null;
    }, 40000, "both looks loaded");
    const neu = both.find((x) => x.look === "vscode");
    const old = both.find((x) => x.look === "classic");
    assert.ok(/serif/i.test(old.heading) && !/(^|,)\s*["']?[^,]*serif["']?\s*$/i.test(neu.heading.split(",")[0]) && neu.heading !== old.heading, `headings: ${JSON.stringify({ neu: neu.heading, old: old.heading })}`);
    assert.ok(parseFloat(neu.headingSize) < parseFloat(old.headingSize), `the VS Code look's heading is smaller: ${neu.headingSize} vs ${old.headingSize}`);
    if (neu.radius && old.radius) assert.ok(parseFloat(neu.radius) <= 3 && parseFloat(old.radius) > 3, `corners: ${neu.radius} vs ${old.radius}`);
    console.log(`[look-e2e] compare: Workflows twice, side by side - VS Code look: font "${neu.heading.slice(0, 40)}" ${neu.headingSize}, corners ${neu.radius}; classic: font "${old.heading.slice(0, 40)}" ${old.headingSize}, corners ${old.radius}`);
    // one menu (ADR-0032): the console's areas sit directly at the root (no wrapping "Console" group, operator request 2026-12-24); its
    // row says "open" whichever look the window has; the classic look is no second list
    const findPanel = (pid) => ctl.windowsTree.getChildren()
      .flatMap((g) => (g.consoleArea ? ctl.windowsTree.getChildren(g) : [g])).find((t) => t.consolePanelId === pid);
    const inVs = findPanel("workflows");
    assert.ok(inVs.description === "open", inVs.description);
    assert.ok(!ctl.windowsTree.getChildren().some((g) => g.id === "group:console" || g.id === "group:console-vscode"), "no wrapping (or second, classic) console group");
    console.log(`[look-e2e] Windows list: Workflows is "open" under its area, directly at the root (the classic look is a per-window switch)`);
    if (process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(2500); await cdp.shot("corvin-console-panel-vscode-look-vs-classic.png"); }

    // the switch in the bar flips one window live
    await cdp.inWebviews("#look", (d) => { const b = d.getElementById("look"); if (b && b.textContent === "Classic") { b.click(); return true; } return false; });
    await waitFor(async () => (await pages("/console/app/workflows", lookOf)).every((x) => x.look === "vscode"), 15000, "the classic window switched to the VS Code look");
    console.log("[look-e2e] the switch in the classic window's bar turned it into the VS Code look, live");

    // settings on pages
    for (const o of [...cp.open.values()]) o.panel.dispose();
    await vscode.commands.executeCommand("corvinos.openSettings");
    await sleep(2500);
    const s1 = await cdp.inWebview("#openNative", (d) => ({ pages: [...d.querySelectorAll("nav.cats button[data-target]")].map((b) => b.textContent.replace(/\d+$/, "").trim()),
      shown: [...d.querySelectorAll("main.content section")].filter((s) => getComputedStyle(s).display !== "none").map((s) => s.querySelector("h2").textContent) }));
    for (const want of ["General", "Chat & Voice", "Windows & Layout", "IDE control & Autonomy", "Knowledge & Navigation", "Console settings", "Plugin pages"]) assert.ok(s1.pages.some((p) => p.startsWith(want)), `${want} in ${s1.pages.join(" | ")}`);
    assert.strictEqual(s1.shown.length, 1, `one page at a time: ${s1.shown.join(", ")}`);
    await cdp.inWebview("#openNative", (d) => { [...d.querySelectorAll("nav.cats button[data-target]")].find((b) => b.textContent.startsWith("IDE control")).click(); return true; });
    const s2 = await cdp.inWebview("#openNative", (d) => [...d.querySelectorAll("main.content section")].filter((s) => getComputedStyle(s).display !== "none").map((s) => [s.querySelector("h2").textContent, s.querySelectorAll(".row:not(.hidden)").length]));
    assert.deepStrictEqual(s2.map((x) => x[0]), ["IDE control & Autonomy"]);
    console.log(`[look-e2e] settings pages: ${s1.pages.join(" | ")}; one shown at a time - a click shows "${s2[0][0]}" (${s2[0][1]} settings)`);
    if (process.env.CORVIN_E2E_SHOT_DIR) { await vscode.commands.executeCommand("notifications.clearAll"); await sleep(800); await cdp.shot("corvin-settings-on-pages.png"); }
    const s3 = await cdp.inWebview("#openNative", (d) => {
      const q = d.getElementById("search"); q.value = "voice"; q.dispatchEvent(new Event("input"));
      return [...d.querySelectorAll("main.content section")].filter((s) => getComputedStyle(s).display !== "none").map((s) => s.querySelector("h2").textContent);
    });
    assert.ok(s3.length >= 2 && s3.includes("Chat & Voice"), `a search looks through every page: ${s3.join(", ")}`);
    console.log(`[look-e2e] search "voice" finds settings on: ${s3.join(", ")}`);
  } finally {
    for (const o of [...cp.open.values()]) o.panel.dispose();
    await sleep(1000);
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const left = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[look-e2e] cleanup: ${cp.open.size} console window(s), ${left.length} new chat(s) left`);
    assert.strictEqual(left.length + cp.open.size, 0, "everything this run made is gone again");
  }
  console.log("[look-e2e] done");
}

module.exports = { run };
