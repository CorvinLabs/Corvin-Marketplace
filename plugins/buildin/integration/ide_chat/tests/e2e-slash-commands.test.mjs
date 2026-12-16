// Every console slash command the IDE chat offers, through the real WebSocket of a RUNNING console.
// The commands the console answers itself must come back as text and must never reach the model:
// no tool use, no model turn. Creates one chat (only below 48 chats, see e2e-live-console) and deletes it.
import test from "node:test";
import assert from "node:assert/strict";
import { CorvinClient, ChatConnection } from "../shared/client/corvin-client.mjs";

import liveConsole from "./live-console.cjs";

// only a console CORVIN_URL names, never 8765 without CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 (tests/live-console.cjs)
const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const base = target.base;
const up = !!base && (await fetch(`${base}/console/`).then((r) => r.ok, () => false));
let roomy = false;
if (up) {
  const probe = new CorvinClient({ baseUrl: base });
  await probe.login();
  roomy = (await probe.listSessions()).length <= 48;
}
const skip = !base ? target.skip || target.refused : !up ? "no console running" : !roomy && "console is at its chat limit";

// Commands answered by the console's dispatcher (slash_commands.py), with what the answer must contain.
const ANSWERED = [
  ["/help", /Console commands/],
  ["/whoami", /./],
  ["/role", /./],
  ["/quota", /./],
  ["/engine", /engine/i],
  ["/audit last 3", /audit events|No audit records/i],
  ["/federation", /agents/i],
  ["/plugin-builder status", /./],
  // A bare /btw gets an error and no done from the console; the view never sends it (it needs text).
];

test("console slash commands are answered by the console, not by the model", { skip, timeout: 120000 }, async () => {
  const c = new CorvinClient({ baseUrl: base });
  await c.login();
  const s = await c.createSession("ide-chat slash e2e");
  const events = [];
  const states = [];
  const conn = new ChatConnection(c, s.sid, { onEvent: (e) => events.push(e), onState: (st) => states.push(st) });
  try {
    await conn.start();
    await new Promise((res) => { const t = setInterval(() => states.includes("connected") && (clearInterval(t), res()), 50); });
    for (const [cmd, expect] of ANSWERED) {
      const from = events.length;
      assert.ok(conn.send(cmd), `${cmd} sent`);
      await new Promise((res, rej) => {
        const t0 = Date.now();
        const t = setInterval(() => {
          if (events.slice(from).some((e) => e.type === "done")) { clearInterval(t); res(); }
          else if (Date.now() - t0 > 30000) { clearInterval(t); rej(new Error(`${cmd}: no done`)); }
        }, 50);
      });
      const got = events.slice(from);
      const text = got.filter((e) => e.type === "delta").map((e) => e.text).join("") || (got.find((e) => e.type === "result")?.text ?? "");
      assert.match(text, expect, `${cmd} -> ${JSON.stringify(got.map((e) => e.type))} ${text.slice(0, 120)}`);
      assert.ok(!got.some((e) => e.type === "tool_use"), `${cmd} must not use tools`);
      assert.ok(!got.some((e) => e.type === "error"), `${cmd} errored: ${JSON.stringify(got.find((e) => e.type === "error"))}`);
    }
  } finally {
    conn.close();
    await c.deleteSession(s.sid).catch(() => {});
  }
});
