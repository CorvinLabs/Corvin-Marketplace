# ADR-0006 — The first-run journey: one press is one decision, and a ready project says what to do next

**Status:** accepted (2026-12-17) · plugin `integration/ide_chat` 0.6.1 · amends ADR-0003 (Claude Code first, projects) · core side unchanged:
ADR-2265 (every install owns its knowledge base), ADR-2315 (projects), ADR-2318 (the template plugin is a standard plugin)

## Context

**Conceptual level.** A new person should reach "my first Corvin project is running" without being asked the same thing twice. The
measured 0.6.0 journey asked a modal question after a button press that already named its action ("Install Claude Code?" after pressing
*Install Claude Code*; "Let Corvin edit files?" after pressing *Allow edits*) and, when a project was ready, left the chat empty with
no hint of what to do. A question belongs where a press cannot carry the consent: destructive or surprising steps.

**Structural level.** The consent that matters is unchanged and lives in the console: `assistant_access: write` still needs
`confirm: true` in the request, and only the person's press sends it. The two hosts (VS Code, JetBrains) share one webview; the install
plan and its dialog stay a pinned contract between them (`installDialog`, `tests/print-plans.mjs`), so this ADR does not touch them.

**Implementation level.** VS Code host `vscode/src/extension.js` (`fix("claude_install")`, `fix("allow_write")`, `openFolder`); shared
view `shared/webview/{onboard.js,onboard-model.js,chat.html,chat.css}`.

## Decision

1. **No modal after an explicit press** for steps that are named by the button and are reversible: installing Claude Code (the row
   carries the exact installer command) and allowing edits (the row says what it allows). The console's own `confirm: true` is still
   sent, and only by that press.
2. **Modals stay** where the press cannot carry the consent: deleting a chat, making room in a full chat list by deleting the oldest,
   moving the person's own `docs/` folder, and the manual CorvinOS install/repair dialog (a pinned two-host contract with a real choice,
   *with or without Claude Code*; the automatic setup of a fresh install already asks nothing).
3. **A ready project says what to do next.** A connected chat with no message in a project that is fully set up shows three one-click
   first steps (explain the project, plan the first tasks, record a decision). A click puts a plain prompt into the composer and presses
   Send: it is an ordinary message, with no new host message type and no new console endpoint.
4. **A new project is always reachable** next to the one-click conversion ("New project instead"). With a folder already open the new
   project opens in a new window; an empty window becomes the project. The open folder is never replaced.

**Must NOT do:** add a second question to a step whose button already names it · send `confirm: true` from anything but the person's
press · make a first step a slash command or a host-side action · replace the open folder with a new project · touch the pinned
install dialog without the Java host in the same commit.

## Consequences

- **Positive:** fewer dialogs on the shortest path (install, sign in, convert, first message); the first message is one click.
- **Negative / trade-offs:** a mis-click on *Install Claude Code* now starts the installer at once (it is Anthropic's installer, visible in
  a terminal that can be closed). The JetBrains host (`ChatPanel.java`) changed in the same commit, so both IDEs behave alike; it already opens a new project in a frame of its own.
- **Alternatives considered:** a "do not ask again" checkbox on the dialogs (a second control for the same decision; rejected); an
  undo toast for moving `docs/` (a bigger change to a file operation; deferred); auto-sending the first prompt (rejected: the person
  chooses what the assistant does first).
