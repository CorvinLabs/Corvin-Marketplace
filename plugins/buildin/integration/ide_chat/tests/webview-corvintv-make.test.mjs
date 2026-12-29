// Making a video in the CorvinTV tab: what must hold when the console is slow, silent or gone for a moment, and the composer that works like
// the chat's (one line, files, a folder, voice). Real Chromium, the real built chat.html, a scripted host. Needs PLAYWRIGHT_DIR.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try { chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium; } catch { /* skipped below */ }
const opt = { skip: !chromium && "playwright not available (set PLAYWRIGHT_DIR)", timeout: 45000 };
const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("testnonce123").split("{{THEME_CSS}}").join("");
const V = "/v1/console/video";
const TPL = (id, en, extra = {}) => ({ id, name: { en }, summary: { en: `${en} summary` }, duration: { min_s: 20, target_s: 40, max_s: 120 }, available: true, ...extra });
const TEMPLATES = [TPL("standard", "Standard"), TPL("code_tour", "Code tour"), TPL("website", "Website tour", { mode: "website" })];
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const IN_TIME = { ok: false, error: "The console did not answer in time." };

/** The tab, open, with a host that answers `api` from `routes` ("METHOD path-without-query" -> data | {ok:false,error} | (msg, n) => either). */
async function open(t, routes = {}, { width = 420, caps = { fullscreen: true, video: true } } = {}) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.exposeFunction("__toHost", (m) => { onPost(m).catch(() => {}); });
  await page.addInitScript(() => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => { window.__posted.push(m); window.__toHost(m); } });
  });
  const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent("message", { data: d })), data);
  const calls = [];
  const all = {
    "GET /v1/console/projects": { projects: [{ id: "demo", title: "Demo", path: "/p/demo", state: "ready" }] },
    [`GET ${V}/templates`]: { templates: TEMPLATES },
    [`GET ${V}/styles`]: { styles: [] },
    [`GET ${V}/overview`]: { storage: { used_bytes: 50 * 1024 ** 2, quota_bytes: 1024 ** 3, full: false } },
    [`GET ${V}/jobs`]: { jobs: [] },
    ...routes,
  };
  async function onPost(m) {
    if (m.type === "videoMedia") { await send({ type: "videoResult", id: m.id, ok: true, mime: m.kind ? "image/png" : "video/mp4", b64: PNG }); return; }
    if (m.type !== "api") return;
    const key = `${m.method} ${m.path.split("?")[0]}`;
    calls.push({ key, path: m.path, body: m.body });
    const r = all[key];
    const a = typeof r === "function" ? await r(m, calls.filter((c) => c.key === key).length) : r;
    if (a === null) return;                                       // no answer at all
    await send(a && a.ok === false ? { type: "apiResult", id: m.id, ...a } : { type: "apiResult", id: m.id, ok: true, data: a ?? {} });
  }
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  await send({ type: "caps", caps });
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  // CorvinTV's tab row only still exists outside the plain chat (plugin ADR-0037) - simulate the Task Manager window.
  await send({ type: "panelMode", view: "video", single: false });
  await page.click("#tab-video");
  await page.locator("#tv-tiles .tv-tile").first().waitFor({ state: "attached" });
  const posted = (type) => page.evaluate((x) => window.__posted.filter((m) => m.type === x), type);
  const make = async (text) => { await page.fill("#video-task", text); await page.keyboard.press("Enter"); };
  const log = (text) => page.locator("#video-log").getByText(text).waitFor({ timeout: 15000 });
  return { page, send, calls, errors, posted, make, log, of: (key) => calls.filter((c) => c.key === key) };
}
const JOB = "job_abcdef12";
const START = { [`POST ${V}/jobs`]: { job_id: JOB, status: "pending" } };
const P = `GET ${V}/jobs/${JOB}/progress`;

test("a progress read that gets no answer never ends the video: it is asked again until the console says how it ended", opt, async (t) => {
  const v = await open(t, { ...START, [P]: (_m, n) => (n === 1 ? IN_TIME : n === 2 ? { encoding_progress: 40, status: "running", current_step: "rendering" } : { encoding_progress: 100, status: "complete" }) });
  await v.make("a tour");
  await v.page.locator("#tv-jobs .tv-job").waitFor();
  assert.ok(await v.page.evaluate(() => document.querySelector(".tv-idle").classList.contains("busy")), "the mark on the stage shows that it works");
  await v.log("Done.");
  await v.page.locator("#tv-screen video").waitFor({ state: "attached" });
  assert.equal(v.of(P).length, 3);
  assert.equal(await v.page.locator("#tv-jobs .tv-job").count(), 0);
  assert.equal(await v.page.locator("#video-log .err").count(), 0);
  assert.deepEqual(v.errors, []);
});

test("an order whose answer got lost is looked up in the list, not made twice", opt, async (t) => {
  let ordered = false;
  const v = await open(t, {
    [`POST ${V}/jobs`]: () => { ordered = true; return IN_TIME; },
    [`GET ${V}/jobs`]: () => ({ jobs: ordered ? [{ id: JOB, task: "a tour", status: "running", percent: 12 }] : [] }),
    [P]: { encoding_progress: 12, status: "running" },
  });
  await v.make("a tour");
  await v.page.locator(`#tv-jobs [data-job="${JOB}"]`).waitFor();
  assert.equal(v.of(`POST ${V}/jobs`).length, 1);
  assert.equal(await v.page.inputValue("#video-task"), "");
  assert.equal(await v.page.locator("#video-log .err").count(), 0);
});

test("an order that failed keeps the text and says why; a project that files no videos does not stop the video", opt, async (t) => {
  const v = await open(t, { ...START, [P]: { status: "running", encoding_progress: 1 },
    [`POST ${V}/jobs`]: (m, n) => (n === 1 ? { ok: false, error: "The video storage is full." } : m.body.project_id ? { ok: false, error: "HTTP 409: project 'demo' has no videos feature" } : { job_id: JOB }) });
  await v.make("a tour");
  await v.log("The video storage is full.");
  assert.equal(await v.page.inputValue("#video-task"), "a tour");
  await v.page.keyboard.press("Enter");
  await v.page.locator("#tv-jobs .tv-job").waitFor();
  const sent = v.of(`POST ${V}/jobs`).map((c) => c.body.project_id);
  assert.deepEqual(sent, ["demo", "demo", undefined]);
});

test("a video that was being made before the tab opened is followed; it can be stopped", opt, async (t) => {
  let stopped = false;
  const v = await open(t, {
    [`GET ${V}/jobs`]: () => ({ jobs: [{ id: JOB, task: "from the console", status: stopped ? "cancelled" : "running", percent: 30 }] }),
    [P]: () => ({ encoding_progress: 30, status: stopped ? "cancelled" : "running" }),
    [`POST ${V}/jobs/${JOB}/cancel`]: () => { stopped = true; return { ok: true }; },
  });
  await v.page.locator("#tv-jobs .tv-job-title").getByText("from the console").waitFor();
  await v.page.click("#tv-jobs .tv-job button");
  await v.page.waitForFunction(() => !document.querySelector("#tv-jobs .tv-job"));
  assert.equal(v.of(`POST ${V}/jobs/${JOB}/cancel`).length, 1);
  await v.page.locator("#video-mine-list .failed").waitFor();
  assert.deepEqual(v.errors, []);
});

test("the list brings itself up to date: a video finished elsewhere appears without a click", opt, async (t) => {
  let more = false;
  const v = await open(t, { [`GET ${V}/jobs`]: () => ({ jobs: more ? [{ id: "job_00000001", task: "new one", status: "complete" }] : [] }) });
  await v.page.locator("#video-mine-list").getByText("Your videos appear here.").waitFor();
  more = true;
  await v.page.locator("#video-mine-list .wb-title").getByText("new one").waitFor({ timeout: 25000 });
});

test("the idle stage shows the CorvinOS mark; the field is one line and grows; nothing overflows a narrow side bar", opt, async (t) => {
  const v = await open(t, {}, { width: 320 });
  const s = await v.page.evaluate(() => {
    const f = document.getElementById("video-task"); const line = parseFloat(getComputedStyle(f).lineHeight) || 18;
    const logo = document.querySelector("#tv-screen .tv-logo").getBoundingClientRect();
    return { h: f.getBoundingClientRect().height, line, logo: logo.width, over: document.documentElement.scrollWidth - innerWidth, view: document.getElementById("view-video").scrollWidth - document.getElementById("view-video").clientWidth };
  });
  assert.ok(s.logo > 40, "the mark is visible");
  assert.ok(s.h < s.line * 2.4, `one line high: ${s.h} px at a line height of ${s.line}`);
  assert.ok(s.over <= 0 && s.view <= 0, JSON.stringify(s));
  await v.page.fill("#video-task", "one\ntwo\nthree\nfour");
  assert.ok((await v.page.locator("#video-task").boundingBox()).height > s.h + s.line);
  assert.equal(await v.page.evaluate(() => document.getElementById("video-start").disabled), false);
});

test("templates are tiles: chosen by mouse or keys, remembered; Film and a website tour send their own options", opt, async (t) => {
  const v = await open(t, { ...START, [P]: { status: "running", encoding_progress: 1 } });
  assert.match(await v.page.textContent("#tv-template"), /Code tour/);
  await v.page.click("#tv-template");
  assert.equal(await v.page.locator("#tv-tiles .tv-tile svg").count(), 4, "every tile has its symbol");
  await v.page.keyboard.press("Escape");
  assert.equal(await v.page.isVisible("#tv-templates"), false);
  await v.page.click("#tv-template");
  await v.page.click('#tv-tiles [data-template="website"]');
  await v.make("show the page");
  await v.log("address of the page");
  assert.equal(v.of(`POST ${V}/jobs`).length, 0);
  await v.make("example.org, the start page");
  await v.page.locator("#tv-jobs .tv-job").waitFor();
  const web = v.of(`POST ${V}/jobs`)[0].body;
  assert.equal(web.video_template, "website");
  assert.deepEqual([web.website_minutes, web.website_langs], [3, ["en"]]);
  await v.page.click("#tv-template");
  await v.page.click('#tv-tiles [data-template="__film"]');
  await v.page.locator("#tv-options").getByText("DE").click();
  await v.make("a film");
  await v.page.waitForFunction(() => window.__posted.filter((m) => m.type === "api" && m.method === "POST").length === 2);
  const film = v.of(`POST ${V}/jobs`)[1].body;
  assert.deepEqual([film.mode, film.cinematic_minutes, film.cinematic_langs, "video_template" in film], ["cinematic", 3, ["de"], false]);
});

test("attachments: files and a folder become sources of the order, can be removed, and go away once it is sent", opt, async (t) => {
  const v = await open(t, { ...START, [P]: { status: "running", encoding_progress: 1 } });
  await v.page.click("#tv-attach-folder");
  assert.deepEqual((await v.posted("videoAttachPick")).map((m) => [m.kind, m.room]), [["folder", 4]]);
  await v.send({ type: "videoAttached", sources: [{ name: "app/", text: "x".repeat(19000), files: 7, truncated: true }, { name: "note.md", text: "n", files: 1 }, { name: "gone.md", text: "g", files: 1 }], failed: [{ name: ".env", error: "may hold secrets" }] });
  await v.log(".env: may hold secrets");
  assert.deepEqual(await v.page.locator("#tv-attach-bar .chip-name").allTextContents(), ["app/ (7)", "note.md", "gone.md"]);
  await v.page.click("#tv-attach-bar .chip:nth-child(3) button");
  await v.make("explain it");
  await v.page.locator("#tv-jobs .tv-job").waitFor();
  assert.deepEqual(v.of(`POST ${V}/jobs`)[0].body.sources.map((s) => [s.name, s.text.length]), [["app/", 19000], ["note.md", 1]]);
  assert.equal(await v.page.isVisible("#tv-attach-bar"), false);
});

test("a file dropped on the tab goes to the video, not to the chat", opt, async (t) => {
  const v = await open(t);
  await v.page.evaluate(() => {
    const d = new DataTransfer();
    d.items.add(new File(["hello"], "a.txt", { type: "text/plain" }));
    document.getElementById("view-video").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: d }));
  });
  await v.page.waitForFunction(() => window.__posted.some((m) => m.type === "videoAttachData"));
  const [m] = await v.posted("videoAttachData");
  assert.equal(Buffer.from(m.files[0].b64, "base64").toString(), "hello");
  assert.equal((await v.posted("attachData")).length, 0);
});

test("dictation started in CorvinTV lands in its field, not in the chat's", opt, async (t) => {
  const v = await open(t);
  await v.page.click("#video-mic");
  assert.ok((await v.page.evaluate(() => window.__posted.map((m) => m.type))).some((x) => /record/i.test(x)), "the host records");
  await v.send({ type: "recording", on: true });
  await v.send({ type: "transcript", text: "ein kurzer Rundgang" });
  await v.page.waitForFunction(() => document.getElementById("video-task").value.includes("ein kurzer Rundgang"), null, { timeout: 5000 });
  assert.equal(await v.page.inputValue("#input"), "");
});

test("change, save, delete and the studio: each asks the host or the console for exactly this video", opt, async (t) => {
  const A = "job_00000001";
  const v = await open(t, { ...START, [P]: { status: "running", encoding_progress: 1 }, [`GET ${V}/jobs`]: { jobs: [{ id: A, task: "first", status: "complete" }, { id: "job_00000002", task: "second", status: "complete" }] },
    [`GET ${V}/jobs/${A}/quality-metrics`]: { score: { passed: 1, total: 2 }, summary: { rendered_s: 65 }, checks: [{ label: "Sound", status: "pass" }, { label: "Pace", status: "warn", detail: "fast" }] } });
  await v.page.click(`#video-mine-list [data-job="${A}"]`);
  await v.page.locator("#tv-screen video").waitFor({ state: "attached" });
  await v.page.locator(`#video-mine-list [data-job="${A}"] img`).waitFor({ state: "attached" });
  await v.page.click("#tv-quality");
  await v.page.locator("#tv-quality-pop").getByText("1 of 2 checks passed").waitFor();
  await v.page.click("#tv-save");
  assert.deepEqual((await v.posted("videoSave")).map((m) => [m.jobId, m.title]), [[A, "first"]]);
  await v.page.click("#tv-studio");
  assert.equal((await v.posted("openConsole")).at(-1).jobId, A);
  await v.page.click("#tv-revise");
  assert.equal(await v.page.getAttribute("#video-task", "placeholder"), "What should change?");
  await v.make("shorter");
  await v.page.locator("#tv-jobs .tv-job").waitFor();
  const body = v.of(`POST ${V}/jobs`)[0].body;
  assert.deepEqual([body.base_job_id, "video_template" in body, "project_id" in body], [A, false, false]);
  await v.page.hover(`#video-mine-list [data-job="${A}"]`);
  await v.page.click(`#video-mine-list [data-job="${A}"] [aria-label="Delete this video"]`);
  assert.deepEqual((await v.posted("videoDelete")).map((m) => m.jobId), [A]);
  await v.send({ type: "videoDeleted", jobId: A });
  await v.page.waitForFunction(() => document.querySelector("#tv-screen .tv-logo"));
  assert.deepEqual(v.errors, []);
});

test("a host without the video relays (JetBrains) offers no button that does nothing", opt, async (t) => {
  const v = await open(t, {}, { caps: { fullscreen: true } });
  for (const id of ["tv-attach", "tv-studio", "tv-save"]) assert.equal(await v.page.isVisible(`#${id}`), false, id);
  assert.equal(await v.page.isVisible("#video-task"), true);
});

test("what is written or attached while an order is on its way stays for the next video", opt, async (t) => {
  let answer;
  const taken = new Promise((r) => { answer = r; });
  const v = await open(t, { [`POST ${V}/jobs`]: async () => { await taken; return { job_id: JOB }; }, [P]: { status: "running", encoding_progress: 1 } });
  await v.send({ type: "videoAttached", sources: [{ name: "old.md", text: "old", files: 1 }] });
  await v.make("the first");
  await v.page.waitForFunction((k) => window.__posted.some((m) => m.method === "POST" && m.path === k), `${V}/jobs`);
  await v.page.fill("#video-task", "the second");
  await v.send({ type: "videoAttached", sources: [{ name: "new.md", text: "new", files: 1 }] });
  answer();
  await v.page.locator("#tv-jobs .tv-job").waitFor();
  assert.equal(await v.page.inputValue("#video-task"), "the second");
  assert.deepEqual(await v.page.locator("#tv-attach-bar .chip-name").allTextContents(), ["new.md"]);
});

test("a slow console lists the video only later: the order is not called failed before that", opt, async (t) => {
  let ordered = 0;
  const v = await open(t, {
    [`POST ${V}/jobs`]: () => { ordered = Date.now(); return IN_TIME; },
    [`GET ${V}/jobs`]: () => ({ jobs: ordered && Date.now() - ordered > 3000 ? [{ id: JOB, task: "a tour", status: "running", percent: 1 }] : [] }),
    [P]: { status: "running", encoding_progress: 1 },
  });
  await v.make("a tour");
  await v.page.locator(`#tv-jobs [data-job="${JOB}"]`).waitFor({ timeout: 15000 });
  assert.equal(v.of(`POST ${V}/jobs`).length, 1);
  assert.equal(await v.page.locator("#video-log .err").count(), 0);
});

test("make it again: a draft comes back with undo, a failed change is a change again", opt, async (t) => {
  const v = await open(t, { [`GET ${V}/jobs`]: { jobs: [{ id: "job_00000002", task: "shorter", status: "error", revision_of: "job_00000001" }, { id: "job_00000001", task: "a tour", status: "complete" }] },
    ...START, [P]: { status: "running", encoding_progress: 1 } });
  await v.page.fill("#video-task", "my long draft");
  await v.page.locator('#video-mine-list [data-job="job_00000002"]').hover();
  await v.page.click('#video-mine-list [data-job="job_00000002"] .tv-acts button');
  assert.equal(await v.page.inputValue("#video-task"), "shorter");
  await v.log("Your text was replaced.");
  await v.page.keyboard.press("Control+Z");
  assert.equal(await v.page.inputValue("#video-task"), "my long draft");
  await v.make("shorter");
  await v.page.locator("#tv-jobs .tv-job").waitFor();
  assert.equal(v.of(`POST ${V}/jobs`)[0].body.base_job_id, "job_00000001");
});

test("a tab opened before the console answers fills itself as soon as it is connected", opt, async (t) => {
  let up = false;
  const off = (data) => () => (up ? data : { ok: false, error: { message: "CorvinOS is not connected" } });
  const v = await open(t, {
    "GET /v1/console/projects": off({ projects: [{ id: "demo", title: "Demo", state: "ready" }] }),
    [`GET ${V}/templates`]: off({ templates: TEMPLATES }),
    [`GET ${V}/jobs`]: off({ jobs: [{ id: JOB, task: "a tour", status: "complete" }] }),
  });
  assert.equal(await v.page.locator("#tv-tiles .tv-tile").count(), 1, "nothing but the film tile yet");
  await v.send({ type: "state", conn: "connecting", sid: "s1", sessions: [] });
  up = true;
  await v.send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  await v.page.waitForFunction(() => document.querySelectorAll("#tv-tiles .tv-tile").length === 4, null, { timeout: 5000 });
  await v.page.locator(`#video-mine-list [data-job="${JOB}"]`).waitFor({ timeout: 5000 });
  assert.equal(await v.page.locator(".wb-err, #video-log .err").count(), 0, "no old error stays");
});

test("a view that the chat left hears it at once instead of waiting for the time limit", opt, async (t) => {
  const v = await open(t, { [`POST ${V}/jobs`]: null });
  await v.make("a tour");
  await v.page.waitForFunction((k) => window.__posted.some((m) => m.method === "POST" && m.path === k), `${V}/jobs`);
  await v.send({ type: "moved" });
  await v.log("The chat is open in another place.");
  assert.equal(await v.page.inputValue("#video-task"), "a tour");
});

test("a background update of the tasks keeps the order of the table and the place in the graph", opt, async (t) => {
  const item = (id, title, extra = {}) => ({ id, title, kind: "task", status: "open", priority: 2, ...extra });
  let items = [item("i1", "I-01 · Plan", { kind: "initiative" }), item("t1", "T-0001 · Beta", { parent_id: "i1" }), item("t2", "T-0002 · Alpha", { parent_id: "i1" })];
  const v = await open(t, { "GET /v1/console/task-tracking/items": () => ({ items }) });
  await v.page.click("#tab-tasks");
  await v.page.click('#tasks-views [data-tv="table"]');
  await v.page.click('.tvtb-sort[data-key="title"]');
  await v.page.click('.tvtb-sort[data-key="title"]');
  const changed = async (n) => {
    items = [...items, item(`n${n}`, `T-100${n} · New ${n}`, { parent_id: "i1" })];
    await v.page.waitForTimeout(3100);                              // the calm time between two reads
    await v.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  };
  await changed(1);
  await v.page.locator(".tvtb-row").nth(3).waitFor();
  assert.equal(await v.page.locator('th[aria-sort="descending"] .tvtb-sort').getAttribute("data-key"), "title");
  await v.page.click('#tasks-views [data-tv="graph"]');
  await v.page.click(".tv-g-zoom >> nth=1");
  const place = () => v.page.locator(".tv-g-surface svg g[transform]").first().getAttribute("transform");
  const before = await place();
  await changed(2);
  await v.page.waitForFunction(() => /New 2/.test(document.querySelector(".tv-g-surface").textContent));
  assert.equal(await place(), before);
  assert.deepEqual(v.errors, []);
});
