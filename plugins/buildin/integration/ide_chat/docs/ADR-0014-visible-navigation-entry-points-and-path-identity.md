# ADR-0014 - Visible entry points for the code <-> knowledge-base navigation, and one definition of "the same file"

Status: accepted (2026-12-17) · plugin `integration/ide_chat` 0.6.8 (VS Code; the JetBrains port is not built yet)
Depends on: the Corvin-Knowledge decisions behind the navigation (grammar and resolution order, the read-only anchor index per knowledge base, open in IDE,
line anchors) - this ADR does not repeat or change them
Design source: the concept "Visible entry points and a platform-proof path identity" (a delta to the two-way navigation concept)

## Context

**Conceptual.** The navigation already has every mechanism: document links, hover, Go to Definition, Find All References, CodeLens, Ctrl+T, a URI
handler. What a person sees and presses is almost nothing (one editor-context entry; `openRef` and `openKbEntry` are hidden from the palette), and the
one always-on hint, CodeLens, is the one editor feature many people switch off. Separately, "is this the same file?" was answered by luck: an exact string
compare of repository-relative paths, a repository identified only by the last segment of `origin`.

**Structural.** The navigation reads one in-memory anchor index per knowledge base (`AnchorIndex`) and asks it about a file through a `loc`
(`repo`, `repoRel`, `homeRel`, `kbRel`). Every entry point is a view of the same answer, so they share one model; every comparison of paths goes through
one module, so one catalogue can hold it to the same rules in both editors.

**Implementation.** `vscode/src/entrypoints.js` (model, no `vscode` import), `vscode/src/pathid.js` (identity, no `vscode` import, file system injected),
`anchors.js` (folded view), `kbnav.js` (the commands and the lightbulb), `extension.js` (the status-bar item and its context key).

## Decision

1. **Entry points that do not depend on CodeLens.** A status-bar item "decisions and concepts · tasks" for the active file (`$(book) 3 $(checklist) 2`;
   setting `corvinos.kbStatusBar`: `auto` shows it while something names the file, `always`, `never`), an editor-title button (when the context key
   `corvinos.hasAnchors` is set), an explorer entry and the chord `Ctrl+Alt+D` (`Cmd+Alt+D`) all run `corvinos.entryPoints`: ONE grouped list - Decisions,
   Concepts, Tasks (done evidence and inferred, never merged) - plus the actions of the moment ("the decision behind the current line" in a trusted editor;
   "which repository is this folder?" when the repository was guessed from the folder name). A lightbulb action offers the decision behind the line where a
   line carries a knowledge-base id, or on request (`Ctrl+.`) in a file decisions name. All of it reads the in-memory index: nothing calls the console while
   the editor changes.
2. **A file's identity is `{repo, rel}`, compared by a key.** `rel` is repository-relative, `/`-separated, Unicode form C, without `.` or `..`.
3. **Case folds by volume, not by operating system.** `pathid.probeCaseInsensitive(root)` stats the root and the same path with its case swapped; equal device and
   inode means a case-insensitive volume. The result is cached per folder (`KbNav.volumeInsensitive`) and handed to the index as `loc.insensitive`; an index asked
   with `insensitive: true` looks in a lower-cased view of its patterns and its evidence (built on first use). Unknown (no cased letter in the path) keeps the exact
   comparison. Unicode form C is applied on both sides on every volume.
4. **A repository is identified by a fixed order** (`pathid.chooseRepo`): a remote of a map entry (any remote, https and ssh equal), then the name the repository
   commits in a one-line `.corvin-repo` file, then a remote's last segment, then the folder name (a guess, `verified: false`), then the person's remembered
   choice, then Corvin's own source. The old order is kept except that the marker file is new.
5. **Real paths are the platform's own** (`fs.realpathSync.native`: true casing and 8.3 names on Windows; a `\\?\` prefix is stripped).
6. **A moved file is named, never rewritten, and only on the person's own click.** When the person clicks a `paths:` or `docs:` lens of a knowledge-base file and the
   literal file is gone, git is asked (`git log --diff-filter=R -M --name-status`, 300 commits, 4 s, GIT_* removed from the environment, at most five lookups per
   click, trusted windows only) where it went; the new place is offered as "moved from ...". A delivered link (`vscode://...`) starts NO process (ADR-2353 rule 1):
   its offer of `paths:` never asks git.
7. **Nothing here writes a file or sends a message.**

## Consequences

- A person finds the decisions of a file without knowing a feature exists; the same words and groups appear in the status bar's tooltip, the list and the lens.
- On Windows and macOS default volumes an ADR written `Core/Foo.py` now governs `core/foo.py`; on a case-sensitive volume nothing changes.
- A repository with no remote, a fork or a mirror can name itself; a repository identified only by its folder name says so.
- Not done (named, not hidden): the JetBrains port (status-bar widget, gutter markers, `KbPathId.java` on the same catalogue), the reader's persistent action bar and
  task chips, moved-file naming in hover and lens, `git ls-files` expansion of globs, line mapping for `#L42` anchors after edits, a CI matrix on Windows and macOS.
  The Windows-specific hazards (`pathid.windowsProblem`: reserved device names, trailing dot or space, streams) are implemented and catalogued but not yet called
  from the openers, which already refuse streams and `..` through `kbresolve.safeKbPath`.

## Must NOT do

- Decide case-sensitivity from `process.platform`.
- Compare repository-relative paths anywhere outside `pathid.js` / `AnchorIndex`.
- Start a process from a delivered link or from the lens render path.
- Put an absolute path into the anchor index or a deep link.
- Let the status-bar item or the lightbulb call the console.

## Evidence

- `tests/pathid.test.mjs` and `tests/kb-nav-pathid-cases.json` (one catalogue; the probe against stand-in file systems AND the real one, a real git for moves, the
  folded index), `tests/entrypoints.test.mjs`, `tests/host-attachments-tasks.test.mjs` (activation registers the command, the code-action provider and the second
  status-bar item).
- `vscode/test/nav-suite.js` in a REAL VS Code against a sandbox console (`bash vscode/test/nav-e2e.sh`): `entryPoints` (the item's text, the grouped list, the
  accepted row opening the decision, the lightbulb through `vscode.executeCodeActionProvider`, the contributed menus and chord, the folder's identity and volume
  probe) and `movedFile` (a link offers nothing for a moved file and starts no process; the lens click opens the file at its new place).
