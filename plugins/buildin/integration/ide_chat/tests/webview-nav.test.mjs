// The chat view's way into the editor: diffs with line numbers, paths and names as links, the one-click project banner, foldable
// cards, the editor-context chip. Real Chromium, fake host. Needs Playwright: PLAYWRIGHT_DIR.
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
const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";

async function open(t, page0) {
  let page = page0;
  if (!page) {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    page = await browser.newPage();
  }
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__posted = window.__posted || [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type !== "refreshEfficiency") window.__posted.push(m); } });
  });
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  const posted = () => page.evaluate(() => window.__posted);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  return { page, send, posted, errors };
}

test("the editor-context switch is a symbol; with no active file nothing is said, with one a chip opens it", { skip }, async (t) => {
  const { page, send, posted, errors } = await open(t);
  const text = await page.textContent(".ctx");
  assert.doesNotMatch(text, /Send editor context|no active file/i);
  assert.equal(await page.isHidden("#ctx-label"), true);
  assert.equal(await page.getAttribute("#ctx-toggle", "aria-pressed"), "true");
  await page.click("#ctx-toggle");
  assert.deepEqual((await posted()).at(-1), { type: "setContext", on: false });
  assert.equal(await page.getAttribute("#ctx-toggle", "aria-pressed"), "false");
  await page.fill("#input", "hello");
  await page.press("#input", "Enter");
  assert.equal((await posted()).filter((m) => m.type === "send").at(-1).includeContext, false);
  await send({ type: "context", file: "src/app/parser.py", selectionLines: 3, line: 17 });
  assert.equal(await page.isVisible("#ctx-label"), true);
  assert.match(await page.textContent("#ctx-label"), /^parser\.py · 3 lines$/);
  await page.click("#ctx-label");
  assert.deepEqual((await posted()).at(-1), { type: "openAt", path: "src/app/parser.py", line: 17 });
  await send({ type: "context" });
  assert.equal(await page.isHidden("#ctx-label"), true);
  assert.deepEqual(errors, []);
});

test("a change is shown as a diff with real line numbers; rows and the file jump into the editor, the diff icon opens the IDE's diff", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "event", event: { type: "tool_use", id: "t1", name: "Edit", input: { file_path: "/p/src/parser.py" } } });
  await send({ type: "event", event: { type: "tool_diff", id: "t1", diff: "@@ -10,3 +10,4 @@\n def f(rows):\n-    return rows[:-1]\n+    out = list(rows)\n+    return out\n \n" } });
  assert.equal(await page.textContent(".diff-stats .add"), "+2");
  assert.equal(await page.textContent(".diff-stats .del"), "-1");
  const nums = await page.locator(".diffv .dl:not(.hunk) .ln").allTextContents();
  assert.deepEqual(nums, ["10", "", "11", "12", "13"]);
  await page.click(".diffv .dl.add >> nth=1");
  assert.deepEqual((await posted()).at(-1), { type: "openAt", path: "/p/src/parser.py", line: 12 });
  await page.click(".diffv .dl.del");
  assert.deepEqual((await posted()).at(-1), { type: "openAt", path: "/p/src/parser.py", line: 11 }, "a removed line jumps to where it was");
  await page.click(".diff-head .file-ref");
  assert.deepEqual((await posted()).at(-1), { type: "openAt", path: "/p/src/parser.py", line: 1 });
  await page.click(".diff-open");
  const m = (await posted()).at(-1);
  assert.equal(m.type, "openDiff");
  assert.equal(m.path, "/p/src/parser.py");
  assert.equal(m.line, 11);
  assert.equal(m.truncated, false);
  assert.match(m.diff, /^@@ -10,3 \+10,4 @@/);
});

test("a diff without a file (a shell change), a withheld diff and a recorded diff", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "event", event: { type: "tool_use", id: "b", name: "Bash", input: { command: "sed -i s/a/b/ x" } } });
  await send({ type: "event", event: { type: "tool_diff", id: "b", diff: "@@ -1 +1 @@\n-a\n+b" } });
  assert.equal(await page.locator(".diffv .dl.go").count(), 0, "no file known: rows are not links");
  assert.equal(await page.locator(".diff-open").count(), 0);
  await send({ type: "event", event: { type: "tool_use", id: "w", name: "Write", input: { file_path: "k.env" } } });
  await send({ type: "event", event: { type: "tool_diff", id: "w", diff_withheld: "credential" } });
  assert.match(await page.locator(".diffv").last().textContent(), /Diff not shown \(credential\)/);
  await send({ type: "history", turns: [{ role: "assistant", ts: 1, parts: [{ kind: "tool", id: "h", name: "Edit", input: { file_path: "a.py" }, diff: "@@ -1 +1 @@\n-x\n+y" }, { kind: "text", text: "ok" }] }] });
  assert.equal(await page.locator(".diffv .dl.add .tx").textContent(), "y");
});

test("paths with a line number and code names in an answer are links into the IDE; ordinary words are not", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "event", event: { type: "delta", text: "The bug is in src/app.py:42 and `parse_rows` calls `src/util/io.ts:7`. See v1.2, e.g. the `True` flag and the `name` field. A plain README.md mention." } });
  await send({ type: "event", event: { type: "done" } });
  const refs = await page.locator(".msg.assistant .file-ref").evaluateAll((els) => els.map((e) => [e.dataset.path, e.dataset.line || ""]));
  assert.deepEqual(refs, [["src/app.py", "42"], ["src/util/io.ts", "7"]]);
  assert.equal(await page.locator(".msg.assistant .sym-ref").count(), 1, "only a name that looks like code is offered");
  await page.click(".msg.assistant .file-ref >> nth=0");
  assert.deepEqual((await posted()).at(-1), { type: "openAt", path: "src/app.py", line: 42 });
  await page.click(".msg.assistant .sym-ref");
  assert.deepEqual((await posted()).at(-1), { type: "gotoSymbol", name: "parse_rows" });
});

test("the setup card and the background strip fold, and the choice is remembered", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "readiness", items: [{ id: "claude", label: "Claude Code", state: "ok", detail: "is ready." }, { id: "voice", label: "Voice summary", state: "todo", detail: "x" }], workspace: { name: "A", path: "/a", projectId: "a", canConvert: false } });
  assert.match(await page.textContent("#onboard-sum"), /1 of 2 ready/);
  assert.equal(await page.isVisible("#onboard-list"), true);
  await page.click("#onboard-fold");
  assert.equal(await page.isHidden("#onboard-list"), true, "folded: only the summary line is left");
  assert.equal(await page.isVisible("#onboard-fold"), true);
  await send({ type: "tasks", sid: "s1", now: 1000, tasks: [{ task_id: "t1", status: "running", instruction_preview: "run tests", started_at: 990 }], overview: {} });
  assert.match(await page.textContent("#activity .fold"), /1 running/);
  assert.equal(await page.isVisible("#activity .act-row"), true);
  await page.click("#activity .fold");
  assert.equal(await page.isHidden("#activity .act-row"), true);
  // the same view again (a reload): both stay folded
  const again = await open(t, page);
  await again.send({ type: "readiness", items: [{ id: "voice", label: "Voice summary", state: "todo", detail: "x" }], workspace: { name: "A", path: "/a", projectId: "a" } });
  assert.equal(await page.isHidden("#onboard-list"), true);
  await again.send({ type: "tasks", sid: "s1", now: 1000, tasks: [{ task_id: "t1", status: "running", instruction_preview: "run tests", started_at: 990 }], overview: {} });
  assert.equal(await page.isHidden("#activity .act-row"), true);
});

async function convertFlow(t, write) {
  const { page, send, posted } = await open(t);
  await send({ type: "readiness", items: [{ id: "project", label: "Project", state: "warn", detail: "x", action: { id: "project", label: "Set up project" } }], workspace: { name: "My App", path: "/p/My App", projectId: null, docsOccupied: false, canConvert: true } });
  assert.equal(await page.isVisible("#convert"), true);
  assert.equal(await page.locator("#onboard .ob-row").count(), 0, "the card does not repeat the step the banner offers");
  if (!write) await page.uncheck("#convert-write");
  await page.click("#convert-run");
  const answer = async (match, reply) => {
    await page.waitForFunction((p) => window.__posted.some((m) => m.type === "api" && m.path.includes(p)), match);
    const req = (await posted()).filter((m) => m.type === "api" && m.path.includes(match)).at(-1);
    await send({ type: "apiResult", id: req.id, ...reply });
    return req;
  };
  await answer("/templates", { ok: true, data: { templates: [{ id: "research", title: "Research", features: ["core"] }, { id: "software-development", title: "Software engineering", features: ["core", "kb", "tasks"] }] } });
  const adopt = await answer("/adopt", { ok: true, data: { id: "my-app" } });
  const feat = await answer("/features", { ok: true, data: {} });
  let settings = null;
  if (write) settings = await answer("/settings", { ok: true, data: {} });
  await page.waitForFunction(() => window.__posted.some((m) => m.type === "projectDone"));
  return { adopt, feat, settings, all: await posted(), page };
}

test("one click turns the open folder into a project: the default template, features, and write access only if the visible box is ticked", { skip }, async (t) => {
  const r = await convertFlow(t, true);
  assert.equal(r.adopt.body.location, "/p/My App");
  assert.deepEqual(r.feat.body.set, { kb: true, tasks: true }, "the software-development template, not the first one");
  assert.deepEqual(r.settings.body, { assistant_access: "write", confirm: true });
  assert.match(await r.page.textContent("#convert-log"), /Done\. The project is set up/);
});

test("unticking the box leaves Corvin read-only: no settings call at all", { skip }, async (t) => {
  const r = await convertFlow(t, false);
  assert.equal(r.all.filter((m) => m.type === "api" && m.path.endsWith("/settings")).length, 0);
});

test("Options opens the full project assistant with the same consent choice", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "readiness", items: [], workspace: { name: "App", path: "/p/App", projectId: null, docsOccupied: false, canConvert: true } });
  await page.uncheck("#convert-write");
  await page.click("#convert-options");
  assert.equal(await page.isVisible("#wizard"), true);
  assert.equal(await page.isChecked("#wizard-access"), false);
});

test("a folder that already is a project shows no banner", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "readiness", items: [], workspace: { name: "App", path: "/p/App", projectId: "app", docsOccupied: false, canConvert: false } });
  assert.equal(await page.isHidden("#convert"), true);
});
