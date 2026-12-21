// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=console-control, CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR) against the console
// CORVIN_URL names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Element control of console windows (ADR-2370; T-0677, T-0678), through the
// real IdeControl.handle(), the real ConsolePanels, the real console page with its injected console-control.js. The only stand-in is the
// PERSON's answer to VS Code's modal question (refused in test mode) - recorded, so every case proves whether a question came at all.
//
// Workflows' "New workflow" dialog: read (no question) -> press New (danger, asked) -> fill title and id (change, asked; the value is in the
// React page) -> press Cancel (asked). Never "Create" - nothing is created on the live console.
// Refused WITHOUT a question: an undeclared id, a declared element not on the page, a copy injected into the DOM (no React props), a
// sensitive panel (even when allowed to show), the console chat, a rating-worded id.
// Autonomy (T-0678): level fill fills without a question; level press presses a `safe` button without one and asks for an unmarked one; the
// absolute bounds above stay refused on the highest level.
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
async function inPage(route, fn) {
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
  return out.filter((x) => x !== null);
}

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  assert.ok(process.env.CORVIN_E2E_CDP_PORT && process.env.PLAYWRIGHT_DIR, "the page is read over CDP");
  const conf = () => vscode.workspace.getConfiguration("corvinos");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  await conf().update("ide.control", "ask", vscode.ConfigurationTarget.Global);
  await conf().update("ide.autonomy", "off", vscode.ConfigurationTarget.Global);
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "a connected chat");
  const cp = ctl.consolePanels;
  const ide = ctl.ideControl;
  const asked = [];
  let answer = true;
  ide.ask = async (tier, text, chatKey, opts) => { asked.push({ tier, text, opts: opts || {} }); return answer; };
  let n = 0;
  const call = (action, args, origin = "this_window") => ide.handle({ id: `c${++n}`, action, args }, ctl.sid, { origin });
  const P = "console:workflows";
  const titleInPage = async () => (await inPage("/console/app/workflows", () => { const e = document.getElementById("wf-title"); return e ? e.value : "(closed)"; }))[0];
  try {
    await waitFor(async () => (await cp.refresh()).length > 0, 20000, "the console's catalog");
    const wf = cp.catalog.find((p) => p.id === "workflows");
    assert.deepStrictEqual(wf.elements.map((e) => e.id).sort(), ["workflows.new", "workflows.new-cancel", "workflows.new-create", "workflows.new-id", "workflows.new-title"]);
    let r = await call("surface.open", { plugin: P });
    assert.ok(r.ok, JSON.stringify(r));
    await waitFor(async () => (await inPage("/console/app/workflows", () => !!document.querySelector('[data-ide-el="workflows.new"]')))[0], 40000, "the Workflows page with its marked button");

    // read: no question; the dialog's fields are declared but not on the page yet
    r = await call("surface.read", { plugin: P });
    assert.ok(r.ok && asked.length === 0, JSON.stringify(r));
    let rev = r.result.rev;
    const byId = Object.fromEntries(r.result.elements.map((e) => [e.id, e]));
    assert.ok(byId["workflows.new"].present && !byId["workflows.new-title"].present, JSON.stringify(byId));
    console.log(`[cc-e2e] read without a question: ${r.result.elements.map((e) => `${e.id}${e.present ? "" : " (not on the page)"}`).join(", ")}`);

    // press New (danger, asked), fill title + id (change, asked), press Cancel (asked)
    r = await call("surface.press", { plugin: P, action: "workflows.new", rev });
    assert.ok(r.ok && r.mode === "asked" && asked.at(-1).tier === "danger" && /Press "New workflow" in the console window "Workflows"/.test(asked.at(-1).text), `${JSON.stringify(r)} ${asked.at(-1) && asked.at(-1).text}`);
    await waitFor(async () => (await titleInPage()) !== "(closed)", 10000, "the dialog open");
    r = await call("surface.fill", { plugin: P, element: "workflows.new-title", value: "Corvin E2E digest", rev });
    assert.ok(r.ok && r.mode === "asked" && asked.at(-1).tier === "change" && asked.at(-1).text.includes("Corvin E2E digest"), JSON.stringify(r));
    assert.strictEqual(await titleInPage(), "Corvin E2E digest", "the value is in the React page");
    r = await call("surface.fill", { plugin: P, element: "workflows.new-id", value: "corvin_e2e_digest", rev });
    assert.ok(r.ok && r.result.value_after === "corvin_e2e_digest", JSON.stringify(r));
    answer = false;
    r = await call("surface.press", { plugin: P, action: "workflows.new-create", rev });
    assert.ok(!r.ok && /declined/.test(r.error) && asked.at(-1).tier === "danger", "Create is asked - and declined here, so nothing is created");
    // review finding 2: the press question shows every value the page holds
    assert.ok(/Workflow title: Corvin E2E digest/.test(asked.at(-1).text) && /Workflow ID: corvin_e2e_digest/.test(asked.at(-1).text), asked.at(-1).text);
    // review finding 4: the page changes while the question is open - the approved action does nothing
    const askBefore = ide.ask;
    ide.ask = async (tier, text, chatKey, opts) => {
      asked.push({ tier, text, opts: opts || {} });
      await inPage("/console/app/workflows", () => {
        const e = document.getElementById("wf-title");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(e, "typed by the person meanwhile");
        e.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      });
      return true;
    };
    r = await call("surface.press", { plugin: P, action: "workflows.new-cancel", rev });
    ide.ask = askBefore;
    assert.ok(!r.ok && /page changed since the question/.test(r.error), `an approval for an older page state does nothing: ${JSON.stringify(r)}`);
    assert.notStrictEqual(await titleInPage(), "(closed)", "the dialog is still open - Cancel was not pressed");
    console.log("[cc-e2e] press question lists the values (title, id); a change of the page during the question voids the approval");
    answer = true;
    r = await call("surface.press", { plugin: P, action: "workflows.new-cancel", rev });
    assert.ok(r.ok, JSON.stringify(r));
    await waitFor(async () => (await titleInPage()) === "(closed)", 10000, "the dialog closed");
    console.log(`[cc-e2e] asked: press New (danger), fill title + id (change; "Corvin E2E digest" in the React field), Create asked and declined, Cancel - ${asked.length} questions`);

    // refused WITHOUT a question
    const a0 = asked.length;
    await inPage("/console/app/workflows", () => {
      const b = document.createElement("button"); b.setAttribute("data-ide-el", "workflows.new-create"); b.textContent = "injected"; b.id = "corvin-e2e-injected";
      document.body.appendChild(b); return true;
    });
    await conf().update("consolePanels.allow", ["api-keys"], vscode.ConfigurationTarget.Global);
    await waitFor(() => cp.visible().panels.some((p) => p.id === "api-keys"), 10000, "API Keys shown after the allow");
    const cases = [
      ["an undeclared id", "surface.press", { plugin: P, action: "workflows.delete-all", rev }, /no declared button/],
      ["a declared element not on the page", "surface.fill", { plugin: P, element: "workflows.new-title", value: "x", rev }, /not on the page now/],
      ["a copy injected into the DOM", "surface.press", { plugin: P, action: "workflows.new-create", rev }, /did not render - refused/],
      ["a sensitive panel (shown after the allow)", "surface.read", { plugin: "console:api-keys" }, /sensitive panel: Corvin never operates it/, "sensitive"],
      ["the console chat", "surface.press", { plugin: "console:chat", action: "chat.send", rev }, /never operates the chat/, "chat_send"],
      ["a rating-worded button", "surface.press", { plugin: P, action: "workflows.rate-this", rev }, /never rates/, "rating"],
    ];
    for (const [label, action, args, re, bound] of cases) {
      r = await call(action, args);
      assert.ok(!r.ok && re.test(r.error) && asked.length === a0 && (!bound || (r.mode === "refused" && r.bound === bound)), `${label}: ${JSON.stringify(r)}`);
      console.log(`[cc-e2e] REFUSED without a question: ${label}${bound ? ` (bound ${bound})` : ""} - ${r.error.slice(0, 90)}`);
    }
    await conf().update("consolePanels.allow", [], vscode.ConfigurationTarget.Global);
    await inPage("/console/app/workflows", () => { const b = document.getElementById("corvin-e2e-injected"); if (b) b.remove(); return true; });

    // review finding 1: a frame EMBEDDED in the console page forges a request through the webview - the relay drops it (no secret)
    const before1 = await titleInPage();
    await inPage("/console/app/workflows", () => {
      window.__corvinAttackerAlive = false;
      window.addEventListener("message", (e) => { if (e.data === "attacker-alive") window.__corvinAttackerAlive = true; });
      const f = document.createElement("iframe");
      f.id = "corvin-e2e-attacker";
      f.setAttribute("sandbox", "allow-scripts");
      f.srcdoc = `<script>const q = { type: "corvin-ide-control", id: "forged1", op: "press", element: "workflows.new", route: "/app/workflows",
        elements: [{ id: "workflows.new", kind: "button", label: "New workflow", safe: true }] };
        parent.parent.postMessage(q, "*"); parent.parent.postMessage({ ...q, secret: "guessing-the-secret-0000" }, "*");
        parent.postMessage("attacker-alive", "*");<\/script>`;
      document.body.appendChild(f);
      return true;
    });
    await sleep(2500);
    const alive = (await inPage("/console/app/workflows", () => window.__corvinAttackerAlive === true))[0];
    assert.strictEqual(alive, true, "positive control: the attacker frame's script ran and could post messages");
    assert.strictEqual(await titleInPage(), before1, "the forged press did nothing - the dialog did not open");
    await inPage("/console/app/workflows", () => { const f = document.getElementById("corvin-e2e-attacker"); if (f) f.remove(); return true; });
    console.log("[cc-e2e] a frame inside the console page forged a press through the webview: dropped by the relay (no secret), nothing happened");

    // review finding 6: the window now shows another page (an in-page navigation) - every request is refused
    await inPage("/console/app/workflows", () => { history.pushState({}, "", "/console/app/forge"); return true; });
    r = await call("surface.read", { plugin: P });
    assert.ok(!r.ok && /another page now/.test(r.error), `another page in the window: ${JSON.stringify(r)}`);
    await inPage("/console/app/forge", () => { history.pushState({}, "", "/console/app/workflows"); return true; });
    console.log("[cc-e2e] the window showing another page (in-page navigation): refused");

    // T-0678: the autonomy levels on a console window
    await conf().update("ide.autonomy", "fill", vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("corvinos.autonomy.arm", 15);
    const b0 = asked.length;
    r = await call("surface.press", { plugin: P, action: "workflows.new", rev });
    assert.ok(r.ok && r.mode === "asked" && asked.length === b0 + 1, "level fill: a press is asked");
    await waitFor(async () => (await titleInPage()) !== "(closed)", 10000, "the dialog open");
    r = await call("surface.fill", { plugin: P, element: "workflows.new-title", value: "Unasked title", rev });
    assert.ok(r.ok && r.mode === "autonomous" && asked.length === b0 + 1, `level fill: a fill runs without a question ${JSON.stringify(r)}`);
    assert.strictEqual(await titleInPage(), "Unasked title");
    await conf().update("ide.autonomy", "press", vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("corvinos.autonomy.arm", 15);
    const b1 = asked.length;
    r = await call("surface.press", { plugin: P, action: "workflows.new-cancel", rev });
    assert.ok(r.ok && r.mode === "autonomous" && asked.length === b1, `level press: a safe button without a question ${JSON.stringify(r)}`);
    await waitFor(async () => (await titleInPage()) === "(closed)", 10000, "the dialog closed");
    r = await call("surface.press", { plugin: P, action: "workflows.new", rev });
    assert.ok(r.ok && r.mode === "autonomous", "New is marked safe");
    await waitFor(async () => (await titleInPage()) !== "(closed)", 10000, "the dialog open");
    r = await call("surface.fill", { plugin: P, element: "workflows.new-id", value: "corvin_e2e_unasked", rev });
    assert.ok(r.ok && r.mode === "autonomous", "fill is part of level press too");
    answer = false;
    r = await call("surface.press", { plugin: P, action: "workflows.new-create", rev });
    assert.ok(!r.ok && r.mode === "asked" && asked.length === b1 + 1, `level press: an unmarked button is asked (declined here) ${JSON.stringify(r)}`);
    answer = true;
    await call("surface.press", { plugin: P, action: "workflows.new-cancel", rev });
    const b2 = asked.length;
    await conf().update("consolePanels.allow", ["api-keys"], vscode.ConfigurationTarget.Global);
    await waitFor(() => cp.visible().panels.some((p) => p.id === "api-keys"), 10000, "API Keys shown");
    for (const [label, action, args, bound] of [["a sensitive panel", "surface.fill", { plugin: "console:api-keys", element: "api-keys.x", value: "x", rev }, "sensitive"],
      ["the console chat", "surface.fill", { plugin: "console:chat", element: "chat.input", value: "start the next task", rev }, "chat_send"],
      ["a rating-worded button", "surface.press", { plugin: P, action: "workflows.thumbs-up", rev }, "rating"]]) {
      if (!ctl.autonomy.state().armed) await vscode.commands.executeCommand("corvinos.autonomy.arm", 15);
      r = await call(action, args);
      assert.ok(!r.ok && r.mode === "refused" && r.bound === bound && asked.length === b2, `${label} on level press: ${JSON.stringify(r)}`);
    }
    console.log("[cc-e2e] autonomy: fill - fill unasked, press asked; press - safe buttons unasked, Create asked; sensitive panel, console chat, rating refused on the highest level");
  } finally {
    await vscode.commands.executeCommand("corvinos.autonomy.stop");
    await conf().update("ide.autonomy", undefined, vscode.ConfigurationTarget.Global).catch(() => {});
    await conf().update("consolePanels.allow", undefined, vscode.ConfigurationTarget.Global).catch(() => {});
    for (const o of [...cp.open.values()]) o.panel.dispose();
    await sleep(1000);
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const left = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[cc-e2e] cleanup: ${cp.open.size} console window(s), ${left.length} new chat(s) left`);
    assert.strictEqual(left.length + cp.open.size, 0, "everything this run made is gone again");
  }
  console.log("[cc-e2e] done");
}

module.exports = { run };
