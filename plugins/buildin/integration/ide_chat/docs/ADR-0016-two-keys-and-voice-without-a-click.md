# ADR-0016: Two keys, and voice without a click

Status: accepted (2026-12-17, 0.6.12)

**Amendment (2026-12-19, 0.6.27):** Space no longer toggles recording — it is push-to-talk. Space down starts it,
Space up stops it (the transcript lands in the message box); holding it again continues the dictation. A lost
keyup (alt-tab, a dialog stealing focus while Space is held) is caught on `window`'s own `blur`, which stops the
recording the same way a keyup would. The mic button has no "hold" gesture and keeps the old toggle (click starts,
click stops).

## Context

A webview may not start audio before the person has clicked into it, so the first summary after an installation stayed silent. Voice input
needed the mouse and sent the transcript at once, with no way to pause and go on.

## Decision

- The view tries to play; when the browser refuses (`NotAllowedError`) it asks the host (`playBlocked`), and the host plays the bytes with a player
  of the machine (`vscode/src/player.js`). The first connection of an installation is greeted the same way.
- Space toggles recording when the message box is empty or unchanged since dictation, or when nothing is focused. Enter sends, during a recording
  too. Buttons and other fields keep their own Space and Enter.
- `voice.autoSend` defaults to false.

## Rejected

- Forcing autoplay inside the webview: VS Code gives an extension no switch for it.
- Playing every summary natively: the view's own player can be stopped and replayed; the native one is the fallback only.

## Consequences

- With no usable player (Linux without `ffplay`/`paplay`, Ogg audio on Windows without `ffplay`) the summary waits for the next key press, as before.
- After dictating, a Space in the unchanged message box records on instead of typing a space.
- PyCharm shares the Space/Enter view; it has no native playback fallback.
