---
id: ide_chat-ADR-0033
status: accepted
depends_on: [ide_chat-ADR-0017, ide_chat-ADR-0023, ide_chat-ADR-0032]
related: [CONCEPT-0149]
paths:
  - vscode/package.json
  - vscode/src/decisionView.js
  - vscode/src/extension.js
  - tests/decision-detach.test.mjs
docs:
  - vscode/CHANGELOG.md
---

# ADR-0033 - Decision and Voice Summary leave the chat's side bar

## Status

Accepted (2026-12-21), at the operator's request: "then take the decisions and the voice summary out of the chat's side bar".

## Context

Since ADR-0017 the Decision panel, and later Voice Summary, were registered as views in `corvinosRight`, the chat's own secondary
side bar. VS Code stacked them as extra sections under the chat. Since ADR-0032 both are also Workspace windows in the Windows menu,
so the stacked views only duplicated them and took room from the chat.

## Decision

1. `corvinosRight` holds `corvinos.chatRight` only. The views `corvinos.decision` and `corvinos.voiceSummary` and their
   view-title buttons are removed, and so are their view providers.
2. Both are editor panels: a tab in the main window or a window of their own. The Windows menu's Workspace entries open them like
   every other CorvinOS window, with "Open in own window" and "Dock".
   - "Dock" now means a tab in the main window.
   - A floating Decision panel is closed and opened again as a tab, with the newest content.
3. **Decision:** `show()` (a click on a knowledge reference) opens the panel as a tab when none is open, instead of focusing a view.
   "Show Decision panel" does the same.
4. **Voice Summary:**
   - The CodeLens opens its tab (or reveals the open one).
   - The chat's megaphone (`speak`) only reads the summary aloud and opens nothing.
   - The status-bar button keeps its own popup styles.
   - The engine's `activeTarget()` falls back to the file editor still visible beside the tab, because opening the Voice Summary
     tab makes it the active editor. The E2E found this: the tab read "No file open".
5. The side chat is not touched: it is a view under the CorvinOS icon (`corvinos`), never in the chat's side bar.

## Evidence

- `tests/decision-detach.test.mjs`:
  - `show` opens a tab and nothing goes to a view;
  - dock keeps a tab in the main window and re-opens a floating panel as a tab;
  - the manifest has no Decision or Voice Summary view, and `corvinosRight` is the chat only.
- `vscode/test/sidebar-suite.js` runs in a real VS Code against the live console:
  - the chat's side bar shows the chat and no Decision or Voice Summary section;
  - both open from the Windows menu's Workspace rows as tabs, with content;
  - "Open in own window" puts each in a window of its own;
  - "Dock" brings each back as a tab.
