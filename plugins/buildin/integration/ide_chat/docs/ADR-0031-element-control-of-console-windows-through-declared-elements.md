---
id: ide_chat-ADR-0031
status: accepted
depends_on: [ide_chat-ADR-0026, ide_chat-ADR-0027, ide_chat-ADR-0028, ide_chat-ADR-0030]
related: [ADR-2370, ADR-2367, ADR-2369, CONCEPT-0152]
paths:
  - shared/client/console-control.cjs
  - vscode/src/consolePanels.js
  - vscode/src/console-proxy.js
  - vscode/src/ideactions.js
  - vscode/src/extension.js
  - vscode/test/console-control-suite.js
  - vscode/test/ui-console-control.mjs
  - tests/console-control.test.mjs
docs:
  - docs/PROTOCOL.md
  - vscode/CHANGELOG.md
---

# ADR-0031 - Element control of console windows through declared elements

## Status

Accepted (2026-12-21). This is the extension's realisation of Corvin-Knowledge ADR-2370, which the operator accepted.

## Decision

1. **One address, one path.** A console window is `console:<panel-id>` in `surface.open/read/fill/press`. `IdeControl` routes it to
   `ConsolePanels`, which has the same `controlRead` / `controlPlan` / `control` interface as the plugin-window host. The checks,
   questions, grants, autonomy levels, bounds and audit are therefore the ones plugin windows have. The question calls it a "console
   window".
2. **Declared elements only.** The catalog's `elements` are written by the console build from the page source. Anything else is
   refused before any question: an undeclared id, a field pressed or a button filled, a panel without elements, a stale `rev`, a
   closed window.
3. **Sensitive panels and the chat never.** `preBound` refuses a sensitive panel (`bound: sensitive`) and the console chat
   (`bound: chat_send`) before anything else, even when the panel is shown. `consoleTarget` refuses a sensitive panel again.
4. **The page script acts on React's own elements only.** `console-control.js` is served with `console-theme.js`, but only to console
   windows. It acts only when exactly one element carries the id AND React rendered it with that attribute (its `__reactProps$`).
   - Injected HTML or rendered markdown that copies the attribute is refused, and so is a real element that has such a copy beside it.
   - A password field is never read back.
5. **The webview only relays.** The webview forwards the extension's request to the page and only the page's answer back. A page
   can never send a request, and an answer counts only for a request its own window has open.
6. **Never a second click.** A `read` is repeated while a page loads. A `fill` or `press` is sent exactly once; a slow answer is
   reported as unknown, never retried. A hidden console window is revealed (without focus) before a request, because a hidden
   window holds no page.

## Adversarial review (2026-12-21, two rounds, independent read-only agent)

**Round 1** found the following, each fixed:

- **(1, high) The webview relay forwarded any request** not coming from the page itself, so a frame embedded in a console page could
  drive clicks past every check. Fix: a per-window secret that only the extension and the window's HTML know.
- **(2)** The press question showed no values. Fix: the page's `kind` is mapped to the `type` the question reads.
- **(3, 4)** The plan and the action could hit different windows or page states. Fix: the action runs in the planned window, and the
  page refuses when its state stamp differs from the one the question was about.
- **(5)** Password fields. Fix: never filled.
- **(6)** Another route in the window. Fix: refused.
- **(12)** Build hardening: markers on sensitive panels or the chat, and on elements with spread props, fail the build.

**Round 2** confirmed these closed and found the following, each fixed:

- **N1:** values in the local log. Fix: element actions are logged by ids only.
- **N2:** password detection also uses `autocomplete`.
- **N4:** the stamp is taken over the full values.
- **N5:** a hidden window is loaded before a fill or press.
- **N6:** the build's and the server's closed lists are held equal by a test.

N3 is open and accepted: a panel that polls and changes its declared elements can make an action after a slow question refuse. It
fails safe.

Accepted residual risks:

- Code inside the console page could fake results or click the page itself.
- A spread of user data into props could imitate a declared id, but a duplicate is refused and the build rejects spread on marked
  elements.
- `surface.read` reveals a hidden window.

## Evidence

- `vscode/test/console-control-suite.js` runs in a real VS Code against the live console:
  - the asked path: read, press New, fill title and id, Create asked and declined, Cancel;
  - refusals without a question: an undeclared id, an element not on the page, an injected copy, a sensitive panel, the console
    chat, a rating word;
  - the autonomy levels and the bounds on the highest level.
- `vscode/test/ui-console-control.mjs` runs a real model turn:
  - three real questions, each answered by a click;
  - the undeclared button and the sensitive panel refused without a question;
  - the audit records `console:workflows/<element>`, never a value, and nothing is created on the console.
- `tests/console-control.test.mjs` covers the page script.
