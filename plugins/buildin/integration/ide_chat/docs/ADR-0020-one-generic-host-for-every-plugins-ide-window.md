# ADR-0020: One generic host for every Corvin plugin's IDE window

Status: accepted (2026-12-20) · plugin `integration/ide_chat` · Corvin-Knowledge CONCEPT-0152, ADR-2365, ADR-2366; tasks T-0658, T-0661, T-0663

## Context

Until 0.6.32 every window of this extension (chat, decision, voice summary) was wired into `package.json` and `extension.js`; a new window meant a
new release. Corvin-Knowledge ADR-2365 lets any Corvin plugin declare its own IDE window (`ide_surface`) and ADR-2366 lets windows be shared as
`corvin.surface` files. VS Code cannot create side-bar view ids at runtime; editor tabs it can.

## Decision

- **One host** (`vscode/src/surfaceHost.js`) shows every window the console lists for the tenant: editor tabs created at runtime, plus six
  statically declared side-bar slots (`corvinos.surface.1..6`, hidden by a context key until assigned, titled at runtime).
- **One page** (`surface.html`) draws a window from data only: the spec vocabulary v1 (`shared/webview/surface-spec.js`) and host tools by name
  (`sketch`). No plugin code runs in the webview; the page sends intents (`invoke`, `rate`) that the host relays to the console, which audits
  before acting and records the learning run (ADR-2365). A `chat_prompt` result is put in the chat's message box, never sent for the person.
- **The console steers** through the existing IDE control with three `layout` actions (`surface.open`, `surface.focus`, `surface.close`); the
  person's `corvinos.ide.control` stays the ceiling.
- **Sharing in the IDE**: "Share window..." saves the console's export; "Import surface..." shows the console's preview and confirms with the
  previewed hash only on Install.
- VS Code only for now; the page and the renderer are shared code a JetBrains tool window can host later.

## Consequences

- A new plugin window needs no extension release. Six slots and the generic icon are a VS Code limit.
- Tests: `tests/surface-spec.test.mjs` (renderer in Chromium, the real sketch window), `vscode/test/surface-suite.js` (real VS Code against a
  sandbox console: import with preview, invoke with audit before the learning run, rating, `surface.open`/`close`, share and re-import as an update,
  Cancel installs nothing).

## Rejected

- Rendering plugin-supplied HTML/JS in the page (the reserved `frame` kind): a broad trust boundary; left to its own decision.
- One VS Code extension per plugin: Node-level access outside CorvinOS's gates and a release per plugin.
