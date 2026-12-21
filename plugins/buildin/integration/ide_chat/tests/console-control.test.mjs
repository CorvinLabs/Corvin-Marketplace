// The page script of element control in console windows (ADR-2370, plugin ADR-0031): only declared ids, only elements React rendered with
// that attribute (an injected copy carries no React props and is refused), exactly one match, a password never read back.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const C = createRequire(import.meta.url)(join(root, "shared/client/console-control.cjs"));

class Event { constructor(type, o) { this.type = type; Object.assign(this, o); } }
class El {
  constructor(attrs, { react = true, value = "", type = "text", disabled = false } = {}) {
    this.attrs = attrs; this._value = value; this.type = type; this.disabled = disabled; this.events = []; this.clicks = 0; this.style = {};
    if (react) this["__reactProps$abc123"] = { ...attrs };
  }
  getAttribute(k) { return this.attrs[k] ?? null; }
  dispatchEvent(e) { this.events.push(e.type); }
  click() { this.clicks++; }
}
class HTMLInputElement extends El {}
Object.defineProperty(HTMLInputElement.prototype, "value", { get() { return this._value; }, set(v) { this._value = v; }, configurable: true });
class HTMLTextAreaElement extends HTMLInputElement {}
class HTMLSelectElement extends HTMLInputElement {}
class HTMLButtonElement extends El {}

function win(elements) {
  return { HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, Event,
    document: { querySelectorAll: (sel) => (sel === "[data-ide-el]" ? elements : []) } };
}
const DECL = [{ id: "workflows.new-title", kind: "field", label: "Workflow title" }, { id: "workflows.new", kind: "button", label: "New workflow", safe: true },
  { id: "workflows.new-create", kind: "button", label: "Create workflow" }];

test("read: declared elements with their value; an undeclared element on the page is never mentioned", () => {
  const title = new HTMLInputElement({ "data-ide-el": "workflows.new-title" }, { value: "Morning" });
  const other = new HTMLInputElement({ "data-ide-el": "workflows.secret-thing" }, { value: "x" });
  const r = C.handle(win([title, other]), { op: "read", elements: DECL });
  assert.deepEqual(r.elements.map((e) => [e.id, e.present, e.value]), [["workflows.new-title", true, "Morning"], ["workflows.new", false, undefined], ["workflows.new-create", false, undefined]]);
});

test("fill: React's way (setter + input event); press clicks; only declared ids", () => {
  const title = new HTMLInputElement({ "data-ide-el": "workflows.new-title" });
  const btn = new HTMLButtonElement({ "data-ide-el": "workflows.new" });
  const w = win([title, btn]);
  assert.deepEqual(C.handle(w, { op: "fill", element: "workflows.new-title", value: "Digest", elements: DECL }), { element: "workflows.new-title", value_after: "Digest" });
  assert.deepEqual(title.events, ["input"]);
  assert.deepEqual(C.handle(w, { op: "press", element: "workflows.new", elements: DECL }), { element: "workflows.new", pressed: true });
  assert.equal(btn.clicks, 1);
  assert.throws(() => C.handle(w, { op: "press", element: "workflows.delete-all", elements: DECL }), /not a declared element/);
  assert.throws(() => C.handle(w, { op: "fill", element: "workflows.new", value: "x", elements: DECL }), /not a field/);
});

test("an element that copies the attribute but was not rendered by React is refused - injected HTML can never be operated", () => {
  const injected = new HTMLButtonElement({ "data-ide-el": "workflows.new-create" }, { react: false });
  assert.throws(() => C.handle(win([injected]), { op: "press", element: "workflows.new-create", elements: DECL }), /did not render - refused/);
  assert.equal(injected.clicks, 0);
  const real = new HTMLButtonElement({ "data-ide-el": "workflows.new-create" });
  assert.throws(() => C.handle(win([real, injected]), { op: "press", element: "workflows.new-create", elements: DECL }), /did not render - refused/);
  assert.equal(real.clicks, 0, "a real element beside an injected copy is not pressed either");
  const spoof = new HTMLButtonElement({ "data-ide-el": "workflows.new-create" }, { react: false });
  spoof["__reactProps$x"] = { "data-ide-el": "workflows.other" };
  assert.throws(() => C.handle(win([spoof]), { op: "press", element: "workflows.new-create", elements: DECL }), /did not render - refused/);
});

test("two React-rendered copies, a disabled element, a password field", () => {
  const a = new HTMLButtonElement({ "data-ide-el": "workflows.new" });
  const b = new HTMLButtonElement({ "data-ide-el": "workflows.new" });
  assert.throws(() => C.handle(win([a, b]), { op: "press", element: "workflows.new", elements: DECL }), /more than once/);
  const off = new HTMLButtonElement({ "data-ide-el": "workflows.new-create" }, { disabled: true });
  assert.throws(() => C.handle(win([off]), { op: "press", element: "workflows.new-create", elements: DECL }), /disabled/);
  const pw = new HTMLInputElement({ "data-ide-el": "workflows.new-title" }, { type: "password", value: "sk-SECRET" });
  const r = C.handle(win([pw]), { op: "read", elements: DECL });
  assert.equal(r.elements[0].filled, true);
  assert.ok(!JSON.stringify(r).includes("sk-SECRET"), "a password is never read back");
  assert.ok(!JSON.stringify(C.handle(win([pw]), { op: "fill", element: "workflows.new-title", value: "sk-NEW", elements: DECL })).includes("sk-NEW"));
});
