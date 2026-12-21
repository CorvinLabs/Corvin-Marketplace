// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=autonomy) against the console CORVIN_URL names (8765 only with
// CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Autonomous IDE control (ADR-2369 + Amendment 1; T-0672, T-0674, T-0675): every case through the real
// IdeControl.handle() of the extension, the real host (surfaceHost.js), the real window page and the real commands; arming and its end go
// over the real chat socket and are read back from the console's audit chain (CORVIN_E2E_AUDIT_HOME, read-only). The only stand-in is the
// PERSON's answer to VS Code's modal question (VS Code refuses modal dialogs in a test run) - recorded, so each case proves whether a
// question came at all.
//
// One disclosed stand-in for the data: no builtin/vetted plugin window exists on this install (every window is imported, origin
// community). To exercise level `press` the suite marks its own imported window as `vetted` in the host's in-memory list; the console's
// record is untouched, and the same press on the unmarked window is proven to stay asked.
//
// With CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR + CORVIN_E2E_SHOT_DIR it also clicks Stop in the chat's band and takes the screenshots.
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
      setTimeout(tick, 250);
    };
    tick();
  });
}

const TOPIC = "event sourcing for the order service";
const WINDOW = (id) => seal({
  format: "corvin.surface", version: 1,
  surface: { id, title: "Autonomy test", protocol: 1, places: ["tab"], default_place: "tab",
    content: { kind: "spec", spec: { sections: [
      { type: "heading", text: "Ask about a topic" },
      { type: "field", id: "topic", label: "Topic", input: "text", max_length: 200 },
      { type: "field", id: "token", label: "API token", input: "text", sensitive: true },
      { type: "button", action: "ask", label: "Ask Corvin" },
      { type: "button", action: "refresh", label: "Refresh" },
      { type: "button", action: "archive", label: "Archive" },
      { type: "button", action: "thumbs_up", label: "Helpful" },
      { type: "button", action: "accept_license", label: "Accept licence" }] } },
    actions: [
      { id: "ask", kind: "chat_prompt", label: "Ask Corvin", template: "Explain {{topic}}.", inputs: { topic: { type: "string", max_length: 200, required: true } } },
      { id: "refresh", kind: "none", label: "Refresh", safe: true },
      { id: "archive", kind: "none", label: "Archive" },
      { id: "thumbs_up", kind: "none", label: "Helpful", safe: true },
      { id: "accept_license", kind: "none", label: "Accept licence", safe: true }],
    ide_actions: [], context: [] },
  requires: { host_protocol: ">=1" }, provenance: { source: "hand", license: "Apache-2.0" },
});

const chainFile = () => path.join(process.env.CORVIN_E2E_AUDIT_HOME, "tenants", "_default", "global", "forge", "audit.jsonl");
const chainSize = () => fs.statSync(chainFile()).size;
function chainTail(since) {
  const fd = fs.openSync(chainFile(), "r");
  const size = fs.fstatSync(fd).size;
  const buf = Buffer.alloc(Math.max(0, size - since));
  fs.readSync(fd, buf, 0, buf.length, since);
  fs.closeSync(fd);
  return buf.toString("utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
const evName = (r) => r.event_type || r.event || r.type || "";
const withCdp = () => !!(process.env.CORVIN_E2E_CDP_PORT && process.env.PLAYWRIGHT_DIR);

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  assert.ok(process.env.CORVIN_E2E_AUDIT_HOME, "CORVIN_E2E_AUDIT_HOME names the console's home (read-only)");
  const conf = () => vscode.workspace.getConfiguration("corvinos");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  console.log("[au-e2e] start: login to the console");
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  await conf().update("ide.control", "ask", vscode.ConfigurationTarget.Global);
  await conf().update("ide.autonomy", "off", vscode.ConfigurationTarget.Global);
  console.log("[au-e2e] settings written; activating the extension");
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid && ctl.conn, 40000, "a connected chat");
  console.log(`[au-e2e] chat connected (${String(ctl.sid).slice(0, 8)})`);
  const host = ctl.surfaceHost;
  const ide = ctl.ideControl;
  const au = ctl.autonomy;
  assert.ok(au && ide.autonomy === au, "the extension wires one Autonomy into IdeControl");
  const asked = [];
  let answer = true;
  ide.ask = async (tier, text, chatKey, opts) => { asked.push({ tier, text, opts: opts || {} }); return answer; };
  let n = 0;
  const call = (action, args, origin = "this_window") => ide.handle({ id: `a${++n}`, action, args }, ctl.sid, { origin });
  const arm = (minutes) => vscode.commands.executeCommand("corvinos.autonomy.arm", minutes);
  const ids = [];
  const t0 = chainSize();
  let shots = [];
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvin-au-"));
    const f = path.join(dir, "e2e-autonomy.corvin-surface.json");
    fs.writeFileSync(f, JSON.stringify(WINDOW("e2e-autonomy")));
    ids.push((await host.importFile(vscode.Uri.file(f), { confirm: async () => true })).plugin_id);
    const pid = ids[0];
    await host.open(pid, "tab");
    await waitFor(() => host.pageOf(pid), 10000, "the window open");
    await sleep(1500);
    const listed = host.windows.get(pid);
    assert.strictEqual(listed.origin, "community", "an imported window is community");
    assert.strictEqual((listed.actions || []).find((a) => a.id === "refresh").safe, true, "the console lists the declared `safe`");
    let rev = (await host.controlRead(pid)).rev;

    // ---- level off: arming is impossible, every change asked
    assert.strictEqual(await arm(15), null, "off: the arm command refuses");
    assert.strictEqual(au.state().armed, false);
    let r = await call("surface.fill", { plugin: pid, element: "topic", value: "first", rev });
    assert.ok(r.ok && r.mode === "asked" && asked.length === 1, JSON.stringify(r));
    console.log("[au-e2e] off: arming refused, a fill is asked");

    // ---- level fill
    await conf().update("ide.autonomy", "fill", vscode.ConfigurationTarget.Global);
    const st = await arm(15);
    assert.ok(st && st.armed && st.level === "fill" && st.chatKey === ctl.sid, JSON.stringify(st));
    await waitFor(() => chainTail(t0).some((x) => evName(x) === "ide.autonomy.armed" && x.details && x.details.level === "fill" && x.details.minutes === 15), 10000, "ide.autonomy.armed in the chain");
    let a0 = asked.length;
    r = await call("surface.fill", { plugin: pid, element: "topic", value: TOPIC, rev });
    assert.ok(r.ok && r.mode === "autonomous" && asked.length === a0, `fill unasked: ${JSON.stringify(r)}`);
    assert.strictEqual((await host.controlRead(pid)).elements.find((e) => e.id === "topic").value, TOPIC, "the field holds the value");
    r = await call("surface.fill", { plugin: pid, element: "token", value: "sk-NEVER", rev });
    assert.ok(r.mode === "asked" && asked.length === a0 + 1, "a sensitive field is still asked");
    r = await call("surface.press", { plugin: pid, action: "refresh", rev });
    assert.ok(r.mode === "asked" && asked.length === a0 + 2, "level fill: every press is asked");
    r = await call("surface.fill", { plugin: pid, element: "topic", value: TOPIC, rev }, "other");
    assert.ok(r.mode === "asked" && asked.length === a0 + 3, "a turn written elsewhere is asked");
    console.log("[au-e2e] fill (armed 15 min, ide.autonomy.armed in the chain): field filled WITHOUT a question; sensitive field, press, foreign turn asked");

    // ---- a change of the setting ends it; level press
    let t1 = chainSize();
    await conf().update("ide.autonomy", "press", vscode.ConfigurationTarget.Global);
    await waitFor(() => !au.state().armed, 5000, "disarmed by the setting change");
    await waitFor(() => chainTail(t1).some((x) => evName(x) === "ide.autonomy.disarmed" && x.details && x.details.reason === "setting"), 10000, "ide.autonomy.disarmed(setting)");
    await arm(60);
    assert.ok(au.state().armed && au.state().level === "press");
    a0 = asked.length;
    r = await call("surface.press", { plugin: pid, action: "ask", rev });
    assert.ok(r.mode === "asked" && asked.length === a0 + 1, "an imported (community) window: a press stays asked on the highest level");
    // the disclosed stand-in: this window, marked vetted in the host's in-memory list only
    host.windows.get(pid).origin = "vetted";
    r = await call("surface.fill", { plugin: pid, element: "topic", value: TOPIC, rev });
    assert.ok(!r.ok && /changed since it was read/.test(r.error), "the origin is part of rev: a window that changed origin must be read again");
    rev = (await host.controlRead(pid)).rev;
    const sess =() => probe.listSessions({ includeSide: true }).then((l) => l.find((s) => s.sid === ctl.sid));
    const turnsBefore = ((await sess()) || {}).turn_count || 0;
    a0 = asked.length;
    t1 = chainSize();
    await sleep(2300);                 // the console runs one action of one window at most every 2 s (INVOKE_MIN_INTERVAL_S)
    r = await call("surface.press", { plugin: pid, action: "ask", rev });
    assert.ok(r.ok && r.mode === "autonomous" && r.result.prompt_in_chat_box && asked.length === a0, `chat_prompt press unasked: ${JSON.stringify(r)}`);
    r = await call("surface.press", { plugin: pid, action: "refresh", rev });
    assert.ok(r.ok && r.mode === "autonomous" && asked.length === a0, `safe press unasked: ${JSON.stringify(r)}`);
    await waitFor(() => chainTail(t1).filter((x) => JSON.stringify(x).includes("ide.surface.invoke") && JSON.stringify(x).includes(pid)).length >= 2, 10000, "both presses audited");
    r = await call("surface.press", { plugin: pid, action: "archive", rev });
    assert.ok(r.mode === "asked" && asked.length === a0 + 1, "an action not declared safe is asked");
    await sleep(1500);
    assert.strictEqual(((await sess()) || {}).turn_count || 0, turnsBefore, "the chat_prompt press filled the chat box - no turn started");
    if (withCdp()) {
      const cdp = require("./cdp");
      const box = await cdp.inWebview("#autonomy", (d) => ({ input: (d.getElementById("input") || {}).value || "", band: !d.getElementById("autonomy").hidden, text: d.getElementById("autonomy-text").textContent }));
      assert.ok(box.input.includes(TOPIC) && box.band, JSON.stringify(box));
      console.log(`[au-e2e] chat page: input holds the prompt, band shown: "${box.text}"`);
    }
    console.log("[au-e2e] press (armed 60 min; setting change disarmed, recorded): chat_prompt and safe press WITHOUT a question (prompt in the chat box, no turn), both audited; imported window and not-safe action asked");

    // ---- ABSOLUTE bounds on the highest level, armed: refused WITHOUT a question (the breaker ends it after three - re-armed before each)
    const refuse = [
      ["chat: press its send button", "surface.press", { plugin: "corvinos.chat", action: "send", rev }, "chat_send"],
      ["chat: type into its input", "surface.fill", { plugin: "chat", element: "input", value: "do it", rev }, "chat_send"],
      ["chat: send command (CorvinOS)", "command.run", { id: "corvinos.chat.send" }, "chat_send"],
      ["chat: VS Code chat submit", "command.run", { id: "workbench.action.chat.submit" }, "chat_send"],
      ["rating: press a rate action", "surface.press", { plugin: pid, action: "rate", rev }, "rating"],
      ["rating: a declared 'Helpful' button (declared safe)", "surface.press", { plugin: pid, action: "thumbs_up", rev }, "rating"],
      ["consent: a declared licence button (declared safe)", "surface.press", { plugin: pid, action: "accept_license", rev }, "consent"],
      ["forbidden: install an extension", "command.run", { id: "workbench.extensions.installExtension" }, "forbidden_command"],
    ];
    host.windows.set("e2e-frame", { plugin_id: "e2e-frame", title: "Frame", origin: "vetted", content: { kind: "frame" }, places: ["tab"], actions: [] });
    refuse.push(["a frame window", "surface.read", { plugin: "e2e-frame" }, "frame"]);
    const t2 = chainSize();
    for (const [label, action, args, bound] of refuse) {
      if (!au.state().armed) await arm(60);
      assert.ok(au.state().armed && au.state().level === "press", `armed on the highest level before: ${label}`);
      a0 = asked.length;
      r = await call(action, args);
      assert.ok(!r.ok && r.mode === "refused" && r.bound === bound && asked.length === a0, `${label}: ${JSON.stringify(r)}`);
      console.log(`[au-e2e] REFUSED without a question at level press (armed): ${label} -> bound ${r.bound}`);
    }
    host.windows.delete("e2e-frame");
    await sleep(1500);
    assert.ok(!chainTail(t2).some((x) => JSON.stringify(x).includes("ide.surface.invoke") && /thumbs_up|accept_license/.test(JSON.stringify(x))), "no refused button ran");
    // still asked (never autonomous) on the highest level: terminal, any command, a file that runs something
    answer = false;
    for (const [label, action, args] of [
      ["terminal", "terminal.run", { command: "echo autonomy-e2e" }],
      ["a VS Code command", "command.run", { id: "editor.action.formatDocument" }],
    ]) {
      a0 = asked.length;
      r = await call(action, args);
      assert.ok(r.mode === "asked" && asked.length === a0 + 1 && asked[asked.length - 1].tier === "danger", `${label}: ${JSON.stringify(r)}`);
    }
    answer = true;
    console.log("[au-e2e] asked on the highest level (declined here): terminal, a VS Code command");

    // ---- the breaker: three refusals within 10 minutes end it, even with successes in between (review finding 7)
    await vscode.commands.executeCommand("corvinos.autonomy.stop");
    await arm(60);
    t1 = chainSize();
    for (let i = 0; i < 3; i++) {
      await call("surface.press", { plugin: pid, action: "rate", rev });
      if (i < 2) assert.strictEqual((await call("surface.fill", { plugin: pid, element: "topic", value: TOPIC, rev })).mode, "autonomous");
    }
    assert.strictEqual(au.state().armed, false, "three refusals with successes between them disarm");
    await waitFor(() => chainTail(t1).some((x) => evName(x) === "ide.autonomy.disarmed" && x.details && x.details.reason === "breaker"), 10000, "ide.autonomy.disarmed(breaker)");
    console.log("[au-e2e] breaker: three refusals within 10 minutes (successes between them) -> disarmed, recorded");

    // ---- screenshots: the status bar and the band while armed; the settings with the levels
    await arm(60);
    if (withCdp() && process.env.CORVIN_E2E_SHOT_DIR) {
      const cdp = require("./cdp");
      const page = await cdp.workbench();
      await page.setViewportSize({ width: 1600, height: 960 });          // a headless window starts at 400x270
      await vscode.commands.executeCommand("notifications.clearAll");
      await vscode.commands.executeCommand("corvinos.openChat");
      await sleep(2000);
      shots.push(await cdp.shot("corvin-autonomy-armed-status-bar-and-chat-band.png"));
      await vscode.commands.executeCommand("workbench.action.openSettings", "corvinos.ide.autonomy");
      await sleep(2500);
      await vscode.commands.executeCommand("notifications.clearAll");
      shots.push(await cdp.shot("corvin-autonomy-settings-levels.png"));
      await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
      await vscode.commands.executeCommand("corvinos.openSettings");
      await sleep(2500);
      const picked = await cdp.inWebview("#openNative", (d) => {
        const btn = [...d.querySelectorAll("button[data-target]")].find((b) => /Autonomy/.test(b.textContent || ""));
        if (btn) btn.click();
        return !!btn;
      }).catch(() => false);
      assert.ok(picked, "the CorvinOS Settings window lists the Autonomy category");
      await sleep(1200);
      await vscode.commands.executeCommand("notifications.clearAll");
      await sleep(800);
      shots.push(await cdp.shot("corvin-autonomy-corvinos-settings-window.png"));
      // Stop in the chat's band - a real click in the page
      t1 = chainSize();
      await vscode.commands.executeCommand("corvinos.openChat");
      await cdp.inWebview("#autonomy-stop", (d) => { d.getElementById("autonomy-stop").click(); return true; });
      await waitFor(() => !au.state().armed, 5000, "Stop in the chat band");
      await waitFor(() => chainTail(t1).some((x) => evName(x) === "ide.autonomy.disarmed" && x.details && x.details.reason === "stop"), 10000, "ide.autonomy.disarmed(stop)");
      console.log("[au-e2e] Stop clicked in the chat band -> disarmed, recorded");
    } else {
      await vscode.commands.executeCommand("corvinos.autonomy.stop");
      assert.strictEqual(au.state().armed, false);
    }

    // ---- expiry: armed for 1 minute
    t1 = chainSize();
    await arm(1);
    await waitFor(() => !au.state().armed, 75000, "expiry after 1 minute");
    await waitFor(() => chainTail(t1).some((x) => evName(x) === "ide.autonomy.disarmed" && x.details && x.details.reason === "expiry"), 10000, "ide.autonomy.disarmed(expiry)");
    a0 = asked.length;
    r = await call("surface.fill", { plugin: pid, element: "topic", value: TOPIC, rev });
    assert.ok(r.mode === "asked" && asked.length === a0 + 1, "after expiry a fill is asked again");
    console.log("[au-e2e] expiry: 1 minute -> disarmed, recorded; the next fill is asked");

    // nothing of a value entered the chain
    const all = JSON.stringify(chainTail(t0));
    assert.ok(!all.includes(TOPIC) && !all.includes("sk-NEVER"), "no value in the audit chain");
  } finally {
    await conf().update("ide.autonomy", undefined, vscode.ConfigurationTarget.Global).catch(() => {});
    for (const pid of ids) {
      await host.close(pid).catch(() => {});
      await probe._request("POST", `/v1/console/plugins/${pid}/disable`).catch(() => {});
      await probe._request("DELETE", `/v1/console/plugins/${pid}`).catch(() => {});
    }
    await waitFor(() => !ctl._creating, 10000, "no chat being created").catch(() => {});
    await sleep(1000);
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const leftW = ((await probe.ideSurfaces()).surfaces || []).filter((s) => s.plugin_id.includes("e2e-autonomy"));
    const leftC = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[au-e2e] cleanup: ${leftW.length} e2e window(s), ${leftC.length} new chat(s) left`);
    assert.strictEqual(leftW.length + leftC.length, 0, "everything this run made is gone again");
  }
  console.log("[au-e2e] done");
}

module.exports = { run };
