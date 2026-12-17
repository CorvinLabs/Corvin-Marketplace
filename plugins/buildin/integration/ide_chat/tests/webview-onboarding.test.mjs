// The onboarding view while CorvinOS is set up, the connection row once it runs, and the project picker in the message box row - in a
// real Chromium with a fake host (no IDE, no console, no network), the same harness as webview-project-pin.test.mjs. The pure logic
// behind them is tested without a browser in onboard-model.test.mjs.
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

async function open(t, fix = {}, { width = 440, height = 700 } = {}) {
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
  const posted = (type) => page.evaluate((ty) => window.__posted.filter((m) => m.type === ty), type);
  return { page, send, errors, posted };
}

const steps = (page) => page.$$eval("#setup-steps .su-step", (els) => Object.fromEntries(els.map((e) => [e.dataset.step, e.dataset.state])));
const visibleButtons = (page) => page.$$eval("#setup .setup-row button", (bs) => bs.filter((b) => !b.hidden && b.offsetParent !== null).map((b) => b.textContent));
const SESS = { sid: "s1", sessions: [{ sid: "s1", title: "A chat" }] };

test("onboarding: a fresh computer, then an automatic install step by step, with a running clock and where the terminal is", { skip }, async (t) => {
  const { page, send, errors, posted } = await open(t);
  await send({ type: "state", conn: "offline", setup: { canStart: false, canInstall: true, busy: null, progress: {} } });
  assert.equal(await page.textContent("#setup-title"), "Welcome to CorvinOS");
  assert.deepEqual(await steps(page), { check: "done", download: "todo", install: "todo", start: "todo", connect: "todo" });
  assert.deepEqual(await visibleButtons(page), ["Install CorvinOS"], "no Retry button");
  assert.equal(await page.locator("#setup-retry").count(), 0, "the element is gone, not hidden");

  const startedAt = Date.now() - 65_000;
  const run = { canStart: false, canInstall: true, busy: "installing", place: "terminal", terminal: "CorvinOS install", auto: true, startedAt, target: "/home/u/CorvinOS" };
  await send({ type: "state", conn: "offline", setup: { ...run, progress: {} } });
  assert.equal(await page.textContent("#setup-title"), "Setting up CorvinOS");
  assert.match(await page.textContent("#setup-text"), /^Installing CorvinOS in the terminal\./);
  assert.deepEqual(await steps(page), { check: "done", download: "active", install: "todo", start: "todo", connect: "todo" });
  assert.equal(await page.getAttribute('#setup-steps [data-step="download"]', "aria-current"), "step");
  assert.match(await page.textContent('#setup-steps [data-step="download"]'), /\/home\/u\/CorvinOS/);
  assert.match(await page.textContent("#setup-where"), /terminal "CorvinOS install"/);
  assert.match(await page.textContent("#setup-expect"), /5 to 15 minutes/);
  assert.deepEqual(await visibleButtons(page), ["Show the terminal"]);
  const t1 = await page.textContent("#setup-elapsed");
  assert.match(t1, /^1 min 0\d s$/);
  await page.waitForTimeout(1300);
  assert.notEqual(await page.textContent("#setup-elapsed"), t1, "the clock ticks while the setup runs");
  await page.click("#setup-show");
  assert.equal((await posted("showInstaller")).length, 1);

  await send({ type: "state", conn: "offline", setup: { ...run, progress: { checkout: true } } });
  assert.deepEqual(await steps(page), { check: "done", download: "done", install: "active", start: "todo", connect: "todo" });
  await send({ type: "state", conn: "offline", setup: { ...run, progress: { checkout: true, serve: true, consoleUp: true } } });
  assert.deepEqual(await steps(page), { check: "done", download: "done", install: "done", start: "done", connect: "todo" });
  // the console answered: the host connects (no setup any more), the view finishes the steps and says it is ready
  await send({ type: "state", conn: "connecting", setup: null, ...SESS });
  assert.equal(await page.textContent("#setup-title"), "Connecting the chat");
  assert.equal((await steps(page)).connect, "active");
  await send({ type: "state", conn: "connected", consoleUi: null, setup: null, ...SESS });
  assert.equal(await page.textContent("#setup-title"), "Checking the console", "connected is not ready until the web interface was asked for");
  assert.notEqual((await steps(page)).connect, "done");
  await send({ type: "state", conn: "connected", consoleUi: { state: "ready", kind: "ready", status: 200, reason: "", next: "" }, setup: null, ...SESS });
  assert.equal(await page.textContent("#setup-title"), "CorvinOS is ready");
  assert.ok(Object.values(await steps(page)).every((s) => s === "done"));
  assert.equal(await page.isVisible("#setup-elapsed"), false, "the clock stops");
  assert.deepEqual(await visibleButtons(page), ["Close"]);
  await page.click("#setup-close");
  assert.equal(await page.isVisible("#setup"), false);
  assert.deepEqual(errors, []);
});

test("onboarding: a failed install names the failed step and offers Install again, Show the terminal; a console that does not come up offers Set CorvinOS up now and Repair (never Retry)", { skip }, async (t) => {
  const { page, send, errors, posted } = await open(t);
  await send({ type: "state", conn: "offline", setup: { canStart: false, canInstall: true, busy: null, place: "Run window", terminal: "CorvinOS install",
    hint: "The installer stopped with exit code 1. The Run window says why (git, network, proxy, disk); fix that, and the setup continues where it stopped.", progress: { checkout: true } } });
  assert.equal(await page.textContent("#setup-title"), "CorvinOS could not be installed");
  assert.equal((await steps(page)).install, "failed");
  assert.ok(await page.evaluate(() => document.getElementById("setup").classList.contains("failed")));
  assert.deepEqual(await visibleButtons(page), ["Install CorvinOS", "Show the Run window"]);
  assert.match(await page.textContent("#setup-help"), /continues where the installer stopped/);
  await page.click("#setup-install");
  assert.deepEqual((await posted("installCorvin")).at(-1), { type: "installCorvin" });

  await send({ type: "state", conn: "offline", setup: { canStart: true, canInstall: true, busy: null, hint: "CorvinOS stopped right away (exit code 1). Is port 8765 in use?", progress: { checkout: true, serve: true } } });
  assert.equal(await page.textContent("#setup-title"), "CorvinOS did not come up");
  assert.equal((await steps(page)).start, "failed");
  assert.deepEqual(await visibleButtons(page), ["Set CorvinOS up now", "Repair (run the installer again)"]);
  await page.click("#setup-repair");
  assert.deepEqual((await posted("installCorvin")).at(-1), { type: "installCorvin", repair: true });
  // Set CorvinOS up now is the setup step: the host starts the installed CorvinOS (there is no Start button and no startCorvin message, ADR-0011)
  await page.click("#setup-install");
  assert.deepEqual((await posted("installCorvin")).at(-1), { type: "installCorvin" });
  assert.equal((await posted("startCorvin")).length, 0);
  assert.equal(await page.locator("#setup-start").count(), 0);
  assert.deepEqual(errors, []);
});

test("onboarding: the steps and the buttons fit a narrow side bar (260 px) without spilling sideways", { skip }, async (t) => {
  const { page, send } = await open(t, {}, { width: 260, height: 640 });
  await send({ type: "state", conn: "offline", setup: { canStart: false, canInstall: true, busy: "installing", terminal: "CorvinOS install", startedAt: Date.now(), target: "/home/someone/with/a/very/long/path/CorvinOS", progress: {} } });
  const over = await page.evaluate(() => [...document.querySelectorAll("#setup, #setup *")].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 0.5).map((e) => e.id || e.className));
  assert.deepEqual(over, []);
  const b = await page.evaluate(() => { const r = document.getElementById("setup-show").getBoundingClientRect(); return r.bottom <= window.innerHeight && r.width > 0; });
  assert.ok(b, "Show the terminal is in view");
});

const dot = (page, id) => page.evaluate((i) => { const e = document.querySelector(`#conn-bar [data-id="${i}"]`); return e && { cls: e.className, state: e.dataset.state, role: e.getAttribute("role"), label: e.getAttribute("aria-label"), title: e.title, text: e.textContent }; }, id);
const READY = { state: "ready", kind: "ready", status: 200, reason: "", next: "" };

test("connected: two tiny dots, no text - Claude Code and the Corvin console; the words are the tooltip and the accessible name", { skip }, async (t) => {
  const { page, send, errors } = await open(t);
  await send({ type: "state", conn: "connected", consoleUrl: "http://127.0.0.1:8765", consoleUi: READY, setup: null, ...SESS });
  assert.equal(await page.isVisible("#conn-bar"), true);
  assert.equal(await page.isVisible("#status"), false, "the header does not repeat a bare Connected");
  assert.equal(await page.$$eval("#conn-bar > *", (e) => e.length), 2, "exactly two dots");
  assert.equal((await page.textContent("#conn-bar")).trim(), "", "no text in the row");
  const size = await page.$eval('#conn-bar [data-id="console"]', (e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; });
  assert.ok(size[0] <= 10 && size[1] <= 10, `tiny (${size})`);
  // grey while the host has not reported Claude Code yet
  let c = await dot(page, "claude");
  assert.equal(c.state, "unknown"); assert.equal(c.role, "img");
  assert.equal(c.label, "Claude Code: checking..."); assert.equal(c.title, c.label);
  // green: Claude Code ready + the console served
  await send({ type: "readiness", items: [{ id: "claude", label: "Claude Code", state: "ok", detail: "is ready.", version: "2.1.3" }], workspace: { name: "", path: null } });
  c = await dot(page, "claude");
  assert.equal(c.state, "ok"); assert.equal(c.label, "Claude Code: 2.1.3 · ready"); assert.match(c.cls, /\bok\b/);
  const k = await dot(page, "console");
  assert.equal(k.state, "ok"); assert.equal(k.role, "img");
  assert.equal(k.label, "Corvin console: 127.0.0.1:8765 · connected, web interface served."); assert.equal(k.title, k.label);
  // the dot colours differ per state (theme variables, not fixed)
  const colour = (id) => page.$eval(`#conn-bar [data-id="${id}"]`, (e) => getComputedStyle(e).backgroundColor);
  assert.equal(await page.isVisible("#conn-bar"), true);
  await send({ type: "state", conn: "reconnecting", setup: null, ...SESS });
  assert.equal(await page.isVisible("#conn-bar"), true, "the dots stay while reconnecting");
  assert.equal((await dot(page, "console")).state, "warn");
  assert.equal(await page.textContent("#status"), "Reconnecting...");
  assert.deepEqual(errors, []);
  void colour;
});

test("dots: each colour state with its accessible name (green, amber, red, grey)", { skip }, async (t) => {
  const { page, send, errors } = await open(t);
  const col = (id) => page.$eval(`#conn-bar [data-id="${id}"]`, (e) => getComputedStyle(e).backgroundColor);
  const NOUI = { state: "ui_unavailable", kind: "page_missing", status: 404, reason: "The console answers, but its web interface is not available. /console/ answered \"Not Found\" (HTTP 404).", next: "Restart the console." };
  const cases = [
    [{ conn: "connected", consoleUi: READY }, "ok", /connected, web interface served/],
    [{ conn: "connected", consoleUi: NOUI }, "warn", /answering, web interface not available.*Not Found/],
    [{ conn: "connected", consoleUi: null }, "unknown", /checking the web interface/],
    [{ conn: "connecting", consoleUi: null }, "warn", /connecting/],
    [{ conn: "offline", consoleUi: null, setup: { canStart: true, canInstall: true, progress: {} } }, "todo", /not reachable/],
  ];
  const seen = {};
  for (const [msg, state, re] of cases) {
    await send({ type: "state", consoleUrl: "http://127.0.0.1:8765", setup: null, ...SESS, ...msg });
    const k = await dot(page, "console");
    assert.equal(k.state, state, JSON.stringify(msg));
    assert.match(k.label, re);
    assert.equal(k.text, "");
    seen[state] = await col("console");
  }
  assert.equal(new Set(Object.values(seen)).size, 4, `four distinct colours: ${JSON.stringify(seen)}`);
  assert.deepEqual(errors, []);
});

test("connected but /console/ is not served: the onboarding view says so, 'ready' is never shown, the connect step is not done, there is no Retry button", { skip }, async (t) => {
  const { page, send, posted, errors } = await open(t);
  const NOUI = { state: "ui_unavailable", kind: "build_failed", status: 503, reason: "The console answers, but its web interface is not available. The console started without its built web interface (HTTP 503, \"build failed\").", next: "Rebuild the web interface, restart the console, then press Retry." };
  await send({ type: "state", conn: "connected", consoleUrl: "http://127.0.0.1:8765", consoleUi: NOUI, setup: null, ...SESS });
  assert.equal(await page.isVisible("#setup"), true);
  const text = await page.textContent("#setup");
  assert.match(text, /The console answers but its web interface is not available/);
  assert.match(text, /HTTP 503/);
  assert.match(text, /Rebuild the web interface/);
  assert.doesNotMatch(text, /CorvinOS is ready/);
  assert.notEqual((await steps(page)).connect, "done");
  assert.deepEqual(await visibleButtons(page), [], "no Retry: the host asks the console again by itself");
  // it serves now: the view says ready, not before
  await send({ type: "state", conn: "connected", consoleUi: READY, setup: null, ...SESS });
  assert.equal(await page.isVisible("#setup"), false);
  assert.deepEqual(errors, []);
});

const PROJECTS = { projects: [
  { id: "corvin", title: "Corvin", state: "kb_creating" },
  { id: "demo", title: "Demo app", path: "/p/demo", state: "ok" },
  { id: "other", title: "Other project", assistant_access: "read" },
  ...Array.from({ length: 30 }, (_, i) => ({ id: `p${String(i).padStart(2, "0")}`, title: `Project ${String(i).padStart(2, "0")}`, state: "ok" })),
] };

test("project picker: the chat's project marked and first, one click attaches, a project still being set up is disabled with the reason", { skip }, async (t) => {
  const { page, send, errors, posted } = await open(t, { "GET /v1/console/projects": PROJECTS });
  await send({ type: "state", conn: "connected", consoleUrl: "http://127.0.0.1:8765", setup: null, ...SESS });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo app" }, folder: null, sep: "/" });
  assert.equal(await page.isVisible("#proj-chip"), true);
  assert.equal(await page.textContent("#proj-chip .pc-text"), "Demo app");
  await page.click("#proj-chip");
  await page.waitForFunction(() => document.querySelectorAll("#proj-pop-list .pp-item").length > 30);
  const first = await page.$eval("#proj-pop-list .pp-item", (b) => ({ pid: b.dataset.pid, sel: b.getAttribute("aria-selected"), text: b.textContent }));
  assert.deepEqual([first.pid, first.sel], ["demo", "true"]);
  assert.match(first.text, /this chat/);
  const corvin = await page.$eval('#proj-pop-list [data-pid="corvin"]', (b) => ({ disabled: b.getAttribute("aria-disabled"), why: b.querySelector(".pp-why")?.textContent }));
  assert.equal(corvin.disabled, "true");
  assert.match(corvin.why, /still being set up/);
  await page.click('#proj-pop-list [data-pid="corvin"]', { force: true });
  assert.equal((await posted("attachProjectId")).length, 0, "a disabled project is never attached");
  assert.match(await page.textContent('#proj-pop-list [data-pid="other"]'), /read only/);
  // many projects: the search narrows the list, Enter takes the first match
  await page.fill("#proj-pop-filter", "project 2");
  assert.equal(await page.locator("#proj-pop-list .pp-item").count(), 10);
  await page.press("#proj-pop-filter", "Enter");
  assert.deepEqual((await posted("attachProjectId")).at(-1), { type: "attachProjectId", pid: "p20" });
  assert.equal(await page.isVisible("#proj-pop"), false, "the list closes after a choice");
  // the host confirms: the chip follows
  await send({ type: "wbContext", attached: { id: "p20", title: "Project 20" }, folder: null, sep: "/" });
  assert.equal(await page.textContent("#proj-chip .pc-text"), "Project 20");
  await page.click("#proj-chip");
  await page.click('#proj-pop-list [data-pid="other"]');
  assert.deepEqual((await posted("attachProjectId")).at(-1), { type: "attachProjectId", pid: "other" });
  await page.click("#proj-chip");
  await page.click("#proj-pop-none");
  assert.equal((await posted("detachProject")).length, 1);
  await page.click("#proj-chip");
  await page.keyboard.press("Escape");
  assert.equal(await page.isVisible("#proj-pop"), false);
  assert.deepEqual(errors, []);
});

test("project picker: offline the chip is disabled; the pin and Use in this chat refuse a project that cannot be attached", { skip }, async (t) => {
  const { page, send, errors } = await open(t, {
    "GET /v1/console/projects": PROJECTS,
    "GET /v1/console/task-tracking/items?scope=project:corvin": { items: [] },
  });
  await send({ type: "state", conn: "offline", setup: { canStart: true, canInstall: true }, ...SESS });
  assert.equal(await page.isDisabled("#proj-chip"), true);
  await send({ type: "state", conn: "connected", setup: null, ...SESS });
  assert.equal(await page.isDisabled("#proj-chip"), false);
  await send({ type: "wbContext", attached: null, folder: null, sep: "/" });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForFunction(() => document.querySelector("#view-tasks .wb-project").options.length > 0);
  await page.selectOption("#view-tasks .wb-project", "corvin");
  const pin = await page.$eval("#view-tasks .wb-pin", (b) => ({ disabled: b.disabled, title: b.title }));
  assert.equal(pin.disabled, true);
  assert.match(pin.title, /cannot be used in the chat yet/);
  await page.click('#tabs [data-view="projects"]');
  await page.waitForSelector("#proj-list .wb-card");
  const use = await page.evaluate(() => {
    const card = [...document.querySelectorAll("#proj-list .wb-card")].find((c) => c.querySelector(".wb-id")?.textContent === "corvin");
    const b = [...card.querySelectorAll("button")].find((x) => x.textContent === "Use in this chat");
    return { disabled: b.disabled, note: card.textContent };
  });
  assert.equal(use.disabled, true);
  assert.match(use.note, /still being set up/);
  assert.deepEqual(errors, []);
});

test("the console's raw attach refusal is shown as a sentence for a project still being set up", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "error", message: "The project could not be changed: only a project in state ok can be attached", project: { id: "corvin", title: "Corvin", state: "kb_creating" } });
  const text = await page.textContent("#log .line.error");
  assert.match(text, /^"Corvin" cannot be used in a chat yet: it is still being set up/);
  assert.doesNotMatch(text, /state ok/);
});

// review round 6, finding 2: the open folder's project is invalid - its own reason, not "choose it again in a moment"
test("an invalid project matching the open folder: the refused attach names the project's reason", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "info", message: "The chat could not be connected to the project: only a project in state ok can be attached",
    project: { id: "demo", title: "Demo app", state: "invalid", reason: "The project folder /p/demo no longer exists." } });
  const text = await page.textContent("#log .line.muted");
  assert.equal(text, '"Demo app" cannot be used in a chat: The project folder /p/demo no longer exists.');
  assert.doesNotMatch(text, /in a moment/);
});

// review round 1, finding 2 (drawn): a console that answers with an error shows a connection error, not a failed setup
test("an API error of a running console is a connection error with no button, not Start/Install/Retry", { skip }, async (t) => {
  const { page, send, errors } = await open(t);
  await send({ type: "state", conn: "offline", setup: { canStart: true, canInstall: true, busy: null, errorKind: "api", hint: "Login failed (HTTP 403): no session cookie", progress: { serve: true, checkout: true } } });
  assert.equal(await page.textContent("#setup-title"), "The chat cannot connect to CorvinOS");
  assert.deepEqual(await visibleButtons(page), []);
  assert.equal((await steps(page)).connect, "failed");
  assert.equal((await steps(page)).start, "done");
  assert.deepEqual(errors, []);
});

// review round 1, finding 3: an open picker follows a change of the chat's project
test("project picker: an open list follows another chat's project, so choosing the old chat's project is not a no-op", { skip }, async (t) => {
  const { page, send, errors, posted } = await open(t, { "GET /v1/console/projects": PROJECTS });
  await send({ type: "state", conn: "connected", setup: null, ...SESS });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo app" }, folder: null, sep: "/" });
  await page.click("#proj-chip");
  await page.waitForFunction(() => document.querySelectorAll("#proj-pop-list .pp-item").length > 30);
  // the chat's project changes while the list is open (another window attached one, or the host switched the chat's project)
  await send({ type: "wbContext", attached: { id: "other", title: "Other project" }, folder: null, sep: "/" });
  assert.equal(await page.getAttribute('#proj-pop-list [data-pid="demo"]', "aria-selected"), "false", "the list is drawn again");
  assert.equal(await page.getAttribute('#proj-pop-list [data-pid="other"]', "aria-selected"), "true");
  await page.click('#proj-pop-list [data-pid="demo"]');
  assert.deepEqual((await posted("attachProjectId")).at(-1), { type: "attachProjectId", pid: "demo" });
  // another chat: an open list closes
  await page.click("#proj-chip");
  await page.waitForSelector("#proj-pop:not([hidden])");
  await send({ type: "state", conn: "connected", setup: null, sid: "s2", sessions: [{ sid: "s1", title: "A" }, { sid: "s2", title: "B" }] });
  assert.equal(await page.isVisible("#proj-pop"), false);
  assert.deepEqual(errors, []);
});

// review round 1, finding 4: the list is usable with a screen reader and the keyboard
test("project picker: arrow keys move aria-activedescendant, Escape closes from inside the list, focus leaving the popup closes it", { skip }, async (t) => {
  const { page, send, errors } = await open(t, { "GET /v1/console/projects": PROJECTS });
  await send({ type: "state", conn: "connected", setup: null, ...SESS });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo app" }, folder: null, sep: "/" });
  await page.click("#proj-chip");
  await page.waitForFunction(() => document.querySelectorAll("#proj-pop-list .pp-item").length > 30);
  assert.equal(await page.getAttribute("#proj-pop-filter", "aria-controls"), "proj-pop-list");
  assert.equal(await page.getAttribute("#proj-pop-filter", "aria-expanded"), "true");
  await page.press("#proj-pop-filter", "ArrowDown");
  await page.press("#proj-pop-filter", "ArrowDown");
  const active = await page.getAttribute("#proj-pop-filter", "aria-activedescendant");
  assert.ok(active, "an active option is announced");
  const opt = await page.$eval(`#${active}`, (b) => ({ role: b.getAttribute("role"), sel: b.classList.contains("sel"), disabled: b.getAttribute("aria-disabled") === "true" }));
  assert.deepEqual(opt, { role: "option", sel: true, disabled: false });
  const ids = await page.$$eval("#proj-pop-list .pp-item", (bs) => bs.map((b) => b.id));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((i) => /^proj-opt-[a-z0-9-]+$/.test(i)));
  // Escape on a focused project (not the search field) closes and returns to the chip
  await page.focus('#proj-pop-list [data-pid="other"]');
  await page.keyboard.press("Escape");
  assert.equal(await page.isVisible("#proj-pop"), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), "proj-chip");
  assert.equal(await page.getAttribute("#proj-pop-filter", "aria-expanded"), "false");
  // Tab out of the popup into the message box closes it; a press on a disabled project does not
  await page.click("#proj-chip");
  await page.waitForSelector("#proj-pop:not([hidden])");
  await page.click('#proj-pop-list [data-pid="corvin"]', { force: true });
  assert.equal(await page.isVisible("#proj-pop"), true, "a disabled project takes no focus and keeps the list open");
  await page.focus("#input");
  await page.waitForTimeout(50);
  assert.equal(await page.isVisible("#proj-pop"), false);
  assert.deepEqual(errors, []);
});

// review round 3, finding 1: PyCharm sends no `setup` key while connecting or connected (before 0.5.3 only offline did)
test("JetBrains-shaped messages: after a successful Install the ready card closes for good, the clock stops, nothing stays busy", { skip }, async (t) => {
  const { page, send, errors } = await open(t);
  const run = { canStart: false, canInstall: true, busy: "installing", place: "Run window", terminal: "CorvinOS install", startedAt: Date.now() - 300000,
    platform: "linux", progress: { checkout: true, serve: true, consoleUp: true } };
  await send({ type: "state", conn: "offline", setup: run });
  assert.equal(await page.getAttribute("#setup", "aria-busy"), "true");
  await send({ type: "state", conn: "connecting", sid: null, sessions: [] });                       // no setup key
  await send({ type: "state", conn: "connected", consoleUi: { state: "ready", kind: "ready", status: 200, reason: "", next: "" }, sid: "s1", sessions: [{ sid: "s1", title: "A" }] });  // no setup key
  assert.equal(await page.textContent("#setup-title"), "CorvinOS is ready");
  assert.equal(await page.isVisible("#setup-elapsed"), false, "no install clock on the ready card");
  assert.equal(await page.getAttribute("#setup", "aria-busy"), "false");
  assert.equal(await page.isVisible("#setup-expect"), false);
  await page.click("#setup-close");
  assert.equal(await page.isVisible("#setup"), false);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }], recording: true });
  assert.equal(await page.isVisible("#setup"), false, "the next state message does not bring the card back");
  await page.waitForTimeout(1300);
  assert.equal(await page.isVisible("#setup"), false, "no clock redraws it");
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }], recording: false });
  assert.equal(await page.isVisible("#setup"), false);
  // offline again without a setup key (an old host): the last offline facts may stay, nothing breaks
  await send({ type: "state", conn: "offline", setup: { canStart: true, canInstall: true, busy: null, progress: { serve: true } } });
  assert.equal(await page.isVisible("#setup"), true);
  assert.deepEqual(errors, []);
});

// review round 5, finding 2 (view): an error while the chat is opened after a run ends the "Connecting the chat" step
test("after a Start, an error while the chat is opened ends 'Connecting the chat' with the error and no Retry button instead of an endless spinner", { skip }, async (t) => {
  const { page, send, errors, posted } = await open(t);
  await send({ type: "state", conn: "offline", setup: { canStart: true, canInstall: true, busy: "starting", startedAt: Date.now(), progress: {} } });
  await send({ type: "state", conn: "connecting", setup: null });
  assert.equal(await page.textContent("#setup-title"), "Connecting the chat");
  await send({ type: "error", message: "POST /v1/console/chat/sessions failed: HTTP 503" });
  assert.equal(await page.textContent("#setup-title"), "The chat could not be opened");
  assert.equal((await steps(page)).connect, "failed");
  assert.equal(await page.getAttribute('#setup-steps [data-step="connect"]', "aria-current"), null, "nothing in progress any more");
  assert.match(await page.textContent("#setup-text"), /HTTP 503/);
  assert.deepEqual(await visibleButtons(page), [], "nothing to press: the chat looks again by itself");
  // the host connects by itself: the error is gone, the steps finish
  await send({ type: "state", conn: "connecting", setup: null });
  await send({ type: "state", conn: "connected", consoleUi: { state: "ready", kind: "ready", status: 200, reason: "", next: "" }, setup: null, ...SESS });
  assert.equal(await page.textContent("#setup-title"), "CorvinOS is ready");
  assert.deepEqual(errors, []);
});
