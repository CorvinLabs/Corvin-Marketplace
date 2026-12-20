// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=side-chat) against the console CORVIN_URL names (8765 only with
// CORVIN_E2E_ALLOW_LIVE_CONSOLE=1, tests/live-console.cjs). The side chat (CONCEPT-0150, T-0654; minimal T-0655/T-0656), end to end:
//
//   1. two main chats of its own; the side chat view follows the open one and creates NO side session before the first question;
//   2. a question typed into the side chat's page and sent with its Send button (real DOM events in the real webview, test/cdp.js) is
//      answered by the console in the main chat's side session (kind "side", parent_sid = that main chat); the main chat gets no turn;
//   3. "Pin to board" and "Add note" store two cards on the side session's board (GET /board);
//   4. a fresh controller (what an extension-host restart leaves) shows the same question, answer and cards again;
//   5. switching to the other main chat shows an empty side chat and creates nothing; switching back brings the history back;
//   6. while the main chat answers, "To agent (btw)" on a card opens the preview; only "Send to agent" sends - the console's answer is
//      shown (injected / queued; no_active_stream if the answer finished first, said honestly).
// With CORVIN_E2E_SHOT_DIR + CORVIN_E2E_CDP_PORT it saves screenshots of the side chat, its board and the btw preview.
// Cleanup: both main chats are deleted (their side chat goes with them) and so is the empty chat the extension's first connect made.
"use strict";
const vscode = require("vscode");
const path = require("path");
const assert = require("assert");
const cdp = require("./cdp");

const shots = !!process.env.CORVIN_E2E_SHOT_DIR;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitFor(pred, ms, what) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => {
      let v;
      try { v = await pred(); } catch { v = false; }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting for ${what}`));
      setTimeout(tick, 200);
    };
    tick();
  });
}

const QUESTION = "In one short sentence: why ask a side question while an agent is working on the main task?";

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid && ctl.conn, 40000, "a connected chat");
  const side = ctl.sideChat;
  assert.ok(side, "the side chat controller exists");
  const posts = [];
  const realPost = side.post.bind(side);
  side.post = (m) => { posts.push(m); realPost(m); };
  const mine = [];
  try {
    // 1. two main chats of this run; the side view follows the open one and creates nothing yet
    await ctl.newChat();
    const A = ctl.sid;
    mine.push(A);
    await probe.renameSession(A, "Cache design (E2E)");
    ctl.sessions = await ctl.client.listSessions();
    ctl.postState();
    await vscode.commands.executeCommand("corvinos.sideChat.focus");
    await waitFor(() => side.view, 20000, "the side chat view");
    await waitFor(() => side.main && side.main.sid === A, 10000, "the side chat bound to chat A");
    assert.strictEqual(side.sideSid, null, "no side session before the first question");
    assert.ok(!(await probe.listSessions({ includeSide: true })).some((s) => s.parent_sid === A), "the console holds no side chat for A yet");
    const types = (await probe.listSessions()).map((s) => s.kind || "main");
    assert.ok(types.every((k) => k === "main"), "the chat list shows main chats only");
    console.log(`[side-e2e] main chat A ${A}: side view bound, no side session yet`);

    // 2. a question through the page's own composer and Send button
    await cdp.inWebview("#side-input", (d, q) => {
      const i = d.getElementById("side-input");
      i.value = q;
      i.dispatchEvent(new Event("input", { bubbles: true }));
      d.getElementById("side-send").click();
      return true;
    }, QUESTION);
    await waitFor(() => posts.some((m) => m.type === "event" && m.event && m.event.type === "done"), 180000, "the side answer");
    const sideSid = side.sideSid;
    assert.ok(sideSid, "the side session exists now");
    const sess = (await probe.listSessions({ includeSide: true })).find((s) => s.sid === sideSid);
    assert.deepStrictEqual([sess.kind, sess.parent_sid], ["side", A], "kind side, parent_sid = chat A");
    const sideTurns = await probe.turns(sideSid);
    assert.deepStrictEqual(sideTurns.map((t) => t.role), ["user", "assistant"], "the question and its answer are in the side session");
    assert.ok(JSON.stringify(sideTurns[0]).includes("side question"), "the side session holds the question");
    assert.strictEqual((await probe.turns(A)).length, 0, "the main chat received no turn");
    const answer = sideTurns[1].parts.filter((p) => p.kind === "text").map((p) => p.text).join(" ");
    console.log(`[side-e2e] answered in side session ${sideSid} (parent ${A}); main chat A has 0 turns. Answer: ${answer.slice(0, 120)}`);

    // 3. pin the answer, add a note: two cards on the side session's board
    await cdp.inWebview(".side-pin", (d) => { d.querySelector(".side-pin").click(); return true; });
    await waitFor(async () => (await probe.getBoard(sideSid)).cards.length === 1, 15000, "the pinned answer on the board");
    await cdp.inWebview("#side-note", (d) => {
      const n = d.getElementById("side-note");
      n.value = "Idea: measure the cache hit rate before moving it";
      d.getElementById("side-note-add").click();
      return true;
    });
    await waitFor(async () => (await probe.getBoard(sideSid)).cards.length === 2, 15000, "the note on the board");
    const board = await probe.getBoard(sideSid);
    assert.deepStrictEqual(board.cards.map((c) => c.kind), ["message", "note"]);
    assert.strictEqual(board.cards[0].ref, "turn:2", "the pinned card names the answer's turn");
    console.log("[side-e2e] board: the answer (message card) and a note (note card)");

    if (shots) {
      const page = await cdp.workbench();
      await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
      await vscode.commands.executeCommand("notifications.clearAll").catch(() => {});
      await vscode.commands.executeCommand("workbench.action.maximizeAuxiliaryBar").catch(() => {});
      await vscode.commands.executeCommand("corvinos.sideChat.focus");
      await sleep(800);
      await cdp.inWebview("#side-board-toggle", (d) => { if (!d.getElementById("side-board").hidden) d.getElementById("side-board-toggle").click(); return true; });
      await cdp.shot("corvin-side-chat-with-messages.png");
      await cdp.inWebview("#side-board-toggle", (d) => { if (d.getElementById("side-board").hidden) d.getElementById("side-board-toggle").click(); return true; });
      await cdp.shot("corvin-side-chat-idea-board-with-pinned-cards.png");
    }

    // 4. what a restart leaves: a fresh controller with only the console's record shows the same conversation and cards
    const { SideChatController } = require(path.join(ext.extensionPath, "src", "sideChat.js"));
    const seen = [];
    const fresh = new SideChatController({ context: { extensionPath: ext.extensionPath }, getClient: () => ctl.client, loadClient: () => import(path.join(ext.extensionPath, "lib", "corvin-client.mjs")) });
    fresh.resolveWebviewView({ webview: { set html(_v) {}, set options(_v) {}, onDidReceiveMessage() {}, postMessage: (m) => { seen.push(m); return Promise.resolve(true); } }, onDidDispose() {} });
    fresh.setMain({ sid: A, title: "Cache design (E2E)", running: false });
    await waitFor(() => seen.some((m) => m.type === "history" && m.turns.length === 2), 20000, "the history after a restart");
    await waitFor(() => seen.some((m) => m.type === "board" && m.board.cards.length === 2), 20000, "the board after a restart");
    fresh.dispose();
    console.log("[side-e2e] a fresh controller (restart) shows the question, the answer and both cards again");

    // 5. switch to another main chat and back
    await ctl.newChat();
    const B = ctl.sid;
    mine.push(B);
    await waitFor(() => side.main && side.main.sid === B, 10000, "the side chat bound to chat B");
    await sleep(800);
    assert.strictEqual(side.sideSid, null, "chat B has no side chat");
    assert.ok(!(await probe.listSessions({ includeSide: true })).some((s) => s.parent_sid === B), "switching created no side chat for B");
    posts.length = 0;
    await ctl.openChat(A);
    await waitFor(() => side.sideSid === sideSid, 15000, "chat A's side chat again");
    await waitFor(() => posts.some((m) => m.type === "history" && m.turns.length === 2), 15000, "chat A's side history again");
    console.log("[side-e2e] switching to chat B shows an empty side chat and creates none; back on A its history returns");

    // 6. btw: only while the main chat answers, only through the preview and its explicit Send
    await waitFor(() => ctl.conn && ctl.conn.connected, 20000, "chat A connected");
    assert.ok(ctl.conn.send("Write the numbers from 1 to 400, each on its own line, with no other text, then write the word done."), "the main chat started an answer");
    ctl.publishMain();
    await waitFor(() => side.main && side.main.running, 60000, "the side chat seeing the main chat answer");
    const opened = await cdp.inWebview(".side-card-btw", (d) => {
      d.querySelectorAll(".side-card-btw")[1].click();
      return { visible: !d.getElementById("side-preview").hidden, text: d.getElementById("side-preview-text").value, send: !d.getElementById("side-preview-send").disabled };
    });
    assert.ok(opened.visible && opened.send, `the preview is open and Send is enabled while the main chat answers: ${JSON.stringify(opened)}`);
    assert.ok(opened.text.includes("cache hit rate"), "the preview holds the card's exact text");
    assert.ok(!posts.some((m) => m.type === "btwResult"), "nothing was sent by opening the preview");
    if (shots) await cdp.shot("corvin-side-chat-btw-preview-to-running-agent.png");
    const t0 = Date.now();
    const clicked = await cdp.inWebview("#side-preview-send", (d) => {
      const b = d.getElementById("side-preview-send");
      if (b.disabled) return "disabled";
      b.click();
      return "sent";
    });
    if (clicked === "disabled") {
      // the main answer finished between the preview and the click: the page disabled "Send to agent" by itself, nothing was sent
      assert.ok(!side.main.running, "Send to agent is disabled only when the main chat is not answering");
      assert.ok(!posts.some((m) => m.type === "btwResult"), "nothing was sent");
      throw new Error("the main answer finished before Send to agent could be clicked (the button disabled itself correctly) - rerun");
    }
    // the console checks the note (acceptable-use gate, flow guard) before it writes it into the running answer: that can take a while
    const res = await waitFor(() => posts.find((m) => m.type === "btwResult"), 120000, "the console's answer to the note");
    console.log(`[side-e2e] btw from the side chat -> main chat: ${res.status}${res.reason ? ` (${res.reason})` : ""} after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    assert.ok(["injected", "queued", "no_active_stream"].includes(res.status), `a known outcome: ${JSON.stringify(res)}`);
    const mainEvents = [];
    const realCtlPost = ctl.post.bind(ctl);
    ctl.post = (m) => { if (m.type === "event" && m.event) mainEvents.push(m.event.type); realCtlPost(m); };
    try {
      await waitFor(() => !ctl.conn.busy, 300000, "the main answer to finish");
    } catch (e) {
      const counts = {};
      for (const t of mainEvents) counts[t] = (counts[t] || 0) + 1;
      console.log(`[side-e2e] main chat events after the note: ${JSON.stringify(counts)}; last: ${mainEvents.slice(-8).join(",")}`);
      console.log(`[side-e2e] main chat record now: ${JSON.stringify((await probe.turns(A)).map((t) => [t.role, !!t.btw, t.btw_status || ""]))}`);
      throw e;
    } finally { ctl.post = realCtlPost; }
    await sleep(1500);
    const mainTurns = await probe.turns(A);
    const btwTurn = mainTurns.find((t) => t.btw);
    if (res.status === "injected" || res.status === "queued") assert.ok(btwTurn, "the main chat records the note as a btw turn");
    console.log(`[side-e2e] main chat A: ${mainTurns.length} turns, btw turn ${btwTurn ? `recorded (${btwTurn.btw_status})` : "none"}`);
    if (shots) {
      await vscode.commands.executeCommand("notifications.clearAll").catch(() => {});
      await cdp.shot("corvin-side-chat-after-btw.png");
    }
  } finally {
    side.post = realPost;
    for (const sid of mine) await probe.deleteSession(sid).catch((e) => console.log(`[side-e2e] cleanup ${sid}: ${e.message}`));
    await waitFor(() => !ctl._creating, 10000, "no chat being created").catch(() => {});
    await sleep(1500);
    const left = (await probe.listSessions({ includeSide: true })).filter((s) => !before.has(s.sid));
    for (const s of left) {
      if ((s.turn_count ?? 0) === 0 || mine.includes(s.parent_sid)) await probe.deleteSession(s.sid).catch(() => {});
      else console.log(`[side-e2e] left alone (not made by this run): ${s.sid}`);
    }
    const after = (await probe.listSessions({ includeSide: true })).filter((s) => !before.has(s.sid));
    console.log(`[side-e2e] cleanup: ${after.length} chat(s) of this run left`);
    assert.strictEqual(after.length, 0, "every chat this run made is gone again");
  }
  console.log("[side-e2e] done");
}

module.exports = { run };
