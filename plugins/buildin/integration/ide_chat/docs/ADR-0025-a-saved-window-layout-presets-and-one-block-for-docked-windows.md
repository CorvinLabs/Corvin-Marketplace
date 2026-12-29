---
id: ide_chat-ADR-0025
status: accepted
depends_on: [ide_chat-ADR-0022, ide_chat-ADR-0023, ide_chat-ADR-0024]
related: [CONCEPT-0152]
paths:
  - vscode/src/layout.js
  - vscode/src/ownWindow.js
  - vscode/src/windowsTree.js
  - vscode/src/extension.js
  - vscode/src/surfaceHost.js
  - vscode/src/workbenchPanel.js
  - vscode/src/settingsView.js
  - vscode/src/decisionView.js
  - vscode/package.json
  - vscode/test/layout-suite.js
docs:
  - vscode/CHANGELOG.md
  - README.md
---

# ADR-0025 - A saved window layout, presets, and one block for the docked windows

## Status

Accepted (2026-12-21), operator request: "make the windows hang together and arrange well, but detachable into their own window; more
settings so the user builds their own Corvin and everything is saved - own window design or layout".

**Amendment 1 (0.6.41):** with the default turned to embedded (ADR-0023 Amendment 1), a layout saved under the old default would bring
its windows back floating at every start. Once per installation (`corvinos.windows.dockedDefault.v1`), before the first restore: unless the
person set `corvinos.windows.openIn` to `window` themselves, the saved layout's floating places become tabs in this window. Anyone who chose
"own window" keeps their arrangement as it is.

## Decision

"Build your own CorvinOS" is a kept ARRANGEMENT plus a few choices, not a free layout engine: VS Code already owns window positions,
sizes, splits and drag-and-drop, and a second engine beside it would fight it. So:

1. **The layout is saved and restored** (`layout.js`): per window - Chat (as a tab), Task Manager, Projects, Knowledge, CorvinTV, side chat,
   voice summary, Decision, Settings - its place ("window" / "tab" / closed), every open chat window WITH ITS CHAT and its place, every
   plugin window's place (slot / tab / window). Written on every place change (debounced) to a file in the extension's global storage
   (`windows-layout.json`, atomic; globalState as a second copy) - VS Code writes globalState lazily, and an abrupt end lost an
   arrangement kept only there. Restored once per start, tabs before floating windows, plugin windows once the console lists them; not if
   the person opened something meanwhile. Setting `corvinos.windows.restoreLayout` (default on).
2. **A quit is not a change:** VS Code disposes every panel when it quits. A change that closes two or more windows at once is written only
   if it still holds 6 s later - a quitting extension host never gets there. Closing windows one by one is saved as usual.
3. **Docked windows form one block** in the main window: every CorvinOS panel opens in the editor column of the docked CorvinOS panels, or
   column 2 beside the code (`dockColumn`). Never "Beside"/"Active": those follow the ACTIVE window, which may be a floating one.
4. **Docking back reopens** the window in that block and closes the floating copy (a chat window keeps its controller, chat and
   connection). VS Code's "Restore Editors into Main Window" acts on the focused window only and a command cannot rely on focus; there is
   no command that moves one editor back (`moveEditorToMainWindow` does not exist - 0.6.38/0.6.39 called it, so "Dock" did not move a
   floating window back; fixed here).
5. **Settings, in the existing CorvinOS Settings panel** (0.6.34, built from `contributes.configuration`): a category "Windows & Layout"
   with `windows.openIn` (moved there), `windows.restoreLayout`, `windows.layoutPreset` (custom, focus, workbench, detached - applied once
   when chosen; also "CorvinOS: Apply window layout") and `windows.listOrder` (the order of the groups in the Windows list). Chat windows are
   sorted by title and show their place.

## Later, not here

Named user layouts (save / switch several arrangements), per-workspace layouts, exact sizes of floating windows beyond what VS Code keeps,
and a visual layout editor - each its own step when asked for.

## Consequences

Evidence: `vscode/test/layout-suite.js` - real VS Code started twice on one profile: arranged (preset, floating, chat window, list order),
VS Code ends; started again - every place and the chat window's chat are back, Knowledge as a tab in the MAIN window's tab strip; "Dock"
brings the floating chat window back into the main window (one VS Code window fewer).
