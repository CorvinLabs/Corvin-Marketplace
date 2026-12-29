// The paint program's pure helpers (2026-12-26): text layout, hit-testing, selection bounds and the shape outlines.
// No DOM and no browser - the module is loaded as a classic script (it attaches to globalThis when there is no window).
// The full page behaviour (menus, drawing, the text editor, op queueing) is exercised in a real browser separately.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
new Function(readFileSync(join(root, "src/canvas-panel.js"), "utf8"))();
const { _internal: H } = globalThis.CorvinCanvasPanel;

function recorder() {
  const calls = [];
  const ctx = new Proxy({}, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return (...args) => { calls.push([String(prop), ...args]); };
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });
  ctx.calls = calls;
  return ctx;
}

test("wrapLines keeps an empty block as one line and splits on newlines", () => {
  assert.deepEqual(H.wrapLines(""), [""]);
  assert.deepEqual(H.wrapLines("Hallo\nWelt"), ["Hallo", "Welt"]);
  assert.deepEqual(H.wrapLines(null), [""]);
});

test("fontString combines italic, bold, size and family", () => {
  assert.equal(H.fontString({ size: 24, bold: true, italic: true }, "Georgia"), "italic bold 24px Georgia");
  assert.equal(H.fontString({ size: 12 }, undefined), "12px sans-serif");
});

test("every shape of the toolbar has a closed outline except line and arrow", () => {
  const closed = ["rect", "round-rect", "diamond", "ellipse", "triangle", "star", "hexagon"];
  for (const shape of closed) {
    const ctx = recorder();
    assert.equal(H.tracePath(ctx, shape, [[10, 10], [110, 80]]), true, shape);
    assert.ok(ctx.calls.some(([name]) => name === "beginPath"), `${shape} starts a path`);
  }
  for (const open of ["line", "arrow"]) {
    assert.equal(H.tracePath(recorder(), open, [[0, 0], [10, 10]]), false, open);
  }
});

test("the star has ten vertices alternating outer and inner radius", () => {
  const ctx = recorder();
  H.tracePath(ctx, "star", [[0, 0], [100, 100]]);
  const moves = ctx.calls.filter(([n]) => n === "lineTo" || n === "moveTo").length;
  assert.equal(moves, 10);
});

test("a multi-line text box is as tall as its lines and as wide as its longest line", () => {
  const b = H.layerBBox({ type: "text", x: 5, y: 7, text: "ab\nabcd", font: "sans-serif", style: { size: 10 } }, null);
  assert.equal(b.x, 5);
  assert.equal(b.y, 7);
  assert.equal(b.h, 2 * 10 * 1.2);
  assert.equal(b.w, 4 * 10 * 0.6);
});

test("a stroke's bounds include half its width on every side", () => {
  const b = H.layerBBox({ type: "stroke_group", strokes: [{ points: [[10, 10], [30, 50]], width: 4 }] }, null);
  assert.deepEqual(b, { x: 8, y: 8, w: 24, h: 44 });
});

test("hit-testing returns the topmost layer under the pointer and skips hidden ones", () => {
  const under = { layer_id: "under", type: "image", x: 0, y: 0, w: 200, h: 200 };
  const top = { layer_id: "top", type: "image", x: 50, y: 50, w: 40, h: 40 };
  assert.equal(H.hitLayer([under, top], [60, 60], null).layer_id, "top");
  assert.equal(H.hitLayer([under, { ...top, hiddenLocal: true }], [60, 60], null).layer_id, "under");
  assert.equal(H.hitLayer([under, top], [400, 400], null), null);
});

test("the palette and font list are the ones the toolbar shows", () => {
  assert.ok(H.PALETTE.length >= 8);
  assert.ok(H.FAMILIES.includes("sans-serif"));
  assert.deepEqual(H.SHAPES.slice(0, 2), ["rect", "round-rect"]);
});

test("a freehand path with fill is filled, not only outlined", () => {
  const ctx = recorder();
  H.drawStroke(ctx, { points: [[10, 10], [60, 10], [35, 60]], color: "#c00", width: 4, fill: true, fill_color: "#f00" });
  assert.ok(ctx.calls.some(([name]) => name === "fill"), "fill() is called");
  const plain = recorder();
  H.drawStroke(plain, { points: [[10, 10], [60, 10], [35, 60]], color: "#c00", width: 4 });
  assert.ok(!plain.calls.some(([name]) => name === "fill"), "no fill without the flag");
});
