// Review findings on the shared webview (VS Code and PyCharm show the same page): one test per fix, each red before the fix and green after.
// Real Chromium, a fake host (no IDE, no console, no network). The numbers are the findings of the review (2026-12-14).
// A fake host for the webview tests: the built page in real Chromium, the host's `api` relay answered from a fixture map.
// A fixture value is the data, or { __delay, data } (answered later), or { __fail: "message" } (an error), or { __manual: true } (the test answers).
// window.__fix can be changed by a test while the page runs; window.__posted records every message the page sent.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const template = readFileSync(join(root, "vscode/media/chat.html"), "utf8");

/** CSS the hosts put in {{THEME_CSS}}: the IDE's colours as --vscode-* variables. */
function themeCss(vars) {
  return `:root{${Object.entries(vars).map(([k, v]) => `--vscode-${k}:${v};`).join("")}}`;
}
const THEMES = {
  "VS Code Dark+": { "sideBar-background": "#252526", foreground: "#cccccc", descriptionForeground: "#9d9d9d", "panel-border": "#3c3c3c", "button-background": "#0e639c", "button-foreground": "#ffffff", errorForeground: "#f48771" },
  "VS Code Light+": { "sideBar-background": "#f3f3f3", foreground: "#616161", descriptionForeground: "#717171", "panel-border": "#e5e5e5", "button-background": "#007acc", "button-foreground": "#ffffff", errorForeground: "#a1260d" },
  "JetBrains Dark": { "sideBar-background": "#2b2d30", foreground: "#dfe1e5", descriptionForeground: "#868a91", "panel-border": "#393b40", "button-background": "#3574f0", "button-foreground": "#ffffff", errorForeground: "#f75464" },
  "JetBrains Light": { "sideBar-background": "#f7f8fa", foreground: "#000000", descriptionForeground: "#818594", "panel-border": "#ebecf0", "button-background": "#3574f0", "button-foreground": "#ffffff", errorForeground: "#e55765" },
};

async function open(t, fix = {}, { width = 520, height = 760, theme = null, init = null } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript((fix) => {
    window.__posted = [];
    window.__fix = fix;
    window.acquireVsCodeApi = () => ({ postMessage: (m) => {
      window.__posted.push(m);
      if (m.type !== "api") return;
      const key = `${m.method} ${m.path}`;
      const f = window.__fix[key];
      if (f && f.__manual) return;
      const delay = (f && f.__delay) || 5;
      const reply = f === undefined || (f && f.__fail)
        ? { type: "apiResult", id: m.id, ok: false, error: { message: (f && f.__fail) || `no fixture for ${key}` } }
        : { type: "apiResult", id: m.id, ok: true, data: f && f.__delay ? f.data : f };
      setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: reply })), delay);
    } });
  }, fix);
  if (init) await page.addInitScript(init);
  const body = template.split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join(theme ? themeCss(theme) : "");
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  const posted = async (pred) => (await page.evaluate(() => window.__posted)).filter(pred);
  return { browser, page, send, errors, posted };
}

/** Connected to chat s1, attached to project "demo". */
async function boot(t, fix, opts) {
  const o = await open(t, fix, opts);
  await o.send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "A" }] });
  await o.send({ type: "wbContext", attached: { id: "demo", title: "Demo" }, folder: null, sep: "/" });
  return o;
}

/** Rejects after ms; the abandoned promise's own rejection (browser closed) is swallowed. */
function within(promise, ms, what) {
  promise.catch(() => {});
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} took longer than ${ms} ms`)), ms))]);
}

/** WCAG contrast ratio of two CSS colours as Chromium reports them (rgb(...) or color(srgb ...)). */
function parseColor(s) {
  let m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?/.exec(s);
  if (m) return [+m[1] / 255, +m[2] / 255, +m[3] / 255, m[4] === undefined ? 1 : +m[4]];
  m = /color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.]+))?/.exec(s);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  throw new Error(`unparsed colour ${s}`);
}
function contrast(a, b) {
  const lum = ([r, g, bl]) => [r, g, bl].map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
  const [x, y] = [lum(parseColor(a)), lum(parseColor(b))].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// ---- fixtures ----------------------------------------------------------------------------------------------------------------
const ITEMS = [
  { id: "i1", kind: "initiative", title: "I-01 · Demo", status: "in_progress", parent_id: null, child_ids: ["t1", "t2"], external_ref: "kb:01AAAAAAAAAAAAAAAAAAAAAAA1@demo" },
  { id: "t1", kind: "task", title: "T-0001 · Mail", status: "open", parent_id: "i1", child_ids: [], assignee: "alice", external_ref: "kb:01AAAAAAAAAAAAAAAAAAAAAAA3@demo" },
  { id: "t2", kind: "task", title: "Plain task without a knowledge entry", status: "open", parent_id: "i1", child_ids: [], description: "Just **text**." },
];
const ENTS = [
  { id: "UA", label: "ADR-0001", title: "First decision", type: "decision", status: "accepted" },
  { id: "UB", label: "ADR-0002", title: "Second decision", type: "decision", status: "proposed" },
];
const base = (extra) => Object.assign({
  "GET /v1/console/projects": { projects: [{ id: "demo", title: "Demo" }] },
  "GET /v1/console/task-tracking/items?scope=project:demo": { items: ITEMS },
  "GET /v1/console/plugins/corvin-knowledge/graph?project=demo": { entities: ENTS, relations: [] },
  "GET /v1/console/plugins/corvin-knowledge/doc/UA?project=demo": { entity: ENTS[0], markdown: "Body of the first. See ADR-0999 and ADR-0002." },
  "GET /v1/console/plugins/corvin-knowledge/doc/UB?project=demo": { entity: ENTS[1], markdown: "Body of the second." },
}, extra);
const apiCount = (page, part) => page.evaluate((p) => window.__posted.filter((m) => m.type === "api" && m.path.includes(p)).length, part);

// ---- 1: the history ------------------------------------------------------------------------------------------------------------
async function timeHistory(page, n, withTools) {
  return page.evaluate(async ({ n, withTools }) => {
    const turns = [];
    for (let i = 0; i < n; i++) {
      turns.push({ role: "user", parts: [{ kind: "text", text: `question ${i} about src/app${i}.py:12` }] });
      const parts = [{ kind: "text", text: `## Answer ${i}\nSee \`parse_rows\` in src/mod/file${i}.ts:42 and ADR-00${i % 90 + 10}.\n\n\`\`\`py\nprint(${i})\n\`\`\`\n- a\n- b` }];
      if (withTools) parts.push({ kind: "tool", name: "Edit", id: `t${i}`, input: { file_path: `src/x${i}.py` }, diff: "@@ -1,2 +1,2 @@\n-a\n+b\n c" }, { kind: "text", text: `Done ${i}` });
      turns.push({ role: "assistant", parts });
    }
    const t0 = performance.now();
    window.dispatchEvent(new MessageEvent("message", { data: { type: "history", turns } }));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return performance.now() - t0;
  }, { n, withTools });
}

test("1: a history of 1600 messages is shown in under 300 ms, scrolled to the newest", { skip }, async (t) => {
  const { page } = await boot(t, {});
  await timeHistory(page, 20, false);                                   // warm-up: the first parse compiles the renderer
  // the best of three runs: the suite runs many browsers in parallel, and a busy CPU is not what this measures
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push(await within(timeHistory(page, 800, false), 20000, "1600 messages"));
  const ms = Math.min(...runs);
  assert.ok(ms < 300, `1600 messages took ${runs.map(Math.round).join(" / ")} ms`);
  assert.match(await page.textContent("#log .msg.assistant:last-of-type"), /Answer 799/);
  assert.ok(await page.evaluate(() => { const l = document.getElementById("log"); return l.scrollHeight - l.scrollTop - l.clientHeight < 40; }), "the newest message is in view");
});

test("1: a history of 4000 messages with tool calls and diffs is shown in under 2 s", { skip }, async (t) => {
  const { page } = await boot(t, {});
  const runs = [];
  for (let i = 0; i < 2; i++) runs.push(await within(timeHistory(page, 2000, true), 15000, "4000 messages with diffs"));
  const ms = Math.min(...runs);
  assert.ok(ms < 2000, `4000 messages with diffs took ${runs.map(Math.round).join(" / ")} ms`);
  assert.match(await page.textContent("#log .msg.assistant:last-of-type"), /Done 1999/);
});

test("1: a long history shows its newest part and offers the earlier messages, keeping the reading position", { skip }, async (t) => {
  const { page } = await boot(t, {});
  await within(timeHistory(page, 1000, false), 20000, "2000 messages");
  const shown = await page.locator("#log .msg").count();
  assert.ok(shown < 2000 && shown >= 100, `only the newest part is drawn (${shown})`);
  const more = page.locator("#log .show-earlier");
  assert.equal(await more.count(), 1, "a 'Show earlier messages' button");
  assert.match(await more.textContent(), /Show earlier messages/);
  await page.evaluate(() => { document.getElementById("log").scrollTop = 0; });
  const anchor = await page.evaluate(() => { const m = document.querySelector("#log .msg"); m.id = "anchor"; return m.getBoundingClientRect().top; });
  await more.click();
  const after = await page.locator("#log .msg").count();
  assert.ok(after > shown, "earlier messages were added");
  const moved = await page.evaluate(() => document.getElementById("anchor").getBoundingClientRect().top);
  assert.ok(Math.abs(moved - anchor) < 3, `the message that was on top stays in place (${anchor} -> ${moved})`);
  while (await page.locator("#log .show-earlier").count()) await page.click("#log .show-earlier");
  assert.equal(await page.locator("#log .msg").count(), 2000);
  assert.match(await page.textContent("#log .msg.user"), /question 0 /);
});

// ---- 2: a failed task read lands where the person is ------------------------------------------------------------------------
test("2: a task read that fails after the person moved to Knowledge does not replace the knowledge list", { skip }, async (t) => {
  const { page } = await boot(t, base({ "GET /v1/console/task-tracking/items?scope=project:demo": { __delay: 400, __fail: "boom" } }));
  await page.click('#tabs [data-view="kb"]');
  await page.waitForSelector("#kb-list .wb-row");
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForTimeout(50);
  await page.click('#tabs [data-view="kb"]');
  await page.waitForTimeout(600);
  const kb = await page.textContent("#kb-list");
  assert.match(kb, /ADR-0001/);
  assert.doesNotMatch(kb, /Could not read/);
});

test("2: with the Board chosen, a failed first read says so in the board's place, not 'Reading the tasks...'", { skip }, async (t) => {
  const { page } = await boot(t, base({ "GET /v1/console/task-tracking/items?scope=project:demo": { __delay: 50, __fail: "console down" } }),
    { init: () => localStorage.setItem("corvinos.tasks.view", "board") });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForTimeout(400);
  assert.equal(await page.isVisible("#tasks-host"), true);
  const host = await page.textContent("#tasks-host");
  assert.match(host, /Could not read from the console: console down/);
  assert.doesNotMatch(host, /Reading the tasks/);
});

test("2: a refresh of the Board that fails replaces 'Reading the tasks...' with the error", { skip }, async (t) => {
  const { page } = await boot(t, base({}));
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  await page.click('#tasks-views [data-tv="board"]');
  await page.waitForSelector(".tvb-card");
  await page.evaluate(() => { window.__fix["GET /v1/console/task-tracking/items?scope=project:demo"] = { __fail: "console down" }; });
  await page.click("#view-tasks .wb-refresh");
  await page.waitForTimeout(300);
  assert.equal(await page.isVisible("#tasks-host"), true);
  assert.match(await page.textContent("#tasks-host"), /Could not read from the console: console down/);
});

// ---- 3: the cards never squeeze the tabs and the chat -------------------------------------------------------------------------
async function allCards(o) {
  const { send } = o;
  await send({ type: "state", conn: "offline", sid: "s1", sessions: [{ sid: "s1", title: "A chat" }], setup: { canStart: true, hint: "Run corvinos-serve in a terminal." } });
  await send({ type: "history", turns: [{ role: "user", parts: [{ kind: "text", text: "hello" }] }, { role: "assistant", parts: [{ kind: "text", text: "answer" }] }] });
  await send({ type: "readiness", items: [{ label: "Claude Code", state: "missing", detail: "not installed on this computer", action: { id: "claude", label: "Install Claude Code" } }, { label: "Voice", state: "missing", detail: "no recorder", action: { id: "voice", label: "Set up voice" } }], workspace: { name: "folder", path: "/x", canConvert: true } });
  await send({ type: "event", event: { type: "bg_status", open: 2, children: [{ kind: "agent", label: "child one", state: "running", age_s: 2 }, { kind: "agent", label: "child two", state: "running", age_s: 5 }] } });
  await send({ type: "context", file: "/very/long/path/to/some_file.py", line: 3, selectionLines: 12 });
}
async function overflowing(page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const clipped = (n) => { for (let p = n.parentElement; p && p !== document.body; p = p.parentElement) { if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) return true; } return false; };
    const out = [];
    for (const n of document.querySelectorAll("body *")) {
      if (!n.offsetParent && getComputedStyle(n).position !== "fixed") continue;
      const r = n.getBoundingClientRect();
      if (r.width && (r.right > vw + 1 || r.left < -1) && !clipped(n)) out.push(`${n.tagName.toLowerCase()}#${n.id}.${String(n.className).slice(0, 30)}`);
    }
    return { out, docScroll: document.documentElement.scrollWidth, vw };
  });
}
for (const [w, h] of [[260, 500], [260, 700], [400, 600]]) {
  test(`3: at ${w}x${h} with every card, the tabs keep >= 28 px, the chat >= 120 px, the composer stays in view and nothing is wider than the view`, { skip }, async (t) => {
    const o = await open(t, {}, { width: w, height: h });
    await allCards(o);
    for (const id of ["convert", "onboard", "activity", "setup"]) assert.equal(await o.page.isVisible(`#${id}`), true, `#${id} is shown`);
    const m = await o.page.evaluate(() => ({
      tabs: document.getElementById("tabs").getBoundingClientRect().height,
      log: document.getElementById("log").getBoundingClientRect().height,
      footerBottom: document.querySelector("footer").getBoundingClientRect().bottom,
      vh: window.innerHeight,
    }));
    assert.ok(m.tabs >= 28, `tabs ${m.tabs}px`);
    assert.ok(m.log >= 120, `log ${m.log}px`);
    assert.ok(m.footerBottom <= m.vh + 1, `composer bottom ${m.footerBottom} within ${m.vh}`);
    const ov = await overflowing(o.page);
    assert.deepEqual(ov.out, []);
    assert.ok(ov.docScroll <= ov.vw, `document ${ov.docScroll} > ${ov.vw}`);
  });
}

// ---- 4: task views are disposed when the Tasks tab is left -------------------------------------------------------------------
test("4: the Activity view stops polling when the person goes to the chat, and draws again on return", { skip }, async (t) => {
  const { page } = await boot(t, base({ "GET /v1/console/initiatives/tasks?finished_limit=100": { totals: {}, active: [], finished: [] } }));
  await page.evaluate(() => { window.TaskViews.activityPollMs = 50; });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  await page.click('#tasks-views [data-tv="activity"]');
  await page.waitForTimeout(300);
  assert.ok(await apiCount(page, "initiatives/tasks") >= 2, "it polls while shown");
  await page.click('#tabs [data-view="chat"]');
  await page.waitForTimeout(60);
  const n0 = await apiCount(page, "initiatives/tasks");
  await page.waitForTimeout(500);
  assert.equal(await apiCount(page, "initiatives/tasks") - n0, 0, "no request while the chat is shown");
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector(".tva-totals");
  await page.waitForTimeout(200);
  assert.ok(await apiCount(page, "initiatives/tasks") > n0, "polling resumes on return");
});

test("4: the Graph view's window listeners are removed when the Tasks tab is left", { skip }, async (t) => {
  const { page } = await boot(t, base({}), { init: () => {
    window.__removed = [];
    const orig = window.removeEventListener.bind(window);
    window.removeEventListener = (type, ...rest) => { window.__removed.push(type); return orig(type, ...rest); };
  } });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  await page.click('#tasks-views [data-tv="graph"]');
  await page.waitForTimeout(200);
  await page.evaluate(() => { window.__removed.length = 0; });
  await page.click('#tabs [data-view="kb"]');
  assert.ok((await page.evaluate(() => window.__removed)).includes("pointermove"), "dispose() ran");
});

// ---- 5: the reader shows the newest request only ------------------------------------------------------------------------------
test("5: an older, slower answer does not overwrite the entry opened after it", { skip }, async (t) => {
  const { page } = await boot(t, base({
    "GET /v1/console/plugins/corvin-knowledge/doc/UA?project=demo": { __delay: 500, data: { entity: ENTS[0], markdown: "slow body" } },
    "GET /v1/console/plugins/corvin-knowledge/doc/UB?project=demo": { __delay: 20, data: { entity: ENTS[1], markdown: "fast body" } },
  }));
  await page.click('#tabs [data-view="kb"]');
  await page.waitForSelector("#kb-list .wb-row");
  await page.click('#kb-list .wb-row:has-text("ADR-0001")');
  await page.click("#reader-back");
  await page.click('#kb-list .wb-row:has-text("ADR-0002")');
  await page.waitForTimeout(800);
  assert.match(await page.textContent("#reader-id"), /ADR-0002/);
  assert.match(await page.textContent("#reader-body"), /fast body/);
});

test("5: an answer that arrives after the reader was closed changes nothing", { skip }, async (t) => {
  const { page } = await boot(t, base({ "GET /v1/console/plugins/corvin-knowledge/doc/UA?project=demo": { __delay: 400, data: { entity: ENTS[0], markdown: "late body" } } }));
  await page.click('#tabs [data-view="kb"]');
  await page.waitForSelector("#kb-list .wb-row");
  await page.click('#kb-list .wb-row:has-text("ADR-0001")');
  await page.click("#reader-back");
  await page.waitForTimeout(600);
  assert.equal(await page.isHidden("#reader"), true);
  assert.doesNotMatch(await page.textContent("#reader-id"), /ADR-0001/);
  assert.doesNotMatch(await page.textContent("#reader-body"), /late body/);
});

// ---- 6: the filter does not start a request per key ----------------------------------------------------------------------------
test("6: typing in the filter of the Team view reads the team at most twice; the refresh button reads it again", { skip }, async (t) => {
  const { page } = await boot(t, base({
    "GET /v1/console/task-tracking/team/members?scope=project:demo": { members: [{ member_id: "M-0001", github_login: "alice", active: true }] },
  }));
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  await page.click('#tasks-views [data-tv="team"]');
  await page.waitForSelector(".tvm-member");
  const n0 = await apiCount(page, "");
  await page.type("#tasks-filter", "frontend", { delay: 20 });
  await page.waitForTimeout(400);
  const n = (await apiCount(page, "")) - n0;
  assert.ok(n <= 2, `${n} requests for 8 keys`);
  assert.match(await page.textContent("#tasks-host"), /No member matches the filter/);
  const m0 = await apiCount(page, "team/members");
  await page.click("#view-tasks .wb-refresh");
  await page.waitForTimeout(300);
  assert.equal(await apiCount(page, "team/members") - m0, 1, "the refresh button reads the team again");
});

// ---- 7: an unknown id from the reader is reported in the reader ----------------------------------------------------------------
test("7: an id that is not in the knowledge base, clicked in the reader, is reported in the reader", { skip }, async (t) => {
  const { page } = await boot(t, base({}));
  await page.click('#tabs [data-view="kb"]');
  await page.waitForSelector("#kb-list .wb-row");
  await page.click('#kb-list .wb-row:has-text("ADR-0001")');
  await page.waitForSelector('#reader-body .kb-ref[data-kbid="ADR-0999"]');
  await page.click('#reader-body .kb-ref[data-kbid="ADR-0999"]');
  await page.waitForTimeout(300);
  assert.equal(await page.isVisible("#reader"), true);
  assert.match(await page.textContent("#reader"), /ADR-0999 was not found/);
  assert.doesNotMatch(await page.textContent("#log"), /ADR-0999 was not found/);
});

// ---- 8: the send button says what it does --------------------------------------------------------------------------------------
test("8: during an answer the button reads 'Send note' while text is typed and 'Stop the answer' when the box is empty", { skip }, async (t) => {
  const { page, posted } = await boot(t, {});
  await page.fill("#input", "q1");
  await page.press("#input", "Enter");
  assert.equal(await page.getAttribute("#send", "aria-label"), "Stop the answer");
  await page.type("#input", "please also check x");
  assert.equal(await page.getAttribute("#send", "aria-label"), "Send note");
  assert.match(await page.getAttribute("#send", "title"), /note/i);
  await page.click("#send");
  assert.deepEqual((await posted((m) => m.type === "btw")).map((m) => m.text), ["please also check x"]);
  assert.equal(await page.getAttribute("#send", "aria-label"), "Stop the answer");
  await page.type("#input", "x");
  await page.fill("#input", "");
  await page.dispatchEvent("#input", "input");
  assert.equal(await page.getAttribute("#send", "aria-label"), "Stop the answer");
  await page.click("#send");
  assert.equal((await posted((m) => m.type === "cancel")).length, 1);
});

// ---- 9: keyboard ------------------------------------------------------------------------------------------------------------
test("9: a knowledge row is reachable with Tab and opens with Enter; the reader takes the focus and Esc returns it", { skip }, async (t) => {
  const { page } = await boot(t, base({}));
  await page.click('#tabs [data-view="kb"]');
  await page.waitForSelector("#kb-list .wb-row");
  const row = page.locator('#kb-list .wb-row:has-text("ADR-0002")');
  assert.equal(await row.evaluate((n) => n.tabIndex), 0);
  await row.focus();
  await page.keyboard.press("Enter");
  await page.waitForSelector("#reader:not([hidden])");
  assert.equal(await page.evaluate(() => document.activeElement.id), "reader-back");
  await page.waitForFunction(() => /ADR-0002/.test(document.getElementById("reader-id").textContent));
  await page.keyboard.press("Escape");
  assert.equal(await page.isHidden("#reader"), true);
  assert.match(await page.evaluate(() => document.activeElement.textContent), /ADR-0002/, "the focus is back on the row");
  await page.locator('#kb-list .wb-row:has-text("ADR-0001")').focus();
  await page.keyboard.press(" ");
  await page.waitForFunction(() => /ADR-0001/.test(document.getElementById("reader-id").textContent));
});

test("9: a plain task without a knowledge entry opens in the reader from the keyboard", { skip }, async (t) => {
  const { page } = await boot(t, base({}));
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  const row = page.locator('#tasks-list .wb-row:has-text("Plain task")');
  assert.equal(await row.evaluate((n) => n.tabIndex), 0);
  await row.focus();
  await page.keyboard.press("Enter");
  await page.waitForSelector("#reader:not([hidden])");
  assert.match(await page.textContent("#reader-body"), /Plain task without a knowledge entry/);
  assert.equal(await page.evaluate(() => document.activeElement.id), "reader-back");
  await page.keyboard.press("Escape");
  assert.equal(await page.isVisible("#view-tasks"), true);
  assert.match(await page.evaluate(() => document.activeElement.textContent), /Plain task/);
});

// ---- 10: a rewritten file does not break the older card ------------------------------------------------------------------------
test("10: a file written again loads fresh and the older card of it keeps working", { skip }, async (t) => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const { page, send } = await boot(t, {});
  await send({ type: "history", turns: [{ role: "assistant", parts: [{ kind: "text", text: "made it" }, { kind: "artifact", path: "out/chart.png", name: "chart.png", mime: "image/png", size: 100 }] }] });
  const req = await page.evaluate(() => window.__posted.filter((m) => m.type === "media").pop());
  await send({ type: "mediaResult", id: req.id, ok: true, mime: "image/png", b64: PNG });
  await page.waitForSelector("#log img.artifact-img");
  const oldSrc = await page.$eval("#log img.artifact-img", (i) => i.src);
  await send({ type: "event", event: { type: "artifact", path: "out/chart.png", name: "chart.png", mime: "image/png", size: 100 } });
  const req2 = await page.evaluate(() => window.__posted.filter((m) => m.type === "media").pop());
  assert.notEqual(req2.id, req.id, "the new file is read again");
  await send({ type: "mediaResult", id: req2.id, ok: true, mime: "image/png", b64: PNG });
  await page.waitForFunction(() => document.querySelectorAll("#log img.artifact-img").length === 2);
  // the page's CSP allows blob: images (not fetch): a revoked URL fails to load
  const loads = await page.evaluate((u) => new Promise((res) => { const i = new Image(); i.onload = () => res(true); i.onerror = () => res(false); i.src = u; }), oldSrc);
  assert.equal(loads, true, "the old card's file is still there");
});

// ---- 11, 12: the answer row ------------------------------------------------------------------------------------------------------
test("11: after the console goes offline mid-answer, the next answer gets its own row below the next question", { skip }, async (t) => {
  const { page, send } = await boot(t, {});
  await page.fill("#input", "q1");
  await page.press("#input", "Enter");
  await send({ type: "event", event: { type: "delta", text: "partial" } });
  await page.waitForTimeout(120);
  await send({ type: "state", conn: "offline" });
  await send({ type: "state", conn: "connected" });
  await page.fill("#input", "q2");
  await page.press("#input", "Enter");
  await send({ type: "event", event: { type: "delta", text: "fresh" } });
  await send({ type: "event", event: { type: "done" } });
  const order = await page.$$eval("#log .msg", (n) => n.map((m) => `${m.classList.contains("user") ? "U" : "A"}:${m.querySelector(".body").textContent}`));
  assert.deepEqual(order, ["U:q1", "A:partial", "U:q2", "A:fresh"]);
});

test("12: a replayed turn while the own question waits leaves no empty answer row", { skip }, async (t) => {
  const { page, send } = await boot(t, {});
  await page.fill("#input", "q1");
  await page.press("#input", "Enter");
  await send({ type: "event", event: { type: "turn_attach" } });
  await send({ type: "event", event: { type: "delta", text: "replayed" } });
  await send({ type: "event", event: { type: "done" } });
  assert.deepEqual(await page.$$eval("#log .msg.assistant .body", (n) => n.map((b) => b.textContent)), ["replayed"]);
});

// ---- 13: tabs and the slash palette for the keyboard and screen readers -------------------------------------------------------
test("13: the tabs move with the arrow keys, Home and End, with one tab stop and aria-controls", { skip }, async (t) => {
  const { page } = await boot(t, base({}));
  const tabs = () => page.$$eval("#tabs [role=tab]", (n) => n.map((b) => ({ v: b.dataset.view, ti: b.getAttribute("tabindex"), sel: b.getAttribute("aria-selected"), ctl: b.getAttribute("aria-controls"), ctlOk: !!document.getElementById(b.getAttribute("aria-controls") || "-") })));
  let s = await tabs();
  assert.deepEqual(s.map((x) => x.ti), ["0", "-1", "-1", "-1", "-1"]);
  for (const x of s) assert.ok(x.ctlOk, `${x.v} controls ${x.ctl}`);
  await page.focus('#tabs [data-view="chat"]');
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.view), "projects");
  assert.equal(await page.isVisible("#view-projects"), true);
  s = await tabs();
  assert.deepEqual(s.map((x) => x.ti), ["-1", "0", "-1", "-1", "-1"]);
  await page.keyboard.press("End");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.view), "kb", "the last VISIBLE tab: CorvinTV has its own window");
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.view), "chat", "wraps around");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.view), "kb");
  await page.keyboard.press("Home");
  assert.equal(await page.evaluate(() => document.body.dataset.view), "chat");
});

for (const w of [260, 320]) {
  test(`13: at ${w} px every tab fits, as a symbol with its name for screen readers`, { skip }, async (t) => {
    const { page } = await boot(t, base({}), { width: w, height: 600 });
    await page.waitForTimeout(50);
    const r = await page.evaluate(() => {
      const nav = document.getElementById("tabs");
      const nr = nav.getBoundingClientRect();
      return { fits: nav.scrollWidth <= nav.clientWidth, tabs: [...nav.querySelectorAll("[role=tab]")].map((b) => ({ right: b.getBoundingClientRect().right, name: b.getAttribute("aria-label") || b.title })), navRight: nr.right };
    });
    assert.ok(r.fits, "no tab is cut off");
    for (const x of r.tabs) { assert.ok(x.right <= r.navRight + 0.5); assert.ok(x.name); }
  });
}

test("13: the slash palette is a listbox the input points at: aria-expanded, option ids, aria-activedescendant", { skip }, async (t) => {
  const { page } = await boot(t, {});
  assert.equal(await page.getAttribute("#input", "aria-controls"), "slash");
  assert.equal(await page.getAttribute("#input", "aria-expanded"), "false");
  await page.type("#input", "/e");
  assert.equal(await page.getAttribute("#input", "aria-expanded"), "true");
  const ids = await page.$$eval("#slash [role=option]", (n) => n.map((o) => ({ id: o.id, sel: o.getAttribute("aria-selected") })));
  assert.ok(ids.length >= 2 && ids.every((o) => o.id));
  assert.equal(await page.getAttribute("#input", "aria-activedescendant"), ids[0].id);
  assert.equal(ids[0].sel, "true");
  await page.keyboard.press("ArrowDown");
  const second = await page.$eval("#slash [role=option][aria-selected=true]", (o) => o.id);
  assert.equal(await page.getAttribute("#input", "aria-activedescendant"), second);
  assert.notEqual(second, ids[0].id);
  await page.keyboard.press("Escape");
  assert.equal(await page.getAttribute("#input", "aria-expanded"), "false");
  assert.equal(await page.getAttribute("#input", "aria-activedescendant"), null);
});

// ---- 14: the amber text is readable -----------------------------------------------------------------------------------------
for (const [name, theme] of Object.entries(THEMES)) {
  test(`14: stale runs in the Activity view are readable (>= 4.5:1) in ${name}; the amber stays on the marks`, { skip }, async (t) => {
    const fix = base({ "GET /v1/console/initiatives/tasks?finished_limit=100": {
      totals: { active: 1, stale: 1 }, types: [{ type: "chat", label: "Chat", active: 1 }],
      active: [{ type: "chat", title: "An old run", status: "stale", stale_reason: "No heartbeat for 2 h", started_at: new Date(Date.now() - 7200e3).toISOString() }], finished: [] } });
    const { page } = await boot(t, fix, { theme });
    await page.click('#tabs [data-view="tasks"]');
    await page.waitForSelector("#tasks-list .wb-row");
    await page.click('#tasks-views [data-tv="activity"]');
    await page.waitForSelector(".tva-stale");
    const pairs = await page.evaluate(() => {
      const bgOf = (n) => { for (let p = n; p; p = p.parentElement) { const c = getComputedStyle(p).backgroundColor; if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) return c; } return getComputedStyle(document.body).backgroundColor; };
      return [".tva-t-warn b", ".tva-st-warn .tva-status", ".tva-stale"].map((sel) => { const n = document.querySelector(sel); return { sel, fg: getComputedStyle(n).color, bg: bgOf(n) }; })
        .concat([{ sel: "dot", fg: getComputedStyle(document.querySelector(".tva-st-warn .tva-sdot")).backgroundColor }]);
    });
    for (const p of pairs.slice(0, 3)) {
      const r = contrast(p.fg, p.bg);
      assert.ok(r >= 4.5, `${p.sel}: ${p.fg} on ${p.bg} is ${r.toFixed(2)}:1`);
    }
    assert.deepEqual(parseColor(pairs[3].fg).slice(0, 3).map((c) => Math.round(c * 255)), [192, 138, 30], "the status dot keeps the amber");
  });
}

// ---- 15: the background strip keeps focus and pressed buttons ------------------------------------------------------------------
test("15: a refresh of the background strip keeps the focus on a Cancel button and keeps a pressed one disabled", { skip }, async (t) => {
  const { page, send } = await boot(t, {});
  const tasks = { type: "tasks", sid: "s1", now: Date.now() / 1000, tasks: [{ task_id: "k1", status: "running", instruction_preview: "first" }, { task_id: "k2", status: "running", instruction_preview: "second" }] };
  await send(tasks);
  const cancel = (n) => page.locator("#activity .act-row").filter({ hasText: n }).locator(".act-cancel");
  await cancel("second").focus();
  await send(tasks);
  assert.match(await page.evaluate(() => document.activeElement.closest(".act-row")?.textContent || ""), /second/);
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains("act-cancel")), true, "the focus stays on the Cancel button");
  await cancel("first").click();
  assert.equal(await cancel("first").isDisabled(), true);
  await send(tasks);
  assert.equal(await cancel("first").isDisabled(), true, "a pressed Cancel stays pressed across a refresh");
  assert.equal(await cancel("second").isDisabled(), false);
});

// ---- 16: the Ready tooltip is plain words ---------------------------------------------------------------------------------------
test("16: the Ready tag on the Board explains itself in plain words", { skip }, async (t) => {
  const items = [{ id: "t9", kind: "task", title: "T-0009 · Login", status: "open", parent_id: null, child_ids: [], labels: ["ready"] }];
  const { page } = await boot(t, base({ "GET /v1/console/task-tracking/items?scope=project:demo": { items } }), { init: () => localStorage.setItem("corvinos.tasks.view", "board") });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector(".tvb-tag.good");
  const title = await page.getAttribute(".tvb-tag.good", "title");
  assert.match(title, /^Ready to implement/);
  assert.doesNotMatch(title, /implementation_ready/);
});

// ---- A: a dropped folder leaves out files that may hold a secret (same rule as the hosts' attachments) --------------------------
test("A: a dropped folder leaves out secret files and folders and says so; a single dropped .env still goes", { skip }, async (t) => {
  const { page } = await boot(t, {});
  const names = await page.evaluate(async () => {
    const file = (name) => ({ isFile: true, isDirectory: false, name, file: (ok) => ok(new File(["x"], name, { type: "text/plain" })) });
    const dir = (name, kids) => ({ isFile: false, isDirectory: true, name, createReader: () => { let done = false; return { readEntries: (ok) => { ok(done ? [] : kids); done = true; } }; } });
    const tree = dir("proj", [
      file("app.py"), file(".env"), file(".ENV.local"), file(".env.example"), file("id_rsa"), file("id_rsa.pub"), file("server.PEM"),
      file("credentials.json"), file("service-account-prod.json"), file(".npmrc"), file("notes.md"),
      dir(".SSH", [file("config")]), dir("src", [file("main.ts"), file("tls.key")]),
    ]);
    const drop = (entries) => {
      const ev = new Event("drop", { cancelable: true });
      Object.defineProperty(ev, "dataTransfer", { value: { types: ["Files"], items: entries.map((e) => ({ webkitGetAsEntry: () => e })), files: [] } });
      window.dispatchEvent(ev);
    };
    drop([tree]);
    await new Promise((r) => setTimeout(r, 300));
    drop([file(".env")]);
    await new Promise((r) => setTimeout(r, 300));
    return window.__posted.filter((m) => m.type === "attachData").map((m) => m.files.map((f) => f.name));
  });
  assert.deepEqual(names[0].sort(), ["proj__.env.example", "proj__app.py", "proj__id_rsa.pub", "proj__notes.md", "proj__src__main.ts"]);
  assert.deepEqual(names[1], [".env"], "a file dropped on its own is the person's choice");
  assert.match(await page.textContent("#attach-bar"), /left out: may hold a secret/);
});

// ---- B: the voice button is released by speakDone, for the newest request only -------------------------------------------------
test("B: speakDone releases the voice button only when it answers the newest summary request (or names none)", { skip }, async (t) => {
  const { page, send } = await boot(t, {});
  const speaking = () => page.$eval("#speak", (b) => b.classList.contains("speaking"));
  for (const q of ["q1", "q2"]) {
    await page.fill("#input", q);
    await page.press("#input", "Enter");
    await send({ type: "event", event: { type: "delta", text: `answer to ${q}` } });
    await send({ type: "event", event: { type: "done" } });
  }
  const ids = (await page.evaluate(() => window.__posted.filter((m) => m.type === "speak").map((m) => m.id)));
  assert.equal(ids.length, 2);
  assert.equal(await speaking(), true);
  await send({ type: "speakDone", id: ids[0] });
  assert.equal(await speaking(), true, "an older request's speakDone does not end the newer one");
  await send({ type: "speakDone", id: ids[1] });
  assert.equal(await speaking(), false);
  await page.fill("#input", "q3");
  await page.press("#input", "Enter");
  await send({ type: "event", event: { type: "delta", text: "three" } });
  await send({ type: "event", event: { type: "done" } });
  assert.equal(await speaking(), true);
  await send({ type: "speakDone" });
  assert.equal(await speaking(), false, "a speakDone without an id releases it");
});
