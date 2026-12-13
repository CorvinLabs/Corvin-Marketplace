# CorvinOS for VS Code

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
- **Works right after the install.** The view checks Claude Code, signs you in, checks voice, and offers to install CorvinOS itself
  when it is missing.

## Get started

1. Install the extension.
2. Open the **CorvinOS** view (the `>_` prompt icon in the activity bar).
3. If the setup card shows open items, press the button next to each one. CorvinOS is installed from its public repository after you
   confirm, together with Claude Code if that is missing; then **Sign in** opens the Claude sign-in.
4. Open a folder and press **Set up project**.

## Requirements

- Windows, macOS or Linux, with `git`. CorvinOS runs on your computer; this extension only talks to it (127.0.0.1).
- A Claude account (the chat runs on Claude Code).
- Voice input needs a microphone and `arecord` (Linux) or `ffmpeg` (Linux, macOS, Windows). Remote windows are fine: the extension
  runs on your local side, where the microphone and CorvinOS are.

## Privacy

The extension only talks to the CorvinOS console on this computer. It sends what you type, your selection and the names of your open
files (switchable), and the audio you record to that console. It has no telemetry and reads no account data: from Claude Code it reads
one fact, whether you are signed in.

## Settings and commands

| Setting | Default | Meaning |
|---|---|---|
| `corvinos.voice.summary` | `true` | Read a spoken summary of every answer |
| `corvinos.voice.language` | VS Code language | Language for speech, e.g. `de` |
| `corvinos.voice.autoSend` | `true` | Send a recording right after it ends |
| `corvinos.voice.maxSeconds` | `120` | Longest recording |
| `corvinos.voice.inputDevice` | default | Microphone to record from |
| `corvinos.consoleUrl` | `http://127.0.0.1:8765` | Local console address (this machine only) |
| `corvinos.install.directory` | `~/CorvinOS` | Where CorvinOS is installed |

Commands (`Ctrl+Shift+P`, "CorvinOS"): Ask about the selection, New chat, Start or stop voice input, Set up this folder as a Corvin
project, Check setup, Reconnect, Install CorvinOS, Open the console in the browser.

This is a preview release (0.x): the chat and the setup flow are complete, the polish is ongoing.
