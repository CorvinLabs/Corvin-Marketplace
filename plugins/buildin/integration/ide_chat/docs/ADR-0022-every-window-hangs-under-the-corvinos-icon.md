---
id: ide_chat-ADR-0022
status: accepted
depends_on: [ide_chat-ADR-0020, ide_chat-ADR-0021]
related: [CONCEPT-0152, ADR-2365]
paths:
  - vscode/package.json
  - vscode/src/windowsTree.js
  - vscode/src/surfaceHost.js
  - vscode/src/extension.js
  - vscode/test/windows-suite.js
docs:
  - vscode/CHANGELOG.md
  - README.md
---

# ADR-0022 - Every CorvinOS window hangs under the CorvinOS icon

## Status

Accepted (2026-12-21), operator request: "every window hangs under the CorvinOS symbol in the side bar".

## Context

The CorvinOS activity-bar container held only the left-hand chat, which shows only with `corvinos.chat.location = left`; with the
default (right) the container was empty and VS Code hid its icon. Plugin windows (ADR-0020) and the side chat (ADR-0021) sat in the right
(secondary) side bar or opened as loose editor tabs, so a window had to be found again. CONCEPT-0152 left open whether each window needs
its own icon.

## Decision

1. **One icon for all windows.** VS Code gives an extension no way to add activity-bar icons at runtime, and one container keeps every
   window in one place. The CorvinOS container (activity bar) holds:
   - **Windows** (`corvinos.windows`), a list that is always shown - so the icon is always there, whatever the chat place: the CorvinOS
     windows (Chat, Side chat, Decision, Voice Summary, Settings) and every installed plugin window with its place (side bar N, editor tab,
     closed). A click opens a window; a closed plugin window opens in a side-bar slot under the icon.
   - **Side chat** and the six **plugin-window slots** (moved here from the right side bar).
   - The left-hand **Chat** when the chat place is "left" (unchanged).
   The right side bar keeps Chat, Decision and Voice Summary; the chat place setting works as before.
2. **Tab or side bar, both ways.** A plugin window that opened as an editor tab (its declared place, "Open plugin window...", the chat
   tool) has "Move window to the side bar" in the tab's title bar and in the list; a slot has "Open window as editor tab" and "Close" in its
   title bar. Moving keeps the slot rules of ADR-0020 (first free slot, a full side bar falls back to a tab).

## Consequences

A view a person had dragged elsewhere keeps their place (VS Code remembers it). Evidence: `vscode/test/windows-suite.js` (real VS Code,
the activity-bar icon checked in the real workbench over the DevTools protocol, chat place "right").
