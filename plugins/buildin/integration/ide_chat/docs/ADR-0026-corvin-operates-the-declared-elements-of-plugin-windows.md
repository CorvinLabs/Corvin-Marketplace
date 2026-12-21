---
id: ide_chat-ADR-0026
status: accepted
depends_on: [ide_chat-ADR-0020]
related: [ADR-2367, ADR-2365, CONCEPT-0152]
paths:
  - shared/webview/surface-spec.js
  - shared/webview/surface-window.js
  - shared/webview/drawing-canvas.js
  - vscode/src/surfaceHost.js
  - vscode/src/ideactions.js
  - vscode/test/element-control-suite.js
  - vscode/test/ui-element-control.mjs
docs:
  - docs/PROTOCOL.md
  - vscode/CHANGELOG.md
  - README.md
---

# ADR-0026 - Corvin operates the declared elements of plugin windows

## Status

Accepted (2026-12-21). The IDE side of Corvin-Knowledge ADR-2367 (T-0664, T-0666).

## Decision

1. **The page exposes the declared elements only:** `surface-spec.js` keeps a registry of what it drew from the declaration (fields by id,
   buttons by action, tool elements by id) and offers `snapshot()` and `control(op, args)`. `agent: false` elements refuse, `sensitive`
   fields are written but never read back. A tool element is controllable only through its tool's `controls()` / `control(op, args)`
   contract (the sketch: get, load, clear, undo).
2. **The host decides and confirms:** `surfaceHost.js` refuses frame and unknown kinds, windows with `agent_control: false`, closed windows
   and a stale `rev` (sha256 over the window's content and actions); it relays one `control` message to the open page and returns only
   the page's confirmation (5 s, no confirmation = not applied). `press` runs the same `runAction` as a click.
3. **IDE control (`ideactions.js`):** `surface.read` (read), `surface.fill` (change), `surface.press` (danger - stricter than ADR-2367's
   "change for chat_prompt": a press records a run and fills the chat box, more than a field; asked every time, every value shown),
   `surface.tool` (tier from the operation: get read, others change). An action may now take its tier from its arguments (`tierOf`).
   `makeAsk` takes `{grantKey, noGrant, title}`: a window's "for this chat" grant is its own (never a file-edit grant, and the other way
   round); community windows and every press are asked every time.
4. **Two fixes found by the end-to-end runs:** a window's action sends only the inputs it declares (a window with more fields than one
   action took got 422 on a click); an open window is not redrawn when the host sends the same description again (every list refresh
   wiped what was typed or drawn).

## Consequences

Evidence: `vscode/test/element-control-suite.js` (real VS Code: every refusal before any question, decline leaves the field, sensitive
never read back, press as danger with every value, frame/rating/chat/excluded window refused, the sketch's operations) and
`vscode/test/ui-element-control.mjs` (the whole chain: a real turn's corvin-ide calls, VS Code's real dialog, the console's audit).
