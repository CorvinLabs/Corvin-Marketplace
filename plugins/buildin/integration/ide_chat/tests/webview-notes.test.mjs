// A note typed while an answer runs: a message of its own in the side chat's colour, and never lost (chat.js).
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
const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8")
  .split("{{NONCE}}").join("testnonce123").split("{{THEME_CSS}}").join("");
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";

async function open(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type !== "refreshEfficiency") window.__posted.push(m); } });
  });
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  const posted = () => page.evaluate(() => window.__posted);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  const type = async (text) => { await page.fill("#input", text); await page.press("#input", "Enter"); };
  return { page, send, posted, type };
}

test("a note looks like a message; one the answer cannot take is sent as a message afterwards", { skip }, async (t) => {
  const { page, send, posted, type } = await open(t);
  await type("first question");
  await type("and one more thing");
  const note = (await posted()).at(-1);
  assert.equal(note.type, "btw");
  assert.match(note.clientId, /^[A-Za-z0-9_-]{8,64}$/);
  assert.equal(await page.locator(".msg.user.note .body").textContent(), "and one more thing");
  const colour = (s) => page.$eval(s, (e) => getComputedStyle(e).backgroundColor);
  assert.notEqual(await colour(".msg.user.note .body"), await colour(".msg.user:not(.note) .body"));

  await send({ type: "btwState", clientId: note.clientId, status: "undelivered" });
  assert.equal((await posted()).at(-1).type, "btw", "not sent into the running answer");
  await send({ type: "event", event: { type: "done" } });
  await page.waitForFunction(() => window.__posted.at(-1).type === "send");
  assert.equal((await posted()).at(-1).text, "and one more thing");
  assert.equal(await page.locator(".msg.user.note").count(), 0, "it is an ordinary message now");
});

test("a refused note stays marked and is not sent again", { skip }, async (t) => {
  const { page, send, posted, type } = await open(t);
  await type("q");
  await type("secret");
  const note = (await posted()).at(-1);
  await send({ type: "btwState", clientId: note.clientId, status: "refused", reason: "gate" });
  await send({ type: "event", event: { type: "done" } });
  assert.equal((await posted()).filter((m) => m.type === "send").length, 1);
  assert.match(await page.locator(".msg.user.note.refused .role").textContent(), /not sent: gate/);
});
