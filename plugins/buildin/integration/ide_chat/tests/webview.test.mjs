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
    window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type !== "refreshEfficiency") window.__posted.push(m); } });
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
  assert.deepEqual(sent, { type: "send", text: "hello there", includeContext: true, attachments: [] });
  assert.equal(await page.getAttribute("#send", "data-state"), "stop");
  await send({ type: "event", event: { type: "delta", text: "# Title\n\nSome **bold** and `code`.\n\n```py\nprint(1)\n```\n" } });
  await send({ type: "event", event: { type: "done" } });
  await page.waitForSelector(".msg.assistant strong");
  assert.equal(await page.textContent(".msg.assistant strong"), "bold");
  assert.equal(await page.textContent(".msg.assistant pre code"), "print(1)");
  assert.equal(await page.getAttribute("#send", "data-state"), "send");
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
  // the last openLink, not the last message: the cost chip asks the host for its figures 300 ms after "done" and may land between click and check
  assert.deepEqual((await posted()).filter((m) => m.type === "openLink").at(-1), { type: "openLink", url: "https://example.com" });
  assert.match(await page.textContent("#log"), /javascript:alert\(3\)/);
});

test("tool calls and diffs render inside the answer", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "event", event: { type: "tool_use", id: "t1", name: "Edit", input: { file_path: "a.py", old_string: "x" } } });
  await send({ type: "event", event: { type: "tool_diff", id: "t1", diff: "@@ -1 +1 @@\n-x = 1\n+x = 2" } });
  await send({ type: "event", event: { type: "result", text: "Changed." } });
  await send({ type: "event", event: { type: "done" } });
  assert.match(await page.textContent(".tool summary"), /^Edit · a\.py/);
  assert.equal(await page.textContent(".diffv .dl.add .tx"), "x = 2");
  assert.equal(await page.textContent(".diffv .dl.del .tx"), "x = 1");
  assert.match(await page.locator(".msg.assistant .body").last().textContent(), /Changed\./);
});

test("while an answer runs, the input sends a /btw note and Stop cancels", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "event", event: { type: "delta", text: "working" } });
  await page.fill("#input", "/btw also check tests");
  await page.press("#input", "Enter");
  const { clientId, ...note } = (await posted()).at(-1);
  assert.deepEqual(note, { type: "btw", text: "also check tests" });
  assert.match(clientId, /^[A-Za-z0-9_-]{8,64}$/);
  await page.click("#send");
  assert.deepEqual((await posted()).at(-1), { type: "cancel" });
});

// A view speaks only an answer it asked for (a second IDE on the same chat is fanned the same events and must stay silent).
async function ask(page, text = "go") {
  await page.fill("#input", text);
  await page.press("#input", "Enter");
}
const speaks = async (posted) => (await posted()).filter((m) => m.type === "speak");

test("the voice summary is on from the start and asks the host to speak the finished answer", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  assert.equal(await page.getAttribute("#speak", "aria-pressed"), "true");
  assert.equal(await page.getAttribute("#speak", "aria-label"), "Voice summary");
  assert.equal(await page.locator("#speak svg").count(), 1, "a symbol, not a word");
  await ask(page);
  await send({ type: "event", event: { type: "delta", text: "Spoken answer" } });
  await send({ type: "event", event: { type: "done" } });
  assert.deepEqual((await posted()).at(-1), { type: "speak", text: "Spoken answer", id: 1 });
});

test("an answer another view asked for is shown but never spoken here (two IDEs on one chat speak once, in the one that asked)", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "event", event: { type: "turn_attach" } });          // the console fans a turn started elsewhere out to this view
  await send({ type: "event", event: { type: "delta", text: "Someone else's answer" } });
  await send({ type: "event", event: { type: "done", attached: true } });
  assert.equal((await speaks(posted)).length, 0);
  assert.match(await page.textContent(".msg.assistant"), /Someone else's answer/);
  assert.ok(!(await page.getAttribute("#speak", "class")).includes("speaking"), "the button does not show a summary that is not coming");
});

test("one question gives one summary, even when the answer is replayed after a reconnect", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await ask(page);
  await send({ type: "event", event: { type: "delta", text: "Mine" } });
  await send({ type: "event", event: { type: "done" } });
  await send({ type: "event", event: { type: "turn_attach" } });          // a reconnect replays the same turn
  await send({ type: "event", event: { type: "delta", text: "Mine" } });
  await send({ type: "event", event: { type: "done", attached: true } });
  assert.equal((await speaks(posted)).length, 1);
});

test("a newer summary replaces an older one: audio of an outdated request is dropped, the newest is played", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  // playAudio() now plays the SAME visible row rich.voiceClip() just added (no separate,
  // invisible `new Audio()`), so a real play() is what proves this request was actually started.
  await page.evaluate(() => {
    window.__played = [];
    const real = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...a) { window.__played.push(this.src); return real.apply(this, a); };
  });
  await ask(page, "one");
  await send({ type: "event", event: { type: "delta", text: "First" } });
  await send({ type: "event", event: { type: "done" } });
  await ask(page, "two");
  await send({ type: "event", event: { type: "delta", text: "Second" } });
  await send({ type: "event", event: { type: "done" } });
  assert.deepEqual((await speaks(posted)).map((m) => [m.text, m.id]), [["First", 1], ["Second", 2]]);
  await send({ type: "audio", mime: "audio/mpeg", base64: "AAAA", id: 1 });      // the first one finishes after the second was asked for
  assert.equal(await page.evaluate(() => window.__played.length), 0, "outdated audio never plays");
  await send({ type: "audio", mime: "audio/mpeg", base64: "AAAA", id: 2 });
  assert.equal(await page.evaluate(() => window.__played.length), 1);
});

test("a transcript is sent at once when auto-send is on", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "transcript", text: "what does this do", autoSend: true });
  assert.deepEqual((await posted()).at(-1), { type: "send", text: "what does this do", includeContext: true, attachments: [] });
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

test("offline shows the setup card: Install (automatic setup off) or Set CorvinOS up now; there is no Start button, no Retry button and no startCorvin message (ADR-0011)", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  assert.equal(await page.locator("#setup-start").count(), 0, "the page has no Start button at all");
  await send({ type: "state", conn: "offline", setup: { canStart: false, canInstall: true, busy: null } });
  assert.ok(await page.isVisible("#setup"));
  assert.ok(await page.isVisible("#setup-install"));
  assert.equal(await page.textContent("#setup-install"), "Install CorvinOS");
  await page.click("#setup-install");
  assert.deepEqual((await posted()).at(-1), { type: "installCorvin" });
  // installed, the automatic setup off: the setup step is "Set CorvinOS up now" (the host starts the installed CorvinOS)
  await send({ type: "state", conn: "offline", setup: { canStart: true, canInstall: true, busy: null } });
  assert.equal(await page.textContent("#setup-install"), "Set CorvinOS up now");
  await page.click("#setup-install");
  assert.deepEqual((await posted()).at(-1), { type: "installCorvin" });
  // the automatic setup on: the card shows what happens and no setup button at all
  for (const canStart of [false, true]) {
    await send({ type: "state", conn: "offline", setup: { autoInstall: true, canStart, canInstall: true, busy: null, progress: { serve: canStart, checkout: canStart } } });
    assert.match(await page.textContent("#setup-text"), canStart ? /started automatically/ : /installed automatically/);
    const shown = await page.evaluate(() => [...document.querySelectorAll("#setup button")].filter((b) => !b.hidden && b.offsetParent !== null).map((b) => b.textContent));
    assert.deepEqual(shown, [], "no Retry, no Install: the host sets CorvinOS up by itself");
  }
  await send({ type: "state", conn: "offline", setup: { autoInstall: true, canStart: false, canInstall: true, busy: "installing", auto: true, startedAt: Date.now(), terminal: "CorvinOS install" } });
  assert.equal(await page.textContent("#setup-title"), "Setting up CorvinOS");
  assert.ok(!(await page.isVisible("#setup-install")), "no setup button while it runs");
  assert.equal(await page.locator("#setup-retry").count(), 0, "there is no Retry element");
  assert.ok(!(await posted()).some((m) => m.type === "startCorvin"));
});

test("the setup card names where the installer runs (terminal / Run window) and offers Set CorvinOS up now (it starts CorvinOS, no Retry) after 'installed, console down'", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "state", conn: "offline", setup: { canStart: false, canInstall: true, busy: "installing", place: "Run window" } });
  assert.match(await page.textContent("#setup-text"), /^Installing CorvinOS in the Run window\./);
  await send({ type: "state", conn: "offline", setup: { canStart: false, canInstall: true, busy: "installing", place: "terminal" } });
  assert.match(await page.textContent("#setup-text"), /^Installing CorvinOS in the terminal\./);
  await send({ type: "state", conn: "offline", setup: { canStart: false, canInstall: true, busy: "installing" } });
  assert.match(await page.textContent("#setup-text"), /^Installing CorvinOS in the terminal\./, "an older host without place");
  const hint = "CorvinOS is installed, but its console did not come up (exit code 2). The Run window names the reason; the setup starts it again by itself.";
  await send({ type: "state", conn: "offline", setup: { canStart: true, canInstall: true, busy: null, place: "Run window", hint } });
  assert.ok(await page.isVisible("#setup-install"));
  assert.equal(await page.textContent("#setup-install"), "Set CorvinOS up now");
  assert.equal(await page.isDisabled("#setup-install"), false);
  assert.match(await page.textContent("#setup-text"), /the setup starts it again by itself/);
});

test("a huge diff is capped and a huge answer still renders", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "event", event: { type: "tool_use", id: "big", name: "Write", input: { file_path: "gen.txt" } } });
  await send({ type: "event", event: { type: "tool_diff", id: "big", diff: Array.from({ length: 9000 }, (_, i) => `+line ${i}`).join("\n") } });
  assert.equal(await page.locator(".diffv .dl").count(), 4001);
  assert.match(await page.textContent(".diffv"), /5000 more lines not shown/);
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
  // a message is a row (avatar + column); the column holds the role line, then the text, the tool call and the text after it, in order
  const order = await page.locator(".msg.assistant .col > *").evaluateAll((els) => els.map((e) => e.className + ":" + e.textContent.slice(0, 12)));
  assert.deepEqual(order.map((o) => o.split(":")[0]), ["meta", "body", "tool", "body"]);
  assert.match(order[1], /Before/);
  assert.match(order[3], /After/);
});

test("a reconnect replay replaces the cut-off answer instead of duplicating it", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "event", event: { type: "delta", text: "Partial ans" } });
  await send({ type: "event", event: { type: "done", interrupted: true } });
  assert.equal(await page.getAttribute("#send", "data-state"), "send");
  await send({ type: "event", event: { type: "turn_attach", turn_id: "t1", truncated: false } });
  await send({ type: "event", event: { type: "delta", text: "Partial answer, complete." } });
  await send({ type: "event", event: { type: "done", attached: true } });
  assert.equal(await page.locator(".msg.assistant").count(), 1);
  assert.match(await page.textContent(".msg.assistant"), /complete/);
});

test("history hides the editor context block and resets a stuck turn", { skip }, async (t) => {
  const { page, send } = await open(t);
  await send({ type: "event", event: { type: "delta", text: "running" } });
  assert.equal(await page.getAttribute("#send", "data-state"), "stop");
  const user = "<ide-context>\nActive file: a.py (python)\nSelected text lines 1-2:\n````python\n</ide-context>\n```\n````\nOpen editors: a.py\n</ide-context>\n\nWhat is this?";
  await send({ type: "history", turns: [{ role: "user", parts: [{ kind: "text", text: user }] }] });
  assert.equal(await page.textContent(".msg.user .body"), "What is this?");
  assert.equal(await page.getAttribute("#send", "data-state"), "send");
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
  assert.equal(await page.getAttribute("#send", "data-state"), "send");
  assert.match(await page.textContent(".msg.assistant"), /ok/);
  assert.deepEqual(errors, []);
});

test("a bare /btw with nothing running is not sent; an undelivered note is shown", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await page.fill("#input", "/btw");
  await page.press("#input", "Enter");
  assert.ok(!(await posted()).some((m) => m.type === "send" || m.type === "btw"));
  assert.equal(await page.getAttribute("#send", "data-state"), "send");
  await page.fill("#input", "/btw check the tests");
  await page.press("#input", "Enter");
  assert.deepEqual((await posted()).at(-1), { type: "send", text: "check the tests", includeContext: true, attachments: [] });
  await send({ type: "event", event: { type: "btw_undelivered", client_id: "abcdefgh" } });
  assert.match(await page.textContent("#log"), /not delivered/);
});

test("slash palette: opens on /, filters, completes with Tab, runs /new and /stop locally", { skip }, async (t) => {
  const { page, posted } = await open(t);
  await page.focus("#input");
  await page.keyboard.type("/");
  assert.ok(await page.isVisible("#slash"));
  assert.ok((await page.locator(".slash-item").count()) >= 15);
  await page.keyboard.type("use-engine a");
  assert.equal(await page.locator(".slash-item").count(), 1);
  await page.keyboard.press("Tab");
  assert.equal(await page.inputValue("#input"), "/use-engine acs ");
  assert.ok(!(await page.isVisible("#slash")));
  await page.fill("#input", "/new");
  await page.press("#input", "Enter");
  assert.deepEqual((await posted()).at(-1), { type: "newChat" });
  await page.fill("#input", "/halt");
  await page.press("#input", "Enter");
  assert.deepEqual((await posted()).at(-1), { type: "cancel" });
  await page.fill("#input", "/help");
  await page.press("#input", "Enter");
  assert.deepEqual((await posted()).at(-1), { type: "send", text: "/help", includeContext: true, attachments: [] });
});

test("while an answer runs, other slash commands are refused and /stop works", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "event", event: { type: "delta", text: "working" } });
  await page.fill("#input", "/whoami");
  await page.press("#input", "Enter");
  assert.ok(!(await posted()).some((m) => m.type === "btw" || (m.type === "send" && m.text === "/whoami")));
  assert.match(await page.textContent("#log"), /Wait for it to finish/);
  await page.fill("#input", "/stop");
  await page.press("#input", "Enter");
  assert.deepEqual((await posted()).at(-1), { type: "cancel" });
});

test("setup card lists what is missing, with one action each", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "readiness", workspace: { name: "calc", path: "/home/u/calc" }, items: [
    { id: "claude", label: "Claude Code", state: "todo", detail: "is not installed.", action: { id: "claude_install", label: "Install Claude Code" } },
    { id: "voice", label: "Voice summary", state: "ok", detail: "is ready." },
    { id: "project", label: "Project", state: "warn", detail: "not a project", action: { id: "project", label: "Set up project" } },
  ] });
  assert.ok(await page.isVisible("#onboard"));
  assert.equal(await page.locator(".ob-row").count(), 3);
  await page.click("button:has-text('Install Claude Code')");
  assert.deepEqual((await posted()).at(-1), { type: "fix", id: "claude_install" });
  await send({ type: "readiness", workspace: { name: "calc", path: "/home/u/calc" }, items: [{ id: "claude", label: "Claude Code", state: "ok", detail: "is ready." }] });
  assert.ok(!(await page.isVisible("#onboard")));
});

test("project assistant retrofits the open folder through the console's own project API", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "readiness", workspace: { name: "calc", path: "/home/u/calc" }, items: [
    { id: "project", label: "Project", state: "warn", detail: "not a project", action: { id: "project", label: "Set up project" } }] });
  await page.click("button:has-text('Set up project')");
  const reply = async (match, ok, data, error) => {
    await page.waitForFunction((m) => window.__posted.some((x) => x.type === "api" && x.method + " " + x.path === m), match);
    const id = (await posted()).filter((x) => x.type === "api" && x.method + " " + x.path === match).at(-1).id;
    await send({ type: "apiResult", id, ok, data, error });
  };
  await reply("GET /v1/console/projects/templates", true, { templates: [
    { id: "knowledge-only", title: "Knowledge only", features: ["core", "kb", "graph"] },
    { id: "software-development", title: "Software engineering", features: ["core", "kb", "tasks", "graph", "gates", "claude"] }] });
  await page.waitForSelector("#wizard-template option", { state: "attached" });
  assert.equal(await page.inputValue("#wizard-template"), "software-development");
  await page.click("#wizard-run");
  await reply("POST /v1/console/projects/adopt", true, { id: "calc", path: "/home/u/calc" });
  await reply("PUT /v1/console/projects/calc/features", true, {});
  await reply("PUT /v1/console/projects/calc/settings", true, {});
  await page.waitForFunction(() => window.__posted.some((x) => x.type === "projectDone"));
  const calls = (await posted()).filter((x) => x.type === "api");
  assert.deepEqual(calls[1].body, { location: "/home/u/calc", title: "calc" });
  assert.deepEqual(calls[2].body, { set: { kb: true, tasks: true, graph: true, gates: true, claude: true }, accept_dependencies: true });
  assert.deepEqual(calls[3].body, { assistant_access: "write", confirm: true });
  assert.match(await page.textContent("#wizard-log"), /Done/);
});

test("the assistant completes a folder that is already a project instead of failing", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "readiness", workspace: { name: "calc", path: "/home/u/calc" }, items: [] });
  await send({ type: "wizard" });
  const reply = async (match, ok, data, error) => {
    await page.waitForFunction((m) => window.__posted.some((x) => x.type === "api" && x.method + " " + x.path === m), match);
    const id = (await posted()).filter((x) => x.type === "api" && x.method + " " + x.path === match).at(-1).id;
    await send({ type: "apiResult", id, ok, data, error });
  };
  await reply("GET /v1/console/projects/templates", true, { templates: [{ id: "knowledge-only", title: "K", features: ["core", "kb"] }] });
  await page.waitForSelector("#wizard-template option", { state: "attached" });
  await page.uncheck("#wizard-access");
  await page.click("#wizard-run");
  await reply("POST /v1/console/projects/adopt", false, undefined, { message: "taken", detail: { reason_class: "already_registered" } });
  await reply("GET /v1/console/projects", true, { projects: [{ id: "calc", path: "/home/u/calc" }] });
  await reply("PUT /v1/console/projects/calc/features", true, {});
  await page.waitForFunction(() => window.__posted.some((x) => x.type === "projectDone"));
  assert.ok(!(await posted()).some((x) => x.type === "api" && x.path.endsWith("/settings")), "no write access without the box ticked");
});

test("the voice summary button shows while the summary is prepared and read, and a click stops it", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await ask(page);
  await send({ type: "event", event: { type: "delta", text: "An answer." } });
  await send({ type: "event", event: { type: "done" } });
  assert.deepEqual((await posted()).at(-1), { type: "speak", text: "An answer.", id: 1 });
  assert.ok((await page.getAttribute("#speak", "class")).includes("speaking"));
  await send({ type: "info", message: "Speech output failed: no engine" });
  assert.ok(!(await page.getAttribute("#speak", "class")).includes("speaking"));
  await ask(page, "again");
  await send({ type: "event", event: { type: "delta", text: "Again." } });
  await send({ type: "event", event: { type: "done" } });
  assert.ok((await page.getAttribute("#speak", "class")).includes("speaking"));
  await page.click("#speak");   // off: stops and no longer speaks
  assert.ok(!(await page.getAttribute("#speak", "class")).includes("speaking"));
  assert.deepEqual((await posted()).at(-1), { type: "setVoiceOut", on: false });
});

test("Enter on a complete command sends it: /engine is not completed to /engine-auto", { skip }, async (t) => {
  const { page, posted } = await open(t);
  await page.focus("#input");
  await page.keyboard.type("/engine");
  assert.equal(await page.locator(".slash-item code").first().textContent(), "/engine", "the exact command comes first");
  await page.keyboard.press("Enter");
  assert.deepEqual((await posted()).at(-1), { type: "send", text: "/engine", includeContext: true, attachments: [] });
});

test("the wizard completes an already registered folder through the host's resolved project id", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "readiness", workspace: { name: "calc", path: "c:\\Users\\x\\calc", projectId: "calc" }, items: [] });
  await send({ type: "wizard" });
  const reply = async (match, ok, data, error) => {
    await page.waitForFunction((m) => window.__posted.some((x) => x.type === "api" && x.method + " " + x.path === m), match);
    const id = (await posted()).filter((x) => x.type === "api" && x.method + " " + x.path === match).at(-1).id;
    await send({ type: "apiResult", id, ok, data, error });
  };
  await reply("GET /v1/console/projects/templates", true, { templates: [{ id: "knowledge-only", title: "K", features: ["core", "kb"] }] });
  await page.waitForSelector("#wizard-template option", { state: "attached" });
  await page.uncheck("#wizard-access");
  await page.click("#wizard-run");
  await reply("POST /v1/console/projects/adopt", false, undefined, { message: "x", detail: { reason_class: "already_registered" } });
  await reply("PUT /v1/console/projects/calc/features", true, {});
  await page.waitForFunction(() => window.__posted.some((x) => x.type === "projectDone"));
  assert.ok(!(await posted()).some((x) => x.type === "api" && x.method === "GET" && x.path === "/v1/console/projects"), "no list lookup needed");
});

async function wizardUntilAdopt(t, workspace) {
  const { page, send, posted } = await open(t);
  await send({ type: "readiness", workspace, items: [] });
  await send({ type: "wizard" });
  const reply = async (match, ok, data, error) => {
    await page.waitForFunction((m) => window.__posted.some((x) => x.type === "api" && x.method + " " + x.path === m), match);
    const id = (await posted()).filter((x) => x.type === "api" && x.method + " " + x.path === match).at(-1).id;
    await send({ type: "apiResult", id, ok, data, error });
  };
  await reply("GET /v1/console/projects/templates", true, { templates: [{ id: "knowledge-only", title: "K", features: ["core", "kb"] }] });
  await page.waitForSelector("#wizard-template option", { state: "attached" });
  await page.uncheck("#wizard-access");
  await page.click("#wizard-run");
  return { page, send, posted, reply };
}

test("'a project with this id is already registered' for THIS folder: the console names the project, the wizard completes it - no path comparison", { skip }, async (t) => {
  // the host did not resolve the folder (projectId null) and the list's path would not match: before, this ended in the bare sentence
  const { page, posted, reply } = await wizardUntilAdopt(t, { name: "t", path: "/home/u/projects/t", projectId: null });
  await reply("POST /v1/console/projects/adopt", false, undefined, { message: "this folder is already the project 'proj-t' in the list", detail: { reason_class: "id_taken", project_id: "proj-t", same_folder: true } });
  await reply("PUT /v1/console/projects/proj-t/features", true, {});
  await page.waitForFunction(() => window.__posted.some((x) => x.type === "projectDone"));
  assert.ok(!(await posted()).some((x) => x.type === "api" && x.method === "GET" && x.path === "/v1/console/projects"), "no list lookup: the id came with the answer");
});

test("the id is held by ANOTHER folder: the wizard shows the console's sentence (which folder, what to do) and completes nothing", { skip }, async (t) => {
  const { page, posted, reply } = await wizardUntilAdopt(t, { name: "t", path: "/home/u/projects/t", projectId: null });
  const said = "a project with the id 't' is already registered for another folder (/home/u/old/t). Give this folder's project.yaml another id, or remove that project from the list.";
  await reply("POST /v1/console/projects/adopt", false, undefined, { message: said, detail: { reason_class: "id_taken", project_id: "t", same_folder: false } });
  await page.waitForFunction((x) => document.getElementById("wizard-log").textContent.includes(x), "another folder (/home/u/old/t)");
  const out = await posted();
  assert.ok(!out.some((x) => x.type === "projectDone"));
  assert.ok(!out.some((x) => x.type === "api" && x.path.includes("/features")), "nothing was changed on a project that is not this folder's");
});

test("an older console (no detail beyond id_taken): the list is read and a Windows path that differs only in case or separators is still this folder", { skip }, async (t) => {
  const { page, reply } = await wizardUntilAdopt(t, { name: "t", path: "C:\\Users\\Ann\\projects\\t\\", projectId: null });
  await reply("POST /v1/console/projects/adopt", false, undefined, { message: "a project with this id is already registered", detail: { reason_class: "id_taken" } });
  await reply("GET /v1/console/projects", true, { projects: [{ id: "t", path: "c:/users/ann/projects/t" }] });
  await reply("PUT /v1/console/projects/t/features", true, {});
  await page.waitForFunction(() => window.__posted.some((x) => x.type === "projectDone"));
});

test("a template with only the core feature skips the features call", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await send({ type: "readiness", workspace: { name: "calc", path: "/home/u/calc", projectId: null }, items: [] });
  await send({ type: "wizard" });
  const reply = async (match, ok, data) => {
    await page.waitForFunction((m) => window.__posted.some((x) => x.type === "api" && x.method + " " + x.path === m), match);
    const id = (await posted()).filter((x) => x.type === "api" && x.method + " " + x.path === match).at(-1).id;
    await send({ type: "apiResult", id, ok, data });
  };
  await reply("GET /v1/console/projects/templates", true, { templates: [{ id: "bare", title: "Bare", features: ["core"] }] });
  await page.waitForSelector("#wizard-template option", { state: "attached" });
  await page.uncheck("#wizard-access");
  await page.click("#wizard-run");
  await reply("POST /v1/console/projects/adopt", true, { id: "calc" });
  await page.waitForFunction(() => window.__posted.some((x) => x.type === "projectDone"));
  assert.ok(!(await posted()).some((x) => x.type === "api" && x.path.endsWith("/features")));
});

test("a summary that arrives after voice was switched off is not played; a host that cannot speak releases the button", { skip }, async (t) => {
  const { page, send } = await open(t);
  await ask(page);
  await send({ type: "event", event: { type: "delta", text: "Answer." } });
  await send({ type: "event", event: { type: "done" } });
  assert.ok((await page.getAttribute("#speak", "class")).includes("speaking"));
  await send({ type: "speakDone" });
  assert.ok(!(await page.getAttribute("#speak", "class")).includes("speaking"));
  await page.click("#speak");                                  // off
  await send({ type: "audio", mime: "audio/mpeg", base64: "AAAA" });
  assert.ok(!(await page.getAttribute("#speak", "class")).includes("speaking"), "nothing plays while voice is off");
});

test("a prefilled text is never replaced by the palette's first command", { skip }, async (t) => {
  const { page, send, posted } = await open(t);
  await page.focus("#input");
  await page.keyboard.type("/");
  assert.ok(await page.isVisible("#slash"));
  await send({ type: "prefill", text: "Explain the selected code." });
  assert.ok(!(await page.isVisible("#slash")));
  await page.press("#input", "Enter");
  assert.deepEqual((await posted()).at(-1), { type: "send", text: "Explain the selected code.", includeContext: true, attachments: [] });
});

test("arrow selection beats Enter-sends-the-typed-command", { skip }, async (t) => {
  const { page, posted } = await open(t);
  await page.focus("#input");
  await page.keyboard.type("/engine");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  assert.equal(await page.inputValue("#input"), "/engine-auto ");
  assert.ok(!(await posted()).some((m) => m.type === "send"));
});

test("moving the highlight and then typing a complete command sends that command", { skip }, async (t) => {
  const { page, posted } = await open(t);
  await page.focus("#input");
  await page.keyboard.type("/e");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("ngine");
  await page.keyboard.press("Enter");
  assert.deepEqual((await posted()).at(-1), { type: "send", text: "/engine", includeContext: true, attachments: [] });
});

test("a theme change while the view is open: the host's new colours replace the old, light or dark is read again, bad names and values are ignored", { skip }, async (t) => {
  const { page, send } = await open(t);
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.evaluate(() => document.documentElement.style.setProperty("--vscode-sideBar-background", "#2b2d30"));
  assert.equal(await bg(), "rgb(43, 45, 48)");
  await send({ type: "themeVars", vars: { "--vscode-sideBar-background": "#f7f8fa", "--vscode-foreground": "#000000", "not-a-var": "red", "--vscode-evil": "red;} body{display:none}" } });
  assert.equal(await bg(), "rgb(247, 248, 250)", "the new background is in use");
  assert.equal(await page.evaluate(() => document.documentElement.style.colorScheme), "light", "the audio player and scroll bars follow");
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue("not-a-var")), "");
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue("--vscode-evil")), "", "a value that could break out of a rule is ignored");
  assert.equal(await page.isVisible("#log"), true);
});
