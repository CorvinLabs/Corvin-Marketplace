// The workbench views (plugin ADR-0006) and the chat's scrolling, in the BUILT chat view in a real Chromium. The fake host answers the
// view's `api` requests the way the real host relays them (method + path, allowlisted by the client), so this runs the webview through
// its real message boundary. Needs Playwright: PLAYWRIGHT_DIR names a directory whose node_modules has it.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isAllowedApi } from "../shared/client/corvin-client.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";

const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8")
  .split("{{NONCE}}").join("testnonce123").split("{{THEME_CSS}}").join("");

const U = { i: "01AAAAAAAAAAAAAAAAAAAAAAA1", e: "01AAAAAAAAAAAAAAAAAAAAAAA2", t1: "01AAAAAAAAAAAAAAAAAAAAAAA3", t2: "01AAAAAAAAAAAAAAAAAAAAAAA4", adr: "01AAAAAAAAAAAAAAAAAAAAAAA5", c: "01AAAAAAAAAAAAAAAAAAAAAAA6" };
const FIX = {
  "GET /v1/console/projects": { projects: [
    { id: "demo", title: "Demo app", path: "/home/u/projects/demo", template: "software-development" },
    { id: "other", title: "Other", path: "/home/u/projects/other", template: "knowledge-only" },
  ] },
  "GET /v1/console/task-tracking/items?scope=project:demo": { items: [
    { id: "i1", kind: "initiative", title: "I-01 · Demo app", status: "in_progress", parent_id: null, external_ref: `kb:${U.i}@demo`, rollup: { descendants: 3, progress: 33, counts: { open: 1, complete: 1 } } },
    { id: "e1", kind: "epic", title: "E-001 · Login", status: "open", parent_id: "i1", external_ref: `kb:${U.e}@demo` },
    { id: "t1", kind: "task", title: "T-0001 · Password reset mail", status: "open", parent_id: "e1", external_ref: `kb:${U.t1}@demo` },
    { id: "t2", kind: "task", title: "T-0002 · Session cookie", status: "complete", parent_id: "e1", external_ref: `kb:${U.t2}@demo` },
    { id: "t3", kind: "task", title: "T-0003 · Old thing", status: "archived", parent_id: "e1", external_ref: null },
  ] },
  "GET /v1/console/plugins/corvin-knowledge/graph?project=demo": { graph_state: "ok", repo_path: "/home/u/projects/demo/docs", entities: [
    { id: U.adr, label: "ADR-0001", type: "decision", title: "Sessions in signed cookies", status: "accepted", file: "ADR-0001-sessions.md" },
    { id: U.c, label: "CONCEPT-0001", type: "concept", title: "Login flow", status: "accepted", file: "CONCEPT-0001-login.md" },
    { id: U.t1, label: "T-0001", type: "task", title: "Password reset mail", status: "open", file: "T-0001-reset.md" },
  ], relations: [{ from_id: U.adr, to_id: U.c, relation: "implements" }, { from_id: U.t1, to_id: U.adr, relation: "depends_on" }] },
  [`GET /v1/console/plugins/corvin-knowledge/doc/${U.adr}?project=demo`]: {
    entity: { id: U.adr, label: "ADR-0001", type: "decision", title: "Sessions in signed cookies", status: "accepted" },
    frontmatter: { id: "ADR-0001", status: "accepted", paths: ["src/auth/session.py", "src/auth/"] },
    markdown: "# ADR-0001\n\nWe keep the session in a **signed cookie**; see `src/auth/session.py:12` and CONCEPT-0001.",
    outgoing: [{ id: U.c, label: "CONCEPT-0001", title: "Login flow", type: "concept", relation: "implements" }],
    incoming: [{ id: U.t1, label: "T-0001", title: "Password reset mail", type: "task", relation: "depends_on" }],
  },
  [`GET /v1/console/plugins/corvin-knowledge/doc/${U.t1}?project=demo`]: {
    entity: { id: U.t1, label: "T-0001", type: "task", title: "Password reset mail", status: "open" },
    frontmatter: { id: "T-0001" }, markdown: "Send the mail.", outgoing: [], incoming: [],
  },
  "GET /v1/console/projects/templates": { templates: [{ id: "software-development", title: "Software engineering", features: ["core", "kb"] }] },
  "POST /v1/console/projects/plan": { plan_id: "plan-12345678", project_id: "shop", location: "/home/u/work/shop", conflicts: [] },
  "POST /v1/console/projects": { path: "/home/u/work/shop" },
};

async function open(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 700 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript((fix) => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({
      postMessage: (m) => {
        window.__posted.push(m);
        if (m.type === "api") {
          const key = `${m.method} ${m.path}`;
          setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: key in fix
            ? { type: "apiResult", id: m.id, ok: true, data: fix[key] }
            : { type: "apiResult", id: m.id, ok: false, error: { message: `no fixture for ${key}` } } })), 5);
        }
      },
    });
  }, FIX);
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  const posted = () => page.evaluate(() => window.__posted.filter((m) => m.type !== "refreshEfficiency"));
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo app" }, folder: { id: "demo" }, sep: "/" });
  return { page, send, posted, errors };
}

test("every request the views make passes the client's allowlist", () => {
  for (const key of Object.keys(FIX)) {
    const [m, p] = key.split(" ");
    assert.ok(isAllowedApi(m, p), key);
  }
  assert.ok(!isAllowedApi("POST", "/v1/console/task-tracking/items/t1/kb-transition"), "the views never move a task");
  assert.ok(!isAllowedApi("GET", "/v1/console/plugins/corvin-knowledge/doc/a/b?project=demo"), "a key with a slash is refused");
  assert.ok(!isAllowedApi("GET", "/v1/console/plugins/corvin-knowledge/graph?project=demo&scope=personal"), "no personal scope");
});

test("tasks: the project's board as a tree with counts, a filter and the reader with links into the code", { skip }, async (t) => {
  const { page, posted, errors } = await open(t);
  await page.click('#tabs [data-view="tasks"]');
  await page.waitForSelector("#tasks-list .wb-row");
  assert.ok(await page.isHidden("#log"), "the chat log is hidden in another view");
  assert.ok(await page.isHidden("footer"));
  const titles = await page.$$eval("#tasks-list .wb-title", (n) => n.map((x) => x.textContent));
  assert.deepEqual(titles, ["Demo app", "Login", "Password reset mail", "Session cookie"], "archived items are left out, the tree is ordered");
  assert.match(await page.textContent("#tasks-summary"), /1 open.*0 doing.*0 blocked.*1 done.*50% of 2 in Demo app/s);
  assert.equal(await page.textContent("#tab-tasks-count"), "1");
  await page.fill("#tasks-filter", "cookie");
  await page.waitForTimeout(260);                     // the filter applies once typing pauses (200 ms)
  assert.deepEqual(await page.$$eval("#tasks-list .wb-title", (n) => n.map((x) => x.textContent)), ["Demo app", "Login", "Session cookie"]);
  await page.fill("#tasks-filter", "");
  await page.waitForTimeout(260);                     // the filter applies once typing pauses (200 ms)
  await page.click('#tasks-status [data-st="done"]');
  assert.deepEqual(await page.$$eval("#tasks-list .wb-title", (n) => n.map((x) => x.textContent)), ["Demo app", "Login", "Session cookie"]);
  await page.click('#tasks-status [data-st=""]');
  await page.click("#tasks-list .wb-row:has-text('Password reset mail') .wb-title");
  await page.waitForSelector("#reader:not([hidden]) .rd-title");
  assert.equal(await page.textContent("#reader .rd-title"), "Password reset mail");
  await page.click("#reader-back");
  assert.ok(await page.isVisible("#view-tasks"), "back returns to where the reader was opened");
  // "work on it" fills the chat input and returns to the chat
  await page.hover("#tasks-list .wb-row:has-text('Password reset mail')");
  await page.click("#tasks-list .wb-row:has-text('Password reset mail') .wb-acts button[aria-label='Work on it in the chat']");
  assert.ok(await page.isVisible("#log"));
  assert.match(await page.inputValue("#input"), /^T-0001 "Password reset mail": /);
  assert.ok((await posted()).some((m) => m.type === "api" && m.path === "/v1/console/task-tracking/items?scope=project:demo"));
  assert.deepEqual(errors, []);
});

test("knowledge: search, graph, reader with paths, relations, the file and ids in answers", { skip }, async (t) => {
  const { page, send, posted, errors } = await open(t);
  await page.click('#tabs [data-view="kb"]');
  await page.waitForSelector("#kb-list .wb-row");
  // tasks are hidden by default (they have their own view); decisions and concepts are listed, newest number first
  assert.deepEqual(await page.$$eval("#kb-list .wb-id", (n) => n.map((x) => x.textContent)), ["ADR-0001", "CONCEPT-0001"]);
  const drawn = await page.evaluate(() => {
    const c = document.getElementById("kb-graph");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let lit = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) lit++;
    return { w: c.width, lit };
  });
  assert.ok(drawn.w > 100 && drawn.lit > 50, `the graph is drawn (${JSON.stringify(drawn)})`);
  await page.fill("#kb-search", "login");
  assert.deepEqual(await page.$$eval("#kb-list .wb-id", (n) => n.map((x) => x.textContent)), ["CONCEPT-0001"]);
  await page.fill("#kb-search", "adr-0001");
  await page.click("#kb-list .wb-row");
  await page.waitForSelector("#reader:not([hidden]) .rd-md");
  assert.equal(await page.textContent("#reader-id"), "ADR-0001 · ADR");
  assert.equal(await page.textContent("#reader .rd-md strong"), "signed cookie");
  // the ADR's paths open in the editor; a file mentioned in the text too
  await page.click("#reader .rd-box .file-ref:has-text('src/auth/session.py')");
  assert.deepEqual((await posted()).filter((m) => m.type === "openAt").at(-1), { type: "openAt", path: "src/auth/session.py", line: 1, kbProject: "demo" });
  // a folder in paths: has no line to jump to; the host shows it in the project tree
  await page.click("#reader .rd-box .file-ref:text-is('src/auth/')");
  assert.deepEqual((await posted()).at(-1), { type: "revealPath", path: "src/auth" });
  await page.click("#reader .rd-md .file-ref");
  assert.deepEqual((await posted()).filter((m) => m.type === "openAt").at(-1), { type: "openAt", path: "src/auth/session.py", line: 12 });
  // without the host capability there is no "open file"; with it, the host gets project + uid only
  assert.ok(await page.isHidden("#reader-file"));
  await send({ type: "caps", caps: { fullscreen: true, openKbFile: true } });
  await page.click("#reader-back");
  await page.click("#kb-list .wb-row");
  await page.waitForSelector("#reader-file:not([hidden])");
  await page.click("#reader-file");
  assert.deepEqual((await posted()).at(-1), { type: "openKbFile", project: "demo", uid: U.adr });
  // a relation opens the linked entity
  await page.click("#reader .rd-rel:has(.wb-id:text-is('T-0001'))");
  await page.waitForFunction(() => document.getElementById("reader-id").textContent.startsWith("T-0001"));
  // an id in a chat answer opens the reader
  await page.click("#reader-back");
  await page.click('#tabs [data-view="chat"]');
  await send({ type: "event", event: { type: "delta", text: "This follows ADR-0001 closely." } });
  await send({ type: "event", event: { type: "done" } });
  await page.waitForSelector(".msg.assistant button.kb-ref");
  await page.click(".msg.assistant button.kb-ref");
  await page.waitForFunction(() => document.getElementById("reader-id").textContent.startsWith("ADR-0001"));
  assert.ok(await page.isVisible("#reader"));
  assert.deepEqual(errors, []);
});

test("resolveRef (ADR-2351): a host that announces it resolves the chat's ids; the reader names the other knowledge bases, an unknown id and a closed pick open nothing", { skip }, async (t) => {
  const { page, send, posted, errors } = await open(t);
  await send({ type: "caps", caps: { fullscreen: true, openKbFile: true, resolveRef: true } });
  const asks = async () => (await posted()).filter((m) => m.type === "resolveRef");
  // clicks a kb-ref button, waits for the view's resolveRef and answers it as the host would
  const answer = async (selector, msg) => {
    const n = (await asks()).length;
    await page.click(selector);
    await page.waitForFunction((k) => window.__posted.filter((m) => m.type === "resolveRef").length > k, n);
    const q = (await asks()).at(-1);
    await send({ type: "refResolved", rid: q.rid, ...msg });
    return q;
  };
  // an answer names ADR-0001, corvin://kb/demo/ADR-0001 and kb:<uid>; each is a kb-ref button and asks the HOST (not its own search)
  await send({ type: "event", event: { type: "delta", text: `ADR-0001 is in corvin://kb/demo/ADR-0001 and kb:${U.adr}; T-0001 too.` } });
  await send({ type: "event", event: { type: "done" } });
  await page.waitForSelector(".msg.assistant button.kb-ref");
  assert.deepEqual(await page.$$eval(".msg.assistant button.kb-ref", (n) => n.map((b) => b.dataset.kbid)), ["ADR-0001", "corvin://kb/demo/ADR-0001", `kb:${U.adr}`, "T-0001"]);
  const before = (await asks()).length;
  const q = await answer(".msg.assistant button.kb-ref >> nth=0", { hits: [
    { project: "demo", key: U.adr, id: "ADR-0001", type: "decision", title: "Sessions in signed cookies", status: "accepted" },
    { project: "corvin", key: "01BBBBBBBBBBBBBBBBBBBBBBB1", id: "ADR-0001", type: "decision", title: "Operator decision one", status: "accepted" },
  ], chosen: 0, ambiguous: false });
  assert.equal((await asks()).length, before + 1);
  assert.deepEqual({ type: q.type, ref: q.ref, project: q.project }, { type: "resolveRef", ref: "ADR-0001", project: "demo" });
  assert.ok(Number.isSafeInteger(q.rid));
  await page.waitForFunction(() => document.getElementById("reader-id").textContent.startsWith("ADR-0001"));
  // the project's entry is shown, the other knowledge base that knows the id is named
  assert.equal(await page.textContent("#reader .rd-title"), "Sessions in signed cookies");
  await page.waitForSelector("#reader-body .wb-notice");
  assert.match(await page.textContent("#reader-body .wb-notice"), /ADR-0001 is also in: corvin/);
  assert.ok(!(await posted()).some((m) => m.type === "api" && /graph\?project=corvin/.test(m.path)), "the view did not search a second knowledge base itself");
  // the qualified form and the uid go to the host verbatim
  await page.click("#reader-back");
  assert.equal((await answer(".msg.assistant button.kb-ref >> nth=1", { hits: [], chosen: null, ambiguous: false })).ref, "corvin://kb/demo/ADR-0001");
  assert.match(await page.textContent("#log"), /corvin:\/\/kb\/demo\/ADR-0001 was not found in any knowledge base this chat can read/);
  assert.ok(await page.isHidden("#reader"), "an unknown reference opens nothing");
  // two live entries, the person closed the pick in the IDE: nothing opens
  const q3 = await answer(".msg.assistant button.kb-ref >> nth=2", { hits: [{ project: "demo", key: U.adr, id: "ADR-0001", type: "decision", title: "a", status: "accepted" },
    { project: "demo", key: U.c, id: "ADR-0001", type: "decision", title: "b", status: "accepted" }], chosen: null, ambiguous: true });
  assert.equal(q3.ref, `kb:${U.adr}`);
  await page.waitForTimeout(100);
  assert.ok(await page.isHidden("#reader"), "a closed pick opens nothing");
  // a hostile answer cannot make the view open something else: an out-of-range chosen index is ignored
  await answer(".msg.assistant button.kb-ref >> nth=3", { hits: [{ project: "demo", key: U.t1, id: "T-0001", type: "task", title: "t", status: "open" }], chosen: 7, ambiguous: false });
  await page.waitForTimeout(100);
  assert.ok(await page.isHidden("#reader"));
  assert.deepEqual(errors, []);
});

test("projects: switch, open, and create one from a template in a chosen folder", { skip }, async (t) => {
  const { page, send, posted, errors } = await open(t);
  await page.click('#tabs [data-view="projects"]');
  await page.waitForSelector("#proj-list .wb-card");
  assert.deepEqual(await page.$$eval("#proj-list .wb-card strong", (n) => n.map((x) => x.textContent)), ["Demo app", "Other"], "the chat's project first");
  await page.click("#proj-list .wb-card:has-text('Other') button:has-text('Use in this chat')");
  assert.deepEqual((await posted()).at(-1), { type: "attachProjectId", pid: "other" });
  await page.click("#proj-new");
  assert.ok(await page.isHidden("#proj-pick"), "no folder picker without the host's capability");
  await send({ type: "caps", caps: { fullscreen: false, openKbFile: false, pickFolder: true } });
  await page.waitForSelector("#proj-template option", { state: "attached" });
  await page.fill("#proj-name", "Shop Ä Backend");
  await page.click("#proj-pick");
  assert.deepEqual((await posted()).at(-1), { type: "pickParentFolder" });
  await send({ type: "pickedParentFolder", path: "/home/u/work/" });
  assert.equal(await page.textContent("#proj-where"), "/home/u/work/shop-a-backend");
  await page.click("#proj-create");
  await page.waitForSelector("#proj-log .ok");
  const plan = (await posted()).find((m) => m.type === "api" && m.path === "/v1/console/projects/plan");
  assert.deepEqual(plan.body, { template: "software-development", title: "Shop Ä Backend", assistant_access: "write", location: "/home/u/work/shop-a-backend" });
  assert.deepEqual((await posted()).filter((m) => m.type === "openFolder").at(-1), { type: "openFolder", path: "/home/u/work/shop" });   // by type: the cost chip's refresh may come last
  assert.deepEqual(errors, []);
});

test("full screen: shown only when the host can, and reflects the host's state", { skip }, async (t) => {
  const { page, send, posted, errors } = await open(t);
  assert.ok(await page.isHidden("#fullscreen"));
  await send({ type: "caps", caps: { fullscreen: true, openKbFile: false } });
  assert.ok(await page.isVisible("#fullscreen"));
  await page.click("#fullscreen");
  assert.deepEqual((await posted()).at(-1), { type: "fullscreen" });
  await send({ type: "fullscreen", on: true });
  assert.ok(await page.evaluate(() => document.body.classList.contains("fullscreen")));
  assert.equal(await page.getAttribute("#fullscreen", "aria-pressed"), "true");
  await send({ type: "fullscreen", on: false });
  assert.ok(!(await page.evaluate(() => document.body.classList.contains("fullscreen"))));
  assert.deepEqual(errors, []);
});

test("the chat follows the newest message, also after a large one; scrolled up on purpose it stays put", { skip }, async (t) => {
  const { page, send, errors } = await open(t);
  const turns = [];
  for (let i = 0; i < 30; i++) {
    turns.push({ role: "user", parts: [{ kind: "text", text: `question ${i}` }] });
    turns.push({ role: "assistant", parts: [{ kind: "text", text: `answer ${i}\n\n${"line\n\n".repeat(4)}` }] });
  }
  await send({ type: "history", sid: "s1", turns });
  const gap = () => page.evaluate(() => { const l = document.getElementById("log"); return l.scrollHeight - l.scrollTop - l.clientHeight; });
  await page.waitForTimeout(50);
  assert.ok((await gap()) < 2, `history opens at the end (gap ${await gap()})`);
  // one answer far taller than the view: the old "near the bottom AFTER appending" check stopped following here
  await page.fill("#input", "long one please");
  await page.press("#input", "Enter");
  await send({ type: "event", event: { type: "delta", text: "x\n\n".repeat(400) } });
  await send({ type: "event", event: { type: "done" } });
  await page.waitForTimeout(80);
  assert.ok((await gap()) < 2, `a long answer is followed to its end (gap ${await gap()})`);
  assert.ok(await page.isHidden("#to-bottom"));
  // the person scrolls up to read: new text does not pull them down, a button offers the way back
  await page.evaluate(() => { const l = document.getElementById("log"); l.scrollTop = 0; l.dispatchEvent(new Event("scroll")); });
  await send({ type: "info", message: "something new" });
  await page.waitForTimeout(50);
  assert.equal(await page.evaluate(() => document.getElementById("log").scrollTop), 0);
  assert.ok(await page.isVisible("#to-bottom"));
  await page.click("#to-bottom");
  await page.waitForTimeout(50);
  assert.ok((await gap()) < 2);
  assert.ok(await page.isHidden("#to-bottom"));
  assert.deepEqual(errors, []);
});
