// The Decision panel is free to move: it can leave its view for an editor tab or a window of its own and come back (decisionView.js).
// The real provider with the editor API as a model.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const pkg = JSON.parse(readFileSync(join(root, "vscode/package.json"), "utf8"));

function webview() { const w = { posted: [], handlers: [], options: null, html: "", postMessage: (m) => { w.posted.push(m); return Promise.resolve(true); }, onDidReceiveMessage: (f) => { w.handlers.push(f); } }; return w; }
function makeProvider(t) {
  const ran = [];
  const panels = [];
  const vscode = {
    commands: { executeCommand: async (...a) => { ran.push(a); } },
    ViewColumn: { Beside: -2 },
    Uri: { file: (p) => ({ fsPath: p }) },
    window: { createWebviewPanel: (type, title, show, opts) => {
      const disposers = [];
      const p = { type, title, show, opts, webview: webview(), revealed: [], disposed: false,
        reveal: (col, keep) => p.revealed.push([col, keep]), onDidDispose: (f) => disposers.push(f),
        dispose: () => { if (p.disposed) return; p.disposed = true; disposers.forEach((f) => f()); } };
      panels.push(p); return p;
    } },
  };
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscode : realLoad.call(this, request, ...rest); };
  let mod;
  try { const f = join(root, "vscode/src/decisionView.js"); delete require.cache[require.resolve(f)]; mod = require(f); } finally { Module._load = realLoad; }
  const dv = new mod.DecisionViewProvider({ extensionPath: join(root, "vscode") });
  const view = { webview: webview(), onDidDispose: () => {} };
  dv.resolveWebviewView(view);
  return { dv, view, ran, panels, mod };
}
const ENT = { entity: { id: "ADR-1", title: "T" }, markdown: "body", filePath: null };

test("show with no panel opens a tab (no view beside the chat, ADR-0033); content goes to it; dock keeps a main-window tab, re-opens a floating one", async (t) => {
  const { dv, view, ran, panels } = makeProvider(t);
  const viewPosts = view.webview.posted.length;
  await dv.show(ENT);
  assert.equal(panels.length, 1, "show opened the panel as a tab");
  assert.equal(view.webview.posted.length, viewPosts, "nothing goes to a view");
  assert.ok(!ran.some((r) => r[0] === "corvinos.decision.focus"), "no view is focused - there is none");
  await dv.detach();
  assert.equal(panels.length, 1, "detach reuses the open tab");
  assert.equal(panels[0].type, "corvinos.decisionPanel");
  assert.deepEqual(ran.filter((r) => r[0] === "setContext").at(-1), ["setContext", "corvinos.decisionDetached", true]);
  assert.match(panels[0].webview.html, /<html|<!DOCTYPE/i);
  assert.ok(!panels[0].webview.html.includes("{{NONCE}}"), "the nonce is filled in");
  // the new tab asks for the content like a view does
  panels[0].webview.handlers[0]({ type: "ready" }); await new Promise((r) => setImmediate(r));
  assert.equal(panels[0].webview.posted.at(-1).markdown, "body");
  await dv.show({ ...ENT, markdown: "second" });
  assert.equal(panels[0].webview.posted.at(-1).markdown, "second", "the open panel takes the new content");
  assert.deepEqual(panels[0].revealed.at(-1), [undefined, true], "revealed without taking the keyboard");
  // dock: a tab in the main window is only shown
  await dv.dock();
  assert.equal(panels.length, 1);
  assert.equal(panels[0].disposed, false);
  assert.deepEqual(panels[0].revealed.at(-1), [undefined, false]);
  // dock: a panel floating in a window of its own closes and opens again as a tab, with the newest content
  panels[0].__corvinFloating = true;
  await dv.dock();
  assert.equal(panels[0].disposed, true);
  assert.equal(panels.length, 2);
  assert.equal(dv.panel, panels[1]);
  assert.deepEqual(ran.filter((r) => r[0] === "setContext").at(-1), ["setContext", "corvinos.decisionDetached", true]);
  panels[1].webview.handlers[0]({ type: "ready" }); await new Promise((r) => setImmediate(r));
  assert.equal(panels[1].webview.posted.at(-1).markdown, "second", "the newest content is in the new tab");
});

test("float moves the tab into its own window; a second detach reuses the open panel; closing the tab clears the state", async (t) => {
  const { dv, ran, panels } = makeProvider(t);
  await dv.detach({ float: true });
  assert.ok(ran.some((r) => r[0] === "workbench.action.moveEditorToNewWindow"));
  await dv.detach();
  assert.equal(panels.length, 1, "no second panel");
  panels[0].dispose();
  assert.equal(dv.panel, null);
  assert.deepEqual(ran.filter((r) => r[0] === "setContext").at(-1), ["setContext", "corvinos.decisionDetached", false]);
});

test("a panel VS Code restores after a reload is adopted and gets the content", async (t) => {
  const { dv, panels } = makeProvider(t);
  await dv.show(ENT);
  assert.equal(panels.length, 1, "show opened a tab (ADR-0033)");
  const restored = { webview: webview(), onDidDispose: () => {}, dispose() {}, reveal() {} };
  dv.adopt(restored);
  assert.equal(dv.panel, restored);
  assert.equal(panels[0].disposed, true, "the restored panel replaces the one show opened - never two");
  restored.webview.handlers[0]({ type: "ready" }); await new Promise((r) => setImmediate(r));
  assert.equal(restored.webview.posted.at(-1).type, "show");
});

test("the manifest offers detach, window and dock with a button in the tab, and no Decision or Voice Summary view beside the chat (ADR-0033)", () => {
  const ids = pkg.contributes.commands.map((c) => c.command);
  for (const id of ["corvinos.detachDecisionPanel", "corvinos.floatDecisionPanel", "corvinos.dockDecisionPanel"]) assert.ok(ids.includes(id), id);
  assert.ok(pkg.contributes.menus["editor/title"].some((m) => m.command === "corvinos.dockDecisionPanel" && /corvinos\.decisionPanel/.test(m.when)));
  const all = Object.values(pkg.contributes.views).flat().map((v) => v.id);
  for (const id of ["corvinos.decision", "corvinos.voiceSummary"]) assert.ok(!all.includes(id), `${id} is no view any more`);
  assert.deepEqual(pkg.contributes.views.corvinosRight.map((v) => v.id), ["corvinos.chatRight"], "the chat's side bar holds the chat only");
  assert.ok(!pkg.contributes.menus["view/title"].some((m) => /corvinos\.(decision|voiceSummary)\b/.test(m.when || "")), "no button for a view that is gone");
});
