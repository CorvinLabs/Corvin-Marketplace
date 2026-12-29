// The page script of element control in console windows (ADR-2370, plugin ADR-0031): only declared ids, only elements React rendered with
// that attribute (an injected copy carries no React props and is refused), exactly one match, never a password, only on the panel's own
// route, and only when the page is still in the state the question was about (review 2026-12-21 findings 4-6).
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

const ROUTE = "/app/workflows";
function win(elements, pathname = `/console${ROUTE}`) {
  return { HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, Event, location: { pathname },
    document: { querySelectorAll: (sel) => (sel === "[data-ide-el]" ? elements : []) } };
}
const DECL = [{ id: "workflows.new-title", kind: "field", label: "Workflow title" }, { id: "workflows.new", kind: "button", label: "New workflow", safe: true },
  { id: "workflows.new-create", kind: "button", label: "Create workflow" }];
const read = (w) => C.handle(w, { op: "read", route: ROUTE, elements: DECL });
/** An action as the extension sends it: on the panel's route, against the state it just read. */
const act = (w, req) => C.handle(w, { route: ROUTE, elements: DECL, expect: read(w).stamp, ...req });

test("read: declared elements with their value; an undeclared element on the page is never mentioned", () => {
  const title = new HTMLInputElement({ "data-ide-el": "workflows.new-title" }, { value: "Morning" });
  const other = new HTMLInputElement({ "data-ide-el": "workflows.secret-thing" }, { value: "x" });
  const r = read(win([title, other]));
  assert.deepEqual(r.elements.map((e) => [e.id, e.present, e.value]), [["workflows.new-title", true, "Morning"], ["workflows.new", false, undefined], ["workflows.new-create", false, undefined]]);
  assert.equal(typeof r.stamp, "string");
});

test("fill: React's way (setter + input event); press clicks; only declared ids", () => {
  const title = new HTMLInputElement({ "data-ide-el": "workflows.new-title" });
  const btn = new HTMLButtonElement({ "data-ide-el": "workflows.new" });
  const w = win([title, btn]);
  assert.deepEqual(act(w, { op: "fill", element: "workflows.new-title", value: "Digest" }), { element: "workflows.new-title", value_after: "Digest" });
  assert.deepEqual(title.events, ["input"]);
  assert.deepEqual(act(w, { op: "press", element: "workflows.new" }), { element: "workflows.new", pressed: true });
  assert.equal(btn.clicks, 1);
  assert.throws(() => act(w, { op: "press", element: "workflows.delete-all" }), /not a declared element/);
  assert.throws(() => act(w, { op: "fill", element: "workflows.new", value: "x" }), /not a field/);
});

test("an element that copies the attribute but was not rendered by React is refused - injected HTML can never be operated", () => {
  const injected = new HTMLButtonElement({ "data-ide-el": "workflows.new-create" }, { react: false });
  assert.throws(() => act(win([injected]), { op: "press", element: "workflows.new-create" }), /did not render - refused/);
  assert.equal(injected.clicks, 0);
  const real = new HTMLButtonElement({ "data-ide-el": "workflows.new-create" });
  assert.throws(() => act(win([real, injected]), { op: "press", element: "workflows.new-create" }), /did not render - refused/);
  assert.equal(real.clicks, 0, "a real element beside an injected copy is not pressed either");
  const spoof = new HTMLButtonElement({ "data-ide-el": "workflows.new-create" }, { react: false });
  spoof["__reactProps$x"] = { "data-ide-el": "workflows.other" };
  assert.throws(() => act(win([spoof]), { op: "press", element: "workflows.new-create" }), /did not render - refused/);
});

test("two React-rendered copies, a disabled element, a password field (never read back, never filled)", () => {
  const a = new HTMLButtonElement({ "data-ide-el": "workflows.new" });
  const b = new HTMLButtonElement({ "data-ide-el": "workflows.new" });
  assert.throws(() => act(win([a, b]), { op: "press", element: "workflows.new" }), /more than once/);
  const off = new HTMLButtonElement({ "data-ide-el": "workflows.new-create" }, { disabled: true });
  assert.throws(() => act(win([off]), { op: "press", element: "workflows.new-create" }), /disabled/);
  const pw = new HTMLInputElement({ "data-ide-el": "workflows.new-title" }, { type: "password", value: "sk-SECRET" });
  const r = read(win([pw]));
  assert.equal(r.elements[0].filled, true);
  assert.equal(r.elements[0].sensitive, true);
  assert.ok(!JSON.stringify(r).includes("sk-SECRET"), "a password is never read back");
  assert.throws(() => act(win([pw]), { op: "fill", element: "workflows.new-title", value: "sk-NEW" }), /password field/);
  assert.equal(pw._value, "sk-SECRET");
});

test("finding 6: another page in the window (an in-page link to a sensitive page) refuses everything", () => {
  const btn = new HTMLButtonElement({ "data-ide-el": "workflows.new" });
  const elsewhere = win([btn], "/console/app/api-keys");
  assert.throws(() => C.handle(elsewhere, { op: "read", route: ROUTE, elements: DECL }), /another page now/);
  assert.throws(() => C.handle(elsewhere, { op: "press", route: ROUTE, element: "workflows.new", elements: DECL, expect: "x" }), /another page now/);
  assert.throws(() => C.handle(win([btn]), { op: "read", elements: DECL }), /another page now/, "no route given: refused");
  assert.equal(btn.clicks, 0);
});

test("finding 4: the page changed between the question and the action - nothing is done", () => {
  const title = new HTMLInputElement({ "data-ide-el": "workflows.new-title" }, { value: "asked about this" });
  const create = new HTMLButtonElement({ "data-ide-el": "workflows.new-create" });
  const w = win([title, create]);
  const stamp = read(w).stamp;
  title._value = "changed while the question was open";
  assert.throws(() => C.handle(w, { op: "press", route: ROUTE, element: "workflows.new-create", elements: DECL, expect: stamp }), /page changed since the question/);
  assert.equal(create.clicks, 0);
  assert.throws(() => C.handle(w, { op: "press", route: ROUTE, element: "workflows.new-create", elements: DECL }), /page changed since the question/, "no expected state: refused");
});
