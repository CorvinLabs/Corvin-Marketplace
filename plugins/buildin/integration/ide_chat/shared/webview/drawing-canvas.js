// The sketch tool (Corvin-Knowledge CONCEPT-0150 Amendment 1 A5, Amendment 2 B4; T-0651): a drawing surface with pen, line, arrow,
// rectangle, ellipse and text, undo/redo and clear. It reads and writes `corvin.drawing` v1 (drawing-format.js) and renders a PNG of
// what was drawn. No network, no host access: it only hands its result to whoever mounted it. Shared by both IDEs' webviews.
//
// A self-contained module (0.6.32): it needs nothing from the page but a container and window.CorvinDrawing. Its layout lives in the
// module itself (set through the CSSOM, so a host's CSP with a style nonce is never in the way); a host stylesheet only themes it
// (classes sketch, sketch-bar, sketch-stage, sketch-canvas, sketch-tool, sketch-color, sketch-width, sketch-undo|redo|clear,
// sketch-text, and for the dialog sketch-pop / sketch-head). The drawing keeps its own coordinates (the document's width x height):
// the surface fits it into whatever room the container has - a side bar, an editor tab, full screen - without cropping or distortion,
// sharp on high-density screens, and follows every size change.
//
//   const s = CorvinDrawingCanvas.mount(container, { width, height, background, doc, onChange });
//   s.getDrawing() -> corvin.drawing v1 document; await s.save() -> { doc, json, png }; s.load(doc); s.resize(); s.destroy()
//   const d = CorvinDrawingCanvas.openDialog({ title, attachLabel, onSave({ doc, json, png }), onCancel() });  // a ready-made overlay
(function (root) {
  "use strict";

  const F = root.CorvinDrawing;
  if (!F) return;

  const COLORS = ["#24292f", "#d1242f", "#1f6feb", "#1a7f37", "#bf8700", "#8250df"];
  const WIDTHS = [2, 4, 8];
  const LABEL = { pen: "Pen", line: "Line", arrow: "Arrow", rect: "Rectangle", ellipse: "Ellipse", text: "Text" };
  const MAX_ZOOM = 3;           // a small drawing in a large window is enlarged at most this much

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  const css = (node, props) => { Object.assign(node.style, props); return node; };

  /** Draws one stroke onto a 2D context in drawing coordinates (also used for the PNG, so what is saved is what was seen). */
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
   * Mounts the surface into `container` (it takes the container's whole room). Options: width, height (the drawing's own size,
   * default 960x600), background (#rrggbb), doc (a `corvin.drawing` document to continue), onChange(doc).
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
    let scale = 1;            // CSS pixels per drawing unit, decided by fit()
    const nextId = () => {
      const used = new Set(doc.strokes.map((s) => s.id).concat(redo.map((s) => s.id)));
      let id;
      do id = `s${++seq}`; while (used.has(id));
      return id;
    };

    const wrap = css(el("div", "sketch"), { display: "flex", flexDirection: "column", gap: "6px", width: "100%", height: "100%", minHeight: "0", minWidth: "0", boxSizing: "border-box" });
    const bar = css(el("div", "sketch-bar"), { display: "flex", flexWrap: "wrap", gap: "4px", alignItems: "center", flex: "0 0 auto" });
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Sketch tools");
    const toolBtns = {};
    for (const t of F.TOOLS) {
      const b = el("button", "sketch-tool", LABEL[t]);
      b.type = "button";
      b.dataset.tool = t;
      b.setAttribute("aria-pressed", String(t === tool));
      b.addEventListener("click", () => setTool(t));
      toolBtns[t] = b;
      bar.append(b);
    }
    const colorBtns = [];
    for (const c of COLORS) {
      const b = css(el("button", "sketch-color"), { background: c });
      b.type = "button";
      b.dataset.color = c;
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

    // The stage takes the rest of the room; the canvas is centred in it at the largest size that keeps the drawing's proportions.
    const stage = css(el("div", "sketch-stage"), { position: "relative", flex: "1 1 auto", minHeight: "0", minWidth: "0", overflow: "hidden",
      display: "flex", alignItems: "center", justifyContent: "center" });
    const canvas = css(el("canvas", "sketch-canvas"), { display: "block", flex: "0 0 auto", touchAction: "none" });
    canvas.setAttribute("aria-label", "Sketch canvas");
    canvas.tabIndex = 0;
    stage.append(canvas);
    wrap.append(bar, stage);
    container.append(wrap);
    const ctx = canvas.getContext("2d");

    const paint = () => {
      const kx = canvas.width / doc.width, ky = canvas.height / doc.height;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(kx, 0, 0, ky, 0, 0);
      render(ctx, doc, draft);
    };
    /** Sizes the canvas to the room the stage has now (CSS size by the drawing's proportions, backing store by the screen density). */
    function fit() {
      const rw = stage.clientWidth, rh = stage.clientHeight;
      if (!rw || !rh) return;                                   // not laid out (hidden): the next resize fits it
      scale = Math.max(0.05, Math.min(rw / doc.width, rh / doc.height, MAX_ZOOM));
      const cw = Math.max(1, Math.floor(doc.width * scale)), ch = Math.max(1, Math.floor(doc.height * scale));
      const dpr = Math.max(1, Math.min(3, root.devicePixelRatio || 1));
      css(canvas, { width: `${cw}px`, height: `${ch}px` });
      const bw = Math.round(cw * dpr), bh = Math.round(ch * dpr);
      if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
      paint();
    }
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => fit()) : null;
    if (ro) ro.observe(stage);
    const onWinResize = () => fit();
    root.addEventListener("resize", onWinResize);

    const changed = () => { paint(); if (typeof opts.onChange === "function") opts.onChange(F.validate(doc).doc); };
    const commit = (s) => {
      const r = F.validate({ ...doc, strokes: [...doc.strokes, s] });
      if (!r.ok) return false;          // over a limit: the stroke is not kept (the drawing stays valid at every moment)
      doc = r.doc;
      redo = [];
      return true;
    };
    function setTool(t) {
      if (!F.TOOLS.includes(t)) return;
      tool = t;
      for (const [k, x] of Object.entries(toolBtns)) x.setAttribute("aria-pressed", String(k === t));
    }
    function undo() { if (doc.strokes.length) { redo.push(doc.strokes[doc.strokes.length - 1]); doc = { ...doc, strokes: doc.strokes.slice(0, -1) }; changed(); } }
    function redoOne() { const s = redo.pop(); if (s) { doc = { ...doc, strokes: [...doc.strokes, s] }; changed(); } }
    function clear() { if (doc.strokes.length) { redo = [...doc.strokes].reverse(); doc = { ...doc, strokes: [] }; changed(); } }
    undoBtn.addEventListener("click", undo);
    redoBtn.addEventListener("click", redoOne);
    clearBtn.addEventListener("click", clear);

    // drawing coordinates from a pointer event, whatever size the canvas is shown at
    const at = (e) => {
      const r = canvas.getBoundingClientRect();
      return [(e.clientX - r.left) * (doc.width / r.width), (e.clientY - r.top) * (doc.height / r.height)];
    };
    let textBox = null;
    function askText(p) {
      if (textBox) textBox.remove();
      const box = css(el("input", "sketch-text"), { position: "absolute",
        left: `${canvas.offsetLeft + p[0] * scale}px`, top: `${canvas.offsetTop + p[1] * scale}px`, minWidth: "120px" });
      box.type = "text";
      box.maxLength = F.LIMITS.textChars;
      box.setAttribute("aria-label", "Text for the sketch");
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
      box.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); done(true); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); } });
      box.addEventListener("blur", () => done(true));
    }

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const p = at(e);
      if (tool === "text") { e.preventDefault(); askText(p); return; }
      canvas.setPointerCapture?.(e.pointerId);
      draft = { id: "draft", tool, color, width, points: tool === "pen" ? [p] : [p, p] };
      paint();
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!draft) return;
      const p = at(e);
      if (draft.tool === "pen") draft.points.push(p);
      else draft.points[1] = p;
      paint();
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
    fit();

    const api = {
      element: wrap,
      /** The current drawing (a validated copy, `corvin.drawing` v1). */
      getDrawing: () => F.validate(doc).doc,
      get doc() { return F.validate(doc).doc; },
      /** The PNG of the drawing at its own size (never the on-screen size): what is saved does not depend on the window. */
      async toPng() {
        const off = document.createElement("canvas");
        off.width = doc.width;
        off.height = doc.height;
        render(off.getContext("2d"), doc, null);
        return new Promise((res, rej) => off.toBlob((b) => (b ? res(b) : rej(new Error("the sketch could not be turned into a PNG"))), "image/png"));
      },
      /** `{ doc, json, png }` - json is the file form, png a Blob of what was drawn. */
      async save() {
        const json = F.toJSON(doc);
        return { doc: JSON.parse(json), json, png: await api.toPng() };
      },
      load(next) {
        const r = F.validate(next);
        if (!r.ok) throw new Error(`invalid sketch: ${r.errors.join("; ")}`);
        doc = r.doc;
        redo = [];
        seq = doc.strokes.length;
        fit();
        changed();
      },
      setTool, undo, redo: redoOne, clear,
      isEmpty: () => doc.strokes.length === 0,
      /**
       * The host-tool control contract (ADR-2367, T-0666): the operations Corvin may run on this sketch, each with its tier - the host
       * asks the person before every one that is not a read. `load` takes a whole `corvin.drawing` document and validates it first.
       */
      controls: () => [
        { op: "get", tier: "read" },
        { op: "load", tier: "change", args: { drawing: "corvin.drawing v1" } },
        { op: "clear", tier: "change" },
        { op: "undo", tier: "change" },
      ],
      control(op, args = {}) {
        if (op === "get") return { drawing: F.validate(doc).doc };
        if (op === "load") { api.load(args.drawing); return { strokes: doc.strokes.length }; }
        if (op === "clear") { clear(); return { strokes: doc.strokes.length }; }
        if (op === "undo") { undo(); return { strokes: doc.strokes.length }; }
        throw new Error(`the sketch offers get, load, clear and undo, not "${op}"`);
      },
      /** Re-fits after a size change the observer cannot see (e.g. a host that moves the surface between windows). */
      resize: fit,
      /** The CSS pixels one drawing unit takes on screen now. */
      getScale: () => scale,
      destroy() { if (ro) ro.disconnect(); root.removeEventListener("resize", onWinResize); wrap.remove(); },
    };
    return api;
  }

  /**
   * A ready-made overlay with the surface, a title and Attach / Cancel - the tool as any webview can add it. It covers the
   * webview (also in full screen) and follows its size. Options: title, attachLabel, container (default document.body), width,
   * height, background, doc, onSave({ doc, json, png }) (async; the dialog closes after it), onCancel(), onEmpty().
   */
  function openDialog(opts = {}) {
    const host = opts.container || document.body;
    const pop = css(el("section", "sketch-pop"), { position: "fixed", inset: "8px", zIndex: "30", display: "flex", flexDirection: "column",
      gap: "6px", padding: "8px", boxSizing: "border-box" });
    pop.id = opts.id || "sketch-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", opts.title || "Draw a sketch");
    const head = css(el("div", "sketch-head"), { display: "flex", alignItems: "center", gap: "6px", flex: "0 0 auto" });
    const title = css(el("span", "grow", opts.title || "Sketch"), { flex: "1" });
    const attach = el("button", "sketch-attach", opts.attachLabel || "Attach sketch");
    attach.type = "button";
    attach.id = opts.attachId || `${pop.id}-attach`;
    const cancel = el("button", "sketch-cancel", "Cancel");
    cancel.type = "button";
    cancel.id = opts.cancelId || `${pop.id}-cancel`;
    head.append(title, attach, cancel);
    const body = css(el("div", "sketch-body"), { flex: "1 1 auto", minHeight: "0", display: "flex" });
    pop.append(head, body);
    host.append(pop);
    const surface = mount(body, { width: opts.width, height: opts.height, background: opts.background, doc: opts.doc });
    let open = true;
    const close = () => { if (!open) return; open = false; surface.destroy(); pop.remove(); };
    cancel.addEventListener("click", () => { close(); if (typeof opts.onCancel === "function") opts.onCancel(); });
    pop.addEventListener("keydown", (e) => { if (e.key === "Escape" && e.target.tagName !== "INPUT") { e.preventDefault(); cancel.click(); } });
    attach.addEventListener("click", async () => {
      if (surface.isEmpty()) { if (typeof opts.onEmpty === "function") opts.onEmpty(); return; }
      const result = await surface.save();
      close();
      if (typeof opts.onSave === "function") await opts.onSave(result);
    });
    return { element: pop, surface, close, isOpen: () => open };
  }

  root.CorvinDrawingCanvas = Object.freeze({ mount, openDialog, drawStroke, version: 2 });
})(typeof window !== "undefined" ? window : globalThis);
