// The plugin's VoiceCall against a real CorvinOS console: real socket, real engine, a WAV file as microphone.
// Usage: CORVIN_URL=<sandbox console> node test/voiceCall.live.mjs <speech16k.wav> [expect: delegate|smalltalk]
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import WebSocket from "ws";
import { CorvinClient } from "../lib/corvin-client.mjs";

const require = createRequire(import.meta.url);
const { VoiceCall } = require("../src/voiceCall.js");

const target = require("../../tests/live-console.cjs").liveConsoleTarget();
if (target.refused) { console.error(target.refused); process.exit(2); }
if (target.skip) { console.log(target.skip); process.exit(0); }
const [wav, expected = "smalltalk"] = process.argv.slice(2);
const client = new CorvinClient({ baseUrl: target.base, WebSocketImpl: WebSocket });
await client.login();
const session = await client.createSession("voice call live test");
const sid = session.sid ?? session.session.sid;
const seen = { states: [], delegated: [], played: 0, errors: [] };
const feeder = `const b=require("fs").readFileSync(process.argv[1]).subarray(44);let i=0;setInterval(()=>{
process.stdout.write(i<b.length?b.subarray(i,i+=3200):Buffer.alloc(3200))},100)`;
const call = new VoiceCall({
  client, sid,
  onState: (s) => seen.states.push(s),
  onDelegate: (t) => seen.delegated.push(t),
  onError: (m) => seen.errors.push(m),
  player: { play: async (data) => { seen.played += data.length > 1000 ? 1 : 0; return true; }, stop() {} },
  spec: async () => ({ bin: process.execPath, args: ["-e", feeder, wav] }),
  spawn,
});
readFileSync(wav);
await call.start();
const deadline = Date.now() + 40_000;
while (Date.now() < deadline && !seen.played && !seen.errors.length) await new Promise((r) => setTimeout(r, 200));
call.stop();
await client.deleteSession(sid);
const heard = seen.states.map((s) => s.heard).filter(Boolean).at(-1) ?? "";
console.log(JSON.stringify({ heard, delegated: seen.delegated, played: seen.played, errors: seen.errors }));
const ok = seen.played > 0 && !seen.errors.length && (expected === "delegate" ? seen.delegated.length === 1 : seen.delegated.length === 0);
process.exit(ok ? 0 : 1);
