# CorvinOS for VS Code: reference

The Marketplace page keeps to what the extension does; the tables live here. Every setting is also in VS Code's
Settings UI under **Extensions > CorvinOS**, and every command in the Command Palette under "CorvinOS".

## VS Code: settings and commands

| Setting | Default | Meaning |
|---|---|---|
| `corvinos.voice.summary` | `true` | Read a spoken summary of every answer |
| `corvinos.voice.language` | VS Code language | Language for speech, e.g. `de` |
| `corvinos.voice.autoSend` | `false` | Send a recording right after it ends (off: holding Space again records on, Enter sends) |
| `corvinos.voice.maxSeconds` | `120` | Longest recording |
| `corvinos.voice.inputDevice` | default | Microphone to record from |
| `corvinos.chat.location` | `left` | Where commands and the status bar item open the chat: `left`, `right` or `editor` |
| `corvinos.ide.control` | `view` | What the console may do in this VS Code when the assistant asks: `off`; `view` (look: the open file, selection, problems, a file's text; arrange: open a file at a line, show a view, move the Decision panel, show the assistant's browser live in a tab); `ask` (also change text and run terminal or VS Code commands, each asked first - a text change may be allowed for the rest of the chat, a command never). Changes and commands need a trusted workspace; files only below the open folders; every action is logged in the output channel "CorvinOS IDE control" |
| `corvinos.consolePanels.look` | `vscode` | How a console panel window looks: `vscode` (the console's pages restyled to VS Code) or `classic` (as they always looked). The other look stays reachable: the switch in the window's bar, **Open in the classic console look** in a row's context menu, and the Compare command (ADR-0030, ADR-0032) |
| `corvinos.consolePanels.allow` | `[]` | Sensitive console panels (backup/restore, API keys, audit/compliance, users and roles, licence, consent) you allow as VS Code windows; every other console panel is offered in the Windows list under the console's own areas (plugin pages: > Plugins) without asking (ADR-0028, Corvin-Knowledge ADR-2368). Removing an id closes its window |
| `corvinos.ide.autonomy` | `off` | Autonomous control (ADR-0027, Corvin-Knowledge ADR-2369): `off`; `fill` (once you arm it, Corvin fills fields and uses tools in plugin windows without asking each time; every press still asked); `press` (also presses buttons in builtin/vetted windows whose action only fills the chat box or is declared safe). Armed only by you - `CorvinOS: Arm autonomous control for this chat` or the status bar - for one chat and up to 8 hours; Stop in the status bar, the chat's band or `Ctrl+Alt+Escape`. Never on any level: sending the chat, rating, consenting/installing/importing, terminal or VS Code commands, file edits, sensitive fields unasked, frame windows. Needs `corvinos.ide.control` = `ask`; actions taken without a question are listed in the output channel "CorvinOS autonomous actions" |
| `corvinos.chat.revealOnStart` | `true` | Show the chat again when the right side bar has it hidden (VS Code remembers a hidden view, so the bar can hold the Decision panel alone): at startup and when the Decision panel opens that bar. Turn it off if you keep the chat hidden on purpose |
| `corvinos.statusBar` | `true` | Show the CorvinOS item in the status bar |
| `corvinos.consoleUrl` | `http://127.0.0.1:8765` | Local console address (this machine only) |
| `corvinos.install.auto` | `true` | Set CorvinOS up by itself: when VS Code starts and no console answers, start the installed CorvinOS or install it in a visible terminal, without a question (one run at a time, at most one automatic attempt an hour after a failure; not in Restricted Mode or a remote window). Off: installing asks first |
| `corvinos.voice.autoplay` | `true` | Play every voice summary immediately and automatically; the player under the answer plays it (stop, jump back). Off: the summary is still made and added to the chat as an audio message to play later (the speaker button switches the summary off completely). JetBrains: *Play every voice summary immediately* |
| `corvinos.autoInstall` | `true` | Deprecated, replaced by `corvinos.install.auto`; an explicit `false` here still turns the automatic setup off while `corvinos.install.auto` is not set |
| `corvinos.install.directory` | `~/CorvinOS` | Where CorvinOS is installed |
| `corvinos.install.claudeFallback` | `true` | When CorvinOS does not come up, or an update leaves it unreachable, and its own repair did not help: Claude Code repairs it (`claude -p`, at most once an hour, on your Claude account). It may only read the CorvinOS folder and run its installer, updater and status commands |
| `corvinos.extension.autoUpdate` | `true` | Keep the extension current: hourly Marketplace query, install in the background, switch over when nothing is running |
| `corvinos.console.openIn` | `editor` | Where the Console symbol opens the console: an editor tab, or the system `browser` |
| `corvinos.kbNavigation` | `true` | Corvin references in every file are navigable: Ctrl+click links, hover, Go to Definition, Find All References and Ctrl+T on knowledge-base ids, `corvin://kb/<project>/<id>`, `kb:<uid>`, `repo:<Repo>/<path>#L42` and `path:line`; lenses on line 1 of a file a decision governs and on a knowledge-base file's `paths:`, `docs:`, `commits:`. The knowledge graph and the anchor index are read from the console (read only). Off: no links, hovers, definitions, references, lenses or symbols, and `vscode://corvinos.corvinos-chat/open` links are refused |
| `corvinos.kbStatusBar` | `auto` | The status-bar item that counts the decisions, concepts and tasks naming the active file (click for the list, also `Ctrl+Alt+D`). `auto` shows it while something names the file, `always` also with 0, `never` hides it. Needs `corvinos.kbNavigation` |
| `corvinos.decisionView` | `panel` | Where a decision, concept or task referenced from code opens (ADR-0017): `panel` renders it in the dockable Decision panel (drag it to any side bar or the panel area), `chat` in the chat's own reader, `file` opens the raw Markdown file as before. Falls back to `file` when no console is connected |
| `corvinos.reviewPrompt` | `true` | Ask once, after the first answer that finished without an error, for a Marketplace rating. Nothing is sent; **Rate** opens the listing in your browser. Only VS Code itself asks (not VSCodium, Cursor and the like) |
| `corvinos.voiceSummary.profile` | `practitioner` | Who the Voice Summary (Corvin-Knowledge CONCEPT-0149) is written for: `beginner` (explains terms and the flow step by step) or `practitioner` (assumes familiarity with the language, focuses on what a change must respect). A CodeLens on line 1 of a code file or an ADR, and the Voice Summary view, offer the same two choices. Changes apply to summaries generated from now on; already-cached ones are not rewritten |
| `corvinos.voiceSummary.enabled` | `true` | Turns Voice Summary off entirely when unchecked: no status bar button, no CodeLens, and its commands refuse with a message. Also in the Command Palette: **CorvinOS: Toggle Voice Summary On/Off** |
| `corvinos.voiceSummary.lengthMinutes` | `2` | Target length of a generated Voice Summary in minutes when read aloud (1 to 10, approximate). Also set with +/- in the quickpick popup. Changes apply to summaries generated from now on |
| `corvinos.voiceSummary.popupStyle` | `quickpick` | What the Voice Summary button at the bottom right opens: `quickpick` (a small popup right above the button: new summary, ask by voice or typed, stop, 10 s jumps, length), `top` (an input line at the top of the window with mic and send), `panel` (docked at the bottom of the window, next to Terminal/Output, with the full mic + text mini chat and hold-Space-to-talk), or `window` (the full mini chat as a tab beside your code - never a separate OS window) |
| `corvinos.diff.openIn` | `window` | Where a comparison of a file opens: `window` (a VS Code window of its own) or `tab` |
| `corvinos.windows.openIn` | `docked` | Where a CorvinOS window opens when you open it: `docked` (embedded in this VS Code window - a tab, or its place in the side bar) or `window` (a VS Code window of its own). Any window can still move with "Open in own window" / "Dock" in the CorvinOS "Windows" list |
| `corvinos.windows.restoreLayout` | `true` | Keep your window arrangement (own window, tab or side bar for each CorvinOS window, every open chat and plugin window) across VS Code restarts |
| `corvinos.windows.layoutPreset` | `custom` | A ready-made window arrangement, applied once: `custom` (your own, unchanged), `focus` (only the chat), `workbench` (Task Manager and Knowledge as tabs beside the chat) or `detached` (Task Manager, Knowledge and the side chat each in their own window). Also: "CorvinOS: Apply window layout" |
| `corvinos.windows.listOrder` | `chats-corvinos-plugins` | The order of the first three groups in the CorvinOS "Windows" list (the console's own areas - Overview, Messaging, Assistant, Build, Data, System, ... - and Settings always come last, each its own root-level row): `corvinos-chats-plugins`, `chats-corvinos-plugins` or `plugins-corvinos-chats` |
| `corvinos.console.autoUpdate` | `true` | Update CorvinOS itself automatically on startup. Mirrors the console's own General Settings page - reading this opens the live value from your tenant, and changing it here changes it there too, the same as editing it in the console |
| `corvinos.console.alwaysOnService` | `false` | Keep CorvinOS running as an always-on system service, surviving a headless reboot with nobody logging in. Turning this on without admin/root rights will not silently fail: CorvinOS reports back the manual command to run yourself |
| `corvinos.console.delegationBudget.timeoutSeconds` | `86400` | Delegation budget: timeout in seconds for one delegated run (30-86400) |
| `corvinos.console.delegationBudget.maxWorkerTurns` | `5000` | Delegation budget: maximum worker turns (1-5000) |
| `corvinos.console.delegationBudget.maxLoops` | `100` | Delegation budget: maximum loop iterations (1-100) |
| `corvinos.console.delegationBudget.maxWallTime` | `86400` | Delegation budget: maximum wall-clock time in seconds (60-86400) |
| `corvinos.console.delegationBudget.maxTotalWorkers` | `64` | Delegation budget: maximum number of workers fanned out in total (1-64) |
| `corvinos.console.delegationBudget.maxDepth` | `4` | Delegation budget: maximum recursive delegation depth - an exponent, not a linear knob (1-10) |

Commands (`Ctrl+Shift+P`, "CorvinOS"; `Ctrl+Alt+K` opens the chat): Open the chat (left, right, editor tab or a menu), Attach to Chat, Attach the active file, Ask about the selection, New chat, Start or stop voice input, Set up this folder as a Corvin
project, Check setup, Reconnect, Set Up CorvinOS Now (Retry of the setup card), Open the console in the browser, Toggle full-screen chat, Show the project's tasks, Show the knowledge base, Show the projects,
New project from a template, Open the decision behind this line (also in the editor's context menu; trusted windows only), Refresh
knowledge-base links, Decisions, concepts and tasks for this file (`corvinos.entryPoints`: one grouped list; also the status-bar item, the editor-title button, the explorer entry and `Ctrl+Alt+D`), Decisions and concepts that constrain this file (`corvinos.adrsForFile`), Tasks that touch this file
(`corvinos.tasksForFile`), Choose the repository of a folder for knowledge-base links (`corvinos.pickRepoForFolder`), Show the Decision panel (`corvinos.showDecisionPanel`), Detach the Decision panel into its own tab (`corvinos.detachDecisionPanel`), Move it into its own window (`corvinos.floatDecisionPanel`) and Dock it back (`corvinos.dockDecisionPanel`; buttons in the view's title bar and in the tab), Arm autonomous control for this chat (`corvinos.autonomy.arm`), Stop autonomous control (`corvinos.autonomy.stop`, `Ctrl+Alt+Escape` while armed), Show autonomous actions (`corvinos.autonomy.showLog`), Open a console panel as a window (`corvinos.consolePanel.open`), Allow a sensitive console panel in VS Code (`corvinos.consolePanel.allow`), Compare a console panel: VS Code look beside the classic look (`corvinos.consolePanel.compare`), Open in the classic console look (`corvinos.consolePanel.openClassic`). Used by links, hovers and
lenses, not in the palette: `corvinos.openRef` (`{ref, from?: {uri?, project?}}`), `corvinos.askAbout` (`{ref}`: "Explain <ref>" in the message
box; it is never sent by itself) and `corvinos.openKbEntry` (`{uri, project, field, index}`: an entry of a knowledge-base file's `paths:`, `docs:`
or `commits:`, by position).

Voice Summary (Corvin-Knowledge CONCEPT-0149) reads the active file, a decision or other Markdown document shown in the CorvinOS Markdown
panel (also with its "Read aloud" button), or the file of VS Code's own Markdown preview. `corvinos.voiceSummary.generateForActive` (Command Palette, and the CodeLens on line 1 of
a code file or an ADR markdown file) opens the Voice Summary view and generates a didactic summary of the active file at the chosen profile,
or shows the cached one when the file has not changed since; `corvinos.voiceSummary.regenerateForActive` ignores the cache. The summary and a
later question are ordinary chat turns through the same console connection the chat view uses - no separate model call, no separate login.
The question field under the summary is collapsed by default; sending a question currently opens it in the ordinary chat view rather than
answering inline (first iteration - see the concept's open questions for the planned per-file thread).

## Navigation between code and the knowledge bases

- **Links** (Ctrl+click) on decision, concept, idea, plan, review and note ids in any file; task, epic and initiative ids only when a knowledge
  base knows them (a part number is never a dead link); `corvin://kb/<project>/<id>`, `kb:<uid>`, `repo:<Repo>/<path>#L42`, `path:line`,
  `path/file.py::name`. A link only opens: the entry's Markdown file in its knowledge base, or a file of the open folders.
- **Which entry**: the knowledge base of the file you are in (a project's folder, or Corvin's own checkout), then the chat's project, then
  Corvin's; the hover names every other knowledge base that knows the id. Two live entries with one id are never guessed: you pick.
- **Hover**: id, type, status, title, knowledge base, "also in", *Open*, *Ask in chat*.
- **Go to Definition** (F12) opens the entry's file; **Ctrl+T** finds entries by id or title, and a renumbered entry by its former id.
- **Line 1 of a code file** (CodeLens): "2 decisions · 1 concept constrain this file: ADR-0001, ADR-0002, CONCEPT-0001" (from their `paths:`;
  click for the list) and "1 task recorded · 1 inferred" (click for the tasks in two groups: *recorded* - the task's done evidence names this
  file; *inferred* - its epic implements a decision that constrains the file). A file no entry names has no lens.
- **Find All References** (Shift+F12) on an id: the files its `paths:` name, the code and test files its tasks recorded as evidence, then every
  place the same entry is written in the open folders (at most 50 per file, 500 in all).
- **In a knowledge-base file** (CodeLens on the frontmatter): `paths:` entries *open* a file, *reveal folder* for `folder/`, *pick a match* for a
  glob; `docs:` entries open the doc (a separate group); `commits:` entries *Open commit* as one multi-file diff (VS Code's Git extension; trusted
  windows only; a commit the clone does not have says "not in this checkout (fetch?)").
- **Which folder is which repository**: the console's repo map names repositories by their git remote; VS Code matches an open folder by the
  remote in its `.git/config`, then by its name. When nothing matches, *Choose the repository of a folder for knowledge-base links* remembers
  your choice for this workspace.
- **Open the decision behind this line**: the ids named by the commit that last changed the line (git blame of that one line), plus every
  decision whose `commits:` list that commit. Off in Restricted Mode, where links, hovers, references and the `paths:`/`docs:` lenses stay on;
  the `commits:` lenses and commit diffs are off there too.
- **From outside**: `vscode://corvinos.corvinos-chat/open?ref=<entry id, corvin://kb/... or kb:<uid>>[&project=<id>]` opens that entry and
  nothing else (no file paths, at most one link per second, a status bar note says a link did it); the files of its `paths:` are then offered
  as a pick - nothing opens unless you pick it.
- Limits: files above 1 MB and minified files are not scanned; the knowledge graph and the anchor index are read from the console in the
  background (first use, then at most once a minute on window focus, when the workbench reloads a graph, when `kb index` rewrites the graph of a
  knowledge base inside the workspace, or with *Refresh knowledge-base links*; an unchanged index costs one 304). A console without the anchor
  index (older CorvinOS) keeps links, hovers and definitions; lenses, references beyond text and chips need it.

## Line-level anchors (ADR-2355)

Needs a console that serves `GET .../corvin-knowledge/code-anchors` and a line index (`kb/anchors/anchors.jsonl`, built by Corvin-Knowledge's
`scripts/code_anchors.py build`); without either, none of this shows and the file-level navigation above is unchanged. The same setting,
`corvinos.kbNavigation`, switches it off.

| Where | What |
|---|---|
| Above the first line of an anchored range | a lens: `ADR-0314 · title`, or `ADR-0314, ADR-2125 +2` (at most 60 per file) |
| Any line of a range | a hover: the entry, its status, how the line is bound (declared / named on the line / introduced by a bound commit), the commit and the enclosing symbol |
| `CorvinOS: Knowledge bound to this line` (editor context menu) | a pick of the entries bound to the cursor line; one click opens the entry |
| `CorvinOS: Ask Corvin about this line, with the knowledge bound to it` | puts the entries and the core of each Decision into the chat input; nothing is sent |
| A knowledge-base file | the lens `Code: n line ranges in m files`; `CorvinOS: Open the code bound to this knowledge entry` groups the locations by kind and opens the chosen one at its exact lines |

A row's path is joined only onto a folder the window has open; a repository that is not open is named in a notice. A `mention` row's id is
searched again within 60 lines of the recorded line, so an unsaved edit that moved the line does not send you to the wrong one; if it is gone the
enclosing symbol is used, and otherwise the file opens near the recorded line and the notice says so. The index describes the committed HEAD.

## Screenshots

All pictures of the extension, VS Code and PyCharm. The Marketplace page of the VS Code extension shows only the VS Code ones;
the PyCharm ones are shown on the JetBrains Marketplace page, which links them from this folder (so they are never moved).

| Picture | IDE |
|---|---|
| [Video preview, links to YouTube](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-00-video.jpg) | VS Code page |
| [Tasks next to the editor](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-01-hero-tasks-dark.png) | VS Code |
| [Board, full screen](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-03-board-dark-fullscreen.png) | VS Code |
| [Task graph, full screen](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-04-graph-dark-fullscreen.png) | VS Code |
| [Knowledge graph, neighbourhood of a decision](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-06-knowledge-neighbourhood-dark-fullscreen.png) | VS Code |
| [Task list, light theme](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-07-tasks-list-light-fullscreen.png) | VS Code |
| [Tasks next to the editor](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-pycharm-01-hero-tasks-dark.png) | PyCharm |
| [Board, full screen](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-pycharm-03-board-dark-fullscreen.png) | PyCharm |
| [Task graph, full screen](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-pycharm-04-graph-dark-fullscreen.png) | PyCharm |
| [Knowledge graph, neighbourhood of a decision](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-pycharm-06-knowledge-neighbourhood-dark-fullscreen.png) | PyCharm |
