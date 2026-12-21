---
id: ide_chat-ADR-0024
status: accepted
depends_on: [ide_chat-ADR-0022, ide_chat-ADR-0023]
related: [CONCEPT-0150, CONCEPT-0152]
paths:
  - vscode/src/extension.js
  - vscode/src/workbenchPanel.js
  - vscode/src/windowsTree.js
  - shared/webview/workbench.js
  - shared/webview/chat.css
  - vscode/test/chat-windows-suite.js
docs:
  - vscode/CHANGELOG.md
  - README.md
---

# ADR-0024 - Several chats at once (chat windows), and Projects, Knowledge and CorvinTV each on their own

## Status

Accepted (2026-12-21), operator request: "make all tabs detachable, also CorvinTV, Knowledge and Projects; make the chat standalone so
several chats can be open; the chat should be its own module".

## Decision

1. **Projects, Knowledge and CorvinTV each in a panel of their own** (`WorkbenchPanel` per view, single-view panel mode without the tab
   row), listed in "Windows" with "Open in own window" and "Dock" (back to its tab in the chat). The Task Manager keeps its tabs. Their
   requests run through the chat controller's handlers with replies routed to the panel (ADR-0023), now including CorvinTV's media,
   saving, deleting (after the host's own question) and attaching a video to the chat.
2. **The chat is instantiable** (`ChatWindowController extends ChatController`, managed by `ChatWindows`): "New chat window" (Windows
   list, its title bar, "CorvinOS: New chat window") opens a NEW controller with a NEW console chat in an editor panel - its own session,
   connection, history, recording, voice and chat switcher - docked as a tab or in a VS Code window of its own (the default, ADR-0023).
   Each chat window is listed under "Chats" with its chat's title, and floats, docks or closes on its own; closing drops its connection.
3. **The main chat stays and keeps the chat switcher; so does every chat window.** Switching chats inside one window is unchanged (the
   switcher and "+" act in THAT window); opening a second independent chat is a new window. This is the least breaking reading: nobody
   loses the switcher, and several chats at once is added.
4. **What belongs to the VS Code window as a whole stays with the main chat** (the override points of the subclass): the remembered chat
   (`rememberedSid` / `rememberSid`), setting up / starting / repairing CorvinOS (a chat window that finds no console says so and connects
   again by itself, it never starts or installs anything), the chat place setting, full screen, IDE control, the side chat, the greeting
   and the review prompt.
5. **The chat cap is not bypassed:** a chat window obeys the same 50-chat rule as the main chat (at the threshold it opens the most recent
   chat instead of making the console delete the oldest without asking).

## Not part of this decision

A chat window in a side-bar slot (VS Code views are static; a chat window is a tab or a window), restoring chat windows after a reload
(VS Code's restored panel is closed: its controller is gone, and a fresh one would start a new chat), JetBrains.

## Consequences

Evidence: `vscode/test/chat-windows-suite.js` (real VS Code against the console: two chat windows in windows of their own, a different
question typed into each page and sent with its own Send button, each answered in its own chat, the main chat untouched; Knowledge and
CorvinTV each in a window of their own with the console's data).
