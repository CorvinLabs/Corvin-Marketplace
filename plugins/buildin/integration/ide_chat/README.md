# IDE Chat — CorvinOS in VS Code and PyCharm

The CorvinOS chat inside the IDE. Two thin clients — a VS Code extension and a JetBrains plugin
(PyCharm, IntelliJ IDEA and the other IntelliJ-based IDEs) — share one chat view and connect to the
CorvinOS console running on the same computer. All chat logic, models, tools and gates stay in
CorvinOS; the plugins relay, render and record.

**CorvinOS installs and starts itself.** When the IDE starts (VS Code) or a project opens (JetBrains) and no CorvinOS console runs on this
computer, the plugin starts the installed CorvinOS, or installs it from github.com/CorvinLabs/CorvinOS with its official installer in a
terminal / Run window you can watch - no question asked, at most one attempt at a time and, after a failure, at most one automatic attempt
an hour. Turn it off with `corvinos.install.auto` (VS Code) or *Set CorvinOS up by itself* (Settings | Tools | CorvinOS Chat). See
[ADR-0011](docs/ADR-0011-corvinos-installs-itself-with-the-plugin.md).

![icon](shared/icon/corvinos-chat-256.png)

## Features

| Feature | VS Code | JetBrains |
|---|---|---|
| Streaming answers (Markdown, code blocks with Copy / Insert at cursor) | yes | yes |
| Chat history: open, switch, start, delete console chats | yes | yes |
| Editor context: active file, selection, open editors (switchable) | yes | yes |
| Cost and efficiency chip in the header (`$1.23 · 88% cache`): the chat's complete cost, subagents included, and the share of input read from the prompt cache; details on click (docs/PROTOCOL.md "Cost and efficiency chip") | yes | yes (same webview) |
| Tool calls with file diffs (line numbers, jump to the code, the IDE's side-by-side diff) | yes | yes |
| Paths and code names in answers open the file at the line / the IDE's symbol search | yes | yes |
| Voice input (push to talk, transcript sent) | yes (arecord / ffmpeg) | yes (Java Sound) |
| Voice output (answers read aloud) | yes | yes |
| Note to a running answer (`/btw`), stop an answer | yes | yes |
| CorvinOS installs and starts itself when no console runs (setting to turn it off; then Install asks first) | yes | yes |
| Onboarding view while CorvinOS is set up: steps with live state, elapsed time, where the output is, the next automatic attempt, Repair (no Retry button) | yes | yes |
| Connection row: Claude Code (version, ready) and the Corvin console (address, connected) | yes | yes |
| Project picker in the message box row: search, the chat's project marked, projects that cannot be attached yet shown disabled with the reason | yes | yes (same webview) |
| Voice summary on from the first start | yes | yes |
| All console slash commands, with a command list as you type | yes | yes |
| Setup card: Claude Code installed and signed in, voice ready | yes | yes |
| One click: make the open folder a Corvin project (knowledge base, tasks, rules), chat attached, edits with consent | yes | yes |
| New project from a template, opened afterwards | yes | project is created; open it with File > Open |
| Tasks, Knowledge (search, graph, reader with `paths:` into the code) and Projects tabs (ADR-0006) | yes | yes |
| Ids in answers (`ADR-0042`, `T-0007`, `corvin://kb/<project>/ADR-0001`, `kb:<uid>`) open the reader; one reference grammar for every view (`shared/webview/kb-refs.js`, docs/PROTOCOL.md "Reference grammar") | yes (resolved by the editor's resolver: the project's entry first, the other knowledge bases named, a pick between two live entries) | yes (same webview; resolved by the IDE's resolver, as in VS Code) |
| Corvin references in ANY file are links: Ctrl+click, hover (title, status, knowledge base, "also in"), Go to Definition, Ctrl+T finds entries by id or title (setting `corvinos.kbNavigation`) | yes | yes (Ctrl+click / Go to Declaration, Quick Documentation, Search Everywhere tab "Corvin KB"; no Find Usages - see jetbrains/README.md "Parity") |
| A status-bar item, an editor-title button, an explorer entry and `Ctrl+Alt+D` open ONE list of the decisions, concepts and tasks that name the active file; the lightbulb offers the decision behind a line (setting `corvinos.kbStatusBar`); case differences on Windows and macOS volumes, decomposed Unicode names and repositories without a remote are handled; a moved file is found again from a `paths:` lens (`docs/ADR-0014`) | yes | no (planned) |
| Line 1 of a file: which decisions and concepts constrain it (`paths:`) and which tasks touch it (recorded evidence vs inferred from the epic), lenses on a knowledge-base file's `paths:` / `docs:` - from the console's anchor index | yes | yes (Code Vision) |
| Line level (ADR-2355): a lens above each anchored line range, a hover that says how the line is bound (declared, named on the line, introduced by a commit the entry lists), *Knowledge bound to this line*, *Ask Corvin about this line*, and from a knowledge-base file *Code: n line ranges* that opens the exact lines | yes | Code Vision above each range and on a knowledge-base file; no per-line hover, no *Ask Corvin about this line* |
| Find All References on an id | yes | not yet |
| A knowledge-base file's `commits:` entries open as one multi-file diff | yes | not yet |
| Opening a decision, concept or task from the code renders it as Markdown next to the code, not the raw file (ADR-0017): a dockable Decision panel by default, or the chat's reader (`corvinos.decisionView`) | yes | no (opens the file, as before) |
| Corvin operates plugin windows: reads them, fills declared fields, presses declared buttons, uses tools like the sketch - each change only after your yes in VS Code's question (ADR-0026, Corvin-Knowledge ADR-2367) | yes | not yet |
| Every console panel as a VS Code window (Windows list > Console panels, from the running console; sensitive pages only after you allow them) and one settings menu with Editor, CorvinOS and Plugins (ADR-0028, Corvin-Knowledge ADR-2368) | yes | not yet |
| Autonomous control in levels (Settings > CorvinOS > Autonomy: off, fill, press): once you arm it for a chat and a time, Corvin fills fields - and at level press presses safe buttons in vetted windows - without asking each time; it never sends the chat, rates, consents, runs commands or edits files on its own; status bar with Stop, everything logged (ADR-0027, Corvin-Knowledge ADR-2369) | yes | not yet |
| Your window arrangement is saved and restored at start (chat windows with their chats included); ready-made layouts Focus / Workbench / Detached; docked windows as one block; Settings > Windows & Layout (ADR-0025) | yes | not yet |
| Several chats at once: "New chat window" opens an independent chat beside the others (own conversation, docked or in its own window); Projects, Knowledge and CorvinTV each in a window of their own (ADR-0024) | yes | not yet |
| Every window (chat, Task Manager, side chat, Decision, Voice Summary, Settings, plugin windows) opens embedded in this window by default and can run in a VS Code window of its own on request (`corvinos.windows.openIn`, ADR-0023) | yes | not yet |
| Every CorvinOS window under one CorvinOS icon in the activity bar (ADR-0022): a "Windows" list with each window and its place; plugin windows move between the side bar and an editor tab | yes | not yet |
| A side chat next to the main chat (ADR-0021): its own session per main chat, questions there never reach the agent; a pinned idea board; "To agent (btw)" passes a note to the running answer only after a preview and an explicit click | yes | not yet |
| Task cards show evidence chips (code, test, commit) that open where the work lives | yes | yes for code and test (no commit chip) |
| A notice when the anchor index cannot be built or skips many files (the reasons counted) | yes | yes |
| Open the decision behind this line (git blame of the line -> the ids its commit names, and the decisions whose `commits:` list it; trusted windows only) | yes | not yet |
| Links into the editor: `vscode://corvinos.corvinos-chat/open?ref=<id>[&project=<id>]` opens the entry's file - and does nothing else | yes | yes: `jetbrains://<product>/corvinos/open?ref=<id>` (from a browser only with JetBrains Toolbox) |
| Ids in commit messages link to the console's Knowledge reader | - | yes (*Add Knowledge-Base Issue Links...*, VCS issue navigation) |
| Full-screen chat, "Open file" of a knowledge entry, choose the folder of a new project, a folder in `paths:` shown in the tree | yes | yes (Maximize Tool Window; the new project opens in a new window) |
| The chat follows the newest message; a button back down when scrolled up | yes | yes (same webview) |

Tool calls run with the permissions the console chat has (`spec.web_chat.permission_mode`); the IDE
shows each call and its diff but does not add a second approval step — see `docs/ADR-0001`.

## Install

- **VS Code**: `dist/corvinos-chat-0.6.126.vsix` → *Extensions → … → Install from VSIX*, or
  `code --install-extension dist/corvinos-chat-0.6.126.vsix`. Publisher id `corvinos.corvinos-chat`.
- **PyCharm / IntelliJ (2025.2+)**: `dist/corvinos-chat-jetbrains-0.6.126.zip` → *Settings → Plugins →
  ⚙ → Install Plugin from Disk*. Plugin id `com.corvinlabs.corvinos-chat`. Installing, uninstalling or disabling
  it needs no restart; installing a ZIP from disk *over* an installed version always does (the IDE's own rule for
  every plugin from disk). Without a restart: uninstall the old version first, then install the ZIP.
  One ZIP serves Windows, macOS (Intel and Apple Silicon) and Linux, and every PyCharm 2025.2+ (the standalone Community edition of 2025.2 and the single PyCharm that replaced
  Community and Professional); `docs/PLATFORMS.md` lists what differs per system and what was checked where.

When no CorvinOS console answers, the plugin sets CorvinOS up by itself (0.6.3, [ADR-0011](docs/ADR-0011-corvinos-installs-itself-with-the-plugin.md),
which replaces [ADR-0002](docs/ADR-0002-install-corvinos-from-the-ide.md)): an installed CorvinOS is started
(`corvinos-serve --no-browser --port <port of the console address>`, in the background); otherwise the public repository is cloned and its
installer runs in a visible terminal ("CorvinOS install") or the Run window, without a question. The chat shows each step and connects when
the console is up. There is no Start button and **no Retry button**; the card shows what happens and, after a failure, the reason and when the
window tries again by itself (0.6.11).

- **One at a time.** A lock file in a per-user folder (`~/.local/state/corvinos-ide`, `~/Library/Application Support/corvinos-ide`,
  `%LOCALAPPDATA%\corvinos-ide`) keeps a second window or the other IDE from starting a second run; it ends when its process ends.
- **Carries on by itself.** After an automatic attempt that did not bring a console up the window tries again 30 s, 1, 2 and 5 minutes
  later and then every 10 minutes (12 attempts, about an hour and a half); the card names the next one. A new start of the IDE within an hour of
  a failure waits for its turn instead of starting a second run.
- **Where not:** never in a remote / dev container window, and in Restricted Mode only when nothing of what runs lies in the folder you opened (it comes from github.com/CorvinLabs/CorvinOS, not from the folder); never in an untrusted JetBrains project
  or a remote-development backend - the card says why, and **Set CorvinOS up now** asks first there. A folder at the install path that is not a CorvinOS
  checkout is never touched; without git nothing runs. Both are said on the card.
- **Turn it off** with `corvinos.install.auto` (VS Code, machine scope; an explicit `corvinos.autoInstall: false` from before 0.6.3 still
  counts) or *Set CorvinOS up by itself* in Settings | Tools | CorvinOS Chat. Then the card offers **Install CorvinOS** (after a
  confirmation that names the folder, the commands and the downloads) or **Set CorvinOS up now** (starts an installed CorvinOS). The first automatic run
  shows a notification that says this.
- When Claude Code is missing, the automatic install on Linux and macOS installs it too (Anthropic's installer, `--with-claude-code`);
  with the setting off the dialog asks **Install** or **Install without Claude Code**. On Windows `install.ps1` cannot install it;
  the setup card offers **Install Claude Code** once CorvinOS runs.
- An existing folder is used only when it is a CorvinOS checkout (`install.sh`/`install.ps1`,
  `pyproject.toml`, `.corvin_repo`, origin `CorvinLabs/CorvinOS`); it is first brought up to date from GitHub
  when that is safe (a fast-forward of a clean checkout on its default branch; changes or commits of its
  own, another branch or no network leave it as it is), then its installer runs again. An interrupted
  download is completed only without commits or changes of its own.
- When the console answers but its web interface is missing (for example after an uninstall that ran
  while the console was running), the chat and the console tab offer *Repair CorvinOS* when the install
  folder holds a CorvinOS checkout: the installer runs there in repair mode (`--repair` / `-Repair`).
  A console its boot check refused (`chain_replaced`, leftovers of an earlier install) is explained
  with the uninstaller to run; the plugin never deletes or runs anything for it.
- While a start or an install runs, the chat shows an onboarding view: the steps *check this computer*, *download*, *install*,
  *start the console* and *connect the chat* with their live state (read from the install folder, `corvinos-serve` and the console's
  health check, every 3 s), the time since the run started, where the output is (the terminal or Run window "CorvinOS install";
  on Windows also the log in `%TEMP%`), and after a failure the reason, when the window tries again, and *Show the terminal* (with the automatic setup off:
  *Install CorvinOS*, or *Set CorvinOS up now* and *Repair (run the installer again)* for an installed CorvinOS).
- Windows passes the console address's port to `install.ps1 -Port`; `install.sh` always starts the
  console on 8765, so a different port in the address is warned about in the dialog (the automatic install keeps polling the address's
  port and reports "did not come up").

## Updates and self-healing (VS Code, 0.6.120, ADR-0041)

- **The extension updates itself** (`corvinos.extension.autoUpdate`, default on): hourly Marketplace query, install in the
  background, restart of the extension host when nothing runs (by itself after 10 minutes in the background, else after *Switch now*).
  This also lifts an installation from a `.vsix`, which VS Code itself never updates.
- **CorvinOS follows** (`corvinos.console.autoUpdate`, default on): the console's own updater (verify, roll back on failure); the
  extension follows the run to its end.
- **Ladder when CorvinOS is not reachable:** start it, run the installer (or its repair), then Claude Code
  (`corvinos.install.claudeFallback`, default on, once per cause and hour; `claude -p` with an allow-list of installer, updater and status
  commands, editing and web tools disallowed, never elevated, shown line by line in the *CorvinOS Setup* output; success is decided by
  asking the console). A console that answers without its web interface is repaired at start the same way. Its transcript is
  `claude-repair.log` in the per-user setup folder.

## When the setup fails (0.6.126, ADR-0042)

- **The card names the cause**: the installer's own reason (a Group Policy that forbids scripts, the network, a full disk, a lock) and
  its last lines; the program holding the console's port; or the start that ended, with its last output.
- **Diagnostics report**: *CorvinOS: Create Setup Diagnostics Report* or the card's *Diagnostics report* button writes
  `setup-diagnostics.txt` (Windows `%LOCALAPPDATA%\corvinos-ide`, macOS `~/Library/Application Support/corvinos-ide`, Linux
  `~/.local/state/corvinos-ide`) - with the home folder, user and computer name, e-mail and IP addresses, keys and tokens removed.
  It is also written by itself after every failed attempt.
- **A closed or reloaded IDE** no longer counts as a failure: the next start continues the attempt at once.
- **Several CorvinOS folders**: the IDE uses the setting, else the one the installed `corvinos-serve` runs, else `~/CorvinOS`; it never
  clones a second one beside an installation it found. The report lists the others.
- **Windows**: the console is started through the installer's own autostart task first (it outlives the IDE); PowerShell 7 alone is enough.

## Layout

| Path | What |
|---|---|
| `shared/webview/` | The chat view (HTML, CSS, JS, Markdown renderer) used by both IDEs |
| `shared/client/` | Node client of the console API (`corvin-client.mjs`) and the install helper (`setup.mjs`) |
| `shared/icon/` | The icon, colour and monochrome |
| `vscode/` | VS Code extension (host, recorder, manifest, its own tests) |
| `jetbrains/` | JetBrains plugin (Java: client, socket, recorder, tool window, settings) |
| `scripts/build.mjs` | Copies the shared parts into both packages — run after every change under `shared/` |
| `dist/` | The built packages |
| `docs/` | Plugin ADRs and the protocol reference |

## Build

```sh
node scripts/build.mjs                         # shared parts → vscode/ and jetbrains/
(cd vscode && npm install --omit=dev && npx @vscode/vsce package --out ../dist/corvinos-chat-0.6.126.vsix)   # Node >= 20
(cd jetbrains && ./build.sh && cp build/dist/corvinos-chat-0.6.126.zip ../dist/corvinos-chat-jetbrains-0.6.126.zip)
PLAYWRIGHT_DIR=<dir with playwright> node scripts/render-icons.mjs   # only after an icon change
```

## Test

```sh
npm install && CORVIN_URL=http://127.0.0.1:<test port> npm test   # client unit + live-console E2E (Node)
PLAYWRIGHT_DIR=<dir> node --test tests/webview.test.mjs  # chat view in Chromium, fake host
VSCODE_BIN=<electron binary of VS Code> node vscode/test/run.js   # extension inside real VS Code
VSCODE_BIN=<electron binary of VS Code> KB_SCRIPTS=<Corvin-Knowledge>/scripts CORVINOS_SERVE=<corvinos-serve> bash vscode/test/nav-e2e.sh   # editor navigation in real VS Code, own sandbox console
CORVINOS_DIR=<CorvinOS checkout> node vscode/test/nav-sample.mjs   # share of decision ids in 200 CorvinOS files the editor resolves
(cd jetbrains && CORVIN_URL=http://127.0.0.1:<test port> CORVIN_SRC=<CorvinOS checkout> ./test.sh)   # Java client against a test console; grammar and glob parity
KB_SCRIPTS=<Corvin-Knowledge>/scripts CORVINOS_SERVE=<corvinos-serve> PLAYWRIGHT_DIR=<dir> bash jetbrains/test/ide-e2e.sh   # navigation in a real PyCharm on Xvfb, own sandbox console on 8798
java -jar verifier-cli-all.jar check-plugin dist/corvinos-chat-jetbrains-0.6.126.zip <IDE dir>
```

The live tests need a running console and create and delete their own chats. Run them only against a
**test console** (`CORVIN_URL=http://127.0.0.1:<port>`), never against your own: a console keeps at most
50 chats and creating one more deletes the oldest. None of them picks a console on its own: without `CORVIN_URL`
the live tests (`tests/e2e-live-*.test.mjs`, `tests/e2e-slash-commands.test.mjs`, `tests/e2e-voice-single-owner.test.mjs`, the
real-console parts of `tests/console-theme.test.mjs` and `tests/console-proxy.test.mjs`) are skipped and `vscode/test/run.js`
does not start the chat suite; a `CORVIN_URL` whose PORT is 8765 (your own console - any host form, any path, such as
`http://127.0.0.1:8765/console/`) is refused - the live tests fail with the reason, `run.js` and `jetbrains/test.sh` exit 2 -
unless `CORVIN_E2E_ALLOW_LIVE_CONSOLE=1` says that port really is a test console (`tests/live-console.cjs`; the Java twin
`ClientE2E.liveConsoleRefusal` answers the same `tests/live-console-cases.json`). `tests/live-console.test.mjs` fails on any test file
that reads `CORVIN_URL` or creates chats without asking the gate (or a listed reason why it cannot reach a real console).
`CORVIN_E2E_TURN=0` skips the one model turn each suite makes.

`vscode/test/nav-e2e.sh` starts its OWN console: `corvinos-serve` on 127.0.0.1:8799 (`NAV_E2E_PORT` picks another sandbox port) with `HOME`, `CORVIN_HOME`, `XDG_CONFIG_HOME` and an
absolute `CORVIN_AUDIT_ANCHOR_KEY` inside a fresh temp folder, `CORVIN_KB_REPO` = a fixture knowledge base built there (`nav-fixture.mjs`:
the three engine files COPIED from `KB_SCRIPTS`, read only; a few real decisions copied), `FORGE_ROOT` unset. It refuses `CORVIN_URL` on 8765
(exit 2, checked by the script itself before anything starts) and a taken port 8799, creates a project `demo` through the console's API,
runs `vscode/test/nav-suite.js` in VS Code headless (no `DISPLAY`/`WAYLAND_DISPLAY`) - once trusted, once in Restricted Mode - creates no
chat, stops the console by its PIDs and removes the folder. The console needs the anchor index (CorvinOS with ADR-2352); to test a CorvinOS
checkout that is not the installed one, set `PYTHONPATH` with that checkout's folders first (both harnesses hand it to the console) or
point `CORVINOS_SERVE` at a wrapper that does. Both harnesses accept the console's anchor index of 0.6.0's contract (`kb.skipped_reasons`,
`kb.capped`, an opaque `nav<N>` ETag).
`vscode/test/nav-sample.mjs --p2` / `--chips` measure the anchor lenses and the evidence chips against a sandbox console on a COPY of a real
knowledge base (`NAV_CONSOLE`, never 8765). `tests/anchors.test.mjs` pins the glob semantics and the payload against the console's contract files
in `tests/fixtures/kb_nav/` (with `CORVINOS_DIR` set it also checks they are byte-identical to the CorvinOS copies). `tests/install-plan.test.mjs` runs the
install scripts under sh, dash and bash (and PowerShell when `PWSH` or a portable pwsh is there) with a stub
git, and checks their flags against a CorvinOS checkout (`CORVINOS_REPO`, skipped when none is found).
`tests/kb-nav-walk.test.mjs` (and `KbWalkE2E` in `jetbrains/test.sh`) pin which files a glob lookup and References see: in a trusted
window git's own list (`git ls-files --cached --others --exclude-standard`, compared with real git on a generated repository, skipped
without git; a planted `core.fsmonitor` must not run), otherwise the plain walk of `tests/kb-nav-files-cases.json` that skips only
`shared/nav/walk-skip.json` and is labelled "may include ignored files" (docs/PROTOCOL.md, work limits).

## Security

- Talks only to a console on this machine (`127.0.0.1`, `localhost`, `::1`); other URLs are refused.
  The VS Code URL setting is machine-scoped, so a workspace cannot redirect editor content.
- Logs in with the console's localhost login, the same as the browser; no token is stored.
- The chat view has a strict Content-Security-Policy with a per-load nonce, renders model output as
  text nodes only, and can open only `http(s)`/`mailto` links, through the IDE.
- Recording uses a temporary file (VS Code) or memory (JetBrains); nothing is kept.
- No telemetry. The HTTP User-Agent is `CorvinOS-IDE-Chat/<version>`.
