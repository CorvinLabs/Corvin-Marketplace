// The task view switcher (plugin ADR-0007): the tab order, the switcher, the contract every view is drawn through, and the allowlist for the
// read-only endpoints the Team and Activity views use. Real Chromium, fake host.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isAllowedApi } from "../shared/client/corvin-client.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");

const ITEMS = [
  { id: "i1", kind: "initiative", title: "I-01 · Demo", status: "in_progress", parent_id: null, child_ids: ["e1"], external_ref: "kb:01AAAAAAAAAAAAAAAAAAAAAAA1@demo", rollup: { descendants: 3, progress: 33, counts: { open: 1, complete: 1 } } },
  { id: "e1", kind: "epic", title: "E-001 · Login", status: "open", parent_id: "i1", child_ids: ["t1", "t2"], external_ref: "kb:01AAAAAAAAAAAAAAAAAAAAAAA2@demo" },
  { id: "t1", kind: "task", title: "T-0001 · Password reset mail", status: "open", parent_id: "e1", child_ids: [], external_ref: "kb:01AAAAAAAAAAAAAAAAAAAAAAA3@demo" },
  { id: "t2", kind: "task", title: "T-0002 · Session cookie", status: "complete", parent_id: "e1", child_ids: [], external_ref: "kb:01AAAAAAAAAAAAAAAAAAAAAAA4@demo" },
];
const FIX = {
  "GET /v1/console/projects": { projects: [{ id: "demo", title: "Demo app", path: "/p/demo" }] },
  "GET /v1/console/task-tracking/items?scope=project:demo": { items: ITEMS },
};

async function open(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 760 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript((fix) => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => {
      window.__posted.push(m);
      if (m.type === "api") {
        const key = `${m.method} ${m.path}`;
        setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: key in fix ? { type: "apiResult", id: m.id, ok: true, data: fix[key] } : { type: "apiResult", id: m.id, ok: false, error: { message: `no fixture for ${key}` } } })), 5);
      }
    } });
  }, FIX);
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo app" }, folder: { id: "demo" }, sep: "/" });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  return { page, send, errors };
}

test("Projects comes right after Chat in the tab row", { skip }, async (t) => {
  const { page } = await open(t);
  assert.deepEqual(await page.$$eval("#tabs [data-view]", (n) => n.map((x) => x.dataset.view)), ["chat", "projects", "tasks", "kb", "video"]);
});

test("the switcher offers List, Board, Table, Timeline, Graph, Team and Activity as symbols with a tooltip; List is the default and unchanged", { skip }, async (t) => {
  const { page, errors } = await open(t);
  const buttons = await page.$$eval("#tasks-views [data-tv]", (n) => n.map((b) => ({ tv: b.dataset.tv, title: b.title, label: b.getAttribute("aria-label"), svg: !!b.querySelector("svg"), text: b.textContent.trim() })));
  assert.deepEqual(buttons.map((b) => b.tv), ["list", "board", "table", "timeline", "graph", "team", "activity"]);
  for (const b of buttons) assert.ok(b.title && b.label && b.svg && b.text === "", `${b.tv} is a symbol with a tooltip and an aria-label`);
  assert.equal(await page.getAttribute('#tasks-views [data-tv="list"]', "aria-pressed"), "true");
  assert.equal(await page.isVisible("#tasks-list"), true);
  assert.equal(await page.isHidden("#tasks-host"), true);
  assert.equal(await page.locator("#tasks-list .wb-row").count() > 0, true);
  assert.deepEqual(errors, []);
});

test("a view is drawn through TaskViews with the project's items and the filter; the choice is remembered; the list comes back", { skip }, async (t) => {
  const { page, errors } = await open(t);
  await page.evaluate(() => {
    window.__draws = [];
    window.TaskViews.register("board", (host, env) => {
      window.__draws.push({ n: env.items.length, pid: env.pid, q: env.q, status: env.status, vis: env.items.filter(env.visible).map((i) => i.id), has: ["open", "ask", "api", "refresh", "shortId", "uidOf", "byId", "now", "projectTitle"].filter((k) => k in env) });
      host.appendChild(Object.assign(document.createElement("div"), { id: "probe", textContent: `${env.items.length} items` }));
      return { dispose() { window.__disposed = (window.__disposed || 0) + 1; } };
    });
  });
  await page.click('#tasks-views [data-tv="board"]');
  assert.equal(await page.isHidden("#tasks-list"), true);
  assert.equal(await page.isVisible("#tasks-host"), true);
  assert.equal(await page.textContent("#probe"), "4 items");
  const d0 = (await page.evaluate(() => window.__draws)).at(-1);
  assert.equal(d0.pid, "demo");
  assert.deepEqual(d0.has.sort(), ["api", "ask", "byId", "now", "open", "projectTitle", "refresh", "shortId", "uidOf"]);
  assert.match(await page.textContent("#tasks-summary"), /1 open.*1 done/s, "the counts stay above every view");
  await page.fill("#tasks-filter", "cookie");
  await page.waitForTimeout(260);                     // the filter applies once typing pauses (200 ms)
  const d1 = (await page.evaluate(() => window.__draws)).at(-1);
  assert.equal(d1.q, "cookie");
  assert.deepEqual(d1.vis.sort(), ["e1", "i1", "t2"], "a match keeps its ancestors visible");
  assert.ok(await page.evaluate(() => window.__disposed >= 1), "the previous drawing is disposed before the next");
  assert.equal(await page.evaluate(() => localStorage.getItem("corvinos.tasks.view")), "board");
  await page.click('#tasks-views [data-tv="list"]');
  assert.equal(await page.isVisible("#tasks-list"), true);
  assert.equal(await page.isHidden("#tasks-host"), true);
  assert.deepEqual(errors, []);
});

test("a view that throws or is missing says so and the switcher keeps working", { skip }, async (t) => {
  const { page } = await open(t);
  await page.evaluate(() => { window.TaskViews.register("table", () => { throw new Error("boom"); }); window.TaskViews.views.delete("timeline"); });
  await page.click('#tasks-views [data-tv="table"]');
  assert.match(await page.textContent("#tasks-host"), /The table view failed: boom/);
  await page.click('#tasks-views [data-tv="timeline"]');
  assert.match(await page.textContent("#tasks-host"), /timeline view is not available/);
  await page.click('#tasks-views [data-tv="list"]');
  assert.equal(await page.isVisible("#tasks-list"), true);
});

test("the read-only endpoints of the Team and Activity views pass the allowlist, nothing that writes or leaves the project does", () => {
  for (const [m, p] of [
    ["GET", "/v1/console/task-tracking/team/members?scope=project:demo"],
    ["GET", "/v1/console/task-tracking/kb/week?scope=project:demo"],
    ["GET", "/v1/console/task-tracking/kb/week?week=2026-W50&scope=project:demo"],
    ["GET", "/v1/console/task-tracking/kb/week?scope=project:demo&week=2026-W50"],
    ["GET", "/v1/console/task-tracking/items/i1/kb-history"],
    ["GET", "/v1/console/initiatives/tasks"],
    ["GET", "/v1/console/initiatives/tasks?types=chat,acs&finished_limit=100"],
    ["GET", "/v1/console/initiatives/tasks?finished_limit=100&finished_since=1797200000"],
  ]) assert.ok(isAllowedApi(m, p), `${m} ${p}`);
  for (const [m, p] of [
    ["POST", "/v1/console/task-tracking/team/members?scope=project:demo"],
    ["POST", "/v1/console/task-tracking/team/members/M-0001/verify?scope=project:demo"],
    ["GET", "/v1/console/task-tracking/team/members"],
    ["GET", "/v1/console/task-tracking/team/members?scope=project:../x"],
    ["GET", "/v1/console/task-tracking/kb/week?week=2026-W50"],
    ["GET", "/v1/console/task-tracking/items/a/b/kb-history"],
    ["POST", "/v1/console/task-tracking/items/i1/kb-assign"],
    ["POST", "/v1/console/task-tracking/items/i1/kb-transition"],
    ["GET", "/v1/console/initiatives/tasks?types=chat;rm"],
    ["DELETE", "/v1/console/initiatives/tasks"],
  ]) assert.ok(!isAllowedApi(m, p), `${m} ${p} must be refused`);
});
