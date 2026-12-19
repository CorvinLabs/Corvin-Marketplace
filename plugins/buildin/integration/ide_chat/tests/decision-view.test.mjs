// The Decision panel (plugin ADR-0017), in the BUILT decision view in a real Chromium: the host's `show` renders title, status and
// the Markdown body; a click on a file reference or a knowledge-entity reference posts back exactly what the chat's reader posts for
// the same link (workbench.js), so the host's existing openAt/openRef handling needs no new branch for this surface.
// Needs Playwright: PLAYWRIGHT_DIR names a directory whose node_modules has it (see tests/webview-workbench.test.mjs).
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

const html = readFileSync(join(root, "vscode/media/decision.html"), "utf8").split("{{NONCE}}").join("testnonce123");

async function open(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 420, height: 600 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(() => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type !== "refreshEfficiency") window.__posted.push(m); } });
  });
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  const posted = () => page.evaluate(() => window.__posted);
  return { page, send, posted, errors };
}

const SHOW = {
  type: "show",
  entity: { id: "ADR-0001", title: "Sessions in signed cookies", status: "accepted", project: "demo" },
  markdown: "We keep the session in a **signed cookie**; see [session.py](src/auth/session.py) and [ADR-0002](ADR-0002).",
  filePath: "src/auth/session.py",
};

test("the empty state is shown first, then the pushed entity: title, status, project, rendered Markdown and the file button", { skip }, async (t) => {
  const { page, send, errors } = await open(t);
  assert.equal(await page.isHidden("#d-empty"), false, "nothing shown yet");
  assert.equal(await page.isVisible("#d-root"), false);
  await send(SHOW);
  assert.equal(await page.isVisible("#d-empty"), false);
  assert.equal(await page.isVisible("#d-root"), true);
  assert.equal(await page.textContent("#d-title"), "Sessions in signed cookies");
  assert.match(await page.textContent("#d-meta"), /ADR-0001.*accepted/s);
  assert.match(await page.textContent("#d-meta"), /demo/);
  assert.match(await page.innerHTML("#d-body"), /<strong>signed cookie<\/strong>/);
  assert.equal(await page.textContent("#d-file-btn"), "src/auth/session.py");
  assert.deepEqual(errors, []);
});

test("a file reference in the body posts openAt; a knowledge-entity reference posts openRef; the file button posts openAt too", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send(SHOW);
  await page.click('#d-body a.md-link[data-path]');
  await page.click('#d-body a.md-link[data-kbid]');
  await page.click("#d-file-btn");
  const msgs = await posted();
  assert.deepEqual(msgs.filter((m) => m.type === "openAt"), [{ type: "openAt", path: "src/auth/session.py", line: 1 }, { type: "openAt", path: "src/auth/session.py", line: 1 }]);
  assert.deepEqual(msgs.filter((m) => m.type === "openRef"), [{ type: "openRef", ref: "ADR-0002" }]);
});

test("a later show() replaces the content; a document with no file path hides the file box", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send(SHOW);
  await send({ type: "show", entity: { id: "T-0001", title: "Password reset mail", project: "demo" }, markdown: "Send the mail.", filePath: null });
  assert.equal(await page.textContent("#d-title"), "Password reset mail");
  assert.equal(await page.textContent("#d-body"), "Send the mail.");
  assert.equal(await page.isVisible("#d-file-box"), false);
});
