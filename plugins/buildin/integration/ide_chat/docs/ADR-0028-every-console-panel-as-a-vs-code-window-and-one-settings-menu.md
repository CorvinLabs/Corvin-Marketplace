---
id: ide_chat-ADR-0028
status: accepted
depends_on: [ide_chat-ADR-0025, ide_chat-ADR-0008]
related: [ADR-2368, CONCEPT-0152]
paths:
  - vscode/src/consolePanels.js
  - vscode/src/windowsTree.js
  - vscode/src/layout.js
  - vscode/src/settingsView.js
  - shared/webview/settings.html.tpl
  - vscode/test/console-panels-suite.js
docs:
  - docs/PROTOCOL.md
  - docs/VSCODE-REFERENCE.md
  - vscode/CHANGELOG.md
  - README.md
---

# ADR-0028 - Every console panel as a VS Code window, and one settings menu

## Status

Accepted (2026-12-21). This is the extension's realisation of Corvin-Knowledge ADR-2368, which the operator accepted.

## Decision

1. **The list comes from the running console.** `consolePanels.js` reads `panels_catalog` from the console manifest. That is the
   served build's catalog, derived from its NAV_GROUPS at build time, plus the plugin panels, gated for the session. Nothing is
   hand-listed in the extension. A panel with `ide: false` never appears.
2. **One window kind, `corvinos.consolePage`.** Each window shows `/console/app/<route>?embed=1` (no sidebar, no header). It goes
   through a pass-through of its own: `console-proxy.js`, with the capability token and frame-ancestors of plugin ADR-0008. The
   pass-through lives while a console window is open. The console renders and audits everything as in the browser.
3. **Sensitive panels are deny-by-default.** A sensitive panel is offered only after the person allows it
   (`corvinos.consolePanels.allow`, the command, or a click in the settings menu). Removing the allow closes its window.
4. **Bounded resources.** `retainContextWhenHidden` is off: a hidden tab keeps no page. At most 6 console windows are open; a 7th
   closes the one hidden longest, and a visible one is never closed.
5. **Kept in the layout** (ADR-0025): their places are saved. They come back once the console's catalog is known, and only if
   they are still offered.
6. **One settings menu.** The CorvinOS Settings window has three areas:
   - **Editor:** this extension's settings, stored by VS Code.
   - **CorvinOS:** the console's settings pages, opened as console windows; their values stay in the tenant.
   - **Plugins:** each plugin's page.

   Nothing is copied, and the tree is derived. `settings.html` is built from `shared/webview/settings.html.tpl` (the chat.html trap).

## Consequences

- A new console page or plugin panel appears in VS Code without a release of the extension.
- **Only catalogued loopback servers may be framed (0.6.45).** A catalog entry carries `frame_origins`: what a panel declares, its
  iframe `src`, or the core's entry for a bundled page (TradingAgentPage -> `http://127.0.0.1:8780`). The pass-through adds a second
  CSP to every console page it serves: `frame-src 'self' https: <catalogued loopback origins>` (same for `child-src`). External
  https embeds keep working (CorvinTV's video, as in the browser); any other server on this computer is refused. The rule is proven
  with the Trading Agent window itself: its nested 8780 iframe loads, and an injected frame to 127.0.0.1:8765 is blocked.
- **One settings place (0.6.45):** the chat's popup keeps only what acts on this chat (its project, delete) and a link to CorvinOS
  Settings. Its "Chat opens in" switch is gone; that setting lives in the settings window.
- Window places survive a real restart: proven by two VS Code starts with one profile (`vscode/test/console-restart-suite.js`).
