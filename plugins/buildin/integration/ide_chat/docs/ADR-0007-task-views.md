# ADR-0007 - The task views: List, Board, Table, Timeline, Graph, Team, Activity

Status: accepted (2026-12-14), extends ADR-0006 (IDE workbench)
Depends on: ADR-0001 (thin client), ADR-0006

## Context

**Conceptual.** The console's Tasks page shows one set of work items through seven views. A person working in the IDE wants the same views
without opening the console. The plugin shows and links; the console remains the only writer (a task moves with the knowledge base's own
`kb task` state machine), so every view is read-only.

**Structural.** The webview has no credentials and calls nothing itself: every read goes through the host relay, which accepts only the
allowlisted, read-only requests of `API_ALLOW` (Node: `shared/client/corvin-client.mjs`, PyCharm: `CorvinClient.java`, kept equal by tests).
The five views over the project's items (List, Board, Table, Timeline, Graph) need no new endpoint; Team and Activity add four read-only ones.

**Implementation.** Decisions 1 to 5.

## Decisions

1. **One switcher, one contract.** The Tasks tab has a row of symbols (each with a tooltip and an aria-label) that switches the view. Each view is a
   file `shared/webview/tv-<name>.js` that registers with `CorvinTV` (`tv-0-common.js`: the registry and the shared encodings) and is drawn into a
   host element with an `env` (items, filter, `open`, `ask`, the relay). Each file is its own `<script>`: a mistake in one view cannot stop another.
   The choice is remembered per webview; a view that throws or is missing says so and the switcher keeps working.
2. **Read-only.** No drag and drop, no status change, no team administration. Opening a card reads it in the reader; the chat symbol hands it to the chat.
3. **The console's mappings, not new ones.** Status is the only data colour (the console's hues; "open" is a hollow mark, never a fill; status is never
   colour alone), priority an ordinal amber ramp, unknown store values render as themselves. The Graph is the console's tree layout
   (one graph per initiative), the Timeline its `buildTimeline`, Team its week and history logic, Activity its unified run list.
4. **Added read-only endpoints** (all GET): `task-tracking/team/members?scope=project:<id>`, `task-tracking/kb/week?scope=project:<id>[&week=YYYY-Www]`,
   `task-tracking/items/<id>/kb-history`, `initiatives/tasks[?types&finished_limit&finished_since]`. Activity reads the tenant's runs (what the console shows
   under Activity), so it is the one view that is not limited to one project; it is polled only while visible and never with overlapping requests.
5. **Projects follows Chat** in the tab row (Chat, Projects, Tasks, Knowledge).

6. **Lifecycle and load (amended 2026-12-14 after the release review).** A view is disposed when the Tasks tab is left or the reader opens, and drawn again on
   return (Activity polls only while drawn; the graph's window listeners go with it). The filter applies after a 200 ms pause in typing (Enter applies it at once);
   Team data is cached per project and read again only with the refresh symbol (`env.reload`). A read error is written into the view that asked, never into another tab.

## Consequences

- Seven views in a side bar of 360 px: Columns stack, wide ones scroll inside their own container, nothing makes the page wider.
- A change of an encoding in the console is not picked up automatically; the files name their console source.
- Not done: moving tasks, adding or verifying team members, linking runs to items.

## Proof

`tests/tasks-switcher.test.mjs` (order, contract, remembered choice, allowlist), one test file per view (`tests/tv-*.test.mjs`), the Java allowlist in
`jetbrains/test.sh`, and the real IDEs (see the release notes).
