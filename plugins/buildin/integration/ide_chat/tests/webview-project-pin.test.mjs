// Tasks, Knowledge and CorvinTV have no project dropdown: the project is the chat's (or the open folder's), and another one is activated
// on the Projects tab or in the chat. Real Chromium, a fake host (no IDE, no console, no network), the same harness as webview-acceptance.test.mjs.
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

async function start(t, attached, folder = null) {
  const o = await open(t, FIX);
  await o.send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }] });
  await o.send({ type: "wbContext", attached, folder, sep: "/" });
  return o;
}
const tasksText = (page) => page.evaluate(() => document.getElementById("view-tasks").textContent);

test("Tasks, Knowledge and CorvinTV have no project dropdown and no pin; Tasks shows the chat's project", { skip }, async (t) => {
  const o = await start(t, { id: "demo", title: "Demo app" });
  await o.page.click('#tabs [data-view="tasks"]');
  await o.page.waitForFunction(() => /Demo task/.test(document.getElementById("view-tasks").textContent));
  assert.equal(await o.page.$(".wb-project"), null);
  assert.equal(await o.page.$(".wb-pin"), null);
  assert.deepEqual(o.errors, []);
});

test("with no project in the chat the views start on the open folder's project", { skip }, async (t) => {
  const o = await start(t, null, { id: "demo" });
  await o.page.click('#tabs [data-view="tasks"]');
  await o.page.waitForFunction(() => /Demo task/.test(document.getElementById("view-tasks").textContent));
  assert.deepEqual(o.errors, []);
});

test("a project activated on the Projects tab (Tasks button) is the one Tasks shows; the chat's project is not changed by it", { skip }, async (t) => {
  const o = await start(t, { id: "demo", title: "Demo app" });
  await o.page.click('#tabs [data-view="projects"]');
  await o.page.waitForSelector("#proj-list .wb-card");
  await o.page.evaluate(() => {
    const card = [...document.querySelectorAll("#proj-list .wb-card")].find((c) => c.querySelector(".wb-id")?.textContent === "other");
    [...card.querySelectorAll("button")].find((x) => x.textContent === "Tasks").click();
  });
  await o.page.waitForFunction(() => /Other task/.test(document.getElementById("view-tasks").textContent));
  assert.doesNotMatch(await tasksText(o.page), /Demo task/);
  assert.deepEqual(await o.posted("attachProjectId"), []);
});

test("when the chat's project changes, the views move to it, even after another project was activated on the Projects tab", { skip }, async (t) => {
  const o = await start(t, { id: "demo", title: "Demo app" });
  await o.page.click('#tabs [data-view="projects"]');
  await o.page.waitForSelector("#proj-list .wb-card");
  await o.page.evaluate(() => {
    const card = [...document.querySelectorAll("#proj-list .wb-card")].find((c) => c.querySelector(".wb-id")?.textContent === "corvin");
    [...card.querySelectorAll("button")].find((x) => x.textContent === "Tasks").click();
  });
  await o.page.waitForFunction(() => /Corvin task/.test(document.getElementById("view-tasks").textContent));
  await o.send({ type: "wbContext", attached: { id: "other", title: "Other project" }, folder: null, sep: "/" });
  await o.page.waitForFunction(() => /Other task/.test(document.getElementById("view-tasks").textContent));
});
