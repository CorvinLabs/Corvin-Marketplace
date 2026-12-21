---
id: ide_chat-ADR-0023
status: accepted
depends_on: [ide_chat-ADR-0017, ide_chat-ADR-0021, ide_chat-ADR-0022]
related: [CONCEPT-0152]
paths:
  - vscode/src/ownWindow.js
  - vscode/src/workbenchPanel.js
  - vscode/src/windowsTree.js
  - vscode/src/surfaceHost.js
  - vscode/src/sideChat.js
  - vscode/src/voiceSummaryView.js
  - vscode/src/extension.js
  - shared/webview/workbench.js
  - shared/webview/chat.css
  - vscode/test/own-window-suite.js
docs:
  - vscode/CHANGELOG.md
  - README.md
---

# ADR-0023 - Every CorvinOS window can run in a window of its own; the Task Manager is a panel of its own

## Status

Accepted (2026-12-21), operator request: "make the task manager detachable so it can run in its own window ... every window ... and by
default all windows visible in their own window".

## Context

Only the Decision panel could float (ADR-0017: an editor panel moved out with `workbench.action.moveEditorToNewWindow`). The Task
Manager was a tab inside the chat page (`showTasks` switched the chat's view), so it could not leave the chat. VS Code floats editors only,
never side-bar views.

## Decision

1. **One mechanism for all:** a window that runs on its own is an editor panel moved into a new VS Code window with VS Code's own
   "Move Editor into New Window" (`ownWindow.intoOwnWindow`). Docking back is VS Code's "Move Editor back into Main Window" or the
   entry's "Dock" button.
2. **The Task Manager becomes a panel** (`workbenchPanel.js`): the chat page in panel mode (the Chat tab and the chat's header hidden;
   Tasks first, Projects / Knowledge / CorvinTV next to it). It is not a second chat - the ChatController keeps one live chat surface. The
   panel's requests (a whitelist: the console API relay, opening files, knowledge references, task evidence) run through the controller's
   handlers with their replies routed to the panel (`ChatController.relayFrom`, an AsyncLocalStorage reply target); nothing that opens a
   connection is relayed. It receives the chat's state updates (`extraSurfaces`).
3. **Every entry of "Windows" (ADR-0022) gets "Open in own window"**: Chat (its editor tab), Task Manager, Side chat and Voice Summary
   (a detachable panel of their own page, `ownWindow.detachable`: view and panel show the same content), Decision (its existing float),
   Settings, and every plugin window (`SurfaceHost.toWindow`; the list names the place "own window"). "Dock" puts each back (side bar,
   tab, the chat's Tasks tab).
4. **Default: own window, on opening - not at startup.** The new setting `corvinos.windows.openIn` (`window` | `docked`) defaults to
   `window`: a window opened from the "Windows" list, "CorvinOS: Open Task Manager", or a plugin window opened without a place runs in its
   own window. Nothing pops up by itself when VS Code starts: several windows appearing at once on every start would bury the editor, and
   VS Code restores windows a person left floating anyway. The chat keeps its place setting (`corvinos.chat.location`); the existing
   "Tasks" tab in the chat stays as it was.

## Consequences

Explicit places (slot / tab, the IDE-control `surface.open` with a place) are unchanged. Evidence: `vscode/test/own-window-suite.js`
(real VS Code; new VS Code windows counted over the DevTools protocol; the Task Manager panel reads live tasks through the relay).
