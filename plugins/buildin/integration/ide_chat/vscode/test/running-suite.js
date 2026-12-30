// Runs INSIDE a real VS Code (CORVIN_E2E_SUITE=running) against a SANDBOX console: CORVIN_URL names it, CORVIN_E2E_HOME is
// its CORVIN_HOME, CLAUDE_CONFIG_DIR the one it reads transcripts from. The "Running" section is driven by real clicks in
// its page. The one stand-in is the run itself: its task record and transcript are written here, no model is called.
"use strict";
const vscode = require("vscode");
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const cdp = require("./cdp");

const waitFor = async (pred, ms, what) => {
  const t0 = Date.now();
  while (!(await pred())) {
    if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
};
const click = (selector) => cdp.inWebview(selector, (d, sel) => { d.querySelector(sel).click(); return true; }, selector);

// CORVIN_E2E_LOG: the steps and any failure also go to this file (VS Code does not always forward the extension host's output).
const note = (s) => { console.log(s); if (process.env.CORVIN_E2E_LOG) fs.appendFileSync(process.env.CORVIN_E2E_LOG, `${s}\n`); };
exports.run = async () => {
  try { await steps(); } catch (e) { note(`[e2e] FAILED: ${e && e.stack} ${e && e.cause ? e.cause.message : ""}`); throw e; }
};
const steps = async () => {
  const home = process.env.CORVIN_E2E_HOME;
  const claude = process.env.CLAUDE_CONFIG_DIR;
  assert.ok(process.env.CORVIN_URL && home && claude, "CORVIN_URL, CORVIN_E2E_HOME and CLAUDE_CONFIG_DIR are needed");

  const api = await vscode.extensions.getExtension("corvinos.corvinos-chat").activate();
  const ctl = api.controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "a connected chat");
  const sid = ctl.sid;

  // a git repository with one committed file that the run then changes
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "corvinos-running-")));
  const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a]);
  const file = path.join(repo, "panel.js");
  git("init", "-q");
  fs.writeFileSync(file, "const before = 1;\n");
  git("add", "panel.js");
  git("commit", "-qm", "before");
  fs.writeFileSync(file, "const after = 2;\n");

  const workdir = path.join(home, "tenants", "_default", "sessions", `web:${sid}`);
  const now = Date.now() / 1000;
  fs.mkdirSync(path.join(workdir, "tasks"), { recursive: true });
  fs.writeFileSync(path.join(workdir, "tasks", "e2e.json"), JSON.stringify({
    task_id: "e2e", chat_key: `web:${sid}`, status: "running", created_at: now - 30, started_at: now - 29,
    input: { instruction: "Fix the plugin panel", persona: "assistant" },
  }));
  const proj = path.join(claude, "projects", workdir.replace(/[^A-Za-z0-9]/g, "-"));
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, "s.jsonl"), JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(),
    message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: file } }] } }) + "\n");

  await vscode.commands.executeCommand("corvinos.running.focus");
  const answer = await ctl.client.api("GET", "/v1/console/initiatives/tasks?finished_limit=1");
  note(`[e2e] server: ${JSON.stringify(answer.active.filter((r) => r.id === "chat:e2e"))}`);
  const text = await cdp.inWebview("[data-file]", (d) => d.body.innerText, null, 40000).catch(async (e) => {
    note(`[e2e] page: ${JSON.stringify(await cdp.inWebviews("#root", (d) => d.body.innerText.slice(0, 600)))}`);
    throw e;
  });
  assert.match(text, /Fix the plugin panel/);
  assert.match(text, /Now: editing panel\.js/);
  note("[e2e] the card names the run, what it does now and the file");
  if (process.env.CORVIN_E2E_SHOT_DIR && process.env.PLAYWRIGHT_DIR) await cdp.shot("running-card.png");

  await click("[data-file]");
  await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath === file, 15000, "the clicked file in the editor");
  note("[e2e] a click on the file opened it");

  await click("[data-diff]");
  await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input?.original?.scheme === "corvinos-head", 15000, "the diff tab");
  const left = await vscode.workspace.openTextDocument(vscode.window.tabGroups.activeTabGroup.activeTab.input.original);
  assert.strictEqual(left.getText(), "const before = 1;\n");
  note("[e2e] diff shows the last commit against the file now");
  if (process.env.CORVIN_E2E_SHOT_DIR && process.env.PLAYWRIGHT_DIR) await cdp.shot("running-diff.png");

  await ctl.onMessage({ type: "newChat" });
  await waitFor(() => ctl.connState === "connected" && ctl.sid && ctl.sid !== sid, 30000, "another chat");
  await click("[data-watch]");
  await waitFor(() => ctl.sid === sid && ctl.conn?.connected, 30000, "the run's chat");
  note("[e2e] Watch live switched the chat to the run's chat");

  fs.rmSync(repo, { recursive: true, force: true });
};
