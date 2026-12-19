// IDE control: the console steers VS Code - only what the setting allows, only below the open folders, and dangerous things only after a yes.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function setup(t, { control = "view", trusted = true, answer = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ide-ctl-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "a.py"), "one\ntwo\nthree\nfour\n");
  writeFileSync(join(dir, "bin.dat"), Buffer.from([1, 0, 2]));
  mkdirSync(join(dir, "sub"));
  const ran = [], asked = [], edits = [], terminals = [], logs = [];
  const Uri = { file: (p) => ({ fsPath: p, scheme: "file" }), joinPath: (b, ...p) => ({ fsPath: join(b.fsPath, ...p), scheme: "file" }) };
  class Position { constructor(l, c) { this.line = l; this.character = c; } }
  class Range { constructor(s, e) { this.start = s; this.end = e; this.isEmpty = false; } }
  const vscode = {
    version: "1.151.1", Uri, Position, Range, FileType: { File: 1, Directory: 2 }, TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    commands: { executeCommand: async (...a) => { ran.push(a); return a[0] === "x.cmd" ? { v: 1 } : undefined; } },
    languages: { getDiagnostics: (u) => (u ? [{ range: new Range(new Position(1, 0), new Position(1, 3)), severity: 0, message: "bad", source: "py" }] : []) },
    workspace: {
      workspaceFolders: [{ uri: Uri.file(dir) }], isTrusted: trusted, textDocuments: [],
      fs: { stat: async (u) => { const s = await stat(u.fsPath); return { type: s.isDirectory() ? 2 : 1, size: s.size }; }, readFile: async (u) => readFile(u.fsPath) },
      openTextDocument: async (u) => { const lines = ["one", "two", "three", "four"]; return { uri: u, lineCount: 4, lineAt: (i) => ({ rangeIncludingLineBreak: { end: new Position(i + 1, 0) } }) }; },
      applyEdit: async (we) => { edits.push(we); return true; },
    },
    WorkspaceEdit: class { constructor() { this.ops = []; } replace(u, r, tx) { this.ops.push([u, r, tx]); } },
    window: {
      activeTextEditor: null, tabGroups: { all: [] },
      showTextDocument: async () => ({ revealRange() {} }),
      createTerminal: () => ({ show() {}, sendText: (c) => terminals.push(c) }),
      showWarningMessage: async (...a) => { asked.push(a); return answer ? a[2] : undefined; },
    },
  };
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (r, ...rest) { return r === "vscode" ? vscode : realLoad.call(this, r, ...rest); };
  let mod;
  try { const f = join(root, "vscode/src/ideactions.js"); delete require.cache[require.resolve(f)]; mod = require(f); } finally { Module._load = realLoad; }
  const grants = new Set();
  const ide = new mod.IdeControl({ control: () => control, ask: mod.makeAsk(grants), log: (l) => logs.push(l), decision: { detach: async () => {}, dock: async () => {} }, browser: { open: async () => ({ opened: true }) } });
  return { ide, dir, ran, asked, edits, terminals, logs, grants };
}
const call = (ide, action, args = {}, id = "r1") => ide.handle({ id, action, args }, "chat1");

test("view mode: looking and arranging work, changing and commands are refused with the reason; off refuses everything", async (t) => {
  const { ide } = setup(t);
  assert.equal((await call(ide, "ide.info")).ok, true);
  assert.deepEqual(ide.actions().filter((a) => /^(edit\.|terminal\.|command\.)/.test(a)), []);
  const r = await call(ide, "terminal.run", { command: "ls" });
  assert.equal(r.ok, false);
  assert.match(r.error, /corvinos\.ide\.control = "ask"/);
  const off = setup(t, { control: "off" });
  assert.deepEqual(off.ide.actions(), []);
  assert.match((await call(off.ide, "ide.info")).error, /switched off/);
});

test("file.read returns lines of a file below the folder; outside the folder, binary files and folders are refused", async (t) => {
  const { ide, dir } = setup(t);
  const r = await call(ide, "file.read", { path: "a.py", startLine: 2, endLine: 3 });
  assert.deepEqual([r.ok, r.result.text, r.result.totalLines, r.result.startLine], [true, "two\nthree", 4, 2]);
  assert.match((await call(ide, "file.read", { path: "../secret.txt" })).error, /outside the open folders/);
  assert.match((await call(ide, "file.read", { path: join(dir, "..", "x") })).error, /outside the open folders/);
  assert.match((await call(ide, "file.read", { path: "bin.dat" })).error, /binary/);
  assert.match((await call(ide, "file.read", { path: "sub" })).error, /folder/);
  assert.match((await call(ide, "file.read", { path: "missing.py" })).error, /does not exist/);
  assert.equal((await call(ide, "file.read", { path: join(dir, "a.py") })).ok, true, "an absolute path below the folder is fine");
});

test("layout actions: open a file at a line, show a view, move the Decision panel, open the browser view; bad input is said", async (t) => {
  const { ide, ran } = setup(t);
  assert.equal((await call(ide, "file.open", { path: "a.py", line: 3 })).result.line, 3);
  assert.equal((await call(ide, "view.show", { view: "git" })).ok, true);
  assert.deepEqual(ran.at(-1), ["workbench.view.scm"]);
  assert.match((await call(ide, "view.show", { view: "rm -rf" })).error, /one of/);
  assert.equal((await call(ide, "decision.layout", { to: "window" })).ok, true);
  assert.equal((await call(ide, "browser.watch")).result.opened, true);
  assert.match((await call(ide, "file.open", { path: "a.py", line: -1 })).error, /whole number/);
  assert.match((await call(ide, "no.such")).error, /unknown action/);
  assert.match((await ide.handle({ action: "ide.info" })).error, /no id/);
});

test("ask mode: a text change and a command are asked first; a decline changes nothing; a danger is asked every time", async (t) => {
  const { ide, asked, edits, terminals } = setup(t, { control: "ask", answer: false });
  const no = await call(ide, "edit.replace", { path: "a.py", startLine: 2, endLine: 2, text: "TWO" });
  assert.match(no.error, /declined/);
  assert.equal(edits.length, 0);
  assert.match(asked[0][0], /Replace lines 2-2 of a\.py/);
  const yes = setup(t, { control: "ask", answer: true });
  assert.equal((await call(yes.ide, "edit.replace", { path: "a.py", startLine: 2, endLine: 2, text: "TWO" })).ok, true);
  assert.equal(yes.edits.length, 1);
  assert.equal((await call(yes.ide, "terminal.run", { command: "echo hi" })).ok, true);
  assert.equal((await call(yes.ide, "terminal.run", { command: "echo again" })).ok, true);
  assert.equal(yes.asked.length, 3, "one question per danger, never remembered");
  assert.deepEqual(yes.terminals, ["echo hi", "echo again"]);
  assert.equal(terminals.length, 0);
});

test("allow for this chat grants a text change for that chat only, never a command", async (t) => {
  const s = setup(t, { control: "ask" });
  s.ide.ask = async (tier, text, key) => { if (tier === "change" && s.grants.has(key)) return true; s.asked.push([tier]); if (tier === "change") s.grants.add(key); return true; };
  await call(s.ide, "edit.replace", { path: "a.py", startLine: 1, endLine: 1, text: "x" });
  await call(s.ide, "edit.replace", { path: "a.py", startLine: 1, endLine: 1, text: "y" });
  await call(s.ide, "command.run", { id: "x.cmd" });
  await call(s.ide, "command.run", { id: "x.cmd" });
  assert.deepEqual(s.asked.map((a) => a[0]), ["change", "danger", "danger"]);
});

test("makeAsk: the change prompt offers 'for this chat', the danger prompt does not", async (t) => {
  const s = setup(t, { control: "ask" });
  await call(s.ide, "edit.replace", { path: "a.py", startLine: 1, endLine: 1, text: "x" });
  await call(s.ide, "command.run", { id: "x.cmd" });
  assert.deepEqual(s.asked[0].slice(2), ["Allow once", "Allow for this chat"]);
  assert.deepEqual(s.asked[1].slice(2), ["Allow once"]);
  assert.ok(s.grants.has("chat1") === false, "picking 'Allow once' grants nothing");
});

test("command.run refuses commands that end the session or delete, and changes in an untrusted workspace are refused before any question", async (t) => {
  const s = setup(t, { control: "ask" });
  for (const id of ["workbench.action.quit", "workbench.action.terminal.sendSequence", "git.push", "explorer.delete", "workbench.extensions.uninstall"]) {
    assert.match((await call(s.ide, "command.run", { id })).error, /not available to the console/, id);
  }
  assert.match((await call(s.ide, "command.run", { id: "bad id;rm" })).error, /not a command id/);
  assert.equal(s.asked.length, 0, "a forbidden command is not even asked");
  const u = setup(t, { control: "ask", trusted: false });
  assert.match((await call(u.ide, "terminal.run", { command: "ls" })).error, /not trusted/);
  assert.equal(u.asked.length, 0);
});

test("diagnostics and edit limits; every call is logged", async (t) => {
  const s = setup(t, { control: "ask" });
  const d = await call(s.ide, "diagnostics", { path: "a.py" });
  assert.deepEqual(d.result.diagnostics.map((x) => [x.path, x.line, x.severity]), [["a.py", 2, "error"]]);
  assert.match((await call(s.ide, "edit.replace", { path: "a.py", startLine: 3, endLine: 2, text: "" })).error, /endLine >= startLine/);
  assert.match((await call(s.ide, "edit.replace", { path: "a.py", startLine: 1, endLine: 99, text: "" })).error, /lines of the file/);
  assert.ok(s.logs.some((l) => l.startsWith("ok   diagnostics")) && s.logs.some((l) => l.startsWith("FAIL")));
});

// ── the socket side: hello, request, result ─────────────────────────────────────────────────────────────────────────
test("ChatConnection says hello with the allowed actions on open and answers an ide request with ide_result; other events pass through", async (t) => {
  const { pathToFileURL } = await import("node:url");
  const { ChatConnection } = await import(pathToFileURL(join(root, "shared/client/corvin-client.mjs")).href);
  const sent = [], events = [];
  const handlers = {};
  const ws = { readyState: 1, send: (s) => sent.push(JSON.parse(s)), on() {} };
  const client = { cookie: "c", openSocket: (_sid, h) => { Object.assign(handlers, h); return ws; } };
  const seen = [];
  const conn = new ChatConnection(client, "abcdefgh12", { onEvent: (e) => events.push(e), ide: { host: "vscode", actions: () => ["ide.info"], handle: async (req, key) => { seen.push([req.action, key]); return { id: req.id, ok: true, result: { x: 1 } }; } } });
  await conn.start();
  handlers.onOpen();
  clearInterval(conn._ping);
  assert.deepEqual(sent[0], { type: "ide_hello", host: "vscode", actions: ["ide.info"] });
  handlers.onEvent({ type: "ide", id: "q1", action: "ide.info", args: {} });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent.at(-1), { type: "ide_result", id: "q1", ok: true, result: { x: 1 } });
  assert.deepEqual(seen, [["ide.info", "abcdefgh12"]]);
  handlers.onEvent({ type: "delta", text: "hi" });
  assert.deepEqual(events.map((e) => e.type), ["delta"], "the ide request never reaches the chat view");
  const plain = new ChatConnection(client, "abcdefgh12", {});
  await plain.start(); handlers.onOpen(); clearInterval(plain._ping);
  assert.equal(sent.some((m, i) => i > 1 && m.type === "ide_hello"), false, "no hello without ide support");
});

test("the manifest has the setting, off | view | ask, default view", () => {
  const pkg = JSON.parse(require("node:fs").readFileSync(join(root, "vscode/package.json"), "utf8"));
  const p = pkg.contributes.configuration.properties["corvinos.ide.control"];
  assert.deepEqual([p.enum, p.default], [["off", "view", "ask"], "view"]);
});
