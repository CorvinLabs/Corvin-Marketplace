// The console's slash commands, as the IDE chat offers them. This is the console's own "honest"
// palette (web-next/src/components/chat/SlashCommandPalette.tsx): every entry acts. Most are
// answered by the console; /new and /stop (aliases /cancel, /halt) are performed by this view,
// exactly like the console's composer. tests/slash-palette.test.mjs pins this list against that file.
(function (root) {
  "use strict";
  const COMMANDS = [
    { cmd: "/help", args: "", desc: "List available console commands" },
    { cmd: "/stop", args: "", desc: "Abort the running task (aliases: /cancel, /halt)" },
    { cmd: "/new", args: "", desc: "Start a new chat (the current one keeps its history)" },
    { cmd: "/resume", args: "<task_id>", desc: "Scope this chat to a task and restore its saved context" },
    { cmd: "/use-engine tiered_delegation", args: "<task>", desc: "Parallel three-gate delegation (needs Worker Engine = tde)" },
    { cmd: "/use-engine acs", args: "<task>", desc: "Force ACS manager/worker fan-out" },
    { cmd: "/use-engine claude_code", args: "<task>", desc: "Force the sequential OS engine" },
    { cmd: "/delegate", args: "<task>", desc: "Force ACS delegation for this turn" },
    { cmd: "/engine-auto", args: "<task>", desc: "Explicit auto-detection (normal behavior)" },
    { cmd: "/debug-engine", args: "<task>", desc: "Show engine-selection signals for this turn" },
    { cmd: "/create task", args: '[name="..."]', desc: "Create an ATS task" },
    { cmd: "/erase", args: "user uid=<id>", desc: "GDPR Art. 17 erasure; asks you to confirm first" },
    { cmd: "/audit", args: "[last <n>]", desc: "Show the most recent audit events" },
    { cmd: "/engine", args: "", desc: "Show the configured engine" },
    { cmd: "/quota", args: "", desc: "Check your message quota" },
    { cmd: "/model", args: "opus|sonnet|haiku [once] | auto", desc: "Pin the model of this chat, or route automatically again" },
    { cmd: "/btw", args: "<text>", desc: "Inject a note into the running answer" },
    { cmd: "/whoami", args: "", desc: "Show your identity and role" },
    { cmd: "/role", args: "", desc: "Show your current role" },
    { cmd: "/federation", args: "[capability]", desc: "List local agents and the agents your A2A peers advertise" },
    { cmd: "/plugin-builder", args: "[status|cancel]", desc: "Interview-driven plugin design" },
  ];

  /** Commands whose first typed words prefix the command's words; only while a command is being typed. */
  function match(input) {
    if (typeof input !== "string" || !input.startsWith("/") || input.includes("\n")) return [];
    const q = input.toLowerCase().trimStart();
    const qParts = q.split(/\s+/);
    const hits = COMMANDS.filter(({ cmd }) => {
      if (cmd.startsWith(q)) return true;
      const cParts = cmd.split(/\s+/);
      if (qParts.length > cParts.length + 3) return false;
      return qParts.every((tok, i) => i < cParts.length && cParts[i].startsWith(tok));
    });
    // A command typed in full comes first (/engine before /engine-auto).
    return hits.sort((a, b) => Number(b.cmd === q.trim()) - Number(a.cmd === q.trim()));
  }

  /** True when the text is, or starts with, a complete listed command: Enter then sends it instead of completing. */
  function isComplete(input) {
    const t = String(input || "").trimEnd().toLowerCase();
    return COMMANDS.some(({ cmd }) => t === cmd || t.startsWith(`${cmd} `));
  }

  /** What the view does itself. Everything else goes to the console as typed. */
  const LOCAL = { "/new": "newChat", "/stop": "cancel", "/cancel": "cancel", "/halt": "cancel" };
  function localAction(text) {
    const t = String(text || "").trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(LOCAL, t) ? LOCAL[t] : null;
  }

  root.CorvinSlash = { COMMANDS, match, localAction, isComplete };
})(typeof window !== "undefined" ? window : globalThis);
