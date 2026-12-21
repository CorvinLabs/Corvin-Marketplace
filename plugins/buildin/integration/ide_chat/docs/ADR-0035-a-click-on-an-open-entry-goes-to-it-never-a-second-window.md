---
id: ide_chat-ADR-0035
status: accepted
depends_on: [ide_chat-ADR-0022, ide_chat-ADR-0032, ide_chat-ADR-0034]
related: []
paths:
  - vscode/src/ownWindow.js
  - vscode/src/windowsTree.js
  - vscode/src/workbenchPanel.js
  - vscode/src/consolePanels.js
  - vscode/test/reclick-suite.js
docs:
  - vscode/CHANGELOG.md
---

# ADR-0035 - A click on an entry that is open, or still opening, goes to it - never a second window

## Status

Accepted (2026-12-22), at the operator's bug report: "no new windows every time I press an entry in the side bar - jump to the one
that is already open".

## Context

Every open path already brought an open window to the front: `places[core].panel()`, `ConsolePanels.open` by key and
`SurfaceHost.placeOf`. A second click after a pause never made a duplicate. The E2E measured this for every row, in both
`openIn` modes.

The duplicates came from a double click, or two quick clicks. VS Code runs a tree row's command on every click. Several opens
await something before they create their panel, and a second click in that gap found no panel and created another:

- console pages await the catalog and the pass-through proxy;
- Side chat, Voice Summary and the IDE-built Task Manager views await `focusMain()`;
- "own window" awaits the move.

Measured before the fix (double click, docked): Side chat, Voice Summary and the console pages Tasks, Projects, Knowledge,
CorvinTV, Cyber-School and Workflows opened two tabs each. Decision and Settings create their panel synchronously and opened one.

## Decision

An open that is still in flight is joined, never repeated, at every level:

1. `ownWindow.once(owner, slot, make)` runs a creation at most once at a time; a call during it gets the same promise.
   - `detachable()` uses it, for Side chat and Voice Summary.
   - `WorkbenchPanel.open()` uses it, for the IDE-built Tasks, Projects, Knowledge and CorvinTV.
   - After awaiting it re-checks `panel`.
2. `ConsolePanels.openPanel()` joins an open of the same panel and look that is still running. The real work moved to
   `_openPanel()`.
3. `corvinos.windows.open`, the command of every non-console row, joins an open of the same row that is still running. Plugin
   windows, CorvinOS windows and chat windows are all keyed by their id.

An entry that is already open keeps being brought to the front where it is (tab, side bar or own window), as before.

## Evidence

`vscode/test/reclick-suite.js` runs in a real VS Code against the live console, once with `openIn` docked and once with `window`:

- every row (Chat, Side chat, Tasks, Projects, Knowledge, Decision, Voice Summary, CorvinTV, a plugin page, a Console page,
  Settings) is clicked twice with real mouse clicks, and the tabs and VS Code windows are counted;
- every closed row is then double-clicked.

Before the fix the double clicks made 8 duplicates. After the fix both modes have no duplicate: the count after the second click
equals the count after the first, and a double click adds at most one tab or window.
