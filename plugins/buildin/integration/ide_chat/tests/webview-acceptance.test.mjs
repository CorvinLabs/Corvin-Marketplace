// Findings of the real-IDE acceptance run of 0.4.0 that live in the shared webview (VS Code and PyCharm show the same page): one test per
// fix, each red before the fix and green after. Real Chromium, a fake host (no IDE, no console, no network), the same harness as
// webview-fixes.test.mjs.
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

async function open(t, fix = {}, { width = 440, height = 640 } = {}) {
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
      const reply = f === undefined
        ? { type: "apiResult", id: m.id, ok: false, error: { message: `no fixture for ${key}` } }
        : { type: "apiResult", id: m.id, ok: true, data: f };
      setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: reply })), 5);
    } });
  }, fix);
  const body = template.split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  const apiCalls = (part) => page.evaluate((p) => window.__posted.filter((m) => m.type === "api" && m.path.includes(p)).length, part);
  return { page, send, errors, apiCalls };
}

async function longHistory(page, n) {
  await page.evaluate((n) => {
    const turns = [];
    for (let i = 0; i < n; i++) {
      turns.push({ role: "user", parts: [{ kind: "text", text: `question ${i}` }] });
      turns.push({ role: "assistant", parts: [{ kind: "text", text: `Answer ${i}\n\nA second paragraph so every answer takes some height.\n\n- a\n- b` }] });
    }
    window.dispatchEvent(new MessageEvent("message", { data: { type: "history", turns } }));
  }, n);
  await page.waitForFunction(() => document.querySelectorAll("#log .msg").length > 50);
}

/** True when the element is drawn completely inside its scrolling #cards box and inside the window. */
async function fullyVisible(page, sel) {
  return page.evaluate((sel) => {
    const b = document.querySelector(sel);
    if (!b || !b.offsetParent) return { ok: false, why: "not shown" };
    const r = b.getBoundingClientRect();
    const c = document.getElementById("cards").getBoundingClientRect();
    const ok = r.height > 0 && r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5 && r.top >= 0 && r.bottom <= window.innerHeight;
    return { ok, why: `button ${Math.round(r.top)}..${Math.round(r.bottom)}, cards ${Math.round(c.top)}..${Math.round(c.bottom)} (${Math.round(c.height)} px), window ${window.innerHeight}` };
  }, sel);
}

// ---- 5: a long history never squeezes the cards below their main button ----------------------------------------------------------
for (const [w, h] of [[440, 560], [440, 760], [300, 640]]) {
  test(`5: at ${w}x${h} with a long history, the project banner and its 'Make it a CorvinOS project' button are shown whole`, { skip }, async (t) => {
    const o = await open(t, {}, { width: w, height: h });
    await o.send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }] });
    await o.send({ type: "readiness", items: [], workspace: { name: "pcu-proj", path: "/home/u/pcu-proj", canConvert: true } });
    await longHistory(o.page, 400);
    const cards = await o.page.evaluate(() => { const c = document.getElementById("cards"); return { h: c.clientHeight, need: c.scrollHeight }; });
    assert.ok(cards.h >= Math.min(cards.need, h * 0.45) - 1, `the cards area is ${cards.h} px for ${cards.need} px of cards`);
    const v = await fullyVisible(o.page, "#convert-run");
    assert.ok(v.ok, v.why);
    const log = await o.page.evaluate(() => document.getElementById("log").getBoundingClientRect().height);
    assert.ok(log >= 60, `the conversation keeps ${log} px`);
  });
}

test("5: offline with a long history, the setup card shows its setup button (Retry) whole", { skip }, async (t) => {
  const o = await open(t, {}, { width: 440, height: 600 });
  await o.send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }] });
  await longHistory(o.page, 400);
  await o.send({ type: "state", conn: "offline", sid: "s1", sessions: [{ sid: "s1", title: "A" }], setup: { canStart: true, hint: "Run corvinos-serve in a terminal." } });
  // installed and the automatic setup off: the setup step is labelled Retry (it starts CorvinOS); there is no Start button (ADR-0011)
  assert.equal(await o.page.locator("#setup-start").count(), 0);
  for (const sel of ["#setup-install"]) {
    const v = await fullyVisible(o.page, sel);
    assert.ok(v.ok, `${sel}: ${v.why}`);
  }
});

// ---- 6: the editor-context switch says what it does now ---------------------------------------------------------------------------
test("6: the context switch's tooltip and pressed state follow a click, and a setting from the host", { skip }, async (t) => {
  const o = await open(t);
  const state = () => o.page.evaluate(() => { const b = document.getElementById("ctx-toggle"); return { title: b.title, pressed: b.getAttribute("aria-pressed") }; });
  let s = await state();
  assert.equal(s.pressed, "true");
  assert.match(s.title, /is sent .* switch it off/);
  await o.page.click("#ctx-toggle");
  s = await state();
  assert.equal(s.pressed, "false");
  assert.doesNotMatch(s.title, /is sent with every message/, "an off switch must not claim the context is sent");
  assert.match(s.title, /off.*switch it on/i);
  await o.send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }], includeContext: true });
  s = await state();
  assert.equal(s.pressed, "true");
  assert.match(s.title, /switch it off/);
});

// ---- 4: the task view follows a folder that just became a project ------------------------------------------------------------------
const OLD = [{ id: "c1", kind: "task", title: "T-0001 · Corvin task", status: "done", parent_id: null, child_ids: [] }];
const NEW = [{ id: "n1", kind: "task", title: "T-0001 · First task of the new project", status: "open", parent_id: null, child_ids: [] }];
const before = { projects: [{ id: "corvin", title: "Corvin" }] };
const after = { projects: [{ id: "corvin", title: "Corvin" }, { id: "pcu-proj", title: "pcu-proj" }] };

test("4: with the Tasks tab open, a folder made a project shows the new project's tasks without a refresh", { skip }, async (t) => {
  const o = await open(t, {
    "GET /v1/console/projects": before,
    "GET /v1/console/task-tracking/items?scope=project:corvin": { items: OLD },
    "GET /v1/console/task-tracking/items?scope=project:pcu-proj": { items: NEW },
  });
  await o.send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }] });
  await o.send({ type: "wbContext", attached: null, folder: null, sep: "/" });
  await o.page.click('#tabs [data-view="tasks"]');
  await o.page.waitForFunction(() => /Corvin task/.test(document.getElementById("view-tasks").textContent));
  // the conversion: the console now lists the project, the host attaches the chat and says so
  await o.page.evaluate((after) => { window.__fix["GET /v1/console/projects"] = after; }, after);
  await o.send({ type: "settings", project: { id: "pcu-proj", title: "pcu-proj" } });
  await o.send({ type: "wbContext", attached: { id: "pcu-proj", title: "pcu-proj" }, folder: { id: "pcu-proj" }, sep: "/" });
  await o.page.waitForFunction(() => /First task of the new project/.test(document.getElementById("view-tasks").textContent), null, { timeout: 3000 })
    .catch(() => {});
  const text = await o.page.evaluate(() => document.getElementById("view-tasks").textContent);
  assert.match(text, /First task of the new project/, "the new project's tasks are shown");
  assert.doesNotMatch(text, /Corvin task/, "the old project's tasks are gone");
  assert.equal(await o.page.$(".wb-project"), null, "there is no project dropdown: the project is the chat's");
});

test("4: a project made while the chat is shown is the one the Tasks tab opens with", { skip }, async (t) => {
  const o = await open(t, {
    "GET /v1/console/projects": before,
    "GET /v1/console/task-tracking/items?scope=project:corvin": { items: OLD },
    "GET /v1/console/task-tracking/items?scope=project:pcu-proj": { items: NEW },
  });
  await o.send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }] });
  await o.send({ type: "wbContext", attached: null, folder: null, sep: "/" });
  await o.page.click('#tabs [data-view="tasks"]');
  await o.page.waitForFunction(() => /Corvin task/.test(document.getElementById("view-tasks").textContent));
  await o.page.click('#tabs [data-view="chat"]');
  await o.page.evaluate((after) => { window.__fix["GET /v1/console/projects"] = after; }, after);
  await o.send({ type: "settings", project: { id: "pcu-proj", title: "pcu-proj" } });
  await o.page.click('#tabs [data-view="tasks"]');
  await o.page.waitForFunction(() => /First task of the new project/.test(document.getElementById("view-tasks").textContent), null, { timeout: 3000 })
    .catch(() => {});
  const text = await o.page.evaluate(() => document.getElementById("view-tasks").textContent);
  assert.match(text, /First task of the new project/);
  assert.equal(await o.page.$(".wb-project"), null, "there is no project dropdown: the project is the chat's");
});
