// The "what now" card of a project that is set up (0.6.3): the model without a browser, then the card and the "New project instead"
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

test("the chat has no first-steps card and no empty-chat hint: nothing blue above the first message", () => {
  assert.equal(M.startersView, undefined, "the model no longer builds a card");
  assert.equal(template.includes('id="starters"'), false);
  assert.equal(template.includes("Pick a first step"), false);
  assert.equal(template.includes("when context is on"), false);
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
