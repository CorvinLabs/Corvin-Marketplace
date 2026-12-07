---
id: daily_start-ADR-0001
former_ids: [tagesstart-ADR-0001]
status: proposed
depends_on: [ADR-2267, ADR-2318, ADR-2316]
related: [ADR-0763]
paths:
  - plugins/buildin/knowledge_management/daily_start/src/daily_start_core/
  - repo:CorvinOS/core/console/corvin_console/routes/daily_start_api.py
  - repo:CorvinOS/core/console/corvin_console/web-next/src/pages/daily-start.tsx
docs:
  - plugins/buildin/knowledge_management/daily_start/docs/README.md
audit_events: [daily_start.store_migrated, daily_start.entry_created, daily_start.entry_changed, daily_start.entry_deleted, daily_start.examples_seeded, daily_start.examples_removed, daily_start.welcome_video]
---

# daily_start-ADR-0001 - The behaviour lives in the plugin, the console is its host

**Status:** Proposed · **Date:** 2026-12-05

> **Note 2026-12-06 - renamed to Daily Start:** tagesstart -> daily_start. This record was `tagesstart-ADR-0001`
> (plugin "Tagesstart" 1.0.0, routes `/v1/console/tagesstart/*`, audit events `tagesstart.*`, host
> `routes/tagesstart_api.py`, page `pages/tagesstart.tsx`). From 1.1.0 the plugin is "Daily Start" (`daily_start`,
> `/v1/console/daily-start/*`, `daily_start.*`, `routes/daily_start_api.py`, `pages/daily-start.tsx`); the decision
> itself is unchanged. The paths below name the renamed files. The earlier events stay in existing audit chains under
> their old names.

> **Note 2026-12-06 - review round 1 (1.2.0):** decision 2 is narrowed: the knowledge-base mirror goes ONLY to the
> project `daily-start` (setting `kb_project`), never to the tenant's own knowledge base (for the operator that is a
> repository pushed to GitHub; personal entries must stay on the machine and erasable). Without the project, entries
> stay in the plugin and are written once it exists. A task's status is changed only in the knowledge base it was
> written to and only on the task with the recorded uid (host protocol `host_api = 2`: `kb_create` returns
> `{ref, uid, where}`, `kb_cancel(entry, reason)`, `kb_done(entry)`, `KbMismatch`). Locks for a store are held by the
> host, not by the reloaded plugin package.

> **Note 2026-12-06 - review round 2 (1.2.1):** decision 2 is refined, not changed: a status change goes to the
> knowledge base the task LIVES in (`kb.where`), also after `kb_project` changed, while that project is registered; a
> project that is no longer registered makes it `detached`. A create is idempotent per entry (the host searches the
> entry's key line in the task body before and after a write). A plugin without `HOST_API` (before 1.2.0) gets no
> knowledge-base writes from a current console. `POST /examples` takes the person's time zone.

> **Note 2026-12-06 - review round 3 (1.2.2):** the decisions stand. Two additions to the host contract: an example
> seeded without the person's zone is `floating` and is not mirrored until the host calls `pin_floating(tz)` with a zone
> the BROWSER sent (`POST /sync {"tz"}` - the panel's first load -, `POST /command` / `POST /examples` with `tz`), never
> the host's own; and the welcome-video route decides 422/502 from `VideoSourceError.kind`, not from the error's text
> (a plugin without `kind`: only its exact refusal sentences are 422).

> **Note 2026-12-07 - review round 4 (1.2.3):** the decisions stand; the host contract is unchanged. The host now checks
> "is anything floating?" and calls `pin_floating(tz)` while holding the store's `mirror_lock` (the order every sync
> takes: mirror, then store), so two panel loads at once audit one `daily_start.entry_changed to: zone_fixed`. The
> parser changes of 1.2.3 stay inside the plugin.

> **Note 2026-12-07 - review round 5 (1.2.4):** the decisions stand. One change to the host contract: in `POST /sync`
> and `POST /examples` the zone is a hint - a well-formed name the host cannot resolve (`Etc/Unknown`, which Chromium
> reports on some hosts) is "no zone": nothing is fixed, the sync runs, and the name comes back as `zone_unknown`
> (it answered 422 and the panel's first load failed). `POST /command` still refuses an unresolvable zone (422, with a
> sentence saying what to do) rather than place a time in another zone; the 1.2.4 panel sends the browser's UTC offset
> instead of `Etc/Unknown`. The parser's closed principle (1.2.4) stays inside the plugin.

## Context

A marketplace plugin can declare a sidebar panel (`console_panel` in `plugin.yaml`), but it cannot ship a React page or
mount HTTP routes: a custom panel needs a page registered in CorvinOS (`COMPONENTS_BY_NAME`), and the generic
inspector or a sandboxed iframe can neither write nor reach the voice routes. CorvinTV and the Knowledge Graph solved
this the same way: the plugin's code lives in the marketplace, a thin CorvinOS router loads it by file path and gates
every route on "installed and enabled for this tenant".

## Decision

1. Everything that is Daily Start - parser, store, examples, overview, the mirror/resume logic, the video source rule -
   lives in `src/daily_start_core` and imports nothing from CorvinOS.
2. CorvinOS supplies only the host: store path, the knowledge-base mirror through the existing engines (the project
   KB via the bound engine - no other KB, see the 1.2.0 note), the chat mirror through `chat_runtime.record_side_turn` (extended by an
   optional `artifacts` list for the video), audit-first records, and the page `DailyStartPage`.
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
