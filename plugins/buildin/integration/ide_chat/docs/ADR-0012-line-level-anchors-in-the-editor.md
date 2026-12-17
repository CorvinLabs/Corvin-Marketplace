# ADR-0012 - Line-level anchors in the editor: lenses, hovers and exact jumps, in both directions

Status: accepted (2026-12-17)
Depends on: ADR-0005 (diffs, navigation), Corvin-Knowledge ADR-2352 (anchor index), ADR-2355 (code line anchors)

## Context

**Conceptual.** The file-level navigation of 0.6.0 answers "which decisions constrain this file". The question a person asks while reading code is
"why is THIS line here", and the question while reading a decision is "where, exactly, is this in the code". A line is bound to knowledge by the
author (declared), by the id written on it (mention), or by a commit the entry names (blame); the editor shows which, so a weak binding is never
presented as a strong one.

**Structural.** The plugin stays a thin client: the console serves the rows (`GET .../code-anchors`), the editor decides what to show. One new
module pair: `vscode/src/lineanchors-core.js` (no editor dependency: the request url, which rows carry a line, which cover a line, the lens title,
the chat prefill) and `vscode/src/lineanchors.js` (the providers and commands). It sits NEXT TO `kbnav.js` and reuses its repository-to-folder
and workspace-containment helpers; the file-level layer is unchanged. JetBrains follows with `KbLineRows.java` (the same rules, tested on
the same cases) and `KbLineCodeVisionProvider.java` (decision 7).

**Implementation.** Decisions below.

## Decisions

1. **One question per request**: one entity, or one file. The editor filters the line locally, so one answer serves every lens, hover and pick of
   that file for 45 seconds (20 when the console did not answer). The relay allowlist admits exactly those two shapes.
2. **Code to knowledge.** A lens above the first line of every anchored range (`ADR-0314 · title`, or `ADR-0314, ADR-2125 +2`; at most 60 per
   file), a hover on every line of a range (entry, status, kind of binding in words, commit, symbol), `Knowledge bound to this line`, and
   `Ask Corvin about this line`, which puts the bound entries and the core of each Decision into the chat input - nothing is sent.
3. **Knowledge to code.** A knowledge-base file gets `Code: n line ranges in m files`; its pick groups the rows by kind and the chosen row opens
   at its exact lines (a selection, so breadcrumbs and "go back" work). A `declared:` pick opens the entry's own `anchors:`.
4. **A row is data.** Its path is joined only onto a folder the window has open, after links are followed, and refused otherwise with a notice.
   A `mention` row's id is searched again in the live document within 60 lines, so an unsaved edit that moved the line does not send the person
   to the wrong one; when it is gone the row's enclosing symbol is used; when that fails the file opens near the recorded line and the result says
   `approx`. Nothing is invented.
5. **Text from a repository never reaches a hover as markup**: angle brackets are replaced, the rest escaped, and the only command a hover link may
   run is `corvinos.openLineAnchor`.
6. **No second setting.** `corvinos.kbNavigation: false` turns the line layer off with the rest.
7. **JetBrains (amended 2026-12-17).** A second Code Vision provider shows the same entries above each anchored range and `Code: n line
   ranges in m files` on a knowledge-base file; a click opens the entry or the code location (inside this window's folders, after links).
   The rows are read OFF the daemon's read action: a miss starts the read in the background and restarts the daemon when it arrives. The
   Java client admits exactly the two request shapes of the JavaScript one. Gaps by decision: no per-line hover, no *Ask Corvin about this
   line* (the Quick Documentation popup carries no command links).

## Consequences

- A console without `/code-anchors` (older, or a KB without an index) shows no line lenses; the file-level layer is unaffected.
- The rows describe the committed HEAD; uncommitted edits shift lines, hence decision 4.
- JetBrains has the line entries in Code Vision, not a per-line hover (decision 7).

## Proof

JetBrains: `jetbrains/src/test/java/.../KbLineRowsE2E.java` (run by `jetbrains/test.sh`) and two steps of `jetbrains/test/ide-e2e.sh` in a real PyCharm.

`tests/lineanchors.test.mjs` (relay shapes accepted and refused, row selection, lens titles, markup safety, chat prefill) and `vscode/test/nav-suite.js`
in the real VS Code against a sandbox console that serves a line index built by the real `code_anchors.py`: lenses and hovers by text and by commit,
the lens opening the entry, KB to code opening line 2 and the 15-line commit range, a moved mention found again, an unopenable row explained,
and the existing file-level assertions unchanged.
