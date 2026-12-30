# Changelog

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

- VS Code: new Workspace row "Active tasks", next to Tasks/Projects/Knowledge - every active run (chat turns,
  background tasks, A2A, ACS, workflows) as a read-only Markdown document in the editor, one click away, refreshing
  every 8s while visible. Reuses the already-allowlisted `initiatives/tasks` read the Activity tab-switcher view
  uses; read-only like every task view (plugin ADR-0007) - nothing cancels or resumes a run from here
  (Corvin-Knowledge CONCEPT-0157). JetBrains: version catch-up only, no visible change.

## 0.6.103 (2026-12-24)

- **The JetBrains package catches up again** (0.6.96 through 0.6.102 only ever shipped as a VS Code `.vsix`):
  `corvinos-chat-jetbrains-0.6.103.zip` is built and shipped, every manifest/package version re-synced.
- **JetBrains plugin now builds against PyCharm Community Edition, not Professional.** The plugin's code already
  used no Ultimate/Pro-only API (it declares only `com.intellij.modules.platform` and `com.intellij.modules.jcef`,
  and every extension point it registers is generic/no-language-specific); `jetbrains/build.sh`'s default `IDE_HOME`
  now points at a Community install instead of Professional, which turns that into a compile-time guarantee - a
  future accidental Pro-only import would fail the build instead of silently linking against a jar only
  Professional ships. The plugin description now says explicitly that no paid JetBrains license is required, on
  any of their IDEs.
- **VS Code "Also in the box" and this plugin's own description both now name the rest of the platform**: Infinite
  Session, the knowledge base and the graph engineered from it, context engineering, self-learning (honestly
  scoped), Forge (build your own tools/skills), Agentic Compute and the plugin marketplace, and the messaging
  bridges (Discord, Slack, Telegram, WhatsApp, email) the same console answers on. Voice summary stays the lead
  feature in both.
- VS Code: the hero GIF's YouTube video link is removed from the README (the GIF already shows the real tour).

## 0.6.95 (2026-12-23)

- A "Retry connecting to the console" row now appears in the Windows list (under Console and
  under Plugins) whenever the console's panel catalog is empty - one click runs the same start/
  install path the chat's own setup card does, without switching views. Investigated the report
  that Tasks/Knowledge/Plugins pages go missing on Windows: that is the documented fallback to
  the IDE-built view when the console is not reachable, not a routing bug; the actual Windows
  failure mode (WMI access denied on managed machines) was already fixed in 0.6.94.

## 0.6.94 (2026-12-23)

- Fixed a managed-Windows regression merged from main: the console start now goes through a
  one-shot Task Scheduler task when WMI process creation is refused, instead of a plain child
  process that died with the IDE window.

## 0.6.93 (2026-12-23)

- Board cards with an image (a drawing, or any attachment/visual whose ref ends .png/.jpg/
  .jpeg/.webp/.gif) now show a real thumbnail instead of a bare path string. Click it to open
  a lightbox: Prev/Next or the arrow keys cycle through every image on the board, and a "Draw
  on this with the agent" button imports it into the canvas panel as a new layer so the person
  and the agent can keep drawing on it together.

## 0.6.92 (2026-12-23)

- Fixed a duplicate canvas-toggle/host left by a flawed patch-script "already applied" check in
  0.6.91's commit (the pencil-icon canvas button and its panel host existed twice: the old
  full-width text button near the chat log, and the new icon-row one). Removed the stale pair.
- E2E-verified the operator's "agent draws a picture, it shows up in the side chat" scenario at
  the backend boundary: a real sandboxed `assistant.canvas_draw` Forge-tool call wrote a stroke
  layer to a real canvas's agent-ops inbox; the same drain the live WS route runs applied it
  through `core.canvas.storage.append_op`, tagged `added_by="agent"`; the REST projection
  (`GET .../chat/<sid>/<canvas_id>`, what `getCanvas()`/`openCanvas()` surface to the side chat's
  canvas panel) reflected the new layer and the exact `agent_inbox_path` the tool was given. Not
  verified here: actual rendering in a live VS Code webview (no browser automation available).

## 0.6.91 (2026-12-23)

- Side chat composer: icon buttons and a one-line input, matching the main chat's look.

## 0.6.90 (2026-12-23)

- The side chat gets a mic button and Files/Folder attach buttons - same functions as the main
  chat's composer, reusing the same upload and recording primitives rather than a second
  implementation.

## 0.6.89 (2026-12-23)

- Red Send/Stop button while the agent is working (both the main chat and the side chat) - the
  button turns red instead of staying the blue accent while it reads "Stop".
- The side chat opens as a big tab in the shared CorvinOS dock column instead of the collapsed
  sidebar view - full visibility, and "Open chat in editor" lands in the same column, so both end
  up as sibling tabs in one big window together.
- A status dot (green/yellow/red) per chat session, in the chat-switcher dropdown and on the tab
  icon of a session open as its own editor tab - yellow while a turn streams, red right after one
  ended in an error, green otherwise.

## 0.6.87 (2026-12-23)

- **A canvas panel in the side chat (CONCEPT-0171): draw with the agent, reuse old drawings.** Wires the already-live
  multi-canvas backend (ADR-2371/CONCEPT-0154: versioned, typed layers, each tagged by who drew it) into the side chat
  for the first time - list and reopen any past canvas, draw with pen/eraser/line/arrow/rectangle/ellipse/text, an
  optional fill and a free colour picker, import an image, and watch the agent's own strokes appear live. A note sent
  to the running agent while a canvas is open now tells it which canvas to draw on.
- **Fix: the "open side chat" composer button is now in its real source.** It was added directly to the built file
  three releases ago and quietly stopped surviving a clean rebuild; restored properly, and (as a result) now also
  reaches the JetBrains webview, which never had it at all.

## 0.6.84 (2026-12-22)

- **"AI Quality Settings" is now built into the Settings window too** (operator, after the Quality gates dashboard above: "dieses
  fenster für Quaility soll in settings integriert werden und aus dem menü raus" - naming the window by its exact on-screen
  title). This is a DIFFERENT console page than "Quality" above (console panel id `ldd`, sharing the console's own nav label
  "Quality" with the gates dashboard, which is why it took a second round to tell the two apart) - the master switch, the four
  one-click presets (default/off/quick/strict) and the 12 LDD layers (loop_driven_engineering, e2e_driven_iteration, ...), plus
  its own nested "Quality Gate & Disciplines" sub-card (ADR Gate, docs-as-definition-of-done, ...) with a second, independent
  master switch. Unlike the read-only gates dashboard, every control here IS written back - `setLddMaster`/`setLddLayer`/
  `applyLddPreset`/`setQualityLayerMaster`/`setQualityLayer` in `consoleSettingsBridge.js` call the exact same `ldd.py` /
  `quality_layers.py` REST routes the console's own `ldd.tsx` page calls, so nothing duplicates the tenant's state. The former
  live-link entry for it is gone now that it has a native page.
- **Panel visual-consistency pass** (user feedback: "alligne mal alle panels an die gleiche ausrichtung... damit die panels im
  vscode plugin gleich aussuehen und den selben style haben"). Voice Summary's message-bubble padding and header gap, and
  Settings' `.reset-btn` corner radius, now match the shared pattern every other panel already used - genuinely accidental
  drift, not a redesign.
- **CorvinTV leaves the chat's own tab row.** It stays a feature, but is no longer dockable as a tab inside the chat itself -
  only via the Windows menu's Plugins entry (its own floating window, a tab in the main window, or a tab inside the Task
  Manager window), the same ADR-0033 shape Decision and Voice Summary already have. Its idle-screen background now follows the
  VS Code theme instead of a fixed dark-blue gradient. See `docs/ADR-0037-corvintv-leaves-the-chats-tab-row.md`.

## 0.6.82 (2026-12-22)

- **The "Quality" page is now built into the Settings window too** (operator: "Quality pannel soll auch in settings integreirt
  werden" - continuing 0.6.79/0.6.81's move of API Keys/Connectors/Console settings out of the Windows list). Unlike those
  three, Quality has nothing to set - it is a read-only gates dashboard (ADR/concept/idea/implementation-plan gate pass/warn/
  fail counts, same numbers as the console's own Quality page) - so this page only ever reads, with no `update*()` bridge
  method and no field anywhere that is written back. The former live-link entry for it is gone now that it has a native page,
  the same "one path, not two" rule 0.6.81 already applied to the other three.

## 0.6.81 (2026-12-22)

- **Fixed: the Settings window's "API Keys"/"Connectors" pages could show "Not connected to a console right now" forever**, even
  once the chat itself was clearly connected - they were only ever (re-)loaded when the panel first opened, with no path back to
  it once the actual console connection came up moments later (e.g. the panel opened right at VS Code startup, before the chat
  finished connecting). The chat's own connect-transition hook (which already re-reads the console panel catalog the instant a
  connection is established) now also re-pulls the live secrets/connectors there - once, right at that transition, not on every
  later, unrelated catalog change (an allow-list edit, a manual refresh), which would otherwise spam the console with unwanted
  round-trips every time the Settings window happens to be open.

## 0.6.80 (2026-12-22)

- **Fixed: Voice Summary could show the previous file's summary after a fast file/project switch.** `renderActive()` never advanced
  the generation counter that `generate()` uses to drop stale results, so a summary still being generated for the old file could
  overwrite the one already shown for the newly active file.
- **Fixed: a second, overlapping "stop recording" could report "The recording is empty."** The mic button and its keyboard shortcut
  firing close together both read the same temp file; the first `stop()` deleted it before the second could read it. The calls are
  now deduplicated.
- **Fixed: a recorder temp folder could leak on Windows** after a forced stop (SIGKILL) left the OS holding the file handle a moment
  longer than the cleanup's single delete attempt. A short, one-time retry now covers that window.
- **Fixed: a case-insensitive bypass of the "Corvin never operates the chat" guard** (ADR-2369/2370). A panel or console id spelled
  with different casing (e.g. `Console:chat`, `CONSOLE:CHAT`) could slip past the `console:`-prefix and chat-panel checks, which were
  case-sensitive while the parallel `CHAT_TARGET` safeguard was already case-insensitive. All four check sites now agree.
- **Internal: every package/manifest version is back in sync** with the VS Code extension's own version. `package.json`,
  `plugin.json`, `plugin.yaml`, `setup.py`, `provider.py` and the shared client's version string had drifted to 0.6.27/0.6.28 across
  many VS Code-only releases (0.6.28 through 0.6.79); this release re-aligns all of them.
- **Testing: a full adversarial pass** fixed several stale test assumptions surfaced by recent UI/config changes (the VS Code
  settings schema becoming multiple groups, the inline chat-location picker's replacement by one consolidated Settings button, a
  status bar item count/order change, and an incomplete editor stub) - none of these reflect a product behavior change.

## 0.6.27 (2026-12-19)

- **The JetBrains package catches up.** `corvinos-chat-jetbrains-0.6.27.zip` is built and shipped again (0.6.21 through 0.6.26 only ever
  shipped as a VS Code `.vsix`); IntelliJ/PyCharm now get the Decision panel, the new CorvinTV, the right-side-bar default and every other
  change of those six releases too. IDE control and the browser view (0.6.25/0.6.26) are VS Code only for now.
- **Space is now push-to-talk.** Recording runs for as long as Space is held down instead of needing a second tap to stop; releasing it
  stops the recording and puts the transcript in the message box, same as before. Holding it again continues the dictation. The mic
  button keeps the old click-to-start / click-to-stop toggle.

## 0.6.26 (2026-12-19)

- **You answer the assistant's browser in VS Code.** When the assistant wants to do something sensitive on a website, "CorvinOS Browser" asks
  with Allow and Decline; before, the question could not be answered from VS Code and the step was declined after two minutes. The tab opens by
  itself when the assistant starts to surf; one you closed comes back only for such a question.
- **Pause and Close session work.** In 0.6.25 the two buttons did nothing. A failure is now said, and a console that stopped answering is no
  longer shown as "Live". The log names the site and what was refused.
- **Questions show everything.** A terminal command, a VS Code command's arguments and the new text of a change are shown in the question;
  what is too long to show, has several lines or hides characters is refused. An answer that comes too late, or after the setting, the file or
  the connection changed, does nothing.
- **Nothing outside your folders.** Links that lead out of the open folders are not followed, and an active file, tabs and problems from
  elsewhere are not told to the assistant. A change in `.vscode`, `.git`, `.github` and the like is asked every time.
- **The right window.** When two windows show the same chat, the assistant steers the one you wrote from.
- **CorvinTV's picture is dark blue**, like the videos' own template, in every editor theme.
- Moving the chat or connecting again keeps the login, so the assistant's open browser stays in view. "Open the panel" no longer closes an
  open one. An older console no longer shows "unknown type: 'ide_hello'".

## 0.6.25 (2026-12-19)

- **CorvinOS can steer VS Code.** The assistant of a chat that is open in VS Code can read the active file, tabs and problems, open files,
  show or hide views, lay out the Decision panel, and - only when you answer a question in VS Code - change a file, run a terminal command
  or a VS Code command. Setting `corvinos.ide.control`: `off`, `view` (default: reading and layout only) or `ask` (changes and commands
  too, each one asked first; changes can be allowed for the chat, commands never). Changes need a trusted workspace and stay inside the
  open folders; every call is written to the output channel "CorvinOS IDE control". Needs a console that knows `ide_hello` (docs/PROTOCOL.md).
- **The agent's browser inside VS Code.** The action `browser.watch` opens "CorvinOS Browser": the live picture of the page the assistant
  is driving with the console's browser tool, its action log, and pause / close buttons. The assistant visits and operates websites with
  that tool; VS Code only shows them.
- **A hidden chat comes back.** VS Code remembers a view you (or a move) hid, and the chat was shown on the right only once - so the right bar
  could end up with the Decision panel alone. The chat is now shown again, without taking the keyboard, at startup and whenever the Decision
  panel opens that bar. Setting `corvinos.chat.revealOnStart` (on by default) turns it off for someone who keeps the chat hidden on purpose.
- **The Decision panel is free to move.** Besides dragging its view to any side bar or the panel area, it can be detached into an editor tab
  (drag it to any group), moved into a window of its own, and docked back: the buttons in its title bar and in the tab, and the commands
  "Detach the Decision panel into its own tab", "Move the Decision panel into its own window" and "Dock the Decision panel back". New
  decisions go to the detached panel while there is one; it survives a reload.
- **Code in the chat is coloured like the editor.** Shell and PowerShell commands of tool calls (also in the closed one-line summary, and
  opened with their real line breaks), the parameters of every other tool as JSON, the lines of a change by the file's type, Markdown
  code blocks and inline code, and text files shown in the chat. The colours are those of VS Code's own default themes: Dark+, and Light+
  when the theme is light. Long text stays plain.

## 0.6.24 (2026-12-19)

- **CorvinOS always stands in the right side bar.** The chat opens there by itself the first time a folder is opened (it never takes the
  keyboard), and the icon in the left activity bar is gone. The left side bar and an editor tab can still be chosen under **Settings**.
- **Making a video no longer gives up.** "The console did not answer in time" ended the progress display although the video was still being
  made. Now a lost answer is simply asked for again, a video started elsewhere or before a reload is picked up, and an order whose answer
  got lost is looked up instead of being made twice. Every request to the console has its own time limit.
- **CorvinTV is new from the ground up.** The CorvinOS mark on the stage instead of a black screen, a one-line field that grows, the same
  composer as the chat (files, a folder, drag and drop, voice input), templates as symbols, film and website tours, the look of the video,
  stop, change, make again, save to disk, delete, measured quality, preview pictures and the storage used. The studio button opens the rest
  in the console.
- **Voice, steadier.** A spoken summary and a dictation survive a dropped connection. On Windows the microphone is looked up once and kept,
  so recording starts at once. A dictation lands in the field it was started from; the space bar no longer starts a hidden recording in other tabs.
- **Everything updates by itself.** Tasks, Knowledge, Projects, videos and the list of chats are read again while they are in view and after
  every answer, and only redrawn when something changed.
- **Fix: a change that ends its file opens again.** A diff that ended with a newline was counted one line too long, so "show the change" found
  no match and a file name that exists twice opened the wrong one.
- **Windows:** the in-editor tests and the tests of links, files and saving run with Windows paths (drive letters, spaces, umlauts).
- **Nothing you typed is lost.** A text or attachment added while a video is being ordered stays for the next one; "make it again" keeps your
  draft behind undo; a dictation that ends while the chat moves to another place arrives there; a spoken summary waits while the microphone is open.
- **A view opened before the console answers fills itself** as soon as it is connected. The order of the task table, the zoom of the graph and
  the chosen week of the team stay when new data arrives.
- **Attachments of a video** may also be UTF-16 (as PowerShell writes it) or in the old Windows encoding; what a folder holds beyond text is counted.

## 0.6.23 (2026-12-19)

- **The YouTube feature is gone, in the VS Code and the PyCharm plugin.** Measured in the real VS Code 1.151 (Electron 43): its webview
  decodes H.264 video but has no AAC, no Opus and no VP9, which is how YouTube streams its sound, so an embedded YouTube video can never
  play there (not directly, and not through a local player page either). The "CorvinOS channel" list, the YouTube embed, the
  "Open on YouTube" button and the one network contact to YouTube are removed; the plugin no longer contacts YouTube at all.
- **CorvinTV: the input sits directly under the player.** Player, then "What should the video be about?" with the template and "Make
  the video", then "My videos" (chosen with one click, previous/next, autoplay of the next one). Nothing is folded away any more.
- **Removed from the chat:** the blue "<project> is ready - Pick a first step" card and the "when context is on" hint in an empty chat.
- **No project drop-down in Tasks, Knowledge and CorvinTV.** They show the chat's project (or the open folder's); another one is
  activated on the Projects tab or in the chat. On the Projects tab the active project's card is bright, the others are dimmed.

## 0.6.22 (2026-12-18)

- **CorvinTV tab: one full-width player on top for every video.** Under the project drop-down (the only thing above it; the "is ready /
  first steps" card is now hidden in every tab but the chat) sits one 16:9 stage with previous/next, the title and full screen. Your own
  videos and the CorvinOS channel play in that same stage and are chosen with one switch ("My videos" / "CorvinOS channel", with counts);
  the list under it marks what is playing. Making a video is folded under the list. Full screen takes the stage (player, title, buttons);
  where the webview cannot take the screen (VS Code) the editor's own full screen opens and carries the video and its position over.
  The new controls row is `.tv-controls` (it had collided with the existing `.tv-bar` progress bar).
- **Fix: every CorvinTV video was silent in the IDE.** The final video carried an AAC track, and VS Code's webview (Electron 43) has no
  AAC decoder (nor Opus, VP9 or AV1; it decodes H.264 only): the picture played, the narration was never decoded
  (`webkitAudioDecodedByteCount` 0), although the file measured -23 dB mean. Videos now carry MP3 in the MP4, which that webview and every
  browser decode (`CORVINTV_AUDIO_CODEC=aac` brings AAC back for a deliverable that needs it). The narration chain itself
  (openai -> edge -> piper) was never at fault: it spoke in every scene and fails the job rather than shipping a silent video.
- **Fix: a CorvinOS channel video no longer shows "Error 153" or a black frame in VS Code.** YouTube streams its audio as AAC or Opus,
  which VS Code's webview cannot decode, so no embed can play there; the tab now asks the webview what it can decode and, where it cannot,
  opens the video in the browser (with a note) instead of an embed that cannot work. Where the webview can decode it, the embed plays, and
  its `referrerPolicy` is `strict-origin-when-cross-origin` (with `no-referrer` YouTube refuses the player, also "Error 153"); an
  "Open on YouTube" link sits beside it.
- **Test: real end-to-end runs.** `tests/e2e-live-corvintv.test.mjs` renders a video from a fictional task through a running console, plays
  it unmuted and requires decoded audio, then plays a real channel video over the real network. `tests/e2e-vscode-corvintv.test.mjs` does the
  same inside real VS Code with this extension loaded (`VSCODE_EXE`, `PLAYWRIGHT_DIR`, `CORVIN_URL`).

## 0.6.21 (2026-12-18)

- **A decision, concept or task referenced from the code is now rendered, next to the code** (plugin ADR-0017): the line-1 CodeLens,
  a hover link, Ctrl+click and "Decisions and concepts that constrain this file" open it in a new, dockable **Decision panel** by
  default - title, status, the file it constrains, and its Markdown, with knowledge-entity links still clickable. Set
  `corvinos.decisionView` to `"chat"` to open it in the chat's own reader instead, or `"file"` for the previous raw-file behaviour
  (also the automatic fallback when no console is connected). The panel starts collapsed and expands itself the moment something
  is opened into it; like any VS Code view it can be dragged to another side bar, the panel area, or torn off into its own window.
- **Decisions and knowledge links in the editor are visible without hovering.** Every knowledge-entity reference (`ADR-0042`,
  `T-0007`, ...) now carries a 💡 lightbulb before it, and the line-1 / line-level lenses that name the decisions, concepts and
  tasks bound to a file or line carry one too.
- **Fix: two more ways the Windows console-start could fall back to the IDE-tied spawn (0.6.17's own fix).** The WMI call's 20-second
  timeout is now 45 (a loaded machine or antivirus scanning could read a slow call as "failed"), and `pwsh.exe` is tried when
  `powershell.exe` is not installed (PowerShell-7-only Windows machines previously failed silently and fell back the same way).
  Not verified against a real Windows run; `tests/win-start-cmdline.test.mjs` checks the unchanged command-line quoting.

## 0.6.20 (2026-12-18)

- **Something to watch while an agent works.** The CorvinTV tab now has a "My videos" library (your own finished
  jobs, newest first) with an "Autoplay next" option, and CorvinOS's own YouTube channel, both playable without
  leaving the tab. Listing data is always fetched by the host, never the webview; the channel's playlist feed is
  YouTube's public, key-less Atom feed. Playback of a channel video is the first time this webview opens any
  connection of its own - a privacy-enhanced `youtube-nocookie.com` embed, built only after an explicit click on
  one video, never preloaded, and dropped the instant the tab is left. See ADR-0005 (Corvin-Knowledge) for the
  full reasoning and the boundary of what this does and does not license.

## 0.6.19 (2026-12-18)

- **A failed CorvinTV job now shows the real reason, not a dead end.** A failure such as "Chromium cannot start:
  the playwright package is not installed in this Python; fix: ... pip install playwright" only ever reached the
  tab as "The video could not be made. Open the console for details." - even though the console's job-detail
  response already carried the exact reason and a copy-paste fix command. The lightweight progress poll the tab
  actually uses never read it; it now does, and shows it verbatim. Reported from a real Windows run.

## 0.6.18 (2026-12-18)

- **Fix: CorvinTV read the wrong field from the job-start response.** `POST /v1/console/video/jobs` returns `job_id`, never `id`.
  The webview read `job.id` (undefined), so the progress poll went to a literal `.../jobs/undefined/progress`, which the
  client's own route allowlist refused outright ("Not allowed") - every job froze right after "Started.". The existing E2E
  test had its own fake host answer the job-start POST with `{ id: ... }` instead of `{ job_id: ... }`, so it validated the
  webview against its own wrong assumption rather than the real contract; the fixture is now correct and reproduces the bug
  against unfixed code. Verified against a real rendered job through the actual HTTP flow a browser would use: real
  Claude-CLI storyboard, real TTS narration, real ffmpeg encode - 1920x1080 H.264 + AAC, ~51s, within the `code_tour`
  template's 20-120s range.

## 0.6.17 (2026-12-18)

- **Fix: on Windows, the console the IDE starts no longer dies when the IDE window closes.** The started process was a child of
  the IDE's own Windows job object and was torn down with it, leaving an empty start log and a console that never came up ("the
  automatic setup did not succeed; the IDE was closed before the setup ended"). The start now goes through WMI
  (`Win32_Process.Create`), which belongs to no job of ours; a failed WMI start falls back to the previous plain detached spawn.
  Reported from a real Windows test run where CorvinTV could not reach the console at all as a result.

## 0.6.16 (2026-12-18)

- **CorvinTV plays the finished video inline.** The tab linked out to "open the console" to see a finished job; now it fetches the
  file through the host (the same relay pattern a chat attachment uses) and plays it in a `<video controls>` element right in the
  tab, no console needed. Starting a new job replaces the player and releases the previous file's memory.
- **Fix: a console that has not come up yet no longer leaks a raw JavaScript error.** Every tab's relay to the console answered
  `Cannot read properties of null (reading 'api')` when the console was offline, instead of the plain "CorvinOS is not connected"
  used everywhere else in the chat. Reported from a real Windows run where the automatic setup had not finished yet.

## 0.6.15 (2026-12-18)

- **CorvinTV, the fifth tab (CONCEPT-0147 D1).** The groundwork from 0.6.14 is now reachable from the chat: a tab right of Knowledge
  picks a template (the code-fit `code_tour` is the default), takes a short brief of what the video should be about, and starts the
  job bound to the project the chat currently works in. Progress is polled while the tab is open and stops the moment you leave it.
  Making the video from an editor selection, a commit range or a knowledge-base entry is later work (CONCEPT-0147 D3); this release
  covers a free-text brief only. Both IDEs share the same webview, so VS Code and PyCharm get the tab together.

## 0.6.14 (2026-12-18)

- **A click on a linked document in the chat opens it in the editor.** `[parser](src/app/parser.py#L42)` was shown as plain text; now it is a link, and
  `./a.md`, `../a.md`, `a.py#L10-L20`, `a.py:42:7`, `a.md#heading`, `C:\p\a.py:9`, `file:///...` and `%20` in a name all land on the right file and place -
  on Windows, macOS and Linux. A path that is not where the assistant said is looked for below the open folders; if several files match, you pick (nothing is
  guessed). Images, PDFs and notebooks open in the IDE's viewer. A missing file, a file outside the open folders and an unknown heading are said, never silent.
  PyCharm gets the links and opens file and line; range, heading and the pick are VS Code only for now.
- **CorvinTV in the project cycle, groundwork (CONCEPT-0147).** The webview's host-call allowlist now admits the
  video job API (reading templates, starting a job, polling its progress) and the task views' internal namespace
  was renamed from `window.CorvinTV` to `window.TaskViews`, freeing the name for the video feature. On the
  CorvinOS host side, a video job may now carry a project: it defaults to the new `code_tour` template, is
  refused when the project's `videos` feature is off, and on completion is filed into the project's own
  repository (video, poster, provenance note, index row) rather than staying only in the tenant's copy -
  never committed automatically. **Not in this release:** the visible fifth "CorvinTV" tab in the chat view
  itself - a concurrent edit to the shared webview file blocked it safely three times in a row during this
  release; it is tracked as follow-up work, not silently dropped.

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

Hardening and stability on top of the cost chip of 0.6.9. No new feature in the chat itself.

- **Cost chip, honest on the console's side:** the chip reads the console's cost answer as it is; a figure the console did not give stays a dash.
- Tests: the full Node suite (706 tests) and the real PyCharm run (30 steps, the cost-chip step included) are green on this version.
- Known limits, unchanged from 0.6.9: delegated ACS worker runs and voice-summary calls are not part of a chat's cost; a chat recorded before the console stored the CLI cost is shown as a lower bound.

## 0.6.9 (2026-12-17, main line: cost chip)

A small chip in the chat header shows what the chat has cost and how well the prompt cache served it.

- **Cost and efficiency chip** (VS Code and PyCharm): `$1.23 · 88% cache`. The cost is the CLI's own list-price total of every answer of the chat,
  **subagents included**; the efficiency is the share of the input read from the prompt cache. A click lists the cost per answer, per model, the
  subagents' output, lines changed and what is not counted (delegated ACS workers, voice-summary calls). A chat with older answers is marked as a lower
  bound; a figure the console did not give is a dash, never a zero.
- Needs a CorvinOS console that records the CLI's whole-process cost per answer (Corvin-Knowledge ADR-2324 follow-up); an older console shows no chip.

## 0.6.4 (2026-12-17, main line: line anchors)

Every line of code can lead to the knowledge entries bound to it, and every entry back to its exact lines.

- **Line lenses and hovers.** A lens above each anchored range names the entries (`ADR-0314 · title`); the hover says how the line is bound - declared by the
  entry, named on the line, or introduced by a commit the entry lists - with the commit and the enclosing symbol.
- **Knowledge to code.** A knowledge-base file shows `Code: n line ranges in m files`; picking one opens the file at those lines. A line that moved because
  of an unsaved edit is found again by its id.
- **Ask Corvin about this line** (editor context menu): the bound entries and the core of each decision go into the chat input; nothing is sent.
- **JetBrains (PyCharm, IntelliJ):** a Code Vision entry above every anchored range, and `Code: n line ranges in m files` on a knowledge-base
  file that opens the chosen location at its line. No per-line hover and no *Ask Corvin about this line* there yet.
- Needs a CorvinOS console that serves `GET .../code-anchors` and a line index built by Corvin-Knowledge's `scripts/code_anchors.py`; without them the
  file-level navigation is unchanged.
- Tests: `tests/lineanchors.test.mjs`, and the navigation suite in the real VS Code (`vscode/test/nav-e2e.sh`) with a fixture line index.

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
- Tests: the decision (`autoSetupPlan`, every branch), the lock and attempt record on real files (a race of 8 processes), VS Code's
  `activate()` with stand-ins for git, the installer and corvinos-serve, and the same decision, sentences and files in Java
  (`jetbrains/test.sh`: byte-identical to Node, the lock shared between the two IDEs).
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

Move between your code and the knowledge base in the editor itself, in VS Code and in JetBrains IDEs (Corvin-Knowledge CONCEPT-0146).

VS Code, phase P1 (ADR-2351, ADR-2353):

- **Corvin references in every file are links.** A decision or concept id in a comment, `corvin://kb/<project>/ADR-0001`, `kb:<uid>`,
  `repo:<Repo>/<path>#L42`, `path:line` and `file.py::name` become Ctrl+click links in VS Code, with a hover (title, status, which knowledge
  base, which other knowledge bases also know the id) and Go to Definition. Task, epic and initiative ids are links only when a knowledge base
  knows them. Ctrl+T finds knowledge-base entries by id or title. Setting `corvinos.kbNavigation` (on by default) switches all of it off.
- **The right entry when several knowledge bases share a number.** A project's code opens the project's own ADR-0001, Corvin's source opens
  Corvin's; the hover names the others, and two live entries with one number are never guessed - you pick.
- **One grammar for every view.** The chat, the Knowledge reader and the editor decide what is a reference with the same module
  (`kb-refs.js`, pinned by a shared case file); a Markdown link's target is never a reference, a `..` path never a link.
- **The reader asks the editor's resolver** (VS Code): an id in an answer opens the entry of the project you are in and names the other
  knowledge bases. A path from a project's `paths:` now opens in that project's folder instead of whichever open folder has the same path.
- **Open the decision behind this line**: the knowledge-base ids named by the commit that last changed the line under the cursor (trusted
  windows only).
- **Links into VS Code from outside**: `vscode://corvinos.corvinos-chat/open?ref=<entry>` opens that entry's file and does nothing else - no
  file paths from outside, no commands, no chat, at most one link per second, a status bar note when a link opened something.
- Tests: `vscode/test/nav-e2e.sh` runs the navigation in the real VS Code against its own sandbox console (trusted and Restricted Mode);
  `vscode/test/nav-sample.mjs` measures how many decision ids in 200 CorvinOS files resolve.

VS Code, phase P2/P3 (ADR-2352, needs a CorvinOS console with the anchor index):

- **Line 1 of every file says what governs it.** "2 decisions · 1 concept constrain this file" from the entries whose `paths:` name the file,
  and "1 task recorded · 1 inferred": tasks whose done evidence names the file, kept apart from tasks inferred from an epic that implements one
  of those decisions. Click either for the list.
- **Find All References on an id**: the files the entry governs, the code and tests its tasks recorded, and every place the entry is named.
- **A knowledge-base file leads to its code.** Lenses on `paths:` (open, reveal a folder, pick a glob's matches), on `docs:` (kept separate)
  and on `commits:` - a commit opens as one multi-file diff through VS Code's Git extension (trusted windows only).
- **Evidence chips on task cards.** A finished task shows "code", "test" and "commit"; a click opens the call site, the end-to-end test or the
  commit. The card sends only the task's id; where it leads comes from the editor's own copy of the knowledge base.
- **Open the decision behind this line** also offers the decisions whose `commits:` list that commit.
- **A link from outside** opens the entry and then offers its governed files as a pick (nothing opens unasked).
- Folders are matched to repositories by their git remote (read from `.git/config`), then by name, then by your choice
  (*Choose the repository of a folder for knowledge-base links*). The anchor index is fetched with its ETag (an unchanged index costs one 304)
  and refreshed when `kb index` rewrites a knowledge base inside the workspace.
- Ctrl+T also finds a renumbered entry by its former id.
- The relay allowlist gains two reads (the anchor index and the repo map); the repo map's write stays in the console.

JetBrains IDEs (PyCharm, IntelliJ; phase P5, ADR-2351, ADR-2352, ADR-2353):

- **Corvin references are links in PyCharm too**: Ctrl+click / Go to Declaration on an id in a comment or plain text, Quick Documentation
  (title, status, knowledge base, "also in"), and a Search Everywhere tab "Corvin KB" that finds entries by id, title or former id. The
  grammar is a Java port of `kb-refs.js`; both read the same 74 cases and must find byte-identical references.
- **Code Vision on line 1**: the decisions and concepts whose `paths:` name the file and the tasks that touch it (recorded and inferred,
  labelled); on a knowledge-base file its `paths:` and `docs:` entries. The glob rule is a Java port of the console's, checked against the
  console's 23 cases and Python's `fnmatch`.
- **The chat's reader asks the IDE's resolver** (the project's entry first, the other knowledge bases named, a pick between two live entries),
  and a `paths:` link with `kbProject` opens in that project's folder - as in VS Code.
- **Evidence chips on task cards**: "code" and "test" open the recorded call site and end-to-end test (no "commit" chip in JetBrains, see the
  gaps below).
- **Links into the IDE**: `jetbrains://<product>/corvinos/open?ref=<entry>` opens the entry (navigate only, one link per second; from a
  browser this needs JetBrains Toolbox).
- **Ids in commit messages** link to the console's Knowledge reader (*Add Knowledge-Base Issue Links...*).

Both editors:

- **The anchor index tells you when it cannot help.** When the console could not index a knowledge base (every entry skipped, or the build
  exceeded its work budget), served it truncated or refused it as too large, or skipped many entries (at least 10, or a quarter), the editor
  says so once, with the console's reason counts (not found, frontmatter, duplicate, ...), instead of showing fewer lenses without a word. An
  index in an unexpected form is named the same way. While the console is still building an index ("503, retry after"), the editor waits and
  tries once more, without a message.
- **One contract with the console's current anchor index**: `kb.skipped_reasons` (eight counts that add up to `kb.skipped`), `kb.capped`
  and `kb.error_reason` are read; later additions are ignored instead of switching the lenses off, and the ETag is treated as opaque (`nav1`, `nav2`, ...).
- **The same resolution rules in both editors** (one shared case file): a renumbered id (an entry's former number) opens the entry it
  became and the hover says "renumbered from <old id>" - a live id always wins; the repo map's knowledge base for a repository is asked right
  after a registered project folder; task evidence without a repository (or naming the knowledge base itself) opens in the knowledge base's
  own repository, as the knowledge base reads it. JetBrains opens a project's `paths:` only inside folders open in the window.
- **Hostile paths stay text.** A path a knowledge base writes that is absolute, a network (UNC) path, a drive, or has `..`, `:` or a NUL in
  it is refused before the editor touches the file system (on Windows, looking at `//host/share` alone contacts that host). Find All
  References reads files without blocking the editor and stops at once when cancelled.
- **No line can stall the editor or the chat.** The reference grammar is tried once per run of path characters (a long run of `@`, `~`
  or `+` cost seconds before, in every editor and in the chat while it streamed), and the JetBrains port no longer overflows its stack on
  thousands of path segments; VS Code and JetBrains find the same references, checked on random and real text. Measured on 44
  adversarial lines of up to 320k characters: at most 30 ms each.
- **A crafted glob cannot stall the editor.** `paths:` globs are matched without backtracking (a pattern like `*a*a*a*a*a*a*a*a*a*a*b`
  took up to a minute per file before), with exactly Python's fnmatch answers, checked on 50 000 random patterns. PyCharm's list of a
  glob's files no longer offers a link that leads out of the folder.
- **Every path through untrusted text has a limit.** The frontmatter of a knowledge-base file is read without regular expressions (a long
  blank run in a list item cost seconds per pass), the glob check of one file has a step budget (a knowledge base with a thousand crafted
  patterns now costs milliseconds, and a notice says when the list could not be finished), an over-long path entry is dropped instead of
  cut, and the chat's Markdown no longer slows down on a repeated "[a](". A large anchor index stays small in memory: a `paths:` glob is
  compiled only when a file first needs it, packed (all of a pattern's character classes in one array), and at most 2 000 000 characters of patterns per knowledge base (one notice past that) -
  an ~8 MiB crafted index used 0.15-0.8 GB and up to 1.4 s when it was read, now at most ~17 MB and 23 ms in either editor.
- **A lookup that ran out of its budget says so.** "Open one of N", References and PyCharm's list of a glob's files no longer call an entry
  "gone" or "matches no file" when the lookup stopped before it was finished; an incomplete list is marked as incomplete. A glob entry
  opened on its own or offered after a link now lists its files in VS Code (it listed none: the lookup ran without a cancellation token,
  which VS Code's file search rejects). A glob over more than 2 000 files says it looked at only the first 2 000, and the files offered
  after a link say when the offer is cut (more than 50 entries or files, or a stopped lookup).
- **The editors look where your code is.** Listing a glob's files, the files offered after a link, PyCharm's Code Vision list and VS
  Code's References now ask git which files the folder holds (in a trusted window): exactly git's view - your `.gitignore`, global
  excludes, and tracked files even where a rule ignores them. In a real CorvinOS checkout PyCharm showed "no file found ... incomplete"
  for every ordinary glob (the 50 000-file cap was spent in worktree copies and caches) and VS Code's References searched a random 5 000
  of 203 000 files without saying so; now every glob lists what git lists in a few milliseconds and References search the 8 258 files
  git knows. Without git (Restricted Mode, an untrusted project, no repository) both editors walk the folder, skip only folders that are
  never source (`node_modules`, `.venv`, caches, `.claude/worktrees`) and say the list may include ignored files. A lookup that stopped
  says why; only a complete one says "no file matched". Submodules (such as `corvin_decisions`) are searched from their own work trees;
  git is called so that a repository cannot make it run a program (no fsmonitor, no lazy fetch, no transport), from a git outside the
  open folders, and is stopped with everything it started after 5 s.
- **Markdown that cannot stall the chat.** A run of backticks without a closer no longer freezes the chat while an answer streams (4 000
  backticks took 4.7 s per render); code spans follow CommonMark (a run closes only on a run of the same length, and a code span binds
  before emphasis around it).
- **One set of evidence kinds**: a task card sends `openEvidence {uid, kind}` with `call_site`, `e2e_test` or `commit` only, and both editors
  accept exactly these (tested from the webview, the VS Code host and the JetBrains host).

Not in JetBrains yet (parity gaps, see jetbrains/README.md "Parity"): Find Usages on an id; a knowledge-base file's `commits:` as a diff and
the "commit" evidence chip; *Open the decision behind this line*; command links (*Ask in chat*) in the documentation popup; refresh on window
focus or a file watcher (JetBrains refreshes on use after 60 s); a read-only view of a knowledge-base file that is not on this machine; the
console's *Open in VS Code* link has no JetBrains twin (by decision). The P1-P3 acceptance numbers were measured in VS Code only.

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

- **A clear onboarding view while CorvinOS is set up.** On a new installation the chat shows what happens instead of a one-line card: five steps (check this computer, download, install, start the console, connect the chat) with their live state, the time since the setup started, where the installer's output is (the terminal or Run window, and on Windows the log in `%TEMP%`), and what to do when it fails: *Install CorvinOS* or *Start CorvinOS* again, *Repair (run the installer again)*, *Show the terminal*. VS Code opens the chat for the automatic first installation, so the view is in sight; PyCharm shows the same view for its *Install CorvinOS* button.
- **Both connections in sight.** Once connected, a row under the header names Claude Code (its version, ready or not) and the Corvin console (its address, connected), instead of a single green "Connected".
- **Choose the chat's project in the chat.** A project button in the message box row opens a searchable list of the console's projects: the chat's project first and marked, the open folder's next, one click attaches it. A project the console cannot attach yet (for example Corvin's built-in project while its knowledge base is still being created) is listed disabled with the reason, and the Tasks/Knowledge pin and *Use in this chat* follow the same rule. If the console still refuses an attach, the chat says so in a plain sentence instead of the raw error.

## 0.5.2 (2026-12-15)

- **The listing is titled "CorvinOS: The Amplifier for Claude Code", and Repository, Issues and Project Details are the CorvinOS project** ([github.com/CorvinLabs/CorvinOS](https://github.com/CorvinLabs/CorvinOS)); Homepage stays [corvin-labs.com](https://corvin-labs.com/). License and Changelog come from the files in the package.
- **The chat follows you to the side bar you open.** With both side bars showing, focusing the CorvinOS view on the left (or right) now moves the chat there; before, it stayed live in the other one until *Use the chat here* was clicked. The *Open the chat in the left/right side bar* commands do the same.
- **A sturdier setup on Windows.** git clones and completes the download with long paths allowed, so a checkout in a deep folder (OneDrive, a long user name) no longer stops half-way. Every install run keeps a log in `%TEMP%` (`corvinos-setup-<time>.log`), also one that stops before the installer starts, and a failed run names it.
- **One automatic setup at a time.** While the automatic setup installs or starts CorvinOS, a second VS Code window does not start another installer into the same folder.

## 0.5.1 (2026-12-14)

The store pages' Resources point at the right places, and the PyCharm plugin behaves the same on every system. The chat itself is unchanged from 0.5.0.

- **Resources on the store pages point at the right places.** On the VS Code Marketplace *Homepage* is now the CorvinOS website ([corvin-labs.com](https://corvin-labs.com/)) instead of a folder on GitHub; *Repository* and *Issues* stay with this extension's source and tracker; *License* and *Changelog* come from the files in the package. On the JetBrains page the vendor link is the website too.
- **Works the same on every system PyCharm runs on.** Voice input records in whatever format Windows, macOS or Linux offers (16 to 48 kHz, mono or stereo) instead of needing 16 kHz mono, and says so when the microphone delivers only silence (macOS: allow the IDE under Privacy & Security > Microphone). Claude Code and git are found in more places (`~/.claude/local`, npm, Bun, Volta, Nix, Linuxbrew, snap, `%APPDATA%\npm`). A file saved from the chat never gets a name Windows rejects (`CON`, `NUL`, `COM1`, a trailing dot). `docs/PLATFORMS.md` says what was checked where.

## 0.5.0 (2026-12-14)

What the chat does is unchanged from 0.4.0; this release tidies the message box and brings the new store listing.

- **A tidier message box.** The Files and Folder buttons moved from the right to the left end of the row above the message box. They form one small group, followed by the editor-context switch and the active-file chip. What the buttons do is unchanged.
- **Pin a project from Tasks and Knowledge.** The project selector in both tabs starts on the chat's pinned project (marked *this chat*), you can switch to any other project's knowledge base, and the pin button next to the selector makes the project you are looking at the chat's project with one click.
- **A new, fully English description.** A 60-word voice summary leads the text, followed by what sets CorvinOS apart: up to 60 % lower costs, the Infinite Session, graph engineering and context engineering, the task board and the knowledge graph, and the whole console in your IDE.
- **Six screenshots** of the task list, the board, the graph and the knowledge graph in VS Code and PyCharm (`docs/screenshots/`).
- **Links to the website and the repository.** The description points to [corvin-labs.com](https://corvin-labs.com/) and [CorvinOS on GitHub](https://github.com/CorvinLabs/CorvinOS).

## 0.4.0 (2026-12-14)

0.3.0 was never published; everything below ships first in 0.4.0.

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
- **The whole console in your IDE.** The *Console* button opens the real CorvinOS console in an editor tab (VS Code) or a tool window (PyCharm): every page of it,
  logged in, with its real behaviour. VS Code serves it through a small loopback pass-through that keeps the console's session (the console's cookie cannot live in a
  webview); the setting `corvinos.console.openIn` = `browser` opens the system browser instead. The views you use most stay native next to it.
  The console wears **your IDE's colours and theme** (dark, light, high contrast, and a theme change while it is open); the chat view follows a live theme change in PyCharm too.
- **Seven views of the tasks, like the console.** A row of symbols in the Tasks tab switches between **List**, **Board**, **Table**, **Timeline**,
  **Graph**, **Team** and **Activity**. All read-only: they show, open and link; a task still moves with `kb task` or in the console.
  The choice is remembered.
- **Projects follows Chat** in the tab row.
- **A better knowledge graph.** The graph is laid out like the Corvin console's: linked entries form islands (communities) with the best-connected
  entry in the middle, loose entries share one dashed island, nothing overlaps and nothing drifts off. Colour is the status (the console's hues),
  an ADR is a rounded square. The **whole** graph is visible: it fits the view on load, after every resize and with the **Fit** button (or a
  double click), with padding all round; names and labels are kept inside the view. Zoom with the wheel or the + and - buttons; a status legend sits below.
- **A folder with its own `docs/` can be set up.** The banner offers **Move docs/ to documentation/**: after you confirm, your folder is renamed
  (never deleted, never overwritten, a name that exists is never used; the next free one is taken), then the check runs again and the one-click
  setup follows. Corvin's own source folder is never asked to move its `docs/` (it belongs to the code); there the banner offers the built-in Corvin project instead.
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

- **Changes as diffs, with a jump into your code.** What the assistant edits shows in the chat as a diff with the file, `+`/`-` counts and the real line
  numbers. Click a row to open the file at that line, the file name to open it, or the diff symbol to open the IDE's own side-by-side diff
  (the "before" is rebuilt from the change and the file as it is now; if the file changed since, you are told and the file opens at the change).
- **Paths and names are links.** `src/app.py:42` in an answer opens the file at line 42; a code name such as `parse_rows` opens the IDE's symbol
  search. The file chip above the input opens the active file. Opening puts the cursor on the line, so breadcrumbs and outline follow.
- **One click makes a folder a CorvinOS project.** A banner offers it when the open folder is not one yet (default template, the box *Let Corvin
  edit files* visible, *Options* for the full assistant). A folder with its own `docs/` is explained instead.
- **Foldable setup check and background strip**, remembered per view, so the chat can use the whole height.
- **The console button is back in the header**; the editor-context switch is a symbol (the text *Send editor context* and *no active file* are gone).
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

## 0.1.1 (JetBrains plugin only)

- The plugin is listed as "CorvinOS" instead of "CorvinOS Chat". The VS Code extension stays at 0.1.0.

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
