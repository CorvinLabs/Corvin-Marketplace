// Runs INSIDE a real VS Code (test/run.js, CORVIN_E2E_SUITE=chat-windows, CORVIN_E2E_CDP_PORT + PLAYWRIGHT_DIR) against the console
// CORVIN_URL names (8765 only with CORVIN_E2E_ALLOW_LIVE_CONSOLE=1). Several chats at once, and the chat page's views on their own (ADR-0024):
//
//   1. two chat windows ("New chat window"), each its own ChatController with its own new console chat, each in a VS Code window of its
//      own; a different question typed into each page's own composer and sent with its Send button; each gets its own answer, the other
//      chat and the main chat get no turn; the Windows list names both;
//   2. Knowledge and CorvinTV each in a window of their own (single view: no tab row), with the console's data;
//   3. screenshots of the separate windows (CORVIN_E2E_SHOT_DIR): cw-<n>.png;
//   4. cleanup: the chat windows close (their controllers drop their connections), their chats and the empty chat of the first connect
//      are deleted.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const cdp = require("./cdp");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitFor(pred, ms, what) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => {
      let v;
      try { v = await pred(); } catch { v = false; }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting for ${what}`));
      setTimeout(tick, 300);
    };
    tick();
  });
}
const Q = ["In one short sentence: what is a cache?", "In one short sentence: what is a message queue?"];

async function run() {
  assert.ok(process.env.CORVIN_URL, "CORVIN_URL names the console (never the default)");
  const { CorvinClient } = await import(path.join(__dirname, "..", "..", "shared", "client", "corvin-client.mjs"));
  const probe = new CorvinClient({ baseUrl: process.env.CORVIN_URL });
  await probe.login();
  const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const ctl = (await ext.activate()).controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await waitFor(() => ctl.connState === "connected" && ctl.sid, 40000, "the main chat");
  const mainSid = ctl.sid;
  const mainTurns0 = (await probe.turns(mainSid)).length;
  const made = [];
  try {
    // 1. two chat windows, each in its own VS Code window (the default place)
    // the default is embedded since 0.6.41; this suite tests windows of their own, so it chooses them, as a person would
    assert.strictEqual(vscode.workspace.getConfiguration("corvinos").get("windows.openIn"), "docked");
    await vscode.workspace.getConfiguration("corvinos").update("windows.openIn", "window", vscode.ConfigurationTarget.Global);
    const n0 = (await cdp.windows()).length;
    await vscode.commands.executeCommand("corvinos.openChatWindow");
    await vscode.commands.executeCommand("corvinos.openChatWindow");
    const wins = ctl.chatWindows.list;
    assert.strictEqual(wins.length, 2, "two chat windows");
    for (const w of wins) await waitFor(() => w.ctl.connState === "connected" && w.ctl.sid && w.ctl.conn, 40000, "a chat window connected");
    const sids = wins.map((w) => w.ctl.sid);
    made.push(...sids);
    assert.notStrictEqual(sids[0], sids[1], "each chat window has its own chat");
    assert.ok(!sids.includes(mainSid), "neither is the main chat");
    await waitFor(async () => (await cdp.windows()).length >= n0 + 2, 20000, "two new VS Code windows");
    console.log(`[chat-windows-e2e] two chat windows, own chats ${sids.join(" / ")}, VS Code windows: ${(await cdp.windows()).length}`);

    // a different question into each page's own composer, sent with its own Send button
    // a page moved into its own window reloads and connects again: the question goes in once ITS page shows its chat as connected
    for (let i = 0; i < 2; i++) {
      await waitFor(async () => {
        const r = await cdp.inWebviews("#input", (d, a) => {
          if (d.getElementById("chats").value !== a.sid || (d.getElementById("status") || {}).dataset.conn !== "connected") return false;
          const t = d.getElementById("input");
          t.value = a.q;
          t.dispatchEvent(new Event("input", { bubbles: true }));
          d.getElementById("send").click();
          return true;
        }, { sid: sids[i], q: Q[i] });
        return r.includes(true);
      }, 60000, `chat window ${i + 1}'s own page to take the question`).catch(async (e) => {
        const vals = await cdp.inWebviews("#input", (d) => `${d.getElementById("chats").value}|${(d.getElementById("status") || {}).dataset.conn}|${(d.getElementById("status") || {}).textContent}`);
        console.log(`[chat-windows-e2e] chat pages: ${JSON.stringify(vals)}; window sids: ${sids.join(",")}; main ${mainSid}`);
        throw e;
      });
    }
    for (let i = 0; i < 2; i++) {
      await waitFor(async () => (await probe.turns(sids[i])).filter((t) => t.role === "assistant").length >= 1, 180000, `the answer in chat window ${i + 1}`);
    }
    const t0 = await probe.turns(sids[0]);
    const t1 = await probe.turns(sids[1]);
    const text = (ts) => ts.map((t) => (t.parts || []).filter((p) => p.kind === "text").map((p) => p.text).join(" ")).join(" | ");
    assert.ok(text(t0).includes("cache") && !text(t0).includes("message queue?"), "chat window 1 holds only its own conversation");
    assert.ok(text(t1).includes("message queue") && !text(t1).includes("what is a cache?"), "chat window 2 holds only its own conversation");
    assert.strictEqual((await probe.turns(mainSid)).length, mainTurns0, "the main chat got no turn");
    console.log(`[chat-windows-e2e] window 1: ${text(t0).slice(0, 110)}`);
    console.log(`[chat-windows-e2e] window 2: ${text(t1).slice(0, 110)}`);
    await sleep(1500);
    const groups = ctl.windowsTree.getChildren();
    const listed = ctl.windowsTree.getChildren(groups.find((g) => g.id === "group:chats")).map((t) => t.label);
    assert.deepStrictEqual([listed[0], listed[1], listed[listed.length - 1]], ["Chat", "Side chat", "New chat window"], listed.join(","));
    assert.strictEqual(listed.length, 5, `both chat windows are listed: ${listed}`);
    console.log(`[chat-windows-e2e] Windows list, Chats: ${listed.join(" | ")}`);

    // 2. Knowledge and CorvinTV each on their own
    await vscode.commands.executeCommand("corvinos.windows.toWindow", "core:kb");
    await vscode.commands.executeCommand("corvinos.windows.toWindow", "core:video");
    const views = await waitFor(async () => {
      const r = await cdp.inWebviews("body.panel-single", (d) => `${d.body.dataset.view}|${d.defaultView.getComputedStyle(d.getElementById("tabs")).display}`);
      return r.length >= 2 ? r : false;
    }, 30000, "Knowledge and CorvinTV pages");
    assert.deepStrictEqual(views.slice().sort(), ["kb|none", "video|none"], `single views without a tab row: ${views}`);
    const kbText = await waitFor(async () => {
      const r = await cdp.inWebviews("body.panel-single", (d) => (d.body.dataset.view === "kb" ? (d.getElementById("view-kb") || {}).innerText || "" : null));
      const t = r.find((x) => typeof x === "string" && x.trim().length > 30);
      return t || false;
    }, 30000, "Knowledge content");
    console.log(`[chat-windows-e2e] Knowledge and CorvinTV in windows of their own; Knowledge: "${kbText.replace(/\s+/g, " ").slice(0, 90)}..."`);

    // 3. pictures
    if (process.env.CORVIN_E2E_SHOT_DIR) {
      fs.mkdirSync(process.env.CORVIN_E2E_SHOT_DIR, { recursive: true });
      await vscode.commands.executeCommand("notifications.clearAll").catch(() => {});
      let i = 0;
      for (const p of await cdp.windows()) {
        i++;
        await p.setViewportSize(i === 1 ? { width: 1000, height: 700 } : { width: 900, height: 700 }).catch(() => {});
        await sleep(900);
        const file = path.join(process.env.CORVIN_E2E_SHOT_DIR, `cw-${i}.png`);
        await p.screenshot({ path: file }).catch((e) => console.log(`[chat-windows-e2e] screenshot ${i}: ${e.message}`));
        console.log(`[cdp] window ${i}: ${await p.title().catch(() => "?")} -> ${file}`);
      }
    }
  } finally {
    // 4. cleanup
    for (const w of [...(ctl.chatWindows ? ctl.chatWindows.list : [])]) w.panel.dispose();
    for (const p of Object.values(ctl.viewPanels || {})) p.close();
    await sleep(1000);
    for (const sid of made) await probe.deleteSession(sid).catch(() => {});
    await waitFor(() => !ctl._creating, 10000, "no chat being created").catch(() => {});
    for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) await probe.deleteSession(s.sid).catch(() => {});
    const left = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
    console.log(`[chat-windows-e2e] cleanup: ${left.length} new chat(s) left, ${ctl.chatWindows ? ctl.chatWindows.list.length : "?"} chat window(s) open`);
    assert.strictEqual(left.length, 0, "every chat this run made is gone again");
  }
  console.log("[chat-windows-e2e] done");
}

module.exports = { run };
