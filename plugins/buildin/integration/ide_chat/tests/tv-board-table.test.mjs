// The Board and Table task views (plugin ADR-0007): columns and counts, the filter, open by click and keyboard, no drag and drop, sorting,
// unknown values, no overflow in a narrow side bar, readable in a dark and a light theme. Real Chromium, fake host; screenshots to /tmp/tv-shots.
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
const rawHtml = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("n1");

const THEMES = {
  dark: { "sideBar-background": "#252526", foreground: "#cccccc", descriptionForeground: "#9d9d9d", "panel-border": "#3c3c3c", "input-background": "#3c3c3c", "input-foreground": "#cccccc", "button-background": "#0e639c", "button-foreground": "#ffffff", errorForeground: "#f48771" },
  light: { "sideBar-background": "#f3f3f3", foreground: "#616161", descriptionForeground: "#717171", "panel-border": "#e5e5e5", "input-background": "#ffffff", "input-foreground": "#616161", "button-background": "#007acc", "button-foreground": "#ffffff", errorForeground: "#a1260d" },
};
const themeCss = (t) => ":root{" + Object.entries(THEMES[t]).map(([k, v]) => `--vscode-${k}:${v};`).join("") + "}";

const NOW = Date.now();
const H = 3600e3, D = 24 * H;
const uid = (n) => `01${String(n).padStart(24, "0")}`;                 // 26 characters, [0-9A-Z]
const iso = (ms) => new Date(ms).toISOString();
const ITEMS = [
  { id: "i1", kind: "initiative", title: "I-01 · Ship the login", status: "in_progress", parent_id: null, child_ids: ["e1", "e2"], external_ref: `kb:${uid(1)}@demo`, priority: "high" },
  { id: "e1", kind: "epic", title: "E-001 · Password flow", status: "in_progress", parent_id: "i1", child_ids: [], external_ref: `kb:${uid(2)}@demo`, priority: "high" },
  { id: "e2", kind: "epic", title: "E-002 · Sessions", status: "open", parent_id: "i1", child_ids: [], external_ref: `kb:${uid(3)}@demo`, priority: "medium", labels: ["ready"] },
];
const SPEC = [
  // status, priority, deadline offset (ms from now, null = none), assignee, progress, parent
  ["open", "critical", 2 * D, "M-0001", 0, "e1"], ["open", "high", 5 * D, null, 0, "e1"], ["open", "medium", null, "M-0002", 0, "e1"],
  ["open", "low", 9 * D, null, 0, "e2"], ["open", "high", -3 * D, "M-0001", 0, "e2"],                  // the overdue one
  ["open", "medium", 1 * H, null, 0, "e2"], ["open", "low", null, null, 0, "e2"],
  ["in_progress", "critical", 1 * D, "M-0001", 60, "e1"], ["in_progress", "high", 3 * D, "M-0003", 25, "e1"], ["in_progress", "medium", null, "M-0002", 80, "e2"],
  ["in_progress", "low", 14 * D, null, 10, "e2"], ["in_progress", "high", 4 * D, "M-0003", 45, "e1"],
  ["blocked", "critical", -1 * D, "M-0002", 30, "e1"], ["blocked", "medium", 6 * D, null, 0, "e2"], ["blocked", "low", null, "M-0003", 0, "e2"],
  ["complete", "high", -10 * D, "M-0001", 100, "e1"], ["complete", "medium", -8 * D, "M-0002", 100, "e1"], ["complete", "low", null, null, 100, "e2"],
  ["complete", "high", -2 * D, "M-0003", 100, "e2"], ["complete", "critical", -12 * D, "M-0001", 100, "e1"],
];
SPEC.forEach(([status, priority, off, assignee, progress, parent], n) => {
  ITEMS.push({
    id: `t${n + 1}`, kind: "task", title: `T-${String(n + 1).padStart(4, "0")} · ${n === 7 ? "A rather long task title that has to wrap inside a narrow card without running over the edge of the side bar" : `Task number ${n + 1}`}`,
    status, priority, deadline: off === null ? null : iso(NOW + off), overdue: off !== null && off < 0 && status !== "complete", assignee, progress,
    parent_id: parent, child_ids: [], external_ref: `kb:${uid(100 + n)}@demo`, labels: n === 0 ? ["ready"] : [], approval_state: n === 1 ? "pending" : "none",
    evidence: n === 15 ? { state: "ok", age_s: 60 } : null, updated_at: iso(NOW - (n + 1) * H),
  });
});
ITEMS.push({ id: "w1", kind: "decision", title: "T-0100 · Odd kind and status", status: "weird", priority: "urgent", deadline: null, assignee: null, progress: null, parent_id: "e1", child_ids: [], external_ref: `kb:${uid(900)}@demo`, updated_at: "not a date" });
ITEMS.push({ id: "w2", kind: "decision", title: "T-0101 · Odd kind, open", status: "open", priority: "urgent", deadline: "garbage", assignee: null, progress: null, parent_id: "ghost", child_ids: [], external_ref: null, updated_at: null });

const FIX = {
  "GET /v1/console/projects": { projects: [{ id: "demo", title: "Demo app", path: "/p/demo" }] },
  "GET /v1/console/task-tracking/items?scope=project:demo": { items: ITEMS },
};
const leaves = ITEMS.filter((i) => !["initiative", "epic"].includes(i.kind));
const count = (s) => leaves.filter((i) => i.status === s).length;

async function open(t, { width = 420, theme = "dark", view = "board", caps = null } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript((fix) => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => {
      window.__posted.push(m);
      if (m.type === "api") {
        const key = `${m.method} ${m.path}`;
        setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: key in fix ? { type: "apiResult", id: m.id, ok: true, data: fix[key] } : { type: "apiResult", id: m.id, ok: false, error: { message: `no fixture for ${key}` } } })), 5);
      }
    } });
  }, FIX);
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: rawHtml.split("{{THEME_CSS}}").join(themeCss(theme)) }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  if (caps) await send({ type: "caps", caps });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo app" }, folder: { id: "demo" }, sep: "/" });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  await page.click(`#tasks-views [data-tv="${view}"]`);
  await page.waitForSelector(view === "board" ? ".tvb-board" : ".tvtb");
  return { page, send, errors };
}
const docCalls = (page) => page.evaluate(() => window.__posted.filter((m) => m.type === "api" && /\/doc\//.test(m.path)).map((m) => m.path));
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const lum = (rgb) => { const [r, g, b] = rgb.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const rgbOf = (s) => { const c = /color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)/.exec(s); if (c) return [c[1], c[2], c[3]].map((v) => Math.round(v * 255)); const m = /rgba?\((\d+), (\d+), (\d+)/.exec(s); return m ? [+m[1], +m[2], +m[3]] : null; };

test("board: four columns with the fixture's counts, containers are not cards, an unknown status is only noted", { skip }, async (t) => {
  const { page, errors } = await open(t);
  const cols = await page.$$eval(".tvb-col", (n) => n.map((c) => ({ s: c.dataset.status, count: c.querySelector(".tvb-count").textContent, cards: c.querySelectorAll(".tvb-card").length })));
  assert.deepEqual(cols.map((c) => c.s), ["open", "in_progress", "blocked", "complete"]);
  for (const c of cols) { assert.equal(c.count, String(c.cards)); assert.equal(c.cards, count(c.s), c.s); }
  assert.equal(await page.locator(".tvb-card").count(), 20 + 1, "20 task cards plus the open one of unknown kind");
  assert.match(await page.textContent(".tvb-note"), /1 item with another status is not on the board/);
  assert.equal(await page.locator('.tvb-title:has-text("Ship the login"), .tvb-title:has-text("Password flow")').count(), 0);
  assert.deepEqual(errors, []);
});

test("board: cards carry id, title, priority, top parent, kind, deadline, assignee, progress and marks; the overdue one is first and marked", { skip }, async (t) => {
  const { page } = await open(t);
  const first = page.locator('.tvb-col[data-status="open"] .tvb-card').first();
  assert.match(await first.textContent(), /T-0005/, "overdue first");
  assert.ok(await first.locator(".tvb-deadline.overdue").count());
  assert.match(await first.locator(".tvb-deadline").textContent(), /overdue by 3d/);
  assert.match(await first.locator(".tvb-root").textContent(), /Ship the login/, "the topmost parent, shown as a row below the title");
  assert.equal(await first.locator(".tvb-prio").textContent(), "P1");
  assert.ok(await first.evaluate((e) => getComputedStyle(e).borderLeftWidth === "4px"));
  const t1 = page.locator('.tvb-card:has(.tvb-id:text-is("T-0001"))');
  assert.match(await t1.textContent(), /Ready/);
  assert.match(await t1.textContent(), /@M-0001/);
  assert.match(await page.locator('.tvb-card:has(.tvb-id:text-is("T-0002"))').textContent(), /Decision pending/);
  assert.equal(await page.locator('.tvb-col[data-status="in_progress"] .tvb-prog').count(), 5, "a bar on every in-progress card");
  assert.equal(await page.locator('.tvb-col[data-status="open"] .tvb-prog').count(), 0);
});

test("board: the filter hides cards; an empty result says so", { skip }, async (t) => {
  const { page } = await open(t);
  await page.fill("#tasks-filter", "Task number 3");
  await page.waitForTimeout(260);                     // the filter applies once typing pauses (200 ms)
  await page.waitForSelector(".tvb-board");
  assert.deepEqual(await page.$$eval(".tvb-card .tvb-id", (n) => n.map((x) => x.textContent)), ["T-0003"]);
  assert.equal(await page.locator('.tvb-col[data-status="open"] .tvb-count').textContent(), "1");
  await page.fill("#tasks-filter", "no such thing anywhere");
  await page.waitForTimeout(260);                     // the filter applies once typing pauses (200 ms)
  await page.waitForSelector(".tv-empty");
  assert.equal(await page.textContent(".tv-empty"), "No items match these filters.");
  assert.equal(await page.locator(".tvb-board").count(), 0);
});

test("board: click, Enter and Space open the card through the reader; there is no drag and drop", { skip }, async (t) => {
  const { page } = await open(t);
  assert.equal(await page.locator("[draggable], [ondragstart]").count(), 0);
  assert.equal(await page.locator(".tvb-card[draggable]").count(), 0);
  await page.click('.tvb-card:has(.tvb-id:text-is("T-0003"))');
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "api" && /\/doc\//.test(m.path)));
  assert.ok((await docCalls(page)).some((p) => p.includes(`/doc/${uid(102)}`) && p.includes("project=demo")), "the click asks for the document of that task");
  await page.click("#reader-back");
  await page.evaluate(() => { window.__posted.length = 0; });
  const card = page.locator('.tvb-card:has(.tvb-id:text-is("T-0004"))');
  await card.focus();
  assert.equal(await card.getAttribute("role"), "button");
  assert.equal(await card.getAttribute("tabindex"), "0");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__posted.some((m) => /\/doc\//.test(m.path || "")));
  assert.ok((await docCalls(page)).some((p) => p.includes(uid(103))), "Enter opens");
  await page.click("#reader-back");
  await page.evaluate(() => { window.__posted.length = 0; });
  await card.focus();
  await page.keyboard.press("Space");
  await page.waitForFunction(() => window.__posted.some((m) => /\/doc\//.test(m.path || "")));
  assert.ok((await docCalls(page)).some((p) => p.includes(uid(103))), "Space opens");
});

test("board: a narrow bar stacks the columns (each collapsible), a wide one puts them side by side; nothing overflows", { skip }, async (t) => {
  for (const w of [360, 520]) {
    const { page } = await open(t, { width: w });
    assert.ok(await fits(page), `fits at ${w}px`);
    const tops = await page.$$eval(".tvb-col", (n) => n.map((c) => Math.round(c.getBoundingClientRect().left)));
    assert.equal(new Set(tops).size, 1, "one column per row");
    const open0 = await page.$eval('.tvb-col[data-status="open"]', (c) => c.open);
    await page.click('.tvb-col[data-status="open"] > summary');
    assert.equal(await page.$eval('.tvb-col[data-status="open"]', (c) => c.open), !open0, "the summary collapses a column");
    assert.equal(await page.$eval(".tvb-board", (b) => b.scrollWidth <= b.clientWidth), true);
  }
  const { page } = await open(t, { width: 1000 });
  const lefts = await page.$$eval(".tvb-col", (n) => n.map((c) => Math.round(c.getBoundingClientRect().left)));
  assert.equal(new Set(lefts).size, 4, "four columns side by side");
  assert.equal(await page.$$eval(".tvb-col", (n) => n.every((c) => c.open)), true);
  assert.ok(await fits(page));
});

test("table: columns, default order by deadline, sorting by a header click with aria-sort", { skip }, async (t) => {
  const { page, errors } = await open(t, { view: "table" });
  assert.deepEqual(await page.$$eval(".tvtb th", (n) => n.map((h) => h.textContent.replace(/[▲▼]/g, ""))), ["Title", "Kind", "Status", "Priority", "Assignee", "Deadline", "Progress", "Updated"]);
  const ids = () => page.$$eval(".tvtb tbody tr", (n) => n.map((r) => r.dataset.itemId));
  const sortedIds = (f, dir = 1) => leaves.filter((i) => i.kind !== "x").concat([]).map((i) => i.id);
  const all = (await ids());
  assert.equal(all.length, ITEMS.length, "the table lists every visible item, containers too");
  assert.equal(await page.getAttribute('.tvtb th:nth-child(6)', "aria-sort"), "ascending");
  assert.equal(await page.getAttribute('.tvtb th:nth-child(1)', "aria-sort"), "none");
  const dl = (id) => { const d = ITEMS.find((i) => i.id === id).deadline; const v = Date.parse(d); return Number.isNaN(v) ? Infinity : v; };
  const asc = all.map(dl);
  assert.deepEqual(asc, [...asc].sort((a, b) => a - b), "default: deadline ascending, undated last");
  await page.click('.tvtb th:nth-child(6) button');
  assert.equal(await page.getAttribute('.tvtb th:nth-child(6)', "aria-sort"), "descending");
  assert.equal((await ids()).at(-1), all[0], "the second click reverses");
  await page.click('.tvtb th:nth-child(4) button');
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  const pr = (await ids()).map((id) => rank[ITEMS.find((i) => i.id === id).priority] ?? 4);
  assert.deepEqual(pr, [...pr].sort((a, b) => a - b), "priority: critical first");
  assert.equal(await page.getAttribute('.tvtb th:nth-child(4)', "aria-sort"), "ascending");
  await page.click('.tvtb th:nth-child(1) button');
  const titles = await page.$$eval(".tvtb tbody tr .tvtb-title-in", (n) => n.map((x) => x.title.toLowerCase()));
  assert.deepEqual(titles, [...titles].sort(), "title ascending");
  await page.click('.tvtb th:nth-child(7) button');
  const prog = await page.$$eval(".tvtb tbody tr .tvtb-pct", (n) => n.map((x) => parseInt(x.textContent)));
  assert.deepEqual(prog, [...prog].sort((a, b) => a - b), "progress ascending");
  assert.deepEqual(errors, []);
});

test("table: rows show status as dot plus text, an unknown status and kind render as themselves; filter, click and keyboard work", { skip }, async (t) => {
  const { page, errors } = await open(t, { view: "table" });
  const odd = page.locator('.tvtb tr[data-item-id="w1"]');
  assert.match(await odd.locator("td:nth-child(3)").textContent(), /weird/);
  assert.match(await odd.locator("td:nth-child(2)").textContent(), /decision/);
  assert.ok(await odd.locator("td:nth-child(3) .tv-dot").count(), "a dot AND the word");
  assert.match(await odd.locator("td:nth-child(4)").textContent(), /P\?/);
  assert.equal(await odd.locator("td:nth-child(6)").textContent(), "—");
  assert.equal(await odd.locator("td:nth-child(8)").textContent(), "—");
  assert.match(await page.locator('.tvtb tr[data-item-id="t5"] td:nth-child(6)').textContent(), /overdue by 3d/);
  await page.fill("#tasks-filter", "Task number 12");
  await page.waitForTimeout(260);                     // the filter applies once typing pauses (200 ms)
  await page.waitForSelector('.tvtb tr[data-item-id="t12"]');
  assert.deepEqual((await page.$$eval(".tvtb tbody tr", (n) => n.map((r) => r.dataset.itemId))).sort(), ["e1", "i1", "t12"], "the hit and the containers above it");
  await page.click('.tvtb tr[data-item-id="t12"]');
  await page.waitForFunction(() => window.__posted.some((m) => /\/doc\//.test(m.path || "")));
  assert.ok((await docCalls(page)).some((p) => p.includes(uid(111))));
  await page.click("#reader-back");
  await page.evaluate(() => { window.__posted.length = 0; });
  await page.locator('.tvtb tr[data-item-id="t12"]').focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__posted.some((m) => /\/doc\//.test(m.path || "")));
  await page.click("#reader-back");
  await page.fill("#tasks-filter", "nothing at all matches");
  await page.waitForTimeout(260);                     // the filter applies once typing pauses (200 ms)
  await page.waitForSelector(".tv-empty");
  assert.equal(await page.textContent(".tv-empty"), "No items match these filters.");
  assert.deepEqual(errors, []);
});

test("table: scrolls inside its own container; the page never overflows at 360 and 520 px", { skip }, async (t) => {
  for (const w of [360, 520]) {
    const { page } = await open(t, { width: w, view: "table" });
    assert.ok(await fits(page), `page fits at ${w}px`);
    const m = await page.$eval(".tvtb-scroll", (s) => ({ sw: s.scrollWidth, cw: s.clientWidth, ox: getComputedStyle(s).overflowX }));
    assert.equal(m.ox, "auto");
    assert.ok(m.sw > m.cw, "the table is wider than the bar and scrolls on its own");
    const rowFlat = await page.$eval(".tvtb tbody tr", (r) => new Set([...r.children].map((c) => Math.round(c.getBoundingClientRect().top))).size);
    assert.equal(rowFlat, 1, "the cells of a row sit side by side (guards against a class clash with another view's CSS)");
    assert.equal(await page.$eval(".tvtb", (tb) => getComputedStyle(tb).display), "table");
  }
});

for (const theme of ["dark", "light"]) {
  test(`board and table are readable in the ${theme} theme and leave screenshots`, { skip }, async (t) => {
    mkdirSync("/tmp/tv-shots", { recursive: true });
    const { page } = await open(t, { theme });
    await page.screenshot({ path: `/tmp/tv-shots/board-${theme}.png` });
    await page.locator("#tasks-host").screenshot({ path: `/tmp/tv-shots/board-full-${theme}.png` });
    const colours = await page.evaluate(() => {
      const c = (sel, prop = "color") => { const e = document.querySelector(sel); return e ? getComputedStyle(e)[prop] : null; };
      return { title: c(".tvb-title"), muted: c(".tvb-kind"), card: c(".tvb-card", "backgroundColor"), over: c(".tvb-deadline.overdue") };
    });
    const bg = rgbOf(colours.card);
    assert.ok(ratio(rgbOf(colours.title), bg) >= 4.5, `title contrast ${ratio(rgbOf(colours.title), bg).toFixed(2)}`);
    assert.ok(ratio(rgbOf(colours.muted), bg) >= 3.5, `muted contrast ${ratio(rgbOf(colours.muted), bg).toFixed(2)}`);
    assert.ok(ratio(rgbOf(colours.over), bg) >= 3.5, `overdue contrast ${ratio(rgbOf(colours.over), bg).toFixed(2)}`);
    await page.click('#tasks-views [data-tv="table"]');
    await page.waitForSelector(".tvtb");
    await page.screenshot({ path: `/tmp/tv-shots/table-${theme}.png` });
    const tc = await page.evaluate(() => ({ fg: getComputedStyle(document.querySelector(".tvtb-title")).color, bg: getComputedStyle(document.querySelector(".tvtb-scroll")).backgroundColor, th: getComputedStyle(document.querySelector(".tvtb-sort")).color, thbg: getComputedStyle(document.querySelector(".tvtb th")).backgroundColor, page: getComputedStyle(document.body).backgroundColor }));
    const pageBg = rgbOf(tc.page);
    assert.ok(ratio(rgbOf(tc.fg), pageBg) >= 4.5, "table text");
    assert.ok(ratio(rgbOf(tc.th), rgbOf(tc.thbg)?.length ? rgbOf(tc.thbg) : pageBg) >= 3.5, "table header");
  });
}

// Corvin-Knowledge T-0604: evidence chips on a finished task's card (only with a host that announces caps.navChips); a click posts the
// uid and the kind - never a path - and does not open the card.
const EV_UID = uid(115);                                  // T-0016, complete
test("board: evidence chips (code, test, commit) on a task with done evidence; a click posts openEvidence with the uid only", { skip }, async (t) => {
  // 800 px: the columns stand side by side and all are open (a narrow bar collapses "complete", where the finished task lives)
  const { page, send, errors } = await open(t, { width: 800, caps: { fullscreen: true, openKbFile: true, pickFolder: true, resolveRef: true, navChips: true } });
  const asked = await page.evaluate(() => window.__posted.filter((m) => m.type === "navEvidenceGet").map((m) => m.project));
  assert.deepEqual([...new Set(asked)], ["demo"], "the board asks the host which tasks carry evidence");
  await send({ type: "navEvidence", project: "demo", items: {
    [EV_UID]: { call_site: "kb_layout.py", e2e_test: "test_layout.py", commit: "462139abe" },
    "../../etc/passwd": { call_site: "x" },                                   // not a uid: dropped
    [uid(116)]: { call_site: 42, path: "/etc/passwd" },                      // nothing usable: no chip
  } });
  await page.waitForSelector(".tvb-chip");
  const card = page.locator(`.tvb-card:has(.tvb-id:text-is("T-0016"))`);
  assert.deepEqual(await card.locator(".tvb-chip").allTextContents(), ["code", "test", "commit"]);
  assert.match(await card.locator('.tvb-chip[data-kind="call_site"]').getAttribute("title"), /call site: kb_layout\.py/);
  assert.equal(await page.locator(".tvb-chip").count(), 3, "only the task with evidence shows chips");
  const before = (await docCalls(page)).length;
  await card.locator('.tvb-chip[data-kind="e2e_test"]').click();
  await card.locator('.tvb-chip[data-kind="commit"]').focus();
  await page.keyboard.press("Enter");
  const posted = await page.evaluate(() => window.__posted.filter((m) => m.type === "openEvidence"));
  assert.deepEqual(posted, [{ type: "openEvidence", uid: EV_UID, kind: "e2e_test" }, { type: "openEvidence", uid: EV_UID, kind: "commit" }], "the uid and the kind, nothing else");
  assert.equal((await docCalls(page)).length, before, "a chip does not open the card in the reader");
  assert.ok(await fits(page), "no overflow in a narrow side bar");
  await page.screenshot({ path: "/tmp/tv-shots/board-chips.png" }).catch(() => {});
  assert.deepEqual(errors, []);
});

test("board: no chips without caps.navChips (an older host, or the JetBrains host until T-0610)", { skip }, async (t) => {
  const { page, send } = await open(t, { caps: { fullscreen: true, openKbFile: true, pickFolder: true, resolveRef: true } });
  assert.equal(await page.evaluate(() => window.__posted.filter((m) => m.type === "navEvidenceGet").length), 0, "it does not even ask");
  await send({ type: "navEvidence", project: "demo", items: { [EV_UID]: { call_site: "kb_layout.py" } } });
  await page.waitForTimeout(100);
  await page.click(`#tasks-views [data-tv="board"]`);
  await page.waitForSelector(".tvb-board");
  assert.equal(await page.locator(".tvb-chip").count(), 0);
});
