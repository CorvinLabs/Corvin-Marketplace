// The Timeline view of the task switcher (plugin ADR-0007): the model (domain, positions, ticks, rows) as pure functions and the drawn view in a
// real Chromium with a fake host - bar positions, filter, empty state, open on click/Enter, narrow widths, tooltip inside the window, screenshots.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");
const SHOTS = "/tmp/tv-shots";
mkdirSync(SHOTS, { recursive: true });

// the model on its own: tv-0-common.js (the registry) and tv-timeline.js need only a `window`
const TV = (() => {
  const box = {};
  box.window = box;
  const stub = { createElement: () => ({}) };
  new Function("window", "document", readFileSync(join(root, "shared/webview/tv-0-common.js"), "utf8") + "\n" + readFileSync(join(root, "shared/webview/tv-timeline.js"), "utf8"))(box, stub);
  return box.TaskViews;
})();
const M = TV.timelineModel;

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const D = 86400000;
const iso = (offsetDays) => new Date(NOW + offsetDays * D).toISOString();
const uid = (n) => `01AAAAAAAAAAAAAAAAAAAAAA${String(n).padStart(2, "0")}`;       // 26 characters
const it = (id, over) => ({ id, kind: "task", title: id, status: "open", parent_id: null, child_ids: [], sort_key: 0, ...over });

const ITEMS = [
  it("i1", { kind: "initiative", title: "I-01 · Ship the login", status: "in_progress", child_ids: ["e1", "g1", "e2"], start_at: iso(-12), deadline: iso(24), external_ref: `kb:${uid(1)}@demo`, sort_key: 0 }),
  it("e1", { kind: "epic", title: "E-001 · Sessions and cookies", status: "in_progress", parent_id: "i1", child_ids: ["t1", "t2", "t3", "t4"], start_at: iso(-10), deadline: iso(6), external_ref: `kb:${uid(2)}@demo`, sort_key: 0 }),
  it("t1", { title: "T-0001 · Password reset mail", status: "in_progress", parent_id: "e1", start_at: iso(-8), deadline: iso(3), progress: 40, external_ref: `kb:${uid(3)}@demo`, sort_key: 1 }),
  it("t2", { title: "T-0002 · Session cookie", status: "complete", parent_id: "e1", start_at: iso(-9), completed_at: iso(-3), external_ref: `kb:${uid(4)}@demo`, sort_key: 2 }),
  it("t3", { title: "T-0003 · Rate limit the login endpoint, a title long enough to be cut", status: "blocked", parent_id: "e1", start_at: iso(-6), deadline: iso(-1), overdue: true, external_ref: `kb:${uid(5)}@demo`, sort_key: 3 }),
  it("t4", { title: "T-0004 · Undated cleanup", parent_id: "e1", external_ref: `kb:${uid(6)}@demo`, sort_key: 4 }),
  it("g1", { title: "G-01 · Security review gate", category: "gate", status: "open", parent_id: "i1", deadline: iso(18), external_ref: `kb:${uid(7)}@demo`, sort_key: 1 }),
  it("e2", { kind: "epic", title: "E-002 · Rollout", parent_id: "i1", child_ids: ["t5", "w1"], sort_key: 2, external_ref: `kb:${uid(8)}@demo` }),
  it("t5", { title: "T-0005 · Announce (due only)", parent_id: "e2", deadline: iso(22), sort_key: 1, external_ref: `kb:${uid(9)}@demo` }),
  it("w1", { kind: "mystery", status: "weird", title: "Unknown kind and status", parent_id: "e2", deadline: "not-a-date", start_at: "also-bad", sort_key: 2 }),
];
const FIX = {
  "GET /v1/console/projects": { projects: [{ id: "demo", title: "Demo app", path: "/p/demo" }] },
};

async function open(t, { items = ITEMS, width = 520, height = 760, view = true } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const fix = { ...FIX, "GET /v1/console/task-tracking/items?scope=project:demo": { items } };
  await page.addInitScript(({ fix, now }) => {
    Date.now = () => now;
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => {
      window.__posted.push(m);
      if (m.type === "api") {
        const key = `${m.method} ${m.path}`;
        setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: key in fix ? { type: "apiResult", id: m.id, ok: true, data: fix[key] } : { type: "apiResult", id: m.id, ok: false, error: { message: `no fixture for ${key}` } } })), 5);
      }
    } });
  }, { fix, now: NOW });
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo app" }, folder: { id: "demo" }, sep: "/" });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  if (view) await page.click('#tasks-views [data-tv="timeline"]');
  return { page, send, errors };
}

// ---- the model -------------------------------------------------------------------------------------------------------------------
test("model: rows follow the tree (sort_key, then natural title), depth is the nesting, an unknown parent makes a root", () => {
  const items = [
    it("b", { title: "T-10", sort_key: 1 }), it("a", { title: "T-2", sort_key: 1 }), it("r", { title: "root", sort_key: 0 }),
    it("c", { title: "child", parent_id: "r" }), it("orph", { title: "orphan", parent_id: "gone", sort_key: 5 }),
  ];
  const rows = M.treeRows(items);
  assert.deepEqual(rows.map((r) => [r.item.id, r.depth]), [["r", 0], ["c", 1], ["a", 0], ["b", 0], ["orph", 0]]);
  assert.deepEqual(M.treeRows(items, (i) => i.id !== "c").map((r) => r.item.id), ["r", "a", "b", "orph"], "a hidden item is left out");
  const loop = [it("x", { parent_id: "y" }), it("y", { parent_id: "x" })];
  assert.deepEqual(M.treeRows(loop), [], "a parent cycle has no root and must not hang");
});

test("model: domain, positions 0..1, now and the kinds of mark", () => {
  const tl = M.build(ITEMS, NOW, null);
  assert.equal(tl.rows.length, ITEMS.length);
  const [lo, hi] = tl.domain;
  const lo0 = NOW - 12 * D, hi0 = NOW + 24 * D, pad = (hi0 - lo0) * 0.03;
  assert.equal(lo, lo0 - pad); assert.equal(hi, hi0 + pad);
  const by = Object.fromEntries(tl.rows.map((r) => [r.item.id, r]));
  const x = (t) => (t - lo) / (hi - lo);
  assert.ok(Math.abs(by.t1.x0 - x(NOW - 8 * D)) < 1e-12 && Math.abs(by.t1.x1 - x(NOW + 3 * D)) < 1e-12);
  assert.ok(Math.abs(tl.now - x(NOW)) < 1e-12);
  assert.equal(by.t2.x1 !== null, true, "a completed item ends at its completion");
  assert.ok(Math.abs(by.t2.x1 - x(NOW - 3 * D)) < 1e-12);
  assert.deepEqual([by.g1.pointKind, by.t5.pointKind], ["milestone", "deadline"]);
  assert.deepEqual([by.t4.x0, by.t4.point], [null, null], "undated: no mark");
  assert.deepEqual([by.w1.x0, by.w1.point], [null, null], "an invalid date is no date");
  for (const r of tl.rows) for (const v of [r.x0, r.x1, r.point]) if (v !== null) assert.ok(v >= 0 && v <= 1, `${r.item.id} within the domain`);
  assert.equal(tl.datable, 7);
});

test("model: edge cases - all dates equal, one dated item, start after deadline, invalid dates", () => {
  const same = M.build([it("a", { deadline: iso(2) }), it("b", { deadline: iso(2) })], NOW);
  assert.ok(same.domain && same.domain[1] > same.domain[0], "equal dates still give a domain (padded by half a day at least)");
  assert.ok(same.rows.every((r) => r.point !== null && r.point > 0 && r.point < 1));
  assert.equal(M.build([it("a", { deadline: iso(2) }), it("b", {})], NOW).domain, null, "one dated item has no axis");
  assert.equal(M.build([it("a", { deadline: "nope" }), it("b", { deadline: "nope" })], NOW).domain, null, "invalid dates are not dated");
  assert.equal(M.build([], NOW).domain, null);
  const rev = M.build([it("a", { start_at: iso(5), deadline: iso(1) }), it("b", { deadline: iso(3) })], NOW);
  const a = rev.rows[0];
  assert.deepEqual([a.x0, a.pointKind], [null, "deadline"], "a start after the deadline is drawn as a due point, never a negative bar");
  const bare = M.build([it("a", { deadline: "2026-12-20" }), it("b", { deadline: "2026-12-22" })], NOW);
  assert.equal(M.itemSpan(bare.rows[0].item).end, Date.UTC(2026, 11, 20) + D - 1000, "a bare date is due at its end");
  assert.equal(M.build([it("g", { category: "checkpoint", start_at: iso(-30), deadline: iso(1) }), it("b", { deadline: iso(2) })], NOW).rows.find((r) => r.item.id === "g").pointKind, "milestone");
});

test("model: ticks are bounded, fixed en-US UTC, inside the domain", () => {
  const lo = Date.UTC(2026, 11, 1), hi = Date.UTC(2026, 11, 29);
  const ticks = M.timeTicks(lo, hi);
  assert.ok(ticks.length >= 2 && ticks.length <= 9);
  assert.ok(ticks.every((t) => t.at >= lo && t.at <= hi));
  assert.match(ticks[0].label, /^[A-Z][a-z]{2} \d{1,2}$/);
  assert.ok(M.timeTicks(lo, Date.UTC(9999, 0, 1)).length <= 9, "an outlier date must not yield thousands of ticks");
  assert.equal(M.timeTicks(Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 3))[0].label, "Jan 1");
});

// ---- the drawn view --------------------------------------------------------------------------------------------------------------
test("rows in tree order with depth, status dots, bold containers, full titles in title attributes", { skip }, async (t) => {
  const { page, errors } = await open(t);
  await page.waitForSelector(".tvt-item");
  const rows = await page.$$eval(".tvt-item", (n) => n.map((r) => ({ id: r.dataset.id, pad: parseFloat(r.querySelector(".tvt-title").style.paddingLeft), title: r.querySelector(".tvt-title").title, bold: r.querySelector(".tvt-title").classList.contains("tvt-container") })));
  assert.deepEqual(rows.map((r) => r.id), ["i1", "e1", "t1", "t2", "t3", "t4", "g1", "e2", "t5", "w1"]);
  assert.deepEqual(rows.map((r) => r.pad), [6, 16, 26, 26, 26, 26, 16, 16, 26, 26]);
  assert.deepEqual(rows.filter((r) => r.bold).map((r) => r.id), ["i1", "e1", "e2"]);
  assert.equal(rows.find((r) => r.id === "t3").title, ITEMS.find((i) => i.id === "t3").title);
  assert.match(await page.textContent(".tvt-foot"), /^7 of 10 items are dated; undated items are listed without a bar\.$/);
  assert.equal(await page.locator(".tvt-legend .tvt-leg").count(), 7);
  assert.deepEqual(errors, []);
});

test("bar position and width in the DOM equal the model's; marks, overdue frame, hollow open bar", { skip }, async (t) => {
  const { page } = await open(t);
  const tl = M.build(ITEMS, NOW, null);
  const got = await page.$$eval("[data-bar], [data-point]", (n) => n.map((m) => ({ id: m.dataset.bar || m.dataset.point, kind: m.dataset.bar ? "bar" : "point", left: m.style.left, width: m.style.width, cls: m.className })));
  const p = (v) => `${(v * 100).toFixed(3)}%`;
  const num = (s) => parseFloat(s);          // the browser prints 2.830% as 2.83%
  for (const r of tl.rows) {
    const g = got.find((x) => x.id === r.item.id);
    if (r.x0 !== null) { assert.equal(g.kind, "bar"); assert.equal(num(g.left), num(p(r.x0))); assert.match(g.width, /^max\(4px, [\d.]+%\)$/); assert.equal(num(g.width.replace(/^max\(4px, /, "")), num(p(r.x1 - r.x0))); }
    else if (r.point !== null) { assert.equal(g.kind, "point"); assert.equal(num(g.left), num(p(r.point))); }
    else assert.equal(g, undefined, `${r.item.id} has no mark`);
  }
  const by = Object.fromEntries(got.map((g) => [g.id, g]));
  assert.match(by.i1.cls, /tvt-span-container/);
  assert.match(by.t3.cls, /tvt-overdue/);
  assert.doesNotMatch(by.t1.cls, /tvt-overdue/);
  assert.match(by.g1.cls, /tvt-gate/);
  assert.match(by.t5.cls, /tvt-due/);
  assert.equal(await page.locator('.tvt-hollow[data-bar="t4"], .tvt-hollow[data-bar="e2"]').count(), 0);
  // geometry: the rendered bar sits where the percentage says, inside its lane
  const box = await page.evaluate(() => {
    const lane = document.querySelector('.tvt-item[data-id="t1"] .tvt-lane').getBoundingClientRect();
    const bar = document.querySelector('[data-bar="t1"]').getBoundingClientRect();
    return { lane: [lane.left, lane.width], bar: [bar.left, bar.width] };
  });
  const r1 = tl.rows.find((r) => r.item.id === "t1");
  assert.ok(Math.abs(box.bar[0] - (box.lane[0] + r1.x0 * box.lane[1])) < 1.5);
  assert.ok(Math.abs(box.bar[1] - (r1.x1 - r1.x0) * box.lane[1]) < 1.5);
  // the status colour of an in-progress bar is the shared one, an open one is hollow
  assert.equal(await page.$eval('[data-bar="t1"]', (b) => b.style.background.replace(/\s/g, "")), "rgb(192,138,30)");
  assert.equal(await page.locator('[data-bar="t3"]').evaluate((b) => b.style.background.replace(/\s/g, "")), "rgb(176,48,106)");
  assert.equal(await page.locator("[data-bar].tvt-hollow").count(), 0, "all fixture bars have a status colour");
});

test("an open item with a span is drawn hollow", { skip }, async (t) => {
  const items = [it("a", { start_at: iso(-3), deadline: iso(3) }), it("b", { status: "complete", start_at: iso(-3), deadline: iso(1) })];
  const { page } = await open(t, { items });
  assert.match(await page.getAttribute('[data-bar="a"]', "class"), /tvt-hollow/);
  assert.doesNotMatch(await page.getAttribute('[data-bar="b"]', "class"), /tvt-hollow/);
});

test("the filter hides what does not match, ancestors stay; a filter that leaves under two dated items shows the hint", { skip }, async (t) => {
  const { page } = await open(t);
  await page.fill("#tasks-filter", "cookie");
  await page.waitForTimeout(260);                     // the filter applies once typing pauses (200 ms)
  assert.deepEqual(await page.$$eval(".tvt-item", (n) => n.map((r) => r.dataset.id)), ["i1", "e1", "t2"]);
  await page.fill("#tasks-filter", "zzz-nothing");
  await page.waitForTimeout(260);                     // the filter applies once typing pauses (200 ms)
  assert.match(await page.textContent("#tasks-host"), /No items match these filters/);
  await page.fill("#tasks-filter", "Announce");
  await page.waitForTimeout(260);                     // the filter applies once typing pauses (200 ms)
  assert.deepEqual(await page.$$eval(".tvt-item", (n) => n.map((r) => r.dataset.id)), ["i1", "e2", "t5"], "the ancestors of the match stay");
});

test("fewer than two dated items: the empty hint, exact text", { skip }, async (t) => {
  const items = [it("a", { deadline: iso(2) }), it("b", {}), it("c", { deadline: "garbage" })];
  const { page, errors } = await open(t, { items });
  assert.equal((await page.textContent("#tasks-host")).trim(), "Not enough dated items for a timeline - give at least two items a deadline. The list view shows everything.");
  assert.equal(await page.locator(".tvt").count(), 0);
  assert.deepEqual(errors, []);
});

test("an item with an unknown status and kind does not crash the view and renders as itself", { skip }, async (t) => {
  const { page, errors } = await open(t);
  assert.match(await page.textContent('.tvt-item[data-id="w1"]'), /Unknown kind and status/);
  assert.equal(await page.getAttribute('.tvt-item[data-id="w1"] .tv-dot', "title"), "weird");
  assert.deepEqual(errors, []);
});

test("click and Enter or Space on a row open it: a knowledge-base item asks the console for its entry; a bar click too", { skip }, async (t) => {
  const { page } = await open(t);
  const docs = () => page.evaluate(() => window.__posted.filter((m) => m.type === "api" && /\/plugins\/corvin-knowledge\/doc\//.test(m.path)).map((m) => `${m.method} ${m.path}`));
  await page.click('.tvt-item[data-id="t1"] .tvt-title');
  assert.deepEqual(await docs(), [`GET /v1/console/plugins/corvin-knowledge/doc/${uid(3)}?project=demo`]);
  await page.evaluate(() => document.querySelector("#reader-back").click());
  await page.focus('.tvt-item[data-id="e1"]');
  await page.keyboard.press("Enter");
  assert.equal((await docs()).at(-1), `GET /v1/console/plugins/corvin-knowledge/doc/${uid(2)}?project=demo`);
  await page.evaluate(() => document.querySelector("#reader-back").click());
  await page.focus('.tvt-item[data-id="g1"]');
  await page.keyboard.press(" ");
  assert.equal((await docs()).at(-1), `GET /v1/console/plugins/corvin-knowledge/doc/${uid(7)}?project=demo`);
  await page.evaluate(() => document.querySelector("#reader-back").click());
  await page.locator('[data-bar="t2"]').click();
  assert.equal((await docs()).at(-1), `GET /v1/console/plugins/corvin-knowledge/doc/${uid(4)}?project=demo`);
  // the view is read-only: nothing but GETs went out
  assert.deepEqual(await page.evaluate(() => window.__posted.filter((m) => m.type === "api" && m.method !== "GET").length), 0);
});

test("an item without a knowledge-base reference opens the plain reader", { skip }, async (t) => {
  const { page } = await open(t);
  await page.click('.tvt-item[data-id="w1"]');
  assert.match(await page.textContent("#reader-body"), /Unknown kind and status/);
});

for (const width of [360, 420, 520, 900]) {
  test(`at ${width}px the page is not wider than the viewport; the axis scrolls inside its own container; titles ellipsise`, { skip }, async (t) => {
    const { page } = await open(t, { width });
    const m = await page.evaluate(() => {
      const sc = document.querySelector(".tvt-scroll");
      const long = document.querySelector('.tvt-item[data-id="t3"] .tvt-name');
      return { doc: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, sc: sc.clientWidth, scW: sc.scrollWidth, cut: long.scrollWidth > long.clientWidth, title: document.querySelector(".tvt-title").getBoundingClientRect().width };
    });
    assert.ok(m.doc <= m.vw, `scrollWidth ${m.doc} <= ${m.vw}`);
    if (width < 560) assert.ok(m.scW > m.sc, "the axis is wider than its container and scrolls there");
    assert.ok(m.title >= 112 && m.title <= 240, `title column ${m.title}`);
    if (width <= 520) assert.equal(m.cut, true, "the long title is ellipsised, not wrapped");
  });
}

test("the tooltip shows title, status, dates and progress, and stays inside the window at every corner", { skip }, async (t) => {
  const { page } = await open(t, { width: 360, height: 700 });
  await page.hover('[data-bar="t1"]');
  const tip = page.locator(".tvt-tip");
  const txt = await tip.textContent();
  assert.match(txt, /T-0001 · Password reset mail/);
  assert.match(txt, /In progress/);
  assert.match(txt, /Start Dec 6, \d\d:\d\d UTC/);
  assert.match(txt, /Due Dec 17, \d\d:\d\d UTC/);
  assert.match(txt, /Progress 40%/);
  await page.hover('[data-point="t5"]');
  assert.match(await tip.textContent(), /Due Jan 5/);
  const inside = async () => tip.evaluate((n) => { const r = n.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= document.documentElement.clientWidth && r.bottom <= document.documentElement.clientHeight; });
  assert.equal(await inside(), true, "right-hand mark");
  for (const sel of ['[data-bar="i1"]', '[data-point="g1"]', '[data-bar="t3"]']) { await page.hover(sel); assert.equal(await inside(), true, sel); }
  // a mark at the bottom edge of a short window
  await page.setViewportSize({ width: 360, height: 360 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator('[data-point="t5"]').scrollIntoViewIfNeeded();
  await page.hover('[data-point="t5"]');
  assert.equal(await inside(), true, "bottom edge");
  await page.mouse.move(2, 2);
  assert.equal(await page.locator(".tvt-tip").count(), 0, "it goes away with the pointer");
});

test("keyboard focus shows the same tooltip, switching away removes it and the view", { skip }, async (t) => {
  const { page } = await open(t);
  await page.focus('.tvt-item[data-id="t1"]');
  assert.match(await page.textContent(".tvt-tip"), /Password reset mail/);
  await page.click('#tasks-views [data-tv="list"]');
  assert.equal(await page.locator(".tvt-tip, .tvt").count(), 0);
});

const LIGHT = { "--vscode-foreground": "#1f2328", "--vscode-sideBar-background": "#f6f6f6", "--vscode-descriptionForeground": "#656d76", "--vscode-panel-border": "#d0d7de", "--vscode-errorForeground": "#cf222e", "--vscode-button-background": "#0969da" };
for (const theme of ["dark", "light"]) {
  test(`screenshot ${theme}, 420 px wide`, { skip }, async (t) => {
    const { page } = await open(t, { width: 420, height: 640 });
    if (theme === "light") await page.evaluate((v) => { for (const [k, x] of Object.entries(v)) document.documentElement.style.setProperty(k, x); }, LIGHT);   // CSSOM: the CSP forbids a style element
    await page.hover('[data-bar="t1"]');
    await page.screenshot({ path: `${SHOTS}/timeline-${theme}.png` });
    await page.mouse.move(2, 2);
    await page.evaluate(() => { document.querySelector(".tvt-scroll").scrollLeft = 9999; });
    await page.screenshot({ path: `${SHOTS}/timeline-${theme}-scrolled.png` });
  });
}
