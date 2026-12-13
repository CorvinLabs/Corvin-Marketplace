# CorvinOS Chat for JetBrains IDEs (PyCharm, IntelliJ IDEA, ...)

Tool window **CorvinOS** (right side) with the CorvinOS chat, connected to the CorvinOS console
on this computer. Same features as the VS Code extension: streaming answers, chat history,
editor context, tool calls with diffs, voice input (Java Sound, default microphone) and output,
notes to a running answer, and **Install CorvinOS** / **Start CorvinOS** when no console runs.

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

Build: `node ../scripts/build.mjs && ./build.sh` (needs an installed IDE, `IDE_HOME`).
Test: `./test.sh` (client, attachments and task watcher against an isolated sandbox console, `CORVIN_URL`, default
`http://127.0.0.1:8799`; port 8765 is the live console and is refused; `CORVIN_E2E_TURN=0` skips the model turn).

Install: the install and Claude Code installer scripts are the same text as the VS Code extension's (`shared/client/setup.mjs`,
`vscode/src/claude.js`); `./test.sh` compares them with `tests/print-plans.mjs` (needs Node). A folder with its own `docs/` cannot become a Corvin
project (the project assistant says so and offers *Check again*).
