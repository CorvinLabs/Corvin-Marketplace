// The one opener behind every link to a file (vscode/src/openFile.js): what opens at once, what is asked first, what is said.
// Real files and real git; only the editor API is a model. The clicks themselves run in a real VS Code: vscode/test/open-suite.js.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { makeVscode } = require("./support/fake-vscode.cjs");

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "open-file-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (rel, text) => { const f = join(dir, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); return f; };
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a]);
  git("init", "-q");
  const files = { code: put("repo/src/a.js", "one\n"), env: put("repo/.env", "KEY=1\n"), loose: put("loose/b.txt", "x\n") };
  git("add", "src"); git("commit", "-qm", "one");
  const { vscode, state } = makeVscode({ folders: [join(dir, "loose")] });
  const asked = [];
  const said = [];
  let answer;
  vscode.window.showWarningMessage = async (m) => { asked.push(m); return answer; };
  vscode.window.showInformationMessage = async (m) => { said.push(m); };
  vscode.commands.executeCommand = async (...a) => { state.opened.push(a); };
  const Module = require("node:module");
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscode : load.call(this, request, ...rest); };
  let M;
  try { const at = require.resolve(join(root, "vscode/src/openFile.js")); delete require.cache[at]; M = require(at); } finally { Module._load = load; }
  const shown = [];
  const ctl = { nav: null, editorColumn: () => 1, openAt: async (...a) => shown.push(a) };
  const opener = new M.FileOpener({ context: { globalState: { get: () => [repo], update: async () => {} } }, ctl, view: { show: async (m) => shown.push(m) }, rendered: () => true });
  return { dir, repo, git, put, files, opener, asked, said, shown, state, vscode, reply: (a) => { answer = a; } };
}

test("a file of a checkout opens at once; credentials and files that belong nowhere are asked about, and a no is a no", async (t) => {
  const s = setup(t);
  assert.equal((await s.opener.find(s.files.code)).fsPath, s.files.code);
  assert.deepEqual(s.asked, []);
  assert.equal(await s.opener.find(s.files.env), false, ".env inside a checkout is asked about");
  assert.equal(await s.opener.find(s.files.loose), false);
  assert.equal(s.asked.length, 2);
  s.reply("Open");
  assert.equal((await s.opener.find(s.files.loose)).fsPath, s.files.loose);
  s.opener.learn([s.files.loose, s.files.env]);
  assert.equal(s.opener.allowed(s.files.loose), true, "the console named it");
  assert.equal(s.opener.allowed(s.files.env), false, "naming never covers credentials");
});

test("a link in a checkout that leads to credentials outside is asked about", { skip: process.platform === "win32" }, async (t) => {
  const s = setup(t);
  const key = s.put("home/.ssh/id_rsa", "k");
  symlinkSync(key, join(s.repo, "src", "harmless.txt"));
  assert.equal(s.opener.allowed(join(s.repo, "src", "harmless.txt")), false);
  assert.equal(await s.opener.find(join(s.repo, "src", "harmless.txt"), { quiet: true }), null, "without a question it is not found");
});

test("short paths are found in a known checkout; a relative one starts from its document", async (t) => {
  const s = setup(t);
  assert.equal((await s.opener.find("src/a.js")).fsPath, s.files.code);
  assert.equal((await s.opener.find("a.js")).fsPath, s.files.code);
  assert.equal((await s.opener.find("../src/a.js", { base: join(s.repo, "docs") })).fsPath, s.files.code);
  assert.equal(await s.opener.find("src/never.js"), null);
});

test("the diff shows a committed change, and says when there is nothing to compare", async (t) => {
  const s = setup(t);
  const sides = () => { const [cmd, left, right, label] = s.state.opened.at(-1); assert.equal(cmd, "vscode.diff"); return [s.opener.provider().provideTextDocumentContent(left), right.fsPath, label]; };
  writeFileSync(s.files.code, "two\n");
  await s.opener.diff(s.files.code);
  assert.deepEqual(sides(), ["one\n", s.files.code, "a.js (last commit ↔ now)"]);
  s.git("commit", "-qam", "two");
  await s.opener.diff(s.files.code);
  assert.deepEqual(sides(), ["one\n", s.files.code, "a.js (before its last commit ↔ now)"], "committed work is still shown");
  await s.opener.diff(s.files.loose);
  assert.match(s.said.at(-1), /not in a git repository/);
  assert.deepEqual(s.shown.at(-1)[4], { source: true });
});
