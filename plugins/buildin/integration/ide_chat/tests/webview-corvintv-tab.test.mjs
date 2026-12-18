// CONCEPT-0147 D1: the fifth tab "CorvinTV" in the chat webview. Real Chromium, fake host, the real built chat.html -
// mounts through the actual tab/view wiring in workbench.js, not a direct call into the module. Needs Playwright:
// PLAYWRIGHT_DIR names a directory whose node_modules has it (playwright requires Node 20+; run this file with such a
// node binary, e.g. PLAYWRIGHT_DIR=... node20+ --test tests/webview-corvintv-tab.test.mjs).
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
const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("testnonce123").split("{{THEME_CSS}}").join("");
const STATE = { type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] };

const TEMPLATES = [
  { id: "code_tour", name: { en: "Code tour" }, summary: { en: "A short tour of the code." }, duration: { min_s: 20, target_s: 40, max_s: 120 }, available: true },
  { id: "standard", name: { en: "Standard" }, summary: { en: "The default recipe." }, duration: { min_s: 45, target_s: 90, max_s: 240 }, available: true },
];

async function open(t, { jobId = "job_abcdef12", errorMessage = null } = {}) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => window.__posted.push(m) });
  });
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent("message", { data: d })), data);
  const posted = () => page.evaluate(() => window.__posted.slice());
  let progressCalls = 0;
  // the host's answers to the workbench's api() relay - the real allowlisted paths (630917a), never a direct JS call
  const answer = async () => {
    for (const m of await posted()) {
      if (m.type !== "api" || m.__done) continue;
      const done = await page.evaluate((id) => { const x = window.__posted.find((p) => p.id === id && p.type === "api"); if (!x || x.__done) return true; x.__done = true; return false; }, m.id);
      if (done) continue;
      let data = {};
      if (m.method === "GET" && m.path === "/v1/console/projects") data = { projects: [{ id: "demo", title: "Demo", path: "/p/demo", state: "ready" }] };
      else if (m.method === "GET" && m.path === "/v1/console/video/templates") data = { templates: TEMPLATES };
      // field names must mirror the real route's response (video_producer_api.py's POST /jobs returns `job_id`, never `id` -
      // a prior version of this mock used `id` here, which let workbench.js read `job.id` (undefined) go undetected: the
      // progress poll then hit `/v1/console/video/jobs/undefined/progress` against a real console, reported from a real run)
      else if (m.method === "POST" && m.path === "/v1/console/video/jobs") data = { job_id: jobId, status: "pending", created_at: "2026-12-18T00:00:00Z" };
      else if (m.method === "GET" && m.path === `/v1/console/video/jobs/${jobId}/progress`) {
        progressCalls += 1;
        data = progressCalls < 2
          ? { job_id: jobId, status: "running", encoding_progress: 40, current_step: "rendering" }
          : errorMessage
            ? { job_id: jobId, status: "error", encoding_progress: 0, error_message: errorMessage }
            : { job_id: jobId, status: "complete", encoding_progress: 100 };
      }
      await send({ type: "apiResult", id: m.id, ok: true, data });
    }
  };
  // the host's answer to the inline-playback relay (videoMedia -> videoResult): a tiny real byte string, never the console's
  // own download URL (the webview has no connect-src at all - see chat.html's CSP), base64 the same way extension.js does it
  const FAKE_VIDEO_B64 = Buffer.from("not really an mp4, just enough bytes to prove the blob round trip").toString("base64");
  let videoMediaRequests = 0;
  const answerVideo = async () => {
    for (const m of await posted()) {
      if (m.type !== "videoMedia" || m.__done) continue;
      const done = await page.evaluate((id) => { const x = window.__posted.find((p) => p.id === id && p.type === "videoMedia"); if (!x || x.__done) return true; x.__done = true; return false; }, m.id);
      if (done) continue;
      videoMediaRequests += 1;
      await send({ type: "videoResult", id: m.id, ok: true, mime: "video/mp4", b64: FAKE_VIDEO_B64 });
    }
  };
  const pump = setInterval(() => { answer().catch(() => {}); answerVideo().catch(() => {}); }, 50);
  t.after(() => clearInterval(pump));
  await send({ type: "caps", caps: { fullscreen: true } });
  await send(STATE);
  return {
    page, send, posted, errors,
    lastJobBody: () => page.evaluate(() => window.__posted.filter((p) => p.type === "api" && p.method === "POST" && p.path === "/v1/console/video/jobs").at(-1)?.body),
    videoMediaRequests: () => videoMediaRequests,
  };
}

test("CorvinTV is the fifth tab, right of Knowledge, and its view mounts with the real template list", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  const tabIds = await v.page.locator("#tabs [role=tab]").evaluateAll((els) => els.map((e) => e.id));
  assert.deepEqual(tabIds, ["tab-chat", "tab-projects", "tab-tasks", "tab-kb", "tab-video"], "CorvinTV is the fifth tab, after Knowledge");
  assert.equal(await v.page.getAttribute("#tab-video", "aria-label"), "CorvinTV");
  await v.page.click("#tab-video");
  assert.equal(await v.page.isVisible("#view-video"), true);
  assert.equal(await v.page.getAttribute("#tab-video", "aria-selected"), "true");
  await v.page.locator("#video-template option").first().waitFor({ state: "attached", timeout: 8000 });
  const options = await v.page.locator("#video-template option").allTextContents();
  assert.deepEqual(options, ["Code tour", "Standard"], "the real /video/templates answer filled the picker");
  assert.equal(await v.page.inputValue("#video-template"), "code_tour", "the code-fit template is preferred by default");
  assert.deepEqual(v.errors, []);
});

test("starting a job carries the chat's current project, and the view polls the real progress endpoint through to completion", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.locator("#view-video .wb-project").waitFor({ state: "attached", timeout: 8000 });
  await v.page.selectOption("#view-video .wb-project", "demo");      // sets ctx.pid, same control the other tabs use
  await v.page.fill("#video-task", "a 30-second tour of the login flow");
  await v.page.click("#video-start");
  await v.page.locator("#video-log").getByText("Started.").waitFor({ timeout: 8000 });
  const body = await v.lastJobBody();
  assert.equal(body.task, "a 30-second tour of the login flow");
  assert.equal(body.project_id, "demo", "the job is bound to the project the chat works in (D2)");
  assert.equal(body.video_template, "code_tour");
  await v.page.locator("#video-status").getByText(/Working/).waitFor({ timeout: 8000 });
  await v.page.locator("#video-log").getByText("Done.").waitFor({ timeout: 8000 });
  assert.equal(await v.page.textContent("#video-status"), "Done.");
  assert.deepEqual(v.errors, []);
});

test("a finished job plays inline: a <video> with a blob: src appears in #video-player, through the real host relay", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.locator("#view-video .wb-project").waitFor({ state: "attached", timeout: 8000 });
  await v.page.fill("#video-task", "a 30-second tour of the login flow");
  await v.page.click("#video-start");
  await v.page.locator("#video-log").getByText("Done.").waitFor({ timeout: 8000 });
  await v.page.locator("#video-player video").waitFor({ state: "attached", timeout: 8000 });
  const src = await v.page.getAttribute("#video-player video", "src");
  assert.match(src, /^blob:/, "the player's src is a locally-built blob: URL (chat.html's CSP: media-src blob:), never the console's own download URL");
  assert.equal(await v.page.getAttribute("#video-player video", "controls"), "", "the <video> has playback controls");
  assert.equal(v.videoMediaRequests(), 1, "the file was fetched through the host's videoMedia relay, not inlined some other way");
  assert.deepEqual(v.errors, []);
});

test("a second job replaces the player and revokes the previous blob: URL (no leak)", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.locator("#view-video .wb-project").waitFor({ state: "attached", timeout: 8000 });
  await v.page.fill("#video-task", "first video");
  await v.page.click("#video-start");
  await v.page.locator("#video-log").getByText("Done.").waitFor({ timeout: 8000 });
  await v.page.locator("#video-player video").waitFor({ state: "attached", timeout: 8000 });
  const firstSrc = await v.page.getAttribute("#video-player video", "src");
  await v.page.fill("#video-task", "second video");
  await v.page.click("#video-start");
  // starting a new job clears the player immediately, before the new one is even done
  await v.page.locator("#video-player video").waitFor({ state: "detached", timeout: 2000 });
  const revoked = await v.page.evaluate((url) => fetch(url).then(() => false, () => true), firstSrc);
  assert.equal(revoked, true, "the previous job's blob: URL no longer resolves (revoked, not leaked)");
});

test("a failed job shows the real reason from the console, not a generic dead end", { skip, timeout: 20000 }, async (t) => {
  // Reported from a real run (Windows, no playwright package installed on that host's Python): the job ended
  // `status: "error"` and the tab printed only "The video could not be made. Open the console for details." -
  // even though the console's own JobDetailResponse already carried the real `error_message`
  // (CorvinOS commit: "/progress names the real error instead of pointing at the console"). The fix reads
  // that field through the SAME lightweight poll the tab already makes, no new endpoint.
  const msg = "Chromium (the web slide renderer) cannot start: the playwright package is not installed in this " +
    "Python; fix: /x/python -m pip install playwright; to accept plain Pillow slides instead set CORVINTV_ALLOW_PILLOW=1";
  const v = await open(t, { errorMessage: msg });
  await v.page.click("#tab-video");
  await v.page.locator("#view-video .wb-project").waitFor({ state: "attached", timeout: 8000 });
  await v.page.fill("#video-task", "a tour of the code");
  await v.page.click("#video-start");
  await v.page.locator("#video-log").getByText("playwright", { exact: false }).waitFor({ timeout: 8000 });
  const log = await v.page.textContent("#video-log");
  assert.ok(log.includes(msg), "the real console reason reaches the tab verbatim, fix command included");
  assert.ok(!log.includes("Open the console for details"), "the old generic dead-end text is not also shown");
  assert.equal(await v.page.textContent("#video-status"), "", "no stale 'Working...' status survives the failure");
  assert.deepEqual(v.errors, []);
});

test("leaving the tab stops the progress poll (no request after the tab is left)", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t, { jobId: "job_11112222" });
  await v.page.click("#tab-video");
  await v.page.locator("#video-template option").first().waitFor({ state: "attached", timeout: 8000 });
  await v.page.fill("#video-task", "tour");
  await v.page.click("#video-start");
  await v.page.locator("#video-log").getByText("Started.").waitFor({ timeout: 8000 });
  await v.page.waitForTimeout(150);
  await v.page.click("#tab-kb");
  const before = (await v.posted()).filter((m) => m.type === "api" && m.path.includes("/progress")).length;
  await v.page.waitForTimeout(500);
  const after = (await v.posted()).filter((m) => m.type === "api" && m.path.includes("/progress")).length;
  assert.equal(after, before, "no further progress poll once the person left the CorvinTV tab");
});
