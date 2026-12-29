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

## Amendment 1 (0.6.73, 2026-12-22) - Windows on top, the chat under it

The operator asked: "the chat should be integrated under Windows in the right side bar, and fold like the other sections."

- **Order.** The order in the CorvinOS side bar is now **Windows, Chat, Side chat, ...**. Both Windows and Chat start open:
  Windows lost `visibility: collapsed`, and Chat is `visible`.
- **Folding.** The chat was already an ordinary VS Code section (a webview view with its own header). Nothing holds it open. A
  click on its header folds it exactly like the others: the content is hidden and the view reports `visible: false`. The view
  keeps its context, so the conversation and the connection stay.
- **Evidence.** `layout-diag-suite.js` checks this with real clicks, both with default settings and with the side bar on the
  right:
  - Windows comes before Chat, and both are open.
  - A click on the "Chat" header folds it: the header reads `aria-expanded=false`, the content height goes from 271 to 0 and the
    view is not visible.
  - A second click shows the chat again, still connected.

## Amendment 2 (0.6.75+, recorded 0.6.78, 2026-12-22) - a long-used profile: the chat moved once

The operator reported, in a long-used VS Code: "the chat is still apart on the left."

- **Cause.** It was not VS Code's memory of view places: the profile has no `views.customizations` entry. It was an explicit
  setting, `corvinos.chat.location: "right"`.
  - The extension itself wrote that value when "right" was chosen. Up to 0.6.69, "right" meant the right side bar.
  - Since 0.6.70 "right" is VS Code's secondary side bar. With the operator's `workbench.sideBar.location: right`, that bar is on
    the left.
  - An explicit setting always beats the new default ("left" = with the Windows menu), so the fresh-profile E2E could not see the
    problem.
- **Decision: a one-time move, `migrateChatPlace()`, on activation.** It acts only when `chat.location` is explicitly "right" and
  VS Code's side bar is on the right, i.e. when "right" lands on the left. It then:
  - sets "left" (the chat goes under Windows, on the right);
  - closes the left side bar, which held only the CorvinOS chat. Left open, it would show VS Code's own chat and still read as
    "a chat on the left";
  - keeps that bar closed (`workbench.secondarySideBar.defaultVisibility: hidden`, the switch VS Code's own action sets);
  - says so, with Undo, which restores both.

  Every other case is untouched. A globalState flag means it never runs twice, and Undo is kept.
- **Evidence.**
  - `tests/host-corvintv-place.test.mjs` covers the move, Undo, no second run and the untouched cases.
  - `vscode/test/upgrade-place-suite.js` uses ONE kept profile with history: the old 0.6.73 package with the operator's settings
    (the chat apart on the left, reproduced), then the new code (moved once; Windows > Chat > Side chat on the right; the left bar
    closed), then a restart (no second move, the left bar still closed).
  - In the operator's own VS Code, 0.6.77 applied it: his settings read `chat.location: "left"` and
    `secondarySideBar.defaultVisibility: "hidden"`.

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
