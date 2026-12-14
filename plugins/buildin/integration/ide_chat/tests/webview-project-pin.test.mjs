// Tasks and Knowledge: the project selector starts on the chat's (pinned) project, switching it shows another project's knowledge base,
// and a pin button next to the selector makes the viewed project the chat's project with one click. Real Chromium, a fake host (no IDE,
// no console, no network), the same harness as webview-acceptance.test.mjs.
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
  const posted = (type) => page.evaluate((ty) => window.__posted.filter((m) => m.type === ty), type);
  return { page, send, errors, posted };
}

const PROJECTS = { projects: [
  { id: "corvin", title: "Corvin" },
  { id: "demo", title: "Demo app", path: "/p/demo" },
  { id: "other", title: "Other project" },
] };
const task = (title) => [{ id: `i-${title}`, kind: "task", title, status: "open", parent_id: null, child_ids: [] }];
const FIX = {
  "GET /v1/console/projects": PROJECTS,
  "GET /v1/console/task-tracking/items?scope=project:corvin": { items: task("T-0001 · Corvin task") },
  "GET /v1/console/task-tracking/items?scope=project:demo": { items: task("T-0002 · Demo task") },
  "GET /v1/console/task-tracking/items?scope=project:other": { items: task("T-0003 · Other task") },
};
const sel = (page, view) => page.inputValue(`#view-${view} .wb-project`);
const pin = (page, view) => page.evaluate((v) => {
  const b = document.querySelector(`#view-${v} .wb-pin`);
  return b ? { pressed: b.getAttribute("aria-pressed"), disabled: b.disabled, title: b.title, label: b.getAttribute("aria-label") } : null;
}, view);

async function start(t, attached) {
  const o = await open(t, FIX);
  await o.send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }] });
  await o.send({ type: "wbContext", attached, folder: null, sep: "/" });
  return o;
}

test("Tasks and Knowledge both start on the chat's pinned project; its pin is pressed and the option says so", { skip }, async (t) => {
  const o = await start(t, { id: "demo", title: "Demo app" });
  await o.page.click('#tabs [data-view="tasks"]');
  await o.page.waitForFunction(() => /Demo task/.test(document.getElementById("view-tasks").textContent));
  for (const view of ["tasks", "kb"]) {
    assert.equal(await sel(o.page, view), "demo", `${view} starts on the pinned project`);
    const p = await pin(o.page, view);
    assert.ok(p, `${view} has a pin button`);
    assert.equal(p.pressed, "true", `${view}: the pinned project's pin is pressed`);
    assert.equal(p.disabled, true, `${view}: nothing to pin, it is the chat's project already`);
    assert.match(p.title, /chat works in/i);
  }
  const options = await o.page.$$eval("#view-tasks .wb-project option", (n) => n.map((x) => x.textContent));
  assert.ok(options.some((x) => /Demo app.*\(this chat\)/.test(x)), "the pinned project is marked in the list");
  assert.equal(options.length, 3, "every project of the console can be chosen");
  assert.deepEqual(o.errors, []);
});

test("switching the project in Tasks shows its tasks, moves the Knowledge selector along, and the pin offers to make it the chat's project", { skip }, async (t) => {
  const o = await start(t, { id: "demo", title: "Demo app" });
  await o.page.click('#tabs [data-view="tasks"]');
  await o.page.waitForFunction(() => /Demo task/.test(document.getElementById("view-tasks").textContent));
  await o.page.selectOption("#view-tasks .wb-project", "other");
  await o.page.waitForFunction(() => /Other task/.test(document.getElementById("view-tasks").textContent));
  assert.equal(await sel(o.page, "kb"), "other", "both selectors show the project that is viewed");
  for (const view of ["tasks", "kb"]) {
    const p = await pin(o.page, view);
    assert.equal(p.pressed, "false", `${view}: a project the chat does not work in is not pinned`);
    assert.equal(p.disabled, false, `${view}: it can be pinned`);
    assert.match(p.title, /Use this project in the chat/);
  }
  assert.deepEqual(await o.posted("attachProjectId"), [], "viewing another project never changes the chat's project by itself");
});

for (const view of ["tasks", "kb"]) {
  test(`the pin in ${view} makes the viewed project the chat's project, and the views follow it`, { skip }, async (t) => {
    const o = await start(t, { id: "demo", title: "Demo app" });
    await o.page.click('#tabs [data-view="tasks"]');
    await o.page.waitForFunction(() => /Demo task/.test(document.getElementById("view-tasks").textContent));
    await o.page.selectOption("#view-tasks .wb-project", "other");
    await o.page.waitForFunction(() => /Other task/.test(document.getElementById("view-tasks").textContent));
    if (view === "kb") await o.page.click('#tabs [data-view="kb"]');
    await o.page.click(`#view-${view} .wb-pin`);
    assert.deepEqual(await o.posted("attachProjectId"), [{ type: "attachProjectId", pid: "other" }]);
    // the host attached it and says so
    await o.send({ type: "wbContext", attached: { id: "other", title: "Other project" }, folder: null, sep: "/" });
    for (const v of ["tasks", "kb"]) {
      const p = await pin(o.page, v);
      assert.equal(p.pressed, "true", `${v}: pressed once the chat works in that project`);
      assert.equal(p.disabled, true);
      assert.equal(await sel(o.page, v), "other");
    }
    const options = await o.page.$$eval("#view-tasks .wb-project option", (n) => n.map((x) => x.textContent));
    assert.ok(options.some((x) => /Other project.*\(this chat\)/.test(x)) && !options.some((x) => /Demo app.*\(this chat\)/.test(x)));
    assert.deepEqual(o.errors, []);
  });
}

test("when the chat's project changes elsewhere, a project picked earlier no longer holds: the views move to the new pinned project", { skip }, async (t) => {
  const o = await start(t, { id: "demo", title: "Demo app" });
  await o.page.click('#tabs [data-view="tasks"]');
  await o.page.selectOption("#view-tasks .wb-project", "corvin");
  await o.page.waitForFunction(() => /Corvin task/.test(document.getElementById("view-tasks").textContent));
  await o.send({ type: "wbContext", attached: { id: "other", title: "Other project" }, folder: null, sep: "/" });
  await o.page.waitForFunction(() => /Other task/.test(document.getElementById("view-tasks").textContent));
  assert.equal(await sel(o.page, "tasks"), "other");
});

test("with no project in the chat the selector starts on the folder's project and the pin is offered; the buttons are named for screen readers", { skip }, async (t) => {
  const o = await open(t, FIX);
  await o.send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }] });
  await o.send({ type: "wbContext", attached: null, folder: { id: "demo" }, sep: "/" });
  await o.page.click('#tabs [data-view="tasks"]');
  await o.page.waitForFunction(() => /Demo task/.test(document.getElementById("view-tasks").textContent));
  assert.equal(await sel(o.page, "tasks"), "demo");
  const p = await pin(o.page, "tasks");
  assert.equal(p.pressed, "false");
  assert.equal(p.disabled, false);
  assert.ok(p.label && /project/i.test(p.label), "the pin has an accessible name");
  await o.page.click("#view-tasks .wb-pin");
  assert.deepEqual(await o.posted("attachProjectId"), [{ type: "attachProjectId", pid: "demo" }]);
});
