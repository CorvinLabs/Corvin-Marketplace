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

const MY_VIDEOS = [
  { id: "job_11111111", task: "A tour of the login flow", status: "complete", created_at: "2026-12-17T10:00:00Z" },
  { id: "job_22222222", task: "How the retry loop works", status: "complete", created_at: "2026-12-16T09:00:00Z" },
];

const YOUTUBE_VIDEOS = [
  { id: "jWggoHyMEhM", title: "CorvinOS: The Amplifier", published: "2026-11-24T20:19:25+00:00" },
  { id: "kWC9rXrffiY", title: "CorvinOS: Memory and Learning", published: "2026-11-24T20:21:28+00:00" },
];

async function open(t, { jobId = "job_abcdef12", errorMessage = null, myVideos = MY_VIDEOS, youtubeVideos = YOUTUBE_VIDEOS,
  youtubeFails = false } = {}) {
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
      else if (m.method === "GET" && /^\/v1\/console\/video\/jobs\?limit=\d+$/.test(m.path)) data = { jobs: myVideos };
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
  // the host's answer to the YouTube-channel relay (youtubePlaylist -> youtubePlaylistResult): the webview never
  // contacts YouTube itself - only the host (extension.js's fetchYoutubePlaylist, real network access) does (ADR-0005)
  let youtubePlaylistRequests = 0;
  const answerYoutube = async () => {
    for (const m of await posted()) {
      if (m.type !== "youtubePlaylist" || m.__done) continue;
      const done = await page.evaluate((id) => { const x = window.__posted.find((p) => p.id === id && p.type === "youtubePlaylist"); if (!x || x.__done) return true; x.__done = true; return false; }, m.id);
      if (done) continue;
      youtubePlaylistRequests += 1;
      if (youtubeFails) await send({ type: "youtubePlaylistResult", id: m.id, ok: false, error: "YouTube did not answer in time" });
      else await send({ type: "youtubePlaylistResult", id: m.id, ok: true, videos: youtubeVideos });
    }
  };
  const pump = setInterval(() => { answer().catch(() => {}); answerVideo().catch(() => {}); answerYoutube().catch(() => {}); }, 50);
  t.after(() => clearInterval(pump));
  await send({ type: "caps", caps: { fullscreen: true } });
  await send(STATE);
  return {
    page, send, posted, errors,
    lastJobBody: () => page.evaluate(() => window.__posted.filter((p) => p.type === "api" && p.method === "POST" && p.path === "/v1/console/video/jobs").at(-1)?.body),
    videoMediaRequests: () => videoMediaRequests,
    youtubePlaylistRequests: () => youtubePlaylistRequests,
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
  await v.page.click("#tv-make > summary");                       // the form is folded below the player
  await v.page.locator("#view-video .wb-project").waitFor({ state: "attached", timeout: 8000 });
  await v.page.selectOption("#view-video .wb-project", "demo");      // sets ctx.pid, same control the other tabs use
  await v.page.locator("#video-template option").first().waitFor({ state: "attached", timeout: 8000 });   // the template list loads asynchronously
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

test("a finished job plays inline: a <video> with a blob: src appears on the one stage (#tv-screen), through the real host relay", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.click("#tv-make > summary");                       // the form is folded below the player
  await v.page.locator("#view-video .wb-project").waitFor({ state: "attached", timeout: 8000 });
  await v.page.fill("#video-task", "a 30-second tour of the login flow");
  await v.page.click("#video-start");
  await v.page.locator("#video-log").getByText("Done.").waitFor({ timeout: 8000 });
  await v.page.locator("#tv-screen video").waitFor({ state: "attached", timeout: 8000 });
  const src = await v.page.getAttribute("#tv-screen video", "src");
  assert.match(src, /^blob:/, "the player's src is a locally-built blob: URL (chat.html's CSP: media-src blob:), never the console's own download URL");
  assert.equal(await v.page.getAttribute("#tv-screen video", "controls"), "", "the <video> has playback controls");
  assert.equal(v.videoMediaRequests(), 1, "the file was fetched through the host's videoMedia relay, not inlined some other way");
  assert.deepEqual(v.errors, []);
});

test("a second finished job replaces the video on the stage and revokes the previous blob: URL (no leak)", { skip, timeout: 30000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.click("#tv-make > summary");                       // the form is folded below the player
  await v.page.locator("#view-video .wb-project").waitFor({ state: "attached", timeout: 8000 });
  await v.page.fill("#video-task", "first video");
  await v.page.click("#video-start");
  await v.page.locator("#video-log").getByText("Done.").waitFor({ timeout: 8000 });
  await v.page.locator("#tv-screen video").waitFor({ state: "attached", timeout: 8000 });
  const firstSrc = await v.page.getAttribute("#tv-screen video", "src");
  await v.page.click("#tv-list-mine .wb-row >> nth=1");              // another video on the same stage
  await v.page.waitForFunction((prev) => { const e = document.querySelector("#tv-screen video"); return e && e.getAttribute("src") !== prev; }, firstSrc, { timeout: 8000 });
  assert.equal(await v.page.locator("#tv-screen video").count(), 1, "one video on the stage, never two");
  const revoked = await v.page.evaluate((url) => fetch(url).then(() => false, () => true), firstSrc);
  assert.equal(revoked, true, "the previous video's blob: URL no longer resolves (revoked, not leaked)");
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
  await v.page.click("#tv-make > summary");                       // the form is folded below the player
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

test("My videos: lists finished jobs, plays one through the real blob relay, and autoplays the next on end", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.locator("#video-mine-list .wb-row").first().waitFor({ state: "attached", timeout: 8000 });
  const titles = await v.page.locator("#video-mine-list .wb-title").allTextContents();
  assert.deepEqual(titles, ["A tour of the login flow", "How the retry loop works"], "the real /jobs?limit= answer filled the list, newest first as given");

  await v.page.click("#video-mine-list .wb-row >> nth=0");
  await v.page.locator("#tv-screen video").waitFor({ state: "attached", timeout: 8000 });
  assert.equal(await v.page.textContent("#tv-title"), "A tour of the login flow", "the title bar names what is playing");
  const firstSrc = await v.page.getAttribute("#tv-screen video", "src");
  assert.match(firstSrc, /^blob:/, "played through the same local blob: URL mechanism as a just-finished job, never a direct console URL");
  assert.ok(await v.page.evaluate(() => document.getElementById("video-mine-list").querySelector(".wb-row.sel") != null),
    "the playing row is highlighted");

  await v.page.check("#video-mine-autoplay");
  await v.page.evaluate(() => document.querySelector("#tv-screen video").dispatchEvent(new Event("ended")));
  await v.page.waitForFunction((prevSrc) => {
    const el = document.querySelector("#tv-screen video");
    return el && el.getAttribute("src") !== prevSrc;
  }, firstSrc, { timeout: 8000 });
  const secondSrc = await v.page.getAttribute("#tv-screen video", "src");
  assert.match(secondSrc, /^blob:/);
  assert.notEqual(secondSrc, firstSrc, "autoplay advanced to the next video, a new blob: URL");
  assert.ok(v.videoMediaRequests() >= 2, "both videos were fetched through the real host relay, not resent from a cache");
  assert.deepEqual(v.errors, []);
});

test("CorvinOS channel: lists the real playlist feed, embeds nothing until a click, and never more than one video at once", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.click("#tv-src-yt");
  await v.page.locator("#video-yt-list .wb-row").first().waitFor({ state: "attached", timeout: 8000 });
  const titles = await v.page.locator("#video-yt-list .wb-title").allTextContents();
  assert.deepEqual(titles, ["CorvinOS: The Amplifier", "CorvinOS: Memory and Learning"], "the real parsed Atom-feed titles (ADR-0005), via the host relay - the webview never fetched them itself");
  assert.equal(v.youtubePlaylistRequests(), 1);

  assert.equal(await v.page.locator("#tv-screen iframe").count(), 0, "no embed is built before a person clicks a video (no preload)");

  await v.page.click("#video-yt-list .wb-row >> nth=0");
  await v.page.locator("#tv-screen iframe").waitFor({ state: "attached", timeout: 8000 });
  assert.equal(await v.page.locator("#tv-screen iframe").count(), 1, "exactly one embed, never more than one at once");
  const src = await v.page.getAttribute("#tv-screen iframe", "src");
  assert.equal(src, "https://www.youtube-nocookie.com/embed/jWggoHyMEhM?rel=0",
    "the privacy-enhanced -nocookie domain (ADR-0005), never a bare youtube.com embed");
  // YouTube answers "Error 153, video player configuration error" to an embed that sends no referrer at all (real-network run,
  // tests/e2e-live-corvintv.test.mjs); the origin-only policy is what its own embed code uses and is still private
  assert.equal(await v.page.getAttribute("#tv-screen iframe", "referrerpolicy"), "strict-origin-when-cross-origin");
  assert.match(await v.page.getAttribute("#tv-screen iframe", "allow"), /autoplay/);
  assert.equal(await v.page.isVisible("#tv-open"), true, "an Open on YouTube button is the way out if the embed is refused");

  await v.page.click("#video-yt-list .wb-row >> nth=1");
  await v.page.waitForFunction(() => {
    const f = document.querySelector("#tv-screen iframe");
    return f && f.src.includes("kWC9rXrffiY");
  }, { timeout: 8000 });
  assert.equal(await v.page.locator("#tv-screen iframe").count(), 1, "a second click replaces the embed, it does not add a second one");

  // leaving the CorvinTV tab must drop the embed outright (no postMessage control over an arbitrary third-party iframe)
  await v.page.click("#tab-kb");
  assert.equal(await v.page.locator("#tv-screen iframe").count(), 0, "the embed is removed when the tab is left, nothing keeps playing unseen");
  assert.deepEqual(v.errors, []);
});

test("CorvinOS channel: a feed fetch failure is shown, not a crash", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t, { youtubeFails: true });
  await v.page.click("#tab-video");
  await v.page.click("#tv-src-yt");
  await v.page.locator("#video-yt-list").getByText("did not answer", { exact: false }).waitFor({ timeout: 8000 });
  assert.equal(await v.page.locator("#tv-screen iframe").count(), 0);
  assert.deepEqual(v.errors, []);
});

test("leaving the tab stops the progress poll (no request after the tab is left)", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t, { jobId: "job_11112222" });
  await v.page.click("#tab-video");
  await v.page.click("#tv-make > summary");                       // the form is folded below the player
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

test("a webview that cannot decode YouTube's audio (VS Code's Electron: no AAC, no Opus) offers the video in the browser instead of an embed that cannot play", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.evaluate(() => { MediaSource.isTypeSupported = (type) => /avc1/.test(type); });   // H.264 video only, the measured Electron 43 answer
  await v.page.click("#tab-video");
  await v.page.click("#tv-src-yt");
  await v.page.locator("#video-yt-list .wb-row").first().waitFor({ timeout: 8000 });
  await v.page.click("#video-yt-list .wb-row >> nth=0");
  await v.page.locator("#tv-screen").getByText(/plays in your browser/).waitFor({ timeout: 8000 });
  assert.equal(await v.page.locator("#tv-screen iframe").count(), 0, "no embed that would stay black or show Error 153");
  assert.equal((await v.posted()).filter((p) => p.type === "openLink").length, 0, "choosing a video does not open a browser by itself");
  await v.page.click("#tv-screen button");                      // the card's button is the person's decision
  const opened = (await v.posted()).filter((p) => p.type === "openLink");
  assert.equal(opened.length, 1);
  assert.equal(opened[0].url, "https://www.youtube.com/watch?v=jWggoHyMEhM", "the host opens exactly this video's watch page");
  assert.deepEqual(v.errors, []);
});

test("one full-width player on top of the tab, one switch between My videos and the CorvinOS channel, the form folded away", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.locator("#video-mine-list .wb-row").first().waitFor({ state: "attached", timeout: 8000 });
  const box = await v.page.evaluate(() => {
    const vw = document.getElementById("view-video"); const view = vw.getBoundingClientRect();
    const st = document.getElementById("tv-screen").getBoundingClientRect();
    const first = document.querySelector("#view-video > *").id;
    return { viewW: vw.clientWidth, viewTop: view.top, screenW: st.width, screenTop: st.top, screenH: st.height, first };
  });
  assert.equal(box.first, "", "at the very top of the tab: the project dropdown bar, nothing blue before it");
  assert.equal(await v.page.evaluate(() => document.querySelector("#view-video").children[1].id), "tv-stage", "and the player directly under it");
  assert.deepEqual(await v.page.evaluate(() => [...document.querySelector("#view-video > .wb-bar").children].map((e) => e.tagName + (e.className ? "." + e.className.split(" ")[0] : ""))), ["SELECT.wb-project", "BUTTON.icon"], "that bar is the project dropdown (and its pin), nothing else");
  assert.ok(Math.abs(box.screenW - box.viewW) < 2, `the player spans the full width of the tab (${box.screenW} of ${box.viewW})`);
  await v.page.evaluate(() => { document.getElementById("starters").hidden = false; });        // the chat's "<project> is ready" card, forced on
  assert.equal(await v.page.isVisible("#starters"), false, "the chat's 'is ready' first-steps card is not shown above the videos");
  await v.page.click("#tab-chat");
  assert.equal(await v.page.isVisible("#starters"), true, "(and it is still the chat's own card)");
  await v.page.click("#tab-video");
  assert.ok(Math.abs(box.screenW / box.screenH - 16 / 9) < 0.05, "in 16:9");
  assert.equal(await v.page.evaluate(() => document.getElementById("tv-make").open), false, "the make-a-video form is folded below, not in the way");
  // the switch: My videos is shown first, the channel list is hidden until chosen, and the counts tell what is in each
  assert.equal(await v.page.isVisible("#video-mine-list"), true);
  assert.equal(await v.page.isVisible("#video-yt-list"), false);
  await v.page.locator("#video-yt-list .wb-row").first().waitFor({ state: "attached", timeout: 8000 });
  assert.equal(await v.page.textContent("#tv-count-mine"), "(2)");
  assert.equal(await v.page.textContent("#tv-count-yt"), "(2)");
  await v.page.click("#tv-src-yt");
  assert.equal(await v.page.isVisible("#video-yt-list"), true);
  assert.equal(await v.page.isVisible("#video-mine-list"), false);
  assert.equal(await v.page.getAttribute("#tv-src-yt", "aria-selected"), "true");
  assert.deepEqual(v.errors, []);
});

test("everything plays on the same stage: my video, then a channel video replaces it, previous/next walk the list that is playing", { skip, timeout: 30000 }, async (t) => {
  const v = await open(t);
  await v.page.route("https://www.youtube-nocookie.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>stub</title>" }));
  await v.page.click("#tab-video");
  await v.page.locator("#video-mine-list .wb-row").first().waitFor({ state: "attached", timeout: 8000 });
  assert.equal(await v.page.isDisabled("#tv-prev"), true, "nothing playing: nothing to step through");
  await v.page.click("#video-mine-list .wb-row >> nth=0");
  await v.page.locator("#tv-screen video").waitFor({ state: "attached", timeout: 8000 });
  await v.page.click("#tv-next");
  await v.page.waitForFunction(() => document.getElementById("tv-title").textContent === "How the retry loop works", null, { timeout: 8000 });
  await v.page.click("#tv-prev");
  await v.page.waitForFunction(() => document.getElementById("tv-title").textContent === "A tour of the login flow", null, { timeout: 8000 });
  // a channel video takes over the SAME stage: the file is gone from it, exactly one iframe is on it, and the title follows
  await v.page.click("#tv-src-yt");
  await v.page.click("#video-yt-list .wb-row >> nth=0");
  await v.page.locator("#tv-screen iframe").waitFor({ state: "attached", timeout: 8000 });
  assert.equal(await v.page.locator("#tv-screen video").count(), 0, "my video left the stage");
  assert.equal(await v.page.locator("#tv-screen > *").count(), 1, "exactly one thing on the stage");
  assert.equal(await v.page.textContent("#tv-title"), "CorvinOS: The Amplifier");
  assert.equal(await v.page.locator("#video-yt-list .wb-row.playing").count(), 1, "the playing channel row is marked");
  assert.equal(await v.page.locator("#video-mine-list .wb-row.playing").count(), 0, "and no row of the other list is");
  await v.page.click("#tv-next");                                   // next walks the CHANNEL list now
  await v.page.waitForFunction(() => document.getElementById("tv-title").textContent === "CorvinOS: Memory and Learning", null, { timeout: 8000 });
  assert.equal(await v.page.locator("#tv-screen iframe").count(), 1);
  assert.deepEqual(v.errors, []);
});

test("full screen: the stage (player, title, buttons) goes full screen, and falls back to filling the panel where the host refuses", { skip, timeout: 20000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.locator("#video-mine-list .wb-row").first().waitFor({ state: "attached", timeout: 8000 });
  await v.page.click("#video-mine-list .wb-row >> nth=0");
  await v.page.locator("#tv-screen video").waitFor({ state: "attached", timeout: 8000 });
  assert.equal(await v.page.getAttribute("#tv-full", "aria-pressed"), "false");
  await v.page.click("#tv-full");
  await v.page.waitForFunction(() => document.fullscreenElement && document.fullscreenElement.id === "tv-stage", null, { timeout: 5000 });
  assert.equal(await v.page.getAttribute("#tv-full", "aria-pressed"), "true");
  const size = await v.page.evaluate(() => ({ w: document.getElementById("tv-screen").getBoundingClientRect().width, vw: innerWidth }));
  assert.ok(size.w >= size.vw - 2, "in full screen the player spans the whole screen");
  await v.page.click("#tv-full");
  await v.page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5000 });
  assert.equal(await v.page.getAttribute("#tv-full", "aria-pressed"), "false");
  // a host that refuses requestFullscreen AND has no full screen of its own: the stage fills the panel and Esc leaves it
  await v.page.evaluate(() => { Element.prototype.requestFullscreen = () => Promise.reject(new Error("refused")); });
  await v.send({ type: "caps", caps: { fullscreen: false } });
  await v.page.click("#tv-full");
  await v.page.waitForFunction(() => document.getElementById("tv-stage").classList.contains("tv-expanded"), null, { timeout: 5000 });
  const box = await v.page.evaluate(() => { const r = document.getElementById("tv-stage").getBoundingClientRect(); return { w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }; });
  assert.ok(box.w >= box.vw - 2 && box.h >= box.vh - 2, "the stage fills the whole panel");
  await v.page.keyboard.press("Escape");
  assert.equal(await v.page.evaluate(() => document.getElementById("tv-stage").classList.contains("tv-expanded")), false);
  assert.deepEqual(v.errors, []);
});

test("full screen in a host whose webview cannot take the screen (VS Code): the host's own full screen is asked, with the video and the second; the webview that comes up there carries on and fills the window", { skip, timeout: 30000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-video");
  await v.page.locator("#video-mine-list .wb-row").first().waitFor({ state: "attached", timeout: 8000 });
  await v.page.click("#video-mine-list .wb-row >> nth=1");
  await v.page.locator("#tv-screen video").waitFor({ state: "attached", timeout: 8000 });
  await v.page.evaluate(() => { Element.prototype.requestFullscreen = () => Promise.reject(new Error("refused")); });   // the measured VS Code answer
  await v.page.click("#tv-full");
  await v.page.waitForFunction(() => window.__posted.some((p) => p.type === "tvFullscreen"), null, { timeout: 5000 });
  const ask = (await v.posted()).filter((p) => p.type === "tvFullscreen").at(-1);
  assert.equal(ask.stage.src, "mine");
  assert.equal(ask.stage.id, "job_22222222", "the video that was playing");
  assert.equal(typeof ask.stage.t, "number");
  assert.equal(await v.page.evaluate(() => document.getElementById("tv-stage").classList.contains("tv-expanded")), false, "the host's full screen is asked first; the panel is not just stretched");
  // the host moved the chat: a NEW webview comes up in full screen and is told what to show
  await v.send({ type: "fullscreen", on: true });
  await v.send({ type: "tvRestore", src: "mine", id: "job_22222222", t: 12, expanded: true });
  await v.page.locator("#tv-screen video").waitFor({ state: "attached", timeout: 8000 });
  assert.equal(await v.page.isVisible("#view-video"), true, "back in the CorvinTV tab");
  assert.equal(await v.page.textContent("#tv-title"), "How the retry loop works");
  assert.equal(await v.page.evaluate(() => document.getElementById("tv-stage").classList.contains("tv-expanded")), true);
  assert.equal(await v.page.getAttribute("#tv-full", "aria-pressed"), "true");
  // pressed again, the host is asked to leave its full screen
  await v.page.click("#tv-full");
  await v.page.waitForFunction(() => window.__posted.filter((p) => p.type === "tvFullscreen").length === 2, null, { timeout: 5000 });
  assert.deepEqual(v.errors, []);
});
