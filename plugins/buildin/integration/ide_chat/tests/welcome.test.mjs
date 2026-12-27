// After installing: the welcome chat only on a new installation, and Running opens itself unless the person closed it.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const commands = [];
const Module = require("node:module");
const realLoad = Module._load;
const vscode = { commands: { executeCommand: async (id) => { commands.push(id); } } };
Module._load = function (request, ...rest) { return request === "vscode" ? vscode : realLoad.call(this, request, ...rest); };
const welcome = require("../vscode/src/welcome.js");
Module._load = realLoad;

function state(entries = []) {
  const m = new Map(entries);
  return { get: (k) => m.get(k), update: async (k, v) => (v === undefined ? m.delete(k) : m.set(k, v)), keys: () => [...m.keys()] };
}

test("a new installation gets one large fresh chat beside the side bar; an update never", async () => {
  let opened = 0;
  const ctl = { openInEditor: () => { opened++; }, panel: { reveal: () => {} } };
  const context = { globalState: state() };
  welcome.arm(context, ctl);
  await ctl.welcomeOnce();
  assert.equal(opened, 1);
  assert.ok(commands.includes("workbench.view.extension.corvinos"));
  assert.ok(!commands.includes("workbench.action.closeSidebar"), "the side bar stays");
  const again = {};
  welcome.arm(context, again);
  assert.equal(again.welcomeOnce, undefined);
  const updated = {};
  welcome.arm({ globalState: state([["corvinos.autoSetupNoticeShown", true]]) }, updated);
  assert.equal(updated.welcomeOnce, undefined);
});

test("the side bar order: Windows, Running, Side chat, Chat - the chat open, the others closed or small", () => {
  const views = JSON.parse(readFileSync(join(root, "vscode/package.json"), "utf8")).contributes.views.corvinos.slice(0, 4);
  assert.deepEqual(views.map((v) => v.id), ["corvinos.windows", "corvinos.running", "corvinos.sideChat", "corvinos.chat"]);
  assert.deepEqual(views.map((v) => v.visibility ?? "visible"), ["visible", "collapsed", "collapsed", "visible"]);
  assert.ok(views[3].initialSize > views[0].initialSize);
});

async function runningCase(t, { closed = false, sideBar = true, visible = false } = {}) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  commands.length = 0;
  let tasks = [];
  let onVisibility = () => {};
  const ctl = {
    connState: "connected", client: { api: async () => ({ active: tasks }) },
    surfaces: new Set(sideBar ? [{ visible: true, viewType: "corvinos.chat" }] : []),
    runningView: { visible: () => visible, onVisibility: (fn) => { onVisibility = fn; return { dispose() {} }; } },
  };
  const context = { globalState: state(closed ? [[welcome.KEY_CLOSED, true]] : []) };
  const d = welcome.autoOpenRunning(context, ctl);
  t.after(() => d.dispose());
  const look = async () => { t.mock.timers.tick(10_000); await new Promise((r) => setImmediate(r)); };
  return { context, look, setTasks: (x) => { tasks = x; }, hide: async () => { onVisibility(false); t.mock.timers.tick(300); }, show: () => onVisibility(true) };
}

test("Running opens when a task starts", async (t) => {
  const c = await runningCase(t);
  await c.look();
  assert.equal(commands.length, 0);
  c.setTasks([{}]);
  await c.look();
  await c.look();
  assert.deepEqual(commands, ["corvinos.running.open"]);
});

test("a section the person closed stays closed until they open it", async (t) => {
  const c = await runningCase(t);
  await c.hide();
  assert.equal(c.context.globalState.get(welcome.KEY_CLOSED), true);
  c.setTasks([{}]);
  await c.look();
  assert.equal(commands.length, 0);
  c.show();
  assert.equal(c.context.globalState.get(welcome.KEY_CLOSED), undefined);
});

test("with the side bar away nothing is opened and nothing counts as closed", async (t) => {
  const c = await runningCase(t, { sideBar: false });
  await c.hide();
  c.setTasks([{}]);
  await c.look();
  assert.equal(commands.length, 0);
  assert.equal(c.context.globalState.get(welcome.KEY_CLOSED), undefined);
});
