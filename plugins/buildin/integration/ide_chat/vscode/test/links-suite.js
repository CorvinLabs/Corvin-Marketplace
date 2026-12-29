// Runs INSIDE a real VS Code (links-e2e.sh): what a click on a linked document in the chat does. The webview's click yields a message
// (tests/link-jump.test.mjs proves that half in Chromium); here the SAME link parser of the chat view (shared/webview/markdown.js) turns
// each link target into that message and the real, activated extension handles it - so the file that opens, the line, the selection, the
// viewer for an image and every refusal are VS Code's own. Windows, macOS and Linux run the same file; nothing here names a separator.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const assert = require("assert");

globalThis.document = globalThis.document || {};          // markdown.js is a browser script; its link parser touches no DOM
require("../../shared/webview/markdown.js");
const { localTarget, linkMessage } = globalThis.CorvinMarkdown;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };

function waitFor(pred, ms, what) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      let v; try { v = pred(); } catch { v = false; }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting for ${what}`));
      setTimeout(tick, 50);
    };
    tick();
  });
}

async function run() {
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  assert.ok(ext, "the extension under test is installed");
  const { controller: ctl } = await ext.activate();
  const folder = real(vscode.workspace.workspaceFolders[0].uri.fsPath);
  const put = (rel, text) => { const f = path.join(folder, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return real(f); };
  const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const F = {
    parser: put("src/app/parser.py", lines(60)), app: put("src/app.py", lines(60)),
    guide: put("docs/guide.md", "# Guide\n\nintro\n\n## Install steps\n\ntext\n\n## Usage\n\n```\n## not a heading\n```\n\n## Usage\n\nsecond\n"),
    deep: put("pkg/docs/deep.md", "# Deep\n\ntext\n"), ua: put("a/util.py", lines(10)), ub: put("b/util.py", lines(10)),
    spaced: put("my notes/a b.md", "# A B\n"),
  };
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  fs.mkdirSync(path.join(folder, "assets"), { recursive: true });
  fs.writeFileSync(path.join(folder, "assets", "logo.png"), png);
  const logo = real(path.join(folder, "assets", "logo.png"));

  const posts = [];
  ctl.post = (m) => posts.push(m);
  const info = () => posts.filter((m) => m.type === "info").map((m) => m.message);
  // a link target -> the message the chat view posts for its click -> the extension's own handler
  const click = async (target) => {
    const t = localTarget(target);
    assert.ok(t, `a place: ${target}`);
    const dataset = { path: t.path };
    for (const k of ["line", "col", "endLine", "anchor"]) if (t[k] !== undefined) dataset[k] = String(t[k]);
    await ctl.onMessage(linkMessage({ dataset }));
  };
  const active = () => { const e = vscode.window.activeTextEditor; return e && e.document.uri.scheme === "file" ? { file: real(e.document.uri.fsPath), s: e.selection.start, e: e.selection.end } : null; };
  const closeAll = async () => { await vscode.commands.executeCommand("workbench.action.closeAllEditors"); posts.length = 0; };
  const expectOpen = async (target, file, line, what) => {
    await closeAll();
    await click(target);
    await waitFor(() => { const a = active(); return a && a.file === file; }, 15000, what);
    const a = active();
    assert.strictEqual(a.s.line + 1, line, `${what}: the cursor is on line ${line}`);
    return a;
  };

  let a = await expectOpen("src/app/parser.py#L42", F.parser, 42, "relative path with #L42");
  a = await expectOpen("./src/app.py:7:3", F.app, 7, "./ and :line:col");
  assert.strictEqual(a.s.character, 2, "the column");
  a = await expectOpen("../../src/app/parser.py#L10-L20", F.parser, 10, "a leading ../ out of the assistant's folder");
  assert.strictEqual(a.e.line + 1, 20, "a line range selects its lines");
  await expectOpen("docs/guide.md#install-steps", F.guide, 5, "a heading anchor");
  await expectOpen("docs/guide.md#usage-1", F.guide, 15, "the second heading of the same name (a fenced one is none)");
  await expectOpen("deep.md", F.deep, 1, "a bare file name below the folder");
  await expectOpen("docs/deep.md", F.deep, 1, "a suffix below the folder");
  await expectOpen("my%20notes/a%20b.md", F.spaced, 1, "%20 is a space");
  const fileUrl = `file://${process.platform === "win32" ? "/" : ""}${F.app.split(path.sep).join("/")}#L5`;
  await expectOpen(fileUrl, F.app, 5, "a file: URL of this platform");
  await expectOpen(F.parser.split(path.sep).join("/") + ":9", F.parser, 9, "an absolute path (forward slashes also on Windows)");
  if (process.platform === "win32") await expectOpen(F.parser + ":4", F.parser, 4, "an absolute Windows path with backslashes");

  await closeAll();
  await click("docs/guide.md#no-such-section");
  await waitFor(() => active() && active().file === F.guide, 15000, "the file opens although the section is unknown");
  assert.ok(info().some((m) => /no section "no-such-section"/.test(m)), "an unknown section is said");

  // an image goes to the IDE's viewer, not the text editor
  await closeAll();
  await click("assets/logo.png");
  await waitFor(() => { const t = vscode.window.tabGroups.activeTabGroup.activeTab; return t && t.input && t.input.uri && real(t.input.uri.fsPath) === logo; }, 15000, "the image in a viewer tab");
  assert.ok(!active(), "the image is not a text editor");

  // refusals are said
  await closeAll();
  await click("src/nope/missing.py#L3");
  assert.ok(info().some((m) => /missing\.py does not exist/.test(m)), "a missing file is said");
  await click(process.platform === "win32" ? "C:/Windows/System32/drivers/etc/hosts" : "/etc/hostname");
  assert.ok(info().some((m) => /outside the open folders/.test(m)), "a file outside the folder is refused with a word");
  await click("../../../../../../etc/hostname");
  assert.ok(!active() || !/hostname$/.test(active().file), "../ cannot climb out of the folder");

  // two files with the same name: the person is asked (the quick pick is VS Code's own), nothing is guessed
  const picks = [];
  const realPick = vscode.window.showQuickPick;
  try {
    vscode.window.showQuickPick = async (items) => { picks.push(items.map((i) => i.description)); return items.find((i) => /\/b\/util\.py$/.test(i.description)); };
    await closeAll();
    await click("util.py");
    if (picks.length) {
      assert.deepStrictEqual(picks[0].map((d) => d.split("/").slice(-2).join("/")).sort(), ["a/util.py", "b/util.py"], "both candidates, with their folder");
      await waitFor(() => active() && active().file === F.ub, 15000, "the picked file opens");
    } else console.log("[links] the quick pick stub does not reach this extension host (package mode): ambiguity checked in tests/link-jump.test.mjs only");
  } finally { vscode.window.showQuickPick = realPick; }
  console.log("[links] click -> file at line/range/heading, viewer for an image, refusals said: all as expected");
}
module.exports = { run };
