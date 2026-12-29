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

async function open(t, { viewport = { width: 900, height: 800 }, deviceScaleFactor = 1 } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, deviceScaleFactor });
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

// ---- 0.6.32: the surface fits any room (side bar, wide editor tab, full screen) and is a stand-alone module -------------------------

/** Where the canvas is and how big, against the room its stage has. */
const geometry = (page) => page.evaluate(() => {
  const c = document.querySelector("#sketch-pop canvas.sketch-canvas") || document.querySelector("canvas.sketch-canvas");
  const s = c.parentElement.getBoundingClientRect();
  const r = c.getBoundingClientRect();
  return { cw: r.width, ch: r.height, sw: s.width, sh: s.height, inside: r.left >= s.left - 0.5 && r.right <= s.right + 0.5 && r.top >= s.top - 0.5 && r.bottom <= s.bottom + 0.5,
    bw: c.width, bh: c.height, vw: innerWidth, vh: innerHeight };
});
const waitFrames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

test("the surface fills the room it has at any window size, keeps the drawing's proportions and never crops it", { skip, timeout: 60000 }, async (t) => {
  const { page, posted, errors } = await open(t, { viewport: { width: 420, height: 760 } });   // a narrow side bar
  await page.click("#attach-sketch");
  await page.waitForSelector("#sketch-pop canvas.sketch-canvas");
  await waitFrames(page);
  const narrow = await geometry(page);
  assert.ok(narrow.inside, `inside its stage in a side bar: ${JSON.stringify(narrow)}`);
  assert.ok(Math.abs(narrow.cw / narrow.ch - 960 / 600) < 0.02, `proportions kept: ${narrow.cw}x${narrow.ch}`);
  assert.ok(narrow.cw >= narrow.sw - 2, "as wide as the side bar allows (width is the limit here)");
  // draw in the small surface: the stored coordinates are drawing units, not screen pixels
  let box = await page.locator("#sketch-pop canvas.sketch-canvas").boundingBox();
  await page.click('#sketch-pop .sketch-tool[data-tool="line"]');
  await drag(page, box, [100, 100], [500, 300], 4);
  // the window becomes a wide editor tab, then full screen (the host's fullscreen message plus the larger webview)
  for (const vp of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(vp);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "fullscreen", on: true } })));
    await waitFrames(page);
    const g = await geometry(page);
    assert.ok(g.inside, `inside its stage at ${vp.width}x${vp.height}: ${JSON.stringify(g)}`);
    assert.ok(Math.abs(g.cw / g.ch - 960 / 600) < 0.02, `proportions kept at ${vp.width}x${vp.height}`);
    assert.ok(g.cw >= g.sw - 2 || g.ch >= g.sh - 2, `it fills one side of the room at ${vp.width}x${vp.height}: ${JSON.stringify(g)}`);
    assert.ok(g.cw > narrow.cw * 1.5, "and grows with the window");
  }
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, "sketch-fullscreen.png") });
  // after the resize a stroke still lands where the pointer is
  box = await page.locator("#sketch-pop canvas.sketch-canvas").boundingBox();
  await page.click('#sketch-pop .sketch-tool[data-tool="rect"]');
  await drag(page, box, [600, 350], [900, 560], 4);
  await page.click("#sketch-attach");
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "attachData"));
  const files = (await posted()).find((m) => m.type === "attachData").files;
  const r = F.validate(Buffer.from(files.find((f) => f.name.endsWith(".drawing.json")).b64, "base64").toString("utf8"));
  assert.ok(r.ok, JSON.stringify(r.errors));
  const near = (p, q) => Math.abs(p[0] - q[0]) <= 4 && Math.abs(p[1] - q[1]) <= 4;
  const [line, rect] = r.doc.strokes;
  assert.ok(near(line.points[0], [100, 100]) && near(line.points[1], [500, 300]), `line in drawing units: ${JSON.stringify(line.points)}`);
  assert.ok(near(rect.points[0], [600, 350]) && near(rect.points[1], [900, 560]), `rect in drawing units after full screen: ${JSON.stringify(rect.points)}`);
  const png = Buffer.from(files.find((f) => f.name.endsWith(".png")).b64, "base64");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [960, 600], "the PNG is the drawing's own size, whatever the window was");
  assert.deepEqual(errors, []);
});

test("on a high-density screen the canvas is drawn at the screen's resolution (sharp), at the same on-screen size", { skip, timeout: 60000 }, async (t) => {
  const { page, errors } = await open(t, { viewport: { width: 1000, height: 800 }, deviceScaleFactor: 2 });
  await page.click("#attach-sketch");
  await page.waitForSelector("#sketch-pop canvas.sketch-canvas");
  await waitFrames(page);
  const g = await geometry(page);
  assert.ok(Math.abs(g.bw - 2 * Math.floor(g.cw)) <= 2 && Math.abs(g.bh - 2 * Math.floor(g.ch)) <= 2, `backing store at 2x: ${JSON.stringify(g)}`);
  assert.deepEqual(errors, []);
});

test("the tool is a stand-alone module: mounted into a plain page with only its two scripts and a strict CSP, it draws, resizes and exports", { skip, timeout: 60000 }, async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 700, height: 500 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const read = (f) => readFileSync(join(root, "shared/webview", f), "utf8");
  const bare = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-n1'; script-src 'nonce-n1'; img-src data: blob:;">
<style nonce="n1">html,body{margin:0;height:100%} #host{width:60%;height:70%}</style></head><body><div id="host"></div>
<script nonce="n1">${read("drawing-format.js")}</script><script nonce="n1">${read("drawing-canvas.js")}</script>
<script nonce="n1">window.s = CorvinDrawingCanvas.mount(document.getElementById("host"), { width: 400, height: 300 });</script></body></html>`;
  await page.route("http://tool.test/", (r) => r.fulfill({ contentType: "text/html", body: bare }));
  await page.goto("http://tool.test/");
  await waitFrames(page);
  const g1 = await geometry(page);
  assert.ok(g1.inside && Math.abs(g1.cw / g1.ch - 4 / 3) < 0.02, `fits its host: ${JSON.stringify(g1)}`);
  const box = await page.locator("canvas.sketch-canvas").boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 20, box.y + box.height - 20, { steps: 8 });
  await page.mouse.up();
  await page.evaluate(() => { document.getElementById("host").style.width = "95%"; document.getElementById("host").style.height = "95%"; });
  await waitFrames(page);
  const g2 = await geometry(page);
  assert.ok(g2.cw > g1.cw * 1.3 && g2.inside, `follows its host's size: ${JSON.stringify(g2)}`);
  const out = await page.evaluate(async () => {
    const d = window.s.getDrawing();
    const png = await window.s.toPng();
    window.s.destroy();
    return { strokes: d.strokes.length, tool: d.strokes[0] && d.strokes[0].tool, w: d.width, png: png.size, type: png.type, gone: !document.querySelector("canvas") };
  });
  assert.deepEqual([out.strokes, out.tool, out.w, out.type, out.gone], [1, "pen", 400, "image/png", true]);
  assert.ok(out.png > 500);
  assert.deepEqual(errors, [], "no CSP violation and no error without any host stylesheet");
});
