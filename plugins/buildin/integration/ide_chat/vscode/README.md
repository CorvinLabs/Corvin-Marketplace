# CorvinOS for VS Code

The full CorvinOS chat in your editor, with a **spoken voice summary of every answer**, a task board and a knowledge graph.

**Links:** [corvin-labs.com](https://corvin-labs.com/) · [CorvinOS on GitHub](https://github.com/CorvinLabs/CorvinOS)

## Voice summary

> Listen instead of reading: CorvinOS reads every answer to you as a short spoken summary, and you reply by microphone. You save up to 60 percent of costs because the right model is always chosen. The Infinite Session forgets nothing, even after days. Graph engineering links tasks, decisions and knowledge, and context engineering gives the assistant exactly the right context.

## What you get

- **Save up to 60 % of costs.** Automatic model routing sends simple questions to cheaper models and brings in the strongest one only when needed. Savings depend on how you use it.
- **Infinite Session.** The chat never loses the thread: every round is saved in full and restored after a reset or a compaction, so a conversation can run for days and weeks.
- **Graph engineering.** Tasks, decisions (ADRs), concepts and plans are linked as a knowledge graph: see how things connect, the neighbourhood of every entry and the code a decision governs.
- **Context engineering.** The assistant gets the right context per request instead of everything: your active file, the selection, open editors and your project's knowledge.
- **Task board and knowledge graph.** Seven views of the tasks (List, Board, Table, Timeline, Graph, Team, Activity) and the knowledge graph with search and a reader, right next to the chat.
- **Voice from the first start.** Speak with the microphone button and hear every answer as a short summary.
- **The whole console in your IDE.** The real CorvinOS console as a tab or tool window, in your IDE's colours and theme.

## Links

- Website: [corvin-labs.com](https://corvin-labs.com/)
- CorvinOS, the open-source platform behind this extension: [github.com/CorvinLabs/CorvinOS](https://github.com/CorvinLabs/CorvinOS)

## Screenshots

![Tasks of the project next to the editor (PyCharm)](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-pycharm-01-hero-tasks-dark.png)

*Tasks of the project next to the editor (PyCharm)*

![Board with Open, In progress, Blocked and Complete, full screen (PyCharm)](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-pycharm-03-board-dark-fullscreen.png)

*Board with Open, In progress, Blocked and Complete, full screen (PyCharm)*

![Graph of an initiative with epics and tasks, full screen (PyCharm)](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-pycharm-04-graph-dark-fullscreen.png)

*Graph of an initiative with epics and tasks, full screen (PyCharm)*

![Knowledge graph: the neighbourhood of a decision (PyCharm)](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-pycharm-06-knowledge-neighbourhood-dark-fullscreen.png)

*Knowledge graph: the neighbourhood of a decision (PyCharm)*

![Task graph, full screen (VS Code)](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-04-graph-dark-fullscreen.png)

*Task graph, full screen (VS Code)*

![Knowledge graph: the neighbourhood of a decision (VS Code)](https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/docs/screenshots/ide-vscode-06-knowledge-neighbourhood-dark-fullscreen.png)

*Knowledge graph: the neighbourhood of a decision (VS Code)*

---

## Details

The full CorvinOS chat inside VS Code, with a **spoken voice summary of every answer**.

- **Voice summary, on from the first start.** Every answer is read to you as a short, condensed summary. Speak to the chat with the
  microphone button or `Ctrl+Alt+V` (`Cmd+Alt+V`). Switch the summary off with the **Voice summary** button.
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
- **Full screen.** The maximize symbol gives the chat the whole window; press it again to go back.
- **Always at the newest message.** The chat follows every answer to its end; scroll up to read and it stays put, with a button back down.
- **Changes as diffs.** Every edit shows with line numbers; click a row to jump to the line, or the diff symbol for VS Code's side-by-side diff. `src/app.py:42` and code names in answers are links too.
- **Attach files and folders.** Press *Files* or *Folder*, drop them on the chat, paste an image, or right-click in the Explorer and choose
  **Attach to Chat**. A folder is sent file by file (up to 200 files, 50 MB each; `.git`, `node_modules` and the like are skipped).
- **Media in the chat, like in the console.** Images, audio, video and text files the assistant creates are shown under its answer; every
  file has **Save...**. Recorded voice summaries get a play button.
- **Background work and tasks, for every chat.** What runs in the background of the current answer and the tasks of the open chat are
  shown (with Cancel); the chat list shows each chat's own running, queued and failed tasks.
- **The chat opens where you want it:** the left side bar, the right side bar or an editor tab. Choose it under **Settings** (the sliders
  symbol in the chat), with the status bar item, or with the setting `corvinos.chat.location`.
- **Looks like the console chat, in your colours.** Rows with an avatar and a role line, rounded cards, tool-call cards, a typing indicator; all colours
  follow your VS Code theme.
- **Settings in one place.** The sliders symbol opens everything that manages the chat: where it opens, which Corvin project it works in (any
  project of the console, or none), set up the open folder as a project, delete the chat, open the console. The main area keeps only symbols for
  what you do all the time (new chat, voice summary, files, folder, microphone, send).
- **Works right after the install.** The view checks Claude Code, signs you in, checks voice, and sets CorvinOS up itself when it is
  missing (setting `corvinos.autoInstall`). While it does, the chat shows each step (check, download, install, start the console,
  connect) with its live state, how long it has run, where the installer's output is, and *Start CorvinOS* again or *Repair* if it fails. Once
  connected, a row under the header names both connections: Claude Code with its version, and the Corvin console with its address.

### Get started

1. Install the extension.
2. Open the **CorvinOS** view (the `>_` prompt icon in the activity bar).
3. If the setup card shows open items, press the button next to each one. CorvinOS is installed from its public repository after you
   confirm. When Claude Code is missing, Linux and macOS let you choose **Install** (Claude Code too) or **Install without Claude
   Code**; on Windows the setup card offers **Install Claude Code** once CorvinOS runs. **Sign in** then opens the Claude sign-in in
   its own terminal. The installer starts the console on port 8765; Windows uses the port of `corvinos.consoleUrl` instead, and
   **Start CorvinOS** always does. Only a git checkout of CorvinLabs/CorvinOS is installed: a fork (another `origin`), a folder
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

The extension only talks to the CorvinOS console on this computer. It sends what you type, your selection and the names of your open
files (switchable), and the audio you record to that console. It has no telemetry and reads no account data: from Claude Code it reads
one fact, whether you are signed in.

The console tab is served through a small pass-through on 127.0.0.1 that the extension starts while the tab is open (a random port). It holds
the console's session itself, answers only requests that carry the tab's own secret, and cannot be framed by another web page. It stops when
you close the tab.

When you attach a folder, files that may hold secrets (`.env`, `.envrc`, private keys, `.git-credentials`, Terraform state and variables,
`.ssh`, `.aws`, `.config/gh` and the like) and hard links are left out, and you are told which. A folder inside one of those secret folders is
not attached at all.

### Settings and commands

| Setting | Default | Meaning |
|---|---|---|
| `corvinos.voice.summary` | `true` | Read a spoken summary of every answer |
| `corvinos.voice.language` | VS Code language | Language for speech, e.g. `de` |
| `corvinos.voice.autoSend` | `true` | Send a recording right after it ends |
| `corvinos.voice.maxSeconds` | `120` | Longest recording |
| `corvinos.voice.inputDevice` | default | Microphone to record from |
| `corvinos.chat.location` | `left` | Where commands and the status bar item open the chat: `left`, `right` or `editor` |
| `corvinos.statusBar` | `true` | Show the CorvinOS item in the status bar |
| `corvinos.consoleUrl` | `http://127.0.0.1:8765` | Local console address (this machine only) |
| `corvinos.autoInstall` | `true` | Start, install or repair CorvinOS by itself when the extension starts and no console answers (not in Restricted Mode or a remote window) |
| `corvinos.install.directory` | `~/CorvinOS` | Where CorvinOS is installed |
| `corvinos.console.openIn` | `editor` | Where the Console symbol opens the console: an editor tab, or the system `browser` |

Commands (`Ctrl+Shift+P`, "CorvinOS"; `Ctrl+Alt+K` opens the chat): Open the chat (left, right, editor tab or a menu), Attach to Chat, Attach the active file, Ask about the selection, New chat, Start or stop voice input, Set up this folder as a Corvin
project, Check setup, Reconnect, Install CorvinOS, Open the console in the browser, Toggle full-screen chat, Show the project's tasks, Show the knowledge base, Show the projects,
New project from a template.

This is a preview release (0.x): the chat and the setup flow are complete, the polish is ongoing.
