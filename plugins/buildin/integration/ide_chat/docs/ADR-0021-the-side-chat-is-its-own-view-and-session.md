---
id: ide_chat-ADR-0021
status: accepted
depends_on: [ide_chat-ADR-0017, ide_chat-ADR-0020]
related: [ADR-2363, ADR-2364, ADR-2220, CONCEPT-0150]
paths:
  - vscode/src/sideChat.js
  - vscode/src/extension.js
  - shared/webview/side-chat.js
  - shared/webview/side-chat.html.tpl
  - shared/client/corvin-client.mjs
  - vscode/test/side-chat-suite.js
docs:
  - vscode/CHANGELOG.md
  - README.md
---

# ADR-0021 - The side chat is its own view, its own controller and its own console session

## Status

Accepted (2026-12-21). Implements Corvin-Knowledge T-0654 and minimal parts of T-0655 (btw from the side chat) and T-0656 (board).

## Context

CONCEPT-0150: while the agent works on the main task, the person wants to ask on the side - without the question reaching the agent - and
to pass a chosen thought to the running agent deliberately. The console already offers the session kind "side" (one per main chat, outside
the 50-chat cap, deleted with its main chat; ADR-2363), the board of a session (ADR-2364) and `/btw` into a running answer (ADR-2220).

## Decision

1. **A fourth view `corvinos.sideChat`** ("Side chat") in the CorvinOS side bar, with its own controller `SideChatController`
   (`vscode/src/sideChat.js`) - not a second `ChatController`, which keeps exactly one live surface.
2. **Bound to the open main chat.** The `ChatController` publishes `{ sid, title, running }` in-process (`publishMain`). On a switch the
   side controller looks the side session up in the session list and creates nothing; the side session is created (`POST /chat/sessions`,
   `kind: "side"`, `parent_sid`) only on the first send, pin or note. A main chat that never used the side chat has none.
3. **An ordinary console session.** The side chat has its own `ChatConnection`; every side turn passes the console's gates and is
   recorded like any other turn. Its history comes back from the console after a restart. The main chat list shows main chats only
   (`CorvinClient.listSessions` filters `kind: "side"` unless `includeSide`).
4. **Its own small page**, not a second copy of the 3600-line chat page (CONCEPT-0150 open question 9): `shared/webview/side-chat.js` +
   `side-chat.html.tpl`, with the chat's CSS tokens and markdown renderer and its own accent, title and target line ("Agent: <title> -
   running|idle"), placeholder "Ask on the side - does not reach the agent".
5. **To the agent only through a preview and an explicit click.** "To agent (btw)" (composer, every board card) and "Pass on as btw" (every
   answer) open a preview with the exact text; only "Send to agent" sends it, as `/btw` to the MAIN chat with a fresh `client_id`. The
   button is enabled only while the main chat answers. Every state that did not deliver puts the text back into the preview.
6. **Minimal board.** "Pin to board" on an answer (a `message` card with `ref: turn:N`), "Add note", "Unpin", stored with
   `GET|PUT /chat/sessions/{sideSid}/board`.

## Not part of this decision (still open)

Attachments in the side chat, drawings and graphics on the board, reordering cards, a detached/floating side chat, btw carrying files
(T-0655 criterion 4), JetBrains.

## Consequences

No console change. A side question never reaches the agent; a note reaches it only through the visible preview. Evidence:
`vscode/test/side-chat-suite.js` (real VS Code, real clicks in the page over the DevTools protocol, real console turns).
