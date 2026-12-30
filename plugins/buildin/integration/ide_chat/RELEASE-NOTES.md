# Release notes

## 1.0.0 (2026-12-31)

The first stable release of CorvinOS for VS Code and the JetBrains IDEs. It contains everything up to 0.6.127; no setting or
command was renamed or removed, so an update needs no action.

- Chat, side chat and voice call in the editor, with sessions shared with the CorvinOS console on your own machine.
- Console pages as windows inside VS Code: Tasks, Projects, Storage, Documents, Sheets, Slides, Paint and your plugins.
- Setup from inside the IDE on Windows, macOS and Linux: it continues after an interruption and says why it failed.
- `/model opus`, `/model sonnet once` and `/model auto` choose the model of a chat (needs CorvinOS 1.0.0).

## 0.6.127 (2026-12-30)

- Windows: after VS Code was closed during a setup, the next start no longer waits for a setup nobody runs. The setup lock now carries a heartbeat; a process number alone could not tell, because Windows gives the number of a closed program to another one within seconds (seen on a test machine). PyCharm reads the heartbeat too.

## 0.6.126 (2026-12-30)

The setup says why it failed, and goes on after the IDE was closed (ADR-0042). Tested on real Windows machines (GitHub runners)
after a real install, through the extension's own start path.

- "The IDE was closed before the setup ended" no longer hides the real cause. That sentence was written before every attempt and
  stayed when the setup stopped on an error or the window reloaded - and the next start then waited an hour. An attempt the IDE
  did not finish is now continued at the next start; an error is shown with its message.
- When the setup fails, the card names the cause: the installer's own reason (a Group Policy that forbids scripts, the network, a
  full disk, a lock) with its last lines, the program that holds the console's port, or the start that ended, with its output.
- New: **CorvinOS: Create Setup Diagnostics Report** (and a *Diagnostics report* button on the card). It is also written by itself
  after every failed attempt. Home folder, user and computer name, e-mail and IP addresses, keys and tokens are removed.
- Several CorvinOS folders: the extension uses the setting, else the one the installed `corvinos-serve` runs, else `~/CorvinOS` -
  it no longer clones a second CorvinOS beside one it found.
- Windows: the console is started through the installer's own autostart task first, so it outlives the editor; a slow first start
  is waited for while it runs; PowerShell 7 alone is enough to install.
- Claude Code repairs after every failed setup when it is installed and signed in (setting `corvinos.install.claudeFallback`):
  you see every command it runs in the *CorvinOS Setup* output, it can only run the installer, the updater and status commands,
  never edits files, never runs with administrator rights, and treats the logs it reads as untrusted. Whether it worked is decided
  by asking the console.
- PyCharm / IntelliJ: an attempt cut off by a closed IDE is continued at the next start too, and an error of the setup is shown with
  its message. The diagnostics report, the port check and the Claude Code repair are VS Code only in this release.

## 0.6.125 (2026-12-29)

- Workspace has a "Storage" row: every document, spreadsheet, presentation, drawing and file of CorvinOS in one place.
  Needs a CorvinOS with the office suite.

Fixes from a full review of the extension:

- Windows: rename, delete and other questions of a page work (they were silent in VS Code); links that want a browser open
  there; print previews show; a page keeps its place after a restart; one window that cannot come back no longer keeps the
  others closed; two windows opened together no longer lose their connection.
- A sensitive page reached through a link is closed again until you allow it.
- Voice Summary asks before its chat takes the place of another one, shows a failed answer as an error, never shows a late
  answer on the next file, and a file's own text cannot end its block in the question.
- Restricted Mode: the assistant reads no files, file names, open tabs or problems of the folder.
- An extension update the editor did not install no longer restarts it. Starting CorvinOS no longer freezes the editor.
- Recording uses an ffmpeg named by the console only when it belongs to you or to the system.
- Commands that need a list entry are no longer offered in the palette.

Also in this release:

- A note typed while an answer runs looks like a message of yours, in the side chat's colour. A note the answer can no longer
  take is sent as a normal message when the answer is done, instead of being dropped.
- Windows: the installation works when the editor was started from PowerShell 7.
- PyCharm / IntelliJ: still from 2025.2 on, Community included, with the voice call of 0.6.124. The office suite runs in the
  CorvinOS console window.

## 0.6.124 (2026-12-28)

- Voice Summary: the summary of a file, the answers to questions about it and their read-out use the language set under
  CorvinOS > Voice. Spoken chat summaries follow it too.

## 0.6.123 (2026-12-27)

- Voice call: a phone button in the chat and the side chat starts a spoken conversation with Corvin. Speech is recognised
  and spoken on your own machine; what you ask for goes to the chat like a typed message and the answer is read to you.
  VS Code only. Needs a CorvinOS of the same day or newer.

## 0.6.121 (2026-12-27)

- Paint (and other new console pages) missing after installing over an older CorvinOS: the installer now rebuilds a console
  that is older than its sources. With this version CorvinOS is updated and rebuilt, which repairs an affected installation.

## 0.6.120 (2026-12-27)

- The extension keeps itself up to date: it looks in the Marketplace every hour, installs in the background and switches over when
  nothing is running. New setting `corvinos.extension.autoUpdate` (on).
- A failed or cut-off CorvinOS update, or a CorvinOS that does not come up after start and repair, is handed to Claude Code, which
  may only run the installer, the updater and status commands. New setting `corvinos.install.claudeFallback` (on).
- A console that answers without its web interface is now repaired at start.
- The console started by the plugin now keeps a log and, on Windows, outlives the VS Code window.

## 0.6.119 (2026-12-27)

- VS Code canvas: nothing drawn is lost. Strokes made while the console is away wait and are saved when it is back; what is
  not saved when you switch chats goes to the drawing it was made in; a text that cannot be saved comes back into the editor.
- VS Code canvas: undo and redo, drawings can be renamed and deleted, an own colour for fill, PNG export at 1920 x 1200.
- VS Code canvas: missed live updates are fetched, and a drawing deleted elsewhere is closed.
- VS Code: console windows stay open when the console is rebuilding or briefly away, close when their panel is really gone or no
  longer allowed, and are not carried over to another console.

## 0.6.118 (2026-12-27)

- VS Code: canvas paths drawn point by point with **fill** are filled now (before, only the outline showed).

## 0.6.117 (2026-12-27)

- VS Code: **the canvas is styled now**: the side chat blocked its stylesheet, so fields and buttons showed in the browser's white
  defaults. The maximize button is a symbol right beside the drawing.

## 0.6.116 (2026-12-27)

- VS Code: **the canvas looks like VS Code**: it follows your colour theme, with icon tools, VS Code menus and a Layers section. The
  maximize button sits in the top right corner, larger and labelled.

## 0.6.115 (2026-12-26)

- VS Code: **a panel or plugin installed during a chat shows in the side bar at once** - the lists are read again after every answer,
  when the window gets the focus and every 30 seconds; before, only a new window showed it.
- VS Code: canvas fixes found by testing every function: double-click opens a text block again; an action on several layers
  (group, shadow, opacity) no longer stops half way; layers merged by the agent keep their shadow and opacity.

## 0.6.114 (2026-12-26)

- VS Code: **the side chat canvas is a full paint program**: menus (File, Edit, View, Layer, Shape, Text, Effect), nine shapes
  (rectangle, process box, decision, ellipse, triangle, star, hexagon, line, arrow), fill, shadow, dashed and dotted lines, opacity, a colour palette.
- VS Code: **text is typed in a real editor**: several lines, caret and selection, font, size, bold, italic, alignment and colour apply live,
  Ctrl+Enter places it, Esc cancels. Double-click a text layer to edit it again.
- VS Code: **layers fold together**: one agent turn or task is one group in the layer panel; merge selected stroke layers, group and ungroup,
  duplicate, delete, undo your last layer, move text and images by dragging.
- Fixed: shapes and fills were saved as plain pen strokes and reopened without their shape.
- Console: the main chat's canvas is the same paint program as the side chat, and the agent gets the open canvas with each message.

## 0.6.113 (2026-12-26)

- VS Code: **the Voice Summary popup opens right above its yellow button** at the bottom right: new summary, ask by voice or typed, stop,
  10 s jumps, length. This is the default, also for new installations. The input line at the top is `corvinos.voiceSummary.popupStyle: top`.
- VS Code: **Markdown shown in CorvinOS can be read aloud**: decisions, concepts and notes in the Markdown panel (new "Read aloud" button
  there), and the file of VS Code's own Markdown preview.
- Fixed: a spoken file summary was filed under the last answer of the open chat.
- JetBrains: version catch-up only.

## 0.6.112 (2026-12-26)

- VS Code: a comparison of a file opens in a window of its own, from "Running" and from the chat (`corvinos.diff.openIn: tab` keeps it
  a tab). JetBrains: version catch-up only.

## 0.6.111 (2026-12-26)

- **Every link to a file opens it.** The chat, the side chat, plugin windows, the Markdown panel and "Running" now use one opener. Files
  of other checkouts open too (credentials and files outside any repository are asked about first), images, PDFs and binary files get
  their own viewer, a file whose worktree is gone opens in the lasting checkout. What cannot be opened is said.
- **Markdown opens rendered** in the CorvinOS panel, at the linked section or line, now with tables; a button opens the source file.
- **Changes are always side by side**, also in a narrow editor (default for all VS Code diffs; your own setting wins). "Running" compares
  with the state before the run, so work the run already committed is shown, as are new and deleted files.
- Links in the side chat and in plugin windows did nothing before. JetBrains: tables in answers.

## 0.6.110 (2026-12-26)

- **You can always stop the voice summary and jump back in it.** Where VS Code does not let a freshly opened chat start audio, the summary
  was spoken by a program outside the chat: the player stood at 0:00 and could not stop it. Now that player runs along, has a Stop button,
  and takes over at the first click or drag.
- The setting that plays summaries immediately (`corvinos.voice.autoplay`, on by default) says so in clearer words.

## 0.6.109 (2026-12-26)

- VS Code: "Running" is grouped by status (Running, Waiting, Failed, Done, Cancelled, Stale) and now lists finished chat runs, with "Open chat". Needs a console that no longer reports finished work as running. JetBrains: version catch-up only.

## 0.6.108 (2026-12-26)

- **The voice summary always shows.** Every spoken summary opens as a player under its answer the moment it exists, plays, and stays there.
  Before, a summary that played by itself left no player at all.
- It is also made when the chat was opened again while the answer was still running; until now that answer stayed silent.
- It is still there after a restart: the summary is made from the text the console files it under, and an answer without a recording shows
  its task's voice summary (needs a console that knows `voice_recaps`).
- Starting one player ends the other; a summary that arrives while you record is shown at once and spoken afterwards.
- Dictation: a recording started in the chat, the side chat or the Voice Summary window can no longer be ended by one of the others.
- A new chat window opens an empty chat, not the most recent one.
- VS Code: a new extension version asks CorvinOS to update itself too, once per version (not while a chat answers, not with auto-update off).
- PyCharm / IntelliJ: the same players; stopping and starting a dictation quickly no longer loses the second one.

## 0.6.107 (2026-12-25)

- VS Code: a card in "Running" now says what the run does right now and lists the files it reads and changes (click to open, "diff" against the last commit), with "Watch live" to jump to its chat. Needs a console that reports them. JetBrains: version catch-up only.

## 0.6.106 (2026-12-25)

- VS Code: the "Running" side bar section is now a board: count tiles per state, one coloured card per run (what waits for you first), step dots, and dead records folded away under "Stale". JetBrains: version catch-up only.

## 0.6.105 (2026-12-25)

- VS Code: new side bar section "Running" under "Side chat": every running task and agent run, grouped by kind, with status and duration, refreshing while visible. Read-only; a click opens the details. JetBrains: version catch-up only.

## 0.6.104 (2026-12-25)

- VS Code: a new "Active tasks" entry under Workspace shows every task currently running on the console - chat
  turns, background tasks, A2A, ACS, workflows - as a Markdown document, one click away, refreshing itself every
  few seconds while open. It is read-only, like the existing Activity view: nothing here cancels or resumes a run.
  JetBrains: version catch-up only, no visible change.

## 0.6.103 (2026-12-24)

- The JetBrains package catches up again (0.6.96 through 0.6.102 were VS Code-only) and now builds against PyCharm
  Community Edition, not Professional - a compile-time guarantee that it uses no Ultimate/Pro-only API. No paid
  JetBrains license is required, on any of their IDEs.
- Both plugins' descriptions now cover the rest of the platform: self-learning, Forge (build your own tools/skills),
  Agentic Compute and the plugin marketplace, and the messaging bridges the same console answers on - alongside
  Infinite Session, the knowledge graph and context engineering. Voice summary stays the lead feature.
- VS Code: the hero GIF's YouTube video link is removed from the README.

## 0.6.101 (2026-12-24)

- The Windows list's "Console" group is dissolved: its areas (Overview, Messaging, Assistant, Build, Data, System, ...) now
  sit directly at the root of the list, beside Chats, Workspace and Plugins, instead of nested one level deeper.

## 0.6.95 (2026-12-23)

- A retry button for the Windows list when no console panel is available (Tasks, Knowledge,
  Plugins, Marketplace) - starts or installs CorvinOS without switching views.

## 0.6.94 (2026-12-23)

- Console start on managed Windows machines now survives the IDE window closing (Task
  Scheduler fallback when WMI process creation is refused).

## 0.6.93 (2026-12-23)

- Side chat board images: real thumbnails, a lightbox to view them large and navigate, and a
  button to draw on them together with the agent.

## 0.6.92 (2026-12-23)

- Fixed a duplicate canvas toggle/host button left by the previous release's commit.
- Verified end to end: an agent can really draw into the side chat's shared canvas.

## 0.6.91 (2026-12-23)

- Side chat composer now looks like the main chat's: icon buttons, one-line input.

## 0.6.90 (2026-12-23)

- Mic and file/folder attach in the side chat.

## 0.6.89 (2026-12-23)

- Red Send/Stop button while the agent is working.
- The side chat opens as a big tab instead of the collapsed sidebar view.
- A status dot (green/yellow/red) per chat session, in the chat switcher and on its tab icon.

## 0.6.87 (2026-12-23)

- A canvas panel in the side chat: draw with the agent, reuse old drawings - list and reopen past canvases, pen,
  eraser, shapes with an optional fill, a free colour picker, image import, and a layers list showing who drew what.
- Fix: the "open side chat" composer button now survives a clean rebuild (and now also exists in JetBrains IDEs).

## 0.6.84 (2026-12-22)

- "AI Quality Settings" (the LDD master switch, presets and 12 layers, plus Quality Gate & Disciplines) is now built into
  the Settings window too - a different page than the read-only "Quality" gates dashboard, this one writes every control
  straight to the tenant, like the console's own page.
- Panel visual-consistency pass: Voice Summary's bubble padding/header gap and Settings' reset-button radius now match
  every other panel.
- CorvinTV leaves the chat's own tab row - still a feature, reachable from the Windows menu's Plugins entry instead.

## 0.6.82 (2026-12-22)

- The "Quality" page is now built into the Settings window too - a read-only gates dashboard, no field anywhere written back.

## 0.6.81 (2026-12-22)

- Fixed: the Settings window's "API Keys"/"Connectors" pages could show "Not connected to a console right now" forever, even
  once the chat itself was clearly connected.

## 0.6.80 (2026-12-22)

- Fixed: Voice Summary could show the previous file's summary after a fast file/project switch.
- Fixed: a second, overlapping "stop recording" could wrongly report "The recording is empty."
- Fixed: a recorder temp folder could leak on Windows after a forced stop.
- Fixed: a case-insensitive spelling of a panel/console id could bypass the "Corvin never operates the chat" guard.
- Internal: every package/manifest version is back in sync with this extension's own version.

## 0.6.27 (2026-12-19)

- The JetBrains package is actually built and shipped again (`corvinos-chat-jetbrains-0.6.27.zip`), catching up on 0.6.21 through 0.6.26,
  which only ever took over the version number and the shared chat page, never a rebuilt ZIP (IDE control and the assistant's browser view
  of 0.6.25/0.6.26 stay VS Code only - JetBrains has neither).
- Space is now push-to-talk: holding it records, releasing it stops (the transcript still lands in the message box; holding it again
  continues the dictation, Enter still sends). The mic button is unchanged (click to start, click to stop).

## 0.6.26 (2026-12-19)

- Result of an adversarial review of 0.6.25 (own review plus an independent one): the browser view's Pause and Close did nothing, a browser
  question could not be answered in VS Code, approval questions cut long commands, links led out of the open folders, an answer given after the
  request had ended still ran, and two windows on one chat could steer the wrong one. All fixed, each with a test; see CHANGELOG.md.
- CorvinTV: the preview stage and the cards have the dark blue of the videos' template.
- 0.6.25 was released half bumped (setup.py, provider.py, the client and the JetBrains files still said 0.6.24) although its notes said no new
  test failed; every version field is 0.6.26 now.
- Steering the right one of two windows needs a console of the same date.
- The JetBrains package was not built for this version; it only takes over the version number and the shared chat page.

## 0.6.25 (2026-12-19)

- CorvinOS can steer VS Code: the assistant reads the active file, tabs and problems, opens files, arranges views and - only after you
  answer in VS Code - changes a file or runs a command. Setting `corvinos.ide.control` (`off`, `view` by default, `ask`). Needs a console
  from the same date (it relays `ide_hello`/`ide`/`ide_result`).
- The agent's browser shows inside VS Code ("CorvinOS Browser": live picture, action log, pause and close).
- The Decision panel can be detached into an editor tab or a window and docked back.
- A hidden chat comes back at startup (setting `corvinos.chat.revealOnStart`).
- Code in the chat is coloured like the editor.
- Tested on Windows with the plugin test suite (same 25 known POSIX/symlink failures as before, none new); not tried in a real VS Code
  against a real console before this release note; the JetBrains package was not changed or rebuilt.

## 0.6.24 (2026-12-19)

- CorvinOS always stands in the right side bar (Settings still offers the left one or an editor tab).
- CorvinTV: making a video survives a slow or silent console; new look with the CorvinOS mark, attachments, voice input, templates as symbols,
  stop, change, save, delete, quality and preview pictures.
- Voice: spoken summaries and dictation survive a dropped connection; the microphone on Windows starts at once.
- All views update by themselves.
- Verified in real VS Code 1.151 on Windows against a sandbox console (a real video was made and played with sound); speaking into a real
  microphone was not tested, and the JetBrains package was not built for this version.

## 0.6.23 (2026-12-19)

- The YouTube feature is removed (the editor's webview cannot decode YouTube's audio, so it never played inline); the plugin no longer contacts YouTube.
- CorvinTV: the input to make a video sits directly under the player, "My videos" below it.
- Removed the "is ready / first steps" card and the empty-chat hint; no project drop-down in Tasks, Knowledge and CorvinTV (the Projects tab and the chat choose the project; the active project's card is brighter).

## 0.6.22 (2026-12-18)

- CorvinTV: one full-width player on top of the tab for every video, a switch between "My videos" and the CorvinOS channel (with
  counts and previous/next), full screen that carries the video over; only the project drop-down sits above it.
- Fix: CorvinTV videos were silent in the IDE (the webview has no AAC decoder); videos now carry MP3 in the MP4.
- Fix: a channel video no longer shows "Error 153"; where the webview cannot decode YouTube's audio (VS Code), the tab offers
  "Watch in the browser" instead of a player that cannot work.
- Verified in real VS Code 1.151 and against a live console; the JetBrains build was not rebuilt or run for this version.

## 0.6.21 (2026-12-18)

- A decision, concept or task referenced from the code now renders next to the code (ADR-0017): a dockable Decision panel by
  default, or the chat's own reader (`corvinos.decisionView`), instead of the raw file. The panel starts collapsed, expands itself
  on first use, and can be dragged or torn off into its own window.
- Knowledge-entity references and lenses in the editor now carry a 💡 lightbulb, visible without hovering.
- Fix: two more ways the Windows console-start could fall back to the IDE-tied spawn (0.6.17's own fix) - a longer WMI timeout and a
  `pwsh.exe` fallback when `powershell.exe` is missing. Not verified against a real Windows run.

## 0.6.20 (2026-12-18)

- Something to watch while an agent works: a "My videos" library with autoplay, and CorvinOS's own YouTube
  channel, both playable right in the CorvinTV tab (ADR-0005).

## 0.6.19 (2026-12-18)

- A failed CorvinTV job now shows the console's real reason (e.g. a missing playwright package and its exact fix
  command) right in the tab, instead of a dead-end "open the console for details".

## 0.6.18 (2026-12-18)

- Fix: CorvinTV read the wrong field from the job-start response, so a started job always froze right after "Started." -
  verified fixed against a real rendered video (real storyboard, narration, encoding).

## 0.6.17 (2026-12-18)

- Fix: on Windows, the console the IDE starts no longer dies when the IDE window closes (it shared the IDE's job object and was
  torn down with it); the start now goes through WMI, falling back to the previous start if that fails.

## 0.6.16 (2026-12-18)

- CorvinTV now plays the finished video right in the tab - no need to open the console.
- Fix: a console that has not started yet no longer shows a raw JavaScript error; every tab now says "CorvinOS is not connected".

## 0.6.15 (2026-12-18)

- CorvinTV, the fifth tab: pick a template, describe what the video should be about, and it is made in the project you are working in.
  Progress shows while the tab is open. The groundwork shipped in 0.6.14; this release makes it reachable from the chat.

## 0.6.14 (2026-12-18)

- A linked document in the chat (`[parser](src/app/parser.py#L42)`) now opens in the editor at the right place, on Windows, macOS and Linux.
- CorvinTV in the project cycle, groundwork (CONCEPT-0147): a video job may now carry a project and is filed into that project's own repository
  on completion, with the new `code_tour` template as its default. The visible CorvinTV tab in the chat view follows in a later release.

## 0.6.13 (2026-12-17)

- Speech input turns green by itself: the extension records with the ffmpeg the running CorvinOS names, wherever it is installed, also while recording; it keeps checking and says whether the microphone or ffmpeg is missing. Needs a current CorvinOS.
- Cost and efficiency: share of answers per model (Opus, Sonnet, Haiku) with its cost; an older CorvinOS still shows its cost, marked as a lower bound; the figures are read again after a reconnect.
- **Corvin's own source folder gets the Corvin project without a click.** Opening the CorvinOS checkout no longer shows the "This is the CorvinOS source
  folder itself ..." banner: the chat is connected to the built-in Corvin project (its knowledge and tasks) by itself, and the setup card shows it as
  ready. The folder is still never made a project and its `docs/` is never moved. If the console has no usable built-in project yet, the card says why
  and the banner button stays as the fallback. Both IDEs.

## 0.6.12 (2026-12-17)

Voice with two keys, and no click before Corvin speaks.

- **Space and Enter are all it takes.** Space starts speaking, Space again pauses and the text appears in the message box, Space continues, Enter sends
  (also while still recording). Space types a space again as soon as you write by keyboard. Sending right after a recording is now off by default
  (`corvinos.voice.autoSend`).
- **The voice summary plays without a click.** When VS Code's view may not start audio yet, the extension plays it on the machine
  (`ffplay`, Windows media player, `afplay`, `paplay`).
- **A spoken welcome after installation**, once, in the language of your machine, with the chat in front.
- **All three setup checks turn green by themselves.** A speech model that is still downloading (or broke off) is fetched by the console, the setup
  check looks again on its own, and the microphone uses the `ffmpeg` CorvinOS ships when none is installed. Needs the current CorvinOS.
- **Speech input hears your language.** It no longer forces VS Code's display language, which turned German speech into English text.

## 0.6.11 (2026-12-17)

One line of work again. The plugin had grown two lines that did not know each other: the voice / setup / entry-point line (0.6.4 to 0.6.9) and the
line-anchor / cost-chip line (0.6.4, 0.6.9, 0.6.10). 0.6.11 merges both, so nothing of either is lost; the numbers of the two lines are kept below,
the second one marked "main line".

- **From the voice / setup line:** one voice summary per answer, foldable menus with symbols, open a folder as a project, the 3D knowledge graph,
  the setup that starts at once and runs in an untrusted folder, entry points for the decisions of a file (status bar, lightbulb), and the JetBrains
  remote check through the public product mode.
- **From the main line:** a lens, a hover and *Ask Corvin about this line* for every anchored line, the code bound to a knowledge entry, and the
  cost and efficiency chip in the chat header.

- **The setup runs through without a click and has no Retry button.** After a failed attempt the window tries again by itself - 30 s, 1, 2 and
  5 minutes later, then every 10 minutes, up to 12 attempts - and the card says when. While the card is offline the window looks again every
  15 seconds (a console that came up, git that was installed, a corrected address). Where the plugin must not act without a yes (an untrusted
  folder, a remote window) or after its last attempt the one button is **Set CorvinOS up now**, never *Retry*. PyCharm had no automatic retry at
  all before. Proof: the real host on a bare Ubuntu with only git and curl, nothing pressed, ends with a connected chat on a console that serves
  its web interface (`tests/fresh/run.sh`), also when GitHub is unreachable for the first minutes.
- The card no longer flashes "Install CorvinOS - confirm in the dialog" at the start of an automatic attempt.

## 0.6.9 (2026-12-17)

A German answer is not read with an English accent - and when a voice does not match, the plugin says why.

- **Fixed at the root (console, CorvinOS):** a key whose OpenAI project cannot use `gpt-4o-mini-tts` fell back to `tts-1`, which has no accent control and reads
  every language but English with an English accent - on any machine with such a key, a fresh Windows install included. The accented model now comes
  AFTER the native online voice and an offline voice of the language, not before; a pinned model or provider is left alone. The console also fetches the offline
  voice of the language while the network works, and tells its client which tiers it passed over and why (`X-Corvin-TTS-Skipped`).
- **The plugin explains a wrong voice.** When the voice that read the summary does not match the answer's language (an offline voice of another language, a
  voice whose name carries another language, an OpenAI model without accent control), one muted line in the chat names the cause and what to do - once per
  language and kind, never blocking the audio. An older console sends no voice headers: nothing is judged.
- Needs the console change to avoid the accent itself; the explanation works with the console you have. Not in this version: the JetBrains notice. Not
  reproduced on a Windows machine: the chain was reproduced on Linux with stand-ins for the paid and networked tiers.
  Design: `docs/ADR-0015-a-wrong-language-voice-is-explained-and-the-accented-model-goes-last.md`.

## 0.6.8 (2026-12-17)

See the decisions of a file without looking for them, and the same file on every platform.

- **Visible entry points (VS Code).** A status-bar item counts the decisions, concepts and tasks that name the active file; an editor-title button, an
  explorer entry and `Ctrl+Alt+D` (`Cmd+Alt+D`) open one grouped list (Decisions, Concepts, Tasks - done evidence and inferred, never merged) with the actions
  of the moment; the lightbulb offers "Open the decision behind this line" on a line that carries an id, or on request in a file decisions name. They do not
  depend on CodeLens. The setting `corvinos.kbStatusBar` (`auto`, `always`, `never`).
- **"The same file" on every platform.** Case is compared by the volume, not by the operating system: a probe decides whether the volume ignores case, so
  `Core/Foo.py` in an ADR's `paths:` governs `core/foo.py` on the default Windows and macOS volumes and nothing changes on a case-sensitive one. Names are
  compared in Unicode form C (a decomposed name from macOS matches the composed one). Real paths come from the platform's own resolver (true casing and 8.3
  names on Windows, no `\\?\` prefix). A repository can name itself with a one-line `.corvin-repo` file (no remote, fork, mirror); a repository identified only
  by its folder name is marked as a guess and the list offers to choose it.
- **A moved file is found again.** Clicking a `paths:` or `docs:` lens of a knowledge-base file whose file git moved opens it at its new place ("moved from
  ..."). Only on your own click: a link from outside starts no process.
- Not in this version: JetBrains (the status-bar widget and gutter markers), the reader's action bar, `git ls-files` globs, a Windows and macOS CI matrix.
  Not run on a real Windows or macOS machine; the real-VS-Code navigation suite ran on Linux (its file-watcher step was skipped: the host's inotify limit).
  Design and the open items: `docs/ADR-0014-visible-navigation-entry-points-and-path-identity.md`.

## 0.6.7 (2026-12-17)

No Retry while CorvinOS is being set up, the voice of the exact locale, and a setting for the automatic start of the voice summary.

- **The setup starts at once, and the card has no button while it runs.** The window no longer waits 3 seconds before it decides (a console that is just
  coming up is given up to one second, polled every 100 ms, and never waited for longer than it takes to answer). Until the first decision is made the card
  says "Setting up CorvinOS" / "Starting CorvinOS" and offers nothing to press; Retry appears only after an attempt failed, or when the console stops later
  and nothing is about to run (VS Code; the JetBrains card keeps its Retry as before).
- **The edge voice follows the exact locale of the answer** (console, `say.py`): Austrian German is read with the Austrian voice, Canadian French with the
  Canadian one, British English, Mexican Spanish, Swiss and Belgian variants, Portuguese of Portugal, Hong Kong Chinese and Arabic of Saudi Arabia and the
  Emirates likewise; 29 more languages (Slovak, Bulgarian, Croatian, Slovenian, Catalan, Persian, Swahili, Tamil, ...) have a voice of their own instead of
  falling through to another language. Every voice was listed or synthesised by the live Edge service.
- **Setting `corvinos.voice.autoplay` (VS Code) / "Play the voice summary by itself" (JetBrains), default on.** Off: nothing plays by itself, but the summary is
  still made and added to the chat as an audio message, ready to play later. The speaker button in the chat still switches the summary off completely.
- Not run on a real Windows or macOS machine.

## 0.6.6 (2026-12-17)

One voice summary per answer, foldable menus with symbols, a project from any folder, and the knowledge graph in 3D.

- **The voice summary is one player, and it is the one that plays.** The console announces every recording it makes to every open chat, so the summary this
  view had asked for and was playing itself came back as a second, silent player row (and a recording announced twice was shown twice). A row is now
  shown once per recording, and none for the summary this view speaks itself; recordings of other clients and replays of an old chat still get their row.
- **Every block of Projects, Tasks and Knowledge folds** to its title (the project list, the task list, the graph, the entries). The choice is remembered.
- **Projects: a second button, "Folder".** It opens the folder chooser; CorvinOS registers the chosen folder as a project (knowledge base, tasks, rules; the
  files stay as they are) and the chat works in it. A folder that is already a project is simply used.
- **More symbols, less text:** "New" and "Folder" carry a symbol first; below 300 px wide only the symbol shows. Added symbols: cube, folder-open.
- **Knowledge: the graph in 3D, switchable.** The cube button in the graph's toolbar turns the flat graph into a 3D one (one depth layer per kind of entry,
  drag to turn it, wheel to zoom); pressing it again returns to the flat view. The choice is remembered.
- **PyCharm / IntelliJ:** the remote-development check uses the platform's public product mode instead of the internal `AppMode` API the JetBrains
  Marketplace verifier reports. The Search Everywhere contributor still uses a deprecated API (a warning, not a rejection).
- Not run on a real Windows or macOS machine. The JetBrains side shows the same view; the "Folder" button needs the host to answer the folder chooser (it does).

## 0.6.5 (2026-12-17)

CorvinOS sets itself up in a folder that is not trusted, too - no Retry.

- **Restricted Mode no longer stops the setup.** On a fresh VS Code the open folder is not trusted, and until now that was enough for the extension to
  run nothing: CorvinOS stayed "installed but its console is not running" with a Retry button. Workspace Trust protects against code that comes FROM
  the workspace; what the setup runs (the installed `corvinos-serve`, the installer of the CorvinOS checkout, `git`) does not, and the settings that
  decide where they are (`corvinos.consoleUrl`, `corvinos.install.directory`, `corvinos.install.auto`) are machine-scoped, so a folder cannot set them
  (they are also listed under `restrictedConfigurations`). So the console is started, and CorvinOS is installed, by itself, in an untrusted window too.
- **The one limit, kept on purpose.** When any of that code lies INSIDE a folder you opened (the install folder below it, `corvinos-serve` among its
  files, a development install), an untrusted folder could have put it there: nothing runs, the card names the path, and trusting the workspace runs the
  setup at once (no Retry). The extension never marks a workspace trusted and never asks VS Code to. The remaining limits are written down in the
  extension's Workspace Trust declaration and in the plugin docs (ADR-0013).
- Everything else of Restricted Mode is unchanged: selected text only, no git history, no project setup in the folder.
- Not run on a real Windows or macOS machine.

## 0.6.4 (2026-12-17)

The first impression after the install: the voice speaks the language of the answer, starts by itself, the setup does not wait for a button,
and the player takes less room.

- **The voice speaks the language of the answer, also with an older console.** A German answer was read with the IDE's English voice (an English
  accent) whenever the console on the computer predated "lang auto" and the extension sent `auto`. The extension now asks the console once what it
  can do (`GET /v1/console/version` lists `features`). A current console reads the answer's language itself; for an older one the extension decides
  the language from the answer text (the same function-word method as the console, all 20 languages, code ignored) and sends it as a plain code.
  A text that names no language (a short "OK") falls back to the IDE language. Danish and Norwegian share their words: the IDE language settles that
  one pair.
- **An older console is said out loud, once.** When the console has no feature list, the extension says so (once per version) and what to do: restart
  CorvinOS, it updates itself a minute after it starts. The newest console also picks a voice and an accent instruction per language; an older one
  cannot.
- **The voice summary starts by itself.** A browser lets a page make sound only after the person has used it. When the summary arrives before that,
  it is kept and starts with the next click or key press (anywhere in the chat, also on the Voice summary button, which does not also switch the voice
  off). The sentence "Click the Voice summary button twice" is gone. A summary that is replaced by a newer one no longer reports a failure, and a real
  failure names its reason.
- **A slim player.** The recorded voice summary is one line (34 px, it was 75 px): the play button, then a slim player.
- **The setup does not wait for Retry.** On a fresh VS Code the folder is not trusted at the moment the extension starts, so nothing may run; trusting
  the folder a moment later started nothing until Retry was pressed. Trusting the workspace now runs the setup by itself. A first attempt that fails
  (network, a slow disk) is retried by the window itself, 1 and 5 minutes later, instead of after an hour; only when those are used up is the failure
  said in a notification.
- **A project folder is recognised in more cases.** A folder opened INSIDE a registered project (the deepest registered folder wins) and a Windows
  path that differs only in case or separators are that project; the "make it a project" banner no longer offers to register them again. When the
  console is asked to register a folder that is already in the list, it names the project and says whether it is this folder, and the extension
  completes that project; when ANOTHER folder holds the id, the message names that folder and says what to do. (Needs the newest console for the
  names; an older one is handled by a path comparison that ignores case and separators on Windows.)
- Not checked on a real Windows or macOS machine; the JetBrains plugin shares the view fixes (voice start, slim player, project banner) but not the
  language decision or the setup retries.

## 0.6.10 (2026-12-17, main line: stability)

Stability release on top of 0.6.9's cost chip. The chat itself is unchanged.

- Cost chip: a figure the console did not give stays a dash.
- Tests: Node suite and the real PyCharm run are green.
- Limits unchanged: delegated ACS workers and voice-summary calls are not in a chat's cost.

## 0.6.9 (2026-12-17, main line: cost chip)

A small chip in the chat header shows what the chat has cost and how well the prompt cache served it.

- **Cost and efficiency chip** (VS Code and PyCharm): `$1.23 · 88% cache`. The cost is the CLI's own list-price total of every answer of the chat,
  **subagents included**; the efficiency is the share of the input read from the prompt cache. A click lists the cost per answer, per model, the
  subagents' output, lines changed and what is not counted (delegated ACS workers, voice-summary calls). A chat with older answers is marked as a lower
  bound; a figure the console did not give is a dash, never a zero.
- Needs a CorvinOS console that records the CLI's whole-process cost per answer (Corvin-Knowledge ADR-2324 follow-up); an older console shows no chip.

## 0.6.4 (2026-12-17, main line: line anchors)

Every line of code can lead to the knowledge entries bound to it, and every entry back to its exact lines (Corvin-Knowledge ADR-2355).

- **VS Code:** a lens above each anchored range, a hover that says how the line is bound, *Knowledge bound to this line*, *Ask Corvin
  about this line*, and on a knowledge-base file *Code: n line ranges in m files* that opens the exact lines.
- **PyCharm / IntelliJ:** Code Vision above each anchored range and on knowledge-base files; no per-line hover yet.
- Needs a CorvinOS console that serves `GET .../code-anchors` and a line index built by Corvin-Knowledge's `scripts/code_anchors.py`.

## 0.6.3 (2026-12-17)

CorvinOS installs and starts itself with the plugin, the console starts by itself after the install, and the first run is faster: no question you already answered by pressing a button.

- **CorvinOS installs and starts itself with the plugin.** When VS Code starts (or a JetBrains project opens) and no CorvinOS console runs on
  this computer, the plugin starts the installed CorvinOS (`corvinos-serve --no-browser`), or installs it from github.com/CorvinLabs/CorvinOS
  with its official installer in a terminal / Run window you can watch - without a question, with the Claude Code CLI when it is missing
  (Linux, macOS). The chat shows each step and connects when the console is up. New in PyCharm / IntelliJ; VS Code had it since 0.5.1.
- **No Start button.** The setup card shows what happens (checking, downloading, installing, starting, connecting) and, after a failure,
  the reason and **Retry** - the only setup button. Retry starts or installs at once.
- **One attempt at a time, at most once an hour.** A lock in a per-user folder keeps a second window - or the other IDE - from starting a
  second run (it ends when its process ends). After an automatic attempt that failed, the next automatic one waits an hour.
- **Not unasked:** never in VS Code's Restricted Mode, a remote or dev container window, an untrusted JetBrains project or a
  remote-development backend; a folder at the install path that is not a CorvinOS checkout is never touched; without git nothing runs.
  The card says why in each case.
- **Turn it off:** `corvinos.install.auto` (VS Code; replaces `corvinos.autoInstall`, whose `false` still counts) or *Set CorvinOS up by
  itself* in Settings | Tools | CorvinOS Chat. Off, the card offers *Install CorvinOS* (asks first) or *Retry*. The first automatic run
  shows a notification that says what happens and how to turn it off.
- The command *CorvinOS: Install CorvinOS* is now *CorvinOS: Set Up CorvinOS Now*. The webview message `startCorvin` is gone; `installCorvin`
  is the setup step.
- Not checked on real machines: Windows and macOS (the plans and the decision are compared byte for byte on Linux, the installers have
  their own tests there).
- **The console starts by itself after the install.** When the installer ends and no console answers, the extension no longer waits for a button: it waits a moment for the console the installer started, starts CorvinOS itself, repairs the installation once if that did not help, and connects the chat as soon as the console serves. Only if all of that fails does the card say why (with the last output of the console) and offer Retry.
- **No second question.** *Install Claude Code* and *Allow Corvin to edit files* start at once: the row names the exact installer command and what
  allowing edits means, and the press is the consent (the console still gets its own `confirm: true`, only from that press). Deleting a chat,
  making room in a full chat list, and moving your own `docs/` folder still ask, because a press cannot carry that consent.
- **A ready project says what to do next.** A project that is set up and a chat with no message show three one-click first steps: explain
  the project, plan the first tasks, record a decision. A click sends an ordinary message.
- **New project, any time.** Next to *Make it a CorvinOS project* the banner offers *New project instead*; with a folder open the new
  project opens in a window of its own and your folder stays as it is (an empty window becomes the project).
- Same behaviour in VS Code and in PyCharm / IntelliJ (ADR-0006 of this plugin).
- **The voice summary follows the language of the answer.** The plugin asks the console for `lang: "auto"` and the IDE language is only the fallback when the answer names none (see `lang_hint`); a German answer is read in German, a Japanese one in Japanese. Needs a console of the same release.


## 0.6.0 (2026-12-16)

Navigation between code and the knowledge bases, in VS Code and in PyCharm / IntelliJ.

- **Corvin references are links in every file** (ids, `corvin://kb/<project>/...`, `kb:<uid>`, `repo:` paths): Ctrl+click, hover or Quick
  Documentation, Go to Definition, and entries found by id or title (VS Code Ctrl+T, JetBrains Search Everywhere tab "Corvin KB"). When several
  knowledge bases share a number, the project's own entry wins and the others are named; two live entries are never guessed.
- **Line 1 says what governs the file** (VS Code CodeLens, JetBrains Code Vision): the decisions and concepts whose `paths:` name it and the
  tasks that touch it, recorded and inferred kept apart; a knowledge-base file leads to its `paths:` and `docs:`.
- **Evidence chips on task cards** open the recorded call site and end-to-end test (VS Code also the commit's diff).
- **Links into the editor**: `vscode://corvinos.corvinos-chat/open?ref=<entry>` and `jetbrains://<product>/corvinos/open?ref=<entry>`, navigate only.
- **VS Code only**: Find All References on an id, a knowledge-base file's `commits:` as one multi-file diff, *Open the decision behind this line*.
- **A notice when the console's anchor index cannot help** (not indexed, truncated, or many entries skipped), with the console's reason counts.
- Needs a CorvinOS console with the anchor index; with an older console the editors keep the 0.5 behaviour.

## 0.5.6 (2026-12-16)

Contains both 0.5.5 lines: the Windows install fix (0.5.5, below) and Repair CorvinOS from the IDE when its web interface is gone, platform-correct next steps, and a re-run that brings the checkout's fixes in (VS Code and PyCharm).

- **The Windows install no longer stops at once with exit code 1.** The install command named `${env:ProgramFiles(x86)}` to find Git for Windows, and VS Code replaces `${env:...}` in a terminal's arguments before PowerShell sees them: the result was an unquoted `C:\Program Files (x86)`, a syntax error, so PowerShell ended before the first line ran and no log was written. Install, Repair and the download after an uninstall all failed this way. The path is now read inside PowerShell. A test fails on any install command that carries something VS Code would substitute.
- **Repair CorvinOS** when the console answers but its web interface is gone (for example after an uninstall that ran while the console was running): the installer runs in repair mode on the install folder's CorvinOS checkout and restarts the console. *Retry* stays; the chat never says "ready" in that state.
- **Platform-correct next steps:** no `.sh` script or `journalctl` on Windows.
- **An existing checkout is brought up to date first** - a fast-forward of a clean checkout on its default branch only; anything else is left as it is and said.
- **Leftovers of an earlier install are named** when the console's boot check refuses its audit records (`chain_replaced`): run the CorvinOS uninstaller, then *Install* again. The extension only explains; it never deletes or runs anything for it.

## 0.5.5 (2026-12-16)

Install and Repair work again on Windows.

- **The Windows install no longer stops at once with exit code 1.** The install command named `${env:ProgramFiles(x86)}` to find Git for Windows, and VS Code replaces `${env:...}` in a terminal's arguments before PowerShell sees them: the result was an unquoted `C:\Program Files (x86)`, a syntax error, so PowerShell ended before the first line ran and no log was written. Install, Repair and the download after an uninstall all failed this way. The path is now read inside PowerShell. A test fails on any install command that carries something VS Code would substitute.

## 0.5.4 (2026-12-15)

The console is only "ready" when its web interface serves, the connection row is two dots, and every answer is spoken once (VS Code and PyCharm).

- **"Ready" means the console's web interface serves.** The chat and the console tab call the console ready only when its health check answers 200 AND `/console/` serves the web interface (200, `text/html`). Otherwise the chat names a specific state with the reason (for example "the console is up but its web interface is not served") and a Retry button, in the Console tab and in the PyCharm tool window alike.
- **The connection row is two status dots.** Claude Code and the Corvin console, no text; green only when ready, with the words in the tooltip and the accessibility label.
- **One voice per turn.** The chat speaks a turn's summary only through the console's per-turn claim, so the chat, the console tab and the console in the editor never speak the same answer twice. A console that does not know the claim yet (older builds) is still spoken to exactly once, with no silence.
- **A shorter Marketplace page** that leads with the value; "up to 60 % lower model costs" is stated as our own measurement.

## 0.5.3 (2026-12-15)

An onboarding view for the first setup, both connections in sight, and the chat's project chosen in the chat (VS Code and PyCharm).

- **A clear onboarding view while CorvinOS is set up.** On a new installation the chat shows what happens instead of a one-line card: five steps (check this computer, download, install, start the console, connect the chat) with their live state, the time since the setup started, where the installer's output is (the terminal or Run window, and on Windows the log in `%TEMP%`), and what to do when it fails: *Install CorvinOS* or *Start CorvinOS* again, *Repair (run the installer again)*, *Show the terminal*. VS Code opens the chat for the automatic first installation, so the view is in sight; PyCharm shows the same view for its *Install CorvinOS* button.
- **Both connections in sight.** Once connected, a row under the header names Claude Code (its version, ready or not) and the Corvin console (its address, connected), instead of a single green "Connected".
- **Choose the chat's project in the chat.** A project button in the message box row opens a searchable list of the console's projects: the chat's project first and marked, the open folder's next, one click attaches it. A project the console cannot attach yet (for example Corvin's built-in project while its knowledge base is still being created) is listed disabled with the reason, and the Tasks/Knowledge pin and *Use in this chat* follow the same rule. If the console still refuses an attach, the chat says so in a plain sentence instead of the raw error.

## 0.5.2 (2026-12-15)

The chat follows the side bar that is focused, and the setup on Windows is sturdier. Nothing else changes if you already run 0.5.1.

- **The chat follows the side bar that is focused.** A side bar that was already showing changed no visibility, so focusing it left the chat live in the other one. The chat now takes over on focus.
- **A sturdier Windows setup** (VS Code and PyCharm): git runs with `core.longpaths=true`, and every setup run keeps a transcript in `%TEMP%\corvinos-setup-<time>.log` that a failed run names.
- **Automatic setup in VS Code** does not start a second installer into the same folder from a second window while an install is running.

## 0.5.1 (2026-12-14)

The store pages' Resources point at the right places, and the PyCharm plugin behaves the same on every system. Nothing else changes if you already run 0.5.0.

- **Resources on the store pages point at the right places.** On the VS Code Marketplace *Homepage* is now the CorvinOS website ([corvin-labs.com](https://corvin-labs.com/)) instead of a folder on GitHub; *Repository* and *Issues* stay with this extension's source and tracker; *License* and *Changelog* come from the files in the package. On the JetBrains page the vendor link is the website too.
- **Works the same on every system PyCharm runs on.** Voice input records in whatever format Windows, macOS or Linux offers (16 to 48 kHz, mono or stereo) instead of needing 16 kHz mono, and says so when the microphone delivers only silence (macOS: allow the IDE under Privacy & Security > Microphone). Claude Code and git are found in more places (`~/.claude/local`, npm, Bun, Volta, Nix, Linuxbrew, snap, `%APPDATA%\npm`). A file saved from the chat never gets a name Windows rejects (`CON`, `NUL`, `COM1`, a trailing dot). `docs/PLATFORMS.md` says what was checked where.

## 0.5.0 (2026-12-14)

What the chat does is unchanged if you already run 0.4.0; this release tidies the message box and brings the new store listing.

- **A tidier message box.** The Files and Folder buttons moved from the right to the left end of the row above the message box. They form one small group, followed by the editor-context switch and the active-file chip. What the buttons do is unchanged.
- **Pin a project from Tasks and Knowledge.** The project selector in both tabs starts on the chat's pinned project (marked *this chat*), you can switch to any other project's knowledge base, and the pin button next to the selector makes the project you are looking at the chat's project with one click.
- **A new, fully English description.** A 60-word voice summary leads the text, followed by what sets CorvinOS apart: up to 60 % lower costs, the Infinite Session, graph engineering and context engineering, the task board and the knowledge graph, and the whole console in your IDE.
- **Six screenshots** of the task list, the board, the graph and the knowledge graph in VS Code and PyCharm (`docs/screenshots/`).
- **Links to the website and the repository.** The description points to [corvin-labs.com](https://corvin-labs.com/) and [CorvinOS on GitHub](https://github.com/CorvinLabs/CorvinOS).

## 0.4.0 (2026-12-14)

The first public release after 0.1.x; 0.2.0 and 0.3.0 were never published, so everything listed under 0.2.0 to 0.4.0 in `CHANGELOG.md` is new for you.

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
- **Files stay inside your folders.** VS Code never opens a file found by its name, or in a remote folder, through a link that leads out of the
  folder; *Sign in* and the installers no longer start in the workspace folder. PyCharm's console opens an outside page only after your own click
  in it, one page per click.
- **Fixes from an acceptance run in a real PyCharm.** PyCharm: uninstalling, disabling or updating the plugin no longer asks for a restart
  ("didn't unload fully": the IDE kept the tool window icon's disabled form, and with it the plugin, in a shared cache); the *CorvinOS Console*
  window has its own icon, and its *Reload* reloads the page (it did nothing while the address was unchanged). Both IDEs: with a long chat history
  the project banner and the setup card keep their buttons in view (they were squeezed to a few pixels); after *Make it a CorvinOS project* the
  Tasks and Knowledge tabs show the new project at once, without a refresh; the editor-context switch's tooltip says when the context is off.
- **Needs VS Code 1.106 or newer** (the chat in the right side bar).
- **The console follows a changed address.** Editing the console address no longer closes the console for good or leaves it on the old address:
  VS Code applies the address once you stop typing and reopens a console tab an unusable value had closed; PyCharm's console window follows it as soon
  as you apply the settings. Offline, *Install* and *Start* show on every tab, not only in Chat. The voice button keeps showing a summary that is still
  being prepared; *Team* reads the team again after a refresh in another view. PyCharm: *Stop* ends a save at once, the full screen button follows
  the IDE's own restore, and moving `docs/` refreshes only the moved folders.
- **The whole console in your IDE.** The *Console* button opens the real CorvinOS console in an editor tab, logged in, every page of it, in your
  IDE's colours and theme; `corvinos.console.openIn` = `browser` opens the system browser instead.
- **Seven views of the tasks.** *List*, *Board*, *Table*, *Timeline*, *Graph*, *Team* and *Activity* in the Tasks tab, all read-only.
- **A better knowledge graph** laid out in islands like the console's, always fitted to the view, with zoom and *Fit*.
- **A folder with its own `docs/`** can be set up: *Move docs/ to documentation/* renames it after you confirm (never a delete or an overwrite).
- **Diffs with a jump into your code**, paths and code names in answers open the file at the line or the symbol search, and a one-click banner makes the open folder a CorvinOS project.
- **Projects follows Chat** in the tab row.

## 0.2.0 (2026-12-13)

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

Needs a CorvinOS console of this date or newer for the Corvin project setup of a checkout (ADR-2321 amendment); chat, attachments, media and tasks work with every console that has the chat routes.

## 0.1.0 (2026-12-13)

First release of the VS Code extension and the JetBrains plugin.

- Chat with streaming answers, history, tool calls and diffs, notes to a running answer, stop.
- **Voice summary** on by default, voice input, all console slash commands with a command list.
- Editor context (file, selection, open editors).
- Setup card: Claude Code check and sign-in, voice check, install CorvinOS and Claude Code after a confirmation.
- Corvin projects: set up the open folder or create a new one, chat connected to the project, files Corvin writes are committed
  (needs the CorvinOS console with ADR-2345).
