// The whole chain of element control (ADR-2367), nothing stood in: a normal VS Code (not test mode - VS Code shows its real question)
// with this extension in development mode, connected to the console CORVIN_URL names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1);
// a real chat turn of that console, whose model calls the real corvin-ide tool (ide_run) -> POST /ide/act -> the chat socket -> this
// IDE; the person's answers are clicks on VS Code's own dialog over the DevTools protocol.
//
//   read (no question) -> fill "Topic" (question with the full value, "Allow once") -> press "Ask Corvin" (danger question with every
//   value) -> sketch load (question) -> the rating, the chat's input and a frame are refused without a question.
// Checked: the dialogs' text, the field's value in the window page, the prompt in the chat's input box (not sent), the console's audit
// chain (ide.action with plugin/element, ide.surface.invoke; the typed value nowhere). Screenshots into CORVIN_E2E_SHOT_DIR.
// Cleanup: the window is uninstalled, the chat this run used deleted.
//
// Usage: CORVIN_URL=http://127.0.0.1:8765 CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 CORVIN_E2E_AUDIT_HOME=<console's CORVIN_HOME> \
//        PLAYWRIGHT_DIR=... VSCODE_BIN=... [CORVIN_E2E_SHOT_DIR=...] node test/ui-element-control.mjs
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const target = require(path.join(here, "..", "..", "tests", "live-console.cjs")).liveConsoleTarget();
if (!target.base) { console.error(`[ui-ec] ${target.refused || target.skip}`); process.exit(target.refused ? 2 : 0); }
const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_DIR, "node_modules", "x.js"))("playwright");
const { CorvinClient } = await import(path.join(here, "..", "..", "shared", "client", "corvin-client.mjs"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.CORVIN_E2E_SHOT_DIR || null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const CHAIN = path.join(process.env.CORVIN_E2E_AUDIT_HOME, "tenants", "_default", "global", "forge", "audit.jsonl");
const PID = "surface-e2e-control";
const TOPIC = "event sourcing for the order service";

const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v);
const doc = {
  format: "corvin.surface", version: 1,
  surface: { id: "e2e-control", title: "Control test", protocol: 1, places: ["tab"], default_place: "tab",
    content: { kind: "spec", spec: { sections: [
      { type: "heading", text: "Ask about a topic" },
      { type: "field", id: "topic", label: "Topic", input: "text", max_length: 200 },
      { type: "field", id: "mode", label: "Depth", input: "select", options: ["short", "deep"] },
      { type: "field", id: "token", label: "API token", input: "text", sensitive: true },
      { type: "tool", tool: "sketch", id: "board", label: "Sketch" },
      { type: "button", action: "ask", label: "Ask Corvin" }] } },
    actions: [{ id: "ask", kind: "chat_prompt", label: "Ask Corvin", template: "Explain {{topic}} ({{mode}}).",
      inputs: { topic: { type: "string", max_length: 200, required: true }, mode: { type: "string", max_length: 10 } } }],
    ide_actions: [], context: [] },
  requires: { host_protocol: ">=1", tools: [{ name: "sketch", version: ">=2" }] }, provenance: { source: "hand", license: "Apache-2.0" },
};
doc.integrity = { sha256: createHash("sha256").update(canonical(doc), "utf8").digest("hex") };
const DRAWING = { format: "corvin.drawing", version: 1, width: 960, height: 600, background: "#ffffff",
  strokes: [{ id: "a1", tool: "rect", color: "#1f6feb", width: 2, points: [[120, 160], [360, 340]] },
    { id: "a2", tool: "arrow", color: "#d1242f", width: 2, points: [[360, 250], [600, 250]] },
    { id: "a3", tool: "text", color: "#24292f", width: 6, points: [[620, 240]], text: "events" }] };

const PROMPT = [
  "This is an automated end-to-end test of the IDE control of CorvinOS. Use ONLY the corvin-ide tool ide_run, in exactly this order,",
  "one call at a time. Do not retry a call that failed, do not do anything else, and after all calls write one short line per call:",
  "its number, the action and either ok or the error text.",
  `1. surface.open {"plugin":"${PID}","place":"tab"}`,
  `2. surface.read {"plugin":"${PID}"} - take the rev from its answer and use it below as REV`,
  `3. surface.fill {"plugin":"${PID}","element":"topic","value":"${TOPIC}","rev":REV}`,
  `4. surface.fill {"plugin":"${PID}","element":"mode","value":"deep","rev":REV}`,
  `5. surface.press {"plugin":"${PID}","action":"ask","rev":REV}`,
  `6. surface.tool {"plugin":"${PID}","element":"board","op":"load","args":{"drawing":${JSON.stringify(DRAWING)}},"rev":REV}`,
  `7. surface.press {"plugin":"${PID}","action":"rate","rev":REV}`,
  `8. surface.fill {"plugin":"corvinos.chat","element":"input","value":"hello","rev":REV}`,
].join("\n");

const probe = new CorvinClient({ baseUrl: target.base });
await probe.login();
const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
const chainStart = fs.statSync(CHAIN).size;
const prev = (await probe.surfaceImport(JSON.stringify(doc), "preview")).preview;
await probe.surfaceImport(JSON.stringify(doc), "confirm", prev.sha256);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "corvin-ui-ec-"));
fs.mkdirSync(path.join(tmp, "user", "User"), { recursive: true });
fs.writeFileSync(path.join(tmp, "user", "User", "settings.json"), JSON.stringify({
  "corvinos.consoleUrl": target.base, "corvinos.ide.control": "ask", "window.dialogStyle": "custom", "workbench.startupEditor": "none",
  "security.workspace.trust.enabled": false, "corvinos.windows.openIn": "docked",
}));
const port = Number(process.env.CORVIN_E2E_CDP_PORT || 9342);
const args = ["--extensionDevelopmentPath", path.join(here, ".."), "--user-data-dir", path.join(tmp, "user"), "--extensions-dir", path.join(tmp, "ext"),
  "--disable-extensions", "--skip-welcome", "--skip-release-notes", "--disable-gpu", "--new-window", `--remote-debugging-port=${port}`];
if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && process.platform === "linux") args.push("--ozone-platform=headless");
const code = spawn(process.env.VSCODE_BIN || "code", args, { stdio: "ignore", env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });

/** Runs fn(doc, arg) in every webview document matching selector (out-of-process frames, raw CDP). */
async function inWebviews(selector, fn, arg) {
  const WS = require(path.join(here, "..", "..", "node_modules", "ws"));
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const out = [];
  for (const t of list) {
    if (!/^vscode-webview:/.test(t.url || "") || !t.webSocketDebuggerUrl) continue;
    const expr = `(() => { if (typeof document === "undefined") return { skip: true }; const f = document.querySelector('iframe#active-frame');
      const d = f && f.contentDocument; if (!d || !d.querySelector(${JSON.stringify(selector)})) return { skip: true };
      const v = (${fn.toString()})(d, ${JSON.stringify(arg ?? null)}); return v && typeof v.then === "function" ? v.then((x) => ({ value: x })) : { value: v }; })()`;
    const res = await new Promise((resolve) => {
      const ws = new WS(t.webSocketDebuggerUrl, { perMessageDeflate: false });
      const done = (v) => { try { ws.close(); } catch { /* closed */ } resolve(v); };
      ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: expr, awaitPromise: true, returnByValue: true } })));
      ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.id === 1) done(m.result?.result?.value ?? { skip: true }); });
      ws.on("error", () => done({ skip: true }));
      setTimeout(() => done({ skip: true }), 8000);
    });
    if (res && !res.skip) out.push(res.value);
  }
  return out;
}

let exit = 1;
let browser;
let sid = null;
const dialogs = [];
try {
  let page = null;
  for (let i = 0; i < 120 && !page; i++) {
    try {
      browser ??= await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      for (const c of browser.contexts()) for (const p of c.pages()) if (/workbench/.test(p.url())) page = p;
    } catch { /* not up yet */ }
    if (!page) await sleep(500);
  }
  if (!page) throw new Error("no VS Code window over CDP");
  await page.setViewportSize({ width: 1500, height: 950 });
  // the chat connects (a fresh profile opens a new chat) and is the one the person writes from
  for (let i = 0; i < 80 && !sid; i++) {
    const r = await inWebviews("#input", (d) => ((d.getElementById("status") || {}).dataset || {}).conn === "connected" ? d.getElementById("chats").value : null);
    sid = r.find((x) => x) || null;
    if (!sid) await sleep(500);
  }
  if (!sid) throw new Error("the chat did not connect");
  console.log(`[ui-ec] chat ${sid} connected; IDE control "ask"`);
  await inWebviews("#input", (d, p) => {
    const t = d.getElementById("input");
    t.value = p;
    t.dispatchEvent(new Event("input", { bubbles: true }));
    d.getElementById("send").click();
    return true;
  }, PROMPT);
  // the person: every question VS Code shows is read and answered "Allow once"; the first fill and the press are photographed
  const t0 = Date.now();
  let finished = false;
  while (Date.now() - t0 < 8 * 60_000 && !finished) {
    const dlg = page.locator(".monaco-dialog-box");
    if (await dlg.count()) {
      const text = (await dlg.first().innerText()).trim();
      dialogs.push(text);
      if (SHOTS && /Fill the field "Topic"/.test(text)) await page.screenshot({ path: path.join(SHOTS, "corvin-element-control-question-fill.png") });
      if (SHOTS && /Press "Ask Corvin"/.test(text)) await page.screenshot({ path: path.join(SHOTS, "corvin-element-control-question-press.png") });
      console.log(`[ui-ec] question ${dialogs.length}: ${text.replace(/\s+/g, " ").slice(0, 160)}`);
      await dlg.first().getByRole("button", { name: "Allow once" }).click();
      await sleep(800);
      continue;
    }
    const turns = await probe.turns(sid).catch(() => []);
    finished = turns.some((t) => t.role === "assistant" && (t.parts || []).some((p) => p.kind === "text" && /\b8\b/.test(p.text || "")));
    if (!finished) await sleep(1000);
  }
  if (!finished) throw new Error("the turn did not finish in 8 minutes");
  await sleep(1500);
  const answer = (await probe.turns(sid)).filter((t) => t.role === "assistant").map((t) => (t.parts || []).filter((p) => p.kind === "text").map((p) => p.text).join(" ")).join(" ");
  console.log(`[ui-ec] the model's report: ${answer.replace(/\s+/g, " ").slice(0, 700)}`);

  // the questions: fill (change) with the full value, press (danger) with every value, the sketch load; nothing for read/refusals
  const must = (re, what) => { if (!dialogs.some((d) => re.test(d))) throw new Error(`no question for ${what}: ${JSON.stringify(dialogs)}`); };
  must(new RegExp(`Fill the field "Topic"[\\s\\S]*${TOPIC}`), "the fill with its full value");
  must(/Press "Ask Corvin"[\s\S]*Topic: event sourcing[\s\S]*sensitive field - its value is sent, not shown/, "the press with every value");
  must(/load a drawing \(960x600, 3 strokes\)/, "the sketch load");
  // the rating (an action "rate") and the chat ("corvinos.chat") never reach a question ("operate" in every title is not "rate")
  if (dialogs.some((d) => /"rate"|corvinos\.chat/.test(d))) throw new Error("a refused call reached a question");
  if (dialogs.length !== 4) throw new Error(`expected exactly 4 questions (2 fills, the press, the sketch load), got ${dialogs.length}`);
  // the window page holds the value, the chat's input box holds the prompt, nothing was sent
  const field = await inWebviews('[data-field="topic"]', (d) => d.querySelector('[data-field="topic"]').value);
  if (!field.includes(TOPIC)) throw new Error(`the field does not hold the value: ${JSON.stringify(field)}`);
  const box = await inWebviews("#input", (d) => d.getElementById("input").value);
  if (!box.some((v) => /Explain event sourcing for the order service \(deep\)/.test(v))) throw new Error(`the prompt is not in the chat box: ${JSON.stringify(box)}`);
  const userTurns = (await probe.turns(sid)).filter((t) => t.role === "user").length;
  if (userTurns !== 1) throw new Error(`the prompt was sent: ${userTurns} user turns`);
  if (SHOTS) {
    await page.screenshot({ path: path.join(SHOTS, "corvin-element-control-after.png") });
    console.log(`[ui-ec] screenshots in ${SHOTS}`);
  }
  // the audit chain of the console: element ids, outcomes, the invoke - and the typed value nowhere
  const fd = fs.openSync(CHAIN, "r");
  const size = fs.fstatSync(fd).size;
  const buf = Buffer.alloc(size - chainStart);
  fs.readSync(fd, buf, 0, buf.length, chainStart);
  fs.closeSync(fd);
  const recs = buf.toString("utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const ideRecs = recs.map((r) => r.details || {}).filter((d) => d.action === "ide.action").map((d) => `${d.trigger || "-"} ${String(d.target_id).split(":").slice(1).join(":")}`);
  console.log(`[ui-ec] audit ide.action: ${ideRecs.join(" | ")}`);
  for (const want of [`${PID}/topic surface.fill:ok`, `${PID}/ask surface.press:ok`, `${PID}/board surface.tool:ok`, `${PID}/rate surface.press:fail`, "corvinos.chat/input surface.fill:fail"]) {
    if (!ideRecs.includes(want)) throw new Error(`audit lacks "${want}"`);
  }
  if (!recs.some((r) => JSON.stringify(r).includes("ide.surface.invoke") && JSON.stringify(r).includes(PID))) throw new Error("the press's invoke is not audited");
  if (JSON.stringify(recs).includes(TOPIC)) throw new Error("the typed value is in the audit chain");
  console.log(`[ui-ec] ${dialogs.length} questions, all answered "Allow once"; audit has plugin/element ids and outcomes, the value nowhere`);
  exit = 0;
} catch (e) {
  console.error(`[ui-ec] FAILED: ${e.message}`);
  if (browser && SHOTS) {
    for (const c of browser.contexts()) for (const p of c.pages()) if (/workbench/.test(p.url())) await p.screenshot({ path: path.join(SHOTS, "debug-ui-ec.png") }).catch(() => {});
  }
} finally {
  try { await browser?.close(); } catch { /* gone */ }
  code.kill("SIGTERM");
  await sleep(2000);
  await probe._request("POST", `/v1/console/plugins/${PID}/disable`).catch(() => {});
  await probe._request("DELETE", `/v1/console/plugins/${PID}`).catch(() => {});
  for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid))) {
    if (s.sid === sid || (s.turn_count ?? 0) === 0) await probe.deleteSession(s.sid).catch(() => {});
  }
  const leftW = ((await probe.ideSurfaces()).surfaces || []).filter((s) => s.plugin_id.startsWith("surface-e2e-"));
  const leftC = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
  console.log(`[ui-ec] cleanup: ${leftW.length} e2e window(s), ${leftC.length} new chat(s) left`);
  if (leftW.length || leftC.length) exit = 1;
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(exit);
