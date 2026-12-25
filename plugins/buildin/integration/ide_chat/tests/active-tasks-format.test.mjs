// The "Active tasks" row's Markdown rendering (activeTasksFormat.js) - pure, no vscode import, tested against the
// real file the extension-host wiring (activeTasks.js) requires.
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const F = require(join(root, "vscode/src/activeTasksFormat.js"));

test("no active runs reads as a plain sentence, not an empty table", () => {
  const md = F.render({ totals: { active: 0, running: 0, stale: 0 }, active: [] }, Date.parse("2026-12-25T10:00:00Z"));
  assert.match(md, /^# Active tasks/);
  assert.match(md, /Nothing is running\./);
  assert.doesNotMatch(md, /\| Type \|/);
});

test("one row per active run, with the console's own totals in the header", () => {
  const now = Date.parse("2026-12-25T10:00:30Z");
  const data = {
    totals: { active: 2, running: 1, stale: 1 },
    active: [
      { type: "chat", type_label: "Chat", title: "Refactor the auth module", status: "running", started_at: "2026-12-25T10:00:00Z" },
      { type: "workflow", type_label: "Workflow", title: "Deploy pipeline", status: "paused", raw_status: "ask_human", duration_s: 125, subtype: "ask_human", detail: "waiting on a reply" },
    ],
  };
  const md = F.render(data, now);
  assert.match(md, /2 active · 1 running · 1 stale/);
  assert.match(md, /\| Chat \| Refactor the auth module \| running \| 0m 30s \|/);
  assert.match(md, /\| Workflow \| Deploy pipeline \| ask_human \| 2m 5s \| ask_human · waiting on a reply \|/);
});

test("a `|` or newline in a title/detail cannot split the table row", () => {
  const data = { totals: {}, active: [{ type: "chat", title: "a | b\nc", status: "running", detail: "x|y" }] };
  const md = F.render(data, Date.now());
  const rows = md.split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| Type") && !l.startsWith("| ---"));
  assert.equal(rows.length, 1);
  assert.match(rows[0], /a \\\| b c/);
  assert.match(rows[0], /x\\\|y/);
});

test("duration() prefers the live clock for a running run, the server's measurement otherwise", () => {
  const now = Date.parse("2026-12-25T10:01:00Z");
  assert.equal(F.duration({ status: "running", started_at: "2026-12-25T10:00:00Z" }, now), "1m 0s");
  assert.equal(F.duration({ status: "done", duration_s: 61 }, now), "1m 1s");
  assert.equal(F.duration({ status: "done", duration_s: null }, now), "—");
});

test("groups() puts each active run under its kind, for the Running side bar section", () => {
  const g = F.groups({ active: [
    { type: "chat", type_label: "Chat", title: "a", status: "running", duration_s: 5 },
    { type: "acs", type_label: "Agent run", title: "b\nc", status: "paused", raw_status: "ask_human" },
    { type: "chat", type_label: "Chat", title: "d", status: "stale" },
  ] }, Date.now());
  assert.deepEqual(g.map((k) => [k.label, k.runs.map((r) => r.label)]), [["Chat", ["a"]], ["Agent run", ["b c"]], ["Stale", ["d"]]]);
  assert.equal(g[2].collapsed, true);
  assert.match(F.PATH, /finished_limit=[1-9]/, "the console answers 0 with HTTP 422");
  assert.match(g[1].runs[0].description, /^ask_human · /);
  assert.deepEqual(F.groups(null, Date.now()), []);
});

test("each run lists its details and sub-steps, and keeps its id when the list order changes", () => {
  const run = { id: "t1", type: "chat", type_label: "Chat", title: "a", status: "running", started_at: "2026-12-25T10:00:00Z", detail: "x\ny",
    steps: { total: 2, running: 1, items: [{ title: "search", agent_type: "Explore", status: "running", started_at: "2026-12-25T10:00:00Z" }] } };
  const now = Date.parse("2026-12-25T10:00:10Z");
  const row = F.groups({ active: [run] }, now)[0].runs[0];
  assert.deepEqual(row.children.map((c) => c.label), ["Status", "Duration", "Started", "Detail", "ID", "Steps"]);
  assert.equal(row.children[3].description, "x y");
  assert.equal(row.children[5].description, "1 running of 2");
  assert.equal(row.children[5].children[0].description, "Explore · running · 0m 10s");
  assert.equal(F.groups({ active: [{ type_label: "Chat", id: "t0" }, run] }, now)[0].runs[1].id, row.id);
});

test("the Running section is declared directly under Side chat", () => {
  const ids = require(join(root, "vscode/package.json")).contributes.views.corvinos.map((v) => v.id);
  assert.equal(ids[ids.indexOf("corvinos.sideChat") + 1], "corvinos.running");
});
