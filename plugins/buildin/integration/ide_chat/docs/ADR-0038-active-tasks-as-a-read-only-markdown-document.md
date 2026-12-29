---
id: ide_chat-ADR-0038
status: accepted
depends_on: [ide_chat-ADR-0007, ide_chat-ADR-0029, ide_chat-ADR-0032]
related: [CONCEPT-0157]
paths:
  - vscode/src/activeTasks.js
  - vscode/src/activeTasksFormat.js
  - vscode/src/windowsTree.js
  - vscode/src/extension.js
  - vscode/package.json
  - tests/active-tasks-format.test.mjs
docs:
  - vscode/CHANGELOG.md
  - CHANGELOG.md
  - RELEASE-NOTES.md
---

# ADR-0038 - "Active tasks": a Workspace row that opens a read-only Markdown document, not a new window kind

> **Amendment 2 (2026-12-25, 0.6.106/0.6.107): "Running" is a webview board that shows what each run touches.**
> Cards per run (`vscode/src/runningHtml.js`), newest first, dead records under "Stale"; a running card is green, orange
> after 2 min without a sign of life (`active_at`). `kb` lists the KB tasks a run names or touches via `kb.py` or the
> task file; nothing is guessed from changed files. For the operator's own
> live turns and agent sessions the console reports `files` (tool name and path from the Claude Code transcript,
> never content or prompt) and `chat_sid` (`task_sources.py`). A click opens the file or a diff against the last
> commit; only paths and chats named in the last answer can be opened. "Watch live" opens the chat, which receives
> the running turn's stream. Not built: ADR links and a follow mode in the editor. Changes made
> through shell commands are not listed.

> **Amendment (2026-12-25, 0.6.105, operator request: list the running tasks in detail in a 4th side bar section).**
> "Rejected: a new sidebar view" below is overturned: `corvinos.running` ("Running", under "Side chat",
> `vscode/src/runningView.js`) lists every active run grouped by kind, each with its status, duration, start, kind,
> detail and sub-steps. Same read, same read-only rule; it polls every 5s only while visible. The read asks for
> `finished_limit=1`: the console refuses `0` with HTTP 422, so 0.6.104 never showed any data.

## Status

Accepted (2026-12-25), after a Corvin-Knowledge feature request (CONCEPT-0157: "a task manager in the sidebar, with
detail and control over running tasks"). The request as first framed - a fourth top-level sidebar view, a sibling
of the `corvinos.windows` tree - is explicitly **not** what this ADR builds; see "Rejected: a new sidebar view"
below for why.

## Context

The person wants to see what is running right now - chat turns, background tasks, A2A, ACS, workflows - without
hunting through the Command Palette. Two things already cover large parts of this, discovered only while
investigating the request:

- **ADR-0007's Activity view** (`shared/webview/tv-activity.js`, one of the task switcher's seven views) already
  draws exactly this data, typed, with totals and a type filter, polling every few seconds while visible. It reads
  `GET /v1/console/initiatives/tasks`, already allowlisted (`shared/client/corvin-client.mjs` `API_ALLOW`).
- **ADR-0007 decision 2** makes every task view, Activity included, deliberately **read-only**: "No drag and drop,
  no status change... never acted on." The same is true of the console's own Activity page
  (`activity-parts.tsx`) that Activity mirrors - no cancel/resume action exists there either, on either surface.
- **ADR-0032** spent real effort removing duplicate windows from this menu ("Task Manager" was folded into the
  Workspace "Tasks" row on 2026-12-21/24, at the operator's own request: "clean up the side bar... many are
  redundant... one nice menu"). A brand-new top-level "Task Manager" sidebar view, sibling to Windows/Chat/Side
  chat, would recreate exactly the duplication ADR-0032 just removed - Activity already exists, under Workspace →
  (Open) Task Manager → Activity tab.

So the real gap, once this is known, is narrower than first framed: Activity exists but needs the Command Palette
(or re-opening the whole Task Manager tab switcher) to reach, and genuine *control* (cancel/resume) is a separate,
larger, cross-cutting change (different run types need different actions; chat tasks have an abort endpoint today,
workflows/ACS/A2A do not expose one here) that this ADR does not attempt.

## Decision

A one-click way to **see** what is active, as a plain Markdown document, with no control actions - matching what
was actually asked for this round ("die aktiven Tasks durch Klicken sehen, als md").

1. **A new Workspace row, "Active tasks"** (`windowsTree.js` `BUILT_IN`), next to Tasks/Projects/Knowledge/
   Decision/CorvinTV/Voice Summary. Clicking it runs `corvinos.activeTasks.open`.
2. **Not a window.** Every other Workspace row opens a `WorkbenchPanel`/webview through the `places` window/dock/
   tab system (`ownWindow.js`, ADR-0023/0024/0025) - because each of those IS a window with a home to remember. A
   Markdown document is already a normal VS Code editor tab; there is nothing to dock or window-ify. `coreItem()`
   now accepts an optional `b.command` that bypasses the `places` lookup entirely for a row like this one.
3. **A virtual, read-only document** (`vscode.workspace.registerTextDocumentContentProvider`, scheme
   `corvinos-active-tasks`), the same mechanism `extension.js` already uses for a diff's "before" side
   (`BEFORE_SCHEME`). Its content refreshes in place (`onDidChange`) every 8s while the document is the visible
   editor - the same poll interval `tv-activity.js` uses - so reopening it is never required, but nothing polls
   while it is not on screen.
4. **No new backend endpoint, no new allowlist entry.** `GET /v1/console/initiatives/tasks?finished_limit=0` is
   called directly from the extension host through `ctl.client.api(...)` (the same generic, allowlist-enforced
   method the webview relay and `ctl.openEntityRendered` already use) - only the `active` runs are rendered, the
   `finished` ones are left out (this view is about what is running now, not history; `finished_limit=0` keeps the
   answer itself small too).
5. **Read-only, like every task view (ADR-0007 decision 2).** No cancel, no resume, no write of any kind. A future
   ADR may add control for the one run type (`chat`) that already has a cancel endpoint
   (`CorvinClient.cancelTask`); this one does not, so as not to ship a button that works for one run type in five
   and silently does nothing for the rest.
6. **Formatting lives apart from the VS Code wiring** (`activeTasksFormat.js`, no `vscode` import) so it is unit-
   tested under plain Node (`tests/active-tasks-format.test.mjs`), the same split `tasks.js` already uses.

### Rejected: a new sidebar view

A fourth top-level view (`contributes.views.corvinos`, sibling of `corvinos.windows`/`corvinos.chat`/
`corvinos.sideChat`) was the first framing of the request. Rejected because:

- It duplicates Activity, which already shows this data (just less discoverably).
- It contradicts ADR-0032's "one Windows menu without duplicates", decided four days before this request, at the
  same operator's instruction.
- A new top-level view needs its own `TreeDataProvider`/webview, its own group-state persistence - real added
  surface for data the plugin already reads and already renders somewhere.

## Consequences

- One more row under Workspace; no change to any existing row, window or the `places` system.
- The person still reaches full Activity (type filter, finished runs, totals history) through "Open Task Manager"
  - this row is the fast, no-Palette path to "what's active right now", not a replacement.
- Control over a running task (cancel, resume, steer) stays out of scope here; CONCEPT-0157 names it as the next,
  separately-scoped step once a real, per-run-type action set is designed.

## Proof

`tests/active-tasks-format.test.mjs` (empty state, one row per run, `|`/newline escaping so a title can never split
a table row, `duration()` live-vs-measured). `node --test tests/active-tasks-format.test.mjs` and
`node --test tests/release-version.test.mjs` both pass; the full `npm test` run shows no new failure versus the
pre-existing baseline (confirmed by diffing the failing-test names before and after this change).
