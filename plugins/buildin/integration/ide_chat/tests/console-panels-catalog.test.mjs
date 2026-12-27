// The panel catalog is read every few seconds: an incomplete answer must never close the windows a person has open.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let allowed = [];
const Module = require("node:module");
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === "vscode" ? { workspace: { getConfiguration: () => ({ get: (k) => (k === "consolePanels.allow" ? allowed : undefined) }) }, window: {}, ViewColumn: {} } : realLoad.call(this, request, ...rest);
};
const { ConsolePanels } = require(join(root, "vscode/src/consolePanels.js"));
Module._load = realLoad;

const PAINT = { id: "plugin-paint", route: "/app/paint", title: "Paint" };
const TASKS = { id: "initiatives", route: "/app/initiatives", title: "Tasks" };
const full = { panels_catalog: { panels: [PAINT, TASKS], reason: null } };

function make(answers) {
  let calls = 0;
  const client = { _request: async () => { const a = answers[Math.min(calls++, answers.length - 1)]; if (a instanceof Error) throw a; return a; } };
  const panels = new ConsolePanels({ context: {}, consoleBase: async () => "", consoleHtml: () => "", getClient: () => client });
  const closed = [];
  for (const p of [PAINT, TASKS]) panels.open.set(p.id, { id: p.id, panel: { dispose: () => { closed.push(p.id); panels.open.delete(p.id); } } });
  let redraws = 0;
  panels.onChange(() => { redraws++; });
  return { panels, closed, calls: () => calls, redraws: () => redraws };
}

test("a rebuild, an empty answer or an error closes nothing and keeps the list", async () => {
  for (const bad of [{ panels_catalog: { panels: [], reason: "the served build has no panel catalog" } }, {}, new Error("offline")]) {
    const v = make([full, bad]);
    await v.panels.refresh();
    for (let i = 0; i < 3; i++) await v.panels.refresh();
    assert.deepEqual(v.closed, []);
    assert.equal(v.panels.catalog.length, 2);
  }
});

test("a plugin that is really gone is closed on the second complete answer", async () => {
  const v = make([full, { panels_catalog: { panels: [TASKS], reason: null } }]);
  await v.panels.refresh();
  await v.panels.refresh();
  assert.deepEqual(v.closed, []);
  await v.panels.refresh();
  assert.deepEqual(v.closed, ["plugin-paint"]);
});

test("an unchanged list does not redraw, and calls at the same moment share one request", async () => {
  const v = make([full]);
  await Promise.all([v.panels.refresh(), v.panels.refresh()]);
  assert.equal(v.calls(), 1);
  await v.panels.refresh();
  assert.equal(v.redraws(), 1);
});

test("a sensitive window closes when its permission is taken away, console or not", async () => {
  const VAULT = { id: "vault", route: "/app/vault", title: "Vault", sensitive: true };
  for (const answer of [new Error("offline"), { panels_catalog: { panels: [], reason: "rebuilding" } }]) {
    allowed = ["vault"];
    const v = make([{ panels_catalog: { panels: [PAINT, TASKS, VAULT], reason: null } }, answer]);
    await v.panels.refresh();
    v.panels.open.set("vault", { id: "vault", panel: { dispose: () => { v.closed.push("vault"); v.panels.open.delete("vault"); } } });
    allowed = [];
    await v.panels.refresh();
    assert.deepEqual(v.closed, ["vault"]);
  }
});

test("another console or tenant starts from nothing, and a late answer of the old one is ignored", async () => {
  const v = make([full]);
  const real = v.panels.getClient();
  const client = (extra, answer) => ({ ...real, ...extra, _request: answer });
  let now = client({ baseUrl: "http://a", tenant: "one" }, async () => full);
  v.panels.getClient = () => now;
  await v.panels.refresh();
  now = client({ baseUrl: "http://a", tenant: "two" }, async () => ({}));
  await v.panels.refresh();
  assert.equal(v.panels.catalog.length, 0);
  assert.deepEqual(v.closed.sort(), ["initiatives", "plugin-paint"]);
  let answer;
  now = client({ baseUrl: "http://a", tenant: "two" }, () => new Promise((resolve) => { answer = resolve; }));
  const late = v.panels.refresh();
  now = client({ baseUrl: "http://b", tenant: "x" }, async () => ({ panels_catalog: { panels: [TASKS], reason: null } }));
  await v.panels.refresh();
  answer(full);
  await late;
  assert.deepEqual(v.panels.catalog.map((p) => p.id), ["initiatives"]);
});

test("a window asked for before the first catalog does not block every later refresh", async () => {
  const v = make([full]);
  v.panels.open.clear();
  v.panels.restorePending = () => v.panels.refresh();       // what opening a saved window does while the list is still empty
  const done = await Promise.race([v.panels.refresh().then(() => v.panels.refresh()).then(() => "done"), new Promise((r) => setTimeout(() => r("stuck"), 1000))]);
  assert.equal(done, "done");
  v.panels.restorePending = async () => {};
});
