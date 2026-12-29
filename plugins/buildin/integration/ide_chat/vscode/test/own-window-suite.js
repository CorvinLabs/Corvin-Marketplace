// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=own-window, CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR) against the console
// CORVIN_URL names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Every CorvinOS window can run in a window of its own (ADR-0023):
//
//   1. the default of corvinos.windows.openIn is "docked" (embedded, since 0.6.41, operator correction) - this suite sets it to "window"
//      to exercise the opt-in feature, as a person choosing it would;
//   2. the Task Manager opens as a panel of its own (the chat page in panel mode: no Chat tab, the Tasks view, data from the console
//      through the host relay) and is moved into a new VS Code window - a second window page appears over CDP;
//   3. a plugin window opened without a place goes into its own window (with that setting chosen); the Side chat opens in its own window
//      from the "Windows" list; the list names the place "own window";
//   4. docking back: the plugin window into a side-bar slot, the Task Manager into the chat's Tasks tab;
//   5. screenshots of the separate windows (CORVIN_E2E_SHOT_DIR): win-<n>.png, one per VS Code window.
// It installs one window of its own (e2e- id) and removes it; the empty chat the first connect makes is removed.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const assert = require("assert");
const cdp = require("./cdp");

const SKETCH = path.join(__dirname, "..", "..", "..", "sketch_window", "sketch_window.corvin-surface.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
function waitFor(pred, ms, what) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => {
      let v;
      try { v = await pred(); } catch { v = false; }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting for ${what}`));
      setTimeout(tick, 250);
    };
    tick();
  });
}

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.client, 40000, "the console connection");
  const host = ctl.surfaceHost;
  let pid = null;
  try {
    // 1. the default
    // the default is embedded since 0.6.41; this suite tests windows of their own, so it chooses them, as a person would
    assert.strictEqual(vscode.workspace.getConfiguration("corvinos").get("windows.openIn"), "docked");
    await vscode.workspace.getConfiguration("corvinos").update("windows.openIn", "window", vscode.ConfigurationTarget.Global);
    const n0 = (await cdp.windows()).length;
    console.log(`[own-window-e2e] VS Code windows at the start: ${n0}`);

    // 2. the Task Manager: its own panel, then its own window
    await vscode.commands.executeCommand("corvinos.openTaskManager");
    await waitFor(() => ctl.tasksPanel.panel, 10000, "the Task Manager panel");
    const mode = await cdp.inWebview("body.panel-mode", (d) => `${d.body.dataset.view}|${d.defaultView.getComputedStyle(d.getElementById("tab-chat")).display}`, null, 30000);
    console.log(`[own-window-e2e] Task Manager page: view|chat tab = ${JSON.stringify(mode)}`);
    assert.strictEqual(mode, "tasks|none", "the Task Manager shows the Tasks view without the chat");
    try {
      await waitFor(async () => (await cdp.windows()).length > n0, 20000, "the Task Manager in a new VS Code window");
    } catch (e) {
      const list = await (await fetch(`http://127.0.0.1:${process.env.CORVIN_E2E_CDP_PORT}/json/list`)).json();
      console.log(`[own-window-e2e] targets: ${list.map((t) => `${t.type}:${t.url.slice(0, 70)}`).join(" | ")}`);
      console.log(`[own-window-e2e] tab groups: ${vscode.window.tabGroups.all.length}; tabs: ${vscode.window.tabGroups.all.map((g) => g.tabs.map((t) => t.label).join(",")).join(" / ")}`);
      throw e;
    }
    // its data came from the console through the host relay (answered in the panel, not in the chat)
    const tasksText = await waitFor(async () => {
      const r = await cdp.inWebviews("body.panel-mode", (d) => (d.getElementById("view-tasks") || {}).innerText || "");
      const t = r.find((x) => x && x.trim().length > 20);
      return t || false;
    }, 30000, "the Task Manager's content");
    console.log(`[own-window-e2e] Task Manager in its own window, Tasks view: "${tasksText.replace(/\s+/g, " ").slice(0, 100)}..."`);

    // 3. a plugin window opened without a place -> its own window (with corvinos.windows.openIn set to "window" above); the side chat from the list
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvin-ownwin-"));
    const shipped = JSON.parse(fs.readFileSync(SKETCH, "utf8"));
    const doc = { ...shipped, surface: { ...shipped.surface, id: "e2e-sketch-own-window", title: "Sketch an idea" } };
    delete doc.integrity;
    doc.integrity = { sha256: crypto.createHash("sha256").update(canonical(doc), "utf8").digest("hex") };
    const f = path.join(dir, "sketch.corvin-surface.json");
    fs.writeFileSync(f, JSON.stringify(doc, null, 2));
    const nBefore = (await cdp.windows()).length;
    const res = await host.importFile(vscode.Uri.file(f), { confirm: async () => true });
    pid = res.plugin_id;
    await waitFor(() => host.placeOf(pid).place === "window", 20000, "the plugin window in its own window");
    await waitFor(async () => (await cdp.windows()).length > nBefore, 20000, "a new VS Code window for the plugin window");
    await vscode.commands.executeCommand("corvinos.windows.open", "core:side");
    await waitFor(() => ctl.sideChat.panel, 10000, "the side chat panel");
    const groups = ctl.windowsTree.getChildren();
    const listed = ctl.windowsTree.getChildren(groups.find((g) => g.id === "group:plugins")).map((t) => `${t.label}: ${t.description}`);
    assert.ok(listed.includes("Sketch an idea: own window"), `the list names the place: ${listed}`);
    const nAll = (await cdp.windows()).length;
    console.log(`[own-window-e2e] plugin window -> own window, side chat -> own window; VS Code windows now: ${nAll}`);

    // 5. pictures of the separate windows
    if (process.env.CORVIN_E2E_SHOT_DIR) {
      fs.mkdirSync(process.env.CORVIN_E2E_SHOT_DIR, { recursive: true });
      await vscode.commands.executeCommand("notifications.clearAll").catch(() => {});
      await sleep(1500);
      let i = 0;
      for (const p of await cdp.windows()) {
        i++;
        // headless, a new window starts at 400x270: each gets the size of a normal window before its picture
        await p.setViewportSize(i === 1 ? { width: 1000, height: 700 } : { width: 900, height: 700 }).catch(() => {});
        await sleep(800);
        const file = path.join(process.env.CORVIN_E2E_SHOT_DIR, `win-${i}.png`);
        await p.screenshot({ path: file }).catch((e) => console.log(`[own-window-e2e] screenshot ${i}: ${e.message}`));
        console.log(`[cdp] window ${i}: ${await p.title().catch(() => "?")} -> ${file}`);
      }
    }

    // 4. docking back
    await vscode.commands.executeCommand("corvinos.windows.dock", pid);
    assert.strictEqual(host.placeOf(pid).place, "slot", "the plugin window is back in a side-bar slot");
    await vscode.commands.executeCommand("corvinos.windows.dock", "core:tasks");
    console.log("[own-window-e2e] docked back: plugin window -> side bar, Task Manager -> the chat's Tasks tab");
  } finally {
    if (pid) {
      await host.close(pid).catch(() => {});
      await probe._request("POST", `/v1/console/plugins/${pid}/disable`).catch(() => {});
      await probe._request("DELETE", `/v1/console/plugins/${pid}`).catch(() => {});
    }
    await host.refresh().catch(() => {});
    await waitFor(() => !ctl._creating, 10000, "no chat being created").catch(() => {});
    await sleep(1500);
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const leftW = ((await probe.ideSurfaces()).surfaces || []).filter((s) => s.plugin_id.startsWith("surface-e2e-"));
    const leftC = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[own-window-e2e] cleanup: ${leftW.length} e2e window(s), ${leftC.length} new chat(s) left`);
    assert.strictEqual(leftW.length + leftC.length, 0, "everything this run made is gone again");
  }
  console.log("[own-window-e2e] done");
}

module.exports = { run };
