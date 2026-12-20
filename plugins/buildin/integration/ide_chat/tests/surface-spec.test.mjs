// Declarative IDE windows (shared/webview/surface-spec.js, T-0658, CONCEPT-0152): in a real Chromium, in a plain page with only the
// shared scripts and the webview's strict CSP, the real sketch window (Corvin-Marketplace sketch_window) is drawn, the person draws and
// types, and the button hands `onInvoke` the action with a valid corvin.drawing document and the question. Every element type renders;
// broken specs show an error card. Needs Playwright: PLAYWRIGHT_DIR names a directory whose node_modules has it.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const read = (f) => readFileSync(join(root, "shared/webview", f), "utf8");
const sketchFile = join(root, "..", "sketch_window", "sketch_window.corvin-surface.json");
const SKETCH = existsSync(sketchFile) ? JSON.parse(readFileSync(sketchFile, "utf8")) : null;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

async function page(t, viewport = { width: 900, height: 900 }) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const p = await browser.newPage({ viewport });
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const html = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-n1'; script-src 'nonce-n1'; img-src data: blob:;">
<style nonce="n1">html,body{margin:0;height:100%} #host{height:100%}</style></head><body><div id="host"></div>
${["drawing-format.js", "drawing-canvas.js", "markdown.js", "surface-spec.js"].map((f) => `<script nonce="n1">${read(f)}</script>`).join("\n")}
</body></html>`;
  await p.route("http://surface.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await p.goto("http://surface.test/");
  return { p, errors };
}

const mountSpec = (p, spec) => p.evaluate((s) => {
  window.__invokes = [];
  window.w && window.w.destroy();
  window.w = CorvinSurfaceSpec.mount(document.getElementById("host"), s,
    { onInvoke: (i) => window.__invokes.push(i), tools: { sketch: CorvinDrawingCanvas } });
}, spec);

test("the real sketch window: draw, ask, and the button invokes with a valid drawing and the question", { skip: skip || (!SKETCH && "sketch_window file not found"), timeout: 60000 }, async (t) => {
  const { p, errors } = await page(t);
  await mountSpec(p, SKETCH.surface.content.spec);
  assert.equal(await p.locator(".surface-heading").textContent(), "Sketch an idea");
  assert.equal(await p.locator('.surface-tool[data-tool="sketch"] canvas.sketch-canvas').count(), 1, "the sketch host tool is mounted");
  const box = await p.locator("canvas.sketch-canvas").boundingBox();
  await p.locator('.sketch-tool[data-tool="rect"]').click();
  await p.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
  await p.mouse.down();
  await p.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6, { steps: 4 });
  await p.mouse.up();
  await p.fill('[data-field="question"]', "Is the cache in the right place?");
  await p.click('.surface-button[data-action="explain"]');
  const inv = await p.evaluate(() => window.__invokes);
  assert.equal(inv.length, 1);
  assert.equal(inv[0].action, "explain");
  assert.equal(inv[0].values.question, "Is the cache in the right place?");
  const d = inv[0].values.drawing;
  assert.equal(d.format, "corvin.drawing");
  assert.equal(d.strokes.length, 1);
  assert.equal(d.strokes[0].tool, "rect");
  assert.deepEqual(errors, [], "no page error, no CSP violation");
});

test("two sketch windows on one page share no state: strokes, fields, undo and invokes stay in their own window", { skip: skip || (!SKETCH && "sketch_window file not found"), timeout: 60000 }, async (t) => {
  const { p, errors } = await page(t, { width: 1400, height: 900 });
  await p.evaluate((s) => {
    const host = document.getElementById("host");
    host.style.display = "flex";
    window.__inv = { a: [], b: [] };
    for (const k of ["a", "b"]) {
      const el = document.createElement("div");
      el.id = `win-${k}`;
      el.style.cssText = "flex:1;height:100%;border:1px solid #888";
      host.appendChild(el);
      CorvinSurfaceSpec.mount(el, s, { onInvoke: (i) => window.__inv[k].push(i), tools: { sketch: CorvinDrawingCanvas } });
    }
  }, SKETCH.surface.content.spec);
  const draw = async (k, tool, n) => {
    await p.locator(`#win-${k} .sketch-tool[data-tool="${tool}"]`).click();
    const box = await p.locator(`#win-${k} canvas.sketch-canvas`).boundingBox();
    for (let i = 0; i < n; i++) {
      await p.mouse.move(box.x + box.width * (0.1 + i * 0.2), box.y + box.height * 0.2);
      await p.mouse.down();
      await p.mouse.move(box.x + box.width * (0.2 + i * 0.2), box.y + box.height * 0.5, { steps: 3 });
      await p.mouse.up();
    }
  };
  await draw("a", "rect", 2);
  await draw("b", "ellipse", 1);
  await p.fill('#win-a [data-field="question"]', "question A");
  await p.fill('#win-b [data-field="question"]', "question B");
  // undo in A removes A's last stroke only
  await p.locator('#win-a .sketch-undo').first().click();
  await p.click('#win-a .surface-button[data-action="explain"]');
  await p.click('#win-b .surface-button[data-action="explain"]');
  const inv = await p.evaluate(() => window.__inv);
  assert.equal(inv.a.length, 1, "A's button invoked A once");
  assert.equal(inv.b.length, 1, "B's button invoked B once");
  assert.equal(inv.a[0].values.question, "question A");
  assert.equal(inv.b[0].values.question, "question B");
  assert.deepEqual(inv.a[0].values.drawing.strokes.map((s) => s.tool), ["rect"], "A: two rects drawn, one undone, no ellipse");
  assert.deepEqual(inv.b[0].values.drawing.strokes.map((s) => s.tool), ["ellipse"], "B: its own ellipse, untouched by A's undo");
  assert.deepEqual(errors, [], "no page error, no CSP violation");
});

test("every element type renders; values follow the fields", { skip, timeout: 60000 }, async (t) => {
  const { p, errors } = await page(t);
  await mountSpec(p, { sections: [
    { type: "heading", text: "Report" }, { type: "markdown", text: "Some **bold** text" }, { type: "text", text: "plain" },
    { type: "list", items: ["one", "two"] }, { type: "table", columns: ["a", "b"], rows: [["1", "2"]] },
    { type: "field", id: "n", label: "Number", input: "number" }, { type: "field", id: "pick", label: "Pick", input: "select", options: ["x", "y"] },
    { type: "image", src: PNG, alt: "pixel" }, { type: "status", text: "All good", tone: "ok" },
    { type: "button", action: "go", label: "Go" },
  ] });
  assert.equal(await p.locator(".surface-markdown strong").textContent(), "bold");
  assert.equal(await p.locator(".surface-list li").count(), 2);
  assert.equal(await p.locator(".surface-table td").count(), 2);
  assert.equal(await p.locator(".surface-image").getAttribute("alt"), "pixel");
  assert.equal(await p.locator(".surface-status.tone-ok").count(), 1);
  await p.fill('[data-field="n"]', "42");
  await p.selectOption('[data-field="pick"]', "y");
  await p.click('.surface-button[data-action="go"]');
  assert.deepEqual((await p.evaluate(() => window.__invokes))[0], { action: "go", values: { n: 42, pick: "y" } });
  assert.deepEqual(errors, []);
});

test("broken specs show an error card naming the problems, never a blank window", { skip, timeout: 60000 }, async (t) => {
  const { p, errors } = await page(t);
  for (const [spec, want] of [
    [{ sections: [] }, /at least one element/],
    [{ sections: [{ type: "rocket" }] }, /unknown/],
    [{ sections: [{ type: "text", text: "<script>alert(1)</script>" }] }, /HTML/],
    [{ sections: [{ type: "image", src: "https://example.invalid/x.png" }] }, /data:image/],
    [{ sections: [{ type: "tool", tool: "spray", id: "t" }] }, /newer CorvinOS extension/],
  ]) {
    await mountSpec(p, spec);
    assert.match(await p.locator(".surface-error").first().textContent(), want);
  }
  assert.deepEqual(errors, [], "no page error even for broken data");
});
