// A click on a linked document in the chat opens that file in the editor, on its line - the WHOLE chain, from the click:
// the real chat view (Chromium) renders an answer with Markdown links and paths, a real click posts its message, and that message goes into
// the real ChatController.onMessage (resolveFile / findByName / openAt). Only the editor API is a model (tests/support/fake-vscode.cjs:
// real files on disk, Uri / Selection / findFiles / quick pick as VS Code defines them), so a wrong resolution shows as the wrong file or line.
// The same chain runs in a real VS Code in vscode/test/suite.js. Needs Playwright (PLAYWRIGHT_DIR).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
let chromium = null;
try { chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium; } catch { /* skipped below */ }
const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8").split("{{NONCE}}").join("n1").split("{{THEME_CSS}}").join("");
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";
const { makeVscode } = require("./support/fake-vscode.cjs");

// a workspace with a real tree: two files with the same name (ambiguity), a nested folder, a space in a name, a markdown file with headings
function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "link-jump-"));
  const put = (rel, text) => { const f = join(dir, ...rel.split("/")); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); return f; };
  const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  put("src/app/parser.py", lines(60));
  put("src/app.py", lines(60));
  put("docs/guide.md", "# Guide\n\nintro\n\n## Install steps\n\ntext\n\n## Usage\n\n```\n## not a heading\n```\n\n## Usage\n\nsecond\n");
  put("pkg/docs/deep.md", "# Deep\n\ntext\n");
  put("a/util.py", lines(10));
  put("b/util.py", lines(10));
  put("my notes/a b.md", "# A B\n");
  put("assets/logo.png", "not really a png");
  mkdirSync(join(dir, "src", "empty"), { recursive: true });
  return { dir, files: { parser: join(dir, "src/app/parser.py"), app: join(dir, "src/app.py"), guide: join(dir, "docs/guide.md"), deep: join(dir, "pkg/docs/deep.md"),
    ua: join(dir, "a/util.py"), ub: join(dir, "b/util.py"), spaced: join(dir, "my notes/a b.md"), logo: join(dir, "assets/logo.png") } };
}

function host(dir) {
  const vs = makeVscode({ folders: [dir] });
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vs.vscode : realLoad.call(this, request, ...rest); };
  let ext;
  try {
    delete require.cache[require.resolve(join(root, "vscode/src/extension.js"))];
    ext = require(join(root, "vscode/src/extension.js"));
  } finally { Module._load = realLoad; }
  const posts = [];
  const ctl = Object.create(ext.ChatController.prototype);
  Object.assign(ctl, { post: (m) => posts.push(m), sid: "s1", workspaceFolder: () => ({ name: "app", path: dir }) });
  return { ctl, posts, vs };
}

async function chat(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => { window.__posted = []; window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type !== "refreshEfficiency") window.__posted.push(m); } }); });
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "t" }] });
  const answer = async (text) => { await send({ type: "event", event: { type: "delta", text } }); await send({ type: "event", event: { type: "done" } }); };
  // click link number `n` (0-based, in answer order); returns the message the view posted
  const click = async (n) => {
    const before = await page.evaluate(() => window.__posted.length);
    await page.locator(".msg.assistant").last().locator("a.md-link, .file-ref").nth(n).click();
    const posted = await page.evaluate(() => window.__posted);
    return posted.slice(before).at(-1);
  };
  return { page, answer, click };
}

const active = (vs) => { const e = vs.state.activeEditor; return e ? { file: e.document.uri.fsPath, line: e.selection.start.line + 1, endLine: e.selection.end.line + 1, col: e.selection.start.character + 1 } : null; };

test("Markdown links to local documents become clickable links; other schemes stay text", { skip }, async (t) => {
  const { page, answer } = await chat(t);
  await answer("See [parser](src/app/parser.py#L42), [web](https://example.com), [bad](javascript:alert(1)), [data](data:text/html,x), [top](#heading) and [adr](ADR-2351).");
  assert.equal(await page.locator(".msg.assistant a.md-link").count(), 3, "the file link, the web link and the knowledge id; not javascript:/data:/#heading");
  const text = await page.locator(".msg.assistant").last().textContent();
  assert.match(text, /\[bad\]\(javascript:alert\(1\)\)/, "a script target is shown as text, never a link");
  assert.equal(await page.locator('.msg.assistant a.md-link[data-kbid="ADR-2351"]').count(), 1);
});

test("the click posts the place: relative, ./, ../, line, range, column, heading, Windows, file: and vscode: forms", { skip }, async (t) => {
  const { answer, click } = await chat(t);
  await answer([
    "[a](src/app/parser.py)", "[b](src/app.py#L42)", "[c](src/app.py#L10-L20)", "[d](src/app.py:42:7)", "[e](./docs/guide.md)", "[f](../docs/guide.md#install-steps)",
    "[g](/home/u/p/x.py)", "[h](file:///home/u/p/y%20z.py#L3)", "[i](file:///C:/Users/me/a.py#L3)", "[j](vscode://file/home/u/p/w.py:5:2)", "[k](C:\\p\\src\\a.py:9)", "[l](src/app/)",
  ].join(" · "));
  const want = [
    { type: "openAt", path: "src/app/parser.py", line: 1 }, { type: "openAt", path: "src/app.py", line: 42 },
    { type: "openAt", path: "src/app.py", line: 10, endLine: 20 }, { type: "openAt", path: "src/app.py", line: 42, col: 7 },
    { type: "openAt", path: "docs/guide.md", line: 1 }, { type: "openAt", path: "../docs/guide.md", line: 1, anchor: "install-steps" },
    { type: "openAt", path: "/home/u/p/x.py", line: 1 }, { type: "openAt", path: "/home/u/p/y z.py", line: 3 },
    { type: "openAt", path: "C:/Users/me/a.py", line: 3 }, { type: "openAt", path: "/home/u/p/w.py", line: 5, col: 2 },
    { type: "openAt", path: "C:\\p\\src\\a.py", line: 9 }, { type: "revealPath", path: "src/app" },
  ];
  for (let i = 0; i < want.length; i++) assert.deepEqual(await click(i), want[i], `link ${i}`);
});

test("click to editor: each form opens the right file at the right place", { skip }, async (t) => {
  const { dir, files } = workspace();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { ctl, posts, vs } = host(dir);
  const { answer, click } = await chat(t);
  const go = async (n) => { posts.length = 0; vs.state.activeEditor = null; await ctl.onMessage(await click(n)); return active(vs); };
  await answer([
    "[a](src/app/parser.py#L42)", "[b](./src/app.py:7:3)", "[c](../../src/app/parser.py#L10-L20)", "[d](docs/guide.md#install-steps)", "[e](docs/guide.md#usage-1)",
    "[f](deep.md)", "[g](docs/deep.md)", "[h](my%20notes/a%20b.md)", `[i](file://${process.platform === "win32" ? "/" : ""}${files.app.split(sep).join("/")}#L5)`, "[j](assets/logo.png)", "[k](docs/guide.md#no-such-section)",
  ].join(" · "));
  assert.deepEqual(await go(0), { file: files.parser, line: 42, endLine: 42, col: 1 }, "a relative path with #L42");
  assert.deepEqual(await go(1), { file: files.app, line: 7, endLine: 7, col: 3 }, "./ and :line:col");
  assert.deepEqual(await go(2), { file: files.parser, line: 10, endLine: 20, col: 1 }, "a leading ../ out of the assistant's folder, and a line range selects its lines");
  assert.deepEqual(await go(3), { file: files.guide, line: 5, endLine: 5, col: 1 }, "a heading anchor jumps to the heading");
  assert.equal((await go(4)).line, 15, "the second heading with the same text is -1; a heading inside a code fence is not a heading");
  assert.deepEqual(await go(5), { file: files.deep, line: 1, endLine: 1, col: 1 }, "a bare file name is found below the open folder");
  assert.deepEqual(await go(6), { file: files.deep, line: 1, endLine: 1, col: 1 }, "docs/deep.md is found as the suffix of pkg/docs/deep.md");
  assert.equal((await go(7)).file, files.spaced, "%20 in a link is a space in the file name");
  assert.equal((await go(8)).line, 5, "a file: URL of this platform");
  const logo = await go(9);
  assert.equal(logo, null, "an image goes to the IDE's viewer, not the text editor");
  assert.deepEqual(vs.state.opened.at(-1), { command: "vscode.open", file: files.logo });
  const miss = await go(10);
  assert.equal(miss.file, files.guide);
  assert.match(posts.find((m) => m.type === "info").message, /no section "no-such-section"/, "an unknown section is said, the file still opens");
});

test("failures are said, never silent: missing file, outside the folder, ambiguous name (asked, not guessed), cancelled pick", { skip }, async (t) => {
  const { dir, files } = workspace();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { ctl, posts, vs } = host(dir);
  const { answer, click } = await chat(t);
  await answer("[a](src/nope/missing.py#L3) · [b](/etc/hostname) · [c](util.py) · [d](util.py) · [e](../../../../etc/hostname) · [f](C:\\Windows\\system.ini)");
  const go = async (n) => { posts.length = 0; vs.state.activeEditor = null; await ctl.onMessage(await click(n)); };
  await go(0);
  assert.match(posts.find((m) => m.type === "info").message, /missing\.py does not exist/);
  assert.equal(vs.state.activeEditor, null);
  await go(1);
  assert.match(posts.find((m) => m.type === "info").message, /outside the open folders/);
  vs.state.pick = (items) => { vs.state.picked = items.map((i) => i.description); return items.find((i) => /\/b\/util\.py$/.test(i.description)); };
  await go(2);
  assert.deepEqual(vs.state.picked.map((d) => d.split("/").slice(-2).join("/")).sort(), ["a/util.py", "b/util.py"], "both candidates are offered with their folder");
  assert.equal(active(vs).file, files.ub, "the picked one opens");
  vs.state.pick = () => undefined;
  await go(3);
  assert.equal(vs.state.activeEditor, null, "no pick, nothing opened");
  assert.match(posts.find((m) => m.type === "info").message, /util\.py was not opened: 2 files match it and none was picked/);
  await go(4);
  assert.equal(vs.state.activeEditor, null, "../ cannot climb out of the open folder");
  assert.ok(posts.some((m) => m.type === "info"), "and it says so");
  await go(5);
  assert.equal(vs.state.activeEditor, null, "a Windows path outside every open folder is refused, on every platform");
  assert.ok(posts.some((m) => m.type === "info"));
});
