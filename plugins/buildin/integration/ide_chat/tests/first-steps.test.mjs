// The "what now" card of a project that is set up (0.6.1): the model without a browser, then the card and the "New project instead"
// link in a real Chromium with a fake host (same harness as webview-onboarding.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const M = (() => {
  const box = {};
  new Function("window", readFileSync(join(root, "shared/webview/onboard-model.js"), "utf8"))(box);
  return box.CorvinOnboardModel;
})();
let chromium = null;
try { chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium; } catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const template = readFileSync(join(root, "vscode/media/chat.html"), "utf8");

test("startersView: only for a connected, fully set up project with an empty, idle chat; three prompts, the project named", () => {
  const ok = { connected: true, projectOk: true, empty: true, busy: false, title: "Demo" };
  const v = M.startersView(ok);
  assert.equal(v.title, "Demo is ready");
  assert.deepEqual(v.chips.map((c) => c.id), ["overview", "tasks", "decision"]);
  assert.ok(v.chips.every((c) => c.label && c.prompt && !c.prompt.startsWith("/")), "plain prompts, never a slash command");
  for (const off of [{ connected: false }, { projectOk: false }, { empty: false }, { busy: true }]) assert.equal(M.startersView({ ...ok, ...off }), null, JSON.stringify(off));
  assert.equal(M.startersView({ ...ok, title: "  " }).title, "your project is ready");
  assert.equal(M.startersView({ ...ok, title: "x".repeat(200) }).title.length, 60 + " is ready".length);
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
const READY = { type: "readiness", items: [{ id: "project", label: "Project", state: "ok", detail: "set up" }], workspace: { name: "demo", path: "/p/demo", projectId: "demo", canConvert: false } };

test("first steps: shown for a ready project with an empty chat; a click sends that prompt as an ordinary message and hides the card", { skip }, async (t) => {
  const { page, send, errors, posted } = await open(t);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A chat" }] });
  await send(READY);
  await page.waitForSelector("#starters:not([hidden])");
  assert.equal(await page.textContent("#starters .st-title"), "demo is ready");
  assert.equal(await page.$$eval("#starters .st-chips button", (b) => b.length), 3);
  await page.click("#starters .st-chips button:nth-child(2)");
  const sent = await posted("send");
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /plan the next steps as tasks/i);
  assert.equal(await page.$eval("#starters", (e) => e.hidden), true);
  assert.deepEqual(errors, []);
});

test("first steps: not shown for a project that still needs setup, nor when the chat already has a message", { skip }, async (t) => {
  const { page, send, errors } = await open(t);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A chat" }] });
  await send({ ...READY, items: [{ id: "project", label: "Project", state: "warn", detail: "read only", action: { id: "allow_write", label: "Allow Corvin to edit files" } }] });
  await page.waitForTimeout(50);
  assert.equal(await page.$eval("#starters", (e) => e.hidden), true, "read-only project: the Project row asks first");
  await send(READY);
  await page.waitForSelector("#starters:not([hidden])");
  await page.evaluate(() => window.CorvinChatUi.bubble("user", "hello"));
  await page.waitForFunction(() => document.getElementById("starters").hidden);
  assert.deepEqual(errors, []);
});

test("New project instead: with a folder open the wizard offers a NEW project (name field, new-window note), the folder is left alone", { skip }, async (t) => {
  const { page, send, errors, posted } = await open(t);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A chat" }] });
  await send({ type: "readiness", items: [], workspace: { name: "folder", path: "/p/folder", projectId: null, canConvert: true } });
  await page.waitForSelector("#convert:not([hidden])");
  await page.click("#convert-new");
  await page.waitForSelector("#wizard:not([hidden])");
  assert.equal(await page.$eval("#wizard-name", (e) => e.hidden), false, "a name is asked: this is a new project, not the open folder");
  assert.match(await page.textContent("#wizard-mode"), /opens in a new window; the open folder stays as it is/);
  assert.equal((await posted("api")).some((m) => m.path === "/v1/console/projects/adopt"), false, "nothing adopted");
  assert.deepEqual(errors, []);
});
