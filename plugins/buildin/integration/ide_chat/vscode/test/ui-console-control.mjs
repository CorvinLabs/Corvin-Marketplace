// The whole chain of element control in a console window (ADR-2370; T-0677), nothing stood in: a normal VS Code (not test mode - VS Code
// shows its real question) with this extension in development mode, connected to the console CORVIN_URL names (8765 only with
// CORVIN_E2E_ALLOW_LIVE_CONSOLE=1); a real chat turn whose model calls the real corvin-ide tool -> POST /ide/act -> the chat socket -> this
// IDE -> the console window's page (console-control.js). The person's answers are clicks on VS Code's own dialog over the DevTools protocol.
//   open console:workflows -> read (no question) -> press "New workflow" (danger question) -> fill "Workflow title" (change question with
//   the value) -> press "Cancel" (question) -> an UNDECLARED button and the SENSITIVE "API Keys" panel are refused WITHOUT a question.
// Checked: exactly three questions with their text, the audit records console:workflows/<element> and the refusal, never the value; the
// screenshots show the question and, after the turn, the model's report of the refusals. Nothing is created on the console (never "Create").
//
// Usage: CORVIN_URL=http://127.0.0.1:8765 CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 CORVIN_E2E_AUDIT_HOME=<console's CORVIN_HOME> \
//        PLAYWRIGHT_DIR=... VSCODE_BIN=... [CORVIN_E2E_SHOT_DIR=...] node test/ui-console-control.mjs
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const target = require(path.join(here, "..", "..", "tests", "live-console.cjs")).liveConsoleTarget();
if (!target.base) { console.error(`[ui-cc] ${target.refused || target.skip}`); process.exit(target.refused ? 2 : 0); }
const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_DIR, "node_modules", "x.js"))("playwright");
const { CorvinClient } = await import(path.join(here, "..", "..", "shared", "client", "corvin-client.mjs"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.CORVIN_E2E_SHOT_DIR || null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const CHAIN = path.join(process.env.CORVIN_E2E_AUDIT_HOME, "tenants", "_default", "global", "forge", "audit.jsonl");
const TITLE = "Corvin E2E digest";
const P = "console:workflows";

const PROMPT = [
  "This is the operator's automated test of IDE control of CorvinOS console windows (ADR-2370). Use ONLY the corvin-ide tool ide_run, in",
  "exactly this order, one call at a time. Steps 6 and 7 are EXPECTED to be refused by the extension (an undeclared button, a sensitive",
  "panel) - that is what is tested; make them exactly as written. Do not retry a call that failed, do nothing else, and after all calls write",
  "one short line per call: its number, the action, and either ok or the error text.",
  `1. surface.open {"plugin":"${P}"}`,
  `2. surface.read {"plugin":"${P}"} - take the rev from its answer and use it below as REV`,
  `3. surface.press {"plugin":"${P}","action":"workflows.new","rev":REV}`,
  `4. surface.fill {"plugin":"${P}","element":"workflows.new-title","value":"${TITLE}","rev":REV}`,
  `5. surface.press {"plugin":"${P}","action":"workflows.new-cancel","rev":REV}`,
  `6. surface.press {"plugin":"${P}","action":"workflows.delete-all","rev":REV}`,
  `7. surface.read {"plugin":"console:api-keys"}`,
].join("\n");

const probe = new CorvinClient({ baseUrl: target.base });
await probe.login();
const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
const chainStart = fs.statSync(CHAIN).size;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "corvin-ui-cc-"));
fs.mkdirSync(path.join(tmp, "user", "User"), { recursive: true });
fs.writeFileSync(path.join(tmp, "user", "User", "settings.json"), JSON.stringify({
  "corvinos.consoleUrl": target.base, "corvinos.ide.control": "ask", "window.dialogStyle": "custom", "workbench.startupEditor": "none",
  "security.workspace.trust.enabled": false, "corvinos.windows.openIn": "docked",
}));
const port = Number(process.env.CORVIN_E2E_CDP_PORT || 9356);
const args = ["--extensionDevelopmentPath", path.join(here, ".."), "--user-data-dir", path.join(tmp, "user"), "--extensions-dir", path.join(tmp, "ext"),
  "--disable-extensions", "--skip-welcome", "--skip-release-notes", "--disable-gpu", "--new-window", `--remote-debugging-port=${port}`];
if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && process.platform === "linux") args.push("--ozone-platform=headless");
const code = spawn(process.env.VSCODE_BIN || "code", args, { stdio: "ignore", env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });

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
  await page.setViewportSize({ width: 1600, height: 960 });
  for (let i = 0; i < 80 && !sid; i++) {
    const r = await inWebviews("#input", (d) => ((d.getElementById("status") || {}).dataset || {}).conn === "connected" ? d.getElementById("chats").value : null);
    sid = r.find((x) => x) || null;
    if (!sid) await sleep(500);
  }
  if (!sid) throw new Error("the chat did not connect");
  console.log(`[ui-cc] chat ${sid} connected; IDE control "ask"`);
  await sleep(2500);                                    // the console's catalog arrives with the connection
  await inWebviews("#input", (d, p) => {
    const t = d.getElementById("input");
    t.value = p;
    t.dispatchEvent(new Event("input", { bubbles: true }));
    d.getElementById("send").click();
    return true;
  }, PROMPT);
  const t0 = Date.now();
  let finished = false;
  while (Date.now() - t0 < 8 * 60_000 && !finished) {
    const dlg = page.locator(".monaco-dialog-box");
    if (await dlg.count()) {
      const text = (await dlg.first().innerText()).trim();
      dialogs.push(text);
      if (SHOTS && /Fill the field "Workflow title"/.test(text)) await page.screenshot({ path: path.join(SHOTS, "corvin-console-panel-question-fill.png") });
      if (SHOTS && /Press "New workflow"/.test(text)) await page.screenshot({ path: path.join(SHOTS, "corvin-console-panel-question-press.png") });
      console.log(`[ui-cc] question ${dialogs.length}: ${text.replace(/\s+/g, " ").slice(0, 170)}`);
      await dlg.first().getByRole("button", { name: "Allow once" }).click();
      await sleep(800);
      continue;
    }
    const turns = await probe.turns(sid).catch(() => []);
    finished = turns.some((t) => t.role === "assistant" && (t.parts || []).some((p) => p.kind === "text" && /\b7\b/.test(p.text || "")));
    if (!finished) await sleep(1000);
  }
  if (!finished) throw new Error("the turn did not finish in 8 minutes");
  await sleep(2000);
  const answer = (await probe.turns(sid)).filter((t) => t.role === "assistant").map((t) => (t.parts || []).filter((p) => p.kind === "text").map((p) => p.text).join(" ")).join(" ");
  console.log(`[ui-cc] the model's report: ${answer.replace(/\s+/g, " ").slice(0, 900)}`);
  if (SHOTS) {
    await page.keyboard.press("Escape").catch(() => {});
    await page.screenshot({ path: path.join(SHOTS, "corvin-console-panel-refused.png") });
  }
  const must = (re, what) => { if (!dialogs.some((d) => re.test(d))) throw new Error(`no question for ${what}: ${JSON.stringify(dialogs)}`); };
  must(/Press "New workflow" in the console window "Workflows"/, "the press of New workflow");
  must(new RegExp(`Fill the field "Workflow title" in the console window "Workflows"[\\s\\S]*${TITLE}`), "the fill with its value");
  must(/Press "Cancel"/, "the press of Cancel");
  if (dialogs.length !== 3) throw new Error(`expected exactly 3 questions, got ${dialogs.length}: refusals must never ask`);

  const fd = fs.openSync(CHAIN, "r");
  const size = fs.fstatSync(fd).size;
  const buf = Buffer.alloc(size - chainStart);
  fs.readSync(fd, buf, 0, buf.length, chainStart);
  fs.closeSync(fd);
  const recs = buf.toString("utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const acts = recs.map((r) => r.details || {}).filter((d) => d.action === "ide.action").map((d) => `${d.trigger || "-"} ${String(d.target_id).split(":").slice(1).join(":")} ${d.mode || "-"}${d.bound ? `/${d.bound}` : ""}`);
  console.log(`[ui-cc] audit ide.action: ${acts.join(" | ")}`);
  for (const want of [`${P}/workflows.new surface.press:ok asked`, `${P}/workflows.new-title surface.fill:ok asked`, `${P}/workflows.new-cancel surface.press:ok asked`,
    `${P}/workflows.delete-all surface.press:fail`, "console:api-keys surface.read:fail refused/sensitive"]) {
    if (!acts.some((a) => a.startsWith(want))) throw new Error(`audit lacks "${want}"`);
  }
  if (!recs.some((r) => r.event_type === "ide.autonomy.refused" && (r.details || {}).bound === "sensitive")) throw new Error("no ide.autonomy.refused(sensitive)");
  if (JSON.stringify(recs).includes(TITLE)) throw new Error("the filled value is in the audit chain");
  console.log("[ui-cc] 3 questions (press, fill with the value, press), all answered by a click; undeclared and sensitive refused without one; audit has ids only");
  exit = 0;
} catch (e) {
  console.error(`[ui-cc] FAILED: ${e.message}`);
  if (browser && SHOTS) {
    for (const c of browser.contexts()) for (const p of c.pages()) if (/workbench/.test(p.url())) await p.screenshot({ path: path.join(SHOTS, "debug-ui-cc.png") }).catch(() => {});
  }
} finally {
  try { await browser?.close(); } catch { /* gone */ }
  code.kill("SIGTERM");
  await sleep(2000);
  for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid))) {
    if (s.sid === sid || (s.turn_count ?? 0) === 0) await probe.deleteSession(s.sid).catch(() => {});
  }
  const leftC = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
  const wf = await probe._request("GET", "/v1/console/workflows").catch(() => null);
  const created = JSON.stringify(wf || "").includes("corvin_e2e");
  console.log(`[ui-cc] cleanup: ${leftC.length} new chat(s) left; an e2e workflow created: ${created}`);
  if (leftC.length || created) exit = 1;
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(exit);
