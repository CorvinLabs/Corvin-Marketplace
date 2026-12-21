// Autonomous IDE control (ADR-2369 + Amendment 1): the levels lift only what they name, only when the person armed them for THIS chat, only
// for turns written in this window - and the absolute bounds hold on every level, refused without a question. The real VS Code proof is
// vscode/test/autonomy-suite.js; this file pins the decision table with a stand-in host.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

const WINDOWS = {
  "w-vetted": { plugin_id: "w-vetted", title: "Vetted", origin: "vetted", content: { kind: "spec" },
    actions: [{ id: "ask", kind: "chat_prompt", label: "Ask Corvin" }, { id: "archive", kind: "none", label: "Archive" },
      { id: "refresh", kind: "none", label: "Refresh", safe: true }, { id: "go", kind: "none", label: "Rate this answer", safe: true }] },
  "w-imported": { plugin_id: "w-imported", title: "Imported", origin: "community", content: { kind: "spec" },
    actions: [{ id: "ask", kind: "chat_prompt", label: "Ask" }] },
  "w-frame": { plugin_id: "w-frame", title: "Frame", origin: "vetted", content: { kind: "frame" }, actions: [] },
};
const ELEMENTS = [
  { type: "field", id: "topic", label: "Topic", input: "text", max_length: 200, controllable: true },
  { type: "field", id: "token", label: "Token", input: "text", max_length: 200, controllable: true, sensitive: true },
  { type: "tool", id: "board", label: "Sketch", controllable: true, ops: [{ op: "get" }, { op: "clear" }] },
  { type: "button", action: "ask", label: "Ask Corvin", controllable: true },
  { type: "button", action: "archive", label: "Archive", controllable: true },
  { type: "button", action: "refresh", label: "Refresh", controllable: true },
  { type: "button", action: "go", label: "Go", controllable: true },
  { type: "button", action: "send_feedback", label: "Send", controllable: true },
  { type: "button", action: "accept_license", label: "OK", controllable: true },
];

function setup(t, { level = "press", trusted = true, realAsk = null } = {}) {
  let clock = 1_000_000;
  const asked = [], done = [], reports = [], dialogs = [];
  // realAsk: VS Code's own question through the REAL makeAsk; the person picks `realAsk(buttons)` ("Allow once" / "Allow for this chat")
  const vscode = { workspace: { isTrusted: trusted, workspaceFolders: [] }, commands: { executeCommand: async () => {} },
    window: { showWarningMessage: async (title, opts, ...buttons) => { dialogs.push({ title, buttons }); return realAsk ? realAsk(buttons) : undefined; } } };
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (r, ...rest) { return r === "vscode" ? vscode : realLoad.call(this, r, ...rest); };
  let ia, au;
  try {
    for (const f of ["vscode/src/ideactions.js", "vscode/src/autonomy.js"]) delete require.cache[require.resolve(join(root, f))];
    ia = require(join(root, "vscode/src/ideactions.js"));
    au = require(join(root, "vscode/src/autonomy.js"));
  } finally { Module._load = realLoad; }
  const host = {
    windows: new Map(Object.entries(WINDOWS)),
    async controlRead(p) { return { plugin: p, elements: ELEMENTS }; },
    async controlPlan(p, op, a) {
      const w = this.windows.get(p);
      if (!w) throw new Error(`no plugin window ${p}`);
      const name = op === "press" ? a.action : a.element;
      const el = ELEMENTS.find((e) => (op === "press" ? e.type === "button" && e.action === name : e.id === name));
      if (!el) throw new Error(`no element ${name}`);
      return { w, el, snap: { elements: ELEMENTS } };
    },
    async control(p, op, a) { done.push([p, op, a.element || a.action]); return { ok: true }; },
  };
  const state = { level };
  const timers = [];
  const autonomy = new au.Autonomy({ level: () => state.level, now: () => clock, report: (m) => reports.push(m),
    setTimer: (fn, ms) => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  const ask = realAsk ? ia.makeAsk(new Set()) : async (tier, text) => { asked.push({ tier, text }); return true; };
  const ide = new ia.IdeControl({ control: () => "ask", ask, surfaces: host, autonomy, now: () => clock });
  const call = (action, args, origin = "this_window", chat = "c1") => ide.handle({ id: `r${Math.random()}`, action, args }, chat, { origin });
  return { ide, autonomy, call, asked, done, reports, state, dialogs, tick: (ms) => { clock += ms; }, timers };
}

test("off: arming is impossible and every change is asked", async (t) => {
  const s = setup(t, { level: "off" });
  assert.throws(() => s.autonomy.arm("c1", 15), /Autonomous control is off/);
  const r = await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" });
  assert.equal(r.ok, true); assert.equal(r.mode, "asked"); assert.equal(s.asked.length, 1);
});

test("fill: a field and a tool change run without a question in any window; a press and a sensitive field are still asked", async (t) => {
  const s = setup(t, { level: "fill" });
  s.autonomy.arm("c1", 15);
  assert.deepEqual(s.reports[0], { event: "armed", level: "fill", minutes: 15 });
  for (const plugin of ["w-vetted", "w-imported"]) {
    const r = await s.call("surface.fill", { plugin, element: "topic", value: "x", rev: "r" });
    assert.equal(r.mode, "autonomous", plugin); assert.equal(r.ok, true);
  }
  assert.equal((await s.call("surface.tool", { plugin: "w-imported", element: "board", op: "clear", rev: "r" })).mode, "autonomous");
  assert.equal(s.asked.length, 0);
  assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "token", value: "k", rev: "r" })).mode, "asked");
  assert.equal((await s.call("surface.press", { plugin: "w-vetted", action: "ask", rev: "r" })).mode, "asked");
  assert.equal(s.asked.length, 2);
});

test("press: only chat_prompt or safe actions in builtin/vetted windows run unasked; imported windows and other actions are asked", async (t) => {
  const s = setup(t, { level: "press" });
  s.autonomy.arm("c1", 60);
  assert.equal((await s.call("surface.press", { plugin: "w-vetted", action: "ask", rev: "r" })).mode, "autonomous");
  assert.equal((await s.call("surface.press", { plugin: "w-vetted", action: "refresh", rev: "r" })).mode, "autonomous");
  assert.equal(s.asked.length, 0);
  assert.equal((await s.call("surface.press", { plugin: "w-vetted", action: "archive", rev: "r" })).mode, "asked", "not declared safe");
  assert.equal((await s.call("surface.press", { plugin: "w-imported", action: "ask", rev: "r" })).mode, "asked", "an imported window");
  assert.equal(s.asked.length, 2);
});

test("absolute bounds on the highest level: chat send and rating refused WITHOUT a question, recorded with their code", async (t) => {
  const s = setup(t, { level: "press" });
  s.autonomy.arm("c1", 60);
  const cases = [
    ["surface.press", { plugin: "corvinos.chat", action: "send", rev: "r" }, "chat_send"],
    ["surface.fill", { plugin: "chat", element: "input", value: "hi", rev: "r" }, "chat_send"],
    ["command.run", { id: "corvinos.chat.send" }, "chat_send"],
    ["command.run", { id: "workbench.action.chat.submit" }, "chat_send"],
    ["command.run", { id: "inlineChat.accept" }, "chat_send"],
    ["surface.press", { plugin: "w-vetted", action: "rate", rev: "r" }, "rating"],
    ["surface.press", { plugin: "w-vetted", action: "send_feedback", rev: "r" }, "rating"],
    ["surface.press", { plugin: "w-vetted", action: "go", rev: "r" }, "rating"],                 // the declared LABEL names a rating
    ["surface.press", { plugin: "w-vetted", action: "accept_license", rev: "r" }, "consent"],
    ["surface.read", { plugin: "w-frame" }, "frame"],
    ["command.run", { id: "workbench.extensions.installExtension" }, "forbidden_command"],
  ];
  for (const [action, args, bound] of cases) {
    const r = await s.call(action, args);
    assert.equal(r.ok, false, `${action} ${JSON.stringify(args)}`);
    assert.equal(r.mode, "refused", `${action} ${JSON.stringify(args)} -> ${JSON.stringify(r)}`);
    assert.equal(r.bound, bound, `${action} ${JSON.stringify(args)}`);
  }
  assert.equal(s.asked.length, 0, "no bound reached a question");
  assert.equal(s.done.length, 0, "nothing ran");
});

test("bounds hold unarmed too, and the words are whole words ('operate' is no rating)", async (t) => {
  const s = setup(t, { level: "off" });
  assert.equal((await s.call("surface.press", { plugin: "w-vetted", action: "rate", rev: "r" })).bound, "rating");
  assert.equal((await s.call("command.run", { id: "corvinos.chat.send" })).bound, "chat_send");
  const r = await s.call("command.run", { id: "editor.action.operateOnSelection" });
  assert.equal(r.mode, "asked", "a command is asked, never autonomous - and 'operate' is not 'rate'");
});

test("danger, file edits and foreign turns stay asked on the highest level", async (t) => {
  const s = setup(t, { level: "press" });
  s.autonomy.arm("c1", 60);
  assert.equal((await s.call("terminal.run", { command: "ls" })).mode, "asked");
  assert.equal((await s.call("command.run", { id: "editor.action.formatDocument" })).mode, "asked");
  assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" }, "other")).mode, "asked", "a turn from elsewhere");
  assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" }, "this_window", "c2")).mode, "asked", "another chat");
});

test("expiry, Stop, a setting change and the breaker end it; nothing persists", async (t) => {
  const s = setup(t, { level: "fill" });
  s.autonomy.arm("c1", 15);
  s.tick(15 * 60_000);
  assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" })).mode, "asked", "expired");
  assert.equal(s.reports.at(-1).reason, "expiry");
  s.autonomy.arm("c1", 15);
  s.autonomy.disarm("stop");
  assert.equal(s.reports.at(-1).reason, "stop");
  s.autonomy.arm("c1", 15);
  for (let i = 0; i < 3; i++) await s.call("surface.press", { plugin: "w-vetted", action: "rate", rev: "r" });
  assert.equal(s.autonomy.state().armed, false);
  assert.equal(s.reports.at(-1).reason, "breaker");
  assert.throws(() => s.autonomy.arm("c1", 481), /1 to 480/);
});

test("rate limit: more than 30 autonomous actions a minute are asked", async (t) => {
  const s = setup(t, { level: "fill" });
  s.autonomy.arm("c1", 60);
  for (let i = 0; i < 30; i++) assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" })).mode, "autonomous");
  assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" })).mode, "asked");
  s.tick(61_000);
  assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" })).mode, "autonomous");
});

test("an untrusted workspace refuses changes before any level is consulted", async (t) => {
  const s = setup(t, { level: "press", trusted: false });
  s.autonomy.arm("c1", 15);
  const r = await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" });
  assert.equal(r.ok, false); assert.match(r.error, /not trusted/); assert.equal(s.done.length, 0);
});

// ---- review 2026-12-21 findings, through the REAL question (makeAsk) where it matters
test("finding 1: 'Allow for this chat' on a window never covers its sensitive field - asked every time, no grant offered", async (t) => {
  const s = setup(t, { level: "off", realAsk: (buttons) => buttons[buttons.length - 1] });     // always the widest answer offered
  assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" })).ok, true);
  assert.deepEqual(s.dialogs[0].buttons, ["Allow once", "Allow for this chat"], "a vetted window's normal field may be granted");
  assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "y", rev: "r" })).ok, true);
  assert.equal(s.dialogs.length, 1, "granted: the next normal fill is not asked");
  for (let i = 0; i < 2; i++) assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "token", value: "k", rev: "r" })).ok, true);
  assert.equal(s.dialogs.length, 3, "the sensitive field is asked each time despite the grant");
  assert.deepEqual(s.dialogs[2].buttons, ["Allow once"], "and never offers a grant");
});

test("finding 5: nothing runs unasked while a question is open", async (t) => {
  let release;
  const s = setup(t, { level: "fill", realAsk: () => new Promise((r) => { release = () => r("Allow once"); }) });
  s.autonomy.arm("c1", 15);
  const pending = s.call("surface.fill", { plugin: "w-vetted", element: "token", value: "k", rev: "r" });     // asked (sensitive): open
  await new Promise((r) => setImmediate(r));
  const r = await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" });
  assert.equal(r.ok, false); assert.match(r.error, /another question is still open/);
  release();
  assert.equal((await pending).ok, true);
  assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" })).mode, "autonomous");
});

test("finding 7: successes in between do not reset the breaker - three problems within 10 minutes disarm", async (t) => {
  const s = setup(t, { level: "press" });
  s.autonomy.arm("c1", 60);
  for (let i = 0; i < 2; i++) {
    await s.call("surface.press", { plugin: "w-vetted", action: "rate", rev: "r" });
    assert.equal((await s.call("surface.fill", { plugin: "w-vetted", element: "topic", value: "x", rev: "r" })).mode, "autonomous");
  }
  assert.equal(s.autonomy.state().armed, true);
  await s.call("surface.fill", { plugin: "w-vetted", element: "nosuch", value: "x", rev: "r" });            // a failed check counts too
  assert.equal(s.autonomy.state().armed, false);
  assert.equal(s.reports.at(-1).reason, "breaker");
});
