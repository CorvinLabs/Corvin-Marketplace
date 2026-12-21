---
id: ide_chat-ADR-0030
status: accepted
depends_on: [ide_chat-ADR-0008, ide_chat-ADR-0028]
related: [ADR-2368]
paths:
  - shared/client/console-theme.cjs
  - vscode/src/consolePanels.js
  - vscode/src/extension.js
  - vscode/src/windowsTree.js
  - vscode/src/settingsView.js
  - shared/webview/settings.html.tpl
  - vscode/test/console-look-suite.js
docs:
  - docs/PROTOCOL.md
  - docs/VSCODE-REFERENCE.md
  - vscode/CHANGELOG.md
---

# ADR-0030 - Console panels in a VS Code look beside the classic one, and settings on pages

## Status

**Standing rule (ADR-0034, 0.6.63):** every panel taken over from the console appears in the VS Code look. A list row always opens
it that way, and the classic look is only an explicit per-window switch.

**Amended by ADR-0032 (0.6.57):** the comparison is decided, and the Windows list has one Console group in the VS Code look. The
classic look stays a per-window switch, a setting and a context-menu command; it is no longer a second root group.

Accepted (2026-12-21), at the operator's request. The request asked for three things:

- console panels that look native in VS Code while keeping the React components;
- the old panels kept, so that old and new can be compared;
- settings divided into pages instead of one long page.

## Decision

1. **Same React page, different look.** `console-theme.js` is the script the pass-through already injects into the console's
   pages (ADR-0008, which carries the IDE's colours). It gains `look()`: a stylesheet scoped to `html[data-ide-look="vscode"]`.
   - It sets the IDE's font and size.
   - Headings lose the serif font and get smaller sizes.
   - Corners become square (2-3px), shadows and blur disappear, spacing gets tighter.
   - Tabs are underlined, and scrollbars are VS Code-like.

   Nothing in the console's code changes, and every feature stays.
2. **Over the same channel.** The webview's existing `corvin-ide-colors` message carries `look` and `font` as well (family and
   size from `--vscode-font-*`). The page validates the font string and accepts messages only from its parent. No new channel and
   no new protocol are added. This is the reason no core ADR is needed: ADR-0008's mechanism gains a field.
3. **Old and new both exist.** A window opens in `corvinos.consolePanels.look` (default `vscode`). The other look is its own
   window: key `<id>#classic` (or `#vscode` when classic is the default), titled with its look.
   - **Compare** (inline in the Windows list, and a command) opens both side by side.
   - **Open classic look** opens the old one.
   - A switch in every console window's bar flips that window live.
   - The Windows list says which looks of a panel are open.
   - The plain "CorvinOS Console" tab is unchanged: it carries no look.
4. **Settings on pages.** The CorvinOS Settings window shows one page at a time: General, Chat & Voice, Windows & Layout, IDE
   control & Autonomy, Knowledge & Navigation, Advanced, Console settings (the console's own pages) and Plugin pages.
   - A setting lands on the first page whose rule matches its key, and on "Advanced" otherwise, so a new setting is never lost.
   - A search looks through every page.
   - The last page shown is kept in the webview state.

## Amendment 1 (0.6.49) - two root sections instead of hover icons

The operator, testing live: "I only see the old panels; I want the new ones too, arranged the same, under another tab at the root."
The cause had several parts:

- The single "Console panels" section already opened in the VS Code look, but nothing in the list said so.
- The other look was reachable only through two inline icons that appear on hover.
- An already open VS Code window keeps running the previous extension version until it is reloaded.

The Windows list therefore has two equal root sections, **Console panels (VS Code look)** (`group:console-vscode`) and **Console panels
(classic)** (`group:console`). They hold the same panels in the same areas, and every entry opens in its section's look
(`corvinos.consolePanel.openVsLook` / `.openClassic`). The VS Code look section starts open and shows sparkle icons. The hover icons and
the bar switch stay. Evidence: `windows-groups-suite.js` (two starts, both sections with identical areas, the new one open by default),
`console-look-suite.js`, `console-panels-suite.js`.

## Evidence

`vscode/test/console-look-suite.js` runs in a real VS Code against the live console:

- Compare opens Workflows twice. Read inside each page, the VS Code look has a system-ui heading at 20px and the classic look a
  Fraunces serif heading at 30px.
- The Windows list entry says "open: VS Code look + classic".
- The bar switch turns the classic window into the VS Code look, live.
- The settings show one page at a time; a click changes the page, and a search for "voice" finds settings on two pages.
