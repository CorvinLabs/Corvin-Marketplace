---
id: ide_chat-ADR-0040
status: accepted
depends_on: [ide_chat-ADR-0033, ide_chat-ADR-0039]
related: [CONCEPT-0149]
paths:
  - vscode/src/voiceSummaryPopup.js
  - vscode/src/voiceSummaryEngine.js
  - vscode/src/decisionView.js
  - vscode/src/extension.js
  - vscode/test/voice-popup-suite.js
docs:
  - docs/VSCODE-REFERENCE.md
---

# ADR-0040 - The Voice Summary popup is its button's hover

## Status

Accepted (2026-12-26), at the operator's request: the popup opens right above the yellow button at the bottom right, on new
installations too, and Markdown documents shown in CorvinOS can be read as well.

## Context

VS Code opens a quick input at the top center. An extension cannot move it: the anchor VS Code uses for its own quick picks is not
reachable from outside, and a dragged position would move every quick input, the command palette included. A floating window has no
position either.

## Decision

1. The popup is the status bar button's hover: a trusted Markdown tooltip with command links, the one thing VS Code anchors to a button.
   A click pins it with `workbench.action.showHover`, which shows the hover of the focused element; the click has just focused the button.
2. `corvinos.voiceSummary.popupStyle: quickpick` (the default, also where it was set before) means this popup. `top` is the input line.
   Without a click on the button (Command Palette, a key) there is no focused button, so the input line opens.
3. A hover holds no text field. A typed question uses VS Code's input line at the top; a spoken one stays in the popup.
4. Only the popup's own command may run from it. File names and answers are escaped, so a link in an answer cannot become a command.
5. The subject is the document in front: an open file, the document in the CorvinOS Markdown panel, or the file of VS Code's Markdown
   preview. Markdown that is no decision gets sections of its own.
6. A file's spoken summary is requested without a chat id. With one, the console filed it as the recording of the chat's last answer.

## Consequences

- Moving the mouse over the button shows the same popup without a click.
- A click within about 0.1 s after a document was opened can go unanswered: VS Code is still giving that document the focus.
- If a later VS Code changes `showHover`, a click does nothing more than the hover does; `top`, `panel` and `window` stay.
