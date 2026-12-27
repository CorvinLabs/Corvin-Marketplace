// The "Running" side bar section under "Side chat": every active task and agent run as cards (runningHtml.js), with the
// files each one touches and a way to watch its chat. Changes nothing; it polls only while the section is visible.
"use strict";
const vscode = require("vscode");
const crypto = require("crypto");
const { board, page, esc, finishedRuns } = require("./runningHtml");

// Finished runs too (the board groups by status); 200 so that commits, which the board leaves out, cannot crowd out the chats.
const PATH = "/v1/console/initiatives/tasks?finished_limit=200";

const VIEW_ID = "corvinos.running";
const POLL_MS = 5000;

/**
 * @param {{client: any, connState: string, openChat: Function, showChat: Function}} ctl ChatController
 */
function register(context, ctl) {
  let view = null;
  let timer = null;
  let busy = false;
  const files = new Set();      // what the console named: only that can be opened from the page
  let chats = new Set();

  async function refresh() {
    if (busy || !view) return;
    busy = true;
    let html;
    try {
      if (!ctl.client || ctl.connState !== "connected") {
        html = `<p class="empty">Not connected to the console.</p>`;
      } else {
        const data = await ctl.client.api("GET", PATH);
        const runs = (data && Array.isArray(data.active) ? data.active : []).filter(Boolean);
        // kept while the window lives: a page drawn before the last answer still shows the older ones
        const named = [...runs.flatMap((r) => (r.files && r.files.items) || []).map((f) => f.path),
          ...runs.flatMap((r) => r.kb || []).flatMap((k) => [k.path, k.epic_path])].filter(Boolean);
        for (const f of named) files.add(f);
        ctl.opener.learn(named);
        chats = new Set([...runs, ...finishedRuns(data)].map((r) => r.chat_sid).filter(Boolean));
        html = board(data, Date.now());
      }
    } catch (e) {
      html = `<p class="empty">Could not read the running tasks: ${esc(e && e.message ? e.message : e)}</p>`;
    } finally {
      busy = false;
    }
    if (view) view.webview.postMessage({ html });
  }

  /** Only what the console named may be opened from the page; a click always shows something or says why not. */
  async function follow(file, how) {
    if (!files.has(file)) { vscode.window.showWarningMessage(`CorvinOS: ${file} is not part of a listed run any more.`); return; }
    try { await how(); } catch (e) { vscode.window.showWarningMessage(`CorvinOS: ${file} could not be opened: ${e && e.message ? e.message : e}`); }
  }
  const openFile = (file) => follow(file, () => ctl.openAt(file, 1, 1));
  const openDiff = (file, since) => follow(file, () => ctl.opener.diff(file, Number(since) || 0));

  async function watch(sid) {
    if (!chats.has(sid)) return;
    try {
      await ctl.showChat();
      await ctl.openChat(sid);
    } catch (e) {
      vscode.window.showWarningMessage(`CorvinOS: could not open that chat: ${e && e.message ? e.message : e}`);
    }
  }

  async function tick() {
    clearTimeout(timer);
    if (!view || !view.visible) return;
    await refresh();
    clearTimeout(timer);
    if (view && view.visible) timer = setTimeout(tick, POLL_MS);
  }

  const watchers = new Set();
  const told = (v) => { for (const fn of watchers) fn(v); };
  // for welcome.js: is the section on screen, and tell it when that changes
  ctl.runningView = {
    visible: () => !!view && view.visible,
    onVisibility: (fn) => { watchers.add(fn); return { dispose: () => watchers.delete(fn) }; },
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, {
      resolveWebviewView(v) {
        view = v;
        v.webview.options = { enableScripts: true, localResourceRoots: [] };
        v.webview.onDidReceiveMessage((m) => {
          if (m === "ready") tick();
          else if (m === "open") vscode.commands.executeCommand("corvinos.activeTasks.open");
          else if (m && m.file) openFile(m.file);
          else if (m && m.diff) openDiff(m.diff, m.since);
          else if (m && m.watch) watch(m.watch);
          else if (m && m.kb) openFile(m.kb);
        });
        v.onDidChangeVisibility(() => { told(v.visible); tick(); });
        v.onDidDispose(() => { view = null; clearTimeout(timer); });
        told(v.visible);
        v.webview.html = page(crypto.randomBytes(16).toString("hex"));
      },
    }),
    vscode.commands.registerCommand("corvinos.running.refresh", () => refresh()),
    { dispose: () => clearTimeout(timer) },
  );
}

module.exports = { register, VIEW_ID };
