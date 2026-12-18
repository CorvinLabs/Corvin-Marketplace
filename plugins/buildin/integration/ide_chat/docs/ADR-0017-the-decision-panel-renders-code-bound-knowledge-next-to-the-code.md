# ADR-0017: The Decision panel renders code-bound knowledge next to the code

Status: accepted (2026-12-18)

## Context

Code is already bound to knowledge-base entries (ADRs, concepts, tasks) through CodeLenses, hovers and Ctrl+click (plugin ADR-0006,
ADR-0014, ADR-2351/2352). Every one of those entry points, down to `KbNav.openEntity`, ended the same way: the entry's raw `.md` file
opened as a plain editor tab. A decision's own cross-references (`[ADR-0042](ADR-0042)`) rendered as plain text there too - the console
already serves the same content rendered, with its title, status, relations and the paths it constrains, to the chat's own reader
(`shared/webview/workbench.js::renderDoc`), but nothing on the code side reached it.

## Decision

- `KbNav.openEntity` tries a rendered view first (`ChatController.openEntityRendered`); only when that is unavailable - the setting
  is `"file"`, the console is not connected, or the fetch failed - does it fall back to the raw file exactly as before. The console
  holds the content independently of whether the entity's file exists on this machine, so the rendered path also works for an entry
  whose file could not be found locally (previously an error notice with nothing shown).
- `corvinos.decisionView` (`"panel"` default, `"chat"`, `"file"`) names where it is shown:
  - **panel**: a new, dockable `WebviewView` (`corvinos.decision`) - its own small bundle (`shared/webview/decision.js` +
    `decision-view.html`), independent of the chat, so opening a decision never interrupts an open conversation. Being a
    registered view, a person can drag it to any side bar or the panel area themselves, same as the chat view.
  - **chat**: the existing reader, reached by revealing the chat and pushing `{type: "openDoc", key, pid}` into it
    (`workbench.js`'s already-existing `openDoc`, one new incoming-message branch).
  - **file**: unchanged pre-ADR-0017 behaviour.
- The panel reuses the chat's rendering primitives (`markdown.js`, `kb-refs.js`) and CSS classes (`.rd-title`, `.rd-meta`, `.rd-box`,
  `.md`), not the panel's own copy, so a change to how a decision is styled or a link is turned into a click needs one edit, not two.
  It does **not** reuse `workbench.js::renderDoc` itself (relations, "Linked from/to", recursive reference-click resolution): that
  function is tied to the chat's `ctx`/ambient project state, and factoring it out was a larger, riskier change than this ADR's
  scope. The panel renders title, status, project, the Markdown body and the first constraining file path; clicking a knowledge
  reference inside the body still works (`openRef`, resolved by the host exactly as a Ctrl+click is), it just does not show the
  full relation lists the chat's reader does. A future ADR may extract a shared reader module if that gap is worth closing.
- VS Code only. JetBrains ships no tool window for this (its "In the code" / rendered-reader need is already met by the console tab
  inside the IDE); extending this there is a separate, explicitly scoped decision, not an accidental side effect of this one.

## Rejected

- Always opening the panel and never the raw file: an ADR is still a file someone edits; `"file"` stays available and is the
  automatic fallback when the console cannot be reached, so the feature never blocks editing.
- Building the panel on VS Code's native Markdown preview (`vscode.open` + "Open Preview"): correct rendering, but it is not "im
  Plugin selbst" - no title/status/project chip, no click-through for a knowledge-entity reference, and a second renderer to keep
  in sync with the chat's.

## Consequences

- A person who prefers the raw file (to edit it, or because they dislike a second panel) sets `corvinos.decisionView: "file"`.
- The panel is blank until the console is connected and something has been opened at least once; it does not pre-load an entity on
  its own.
- `tests/decision-view.test.mjs` (Playwright, same harness as `tests/webview-workbench.test.mjs`) covers the panel's own rendering
  and click-to-message mapping; `KbNav.openEntity`'s three-way fallback has no VS Code-API-level test yet (would need the project's
  `fake-vscode.cjs` harness extended for `WebviewView`), named here rather than left silently uncovered.
