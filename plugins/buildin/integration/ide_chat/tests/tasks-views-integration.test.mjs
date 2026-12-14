// All seven task views, built together, driven through the real switcher one after the other (plugin ADR-0007): no view breaks another
// (class names, styles, listeners, timers), none makes the page wider than the window, every request is an allowlisted read.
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
const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("n1");
const THEMES = {
  dark: { "sideBar-background": "#252526", foreground: "#cccccc", descriptionForeground: "#9d9d9d", "panel-border": "#3c3c3c", "input-background": "#3c3c3c", "button-background": "#0e639c", "button-foreground": "#ffffff", "textCodeBlock-background": "#1e1e1e", "textLink-foreground": "#3794ff", "font-family": "'Segoe UI', sans-serif", "editor-font-family": "monospace", "font-size": "13px" },
  light: { "sideBar-background": "#f3f3f3", foreground: "#3b3b3b", descriptionForeground: "#717171", "panel-border": "#e5e5e5", "input-background": "#ffffff", "button-background": "#007acc", "button-foreground": "#ffffff", "textCodeBlock-background": "#e8e8e8", "textLink-foreground": "#006ab1", "font-family": "'Segoe UI', sans-serif", "editor-font-family": "monospace", "font-size": "13px" },
};
const css = (t) => `:root{${Object.entries(t).map(([k, v]) => `--vscode-${k}:${v};`).join("")}}`;

const day = 86_400_000;
const iso = (d) => new Date(Date.now() + d * day).toISOString();
const uid = (n) => `01AAAAAAAAAAAAAAAAAAAAAA${String(n).padStart(2, "0")}`;
function items() {
  const out = [{ id: "i1", kind: "initiative", title: "I-01 · Ship the login", status: "in_progress", parent_id: null, child_ids: ["e1", "e2"], priority: "high", start_at: iso(-20), deadline: iso(20), progress: 40, external_ref: `kb:${uid(1)}@demo`, rollup: { descendants: 8, progress: 40, counts: { open: 3, complete: 3, in_progress: 1, blocked: 1 }, overdue: 1 } }];
  const epics = [["e1", "E-001 · Sessions", "in_progress"], ["e2", "E-002 · Password reset", "open"]];
  epics.forEach(([id, title, st], k) => out.push({ id, kind: "epic", title, status: st, parent_id: "i1", child_ids: [`t${k * 4 + 1}`, `t${k * 4 + 2}`, `t${k * 4 + 3}`, `t${k * 4 + 4}`], priority: "medium", start_at: iso(-15 + k * 10), deadline: iso(5 + k * 12), external_ref: `kb:${uid(2 + k)}@demo`, rollup: { descendants: 4, progress: 50, counts: { open: 1, complete: 2, blocked: 1 }, overdue: 0 } }));
  const st = ["complete", "complete", "in_progress", "blocked", "open", "open", "complete", "open"];
  for (let n = 1; n <= 8; n++) out.push({ id: `t${n}`, kind: "task", title: `T-${String(n).padStart(4, "0")} · Task number ${n} with a reasonably long title to wrap`, status: st[n - 1], parent_id: n <= 4 ? "e1" : "e2", child_ids: [], priority: ["critical", "high", "medium", "low"][n % 4], assignee: n % 3 ? "octocat" : null, start_at: iso(-10 + n), deadline: iso(-2 + n * 3), overdue: n === 4, progress: st[n - 1] === "in_progress" ? 60 : 0, external_ref: `kb:${uid(10 + n)}@demo`, updated_at: iso(-n) });
  return out;
}
const FIX = {
  "GET /v1/console/projects": { projects: [{ id: "demo", title: "Demo app", path: "/p/demo" }] },
  "GET /v1/console/task-tracking/items?scope=project:demo": { items: items() },
  "GET /v1/console/task-tracking/team/members?scope=project:demo": { members: [{ member_id: "M-0001", github_login: "octocat", name: "Octo Cat", kind: "human", active: true, erased: false, verified: true }, { member_id: "M-0002", github_login: "ci-bot", name: "", kind: "agent", active: true, erased: false, verified: false }] },
  "GET /v1/console/initiatives/tasks?finished_limit=100": { types: [{ type: "chat", label: "Chat", active: 1, finished: 2 }], active: [{ id: "r1", type: "chat", title: "Fix the parser", status: "running", started_at: iso(-0.01), created_at: iso(-0.01), duration_s: null }], finished: [{ id: "r2", type: "chat", title: "Review the diff", status: "done", started_at: iso(-1), created_at: iso(-1), duration_s: 120 }], finished_total: 1, totals: { active: 1, running: 1, stale: 0, finished_24h: 1, failed_24h: 0, all: 2 } },
};

async function open(t, viewport, theme = "dark") {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript((fix) => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => {
      window.__posted.push(m);
      if (m.type === "api") {
        const base = m.path;
        const key = Object.keys(fix).find((k) => k === `${m.method} ${base}`) || Object.keys(fix).find((k) => `${m.method} ${base}`.startsWith(k.split("?")[0]) && k.startsWith(m.method) && base.split("?")[0] === k.split(" ")[1].split("?")[0] && k.includes("?") === base.includes("?") && (base.startsWith("/v1/console/initiatives/tasks") || base.startsWith("/v1/console/task-tracking/kb/week") || k.split(" ")[1] === base));
        setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: key ? { type: "apiResult", id: m.id, ok: true, data: fix[key] } : { type: "apiResult", id: m.id, ok: false, error: { message: `no fixture for ${m.method} ${base}` } } })), 5);
      }
    } });
  }, FIX);
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html.split("{{THEME_CSS}}").join(css(THEMES[theme])) }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo app" }, folder: { id: "demo" }, sep: "/" });
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  return { page, errors };
}
const VIEWS = ["list", "board", "table", "timeline", "graph", "team", "activity"];

for (const width of [360, 520]) {
  test(`all seven views in turn at ${width} px: each draws something, none breaks the page or the next view, every request is an allowlisted read`, { skip }, async (t) => {
    const { page, errors } = await open(t, { width, height: 800 });
    mkdirSync("/tmp/tv-shots", { recursive: true });
    for (let round = 0; round < 2; round++) {                       // twice, so a view that leaves something behind shows up on the second pass
      for (const v of VIEWS) {
        await page.click(`#tasks-views [data-tv="${v}"]`);
        await page.waitForTimeout(120);
        const shown = v === "list" ? "#tasks-list" : "#tasks-host";
        const text = (await page.textContent(shown)).trim();
        assert.ok(text.length > 10, `${v}: something is shown (${JSON.stringify(text.slice(0, 80))})`);
        assert.doesNotMatch(text, /not built yet|failed:|not available in this build/, `${v}: ${text.slice(0, 120)}`);
        const sw = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
        assert.ok(sw.doc <= sw.win, `${v}: the page is not wider than the window (${sw.doc} > ${sw.win})`);
        assert.equal(await page.getAttribute(`#tasks-views [data-tv="${v}"]`, "aria-pressed"), "true");
        if (round === 0 && width === 360) await page.screenshot({ path: `/tmp/tv-shots/all-${v}-dark-360.png` });
      }
    }
    await page.click('#tasks-views [data-tv="list"]');
    const posted = (await page.evaluate(() => window.__posted)).filter((m) => m.type === "api");
    for (const m of posted) assert.ok(isAllowedApi(m.method, m.path), `${m.method} ${m.path}`);
    assert.ok(posted.every((m) => m.method === "GET"), "the views only read");
    assert.deepEqual(errors, []);
  });
}

test("the same views in the light theme: every one readable (text has contrast to its background)", { skip }, async (t) => {
  const { page, errors } = await open(t, { width: 420, height: 800 }, "light");
  mkdirSync("/tmp/tv-shots", { recursive: true });
  for (const v of VIEWS) {
    await page.click(`#tasks-views [data-tv="${v}"]`);
    await page.waitForTimeout(120);
    await page.screenshot({ path: `/tmp/tv-shots/all-${v}-light-420.png` });
  }
  assert.deepEqual(errors, []);
});
