// Declarative IDE windows of Corvin plugins (Corvin-Knowledge CONCEPT-0152, ADR-2365; T-0658): draws a window's `spec` from a closed
// vocabulary and emits only `invoke` intents. No plugin code runs here: the console validated the spec (corvin_plugins/ide_surface.py
// is authoritative), this module re-checks the shape so a broken spec shows an error card instead of a blank or half-drawn window.
//
//   const w = CorvinSurfaceSpec.mount(container, spec, { onInvoke({ action, values }), tools: { sketch: CorvinDrawingCanvas } });
//   w.update(spec); w.getValues(); w.destroy();
//
// Elements: heading, markdown (window.CorvinMarkdown, no raw HTML), text, list, table, field (text|textarea|number|select), button
// (calls onInvoke with the current values), image (data: URL only), status (info|ok|warn|error), tool (a host tool by name, e.g. the
// sketch; its value is the tool's getDrawing() document). Layout is set by the module (CSSOM); a host stylesheet only themes the
// `surface-*` classes. Shared by both IDEs' webviews.
(function (root) {
  "use strict";

  const TYPES = ["heading", "markdown", "text", "list", "table", "field", "button", "image", "status", "tool"];
  const MAX_ELEMENTS = 50;
  const HTML = /<\s*\/?\s*[a-zA-Z!]/;
  const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
  const ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  const css = (node, props) => { Object.assign(node.style, props); return node; };

  /** Every reason `spec` cannot be drawn (empty list = drawable). The console's validator stays the authority. */
  function validate(spec) {
    const errs = [];
    const sections = spec && Array.isArray(spec.sections) ? spec.sections : null;
    if (!sections || !sections.length) return ["spec must be {sections: [...]} with at least one element"];
    if (sections.length > MAX_ELEMENTS) errs.push(`more than ${MAX_ELEMENTS} elements`);
    const ids = new Set();
    sections.forEach((s, i) => {
      const at = `sections[${i}]`;
      if (!s || typeof s !== "object") { errs.push(`${at} is not an object`); return; }
      if (!TYPES.includes(s.type)) { errs.push(`${at}.type ${JSON.stringify(s.type)} is unknown`); return; }
      for (const k of ["text", "label", "alt", "placeholder"]) {
        if (typeof s[k] === "string" && HTML.test(s[k])) errs.push(`${at}.${k} contains HTML`);
      }
      if (s.type === "image" && !(typeof s.src === "string" && DATA_IMAGE.test(s.src))) errs.push(`${at}.src must be a data:image URL`);
      if ((s.type === "field" || s.type === "tool")) {
        if (typeof s.id !== "string" || !ID.test(s.id) || ids.has(s.id)) errs.push(`${at}.id must be a unique id`);
        else ids.add(s.id);
      }
      if (s.type === "button" && (typeof s.action !== "string" || !ID.test(s.action))) errs.push(`${at}.action must name an action`);
      if (s.type === "list" && !Array.isArray(s.items)) errs.push(`${at}.items must be a list`);
      if (s.type === "table" && (!Array.isArray(s.columns) || !Array.isArray(s.rows))) errs.push(`${at} must have columns and rows`);
    });
    return errs;
  }

  function errorCard(container, title, errors) {
    const card = css(el("div", "surface-error"), { padding: "8px", borderRadius: "6px" });
    card.setAttribute("role", "alert");
    card.append(el("strong", null, title));
    const ul = el("ul");
    for (const e of errors.slice(0, 8)) ul.append(el("li", null, e));
    card.append(ul);
    container.append(card);
    return card;
  }

  /** Mounts a window. Returns { element, update(spec), getValues(), destroy() }. */
  function mount(container, spec, opts = {}) {
    const tools = opts.tools || {};
    let mounted = [];               // host tools to destroy
    let fields = new Map();         // id -> () => value
    const wrap = css(el("div", "surface"), { display: "flex", flexDirection: "column", gap: "8px", width: "100%", height: "100%",
      minHeight: "0", boxSizing: "border-box", overflow: "auto" });
    container.append(wrap);

    function getValues() {
      const out = {};
      for (const [id, read] of fields) out[id] = read();
      return out;
    }

    function draw(next) {
      for (const t of mounted) { try { t.destroy(); } catch { /* already gone */ } }
      mounted = [];
      fields = new Map();
      wrap.textContent = "";
      const errs = validate(next);
      if (errs.length) { errorCard(wrap, "This window sent data it cannot show", errs); return; }
      for (const s of next.sections) {
        if (s.type === "heading") wrap.append(el("h3", "surface-heading", s.text));
        else if (s.type === "text") wrap.append(el("p", "surface-text", s.text));
        else if (s.type === "markdown") {
          const box = el("div", "surface-markdown md");
          if (root.CorvinMarkdown) box.append(root.CorvinMarkdown.render(s.text)); else box.textContent = s.text;
          wrap.append(box);
        } else if (s.type === "status") {
          const st = el("div", `surface-status tone-${s.tone || "info"}`, s.text);
          st.setAttribute("role", "status");
          wrap.append(st);
        } else if (s.type === "list") {
          const ul = el("ul", "surface-list");
          for (const it of s.items) ul.append(el("li", null, it));
          wrap.append(ul);
        } else if (s.type === "table") {
          const tbl = el("table", "surface-table");
          const tr = el("tr");
          for (const c of s.columns) tr.append(el("th", null, c));
          const thead = el("thead"); thead.append(tr); tbl.append(thead);
          const tb = el("tbody");
          for (const row of s.rows) { const r = el("tr"); for (const c of row) r.append(el("td", null, c)); tb.append(r); }
          tbl.append(tb);
          wrap.append(tbl);
        } else if (s.type === "image") {
          const img = css(el("img", "surface-image"), { maxWidth: "100%" });
          img.src = s.src;
          img.alt = s.alt || "";
          wrap.append(img);
        } else if (s.type === "field") {
          const lab = css(el("label", "surface-field"), { display: "flex", flexDirection: "column", gap: "4px" });
          lab.append(el("span", "surface-label", s.label || s.id));
          let input;
          if (s.input === "textarea") { input = el("textarea"); input.rows = 3; }
          else if (s.input === "select") { input = el("select"); for (const o of s.options || []) { const op = el("option", null, o); op.value = o; input.append(op); } }
          else { input = el("input"); input.type = s.input === "number" ? "number" : "text"; }
          input.className = "surface-input";
          input.dataset.field = s.id;
          if (s.max_length && input.tagName !== "SELECT") input.maxLength = s.max_length;
          if (s.placeholder) input.placeholder = s.placeholder;
          lab.append(input);
          wrap.append(lab);
          fields.set(s.id, () => (s.input === "number" ? (input.value === "" ? null : Number(input.value)) : input.value));
        } else if (s.type === "tool") {
          const box = css(el("div", "surface-tool"), { display: "flex", flexDirection: "column", gap: "4px", minHeight: "320px", height: "55vh" });
          box.dataset.tool = s.tool;
          if (s.label) box.append(el("span", "surface-label", s.label));
          const slot = css(el("div", "surface-tool-slot"), { flex: "1 1 auto", minHeight: "0", display: "flex" });
          box.append(slot);
          wrap.append(box);
          const impl = tools[s.tool];
          if (!impl || typeof impl.mount !== "function") {
            errorCard(slot, "This window needs a newer CorvinOS extension", [`the tool "${s.tool}" is not available here`]);
            continue;
          }
          const inst = impl.mount(slot, {});
          mounted.push(inst);
          fields.set(s.id, () => (typeof inst.getDrawing === "function" ? inst.getDrawing() : null));
        } else if (s.type === "button") {
          const b = el("button", "surface-button", s.label || s.action);
          b.type = "button";
          b.dataset.action = s.action;
          b.addEventListener("click", () => { if (typeof opts.onInvoke === "function") opts.onInvoke({ action: s.action, values: getValues() }); });
          wrap.append(b);
        }
      }
    }

    draw(spec);
    return {
      element: wrap,
      update: draw,
      getValues,
      destroy() { for (const t of mounted) { try { t.destroy(); } catch { /* gone */ } } wrap.remove(); },
    };
  }

  root.CorvinSurfaceSpec = Object.freeze({ mount, validate, TYPES, version: 1 });
})(typeof window !== "undefined" ? window : globalThis);
