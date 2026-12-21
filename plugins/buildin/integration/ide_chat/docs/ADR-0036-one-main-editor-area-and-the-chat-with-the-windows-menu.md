---
id: ide_chat-ADR-0036
status: accepted
depends_on: [ide_chat-ADR-0021, ide_chat-ADR-0022, ide_chat-ADR-0025, ide_chat-ADR-0032]
related: []
paths:
  - vscode/src/ownWindow.js
  - vscode/src/extension.js
  - vscode/package.json
  - vscode/test/layout-diag-suite.js
  - tests/host-corvintv-place.test.mjs
docs:
  - vscode/CHANGELOG.md
---

# ADR-0036 - One main editor area, and the chat together with the Windows menu

## Status

Accepted (2026-12-22), at the operator's request: "there should always be one main window... right now there are two in the middle.
And the chat should be integrated in the side bar, collapsible - on the right - and the menu should then collapse."

## Diagnosis (no bug with a second OS window)

The diagnosis ran in a real VS Code with a code file open and Decision, Voice Summary and Tasks opened from the menu. It found
**one** VS Code window, both with default settings and with the operator's settings, but **two editor columns**:

- `dockColumn()` put every CorvinOS tab into a second column beside the code (ADR-0025's "one block beside the code"), which split
  the middle into two main areas.
- The operator has `workbench.sideBar.location: right`. That put the CorvinOS side bar (the Windows menu) on the right and the chat,
  in VS Code's secondary side bar, on the far left.

## Decision

1. **One main editor area.**
   - `dockColumn()` returns the column a docked CorvinOS tab already stands in (the person may have dragged them). Otherwise it
     returns the first column, the code's own.
   - CorvinOS tabs stand beside the files, not in a second column.
   - Side by side remains only where it is asked for: the console look comparison and the browser preview.
2. **The chat lives with the Windows menu.**
   - `corvinos.chat.location` defaults to `left`, the view under the CorvinOS icon. This side bar is on whichever side VS Code's
     side bar is; for the operator that is the right.
   - In it, the **chat is the top section and open; the Windows menu is under it, folded to its header** (`visibility: collapsed`
     on first use).
   - The chat exists once: the secondary-side-bar view (`corvinos.chatRight`) is shown only when `right` is chosen.
   - `showChat`, `showRightOnce` and `revealRightIfMissing` work with the chat's view at the chosen place (`chatViewOf()`).
3. **Accordion: the person's click, not an automatic one.**
   - VS Code gives an extension no way to fold or unfold a view section. Its command list and its workbench build were searched;
     there is no such command. Only the person's click on a section header does it.
   - So the chat starts open and the menu folded. A click on the "Windows" header opens the menu; a click on the "Chat" header
     folds the chat, and the other section takes the room.
   - The automatic "one opens, the other closes" is not possible from an extension.

## Evidence

`vscode/test/layout-diag-suite.js` runs in a real VS Code against the live console. Before the change the diagnosis found 1 window
and 2 editor columns, with the chat and the menu in different side bars. After the change, with `CORVIN_E2E_EXPECT=one-area`,
default settings and the operator's `workbench.sideBar.location: right`:

- 1 window and 1 editor column holding the code, Decision, Voice Summary and Tasks.
- The CorvinOS side bar holds Chat (open), Windows (folded) and Side chat. With the operator's settings it is on the right of the
  editor.
- No CorvinOS chat is in the other side bar.
- A real click on the "Windows" header opens the menu, and Projects opened from it lands in the same editor area.

`tests/host-corvintv-place.test.mjs` covers the manifest, the default and the opening at each place.
