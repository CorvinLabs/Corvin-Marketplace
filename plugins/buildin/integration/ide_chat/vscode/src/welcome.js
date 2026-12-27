// What a person sees right after installing: the CorvinOS side bar (Windows, Running, Side chat, Chat) and a fresh chat
// large in the editor, ready to type. And "Running" opens itself while a task runs - unless the person closed it.
"use strict";
const vscode = require("vscode");

const KEY_PENDING = "corvinos.welcome.pending";
const KEY_SEEN = "corvinos.welcome.seen";
const KEY_CLOSED = "corvinos.running.closedByPerson";
const PATH = "/v1/console/initiatives/tasks?finished_limit=0";
const POLL_MS = 10_000;

const run = async (id, arg) => { try { await vscode.commands.executeCommand(id, arg); } catch { /* not in this VS Code */ } };

/** Call at activation. Only a NEW installation (no state of this extension yet) gets the welcome; an update never. */
function arm(context, ctl) {
  const state = context.globalState;
  if (!state || state.get(KEY_SEEN)) return;
  const fresh = state.get(KEY_PENDING) === true || (state.keys?.() ?? ["unknown"]).length === 0;
  if (!fresh) { state.update(KEY_SEEN, true); return; }
  state.update(KEY_PENDING, true);                 // kept across restarts until the console was there once
  ctl.welcomeOnce = () => show(context, ctl);
}

/** The first time the chat is connected. */
async function show(context, ctl) {
  ctl.welcomeOnce = null;
  if (context.globalState.get(KEY_SEEN)) return;
  await context.globalState.update(KEY_SEEN, true);
  await context.globalState.update(KEY_PENDING, undefined);
  await run("workbench.view.extension.corvinos");
  await run("workbench.action.closeAuxiliaryBar");      // VS Code's own chat there would take the width
  await ctl.chatWindows.open({ float: false });          // a chat of its own: the one in the side bar stays usable
}

/**
 * Opens the Running section (without taking the keyboard) when a task runs and the CorvinOS side bar is on screen. A
 * section the person closed stays closed until they open it again.
 */
function autoOpenRunning(context, ctl) {
  const running = ctl.runningView;                    // runningView.js
  const sideBarShown = () => [...(ctl.surfaces ?? [])].some((s) => s.visible && s.viewType === "corvinos.chat");
  const seen = running?.onVisibility((visible) => {
    if (visible) { context.globalState.update(KEY_CLOSED, undefined); return; }
    // hidden while the chat of the same side bar stays on screen: the person closed this section, not the side bar
    setTimeout(() => { if (sideBarShown()) context.globalState.update(KEY_CLOSED, true); }, 300);
  });
  let had = false;
  const tick = async () => {
    try {
      if (!ctl.client || ctl.connState !== "connected") return;
      const data = await ctl.client.api("GET", PATH);
      const has = Array.isArray(data?.active) && data.active.length > 0;
      // once per start of work: a section closed by VS Code for room is not reopened on every look
      if (has && !had) {
        if (context.globalState.get(KEY_CLOSED) || running?.visible() || !sideBarShown()) { had = has; return; }
        await run("corvinos.running.open", { preserveFocus: true });
      }
      had = has;
    } catch { /* the next look */ }
  };
  const timer = setInterval(tick, POLL_MS);
  timer.unref?.();
  return { dispose: () => { clearInterval(timer); seen?.dispose(); } };
}

module.exports = { arm, show, autoOpenRunning, KEY_PENDING, KEY_SEEN, KEY_CLOSED };
