// The canvas panel (ADR-2371 / CONCEPT-0154 backend; CONCEPT-0171 side-chat wiring): a persistent, multi-canvas drawing
// surface shared between the person and the agent. Unlike the sketch tool (drawing-canvas.js, fire-and-forget PNG), a canvas
// is a server-side, versioned document of typed layers (stroke_group/image/text), each tagged `added_by: "user"|"agent"`, and
// lives across sessions ("old drawings" the person can reopen). This module never talks to the network itself - everything
// goes through the host's postMessage relay (vscode/src/sideChat.js), which already holds the authenticated console
// connection; this file only builds DOM and sends/receives the dedicated canvas* message types.
//
//   const p = CorvinCanvasPanel.mount(container, { post(msg), onMaximizeChange(bool) -> (optional; the
//     corner Maximize/Restore button's own state - the host may hide ITS surrounding chrome so this
//     panel's flex:1 fills the freed space; nothing required if the embedding page has no such chrome) });
//   p.handle(message)   // feed every canvasList/canvasState/canvasStreamEvent/canvasAssetFetched/canvasError the host posts
//   p.destroy()
(function (root) {
  "use strict";

  // "diamond"/"round-rect" (operator 2026-12-24: "formen zum zeichnen fuer technische abluaefe") are
  // the two shapes a flowchart/process diagram needs beyond what a sketch already had (decision and
  // process/terminal boxes) - same stroke-primitive model as rect/ellipse, just a different path.
  const TOOLS = ["pen", "eraser", "line", "arrow", "rect", "round-rect", "diamond", "ellipse", "text"];
  const LABEL = { pen: "Pen", eraser: "Eraser", line: "Line", arrow: "Arrow", rect: "Rectangle", "round-rect": "Process box", diamond: "Decision", ellipse: "Ellipse", text: "Text" };
  const WIDTHS = [2, 4, 8, 16];
  const MAX_ZOOM = 3;
  const ROUND_RADIUS = 10; // px in canvas-document units, fixed - not worth a UI control for an MVP shape

  // A minimal, local icon set (NOT side-chat.js's ICONS map - that lives in a separate script scope
  // with no shared JS state; this module stays self-contained so any future embed gets the same
  // icons for free, matching the operator's "allgemeingueltig" ask from earlier in this session).
  // Same wrapper shape as side-chat.js's own iconSvg(), so it looks identical wherever both appear.
  const ICONS = {
    maximize: '<path d="M4 9V4h5"/><path d="M15 4h5v5"/><path d="M20 15v5h-5"/><path d="M9 20H4v-5"/>',
    minimize: '<path d="M9 4v5H4"/><path d="M15 4v5h5"/><path d="M20 15h-5v5"/><path d="M4 15h5v5"/>',
  };
  function iconSvg(name) {
    return `<svg class="svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ""}</svg>`;
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  const css = (n, p) => { Object.assign(n.style, p); return n; };

  /** Traces a rounded-rectangle path between the two diagonal corners `p` bounds - shared by the
   * stroke and the fill pass so they can never draw slightly different rectangles. */
  function traceRoundRect(ctx, p) {
    const x = Math.min(p[0][0], p[1][0]), y = Math.min(p[0][1], p[1][1]);
    const w = Math.abs(p[1][0] - p[0][0]), h = Math.abs(p[1][1] - p[0][1]);
    const r = Math.min(ROUND_RADIUS, w / 2, h / 2);
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, h, r);
    else {
      // roundRect() is Chromium 99+ / all VS Code webviews in practice, but a plain rect is a
      // perfectly safe degrade for anything older rather than a thrown exception mid-stroke.
      ctx.rect(x, y, w, h);
    }
  }

  /** Traces a diamond (decision shape) path between the two diagonal corners `p` bounds - its four
   * points are the midpoints of the bounding box's own four edges. */
  function traceDiamond(ctx, p) {
    const x = Math.min(p[0][0], p[1][0]), y = Math.min(p[0][1], p[1][1]);
    const w = Math.abs(p[1][0] - p[0][0]), h = Math.abs(p[1][1] - p[0][1]);
    const cx = x + w / 2, cy = y + h / 2;
    ctx.beginPath();
    ctx.moveTo(cx, y);
    ctx.lineTo(x + w, cy);
    ctx.lineTo(cx, y + h);
    ctx.lineTo(x, cy);
    ctx.closePath();
  }

  function drawLayer(ctx, layer, assets) {
    if (layer.hiddenLocal) return;
    ctx.save();
    if (layer.type === "stroke_group") {
      for (const s of layer.strokes || []) {
        ctx.strokeStyle = s.color;
        ctx.fillStyle = s.color;
        ctx.lineWidth = s.width;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        if (s.fill && s.shape) drawShapeFill(ctx, s);
        const p = s.points;
        if (!p || !p.length) continue;
        if (s.shape === "rect") {
          const x = Math.min(p[0][0], p[1][0]), y = Math.min(p[0][1], p[1][1]);
          ctx.strokeRect(x, y, Math.abs(p[1][0] - p[0][0]), Math.abs(p[1][1] - p[0][1]));
        } else if (s.shape === "round-rect") {
          traceRoundRect(ctx, p);
          ctx.stroke();
        } else if (s.shape === "diamond") {
          traceDiamond(ctx, p);
          ctx.stroke();
        } else if (s.shape === "ellipse") {
          ctx.beginPath();
          ctx.ellipse((p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2, Math.abs(p[1][0] - p[0][0]) / 2, Math.abs(p[1][1] - p[0][1]) / 2, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else if (s.shape === "line" || s.shape === "arrow") {
          ctx.beginPath();
          ctx.moveTo(p[0][0], p[0][1]);
          ctx.lineTo(p[1][0], p[1][1]);
          ctx.stroke();
          if (s.shape === "arrow") {
            const a = Math.atan2(p[1][1] - p[0][1], p[1][0] - p[0][0]);
            const len = 10 + s.width * 2;
            ctx.beginPath();
            ctx.moveTo(p[1][0], p[1][1]);
            ctx.lineTo(p[1][0] - len * Math.cos(a - Math.PI / 7), p[1][1] - len * Math.sin(a - Math.PI / 7));
            ctx.lineTo(p[1][0] - len * Math.cos(a + Math.PI / 7), p[1][1] - len * Math.sin(a + Math.PI / 7));
            ctx.closePath();
            ctx.fill();
          }
        } else {
          // pen (freehand) or eraser: a plain polyline. An eraser stroke carries color "erase" - the page paints it in the
          // canvas background colour so it reads as removal without the backend needing a real erase primitive.
          ctx.beginPath();
          ctx.moveTo(p[0][0], p[0][1]);
          if (p.length === 1) ctx.lineTo(p[0][0] + 0.01, p[0][1]);
          for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]);
          ctx.stroke();
        }
      }
    } else if (layer.type === "text") {
      ctx.font = `${Math.max(10, 24)}px sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillStyle = "#24292f";
      ctx.fillText(layer.text || "", layer.x, layer.y);
    } else if (layer.type === "image") {
      const img = assets.get(layer.asset_ref);
      if (img && img.complete) ctx.drawImage(img, layer.x, layer.y, layer.w || img.width, layer.h || img.height);
    }
    ctx.restore();
  }

  function drawShapeFill(ctx, s) {
    const p = s.points;
    ctx.save();
    ctx.fillStyle = s.fillColor || s.color;
    if (s.shape === "rect") {
      const x = Math.min(p[0][0], p[1][0]), y = Math.min(p[0][1], p[1][1]);
      ctx.fillRect(x, y, Math.abs(p[1][0] - p[0][0]), Math.abs(p[1][1] - p[0][1]));
    } else if (s.shape === "round-rect") {
      traceRoundRect(ctx, p);
      ctx.fill();
    } else if (s.shape === "diamond") {
      traceDiamond(ctx, p);
      ctx.fill();
    } else if (s.shape === "ellipse") {
      ctx.beginPath();
      ctx.ellipse((p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2, Math.abs(p[1][0] - p[0][0]) / 2, Math.abs(p[1][1] - p[0][1]) / 2, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function mount(container, opts = {}) {
    const post = opts.post || (() => {});
    const CW = 960, CH = 600, BG = "#ffffff";

    let list = [];               // canvas summaries (for the "old drawings" picker)
    let canvas = null;           // the open canvas (server shape), or null
    let tool = "pen", color = "#24292f", width = WIDTHS[0], fillOn = false;
    let draft = null;
    let scale = 1;
    const assets = new Map();    // asset_ref -> HTMLImageElement
    const pendingAssetFetch = new Set();
    const layerVis = new Map();  // layer_id -> bool, client-only "hidden" toggle (the backend has no such field)
    let assetReqSeq = 0;
    const assetReqs = new Map(); // id -> resolve({assetId}) for uploads
    let pendingImageImport = null; // {b64, name, mime} queued while a canvas is still opening

    const wrap = css(el("div", "canvas-panel"), { display: "flex", flexDirection: "column", gap: "6px", width: "100%", height: "100%", minHeight: "0", minWidth: "0", boxSizing: "border-box" });

    // ---- picker: list of saved canvases ("old drawings") -----------------------------------------------------------------
    const picker = el("div", "canvas-picker");
    const pickerList = el("div", "canvas-picker-list");
    const newBtn = el("button", "canvas-new", "New canvas");
    newBtn.type = "button";
    newBtn.addEventListener("click", () => post({ type: "canvasOpen" }));
    const refreshBtn = el("button", "canvas-refresh", "Refresh");
    refreshBtn.type = "button";
    refreshBtn.addEventListener("click", () => post({ type: "canvasList" }));
    const pickerBar = el("div", "canvas-picker-bar");
    pickerBar.append(newBtn, refreshBtn);
    picker.append(pickerBar, pickerList);

    function renderPicker() {
      pickerList.textContent = "";
      if (!list.length) { pickerList.append(el("div", "muted canvas-empty", "No canvases yet - start a new one.")); return; }
      for (const c of list.slice().sort((a, b) => b.updated_at - a.updated_at)) {
        const row = el("div", "canvas-picker-row");
        const title = el("button", "canvas-picker-open", c.title || "Untitled");
        title.type = "button";
        title.addEventListener("click", () => post({ type: "canvasOpen", canvasId: c.canvas_id }));
        const meta = el("span", "muted canvas-picker-meta", `${(c.layers || []).length} layer${(c.layers || []).length === 1 ? "" : "s"}`);
        row.append(title, meta);
        pickerList.append(row);
      }
    }

    // ---- editor: toolbar + stage + layers panel ---------------------------------------------------------------------------
    const editor = css(el("div", "canvas-editor"), { display: "none", flexDirection: "column", gap: "6px", flex: "1 1 auto", minHeight: "0" });
    const bar = el("div", "canvas-bar");
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Canvas tools");
    const toolBtns = {};
    for (const t of TOOLS) {
      const b = el("button", "canvas-tool", LABEL[t]);
      b.type = "button";
      b.dataset.tool = t;
      b.setAttribute("aria-pressed", String(t === tool));
      b.addEventListener("click", () => setTool(t));
      toolBtns[t] = b;
      bar.append(b);
    }
    const colorInput = el("input", "canvas-color");
    colorInput.type = "color";
    colorInput.value = color;
    colorInput.setAttribute("aria-label", "Stroke colour");
    colorInput.addEventListener("input", () => { color = colorInput.value; });
    const fillLabel = el("label", "canvas-fill-label");
    const fillCheck = el("input", "canvas-fill");
    fillCheck.type = "checkbox";
    fillCheck.addEventListener("change", () => { fillOn = fillCheck.checked; });
    fillLabel.append(fillCheck, document.createTextNode(" Fill"));
    const widthSel = el("select", "canvas-width");
    widthSel.setAttribute("aria-label", "Stroke width");
    for (const w of WIDTHS) { const o = el("option", null, `${w} px`); o.value = String(w); widthSel.append(o); }
    widthSel.addEventListener("change", () => { width = Number(widthSel.value) || WIDTHS[0]; });
    // "neue Bilder... laden oder speichern soll funktionieren" (operator 2026-12-24): a fresh
    // canvas reachable without first backing out to the picker, same canvasOpen (no id) the
    // picker's own "New canvas" sends.
    const newCanvasBtn = el("button", "canvas-new", "New");
    newCanvasBtn.type = "button";
    newCanvasBtn.title = "Start a new, empty canvas";
    newCanvasBtn.addEventListener("click", () => post({ type: "canvasOpen" }));
    const imageBtn = el("button", "canvas-image", "Insert image...");
    imageBtn.type = "button";
    const fileInput = el("input", "canvas-file-input");
    fileInput.type = "file";
    fileInput.accept = "image/png,image/jpeg,image/webp";
    fileInput.hidden = true;
    imageBtn.addEventListener("click", () => fileInput.click());
    // "speichern soll funktionieren": the rendered stage, flattened to a PNG right here (no asset/
    // layer, no server round-trip) - canvasExportPng asks the host for a native Save dialog, same
    // shape as the main chat's own saveMedia. Never offered on an empty canvas (nothing to save).
    const saveBtn = el("button", "canvas-save", "Save as image...");
    saveBtn.type = "button";
    saveBtn.addEventListener("click", () => {
      if (!canvas) return;
      const dataUrl = stageCanvas.toDataURL("image/png");
      post({ type: "canvasExportPng", dataB64: dataUrl.split(",")[1] || "", suggestedName: `${canvas.title || "drawing"}.png` });
    });
    const closeBtn = el("button", "canvas-close", "Back to list");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => post({ type: "canvasClose" }));
    bar.append(colorInput, fillLabel, widthSel, newCanvasBtn, imageBtn, fileInput, saveBtn, closeBtn);

    const body = css(el("div", "canvas-body"), { display: "flex", flex: "1 1 auto", minHeight: "0", gap: "6px" });
    const stage = css(el("div", "canvas-stage"), { position: "relative", flex: "1 1 auto", minHeight: "0", minWidth: "0", overflow: "hidden",
      display: "flex", alignItems: "center", justifyContent: "center" });
    const stageCanvas = css(el("canvas", "canvas-stage-canvas"), { display: "block", touchAction: "none" });
    stageCanvas.tabIndex = 0;
    stage.append(stageCanvas);
    // An icon button floating in the stage's own corner (operator 2026-12-24: "der maximize button
    // soll in der ecke sein und ein symbol haben"), not a text row entry - `stage` is already
    // `position: relative`. Maximizing does NOT move or re-parent any DOM (no portal, no
    // position:fixed overlay - that earlier approach fought the host page's own layout): it tells
    // the host via `opts.onMaximizeChange(bool)` to hide ITS OTHER sections (the log, the idea
    // board, ...) so this panel's own `flex: 1 1 auto` (side-chat.html.tpl) simply claims the
    // freed space - the composer below (mic, attach, send) is a sibling the host never hides, so
    // it keeps working the whole time, which is what makes a maximized canvas still usable as a
    // real chat with mic + attachments instead of a drawing-only overlay.
    let maximized = false;
    // Plain "icon" (30px/18px svg), not "icon sm" (24px/14px) - operator 2026-12-24: "mach mal den
    // maximize button etwas groesser" - it floats alone over the canvas with no neighbours to stay
    // visually consistent with, so there is no reason to keep it at the toolbar's smaller size.
    const maximizeBtn = css(el("button", "canvas-maximize icon"), { position: "absolute", top: "6px", right: "6px", zIndex: "5" });
    maximizeBtn.type = "button";
    function renderMaximizeBtn() {
      maximizeBtn.innerHTML = iconSvg(maximized ? "minimize" : "maximize");
      maximizeBtn.title = maximized ? "Restore" : "Maximize";
      maximizeBtn.setAttribute("aria-label", maximizeBtn.title);
      maximizeBtn.setAttribute("aria-pressed", String(maximized));
    }
    function setMaximized(on) {
      maximized = on;
      renderMaximizeBtn();
      opts.onMaximizeChange?.(maximized);
      fit();
    }
    renderMaximizeBtn();
    maximizeBtn.addEventListener("click", () => setMaximized(!maximized));
    // Capture phase, on the panel itself: Escape must restore regardless of which descendant
    // (a tool button, the stage, a layer checkbox) happens to hold focus.
    wrap.addEventListener("keydown", (e) => { if (e.key === "Escape" && maximized) { e.preventDefault(); setMaximized(false); } }, true);
    stage.append(maximizeBtn);
    const layersPanel = css(el("div", "canvas-layers"), { width: "160px", flex: "0 0 auto", overflowY: "auto" });
    body.append(stage, layersPanel);
    editor.append(bar, body);

    wrap.append(picker, editor);
    container.append(wrap);
    const ctx = stageCanvas.getContext("2d");

    function setTool(t) {
      tool = t;
      for (const [k, x] of Object.entries(toolBtns)) x.setAttribute("aria-pressed", String(k === t));
    }

    function layersOrEmpty() { return (canvas && Array.isArray(canvas.layers)) ? canvas.layers : []; }

    function ensureAsset(ref) {
      if (!ref || assets.has(ref) || pendingAssetFetch.has(ref)) return;
      pendingAssetFetch.add(ref);
      const id = `a${++assetReqSeq}`;
      assetReqs.set(id, () => {});
      post({ type: "canvasFetchAsset", id, assetId: ref });
    }

    function paint() {
      const kx = stageCanvas.width / CW, ky = stageCanvas.height / CH;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, stageCanvas.width, stageCanvas.height);
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, stageCanvas.width, stageCanvas.height);
      ctx.setTransform(kx, 0, 0, ky, 0, 0);
      for (const layer of layersOrEmpty()) {
        if (layerVis.get(layer.layer_id) === false) continue;
        if (layer.type === "image") ensureAsset(layer.asset_ref);
        drawLayer(ctx, layer, assets);
      }
      if (draft) drawLayer(ctx, { type: "stroke_group", strokes: [draft] }, assets);
    }

    function fit() {
      const rw = stage.clientWidth, rh = stage.clientHeight;
      if (!rw || !rh) return;
      scale = Math.max(0.05, Math.min(rw / CW, rh / CH, MAX_ZOOM));
      const cw = Math.max(1, Math.floor(CW * scale)), ch = Math.max(1, Math.floor(CH * scale));
      const dpr = Math.max(1, Math.min(3, root.devicePixelRatio || 1));
      css(stageCanvas, { width: `${cw}px`, height: `${ch}px` });
      const bw = Math.round(cw * dpr), bh = Math.round(ch * dpr);
      if (stageCanvas.width !== bw || stageCanvas.height !== bh) { stageCanvas.width = bw; stageCanvas.height = bh; }
      paint();
    }
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => fit()) : null;
    if (ro) ro.observe(stage);

    function renderLayers() {
      layersPanel.textContent = "";
      const layers = layersOrEmpty();
      if (!layers.length) { layersPanel.append(el("div", "muted canvas-layers-empty", "No layers yet.")); return; }
      for (const layer of layers.slice().reverse()) {
        const row = el("div", "canvas-layer-row");
        const vis = el("input", "canvas-layer-vis");
        vis.type = "checkbox";
        vis.checked = layerVis.get(layer.layer_id) !== false;
        vis.title = "Show/hide in this view only (not saved)";
        vis.addEventListener("change", () => { layerVis.set(layer.layer_id, vis.checked); paint(); });
        const kind = el("span", "canvas-layer-kind", layer.type.replace("_", " "));
        const who = el("span", `canvas-layer-who who-${layer.added_by}`, layer.added_by === "agent" ? "Agent" : "You");
        row.append(vis, kind, who);
        layersPanel.append(row);
      }
    }

    const at = (e) => {
      const r = stageCanvas.getBoundingClientRect();
      return [(e.clientX - r.left) * (CW / r.width), (e.clientY - r.top) * (CH / r.height)];
    };
    let textBox = null;
    function askText(p) {
      if (textBox) textBox.remove();
      const box = css(el("input", "canvas-text-input"), { position: "absolute",
        left: `${stageCanvas.offsetLeft + p[0] * scale}px`, top: `${stageCanvas.offsetTop + p[1] * scale}px`, minWidth: "120px" });
      box.type = "text";
      box.maxLength = 500;
      stage.append(box);
      textBox = box;
      box.focus();
      const done = (keep) => {
        if (textBox !== box) return;
        textBox = null;
        const t = box.value.trim();
        box.remove();
        if (keep && t) submitOp("add_text_layer", { layer_id: newLayerId(), type: "text", created_at: Date.now() / 1000, text: t, x: Math.round(p[0]), y: Math.round(p[1]) });
      };
      box.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); done(true); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); } });
      box.addEventListener("blur", () => done(true));
    }

    let layerSeq = 0;
    function newLayerId() { return `l${Date.now().toString(36)}${++layerSeq}`; }

    function submitOp(op, layer) {
      if (!canvas) return;
      post({ type: "canvasOp", op, layer, baseVersion: canvas.version });
    }

    stageCanvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !canvas) return;
      const p = at(e);
      if (tool === "text") { e.preventDefault(); askText(p); return; }
      stageCanvas.setPointerCapture?.(e.pointerId);
      const shape = tool === "pen" || tool === "eraser" ? null : tool;
      const strokeColor = tool === "eraser" ? BG : color;
      const fillableShape = shape === "rect" || shape === "round-rect" || shape === "diamond" || shape === "ellipse";
      draft = { points: tool === "pen" || tool === "eraser" ? [p] : [p, p], color: strokeColor, width: tool === "eraser" ? Math.max(width, 12) : width, shape, fill: fillOn && fillableShape, fillColor: color };
      paint();
    });
    stageCanvas.addEventListener("pointermove", (e) => {
      if (!draft) return;
      const p = at(e);
      if (draft.shape) draft.points[1] = p; else draft.points.push(p);
      paint();
    });
    const finish = () => {
      if (!draft || !canvas) { draft = null; return; }
      const d = draft;
      draft = null;
      const tiny = d.shape && d.shape !== "pen" && Math.hypot(d.points[1][0] - d.points[0][0], d.points[1][1] - d.points[0][1]) < 3;
      if (!tiny) {
        submitOp("add_stroke_layer", {
          layer_id: newLayerId(), type: "stroke_group", created_at: Date.now() / 1000,
          strokes: [{ points: d.points, color: d.color, width: d.width, shape: d.shape || undefined, fill: d.fill || undefined, fillColor: d.fillColor }],
        });
      }
      paint();
    };
    stageCanvas.addEventListener("pointerup", finish);
    stageCanvas.addEventListener("pointercancel", finish);

    /** Uploads an already-base64 image as a new asset and places it as a new layer. Used by the
     * "Insert image..." file picker below AND by the lightbox's "Draw on this with the agent"
     * button (CONCEPT-0150 image-viewer extension, 2026-12-23) - same asset/layer path either way.
     * If no canvas is open yet, opens one and replays the import once canvasState reports it. */
    function importImageB64(b64, name, mime) {
      if (!canvas) { pendingImageImport = { b64, name, mime }; post({ type: "canvasOpen" }); return; }
      const id = `u${++assetReqSeq}`;
      assetReqs.set(id, (assetId) => {
        if (!assetId) return;
        submitOp("add_image_layer", { layer_id: newLayerId(), type: "image", created_at: Date.now() / 1000, asset_ref: assetId, x: 40, y: 40, w: 240, h: 180 });
      });
      post({ type: "canvasUploadAsset", id, dataB64: b64, name: String(name || "image.png").slice(0, 200), mime: mime || "image/png" });
    }

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      if (!file) return;
      const b64 = await new Promise((resolve) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(",")[1] || "");
        r.readAsDataURL(file);
      });
      importImageB64(b64, file.name, file.type || "image/png");
    });

    function showPicker() { editor.style.display = "none"; picker.style.display = ""; }
    function showEditor() { picker.style.display = "none"; editor.style.display = "flex"; fit(); }
    showPicker();

    function handle(m) {
      if (!m || typeof m !== "object") return;
      if (m.type === "canvasList") { list = Array.isArray(m.canvases) ? m.canvases : []; if (!canvas) renderPicker(); }
      else if (m.type === "canvasState") {
        canvas = m.canvas || null;
        if (canvas) {
          showEditor(); renderLayers(); paint();
          if (pendingImageImport) { const imp = pendingImageImport; pendingImageImport = null; importImageB64(imp.b64, imp.name, imp.mime); }
        } else { showPicker(); renderPicker(); }
      } else if (m.type === "canvasStreamEvent" && m.event && m.event.type === "op" && canvas) {
        // Another actor (the agent, another tab) committed a layer we did not submit ourselves - the host's REST response
        // already updated `canvas` for our OWN ops, so only apply an event for a version we have not already reached.
        if (m.event.version > canvas.version) {
          canvas = { ...canvas, version: m.event.version, layers: [...canvas.layers, { ...m.event.layer, added_by: m.event.added_by }] };
          renderLayers();
          paint();
        }
      } else if (m.type === "canvasAssetFetched" && typeof m.assetId === "string") {
        pendingAssetFetch.delete(m.assetId);
        if (m.ok && typeof m.b64 === "string") {
          const img = new Image();
          img.onload = paint;
          img.src = `data:${m.mime || "image/png"};base64,${m.b64}`;
          assets.set(m.assetId, img);
        }
      } else if (m.type === "canvasAssetResult") {
        const cb = assetReqs.get(m.id);
        assetReqs.delete(m.id);
        if (cb) cb(m.ok ? m.assetId : null);
      } else if (m.type === "canvasError") {
        showPicker();
      }
    }

    return {
      element: wrap,
      handle,
      isOpen: () => !!canvas,
      importImage: importImageB64,
      isMaximized: () => maximized,
      setMaximized,
      destroy() { if (ro) ro.disconnect(); wrap.remove(); },
    };
  }

  root.CorvinCanvasPanel = Object.freeze({ mount });
})(typeof window !== "undefined" ? window : globalThis);
