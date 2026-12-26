// The Voice Summary popup's content, its clip transport, and which document the summary is about (docs/ADR-0040). The popup on the real
// button is vscode/test/voice-popup-suite.js.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const vscode = {
  MarkdownString: class { constructor(v = "") { this.value = v; } appendMarkdown(t) { this.value += t; return this; } },
  workspace: { getConfiguration: () => ({ get: () => undefined, update: async () => {} }), textDocuments: [] },
  window: { visibleTextEditors: [], tabGroups: { activeTabGroup: {} } }, commands: { executeCommand: async () => {} }, ConfigurationTarget: { Global: 1 },
};
const load = Module._load;
Module._load = function (r, ...a) { return r === "vscode" ? vscode : load.call(this, r, ...a); };
const { VoiceSummaryPopup, ClipTransport, ACTION, plain } = require("../vscode/src/voiceSummaryPopup.js");
const { VoiceSummaryEngine } = require("../vscode/src/voiceSummaryEngine.js");
const { Player } = require("../vscode/src/player.js");

function make({ target = { filePath: "/x/a_b.md" }, clip = null } = {}) {
  let child;
  const player = new Player({ platform: "linux", spawn: () => { child = new EventEmitter(); child.kill = () => {}; queueMicrotask(() => child.emit("spawn")); return child; } });
  const engine = { working: "", lastClip: clip, activeTarget: () => target, lengthMinutes: () => 2, askAbout: async (_t, q) => `re: ${q}`, generateForActive: async () => ({ raw: "x" }) };
  const transport = new ClipTransport({ player, clip: () => engine.lastClip, canSeek: async () => true });
  const popup = new VoiceSummaryPopup({ ctl: { player }, engine, transport, changed: () => {} });
  return { popup, engine, transport, player, end: () => child.emit("exit", 0) };
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test("only the popup's own command is trusted, and neither a file name nor an answer can bring a link, an icon or markup", async () => {
  const { popup, engine } = make();
  engine.askAbout = async () => "[click](command:workbench.action.terminal.new) $(zap) <b>x</b>\n# big";
  await popup.ask("why?", engine.activeTarget());
  const md = popup.render();
  assert.deepEqual(md.isTrusted, { enabledCommands: [ACTION] });
  for (const [, command] of md.value.matchAll(/(?<!\\)\]\(command:([^?)]+)/g)) assert.equal(command, ACTION);
  assert.ok(md.value.includes(plain("[click](command:workbench.action.terminal.new)")));
  assert.doesNotMatch(md.value, /<b>|\$\(zap|\n# big/);
  assert.match(md.value, /a\\_b/);
  assert.doesNotMatch(md.value, /&nbsp;.*re:/, "an answer keeps ordinary spaces, so it wraps");
});

test("an answer is shown for its own file only; a failure is said", async () => {
  const { popup, engine } = make();
  await popup.ask("why?", engine.activeTarget());
  assert.match(popup.render().value, /re: why/);
  engine.activeTarget = () => ({ filePath: "/x/other.md" });
  assert.doesNotMatch(popup.render().value, /re: why/);
  await popup.act("new");
  assert.match(popup.render().value, /could not be read aloud/);
});

test("ask by voice: the question goes to the file it was asked about, and a silent or failed recording says so", async () => {
  const { popup, engine } = make();
  let poster;
  Object.assign(popup.ctl, { client: {}, standaloneStartRecording: async (p) => { poster = p; p({ type: "micState", recording: true }); },
    standaloneStopRecording: async (p) => { p({ type: "micState", recording: false, transcribing: true }); p({ type: "micTranscript", text: " why? " }); } });
  const asked = [];
  engine.askAbout = async (t, q) => { asked.push([t.filePath, q]); return "because"; };
  await popup.act("mic");
  assert.match(popup.render().value, /Listening/);
  engine.activeTarget = () => ({ filePath: "/x/other.md" });          // another file came to the front meanwhile
  await popup.act("mic"); await tick();
  assert.deepEqual(asked, [["/x/a_b.md", "why?"]]);
  poster({ type: "micTranscript", text: "  " });
  assert.match(popup.render().value, /Nothing was understood/);
  await popup.act("mic");
  poster({ type: "error", message: "no microphone" });
  assert.match(popup.render().value, /no microphone/);
  assert.doesNotMatch(popup.render().value, /Listening/);
});

test("the transport: stop keeps the place, the end of the clip starts over, jumps never go below zero", async () => {
  const { transport, player, end } = make({ clip: { data: Buffer.from("x"), mime: "audio/mpeg" } });
  await transport.reset();
  transport.toggle(); await tick(60);
  assert.equal(player.isPlaying(), true);
  transport.toggle();
  assert.ok(transport.position >= 0.04 && !player.isPlaying(), String(transport.position));
  transport.jump(-10); await tick();
  assert.equal(transport.position, 0);
  end(); await tick();
  assert.deepEqual([transport.position, player.isPlaying()], [0, false]);
  transport.dispose();
});

test("the subject: the rendered document in front, the file of VS Code's preview, else the open file", () => {
  const e = new VoiceSummaryEngine({ ctl: {}, view: {}, lens: {} });
  const doc = { uri: { scheme: "file", fsPath: "/kb/README.md", toString: () => "file:///kb/README.md" }, languageId: "markdown", getText: () => "# readme" };
  assert.equal(e.activeTarget(), null);
  let shown = { active: true, visible: true, filePath: "ADR-0001.md", content: "# d" };
  e.markdownView = { document: () => shown };
  assert.deepEqual([e.activeTarget().kind, e.activeTarget().content], ["adr", "# d"]);
  shown = { ...shown, active: false };
  assert.equal(e.activeTarget().filePath, "ADR-0001.md", "another panel took the focus, it is still beside it");
  vscode.window.activeTextEditor = { document: { uri: { scheme: "file", fsPath: "/a.js", toString: () => "file:///a.js" }, getText: () => "1" } };
  assert.equal(e.activeTarget().filePath, "/a.js");
  vscode.window.activeTextEditor = undefined;
  shown = null;
  vscode.workspace.textDocuments = [doc];
  vscode.window.tabGroups.activeTabGroup.activeTab = { label: "Preview README.md", input: { viewType: "mainThreadWebview-markdown.preview" } };
  assert.equal(e.activeTarget().filePath, "/kb/README.md");
  vscode.workspace.textDocuments = [doc, { ...doc, uri: { ...doc.uri, fsPath: "/other/README.md" } }];
  assert.equal(e.activeTarget(), null, "two files of that name: not guessed");
});
