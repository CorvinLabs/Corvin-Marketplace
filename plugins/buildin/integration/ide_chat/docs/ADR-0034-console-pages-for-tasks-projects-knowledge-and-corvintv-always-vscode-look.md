---
id: ide_chat-ADR-0034
status: accepted
depends_on: [ide_chat-ADR-0028, ide_chat-ADR-0030, ide_chat-ADR-0032]
related: [ADR-2368, ide_chat-ADR-0023]
paths:
  - vscode/src/windowsTree.js
  - vscode/test/console-workspace-suite.js
  - vscode/test/windows-groups-suite.js
docs:
  - vscode/CHANGELOG.md
---

# ADR-0034 - The console's own pages for Tasks, Projects, Knowledge and CorvinTV; every console page in the VS Code look

## Status

Accepted (2026-12-21), at the operator's request: "use the console's panels for tasks, projects, knowledge graph, CorvinTV because they
are nicer, but in the VS Code style. CorvinTV goes under plugins. Every panel taken over from the console must look VS Code style."

It amends ADR-0032, which had hidden these console pages in favour of the IDE-built views.

## Decision

1. The Windows list's rows open the console's own pages, through the pass-through of ADR-0028 and in the VS Code look of ADR-0030:

   | Row | Group | Console page |
   |---|---|---|
   | Tasks | Workspace | `initiatives` |
   | Projects | Workspace | `projects` |
   | Knowledge | Workspace | `plugin-corvin_knowledge` (the Knowledge Graph) |
   | CorvinTV | Plugins | `plugin-video_producer` |

   - CorvinTV moved from Workspace to Plugins because it is a plugin.
   - None of the four is listed a second time under Console or Plugins.
2. **The IDE-built views are kept, not replaced.** The WorkbenchPanel versions of Tasks, Projects, Knowledge and CorvinTV (ADR-0023)
   can open files, task evidence, symbols, diffs and knowledge references in the editor, which a console page cannot. They stay
   reachable in several ways:
   - the chat's own Tasks / Projects / Knowledge / CorvinTV tabs;
   - "CorvinOS: Open Task Manager";
   - the layout presets (Workbench / Detached);
   - `core:<id>` for the element control and the saved layout.

   A list row falls back to the IDE-built view when the console offers no such page (not connected, or the plugin is not
   installed). Nothing is lost.
3. Decision and Voice Summary stay IDE-built. They have no console counterpart.
4. **Standing rule: every panel taken over from the console appears in the VS Code look.**
   - Every console row in the list opens `corvinos.consolePanel.openVsLook`, and `corvinos.consolePanels.look` defaults to `vscode`.
   - A new console page added to the list must go through `consoleItem()`, which enforces this.
   - The classic look remains only as an explicit per-window switch and a context-menu command. It is never what a row opens.

## Evidence

`vscode/test/console-workspace-suite.js` runs in a real VS Code against the live console:

- **The list:** Workspace reads Tasks, Projects, Knowledge, Decision, Voice Summary; the first three are console pages, and CorvinTV
  is under Plugins as `plugin-video_producer`. No label appears twice.
- **The pages:** a real click on each of the four rows opens the console page. Read over CDP, each page is in the VS Code look
  (`data-ide-look="vscode"`) with its real content, not the console's transient "Page not found" before its plugin manifest loads.
- **The IDE-built view:** "Open Task Manager" still opens the IDE-built Task Manager.

`windows-groups-suite.js` (arrange and restore) and `windows-suite.js` were adapted and are green.
