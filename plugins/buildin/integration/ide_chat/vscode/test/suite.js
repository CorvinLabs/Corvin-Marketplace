// Runs INSIDE a real VS Code: activates the extension, opens the chat view and
// drives the host against the running CorvinOS console. Started by test/run.js.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const assert = require("assert");

function waitFor(pred, ms, what) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      let v;
      try { v = pred(); } catch { v = false; }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting for ${what}`));
      setTimeout(tick, 100);
    };
    tick();
  });
}

async function run() {
  // The console keeps at most 50 chats and deletes the oldest when one is created at the limit.
  // Run only while the extension's own new chat cannot evict a real one, and never touch a chat
  // that existed before the run.
  const { CorvinClient } = await import("../lib/corvin-client.mjs");
  const base = process.env.CORVIN_URL || "http://127.0.0.1:8765";
  const probe = new CorvinClient({ baseUrl: base });
  await probe.login();
  const before = new Set((await probe.listSessions()).map((s) => s.sid));
  assert.ok(before.size <= 48, "console is at its chat limit; refusing to run (a test chat would delete a real one)");
  const ext = vscode.extensions.getExtension("corvinlabs.corvinos-chat");
  assert.ok(ext, "extension is installed");
  const api = await ext.activate();
  const ctl = api.controller;
  const posts = [];
  const orig = ctl.post.bind(ctl);
  ctl.post = (m) => { posts.push(m); orig(m); };

  await vscode.commands.executeCommand("corvinos.chat.focus");
  await waitFor(() => ctl.view, 20000, "the chat view to resolve");
  await waitFor(() => ctl.connState === "connected" && ctl.sid, 30000, "a connected chat");
  if (before.has(ctl.sid)) {
    // From 45 chats on the extension opens the most recent chat instead of creating one; the test
    // makes its own chat through New (below the limit New creates without asking).
    await ctl.onMessage({ type: "newChat" });
    await waitFor(() => ctl.connState === "connected" && ctl.sid && !before.has(ctl.sid), 30000, "the test's own chat");
  }
  const sid = ctl.sid;
  assert.ok(!before.has(sid), "the test must run in a chat it created, never in an existing one");
  console.log(`[e2e] view resolved, connected to chat ${sid}`);
  assert.ok(posts.some((m) => m.type === "history"), "history was sent to the view");

  const doc = await vscode.workspace.openTextDocument({ language: "python", content: "def add(a, b):\n    return a + b\n" });
  const ed = await vscode.window.showTextDocument(doc);
  ed.selection = new vscode.Selection(0, 0, 1, 16);
  await waitFor(() => posts.some((m) => m.type === "context"), 5000, "a context update");

  if (process.env.CORVIN_E2E_TURN !== "0") {
    const before = posts.length;
    await ctl.onMessage({ type: "send", text: "What does the selected function return? Answer in at most eight words, no tools.", includeContext: true });
    await waitFor(() => posts.slice(before).some((m) => m.type === "event" && m.event.type === "done"), 240000, "the answer to finish");
    const text = posts.slice(before).filter((m) => m.type === "event" && m.event.type === "delta").map((m) => m.event.text).join("");
    console.log(`[e2e] answer: ${JSON.stringify(text.slice(0, 200))}`);
    assert.match(text, /sum|add|a \+ b|summe|addier/i, "the answer used the editor selection");
    const turns = await ctl.client.turns(sid);
    const userText = turns.find((t) => t.role === "user")?.parts?.map((p) => p.text).join("") ?? "";
    assert.match(userText, /<ide-context>[\s\S]*return a \+ b/, "the selection reached the console");
  }

  // ---- the product flow: set up the open folder as a project, attach the chat, let the assistant write, find it committed ----
  const folder = process.env.CORVIN_E2E_FOLDER;
  if (folder && process.env.CORVIN_E2E_TURN !== "0") {
    const { execFileSync } = require("child_process");
    const git = (...a) => execFileSync("git", ["-C", folder, ...a], { encoding: "utf8" }).trim();
    const call = async (id, method, apiPath, body) => {
      const from = posts.length;
      await ctl.onMessage({ type: "api", id, method, path: apiPath, body });
      await waitFor(() => posts.slice(from).some((m) => m.type === "apiResult" && m.id === id), 60000, `api ${id}`);
      return posts.slice(from).find((m) => m.type === "apiResult" && m.id === id);
    };
    assert.equal(ctl.workspaceFolder()?.path, folder, "the folder is the workspace");
    // the allowlist holds in the host, not only in the client
    const denied = await call("d1", "DELETE", "/v1/console/projects/x");
    assert.equal(denied.ok, false);
    let r = await ctl.computeReadiness();
    const proj0 = r.items.find((i) => i.id === "project");
    assert.equal(proj0.state, "warn", "a plain folder is offered setup");
    assert.equal(proj0.action.id, "project");
    const claude = r.items.find((i) => i.id === "claude");
    console.log(`[e2e] readiness: ${r.items.map((i) => `${i.id}=${i.state}`).join(" ")}`);
    assert.equal(claude.state, "ok", "Claude Code is installed and signed in on this machine");
    const adopted = await call("p1", "POST", "/v1/console/projects/adopt", { location: folder, title: "IDE probe" });
    assert.ok(adopted.ok, JSON.stringify(adopted.error));
    const pid = adopted.data.id;
    assert.ok((await call("p2", "PUT", `/v1/console/projects/${pid}/features`, { set: { kb: true, tasks: true, graph: true, gates: true, claude: true }, accept_dependencies: true })).ok);
    assert.ok((await call("p3", "PUT", `/v1/console/projects/${pid}/settings`, { assistant_access: "write", confirm: true })).ok);
    await ctl.onMessage({ type: "projectDone" });
    r = await ctl.computeReadiness();
    assert.equal(r.items.find((i) => i.id === "project").state, "ok", JSON.stringify(r.items.find((i) => i.id === "project")));
    await waitFor(() => ctl._attachedKey === `${ctl.sid}:${pid}`, 20000, "the chat attached to the project");
    const att = await ctl.client._request("GET", `/v1/console/projects/chat-attachment?session_id=${ctl.sid}`);
    console.log(`[e2e] chat attachment: ${JSON.stringify(att).slice(0, 120)}`);
    const headBefore = git("rev-parse", "HEAD");
    const from = posts.length;
    await ctl.onMessage({ type: "send", text: "Use your Write tool to create the file notes/vscode-probe.md in the project folder " + folder + " with the single line VSCODE-PROBE-OK. Do not run any git command and do not commit: leave that to Corvin. Then answer with the word done.", includeContext: true });
    await waitFor(() => posts.slice(from).some((m) => m.type === "event" && m.event.type === "done"), 240000, "the assistant to finish");
    assert.ok(fs.existsSync(path.join(folder, "notes", "vscode-probe.md")), "the assistant wrote the file");
    await waitFor(() => git("rev-parse", "HEAD") !== headBefore, 20000, "Corvin's commit");
    assert.match(git("log", "-1", "--format=%s"), /^project: chat/);
    assert.equal(git("status", "--porcelain").split("\n").filter((l) => l && !l.includes("mine.txt")).length, 0, "nothing but the person's own file is left uncommitted");
    console.log(`[e2e] committed by Corvin: ${git("log", "-1", "--format=%h %s")}`);
    await ctl.client._request("DELETE", `/v1/console/projects/${pid}`).catch(() => {});
  }

  await ctl.onMessage({ type: "insert", text: "# inserted by test\n" });
  assert.match(ed.document.getText(), /# inserted by test/);

  await ctl.client.deleteSession(sid);
  console.log("[e2e] chat deleted, done");
}

module.exports = { run };
