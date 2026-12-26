// The "Running" side bar section under "Side chat": every active task and agent run as cards (runningHtml.js), with the
// files each one touches and a way to watch its chat. Changes nothing; it polls only while the section is visible.
"use strict";
const vscode = require("vscode");
const crypto = require("crypto");
const path = require("path");
const { execFile } = require("child_process");
const { board, page, esc, finishedRuns } = require("./runningHtml");

// Finished runs too (the board groups by status); 200 so that commits, which the board leaves out, cannot crowd out the chats.
const PATH = "/v1/console/initiatives/tasks?finished_limit=200";

const VIEW_ID = "corvinos.running";
const HEAD_SCHEME = "corvinos-head";
const POLL_MS = 5000;

/** The file as of the last commit, or null when it is not tracked by git. */
function headOf(file) {
  return new Promise((resolve) => {
    execFile("git", ["-C", path.dirname(file), "show", `HEAD:./${path.basename(file)}`], { maxBuffer: 16 * 1024 * 1024 },
      (err, out) => resolve(err ? null : out));
  });
}

/**
 * @param {{client: any, connState: string, openChat: Function, showChat: Function}} ctl ChatController
 */
function register(context, ctl) {
  let view = null;
  let timer = null;
  let busy = false;
  let files = new Set();      // only what the last answer named can be opened from the page
  let chats = new Set();
  let kbPages = new Set();
  const heads = new Map();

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
        files = new Set(runs.flatMap((r) => (r.files && r.files.items) || []).map((f) => f.path));
        chats = new Set([...runs, ...finishedRuns(data)].map((r) => r.chat_sid).filter(Boolean));
        kbPages = new Set(runs.flatMap((r) => r.kb || []).flatMap((k) => [k.path, k.epic_path]).filter(Boolean));
        html = board(data, Date.now());
      }
    } catch (e) {
      html = `<p class="empty">Could not read the running tasks: ${esc(e && e.message ? e.message : e)}</p>`;
    } finally {
      busy = false;
    }
    if (view) view.webview.postMessage({ html });
  }

  async function openFile(file) {
    if (!files.has(file)) return;
    try {
      await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
    } catch {
      vscode.window.showWarningMessage(`CorvinOS: ${file} cannot be opened on this computer.`);
    }
  }

  async function openDiff(file) {
    if (!files.has(file)) return;
    const head = await headOf(file);
    if (head === null) return openFile(file);      // new or outside git: there is nothing to compare with
    const left = vscode.Uri.from({ scheme: HEAD_SCHEME, path: file });
    heads.set(left.path, head);
    await vscode.commands.executeCommand("vscode.diff", left, vscode.Uri.file(file), `${path.basename(file)} (last commit ↔ now)`);
  }

  /** A KB task or epic, rendered to be read. */
  async function openKb(file) {
    if (!kbPages.has(file)) return;
    try {
      await vscode.commands.executeCommand("markdown.showPreview", vscode.Uri.file(file));
    } catch {
      vscode.window.showWarningMessage(`CorvinOS: ${file} cannot be opened on this computer.`);
    }
  }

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

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(HEAD_SCHEME, { provideTextDocumentContent: (uri) => heads.get(uri.path) ?? "" }),
    vscode.window.registerWebviewViewProvider(VIEW_ID, {
      resolveWebviewView(v) {
        view = v;
        v.webview.options = { enableScripts: true, localResourceRoots: [] };
        v.webview.onDidReceiveMessage((m) => {
          if (m === "ready") tick();
          else if (m === "open") vscode.commands.executeCommand("corvinos.activeTasks.open");
          else if (m && m.file) openFile(m.file);
          else if (m && m.diff) openDiff(m.diff);
          else if (m && m.watch) watch(m.watch);
          else if (m && m.kb) openKb(m.kb);
        });
        v.onDidChangeVisibility(() => tick());
        v.onDidDispose(() => { view = null; clearTimeout(timer); });
        v.webview.html = page(crypto.randomBytes(16).toString("hex"));
      },
    }),
    vscode.commands.registerCommand("corvinos.running.refresh", () => refresh()),
    { dispose: () => clearTimeout(timer) },
  );
}

module.exports = { register, VIEW_ID };
