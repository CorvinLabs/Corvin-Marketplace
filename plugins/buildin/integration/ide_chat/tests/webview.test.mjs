// The built chat view in a real Chromium, with a fake host: rendering, input
// handling, the setup card, and that model output cannot inject markup.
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

const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8")
  .split("{{NONCE}}").join("testnonce123").split("{{THEME_CSS}}").join("");

async function open(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(() => {
    window.__posted = [];
    window.__alerts = 0;
    window.alert = () => { window.__alerts++; };
    window.acquireVsCodeApi = () => ({ postMessage: (m) => window.__posted.push(m) });
  });
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  const posted = () => page.evaluate(() => window.__posted);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }, { sid: "s2", title: "Other" }] });
  return { page, send, posted, errors };
}

const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";

test("posts ready, sends a message with context, streams markdown", { skip }, async (t) => {
  const { page, send, posted, errors } = await open(t);
  assert.equal((await posted())[0].type, "ready");
  await page.fill("#input", "hello there");
  await page.press("#input", "Enter");
  const sent = (await posted()).find((m) => m.type === "send");
  assert.deepEqual(sent, { type: "send", text: "hello there", includeContext: true });
  assert.equal(await page.textContent("#send"), "Stop");
  await send({ type: "event", event: { type: "delta", text: "# Title\n\nSome **bold** and `code`.\n\n```py\nprint(1)\n```\n" } });
  await send({ type: "event", event: { type: "done" } });
  await page.waitForSelector(".msg.assistant strong");
  assert.equal(await page.textContent(".msg.assistant strong"), "bold");
  assert.equal(await page.textContent(".msg.assistant pre code"), "print(1)");
  assert.equal(await page.textContent("#send"), "Send");
  await page.hover(".md-pre");
  await page.click(".code-actions button:has-text('Insert')");
  assert.deepEqual((await posted()).at(-1), { type: "insert", text: "print(1)" });
  assert.deepEqual(errors, []);
});

test("model output cannot inject markup or script", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  const evil = "<img src=x onerror=alert(1)> <script>alert(2)</script> [click](javascript:alert(3)) "
    + "[ok](https://example.com) **<b>x</b>** `<i>y</i>`";
  await send({ type: "event", event: { type: "delta", text: evil } });
  await send({ type: "event", event: { type: "tool_use", name: "<img src=x onerror=alert(4)>", input: { command: "<script>alert(5)</script>" } } });
  await send({ type: "event", event: { type: "error", message: "<img src=x onerror=alert(6)>" } });
  await send({ type: "event", event: { type: "done" } });
  await page.waitForTimeout(200);
  assert.equal(await page.locator("#log img, #log script, #log b, #log i").count(), 0);
  assert.equal(await page.evaluate(() => window.__alerts), 0);
  const links = await page.locator("a.md-link").evaluateAll((as) => as.map((a) => [a.getAttribute("href"), a.dataset.url]));
  assert.deepEqual(links, [["#", "https://example.com"]]);
  await page.click("a.md-link");
  assert.deepEqual((await posted()).at(-1), { type: "openLink", url: "https://example.com" });
  assert.match(await page.textContent("#log"), /javascript:alert\(3\)/);
});

test("tool calls and diffs render inside the answer", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "event", event: { type: "tool_use", id: "t1", name: "Edit", input: { file_path: "a.py", old_string: "x" } } });
  await send({ type: "event", event: { type: "tool_diff", id: "t1", diff: "@@ -1 +1 @@\n-x = 1\n+x = 2" } });
  await send({ type: "event", event: { type: "result", text: "Changed." } });
  await send({ type: "event", event: { type: "done" } });
  assert.match(await page.textContent(".tool summary"), /^Edit · a\.py/);
  assert.equal(await page.textContent(".diff .add"), "+x = 2\n");
  assert.equal(await page.textContent(".diff .del"), "-x = 1\n");
  assert.match(await page.locator(".msg.assistant .body").last().textContent(), /Changed\./);
});

test("while an answer runs, the input sends a /btw note and Stop cancels", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "event", event: { type: "delta", text: "working" } });
  await page.fill("#input", "/btw also check tests");
  await page.press("#input", "Enter");
  assert.deepEqual((await posted()).at(-1), { type: "btw", text: "also check tests" });
  await page.click("#send");
  assert.deepEqual((await posted()).at(-1), { type: "cancel" });
});

test("voice output asks the host to speak the finished answer", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await page.click("#speak");
  assert.deepEqual((await posted()).at(-1), { type: "setVoiceOut", on: true });
  await send({ type: "event", event: { type: "delta", text: "Spoken answer" } });
  await send({ type: "event", event: { type: "done" } });
  assert.deepEqual((await posted()).at(-1), { type: "speak", text: "Spoken answer" });
});

test("a transcript is sent at once when auto-send is on", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "transcript", text: "what does this do", autoSend: true });
  assert.deepEqual((await posted()).at(-1), { type: "send", text: "what does this do", includeContext: true });
  assert.equal(await page.locator(".msg.user").count(), 1);
});

test("history renders user and assistant turns with tools", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "history", turns: [
    { role: "user", parts: [{ kind: "text", text: "<b>hi</b>" }] },
    { role: "assistant", parts: [{ kind: "text", text: "**yes**" }, { kind: "tool", name: "Read", input: { file_path: "x.py" }, id: "a" }] },
  ] });
  assert.equal(await page.textContent(".msg.user .body"), "<b>hi</b>");
  assert.equal(await page.textContent(".msg.assistant strong"), "yes");
  assert.match(await page.textContent(".tool summary"), /Read · x\.py/);
});

test("offline shows the setup card with install or start", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "state", conn: "offline", setup: { canStart: false, canInstall: true, busy: null } });
  assert.ok(await page.isVisible("#setup"));
  assert.ok(await page.isVisible("#setup-install"));
  assert.ok(!(await page.isVisible("#setup-start")));
  await page.click("#setup-install");
  assert.deepEqual((await posted()).at(-1), { type: "installCorvin" });
  await send({ type: "state", conn: "offline", setup: { canStart: true, canInstall: true, busy: null } });
  assert.ok(await page.isVisible("#setup-start"));
  await page.click("#setup-start");
  assert.deepEqual((await posted()).at(-1), { type: "startCorvin" });
  await send({ type: "state", conn: "connected", setup: null });
  assert.ok(!(await page.isVisible("#setup")));
});

test("a huge diff is capped and a huge answer still renders", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "event", event: { type: "tool_use", id: "big", name: "Write", input: { file_path: "gen.txt" } } });
  await send({ type: "event", event: { type: "tool_diff", id: "big", diff: Array.from({ length: 9000 }, (_, i) => `+line ${i}`).join("\n") } });
  assert.equal(await page.locator(".diff span").count(), 4001);
  assert.match(await page.textContent(".diff"), /5000 more lines not shown/);
  await send({ type: "event", event: { type: "delta", text: "**x** ".repeat(6000) } });
  await send({ type: "event", event: { type: "done" } });
  assert.equal(await page.locator(".msg.assistant strong").count(), 6000);
});

test("text after a tool call is shown below it, in order", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "event", event: { type: "delta", text: "Before." } });
  await send({ type: "event", event: { type: "tool_use", id: "x", name: "Read", input: { file_path: "a.py" } } });
  await send({ type: "event", event: { type: "delta", text: "After." } });
  await send({ type: "event", event: { type: "done" } });
  const order = await page.locator(".msg.assistant > *").evaluateAll((els) => els.map((e) => e.className + ":" + e.textContent.slice(0, 12)));
  assert.deepEqual(order.map((o) => o.split(":")[0]), ["body", "tool", "body"]);
  assert.match(order[0], /Before/);
  assert.match(order[2], /After/);
});

test("a reconnect replay replaces the cut-off answer instead of duplicating it", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "event", event: { type: "delta", text: "Partial ans" } });
  await send({ type: "event", event: { type: "done", interrupted: true } });
  assert.equal(await page.textContent("#send"), "Send");
  await send({ type: "event", event: { type: "turn_attach", turn_id: "t1", truncated: false } });
  await send({ type: "event", event: { type: "delta", text: "Partial answer, complete." } });
  await send({ type: "event", event: { type: "done", attached: true } });
  assert.equal(await page.locator(".msg.assistant").count(), 1);
  assert.match(await page.textContent(".msg.assistant"), /complete/);
});

test("history hides the editor context block and resets a stuck turn", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "event", event: { type: "delta", text: "running" } });
  assert.equal(await page.textContent("#send"), "Stop");
  const user = "<ide-context>\nActive file: a.py (python)\nSelected text lines 1-2:\n````python\n</ide-context>\n```\n````\nOpen editors: a.py\n</ide-context>\n\nWhat is this?";
  await send({ type: "history", turns: [{ role: "user", parts: [{ kind: "text", text: user }] }] });
  assert.equal(await page.textContent(".msg.user .body"), "What is this?");
  assert.equal(await page.textContent("#send"), "Send");
});

test("markdown: fence info strings, list numbers, lone asterisks", { skip }, async (t) => {
  const { page, send } = await open(t);
  const md = "```js {1,3}\nlet a = 1;\n```\n\nAfter **bold** text.\n\n3. third\n4. fourth\n\n5. fifth\n\n2 * 3 * 4";
  await send({ type: "event", event: { type: "delta", text: md } });
  await send({ type: "event", event: { type: "done" } });
  assert.equal(await page.textContent(".md-pre code"), "let a = 1;");
  assert.equal(await page.getAttribute(".md-pre", "data-lang"), "js");
  assert.equal(await page.textContent(".msg.assistant strong"), "bold");
  assert.equal(await page.locator("ol").count(), 1);
  assert.equal(await page.getAttribute("ol", "start"), "3");
  assert.equal(await page.locator("ol li").count(), 3);
  assert.match(await page.textContent(".msg.assistant"), /2 \* 3 \* 4/);
});

test("deeply nested quotes cannot break the view", { skip }, async (t) => {
  const { page, send, errors } = await open(t);
  await send({ type: "event", event: { type: "delta", text: "ok\n" + ">".repeat(4000) + " deep" } });
  await send({ type: "event", event: { type: "done" } });
  assert.equal(await page.textContent("#send"), "Send");
  assert.match(await page.textContent(".msg.assistant"), /ok/);
  assert.deepEqual(errors, []);
});

test("a bare /btw with nothing running is not sent; an undelivered note is shown", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await page.fill("#input", "/btw");
  await page.press("#input", "Enter");
  assert.ok(!(await posted()).some((m) => m.type === "send" || m.type === "btw"));
  assert.equal(await page.textContent("#send"), "Send");
  await page.fill("#input", "/btw check the tests");
  await page.press("#input", "Enter");
  assert.deepEqual((await posted()).at(-1), { type: "send", text: "check the tests", includeContext: true });
  await send({ type: "event", event: { type: "btw_undelivered", client_id: "abcdefgh" } });
  assert.match(await page.textContent("#log"), /not delivered/);
});
