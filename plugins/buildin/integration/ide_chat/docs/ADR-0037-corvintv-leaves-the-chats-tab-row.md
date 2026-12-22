---
id: ide_chat-ADR-0037
status: accepted
depends_on: [ide_chat-ADR-0023, ide_chat-ADR-0024, ide_chat-ADR-0033, ide_chat-ADR-0034]
related: [CONCEPT-0147]
paths:
  - shared/webview/chat.css
  - vscode/src/extension.js
  - tests/webview-corvintv-tab.test.mjs
  - tests/webview-corvintv-make.test.mjs
  - tests/e2e-live-corvintv.test.mjs
  - tests/e2e-vscode-corvintv.test.mjs
docs:
  - vscode/CHANGELOG.md
---

# ADR-0037 - CorvinTV leaves the chat's own tab row

## Status

Accepted (2026-12-22), at the operator's request: "corvintv kann aus dem chat raus" (CorvinTV can come out of the
chat), confirmed as: CorvinTV stays as a feature, it just should not be dockable as a tab inside the chat itself
("corvintv ist der hammer das bleibt drin nur eben nicht im chat").

## Context

Since CONCEPT-0147, CorvinTV was the fifth tab in the chat's own webview (`#tabs`: chat, projects, tasks, kb,
video), reachable by clicking it directly inside the chat, and `placesOf.video.docked` (the Windows menu's "Dock"
action) closed any floating CorvinTV panel and showed it *inside* the already-open chat the same way (`dockInChat`:
`ctl.showChat()` then `post({type: "showView", view: "video"})`). ADR-0033 had already moved Decision and Voice
Summary out of the chat's side bar for the same reason (they only duplicated what the Windows menu's Workspace
entries already offer); this ADR applies the same shape to CorvinTV's tab, one level deeper (ADR-0024's workbench
tab row, not ADR-0017's side bar views). The central Corvin-Knowledge ADR-2358 ("CorvinTV has a host-owned
navigation slot next to Knowledge on every install, and a fifth IDE chat tab") documented the fifth-chat-tab design
this ADR retracts; its epic E-071 / T-0621 covers the original build.

CorvinTV is unaffected everywhere else it already runs standalone (ADR-0024/plugin ADR-0023):
- its own floating window (`viewPanels.video.open({ float: true })`),
- a tab in the main window's CorvinOS block (`redock`, what `tab:` already did),
- a tab beside Tasks/Projects/Knowledge inside the Task Manager window (`WorkbenchPanel` kind `tasks`, panel-mode,
  `single: false`) - that window is not the chat and keeps every one of its tabs unchanged.
- the Windows tree row under Plugins (`windowsTree.js`'s `video` entry) - now the only way to reach it from inside
  the chat's own side bar/container.

## Decision

1. `placesOf.video.docked` (`vscode/src/extension.js`) is no longer `dockInChat(viewPanels.video, "video")`; it is
   now the same function as `tab:` - redock the floating CorvinTV panel as a tab in the main window. "Dock" for
   CorvinTV now means exactly what it already means for Decision and Voice Summary (ADR-0033).
2. `shared/webview/chat.css` hides `#tab-video` specifically in the plain chat (`body:not(.panel-mode):not(.panel-single)`
   - i.e. neither the Task Manager combo window nor a single-view panel). The tab button and the `#view-video`
     section stay in the shared markup (`chat.html.tpl`): the Task Manager window and the standalone CorvinTV panel
     both still need them, and `workbench.js`'s `show()`/`sections` logic never depended on the button existing.
3. `projects`/`kb` are untouched: their `docked:` still opens inside the chat (`dockInChat`) - only CorvinTV's
   placement changed, per the operator's request.

## Evidence

- `tests/webview-corvintv-tab.test.mjs`: a new first test proves the plain chat has no `#tab-video` (hidden, not
  just unclickable) while `#tab-chat` is there instead; every other test in the file now opens CorvinTV through a
  `panelMode` message (simulating the Task Manager/standalone-panel host CorvinTV actually runs in now) instead of
  the bare chat, and all still pass unchanged otherwise - CorvinTV's own behavior (templates, jobs, playback, full
  screen) is untouched by this ADR.
- `tests/webview-corvintv-make.test.mjs`, `tests/e2e-live-corvintv.test.mjs`: same `panelMode` simulation added to
  their shared `open()` helper; run against real Chromium (Playwright), all pass.
- `tests/e2e-vscode-corvintv.test.mjs` (real VS Code/Electron, gated behind `VSCODE_EXE` + a live console - not run
  here, neither available in this environment): updated to find the chat webview by `#tab-chat` instead of
  `#tab-video`, and to open CorvinTV through the Windows tree row (`getByRole("treeitem", { name: /CorvinTV/ })`)
  instead of clicking a tab inside the chat frame - not executed against real infrastructure as part of this change.
