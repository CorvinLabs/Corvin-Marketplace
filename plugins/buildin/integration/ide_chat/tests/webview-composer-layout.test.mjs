// The attach buttons (Files, Folder) sit at the LEFT end of the context row, as one tidy group, with the context switch and the
// active-file chip after them. Real Chromium, a fake host (no IDE, no console, no network), the same harness as webview-fixes.test.mjs.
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
const css = readFileSync(join(root, "shared/webview/chat.css"), "utf8");

async function open(t, { width = 440, height = 640 } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type !== "refreshEfficiency") window.__posted.push(m); } });
  });
  const body = template.split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  await send({ type: "context", file: "/work/some/deeply/nested/folder/with_a_rather_long_file_name_for_the_chip.py", line: 3, selectionLines: 12 });
  const box = async (sel) => {
    const b = await page.locator(sel).boundingBox();
    assert.ok(b, `${sel} is visible`);
    return b;
  };
  return { page, send, errors, box };
}

for (const width of [320, 440, 1200]) {
  test(`the attach buttons are the left end of the context row, grouped, and nothing is cut at ${width}px`, { skip }, async (t) => {
    const { box, errors } = await open(t, { width });
    const files = await box("#attach-files");
    const folder = await box("#attach-folder");
    const toggle = await box("#ctx-toggle");
    const chip = await box("#ctx-label");
    const row = await box(".ctx");
    // order from the left: Files, Folder, the context switch, the active-file chip
    assert.ok(files.x < folder.x, "Files is left of Folder");
    assert.ok(folder.x + folder.width <= toggle.x, "Folder ends before the context switch");
    assert.ok(toggle.x + toggle.width <= chip.x, "the context switch ends before the chip");
    // the group starts at the row's left padding, not at its right edge
    assert.ok(files.x - row.x <= 16, `Files starts at the left edge of the row (${files.x - row.x}px in)`);
    assert.ok(files.x + files.width < row.x + row.width / 2, "Files is in the left half of the row");
    // one line: the same vertical centre for every item
    const mid = (b) => b.y + b.height / 2;
    for (const b of [folder, toggle, chip]) assert.ok(Math.abs(mid(b) - mid(files)) <= 2, "one tidy line");
    // the two attach buttons are one group: touching or a few px apart, the same size
    assert.ok(folder.x - (files.x + files.width) <= 4, "Files and Folder form a group");
    assert.equal(Math.round(files.width), Math.round(folder.width));
    assert.equal(Math.round(files.height), Math.round(folder.height));
    // nothing leaves the window (the long chip shrinks instead)
    for (const b of [files, folder, toggle, chip]) assert.ok(b.x >= 0 && b.x + b.width <= width, `inside the ${width}px window`);
    assert.deepEqual(errors, []);
  });
}

test("the buttons still do their job and keep their accessible names; the ctx-actions group is labelled", { skip }, async (t) => {
  const { page, errors } = await open(t);
  await page.click("#attach-files");
  await page.click("#attach-folder");
  const posted = await page.evaluate(() => window.__posted.filter((m) => m.type === "attachPick"));
  assert.deepEqual(posted, [{ type: "attachPick", kind: "files" }, { type: "attachPick", kind: "folder" }]);
  assert.equal(await page.getAttribute("#attach-files", "aria-label"), "Attach files");
  assert.equal(await page.getAttribute("#attach-folder", "aria-label"), "Attach a folder");
  assert.equal(await page.getAttribute(".ctx-actions", "role"), "group");
  assert.match(await page.getAttribute(".ctx-actions", "aria-label") ?? "", /attach/i);
  // keyboard: the attach group comes first in the tab order of the row
  await page.focus("#attach-files");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.id), "attach-folder");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.id), "attach-sketch", "the sketch button (0.6.31) is the group's third member");
  assert.equal(await page.getAttribute("#attach-sketch", "aria-label"), "Draw a sketch");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.id), "open-side-chat", "the side-chat button (0.6.86) closes the attach group, right after the sketch tool");
  assert.equal(await page.getAttribute("#open-side-chat", "aria-label"), "Open side chat");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.id), "ctx-toggle");
  assert.deepEqual(errors, []);
});

test("the stylesheet no longer pushes the attach group to the right edge", () => {
  assert.doesNotMatch(css, /\.ctx-actions\s*\{[^}]*margin-left:\s*auto/);
});
