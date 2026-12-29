---
id: ide_chat-ADR-0032
status: accepted
depends_on: [ide_chat-ADR-0022, ide_chat-ADR-0029, ide_chat-ADR-0030]
related: [ADR-2368, ADR-2370]
paths:
  - vscode/src/windowsTree.js
  - vscode/package.json
  - vscode/test/windows-groups-suite.js
docs:
  - docs/VSCODE-REFERENCE.md
  - vscode/CHANGELOG.md
---

# ADR-0032 - One Windows menu without duplicates

## Status

Accepted (2026-12-21), at the operator's request: "clean up the side bar where all the panels are - many are redundant. Use the
VS Code version of the console. Then turn it all into one nice menu."

**Amended by ADR-0034 (0.6.63):**

- Tasks, Projects and Knowledge (Workspace) and CorvinTV (now under Plugins) open the console's own pages in the VS Code look,
  instead of being hidden in favour of the IDE-built views.
- The IDE-built views stay reachable (the chat's tabs, "Open Task Manager", layouts) and are the list's fallback when the console
  offers no page.
- `NATIVE_TWIN` now holds only the chat.

**Amended (2026-12-24, operator request: "löse Console im Menü auf und mach die Panels, die unter Console angeordnet sind, auf die
Root-Ebene" - dissolve the "Console" wrapper and put its panels on the root level):**

- The single **Console** group (point 4 below) is gone. Its areas - Overview, Messaging, Assistant, Build, Data, System, ... -
  are now root-level groups of their own, siblings of Chats, Workspace and Plugins, not children of a wrapping entry. The
  sensitive-panel allow entry and the "connect the console" retry row move up with them, as root rows.
- `group:console-vscode` is no longer a row id (`WindowsTree.consoleGroup()` is gone). Each area keeps its existing
  `group:console-vscode:<area>` id, so a person's remembered open/closed state survives the upgrade.
- The person's order of the first three groups (`corvinos.windows.listOrder`) still only covers Chats/Workspace/Plugins; the
  console areas and Settings still always come last, now as several rows instead of one.
- Separately (core console repo, not this plugin): "Audit & Compliance" moved out of the System area into Overview, directly
  under Learnings - so it now shows in the Overview area here too.

It partly supersedes ADR-0030 (the two equal console groups) and amends ADR-0029 (which groups exist).

## Context

After 0.6.49 the Windows list had six root groups:

- **CorvinOS**, with 9 windows.
- **Chats**.
- **Plugin windows**, which is empty on an install without IDE plugin windows.
- **Console panels (VS Code look)** and **Console panels (classic)**, the same 32 pages twice.

Several things were offered twice:

| Twins | Where |
|---|---|
| Task Manager / Projects / Knowledge / CorvinTV (IDE windows) | Console's Tasks, Projects, Knowledge Graph, CorvinTV pages |
| Task Manager | Projects, Knowledge, CorvinTV as separate entries beside it (it holds them as tabs) |
| Settings (IDE) | the console's Settings page, same name |
| Chat, Side chat (in CorvinOS) | the Chats group |
| Plugin windows (IDE) | the plugins' console pages in a "Plugins" area under Console panels |
| every console page | once per look |

## Decision

One menu: **Chats · Workspace · Plugins · Console · Settings**.

1. **Chats** holds the chat, the side chat, the open chat windows and "New chat window".
2. **Workspace** holds the IDE's own views:
   - Tasks (the former "Task Manager": the name now says what opens);
   - Projects, Knowledge, Decision, CorvinTV and Voice Summary.
3. **Plugins** shows each plugin once, sorted by name, with the Marketplace last:
   - its IDE window if it has one;
   - otherwise its console page.
4. **Console** shows the console's own pages in the console's sidebar areas (Overview, Messaging, Assistant, Build, Data, System),
   with the allow entry for sensitive pages. Every row opens the **VS Code look**.
5. **Settings** is the menu's last row.
6. **Nothing twice.**
   - A console page that a Workspace or Chats window already is (`NATIVE_TWIN`) is not listed: chat, initiatives, projects,
     video_producer and corvin_knowledge. The IDE window wins because it opens files, evidence and knowledge references in the
     editor.
   - Those pages stay reachable through "CorvinOS: Open a console panel as a window" and the element control (`console:<id>`).
   - Console pages whose title reads like a Workspace window are named after what they are: "Console settings" and
     "Knowledge (RAG)".
7. **The classic look is a fallback, not a list.**
   - It remains available as the switch in each console window's bar, the setting `corvinos.consolePanels.look`, the commands
     and "Open in the classic console look" in a row's context menu.
   - The inline Compare and Classic buttons on every row are gone.
8. The group ids are kept (`group:core` is Workspace, `group:console-vscode` is Console), so a person's open and closed state
   carries over.
   - `corvinos.windows.listOrder` still orders the first three groups.
   - Its default is now Chats, Workspace, Plugins.

## Alternatives considered

- **Merge the console's Tasks page into the Task Manager instead of hiding it.** This would add a second writer of the same view.
  The IDE window already shows the same KB-projected board.
- **Keep the classic group collapsed at the end.** That still lists every page twice. The operator decided for the VS Code look.

## Evidence

`vscode/test/windows-groups-suite.js` runs twice in a real VS Code against the live console:

- **Arrange phase:**
  - It checks the root order and labels and the Workspace and Chats contents.
  - It checks that no label appears twice across all 35 rows, and that no native twin is listed.
  - It checks that Plugins ends with the Marketplace and that Console has no Plugins area.
  - It checks that every console row opens the VS Code look.
  - Real clicks then open Console, its Build area and Workflows (VS Code look; its row says "open"), open Plugins and close Chats.
- **Restore phase** (after a real restart): the state is kept.

`windows-suite.js`, `console-panels-suite.js`, `console-look-suite.js` and `chat-windows-suite.js` were adapted and are green.
