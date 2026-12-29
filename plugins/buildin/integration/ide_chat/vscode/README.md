# CorvinOS for VS Code

**Hear a short spoken summary of every answer, spend less on models, and keep one chat going for weeks without it losing the thread.**

- **Voice summary.** Every answer is read to you as a short summary; you reply by microphone.
- **Lower model costs.** Automatic model routing answers simple questions with smaller, cheaper models and brings in the strongest
  one only when a task needs it. **Up to 60 % lower model costs** in our own measurement.*
- **Infinite Session.** Every round is saved in full and restored after a reset or a compaction, so a conversation can run for days
  and weeks.

![A tour in VS Code with invented demo data: a report with pictures, a linked table and a chart in Documents, a workbook with three charts in Sheets, a narrated deck in Slides, a drawing in Paint, the shared Storage, then the chat, the task board and graph, the knowledge graph, a narrated CorvinTV film, a workflow, Learnings and the Marketplace](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/gifs/ide-vscode-full-tour.gif)

<sub>Recorded in a real VS Code. The outdoor shop in the pictures is invented.</sub>

CorvinOS runs on your computer and uses your Claude Code sign-in; this extension is its chat in VS Code. **It sets CorvinOS up by
itself:** when no CorvinOS console runs, it starts it, or installs it from [github.com/CorvinLabs/CorvinOS](https://github.com/CorvinLabs/CorvinOS)
with the official installer in a terminal you can watch (one attempt at a time; turn it off with `corvinos.install.auto`).

<sub>* Measured on our own installation; your savings depend on your work, and the console's cost view shows your own numbers.</sub>
[corvin-labs.com](https://corvin-labs.com/) · [CorvinOS on GitHub](https://github.com/CorvinLabs/CorvinOS)

## The office suite

Write, calculate and present together with the agent, without leaving the editor. The files stay on your computer.

| App | What it does | Opens and saves |
|---|---|---|
| **Documents** | Reports, letters and minutes with headings, tables, pictures and page numbers | Word format `.docx`; saves PDF and Markdown too |
| **Sheets** | Formulas, number formats and charts | Excel format `.xlsx` and `.csv` |
| **Slides** | Decks with charts, drawings, speaker notes and a spoken narration | PowerPoint format `.pptx` |
| **Paint** | Drawings with layers that you and the agent make on one canvas | saves `.png` |

**Storage** holds all of it in one place, so the apps can use each other's work: put a range of a sheet into a report, a chart into a
slide, a drawing into both. Change a number and refresh the linked table in the report.

## Also in the box

CorvinOS is more than this chat panel; the extension is a window into the whole platform running on your computer.

- **Voice summary, still the first thing you'll notice.** On by default, every answer read back to you as a short summary; speak your
  side by holding the mic button or Space.
- **Infinite Session.** Every chat turn is appended to a ledger outside the model's own context window as it happens, so a reset or an
  auto-compaction of the underlying CLI's transcript can no longer make the conversation forget what was said days ago.
- **The knowledge base, and the graph engineered from it.** Decisions (ADRs), concepts, plans, initiatives, epics and tasks all live in
  one knowledge base; a graph of how they relate is rebuilt after every change, and it's what the Knowledge tab, the lightbulb and the
  hover links in your code read from. Seven views of the tasks (List, Board, Table, Timeline, Graph, Team, Activity) sit right next to
  the chat.
- **Context engineering.** The assistant gets the context a turn actually needs - your active file, the selection, open editors and the
  project's knowledge - assembled per request instead of handed over in whole.
- **Self-learning, honestly scoped.** Every decision and its outcome is recorded as an audited, labelled example; a learned component
  only gets a say once a published evidence gate holds for it - never silently, and never promoted on its own say-so.
- **Forge: build your own tools and skills.** The console's Forge page turns a plain-language request into a reusable Tool, Skill,
  Plugin or Layer, either through a review-and-iterate build loop or from a template.
- **Agentic Compute, and the plugins around it.** Longer-running batch jobs, pipelines and experiments run through the Agentic Compute
  page without tying up the chat; CorvinTV, Project Templates and the rest of the plugin Marketplace sit next to it.
- **One CorvinOS, many front doors.** The same console behind this extension also answers on Discord, Slack, Telegram, WhatsApp and
  email bridges - one memory, one audit trail, whichever app you're in.
- **Code and knowledge, linked.** Decision, concept and task ids in any file are links with a hover; line 1 of a file names the decisions
  and tasks that govern it; Find All References on an id; task cards open the code, test and commit of finished work. Opening one
  renders it as Markdown next to your code - in a dockable Decision panel by default, or in the chat (`corvinos.decisionView`).
- **Changes as diffs.** Every edit shows with line numbers; one click opens VS Code's side-by-side diff.
- **The whole console in your IDE.** The real CorvinOS console as an editor tab, in your theme.
- **Updated together.** When the extension arrives in a new version, it asks CorvinOS to run its own updater (latest `main`, verified,
  rolled back on failure; the console restarts). Not while one of this window's chats is answering, and not at all with
  `corvinos.console.autoUpdate` off. A CorvinOS checkout on another branch than `main` keeps its code.

## Screenshots

![Board with Open, In progress, Blocked and Complete, full screen](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-03-board-dark-fullscreen.png)

*Board with Open, In progress, Blocked and Complete, full screen*

![Graph of an initiative with its epics and tasks](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-04-graph-dark-fullscreen.png)

*Graph of an initiative with its epics and tasks*

![Knowledge graph: the neighbourhood of a decision](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-06-knowledge-neighbourhood-dark-fullscreen.png)

*Knowledge graph: the neighbourhood of a decision*

![The task list in a light theme](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-07-tasks-list-light-fullscreen.png)

*The task list in a light theme*

---

## All features

The full CorvinOS chat inside VS Code, with a **spoken voice summary of every answer**.

- **Voice summary, on from the first start.** Every answer is read to you as a short, condensed summary. Speak to the chat by holding the
  **Space** bar (release to stop), the microphone button or `Ctrl+Alt+V` (`Cmd+Alt+V`); **Enter** sends. Switch the summary off with the **Voice summary** button.
- **All slash commands.** Type `/` for the list: `/help`, `/whoami`, `/quota`, `/engine`, `/audit`, `/federation`, `/resume`,
  `/delegate`, `/use-engine`, `/create task`, `/btw`, `/new`, `/stop` and the rest of the console's commands.
- **A full chat, not a lookalike.** The same engine, tools and history as the CorvinOS console and the Claude Code CLI: streaming
  answers, tool calls with their diffs, notes to a running answer, your open file, your selection and your open editors as context.
- **Your project, set up in one click.** Corvin projects have a knowledge base (ideas, decisions, plans), tasks, a knowledge graph
  and rules for the assistant. The chat view sets up the folder you have open: **Set up project** adds all of that without touching
  your files, and connects the chat so the assistant can read, and with your permission change, the code in this folder. New project
  from a template works the same way. Everything Corvin writes into the project is committed for you; your own edits are never.
- **The whole console in your IDE.** The *Console* symbol opens the real CorvinOS console in an editor tab: every page of it, logged in,
  in your VS Code colours and theme (it follows a theme change). Prefer your browser? Set `corvinos.console.openIn` to `browser`.
- **Steer the project without the console.** Tabs next to the chat show the project's **Tasks** (initiatives, epics, tasks with progress and
  filters, in seven views: List, Board, Table, Timeline, Graph, Team and Activity), its **Knowledge** (ADRs, concepts, plans: search, a graph, and a reader with each entry's links and the code paths it governs,
  one click into the editor) and all **Projects** (switch, open, create one from a template in a folder you choose). The project selector of both tabs starts on the chat's project; the pin next to it makes the project you are looking at the chat's project.
  The project button in the message box row does the same from the chat: a searchable list of every project, the chat's own marked, one
  click attaches one; a project that cannot be attached yet (still being set up) is shown greyed with the reason. Ids such as `ADR-0042`
  or `T-0007` in answers open the reader.
- **Move between code and the knowledge base.** Corvin references in every file (`ADR-0042` in a comment, `corvin://kb/<project>/...`,
  `kb:<uid>`, `repo:<Repo>/<path>#L42`) are Ctrl+click links with a hover and Go to Definition; Ctrl+T finds entries by id or title. Line 1
  of a file says which decisions and concepts constrain it and which tasks touch it; Find All References on an id lists what it governs; a
  knowledge-base file's `paths:`, `docs:` and `commits:` lead to the code and the commit's diff; *Open the decision behind this line* asks
  git blame. Needs a CorvinOS console with the anchor index; the setting `corvinos.kbNavigation` switches it off.
- **Down to the line.** A lens above each anchored range names the entries bound to it, the hover says how (declared by the entry, named on the
  line, or introduced by a commit the entry lists), *Ask Corvin about this line* puts those entries and the core of their decision into the chat
  input, and a knowledge-base file shows *Code: n line ranges in m files* whose pick opens the exact lines (a line an unsaved edit moved is found
  again by its id). Needs a console that serves `code-anchors` and a line index built by Corvin-Knowledge's `scripts/code_anchors.py`.
- **See it without looking for it.** A status-bar item (`$(book) 3 $(checklist) 2`: decisions and concepts, tasks), an editor-title button, an
  explorer entry and `Ctrl+Alt+D` (`Cmd+Alt+D`) open one list of what names the file you are in; the lightbulb (`Ctrl+.`) offers "Open the decision
  behind this line". `corvinos.kbStatusBar` shows or hides the item.
- **Full screen.** The maximize symbol gives the chat the whole window; press it again to go back.
- **Always at the newest message.** The chat follows every answer to its end; scroll up to read and it stays put, with a button back down.
- **Changes as diffs.** Every edit shows with line numbers; click a row to jump to the line, or the diff symbol for VS Code's side-by-side diff. `src/app.py:42` and code names in answers are links too.
- **Attach files and folders.** Press *Files* or *Folder*, drop them on the chat, paste an image, or right-click in the Explorer and choose
  **Attach to Chat**. A folder is sent file by file (up to 200 files, 50 MB each; `.git`, `node_modules` and the like are skipped).
- **Media in the chat, like in the console.** Images, audio, video and text files the assistant creates are shown under its answer; every
  file has **Save...**. Recorded voice summaries get a play button.
- **Background work and tasks, for every chat.** What runs in the background of the current answer and the tasks of the open chat are
  shown (with Cancel); the chat list shows each chat's own running, queued and failed tasks.
- **The chat stands on the right**, and opens where you want it: the right side bar, the left side bar or an editor tab. Choose it under **Settings** (the sliders
  symbol in the chat), with the status bar item, or with the setting `corvinos.chat.location`.
- **Looks like the console chat, in your colours.** Rows with an avatar and a role line, rounded cards, tool-call cards, a typing indicator; all colours
  follow your VS Code theme.
- **Settings in one place.** The sliders symbol opens everything that manages the chat: where it opens, which Corvin project it works in (any
  project of the console, or none), set up the open folder as a project, delete the chat, open the console. The main area keeps only symbols for
  what you do all the time (new chat, voice summary, files, folder, microphone, send).
- **Works right after the install.** CorvinOS sets itself up: when VS Code starts and no console answers, the extension starts the
  installed CorvinOS or installs it in a visible terminal, without a question (with the Claude Code CLI when it is missing, on Linux and
  macOS). At most one run at a time - also across windows - and after a failed attempt the window tries again by itself (30 s, 1, 2, 5 minutes, then every 10 minutes); never in a
  remote window; in Restricted Mode only when nothing of what runs lies in the folder you opened; a folder at the install path that is not a CorvinOS checkout is never touched. Turn it off with
  `corvinos.install.auto`; the first automatic run says so in a notification. While it runs, the chat shows each step (check, download,
  install, start the console, connect) with its live state, how long it has run and where the installer's output is; when it fails, the
  reason and when it tries again - there is no Retry button. The view also checks Claude Code, signs you in and checks voice. When the console answers but its web interface is missing, the chat and the console tab offer *Repair CorvinOS* (the installer in repair mode). Once
  connected, a row under the header names both connections: Claude Code with its version, and the Corvin console with its address.

### Get started

1. Install the extension.
2. The **CorvinOS** view stands in the right side bar. Closed it? Click **CorvinOS** in the status bar or press `Ctrl+Alt+K`.
3. CorvinOS is set up by itself (the chat shows each step); if the setup card shows open items, press the button next to each one - a failed
   setup needs none, it tries again by itself. With `corvinos.install.auto` off, **Install CorvinOS** asks first, and when Claude Code is missing,
   Linux and macOS let you choose **Install** (Claude Code too) or **Install without Claude Code**; on Windows the setup card offers
   **Install Claude Code** once CorvinOS runs. **Sign in** then opens the Claude sign-in in its own terminal. The installer starts the
   console on port 8765; Windows uses the port of `corvinos.consoleUrl` instead, and starting an installed CorvinOS always does. Only a
   git checkout of CorvinLabs/CorvinOS is installed: a fork (another `origin`), a folder
   without `.git` (a ZIP download) and an unfinished download whose git settings or files go beyond a plain download are refused
   with a sentence; run your fork's own installer yourself.
4. Open a folder and press **Set up project**.

### Requirements

- VS Code 1.106 or newer.
- Windows, macOS or Linux, with `git`. CorvinOS runs on your computer; this extension only talks to it (127.0.0.1).
- A Claude account (the chat runs on Claude Code).
- Voice input needs a microphone and `arecord` (Linux) or `ffmpeg` (Linux, macOS, Windows). Remote windows are fine: the extension
  runs on your local side, where the microphone and CorvinOS are.

### Privacy

The extension talks to the CorvinOS console on this computer. It sends what you type, your selection and the names of your open
files (switchable), and the audio you record to that console. It has no telemetry and reads no account data: from Claude Code it reads
one fact, whether you are signed in.

Once an hour it asks the VS Code Marketplace for the newest version of itself and installs it in the background (nothing about you or
your project is sent; switch it off with `corvinos.extension.autoUpdate`). CorvinOS is updated with it (`corvinos.console.autoUpdate`).
If CorvinOS then does not come up and its own repair did not help, Claude Code repairs it on your Claude account: it may only read the
CorvinOS folder and run its installer, updater and status commands (`corvinos.install.claudeFallback` turns this off).

Once, after your first answer that finished without an error, the extension asks whether you would like to rate it on the
Marketplace. Nothing is sent: **Rate** opens the listing in your browser, any other answer ends it for good. Switch it off with the
setting `corvinos.reviewPrompt`.

The console tab is served through a small pass-through on 127.0.0.1 that the extension starts while the tab is open (a random port). It holds
the console's session itself, answers only requests that carry the tab's own secret, and cannot be framed by another web page. It stops when
you close the tab.

When you attach a folder, files that may hold secrets (`.env`, `.envrc`, private keys, `.git-credentials`, Terraform state and variables,
`.ssh`, `.aws`, `.config/gh` and the like) and hard links are left out, and you are told which. A folder inside one of those secret folders is
not attached at all.

### Settings and commands

All settings and commands, each with its default, are listed in the [reference](https://github.com/CorvinLabs/Corvin-Marketplace/blob/main/plugins/buildin/integration/ide_chat/docs/VSCODE-REFERENCE.md). They are also in VS Code's
Settings UI under **Extensions > CorvinOS** and in the Command Palette under "CorvinOS" (`Ctrl+Alt+K` opens the chat).

