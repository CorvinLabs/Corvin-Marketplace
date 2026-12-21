---
id: ide_chat-ADR-0027
status: accepted
depends_on: [ide_chat-ADR-0026]
related: [ADR-2369, ADR-2367, ADR-2192, CONCEPT-0153]
paths:
  - vscode/src/autonomy.js
  - vscode/src/autonomyUi.js
  - vscode/src/ideactions.js
  - vscode/src/extension.js
  - shared/client/corvin-client.mjs
  - shared/webview/chat.js
  - shared/webview/chat.html.tpl
  - vscode/test/autonomy-suite.js
  - tests/ide-autonomy.test.mjs
docs:
  - docs/PROTOCOL.md
  - vscode/CHANGELOG.md
  - README.md
---

# ADR-0027 - Autonomous control: levels the person arms, absolute bounds no level lifts

## Status

Accepted (2026-12-21) as the extension's realisation of Corvin-Knowledge ADR-2369 and its Amendment 1, which the operator accepted. Every
task implementing it carries `human_required: yes`: the operator reviews the change before it is relied on.

## Context

ADR-0026 lets Corvin operate the declared elements of plugin windows, each change asked. The operator asked for a setting under which
Corvin operates VS Code without asking each time, graded by levels. ADR-2369 decides the bounds; this record says how the extension
holds them.

## Decision

1. **Level and arming are separate.** `corvinos.ide.autonomy` (`off` | `fill` | `press`) only chooses how far; `src/autonomy.js` holds the
   armed state in memory (chat, level, end time), armed only by the command `corvinos.autonomy.arm`. The chat page can only stop it (it
   renders Corvin's own text); `command.run` refuses every `corvinos.*` command, so Corvin cannot reach the command.
2. **One decision point.** `IdeControl.handle()` checks the absolute bounds first (`preBound`, then the action's `check`, which for a press
   also tests the declared label), then the tier and trust, then asks `autonomyNeed()` whether this checked request may skip the question:
   only for `origin: this_window`, only declared elements, never a sensitive field, a press only in a builtin/vetted window for a
   `chat_prompt` or `safe: true` action. Everything else takes the unchanged question path.
3. **Every answer says how.** `mode` (`asked` / `autonomous` / `refused` / `direct`) and `bound` travel back on `ide_result`; the console
   keeps only the closed codes and records them.
4. **Visible and brakeable.** A highlighted status-bar item with the time left and Stop, a band in the chat with Stop, an output channel of
   autonomous actions; 30 actions a minute; three refused or failed actions in a row disarm.

## Consequences

- With the default `off` nothing changes; the status-bar item is not even created.
- Level `press` has no subject on an install whose windows are all imported (community) - stated in the setting's description.
- The word filter for ratings and consents is a second line: the real rating and the chat's send were never declared elements. It refuses
  a legitimately named button (e.g. "Import data") for Corvin; a person can still click it.

## Alternatives considered

- **Auto-approve inside `makeAsk`** (answer yes without showing the dialog): would hide the decision inside the question path and leave the
  bounds to the callers; rejected for one explicit decision point in `handle()`.
- **Arming from the chat page**: the page shows Corvin's text; a crafted message could forge the click. Rejected; the page can only stop.
