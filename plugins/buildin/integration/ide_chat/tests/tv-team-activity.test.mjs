// The Team and Activity views of the task switcher (plugin ADR-0007): reachable through the switcher, read-only (only allowlisted GETs),
// the data they show, the polling of Activity and its timer lifecycle, and the layout at the side-bar widths. Real Chromium, fake host.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isAllowedApi } from "../shared/client/corvin-client.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");
const SHOTS = "/tmp/tv-shots";
mkdirSync(SHOTS, { recursive: true });

const ITEMS = [
  { id: "i1", kind: "initiative", title: "I-01 · Demo", status: "in_progress", parent_id: null, child_ids: ["e1"], external_ref: "kb:01AAAAAAAAAAAAAAAAAAAAAAA1@demo" },
  { id: "e1", kind: "epic", title: "E-001 · Login", status: "open", parent_id: "i1", child_ids: ["t1", "t2", "t3"], external_ref: "kb:01AAAAAAAAAAAAAAAAAAAAAAA2@demo" },
  { id: "t1", kind: "task", title: "T-0001 · Password reset mail", status: "in_progress", parent_id: "e1", child_ids: [], assignee: "octocat", external_ref: "kb:01AAAAAAAAAAAAAAAAAAAAAAA3@demo" },
  { id: "t2", kind: "task", title: "T-0002 · Session cookie", status: "complete", parent_id: "e1", child_ids: [], assignee: "M-0003", external_ref: "kb:01AAAAAAAAAAAAAAAAAAAAAAA4@demo" },
  { id: "t3", kind: "task", title: "T-0003 · Rate limit", status: "open", parent_id: "e1", child_ids: [], external_ref: "kb:01AAAAAAAAAAAAAAAAAAAAAAA5@demo" },
];
const MEMBERS = {
  members: [
    { member_id: "M-0001", github_login: "octocat", display_name: "Octo Cat", kind: "human", verified: true, active: true, erased: false, added: "2026-11-01" },
    { member_id: "M-0002", github_login: "build-bot", display_name: "", kind: "agent", verified: false, active: true, erased: false, added: "2026-11-02" },
    { member_id: "M-0003", github_login: "secretname", display_name: "Secret Person", kind: "human", verified: true, active: false, erased: true, added: "2026-11-03" },
    { member_id: "M-0004", github_login: "ghost-user", display_name: "", kind: "human", verified: false, active: false, erased: false, added: "2026-11-04" },
  ],
  error: null, me: "M-0001",
};
const PEOPLE = [
  { member_id: "M-0001", login: "octocat", in_progress: [{ id: "T-0001", title: "Password reset mail" }], done: [{ id: "T-0002", title: "Session cookie" }, { id: "T-0001", title: "Password reset mail" }] },
  { member_id: "M-0003", login: "secretname", in_progress: [], done: [{ id: "T-0002", title: "Session cookie" }] },
];
const HISTORY = { history: [
  { ts: "2026-12-01T09:00:00Z", op: "new", actor: "agent:x", member: "M-0002", member_login: "build-bot", via: "kb" },
  { ts: "2026-12-02T10:30:00Z", op: "transition", from: "open", to: "in_progress", member: "M-0003", member_login: "secretname", via: "console" },
  { ts: "2026-12-03T11:00:00Z", op: "assign", field: "assignee", from: null, to: "M-0001", from_login: null, to_login: "octocat", member_login: "octocat" },
] };

const iso = (ms) => new Date(ms).toISOString();
function runs(now) {
  const base = { raw_status: null, created_at: null, ended_at: null, duration_s: null, stale_reason: null, detail: null, subtype: null };
  const active = [
    { ...base, id: "a1", type: "chat", type_label: "Chat", title: "Discord turn", status: "running", started_at: iso(now - 125000), sort_ts: 3, subtype: "discord", detail: "answering" },
    { ...base, id: "a2", type: "background", type_label: "Background", title: "Index the repo", status: "queued", started_at: null, created_at: iso(now - 30000), sort_ts: 2 },
    { ...base, id: "a3", type: "a2a", type_label: "A2A", title: "Peer ask", status: "stale", started_at: iso(now - 7200000), sort_ts: 1, stale_reason: "no sign of life for 2h" },
  ];
  const finished = [
    { ...base, id: "f1", type: "acs", type_label: "ACS", title: "Worker run", status: "done", started_at: iso(now - 600000), ended_at: iso(now - 540000), duration_s: 60, sort_ts: 9 },
    { ...base, id: "f2", type: "chat", type_label: "Chat", title: "Failed <b>turn</b>", status: "failed", started_at: iso(now - 4000000), ended_at: iso(now - 3990000), duration_s: 10, sort_ts: 8 },
    { ...base, id: "f3", type: "weird_new", type_label: "Weird", title: "Unknown kind", status: "exploded", started_at: iso(now - 90000), ended_at: iso(now - 80000), duration_s: null, sort_ts: 7 },
  ];
  return { active, finished };
}
function activityData(now, extra = {}) {
  const { active, finished } = runs(now);
  return {
    server_time: iso(now), scan_ms: 12,
    types: [
      { type: "chat", label: "Chat", active: 1, finished: 1, stale: 0, failed: 1, note: null, error: null },
      { type: "background", label: "Background", active: 1, finished: 0, stale: 0, failed: 0, note: null, error: null },
      { type: "a2a", label: "A2A", active: 0, finished: 0, stale: 1, failed: 0, note: null, error: null },
      { type: "acs", label: "ACS", active: 0, finished: 1, stale: 0, failed: 0, note: null, error: null },
      { type: "weird_new", label: "Weird", active: 0, finished: 1, stale: 0, failed: 0, note: null, error: null },
      { type: "workflow", label: "Workflow", active: 0, finished: 0, stale: 0, failed: 0, note: "the workflow plugin does not load on this build", error: null },
    ],
    active, finished, finished_total: finished.length,
    totals: { active: 3, running: 1, stale: 1, finished_24h: 3, failed_24h: 1, all: 6 },
    ...extra,
  };
}

async function open(t, { width = 520, fix = {}, projects = true } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const now = Date.now();
  const FIX = {
    "GET /v1/console/projects": { projects: [{ id: "demo", title: "Demo app", path: "/p/demo" }] },
    "GET /v1/console/task-tracking/items?scope=project:demo": { items: ITEMS },
    "GET /v1/console/task-tracking/team/members": MEMBERS,
    "WEEK": { people: PEOPLE },
    "GET /v1/console/task-tracking/items/t1/kb-history": HISTORY,
    "GET /v1/console/task-tracking/items/t2/kb-history": { history: [] },
    "GET /v1/console/initiatives/tasks": activityData(now),
    ...fix,
  };
  await page.addInitScript((fx) => {
    window.__posted = [];
    window.__ctl = { delay: 5, activityDelay: 5, inflight: 0, maxInflight: 0 };
    window.__fix = fx;
    const reply = (m, msg) => window.dispatchEvent(new MessageEvent("message", { data: msg }));
    window.acquireVsCodeApi = () => ({ postMessage: (m) => {
      window.__posted.push(m);
      if (m.type !== "api") return;
      const base = m.path.split("?")[0];
      const key = `${m.method} ${m.path}`;
      const isAct = base === "/v1/console/initiatives/tasks";
      let val;
      if (key in fx) val = fx[key];
      else if (base === "/v1/console/task-tracking/kb/week") {
        const week = (/week=([^&]+)/.exec(m.path) || [])[1];
        const cur = window.TaskViews.team.isoWeek(new Date());
        const s = window.TaskViews.team.isoWeekStart(week);
        val = fx["GET " + base] || (s ? { week, start: s.toISOString(), end: new Date(s.getTime() + 6 * 86400000 + 86399000).toISOString(), people: week === cur ? fx.WEEK.people : [] } : { __err: "bad week" });
      } else val = fx[`${m.method} ${base}`];
      if (isAct) { window.__ctl.inflight++; window.__ctl.maxInflight = Math.max(window.__ctl.maxInflight, window.__ctl.inflight); }
      setTimeout(() => {
        if (isAct) window.__ctl.inflight--;
        if (val === undefined) reply(m, { type: "apiResult", id: m.id, ok: false, error: { message: `no fixture for ${key}` } });
        else if (val && val.__err) reply(m, { type: "apiResult", id: m.id, ok: false, error: { message: val.__err } });
        else reply(m, { type: "apiResult", id: m.id, ok: true, data: val });
      }, isAct ? window.__ctl.activityDelay : window.__ctl.delay);
    } });
  }, FIX);
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo app" }, folder: { id: "demo" }, sep: "/" });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  const posted = () => page.evaluate(() => window.__posted.filter((m) => m.type === "api"));
  const apiPaths = async () => (await posted()).map((m) => `${m.method} ${m.path}`);
  return { page, send, errors, posted, apiPaths, now };
}

/** Everything the page asked the console must pass the host's allowlist, and nothing writes. */
async function assertReadOnly({ posted }) {
  for (const m of await posted()) {
    assert.equal(m.method, "GET", `${m.method} ${m.path} writes`);
    assert.ok(isAllowedApi(m.method, m.path), `${m.method} ${m.path} is not allowlisted`);
    assert.equal(m.body, undefined);
  }
}
const noOverflow = (page) => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, view: window.innerWidth }));
async function shoot(page, name, scheme) {
  await page.evaluate((s) => {
    const r = document.documentElement.style;
    if (s === "light") { r.setProperty("--vscode-foreground", "#1f2328"); r.setProperty("--vscode-sideBar-background", "#ffffff"); r.setProperty("--vscode-descriptionForeground", "#59636e"); r.setProperty("--vscode-panel-border", "#d1d9e0"); r.setProperty("--vscode-button-background", "#0969da"); r.setProperty("--vscode-button-secondaryBackground", "#eaeef2"); r.setProperty("--vscode-button-secondaryForeground", "#1f2328"); r.setProperty("--vscode-input-background", "#ffffff"); r.setProperty("--vscode-input-foreground", "#1f2328"); r.setProperty("--vscode-errorForeground", "#cf222e"); r.setProperty("--vscode-gitDecoration-addedResourceForeground", "#1a7f37"); }
    else for (const k of [...r]) if (k.startsWith("--vscode-")) r.removeProperty(k);
  }, scheme);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`), fullPage: false });
}
async function view(page, name) {
  await page.click(`#tasks-views [data-tv="${name}"]`);
  await page.waitForSelector("#tasks-host:not([hidden])");
}

test("Team and Activity are reachable through the switcher and replace the placeholders", { skip }, async (t) => {
  const o = await open(t);
  await view(o.page, "team");
  await o.page.waitForSelector(".tvm-member");
  assert.doesNotMatch(await o.page.textContent("#tasks-host"), /not built yet/);
  await view(o.page, "activity");
  await o.page.waitForSelector(".tva-run");
  assert.doesNotMatch(await o.page.textContent("#tasks-host"), /not built yet/);
  assert.deepEqual(o.errors, []);
  await assertReadOnly(o);
});

test("Team: members with kind, verified and inactive marks; an erased member is never named", { skip }, async (t) => {
  const o = await open(t, { width: 420 });
  await view(o.page, "team");
  await o.page.waitForSelector(".tvm-member");
  const rows = await o.page.$$eval(".tvm-member", (n) => n.map((x) => ({ text: x.textContent, dim: x.classList.contains("tvm-dim") })));
  assert.equal(rows.length, 4);
  assert.match(rows[0].text, /octocat.*Octo Cat.*human.*✓ verified.*you/s);
  assert.match(rows[1].text, /build-bot.*agent/s);
  assert.ok(rows[1].text.indexOf("verified") === -1 || !/✓/.test(rows[1].text));
  assert.match(rows[2].text, /former member.*erased/s);
  assert.ok(rows[2].dim && rows[3].dim);
  assert.match(rows[3].text, /ghost-user.*inactive/s);
  const all = await o.page.textContent("#tasks-host");
  assert.doesNotMatch(all, /secretname|Secret Person/, "an erased member's login and name appear nowhere, not in the week and not in the assigned list");
  assert.match(all, /former member/);
  await o.page.fill("#tasks-filter", "build");
  await o.page.waitForFunction(() => document.querySelectorAll(".tvm-member").length === 1);
  assert.match(await o.page.textContent(".tvm-member"), /build-bot/);
  assert.deepEqual(o.errors, []);
  await assertReadOnly(o);
});

test("Team: the week view shows who worked on what, steps back, and never goes into the future", { skip }, async (t) => {
  const o = await open(t);
  await view(o.page, "team");
  await o.page.waitForSelector(".tvm-person");
  const cur = await o.page.evaluate(() => window.TaskViews.team.isoWeek(new Date()));
  assert.equal(await o.page.textContent("#tvm-week-label"), cur);
  assert.ok(await o.page.isDisabled('[aria-label="Next week"]'), "the current week has no next");
  const persons = await o.page.$$eval(".tvm-person", (n) => n.map((x) => x.textContent));
  assert.equal(persons.length, 2);
  assert.match(persons[0], /octocat.*1 in progress · 2 finished/s);
  assert.match(persons[0], /T-0001.*Password reset mail.*\(finished\)/s);
  assert.match(persons[1], /former member/);
  const prev = await o.page.evaluate((c) => window.TaskViews.team.shiftWeek(c, -1), cur);
  await o.page.click('[aria-label="Previous week"]');
  await o.page.waitForSelector(".tvm-weekempty");
  assert.equal(await o.page.textContent("#tvm-week-label"), prev);
  assert.match(await o.page.textContent(".tvm-weekempty"), new RegExp(`Nothing was in progress or finished in ${prev}`));
  assert.ok(!(await o.page.isDisabled('[aria-label="Next week"]')));
  const paths = await o.apiPaths();
  assert.ok(paths.includes(`GET /v1/console/task-tracking/kb/week?scope=project:demo&week=${cur}`));
  assert.ok(paths.includes(`GET /v1/console/task-tracking/kb/week?scope=project:demo&week=${prev}`));
  await o.page.click('[aria-label="Next week"]');
  await o.page.waitForSelector(".tvm-person");
  assert.equal(await o.page.textContent("#tvm-week-label"), cur);
  const before = (await o.apiPaths()).length;
  await o.page.click('[aria-label="Next week"]', { force: true }).catch(() => {});
  await o.page.waitForTimeout(80);
  assert.equal((await o.apiPaths()).length, before, "a disabled next asks for nothing");
  assert.equal(await o.page.evaluate((c) => window.TaskViews.team.shiftWeek(c, 1) > c, cur), true, "the helper itself would go on; the view refuses");
  assert.deepEqual(o.errors, []);
  await assertReadOnly(o);
});

test("Team: the history of one item opens on click, newest first, and names no erased member", { skip }, async (t) => {
  const o = await open(t);
  await view(o.page, "team");
  await o.page.waitForSelector(".tvm-tasks .tvm-click");
  const assigned = o.page.locator(".tvm-sec").last().locator(".tvm-task").first();
  assert.match(await assigned.textContent(), /T-0001.*Password reset mail.*octocat/s);
  await assigned.click();
  await o.page.waitForSelector(".tvm-hrow");
  assert.ok((await o.apiPaths()).includes("GET /v1/console/task-tracking/items/t1/kb-history"));
  const rows = await o.page.$$eval(".tvm-hrow", (n) => n.map((x) => x.textContent));
  assert.equal(rows.length, 3);
  assert.match(rows[0], /octocat.*assignee: none → octocat/s, "newest first");
  assert.match(rows[1], /former member.*via console.*status: open → in_progress/s);
  assert.match(rows[2], /build-bot.*via kb.*created/s);
  assert.doesNotMatch(await o.page.textContent("#tasks-host"), /secretname/);
  await assigned.click();
  assert.equal(await o.page.locator(".tvm-hist").count(), 0, "a second click closes it");
  // the second assigned item: an empty history is said, not an error
  await o.page.locator(".tvm-sec").last().locator(".tvm-task").nth(1).click();
  await o.page.waitForFunction(() => /No changes recorded/.test(document.querySelector(".tvm-hist")?.textContent || ""));
  // a week task opens the history of the item it names
  await o.page.locator(".tvm-person .tvm-task").first().click();
  await o.page.waitForFunction(() => document.querySelectorAll(".tvm-person + .tvm-hist, .tvm-person .tvm-hist, .tvm-hist").length >= 2);
  await shoot(o.page, "team-history", "dark");
  assert.deepEqual(o.errors, []);
  await assertReadOnly(o);
});

test("Team: no team (404, or an empty register) is an empty state, any other failure shows the server's message", { skip }, async (t) => {
  const o404 = await open(t, { fix: { "GET /v1/console/task-tracking/team/members": { __err: "404 Not Found: not available on this build" } } });
  await view(o404.page, "team");
  await o404.page.waitForSelector(".tv-empty");
  assert.match(await o404.page.textContent(".tv-empty"), /This project has no team yet\. Add members in the console under Tasks > Team\./);
  assert.equal(await o404.page.locator(".tvm-err").count(), 0);
  assert.ok(!(await o404.apiPaths()).some((p) => p.includes("kb/week")), "no week is asked for when there is no team");
  const oEmpty = await open(t, { fix: { "GET /v1/console/task-tracking/team/members": { members: [], error: null, me: null } } });
  await view(oEmpty.page, "team");
  await oEmpty.page.waitForSelector(".tv-empty");
  const o500 = await open(t, { fix: { "GET /v1/console/task-tracking/team/members": { __err: "knowledge base is locked" } } });
  await view(o500.page, "team");
  await o500.page.waitForSelector(".tvm-err");
  assert.match(await o500.page.textContent(".tvm-err"), /knowledge base is locked/);
  const oReg = await open(t, { fix: { "GET /v1/console/task-tracking/team/members": { members: [], error: "register is invalid: line 3", me: null } } });
  await view(oReg.page, "team");
  await oReg.page.waitForSelector(".tvm-err");
  assert.match(await oReg.page.textContent(".tvm-err"), /register is invalid: line 3/);
  for (const o of [o404, oEmpty, o500, oReg]) { assert.deepEqual(o.errors, []); await assertReadOnly(o); }
});

test("Team: data from the server is text, never markup", { skip }, async (t) => {
  const evil = { ...MEMBERS, members: [{ ...MEMBERS.members[0], github_login: "<img src=x onerror=window.__pwn=1>", display_name: "<b>bold</b>" }] };
  const o = await open(t, { fix: { "GET /v1/console/task-tracking/team/members": evil, WEEK: { people: [{ member_id: "M-0001", login: "<i>x</i>", in_progress: [{ id: "T-0001", title: "<script>window.__pwn=1</script>" }], done: [] }] } } });
  await view(o.page, "team");
  await o.page.waitForSelector(".tvm-person");
  assert.equal(await o.page.locator("#tasks-host img, #tasks-host b, #tasks-host i, #tasks-host script").count(), 0);
  assert.equal(await o.page.evaluate(() => window.__pwn), undefined);
  assert.match(await o.page.textContent(".tvm-member"), /<img src=x/);
});

test("Activity: totals, type chips with counts, active above finished, status as text", { skip }, async (t) => {
  const o = await open(t, { width: 420 });
  await view(o.page, "activity");
  await o.page.waitForSelector(".tva-run");
  assert.ok((await o.apiPaths()).includes("GET /v1/console/initiatives/tasks?finished_limit=100"));
  const totals = await o.page.textContent(".tva-totals");
  assert.match(totals, /3\s*active.*1\s*running.*1\s*stale.*3\s*finished 24 h.*1\s*failed 24 h/s);
  const chips = await o.page.$$eval(".tva-chip", (n) => n.map((x) => x.textContent));
  assert.deepEqual(chips, ["All types", "Chat2", "Background1", "A2A1", "ACS1", "Weird1", "Workflow0"]);
  const heads = await o.page.$$eval(".tva-h", (n) => n.map((x) => x.textContent));
  assert.deepEqual(heads, ["Active3", "Finished3"]);
  const titles = await o.page.$$eval(".tva-run .tva-title", (n) => n.map((x) => x.textContent));
  assert.deepEqual(titles, ["Discord turn", "Index the repo", "Peer ask", "Worker run", "Failed <b>turn</b>", "Unknown kind"], "active first, then finished, in the server's order");
  assert.equal(await o.page.locator(".tva-run b").count(), 0, "a title is text");
  const status = await o.page.$$eval(".tva-run .tva-status", (n) => n.map((x) => x.textContent));
  assert.deepEqual(status, ["Running", "Queued", "Stale", "Done", "Failed", "exploded"], "an unknown status reads as itself");
  assert.match(await o.page.textContent(".tva-note"), /workflow plugin does not load/);
  assert.match(await o.page.textContent(".tva-run:nth-child(3)"), /no sign of life for 2h/);
  assert.deepEqual(o.errors, []);
  await assertReadOnly(o);
});

test("Activity: the type filter and the bar's filter narrow both lists", { skip }, async (t) => {
  const o = await open(t);
  await view(o.page, "activity");
  await o.page.waitForSelector(".tva-run");
  await o.page.click('.tva-chip[data-type="chat"]');
  assert.equal(await o.page.getAttribute('.tva-chip[data-type="chat"]', "aria-pressed"), "true");
  assert.deepEqual(await o.page.$$eval(".tva-run .tva-title", (n) => n.map((x) => x.textContent)), ["Discord turn", "Failed <b>turn</b>"]);
  await o.page.click('.tva-chip[data-type="acs"]');
  assert.equal((await o.page.$$(".tva-run")).length, 3);
  await o.page.click(".tva-all");
  assert.equal((await o.page.$$(".tva-run")).length, 6);
  await o.page.fill("#tasks-filter", "peer");
  await o.page.waitForFunction(() => document.querySelectorAll(".tva-run").length === 1);
  assert.match(await o.page.textContent(".tva-run"), /Peer ask/);
  await assertReadOnly(o);
});

test("Activity: a running run counts live from its start; the others show the measured duration and age", { skip }, async (t) => {
  const o = await open(t);
  await view(o.page, "activity");
  await o.page.waitForSelector(".tva-run");
  const dur = await o.page.$$eval(".tva-run .tva-dur", (n) => n.map((x) => x.textContent));
  assert.equal(dur[0], "2m", "started 125 s ago and still running");
  assert.equal(dur[3], "1m", "finished: duration_s 60");
  assert.equal(dur[5], "—", "no duration measured");
  assert.match(await o.page.locator(".tva-run").nth(3).locator(".tva-meta").textContent(), /9m ago/);
  // the running clock advances with the page's clock, without a new request
  await o.page.evaluate(() => { const real = Date.now; Date.now = () => real() + 3 * 60000; });
  await o.page.fill("#tasks-filter", "");   // no-op input event redraws
  await o.page.dispatchEvent("#tasks-filter", "input");
  await o.page.waitForFunction(() => document.querySelector(".tva-run .tva-dur")?.textContent === "5m");
});

test("Activity: it polls while open, stops when the list comes back, and never overlaps requests", { skip }, async (t) => {
  const o = await open(t);
  await o.page.evaluate(() => { window.TaskViews.activityPollMs = 60; window.__ctl.activityDelay = 150; });
  const count = () => o.page.evaluate(() => window.__posted.filter((m) => m.type === "api" && m.path.startsWith("/v1/console/initiatives/tasks")).length);
  await view(o.page, "activity");
  await o.page.waitForFunction(() => window.__posted.filter((m) => m.type === "api" && m.path.startsWith("/v1/console/initiatives/tasks")).length >= 4, null, { timeout: 5000 });
  assert.equal(await o.page.evaluate(() => window.__ctl.maxInflight), 1, "a slow answer is waited for, never overlapped");
  // a redraw (typing in the filter) while a request is in flight must not start a second one
  for (let i = 0; i < 5; i++) { await o.page.fill("#tasks-filter", "x".repeat(i)); }
  assert.equal(await o.page.evaluate(() => window.__ctl.maxInflight), 1);
  await o.page.fill("#tasks-filter", "");
  await o.page.click('#tasks-views [data-tv="list"]');
  await o.page.waitForTimeout(250);                      // let an in-flight answer land
  const n = await count();
  await o.page.waitForTimeout(500);
  assert.equal(await count(), n, "no request after the view was left");
  await o.page.click('#tasks-views [data-tv="team"]');
  await o.page.waitForSelector(".tvm-member");
  await o.page.waitForTimeout(400);
  assert.equal(await count(), n, "and none from the team view either");
  await assertReadOnly(o);
});

test("Activity: a hidden page asks for nothing and reads again when it is shown", { skip }, async (t) => {
  const o = await open(t);
  await o.page.evaluate(() => { window.TaskViews.activityPollMs = 60; });
  const count = () => o.page.evaluate(() => window.__posted.filter((m) => m.type === "api" && m.path.startsWith("/v1/console/initiatives/tasks")).length);
  await view(o.page, "activity");
  await o.page.waitForFunction(() => window.__posted.filter((m) => m.type === "api" && m.path.startsWith("/v1/console/initiatives/tasks")).length >= 2);
  await o.page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
  await o.page.waitForTimeout(250);
  const n = await count();
  await o.page.waitForTimeout(400);
  assert.equal(await count(), n, "hidden: no polling");
  await o.page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
  await o.page.waitForFunction((c) => window.__posted.filter((m) => m.type === "api" && m.path.startsWith("/v1/console/initiatives/tasks")).length > c, n);
});

test("Activity: only the first 50 of each list are drawn, the rest is counted; a failed refresh keeps the last data and says so", { skip }, async (t) => {
  const now = Date.now();
  const many = activityData(now);
  const mk = (i, st) => ({ id: `m${st}${i}`, type: "chat", type_label: "Chat", subtype: null, title: `Run ${st} ${i}`, status: st, raw_status: null, created_at: null, started_at: iso(now - 1000 * i), ended_at: st === "done" ? iso(now - 500 * i) : null, sort_ts: i, duration_s: 5, stale_reason: null, detail: null });
  many.active = Array.from({ length: 60 }, (_, i) => mk(i, "running"));
  many.finished = Array.from({ length: 100 }, (_, i) => mk(i, "done"));
  many.finished_total = 230;
  const o = await open(t, { fix: { "GET /v1/console/initiatives/tasks": many } });
  await view(o.page, "activity");
  await o.page.waitForSelector(".tva-run");
  assert.equal(await o.page.locator(".tva-sec").first().locator(".tva-run").count(), 50);
  assert.equal(await o.page.locator(".tva-sec").nth(1).locator(".tva-run").count(), 50);
  const more = await o.page.$$eval(".tva-more", (n) => n.map((x) => x.textContent));
  assert.deepEqual(more, ["+10 more in the console", "+180 more in the console"]);
  // the console stops answering: the data stays, the failure is named
  await o.page.evaluate(() => { window.__fix["GET /v1/console/initiatives/tasks"] = { __err: "console restarting" }; window.TaskViews.activityPollMs = 50; });
  await o.page.waitForSelector(".tva-err", { timeout: 15000 });
  assert.match(await o.page.textContent(".tva-err"), /last refresh failed: console restarting/);
  assert.equal(await o.page.locator(".tva-run").count() > 0, true);
});

test("Activity: a first failure is a message, not a crash", { skip }, async (t) => {
  const o = await open(t, { fix: { "GET /v1/console/initiatives/tasks": { __err: "nope" } } });
  await view(o.page, "activity");
  await o.page.waitForSelector(".tva-err");
  assert.match(await o.page.textContent(".tva-err"), /Could not read the activity: nope/);
  assert.deepEqual(o.errors, []);
});

for (const width of [360, 520]) {
  test(`both views stay inside a ${width}px side bar, even with long unbroken text`, { skip }, async (t) => {
    const long = "A".repeat(160);
    const now = Date.now();
    const act = activityData(now);
    act.active[0].title = long; act.active[0].detail = long; act.finished[0].title = `https://example.test/${long}`;
    const mem = { ...MEMBERS, members: [{ ...MEMBERS.members[0], github_login: "x".repeat(39), display_name: long }, ...MEMBERS.members.slice(1)] };
    const items = ITEMS.map((i) => (i.id === "t1" ? { ...i, title: `T-0001 · ${long}` } : i));
    const o = await open(t, { width, fix: { "GET /v1/console/initiatives/tasks": act, "GET /v1/console/task-tracking/team/members": mem, "GET /v1/console/task-tracking/items?scope=project:demo": { items }, WEEK: { people: [{ ...PEOPLE[0], in_progress: [{ id: "T-0001", title: long }] }] } } });
    await view(o.page, "team");
    await o.page.waitForSelector(".tvm-person");
    let w = await noOverflow(o.page);
    assert.ok(w.doc <= w.view && w.body <= w.view, `team ${JSON.stringify(w)}`);
    await o.page.locator(".tvm-sec").last().locator(".tvm-task").first().click();
    await o.page.waitForSelector(".tvm-hrow");
    w = await noOverflow(o.page);
    assert.ok(w.doc <= w.view && w.body <= w.view, `team history ${JSON.stringify(w)}`);
    await view(o.page, "activity");
    await o.page.waitForSelector(".tva-run");
    w = await noOverflow(o.page);
    assert.ok(w.doc <= w.view && w.body <= w.view, `activity ${JSON.stringify(w)}`);
    const host = await o.page.$eval("#tasks-host", (n) => n.scrollWidth <= n.clientWidth);
    assert.ok(host, "the view's host does not scroll sideways");
  });
}

test("screenshots, dark and light, 420 px", { skip }, async (t) => {
  const o = await open(t, { width: 420 });
  await o.page.evaluate(() => { window.TaskViews.activityPollMs = 600000; });
  await view(o.page, "team");
  await o.page.waitForSelector(".tvm-person");
  await shoot(o.page, "team", "dark");
  await shoot(o.page, "team", "light");
  await view(o.page, "activity");
  await o.page.waitForSelector(".tva-run");
  await o.page.click('.tva-chip[data-type="chat"]');
  await o.page.click(".tva-all");
  await shoot(o.page, "activity", "dark");
  await shoot(o.page, "activity", "light");
  assert.deepEqual(o.errors, []);
});
