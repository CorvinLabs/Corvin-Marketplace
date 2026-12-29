// The browser view: the assistant's console browser shown live in an editor tab, through the extension's own login. The client is the REAL
// CorvinClient over a model of the console's routes, so a method or route that does not exist fails here.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CorvinClient } from "../shared/client/corvin-client.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function setup(t) {
  const posted = [], panels = [], calls = [];
  const vscode = { ViewColumn: { Beside: -2 }, window: { createWebviewPanel: (type, title) => {
    const d = []; const p = { type, title, visible: true, webview: { html: "", postMessage: (m) => { posted.push(m); }, onDidReceiveMessage: (f) => { p.onMsg = f; } },
      reveal() { p.visible = true; }, onDidDispose: (f) => d.push(f), dispose: () => d.forEach((f) => f()) }; panels.push(p); return p; } } };
  const Module = require("node:module"); const real = Module._load;
  Module._load = function (r, ...a) { return r === "vscode" ? vscode : real.call(this, r, ...a); };
  let mod; try { const f = join(root, "vscode/src/browserview.js"); delete require.cache[require.resolve(f)]; mod = require(f); } finally { Module._load = real; }
  const con = { sessions: [], actions: [], pending: [], frame: "JPEG", fail: 0 };
  const client = new CorvinClient({ baseUrl: "http://127.0.0.1:8765", fetchImpl: async (url, init) => {
    const u = new URL(url), p = u.pathname.replace("/v1/console", "");
    calls.push({ m: init.method || "GET", p: p + u.search, body: init.body ? JSON.parse(init.body) : undefined, h: init.headers });
    if (con.fail) return Response.json({ detail: "no" }, { status: con.fail });
    if (p === "/browser/sessions") return Response.json({ sessions: con.sessions });
    if (/^\/browser\/[\w-]+\/actions$/.test(p)) { const s = Number(u.searchParams.get("since")); return Response.json({ actions: con.actions.slice(s), pending: con.pending, next: con.actions.length }); }
    if (/^\/browser\/[\w-]+\/frame\.jpg$/.test(p)) return con.frame ? new Response(con.frame) : new Response(null, { status: 204 });
    if (init.method === "POST" && /^\/browser\/[\w-]+\/(pause|close|confirm)$/.test(p)) return Response.json({ ok: true });
    return Response.json({ detail: "Not Found" }, { status: 404 });
  } });
  client.cookie = "c"; client.csrf = "tok";
  let clock = 1_000_000;
  const bv = new mod.BrowserView({ client: () => client, now: () => clock });
  bv.poll = () => { bv.timer ??= setInterval(() => {}, 1e6); bv.timer.unref(); };       // the test ticks by hand
  t.after(() => bv.stop());
  return { bv, posted, panels, calls, con, mod, later: (ms) => { clock += ms; } };
}
const live = (session, pending_confirms = 0) => ({ session, pending_confirms });

test("opening shows one tab with a strict CSP and no network; a second open reuses it; dispose stops everything", async (t) => {
  const { bv, panels } = setup(t);
  assert.equal((await bv.open()).already, false);
  assert.equal((await bv.open()).already, true);
  assert.equal(panels.length, 1);
  assert.match(panels[0].webview.html, /default-src 'none'; img-src data:/);
  assert.doesNotMatch(panels[0].webview.html, /connect-src|https?:\/\/[a-z]/i);
  bv.dispose();
  assert.deepEqual([bv.timer, bv.panel], [null, null]);
});

test("a tick shows the newest session, what was done there - and what was not - and the picture, only once while it stays the same", async (t) => {
  const { bv, posted, calls, con } = setup(t);
  con.sessions = [live("s1"), live("s2")];
  con.actions = [{ action: "navigate", host: "example.org", ok: true }, { action: "click", role: "button", name: "Buy", ok: false, reason: "declined" }];
  await bv.open(); await bv.tick();
  assert.deepEqual(posted.map((m) => m.type), ["sessions", "actions", "frame"]);
  assert.equal(posted[0].current, "s2");
  assert.deepEqual(posted[1].items, ["navigate on example.org", 'click button "Buy" - not done: declined']);
  assert.equal(Buffer.from(posted[2].data, "base64").toString(), "JPEG");
  assert.ok(calls.every((c) => c.h.cookie.endsWith("=c")));
  posted.length = 0;
  await bv.tick();
  assert.deepEqual(posted.map((m) => m.type), ["sessions"], "nothing new, nothing sent twice");
  assert.ok(calls.some((c) => c.p.endsWith("since=2")));
  posted.length = 0;
  await bv.onMessage({ type: "pick", sid: "s1" });
  assert.deepEqual(posted.map((m) => [m.type, m.current ?? m.sid]), [["sessions", "s1"], ["actions", "s1"], ["frame", "s1"]]);
});

test("pause, close and the answer to a question reach the console's routes with the CSRF token; a forged id does not", async (t) => {
  const { bv, posted, calls, con } = setup(t);
  con.sessions = [live("s1", 1)]; con.pending = [{ id: "c1", action: "click", host: "shop.example", role: "button", name: "Pay" }];
  await bv.open(); await bv.tick();
  assert.deepEqual(posted[0].pending, [{ id: "c1", text: 'click button "Pay" on shop.example' }]);
  await bv.onMessage({ type: "confirm", sid: "s1", id: "c1", approved: true });
  await bv.onMessage({ type: "confirm", sid: "s1", id: "c1", approved: "yes" });
  await bv.onMessage({ type: "pause", sid: "s1", paused: true });
  await bv.onMessage({ type: "close", sid: "s1" });
  await bv.onMessage({ type: "close", sid: "../../etc" });
  const posts = calls.filter((c) => c.m === "POST");
  assert.deepEqual(posts.map((c) => [c.p, c.body]), [["/browser/s1/confirm", { id: "c1", approved: true }], ["/browser/s1/confirm", { id: "c1", approved: false }],
    ["/browser/s1/pause", { paused: true }], ["/browser/s1/close", {}]]);
  assert.ok(posts.every((c) => c.h["x-csrf-token"] === "tok"));
  posted.length = 0; await bv.tick();
  assert.equal(posted[0].paused, true);
});

test("a pause the console refused is not shown as paused, and the failure is said", async (t) => {
  const { bv, panels, posted, con } = setup(t);
  con.sessions = [live("s1")];
  await bv.open(); await bv.tick();
  con.fail = 500; posted.length = 0;
  panels[0].onMsg({ type: "pause", sid: "s1", paused: true });
  while (!posted.length) await new Promise((r) => setTimeout(r, 5));
  assert.equal(posted[0].type, "problem");
  con.fail = 0; posted.length = 0; await bv.tick();
  assert.equal(posted[0].paused, false);
  con.fail = 500; posted.length = 0; await bv.tick();
  assert.deepEqual(posted.map((m) => m.type), ["problem"], "a console that stopped answering is not shown as Live");
  con.fail = 0; con.sessions = []; await bv.tick();
  assert.deepEqual(posted.at(-1), { type: "none" });
});

test("the tab opens when the assistant surfs; closed by the person it comes back only for a waiting question, and the polling ends by itself", async (t) => {
  const { bv, panels, con, later, calls } = setup(t);
  con.sessions = [live("s1")];
  bv.inUse();
  assert.equal(panels.length, 1);
  panels[0].dispose();
  bv.inUse(); await bv.tick();
  assert.equal(panels.length, 1, "closed means closed");
  con.sessions = [live("s1"), live("s2", 1), live("s3")];
  await bv.tick();
  assert.equal(panels.length, 2);
  assert.equal(bv.current, "s2");
  panels[1].dispose(); con.sessions = [live("s1")];
  later(6 * 60_000); calls.length = 0;
  await bv.tick();
  assert.deepEqual([bv.timer, calls.length], [null, 0]);
});
