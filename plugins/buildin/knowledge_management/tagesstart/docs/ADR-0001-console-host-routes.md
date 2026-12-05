---
id: tagesstart-ADR-0001
status: proposed
depends_on: [ADR-2267, ADR-2318, ADR-2316]
related: [ADR-0763]
paths:
  - plugins/buildin/knowledge_management/tagesstart/src/tagesstart_core/
  - repo:CorvinOS/core/console/corvin_console/routes/tagesstart_api.py
  - repo:CorvinOS/core/console/corvin_console/web-next/src/pages/tagesstart.tsx
docs:
  - plugins/buildin/knowledge_management/tagesstart/docs/README.md
audit_events: [tagesstart.entry_created, tagesstart.entry_changed, tagesstart.entry_deleted, tagesstart.examples_seeded, tagesstart.examples_removed, tagesstart.welcome_video]
---

# tagesstart-ADR-0001 - The behaviour lives in the plugin, the console is its host

**Status:** Proposed · **Date:** 2026-12-05

## Context

A marketplace plugin can declare a sidebar panel (`console_panel` in `plugin.yaml`), but it cannot ship a React page or
mount HTTP routes: a custom panel needs a page registered in CorvinOS (`COMPONENTS_BY_NAME`), and the generic
inspector or a sandboxed iframe can neither write nor reach the voice routes. CorvinTV and the Knowledge Graph solved
this the same way: the plugin's code lives in the marketplace, a thin CorvinOS router loads it by file path and gates
every route on "installed and enabled for this tenant".

## Decision

1. Everything that is Tagesstart - parser, store, examples, overview, the mirror/resume logic, the video source rule -
   lives in `src/tagesstart_core` and imports nothing from CorvinOS.
2. CorvinOS supplies only the host: store path, the knowledge-base mirror through the existing engines (project KB via
   the bound engine, else the tenant KB), the chat mirror through `chat_runtime.record_side_turn` (extended by an
   optional `artifacts` list for the video), audit-first records, and the page `TagesstartPage`.
3. Status of a knowledge-base task changes only through `kb task` (cancelled on delete, in_progress → done on done).
4. The sentence parser is deterministic; no LLM is called, so a command is free, instant and the same every time.

## Alternatives considered

- **A generic "plugin routes" mount** in the console: the right long-term shape, but a new cross-repo contract and a
  security boundary (in-process plugin code on HTTP) - out of scope for one plugin; the CorvinTV pattern is proven.
- **Iframe panel**: sandboxed `allow-scripts`, GET-only allowlisted reads - cannot add an entry or dictate.
- **LLM parsing in the chat**: costs a turn per entry and is not reproducible; the chat still sees every entry.

## Consequences

- A CorvinOS release is needed for the page and routes; the plugin's behaviour can change without one.
- The routes answer 404 while the plugin is not enabled, so a CorvinOS without the plugin carries no live surface.
