// Runs INSIDE a real VS Code (started by test/run.js with CORVIN_E2E_SUITE=sketch) against a sandbox console (CORVIN_URL): a sketch
// the chat view hands over (`attachData`: a PNG and a corvin.drawing file - the exact message tests/webview-sketch.test.mjs proves the
// view sends) is uploaded by the extension host into the chat's attachments, goes with the next message, and both files come back
// byte for byte from the console. T-0651, Corvin-Knowledge CONCEPT-0150.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const assert = require("assert");

function waitFor(pred, ms, what) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      let v;
      try { v = pred(); } catch { v = false; }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting for ${what}`));
      setTimeout(tick, 100);
    };
    tick();
  });
}

/** A small real PNG (RGBA, one red diagonal on white), built without a canvas: the host only relays bytes. */
function png(w, h) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const raw = Buffer.alloc((w * 4 + 1) * h, 255);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; const x = Math.min(w - 1, y); const o = y * (w * 4 + 1) + 1 + x * 4; raw[o + 1] = 0; raw[o + 2] = 0; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

async function run() {
  const { CorvinClient } = await import("../lib/corvin-client.mjs");
  const base = process.env.CORVIN_URL;
  assert.ok(base, "CORVIN_URL names the console (never the default)");
  const probe = new CorvinClient({ baseUrl: base });
  await probe.login();
  const before = new Set((await probe.listSessions()).map((s) => s.sid));
  assert.ok(before.size <= 48, "console is at its chat limit; refusing to run");
  const F = (() => {
    const box = {};
    new Function("window", fs.readFileSync(path.join(__dirname, "..", "..", "shared", "webview", "drawing-format.js"), "utf8"))(box);
    return box.CorvinDrawing;
  })();

  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  assert.ok(ext, "extension is installed");
  const ctl = (await ext.activate()).controller;
  const posts = [];
  const orig = ctl.post.bind(ctl);
  ctl.post = (m) => { posts.push(m); orig(m); };
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.view, 20000, "the chat view to resolve");
  await waitFor(() => ctl.connState === "connected" && ctl.sid, 30000, "a connected chat");
  if (before.has(ctl.sid)) {
    await ctl.onMessage({ type: "newChat" });
    await waitFor(() => ctl.connState === "connected" && ctl.sid && !before.has(ctl.sid), 30000, "the test's own chat");
  }
  const sid = ctl.sid;
  assert.ok(!before.has(sid), "the test runs in a chat it created");
  console.log(`[sketch-e2e] connected to chat ${sid}`);

  const doc = { format: "corvin.drawing", version: 1, width: 64, height: 64, background: "#ffffff",
    strokes: [{ id: "s1", tool: "arrow", color: "#d1242f", width: 3, points: [[4, 4], [60, 60]] }, { id: "s2", tool: "text", color: "#24292f", width: 8, points: [[4, 40]], text: "cache?" }] };
  const json = F.toJSON(doc);
  const pngBytes = png(64, 64);
  const files = [
    { name: "sketch-e2e.png", mime: "image/png", b64: pngBytes.toString("base64") },
    { name: "sketch-e2e.drawing.json", mime: "application/json", b64: Buffer.from(json).toString("base64") },
  ];
  const n0 = posts.length;
  await ctl.onMessage({ type: "attachData", files });
  const attached = await waitFor(() => posts.slice(n0).find((m) => m.type === "attached"), 30000, "the upload answer");
  assert.deepStrictEqual(attached.failed, [], JSON.stringify(attached.failed));
  assert.strictEqual(attached.files.length, 2, JSON.stringify(attached.files));
  const byName = Object.fromEntries(attached.files.map((f) => [f.name, f]));
  for (const f of files) assert.ok(byName[f.name] && /^attachments\//.test(byName[f.name].path), `${f.name} stored: ${JSON.stringify(attached.files)}`);
  console.log(`[sketch-e2e] stored: ${attached.files.map((f) => `${f.path} (${f.size} B)`).join(", ")}`);

  // both files come back from the chat's folder byte for byte (the same route the chat uses to show media)
  for (const f of files) {
    const back = await ctl.client.workdirFile(sid, byName[f.name].path);
    const bytes = Buffer.from(back.data ?? back);
    assert.ok(bytes.equals(Buffer.from(f.b64, "base64")), `${f.name} came back unchanged`);
  }
  const r = F.validate(Buffer.from(files[1].b64, "base64").toString("utf8"));
  assert.ok(r.ok && r.doc.strokes.length === 2, "the stored drawing is a valid corvin.drawing v1 file");

  await ctl.client.deleteSession(sid);
  console.log("[sketch-e2e] the sketch's PNG and corvin.drawing file reached the console and came back unchanged; chat deleted, done");
}

module.exports = { run };
