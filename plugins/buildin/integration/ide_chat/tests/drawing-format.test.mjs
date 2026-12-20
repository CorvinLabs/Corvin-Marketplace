// The sketch format corvin.drawing v1 (shared/webview/drawing-format.js, T-0651): what it accepts, every limit, all errors at once.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// loaded the way the webview loads it: a plain script that registers window.CorvinDrawing
const F = (() => {
  const box = {};
  new Function("window", readFileSync(join(root, "shared/webview/drawing-format.js"), "utf8"))(box);
  return box.CorvinDrawing;
})();

const one = (tool, extra = {}) => ({ id: `s-${tool}`, tool, color: "#1F6FEB", width: 3, points: tool === "pen" ? [[1, 1], [5, 6], [9, 9]] : tool === "text" ? [[10, 10]] : [[10, 10], [40, 30]], ...extra });
const doc = (strokes, extra = {}) => ({ format: "corvin.drawing", version: 1, width: 200, height: 100, background: "#FFFFFF", strokes, ...extra });

test("a sketch with one stroke of every tool is valid and round-trips through the file form", () => {
  const d = doc([...F.TOOLS.map((t) => one(t, t === "text" ? { text: "cache here?" } : {}))]);
  const r = F.validate(d);
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.equal(r.doc.strokes.length, F.TOOLS.length);
  assert.equal(r.doc.strokes[0].color, "#1f6feb", "colours are normalised to lower case");
  const back = F.validate(F.toJSON(d));
  assert.ok(back.ok);
  assert.deepEqual(back.doc, r.doc);
});

test("unknown fields are dropped, not kept", () => {
  const r = F.validate({ ...doc([{ ...one("line"), secret: "x" }]), extra: 1 });
  assert.ok(r.ok);
  assert.equal("extra" in r.doc, false);
  assert.equal("secret" in r.doc.strokes[0], false);
});

test("every problem is named at once and nothing is repaired", () => {
  const r = F.validate({
    format: "other", version: 2, width: 5, height: 100.5, background: "red",
    strokes: [
      { id: "a", tool: "spray", color: "#zzzzzz", width: 0, points: [[1, 1]] },
      { id: "a", tool: "line", color: "#000000", width: 2, points: [[1, 1]] },
      { id: "b", tool: "text", color: "#000000", width: 2, points: [[1, 1]] },
      { id: "c", tool: "pen", color: "#000000", width: 2, points: [[1.5, 1], [-1, 2]] },
    ],
  });
  assert.equal(r.ok, false);
  const all = r.errors.join("\n");
  for (const want of [/format/, /version/, /width must/, /height must/, /background/, /tool must/, /color must/, /\.width must/, /used twice/, /must hold 2 point/, /text is required/, /2 point\(s\) are not integer/]) {
    assert.match(all, want);
  }
});

test("limits: strokes, points per stroke, points in total, text length, size", () => {
  const many = Array.from({ length: F.LIMITS.strokes + 1 }, (_, i) => ({ ...one("line"), id: `s${i}` }));
  assert.match(F.validate(doc(many)).errors.join(), /more than 2000 strokes/);
  const long = { ...one("pen"), points: Array.from({ length: F.LIMITS.pointsPerStroke + 1 }, () => [1, 1]) };
  assert.match(F.validate(doc([long])).errors.join(), /must hold 1-5000/);
  const heavy = Array.from({ length: 21 }, (_, i) => ({ ...one("pen"), id: `p${i}`, points: Array.from({ length: 5000 }, () => [1, 1]) }));
  assert.match(F.validate(doc(heavy)).errors.join(), /more than 100000 points/);
  assert.match(F.validate(doc([one("text", { text: "x".repeat(F.LIMITS.textChars + 1) })])).errors.join(), /longer than 500/);
  assert.match(F.validate("x".repeat(F.LIMITS.bytes + 1)).errors.join(), /larger than/);
  assert.match(F.validate("{nope").errors.join(), /not JSON/);
});

test("toJSON refuses an invalid sketch instead of writing it", () => {
  assert.throws(() => F.toJSON(doc([{ ...one("line"), color: "blue" }])), /invalid sketch/);
});

test("thin keeps a pen path small, integer and inside the canvas, and keeps its end", () => {
  const pts = Array.from({ length: 500 }, (_, i) => [i * 0.3, 250 - i * 0.1]);
  const out = F.thin(pts, 100, 100);
  assert.ok(out.length < pts.length / 4, `thinned to ${out.length}`);
  assert.ok(out.every(([x, y]) => Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x <= 100 && y >= 0 && y <= 100));
  assert.deepEqual(out.at(-1), [100, 100]);
});
