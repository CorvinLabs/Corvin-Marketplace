// CONCEPT-0171: SideChatController's canvas wiring (vscode/src/sideChat.js) - the host-side half the webview test
// (tests/webview-side-chat-canvas.test.mjs) cannot reach: what actually gets posted to the real CorvinClient, and that a
// note sent to the running agent while a canvas is open carries its identity (inbox_path, base_version) so
// assistant.canvas_draw targets the right canvas instead of guessing. Runs the real SideChatController class against a
// hand-built fake client - no Playwright needed (mirrors tests/video-null-client-guard.test.mjs's direct-class pattern).
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadController() {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? { window: {}, Uri: {} } : realLoad.call(this, request, ...rest); };
  let mod;
  try {
    delete require.cache[require.resolve(join(root, "vscode/src/sideChat.js"))];
    mod = require(join(root, "vscode/src/sideChat.js"));
  } finally { Module._load = realLoad; }
  return mod;
}

const CANVAS = {
  canvas_id: "cv1", owner_scope: "chat", owner_ref: "s1", title: "T", version: 2, layers: [],
  agent_inbox_path: "/home/x/.corvin/tenants/_default/canvases/chat/s1/cv1/agent_ops_inbox.jsonl",
};

function makeFakeClient(overrides = {}) {
  return {
    listSessions: async () => [],
    sideSession: async (parentSid) => ({ sid: "s1" }),
    getBoard: async () => ({ version: 1, cards: [] }),
    btw: async (sid, text, kind, clientId) => ({ status: "injected" }),
    listCanvases: async () => [],
    createCanvas: async () => CANVAS,
    getCanvas: async () => CANVAS,
    appendCanvasOp: async () => ({ ...CANVAS, version: CANVAS.version + 1 }),
    uploadCanvasAsset: async () => ({ asset_id: "asset1" }),
    canvasAsset: async () => ({ mime: "image/png", data: new Uint8Array([1, 2, 3]) }),
    openCanvasSocket: () => ({ close() {} }),
    ...overrides,
  };
}

function makeController(client) {
  const { SideChatController } = loadController();
  const posts = [];
  const ctl = new SideChatController({ context: { extensionPath: root }, getClient: () => client, loadClient: async () => ({}), log: () => {} });
  ctl.post = (m) => posts.push(m);
  ctl.main = { sid: "m1", title: "Main", running: true };
  ctl.sideSid = "s1";
  return { ctl, posts };
}

test("openCanvas posts canvasState with the canvas the client returned, including agent_inbox_path", async () => {
  const { ctl, posts } = makeController(makeFakeClient());
  await ctl.openCanvas({});
  const state = posts.find((p) => p.type === "canvasState");
  assert.ok(state, "a canvasState message was posted");
  assert.equal(state.canvas.agent_inbox_path, CANVAS.agent_inbox_path);
  assert.equal(ctl.canvas.canvas_id, "cv1");
});

test("canvasOp calls appendCanvasOp with the controller's current canvas identity and posts the updated state", async () => {
  let called = null;
  const client = makeFakeClient({ appendCanvasOp: async (ownerRef, canvasId, op, layer, baseVersion) => { called = { ownerRef, canvasId, op, layer, baseVersion }; return { ...CANVAS, version: 3 }; } });
  const { ctl, posts } = makeController(client);
  await ctl.openCanvas({});
  await ctl.canvasOp({ op: "add_text_layer", layer: { layer_id: "l1", type: "text" }, baseVersion: 2 });
  assert.deepEqual(called, { ownerRef: "s1", canvasId: "cv1", op: "add_text_layer", layer: { layer_id: "l1", type: "text" }, baseVersion: 2 });
  const state = posts.filter((p) => p.type === "canvasState").at(-1);
  assert.equal(state.canvas.version, 3);
});

test("a stale-version (409) op re-fetches the canvas instead of leaving the view on the old version", async () => {
  const err = Object.assign(new Error("conflict"), { status: 409 });
  const client = makeFakeClient({
    appendCanvasOp: async () => { throw err; },
    getCanvas: async () => ({ ...CANVAS, version: 5 }),
  });
  const { ctl, posts } = makeController(client);
  await ctl.openCanvas({});
  await ctl.canvasOp({ op: "add_text_layer", layer: { layer_id: "l1", type: "text" }, baseVersion: 2 });
  const state = posts.filter((p) => p.type === "canvasState").at(-1);
  assert.equal(state.canvas.version, 5);
  assert.equal(state.staleOp, true);
});

test("a /btw note sent while a canvas is open hands the agent the canvas's inbox_path and current version", async () => {
  let sentText = null;
  const client = makeFakeClient({ btw: async (sid, text) => { sentText = text; return { status: "injected" }; } });
  const { ctl } = makeController(client);
  await ctl.openCanvas({});
  const r = await ctl.btw("look at my drawing");
  assert.equal(r.status, "injected");
  assert.match(sentText, /^look at my drawing\n\n\[Canvas open: /);
  assert.ok(sentText.includes(CANVAS.agent_inbox_path));
  assert.ok(sentText.includes(`base_version=${CANVAS.version}`));
  assert.ok(sentText.includes("owner_scope=chat"));
  assert.ok(sentText.includes("owner_ref=s1"));
  assert.ok(sentText.includes("canvas_id=cv1"));
  assert.ok(sentText.includes("assistant.canvas_draw"));
});

test("a /btw note with no canvas open carries no canvas context at all", async () => {
  let sentText = null;
  const client = makeFakeClient({ btw: async (sid, text) => { sentText = text; return { status: "injected" }; } });
  const { ctl } = makeController(client);
  await ctl.btw("plain question");
  assert.equal(sentText, "plain question");
});

test("CONCEPT-0155: send() to the side session's OWN conversation also carries the canvas's identity when one is open", async () => {
  let sentText = null;
  const { ctl } = makeController(makeFakeClient());
  await ctl.openCanvas({});
  ctl._ready = Promise.resolve(true);
  ctl.conn = { send: (text) => { sentText = text; return true; } };
  await ctl.send("zeichne einen hund");
  assert.match(sentText, /^zeichne einen hund\n\n\[Canvas open: /);
  assert.ok(sentText.includes(CANVAS.agent_inbox_path));
  assert.ok(sentText.includes(`base_version=${CANVAS.version}`));
  assert.ok(sentText.includes("canvas_id=cv1"));
  assert.ok(sentText.includes("assistant.canvas_draw"));
  // the "watch it draw" guidance (operator 2026-12-24) - several small calls, not one big one
  assert.ok(sentText.includes("several separate calls"));
});

test("send() with no canvas open carries no canvas context at all", async () => {
  let sentText = null;
  const { ctl } = makeController(makeFakeClient());
  ctl._ready = Promise.resolve(true);
  ctl.conn = { send: (text) => { sentText = text; return true; } };
  await ctl.send("plain question");
  assert.equal(sentText, "plain question");
});

test("an unexpected socket close reconnects instead of leaving the page silently stale (operator 2026-12-24)", async () => {
  const opens = [];
  const client = makeFakeClient({
    openCanvasSocket: (ownerRef, canvasId, handlers) => {
      const sock = { handlers, closed: false, close() { this.closed = true; } };
      opens.push(sock);
      return sock;
    },
  });
  const { ctl } = makeController(client);
  await ctl.openCanvas({});
  assert.equal(opens.length, 1, "the first socket was opened");

  opens[0].handlers.onClose(); // the drop this fix is for - no deliberate close() call in between
  await new Promise((resolve) => setTimeout(resolve, 1100)); // first backoff step is 1000ms
  assert.equal(opens.length, 2, "a second socket was opened without anyone touching the panel");

  opens[1].handlers.onOpen();
  assert.equal(ctl._canvasReconnectAttempt, 0, "a successful reconnect resets the backoff");
});

test("closing the canvas on purpose never reconnects", async () => {
  const opens = [];
  const client = makeFakeClient({
    openCanvasSocket: (ownerRef, canvasId, handlers) => {
      const sock = { handlers, close() {} };
      opens.push(sock);
      return sock;
    },
  });
  const { ctl } = makeController(client);
  await ctl.openCanvas({});
  assert.equal(opens.length, 1);

  ctl.closeCanvas(); // bumps nothing by itself, but dropConnection()/a fresh openCanvas() bumps _gen - exercise the real close path
  opens[0].handlers.onClose();
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(opens.length, 1, "no reconnect after a deliberate close");
});
