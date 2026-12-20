// The sketch button of the chat composer (T-0651, CONCEPT-0150): in the BUILT chat view (vscode/media/chat.html, its own CSP) in a real
// Chromium with a fake host, a person draws with the mouse and attaches the sketch; the host receives exactly what the console upload
// takes (attachData: a PNG and a corvin.drawing file), the PNG is a real image of what was drawn, and the file is a valid sketch.
// Needs Playwright: PLAYWRIGHT_DIR names a directory whose node_modules has it.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("testnonce123").split("{{THEME_CSS}}").join("");
const F = (() => {
  const box = {};
  new Function("window", readFileSync(join(root, "shared/webview/drawing-format.js"), "utf8"))(box);
  return box.CorvinDrawing;
})();
const SHOTS = "/tmp/sketch-shots";

async function open(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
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
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  return { page, send, posted, errors };
}

async function drag(page, box, from, to, steps = 12) {
  const sx = box.width / 960, sy = box.height / 600;
  await page.mouse.move(box.x + from[0] * sx, box.y + from[1] * sy);
  await page.mouse.down();
  await page.mouse.move(box.x + to[0] * sx, box.y + to[1] * sy, { steps });
  await page.mouse.up();
}

test("drawing a pen stroke, an arrow and a text and attaching it hands the host a PNG and a valid corvin.drawing file", { skip, timeout: 60000 }, async (t) => {
  const { page, send, posted, errors } = await open(t);
  await page.click("#attach-sketch");
  await page.waitForSelector("#sketch-pop canvas.sketch-canvas");
  const canvas = page.locator("#sketch-pop canvas.sketch-canvas");
  const box = await canvas.boundingBox();
  await drag(page, box, [100, 100], [300, 220]);                                   // pen (the default tool)
  await page.click('#sketch-pop .sketch-tool[data-tool="arrow"]');
  await page.click('#sketch-pop .sketch-color[data-color="#d1242f"]');
  await drag(page, box, [400, 300], [700, 380], 4);
  await page.click('#sketch-pop .sketch-tool[data-tool="text"]');
  await page.mouse.click(box.x + 500 * box.width / 960, box.y + 120 * box.height / 600);
  await page.keyboard.type("cache here?");
  await page.keyboard.press("Enter");
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, "sketch-dialog.png") });
  await page.click("#sketch-attach");
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "attachData"));
  assert.equal(await page.locator("#sketch-pop").count(), 0, "the dialog closes once attached");
  const up = (await posted()).filter((m) => m.type === "attachData");
  assert.equal(up.length, 1, "one upload batch");
  const files = up[0].files;
  assert.equal(files.length, 2);
  const png = files.find((f) => f.name.endsWith(".png"));
  const js = files.find((f) => f.name.endsWith(".drawing.json"));
  assert.ok(png && js, JSON.stringify(files.map((f) => f.name)));
  assert.equal(png.mime, "image/png");
  assert.equal(js.mime, "application/json");
  const pngBytes = Buffer.from(png.b64, "base64");
  assert.equal(pngBytes.subarray(1, 4).toString(), "PNG", "a real PNG");
  writeFileSync(join(SHOTS, png.name), pngBytes);
  const r = F.validate(Buffer.from(js.b64, "base64").toString("utf8"));
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.deepEqual(r.doc.strokes.map((s) => s.tool), ["pen", "arrow", "text"]);
  assert.equal(r.doc.strokes[1].color, "#d1242f");
  assert.equal(r.doc.strokes[2].text, "cache here?");
  assert.ok(r.doc.strokes[0].points.length >= 2, "the pen stroke kept its path");
  // the PNG shows what was drawn: decode it in the page and count non-white pixels
  const inked = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    const x = c.getContext("2d");
    x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let n = 0, red = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) n++; if (d[i] > 180 && d[i + 1] < 80 && d[i + 2] < 80) red++; }
    return { w: c.width, h: c.height, n, red };
  }, png.b64);
  assert.deepEqual([inked.w, inked.h], [960, 600]);
  assert.ok(inked.n > 300, `ink on the PNG: ${inked.n}`);
  assert.ok(inked.red > 50, `the red arrow is on the PNG: ${inked.red}`);
  // the host answers like after any upload: the two chips go with the next message
  await send({ type: "attached", files: files.map((f) => ({ name: f.name, size: 1, mime: f.mime, path: `attachments/${f.name}` })), failed: [], sid: "s1" });
  assert.equal(await page.locator("#attach-bar .chip").count(), 2);
  await page.fill("#input", "what do you think of this sketch?");
  await page.press("#input", "Enter");
  const sent = (await posted()).filter((m) => m.type === "send").at(-1);
  assert.deepEqual(sent.attachments.map((a) => a.path).sort(), files.map((f) => `attachments/${f.name}`).sort());
  assert.deepEqual(errors, [], "no page error and no CSP violation");
});

test("undo, redo and clear change the drawing; an empty sketch is not attached; Cancel attaches nothing", { skip, timeout: 60000 }, async (t) => {
  const { page, posted, errors } = await open(t);
  await page.click("#attach-sketch");
  const box = await page.locator("#sketch-pop canvas.sketch-canvas").boundingBox();
  await page.click("#sketch-attach");
  assert.match(await page.textContent("#attach-bar"), /empty/);
  await drag(page, box, [50, 50], [200, 200]);
  await page.click('#sketch-pop .sketch-tool[data-tool="rect"]');
  await drag(page, box, [300, 300], [500, 450], 3);
  const count = () => page.evaluate(() => document.querySelector("#sketch-pop") && document.querySelector("#sketch-pop canvas").toDataURL().length);
  const two = await count();
  await page.click("#sketch-pop .sketch-undo");
  const one = await count();
  assert.notEqual(one, two, "undo removed the rectangle");
  await page.click("#sketch-pop .sketch-redo");
  assert.equal(await count(), two, "redo brought it back");
  await page.click("#sketch-pop .sketch-clear");
  await page.click("#sketch-attach");
  assert.match(await page.textContent("#attach-bar"), /empty/);
  await page.click("#sketch-cancel");
  assert.equal(await page.locator("#sketch-pop").count(), 0);
  assert.equal((await posted()).filter((m) => m.type === "attachData").length, 0, "nothing was uploaded");
  assert.deepEqual(errors, []);
});
