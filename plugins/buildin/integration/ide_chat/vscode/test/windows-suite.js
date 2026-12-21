// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=windows, CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR) against the console CORVIN_URL
// names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Every CorvinOS window hangs under the CorvinOS icon (plugin ADR-0022):
//
//   1. the CorvinOS icon is in the activity bar with the default chat place (right) - before, it showed only with "left";
//   2. its side bar holds "Windows", "Side chat" and the plugin-window slots;
//   3. two imported plugin windows are listed under "Plugin windows" with their place; one that opened as an editor tab moves into the
//      side bar under the icon ("Move window to the side bar"), out again ("Open window as editor tab") and back; a click on a closed one
//      in the list opens it under the icon;
//   4. a screenshot of the activity bar with the icon and the open side bar with several windows in it (CORVIN_E2E_SHOT_DIR).
// It installs two windows of its own (e2e- ids) and uninstalls them; the empty chat the first connect makes is removed.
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
function seal(doc) {
  const body = { ...doc };
  delete body.integrity;
  body.integrity = { sha256: crypto.createHash("sha256").update(canonical(body), "utf8").digest("hex") };
  return body;
}
function waitFor(pred, ms, what) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => {
      let v;
      try { v = await pred(); } catch { v = false; }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting for ${what}`));
      setTimeout(tick, 200);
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
  // this suite tests the docked places (side bar, tab); a window of its own is own-window-suite.js (ADR-0023)
  await vscode.workspace.getConfiguration("corvinos").update("windows.openIn", "docked", vscode.ConfigurationTarget.Global);
  const tree = ctl.windowsTree;
  assert.ok(tree, "the Windows list exists");
  const page = await cdp.workbench();
  await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
  const ids = [];
  try {
    // 1. the icon is in the activity bar although the chat sits on the right (the default)
    assert.strictEqual(vscode.workspace.getConfiguration("corvinos").get("chat.location"), "right");
    const icon = page.locator('.part.activitybar .action-item a[aria-label^="CorvinOS"], .part.activitybar .action-item[aria-label^="CorvinOS"]');
    await icon.first().waitFor({ timeout: 20000 });
    console.log(`[windows-e2e] CorvinOS icon in the activity bar (chat place: right): ${await icon.count()} item(s)`);

    // 3. two plugin windows of this run
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvin-windows-"));
    const shipped = JSON.parse(fs.readFileSync(SKETCH, "utf8"));
    const docs = {
      sketch: seal({ ...shipped, surface: { ...shipped.surface, id: "e2e-sketch-under-icon", title: "Sketch an idea" } }),
      checklist: seal({ format: "corvin.surface", version: 1,
        surface: { id: "e2e-checklist-under-icon", title: "Release checklist", protocol: 1, places: ["slot", "tab"], default_place: "slot",
          content: { kind: "spec", spec: { sections: [{ type: "heading", text: "Release checklist" }, { type: "list", items: ["tests", "docs", "changelog"] },
            { type: "field", id: "item", label: "Item", input: "text", max_length: 120 }, { type: "button", action: "add", label: "Add to the checklist" }] } },
          actions: [{ id: "add", kind: "chat_prompt", label: "Add to the checklist", template: "Add '{{item}}' to my release checklist.",
            inputs: { item: { type: "string", max_length: 120, required: true } } }], ide_actions: [], context: [], learning_loop: "checklist_quality" },
        requires: { host_protocol: ">=1" }, provenance: { source: "hand", license: "Apache-2.0" } }),
    };
    for (const [k, doc] of Object.entries(docs)) {
      const f = path.join(dir, `${k}.corvin-surface.json`);
      fs.writeFileSync(f, JSON.stringify(doc, null, 2));
      const r = await host.importFile(vscode.Uri.file(f), { confirm: async () => true });
      ids.push(r.plugin_id);
    }
    const [sketch, checklist] = ids;
    // the sketch declared "tab" first: it opened as an editor tab; the checklist opened in a slot
    await waitFor(() => host.placeOf(sketch).place === "tab" && host.placeOf(checklist).place === "slot", 15000, "the declared places");
    const listed = () => {
      const groups = tree.getChildren();
      const plugins = tree.getChildren(groups.find((g) => g.id === "group:plugins"));
      return Object.fromEntries(plugins.map((t) => [t.pluginId, t.description]));
    };
    assert.strictEqual(listed()[sketch], "editor tab");
    assert.ok(/^side bar \d$/.test(listed()[checklist]), `the checklist is listed in its slot: ${JSON.stringify(listed())}`);
    // one menu (ADR-0032): Workspace holds the IDE's own views, Chats the chat and the side chat, Settings is the list's last entry
    const core = tree.getChildren(tree.getChildren().find((g) => g.id === "group:core")).map((t) => t.label);
    // Tasks / Projects / Knowledge are the console's pages when the console offers them (ADR-0034), CorvinTV is under Plugins
    assert.deepStrictEqual(core, ["Tasks", "Projects", "Knowledge", "Decision", "Voice Summary"]);
    const inChats = tree.getChildren(tree.getChildren().find((g) => g.id === "group:chats")).map((t) => t.label);
    assert.deepStrictEqual(inChats.slice(0, 2), ["Chat", "Side chat"]);
    assert.strictEqual(tree.getChildren().slice(-1)[0].id, "core:settings");

    // the tab moves under the icon, out again and back - through the commands its buttons run
    await vscode.commands.executeCommand("corvinos.surface.toSideBar", sketch);
    assert.strictEqual(host.placeOf(sketch).place, "slot");
    assert.ok(!host.tabs.has(sketch), "its editor tab closed");
    await vscode.commands.executeCommand("corvinos.surface.toTab", sketch);
    assert.strictEqual(host.placeOf(sketch).place, "tab");
    await vscode.commands.executeCommand("corvinos.surface.toSideBar", sketch);
    // closed -> a click in the list opens it under the icon
    await vscode.commands.executeCommand("corvinos.surface.close", checklist);
    assert.strictEqual(listed()[checklist], "closed");
    await vscode.commands.executeCommand("corvinos.windows.open", checklist);
    assert.strictEqual(host.placeOf(checklist).place, "slot");
    console.log(`[windows-e2e] listed: ${JSON.stringify(listed())}; tab -> side bar -> tab -> side bar, closed -> opened from the list`);

    // 2. the side bar under the icon: Windows, Side chat and both plugin windows as their own sections
    await vscode.commands.executeCommand("workbench.view.extension.corvinos");
    await vscode.commands.executeCommand("corvinos.sideChat.focus");
    await vscode.commands.executeCommand("corvinos.windows.focus");
    await sleep(1500);
    const titles = await page.locator(".part.sidebar .pane-header .title").allInnerTexts();
    const t = titles.map((x) => x.trim().toLowerCase());
    for (const want of ["windows", "side chat", "sketch an idea", "release checklist"]) assert.ok(t.includes(want), `"${want}" is under the icon: ${JSON.stringify(titles)}`);
    console.log(`[windows-e2e] the side bar under the icon holds: ${titles.join(" | ")}`);
    if (process.env.CORVIN_E2E_SHOT_DIR) {
      await cdp.inWebviews("canvas.sketch-canvas", async (d) => {
        const canvas = d.querySelector("canvas.sketch-canvas");
        canvas.setPointerCapture = () => {};
        const r = canvas.getBoundingClientRect();
        const fire = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: type === "pointerup" ? 0 : 1, clientX: r.left + r.width * x, clientY: r.top + r.height * y }));
        const drag = async (tool, x1, y1, x2, y2) => {
          d.querySelector(`.sketch-tool[data-tool="${tool}"]`).click();
          fire("pointerdown", x1, y1);
          for (let i = 1; i <= 8; i++) { fire("pointermove", x1 + (x2 - x1) * i / 8, y1 + (y2 - y1) * i / 8); await new Promise((res) => setTimeout(res, 10)); }
          fire("pointerup", x2, y2);
        };
        await drag("rect", 0.08, 0.3, 0.36, 0.7);
        await drag("arrow", 0.38, 0.5, 0.6, 0.5);
        await drag("ellipse", 0.62, 0.28, 0.92, 0.72);
        return true;
      });
      await vscode.commands.executeCommand("notifications.clearAll").catch(() => {});
      // a wider side bar for the picture (as a person would drag it)
      await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar").catch(() => {});
      await sleep(500);
      const sb = await page.locator(".part.sidebar").boundingBox();
      if (sb) {
        const x = sb.x + sb.width + 1;
        await page.mouse.move(x, sb.y + 200);
        await page.mouse.down();
        await page.mouse.move(x + 420, sb.y + 200, { steps: 12 });
        await page.mouse.up();
      }
      await sleep(1200);
      await cdp.shot("corvin-activity-bar-icon-with-all-windows.png");
    }
  } finally {
    for (const pid of ids) {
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
    console.log(`[windows-e2e] cleanup: ${leftW.length} e2e window(s), ${leftC.length} new chat(s) left`);
    assert.strictEqual(leftW.length + leftC.length, 0, "everything this run made is gone again");
  }
  console.log("[windows-e2e] done");
}

module.exports = { run };
