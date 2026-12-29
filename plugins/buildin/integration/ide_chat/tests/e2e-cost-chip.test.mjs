// The chat's cost chip end to end: a turn that used a subagent is asked in the IDE chat and its COMPLETE cost shows in the chip.
// Real parts: the console (a SANDBOX console, CORVIN_URL, started by core/console/tests/cost_sandbox_console.py with a scripted CLI turn
// shaped like a real one: result.usage = main loop only, modelUsage + total_cost_usd = the whole process, a haiku subagent included),
// its WebSocket turn, the turn log, GET /efficiency, the plugin's real client, the real VS Code host class (ChatController, stubbed `vscode`)
// and the real chat webview in Chromium. Skipped without Playwright (PLAYWRIGHT_DIR) or without that sandbox console. Never the live console.
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CorvinClient } from "../shared/client/corvin-client.mjs";
import liveConsole from "./live-console.cjs";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try { chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium; } catch { /* skipped below */ }
const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const base = target.base ?? "";
const up = base ? await fetch(`${base}/v1/console/healthz`).then((r) => r.ok, () => false) : false;
const scripted = up && process.env.COST_SB === "1";
const skip = !chromium ? "playwright not available (set PLAYWRIGHT_DIR)" : !scripted ? "no scripted sandbox console (CORVIN_URL, COST_SB=1; core/console/tests/cost_sandbox_console.py)" : false;
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (pred, ms = 20000, what = "condition") => { const t0 = Date.now(); while (!(await pred())) { if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`); await tick(50); } };

const vscodeStub = {
  workspace: { getConfiguration: () => ({ get: (k) => (k === "consoleUrl" ? base : undefined), update: async () => {} }), workspaceFolders: [], onDidChangeConfiguration: () => ({ dispose() {} }), asRelativePath: (p) => String(p) },
  env: { language: "en" }, commands: {}, extensions: {}, ViewColumn: { Active: -1 },
  window: { showInformationMessage: async () => undefined, showErrorMessage: async () => undefined, showWarningMessage: async () => undefined, activeTextEditor: undefined },
};
function loadExtension() {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
  try { return require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
}
const chatHtml = () => readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");

test("a turn with a subagent: the chip shows the complete cost, the details name the subagent's model, a reload and another chat behave", { skip, timeout: 120000 }, async (t) => {
  const c = new CorvinClient({ baseUrl: base });
  await c.login();
  const sid = (await c.createSession("cost chip e2e")).sid;
  const other = (await c.createSession("cost chip e2e other")).sid;
  const browser = await chromium.launch();
  const ext = loadExtension();
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => { window.acquireVsCodeApi = () => ({ postMessage: (m) => window.__toHost(m) }); });
  const ctl = new ext.ChatController({ globalState: { get: (_k, d) => d, update: async () => {} }, subscriptions: [] });
  t.after(async () => { ctl.dropConnection(); await browser.close(); await c.deleteSession(sid).catch(() => {}); await c.deleteSession(other).catch(() => {}); });
  await page.exposeFunction("__toHost", (m) => { ctl.onMessage(m).catch(() => {}); });
  ctl.view = { visible: true, webview: { postMessage: async (m) => { await page.evaluate((x) => window.dispatchEvent(new MessageEvent("message", { data: x })), m).catch(() => {}); return true; } }, onDidDispose: () => ({ dispose() {} }) };
  ctl.surfaces.add(ctl.view);
  await page.route("http://ide.test/", (r) => r.fulfill({ contentType: "text/html", body: chatHtml() }));
  await page.goto("http://ide.test/");
  await page.waitForSelector("#input", { timeout: 10000 });
  await ctl.onMessage({ type: "ready" });
  await ctl.openChat(sid);
  await until(() => ctl.conn?.connected, 15000, "ide connected");

  assert.equal(await page.isHidden("#cost-chip"), true, "a chat without an answer has no chip");
  await page.fill("#input", "say done");
  await page.press("#input", "Enter");
  await page.waitForSelector("#cost-chip:not([hidden])", { timeout: 30000 });

  // the number on the screen is the console's complete figure ($0.038 incl. the subagent), not the main loop's rate-card price
  const truth = await c.chatEfficiency(sid);
  assert.equal(truth.cost.total_all_usd, 0.038);
  assert.deepEqual(truth.cost.basis, { cli_reported: 1, rate_card: 0, unpriced: 0 });
  assert.equal(await page.textContent("#cost-chip"), "$0.04 · 66% cache");
  assert.equal(await page.getAttribute("#cost-chip", "data-level"), "complete");
  await page.click("#cost-chip");
  await page.waitForSelector("#cost-pop:not([hidden])");
  const rows = await page.$$eval("#cost-rows dt, #cost-rows dd", (e) => e.map((x) => x.textContent));
  const at = (k) => rows[rows.indexOf(k) + 1];
  assert.equal(at("Cost, all answers"), "$0.04");
  assert.equal(at("claude-haiku-5-5"), "$0.0080", "the subagent's model is in the list");
  assert.equal(at("Subagents (1 answers)"), "904 output tokens");
  assert.match(await page.textContent("#cost-notes"), /1 of 1 answers priced by the CLI \(subagents included\)/);

  // another chat: the figures leave at once (it has no answer yet), and coming back reads them again from the console's record
  await ctl.openChat(other);
  await until(async () => await page.isHidden("#cost-chip"), 10000, "chip cleared for a chat without an answer");
  await ctl.openChat(sid);
  await page.waitForSelector("#cost-chip:not([hidden])", { timeout: 15000 });
  assert.equal(await page.textContent("#cost-chip"), "$0.04 · 66% cache");
  assert.deepEqual(errors, []);
});
