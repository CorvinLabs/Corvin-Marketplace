// CONCEPT-0171: the canvas panel wired into the side chat (ADR-2371/CONCEPT-0154 backend) - a persistent, multi-canvas
// drawing surface the person and the agent share. Real Chromium, fake host, the real built sideChat.html - mounts through
// the actual toggle/panel wiring in side-chat.js + canvas-panel.js, not a direct call into either module. Needs Playwright:
// PLAYWRIGHT_DIR names a directory whose node_modules has it (playwright requires Node 20+; run this file with such a
// node binary, e.g. PLAYWRIGHT_DIR=... node20+ --test tests/webview-side-chat-canvas.test.mjs).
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
const html = readFileSync(join(root, "vscode/media/sideChat.html"), "utf8").split("{{NONCE}}").join("testnonce123");

const CANVAS_EMPTY = { canvas_id: "cv1", tenant_id: "_default", owner_scope: "chat", owner_ref: "s1", title: "Untitled",
  order: 0, version: 0, layers: [], created_at: 0, updated_at: 0, agent_inbox_path: "/tmp/cv1/agent_ops_inbox.jsonl" };

async function open(t) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => window.__posted.push(m) });
  });
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent("message", { data: d })), data);
  const posted = () => page.evaluate(() => window.__posted.slice());
  const lastOfType = async (type) => { const all = await posted(); return all.filter((m) => m.type === type).at(-1); };
  await send({ type: "state", main: { sid: "m1", title: "Main chat", running: false } });
  await send({ type: "history", turns: [] });
  await send({ type: "board", board: { version: 1, cards: [] } });
  return { page, send, posted, lastOfType, errors };
}

test("the canvas panel is mounted lazily: no canvasList until the toggle is opened", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  assert.equal(await v.page.isVisible("#side-canvas-host"), false);
  assert.equal(await v.lastOfType("canvasList"), undefined, "nothing requested before the toggle is opened");
  await v.page.click("#side-canvas-toggle");
  assert.equal(await v.page.isVisible("#side-canvas-host"), true);
  await v.page.waitForFunction(() => window.__posted.some((m) => m.type === "canvasList"));
  assert.deepEqual(v.errors, []);
});

test("an empty canvas set shows the picker; New canvas asks the host to create one", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#side-canvas-toggle");
  await v.send({ type: "canvasList", canvases: [] });
  await v.page.locator(".canvas-empty").waitFor({ timeout: 8000 });
  await v.page.click(".canvas-new");
  const req = await v.lastOfType("canvasOpen");
  assert.equal(req.canvasId, undefined, "a bare canvasOpen with no id asks the host to create a new one");
  assert.deepEqual(v.errors, []);
});

test("opening a canvas switches to the editor and lists its layers with the right author badge", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#side-canvas-toggle");
  await v.send({ type: "canvasList", canvases: [] });
  const canvas = { ...CANVAS_EMPTY, layers: [
    { layer_id: "l1", type: "stroke_group", added_by: "user", created_at: 0, strokes: [{ points: [[1, 1], [2, 2]], color: "#000000", width: 2 }] },
  ] };
  await v.send({ type: "canvasState", canvas });
  await v.page.locator(".canvas-stage-canvas").waitFor({ timeout: 8000 });
  assert.equal(await v.page.isVisible(".canvas-picker"), false, "the picker is hidden once a canvas is open");
  const whoText = await v.page.locator(".canvas-layer-who").first().textContent();
  assert.equal(whoText, "You", "a user-authored layer shows the 'You' badge, not 'Agent'");
  assert.deepEqual(v.errors, []);
});

test("drawing a stroke submits a real canvasOp with the open canvas's own base_version", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#side-canvas-toggle");
  await v.send({ type: "canvasList", canvases: [] });
  await v.send({ type: "canvasState", canvas: CANVAS_EMPTY });
  const box = await v.page.locator(".canvas-stage-canvas").boundingBox();
  await v.page.mouse.move(box.x + 20, box.y + 20);
  await v.page.mouse.down();
  await v.page.mouse.move(box.x + 60, box.y + 50);
  await v.page.mouse.up();
  await v.page.waitForFunction(() => window.__posted.some((m) => m.type === "canvasOp"));
  const op = await v.lastOfType("canvasOp");
  assert.equal(op.op, "add_stroke_layer");
  assert.equal(op.baseVersion, 0);
  assert.equal(op.layer.type, "stroke_group");
  assert.ok(op.layer.strokes[0].points.length >= 2);
  assert.deepEqual(v.errors, []);
});

test("an agent-authored op arriving over the live stream appears without a new canvasOp from this view", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#side-canvas-toggle");
  await v.send({ type: "canvasList", canvases: [] });
  await v.send({ type: "canvasState", canvas: CANVAS_EMPTY });
  const before = (await v.posted()).filter((m) => m.type === "canvasOp").length;
  await v.send({ type: "canvasStreamEvent", event: {
    type: "op", op: "add_text_layer", added_by: "agent", version: 1,
    layer: { layer_id: "la1", type: "text", added_by: "agent", created_at: 0, text: "from the agent", x: 10, y: 10 },
  } });
  await v.page.locator(".canvas-layer-who.who-agent").waitFor({ timeout: 8000 });
  const after = (await v.posted()).filter((m) => m.type === "canvasOp").length;
  assert.equal(after, before, "applying a live event never submits an op of our own");
  assert.deepEqual(v.errors, []);
});

test("sending a note to the agent while a canvas is open hands it the canvas's identity", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.send({ type: "state", main: { sid: "m1", title: "Main chat", running: true } });
  await v.page.click("#side-canvas-toggle");
  await v.send({ type: "canvasList", canvases: [] });
  await v.send({ type: "canvasState", canvas: CANVAS_EMPTY });
  await v.page.fill("#side-input", "look at my drawing");
  await v.page.click("#side-btw");
  await v.page.fill("#side-preview-text", "look at my drawing");
  await v.page.click("#side-preview-send");
  await v.page.waitForFunction(() => window.__posted.some((m) => m.type === "btw"));
  const btw = await v.lastOfType("btw");
  // the page itself only ever sends the plain text the person saw and clicked "Send to agent" on; the host (sideChat.js
  // btw()) is what appends the canvas context before the real network call - proven in test_sideChat (host-side test),
  // this just proves the page does not duplicate that text itself.
  assert.equal(btw.text, "look at my drawing");
  assert.deepEqual(v.errors, []);
});

// The page allows only nonce-carrying stylesheets. A panel stylesheet without it is silently dropped by VS Code and every
// control falls back to the browser's white defaults (0.6.114-0.6.116).
test("the panel is styled under the page's real content security policy", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#side-canvas-toggle");
  await v.send({ type: "canvasState", canvas: CANVAS_EMPTY });
  const look = await v.page.evaluate(() => {
    const bg = (s) => getComputedStyle(document.querySelector(s)).backgroundColor;
    const max = document.querySelector(".canvas-maximize").getBoundingClientRect();
    const img = document.querySelector(".canvas-stage-canvas").getBoundingClientRect();
    return { select: bg(".canvas-panel select"), tool: bg(".canvas-tool:not([aria-pressed=true])"),
      text: document.querySelector(".canvas-maximize").textContent, beside: Math.round(max.left - img.right), top: Math.round(max.top - img.top) };
  });
  assert.notEqual(look.select, "rgb(255, 255, 255)", "drop-downs use the theme, not the browser default");
  assert.equal(look.tool, "rgba(0, 0, 0, 0)", "tool buttons are flat");
  assert.equal(look.text, "", "the maximize button is only a symbol");
  assert.ok(look.beside >= 0 && look.beside <= 12, `the button sits right beside the drawing (${look.beside}px)`);
  assert.ok(Math.abs(look.top) <= 2, `and level with its top edge (${look.top}px)`);
  assert.deepEqual(v.errors, []);
});
