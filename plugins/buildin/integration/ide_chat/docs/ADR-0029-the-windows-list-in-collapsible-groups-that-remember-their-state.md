---
id: ide_chat-ADR-0029
status: accepted
depends_on: [ide_chat-ADR-0022, ide_chat-ADR-0028]
related: [ADR-2368]
paths:
  - vscode/src/windowsTree.js
  - vscode/test/windows-groups-suite.js
docs:
  - vscode/CHANGELOG.md
---

# ADR-0029 - The Windows list in collapsible groups that remember their state

## Status

Accepted (2026-12-21), on the operator's request: "everything is on one level - make groups that can be collapsed".

**Amended by ADR-0032 (0.6.57):** the groups are now Chats, Workspace (formerly CorvinOS, same id `group:core`), Plugins, Console
(`group:console-vscode`) and the Settings row. The collapsing and remembering described here is unchanged.

**Amended by ADR-0032 (2026-12-24):** the single "Console panels" group is dissolved - its sub-groups (one per console area) are
now root-level groups of the list directly, not nested under a `group:console-vscode` parent. The collapsing and remembering
described here (point 3-4) still applies to each area group individually; only the nesting in point 1 is gone.

## Context

With every console panel in it (ADR-0028), the Windows list grew past 40 entries. Three of its four groups were hard-set to
`Expanded` and opened again on every refresh. The list was registered as a bare data provider, so it never learnt what the
person collapsed. The 29 console panels sat flat in one group.

## Decision

1. **Every group collapses on its own.** The groups are CorvinOS, Chats, Plugin windows and Console panels. Console panels has
   one sub-group per console area, the console's own sidebar groups: General, Plugins, Messaging, Assistant, Build, Data, System.
   The sensitive-panel allow entry stays directly under Console panels.
2. **Defaults keep the list short.** CorvinOS starts open. Every other group starts closed unless it holds a window that is open
   right now.
3. **The person's choice wins and is remembered.** The list is a tree view (`createTreeView`, with Collapse All), and its
   expand/collapse events are stored per group id. A refresh never reopens what the person closed.
4. **The state is kept in a file** (`globalStorage/windows-groups.json`), written at once and atomically, as the window layout is
   (ADR-0025). `globalState` is only a fallback: VS Code writes it lazily and lost it on the restart in the test.

## Evidence

`vscode/test/windows-groups-suite.js` runs two real VS Code starts with one profile against the live console. The first start
checks the defaults; real clicks on the rows then open Console panels and its Plugins area and close CorvinOS, and a refresh keeps
that. After the restart, CorvinOS is still closed and the two opened groups are still open.
