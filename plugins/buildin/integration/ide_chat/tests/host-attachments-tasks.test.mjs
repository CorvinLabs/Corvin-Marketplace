// The VS Code host's file reading (attachments.js) and task watching (tasks.js), against the real file system and a fake console client.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
  await new Promise((r) => setImmediate(r));
  assert.equal(release.length, 1, "the newest waiting request runs next");
  release.shift()();
  await first;
  const audio = posts.filter((m) => m.type === "audio");
  assert.deepEqual(audio.map((m) => [m.id, Buffer.from(m.base64, "base64").toString()]), [[1, "one"], [3, "three"]]);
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
