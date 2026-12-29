// The VS Code host's file reading (attachments.js) and task watching (tasks.js), against the real file system and a fake console client.
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const A = require(join(root, "vscode/src/attachments.js"));
const T = require(join(root, "vscode/src/tasks.js"));

function tree() {
  const d = mkdtempSync(join(tmpdir(), "ide-att-"));
  mkdirSync(join(d, "proj", "src", "app"), { recursive: true });
  mkdirSync(join(d, "proj", "node_modules", "x"), { recursive: true });
  mkdirSync(join(d, "proj", ".git"), { recursive: true });
  writeFileSync(join(d, "proj", "README.md"), "# hi\n");
  writeFileSync(join(d, "proj", "src", "main.ts"), "export {};\n");
  writeFileSync(join(d, "proj", "src", "app", "view.ts"), "export {};\n");
  writeFileSync(join(d, "proj", "node_modules", "x", "junk.js"), "x");
  writeFileSync(join(d, "proj", ".git", "HEAD"), "ref");
  writeFileSync(join(d, "empty.txt"), "");
  return d;
}

test("a folder is flattened like the console does and skips build folders and links", () => {
  const d = tree();
  try {
    if (process.platform !== "win32") symlinkSync(join(d, "proj", "README.md"), join(d, "proj", "link.md"));
    const w = A.walkFolder(join(d, "proj"));
    assert.deepEqual(w.files.map((f) => f.name), ["proj__README.md", "proj__src__app__view.ts", "proj__src__main.ts"]);
    assert.equal(w.truncated, false);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("the walk stops at the file limit and says so", () => {
  const d = mkdtempSync(join(tmpdir(), "ide-att-"));
  try {
    mkdirSync(join(d, "many"));
    for (let i = 0; i < 25; i++) writeFileSync(join(d, "many", `f${String(i).padStart(2, "0")}.txt`), "x");
    const w = A.walkFolder(join(d, "many"), { maxFiles: 10 });
    assert.equal(w.files.length, 10);
    assert.equal(w.truncated, true);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("collect: files and folders together, a missing path and a link are reported, not fatal", () => {
  const d = tree();
  try {
    const paths = [join(d, "proj", "README.md"), join(d, "proj", "src"), join(d, "missing.txt")];
    if (process.platform !== "win32") { symlinkSync(join(d, "proj", "README.md"), join(d, "alias.md")); paths.push(join(d, "alias.md")); }
    const c = A.collect(paths);
    assert.deepEqual(c.items.map((i) => i.name), ["README.md", "src__app__view.ts", "src__main.ts"]);
    assert.deepEqual(c.skipped.map((s) => s.name).sort(), process.platform !== "win32" ? ["alias.md", "missing.txt"] : ["missing.txt"]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("uploadPaths sends ten files a time, keeps going after a bad file, and names what failed", async () => {
  const d = mkdtempSync(join(tmpdir(), "ide-att-"));
  try {
    mkdirSync(join(d, "bulk"));
    for (let i = 0; i < 23; i++) writeFileSync(join(d, "bulk", `n${String(i).padStart(2, "0")}.txt`), `file ${i}`);
    writeFileSync(join(d, "bulk", "zero.txt"), "");
    const calls = [];
    const client = { uploadAttachments: async (sid, files) => { calls.push(files.length); return files.map((f) => ({ name: f.name, size: f.data.length, mime: f.mime, path: `attachments/${f.name}` })); } };
    const r = await A.uploadPaths(client, "sid1", [join(d, "bulk")]);
    assert.deepEqual(calls, [10, 10, 3], "ten, ten, three; the empty file never leaves the machine");
    assert.equal(r.files.length, 23);
    assert.deepEqual(r.failed.map((f) => [f.name, f.error]), [["bulk__zero.txt", "is empty"]]);
    // a console that refuses one batch fails only that batch
    let n = 0;
    const flaky = { uploadAttachments: async (sid, files) => { if (++n === 2) throw new Error("HTTP 413"); return files.map((f) => ({ name: f.name, size: 1, mime: "", path: `attachments/${f.name}` })); } };
    const r2 = await A.uploadPaths(flaky, "sid1", [join(d, "bulk")]);
    assert.equal(r2.files.length, 13);
    assert.equal(r2.failed.filter((f) => f.error === "HTTP 413").length, 10);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("readItem refuses empty and oversize files with a sentence a person can read", () => {
  const d = tree();
  try {
    assert.throws(() => A.readItem({ abs: join(d, "empty.txt"), name: "empty.txt" }), /is empty/);
    const r = A.readItem({ abs: join(d, "proj", "README.md"), name: "README.md" });
    assert.equal(r.mime, "text/markdown");
    assert.equal(new TextDecoder().decode(r.data), "# hi\n");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("mimeFor knows the common types and falls back to octet-stream", () => {
  assert.equal(A.mimeFor("a.PNG"), "image/png");
  assert.equal(A.mimeFor("data.json"), "application/json");
  assert.equal(A.mimeFor("noext"), "application/octet-stream");
});

// ---- tasks -----------------------------------------------------------------

function fakeTimers() {
  let now = 0;
  const q = [];
  return {
    now: () => now,
    setTimer: (fn, ms) => { const t = { fn, at: now + ms, dead: false }; q.push(t); return t; },
    clearTimer: (t) => { if (t) t.dead = true; },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = q.filter((t) => !t.dead && t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        next.dead = true;
        now = Math.max(now, next.at);
        next.fn();
        for (let i = 0; i < 20; i++) await Promise.resolve();
      }
      now = end;
    },
  };
}

test("summarise counts running, queued and recently failed tasks", () => {
  const s = T.summarise({ now: 1000, tasks: [{ status: "running" }, { status: "pending" }, { status: "pending" }, { status: "failed", ended_at: 950 }, { status: "failed", ended_at: 10 }, { status: "completed", ended_at: 990 }] });
  assert.deepEqual(s, { running: 1, pending: 2, failed: 1 });
});

test("the open chat is read fast while it has work, the others slowly, one at a time", async () => {
  const tm = fakeTimers();
  const calls = [];
  const client = {
    tasks: async (sid) => {
      calls.push([tm.now(), sid]);
      return { now: 1000, tasks: sid === "s1" ? [{ task_id: "t1", status: "running", instruction_preview: "x" }] : [] };
    },
  };
  const posts = [];
  const w = new T.TaskWatcher({ getClient: () => client, getSid: () => "s1", getSids: () => ["s1", "s2", "s3"], post: (m) => posts.push(m), isActive: () => true, now: tm.now, setTimer: tm.setTimer, clearTimer: tm.clearTimer });
  w.start();
  await tm.advance(100);
  assert.deepEqual(calls.map((c) => c[1]), ["s1", "s2", "s3"], "the open chat first");
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].overview, { s1: { running: 1, pending: 0, failed: 0 } });
  assert.equal(posts[0].tasks.length, 1);
  calls.length = 0;
  await tm.advance(10_000);
  const s1 = calls.filter((c) => c[1] === "s1").length;
  const s2 = calls.filter((c) => c[1] === "s2").length;
  assert.ok(s1 >= 3, `s1 has a running task and is read about every 3 s (${s1})`);
  assert.equal(s2, 0, "the others wait their 20 s");
  await tm.advance(12_000);
  assert.ok(calls.filter((c) => c[1] === "s2").length >= 1);
  w.stop();
});

test("a chat the console no longer knows is dropped; nothing is posted when nothing changed; inactive means no requests", async () => {
  const tm = fakeTimers();
  let active = false;
  const asked = [];
  const client = { tasks: async (sid) => { asked.push(sid); if (sid === "gone") { const e = new Error("nope"); e.status = 404; throw e; } return { now: 1, tasks: [] }; } };
  const posts = [];
  const w = new T.TaskWatcher({ getClient: () => client, getSid: () => "s1", getSids: () => ["s1", "gone"], post: (m) => posts.push(m), isActive: () => active, now: tm.now, setTimer: tm.setTimer, clearTimer: tm.clearTimer });
  w.start();
  await tm.advance(30_000);
  assert.deepEqual(asked, [], "a hidden view makes no request");
  active = true;
  await tm.advance(6000);
  assert.ok(asked.includes("gone"));
  const goneBefore = asked.filter((s) => s === "gone").length;
  await tm.advance(120_000);
  assert.equal(asked.filter((s) => s === "gone").length, goneBefore, "a 404 chat is asked no more");
  assert.ok(posts.length <= 1, `an unchanged state is posted once (${posts.length})`);
  w.stop();
  const n = asked.length;
  await tm.advance(60_000);
  assert.equal(asked.length, n, "stopped means stopped");
});

test("poke reads the open chat at once", async () => {
  const tm = fakeTimers();
  const asked = [];
  const client = { tasks: async (sid) => { asked.push([tm.now(), sid]); return { now: 1, tasks: [] }; } };
  const w = new T.TaskWatcher({ getClient: () => client, getSid: () => "s1", getSids: () => ["s1"], post: () => {}, isActive: () => true, now: tm.now, setTimer: tm.setTimer, clearTimer: tm.clearTimer });
  w.start();
  await tm.advance(100);
  const before = asked.length;
  await tm.advance(2000);
  assert.equal(asked.length, before, "idle: no read within 2 s");
  w.poke();
  await tm.advance(50);
  assert.equal(asked.length, before + 1);
  w.stop();
});

test("poke while a read is running never starts a second one (no doubled requests), and the open chat is read once more after it", async () => {
  const tm = fakeTimers();
  let running = 0;
  let maxRunning = 0;
  const asked = [];
  let release;
  const gate = () => new Promise((r) => { release = r; });
  let pending = gate();
  const client = {
    tasks: async (sid) => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      asked.push(sid);
      await pending;
      running -= 1;
      return { now: 1, tasks: [] };
    },
  };
  const w = new T.TaskWatcher({ getClient: () => client, getSid: () => "s1", getSids: () => ["s1"], post: () => {}, isActive: () => true, now: tm.now, setTimer: tm.setTimer, clearTimer: tm.clearTimer });
  w.start();
  await tm.advance(10);                  // the first read is waiting on the gate
  w.poke();
  w.poke();
  await tm.advance(10);
  assert.equal(maxRunning, 1, "one read at a time");
  const first = asked.length;
  const releaseFirst = release;          // the first read is waiting on THIS gate
  pending = gate();                      // the next read waits on a new one
  releaseFirst();
  for (let i = 0; i < 30; i++) await Promise.resolve();      // let the finished read settle and schedule its follow-up
  await tm.advance(50);
  assert.ok(asked.length > first, "the open chat is read again after the running read");
  release();
  w.stop();
});

test("docsState: free, the scaffold's own, or the person's own files (the project could not get its knowledge base)", async () => {
  const { docsState } = await import("../shared/client/setup.mjs");
  const d = mkdtempSync(join(tmpdir(), "docs-state-"));
  try {
    const f = (n) => { mkdirSync(join(d, n)); return join(d, n); };
    assert.equal(docsState(f("absent")), "free");
    const empty = f("empty"); mkdirSync(join(empty, "docs"));
    assert.equal(docsState(empty), "free");
    const mine = f("mine"); mkdirSync(join(mine, "docs")); writeFileSync(join(mine, "docs", "README.md"), "my words");
    assert.equal(docsState(mine), "occupied");
    const own = f("own"); mkdirSync(join(own, "docs", "kb", "_meta"), { recursive: true }); writeFileSync(join(own, "docs", "kb", "_meta", "tenant_kb.json"), "{}");
    writeFileSync(join(own, "docs", "decisions.md"), "x");
    assert.equal(docsState(own), "own");
    const file = f("file"); writeFileSync(join(file, "docs"), "a file named docs");
    assert.equal(docsState(file), "occupied");
    if (process.platform !== "win32") {
      const link = f("link"); symlinkSync(join(mine, "docs"), join(link, "docs"));
      assert.equal(docsState(link), "occupied", "a link is never trusted");
    }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// ---- spoken summaries: one at a time, the newest request is kept instead of dropped ------------------------------------------------
// The VS Code host's own code, loaded with a stand-in for the `vscode` module that the tests can steer.
const vscodeStub = { workspace: { getConfiguration: () => ({ get: () => "" }) }, env: { language: "en" }, window: { showWarningMessage: async () => undefined }, commands: {}, extensions: {} };
function loadExtension() {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
  try { return require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
}

test("a summary asked for while another is prepared is run next, not dropped; older waiting ones are replaced", async () => {
  const ext = loadExtension();
  const posts = [];
  const release = [];
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, {
    context: { globalState: { get: (_k, dflt) => dflt } }, sid: "s1", speaking: false, post: (m) => posts.push(m),
    client: { tts: (text) => new Promise((resolve) => release.push(() => resolve({ mime: "audio/mpeg", data: Buffer.from(text) }))) },
  });

  const first = ctl.speak("one", 1);
  await new Promise((r) => setImmediate(r));
  await ctl.speak("two", 2);                       // arrives while "one" is being prepared
  await ctl.speak("three", 3);                     // replaces "two"
  assert.equal(release.length, 1, "only one request to the speech engine at a time");
  release.shift()();
  // between "one"'s audio and the next job, speak() awaits noteVoice()'s real (uncached) dynamic import of voice-check.mjs,
  // which crosses actual async I/O and needs more than one setImmediate tick to settle - poll instead of guessing a tick count.
  for (let i = 0; i < 50 && release.length < 1; i++) await new Promise((r) => setImmediate(r));
  assert.equal(release.length, 1, "the newest waiting request runs next");
  release.shift()();
  await first;
  const audio = posts.filter((m) => m.type === "audio");
  assert.deepEqual(audio.map((m) => [m.id, Buffer.from(m.base64, "base64").toString()]), [[1, "one"], [3, "three"]]);
});

test("voice claims: each summary is claimed for its own turn; a watcher without a turn, or whose request was lost, stays silent", async () => {
  const ext = loadExtension();
  const asked = [];
  const ctl = Object.create(ext.ChatController.prototype);
  const posts = [];
  Object.assign(ctl, { context: { globalState: { get: (_k, d) => d } }, sid: "s1", speaking: false, post: (m) => posts.push(m), _turnId: null,
    client: { tts: async (text, _l, sid, claim) => { asked.push([text, sid, claim]); if (text === "boom") throw new Error("no engine"); return { mime: "audio/mpeg", data: Buffer.from("a") }; } } });
  await ctl.speak("reply of a command", 1);
  await ctl.speak("watched, no turn", 2, false);
  ctl._turnId = "t-9";
  await ctl.speak("watched", 3, false);
  await ctl.speak("boom", 4);
  assert.deepEqual(asked, [["reply of a command", "s1", undefined], ["watched", "s1", { turnId: "t-9", origin: false }], ["boom", "s1", { turnId: "t-9", origin: true }]]);
  assert.deepEqual(posts.filter((m) => m.type === "speakDone"), [{ type: "speakDone", id: 2 }, { type: "speakDone", id: 4, failed: true }]);
  const { CorvinClient } = await import("../shared/client/corvin-client.mjs");
  for (const [origin, tries] of [[false, 1], [true, 2]]) {
    const c = new CorvinClient({ baseUrl: "http://127.0.0.1:1" });
    let n = 0;
    c._ttsOnce = async () => { n++; if (n === 1) throw Object.assign(new Error("gone"), { dropped: true }); return { mime: "audio/mpeg" }; };
    assert.equal((await c.tts("x", "auto", "s1", { turnId: "t", origin })) === null, !origin);
    assert.equal(n, tries);
  }
});

// ---- the person's own docs/ makes room for Corvin's knowledge base -------------------------------------------------------------------
import { readFileSync, existsSync, readdirSync, lstatSync } from "node:fs";
import { createHash } from "node:crypto";

function docsHost(dir, answer) {
  const ext = loadExtension();
  const posts = [];
  let rechecked = 0;
  vscodeStub.window.showWarningMessage = async (msg, opts, ...buttons) => { posts.push({ type: "asked", msg, detail: opts && opts.detail, buttons }); return answer; };
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, { workspaceFolder: () => ({ name: "app", path: dir }), post: (m) => posts.push(m), refreshReadiness: async () => { rechecked++; } });
  return { ctl, posts, rechecked: () => rechecked };
}
const digest = (dir) => {
  const h = createHash("sha256");
  const walk = (d, rel = "") => { for (const n of readdirSync(d).sort()) { const f = join(d, n); if (lstatSync(f).isDirectory()) walk(f, `${rel}${n}/`); else h.update(`${rel}${n}\0`).update(readFileSync(f)); } };
  walk(dir);
  return h.digest("hex");
};
function appWithDocs(extra = []) {
  const d = mkdtempSync(join(tmpdir(), "ide-docs-"));
  mkdirSync(join(d, "docs", "guide"), { recursive: true });
  writeFileSync(join(d, "docs", "index.md"), "# my own docs\n");
  writeFileSync(join(d, "docs", "guide", "a.md"), "guide \u00e4\u00f6\u00fc\n");
  for (const n of extra) mkdirSync(join(d, n));
  return d;
}

test("docs/ is moved to documentation/ after the person confirms: byte-identical, nothing deleted, then the check runs again", async () => {
  const d = appWithDocs();
  const before = digest(join(d, "docs"));
  const { ctl, posts, rechecked } = docsHost(d, "Move");
  await ctl.moveDocs();
  assert.ok(!existsSync(join(d, "docs")), "docs/ is free for Corvin");
  assert.equal(digest(join(d, "documentation")), before, "every file arrived unchanged");
  const asked = posts.find((m) => m.type === "asked");
  assert.match(asked.msg, /Move the folder docs\/ to documentation\//);
  assert.match(asked.detail, /Nothing is deleted or overwritten/);
  assert.equal(rechecked(), 1);
  assert.ok(posts.some((m) => m.type === "info" && /Moved docs\/ to documentation\//.test(m.message)));
});

test("without a yes nothing moves; an existing documentation/ is never used, the next free name is", async () => {
  const d = appWithDocs();
  const before = digest(join(d, "docs"));
  const declined = docsHost(d, undefined);
  await declined.ctl.moveDocs();
  assert.equal(digest(join(d, "docs")), before, "no answer, no change");
  assert.equal(declined.rechecked(), 0);
  const e = appWithDocs(["documentation"]);
  writeFileSync(join(e, "documentation", "mine.md"), "already here");
  const { ctl, posts } = docsHost(e, "Move");
  await ctl.moveDocs();
  assert.equal(readFileSync(join(e, "documentation", "mine.md"), "utf8"), "already here", "the existing folder is untouched");
  assert.ok(existsSync(join(e, "project-docs", "index.md")));
  assert.match(posts.find((m) => m.type === "asked").msg, /to project-docs\//);
});

test("when every free name is taken, a link, or no docs/ at all: nothing is moved and the person is told", async () => {
  const full = appWithDocs(DOCS_NAMES());
  const a = docsHost(full, "Move");
  await a.ctl.moveDocs();
  assert.ok(existsSync(join(full, "docs", "index.md")));
  assert.ok(a.posts.some((m) => m.type === "info" && /all exist already/.test(m.message)));
  const linked = mkdtempSync(join(tmpdir(), "ide-docs-"));
  mkdirSync(join(linked, "real"));
  writeFileSync(join(linked, "real", "x.md"), "x");
  const { symlinkSync } = await import("node:fs");
  symlinkSync(join(linked, "real"), join(linked, "docs"));
  const b = docsHost(linked, "Move");
  await b.ctl.moveDocs();
  assert.ok(lstatSync(join(linked, "docs")).isSymbolicLink(), "a link is left alone");
  assert.ok(b.posts.some((m) => m.type === "info" && /link or a file/.test(m.message)));
  const none = mkdtempSync(join(tmpdir(), "ide-docs-"));
  const c = docsHost(none, "Move");
  await c.ctl.moveDocs();
  assert.equal(c.rechecked(), 1, "no docs/ (it was moved already): just check again");
});

test("Corvin's own source folder is never asked to move its docs/", async () => {
  const d = appWithDocs();
  mkdirSync(join(d, "core", "console", "corvin_console"), { recursive: true });
  mkdirSync(join(d, "corvin_operator"));
  writeFileSync(join(d, "CLAUDE.md"), "# repo conventions\n");
  const before = digest(join(d, "docs"));
  const { ctl, posts } = docsHost(d, "Move");
  await ctl.moveDocs();
  assert.equal(digest(join(d, "docs")), before);
  assert.ok(!posts.some((m) => m.type === "asked"), "the person is not even asked");
  assert.ok(posts.some((m) => m.type === "info" && /CorvinOS source folder/.test(m.message)));
});
function DOCS_NAMES() { return ["documentation", "project-docs", "docs-original"]; }

test("attachBuiltin hangs the built-in Corvin project on the chat, and says so when the console has none", async () => {
  const ext = loadExtension();
  const posts = [];
  const chosen = [];
  const make = (projects) => {
    const ctl = Object.create(ext.ChatController.prototype);
    Object.assign(ctl, { sid: "s1", post: (m) => posts.push(m), chooseProject: async (id) => { chosen.push(id); }, client: { listProjects: async () => projects } });
    return ctl;
  };
  await make([{ id: "app" }, { id: "corvin", builtin: true }]).attachBuiltin();
  assert.deepEqual(chosen, ["corvin"]);
  await make([{ id: "app" }]).attachBuiltin();
  assert.deepEqual(chosen, ["corvin"], "nothing is attached when there is no built-in project");
  assert.ok(posts.some((m) => m.type === "info" && /no built-in Corvin project/.test(m.message)));
});

// ---- review findings 2026-12-14 (VS Code host) ------------------------------------------------------------------------------------------
import http from "node:http";
import pathMod from "node:path";
import { statSync } from "node:fs";

const tick = (ms) => new Promise((r) => setTimeout(r, ms));
/** Just enough of vscode.Uri: scheme, path, fsPath, with(), joinPath, file, parse. */
function mkUri(scheme, p, authority = "") {
  return { scheme, authority, path: p, fsPath: p, with(ch) { return mkUri(ch.scheme ?? scheme, ch.path ?? p, ch.authority ?? authority); }, toString() { return `${scheme}://${authority}${p}`; } };
}
const UriStub = {
  file: (p) => mkUri("file", pathMod.resolve(p)),
  from: (c) => mkUri(c.scheme, c.path ?? "", c.authority ?? ""),
  joinPath: (u, ...parts) => u.with({ path: pathMod.posix.join(u.path, ...parts) }),
  parse: (s) => ({ toString: () => String(s), s: String(s) }),
};
function setConfig(values) {
  vscodeStub.workspace.getConfiguration = () => ({ get: (k) => values[k], update: async () => {} });
}
function freshCtl(ext, extra = {}) {
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, { context: { globalState: { get: (_k, d) => d, update: async () => {} }, subscriptions: [], extensionPath: join(root, "vscode") }, posts: [], consoleUi: null, sessions: [], sid: null, recorder: { active: false }, connState: "connected", voiceIn: true }, extra);
  if (!extra.post) ctl.post = (m) => ctl.posts.push(m);
  return ctl;
}

test("finding 1: two quick New chat clicks at 49 chats create ONE chat; the second sees 50 and asks before the console would delete one", async () => {
  const ext = loadExtension();
  let sessions = Array.from({ length: 49 }, (_, i) => ({ sid: `s${i}`, title: `c${i}`, last_active_at: i }));
  let creates = 0;
  const asked = [];
  vscodeStub.window.showWarningMessage = async (msg) => { asked.push(msg); return undefined; };   // the person says no
  const ctl = freshCtl(ext, {
    sid: "s0", sessions, openChat: async () => {},
    client: {
      listSessions: async () => { await tick(5); return sessions.slice(); },
      createSession: async (title) => { await tick(30); creates++; const s = { sid: `n${creates}`, title, last_active_at: 1000 + creates }; sessions = [s, ...sessions]; return s; },
    },
  });
  await Promise.all([ctl.onMessage({ type: "newChat" }), ctl.onMessage({ type: "newChat" }), ctl.onMessage({ type: "newChat" })]);
  assert.equal(creates, 1, "one chat created, never two at 49");
  assert.ok(asked.length >= 1 && asked.every((m) => /at most 50 chats/.test(m)), JSON.stringify(asked));
  // a create that is still running counts as one more chat for any other path that counts (the init's auto-create)
  let releaseCreate;
  const ctl2 = freshCtl(ext, { sessions: [], client: { createSession: () => new Promise((r) => { releaseCreate = () => r({ sid: "x" }); }), listSessions: async () => [] } });
  const p = ctl2.createChat();
  await tick(1);
  assert.equal(ctl2.chatCount(), 1, "a running create counts");
  releaseCreate(); await p;
  assert.equal(ctl2.chatCount(), 1, "afterwards it is a listed chat, counted once");
});

test("finding 2: the console tab uses corvinos.consoleUrl with no chat connected; a console that does not answer is offered, never opened blindly", async () => {
  const ext = loadExtension();
  const up = http.createServer((q, r) => { r.writeHead(q.url === "/v1/console/healthz" || q.url === "/console/" ? 200 : 404, { "content-type": q.url === "/console/" ? "text/html" : "application/json" }); r.end("{}"); });
  await new Promise((r) => up.listen(0, "127.0.0.1", r));
  const dead = http.createServer(); await new Promise((r) => dead.listen(0, "127.0.0.1", r)); const deadPort = dead.address().port; dead.close();
  const infos = []; const opened = []; const bases = [];
  vscodeStub.Uri = UriStub;
  vscodeStub.window.showInformationMessage = async (m, ...b) => { infos.push([m, b]); return undefined; };
  vscodeStub.env.openExternal = async (u) => { opened.push(String(u)); };
  const ctl = freshCtl(ext, { client: null, ensureConsoleProxy: async (base) => { bases.push(base); throw new Error("stop: proxy not needed for this test"); } });
  try {
    setConfig({ consoleUrl: `http://127.0.0.1:${up.address().port}`, "console.openIn": "editor" });
    await ctl.openConsole();
    assert.deepEqual(bases, [`http://127.0.0.1:${up.address().port}`], "the address from the setting, not :8765");
    setConfig({ consoleUrl: `http://127.0.0.1:${deadPort}`, "console.openIn": "editor" });
    infos.length = 0;
    await ctl.openConsole();
    assert.equal(bases.length, 1, "no proxy for a console that does not answer");
    assert.deepEqual(opened, [], "the browser is not opened blindly");
    assert.ok(infos.some(([m, b]) => /does not answer/.test(m) && m.includes(String(deadPort)) && b.includes("Open in browser")), JSON.stringify(infos));
    // the person takes the offer: now the browser opens, at the configured address
    vscodeStub.window.showInformationMessage = async (m, ...b) => { infos.push([m, b]); return "Open in browser"; };
    await ctl.openConsole();
    assert.deepEqual(opened, [`http://127.0.0.1:${deadPort}/console/`]);
    // an address that is not on this computer is said, nothing opens
    setConfig({ consoleUrl: "http://example.com:8765", "console.openIn": "browser" });
    opened.length = 0; infos.length = 0;
    await ctl.openConsole();
    assert.deepEqual(opened, []);
    assert.ok(infos.some(([m]) => /this machine/.test(m)), JSON.stringify(infos));
  } finally { up.close(); }
});

/** Runs activate() against a stand-in that records commands, listeners and the status bar item. */
function activateHarness(ext) {
  const h = { commands: {}, config: [], bar: null, bars: [], providers: [], navProviders: [] };
  const disp = () => ({ dispose() {} });
  Object.assign(vscodeStub.window, {
    registerWebviewViewProvider: (id) => { h.providers.push(id); return disp(); },
    registerTreeDataProvider: (id) => { h.providers.push(id); return disp(); },        // "Windows" under the CorvinOS icon (ADR-0022)
    registerWebviewPanelSerializer: () => disp(),
    createStatusBarItem: () => { const b = { shown: false, show() { this.shown = true; }, hide() { this.shown = false; }, dispose() {} }; h.bars.push(b); return b; },
    onDidChangeActiveTextEditor: disp, onDidChangeTextEditorSelection: disp,
    registerUriHandler: (handler) => { h.uriHandler = handler; return disp(); }, onDidChangeWindowState: disp,
    onDidChangeVisibleTextEditors: disp,
    visibleTextEditors: [],   // the lightbulb decorations (kbnav.js::decorateEditor) iterate this on sync() and on an anchor-index change
    createTextEditorDecorationType: () => ({ dispose() {} }),
  });
  // the editor navigation (kbnav.js): which providers activate() registers
  vscodeStub.languages = {
    registerDocumentLinkProvider: () => { h.navProviders.push("links"); return disp(); },
    registerDefinitionProvider: () => { h.navProviders.push("definition"); return disp(); },
    registerHoverProvider: () => { h.navProviders.push("hover"); return disp(); },
    registerWorkspaceSymbolProvider: () => { h.navProviders.push("symbols"); return disp(); },
    registerCodeLensProvider: () => { h.navProviders.push("codelens"); return disp(); },
    registerReferenceProvider: () => { h.navProviders.push("references"); return disp(); },
    registerCodeActionsProvider: () => { h.navProviders.push("codeactions"); return disp(); },
  };
  vscodeStub.CodeActionKind = { QuickFix: "quickfix" };
  // the anchor index announces its changes (CodeLens refresh, task chips) through an EventEmitter
  vscodeStub.EventEmitter = class { constructor() { this.fns = []; this.event = (fn) => { this.fns.push(fn); return disp(); }; } fire(v) { for (const f of this.fns) f(v); } dispose() {} };
  vscodeStub.commands.registerCommand = (id, fn) => { h.commands[id] = fn; return disp(); };
  Object.assign(vscodeStub.workspace, {
    registerTextDocumentContentProvider: disp, onDidChangeWorkspaceFolders: disp, onDidGrantWorkspaceTrust: disp,
    onDidChangeConfiguration: (fn) => { h.config.push(fn); return disp(); },
    onDidChangeTextDocument: disp,
  });
  vscodeStub.StatusBarAlignment = { Right: 2 };
  vscodeStub.ConfigurationTarget = { Global: 1 };
  const context = { subscriptions: [], extensionPath: join(root, "vscode"), globalState: { get: (_k, d) => d, update: async () => {} } };
  h.api = ext.activate(context);
  h.ctl = h.api.controller;
  h.fireConfig = (key) => { for (const fn of h.config) fn({ affectsConfiguration: (k) => k === key }); };
  return h;
}

test("finding 4: a new consoleUrl takes the open console tab off the old port: proxy closed, tab rebuilt or (console down) closed with a word", async () => {
  const ext = loadExtension();
  vscodeStub.Uri = UriStub;
  const infos = [];
  vscodeStub.window.showInformationMessage = async (m, ...b) => { infos.push(m); return undefined; };
  const dead = http.createServer(); await new Promise((r) => dead.listen(0, "127.0.0.1", r)); const deadPort = dead.address().port; dead.close();
  setConfig({ consoleUrl: `http://127.0.0.1:${deadPort}`, statusBar: true });
  const h = activateHarness(ext);
  let disposed = 0; let closed = 0;
  const disposeCbs = [];
  h.ctl._consolePanel = { dispose() { disposed++; for (const f of disposeCbs) f(); }, onDidDispose: (f) => disposeCbs.push(f) };
  h.ctl._proxy = { target: "http://127.0.0.1:8765", p: { close: async () => { closed++; } } };
  h.fireConfig("corvinos.consoleUrl");
  for (let i = 0; i < 50 && !(disposed && closed); i++) await tick(20);
  assert.equal(closed, 1, "the proxy to the old address is closed");
  assert.equal(disposed, 1, "the tab that showed the old address is closed (the new one does not answer)");
  assert.equal(h.ctl._proxy, null);
  assert.ok(infos.some((m) => /does not answer/.test(m)), JSON.stringify(infos));
});

test("finding 5: a failed spoken summary releases the button with its id; a waiting one dropped because voice was switched off too", async () => {
  const ext = loadExtension();
  const ctl = freshCtl(ext, { sid: "s1", speaking: false, client: { tts: async () => { throw new Error("no engine"); } } });
  setConfig({});
  await ctl.speak("hello", 7);
  assert.deepEqual(ctl.posts.filter((m) => m.type === "speakDone"), [{ type: "speakDone", id: 7, failed: true }], JSON.stringify(ctl.posts));
  // voice switched off while one is prepared and another waits
  let on = true; let release;
  const ctl2 = freshCtl(ext, { sid: "s1", speaking: false, client: { tts: () => new Promise((r) => { release = () => r({ mime: "audio/mpeg", data: Buffer.from("a") }); }) } });
  Object.defineProperty(ctl2, "voiceOut", { get: () => on });
  const first = ctl2.speak("one", 1);
  await tick(1);
  await ctl2.speak("two", 2);
  on = false; release(); await first;
  assert.deepEqual(ctl2.posts.filter((m) => m.type === "speakDone"), [{ type: "speakDone", id: 2 }]);
});

test("finding 6: the extension activates on startup (status bar visible at once) and activate() opens no connection", async () => {
  const pkg = JSON.parse(readFileSync(join(root, "vscode/package.json"), "utf8"));
  assert.ok(pkg.activationEvents.includes("onStartupFinished"), JSON.stringify(pkg.activationEvents));
  const ext = loadExtension();
  setConfig({ statusBar: true });
  const net = await import("node:net");
  const calls = [];
  const realFetch = globalThis.fetch; const realConnect = net.Socket.prototype.connect;
  globalThis.fetch = (...a) => { calls.push(["fetch", String(a[0])]); return realFetch(...a); };
  net.Socket.prototype.connect = function (...a) { calls.push(["connect", JSON.stringify(a[0])]); return realConnect.apply(this, a); };
  try {
    const h = activateHarness(ext);
    await tick(200);
    assert.deepEqual(calls, [], "no network work before a view or a command asks for it");
    const chatBar = h.bars.find((b) => b.command === "corvinos.openChat");
    assert.equal(chatBar.shown, true, "the status bar item is shown");
    // the knowledge-base navigation is registered from activate() (and reads nothing until a provider is used)
    assert.deepEqual(h.navProviders, ["codelens", "links", "definition", "hover", "symbols", "codelens", "references", "codelens", "hover", "codeactions"]);   // first codelens: Voice Summary (CONCEPT-0149); codelens + hover next: the line-level layer; codeactions: the lightbulb
    assert.ok(h.uriHandler && typeof h.uriHandler.handleUri === "function", "the vscode://corvinos.corvinos-chat URI handler is registered");
    for (const c of ["corvinos.openRef", "corvinos.askAbout", "corvinos.refreshKbLinks", "corvinos.decisionForLine", "corvinos.adrsForFile",
      "corvinos.tasksForFile", "corvinos.entryPoints", "corvinos.openKbEntry", "corvinos.pickRepoForFolder", "corvinos.anchorsAtLine", "corvinos.openLineAnchor",
      "corvinos.openCodeLocations", "corvinos.askAboutLine"]) assert.ok(h.commands[c], `${c} is registered`);
    assert.equal(h.bars.length, 3, "the Voice Summary item, the chat's item and the decisions item of the navigation");
    assert.equal(chatBar.shown, true, "the chat's status item is shown");
    assert.ok(h.api.nav, "activate() returns the navigation for the suite");
    assert.ok(pkg.activationEvents.includes("onUri"), "a vscode:// link can start the extension");
  } finally { globalThis.fetch = realFetch; net.Socket.prototype.connect = realConnect; }
});

test("finding 7: the right side bar needs VS Code 1.106 (secondarySidebar), and engines says so", () => {
  const pkg = JSON.parse(readFileSync(join(root, "vscode/package.json"), "utf8"));
  assert.ok(pkg.contributes.viewsContainers.secondarySidebar, "the right side bar container is contributed");
  const m = String(pkg.engines.vscode).match(/^\^(\d+)\.(\d+)\.\d+$/);
  assert.ok(m && (Number(m[1]) > 1 || Number(m[2]) >= 106), `engines.vscode ${pkg.engines.vscode} must be at least 1.106.0 (the version that added the secondarySidebar contribution point)`);
});

test("finding 8: palette commands without a console say so instead of doing nothing; a message with no view open is shown as a notification", async () => {
  const ext = loadExtension();
  vscodeStub.Uri = UriStub;
  const infos = [];
  vscodeStub.window.showInformationMessage = async (m) => { infos.push(m); return undefined; };
  vscodeStub.window.showErrorMessage = async (m) => { infos.push(`error: ${m}`); return undefined; };
  vscodeStub.window.activeTextEditor = { document: { uri: UriStub.file("/tmp/x.txt"), getText: () => "" } };
  setConfig({ statusBar: true });
  const h = activateHarness(ext);
  h.ctl.showChat = async () => {};
  h.ctl.whenReady = async () => false;                    // no console answers
  for (const id of ["corvinos.attachResources", "corvinos.attachActiveFile", "corvinos.newChat", "corvinos.toggleRecording", "corvinos.setupProject", "corvinos.checkSetup"]) {
    infos.length = 0;
    await h.commands[id](UriStub.file("/tmp/x.txt"));
    assert.ok(infos.some((m) => /not connected/i.test(m)), `${id}: ${JSON.stringify(infos)}`);
  }
  vscodeStub.window.activeTextEditor = undefined;
  // no view at all: what the host says is not lost
  infos.length = 0;
  h.ctl.view = null;
  h.ctl.post({ type: "info", message: "The console cannot be shown." });
  h.ctl.post({ type: "error", message: "Broken." });
  h.ctl.post({ type: "tasks", tasks: [] });
  assert.deepEqual(infos, ["The console cannot be shown.", "error: Broken."]);
  // whenReady gives up at once when the console is known to be offline (no 15 s of silence)
  const ctl = freshCtl(ext, { connState: "offline", conn: null });
  const t0 = Date.now();
  assert.equal(await ctl.whenReady(), false);
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
});

function resolveHost(ext, folders, statImpl) {
  vscodeStub.Uri = UriStub;
  vscodeStub.FileType = { File: 1, Directory: 2, SymbolicLink: 64 };
  vscodeStub.workspace.workspaceFolders = folders;
  vscodeStub.workspace.fs = { stat: statImpl };
  vscodeStub.workspace.findFiles = async () => [];
  return freshCtl(ext);
}

test("finding 9: a relative path through a symbolic link that leaves the folder is refused (l -> ~/.ssh)", async (t) => {
  if (process.platform === "win32") return t.skip("symbolic links");
  const ext = loadExtension();
  const d = mkdtempSync(join(tmpdir(), "ide-link-"));
  try {
    mkdirSync(join(d, "repo", "src"), { recursive: true });
    mkdirSync(join(d, "secret"));
    writeFileSync(join(d, "secret", "id_rsa"), "PRIVATE");
    writeFileSync(join(d, "repo", "src", "ok.py"), "x");
    symlinkSync(join(d, "secret"), join(d, "repo", "l"));
    const folder = { name: "repo", uri: UriStub.file(join(d, "repo")) };
    const ctl = resolveHost(ext, [folder], async (u) => { const st = statSync(u.fsPath); return { type: st.isFile() ? 1 : 2 }; });
    const ok = await ctl.resolveFile("src/ok.py");
    assert.equal(ok && ok.fsPath, join(d, "repo", "src", "ok.py"), "a normal relative path still opens");
    assert.equal(await ctl.resolveFile("l/id_rsa"), null, "the link out of the folder is not followed");
    assert.equal(await ctl.resolveFile("repo/l/id_rsa"), null, "also with the folder's name in front");
    assert.equal(await ctl.resolveFile(join(d, "repo", "l", "id_rsa")), null, "absolute: already refused");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("finding 11: a Windows path in a remote window (C:\\\\...) matches the folder's URI path (/c:/...)", async () => {
  const ext = loadExtension();
  assert.equal(ext.toUriPath("C:\\Users\\me\\proj\\a.py"), "/C:/Users/me/proj/a.py");
  assert.equal(ext.toUriPath("/home/me/a.py"), "/home/me/a.py");
  assert.equal(ext.uriPathInside("/c:/Users/me/proj", "/C:/Users/me/proj/a.py"), true, "the drive letter's case does not matter");
  assert.equal(ext.uriPathInside("/c:/Users/me/proj", "/C:/Users/me/project2/a.py"), false);
  assert.equal(ext.uriPathInside("/home/me/proj", "/home/me/proj/../x"), false);
  const remote = { name: "proj", uri: mkUri("vscode-remote", "/c:/Users/me/proj", "ssh-remote+win") };
  const files = new Set(["/C:/Users/me/proj/src/a.py"]);
  const ctl = resolveHost(ext, [remote], async (u) => { if (files.has(u.path)) return { type: 1 }; throw new Error("ENOENT"); });
  const u = await ctl.resolveFile("C:\\Users\\me\\proj\\src\\a.py");
  assert.ok(u && u.path === "/C:/Users/me/proj/src/a.py" && u.scheme === "vscode-remote", JSON.stringify(u));
  assert.equal(await ctl.resolveFile("D:\\other\\a.py"), null);
});

test("finding 10: a folder attachment leaves known secret files out and names them; a single picked file still goes", () => {
  const d = mkdtempSync(join(tmpdir(), "ide-sec-"));
  try {
    const p = join(d, "proj");
    for (const dir of [".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", "src", "keys"]) mkdirSync(join(p, dir), { recursive: true });
    for (const dir of [".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker"]) writeFileSync(join(p, dir, "x"), "s");
    const secrets = [".env", ".ENV.local", ".env.production", ".npmrc", ".pypirc", ".netrc", ".pgpass", "id_rsa", "id_rsa_work", "ID_DSA", "id_ecdsa", "id_ed25519", "id_ed25519_sk",
      "server.pem", "tls.KEY", "a.p12", "b.pfx", "c.keystore", "d.jks", "credentials.json", "service-account.json", "service-account-prod.json"];
    const kept = [".env.example", ".env.sample", ".env.template", "id_rsa.pub", "id_ed25519.PUB", "README.md", "credentials.json.md", "key.txt", "my.env"];
    for (const n of secrets) writeFileSync(join(p, "keys", n), "s");
    for (const n of kept) writeFileSync(join(p, "src", n), "k");
    const w = A.walkFolder(p);
    assert.deepEqual(w.files.map((f) => f.name.split("__").pop()).sort(), [...kept].sort(), "only the ordinary files");
    const left = w.skipped.filter((s) => /secret/.test(s.error)).map((s) => s.name).sort();
    assert.deepEqual(left, [...[".aws", ".azure", ".docker", ".gnupg", ".kube", ".ssh"].map((x) => `proj__${x}`), ...secrets.map((n) => `proj__keys__${n}`)].sort());
    for (const n of secrets) assert.equal(A.isSecretName(n), true, n);
    for (const n of kept) assert.equal(A.isSecretName(n), false, n);
    const single = A.collect([join(p, "keys", ".env")]);
    assert.deepEqual(single.items.map((i) => i.name), [".env"], "a file the person picked on its own is theirs to send");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("a secret folder the person attached ITSELF (~/.ssh, .AWS) is left out whole and named, like one inside a folder", () => {
  const d = mkdtempSync(join(tmpdir(), "ide-sec-root-"));
  try {
    for (const dir of [".ssh", ".AWS"]) {
      mkdirSync(join(d, dir));
      writeFileSync(join(d, dir, "id_ed25519"), "s");
      writeFileSync(join(d, dir, "config"), "s");
      writeFileSync(join(d, dir, "known_hosts"), "s");
    }
    mkdirSync(join(d, "ok"));
    writeFileSync(join(d, "ok", "a.txt"), "k");
    const c = A.collect([join(d, ".ssh"), join(d, ".AWS"), join(d, "ok")]);
    assert.deepEqual(c.items.map((i) => i.name), ["ok__a.txt"], "nothing of .ssh or .AWS is sent");
    assert.deepEqual(c.skipped.map((s) => [s.name, s.error]), [[".ssh", A.SECRET_FOLDER_LEFT_OUT], [".AWS", A.SECRET_FOLDER_LEFT_OUT]]);
    assert.deepEqual(A.walkFolder(join(d, ".ssh")).files, []);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// ---- the install path of the VS Code host (finding 1-3, 6, 9 of the install review) ----------------------------------------------------
import { chmodSync } from "node:fs";
const C = require(join(root, "vscode/src/claude.js"));

/** A host whose PATH and HOME hold only the given fake tools (git, claude, corvinos-serve), so the machine's own installs do not answer. */
function installHost(t, tools, settings) {
  const d = mkdtempSync(join(tmpdir(), "ide-install-"));
  const bin = join(d, "bin");
  mkdirSync(bin);
  mkdirSync(join(d, "home"));
  for (const [name, body] of Object.entries(tools)) { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); }
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  process.env.PATH = bin;
  process.env.HOME = join(d, "home");
  const ext = loadExtension();
  const terminals = [];
  const asked = [];
  let answer;
  Object.assign(vscodeStub.window, {
    showWarningMessage: async (msg, opts, ...buttons) => { asked.push({ msg, detail: opts && opts.detail, buttons }); return answer; },
    createTerminal: (o) => { const term = { options: o, show() {}, sendText(x) { term.sent = x; } }; terminals.push(term); return term; },
    onDidCloseTerminal: () => ({ dispose() {} }),
  });
  vscodeStub.workspace.getConfiguration = () => ({ get: (k) => settings[k] });
  const ctl = Object.create(ext.ChatController.prototype);
  const posts = [];
  const waits = [];
  Object.assign(ctl, { context: { subscriptions: [] }, setup: {}, connState: "offline", post: (m) => posts.push(m), postState() {}, refreshReadiness: async () => {},
    waitForConsole: async (m) => { waits.push(m); } });
  t.after(() => { process.env.PATH = saved.PATH; process.env.HOME = saved.HOME; for (const s of ctl.context.subscriptions) s.dispose?.(); rmSync(d, { recursive: true, force: true }); });
  return { d, bin, ctl, terminals, asked, posts, waits, answer: (a) => { answer = a; } };
}

test("Sign in starts claude auth login by its ABSOLUTE path with fixed arguments in its own terminal; nothing is typed into a shell", { skip: process.platform === "win32" && "POSIX fake tools" }, async (t) => {
  const h = installHost(t, { claude: "exit 0" }, {});
  h.ctl.watchClaude = () => {};
  await h.ctl.fix("claude_login");
  assert.equal(h.terminals.length, 1);
  assert.deepEqual(h.terminals[0].options, { name: "Claude sign-in", shellPath: join(h.bin, "claude"), shellArgs: ["auth", "login"], cwd: h.bin, env: { NoDefaultCurrentDirectoryInExePath: "1" } });
  assert.equal(h.terminals[0].sent, undefined, "no sendText: a shell would look `claude` up again (cmd: in the workspace first)");
  // Windows: a .cmd shim goes through cmd.exe by absolute path, quoted as one command line
  assert.deepEqual(C.loginTerminal("C:\\Users\\John Doe\\AppData\\Roaming\\npm\\claude.cmd", "win32", { ComSpec: "C:\\Windows\\system32\\cmd.exe" }),
    { name: "Claude sign-in", shellPath: "C:\\Windows\\system32\\cmd.exe", shellArgs: '/d /s /c ""C:\\Users\\John Doe\\AppData\\Roaming\\npm\\claude.cmd" auth login"',
      cwd: "C:\\Users\\John Doe\\AppData\\Roaming\\npm", env: { NoDefaultCurrentDirectoryInExePath: "1" } });
  assert.deepEqual(C.loginTerminal("C:\\Users\\me\\.local\\bin\\claude.exe", "win32", {}), { name: "Claude sign-in", shellPath: "C:\\Users\\me\\.local\\bin\\claude.exe", shellArgs: ["auth", "login"],
    cwd: "C:\\Users\\me\\.local\\bin", env: { NoDefaultCurrentDirectoryInExePath: "1" } });
});

test("Install: the person chooses Install / Install without Claude Code; the address's port is named; 'installed, console down' hands over to the automatic ladder", { skip: process.platform === "win32" && "POSIX fake tools" }, async (t) => {
  const h = installHost(t, { git: "exit 0" }, { consoleUrl: "http://127.0.0.1:8799" });
  const dir = join(h.d, "CorvinOS");
  vscodeStub.workspace.getConfiguration = () => ({ get: (k) => ({ consoleUrl: "http://127.0.0.1:8799", "install.directory": dir })[k] });
  h.answer("Install without Claude Code");
  await h.ctl.installCorvinConfirmed();
  assert.equal(h.asked.length, 1);
  assert.deepEqual(h.asked[0].buttons, ["Install", "Install without Claude Code"], "Claude Code is missing: the person decides");
  assert.match(h.asked[0].detail, /sh \.\/install\.sh --with-claude-code/);
  assert.match(h.asked[0].detail, /The console address is set to port 8799, but the installer starts the console on 8765/);
  assert.doesNotMatch(h.asked[0].detail, /at login/);
  assert.equal(h.terminals.length, 1);
  const script = h.terminals[0].options.shellArgs.at(-1);
  assert.match(script, /sh \.\/install\.sh; echo;/, "the chosen plan: without --with-claude-code");
  // B2: the installer terminal starts in the home folder, not in the workspace (cmd and the shell search their current folder)
  assert.equal(h.terminals[0].options.cwd, homedir());
  assert.deepEqual(h.terminals[0].options.env, { NoDefaultCurrentDirectoryInExePath: "1" });
  assert.equal(h.ctl.setupBusy, "installing");
  assert.equal(h.waits.at(-1), 45);
  // install.sh exits 2: installed, but the console is not up. No button: the host starts the console itself (tests/console-converge.test.mjs
  // drives that ladder against a real console and a real corvinos-serve).
  const converged = [];
  h.ctl.convergeConsole = async (o) => { converged.push(o); return true; };
  h.terminals[0].exitStatus = { code: 2 };
  await new Promise((r) => setTimeout(r, 1800));
  assert.deepEqual(converged, [{ repaired: false, needReady: false, graceSeconds: 0 }], "console down: the ladder starts at once (no grace), no repair yet");
  assert.equal(h.ctl.setupBusy, "starting", "the card shows the start, not a button");
});

test("Install: Cancel runs nothing; a failure and a closed terminal unlock the card with what happened", { skip: process.platform === "win32" && "POSIX fake tools" }, async (t) => {
  const h = installHost(t, { git: "exit 0", claude: "exit 0" }, {});
  const dir = join(h.d, "CorvinOS");
  vscodeStub.workspace.getConfiguration = () => ({ get: (k) => ({ consoleUrl: "http://127.0.0.1:8765", "install.directory": dir })[k] });
  h.answer(undefined);
  await h.ctl.installCorvinConfirmed();
  assert.deepEqual(h.asked[0].buttons, ["Install"], "Claude Code is there: no second choice");
  assert.equal(h.terminals.length, 0);
  h.answer("Install");
  await h.ctl.installCorvinConfirmed();
  h.terminals[0].exitStatus = { code: 1 };
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal(h.ctl.setupBusy, null);
  assert.match(h.ctl.setup.hint, /The installer stopped with exit code 1\. The terminal says why/);
  h.ctl.setupBusy = null;
  await h.ctl.installCorvinConfirmed();
  h.terminals[1].exitStatus = { code: undefined };
  await new Promise((r) => setTimeout(r, 1800));
  assert.match(h.ctl.setup.hint, /closed before it finished/);
});

test("Start CorvinOS passes the address's port to corvinos-serve and names it when the start fails", { skip: process.platform === "win32" && "POSIX fake tools" }, async (t) => {
  const h = installHost(t, {}, {});
  const argsFile = join(h.d, "args.txt");
  writeFileSync(join(h.bin, "corvinos-serve"), `#!/bin/sh\necho "$@" > '${argsFile}'\nexit 3\n`);
  chmodSync(join(h.bin, "corvinos-serve"), 0o755);
  vscodeStub.workspace.getConfiguration = () => ({ get: (k) => ({ consoleUrl: "http://127.0.0.1:8799" })[k] });
  await h.ctl.startCorvin();
  assert.equal(h.waits.at(-1), 3);
  for (let i = 0; i < 50 && h.ctl.setupBusy === "starting"; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(readFileSync(argsFile, "utf8").trim(), "--no-browser --port 8799");
  assert.equal(h.ctl.setup.hint, "CorvinOS stopped right away (exit code 3). Is port 8799 in use?");
});

test("an init that a dropped connection made stale is not shared: the next init starts a fresh one (no chat stuck at Connecting...)", async () => {
  const ext = loadExtension();
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, { _gen: 0, conn: null });
  let started = 0;
  const releases = [];
  ctl._init = async function () {          // the real _init's shape: drop the connection first (bumps the generation), then wait for the console
    started++;
    const gen = this.dropConnection();
    this._initGen = gen;
    await new Promise((r) => releases.push(r));
    return gen === this._gen ? "connected" : "stale";
  };
  const first = ctl.init();
  ctl.dropConnection();                    // the surface that owned the chat closes while its init is still waiting (full screen switched off)
  const second = ctl.init();               // the left view becomes visible and asks for an init
  assert.equal(started, 2, "a fresh init is started instead of sharing the stale one");
  for (const r of releases) r();
  assert.equal(await first, "stale");
  assert.equal(await second, "connected");
  const third = ctl.init();
  const fourth = ctl.init();
  assert.equal(third, fourth, "two calls while one current init runs still share it");
  for (const r of releases) r();
  await third;
});

// B2 (review 2026-12-14): the sign-in terminal and the status checks had no working directory of their own. On Windows an npm
// `claude.cmd` shim looks `node` up in the CURRENT folder first, and the IDE's current folder is the workspace: a `node.exe` in a cloned
// repository would run. Both now start in the folder of the claude binary, with NoDefaultCurrentDirectoryInExePath set.
test("Sign in and the status check start in claude's own folder, never the workspace, with NoDefaultCurrentDirectoryInExePath", { skip: process.platform === "win32" && "POSIX fake tools" }, async (t) => {
  const h = installHost(t, { claude: "exit 0" }, {});
  h.ctl.watchClaude = () => {};
  await h.ctl.fix("claude_login");
  assert.equal(h.terminals.length, 1);
  assert.equal(h.terminals[0].options.cwd, h.bin, "the login terminal starts in the binary's folder");
  assert.deepEqual(h.terminals[0].options.env, { NoDefaultCurrentDirectoryInExePath: "1" });
  const win = C.loginTerminal("C:\\Users\\John Doe\\AppData\\Roaming\\npm\\claude.cmd", "win32", { ComSpec: "C:\\Windows\\system32\\cmd.exe" });
  assert.equal(win.cwd, "C:\\Users\\John Doe\\AppData\\Roaming\\npm");
  assert.equal(win.env.NoDefaultCurrentDirectoryInExePath, "1");
  // the status check (claude --version, claude auth status) runs for real: the fake claude reports its folder and the variable
  const d = mkdtempSync(join(tmpdir(), "ide-claude-cwd-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const bindir = join(d, "bin");
  mkdirSync(bindir);
  const out = join(d, "seen.txt");
  writeFileSync(join(bindir, "claude"), `#!/bin/sh\necho "$(pwd)|$NoDefaultCurrentDirectoryInExePath" >> '${out}'\necho '{"loggedIn":true}'\n`, { mode: 0o755 });
  const work = join(d, "workspace");
  mkdirSync(work);
  const saved = process.cwd();
  process.chdir(work);
  try { await C.claudeStatus(() => join(bindir, "claude")); } finally { process.chdir(saved); }
  const seen = readFileSync(out, "utf8").trim().split("\n");
  assert.equal(seen.length, 2);
  for (const line of seen) assert.equal(line, `${bindir}|1`);
});

// I5 (review 2026-12-14): the 30-minute safety timer of a FIRST Claude Code install cleared the lock of a SECOND one started later.
test("a finished Claude Code install's 30-minute timer never unlocks a later install", { skip: process.platform === "win32" && "POSIX fake tools" }, async (t) => {
  const h = installHost(t, {}, {});
  h.ctl.watchClaude = () => {};
  const timeouts = [];
  const intervals = [];
  const saved = { setTimeout: global.setTimeout, setInterval: global.setInterval, clearInterval: global.clearInterval };
  global.setTimeout = (f, ms) => { timeouts.push({ f, ms }); return timeouts.length; };
  global.setInterval = (f) => { intervals.push(f); return intervals.length; };
  global.clearInterval = () => {};
  t.after(() => Object.assign(global, saved));
  h.answer("Install");
  await h.ctl.fix("claude_install");
  assert.equal(h.ctl._claudeInstalling, true);
  h.terminals[0].exitStatus = { code: 0 };
  intervals[0]();                                   // the first installer ended: unlocked
  assert.equal(h.ctl._claudeInstalling, false);
  await h.ctl.fix("claude_install");                // a second install starts
  assert.equal(h.terminals.length, 2);
  assert.equal(h.ctl._claudeInstalling, true);
  timeouts.find((x) => x.ms === 30 * 60_000).f(); // the FIRST install's 30-minute timer fires
  assert.equal(h.ctl._claudeInstalling, true, "the second install is still running: its lock stays");
  intervals[0]();                                   // the first watcher, run once more, does not touch it either
  assert.equal(h.ctl._claudeInstalling, true);
});

// B3a (review 2026-12-14): a bare file name went to workspace.findFiles, which follows symbolic links, and its hits were not checked
// against the folder after following links: `id_rsa` found as `repo/l/id_rsa` with `l -> ~/.ssh` was opened (and read by openDiff).
test("B3a: a bare file name found through a link out of the folder is neither opened nor read (resolveFile, openDiff)", async (t) => {
  if (process.platform === "win32") return t.skip("symbolic links");
  const ext = loadExtension();
  const d = mkdtempSync(join(tmpdir(), "ide-link-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  mkdirSync(join(d, "repo", "src"), { recursive: true });
  mkdirSync(join(d, "secret"));
  writeFileSync(join(d, "secret", "id_rsa"), "PRIVATE");
  writeFileSync(join(d, "repo", "src", "limits.py"), "x = 1\n");
  symlinkSync(join(d, "secret"), join(d, "repo", "l"));
  const folder = { name: "repo", uri: UriStub.file(join(d, "repo")) };
  const ctl = resolveHost(ext, [folder], async (u) => { const st = statSync(u.fsPath); return { type: st.isFile() ? 1 : 2, mtime: st.mtimeMs }; });
  const reads = [];
  vscodeStub.workspace.fs.readFile = async (u) => { reads.push(u.fsPath); return readFileSync(u.fsPath); };
  // what findFiles answers for "**/<name>": it follows the link
  vscodeStub.workspace.findFiles = async (glob) => glob === "**/id_rsa" ? [UriStub.file(join(d, "repo", "l", "id_rsa"))]
    : glob === "**/limits.py" ? [UriStub.file(join(d, "repo", "src", "limits.py"))] : [];
  assert.equal(await ctl.resolveFile("id_rsa"), null, "the hit behind the link is not taken");
  const ok = await ctl.resolveFile("limits.py");
  assert.equal(ok && ok.fsPath, join(d, "repo", "src", "limits.py"), "a file inside the folder is still found by its name");
  const opened = [];
  vscodeStub.commands = { executeCommand: async (...a) => { opened.push(a); } };
  vscodeStub.workspace.openTextDocument = async (u) => { opened.push(["open", u]); throw new Error("no editor here"); };
  await ctl.openDiff("id_rsa", "@@ -1 +1 @@\n-OLD\n+PRIVATE\n", false, 1);
  assert.deepEqual(reads, [], "openDiff read nothing behind the link");
  assert.deepEqual(opened, [], "and opened nothing");
});

// B3b: a remote folder has no local realpath; a relative path that runs through a symbolic link is refused there (workspace.fs.stat
// reports the link bit for each part of the path), a plain one still opens.
test("B3b: in a remote folder a relative path through a symbolic link is refused, also when found by its name", async () => {
  const ext = loadExtension();
  const remote = { name: "proj", uri: mkUri("vscode-remote", "/home/me/proj", "ssh-remote+box") };
  const types = { "/home/me/proj/src": 2, "/home/me/proj/src/a.py": 1, "/home/me/proj/l": 2 | 64, "/home/me/proj/l/id_rsa": 1 };
  const ctl = resolveHost(ext, [remote], async (u) => { if (u.path in types) return { type: types[u.path], mtime: 1 }; throw new Error("ENOENT"); });
  const ok = await ctl.resolveFile("src/a.py");
  assert.ok(ok && ok.path === "/home/me/proj/src/a.py", JSON.stringify(ok));
  assert.equal(await ctl.resolveFile("l/id_rsa"), null, "through the link: refused");
  assert.equal(await ctl.resolveFile("/home/me/proj/l/id_rsa"), null, "absolute through the link: refused");
  vscodeStub.workspace.findFiles = async (glob) => glob === "**/id_rsa" ? [remote.uri.with({ path: "/home/me/proj/l/id_rsa" })] : [];
  assert.equal(await ctl.resolveFile("id_rsa"), null, "found by its name through the link: refused");
});

// ---- a folder that just became a project: the views hear about the chat's new project (acceptance run 0.4.0, finding 4) ------------
test("after the chat is connected to the folder's new project, the page gets the new workbench context and settings", async () => {
  const ext = loadExtension();
  const posts = [];
  const ctl = Object.create(ext.ChatController.prototype);
  let attached = null;
  Object.assign(ctl, {
    context: { globalState: { get: (_k, dflt) => dflt } }, sid: "s1", project: { id: "pcu-proj" }, post: (m) => posts.push(m),
    workspaceFolder: () => ({ name: "pcu-proj", path: "/x/pcu-proj" }),
    client: {
      attachProject: async (pid, sid) => { attached = { pid, sid }; },
      chatAttachment: async () => (attached ? { project_id: attached.pid, title: attached.pid } : null),
    },
  });
  await ctl.ensureAttached();
  assert.deepEqual(attached, { pid: "pcu-proj", sid: "s1" });
  const wb = posts.find((m) => m.type === "wbContext");
  assert.ok(wb, "a wbContext message follows the attach");
  assert.deepEqual(wb.attached, { id: "pcu-proj", title: "pcu-proj" });
  const st = posts.find((m) => m.type === "settings");
  assert.ok(st && st.project && st.project.id === "pcu-proj", "the settings name the new project");
  posts.length = 0;
  await ctl.ensureAttached();
  assert.equal(posts.length, 0, "an attach that changed nothing posts nothing");
});

// 0.6.3 first-run journey: the person pressed the button, so no second question stands in the way. The press IS the consent; the row
// names what runs (the exact installer command) and what "Allow" allows.
test("0.6.3: Install Claude Code and Allow edits open no modal dialog; the press starts the installer / sends the console's own confirm", { skip: process.platform === "win32" && "POSIX fake tools" }, async (t) => {
  const h = installHost(t, {}, {});
  h.ctl.watchClaude = () => {};
  const saved = { setTimeout: global.setTimeout, setInterval: global.setInterval, clearInterval: global.clearInterval };
  global.setTimeout = () => 1;                      // the installer's 30-minute timer and exit watcher must not keep the test process alive
  global.setInterval = () => 1;
  global.clearInterval = () => {};
  t.after(() => Object.assign(global, saved));
  await h.ctl.fix("claude_install");
  assert.equal(h.asked.length, 0, "no dialog was asked");
  assert.equal(h.terminals.length, 1, "the installer terminal opened at once");
  const calls = [];
  h.ctl.project = { id: "demo", title: "Demo" };
  h.ctl.client = { api: async (method, path, body) => { calls.push({ method, path, body }); return {}; } };
  await h.ctl.fix("allow_write");
  assert.equal(h.asked.length, 0, "Allow edits asked nothing either");
  assert.deepEqual(calls, [{ method: "PUT", path: "/v1/console/projects/demo/settings", body: { assistant_access: "write", confirm: true } }]);
});


// ---- the wrong-language voice is explained once per language and kind (docs/ADR-0015) --------------------------------------------------

const WRONG = { mime: "audio/mpeg", data: Buffer.from("a"), lang: "de",
  voice: { provider: "say.py:piper", voice: "en_US-lessac-medium", model: "", lastResort: "piper-other-language", skipped: "edge=TimeoutError;piper=no_model", langSource: "answer_text" } };
const RIGHT = { mime: "audio/mpeg", data: Buffer.from("a"), lang: "de", voice: { provider: "say.py:edge", voice: "de-DE-KatjaNeural", model: "", lastResort: "", skipped: "", langSource: "answer_text" } };

test("voice notice: a summary read by a voice of the wrong language is played AND explained, once per language and kind", async () => {
  const ext = loadExtension();
  let heard = WRONG;
  const ctl = freshCtl(ext, { sid: "s1", speaking: false, client: { tts: async () => heard } });
  setConfig({});
  await ctl.speak("Hallo", 1);
  await ctl.speak("Noch einmal", 2);
  assert.equal(ctl.posts.filter((m) => m.type === "audio").length, 2, "the audio is played both times");
  const notices = ctl.posts.filter((m) => m.type === "voiceNotice");
  assert.equal(notices.length, 1, "the explanation comes once");
  assert.equal(notices[0].kind, "other_language_voice");
  assert.match(notices[0].text, /The German answer was read by an offline voice of another language/);
  assert.match(notices[0].text, /the online voice did not answer in time/);
  // another language is another fact
  heard = { ...WRONG, lang: "fr" };
  await ctl.speak("Bonjour", 3);
  assert.equal(ctl.posts.filter((m) => m.type === "voiceNotice").length, 2);
  // a different kind of defect in the same language is told too
  heard = { ...WRONG, voice: { provider: "say.py:openai", voice: "nova", model: "tts-1", lastResort: "", skipped: "openai=model_unavailable_404" } };
  await ctl.speak("Nochmal anders", 4);
  assert.deepEqual(ctl.posts.filter((m) => m.type === "voiceNotice").map((m) => m.kind), ["other_language_voice", "other_language_voice", "accent"]);
});

test("voice notice: a voice that matches says nothing, and a failing check never costs the summary", async () => {
  const ext = loadExtension();
  const ctl = freshCtl(ext, { sid: "s1", speaking: false, client: { tts: async () => RIGHT } });
  setConfig({});
  await ctl.speak("Hallo", 1);
  assert.equal(ctl.posts.filter((m) => m.type === "voiceNotice").length, 0);
  assert.equal(ctl.posts.filter((m) => m.type === "audio").length, 1);
  const ctl2 = freshCtl(ext, { sid: "s1", speaking: false, client: { tts: async () => ({ ...WRONG, voice: { get provider() { throw new Error("boom"); } } }) } });
  await ctl2.speak("Hallo", 1);
  assert.equal(ctl2.posts.filter((m) => m.type === "audio").length, 1, "the audio still plays");
  assert.equal(ctl2.posts.filter((m) => m.type === "info").length, 0, "and no error is shown");
});

// ---- Corvin's own source folder: the chat gets the built-in project by itself (2026-12-18) ---------------------------------------------
test("Corvin's own source folder: the readiness names the built-in Corvin project as the folder's project and no banner is asked for", async () => {
  const ext = loadExtension();
  const d = appWithDocs();                                    // a folder with its own docs/ (the build's)
  mkdirSync(join(d, "core", "console", "corvin_console"), { recursive: true });
  mkdirSync(join(d, "corvin_operator"));
  writeFileSync(join(d, "CLAUDE.md"), "# repo conventions\n");
  const before = digest(join(d, "docs"));
  const keep = vscodeStub.workspace.workspaceFolders;
  vscodeStub.workspace.workspaceFolders = [{ uri: { scheme: "file", fsPath: d }, name: "CorvinOS" }];   // a local folder, whatever an earlier test left in the shared stub
  const make = (projects) => {
    const ctl = Object.create(ext.ChatController.prototype);
    Object.assign(ctl, {
      workspaceFolder: () => ({ name: "CorvinOS", path: d }), realpath: (p) => p,
      client: { api: async () => { throw new Error("no voice"); }, listProjects: async () => projects,
                projectAt: async () => { throw new Error("a source folder is never looked up as a project folder"); } },
    });
    return ctl;
  };
  const ready = await make([{ id: "app", path: "/x/app" }, { id: "corvin", builtin: true, state: "ok", title: "Corvin", kb: true, path: "/kb" }]).computeReadiness();
  assert.equal(ready.proj.id, "corvin", "the folder's project is the built-in one: ensureAttached hangs it on the chat");
  assert.equal(ready.workspace.projectId, "corvin");
  assert.equal(ready.workspace.docsOccupied, false, "the build's docs/ is not a problem to solve");
  assert.equal(ready.workspace.canConvert, false);
  const row = ready.items.find((i) => i.id === "project");
  assert.equal(row.state, "ok");
  assert.equal(row.action, undefined, "nothing to click");
  // the knowledge base is still pending: no project is claimed, and the reason is shown instead of a guess
  const pending = await make([{ id: "corvin", builtin: true, state: "pending", reason: "Corvin's knowledge base is being created" }]).computeReadiness();
  assert.equal(pending.proj, null);
  assert.equal(pending.workspace.projectId, null);
  assert.match(pending.items.find((i) => i.id === "project").detail, /being created/);
  // and the console has none at all
  const none = await make([{ id: "app", path: "/x/app" }]).computeReadiness();
  assert.equal(none.proj, null);
  assert.match(none.items.find((i) => i.id === "project").detail, /no built-in Corvin project/);
  assert.equal(digest(join(d, "docs")), before, "docs/ is untouched");
  assert.ok(!existsSync(join(d, "project.yaml")), "the source folder was not made a project");
  vscodeStub.workspace.workspaceFolders = keep;
});
