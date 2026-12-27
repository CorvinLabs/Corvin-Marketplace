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

const H = require(join(root, "vscode/src/runningHtml.js"));

test("the board counts by state, puts the newest run first and folds dead records away", () => {
  const html = H.board({ active: [
    { type: "chat", title: "runs", status: "running", duration_s: 5, started_at: "2026-12-25T09:00:00Z" },
    { type: "chat", title: "dead", status: "stale" },
    { type: "acs", title: "asks", status: "paused", raw_status: "ask_human", started_at: "2026-12-25T10:00:00Z" },
  ] }, Date.now());
  assert.ok(html.indexOf("runs") < html.indexOf("asks"), "the Running section comes before Waiting");
  assert.ok(html.indexOf("asks") < html.indexOf("Stale · "));
  assert.ok(html.indexOf("Stale · ") < html.indexOf("dead"));
  assert.match(html, /<strong>1<\/strong>running.*<strong>1<\/strong>waiting.*<strong>1<\/strong>stale/);
  assert.match(F.PATH, /finished_limit=[1-9]/, "the console answers 0 with HTTP 422");
  assert.match(H.board(null, Date.now()), /Nothing is running/);
});

test("a card carries its sub-steps and nothing from the console reaches the page as markup", () => {
  const html = H.board({ active: [{ id: "t1", type: "chat", title: "<img src=x onerror=1>", status: "constructor", detail: "\"><script>",
    steps: { total: 1, items: [{ title: "<b>s</b>", agent_type: "Explore", status: "running" }] } }] }, Date.now());
  assert.doesNotMatch(html, /<img|<script|<b>s/);
  assert.match(html, /1 steps/);
  assert.match(html, /Explore · running/);
});

test("a card lists its files and current action, escaped, and offers the chat only when there is one", () => {
  const run = { id: "t", type: "chat", title: "a", status: "running", files: { total: 2, last: { path: "/w/a.js", action: "edited" },
    items: [{ path: "/w/a.js", action: "edited" }, { path: "/w/\"><img>.js", action: "read" }] } };
  const html = H.board({ active: [{ ...run, chat_sid: "s1" }] }, Date.now());
  assert.match(html, /Now: editing a\.js/);
  assert.match(html, /data-diff="\/w\/a\.js"/);
  assert.match(html, /data-watch="s1"/);
  assert.doesNotMatch(html, /<img>/);
  assert.doesNotMatch(H.board({ active: [run] }, Date.now()), /data-watch/);
});

test("the edge colour tells a working run from a quiet one, and KB tasks are clickable", () => {
  const now = Date.parse("2026-12-26T10:00:00Z");
  const run = { id: "t", type: "chat", title: "a", status: "running", active_at: "2026-12-26T09:59:30Z" };
  assert.match(H.board({ active: [run] }, now), /--c:var\(--vscode-charts-green\)/);
  const quiet = H.board({ active: [{ ...run, active_at: "2026-12-26T09:50:00Z" }] }, now);
  assert.match(quiet, /--c:var\(--vscode-charts-orange\)/);
  assert.match(quiet, /quiet for 10 min/);
  const html = H.board({ active: [{ ...run, kb: [{ id: "T-0001", title: "<x>", status: "open", via: "named in the request", path: "/kb/T-0001.md", epic: "E-001", epic_title: "Ep", epic_path: "/kb/E-001.md" }] }] }, now);
  assert.match(html, /KB tasks \(1\): T-0001/);
  assert.match(html, /data-kb="\/kb\/T-0001\.md"/);
  assert.match(html, /data-kb="\/kb\/E-001\.md"/);
  assert.doesNotMatch(html, /<x>/);
});

test("finished chat runs are listed under their status, commits are not, and the chat can be opened", () => {
  const data = { active: [], finished: [
    { id: "a", type: "chat", title: "answered", status: "done", chat_sid: "s1" },
    { id: "b", type: "chat", title: "broke", status: "failed" },
    { id: "c", type: "commit", title: "a commit", status: "done" },
  ] };
  const html = H.board(data, Date.now());
  assert.ok(html.indexOf("broke") < html.indexOf("answered"), "Failed comes before Done");
  assert.match(html, /data-key="group:done" open><summary>Done <b>1<\/b>/);
  assert.match(html, /data-watch="s1">Open chat</);
  assert.doesNotMatch(html, /a commit|No KB task named/);
});

test("the Running section is declared directly under the Windows list, above the chats", () => {
  const ids = require(join(root, "vscode/package.json")).contributes.views.corvinos.map((v) => v.id);
  assert.equal(ids[ids.indexOf("corvinos.windows") + 1], "corvinos.running");
});
