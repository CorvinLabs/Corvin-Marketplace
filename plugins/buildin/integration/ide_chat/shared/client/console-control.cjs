// Element control inside a console window (Corvin-Knowledge ADR-2370; plugin ADR-0031). Injected by the IDE's pass-through next to
// console-theme.js, only into console WINDOWS (never the plain console tab). It answers its parent (the VS Code webview) and nobody else.
//
// It acts ONLY on elements the request names from the console's build-time catalog (data-ide-el, read from the page SOURCE at build time),
// and only on an element React itself rendered with exactly that attribute: an element that came into the DOM another way - rendered
// markdown, dangerouslySetInnerHTML, data - carries no React props and is refused, even if it copies the attribute. Exactly one match, or
// nothing happens. A password field is never read back. Never a selector, never a coordinate.
(function (root) {
  "use strict";

  /** React's own props object of a DOM node it rendered (React 17-19: a "__reactProps$<random>" key), or null. */
  function reactProps(el) {
    for (const k of Object.keys(el)) if (k.startsWith("__reactProps$")) return el[k] || null;
    return null;
  }

  /** The ONE element React rendered for this declared id, or an error saying why not. */
  function locate(doc, d) {
    const all = [...doc.querySelectorAll("[data-ide-el]")].filter((e) => e.getAttribute("data-ide-el") === d.id);
    const real = all.filter((e) => { const p = reactProps(e); return p && p["data-ide-el"] === d.id; });
    if (all.length !== real.length) return { error: `"${d.label}" appears on the page in a form the console did not render - refused` };
    if (real.length === 0) return { error: `"${d.label}" is not on the page now (open the part of the page it is in first)` };
    if (real.length > 1) return { error: `"${d.label}" is on the page more than once - refused` };
    return { el: real[0] };
  }

  const secret = (el) => el.type === "password";
  function valueOf(el) {
    if (secret(el)) return { filled: !!el.value };
    if (el.type === "checkbox" || el.type === "radio") return { value: !!el.checked };
    return "value" in el ? { value: String(el.value).slice(0, 2000) } : {};
  }

  /** Sets a value the way React sees a person's typing: the prototype's setter, then the event React listens to. */
  function setValue(win, el, v) {
    const proto = el instanceof win.HTMLTextAreaElement ? win.HTMLTextAreaElement.prototype
      : el instanceof win.HTMLSelectElement ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    desc.set.call(el, String(v));
    el.dispatchEvent(new win.Event(el instanceof win.HTMLSelectElement ? "change" : "input", { bubbles: true }));
  }

  function flash(el) {
    try {
      const o = el.style.outline;
      el.style.outline = "2px solid hsl(var(--primary, 210 80% 55%))";
      setTimeout(() => { el.style.outline = o; }, 900);
    } catch { /* cosmetic */ }
  }

  function handle(win, req) {
    const doc = win.document;
    const declared = new Map((Array.isArray(req.elements) ? req.elements : []).filter((e) => e && typeof e.id === "string").map((e) => [e.id, e]));
    if (req.op === "read") {
      return { elements: [...declared.values()].map((d) => {
        const at = locate(doc, d);
        if (!at.el) return { ...d, present: false, note: at.error };
        return { ...d, present: true, enabled: !at.el.disabled, ...(d.kind === "field" ? valueOf(at.el) : {}) };
      }) };
    }
    const d = declared.get(req.element);
    if (!d) throw new Error("not a declared element of this panel");
    const at = locate(doc, d);
    if (!at.el) throw new Error(at.error);
    const el = at.el;
    if (el.disabled) throw new Error(`"${d.label}" is disabled now`);
    if (req.op === "fill") {
      if (d.kind !== "field" || !("value" in el) || el.type === "file") throw new Error(`"${d.label}" is not a field`);
      if (el.type === "checkbox" || el.type === "radio") throw new Error(`"${d.label}" is a switch: press it instead`);
      setValue(win, el, req.value);
      flash(el);
      return secret(el) ? { element: d.id, filled: true } : { element: d.id, value_after: String(el.value).slice(0, 2000) };
    }
    if (req.op === "press") {
      if (d.kind !== "button") throw new Error(`"${d.label}" is not a button`);
      flash(el);
      el.click();
      return { element: d.id, pressed: true };
    }
    throw new Error("unknown operation");
  }

  /** In the page: answer the parent's requests only. */
  function listen(win) {
    win.addEventListener("message", (e) => {
      const q = e.data;
      if (e.source !== win.parent || !q || q.type !== "corvin-ide-control" || typeof q.id !== "string") return;
      let res;
      try { res = { ok: true, result: handle(win, q) }; } catch (err) { res = { ok: false, error: String((err && err.message) || err).slice(0, 300) }; }
      win.parent.postMessage({ type: "corvin-ide-control-result", id: q.id, ...res }, "*");
    });
  }

  const api = { handle, listen, reactProps };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.CorvinConsoleControl = api;
})(typeof window !== "undefined" ? window : globalThis);
