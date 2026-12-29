// 0.6.6 in a real Chromium, with the built chat view and a fake host: the voice summary shows ONE player row (and none for the summary this
// view speaks itself), the workbench blocks fold to their titles, "Folder" registers a chosen folder as a project and attaches it, and the
// Knowledge graph switches between the flat and the 3D view (the 3D one turns when dragged).
// Needs Playwright: PLAYWRIGHT_DIR names a directory whose node_modules has it.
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
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const STATE = { type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }], voiceOut: true };

const ENTS = ["decision", "concept", "task", "plan"].flatMap((t, i) => Array.from({ length: 6 }, (_, j) => (
  { id: `${t === "decision" ? "ADR" : t.toUpperCase().slice(0, 3)}-${i}${j}`, label: `${t.slice(0, 3)}-${i}${j}`, type: t, title: `${t} ${j}`, status: j % 2 ? "accepted" : "proposed" })));
const RELS = ENTS.slice(1).map((e, i) => ({ from_id: e.id, to_id: ENTS[i].id, rel: "related" }));

async function open(t) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type !== "refreshEfficiency") window.__posted.push(m); } });
  });
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent("message", { data: d })), data);
  const posted = () => page.evaluate(() => window.__posted.filter((m) => m.type !== "refreshEfficiency"));
  // the host's answers to the workbench's api() relay
  const answer = async () => {
    for (const m of await posted()) {
      if (m.type !== "api" || m.__done) continue;
      const done = await page.evaluate((id) => { const x = window.__posted.find((p) => p.id === id && p.type === "api"); if (!x || x.__done) return true; x.__done = true; return false; }, m.id);
      if (done) continue;
      let data = {};
      if (m.method === "GET" && m.path === "/v1/console/projects") data = { projects: [{ id: "demo", title: "Demo", path: "/p/demo", state: "ready" }] };
      else if (m.path.includes("/graph")) data = { entities: ENTS, relations: RELS, graph_state: "ready" };
      else if (m.path.endsWith("/projects/adopt")) data = { id: "folder-proj" };
      await send({ type: "apiResult", id: m.id, ok: true, data });
    }
  };
  const pump = setInterval(() => answer().catch(() => {}), 60);
  t.after(() => clearInterval(pump));
  await send({ type: "caps", caps: { fullscreen: true, openKbFile: true, pickFolder: true } });
  await send(STATE);
  return { page, send, posted, errors };
}

test("a recording the console announces twice is one row, and the summary this view speaks itself has no row", { skip, timeout: 60000 }, async (t) => {
  const v = await open(t);
  const ev = (path) => v.send({ type: "event", event: { type: "voice", path, name: "a.mp3", mime: "audio/mpeg" } });
  await ev("voice/a.mp3"); await ev("voice/a.mp3"); await ev("voice/b.mp3");
  await tick(200);
  assert.equal(await v.page.locator(".artifact.voice").count(), 2, "two different recordings, the repeated one only once");
  // this view asks a question and is answered: its own summary is spoken by the view, so the console's live push adds no silent copy
  await v.page.fill("#input", "hallo");
  await v.page.click("#send");
  await v.send({ type: "event", event: { type: "delta", text: "Hallo! Wie kann ich helfen?" } });
  await v.send({ type: "event", event: { type: "done" } });
  await tick(200);
  assert.ok((await v.posted()).some((m) => m.type === "speak"), "the view asked for its summary");
  await ev("voice/own.mp3");
  await tick(200);
  assert.equal(await v.page.locator(".artifact.voice").count(), 2, "no row for the summary it plays itself");
  assert.deepEqual(v.errors, []);
});

test("the blocks of Projects, Tasks and Knowledge fold to their titles and the choice is remembered", { skip, timeout: 60000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-projects");
  const head = v.page.locator("#view-projects .wb-fold-head");
  assert.equal(await head.count(), 1);
  await v.page.locator("#proj-list").waitFor({ state: "visible", timeout: 8000 });     // the list appears when the console's answer has rendered it
  await head.click();
  assert.equal(await v.page.locator("#proj-list").isVisible(), false, "folded");
  assert.equal(await v.page.locator("#view-projects .wb-fold").getAttribute("class"), "wb-fold collapsed");
  assert.equal(await head.getAttribute("aria-expanded"), "false");
  assert.equal(await v.page.evaluate(() => localStorage.getItem("corvinos.fold.wb.projects")), "1");
  await head.click();
  await v.page.locator("#proj-list").waitFor({ state: "visible", timeout: 8000 });
  assert.equal(await v.page.locator("#proj-list").isVisible(), true, "unfolded again");
  await v.page.click("#tab-kb");
  assert.equal(await v.page.locator("#view-kb .wb-fold-head").count(), 2, "graph and entries");
  await v.page.click("#tab-tasks");
  assert.equal(await v.page.locator("#view-tasks .wb-fold-head").count(), 1);
  assert.deepEqual(v.errors, []);
});

test("Folder: the chosen folder is registered as a project and the chat is attached to it", { skip, timeout: 60000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-projects");
  assert.equal(await v.page.locator("#proj-folder").isVisible(), true, "the second button is there");
  assert.match(await v.page.getAttribute("#proj-folder", "title"), /Open a folder as a project/);
  await v.page.click("#proj-folder");
  assert.ok((await v.posted()).some((m) => m.type === "pickParentFolder" && m.mode === "adopt"));
  await v.send({ type: "pickedParentFolder", path: "/home/u/projects/my-app" });
  await v.page.waitForFunction(() => window.__posted.some((m) => m.type === "attachProjectId"), null, { timeout: 5000 });
  const posted = await v.posted();
  const adopt = posted.find((m) => m.type === "api" && m.path === "/v1/console/projects/adopt");
  assert.deepEqual(adopt.body, { location: "/home/u/projects/my-app", title: "my-app" });
  assert.equal(posted.find((m) => m.type === "attachProjectId").pid, "folder-proj");
  assert.deepEqual(v.errors, []);
});

test("Knowledge: the graph switches between flat and 3D, and a drag turns the 3D one", { skip, timeout: 60000 }, async (t) => {
  const v = await open(t);
  await v.page.click("#tab-kb");
  await v.page.waitForFunction(() => document.getElementById("kb-legend")?.children.length > 0, null, { timeout: 8000 });
  const shot = () => v.page.evaluate(() => document.getElementById("kb-graph").toDataURL());
  const flat = await shot();
  assert.equal(await v.page.getAttribute("#kb-3d", "aria-pressed"), "false");
  await v.page.click("#kb-3d");
  assert.equal(await v.page.getAttribute("#kb-3d", "aria-pressed"), "true");
  assert.match(await v.page.getAttribute("#kb-graph", "aria-label"), /3D/);
  const solid = await shot();
  assert.notEqual(solid, flat, "another picture");
  const box = await v.page.locator("#kb-graph").boundingBox();
  await v.page.mouse.move(box.x + box.width / 2, box.y + box.height - 8);
  await v.page.mouse.down();
  await v.page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height - 40, { steps: 6 });
  await v.page.mouse.up();
  assert.notEqual(await shot(), solid, "turned");
  assert.equal(await v.page.evaluate(() => localStorage.getItem("corvinos.kbgraph.mode")), "3d", "remembered");
  await v.page.click("#kb-3d");
  assert.equal(await v.page.getAttribute("#kb-3d", "aria-pressed"), "false");
  assert.deepEqual(v.errors, []);
});
