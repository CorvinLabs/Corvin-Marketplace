# CorvinOS Chat for JetBrains IDEs (PyCharm, IntelliJ IDEA, ...)

Tool window **CorvinOS** (right side) with the CorvinOS chat, connected to the CorvinOS console
on this computer. Same features as the VS Code extension: streaming answers, chat history,
editor context, tool calls with diffs, voice input (Java Sound, default microphone) and output,
notes to a running answer, and CorvinOS sets itself up when no console runs.

- **CorvinOS installs and starts itself** (plugin docs/ADR-0011): when a project opens and no console answers, `CorvinAutoStart`
  (a `postStartupActivity`) shows the CorvinOS tool window and its chat starts the installed CorvinOS (`corvinos-serve --no-browser`) or
  runs the installer in the Run window "CorvinOS install", without a question (with the Claude Code CLI when it is missing, Linux/macOS).
  The decision is `CorvinSetup.autoSetupPlan`, byte-identical to VS Code's; one run at a time across windows and both IDEs (a lock file
  in `~/.local/state/corvinos-ide`, `~/Library/Application Support/corvinos-ide` or `%LOCALAPPDATA%\corvinos-ide`), at most one automatic
  attempt an hour after a failure, never in an untrusted project (`TrustedProjects`) or a remote-development backend. The card shows the
  steps and, after a failure, the reason and **Retry** - there is no Start button. Turn it off with *Set CorvinOS up by itself* in
  *Settings | Tools | CorvinOS Chat*; then **Install CorvinOS** asks first.

- Needs a JetBrains IDE 2026.3 or newer (build 263+) with the bundled JCEF browser.
- Settings: *Settings | Tools | CorvinOS Chat*.
- Actions: *Tools | CorvinOS* and *Ask CorvinOS About the Selection* in the editor menu.
  No default shortcuts (assign them in the keymap).
- **Attachments:** the paperclip in the chat picks files or a folder (IntelliJ's own file chooser), a drop or a pasted image works too, and
  **Attach to CorvinOS Chat** in the Project view and editor tab menus sends the selected files and folders. A folder is flattened
  (`src/app/main.ts` becomes `src__app__main.ts`; links, `.git`, `node_modules`, `.venv`, `venv`, `__pycache__`, `.idea`, `.vscode`,
  `.gradle` are skipped; at most 200 files, 50 MB each). Files are read and uploaded on a background thread, ten per request. The message
  carries the console's `[Files in the session workdir ...]` block in front of the text.
- **Pictures and files of the chat** (`outputs/chart.png`) are shown inline and can be saved with a save dialog.
- **Activity strip:** background and queued tasks of the open chat (read every 3 s while one runs, 20 s otherwise) and of the other chats
  (every 20 s), only while the tool window is visible; a task can be cancelled there.

## Navigation between code and the knowledge bases (Corvin-Knowledge ADR-2351, ADR-2352, ADR-2353)

The JetBrains side of the IDE navigation (`KbNav.java` and the providers next to it); the VS Code side is `vscode/src/kbnav.js`. What text is a
reference is `KbRefs.java`, a line-by-line port of `shared/webview/kb-refs.js` pinned by the same `tests/kb-refs-cases.json`; the glob rule of
`paths:`/`docs:` is `KbGlob.java`, a port of the console's `kb_nav_index.glob_match_any` pinned by the console's own glob cases.

- **Ctrl+click / Go to Declaration** on `ADR-0001`, `corvin://kb/<project>/ADR-0001`, `kb:<uid>`, a submodule decision path, `repo:<Repo>/<path>`,
  a path with a line suffix or `file.py::name`: PSI references in comments of every language and in plain text (`KbReferenceContributor`),
  `KbGotoDeclarationHandler` everywhere else (string literals, Markdown, YAML). An id carried by two live files resolves to both and the IDE asks;
  a `T-`/`E-`/`I-` id is a link only when a knowledge base knows it. References are marked with the IDE's link style (`KbRefAnnotator`).
- **Quick Documentation** (Ctrl+Q and the hover popup): id, type, status, title, knowledge base, the other live entries of an ambiguous id and
  every other knowledge base that knows the id; all knowledge-base text is escaped (`KbDocumentationTargetProvider`).
- **Code Vision** (`KbCodeVisionProvider`): above line 1 of a code file "N decisions · M concepts · K tasks (R recorded, I inferred)" from the
  console's anchor index; a click lists them and opens the chosen entry. On a knowledge-base file one entry per `paths:` item (*open*, *reveal
  folder*, *list matches* for a glob) and per `docs:` item (*open doc*). *list matches* asks git for the files in a trusted project
  (`KbWalk`, exactly git's view) and otherwise walks the folder (never-source folders skipped, the list marked "may include ignored
  files"), under a cancellable progress.
- **Line Code Vision** (`KbLineCodeVisionProvider`, Corvin-Knowledge ADR-2355): an entry above every anchored line range of a code file
  (`ADR-0314 · title`, or `ADR-0314, ADR-2125 +2`; the tooltip says how each line is bound - declared, named on the line, introduced by a bound
  commit); a click opens the entry, or offers the entries bound to that line. On a knowledge-base file, `Code: n line ranges in m files` lists
  the code locations and opens the chosen one at its line, only inside this window's folders. The rows are read off the daemon's read action.
- **Search Everywhere**: a **Corvin KB** tab finds entries by id or by the words of their title.
- **The chat**: the Knowledge reader asks this host's resolver (`resolveRef`), `openAt` honours the reader's `kbProject`, and the task board's
  evidence chips work (`caps.navChips`: `navEvidenceGet` is answered with the call-site and test file names; a chip's `openEvidence {uid, kind}`
  opens the task's recorded call site or test - the path comes from the anchor index, never from the page). `kind` is `call_site`, `e2e_test`
  or `commit` only, the same set as VS Code and the webview (`KbAnchorContract.EVIDENCE_KINDS`).
- **Anchor-index notice**: when the console could not index a knowledge base, served its index truncated, or skipped many entries, one warning
  per knowledge base and state names it with the console's reason counts (`KbAnchorContract.notice`, the same sentence as VS Code).
- **Links from outside**: `jetbrains://<product>/corvinos/open?ref=<entity reference>[&project=<id>]` (`NavProtocolCommand`), navigate only, with
  the rules of the VS Code URI handler: an entry, never a path; a project the console lists; one link per second; "Opened from a link" in the
  status bar; every refusal one notification.
- **Tools | CorvinOS**: *Refresh Knowledge-Base Links*, *Choose the Repository of This Folder...* (the remembered pick after the git remote and the
  folder name), *Add Knowledge-Base Issue Links...* (asks, then adds one VCS issue-navigation rule: ids in commit messages link to the console's
  Knowledge reader).
- **Data**: `GET /v1/console/projects`, `.../corvin-knowledge/graph?project=<id>`, `.../anchors?project=<id>` (with `If-None-Match`; the index and
  its ETag live in memory only) and `.../ide-nav/repos`, all through `CorvinClient.API_ALLOW`. Read in the background on first use, when older
  than 60 s, and on *Refresh*; providers never call the console. Nothing here writes a file, starts a process or sends a chat message.

### Parity with VS Code (what JetBrains does not do, or does differently)

| VS Code | JetBrains | Status |
|---|---|---|
| Document links in every file | PSI references in comments and plain text; Go to Declaration handler elsewhere | parity of the click; outside comments and plain text Ctrl+hover underlines the IDE's token, not exactly the reference (PSI per language) |
| Hover with *Open* / *Ask in chat* command links | Quick Documentation popup | gap: no command links in the popup (rendered HTML only); *Ask in chat* is not offered |
| Go to References on an id (T-0602) | - | gap: Find Usages on a knowledge-base id is not implemented |
| *Tasks touching this file* command | inside the Code Vision list (recorded and inferred labelled) | no separate command |
| Workspace symbols (Ctrl+T) | Search Everywhere tab "Corvin KB" | uses the legacy `SearchEverywhereContributor`, deprecated in 2026.3 in favour of the Kotlin `SeItemsProvider` API (suppressed in one class; a follow-up) |
| `commits:` lens: the commit's diff (T-0603) | - | gap: commit entries of a KB file get no Code Vision entry; task cards show no `commit` chip (an `openEvidence` with `commit` says "not available") |
| Open the decision behind this line (git blame, T-0605) | - | gap |
| Line level (ADR-2355): hover on every line of a range, *Ask Corvin about this line* | Code Vision entry above the range with a tooltip | gap: no per-line hover and no *Ask Corvin about this line*; the Code Vision entry and its list carry the same entries |
| Refresh on window focus and on a file watcher in a KB folder | on use after 60 s and on *Refresh* | no focus or file-watcher trigger |
| A KB file on another machine: read-only virtual document | - | gap: a notice says the file is not on this machine |
| `vscode://` URI handler, `--open-url` | `JBProtocolCommand` | `jetbrains://` from a browser needs **JetBrains Toolbox**; without it the IDE's own launcher (`pycharm.sh "jetbrains://..."`) delivers the link to the running IDE. No HTTP handler on the built-in server (ADR-2353) |
| The console's *Open in VS Code* link | - | gap by decision (ADR-2353 decision 6): the console links to VS Code only |
| Restricted Mode turns off git features | - | nothing in the JetBrains navigation starts a process, so there is nothing to turn off |
| P1-P3 acceptance numbers | grammar: 1 000 lines in ~3 ms (median, `KbRefsE2E`); index read 80-180 ms against the fixture | the 200-file sample, hover p95 and the 20-ADR / 50-file lens agreement were not measured in PyCharm |

### Real-IDE run

`test/ide-e2e.sh` proves all of the above in a real PyCharm on a private Xvfb display against a sandbox console on port 8798 (`JB_E2E_PORT`;
8799 is the VS Code suite's, 8765 is refused): it builds the fixture of the VS Code suite plus `test/jb-fixture.mjs` (anchors, a repo map), starts
PyCharm with its own `idea.properties`, `-Dawt.toolkit.name=XToolkit`, `WAYLAND_DISPLAY` unset and the plugin ZIP extracted into its plugins folder,
drives it with xdotool and the chat page over CDP (`test/cdp-webview.mjs`, `PLAYWRIGHT_DIR`), takes screenshots with `ffmpeg -f x11grab`, asserts
log lines the plugin writes with `-Dcorvinos.nav.e2e=true`, and stops every process it started by PID. `--console-only CMD` starts only the
sandbox console and the fixture and runs CMD against it (for example `./test.sh`).

```sh
KB_SCRIPTS=<Corvin-Knowledge>/scripts CORVINOS_SERVE=<corvinos-serve> PLAYWRIGHT_DIR=<dir with node_modules/playwright-core> \
  JB_E2E_OUT=<folder for screenshots> bash test/ide-e2e.sh
```

Build: `node ../scripts/build.mjs && ./build.sh` (needs an installed IDE, `IDE_HOME`).
Test: `./test.sh` (client, attachments and task watcher against an isolated sandbox console, `CORVIN_URL`, default
`http://127.0.0.1:8799`; port 8765 is the live console and is refused; `CORVIN_E2E_TURN=0` skips the model turn). It also runs the grammar
(`KbRefsE2E` over `tests/kb-refs-cases.json`, and `tests/print-kb-refs.mjs` vs `PrintKbRefs`: byte-identical references in Node and Java) and the
glob cases (`KbGlobE2E`; with `CORVIN_SRC=<CorvinOS checkout>` also the copy compared with the console's fixture and every answer of
`kb_nav_index.glob_match_any` / `fnmatch` repeated in Java). The live part's project probe must be under the console's own HOME: against the
sandbox of `test/ide-e2e.sh --console-only` run it as `JAVA_TOOL_OPTIONS=-Duser.home=$JB_E2E_HOME ./test.sh`.

Install: the install and Claude Code installer scripts are the same text as the VS Code extension's (`shared/client/setup.mjs`,
`vscode/src/claude.js`); `./test.sh` compares them with `tests/print-plans.mjs` (needs Node), together with the automatic setup's decision,
sentences and per-user folder, and `AutoSetupE2E` checks that its lock and attempt record are shared with the Node side. A folder with its own `docs/` cannot become a Corvin
project (the project assistant says so and offers *Check again*).
