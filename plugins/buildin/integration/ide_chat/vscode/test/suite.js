// Runs INSIDE a real VS Code: activates the extension, opens the chat view and
// drives the host against the running CorvinOS console. Started by test/run.js.
"use strict";
const vscode = require("vscode");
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
  const probe = new CorvinClient({ baseUrl: "http://127.0.0.1:8765" });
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

  await ctl.onMessage({ type: "insert", text: "# inserted by test\n" });
  assert.match(ed.document.getText(), /# inserted by test/);

  await ctl.client.deleteSession(sid);
  console.log("[e2e] chat deleted, done");
}

module.exports = { run };
