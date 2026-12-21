// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=surface) against a sandbox console (CORVIN_URL; its home in
// CORVIN_E2E_SANDBOX_HOME so the console's audit chain can be read): Corvin plugins' own IDE windows (CONCEPT-0152; T-0661, T-0663)
// with the real sketch window from Corvin-Marketplace.
//   1. "Import surface..." previews the shared file and installs it only after the confirmation; the window opens as an editor tab.
//   2. The page's `invoke` (the message its button posts) goes through the host to the console: the filled prompt lands in the chat's
//      message box, the console's chain holds `ide.surface.invoke` before the learning run; the page's rating is counted.
//   3. The console's IDE control opens the window in a side-bar slot (`surface.open`, layout tier) and closes it again.
//   4. "Share window..." saves the console's corvin.surface export; importing that file again is an update after a preview.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

function waitFor(pred, ms, what) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => {
      let v;
      try { v = await pred(); } catch { v = false; }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting for ${what}`));
      setTimeout(tick, 150);
    };
    tick();
  });
}

const SKETCH = path.join(__dirname, "..", "..", "..", "sketch_window", "sketch_window.corvin-surface.json");
const DRAWING = { format: "corvin.drawing", version: 1, width: 960, height: 600, background: "#ffffff",
  strokes: [{ id: "s1", tool: "rect", color: "#1f6feb", width: 2, points: [[100, 100], [300, 220]] },
    { id: "s2", tool: "text", color: "#24292f", width: 6, points: [[320, 150]], text: "cache" }] };

function chain() {
  const home = process.env.CORVIN_E2E_SANDBOX_HOME;
  const p = path.join(home, "tenants", "_default", "global", "forge", "audit.jsonl");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  assert.ok(process.env.CORVIN_E2E_SANDBOX_HOME, "CORVIN_E2E_SANDBOX_HOME names the sandbox console's home");
  assert.ok(fs.existsSync(SKETCH), `the sketch window file exists at ${SKETCH}`);
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  const posts = [];
  const orig = ctl.post.bind(ctl);
  ctl.post = (m) => { posts.push(m); orig(m); };
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid && ctl.conn, 40000, "a connected chat");
  const host = ctl.surfaceHost;
  // this suite tests the docked places (side bar, tab); a window of its own is own-window-suite.js (ADR-0023)
  await vscode.workspace.getConfiguration("corvinos").update("windows.openIn", "docked", vscode.ConfigurationTarget.Global);
  assert.ok(host, "the generic window host exists");
  const cmds = await vscode.commands.getCommands(true);
  for (const c of ["corvinos.openSurface", "corvinos.shareSurface", "corvinos.importSurface"]) assert.ok(cmds.includes(c), `${c} is registered`);

  // 1. import with preview; installed only after the confirmation
  let seen = null;
  const res = await host.importFile(vscode.Uri.file(SKETCH), { confirm: async (p) => { seen = p; return true; } });
  assert.ok(seen && seen.sha256 && seen.actions[0].template.includes("{{drawing}}"), "the preview shows the prompt template and the hash");
  assert.strictEqual(res.plugin_id, "surface-sketch_window");
  const pid = res.plugin_id;
  await waitFor(() => host.tabs.has(pid), 15000, "the window as an editor tab");
  const panel = host.tabs.get(pid);
  assert.strictEqual(panel.title, "Sketch an idea");
  console.log(`[surface-e2e] imported ${pid} after a preview (sha256 ${seen.sha256.slice(0, 12)}...), opened as a tab`);

  // 2. the page's invoke -> console (audit first, learning run) -> prompt in the chat box; the page's rating counts
  const before = chain().length;
  const results = [];
  const fakeView = { postMessage: (m) => { results.push(m); return Promise.resolve(true); } };
  const n0 = posts.length;
  await host.onMessage(fakeView, pid, { type: "invoke", plugin: pid, action: "explain", values: { drawing: DRAWING, question: "Where should the cache go?" } });
  const r = results.find((m) => m.type === "invokeResult");
  assert.ok(r && r.ok, `invoke answered: ${JSON.stringify(results)}`);
  const prefill = posts.slice(n0).find((m) => m.type === "prefill") || (ctl.pendingPrefill ? { text: ctl.pendingPrefill } : null);
  assert.ok(prefill && /a sketch \(1 rect, 1 text; labels: cache\)/.test(prefill.text) && prefill.text.includes("Where should the cache go?"),
    `the filled prompt is in the chat's message box: ${JSON.stringify(prefill)}`);
  const fresh = chain().slice(before);
  const iInvoke = fresh.findIndex((x) => JSON.stringify(x).includes("ide.surface.invoke"));
  const iRun = fresh.findIndex((x) => x.event_type === "learning.skill_executed" && x.details && x.details.skill_id === r.learning_skill);
  assert.ok(iInvoke >= 0 && iRun > iInvoke, `audit (${iInvoke}) before the learning run (${iRun})`);
  assert.ok(!JSON.stringify(fresh).includes("Where should the cache go?"), "no input text in the audit chain");
  await host.onMessage(fakeView, pid, { type: "rate", plugin: pid, run_id: r.run_id, skill: r.learning_skill, rating: 5 });
  assert.ok(!results.some((m) => m.type === "error"), `the rating was accepted: ${JSON.stringify(results)}`);
  console.log("[surface-e2e] invoke: prompt in the chat box, ide.surface.invoke before the learning run, rating accepted");

  // 3. the console steers: surface.open into a side-bar slot (layout tier, default setting "view"), then surface.close
  const opened = await ctl.ideControl.handle({ id: "t1", action: "surface.open", args: { plugin: pid, place: "slot" } });
  assert.ok(opened.ok && opened.result.place === "slot", `surface.open: ${JSON.stringify(opened)}`);
  await waitFor(() => host.slotViews[opened.result.slot - 1], 15000, "the slot view to resolve");
  assert.strictEqual(host.slotViews[opened.result.slot - 1].title, "Sketch an idea");
  const closed = await ctl.ideControl.handle({ id: "t2", action: "surface.close", args: { plugin: pid } });
  assert.ok(closed.ok && closed.result.closed, `surface.close: ${JSON.stringify(closed)}`);
  assert.strictEqual(host.slots.indexOf(pid), -1);
  console.log(`[surface-e2e] surface.open moved it into slot ${opened.result.slot}; surface.close took it out`);

  // 4. share -> file on disk -> import again (an update after a preview)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvin-share-"));
  const target = vscode.Uri.file(path.join(dir, "sketch_window.corvin-surface.json"));
  const realSave = vscode.window.showSaveDialog;
  vscode.window.showSaveDialog = async () => target;
  let saved;
  try { saved = await host.shareWindow(); } finally { vscode.window.showSaveDialog = realSave; }
  assert.ok(saved && fs.existsSync(target.fsPath), "the shared file was saved");
  const text = fs.readFileSync(target.fsPath, "utf8");
  for (const p of ["grades", "settings", "tenant", process.env.CORVIN_E2E_SANDBOX_HOME]) assert.ok(!text.includes(p), `no ${p} in the shared file`);
  let seen2 = null;
  const res2 = await host.importFile(target, { confirm: async (p) => { seen2 = p; return true; } });
  assert.ok(seen2 && seen2.update_of, "the preview says it replaces the installed version");
  assert.strictEqual(res2.updated, true);
  let refused = null;
  const res3 = await host.importFile(target, { confirm: async (p) => { refused = p; return false; } });
  assert.ok(refused && res3 === null, "Cancel in the preview installs nothing");
  console.log("[surface-e2e] shared to disk without private fields; importing it again is an update after a preview; Cancel installs nothing");
  console.log("[surface-e2e] done");
}

module.exports = { run };
