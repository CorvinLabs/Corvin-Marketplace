# CorvinOS for VS Code: reference

The Marketplace page keeps to what the extension does; the tables live here. Every setting is also in VS Code's
Settings UI under **Extensions > CorvinOS**, and every command in the Command Palette under "CorvinOS".

## VS Code: settings and commands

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
| `corvinos.kbNavigation` | `true` | Corvin references in every file are navigable: Ctrl+click links, hover, Go to Definition and Ctrl+T on knowledge-base ids, `corvin://kb/<project>/<id>`, `kb:<uid>`, `repo:<Repo>/<path>#L42` and `path:line`. The knowledge graph is read from the console (read only). Off: no links, hovers, definitions or symbols, and `vscode://corvinos.corvinos-chat/open` links are refused |
| `corvinos.reviewPrompt` | `true` | Ask once, after the first answer that finished without an error, for a Marketplace rating. Nothing is sent; **Rate** opens the listing in your browser. Only VS Code itself asks (not VSCodium, Cursor and the like) |

Commands (`Ctrl+Shift+P`, "CorvinOS"; `Ctrl+Alt+K` opens the chat): Open the chat (left, right, editor tab or a menu), Attach to Chat, Attach the active file, Ask about the selection, New chat, Start or stop voice input, Set up this folder as a Corvin
project, Check setup, Reconnect, Install CorvinOS, Open the console in the browser, Toggle full-screen chat, Show the project's tasks, Show the knowledge base, Show the projects,
New project from a template, Open the decision behind this line (also in the editor's context menu; trusted windows only), Refresh
knowledge-base links. Used by links and hovers, not in the palette: `corvinos.openRef` (`{ref, from?: {uri?, project?}}`) and
`corvinos.askAbout` (`{ref}`: "Explain <ref>" in the message box; it is never sent by itself).

## Navigation between code and the knowledge bases

- **Links** (Ctrl+click) on decision, concept, idea, plan, review and note ids in any file; task, epic and initiative ids only when a knowledge
  base knows them (a part number is never a dead link); `corvin://kb/<project>/<id>`, `kb:<uid>`, `repo:<Repo>/<path>#L42`, `path:line`,
  `path/file.py::name`. A link only opens: the entry's Markdown file in its knowledge base, or a file of the open folders.
- **Which entry**: the knowledge base of the file you are in (a project's folder, or Corvin's own checkout), then the chat's project, then
  Corvin's; the hover names every other knowledge base that knows the id. Two live entries with one id are never guessed: you pick.
- **Hover**: id, type, status, title, knowledge base, "also in", *Open*, *Ask in chat*.
- **Go to Definition** (F12) opens the entry's file; **Ctrl+T** finds entries by id or title.
- **Open the decision behind this line**: the ids named by the commit that last changed the line (git blame of that one line). Off in
  Restricted Mode, where links and hovers stay on.
- **From outside**: `vscode://corvinos.corvinos-chat/open?ref=<entry id, corvin://kb/... or kb:<uid>>[&project=<id>]` opens that entry and
  nothing else (no file paths, at most one link per second, a status bar note says a link did it).
- Limits: files above 1 MB and minified files are not scanned; the knowledge graph is read from the console in the background (first use, then
  at most once a minute on window focus, or with *Refresh knowledge-base links*). Which code an ADR governs (its `paths:`), "ADRs for this
  file" and "Tasks touching this file" come with the console's anchor index (next release).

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
