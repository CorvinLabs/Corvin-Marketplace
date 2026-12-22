// The host side of two things: where the chat stands (the right side bar, always, unless the person chose otherwise) and what the CorvinTV tab
// asks of VS Code (pick, save, delete, the studio). The real ChatController with the editor API as a model (tests/support/fake-vscode.cjs).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { makeVscode, Uri } = require("./support/fake-vscode.cjs");
const pkg = JSON.parse(readFileSync(join(root, "vscode/package.json"), "utf8"));
const DEFAULT = pkg.contributes.configuration.properties?.["corvinos.chat.location"]?.default
  ?? [pkg.contributes.configuration].flat().map((c) => c.properties["corvinos.chat.location"]).find(Boolean).default;

function host(t, conf = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tv-host-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { vscode } = makeVscode({ folders: [dir] });
  const ran = [];
  vscode.commands.executeCommand = async (cmd, ...a) => { ran.push([cmd, ...a]); };
  vscode.workspace.getConfiguration = () => ({ get: (k) => conf[k] ?? (k === "chat.location" ? DEFAULT : undefined), update: async (k, v) => { conf[k] = v; } });
  vscode.workspace.fs.writeFile = async (u, d) => writeFileSync(u.fsPath, d);
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscode : realLoad.call(this, request, ...rest); };
  let ext;
  try { delete require.cache[require.resolve(join(root, "vscode/src/extension.js"))]; ext = require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
  const posts = [];
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, { post: (m) => posts.push(m), sid: "s1", surfaces: new Set(), view: null });
  return { ext, ctl, posts, ran, conf, vscode, dir };
}

test("the manifest puts the chat with the Windows menu (ADR-0036): chat on top, menu folded under it; the right view only when chosen; the icon always there (ADR-0022)", () => {
  assert.equal(DEFAULT, "left");
  assert.ok(pkg.contributes.views.corvinosRight.some((v) => v.id === "corvinos.chatRight" && v.when === "config.corvinos.chat.location == 'right'"), "the chat exists once");
  // Windows on top, the chat under it - each an ordinary section that folds by its header (0.6.73)
  assert.deepEqual(pkg.contributes.views.corvinos.slice(0, 2).map((v) => v.id), ["corvinos.windows", "corvinos.chat"]);
  assert.equal(pkg.contributes.views.corvinos.find((v) => v.id === "corvinos.windows").visibility, undefined, "the menu starts open");
  assert.equal(pkg.contributes.views.corvinos.find((v) => v.id === "corvinos.chat").visibility, "visible");
  assert.ok(!pkg.contributes.views.corvinosRight.some((v) => v.id === "corvinos.decision"), "the Decision panel no longer stands with the chat (ADR-0033)");
  const left = pkg.contributes.views.corvinos;
  // the "Windows" list has no `when`: the container always has a visible view, so VS Code always shows its icon
  assert.ok(left.some((v) => v.id === "corvinos.windows" && !v.when), "the Windows list keeps the icon in the activity bar");
  assert.equal(left.find((v) => v.id === "corvinos.chat").when, "config.corvinos.chat.location == 'left'", "the left chat only with that choice");
  for (const id of ["corvinos.sideChat", ...[1, 2, 3, 4, 5, 6].map((i) => `corvinos.surface.${i}`)]) {
    assert.ok(left.some((v) => v.id === id), `${id} hangs under the CorvinOS icon`);
    assert.ok(!pkg.contributes.views.corvinosRight.some((v) => v.id === id), `${id} is not also on the right`);
  }
});

test("the chat opens with the Windows menu without a choice; a chosen place is kept; choosing a place makes its view exist first", async (t) => {
  const a = host(t, { "chat.location": "left" });
  a.vscode.commands.executeCommand = async (cmd) => { a.ran.push([cmd]); a.ctl.surfaces.add((a.ctl.view = { viewType: "corvinos.chat" })); };
  await a.ctl.showChat();
  assert.deepEqual(a.ran.map((r) => r[0]), ["corvinos.chat.focus"]);
  const r = host(t, { "chat.location": "right" });
  await r.ctl.showChat();
  assert.deepEqual(r.ran.map((x) => x[0]), ["corvinos.chatRight.focus"], "a chosen right place is kept");
  const b = host(t, { "chat.location": "right" });
  b.vscode.commands.executeCommand = async (cmd) => { b.ran.push([cmd, b.conf["chat.location"]]); if (b.ran.length === 2) b.ctl.surfaces.add((b.ctl.view = { viewType: "corvinos.chat" })); };
  await b.ctl.showChat("left");
  assert.deepEqual(b.ran, [["corvinos.chat.focus", "left"], ["corvinos.chat.focus", "left"]], "the setting first, then the focus until the view is there");
});

test("the first time a folder is opened the chat is shown at its place, once, without taking the keyboard", async (t) => {
  const a = host(t);
  const mem = new Map();
  const context = { workspaceState: { get: (k) => mem.get(k), update: async (k, v) => { mem.set(k, v); } } };
  assert.equal(await a.ext.showRightOnce(context), true);
  assert.equal(await a.ext.showRightOnce(context), false);
  assert.deepEqual(a.ran, [["corvinos.chat.open", { preserveFocus: true }]], "the default place: with the Windows menu");
  const r = host(t, { "chat.location": "right" });
  assert.equal(await r.ext.showRightOnce({ workspaceState: { get: () => undefined, update: async () => {} } }), true);
  assert.deepEqual(r.ran, [["corvinos.chatRight.open", { preserveFocus: true }]]);
  const b = host(t, { "chat.location": "editor" });
  assert.equal(await b.ext.showRightOnce({ workspaceState: { get: () => undefined, update: async () => {} } }), false);
  assert.deepEqual(b.ran, []);
});

test("a chat that VS Code keeps hidden is brought back to the right bar; a visible chat, another place or the off switch leave it alone", async (t) => {
  const a = host(t, { "chat.location": "right" });
  assert.equal(await a.ctl.revealRightIfMissing(), true);
  assert.deepEqual(a.ran, [["corvinos.chatRight.open", { preserveFocus: true }]], "shown again, without taking the keyboard");
  const l = host(t);
  assert.equal(await l.ctl.revealRightIfMissing(), true);
  assert.deepEqual(l.ran, [["corvinos.chat.open", { preserveFocus: true }]], "the default place: the view with the Windows menu");
  const b = host(t, { "chat.location": "right" });
  b.ctl.surfaces.add({ viewType: "corvinos.chatRight", visible: true });
  assert.equal(await b.ctl.revealRightIfMissing(), false);
  const c = host(t, { "chat.location": "right" });
  c.ctl.surfaces.add({ viewType: "corvinos.chatRight", visible: false });
  assert.equal(await c.ctl.revealRightIfMissing(), true, "resolved once, hidden since: still brought back");
  const d = host(t, { "chat.location": "editor" });
  assert.equal(await d.ctl.revealRightIfMissing(), false);
  const e = host(t, { "chat.revealOnStart": false });
  assert.equal(await e.ctl.revealRightIfMissing(), false);
  assert.deepEqual([b.ran, d.ran, e.ran], [[], [], []]);
  assert.equal(pkg.contributes.configuration.properties["corvinos.chat.revealOnStart"].default, true);
});

test("an earlier 'right' choice that lands on the left (side bar on the right) is moved once to the Windows menu, with Undo; nothing else is touched (ADR-0036 amendment 2)", async (t) => {
  const setup = (userChat, sideBar) => {
    const h = host(t);
    const user = { "chat.location": userChat };
    const wb = { "sideBar.location": sideBar };
    h.wb = wb;
    h.vscode.workspace.getConfiguration = (section) => section === "workbench"
      ? { get: (k) => wb[k], inspect: (k) => ({ globalValue: wb[k] }), update: async (k, v) => { wb[k] = v; } }
      : { get: (k) => user[k] ?? (k === "chat.location" ? DEFAULT : undefined), inspect: (k) => ({ defaultValue: DEFAULT, globalValue: user[k] }), update: async (k, v) => { user[k] = v; } };
    const mem = new Map();
    const context = { globalState: { get: (k) => mem.get(k), update: async (k, v) => { mem.set(k, v); } } };
    h.shown = [];
    h.ctl.showChat = async (w) => { h.shown.push(w); };
    h.notices = [];
    h.vscode.window.showInformationMessage = async (msg, ...items) => { h.notices.push([msg, items]); return h.pick; };
    return { h, user, context };
  };
  // the operator's case: "right" written by an earlier choice, VS Code's side bar on the right -> moved once, the chat shown with the menu
  const a = setup("right", "right");
  assert.equal(await a.h.ext.migrateChatPlace(a.context, a.h.ctl), "moved");
  assert.equal(a.user["chat.location"], "left");
  assert.deepEqual(a.h.shown, ["left"]);
  assert.deepEqual(a.h.notices[0][1], ["Undo"], "the person is told, with Undo");
  assert.ok(a.h.ran.some((r) => r[0] === "workbench.action.closeAuxiliaryBar"), "the left bar that held only the chat is closed");
  assert.equal(a.h.wb["secondarySideBar.defaultVisibility"], "hidden", "and kept closed");
  a.user["chat.location"] = "right";            // the person took it back (Undo) - never moved again
  assert.equal(await a.h.ext.migrateChatPlace(a.context, a.h.ctl), null);
  assert.equal(a.user["chat.location"], "right");
  // Undo puts it back and shows it there
  const u = setup("right", "right");
  u.h.pick = "Undo";
  await u.h.ext.migrateChatPlace(u.context, u.h.ctl);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(u.user["chat.location"], "right");
  assert.deepEqual(u.h.shown, ["left", "right"]);
  assert.equal(u.h.wb["secondarySideBar.defaultVisibility"], undefined, "Undo restores VS Code's own setting too");
  // "right" that really is on the right (side bar on the left), no explicit choice, or the editor: untouched
  for (const [chat, side] of [["right", "left"], ["right", undefined], [undefined, "right"], ["editor", "right"]]) {
    const n = setup(chat, side);
    assert.equal(await n.h.ext.migrateChatPlace(n.context, n.h.ctl), null, `${chat}/${side}`);
    assert.equal(n.user["chat.location"], chat);
    assert.deepEqual(n.h.notices, []);
    assert.equal(n.h.wb["secondarySideBar.defaultVisibility"], undefined, "VS Code's settings untouched");
  }
});

test("attachments of a video: the picked folder comes back as one source; a cancelled dialog answers too", async (t) => {
  const h = host(t);
  mkdirSync(join(h.dir, "app"));
  writeFileSync(join(h.dir, "app", "a.js"), "const a = 1;");
  h.vscode.window.showOpenDialog = async () => [Uri.file(join(h.dir, "app"))];
  await h.ctl.onMessage({ type: "videoAttachPick", kind: "folder", room: 4 });
  assert.deepEqual(h.posts.at(-1).sources.map((s) => [s.name, s.files]), [["app/", 1]]);
  h.vscode.window.showOpenDialog = async () => undefined;
  await h.ctl.onMessage({ type: "videoAttachPick", kind: "files", room: 4 });
  assert.equal(h.posts.at(-1).type, "videoAttached", "the tab stops saying Reading...");
  assert.deepEqual(h.posts.at(-1).sources, []);
  await h.ctl.onMessage({ type: "videoAttachData", files: [{ name: "\u00fc.md", b64: Buffer.from("hallo").toString("base64") }], room: 4 });
  assert.deepEqual(h.posts.at(-1).sources.map((s) => [s.name, s.text]), [["\u00fc.md", "hallo"]]);
});

test("save writes the file where the person said; delete asks first and only then deletes", async (t) => {
  const h = host(t);
  const gone = [];
  h.ctl.client = { videoFile: async () => ({ data: new Uint8Array([1, 2, 3]), mime: "video/mp4" }), deleteVideo: async (id) => { gone.push(id); } };
  let offered;
  h.vscode.window.showSaveDialog = async (o) => { offered = o.defaultUri.fsPath; return Uri.file(join(h.dir, "out.mp4")); };
  await h.ctl.onMessage({ type: "videoSave", jobId: "job_00000001", title: 'A: "tour" / of <x>?' });
  assert.deepEqual([...readFileSync(join(h.dir, "out.mp4"))], [1, 2, 3]);
  assert.match(h.posts.at(-1).message, /Saved out\.mp4/);
  assert.ok(!/[<>:"/\\|?*]/.test(offered.split(/[\\/]/).at(-1)), `a name Windows accepts: ${offered}`);
  h.vscode.window.showWarningMessage = async () => undefined;
  await h.ctl.onMessage({ type: "videoDelete", jobId: "job_00000001", title: "x" });
  assert.deepEqual(gone, []);
  h.vscode.window.showWarningMessage = async () => "Delete";
  await h.ctl.onMessage({ type: "videoDelete", jobId: "job_00000001", title: "x" });
  assert.deepEqual(gone, ["job_00000001"]);
  assert.deepEqual(h.posts.at(-1), { type: "videoDeleted", jobId: "job_00000001" });
});

test("a view that is not live gets an answer at once; what was said while the chat moved reaches the new view", async (t) => {
  const h = host(t);
  mkdirSync(join(h.dir, "media"));
  writeFileSync(join(h.dir, "media", "chat.html"), "<html></html>");
  Object.assign(h.ctl, { context: { extensionPath: h.dir }, tasks: { start() {}, stop() {} }, player: { stop() {} }, recorder: { dispose() {} } });
  const surface = () => {
    const s = { got: [], visible: true, onDidChangeVisibility() {}, onDidDispose() {} };
    s.webview = { postMessage: (m) => { s.got.push(m); }, onDidReceiveMessage: (f) => { s.say = f; } };
    return s;
  };
  const [live, other] = [surface(), surface()];
  h.ctl.adopt(live);
  h.ctl.adopt(other);
  other.say({ type: "api", id: "w1", method: "GET", path: "/v1/console/projects" });
  other.say({ type: "videoMedia", id: "vm1", jobId: "job_00000001" });
  assert.deepEqual(other.got.map((m) => [m.type, m.id, m.ok]), [["apiResult", "w1", false], ["videoResult", "vm1", false]]);
  h.ctl._undelivered = { type: "transcript", text: "hello", autoSend: true };
  h.ctl.takeOver(other);
  assert.ok(live.got.some((m) => m.type === "moved"));
  assert.deepEqual(h.posts.filter((m) => m.type === "transcript"), [{ type: "transcript", text: "hello", autoSend: false }]);
  assert.equal(h.ctl._undelivered, null);
});
