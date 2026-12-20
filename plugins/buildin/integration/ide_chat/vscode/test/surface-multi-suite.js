// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=surface-multi) against a console CORVIN_URL names - built to run against
// the operator's running console (port 8765 needs CORVIN_E2E_ALLOW_LIVE_CONSOLE=1, tests/live-console.cjs) without touching real data:
// it installs three windows of its own (ids with the prefix `e2e-`) and uninstalls them at the end; it creates no chat.
// Several Corvin plugin windows open at the same time (CONCEPT-0152; T-0661):
//   A  the sketch window (Corvin-Marketplace sketch_window) as an editor tab,
//   B  a different window (a checklist: list, fields, a select) in side-bar slot 1,
//   C  a second instance of the sketch window under its own id in side-bar slot 2.
// Each one is drawn and invoked with its own values; every prompt carries only its own window's values, every audit record names
// its own plugin and action, every learning run its own skill; slots never collide; closing one leaves the others open.
// CORVIN_E2E_AUDIT_HOME names the console's CORVIN_HOME so the chain can be READ (never written) for the attribution checks.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const assert = require("assert");

const SKETCH = path.join(__dirname, "..", "..", "..", "sketch_window", "sketch_window.corvin-surface.json");

/** corvin.surface canonical form: sorted keys, no whitespace, without `integrity` (corvin_plugins/surface_pack.py::canonical). */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
function seal(doc) {
  const body = { ...doc };
  delete body.integrity;
  body.integrity = { sha256: crypto.createHash("sha256").update(canonical(Object.fromEntries(Object.entries(body).filter(([k]) => k !== "integrity"))), "utf8").digest("hex") };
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
      setTimeout(tick, 150);
    };
    tick();
  });
}

function chainTail(since) {
  const p = path.join(process.env.CORVIN_E2E_AUDIT_HOME, "tenants", "_default", "global", "forge", "audit.jsonl");
  const st = fs.statSync(p);
  const fd = fs.openSync(p, "r");
  const len = st.size - since;
  const buf = Buffer.alloc(Math.max(0, len));
  fs.readSync(fd, buf, 0, buf.length, since);
  fs.closeSync(fd);
  return buf.toString("utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
const chainSize = () => fs.statSync(path.join(process.env.CORVIN_E2E_AUDIT_HOME, "tenants", "_default", "global", "forge", "audit.jsonl")).size;

const DRAW_A = { format: "corvin.drawing", version: 1, width: 960, height: 600, background: "#ffffff",
  strokes: [{ id: "s1", tool: "rect", color: "#1f6feb", width: 2, points: [[100, 100], [300, 220]] },
    { id: "s2", tool: "text", color: "#24292f", width: 6, points: [[320, 150]], text: "alpha" }] };
const DRAW_C = { format: "corvin.drawing", version: 1, width: 960, height: 600, background: "#ffffff",
  strokes: [{ id: "e1", tool: "ellipse", color: "#d1242f", width: 2, points: [[400, 300], [600, 420]] },
    { id: "e2", tool: "text", color: "#24292f", width: 6, points: [[620, 350]], text: "gamma" }] };

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  assert.ok(process.env.CORVIN_E2E_AUDIT_HOME, "CORVIN_E2E_AUDIT_HOME names the console's home (read-only)");
  // the chats that existed before, read by an independent client BEFORE the extension connects: a fresh profile has no remembered chat,
  // so the extension's first connect creates an empty one; only chats new against this list are removed at the end
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const chatsBefore = new Set((await probe.listSessions()).map((s) => s.sid));
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.client, 40000, "the console connection");
  const host = ctl.surfaceHost;
  const client = ctl.client;

  // three files: the shipped sketch window, a different checklist window, a second sketch instance - all under e2e- ids
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvin-multi-"));
  const shipped = JSON.parse(fs.readFileSync(SKETCH, "utf8"));
  const a = seal({ ...shipped, surface: { ...shipped.surface, id: "e2e-sketch-a", title: "E2E sketch A" } });
  const c = seal({ ...shipped, surface: { ...shipped.surface, id: "e2e-sketch-c", title: "E2E sketch C" } });
  const b = seal({
    format: "corvin.surface", version: 1,
    surface: { id: "e2e-checklist", title: "E2E checklist", protocol: 1, places: ["slot", "tab"], default_place: "slot",
      content: { kind: "spec", spec: { sections: [
        { type: "heading", text: "Release checklist" }, { type: "list", items: ["tests", "docs", "changelog"] },
        { type: "field", id: "item", label: "Item", input: "text", max_length: 120 },
        { type: "field", id: "list", label: "List", input: "select", options: ["release", "review"] },
        { type: "status", text: "Nothing is sent without you", tone: "info" },
        { type: "button", action: "add", label: "Add to the checklist" }] } },
      actions: [{ id: "add", kind: "chat_prompt", label: "Add to the checklist",
        template: "Add '{{item}}' to my {{list}} checklist and say why it matters.",
        inputs: { item: { type: "string", max_length: 120, required: true }, list: { type: "string", max_length: 20 } } }],
      ide_actions: [], context: [], learning_loop: "checklist_quality" },
    requires: { host_protocol: ">=1" }, provenance: { source: "hand", license: "Apache-2.0" },
  });
  const files = { a, b, c };
  const ids = {};
  try {
    for (const [k, doc] of Object.entries(files)) {
      const f = path.join(dir, `${k}.corvin-surface.json`);
      fs.writeFileSync(f, JSON.stringify(doc, null, 2));
      const res = await host.importFile(vscode.Uri.file(f), { confirm: async () => true });
      assert.ok(res && res.plugin_id, `imported ${k}`);
      ids[k] = res.plugin_id;
    }
    assert.deepStrictEqual(Object.values(ids), ["surface-e2e-sketch-a", "surface-e2e-checklist", "surface-e2e-sketch-c"]);

    // places: A is a tab (its default), B and C each get their own side-bar slot - no collision
    await host.close(ids.b); await host.close(ids.c);
    await host.openTab(ids.a);
    const ob = await host.open(ids.b, "slot");
    const oc = await host.open(ids.c, "slot");
    assert.strictEqual(ob.place, "slot"); assert.strictEqual(oc.place, "slot");
    assert.notStrictEqual(ob.slot, oc.slot, `two windows, two slots: ${ob.slot} / ${oc.slot}`);
    await waitFor(() => host.slotViews[ob.slot - 1] && host.slotViews[oc.slot - 1], 20000, "both slot views to resolve");
    assert.strictEqual(host.slotViews[ob.slot - 1].title, "E2E checklist");
    assert.strictEqual(host.slotViews[oc.slot - 1].title, "E2E sketch C");
    assert.ok(host.tabs.has(ids.a) && !host.tabs.has(ids.b) && !host.tabs.has(ids.c), "only A is a tab");
    console.log(`[multi-e2e] A as a tab, B in slot ${ob.slot}, C in slot ${oc.slot} - all three open at once`);

    // each window acts with its own values; nothing of one appears in another
    const results = {};
    const since = chainSize();
    for (const [k, msg] of [
      ["a", { action: "explain", values: { drawing: DRAW_A, question: "What is alpha?" } }],
      ["b", { action: "add", values: { item: "sign the release notes", list: "release" } }],
      ["c", { action: "explain", values: { drawing: DRAW_C, question: "What is gamma?" } }],
    ]) {
      const got = [];
      const view = { postMessage: (m) => { got.push(m); return Promise.resolve(true); } };
      let prompt = null;
      const realReveal = host.chat.reveal;
      host.chat.reveal = async (text) => { prompt = text; return realReveal.call(host.chat, text); };
      try {
        await host.onMessage(view, ids[k], { type: "invoke", plugin: ids[k], ...msg });
      } finally { host.chat.reveal = realReveal; }
      const r = got.find((m) => m.type === "invokeResult");
      assert.ok(r && r.ok, `${k} invoked: ${JSON.stringify(got)}`);
      assert.ok(typeof prompt === "string", `${k}: the prompt went to the chat box`);
      results[k] = { r, prompt };
    }
    assert.ok(/1 rect, 1 text; labels: alpha/.test(results.a.prompt) && !/gamma|ellipse/.test(results.a.prompt), `A's prompt is A's: ${results.a.prompt}`);
    assert.ok(/1 ellipse, 1 text; labels: gamma/.test(results.c.prompt) && !/alpha|rect/.test(results.c.prompt), `C's prompt is C's: ${results.c.prompt}`);
    assert.ok(results.b.prompt.includes("sign the release notes") && results.b.prompt.includes("release checklist"), `B's prompt: ${results.b.prompt}`);
    const skills = Object.values(results).map((x) => x.r.learning_skill);
    assert.deepStrictEqual(skills, Object.values(ids).map((id) => `surface.${id}`), "one learning skill per window");
    const records = chainTail(since).filter((x) => JSON.stringify(x).includes("ide.surface.invoke"));
    const seen = records.map((x) => `${x.details.target_id}:${x.details.trigger}`);
    for (const [k, act] of [["a", "explain"], ["b", "add"], ["c", "explain"]]) assert.ok(seen.includes(`${ids[k]}:${act}`), `audit names ${ids[k]}: ${seen}`);
    const runs = chainTail(since).filter((x) => x.event_type === "learning.skill_executed").map((x) => x.details.skill_id);
    for (const s of skills) assert.ok(runs.includes(s), `a learning run for ${s}: ${runs}`);
    assert.ok(!JSON.stringify(chainTail(since)).includes("What is alpha?"), "no input text in the audit chain");
    console.log(`[multi-e2e] three invokes, three prompts with only their own values, audit: ${seen.join(", ")}`);

    // closing one window leaves the others; its slot is free again and reused
    await host.close(ids.b);
    assert.ok(host.slots.indexOf(ids.b) < 0 && host.slots.indexOf(ids.c) >= 0 && host.tabs.has(ids.a), "B closed, A and C still open");
    const again = await host.open(ids.b, "slot");
    assert.strictEqual(again.slot, ob.slot, "the freed slot is reused");
    console.log("[multi-e2e] closing B left A and C open; B came back into the freed slot");
  } finally {
    // clean up: the three e2e windows leave the console again (nothing else was created)
    for (const pid of Object.values(ids)) {
      await host.close(pid).catch(() => {});
      await client._request("POST", `/v1/console/plugins/${pid}/disable`).catch(() => {});
      await client._request("DELETE", `/v1/console/plugins/${pid}`).catch((e) => console.log(`[multi-e2e] cleanup ${pid}: ${e.message}`));
    }
    const left = ((await client.ideSurfaces()).surfaces || []).filter((s) => s.plugin_id.startsWith("surface-e2e-"));
    assert.deepStrictEqual(left, [], "the e2e windows are gone again");
    // the chat view creates its empty chat lazily (after a reveal, while the run is already ending): wait until no create is in flight
    // and the view has its chat, then remove every chat this run made (the first live run left one "New Chat" behind without this)
    await waitFor(() => !ctl._creating && ctl.sid, 15000, "the chat view's own chat").catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    // only new AND empty chats: one the operator started meanwhile (it has turns) is never touched
    const created = (await client.listSessions()).filter((s) => !chatsBefore.has(s.sid) && (s.turns ?? s.turn_count ?? 0) === 0);
    for (const s of created) await client.deleteSession(s.sid);
    console.log(`[multi-e2e] chats created by this run and removed again: ${created.length}`);
    console.log("[multi-e2e] cleaned up: the e2e windows are uninstalled");
  }
  console.log("[multi-e2e] done");
}

module.exports = { run };
