# CorvinOS Chat for JetBrains IDEs (PyCharm, IntelliJ IDEA, ...)

Tool window **CorvinOS** (right side) with the CorvinOS chat, connected to the CorvinOS console
on this computer. Same features as the VS Code extension: streaming answers, chat history,
editor context, tool calls with diffs, voice input (Java Sound, default microphone) and output,
notes to a running answer, and **Install CorvinOS** / **Start CorvinOS** when no console runs.

- Needs a JetBrains IDE 2026.3 or newer (build 263+) with the bundled JCEF browser.
- Settings: *Settings | Tools | CorvinOS Chat*.
- Actions: *Tools | CorvinOS* and *Ask CorvinOS About the Selection* in the editor menu.
  No default shortcuts (assign them in the keymap).

Build: `node ../scripts/build.mjs && ./build.sh` (needs an installed IDE, `IDE_HOME`).
Test: `./test.sh` (client against the live console).
