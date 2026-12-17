// The words and groups of the visible entry points (docs/ADR-0014 decision 1), from vscode/src/entrypoints.js: what the status-bar item says,
// what the grouped list offers, when the lightbulb appears. The wiring into VS Code is proven in the real editor by vscode/test/nav-suite.js.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const E = require("../vscode/src/entrypoints.js");

const ent = (key, id, type, status = "accepted", title = `t ${id}`) => ({ key, id, type, status, title });
const found = [
  { pid: "corvin", title: "Corvin", constraining: [ent("a", "ADR-0001", "decision"), ent("b", "ADR-0002", "decision", "proposed"), ent("c", "CONCEPT-0001", "concept")],
    tasks: { recorded: [{ ent: ent("t1", "T-0001", "task", "done"), why: "its evidence names this file as the call site" }], inferred: [{ ent: ent("t2", "T-0002", "task", "open"), why: "implements ADR-0001" }] } },
  { pid: "demo", title: "Demo", constraining: [ent("a", "ADR-0001", "decision")], tasks: { recorded: [], inferred: [] } },
];

test("counts: each entity once per knowledge base, decisions apart from concepts, recorded apart from inferred", () => {
  const c = E.counts(found);
  assert.deepEqual([c.decisions, c.concepts, c.recorded, c.inferred, c.knowledge, c.tasks, c.total], [3, 1, 1, 1, 4, 2, 6], "ADR-0001 of two knowledge bases counts twice: they are two entries");
  assert.deepEqual(E.counts([]).total, 0);
  assert.deepEqual(E.counts(null).total, 0, "garbage in, zero out");
  // the same entity listed twice in one knowledge base is one
  const dup = [{ pid: "corvin", title: "C", constraining: [ent("a", "ADR-0001", "decision"), ent("a", "ADR-0001", "decision")], tasks: { recorded: [], inferred: [] } }];
  assert.equal(E.counts(dup).decisions, 1);
});

test("statusModel: text with the two symbols, tooltip in words, visibility by mode", () => {
  const m = E.statusModel(found, "auto");
  assert.equal(m.text, "$(book) 4 $(checklist) 2");
  assert.equal(m.visible, true);
  assert.match(m.tooltip, /4 decisions and concepts name this file in their paths:/);
  assert.match(m.tooltip, /2 tasks touch it \(1 recorded, 1 inferred\)/);
  assert.match(m.tooltip, /Click for the list/);
  const none = E.statusModel([], "auto");
  assert.equal(none.visible, false, "auto: hidden while nothing names the file");
  assert.equal(none.text, "$(book) 0");
  assert.match(none.tooltip, /No task touches it/);
  assert.equal(E.statusModel([], "always").visible, true, "always: shown with 0");
  assert.equal(E.statusModel(found, "never").visible, false, "never: hidden even with hits");
  assert.equal(E.statusModel(found, "nonsense").visible, true, "an unknown mode reads as auto");
  const one = E.statusModel([{ pid: "p", title: "P", constraining: [ent("a", "ADR-0001", "decision")], tasks: { recorded: [], inferred: [] } }]);
  assert.equal(one.text, "$(book) 1", "no checklist part without tasks");
  assert.match(one.tooltip, /^1 decision or concept names this file in its paths:/, one.tooltip);
});

test("listModel: Decisions, Concepts, recorded Tasks, inferred Tasks - never merged - and the actions of the moment", () => {
  const rows = E.listModel(found, { line: true, guessed: true });
  assert.deepEqual(rows.filter((r) => r.kind === "separator").map((r) => r.label),
    ["Decisions (3)", "Concepts (1)", "Tasks: the done evidence names this file (1)", "Tasks: inferred from a decision that constrains this file (1)", "Actions"]);
  const entities = rows.filter((r) => r.kind === "entity");
  assert.deepEqual(entities.map((r) => `${r.pid}:${r.label}`), ["corvin:ADR-0001", "corvin:ADR-0002", "demo:ADR-0001", "corvin:CONCEPT-0001", "corvin:T-0001", "corvin:T-0002"]);
  assert.equal(entities[0].description, "accepted · Corvin");
  assert.match(entities.find((r) => r.label === "T-0001").detail, /its evidence names this file as the call site/);
  assert.deepEqual(rows.filter((r) => r.kind === "action").map((r) => r.action), ["decisionForLine", "pickRepo"]);
  // without a line and with a verified repository: no actions, no "Actions" separator
  const plain = E.listModel(found, {});
  assert.equal(plain.some((r) => r.kind === "action" || r.label === "Actions"), false);
  // actions alone (a file nothing names, in a folder whose repository was guessed): the list is still worth showing
  const onlyGuess = E.listModel([], { guessed: true });
  assert.deepEqual(onlyGuess.map((r) => r.kind === "separator" ? r.label : r.action), ["Actions", "pickRepo"]);
  assert.deepEqual(E.listModel([], {}), [], "nothing at all: an empty model (the caller says so)");
});

test("lineHasId: an id on the line turns the lightbulb on", () => {
  for (const t of ["# see ADR-0264", "x = 1  # CONCEPT-0146 and more", "// T-0617 done", "NOTE-0026", "I-18"]) assert.equal(E.lineHasId(t), true, t);
  for (const t of ["plain code", "ADR-1", "XADR-0001Y", "T-1", "", null, 42]) assert.equal(E.lineHasId(t), false, String(t));
});
