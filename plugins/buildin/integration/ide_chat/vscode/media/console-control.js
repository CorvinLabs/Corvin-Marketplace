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

  // a secret field: a password input - also one whose show/hide toggle made it type=text (its autocomplete still says so; review N2)
  const SECRET_AUTOCOMPLETE = /\b(current-password|new-password|one-time-code)\b/i;
  const secret = (el) => el.type === "password" || SECRET_AUTOCOMPLETE.test(String((el.getAttribute && el.getAttribute("autocomplete")) || ""));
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

  /** What the page shows of the declared elements now. */
  /** What the page shows of the declared elements now; `full` (the whole value, for the stamp) is never sent anywhere. */
  function stateOf(doc, declared) {
    return [...declared.values()].map((d) => {
      const at = locate(doc, d);
      if (!at.el) return { ...d, present: false, note: at.error };
      const full = d.kind === "field" && "value" in at.el ? String(at.el.value) : null;
      return { ...d, present: true, enabled: !at.el.disabled, full, ...(secret(at.el) ? { sensitive: true } : {}), ...(d.kind === "field" ? valueOf(at.el) : {}) };
    });
  }
  const shown = (state) => state.map(({ full, ...e }) => e);
  /** A digest of that state over the FULL values (review N4): what the person was asked about must still be there when the action runs. */
  function stampOf(state) {
    const s = JSON.stringify(state.map((e) => [e.id, e.present, e.enabled, e.full === undefined ? null : e.full, !!e.filled]));
    let h1 = 2166136261, h2 = 0x9e3779b9;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 ^= c; h1 = Math.imul(h1, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0; h2 ^= h2 >>> 13;
    }
    return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
  }

  function handle(win, req) {
    const doc = win.document;
    // the page must still be the panel it was opened as - an in-page link to another page (e.g. a sensitive one) ends control (finding 6)
    const route = typeof req.route === "string" ? req.route : "";
    const here = String((win.location && win.location.pathname) || "");
    if (!route || !(here === `/console${route}` || here.startsWith(`/console${route}/`))) throw new Error(`the window shows another page now (${here.slice(0, 80)}) - refused`);
    const declared = new Map((Array.isArray(req.elements) ? req.elements : []).filter((e) => e && typeof e.id === "string").map((e) => [e.id, e]));
    const state = stateOf(doc, declared);
    if (req.op === "read") return { elements: shown(state), stamp: stampOf(state) };
    if (typeof req.expect !== "string" || req.expect !== stampOf(state)) throw new Error("the page changed since the question was asked - nothing was done; read it again");
    const d = declared.get(req.element);
    if (!d) throw new Error("not a declared element of this panel");
    const at = locate(doc, d);
    if (!at.el) throw new Error(at.error);
    const el = at.el;
    if (el.disabled) throw new Error(`"${d.label}" is disabled now`);
    if (req.op === "fill") {
      if (d.kind !== "field" || !("value" in el) || el.type === "file") throw new Error(`"${d.label}" is not a field`);
      if (secret(el)) throw new Error(`"${d.label}" is a password field: Corvin never fills it in a console window (finding 5)`);
      if (el.type === "checkbox" || el.type === "radio") throw new Error(`"${d.label}" is a switch: press it instead`);
      setValue(win, el, req.value);
      flash(el);
      return { element: d.id, value_after: String(el.value).slice(0, 2000) };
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
