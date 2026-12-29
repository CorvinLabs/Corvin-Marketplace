---
id: ide_chat-ADR-0039
status: accepted
depends_on: [ide_chat-ADR-0017, ide_chat-ADR-0021, ide_chat-ADR-0038]
related: [CONCEPT-0157]
paths:
  - vscode/src/openFile.js
  - vscode/src/extension.js
  - vscode/src/decisionView.js
  - vscode/src/runningView.js
  - vscode/src/kbnav.js
  - vscode/src/sideChat.js
  - vscode/src/surfaceHost.js
  - shared/webview/decision.js
  - shared/webview/markdown.js
docs:
  - vscode/CHANGELOG.md
---

# ADR-0039 - One opener for every link to a file

## Status

Accepted (2026-12-26), at the operator's request: every link must open its file, Markdown in the CorvinOS Markdown view, code as code,
changes side by side.

## Context

Each view opened files its own way, and each failed its own way:

- Links in the side chat and in plugin windows did nothing: no click handler.
- The chat refused every file outside the open folders, although runs work in other checkouts all the time.
- "Running" compared with `HEAD`: empty as soon as the run had committed. Images and binary files gave an error. A click on a file the
  last poll no longer named did nothing.
- The Markdown panel dropped `#section`, resolved relative links from the open folder instead of the document, and drew no tables.
- VS Code draws a diff inline below 900 px, which is the usual width beside the side bar.

## Decision

1. **One place** (`openFile.js`) finds a file, decides how it is shown and builds comparisons. Views only pass the click on.
2. **Finding**, in this order: the document's own folder, the open folders, the checkouts this window knows (open folders,
   knowledge bases, files the console named). Several matches are asked, never guessed. A path whose worktree is gone opens the same file
   in a known checkout and says so.
3. **What opens without a question:** a file in a git checkout, or one the console named. Credentials (the attachment rules) and
   everything else are asked about first. This replaces the flat refusal outside the open folders; symbolic links are followed before
   the decision.
4. **Showing:** Markdown rendered in the Markdown panel, at the section or line; `corvinos.decisionView: file` still gives the raw
   file, and so does the panel's source button. Folders in the explorer, everything else in the editor VS Code has for it.
5. **Comparing:** the last commit before the run began against the file now; without a run, the last commit, or the version before the
   last commit that changed the file. New and deleted files have an empty side.
6. **Side by side always:** the extension sets the defaults `diffEditor.renderSideBySide: true` and
   `diffEditor.useInlineViewWhenSpaceIsLimited: false`. The person's own setting still wins. It applies to every diff in VS Code.
8. **Comparisons open in a window of their own** (0.6.112, operator request), from "Running" and from the chat alike
   (`corvinos.diff.openIn: tab` keeps them tabs). The same comparison asked for again replaces its window.
7. **Never silent:** what cannot be opened is said, as a notification when the chat is not on screen.

## Consequences

- A comparison includes changes that were already uncommitted when the run began; git does not know that moment.
- Markdown over 200 000 characters opens as text. In Restricted Mode git is not run, so there are no comparisons.
- JetBrains: only the shared renderer (tables) changes.

## Proof

`vscode/test/open-suite.js` clicks every kind of link in a real VS Code against a sandbox console (31 checks);
`tests/open-file.test.mjs` covers the rules of point 3.
