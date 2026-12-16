// E2E against a RUNNING CorvinOS console (CORVIN_URL): attachments (files, a folder flattened like the console does), fetching a file
// back from the chat's working folder (what the chat shows as media), and the per-chat task list. Real login, real multipart upload,
// real HTTP. Skipped without a console, and while the chat limit would make a test chat evict a real one.
import test from "node:test";
import assert from "node:assert/strict";
import { CorvinClient, LIMITS, flattenAttachmentName, withAttachments, ATTACH_HEADER } from "../shared/client/corvin-client.mjs";

import liveConsole from "./live-console.cjs";

// only a console CORVIN_URL names, never 8765 without CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 (tests/live-console.cjs)
const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const base = target.base;
const up = !!base && (await fetch(`${base}/console/`).then((r) => r.ok, () => false));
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
  const s = await c.createSession("ide-chat attachments e2e");
  try { await fn(c, s.sid); } finally { await c.deleteSession(s.sid).catch(() => {}); }
}

const enc = (t) => new TextEncoder().encode(t);
// a 1x1 transparent PNG
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));

test("upload a file and a folder, fetch them back, the header matches the console's", { skip }, async () => {
  await withChat(async (c, sid) => {
    const folder = [
      { name: flattenAttachmentName("src/app/main.ts"), data: enc("export const x = 1;\n"), mime: "text/plain" },
      { name: flattenAttachmentName("src\\readme.md"), data: enc("# hi\n"), mime: "text/markdown" },
    ];
    assert.equal(folder[0].name, "src__app__main.ts");
    const stored = await c.uploadAttachments(sid, [{ name: "report.csv", data: enc("a,b\n1,2\n"), mime: "text/csv" }, { name: "pixel.png", data: PNG, mime: "image/png" }, ...folder]);
    assert.equal(stored.length, 4, JSON.stringify(stored));
    for (const a of stored) assert.match(a.path, /^attachments\/[\w. -]+$/);
    const csv = stored.find((a) => a.name === "report.csv");
    assert.equal(csv.size, 8);
    // the same name twice: the console keeps both (name_1.ext) and answers the real paths
    const again = await c.uploadAttachments(sid, [{ name: "report.csv", data: enc("x\n"), mime: "text/csv" }]);
    assert.notEqual(again[0].path, csv.path);
    // a file comes back byte for byte, with the type the console serves it under
    const back = await c.workdirFile(sid, stored.find((a) => a.name === "pixel.png").path);
    assert.equal(back.mime, "image/png");
    assert.deepEqual([...back.data], [...PNG]);
    // the header is what chat.tsx builds
    const text = withAttachments("what is in these?", stored.slice(0, 1));
    assert.ok(text.startsWith(`${ATTACH_HEADER}\n- attachments/report.csv (0.0 KB, text/csv)\n\nwhat is in these?`), text);
    assert.equal(withAttachments("hello", []), "hello");
  });
});

test("an oversize file and a bad path are refused before or by the console", { skip }, async () => {
  await withChat(async (c, sid) => {
    await assert.rejects(c.uploadAttachments(sid, [{ name: "big.bin", data: { length: LIMITS.attachBytes + 1 }, mime: "x/y" }]), /larger than 50 MB/);
    await assert.rejects(c.uploadAttachments(sid, [{ name: "empty.txt", data: new Uint8Array(0) }]), /is empty/);
    await assert.rejects(c.workdirFile(sid, "../../etc/passwd"), /cannot be shown/);
    await assert.rejects(c.workdirFile(sid, "attachments/does-not-exist.png"), (e) => e.status === 404);
  });
});

test("the chat's task list answers, an unknown task cannot be cancelled", { skip }, async () => {
  await withChat(async (c, sid) => {
    const t = await c.tasks(sid);
    assert.ok(Array.isArray(t.tasks));
    assert.equal(t.tasks.length, 0);
    await assert.rejects(c.cancelTask(sid, "no-such-task"), (e) => [404, 409].includes(e.status));
    await assert.rejects(async () => c.cancelTask(sid, "../x"), /Invalid task id/);
  });
});
