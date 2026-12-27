// The paint program in a real Chromium against a small in-page host that stores drawings the way CorvinOS does (ops apply to the
// current document, one answer per op). Every test is a defect found by the review of 2026-12-27.
// Needs Playwright: PLAYWRIGHT_DIR names a directory whose node_modules has it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const source = readFileSync(join(root, "src/canvas-panel.js"), "utf8");
let browser;
before(async () => { if (chromium) browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

const OPS = ["add_stroke_layer", "add_text_layer", "add_image_layer", "remove_layers", "merge_layers", "update_layer", "restore_layers"];

/** options: ops (null = an older CorvinOS), delay (ms per answer), size */
async function open(t, { ops = OPS, delay = 0, size = [1200, 800], html = "" } = {}) {
  const page = await browser.newPage({ viewport: { width: size[0], height: size[1] } });
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setContent(`<!doctype html><html ${html}><body style="margin:0"><div id="host" style="width:100vw;height:100vh;display:flex;flex-direction:column"></div></body></html>`);
  await page.addScriptTag({ content: source });
  await page.evaluate(({ ops, delay }) => {
    const docs = new Map();
    let n = 0, openId = null, gen = 0;
    const wait = () => new Promise((r) => setTimeout(r, delay));
    const copy = (d) => JSON.parse(JSON.stringify(d));
    const apply = (d, op, l, by) => {
      const at = (id) => d.layers.findIndex((x) => x.layer_id === id);
      if (op.startsWith("add_")) d.layers.push({ x: 0, y: 0, w: 0, h: 0, opacity: 1, group: null, shadow: null, ...l, added_by: by });
      else if (op === "remove_layers") d.layers = d.layers.filter((x) => !l.source_ids.includes(x.layer_id));
      else if (op === "update_layer") { if (at(l.layer_id) < 0) throw new Error("gone"); Object.assign(d.layers[at(l.layer_id)], l); }
      else if (op === "merge_layers") {
        const src = d.layers.filter((x) => l.source_ids.includes(x.layer_id));
        d.layers.splice(at(src.at(-1).layer_id), 1, { ...src[0], layer_id: l.layer_id, strokes: src.flatMap((x) => x.strokes) });
        d.layers = d.layers.filter((x) => !l.source_ids.includes(x.layer_id));
      } else if (op === "restore_layers") {
        d.layers = d.layers.filter((x) => !(l.remove_ids || []).includes(x.layer_id));
        for (const e of l.layers || []) d.layers.splice(e.index, 0, e.layer);
      }
      d.version += 1;
    };
    const w = (window.t = { docs, posted: [], png: null, failNext: null, down: false, hang: false, flushed: [] });
    const say = (m) => w.panel.handle(copy(m));
    const list = () => say({ type: "canvasList", canvases: [...docs.values()] });
    w.agent = (op, layer, silent) => { const d = docs.get(openId); apply(d, op, layer, "agent");
      if (!silent) say({ type: "canvasStreamEvent", event: { type: op.startsWith("add_") ? "op" : "reload", version: d.version, layer, added_by: "agent" } }); };
    w.layers = (id = openId) => docs.get(id).layers;
    w.open = () => openId;
    w.panel = window.CorvinCanvasPanel.mount(document.getElementById("host"), { post: async (raw) => {
      const m = copy(raw);
      w.posted.push(m);
      if (m.type === "canvasExportPng") { w.png = m.dataB64; return; }
      if (m.type === "canvasClose") { gen++; openId = null; say({ type: "canvasState", canvas: null }); list(); return; }
      const mine = m.type === "canvasOpen" ? ++gen : gen, id = openId;
      await wait();
      if (w.hang) await new Promise(() => {});
      if (w.down && m.type !== "canvasFlush") { if (mine === gen) say({ type: "canvasError", for: m.type, opId: m.opId, message: "Failed to fetch" }); return; }
      if (m.type === "canvasFlush") { w.flushed.push(m); for (const o of m.ops) { try { if (!(o.op.startsWith("add_") && docs.get(m.canvasId).layers.some((x) => x.layer_id === o.layer.layer_id))) apply(docs.get(m.canvasId), o.op, o.layer, "user"); } catch { /* refused */ } } return; }
      if (m.type === "canvasOpen") {
        const d = docs.get(m.canvasId) || { canvas_id: `c${++n}`, title: m.title || "Untitled", version: 0, layers: [], updated_at: ++n, ...(ops ? { ops } : {}) };
        docs.set(d.canvas_id, d);
        if (mine === gen) { openId = d.canvas_id; say({ type: "canvasState", canvas: d }); }
      } else if (m.type === "canvasOp") {
        try {
          if (w.failNext) { const e = w.failNext; w.failNext = null; throw new Error(e); }
          apply(docs.get(id), m.op, m.layer, "user");
          if (mine === gen) say({ type: "canvasState", canvas: docs.get(id), opId: m.opId });
        } catch (e) { if (mine === gen) say({ type: "canvasError", for: m.type, opId: m.opId, status: 400, message: e.message }); }
      } else if (m.type === "canvasRefresh") { if (mine === gen && id) say({ type: "canvasState", canvas: docs.get(id) }); }
      else if (m.type === "canvasRename" && w.failRename) say({ type: "canvasError", for: m.type, status: 500, message: "rename failed" });
      else if (m.type === "canvasRename") { docs.get(m.canvasId).title = m.title; if (m.canvasId === openId) say({ type: "canvasState", canvas: docs.get(m.canvasId) }); list(); }
      else if (m.type === "canvasDelete") { docs.delete(m.canvasId); list(); }
      else if (m.type === "canvasList") list();
    } });
  }, { ops, delay });
  await page.getByRole("button", { name: "New canvas" }).click();
  const stage = page.locator(".canvas-stage-canvas");
  await stage.waitFor({ state: "visible" });
  const v = {
    page, errors,
    tool: (name) => page.click(`.canvas-tool[data-tool="${name}"]`),
    menu: async (m, item) => { await page.click(`.canvas-menu-btn:text-is("${m}")`); await page.click(`.canvas-dropdown button:has-text("${item}")`, { timeout: 3000 }); },
    drag: async (x0, y0, x1, y1) => {
      const b = await stage.boundingBox();
      const at = (x, y) => [b.x + (x / 960) * b.width, b.y + (y / 600) * b.height];
      await page.mouse.move(...at(x0, y0)); await page.mouse.down(); await page.mouse.move(...at(x1, y1), { steps: 4 }); await page.mouse.up();
    },
    click: async (x, y) => { const b = await stage.boundingBox(); await page.mouse.click(b.x + (x / 960) * b.width, b.y + (y / 600) * b.height); },
    ids: (id) => page.evaluate((id) => window.t.layers(id).map((l) => l.layer_id), id),
    count: (n, id) => page.waitForFunction(({ n, id }) => window.t.layers(id).length === n, { n, id }, { timeout: 4000 }),
    openId: () => page.evaluate(() => window.t.open()),
    status: () => page.locator(".canvas-status").innerText(),
    /** the colour the document has at (x, y) in this view */
    pixel: (x, y) => page.evaluate(([x, y]) => { const c = document.querySelector(".canvas-stage-canvas");
      return [...c.getContext("2d").getImageData((x / 960) * c.width, (y / 600) * c.height, 1, 1).data].slice(0, 3); }, [x, y]),
  };
  return v;
}
const three = async (v) => { await v.tool("rect"); for (let i = 0; i < 3; i++) await v.drag(50 + i * 200, 100, 150 + i * 200, 200); await v.count(3); };

test("undo and redo take back exactly the last action: draw, delete, merge, move, group", { skip }, async (t) => {
  const v = await open(t);
  await three(v);
  const drawn = await v.ids();
  const rows = v.page.locator(".canvas-layer-row");
  const undone = async () => {
    const after = await v.page.evaluate(() => JSON.stringify(window.t.layers()));
    await v.menu("Edit", "Undo");
    await v.page.waitForFunction((a) => JSON.stringify(window.t.layers().map((l) => l.layer_id)) === a && window.t.layers().every((l) => !l.group), JSON.stringify(drawn), { timeout: 4000 });
    await v.menu("Edit", "Redo");
    await v.page.waitForFunction((a) => { const s = (x) => JSON.stringify(JSON.parse(x).map((l) => [l.layer_id, !!l.group, l.strokes.length])); return s(JSON.stringify(window.t.layers())) === s(a); }, after, { timeout: 4000 });
    await v.menu("Edit", "Undo");
    await v.page.waitForFunction((a) => JSON.stringify(window.t.layers().map((l) => l.layer_id)) === a && window.t.layers().every((l) => !l.group), JSON.stringify(drawn), { timeout: 4000 });
  };
  await rows.nth(1).locator(".canvas-layer-del").click();
  await v.count(2);
  await undone();
  await rows.nth(0).locator("input").first().check();
  await rows.nth(1).locator("input").first().check();
  await v.menu("Layer", "Merge selected");
  await v.count(2);
  await undone();
  await v.menu("Edit", "Select all");
  await v.menu("Layer", "Group selected");
  await v.page.waitForFunction(() => window.t.layers().every((l) => l.group), null, { timeout: 4000 });
  await undone();   // three ops, one step
  await v.menu("Edit", "Undo");
  await v.count(2);
  assert.deepEqual(v.errors, []);
});

test("strokes on their way and text being typed stay in the drawing they were made in", { skip }, async (t) => {
  const v = await open(t, { delay: 80 });
  const a = await v.openId();
  await v.tool("rect");
  for (let i = 0; i < 4; i++) await v.drag(50 + i * 150, 100, 130 + i * 150, 200);
  await v.tool("text");
  await v.click(100, 400);
  await v.page.keyboard.type("Hallo");
  await v.menu("File", "New canvas");
  await v.page.waitForFunction((a) => window.t.open() && window.t.open() !== a, a, { timeout: 5000 });
  await v.page.waitForTimeout(400);
  assert.equal((await v.ids(a)).length, 5);
  assert.equal((await v.ids()).length, 0);
  await v.menu("File", "Back to list");
  await v.page.locator(".canvas-picker-row").first().waitFor();
  await v.page.waitForTimeout(300);
  assert.equal(await v.openId(), null, "a late answer does not reopen it");
});

test("a stroke is on screen while the console still answers, and none is lost when the agent draws too", { skip }, async (t) => {
  const v = await open(t, { delay: 60 });
  await v.tool("pen");
  for (let i = 0; i < 6; i++) {
    await v.drag(60 + i * 100, 100, 60 + i * 100, 300);
    await v.page.evaluate((i) => window.t.agent("add_stroke_layer", { layer_id: `a${i}`, type: "stroke_group", strokes: [{ points: [[0, 0], [9, 9]], color: "#00f", width: 2 }] }), i);
  }
  assert.notDeepEqual(await v.pixel(560, 200), [255, 255, 255], "the last stroke is visible at once");
  await v.count(12);
  await v.page.waitForFunction(() => document.querySelectorAll(".canvas-layer-row").length === 12, null, { timeout: 4000 });
});

test("a missed live event is noticed and the drawing is read again", { skip }, async (t) => {
  const v = await open(t);
  const layer = (id) => ({ layer_id: id, type: "stroke_group", strokes: [{ points: [[0, 0], [9, 9]], color: "#00f", width: 2 }] });
  await v.page.evaluate(([a, b, c]) => { window.t.agent("add_stroke_layer", a, true); window.t.agent("add_stroke_layer", b, true); window.t.agent("add_stroke_layer", c); }, [layer("a"), layer("b"), layer("c")]);
  await v.page.waitForFunction(() => document.querySelectorAll(".canvas-layer-row").length === 3, null, { timeout: 3000 });
});

test("a layer that cannot be drawn costs only itself and can be deleted", { skip }, async (t) => {
  const v = await open(t);
  await three(v);
  await v.page.evaluate(() => { window.t.agent("add_stroke_layer", { layer_id: "bad1", type: "stroke_group", strokes: [{ points: [[5, 5]], shape: "ellipse", color: "#000", width: 1 }] });
    window.t.agent("add_text_layer", { layer_id: "bad2", type: "text", text: 42, x: 5, y: 5 });
    window.t.agent("add_stroke_layer", { layer_id: "bad3", type: "stroke_group", strokes: [null] }); });
  await v.page.waitForFunction(() => document.querySelectorAll(".canvas-layer-row").length === 6, null, { timeout: 3000 });
  assert.deepEqual(v.errors, []);
  assert.match(await v.status(), /could not be drawn/);
  await v.page.locator(".canvas-layer-row").first().locator(".canvas-layer-del").click();
  await v.count(5);
});

test("a refused op is reported, does not block the next one and leaves nothing to undo", { skip }, async (t) => {
  const v = await open(t);
  await v.page.evaluate(() => { window.t.failNext = "this drawing is full"; });
  await v.tool("rect");
  await v.drag(50, 100, 150, 200);
  await v.page.waitForFunction(() => document.querySelector(".canvas-status").textContent.includes("full"));
  await v.drag(250, 100, 350, 200);
  await v.count(1);
  await v.menu("Edit", "Undo");
  await v.count(0);
  await v.page.click('.canvas-menu-btn:text-is("Edit")');
  assert.ok(await v.page.locator('.canvas-dropdown button:has-text("Undo")').isDisabled());
});

test("the PNG is the drawing alone, 1920 x 1200, whatever is selected or shown", { skip }, async (t) => {
  const v = await open(t, { size: [700, 600] });
  await three(v);
  const png = async () => { await v.menu("File", "Save as PNG"); return v.page.evaluate(() => window.t.png); };
  const plain = await png();
  await v.menu("Edit", "Select all");
  await v.menu("View", "Show grid");
  assert.equal(await png(), plain);
  const size = Buffer.from(plain, "base64");
  assert.deepEqual([size.readUInt32BE(16), size.readUInt32BE(20)], [1920, 1200]);
});

test("in a narrow side bar the drawing gets the width, with the button beside it and in view", { skip }, async (t) => {
  for (const [w, least] of [[300, 245], [420, 365]]) {
    const v = await open(t, { size: [w, 800] });
    await v.page.waitForTimeout(150);
    const m = await v.page.evaluate(() => { const b = (s) => document.querySelector(s).getBoundingClientRect(); return { stage: b(".canvas-stage-canvas").width, gap: b(".canvas-maximize").left - b(".canvas-stage-canvas").right, right: b(".canvas-maximize").right, x: document.documentElement.scrollWidth }; });
    assert.ok(m.stage >= least, `${w}px: ${m.stage}`);
    assert.ok(m.gap >= 0 && m.right <= w && m.x <= w, `${w}px: ${JSON.stringify(m)}`);
  }
});

test("an older CorvinOS is offered only what it can keep", { skip }, async (t) => {
  const v = await open(t, { ops: null });
  assert.ok(await v.page.locator('.canvas-tool[data-tool="star"]').isHidden());
  assert.match(await v.status(), /Update it/);
  await v.tool("pen");
  await v.drag(50, 100, 150, 200);
  await v.count(1);
  await v.page.locator(".canvas-layer-del").click();
  assert.match(await v.status(), /newer CorvinOS/);
  assert.ok(await v.page.evaluate(() => window.t.posted.filter((m) => m.type === "canvasOp").every((m) => m.op.startsWith("add_"))));
});

test("drawings are named, renamed and deleted in two steps", { skip }, async (t) => {
  const v = await open(t);
  assert.match(await v.page.locator(".canvas-title").innerText(), /^Drawing \S/);
  await v.menu("File", "Rename");
  await v.page.locator(".canvas-name-input").fill("Unser Haus");
  await v.page.keyboard.press("Enter");
  await v.page.waitForFunction(() => document.querySelector(".canvas-title")?.textContent === "Unser Haus");
  await v.menu("File", "Back to list");
  const del = v.page.getByRole("button", { name: "Delete Unser Haus" });
  await del.click();
  assert.equal(await v.page.locator(".canvas-picker-row").count(), 1, "one click deletes nothing");
  await del.click();
  await v.page.waitForFunction(() => !document.querySelector(".canvas-picker-row"));
});

test("the menus work from the keyboard", { skip }, async (t) => {
  const v = await open(t);
  const focus = () => v.page.evaluate(() => document.activeElement.textContent);
  await v.page.locator('.canvas-menu-btn:text-is("File")').focus();
  await v.page.keyboard.press("ArrowDown");
  assert.equal(await focus(), "New canvas");
  await v.page.keyboard.press("ArrowDown");
  assert.equal(await focus(), "Rename...");
  await v.page.keyboard.press("ArrowRight");
  assert.match(await focus(), /^Select all/);
  await v.page.keyboard.press("Escape");
  assert.equal(await focus(), "Edit");
});

test("fill has its own colour, and a light page theme makes a light panel", { skip }, async (t) => {
  const v = await open(t, { html: 'data-theme="light" style="--card:0 0% 98%;--foreground:0 0% 10%;--muted:0 0% 90%;--border:0 0% 80%;--primary:210 90% 40%;--primary-foreground:0 0% 100%;--background:0 0% 100%;--popover:0 0% 100%;--popover-foreground:0 0% 10%"' });
  await v.page.locator(".canvas-fill-color").fill("#00ff00");
  await v.tool("rect");
  await v.drag(100, 100, 400, 400);
  await v.count(1);
  assert.deepEqual(await v.pixel(250, 250), [0, 255, 0]);
  const bar = await v.page.evaluate(() => getComputedStyle(document.querySelector(".canvas-bar")).backgroundColor);
  assert.equal(bar, "rgb(250, 250, 250)");
});

test("two thousand strokes stay usable: a pointer move costs a few milliseconds", { skip }, async (t) => {
  const v = await open(t);
  await v.page.evaluate(() => { const d = window.t.docs.get(window.t.open());
    d.layers = Array.from({ length: 2000 }, (_, i) => ({ layer_id: `s${i}`, type: "stroke_group", added_by: "agent", strokes: [{ color: "#336", width: 2,
      points: Array.from({ length: 40 }, (_, k) => [(i * 7 + k * 5) % 960, (i * 13 + k * 3) % 600]) }] }));
    d.version = 5; window.t.panel.handle({ type: "canvasState", canvas: d }); });
  await v.tool("pen");
  const box = await v.page.locator(".canvas-stage-canvas").boundingBox();
  await v.page.mouse.move(box.x + 10, box.y + 10);
  await v.page.mouse.down();
  const ms = await v.page.evaluate(() => { const c = document.querySelector(".canvas-stage-canvas"), r = c.getBoundingClientRect(), start = performance.now();
    for (let i = 0; i < 50; i++) c.dispatchEvent(new PointerEvent("pointermove", { clientX: r.x + 20 + i * 3, clientY: r.y + 20 + i }));
    c.getContext("2d").getImageData(0, 0, 1, 1);
    return (performance.now() - start) / 50; });
  await v.page.mouse.up();
  assert.ok(ms < 16, `${ms.toFixed(1)} ms per move`);
});

test("a removed panel leaves no listener behind", { skip }, async (t) => {
  const v = await open(t);
  assert.equal(await v.page.evaluate(() => { let n = 0; const real = document.removeEventListener; document.removeEventListener = function (...a) { n++; return real.apply(this, a); };
    window.t.panel.destroy(); return n; }), 1);
});

const texts = async (v, ids, at = 0) => { for (const [i, id] of ids.entries()) await v.page.evaluate(([id, y]) => window.t.agent("add_text_layer", { layer_id: id, type: "text", text: id, x: 10, y, font: "serif", style: { size: 24 } }), [id, 40 + i * 60 + at]); await v.page.waitForFunction((n) => document.querySelectorAll(".canvas-layer-row").length >= n, ids.length); };
const key = async (v, k) => { await v.page.locator(".canvas-stage-canvas").focus(); await v.page.keyboard.press(k); };
const settled = (v, fn, arg) => v.page.waitForFunction(fn, arg, { timeout: 6000 });

test("strokes made while the console is away are kept and saved once each when it is back", { skip }, async (t) => {
  const v = await open(t);
  await v.tool("rect");
  await v.drag(50, 100, 150, 200);
  await v.count(1);
  await v.page.evaluate(() => { window.t.down = true; });
  for (let i = 1; i < 4; i++) await v.drag(50 + i * 150, 100, 150 + i * 150, 200);
  await settled(v, () => /Trying again/.test(document.querySelector(".canvas-status").textContent));
  await v.page.evaluate(() => { window.t.down = false; });
  await v.count(4);
  assert.equal(new Set(await v.ids()).size, 4);
  assert.doesNotMatch(await v.status(), /Trying again/);
  await v.menu("Edit", "Undo");
  await v.count(3);
});

test("a panel that is removed hands over what is not saved, text being typed included", { skip }, async (t) => {
  const v = await open(t, { delay: 150 });
  await v.tool("rect");
  for (let i = 0; i < 4; i++) await v.drag(50 + i * 150, 100, 130 + i * 150, 200);
  await v.tool("text");
  await v.click(100, 400);
  await v.page.keyboard.type("Hallo");
  assert.equal(await v.page.evaluate(() => window.t.panel.hasUnsaved()), true);
  await v.page.evaluate(() => window.t.panel.destroy());
  await v.count(5);
  await v.page.waitForTimeout(400);
  assert.equal((await v.ids()).length, 5);
});

test("a drawing the host closes hands over its strokes too; a saved one has nothing to hand over", { skip }, async (t) => {
  const v = await open(t, { delay: 100 });
  const id = await v.openId();
  await v.tool("rect");
  for (let i = 0; i < 3; i++) await v.drag(50 + i * 150, 100, 130 + i * 150, 200);
  await v.page.evaluate(() => window.t.panel.handle({ type: "canvasState", canvas: null }));
  await v.count(3, id);
  await v.page.evaluate(() => window.t.panel.destroy());
  assert.equal(await v.page.evaluate(() => window.t.flushed.length), 1);
});

test("a text that is refused comes back into the editor, and Back stays on the drawing", { skip }, async (t) => {
  const v = await open(t, { delay: 50 });
  await v.tool("text");
  await v.click(100, 100);
  await v.page.keyboard.type("Mein langer Text");
  await v.page.evaluate(() => { window.t.failNext = "too long"; });
  await v.menu("File", "Back to list");
  await settled(v, () => document.querySelector(".canvas-status").textContent.includes("too long"));
  assert.ok(await v.openId());
  assert.equal(await v.page.locator(".canvas-text-editor").inputValue(), "Mein langer Text");
  assert.equal(await v.page.locator(".canvas-text-editor").getAttribute("maxlength"), "5000");
  await v.menu("File", "Back to list");
  await v.page.locator(".canvas-picker-row").first().waitFor();
  assert.equal(await v.page.evaluate(() => [...window.t.docs.values()][0].layers[0].text), "Mein langer Text");
});

test("a console that hangs says so and can be left", { skip }, async (t) => {
  const v = await open(t);
  const id = await v.openId();
  await v.page.evaluate(() => { window.t.hang = true; });
  await v.tool("rect");
  await v.drag(50, 100, 150, 200);
  await v.menu("File", "Back to list");
  assert.match(await v.status(), /Saving/);
  await v.page.locator(".canvas-leave").click({ timeout: 5000 });
  await v.page.locator(".canvas-picker-row").first().waitFor();
  assert.deepEqual(await v.page.evaluate(() => window.t.posted.filter((m) => m.type === "canvasFlush").map((m) => [m.canvasId, m.ops.length])), [[id, 1]]);
});

test("an action on several layers goes on when one of them is gone, and so does its undo", { skip }, async (t) => {
  const v = await open(t);
  await texts(v, ["a", "b", "c"]);
  for (const n of [2, 1, 0]) await v.page.locator('.canvas-layer-row input[title="Select"]').nth(n).check();
  await v.page.locator(".canvas-layer-del").last().click();
  await v.count(2);
  await key(v, "Control+g");
  await settled(v, () => window.t.layers().every((l) => l.group));
  await v.page.evaluate(() => window.t.agent("remove_layers", { source_ids: [window.t.layers()[0].layer_id] }));
  await v.page.waitForFunction(() => document.querySelectorAll(".canvas-layer-row").length === 1);
  await key(v, "Control+z");
  await settled(v, () => window.t.layers().every((l) => !l.group));
});

test("undo is finished before the drawing is left", { skip }, async (t) => {
  const v = await open(t, { delay: 40 });
  const id = await v.openId();
  await texts(v, ["a", "b", "c", "d"]);
  await key(v, "Control+a");
  await key(v, "Control+g");
  await settled(v, () => window.t.layers().every((l) => l.group));
  await key(v, "Control+z");
  await v.menu("File", "Back to list");
  await v.page.locator(".canvas-picker-row").first().waitFor();
  assert.ok(await v.page.evaluate((id) => window.t.layers(id).every((l) => !l.group), id));
});

test("editing a text and undoing a move leave alone what somebody else changed meanwhile", { skip }, async (t) => {
  const v = await open(t);
  await texts(v, ["hello"]);
  await v.page.locator('.canvas-layer-row input[title="Select"]').check();
  await v.menu("Text", "Edit selected");
  await v.page.keyboard.press("End");
  await v.page.keyboard.type("!");
  await v.page.evaluate(() => window.t.agent("update_layer", { layer_id: "hello", x: 400 }));
  await v.page.waitForTimeout(100);
  await v.page.keyboard.press("Control+Enter");
  await settled(v, () => window.t.layers()[0].text === "hello!");
  assert.equal((await v.page.evaluate(() => window.t.layers()[0].x)), 400);
  await v.tool("select");
  await v.drag(410, 52, 510, 52);
  await settled(v, () => window.t.layers()[0].x === 500);
  await v.page.evaluate(() => window.t.agent("update_layer", { layer_id: "hello", x: 700 }));
  await v.page.waitForTimeout(100);
  await key(v, "Control+z");
  await v.page.waitForTimeout(200);
  assert.equal((await v.page.evaluate(() => window.t.layers()[0].x)), 700);
  assert.match(await v.status(), /Somebody changed this/);
  await key(v, "Control+z");
  await settled(v, () => window.t.layers()[0].text === "hello");
});

test("the failure of something else is not blamed on the stroke on its way, and the list shows its own errors", { skip }, async (t) => {
  const v = await open(t, { delay: 100 });
  await v.tool("rect");
  await v.drag(50, 100, 150, 200);
  await v.page.evaluate(() => window.t.panel.handle({ type: "canvasError", for: "canvasRename", message: "rename failed" }));
  await v.count(1);
  await v.menu("Edit", "Undo");
  await v.count(0);
  await v.menu("File", "Back to list");
  await v.page.locator(".canvas-picker-row").first().waitFor();
  await v.page.evaluate(() => window.t.panel.handle({ type: "canvasList", error: "console is away" }));
  assert.equal(await v.page.locator(".canvas-picker-row").count(), 1);
  assert.ok(await v.page.locator(".canvas-status").isVisible());
  assert.match(await v.status(), /console is away/);
});
