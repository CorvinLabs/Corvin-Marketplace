// What must not be lost to a hiccup: a read whose connection broke, a spoken summary, a dictation; and what must never be done twice: a
// write. Plus the material of a CorvinTV brief (files and folders as text). Pure Node: a stubbed fetch, real files in a temp folder.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CorvinClient, isAllowedApi } from "../shared/client/corvin-client.mjs";

const require = createRequire(import.meta.url);
const { sourcesFromPaths, sourcesFromData, bundle, textOf, SOURCE_CHARS } = require("../vscode/src/videosources.js");
const { windowsAudioDevice, forgetDevice } = require("../vscode/src/recorder.js");

const dropped = (code = "ECONNRESET") => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const audio = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/ogg" } });
/** A client whose fetch plays the given answers in turn (an Error is thrown) and records what was asked. */
function client(answers) {
  const seen = [];
  const c = new CorvinClient({ fetchImpl: async (url, init) => {
    seen.push({ url, method: init.method, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body, signal: init.signal });
    const a = answers[Math.min(seen.length - 1, answers.length - 1)];
    if (a instanceof Error) throw a;
    return a();
  } });
  c.cookie = "x";
  c.csrf = "y";
  return { c, seen };
}

test("a read whose connection broke is asked again; a refused connection is reported at once", async () => {
  const a = client([dropped(), dropped("UND_ERR_SOCKET"), () => json({ ok: 1 })]);
  assert.deepEqual(await a.c.api("GET", "/v1/console/projects"), { ok: 1 });
  assert.equal(a.seen.length, 3);
  const b = client([dropped("ECONNREFUSED")]);
  await assert.rejects(b.c.api("GET", "/v1/console/projects"), (e) => e.code === "unreachable");
  assert.equal(b.seen.length, 1, "nothing listens: the setup hears it without a delay");
});

test("a write is never repeated by the client: the console may have done it", async () => {
  const { c, seen } = client([dropped(), () => json({ job_id: "job_00000001" })]);
  await assert.rejects(c.api("POST", "/v1/console/video/jobs", { task: "x" }));
  assert.equal(seen.length, 1);
});

test("every request carries a time limit", async () => {
  const { c, seen } = client([() => json({})]);
  await c.api("GET", "/v1/console/projects");
  await c.api("POST", "/v1/console/video/jobs", { task: "x" });
  await c.transcribe(new Uint8Array(3000)).catch(() => {});
  assert.equal(seen.length, 3);
  for (const s of seen) assert.ok(s.signal instanceof AbortSignal, `${s.method} ${s.url}`);
});

test("a spoken summary that failed on the way is asked for once more, without the claim the first request took", async () => {
  const claim = { turnId: "t-1", origin: true };
  for (const bad of [dropped(), () => json({ detail: "boom" }, 502), () => new Response(null, { status: 204, headers: { "x-corvin-voice-reason": "say.py: edge-tts failed" } })]) {
    const { c, seen } = client([bad, audio]);
    const r = await c.tts("hello", "en", "abc", claim);
    assert.equal(r.data.length, 3);
    assert.deepEqual(seen.map((s) => "turn_id" in s.body), [true, false], "a second claim for the same turn would be refused: silence");
  }
  const never = client([() => new Response(null, { status: 204, headers: { "x-corvin-voice-reason": "say.py: edge-tts failed" } })]);
  await assert.rejects(never.c.tts("hello", "en"), /no audio \(edge-tts failed\)/);
  assert.equal(never.seen.length, 2, "two attempts, then the reason is said");
  const other = client([() => new Response(null, { status: 204, headers: { "x-corvin-voice-owner": "other" } })]);
  assert.equal(await other.c.tts("hello", "en", "abc", claim), null);
  assert.equal(other.seen.length, 1, "another client speaks: no second request");
});

test("a dictation survives a dropped connection and a failing engine; a timeout is not repeated", async () => {
  const wav = new Uint8Array(3000);
  for (const bad of [dropped(), () => json({ detail: "engine" }, 502)]) {
    const { c, seen } = client([bad, () => json({ text: "hallo" })]);
    assert.equal((await c.transcribe(wav)).text, "hallo");
    assert.equal(seen.length, 2);
    assert.notEqual(seen[0].body, seen[1].body, "a fresh form: a sent one cannot be sent again");
  }
  const slow = client([new DOMException("timed out", "TimeoutError")]);
  await assert.rejects(slow.c.transcribe(wav), (e) => e.code === "timeout");
  assert.equal(slow.seen.length, 1);
});

test("the microphone lookup is kept, refreshed behind the recording, and asked again when the remembered one is forgotten", async () => {
  forgetDevice();
  let asked = 0;
  const ask = async () => { asked++; return "Mic (Intel\u00ae)"; };
  assert.deepEqual(await Promise.all([windowsAudioDevice("ff", ask), windowsAudioDevice("ff", ask)]), ["Mic (Intel\u00ae)", "Mic (Intel\u00ae)"]);
  await windowsAudioDevice("ff", ask);
  assert.equal(asked, 1);
  forgetDevice();
  await windowsAudioDevice("ff", ask);
  assert.equal(asked, 2);
  forgetDevice();
  assert.equal(await windowsAudioDevice("ff", async () => null), null);
  assert.equal(await windowsAudioDevice("ff", ask), "Mic (Intel\u00ae)", "no microphone is not remembered: one that is plugged in is found");
  forgetDevice();
});

test("the relay takes the new CorvinTV reads and the stop; deleting a video and everything else stays outside", () => {
  const V = "/v1/console/video";
  for (const [m, p] of [["POST", "/jobs/job_0a1b2c3d/cancel"], ["GET", "/jobs/job_0a1b2c3d/quality-metrics"], ["GET", "/styles"], ["GET", "/overview"]]) assert.ok(isAllowedApi(m, V + p), `${m} ${p}`);
  for (const [m, p] of [["DELETE", "/jobs/job_0a1b2c3d"], ["POST", "/jobs/x/cancel"], ["POST", "/styles"], ["PUT", "/settings"], ["GET", "/jobs/job_0a1b2c3d/cancel"], ["GET", "/overview?x=1"]]) assert.ok(!isAllowedApi(m, V + p), `${m} ${p}`);
});

const pdf = async (name) => `text of ${name}`;
function temp(t) { const d = mkdtempSync(join(tmpdir(), "tv-src-")); t.after(() => rmSync(d, { recursive: true, force: true })); return d; }

test("a folder is one source: README first, every file named, secrets and binaries left out, within the limit", async (t) => {
  const d = join(temp(t), "app");
  mkdirSync(join(d, "src"), { recursive: true });
  writeFileSync(join(d, "README.md"), "What it does");
  writeFileSync(join(d, "src", "big.js"), "x".repeat(60_000));
  writeFileSync(join(d, "src", "small.js"), "const small = 1;");
  writeFileSync(join(d, ".env"), "TOKEN=abc");
  writeFileSync(join(d, "logo.bin"), Buffer.from([0, 1, 2, 3]));
  const { sources, failed } = await sourcesFromPaths([d], pdf);
  assert.equal(sources.length, 1);
  const [s] = sources;
  assert.equal(s.name, "app/");
  assert.equal(s.files, 3);
  assert.equal(s.truncated, true);
  assert.ok(s.text.length <= SOURCE_CHARS, String(s.text.length));
  assert.ok(s.text.length > SOURCE_CHARS * 0.9, "the room is used");
  assert.ok(s.text.indexOf("What it does") < s.text.indexOf("const small = 1;"), "README first");
  assert.ok(s.text.includes("app/src/big.js"));
  assert.ok(!s.text.includes("TOKEN"), "a secret never goes into a brief");
  assert.ok(failed.some((f) => /secret/.test(f.error)));
});

test("single files are a source each, more than there is room for become one; a PDF is read by the console; other files are refused by name", async (t) => {
  const d = temp(t);
  const f = (n, c) => { writeFileSync(join(d, n), c); return join(d, n); };
  const a = await sourcesFromPaths([f("\u00dcbersicht.md", "eins"), f("b.pdf", "%PDF"), f("c.png", Buffer.from([0, 1])), f("empty.txt", "")], pdf);
  assert.deepEqual(a.sources.map((s) => [s.name, s.text]), [["\u00dcbersicht.md", "eins"], ["b.pdf", "text of b.pdf"]]);
  assert.deepEqual(a.failed.map((x) => x.name), ["c.png", "empty.txt"]);
  const many = await sourcesFromPaths(["1", "2", "3", "4", "5"].map((n) => f(`${n}.txt`, `file ${n}`)), pdf);
  assert.equal(many.sources.length, 1);
  assert.equal(many.sources[0].files, 5);
  const tight = await sourcesFromPaths([f("x.txt", "x"), f("y.txt", "y")], pdf, 1);
  assert.equal(tight.sources.length, 1, "one place left: both go into it");
});

test("a dropped folder (names with their path) is one source, a dropped file one of its own", async () => {
  const enc = (s) => new TextEncoder().encode(s);
  const { sources } = await sourcesFromData([{ name: "src__a.js", folder: true, data: enc("a") }, { name: "src__lib__b.js", folder: true, data: enc("b") },
    { name: "src__logo.png", folder: true, data: new Uint8Array([1, 0, 2]) }, { name: "my__note.md", data: enc("n") }], pdf);
  assert.deepEqual(sources.map((s) => [s.name, s.files, s.leftOut]), [["src/", 2, 1], ["my__note.md", 1, undefined]], "a file whose own name holds __ is no folder");
});

test("texts as Windows writes them are read: UTF-16 from PowerShell, the old encoding; a binary file is none", () => {
  assert.equal(textOf(Buffer.from("\ufeffGr\u00fc\u00dfe\r\nzwei", "utf16le")), "Gr\u00fc\u00dfe\nzwei");
  assert.equal(textOf(Buffer.from("Gr\u00fc\u00dfe", "latin1")), "Gr\u00fc\u00dfe");
  assert.equal(textOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x1a, 0xff])), null);
});

test("a bundle of very many files stays within the limit and still lists them", () => {
  const files = Array.from({ length: 200 }, (_, i) => ({ name: `lib__file_${i}.js`, text: "y".repeat(3000) }));
  const out = bundle(files);
  assert.ok(out.length <= SOURCE_CHARS, String(out.length));
  assert.match(out, /^Files \(200\):/);
});

test("only a job id reaches the console when a video is read, saved or deleted", async () => {
  const { c, seen } = client([() => json({})]);
  for (const bad of ["../../chat/sessions/1", "job_1", "", "job_0a1b2c3d/x"]) {
    await assert.rejects(c.deleteVideo(bad), /Invalid job id/);
    await assert.rejects(c.videoFile(bad), /Invalid job id/);
  }
  assert.equal(seen.length, 0);
});
