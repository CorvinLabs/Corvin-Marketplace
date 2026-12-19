// The browser view: the assistant's console browser shown live in an editor tab, through the extension's own login.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function setup(t) {
  const posted = [], panels = [];
  const vscode = { ViewColumn: { Beside: -2 }, window: { createWebviewPanel: (type, title) => {
    const d = []; const p = { type, title, visible: true, webview: { html: "", postMessage: (m) => { posted.push(m); }, onDidReceiveMessage: (f) => { p.onMsg = f; } },
      reveal() {}, onDidDispose: (f) => d.push(f), dispose: () => d.forEach((f) => f()) }; panels.push(p); return p; } } };
  const Module = require("node:module"); const real = Module._load;
  Module._load = function (r, ...a) { return r === "vscode" ? vscode : real.call(this, r, ...a); };
  let mod; try { const f = join(root, "vscode/src/browserview.js"); delete require.cache[require.resolve(f)]; mod = require(f); } finally { Module._load = real; }
  const calls = [];
  const routes = {};
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push(["GET", url, init.headers]); const k = Object.keys(routes).find((r) => url.includes(r)); return routes[k](url); };
  t.after(() => { globalThis.fetch = realFetch; });
  const client = { baseUrl: "http://127.0.0.1:8765", _headers: () => ({ cookie: "c" }), api: async (m, p, b) => { calls.push([m, p, b]); return {}; } };
  const bv = new mod.BrowserView({ client: () => client });
  t.after(() => bv.stop());
  return { bv, posted, panels, calls, routes, mod };
}
const json = (o) => ({ ok: true, status: 200, json: async () => o });

test("opening shows one tab with a strict CSP and no network; a second open reuses it; closing stops the polling", async (t) => {
  const { bv, panels } = setup(t);
  assert.equal((await bv.open()).already, false);
  assert.equal((await bv.open()).already, true);
  assert.equal(panels.length, 1);
  assert.match(panels[0].webview.html, /default-src 'none'; img-src data:/);
  assert.doesNotMatch(panels[0].webview.html, /connect-src|https?:\/\/[a-z]/i);
  panels[0].dispose();
  assert.equal(bv.timer, null);
});

test("a tick lists the sessions, shows the newest one's picture and its new actions with the login of the chat", async (t) => {
  const { bv, posted, routes, calls } = setup(t);
  routes["/browser/sessions"] = () => json({ sessions: [{ session: "s1" }, { session: "s2" }] });
  routes["/actions"] = () => json({ actions: [{ summary: "navigate", url: "https://example.org" }], pending: [], next: 4 });
  routes["/frame.jpg"] = () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from("JPEG") });
  await bv.open();
  await bv.tick();
  const types = posted.map((m) => m.type);
  assert.deepEqual(types, ["actions", "sessions", "frame"]);
  assert.deepEqual(posted[0].items, ["navigate https://example.org"]);
  assert.equal(posted[1].current, "s2");
  assert.equal(Buffer.from(posted[2].data, "base64").toString(), "JPEG");
  assert.ok(calls.every((c) => c[0] !== "GET" || c[2].cookie === "c"));
  await bv.tick();
  assert.ok(calls.some((c) => String(c[1]).includes("since=4")), "the next poll asks only for what is new");
});

test("no session says so; pause and close from the tab go to the console, a forged session id does not", async (t) => {
  const { bv, panels, posted, routes, calls } = setup(t);
  routes["/browser/sessions"] = () => json({ sessions: [] });
  await bv.open(); await bv.tick();
  assert.deepEqual(posted.at(-1), { type: "none" });
  await bv.onMessage({ type: "pause", sid: "s1", paused: true });
  await bv.onMessage({ type: "close", sid: "s1" });
  await bv.onMessage({ type: "close", sid: "../../etc" });
  assert.deepEqual(calls.filter((c) => c[0] === "POST").map((c) => c[1]), ["/v1/console/browser/s1/pause", "/v1/console/browser/s1/close"]);
  void panels;
});
