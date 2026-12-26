// "Active tasks" - a Workspace row (plugin ADR-0007/ADR-0032 Workspace group) that renders every active run - chat
// turns, background tasks, A2A, ACS, workflows, the same set the Activity tab-switcher view already shows
// (tv-activity.js) - as a read-only Markdown document in the editor, on request (Corvin-Knowledge CONCEPT-0157).
// Reuses the already-allowlisted GET /v1/console/initiatives/tasks (shared/client/corvin-client.mjs API_ALLOW) - no
// new backend endpoint, no new write surface. Read-only like every task view (plugin ADR-0007 decision 2): nothing
// here cancels, resumes or writes anything; it only reads and renders. Formatting is in activeTasksFormat.js (no
// `vscode` import, so it is unit-tested under plain Node like tasks.js); this file is the extension-host wiring.
"use strict";
const vscode = require("vscode");
const { render, PATH } = require("./activeTasksFormat");

const SCHEME = "corvinos-active-tasks";
const POLL_MS = 8000;
const TITLE = "Active tasks";

/**
 * @param {import("vscode").ExtensionContext} context
 * @param {{client: any, connState: string}} ctl ChatController - only `.client` (CorvinClient) and `.connState` are read
 */
function register(context, ctl) {
  const URI = vscode.Uri.from({ scheme: SCHEME, path: "/Active Tasks.md" });
  let content = "Reading active tasks...\n";
  const changed = new vscode.EventEmitter();
  let timer = null;

  const isVisible = () => vscode.window.visibleTextEditors.some((e) => e.document.uri.toString() === URI.toString());

  async function refresh() {
    if (!ctl.client || ctl.connState !== "connected") {
      content = "Not connected to the console. Connect first (the chat's setup card), then reopen this.\n";
      changed.fire(URI);
      return;
    }
    try {
      const data = await ctl.client.api("GET", PATH);
      content = render(data, Date.now());
    } catch (e) {
      content = `Could not read the active tasks: ${e && e.message ? e.message : String(e)}\n`;
    }
    changed.fire(URI);
  }

  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (!isVisible()) return;
    timer = setTimeout(async () => { await refresh(); schedule(); }, POLL_MS);
  }

  /** Rendered in the Markdown panel, and kept fresh there until the panel shows something else. */
  async function show(keep) {
    const view = ctl.decisionView;
    await view.show({ entity: { title: TITLE }, markdown: content, keep });
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!view.panel || view.pending.entity.title !== TITLE) return;
      if (view.panel.visible) await refresh();
      if (view.panel && view.pending.entity.title === TITLE) await show(true);
    }, POLL_MS);
  }

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      onDidChange: changed.event,
      provideTextDocumentContent: () => content,
    }),
    vscode.window.onDidChangeVisibleTextEditors(() => schedule()),
    vscode.commands.registerCommand("corvinos.activeTasks.open", async () => {
      await refresh();
      if (ctl.opener && ctl.opener.rendered()) { await show(false); return; }
      const doc = await vscode.workspace.openTextDocument(URI);
      await vscode.window.showTextDocument(doc, { preview: false });
      schedule();
    }),
    { dispose: () => clearTimeout(timer) },
  );
}

module.exports = { register, SCHEME };
