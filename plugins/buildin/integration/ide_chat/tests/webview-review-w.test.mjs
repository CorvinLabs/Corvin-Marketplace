// Review findings W1-W3 on the shared webview (VS Code and PyCharm show the same page), in real Chromium with a fake host.
// W1: the Install/Start card stays visible on every tab when the console is offline. W2: a failed older spoken summary does not end the
// waiting of a newer one. W3: a refresh asked for in Board or List also makes Team read its team again.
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

const FIX = {
  "GET /v1/console/projects": { projects: [{ id: "demo", title: "Demo app", path: "/p/demo" }] },
  "GET /v1/console/task-tracking/items?scope=project:demo": { items: [{ id: "t1", kind: "task", title: "T-0001 · One task", status: "open", parent_id: null, child_ids: [], assignee: "octocat" }] },
  "GET /v1/console/task-tracking/team/members?scope=project:demo": { members: [{ member_id: "M-0001", github_login: "octocat", name: "Octo Cat", kind: "human", active: true, erased: false, verified: true }] },
};

async function open(t, fix = FIX) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 760 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript((fix) => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => {
      window.__posted.push(m);
      if (m.type !== "api") return;
      const key = `${m.method} ${m.path}`;
      const reply = key in fix ? { type: "apiResult", id: m.id, ok: true, data: fix[key] } : { type: "apiResult", id: m.id, ok: false, error: { message: `no fixture for ${key}` } };
      setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: reply })), 5);
    } });
  }, fix);
  const body = template.split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  return { page, send, errors };
}

test("W1: offline, the setup card is visible on the Tasks, Knowledge and Projects tabs too, not only in Chat", { skip }, async (t) => {
  const { page, send, errors } = await open(t, {});
  await send({ type: "state", conn: "offline", sid: null, sessions: [], setup: { canStart: true, canInstall: true } });
  assert.equal(await page.isVisible("#setup"), true, "visible in Chat");
  for (const v of ["tasks", "kb", "projects"]) {
    const tab = page.locator(`#tabs [data-view="${v}"]`);
    if (!(await tab.count())) continue;
    await tab.click();
    await page.waitForTimeout(150);
    assert.equal(await page.isVisible("#setup"), true, `the setup card is visible on the ${v} tab`);
    assert.equal(await page.isVisible("#setup-install"), true, `the setup step (Retry) is reachable on the ${v} tab`);
    for (const other of ["#convert", "#onboard", "#activity"]) {
      await page.evaluate((s) => { document.querySelector(s).hidden = false; }, other);
      assert.equal(await page.isVisible(other), false, `${other} (a chat part) stays hidden on the ${v} tab`);
      await page.evaluate((s) => { document.querySelector(s).hidden = true; }, other);
    }
  }
  // online again: the card goes, and on a non-chat tab nothing of the chat's cards area shows
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }], setup: null });
  assert.equal(await page.isVisible("#setup"), false);
  assert.deepEqual(errors, []);
});

async function twoSummaries(page, send) {
  for (const q of ["q1", "q2"]) {
    await page.fill("#input", q);
    await page.press("#input", "Enter");
    await send({ type: "event", event: { type: "delta", text: `answer to ${q}` } });
    await send({ type: "event", event: { type: "done" } });
  }
  return page.evaluate(() => window.__posted.filter((m) => m.type === "speak").map((m) => m.id));
}

test("W2: with a host that sends speakDone, 'Speech output failed' for the older summary does not end the newer one's waiting", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }], voiceOut: true, speakDone: true });
  const speaking = () => page.$eval("#speak", (b) => b.classList.contains("speaking"));
  const ids = await twoSummaries(page, send);
  assert.equal(ids.length, 2);
  assert.equal(await speaking(), true);
  await send({ type: "info", message: "Speech output failed: no engine" });     // about the older one; the host goes on with the newer one
  assert.equal(await speaking(), true, "the newer summary is still being prepared: the button keeps showing it");
  await send({ type: "speakDone", id: ids[1] });
  assert.equal(await speaking(), false, "its own speakDone ends it");
});

test("W2: a host without speakDone still gets the fallback: 'Speech output failed' ends the waiting", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }], voiceOut: true });
  const speaking = () => page.$eval("#speak", (b) => b.classList.contains("speaking"));
  await twoSummaries(page, send);
  assert.equal(await speaking(), true);
  await send({ type: "info", message: "Speech output failed: no engine" });
  assert.equal(await speaking(), false);
});

test("W3: a refresh in Board (or List) is remembered for Team: Team reads its team again instead of showing the old one", { skip }, async (t) => {
  const { page, send, errors } = await open(t);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }] });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo app" }, folder: { id: "demo" }, sep: "/" });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  const memberReads = async () => (await page.evaluate(() => window.__posted)).filter((m) => m.type === "api" && m.path.startsWith("/v1/console/task-tracking/team/members")).length;
  await page.click('#tasks-views [data-tv="team"]');
  await page.waitForTimeout(150);
  assert.equal(await memberReads(), 1);
  for (const v of ["board", "list"]) {
    await page.click(`#tasks-views [data-tv="${v}"]`);
    await page.waitForTimeout(100);
    await page.click("#view-tasks .wb-refresh");
    await page.waitForTimeout(150);
    await page.click('#tasks-views [data-tv="team"]');
    await page.waitForTimeout(150);
  }
  assert.equal(await memberReads(), 3, "each refresh asked for in another view made Team read the team again");
  // and back and forth without a refresh: the kept team is used, no new read
  await page.click('#tasks-views [data-tv="board"]');
  await page.waitForTimeout(80);
  await page.click('#tasks-views [data-tv="team"]');
  await page.waitForTimeout(150);
  assert.equal(await memberReads(), 3, "no refresh, no new read");
  assert.deepEqual(errors, []);
});
