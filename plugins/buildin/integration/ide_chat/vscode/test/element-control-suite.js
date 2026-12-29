// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=element-control) against the console CORVIN_URL names (8765 only with
// CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Element control of plugin windows (ADR-2367; T-0664, T-0666), every case through the real
// IdeControl.handle() of the extension, the real host (surfaceHost.js) and the real window page: the only stand-in is the PERSON's
// answer to VS Code's modal question (VS Code refuses modal dialogs in a test run) - recorded, so each case also proves WHAT was asked.
// The whole chain with a real corvin-ide call from a real turn and the real dialog is test/ui-element-control.mjs.
//
// Read without a question; fill asked (change) and only applied after yes; a decline, a stale rev, an excluded element, an invalid
// value refused - the last three before any question; a sensitive field never read back; press asked as danger with every value
// shown and run exactly like a click (prompt in the chat box, ide.surface.invoke audited); the rating, the chat, a frame window, a
// window its author excluded and a closed window are refused; the sketch tool: get, load (validated), clear, undo.
// Cleanup: the windows it imported are uninstalled, the empty chat of the first connect removed.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const assert = require("assert");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
function seal(doc) { const b = { ...doc }; delete b.integrity; b.integrity = { sha256: crypto.createHash("sha256").update(canonical(b), "utf8").digest("hex") }; return b; }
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

const TOPIC = "event sourcing for the order service";
const TOKEN = "sk-live-NEVER-LEAVES-7731";
const WINDOW = (id, extra = {}) => seal({
  format: "corvin.surface", version: 1,
  surface: { id, title: "Control test", protocol: 1, places: ["tab"], default_place: "tab",
    content: { kind: "spec", spec: { sections: [
      { type: "heading", text: "Ask about a topic" },
      { type: "field", id: "topic", label: "Topic", input: "text", max_length: 200 },
      { type: "field", id: "mode", label: "Depth", input: "select", options: ["short", "deep"] },
      { type: "field", id: "token", label: "API token", input: "text", sensitive: true },
      { type: "field", id: "locked", label: "Reviewer note", input: "text", agent: false },
      { type: "tool", tool: "sketch", id: "board", label: "Sketch" },
      { type: "button", action: "ask", label: "Ask Corvin" },
      { type: "button", action: "archive", label: "Archive", agent: false }] } },
    actions: [
      { id: "ask", kind: "chat_prompt", label: "Ask Corvin", template: "Explain {{topic}} ({{mode}}).",
        inputs: { topic: { type: "string", max_length: 200, required: true }, mode: { type: "string", max_length: 10 } } },
      { id: "archive", kind: "none", label: "Archive" }],
    ide_actions: [], context: [], ...extra },
  requires: { host_protocol: ">=1", tools: [{ name: "sketch", version: ">=2" }] }, provenance: { source: "hand", license: "Apache-2.0" },
});
const DRAWING = { format: "corvin.drawing", version: 1, width: 960, height: 600, background: "#ffffff",
  strokes: [{ id: "a1", tool: "rect", color: "#1f6feb", width: 2, points: [[120, 120], [360, 300]] },
    { id: "a2", tool: "arrow", color: "#d1242f", width: 2, points: [[360, 210], [600, 210]] },
    { id: "a3", tool: "text", color: "#24292f", width: 6, points: [[620, 200]], text: "events" }] };

function chainTail(since) {
  const p = path.join(process.env.CORVIN_E2E_AUDIT_HOME, "tenants", "_default", "global", "forge", "audit.jsonl");
  const fd = fs.openSync(p, "r");
  const size = fs.fstatSync(fd).size;
  const buf = Buffer.alloc(Math.max(0, size - since));
  fs.readSync(fd, buf, 0, buf.length, since);
  fs.closeSync(fd);
  return buf.toString("utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
const chainSize = () => fs.statSync(path.join(process.env.CORVIN_E2E_AUDIT_HOME, "tenants", "_default", "global", "forge", "audit.jsonl")).size;

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  assert.ok(process.env.CORVIN_E2E_AUDIT_HOME, "CORVIN_E2E_AUDIT_HOME names the console's home (read-only)");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  await vscode.workspace.getConfiguration("corvinos").update("ide.control", "ask", vscode.ConfigurationTarget.Global);
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid && ctl.conn, 40000, "a connected chat");
  const host = ctl.surfaceHost;
  const ide = ctl.ideControl;
  // the person: every question is recorded, the answer is what the case needs
  const asked = [];
  let answer = true;
  ide.ask = async (tier, text, chatKey, opts) => { asked.push({ tier, text, opts: opts || {} }); return answer; };
  let n = 0;
  const call = (action, args) => ide.handle({ id: `t${++n}`, action, args }, ctl.sid);
  const ids = [];
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvin-ec-"));
    for (const [id, extra] of [["e2e-control", {}], ["e2e-control-off", { agent_control: false }]]) {
      const f = path.join(dir, `${id}.corvin-surface.json`);
      fs.writeFileSync(f, JSON.stringify(WINDOW(id, extra)));
      ids.push((await host.importFile(vscode.Uri.file(f), { confirm: async () => true })).plugin_id);
    }
    const [pid, offPid] = ids;
    await host.open(pid, "tab");
    await host.open(offPid, "tab");
    await waitFor(() => host.pageOf(pid), 10000, "the window open");
    await sleep(1500);

    // read: no question; the sensitive field is never read back; excluded elements are listed as not controllable
    let r = await call("surface.read", { plugin: pid });
    assert.ok(r.ok, JSON.stringify(r));
    const els = r.result.elements;
    const byId = Object.fromEntries(els.map((e) => [e.id || `action:${e.action}`, e]));
    assert.strictEqual(asked.length, 0, "reading asks nothing");
    assert.ok(!("value" in byId.token) && byId.token.filled === false && byId.token.sensitive, "a sensitive field is never read back");
    assert.strictEqual(byId.locked.controllable, false);
    assert.strictEqual(byId["action:archive"].controllable, false);
    assert.deepStrictEqual(byId.board.ops.map((o) => o.op), ["get", "load", "clear", "undo"]);
    const rev = r.result.rev;
    console.log(`[ec-e2e] read: ${els.map((e) => `${e.type}:${e.id || e.action}${e.controllable ? "" : "(locked)"}`).join(", ")}; rev ${rev}; no question`);

    // with corvinos.ide.control = view: reading yes, changing no
    await vscode.workspace.getConfiguration("corvinos").update("ide.control", "view", vscode.ConfigurationTarget.Global);
    r = await call("surface.fill", { plugin: pid, element: "topic", value: "x", rev });
    assert.ok(!r.ok && /need the setting corvinos.ide.control = "ask"/.test(r.error), JSON.stringify(r));
    await vscode.workspace.getConfiguration("corvinos").update("ide.control", "ask", vscode.ConfigurationTarget.Global);

    // fill: asked as change, community window -> no "for this chat"; the value is in the question; applied only after yes
    answer = false;
    r = await call("surface.fill", { plugin: pid, element: "topic", value: TOPIC, rev });
    assert.ok(!r.ok && /declined/.test(r.error));
    assert.strictEqual((await host.controlRead(pid)).elements.find((e) => e.id === "topic").value, "", "declined: the field is unchanged");
    answer = true;
    r = await call("surface.fill", { plugin: pid, element: "topic", value: TOPIC, rev });
    assert.ok(r.ok && r.result.value_after === TOPIC, JSON.stringify(r));
    const q = asked[asked.length - 1];
    assert.strictEqual(q.tier, "change");
    assert.strictEqual(q.opts.noGrant, true, "a community window is asked every time");
    assert.ok(q.text.includes(TOPIC) && q.text.includes('"Topic"') && q.text.includes('"Control test"'), q.text);
    assert.strictEqual((await host.controlRead(pid)).elements.find((e) => e.id === "topic").value, TOPIC, "the field holds the value");
    console.log(`[ec-e2e] fill: declined -> unchanged; allowed -> "${TOPIC}" in the field; question (change, every time): ${q.text.split("\n")[0]}`);

    // refused BEFORE any question
    const n0 = asked.length;
    for (const [args, re] of [
      [{ element: "topic", value: "y", rev: "stale" }, /changed since it was read/],
      [{ element: "locked", value: "y", rev }, /not open to Corvin/],
      [{ element: "mode", value: "huge", rev }, /one of: short, deep/],
      [{ element: "input", value: "y", rev }, /no field "input"/],
    ]) {
      r = await call("surface.fill", { plugin: pid, ...args });
      assert.ok(!r.ok && re.test(r.error), `${JSON.stringify(args)} -> ${JSON.stringify(r)}`);
    }
    assert.strictEqual(asked.length, n0, "nothing that cannot run is put to the person");
    r = await call("surface.fill", { plugin: pid, element: "mode", value: "deep", rev });
    assert.ok(r.ok && r.result.value_after === "deep");
    r = await call("surface.fill", { plugin: pid, element: "token", value: TOKEN, rev });
    assert.ok(r.ok && r.result.filled === true && !("value_after" in r.result), `a sensitive field is filled but not read back: ${JSON.stringify(r)}`);
    assert.ok(!JSON.stringify(await host.controlRead(pid)).includes(TOKEN), "the token is never read back");
    console.log("[ec-e2e] refused before asking: stale rev, agent:false field, value outside the options, an undeclared element; sensitive field written, never read back");

    // press: danger, asked every time with every value; runs exactly like a click
    const since = chainSize();
    r = await call("surface.press", { plugin: pid, action: "ask", rev });
    assert.ok(r.ok && r.result.kind === "chat_prompt" && r.result.prompt_in_chat_box, JSON.stringify(r));
    const pq = asked[asked.length - 1];
    assert.strictEqual(pq.tier, "danger");
    assert.strictEqual(pq.opts.noGrant, true);
    assert.ok(pq.text.includes(TOPIC) && pq.text.includes("deep") && /sensitive field - its value is sent, not shown/.test(pq.text) && !pq.text.includes(TOKEN), pq.text);
    await waitFor(() => chainTail(since).some((x) => JSON.stringify(x).includes("ide.surface.invoke") && JSON.stringify(x).includes(pid)), 10000, "the invoke audited");
    assert.ok(!JSON.stringify(chainTail(since)).includes(TOPIC) && !JSON.stringify(chainTail(since)).includes(TOKEN), "no value in the audit chain");
    console.log(`[ec-e2e] press: asked as danger with all values (token hidden), ran like a click, prompt in the chat box, ide.surface.invoke audited, no value in the chain`);

    // never: an excluded button, the rating, the chat's send, a frame window, a window excluded by its author, a closed window
    const n1 = asked.length;
    for (const [action, args, re] of [
      ["surface.press", { plugin: pid, action: "archive", rev }, /not open to Corvin/],
      ["surface.press", { plugin: pid, action: "rate", rev }, /no button for the action "rate"/],
      ["surface.press", { plugin: "corvinos.chat", action: "send", rev }, /no plugin window/],
      ["surface.fill", { plugin: "corvinos.chat", element: "input", value: "hi", rev }, /no plugin window/],
      ["surface.read", { plugin: offPid }, /not open to Corvin \(its author excluded it\)/],
    ]) {
      r = await call(action, args);
      assert.ok(!r.ok && re.test(r.error), `${action} ${JSON.stringify(args)} -> ${JSON.stringify(r)}`);
    }
    host.windows.set("e2e-frame", { plugin_id: "e2e-frame", title: "Frame", origin: "vetted", content: { kind: "frame" }, places: ["tab"] });
    r = await call("surface.read", { plugin: "e2e-frame" });
    assert.ok(!r.ok && /a frame window cannot be controlled/.test(r.error), JSON.stringify(r));
    host.windows.delete("e2e-frame");
    assert.strictEqual(asked.length, n1, "none of these reached a question");
    console.log("[ec-e2e] refused: agent:false button, the rating, the chat (send/input), a frame window, a window with agent_control:false");

    // the sketch tool (T-0666)
    r = await call("surface.tool", { plugin: pid, element: "board", op: "get", rev });
    assert.ok(r.ok && r.result.result.drawing.format === "corvin.drawing", JSON.stringify(r));
    const n2 = asked.length;
    r = await call("surface.tool", { plugin: pid, element: "board", op: "load", args: { drawing: { format: "corvin.drawing", strokes: "no" } }, rev });
    assert.ok(!r.ok && /not a valid corvin.drawing/.test(r.error) && asked.length === n2, "an invalid drawing is refused before the question");
    r = await call("surface.tool", { plugin: pid, element: "board", op: "load", args: { drawing: DRAWING }, rev });
    assert.ok(r.ok && r.result.result.strokes === 3, JSON.stringify(r));
    assert.ok(/load a drawing \(960x600, 3 strokes\)/.test(asked[asked.length - 1].text) && asked[asked.length - 1].tier === "change");
    answer = false;
    r = await call("surface.tool", { plugin: pid, element: "board", op: "clear", rev });
    assert.ok(!r.ok);
    answer = true;
    r = await call("surface.tool", { plugin: pid, element: "board", op: "get", rev });
    assert.strictEqual(r.result.result.drawing.strokes.length, 3, "declined clear: the drawing is unchanged");
    r = await call("surface.tool", { plugin: pid, element: "board", op: "undo", rev });
    assert.ok(r.ok && r.result.result.strokes === 2);
    console.log("[ec-e2e] sketch: get without a question; invalid drawing refused before asking; load (3 strokes) asked; clear declined -> unchanged; undo -> 2 strokes");

    // a closed window cannot be operated
    await host.close(pid);
    r = await call("surface.read", { plugin: pid });
    assert.ok(!r.ok && /is not open: surface.open it first/.test(r.error), JSON.stringify(r));
    console.log("[ec-e2e] closed window refused");
  } finally {
    for (const pid of ids) {
      await host.close(pid).catch(() => {});
      await probe._request("POST", `/v1/console/plugins/${pid}/disable`).catch(() => {});
      await probe._request("DELETE", `/v1/console/plugins/${pid}`).catch(() => {});
    }
    await waitFor(() => !ctl._creating, 10000, "no chat being created").catch(() => {});
    await sleep(1000);
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const leftW = ((await probe.ideSurfaces()).surfaces || []).filter((s) => s.plugin_id.startsWith("surface-e2e-"));
    const leftC = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[ec-e2e] cleanup: ${leftW.length} e2e window(s), ${leftC.length} new chat(s) left`);
    assert.strictEqual(leftW.length + leftC.length, 0, "everything this run made is gone again");
  }
  console.log("[ec-e2e] done");
}

module.exports = { run };
