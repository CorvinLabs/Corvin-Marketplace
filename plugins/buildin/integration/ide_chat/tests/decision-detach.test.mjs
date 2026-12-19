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

test("detach opens an editor tab, content goes to it; dock closes it and shows the view again with the content", async (t) => {
  const { dv, view, ran, panels } = makeProvider(t);
  await dv.show(ENT);
  assert.equal(view.webview.posted.at(-1).type, "show", "in the view while nothing is detached");
  await dv.detach();
  assert.equal(panels.length, 1);
  assert.equal(panels[0].type, "corvinos.decisionPanel");
  assert.deepEqual(ran.filter((r) => r[0] === "setContext").at(-1), ["setContext", "corvinos.decisionDetached", true]);
  assert.match(panels[0].webview.html, /<html|<!DOCTYPE/i);
  assert.ok(!panels[0].webview.html.includes("{{NONCE}}"), "the nonce is filled in");
  // the new tab asks for the content like a view does
  panels[0].webview.handlers[0]({ type: "ready" }); await new Promise((r) => setImmediate(r));
  assert.equal(panels[0].webview.posted.at(-1).markdown, "body");
  const before = view.webview.posted.length;
  await dv.show({ ...ENT, markdown: "second" });
  assert.equal(panels[0].webview.posted.at(-1).markdown, "second", "the detached panel takes the new content");
  assert.equal(view.webview.posted.length, before, "the view is left alone");
  assert.deepEqual(panels[0].revealed.at(-1), [undefined, true], "revealed without taking the keyboard");
  await dv.dock();
  assert.equal(panels[0].disposed, true);
  assert.equal(dv.panel, null);
  assert.deepEqual(ran.filter((r) => r[0] === "setContext").at(-1), ["setContext", "corvinos.decisionDetached", false]);
  assert.equal(ran.at(-1)[0], "corvinos.decision.focus");
  assert.equal(view.webview.posted.at(-1).markdown, "second", "the newest content is in the view again");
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
  const restored = { webview: webview(), onDidDispose: () => {}, dispose() {}, reveal() {} };
  dv.adopt(restored);
  assert.equal(dv.panel, restored);
  restored.webview.handlers[0]({ type: "ready" }); await new Promise((r) => setImmediate(r));
  assert.equal(restored.webview.posted.at(-1).type, "show");
  assert.equal(panels.length, 0);
});

test("the manifest offers detach, window and dock, with a button in the view and in the tab", () => {
  const ids = pkg.contributes.commands.map((c) => c.command);
  for (const id of ["corvinos.detachDecisionPanel", "corvinos.floatDecisionPanel", "corvinos.dockDecisionPanel"]) assert.ok(ids.includes(id), id);
  assert.ok(pkg.contributes.menus["view/title"].some((m) => m.command === "corvinos.detachDecisionPanel" && m.when === "view == corvinos.decision"));
  assert.ok(pkg.contributes.menus["editor/title"].some((m) => m.command === "corvinos.dockDecisionPanel" && /corvinos\.decisionPanel/.test(m.when)));
});
