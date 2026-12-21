// The person's side of autonomous IDE control (ADR-2369, T-0672/T-0675): arming, Stop, the status-bar item, the chat's band, the log.
//
// Arming is a person's act: the command `corvinos.autonomy.arm` (status bar, command palette) - never a message from the chat page (it
// renders Corvin's own text, so it may only STOP), never `command.run` (which refuses every `corvinos.*` command). While armed a highlighted
// status-bar item shows the level and the time left and stops it on one click; the chat shows a band with a Stop button; every action taken
// without a question is written to the output channel "CorvinOS autonomous actions" (action, target, outcome - never a value).
"use strict";
const vscode = require("vscode");
const { Autonomy, DURATIONS_MIN } = require("./autonomy");

const LABEL = { fill: "fill fields", press: "fill fields and press safe buttons" };
const mmss = (ms) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/** deps: { context, ctl (the main ChatController), cfg() } -> the Autonomy instance IdeControl consults. */
function wireAutonomy({ context, ctl, cfg }) {
  const out = vscode.window.createOutputChannel ? vscode.window.createOutputChannel("CorvinOS autonomous actions") : null;
  const autonomy = new Autonomy({
    level: () => cfg().get("ide.autonomy") || "off",
    report: (msg) => {
      const sent = !!(ctl.conn && typeof ctl.conn.ideAutonomy === "function" && ctl.conn.ideAutonomy(msg));
      if (out) out.appendLine(`${new Date().toISOString()} ${msg.event} (${msg.level}${msg.minutes ? `, ${msg.minutes} min` : ""}${msg.reason ? `, ${msg.reason}` : ""})${sent ? "" : " - not recorded by the console (not connected)"}`);
    },
    onLog: (e) => { if (out) out.appendLine(`${e.at} ${e.mode === "refused" ? "REFUSED" : "done without a question"} ${e.action} [${e.target}] ${e.outcome}`); },
  });

  // created only once a level is chosen: with the default "off" there is nothing to show
  let item = null;
  const ensureItem = () => {
    if (!item) {
      item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
      item.name = "CorvinOS autonomous control";
      context.subscriptions.push(item);
    }
    return item;
  };
  let tick = null;
  const paint = () => {
    const s = autonomy.state();
    if (!s.armed && s.level === "off" && !item) { if (typeof ctl.post === "function") ctl.post({ type: "autonomy", ...s }); return; }
    ensureItem();
    if (typeof vscode.commands.executeCommand === "function") Promise.resolve(vscode.commands.executeCommand("setContext", "corvinos.autonomy.armed", !!s.armed)).catch(() => {});
    if (s.armed) {
      if (ctl.sid && s.chatKey !== ctl.sid) { autonomy.disarm("chat_switch"); return; }      // it was armed for another chat
      item.text = `$(zap) Corvin autonomous: ${s.level} ${mmss(s.remainingMs)} - Stop`;
      item.tooltip = `Corvin operates VS Code without asking you each time (${LABEL[s.level]}), for this chat, ${mmss(s.remainingMs)} left. `
        + "Never: sending the chat, rating, consenting or installing, terminal or VS Code commands, sensitive fields, file edits. Click to stop now.";
      item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
      item.command = "corvinos.autonomy.stop";
      item.show();
      if (!tick) tick = setInterval(paint, 1000);
    } else {
      if (tick) { clearInterval(tick); tick = null; }
      if (s.level === "off") { item.hide(); } else {
        item.text = `$(shield) Arm Corvin (${s.level})`;
        item.tooltip = `Autonomous control is allowed at the level "${s.level}" (${LABEL[s.level]}) but not armed: click to arm it for this chat and a time you choose.`;
        item.backgroundColor = undefined;
        item.command = "corvinos.autonomy.arm";
        item.show();
      }
    }
    if (typeof ctl.post === "function") ctl.post({ type: "autonomy", ...s, levelText: s.armed ? LABEL[s.level] : "" });
  };
  ctl.autonomyPost = paint;                         // the chat page asks again when it (re)loads

  context.subscriptions.push(
    ...(out ? [out] : []),
    autonomy.onChange(paint),
    vscode.commands.registerCommand("corvinos.autonomy.arm", async (minutes) => {
      try {
        if (autonomy.setting() === "off") {
          // the command answers at once; the notification's button acts whenever the person clicks it
          Promise.resolve(vscode.window.showInformationMessage("Autonomous control is off. Choose a level first in Settings > CorvinOS > Autonomy.", "Open the setting"))
            .then((pick) => { if (pick) vscode.commands.executeCommand("workbench.action.openSettings", "corvinos.ide.autonomy"); }).catch(() => {});
          return null;
        }
        // only while connected: arming must reach the console's audit chain (review 2026-12-21 finding 6 - no unrecorded arming)
        if (!(ctl.conn && ctl.connState === "connected")) {
          vscode.window.showWarningMessage("Connect the chat to CorvinOS first: arming autonomous control is recorded by the console.");
          return null;
        }
        if ((cfg().get("ide.control") || "view") !== "ask") {
          vscode.window.showWarningMessage('Autonomous control needs "CorvinOS > Ide: Control" set to "ask" - it only removes the questions that setting asks.');
          return null;
        }
        let m = Number.isInteger(minutes) ? minutes : null;
        if (m === null) {
          const choice = await vscode.window.showQuickPick(DURATIONS_MIN.map((n) => ({ label: n < 60 ? `${n} minutes` : `${n / 60} hour${n > 60 ? "s" : ""}`, n })),
            { title: `Arm Corvin's autonomous control (${LABEL[autonomy.setting()]}) for this chat`, placeHolder: "For how long?" });
          if (!choice) return null;
          m = choice.n;
        }
        return autonomy.arm(ctl.sid, m);
      } catch (e) { vscode.window.showErrorMessage(e.message); return null; }
    }),
    vscode.commands.registerCommand("corvinos.autonomy.stop", () => autonomy.disarm("stop")),
    vscode.commands.registerCommand("corvinos.autonomy.showLog", () => { if (out) out.show(true); }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("corvinos.ide.autonomy") || e.affectsConfiguration("corvinos.ide.control")) { autonomy.disarm("setting"); paint(); }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust ? vscode.workspace.onDidGrantWorkspaceTrust(paint) : { dispose() {} },
    { dispose: () => { autonomy.disarm("restart"); if (tick) clearInterval(tick); } },
  );
  paint();
  return autonomy;
}

module.exports = { wireAutonomy };
