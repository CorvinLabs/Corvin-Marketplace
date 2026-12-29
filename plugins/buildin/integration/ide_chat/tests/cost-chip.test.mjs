// The cost-and-efficiency chip of a chat (console /efficiency, ADR-2324): the model without a browser, then the chip, its details and its
// requests in a real Chromium with a fake host (same harness as first-steps.test.mjs). The figures are the console's; the chip invents none.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(root, "shared/webview/cost-chip.js"), "utf8");
const C = (() => { const box = {}; new Function("window", SRC.replace("typeof window !== \"undefined\" ? window : globalThis", "window"))(box); return box.CorvinCost; })();
let chromium = null;
try { chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium; } catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const template = readFileSync(join(root, "vscode/media/chat.html"), "utf8");

const EFF = {
  coverage: { turns: 3 },
  tokens: { input: 12, output: 3000, cache_read: 90000, cache_write: 5000 },
  cost: { total_all_usd: 1.2345, per_turn_all_usd: 0.4115, per_1k_output_tokens_usd: 0.2, cache_saving_usd: 3.1,
    basis: { cli_reported: 2, rate_card: 1, unpriced: 0 },
    subagents: { turns: 1, output_tokens: 904, input_side_tokens: 25692 },
    by_model_cli: [{ model: "claude-opus-5-5", cost_usd: 1.0 }, { model: "claude-haiku-5-5", cost_usd: 0.2345 }] },
  cache: { hit_rate: 0.8821 },
  code: { lines_changed: 40, lines_lower_bound: true, cost_per_changed_line_usd: 0.03 },
  includes: { main_loop: true, subagents: true, delegated_workers: false, side_calls: false },
  window: { history_truncated: false },
};

test("usd and percent: a small chat is not $0.00, an unknown is a dash, never a zero", () => {
  assert.equal(C.usd(0), "$0.00");
  assert.equal(C.usd(0.0042), "$0.0042");
  assert.equal(C.usd(0.42), "$0.42");
  assert.equal(C.usd(1234.5), "$1.2k");
  for (const bad of [null, undefined, NaN, -1, "3", Infinity]) assert.equal(C.usd(bad), "–", String(bad));
  assert.equal(C.pct(0.8821), "88%");
  assert.equal(C.pct(7), "100%", "a ratio above one is capped, not shown as 700%");
  assert.equal(C.pct(null), "–");
});

test("chipModel: hidden without an answer or without a turn; the text is cost and cache hit rate", () => {
  for (const none of [null, undefined, {}, { cost: {} }, { cost: {}, coverage: { turns: 0 } }]) assert.equal(C.chipModel(none).hidden, true);
  const m = C.chipModel(EFF);
  assert.equal(m.hidden, false);
  assert.equal(m.text, "$1.23 · 88% cache");
  assert.equal(m.level, "partial", "one answer is priced by the rate card: the total is a lower bound and says so");
  assert.match(m.label, /lower bound/);
  assert.ok(m.notes.some((n) => /2 of 3 answers priced by the CLI/.test(n)));
  assert.ok(m.notes.some((n) => /Not included: delegated ACS workers/.test(n)));
  const rows = Object.fromEntries(m.rows);
  assert.equal(rows["Lines changed"], "40+", "a truncated diff is a lower bound");
  assert.equal(rows["Subagents (1 answers)"], "904 output tokens");
});

test("chipModel: the share of answers per model; an unused tier is 0%, subagent cost counts for its model", () => {
  const share = [{ model: "claude-sonnet-5-5", answers: 3, cost_usd: 1.0 }, { model: "claude-opus-5-5", answers: 1, cost_usd: 0.2 },
    { model: "claude-haiku-5-5", answers: 0, cost_usd: 0.0345 }];
  const rows = Object.fromEntries(C.chipModel({ ...EFF, model_share: share }).rows);
  assert.equal(rows["Model Sonnet"], "75% · 3 answers · $1.00");
  assert.equal(rows["Model Opus"], "25% · 1 answer · $0.20");
  assert.equal(rows["Model Haiku"], "0% · 0 answers · $0.03");
});

test("chipModel: an older console still shows its cost, as a lower bound, and the shares from its model list", () => {
  const m = C.chipModel({ coverage: { turns: 2 }, cost: { total_usd: 0.4279, per_turn_usd: 0.4279 }, cache: { hit_rate: 0.97 },
    models: [{ model: "claude-sonnet-5-5", turns: 1, cost_usd: 0.4279 }, { model: "claude-haiku-5-5", turns: 1, cost_usd: null }] });
  assert.equal(m.text, "$0.43 · 97% cache");
  assert.equal(m.level, "partial");
  const rows = Object.fromEntries(m.rows);
  assert.equal(rows["Model Sonnet"], "50% · 1 answer · $0.43");
  assert.equal(rows["Model Haiku"], "50% · 1 answer · –");
  assert.equal(rows["Model Opus"], "0% · 0 answers · $0.00");
});

test("chipModel: complete only when every answer is priced by the CLI; an unknown total is a dash, not $0", () => {
  const full = C.chipModel({ ...EFF, cost: { ...EFF.cost, basis: { cli_reported: 3, rate_card: 0, unpriced: 0 } } });
  assert.equal(full.level, "complete");
  const none = C.chipModel({ ...EFF, cost: { ...EFF.cost, total_all_usd: null, basis: { cli_reported: 0, rate_card: 0, unpriced: 3 } } });
  assert.equal(none.text, "– · 88% cache");
  assert.equal(none.level, "partial");
});

test("the build ships the model: inlined once into the webview of both IDEs, before chat.js uses it", () => {
  for (const p of ["vscode/media/chat.html", "jetbrains/src/main/resources/webview/chat.html"]) {
    const html = readFileSync(join(root, p), "utf8");
    assert.ok(html.includes(SRC.trim()), `${p} contains cost-chip.js`);
    assert.ok(html.indexOf("root.CorvinCost =") < html.indexOf("window.CorvinCost.chipModel"), `${p}: the model loads before chat.js uses it`);
  }
});

async function open(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 440, height: 760 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => { window.__posted.push(m); } });
  });
  const body = template.split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  const posted = (type) => page.evaluate((ty) => window.__posted.filter((m) => m.type === ty), type);
  return { page, send, errors, posted };
}

test("chip in the browser: asked for when the chat comes on screen, shown from the answer, details on click, cleared on another chat", { skip }, async (t) => {
  const { page, send, errors, posted } = await open(t);
  assert.equal(await page.isHidden("#cost-chip"), true, "no figure yet: no chip");
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }, { sid: "s2", title: "B" }] });
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "refreshEfficiency"));
  assert.equal((await posted("refreshEfficiency"))[0].sid, "s1");
  await send({ type: "efficiency", sid: "s1", data: EFF });
  await page.waitForSelector("#cost-chip:not([hidden])");
  assert.equal(await page.textContent("#cost-chip"), "$1.23 · 88% cache");
  assert.equal(await page.getAttribute("#cost-chip", "data-level"), "partial");
  assert.equal(await page.isHidden("#cost-pop"), true);
  await page.click("#cost-chip");
  await page.waitForSelector("#cost-pop:not([hidden])");
  assert.equal(await page.getAttribute("#cost-chip", "aria-expanded"), "true");
  assert.ok((await page.$$eval("#cost-rows dt", (e) => e.length)) >= 6);
  assert.match(await page.textContent("#cost-notes"), /Not included: delegated ACS workers/);
  // a late answer for another chat is dropped
  await send({ type: "efficiency", sid: "s2", data: { ...EFF, cost: { ...EFF.cost, total_all_usd: 99 } } });
  assert.equal(await page.textContent("#cost-chip"), "$1.23 · 88% cache");
  // the answer finishes: the figures are asked for again
  const before = (await posted("refreshEfficiency")).length;
  await send({ type: "event", event: { type: "done" } });
  await page.waitForFunction((n) => window.__posted.filter((m) => m.type === "refreshEfficiency").length > n, before);
  // another chat: the old figures leave the screen at once and the new chat's are asked for
  await send({ type: "state", conn: "connected", sid: "s2" });
  assert.equal(await page.isHidden("#cost-chip"), true);
  await page.waitForFunction(() => window.__posted.filter((m) => m.type === "refreshEfficiency").some((m) => m.sid === "s2"));
  // a failed read (data: null) leaves no chip
  await send({ type: "efficiency", sid: "s2", data: null });
  assert.equal(await page.isHidden("#cost-chip"), true);
  assert.deepEqual(errors, []);
});
