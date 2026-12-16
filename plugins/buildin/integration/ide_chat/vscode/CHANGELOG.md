# Changelog

## 0.5.6 (2026-12-16)

This release joins the two 0.5.5 lines: the published Windows install fix (0.5.5, below) and the Repair work that was built alongside it. Everything the new Repair, update and uninstall steps run on Windows reads its folders inside PowerShell, so none of them carries a variable VS Code would substitute.

- **The Windows install no longer stops at once with exit code 1.** The install command named `${env:ProgramFiles(x86)}` to find Git for Windows, and VS Code replaces `${env:...}` in a terminal's arguments before PowerShell sees them: the result was an unquoted `C:\Program Files (x86)`, a syntax error, so PowerShell ended before the first line ran and no log was written. Install, Repair and the download after an uninstall all failed this way. The path is now read inside PowerShell. A test fails on any install command that carries something VS Code would substitute.
- **Repair CorvinOS when the console answers but its web interface is gone.** A console whose web interface files were removed while it ran (for example by an uninstall) keeps answering its API while `/console/` is "Not Found". The chat and the console tab now name that case and offer *Repair CorvinOS* when the install folder holds a CorvinOS checkout: it runs the CorvinOS installer there in repair mode (`install.sh --repair`, on Windows `install.ps1 -Repair`), which rebuilds what is broken and restarts the console. *Retry* stays. Until the web interface serves again the chat never says "ready" or "running", and no second console is started on a port that answers.
- **Next steps that work on your system.** Windows is never told to run `scripts/console-deploy.sh` or `journalctl`; it gets the repair command or the console's error log in `%TEMP%`. macOS is not told to use `journalctl` either.
- **A re-run brings the checkout's fixes in.** Before the installer runs on an existing CorvinOS checkout, it is updated from GitHub - only as a fast-forward of a clean checkout on its default branch. A folder with changes or commits of its own, on another branch, or without a connection to GitHub is left exactly as it is; the terminal says which, and the installer runs on the code that is there.
- **Leftovers of an earlier installation are named.** When the console refuses to start because its boot check found audit records of an earlier installation (`chain_replaced`), the chat says so and names the CorvinOS uninstaller (on Windows `powershell -ExecutionPolicy Bypass -File <checkout>\uninstall.ps1`; it backs up first and asks before it removes anything), then *Install* again. The extension only explains: it never deletes anything, never runs the uninstaller and never touches the audit records.

## 0.5.5 (2026-12-16)

Install and Repair work again on Windows.

- **The Windows install no longer stops at once with exit code 1.** The install command named `${env:ProgramFiles(x86)}` to find Git for Windows, and VS Code replaces `${env:...}` in a terminal's arguments before PowerShell sees them: the result was an unquoted `C:\Program Files (x86)`, a syntax error, so PowerShell ended before the first line ran and no log was written. Install, Repair and the download after an uninstall all failed this way. The path is now read inside PowerShell. A test fails on any install command that carries something VS Code would substitute.

## 0.5.4 (2026-12-15)

The console is only "ready" when its web interface serves, the connection row is two dots, one voice per turn, and the Marketplace page leads with what the extension does.

- **"Ready" means the console's web interface serves.** The chat and the console tab call the console ready only when its health check answers 200 AND `/console/` serves the web interface (200, `text/html`). Otherwise the chat names a specific state with the reason (for example "the console is up but its web interface is not served") and a Retry button, in the Console tab and in the PyCharm tool window alike.
- **The connection row is two status dots.** Claude Code and the Corvin console, no text; green only when ready, with the words in the tooltip and the accessibility label.
- **One voice per turn.** The chat speaks a turn's summary only through the console's per-turn claim, so the chat, the console tab and the console in the editor never speak the same answer twice. A console that does not know the claim yet (older builds) is still spoken to exactly once, with no silence.
- **A shorter start of the page.** One sentence and three points (voice summary, lower model costs, Infinite Session), then the CorvinOS video (a preview picture that opens it on YouTube) and a VS Code screenshot. The VS Code page shows only VS Code screenshots; the PyCharm ones stay in `docs/screenshots/` for the JetBrains page.
- **"Up to 60 % lower model costs" stated as a measurement of our own.** One short footnote says it was measured on our own installation and that your savings depend on your work; the same in the JetBrains description.
- **Settings and commands moved to the reference** (`docs/VSCODE-REFERENCE.md`); they are still in VS Code's Settings UI and Command Palette.
- **One request for a rating.** After the first answer that finished without an error, VS Code asks once whether you would like to rate the extension; nothing is sent, and the setting `corvinos.reviewPrompt` switches it off.
- **Listing details:** 30 search keywords and a banner in Corvin's gold.

## 0.5.3 (2026-12-15)

An onboarding view for the first setup, both connections in sight, and the chat's project chosen in the chat.

- **A clear onboarding view while CorvinOS is set up.** On a new installation the chat shows what happens instead of a one-line card: five steps (check this computer, download, install, start the console, connect the chat) with their live state, the time since the setup started, where the installer's output is (the terminal or Run window, and on Windows the log in `%TEMP%`), and what to do when it fails: *Install CorvinOS* or *Start CorvinOS* again, *Repair (run the installer again)*, *Show the terminal*. VS Code opens the chat for the automatic first installation, so the view is in sight; PyCharm shows the same view for its *Install CorvinOS* button.
- **Both connections in sight.** Once connected, a row under the header names Claude Code (its version, ready or not) and the Corvin console (its address, connected), instead of a single green "Connected".
- **Choose the chat's project in the chat.** A project button in the message box row opens a searchable list of the console's projects: the chat's project first and marked, the open folder's next, one click attaches it. A project the console cannot attach yet (for example Corvin's built-in project while its knowledge base is still being created) is listed disabled with the reason, and the Tasks/Knowledge pin and *Use in this chat* follow the same rule. If the console still refuses an attach, the chat says so in a plain sentence instead of the raw error.

## 0.5.2 (2026-12-15)

The chat follows the side bar that is focused, and the setup on Windows is sturdier. Nothing else changes if you already run 0.5.1.

- **The listing is titled "CorvinOS: The Amplifier for Claude Code", and Repository, Issues and Project Details are the CorvinOS project** ([github.com/CorvinLabs/CorvinOS](https://github.com/CorvinLabs/CorvinOS)); Homepage stays [corvin-labs.com](https://corvin-labs.com/). License and Changelog come from the files in the package.
- **The chat follows the side bar that is focused.** A side bar that was already showing changed no visibility, so focusing it left the chat live in the other one. The chat now takes over on focus.
- **A sturdier Windows setup** (VS Code and PyCharm): git runs with `core.longpaths=true`, and every setup run keeps a transcript in `%TEMP%\corvinos-setup-<time>.log` that a failed run names.
- **Automatic setup in VS Code** does not start a second installer into the same folder from a second window while an install is running.

## 0.5.1 (2026-12-14)

The store page's Resources point at the right places, and CorvinOS sets itself up when the extension starts.

- **CorvinOS sets itself up when the extension starts.** VS Code has no hook that runs at install time, so the first start is the earliest moment: three seconds after startup, when no console answers on this machine, the extension starts CorvinOS if it is installed, and otherwise (or when starting did not help) runs the same installer as the **Install CorvinOS** button, which also repairs a damaged checkout. Progress shows as a notification, a failure is reported, nothing is installed twice (a running console, Restricted Mode, a remote window and a recent failed attempt all stop it; it gives up after three attempts for six hours). Claude Code is not installed this way. Turn it off with `corvinos.autoInstall`.
- **Resources on the store pages point at the right places.** On the VS Code Marketplace *Homepage* is now the CorvinOS website ([corvin-labs.com](https://corvin-labs.com/)) instead of a folder on GitHub; *Repository* and *Issues* stay with this extension's source and tracker; *License* and *Changelog* come from the files in the package. On the JetBrains page the vendor link is the website too.
- **A file saved from the chat never gets a name Windows rejects** (`CON`, `NUL`, `COM1`, a trailing dot or space); the JetBrains plugin follows the same rule.

## 0.5.0 (2026-12-14)

What the chat does is unchanged from 0.4.0; this release tidies the message box and brings the new store listing.

- **A tidier message box.** The Files and Folder buttons moved from the right to the left end of the row above the message box. They form one small group, followed by the editor-context switch and the active-file chip. What the buttons do is unchanged.
- **Pin a project from Tasks and Knowledge.** The project selector in both tabs starts on the chat's pinned project (marked *this chat*), you can switch to any other project's knowledge base, and the pin button next to the selector makes the project you are looking at the chat's project with one click.
- **A new, fully English description.** A 60-word voice summary leads the text, followed by what sets CorvinOS apart: up to 60 % lower costs, the Infinite Session, graph engineering and context engineering, the task board and the knowledge graph, and the whole console in your IDE.
- **Six screenshots** of the task list, the board, the graph and the knowledge graph in VS Code and PyCharm (`docs/screenshots/`).
- **Links to the website and the repository.** The description points to [corvin-labs.com](https://corvin-labs.com/) and [CorvinOS on GitHub](https://github.com/CorvinLabs/CorvinOS).

## 0.4.0 (2026-12-14)

0.3.0 was never published; its changes are part of 0.4.0.

- **Release hardening.** A full adversarial review before this release. The console tab answers only the IDE (a per-tab secret and `frame-ancestors`:
  another web page can no longer frame a logged-in console). PyCharm's console window never opens an outside address without your click. A second
  quick *New chat* can no longer push out your oldest chat. Long chats open fast (the last 200 messages first, the rest on request). Files that may
  hold secrets (`.env`, keys, `.ssh` and the like) are left out when you attach a folder, and you are told. The install dialog lets you choose whether
  Claude Code is installed too (on Windows the setup card offers it once CorvinOS runs), the port of your console address is used when starting, and
  signing in to Claude Code runs it by its full path. Many smaller fixes: keyboard access, narrow side bars, the voice button, the task views.
- **More secrets stay out of folder attachments.** `.envrc`, `.git-credentials`, Terraform variables and state, `.vault-token`, PuTTY and KeePass
  files, `kubeconfig`, `secrets.yaml`, `.config/gh` and the like are left out; a folder inside a secret folder (such as `~/.aws/sso`) is not attached
  at all, and hard links are left out too.
- **Install continues an unfinished download only when it is a plain one.** A folder whose git settings would run or redirect something (hooks,
  fsmonitor, proxies, includes) or whose own files the download would overwrite is refused with a sentence, and the download comes from the
  CorvinOS address itself; a CorvinOS folder without `.git` (a ZIP download) is refused before you are asked; on Windows the installer always gets
  your console's port. Forks are not installed from the IDE.
- **Files stay inside your folders.** A file found by its name, or in a remote folder, is never opened through a link that leads out of the
  folder; *Sign in* and the installers no longer start in the workspace folder.
- **Fixes from an acceptance run.** With a long chat history the project banner and the setup card keep their buttons in view (they were
  squeezed to a few pixels); after *Make it a CorvinOS project* the Tasks and Knowledge tabs show the new project at once, without a refresh; the
  editor-context switch's tooltip says when the context is off.
- **Needs VS Code 1.106 or newer** (the chat in the right side bar).
- **The console follows a changed address.** Editing `corvinos.consoleUrl` no longer closes the console tab for good or leaves it on the old address:
  the address is applied once you stop typing, and a tab an unusable value had closed opens again. Offline, *Install* and *Start* show on every tab,
  not only in Chat. The voice button keeps showing a summary that is still being prepared; *Team* reads the team again after a refresh in another view.
- **The whole console in your IDE.** The *Console* button opens the real CorvinOS console in an editor tab, logged in, every page of it, in your
  IDE's colours and theme; `corvinos.console.openIn` = `browser` opens the system browser instead.
- **Seven views of the tasks.** *List*, *Board*, *Table*, *Timeline*, *Graph*, *Team* and *Activity* in the Tasks tab, all read-only.
- **A better knowledge graph** laid out in islands like the console's, always fitted to the view, with zoom and *Fit*.
- **A folder with its own `docs/`** can be set up: *Move docs/ to documentation/* renames it after you confirm (never a delete or an overwrite).
- **Diffs with a jump into your code**, paths and code names in answers open the file at the line or the symbol search, and a one-click banner makes the open folder a CorvinOS project.
- **Projects follows Chat** in the tab row.
- **Tasks, knowledge and projects next to the chat.** A tab row under the header switches between *Chat*, *Tasks*, *Knowledge* and *Projects*;
  the chat keeps running meanwhile and a dot on its tab marks a new answer.
- **Tasks**: the project's board as initiative, epic and task with counts, progress, a text and a status filter. A task opens in the reader;
  the chat symbol puts it into the input ("work on it").
- **Knowledge**: search by id or title, type filters, and a graph (the whole base up to 250 entries, otherwise the neighbourhood of the selected one;
  drag to pan, wheel to zoom). The reader shows an ADR, concept, plan or task with its status, its links in and out, and its `paths:` - each path
  opens in the editor. *Open file* opens the entry's own Markdown file; *Ask in chat* hands it to the chat.
- **Ids in answers are links.** `ADR-0042`, `T-0007`, `E-012`, `CONCEPT-0003` and friends open the reader.
- **Projects**: every project of the console with *Tasks*, *Knowledge*, *Use in this chat* and *Open folder*, and **New project from a template**
  at any time, in a folder you choose.
- **Full screen.** The maximize symbol moves the chat into an editor tab, closes the side bars and maximizes it; pressed again, it goes back.
  Also `CorvinOS: Toggle full-screen chat`, `Show the project's tasks`, `Show the knowledge base`, `Show the projects`, `New project from a template`.
- **Files in tool cards open in sub folders.** The console names only the file (`limits.py`) in a tool card; the IDE now finds it in the open folder
  (a diff decides between files of the same name, otherwise the most recently changed one is taken and you are told). A folder in an ADR's `paths:` is
  shown in the explorer.
- **The chat always shows the newest message.** It used to stop following after a long answer or diff; now it stays at the end unless you scroll
  up on purpose, and a button brings you back down.

## 0.2.0

- **Attach files and folders.** *Files* and *Folder* in the chat (or drop them, paste an image, or use **Attach to Chat** in the Explorer menu).
  A folder is flattened like in the console (`src/app.ts` becomes `src__app.ts`); `.git`, `node_modules` and the like are skipped. Up to 200 files,
  50 MB each. The assistant sees them exactly as in the console chat.
- **Media in the chat.** Images, audio, video and text files the assistant creates are shown under its answer, with **Save...** for every file.
  Recorded voice summaries get a play button.
- **Background work and tasks of every chat.** What runs in the background of the current answer, and the tasks of the open chat (with Cancel),
  are shown; every chat in the list shows its own running, queued and failed tasks.
- **The chat opens where you want it.** Left side bar, right side bar or an editor tab (the **Move** button, the status bar item,
  `CorvinOS: Choose where the chat opens`, or the setting `corvinos.chat.location`). Only one place is live at a time.
- **A look closer to the console chat, in your IDE's colours.** Rows with an avatar, a role line and the time, rounded message cards, cards for tool
  calls, three dots and a cursor while an answer is written, a rounded composer. Every colour comes from the IDE's theme (light, dark or high
  contrast); the accent is the IDE's own action colour.
- **Settings in one place, symbols instead of words.** The sliders symbol opens where the chat opens, which Corvin project it works in (any project
  of the console, or none; your choice is kept for that chat), set up the open folder, delete the chat and open the console. The Move button is gone.
  Buttons are symbols with a tooltip.
- **The voice summary's audio player follows the IDE's theme** (it was white on a dark IDE).
- **A steadier install.** Clear messages for a missing or unusable git (including the macOS Xcode prompt) and for GitHub that cannot be reached;
  an interrupted download is completed instead of refused; a failed installer is reported at once (the card no longer waits for the terminal to
  be closed); a failed Claude Code download is no longer reported as a success; Git for Windows and WinGet places are found when the IDE's PATH is short.

## 0.1.0

First release (preview).

- The CorvinOS chat in the side bar: streaming answers, chat history, tool calls with diffs, notes to a running answer, stop.
- Voice summary on from the first start; voice input with the microphone button or `Ctrl+Alt+V`.
- All console slash commands, with a command list as you type; `/new` and `/stop` work like in the console.
- Editor context: active file, selection and open editors (switchable); Restricted Mode sends only your selection.
- Setup card: checks Claude Code (installed, signed in), voice and the open folder; offers to install CorvinOS and Claude Code
  after a confirmation, and to sign in.
- Corvin projects: set up the open folder (knowledge base, tasks, graph, rules) or create a new project from a template; the chat
  is connected to the project, and with your permission the assistant can change its files. What Corvin writes is committed for you.
