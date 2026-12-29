// The Graph view of the task switcher (plugin ADR-0007): the pure layout (no overlap, levels follow depth, deterministic, fast) and the drawn view in a
// real Chromium: the whole graph is in view after load, resize, Fit, double-click and after the user zoomed or moved it; labels stay inside their boxes;
// counts, initiative switch, filter dimming, opening an item, no horizontal overflow, dispose. Screenshots go to /tmp/tv-shots.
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

// ---- the fixture ---------------------------------------------------------------------------------------------------------------------
let seq = 0, uidN = 0;
const uid = () => `01HZZZZZZZZZZZZZZZZZZZ${String(++uidN).padStart(4, "0")}`;
function mk(id, kind, title, status, parent, extra = {}) {
  return { id, kind, title, status, parent_id: parent, child_ids: [], depends_on: [], waiting_on: [], sort_key: seq++, external_ref: `kb:${uid()}@demo`, updated_at: "2026-12-01T10:00:00Z", ...extra };
}
function link(items) {
  const by = new Map(items.map((i) => [i.id, i]));
  for (const i of items) if (i.parent_id && by.has(i.parent_id)) by.get(i.parent_id).child_ids.push(i.id);
  return items;
}
const LONG = "T-0099 · A very long task title that cannot possibly fit into one box of the graph and must be cut with an ellipsis";
function alpha() {
  return [
    mk("a0", "initiative", "I-01 · Alpha platform", "in_progress", null),
    mk("e1", "epic", "E-001 · Login", "in_progress", "a0"),
    mk("e2", "epic", "E-002 · Billing", "open", "a0"),
    mk("e3", "epic", "E-003 · Reporting", "blocked", "a0"),
    mk("s1", "story", "S-1 · Password reset", "in_progress", "e1"),
    mk("s2", "story", "S-2 · Sessions", "complete", "e1"),
    mk("t1", "task", "T-0001 · Reset mail", "open", "s1"),
    mk("t2", "task", "T-0002 · Reset form", "in_progress", "s1", { running_runs: 1 }),
    mk("t3", "task", LONG, "complete", "s1"),
    mk("t4", "task", "T-0004 · Token expiry", "open", "s1"),
    mk("st1", "subtask", "ST-1 · Clock source", "open", "t4"),
    mk("st2", "subtask", "ST-2 · Test with skew", "complete", "t4"),
    mk("t5", "task", "T-0005 · Cookie flags", "complete", "s2"),
    mk("x1", "task", "T-9000 · Outside prerequisite", "open", "b0"),
    mk("t6", "task", "T-0006 · Invoice PDF", "open", "e2", { depends_on: ["t5", "x1"] }),
    mk("t7", "task", "T-0007 · Tax rules", "open", "e2", { depends_on: ["t2"], waiting_on: ["t2"] }),
    mk("g1", "task", "G-1 · Legal review", "open", "e2", { category: "gate" }),
    mk("g2", "task", "G-2 · Security sign-off", "blocked", "e2", { category: "gate" }),
    mk("w1", "mystery", "Strange thing", "weird", "e3"),
    mk("w2", "task", "T-0008 · Export", "blocked", "e3"),
    mk("w3", "task", "T-0009 · Scheduler", "open", "e3"),
    mk("u1", "task", "T-0010 · Loose task, no initiative", "open", null),
  ];
}
function small() {
  return [
    mk("b0", "initiative", "I-02 · Small one", "open", null),
    mk("be", "epic", "E-010 · Only epic", "open", "b0"),
    mk("bt1", "task", "T-0100 · First", "open", "be"),
    mk("bt2", "task", "T-0101 · Second", "complete", "be", { depends_on: ["bt1"] }),
  ];
}
function big() {
  const out = [mk("c0", "initiative", "I-03 · Big migration", "in_progress", null)];
  for (let e = 0; e < 5; e++) {
    out.push(mk(`ce${e}`, "epic", `E-02${e} · Area ${e}`, "in_progress", "c0"));
    for (let t = 0; t < 49; t++) out.push(mk(`ct${e}-${t}`, "task", `T-${e}${String(t).padStart(3, "0")} · Migrate module ${e}.${t}`, ["open", "in_progress", "complete", "blocked"][(e + t) % 4], `ce${e}`));
  }
  return out;
}
const ALL = link([...alpha(), ...small(), ...big()]);
const tuid = (id) => /kb:([0-9A-Z]{26})@/.exec(ALL.find((i) => i.id === id).external_ref)[1];

async function open(t, { items = ALL, viewport = { width: 520, height: 760 }, scheme = "dark", view = "graph", pick } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, colorScheme: scheme });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const fix = {
    "GET /v1/console/projects": { projects: [{ id: "demo", title: "Demo app", path: "/p/demo" }] },
    "GET /v1/console/task-tracking/items?scope=project:demo": { items },
  };
  await page.addInitScript((f) => {
    window.__posted = [];
    window.__ro = { made: 0, disconnected: 0 };     // only the observers of the graph surface
    const RO = window.ResizeObserver;
    window.ResizeObserver = class extends RO {
      observe(el, o) { if (el.classList && el.classList.contains("tv-g-surface")) { this.__g = true; window.__ro.made++; } super.observe(el, o); }
      disconnect() { if (this.__g) { this.__g = false; window.__ro.disconnected++; } super.disconnect(); }
    };
    window.acquireVsCodeApi = () => ({ postMessage: (m) => {
      window.__posted.push(m);
      if (m.type === "api") {
        const key = `${m.method} ${m.path}`;
        setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: key in f ? { type: "apiResult", id: m.id, ok: true, data: f[key] } : { type: "apiResult", id: m.id, ok: false, error: { message: `no fixture for ${key}` } } })), 5);
      }
    } });
  }, fix);
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo app" }, folder: { id: "demo" }, sep: "/" });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-summary .pill");
  if (view) await page.click(`#tasks-views [data-tv="${view}"]`);
  if (pick) { await page.selectOption(".tv-g-select", pick); }
  if (view === "graph") await page.waitForSelector("#tasks-host > *");
  if (view === "graph" && items.length) await page.waitForSelector(".tv-g-surface");
  return { page, send, errors };
}

/** Every node box and frame, in screen px, against the drawing area; returns the worst free margin. */
async function margins(page) {
  return page.evaluate(() => {
    const s = document.querySelector(".tv-g-surface").getBoundingClientRect();
    let min = Infinity, n = 0;
    for (const e of document.querySelectorAll(".tv-g-box, .tv-g-frame rect")) {
      const r = e.getBoundingClientRect();
      n++;
      min = Math.min(min, r.left - s.left, r.top - s.top, s.right - r.right, s.bottom - r.bottom);
    }
    return { min, n, w: s.width, h: s.height };
  });
}
const viewK = (page) => page.evaluate(() => Number(/scale\(([^)]+)\)/.exec(document.querySelector(".tv-g-world").getAttribute("transform"))[1]));
async function assertWholeGraph(page, what) {
  const m = await margins(page);
  assert.ok(m.n > 0, `${what}: nodes drawn`);
  assert.ok(m.min >= 15.5, `${what}: every box has >= 16 px free (worst ${m.min.toFixed(1)})`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle(page) { await sleep(120); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); }

// ---- the model -----------------------------------------------------------------------------------------------------------------------
function loadModel() {
  const holder = {};
  for (const f of ["tv-0-common.js", "tv-graph.js"]) new Function("window", readFileSync(join(root, "shared/webview", f), "utf8"))(holder);
  return holder.TaskViews.graphModel;
}
const G = loadModel();

test("layout: no two boxes or frames overlap, levels follow the depth, parents sit above their parts", () => {
  for (const scope of ["a0", "b0", "c0", G.LOOSE_SCOPE]) {
    const inScope = G.scopeItems(ALL, scope, false);
    const ext = G.externalIds(ALL, scope);
    const L = G.treeLayout(inScope, ext);
    assert.equal(L.nodes.length, inScope.length, `${scope}: every item is placed once`);
    assert.equal(new Set(L.nodes.map((n) => n.id)).size, L.nodes.length);
    const rects = L.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, w: G.NODE_W, h: G.NODE_H }));
    const hit = (a, b) => a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6;
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) assert.ok(!hit(rects[i], rects[j]), `${scope}: ${rects[i].id} overlaps ${rects[j].id}`);
    const frames = L.frames.map((f) => ({ id: f.id, x: f.x, y: f.y, w: f.w, h: f.h }));
    for (let i = 0; i < frames.length; i++) for (let j = i + 1; j < frames.length; j++) assert.ok(!hit(frames[i], frames[j]), `${scope}: frames overlap`);
    for (const f of L.frames) for (const r of rects) {
      const inside = r.x >= f.x && r.y >= f.y && r.x + r.w <= f.x + f.w && r.y + r.h <= f.y + f.h;
      if (f.partIds.includes(r.id)) assert.ok(inside, `${r.id} lies inside its frame`);
      else assert.ok(!hit(r, f), `${scope}: ${r.id} must not touch frame ${f.id}`);
    }
    const pos = new Map(L.nodes.map((n) => [n.id, n]));
    for (const e of L.edges.filter((e) => e.kind === "hierarchy")) {
      const p = pos.get(e.source), c = pos.get(e.target) || L.frames.find((f) => f.id === e.target);
      assert.ok(c.y >= p.y + G.NODE_H + G.GAP_LEVEL - 1e-6, `${scope}: ${e.id} goes down one level`);
    }
    // depth: the roots are at 0, a level is never above the one before it
    for (const n of L.nodes.filter((n) => n.depth === 0)) assert.equal(n.y, 0);
    const minY = new Map();
    for (const n of L.nodes) if (n.depth >= 0) minY.set(n.depth, Math.min(minY.get(n.depth) ?? Infinity, n.y));
    for (const [d, y] of minY) if (d > 0) assert.ok(y > minY.get(d - 1), `${scope}: depth ${d} is below depth ${d - 1}`);
    for (const n of L.nodes.filter((n) => n.depth === -1)) assert.ok(n.x + G.NODE_W < Math.min(...L.nodes.filter((q) => q.depth >= 0).map((q) => q.x)), "outside prerequisites stand left of the tree");
  }
  const a = G.treeLayout(G.scopeItems(ALL, "a0", false), G.externalIds(ALL, "a0"));
  const depths = Object.fromEntries(a.nodes.map((n) => [n.id, n.depth]));
  assert.deepEqual([depths.a0, depths.e1, depths.s1, depths.t4, depths.st1, depths.x1], [0, 1, 2, 3, 4, -1], "initiative > epic > story > task > subtask, the outside item at -1");
  assert.ok(a.frames.some((f) => f.groupKey === "gate" && f.count === 2), "the two gates share a labelled frame");
});

test("layout: deterministic, independent of input order and of status; survives cycles, unknown values and a missing parent", () => {
  const items = G.scopeItems(ALL, "a0", false), ext = G.externalIds(ALL, "a0");
  const a = G.treeLayout(items, ext), b = G.treeLayout([...items].reverse(), ext);
  const norm = (L) => JSON.stringify(L.nodes.map((n) => [n.id, n.x, n.y, n.depth]).sort());
  assert.equal(norm(a), norm(b));
  const flipped = items.map((i) => ({ ...i, status: i.status === "open" ? "complete" : i.status }));
  assert.equal(norm(G.treeLayout(flipped, ext)), norm(a), "a status poll recolours without moving");
  const cyc = [{ id: "p", kind: "epic", title: "P", status: "open", parent_id: "q" }, { id: "q", kind: "epic", title: "Q", status: "open", parent_id: "p" }, { id: "z", kind: "task", title: null, status: null, parent_id: "gone", depends_on: ["z", "nope"] }];
  const c = G.treeLayout(cyc, new Set());
  assert.equal(c.nodes.length, 3, "a parent cycle and an orphan are still drawn");
  assert.ok(c.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
  assert.equal(G.nodeState({ id: "z", kind: "?", status: "weird" }), "idle");
  assert.equal(G.treeLayout([], new Set()).nodes.length, 0);
});

test("layout: 250 nodes in well under 300 ms, and the picture is not a 25 000 px strip", () => {
  const items = G.scopeItems(ALL, "c0", false);
  assert.ok(items.length >= 250, `fixture has ${items.length} nodes`);
  G.treeLayout(items, new Set());
  const t0 = performance.now();
  const L = G.treeLayout(items, new Set());
  const ms = performance.now() - t0;
  assert.ok(ms < 300, `${ms.toFixed(1)} ms`);
  const w = L.bounds.x1 - L.bounds.x0, h = L.bounds.y1 - L.bounds.y0;
  assert.ok(w / h > 0.6 && w / h < 3.2, `aspect ${(w / h).toFixed(2)} (${w.toFixed(0)} x ${h.toFixed(0)})`);
  // one epic of 250 tasks is one wide block, not one narrow tower
  const flat = [{ id: "r", kind: "epic", title: "R", status: "open", parent_id: null }, ...Array.from({ length: 250 }, (_, i) => ({ id: `k${i}`, kind: "task", title: `K${i}`, status: "open", parent_id: "r", sort_key: i }))];
  const F = G.treeLayout(flat, new Set());
  const fw = F.bounds.x1 - F.bounds.x0, fh = F.bounds.y1 - F.bounds.y0;
  assert.ok(fw / fh > 0.7 && fw / fh < 2.5, `flat aspect ${(fw / fh).toFixed(2)}`);
});

test("fit: the box lands inside the area with the padding on every side, for any area shape", () => {
  const L = G.treeLayout(G.scopeItems(ALL, "a0", false), G.externalIds(ALL, "a0"));
  for (const [w, h] of [[300, 280], [520, 300], [200, 600], [1200, 700], [60, 60]]) {
    const tr = G.fitTransform(L.bounds, w, h, 20, 1);
    const x0 = L.bounds.x0 * tr.k + tr.tx, x1 = L.bounds.x1 * tr.k + tr.tx, y0 = L.bounds.y0 * tr.k + tr.ty, y1 = L.bounds.y1 * tr.k + tr.ty;
    assert.ok(x0 >= 19.5 && y0 >= 19.5 && x1 <= w - 19.5 && y1 <= h - 19.5 || w < 100, `${w}x${h}`);
    assert.ok(tr.k <= 1);
  }
});

test("counts: the model counts the work items by state like the console (containers do not count)", () => {
  const items = G.scopeItems(ALL, "a0", false).filter((i) => !G.externalIds(ALL, "a0").has(i.id));
  const c = G.stateCounts(items);
  // work items: t1 ready, t2 running, t3 done, t4 ready, st1 ready, st2 done, t5 done, t6 ready, t7 waiting, g1 ready, g2 blocked, w1 idle(mystery kind is no container),
  // w2 blocked, w3 ready
  assert.deepEqual(c, { running: 1, active: 0, ready: 6, waiting: 1, blocked: 2, done: 3, idle: 1 });
});

// ---- the drawing ---------------------------------------------------------------------------------------------------------------------
test("the graph draws the default initiative with a chooser, legend and breakdown line; unknown status or kind does not crash", { skip }, async (t) => {
  const { page, errors } = await open(t, { viewport: { width: 420, height: 800 } });
  // default = the one where something runs
  assert.equal(await page.inputValue(".tv-g-select"), "a0");
  const opts = await page.$$eval(".tv-g-select option", (o) => o.map((x) => x.value));
  assert.deepEqual(opts.sort(), ["__loose", "a0", "b0", "c0"].sort());
  const ids = await page.$$eval(".tv-g-node", (n) => n.map((x) => x.dataset.id).sort());
  assert.deepEqual(ids, G.scopeItems(ALL, "a0", false).map((i) => i.id).sort());
  const weird = await page.$eval('.tv-g-node[data-id="w1"]', (n) => ({ status: n.dataset.status, title: n.querySelector("title").textContent, label: n.getAttribute("aria-label") }));
  assert.equal(weird.status, "weird");
  assert.match(weird.label, /weird/i, "an unknown status is named, not hidden");
  assert.match(await page.textContent(".tv-g-info"), /Alpha platform/);
  const legend = await page.$$eval(".tv-g-chip", (c) => Object.fromEntries(c.map((x) => [x.dataset.state, Number(x.dataset.count)])));
  assert.deepEqual(legend, { running: 1, active: 0, ready: 6, waiting: 1, blocked: 2, done: 3, idle: 1 });
  assert.match(await page.textContent(".tv-g-legend"), /Ready to start\s*6/);
  // status is never colour alone: every node carries its status as text in the accessible name and a mark
  const bare = await page.$$eval(".tv-g-node", (n) => n.filter((x) => !x.querySelector(".tv-g-mark") || !/./.test(x.getAttribute("aria-label") || "")).length);
  assert.equal(bare, 0);
  await assertWholeGraph(page, "load");
  assert.deepEqual(errors, []);
});

test("fit: the whole graph is in view after load, after resize 360 -> 700 -> 420, after Fit and double-click, after zooming and panning", { skip }, async (t) => {
  const { page, errors } = await open(t, { viewport: { width: 360, height: 760 } });
  await assertWholeGraph(page, "360 load");
  for (const w of [700, 420, 520, 360]) {
    await page.setViewportSize({ width: w, height: 760 });
    await settle(page);
    await assertWholeGraph(page, `resize ${w}`);
  }
  // height changes too
  await page.setViewportSize({ width: 420, height: 420 });
  await settle(page);
  await assertWholeGraph(page, "short window");
  await page.setViewportSize({ width: 420, height: 760 });
  await settle(page);
  const k0 = await viewK(page);

  const s = await page.$eval(".tv-g-surface", (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  // wheel zoom in, then drag the picture away: it is no longer whole
  await page.mouse.move(s.x + s.w / 2, s.y + s.h / 2);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -200);
  await settle(page);
  assert.ok(await viewK(page) > k0 * 1.5, "the wheel zooms in");
  await page.mouse.move(s.x + 30, s.y + 30);
  await page.mouse.down(); await page.mouse.move(s.x + 150, s.y + 110, { steps: 6 }); await page.mouse.up();
  assert.ok((await margins(page)).min < 15, "zoomed and moved: no longer whole");
  await page.click(".tv-g-fit");
  await assertWholeGraph(page, "Fit button");
  assert.ok(Math.abs((await viewK(page)) - k0) < 1e-3, "Fit returns to the same picture");

  await page.click(".tv-g-zoom >> nth=1");     // +
  await page.click(".tv-g-zoom >> nth=1");
  assert.ok(await viewK(page) > k0 * 1.4);
  await page.click(".tv-g-zoom >> nth=0");     // -
  await page.mouse.move(s.x + 30, s.y + 30);
  await page.mouse.down(); await page.mouse.move(s.x + 90, s.y + 60, { steps: 4 }); await page.mouse.up();
  await page.mouse.dblclick(s.x + s.w - 6, s.y + s.h - 6);     // an empty corner
  await assertWholeGraph(page, "double click");
  // far out and far in stay bounded
  for (let i = 0; i < 30; i++) await page.click(".tv-g-zoom >> nth=0");
  assert.ok(await viewK(page) >= 0.02 - 1e-9);
  await page.click(".tv-g-fit");
  assert.deepEqual(errors, []);
});

test("labels: from enough zoom on they are drawn, never cut at the box edge, long titles end in an ellipsis with the full text on hover", { skip }, async (t) => {
  const { page, errors } = await open(t, { viewport: { width: 520, height: 760 }, pick: "b0" });
  assert.ok(await viewK(page) >= 0.5, "the small initiative fits at a readable zoom");
  const check = async (what) => {
    const bad = await page.evaluate(() => {
      const out = [];
      for (const g of document.querySelectorAll(".tv-g-node")) {
        const b = g.querySelector(".tv-g-box").getBoundingClientRect();
        for (const t of g.querySelectorAll(".tv-g-txt")) {
          const r = t.getBoundingClientRect();
          if (r.width === 0) out.push(`${g.dataset.id}: hidden`);
          else if (r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5) out.push(`${g.dataset.id}: ${t.textContent} sticks out`);
        }
      }
      return out;
    });
    assert.deepEqual(bad, [], what);
  };
  await check("small initiative");
  await page.selectOption(".tv-g-select", "a0");
  for (let i = 0; i < 4; i++) await page.click(".tv-g-zoom >> nth=1");
  assert.ok(await viewK(page) >= 0.5);
  await check("zoomed Alpha");
  const long = await page.$eval('.tv-g-node[data-id="t3"]', (n) => ({ shown: n.querySelector(".tv-g-title").textContent, tip: n.querySelector("title").textContent }));
  assert.match(long.shown, /…$/);
  assert.ok(long.shown.length < 40);
  assert.ok(long.tip.startsWith("T-0099 · A very long task title that cannot possibly fit into one box of the graph and must be cut with an ellipsis"));
  await page.click(".tv-g-fit");
  assert.deepEqual(errors, []);
});

test("switching the initiative redraws; the chosen one survives a filter redraw; Loose items have their own graph", { skip }, async (t) => {
  const { page, errors } = await open(t);
  await page.selectOption(".tv-g-select", "b0");
  assert.deepEqual(await page.$$eval(".tv-g-node", (n) => n.map((x) => x.dataset.id).sort()), ["b0", "bt1", "bt2", "be", "x1"].sort());
  assert.deepEqual(await page.$$eval(".tv-g-chip", (c) => Object.fromEntries(c.map((x) => [x.dataset.state, Number(x.dataset.count)]))), { running: 0, active: 0, ready: 2, waiting: 0, blocked: 0, done: 1 });
  await assertWholeGraph(page, "small initiative");
  await page.fill("#tasks-filter", "First");
  await page.waitForSelector('.tv-g-node[data-id="bt1"]');
  assert.equal(await page.inputValue(".tv-g-select"), "b0", "the redraw for the filter keeps the initiative");
  await page.fill("#tasks-filter", "");
  await page.selectOption(".tv-g-select", "__loose");
  assert.deepEqual(await page.$$eval(".tv-g-node", (n) => n.map((x) => x.dataset.id)), ["u1"]);
  await assertWholeGraph(page, "loose");
  await page.selectOption(".tv-g-select", "c0");
  assert.equal(await page.locator(".tv-g-node").count(), 251);
  await page.click(".tv-g-done");
  assert.equal(await page.getAttribute(".tv-g-done", "aria-pressed"), "true");
  const left = await page.locator(".tv-g-node").count();
  assert.ok(left < 251 && left > 150, `hide done keeps open work (${left})`);
  await assertWholeGraph(page, "hide done");
  assert.deepEqual(errors, []);
});

test("an initiative with 250 nodes: drawn quickly, whole in view, every box still has its status mark, overlap-free on screen", { skip }, async (t) => {
  const { page, errors } = await open(t, { viewport: { width: 420, height: 800 } });
  const t0 = Date.now();
  await page.selectOption(".tv-g-select", "c0");
  await page.waitForFunction(() => document.querySelectorAll(".tv-g-node").length === 251);
  const ms = Date.now() - t0;
  assert.ok(ms < 3000, `switch took ${ms} ms`);
  await assertWholeGraph(page, "250 nodes");
  assert.equal(await page.locator(".tv-g-node .tv-g-mark").count(), 251);
  assert.ok(await page.evaluate(() => document.querySelector(".tv-g-svg").classList.contains("tv-g-lo")), "far out: marks and colours only");
  const overlap = await page.evaluate(() => {
    const r = [...document.querySelectorAll(".tv-g-box")].map((e) => e.getBoundingClientRect());
    let n = 0;
    for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (r[i].left < r[j].right - 0.01 && r[j].left < r[i].right - 0.01 && r[i].top < r[j].bottom - 0.01 && r[j].top < r[i].bottom - 0.01) n++;
    return n;
  });
  assert.equal(overlap, 0);
  const legend = await page.$$eval(".tv-g-chip", (c) => c.reduce((s, x) => s + Number(x.dataset.count), 0));
  assert.equal(legend, 245, "the legend counts the 245 tasks, not the containers");
  await page.screenshot({ path: `${SHOTS}/graph-big-dark-420.png` });
  // zoomed in on the picture the labels come back
  const s = await page.$eval(".tv-g-surface", (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.mouse.move(s.x + s.w / 2, s.y + s.h / 3);
  for (let i = 0; i < 14; i++) await page.mouse.wheel(0, -250);
  await settle(page);
  assert.ok(!(await page.evaluate(() => document.querySelector(".tv-g-svg").classList.contains("tv-g-lo"))));
  await page.screenshot({ path: `${SHOTS}/graph-big-zoomed-dark-420.png` });
  assert.deepEqual(errors, []);
});

test("the filter dims what does not match (and keeps the ancestors of a match); nothing is removed", { skip }, async (t) => {
  const { page, errors } = await open(t);
  const total = await page.locator(".tv-g-node").count();
  await page.fill("#tasks-filter", "Legal review");
  await page.waitForSelector(".tv-g-dim");
  assert.equal(await page.locator(".tv-g-node").count(), total, "the structure stays readable");
  const full = await page.$$eval(".tv-g-node:not(.tv-g-dim)", (n) => n.map((x) => x.dataset.id).sort());
  assert.deepEqual(full, ["a0", "e2", "g1"], "the match and its ancestors are fully visible");
  assert.ok(await page.locator(".tv-g-node.tv-g-dim").count() >= 15);
  await page.screenshot({ path: `${SHOTS}/graph-filter-dark-520.png` });
  await page.fill("#tasks-filter", "");
  await page.waitForFunction(() => !document.querySelector(".tv-g-dim"));
  assert.deepEqual(errors, []);
});

test("a click on a box reads the item (a knowledge-base one through the doc endpoint); dragging does not open; Enter opens", { skip }, async (t) => {
  const { page, errors } = await open(t, { viewport: { width: 520, height: 760 }, pick: "b0" });
  const posts = () => page.evaluate(() => window.__posted.filter((m) => m.type === "api" && /corvin-knowledge\/doc\//.test(m.path)).map((m) => `${m.method} ${m.path}`));
  const before = (await posts()).length;
  const centre = async (id) => page.$eval(`.tv-g-node[data-id="${id}"] .tv-g-box`, (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  let c = await centre("bt1");
  // a drag that starts on a box moves the picture and opens nothing
  await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x + 40, c.y + 20, { steps: 5 }); await page.mouse.up();
  await sleep(50);
  assert.equal((await posts()).length, before, "a drag is not a click");
  await page.click(".tv-g-fit");
  c = await centre("bt1");
  await page.mouse.click(c.x, c.y);
  await page.waitForFunction((n) => window.__posted.filter((m) => m.type === "api" && /corvin-knowledge\/doc\//.test(m.path)).length > n, before);
  const got = (await posts()).at(-1);
  assert.equal(got, `GET /v1/console/plugins/corvin-knowledge/doc/${tuid("bt1")}?project=demo`);
  // keyboard (the reader took the screen: back to the tasks, the graph is drawn again)
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector(".tv-g-surface");
  await page.focus('.tv-g-node[data-id="bt2"]');
  await page.keyboard.press("Enter");
  await page.waitForFunction((n) => window.__posted.filter((m) => m.type === "api" && /corvin-knowledge\/doc\//.test(m.path)).length > n, before + 1);
  assert.match((await posts()).at(-1), new RegExp(tuid("bt2")));
  assert.deepEqual(errors, []);
});

test("no horizontal overflow at 360, 420 and 520 px, and nothing is wider than the page", { skip }, async (t) => {
  const { page, errors } = await open(t, { viewport: { width: 360, height: 760 } });
  for (const w of [360, 420, 520]) {
    await page.setViewportSize({ width: w, height: 760 });
    await settle(page);
    for (const sc of ["a0", "c0", "b0"]) {
      await page.selectOption(".tv-g-select", sc);
      const o = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth, host: document.getElementById("tasks-host").scrollWidth, hostW: document.getElementById("tasks-host").clientWidth, g: document.querySelector(".tv-g").getBoundingClientRect().right }));
      assert.ok(o.doc <= o.win, `${w}/${sc}: page ${o.doc} > ${o.win}`);
      assert.ok(o.host <= o.hostW + 1, `${w}/${sc}: host ${o.host} > ${o.hostW}`);
      assert.ok(o.g <= o.win + 0.5);
    }
  }
  assert.deepEqual(errors, []);
});

test("dispose: leaving the view disconnects the observer and switching back and forth throws nothing", { skip }, async (t) => {
  const { page, errors } = await open(t);
  const ro0 = await page.evaluate(() => ({ ...window.__ro }));
  assert.ok(ro0.made >= 1);
  await page.click('#tasks-views [data-tv="list"]');
  assert.ok(await page.evaluate(() => window.__ro.disconnected >= 1), "the observer is disconnected");
  await page.click('#tasks-views [data-tv="graph"]');
  await page.click('#tasks-views [data-tv="graph"]');
  await page.click('#tasks-views [data-tv="list"]');
  const r = await page.evaluate(() => ({ ...window.__ro }));
  assert.equal(r.disconnected, r.made, "every observer that was made is disconnected again");
  // a pointer-up after the view is gone must not touch anything
  await page.mouse.move(100, 100); await page.mouse.down(); await page.mouse.up();
  assert.deepEqual(errors, []);
});

test("without any initiative the view says so; items without an initiative form one graph", { skip }, async (t) => {
  const none = await open(t, { items: [] });
  assert.match(await none.page.textContent("#tasks-host"), /No initiative to draw\. Ask the chat to plan some, or open the list view\./);
  assert.deepEqual(none.errors, []);
  const loose = await open(t, { items: link([mk("l1", "task", "T-1 · Only a task", "open", null), mk("l2", "task", "T-2 · Another", "in_progress", null)]) });
  assert.deepEqual(await loose.page.$$eval(".tv-g-node", (n) => n.map((x) => x.dataset.id).sort()), ["l1", "l2"]);
  await assertWholeGraph(loose.page, "loose only");
  assert.deepEqual(loose.errors, []);
});

test("screenshots: small and large initiative, dark and light, 420 px", { skip }, async (t) => {
  for (const scheme of ["dark", "light"]) {
    const { page, errors } = await open(t, { viewport: { width: 420, height: 760 }, scheme });
    await page.evaluate((s) => {
      // the IDE host supplies these; the stand-alone page only has its fallbacks, so give it a light theme for the light run
      if (s === "light") document.documentElement.style.cssText += ";--bg:#ffffff;--fg:#1f2328;--muted:#6a7079;--border:#d0d4da;--input-bg:#f3f4f6;--input-fg:#1f2328;--btn2-bg:#e8eaee;--btn2-fg:#1f2328;--accent:#3574f0;--surface:color-mix(in srgb,#1f2328 5%,#fff);--surface-2:color-mix(in srgb,#1f2328 10%,#fff)";
    }, scheme);
    await page.selectOption(".tv-g-select", "a0");
    await settle(page);
    await page.screenshot({ path: `${SHOTS}/graph-alpha-${scheme}-420.png` });
    await page.selectOption(".tv-g-select", "b0");
    await settle(page);
    await page.screenshot({ path: `${SHOTS}/graph-small-${scheme}-420.png` });
    await page.selectOption(".tv-g-select", "c0");
    await settle(page);
    await page.screenshot({ path: `${SHOTS}/graph-big-${scheme}-420.png` });
    await page.selectOption(".tv-g-select", "a0");
    for (let i = 0; i < 4; i++) await page.click(".tv-g-zoom >> nth=1");
    await settle(page);
    await page.screenshot({ path: `${SHOTS}/graph-alpha-zoomed-${scheme}-420.png` });
    assert.deepEqual(errors, []);
  }
});
