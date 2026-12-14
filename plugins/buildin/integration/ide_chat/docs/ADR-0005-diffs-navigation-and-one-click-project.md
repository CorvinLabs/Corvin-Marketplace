# ADR-0005 - Diffs in the chat, navigation with the IDE's own features, one-click project

Status: accepted (2026-12-13)
Depends on: ADR-0001 (thin client), ADR-0004 (attachments, media, tasks, places, settings)

## Context

**Conceptual.** A chat inside an IDE earns its place by what it does to the code: showing what changed and getting the person to the exact place.
The plugin shows and links; the IDE does the navigating (editor, diff viewer, symbol search, breadcrumbs). The same applies to making a folder a
project: one obvious action, the console decides everything else.

**Structural.** The webview still holds no credentials and reads no files. It sends intents (`openAt`, `openDiff`, `gotoSymbol`); the host validates
every field, resolves paths only inside the open folders (relative, or absolute that lies inside; never `..`, never outside) and uses the IDE API.
"Inside" is decided after following symbolic links: locally by the real path, also for a bare file name found by the IDE's file search
(which follows links); in a remote folder, where no local real path exists, a path that runs through a symbolic link below the folder is
refused (each part is checked with `workspace.fs.stat`).
The console already sends the change as unified-diff hunks with file line numbers (`tool_diff`); no server change.

**Implementation.** Decisions below.

## Decisions

1. **A diff is rendered from the hunks**, per file: counts, rows with the new-file line number, removed rows pointing at where they were. Rows and
   the file name are links (`openAt`). A diff without a known file (a shell snapshot) is shown but not linked.
2. **Side-by-side uses the IDE's diff viewer.** The host rebuilds the "before" by undoing the hunks on the file as it is now
   (`shared/client/diffmodel.mjs`, ported 1:1 to Java). Every line the change added or kept must still be at the reported place; otherwise no
   "before" is invented: the file opens at the change and the person is told. A shortened (truncated) diff is never reversed.
3. **Paths and names in answers are links**: `path:line[:col]` (needs a slash or a line number, so `v1.2` and `e.g.` stay text) and inline code that
   looks like a name (snake_case, qualified, call, camelCase/PascalCase). Names go to the IDE's symbol search: one match opens, several are offered,
   none opens the IDE's symbol box prefilled.
4. **Opening sets a real selection** (not only a scroll), so breadcrumbs, outline and "go back" work.
5. **One click for a project.** The host reports `canConvert` (local folder, status known, no project, `docs/` not occupied); the banner runs the
   console's own adopt, features (default template `software-development`) and, only when the visible box is ticked, write access. A `docs/` the
   person owns is explained with a "check again"; nothing is asked of the console then.
6. **Foldable cards** (setup check, activity) keep the person's choice in the view's own storage; the console button returns to the header.

## Consequences

- New webview contract messages (`PROTOCOL.md`); `context` gains `line` and may omit `file`.
- The side-by-side view needs the file unchanged since the edit; otherwise the fallback applies.
- Symbol search quality depends on the IDE's language support for the project.

## Proof

Webview in Chromium (`tests/webview-nav.test.mjs`), the real VS Code suite (`vscode/test/suite.js`: open at line by relative and absolute path,
refusal outside the folder, diff tab with the rebuilt "before", stale diff, symbol search), the Java port and PyCharm check (see the release notes).
