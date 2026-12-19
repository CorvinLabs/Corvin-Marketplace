// Small fake-host tests for webview paths no other test drove: copy, the microphone, the chat list refresh, two status events, the
// knowledge type chips, the reader's graph and ask buttons, the Chat tab's dot and the wizard's Close button.
// A fake host for the webview tests: the built page in real Chromium, the host's `api` relay answered from a fixture map.
// A fixture value is the data, or { __delay, data } (answered later), or { __fail: "message" } (an error), or { __manual: true } (the test answers).
// window.__fix can be changed by a test while the page runs; window.__posted records every message the page sent.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const template = readFileSync(join(root, "vscode/media/chat.html"), "utf8");

async function open(t, fix = {}, { width = 520, height = 760, init = null } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript((fix) => {
    window.__posted = [];
    window.__fix = fix;
    window.acquireVsCodeApi = () => ({ postMessage: (m) => {
      window.__posted.push(m);
      if (m.type !== "api") return;
      const key = `${m.method} ${m.path}`;
      const f = window.__fix[key];
      if (f && f.__manual) return;
      const delay = (f && f.__delay) || 5;
      const reply = f === undefined || (f && f.__fail)
        ? { type: "apiResult", id: m.id, ok: false, error: { message: (f && f.__fail) || `no fixture for ${key}` } }
        : { type: "apiResult", id: m.id, ok: true, data: f && f.__delay ? f.data : f };
      setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: reply })), delay);
    } });
  }, fix);
  if (init) await page.addInitScript(init);
  const body = template.split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  const posted = async (pred) => (await page.evaluate(() => window.__posted)).filter(pred);
  return { browser, page, send, errors, posted };
}

/** Connected to chat s1, attached to project "demo". */
async function boot(t, fix, opts) {
  const o = await open(t, fix, opts);
  await o.send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }] });
  await o.send({ type: "wbContext", attached: { id: "demo", title: "Demo" }, folder: null, sep: "/" });
  return o;
}


const ENTS = [
  { id: "UA", label: "ADR-0001", title: "First decision", type: "decision", status: "accepted" },
  { id: "UC", label: "CONCEPT-0001", title: "A way of working", type: "concept", status: "accepted" },
];
const FIX = {
  "GET /v1/console/projects": { projects: [{ id: "demo", title: "Demo" }] },
  "GET /v1/console/task-tracking/items?scope=project:demo": { items: [{ id: "t1", kind: "task", title: "T-0001 · Mail", status: "open", parent_id: null, child_ids: [] }] },
  "GET /v1/console/plugins/corvin-knowledge/graph?project=demo": { entities: ENTS, relations: [] },
  "GET /v1/console/plugins/corvin-knowledge/doc/UA?project=demo": { entity: ENTS[0], markdown: "Body." },
  "GET /v1/console/projects/templates": { templates: [{ id: "software-development", title: "Software development", features: ["core", "kb"] }] },
};

test("a code block's Copy button hands the code to the host", { skip }, async (t) => {
  const { page, send, posted } = await boot(t, {});
  await send({ type: "history", turns: [{ role: "assistant", parts: [{ kind: "text", text: "Try:\n\n```py\nprint(1)\n```" }] }] });
  await page.click('#log .code-actions button:has-text("Copy")');
  assert.deepEqual((await posted((m) => m.type === "copy")).map((m) => m.text), ["print(1)"]);
});

test("the microphone starts and stops a recording and shows the transcribing state", { skip }, async (t) => {
  const { page, send, posted } = await boot(t, {});
  assert.equal(await page.getAttribute("#mic", "aria-label"), "Voice input");
  await page.click("#mic");
  await send({ type: "state", recording: true });
  assert.equal(await page.getAttribute("#mic", "aria-label"), "Stop the recording: your words go into the text field");
  assert.equal(await page.$eval("#mic", (b) => b.classList.contains("recording")), true);
  await page.click("#mic");
  assert.deepEqual((await posted((m) => /^record/.test(m.type))).map((m) => m.type), ["recordStart", "recordStop"]);
  await send({ type: "state", recording: false, transcribing: true });
  assert.equal(await page.getAttribute("#mic", "aria-label"), "Transcribing");
  assert.equal(await page.isDisabled("#mic"), true);
  await send({ type: "state", transcribing: false });
  assert.equal(await page.isDisabled("#mic"), false);
  assert.equal(await page.getAttribute("#mic", "aria-label"), "Voice input");
});

test("focusing the chat selector asks the host for a fresh list of chats", { skip }, async (t) => {
  const { page, posted } = await boot(t, {});
  await page.focus("#chats");
  assert.equal((await posted((m) => m.type === "refreshChats")).length, 1);
});

test("turn_resync and btw_status events are shown as status lines", { skip }, async (t) => {
  const { page, send } = await boot(t, {});
  await send({ type: "event", event: { type: "turn_resync" } });
  await send({ type: "event", event: { type: "btw_status", status: "delivered" } });
  const lines = await page.$$eval("#log .line.muted", (n) => n.map((x) => x.textContent));
  assert.ok(lines.some((l) => /fell behind; the full answer is shown when it is finished/.test(l)));
  assert.ok(lines.includes("Note: delivered"));
});

test("the knowledge type chips show and hide a type", { skip }, async (t) => {
  const { page } = await boot(t, FIX);
  await page.click('#tabs [data-view="kb"]');
  await page.waitForSelector('#kb-list .wb-row:has-text("CONCEPT-0001")');
  const chip = page.locator('#kb-types .chip:has-text("Concept")');
  assert.match(await chip.getAttribute("class"), /\bon\b/);
  await chip.click();
  assert.equal(await page.locator('#kb-list .wb-row:has-text("CONCEPT-0001")').count(), 0);
  assert.doesNotMatch(await page.locator('#kb-types .chip:has-text("Concept")').getAttribute("class"), /\bon\b/);
  assert.equal(await page.locator('#kb-list .wb-row:has-text("ADR-0001")').count(), 1);
  await page.click('#kb-types .chip:has-text("Concept")');
  assert.equal(await page.locator('#kb-list .wb-row:has-text("CONCEPT-0001")').count(), 1);
});

test("the reader's graph button shows the entry selected in the Knowledge view; its ask button fills the chat input", { skip }, async (t) => {
  const { page } = await boot(t, FIX);
  await page.click('#tabs [data-view="kb"]');
  await page.click('#kb-list .wb-row:has-text("ADR-0001")');
  await page.waitForFunction(() => /ADR-0001/.test(document.getElementById("reader-id").textContent));
  await page.click("#reader-graph");
  assert.equal(await page.isHidden("#reader"), true);
  assert.equal(await page.isVisible("#view-kb"), true);
  assert.match(await page.getAttribute('#kb-list .wb-row:has-text("ADR-0001")', "class"), /\bsel\b/);
  await page.click('#kb-list .wb-row:has-text("ADR-0001")');
  await page.waitForFunction(() => /ADR-0001/.test(document.getElementById("reader-id").textContent));
  await page.click("#reader-ask");
  assert.equal(await page.evaluate(() => document.body.dataset.view), "chat");
  assert.match(await page.inputValue("#input"), /^ADR-0001 \("First decision"\): /);
});

test("a new answer while another tab is shown puts a dot on the Chat tab; opening the chat clears it", { skip }, async (t) => {
  const { page, send } = await boot(t, FIX);
  await page.click('#tabs [data-view="tasks"]');
  const dot = '#tabs [data-view="chat"] .tab-dot';
  assert.equal(await page.isHidden(dot), true);
  await send({ type: "event", event: { type: "delta", text: "an answer" } });
  assert.equal(await page.isVisible(dot), true);
  await page.click('#tabs [data-view="chat"]');
  assert.equal(await page.isHidden(dot), true);
});

test("the setup wizard's Close button closes it", { skip }, async (t) => {
  const { page, send } = await boot(t, FIX);
  await send({ type: "readiness", items: [{ label: "Claude Code", state: "ok" }], workspace: { name: "folder", path: "/x", canConvert: false } });
  await send({ type: "wizard" });
  await page.waitForSelector("#wizard:not([hidden])");
  await page.click("#wizard-cancel");
  assert.equal(await page.isHidden("#wizard"), true);
  assert.equal(await page.isHidden("#onboard"), true, "with every check ok the card goes away with the wizard");
});
