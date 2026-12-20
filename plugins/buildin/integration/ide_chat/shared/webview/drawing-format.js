// The sketch format `corvin.drawing` v1 (Corvin-Knowledge CONCEPT-0150 Amendment 2, B4; T-0651): a list of strokes, each with a
// tool, a colour, a width and points in the canvas's own pixels. Own format, deliberately not CorvinTV's canvas vocabulary.
// Pure: no DOM. The webview loads it as a script (window.CorvinDrawing), node's test runner requires it (module.exports).
// Contract: docs/PROTOCOL.md, "Sketches".
(function (root) {
  "use strict";

  const FORMAT = "corvin.drawing";
  const VERSION = 1;
  const TOOLS = Object.freeze(["pen", "line", "arrow", "rect", "ellipse", "text"]);
  const LIMITS = Object.freeze({
    strokes: 2000, pointsPerStroke: 5000, pointsTotal: 100000, textChars: 500, bytes: 2 * 1024 * 1024,
    minSide: 16, maxSide: 8192, minWidth: 1, maxWidth: 64,
  });
  const COLOR = /^#[0-9a-f]{6}$/i;
  const ID = /^[A-Za-z0-9_-]{1,32}$/;
  // How many points a tool takes: pen a path, text an anchor, the others a start and an end (two corners for rect/ellipse).
  const ARITY = { pen: [1, LIMITS.pointsPerStroke], line: [2, 2], arrow: [2, 2], rect: [2, 2], ellipse: [2, 2], text: [1, 1] };

  const isInt = (v) => Number.isInteger(v);

  /**
   * Checks a document and returns `{ ok: true, doc }` with a clean copy (unknown fields dropped) or `{ ok: false, errors }` naming EVERY
   * problem at once. Nothing is repaired: an invalid sketch is refused, never silently changed.
   */
  function validate(input) {
    const errors = [];
    let raw = input;
    if (typeof raw === "string") {
      if (raw.length > LIMITS.bytes) return { ok: false, errors: [`larger than ${LIMITS.bytes} bytes`] };
      try { raw = JSON.parse(raw); } catch (e) { return { ok: false, errors: [`not JSON: ${e.message}`] }; }
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, errors: ["not an object"] };
    if (raw.format !== FORMAT) errors.push(`format must be "${FORMAT}"`);
    if (raw.version !== VERSION) errors.push(`version must be ${VERSION}`);
    const w = raw.width, h = raw.height;
    const sideOk = (v) => isInt(v) && v >= LIMITS.minSide && v <= LIMITS.maxSide;
    if (!sideOk(w)) errors.push(`width must be an integer ${LIMITS.minSide}-${LIMITS.maxSide}`);
    if (!sideOk(h)) errors.push(`height must be an integer ${LIMITS.minSide}-${LIMITS.maxSide}`);
    const background = raw.background === undefined ? "#ffffff" : raw.background;
    if (typeof background !== "string" || !COLOR.test(background)) errors.push("background must be #rrggbb");
    if (!Array.isArray(raw.strokes)) errors.push("strokes must be a list");
    const strokes = [];
    const list = Array.isArray(raw.strokes) ? raw.strokes : [];
    if (list.length > LIMITS.strokes) errors.push(`more than ${LIMITS.strokes} strokes`);
    let total = 0;
    const ids = new Set();
    list.slice(0, LIMITS.strokes + 1).forEach((s, i) => {
      const at = `strokes[${i}]`;
      if (!s || typeof s !== "object" || Array.isArray(s)) { errors.push(`${at} is not an object`); return; }
      if (typeof s.id !== "string" || !ID.test(s.id)) errors.push(`${at}.id must match ${ID}`);
      else if (ids.has(s.id)) errors.push(`${at}.id "${s.id}" is used twice`);
      else ids.add(s.id);
      if (!TOOLS.includes(s.tool)) errors.push(`${at}.tool must be one of ${TOOLS.join(", ")}`);
      if (typeof s.color !== "string" || !COLOR.test(s.color)) errors.push(`${at}.color must be #rrggbb`);
      if (!isInt(s.width) || s.width < LIMITS.minWidth || s.width > LIMITS.maxWidth) errors.push(`${at}.width must be an integer ${LIMITS.minWidth}-${LIMITS.maxWidth}`);
      const pts = Array.isArray(s.points) ? s.points : null;
      if (!pts) { errors.push(`${at}.points must be a list`); return; }
      total += pts.length;
      const [lo, hi] = ARITY[s.tool] || [1, LIMITS.pointsPerStroke];
      if (pts.length < lo || pts.length > hi) errors.push(`${at}.points must hold ${lo === hi ? lo : `${lo}-${hi}`} point(s) for ${s.tool}`);
      let bad = 0;
      for (const p of pts) {
        if (!Array.isArray(p) || p.length !== 2 || !isInt(p[0]) || !isInt(p[1]) || p[0] < 0 || p[1] < 0 || (sideOk(w) && p[0] > w) || (sideOk(h) && p[1] > h)) bad++;
      }
      if (bad) errors.push(`${at}.points: ${bad} point(s) are not integer [x, y] inside the canvas`);
      if (s.tool === "text") {
        if (typeof s.text !== "string" || !s.text.trim()) errors.push(`${at}.text is required for text`);
        else if (s.text.length > LIMITS.textChars) errors.push(`${at}.text is longer than ${LIMITS.textChars} characters`);
      }
      const clean = { id: s.id, tool: s.tool, color: typeof s.color === "string" ? s.color.toLowerCase() : s.color, width: s.width, points: pts.map((p) => (Array.isArray(p) ? [p[0], p[1]] : p)) };
      if (s.tool === "text") clean.text = s.text;
      strokes.push(clean);
    });
    if (total > LIMITS.pointsTotal) errors.push(`more than ${LIMITS.pointsTotal} points in total`);
    if (errors.length) return { ok: false, errors };
    const doc = { format: FORMAT, version: VERSION, width: w, height: h, background: background.toLowerCase(), strokes };
    if (JSON.stringify(doc).length > LIMITS.bytes) return { ok: false, errors: [`larger than ${LIMITS.bytes} bytes`] };
    return { ok: true, doc };
  }

  /** A new, empty document. */
  function create(width, height, background = "#ffffff") {
    return { format: FORMAT, version: VERSION, width: Math.round(width), height: Math.round(height), background, strokes: [] };
  }

  /**
   * Thins a pen path so long, slow strokes stay small: drops points closer than `minDist` px to the last kept one (the last point always
   * stays). Integer coordinates, clamped into the canvas.
   */
  function thin(points, width, height, minDist = 2) {
    const out = [];
    const clamp = (v, max) => Math.min(max, Math.max(0, Math.round(v)));
    for (const p of points) {
      const q = [clamp(p[0], width), clamp(p[1], height)];
      const last = out[out.length - 1];
      if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) >= minDist) out.push(q);
    }
    const end = points.length ? [clamp(points[points.length - 1][0], width), clamp(points[points.length - 1][1], height)] : null;
    if (end && out.length && (out[out.length - 1][0] !== end[0] || out[out.length - 1][1] !== end[1])) out.push(end);
    return out.slice(0, LIMITS.pointsPerStroke);
  }

  /** The serialised file form (stable key order, no whitespace). Throws on an invalid document: nothing invalid is ever written. */
  function toJSON(doc) {
    const r = validate(doc);
    if (!r.ok) throw new Error(`invalid sketch: ${r.errors.join("; ")}`);
    return JSON.stringify(r.doc);
  }

  const api = Object.freeze({ FORMAT, VERSION, TOOLS, LIMITS, validate, create, thin, toJSON });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CorvinDrawing = api;
})(typeof window !== "undefined" ? window : globalThis);
