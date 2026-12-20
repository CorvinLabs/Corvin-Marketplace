// The sketch surface (Corvin-Knowledge CONCEPT-0150 Amendment 1 A5, Amendment 2 B4; T-0651): an HTML canvas with pen, line, arrow,
// rectangle, ellipse and text, undo/redo and clear. It reads and writes `corvin.drawing` v1 (drawing-format.js) and renders a PNG of what
// was drawn. No network, no host access: it only hands its result to whoever mounted it. Shared by both IDEs' webviews.
// Usage: const s = CorvinDrawingCanvas.mount(el, { width, height, background }); ... const { json, png } = await s.save();
(function (root) {
  "use strict";

  const F = root.CorvinDrawing;
  if (!F) return;

  const COLORS = ["#24292f", "#d1242f", "#1f6feb", "#1a7f37", "#bf8700", "#8250df"];
  const WIDTHS = [2, 4, 8];
  const LABEL = { pen: "Pen", line: "Line", arrow: "Arrow", rect: "Rectangle", ellipse: "Ellipse", text: "Text" };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  /** Draws one stroke onto a 2D context (also used for the PNG, so what is saved is what was seen). */
  function drawStroke(ctx, s) {
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineWidth = s.width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const p = s.points;
    if (s.tool === "pen") {
      ctx.beginPath();
      ctx.moveTo(p[0][0], p[0][1]);
      if (p.length === 1) ctx.lineTo(p[0][0] + 0.01, p[0][1]);
      for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]);
      ctx.stroke();
    } else if (s.tool === "line" || s.tool === "arrow") {
      ctx.beginPath();
      ctx.moveTo(p[0][0], p[0][1]);
      ctx.lineTo(p[1][0], p[1][1]);
      ctx.stroke();
      if (s.tool === "arrow") {
        const a = Math.atan2(p[1][1] - p[0][1], p[1][0] - p[0][0]);
        const len = 10 + s.width * 2;
        ctx.beginPath();
        ctx.moveTo(p[1][0], p[1][1]);
        ctx.lineTo(p[1][0] - len * Math.cos(a - Math.PI / 7), p[1][1] - len * Math.sin(a - Math.PI / 7));
        ctx.lineTo(p[1][0] - len * Math.cos(a + Math.PI / 7), p[1][1] - len * Math.sin(a + Math.PI / 7));
        ctx.closePath();
        ctx.fill();
      }
    } else if (s.tool === "rect") {
      const x = Math.min(p[0][0], p[1][0]), y = Math.min(p[0][1], p[1][1]);
      ctx.strokeRect(x, y, Math.abs(p[1][0] - p[0][0]), Math.abs(p[1][1] - p[0][1]));
    } else if (s.tool === "ellipse") {
      ctx.beginPath();
      ctx.ellipse((p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2, Math.abs(p[1][0] - p[0][0]) / 2, Math.abs(p[1][1] - p[0][1]) / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (s.tool === "text") {
      ctx.font = `${Math.max(10, s.width * 4)}px sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillText(s.text, p[0][0], p[0][1]);
    }
    ctx.restore();
  }

  function render(ctx, doc, extra) {
    ctx.save();
    ctx.fillStyle = doc.background;
    ctx.fillRect(0, 0, doc.width, doc.height);
    ctx.restore();
    for (const s of doc.strokes) drawStroke(ctx, s);
    if (extra) drawStroke(ctx, extra);
  }

  /**
   * Mounts the surface into `container`. Options: width, height (the drawing's own pixels, default 960x600), background (#rrggbb),
   * doc (a `corvin.drawing` document to continue), onChange(doc).
   */
  function mount(container, opts = {}) {
    let doc;
    if (opts.doc) {
      const r = F.validate(opts.doc);
      if (!r.ok) throw new Error(`invalid sketch: ${r.errors.join("; ")}`);
      doc = r.doc;
    } else {
      doc = F.create(opts.width || 960, opts.height || 600, opts.background || "#ffffff");
    }
    let tool = "pen", color = COLORS[0], width = WIDTHS[0];
    let redo = [];
    let seq = doc.strokes.length;
    let draft = null;
    const nextId = () => {
      const used = new Set(doc.strokes.map((s) => s.id).concat(redo.map((s) => s.id)));
      let id;
      do id = `s${++seq}`; while (used.has(id));
      return id;
    };

    const wrap = el("div", "sketch");
    const bar = el("div", "sketch-bar");
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Sketch tools");
    const toolBtns = {};
    for (const t of F.TOOLS) {
      const b = el("button", "sketch-tool", LABEL[t]);
      b.type = "button";
      b.dataset.tool = t;
      b.setAttribute("aria-pressed", String(t === tool));
      b.addEventListener("click", () => { tool = t; for (const [k, x] of Object.entries(toolBtns)) x.setAttribute("aria-pressed", String(k === t)); });
      toolBtns[t] = b;
      bar.append(b);
    }
    const colorBtns = [];
    for (const c of COLORS) {
      const b = el("button", "sketch-color");
      b.type = "button";
      b.dataset.color = c;
      b.style.background = c;
      b.setAttribute("aria-label", `Colour ${c}`);
      b.setAttribute("aria-pressed", String(c === color));
      b.addEventListener("click", () => { color = c; for (const x of colorBtns) x.setAttribute("aria-pressed", String(x.dataset.color === c)); });
      colorBtns.push(b);
      bar.append(b);
    }
    const widthSel = el("select", "sketch-width");
    widthSel.setAttribute("aria-label", "Stroke width");
    for (const w of WIDTHS) { const o = el("option", null, `${w} px`); o.value = String(w); widthSel.append(o); }
    widthSel.addEventListener("change", () => { width = Number(widthSel.value) || WIDTHS[0]; });
    const undoBtn = el("button", "sketch-undo", "Undo");
    const redoBtn = el("button", "sketch-redo", "Redo");
    const clearBtn = el("button", "sketch-clear", "Clear");
    for (const b of [undoBtn, redoBtn, clearBtn]) b.type = "button";
    bar.append(widthSel, undoBtn, redoBtn, clearBtn);

    const stage = el("div", "sketch-stage");
    const canvas = el("canvas", "sketch-canvas");
    canvas.width = doc.width;
    canvas.height = doc.height;
    canvas.setAttribute("aria-label", "Sketch canvas");
    canvas.tabIndex = 0;
    stage.append(canvas);
    wrap.append(bar, stage);
    container.append(wrap);
    const ctx = canvas.getContext("2d");

    const changed = () => { render(ctx, doc, draft); if (typeof opts.onChange === "function") opts.onChange(doc); };
    const commit = (s) => {
      const r = F.validate({ ...doc, strokes: [...doc.strokes, s] });
      if (!r.ok) return false;          // over a limit: the stroke is not kept (the drawing stays valid at every moment)
      doc = r.doc;
      redo = [];
      return true;
    };
    undoBtn.addEventListener("click", () => { if (doc.strokes.length) { redo.push(doc.strokes[doc.strokes.length - 1]); doc = { ...doc, strokes: doc.strokes.slice(0, -1) }; changed(); } });
    redoBtn.addEventListener("click", () => { const s = redo.pop(); if (s) { doc = { ...doc, strokes: [...doc.strokes, s] }; changed(); } });
    clearBtn.addEventListener("click", () => { if (doc.strokes.length) { redo = [...doc.strokes].reverse(); doc = { ...doc, strokes: [] }; changed(); } });

    // canvas pixels from a pointer event (the canvas may be shown smaller than its own size)
    const at = (e) => {
      const r = canvas.getBoundingClientRect();
      return [(e.clientX - r.left) * (doc.width / r.width), (e.clientY - r.top) * (doc.height / r.height)];
    };
    let textBox = null;
    function askText(p) {
      if (textBox) textBox.remove();
      const box = el("input", "sketch-text");
      box.type = "text";
      box.maxLength = F.LIMITS.textChars;
      box.setAttribute("aria-label", "Text for the sketch");
      const r = canvas.getBoundingClientRect();
      box.style.left = `${(p[0] * r.width) / doc.width}px`;
      box.style.top = `${(p[1] * r.height) / doc.height}px`;
      stage.append(box);
      textBox = box;
      box.focus();
      const done = (keep) => {
        if (textBox !== box) return;
        textBox = null;
        const t = box.value.trim();
        box.remove();
        if (keep && t) { commit({ id: nextId(), tool: "text", color, width: Math.max(4, width * 2), points: [[Math.round(p[0]), Math.round(p[1])]], text: t }); changed(); }
      };
      box.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); done(true); } else if (e.key === "Escape") { e.preventDefault(); done(false); } });
      box.addEventListener("blur", () => done(true));
    }

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const p = at(e);
      if (tool === "text") { e.preventDefault(); askText(p); return; }
      canvas.setPointerCapture?.(e.pointerId);
      draft = { id: "draft", tool, color, width, points: tool === "pen" ? [p] : [p, p] };
      changed();
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!draft) return;
      const p = at(e);
      if (draft.tool === "pen") draft.points.push(p);
      else draft.points[1] = p;
      changed();
    });
    const finish = () => {
      if (!draft) return;
      const d = draft;
      draft = null;
      const points = d.tool === "pen" ? F.thin(d.points, doc.width, doc.height) : F.thin([d.points[0]], doc.width, doc.height, 0).concat(F.thin([d.points[1]], doc.width, doc.height, 0));
      const tiny = d.tool !== "pen" && Math.hypot(points[1][0] - points[0][0], points[1][1] - points[0][1]) < 3;
      if (!tiny && points.length) commit({ id: nextId(), tool: d.tool, color: d.color, width: d.width, points });
      changed();
    };
    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", finish);
    render(ctx, doc, null);

    return {
      element: wrap,
      /** The current document (a validated copy). */
      get doc() { return F.validate(doc).doc; },
      /** `{ doc, json, png }` - png is a Blob of what was drawn (image/png). */
      async save() {
        const json = F.toJSON(doc);
        const off = document.createElement("canvas");
        off.width = doc.width;
        off.height = doc.height;
        render(off.getContext("2d"), doc, null);
        const png = await new Promise((res, rej) => off.toBlob((b) => (b ? res(b) : rej(new Error("the sketch could not be turned into a PNG"))), "image/png"));
        return { doc: JSON.parse(json), json, png };
      },
      load(next) {
        const r = F.validate(next);
        if (!r.ok) throw new Error(`invalid sketch: ${r.errors.join("; ")}`);
        doc = r.doc;
        canvas.width = doc.width;
        canvas.height = doc.height;
        redo = [];
        seq = doc.strokes.length;
        changed();
      },
      isEmpty: () => doc.strokes.length === 0,
      destroy() { wrap.remove(); },
    };
  }

  root.CorvinDrawingCanvas = Object.freeze({ mount, drawStroke });
})(typeof window !== "undefined" ? window : globalThis);
