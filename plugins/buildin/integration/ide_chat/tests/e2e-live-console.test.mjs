// E2E against a RUNNING CorvinOS console named by CORVIN_URL (skipped without it; port 8765 refused, tests/live-console.cjs):
// real local login, real chat, real WebSocket turn, real speech synthesis and
// transcription. Every chat it creates is deleted again. Skipped without a console;
// CORVIN_E2E_TURN=0 skips the model turn (it costs one short model call).
import test from "node:test";
import assert from "node:assert/strict";
import { CorvinClient, ChatConnection } from "../shared/client/corvin-client.mjs";

import liveConsole from "./live-console.cjs";

// only a console CORVIN_URL names, never 8765 without CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 (tests/live-console.cjs)
const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const base = target.base;
const up = !!base && (await fetch(`${base}/console/`).then((r) => r.ok, () => false));
// The console keeps at most 50 chats and deletes the oldest when a new one is created at the limit.
// These tests create one chat at a time, so they only run while that can never evict a real chat.
const CHAT_CAP = 50;
let roomy = false;
if (up) {
  const probe = new CorvinClient({ baseUrl: base });
  await probe.login();
  roomy = (await probe.listSessions()).length <= CHAT_CAP - 2;
}
const skip = !base ? target.skip || target.refused : !up ? "no console running" : !roomy && "console is at its chat limit; a test chat would delete a real one";

async function withChat(fn) {
  const c = new CorvinClient({ baseUrl: base });
  await c.login();
  const s = await c.createSession("ide-chat e2e");
  try { await fn(c, s.sid); } finally { await c.deleteSession(s.sid).catch(() => {}); }
}

function collect(c, sid) {
  const events = [];
  const states = [];
  const conn = new ChatConnection(c, sid, { onEvent: (e) => events.push(e), onState: (s) => states.push(s) });
  const until = (pred, ms = 15000) => new Promise((res, rej) => {
    const t0 = Date.now();
    const tick = () => (pred() ? res() : Date.now() - t0 > ms ? rej(new Error(`timeout; events=${JSON.stringify(events.map((e) => e.type))}`)) : setTimeout(tick, 50));
    tick();
  });
  return { conn, events, states, until };
}

test("login, chat lifecycle, history and handshake", { skip }, async () => {
  await withChat(async (c, sid) => {
    assert.ok(c.csrf && c.tenant);
    assert.ok((await c.listSessions()).some((s) => s.sid === sid));
    await c.renameSession(sid, "ide-chat e2e renamed");
    assert.deepEqual(await c.turns(sid), []);
    const { conn, events, states, until } = collect(c, sid);
    await conn.start();
    await until(() => states.includes("connected"));
    assert.equal(events[0].type, "ready");
    const btw = await c.btw(sid, "only a test note");
    assert.equal(btw.status, "no_active_stream");
    conn.close();
  });
});

test("a session cookie that expired is renewed transparently", { skip }, async () => {
  await withChat(async (c, sid) => {
    c.cookie = "expired-cookie-value";
    const list = await c.listSessions();
    assert.ok(list.some((s) => s.sid === sid));
  });
});

test("a deleted chat is reported as gone, not retried forever", { skip }, async () => {
  const c = new CorvinClient({ baseUrl: base });
  await c.login();
  const s = await c.createSession("ide-chat e2e gone");
  await c.deleteSession(s.sid);
  let gone = false;
  const conn = new ChatConnection(c, s.sid, { onGone: () => { gone = true; } });
  await conn.start();
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(gone);
  conn.close();
});

test("a real turn streams an answer and ends with done", { skip: skip || (process.env.CORVIN_E2E_TURN === "0" && "turn disabled"), timeout: 240000 }, async () => {
  await withChat(async (c, sid) => {
    const { conn, events, states, until } = collect(c, sid);
    await conn.start();
    await until(() => states.includes("connected"));
    assert.ok(conn.send("Reply with exactly the word PONG and nothing else. Do not use any tools."));
    await until(() => events.some((e) => e.type === "done"), 230000);
    const text = events.filter((e) => e.type === "delta").map((e) => e.text).join("")
      || (events.find((e) => e.type === "result")?.text ?? "");
    assert.match(text, /PONG/i, JSON.stringify(events.slice(0, 20)));
    const turns = await c.turns(sid);
    assert.equal(turns[0].role, "user");
    conn.close();
  });
});

test("voice round trip: synthesise speech, then transcribe it", { skip, timeout: 180000 }, async () => {
  const c = new CorvinClient({ baseUrl: base });
  await c.login();
  const { mime, data } = await c.tts("Hello from the IDE.", "en");
  assert.match(mime, /^audio\//);
  assert.ok(data.length > 1000);
  const r = await c.transcribe(Buffer.from(data), mime, "en");
  // The console condenses text before speaking it and may answer in the operator's
  // pinned language, so the transcript is checked for the greeting in either language.
  assert.match(String(r.text), /hello|hallo/i, JSON.stringify(r));
});
