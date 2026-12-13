# CorvinOS Chat for VS Code

The CorvinOS chat inside VS Code. It connects to the CorvinOS console running on
your computer and shows the same chats, answers and tools as the console.

## Features

- **Streaming answers** with Markdown and code blocks. Copy a block or insert it at the cursor.
- **Chat history**: open, switch, start and delete the same chats as in the console.
- **Editor context**: the active file, your selection and the open editors are sent along.
  Switch it off with the checkbox under the chat.
- **Tool calls** of the agent, with the diffs of the files it changed.
- **Voice**: press **Mic** (or `Ctrl+Alt+V` / `Cmd+Alt+V`) and speak; the transcript is sent.
  Press **Voice** to hear the answers.
- **Notes and stop**: while an answer runs, type a note to steer it, or press **Stop** / `Esc`.

## Requirements

- CorvinOS on the same computer. If it is missing, the chat view offers **Install CorvinOS**:
  after you confirm, it clones the public [CorvinOS repository](https://github.com/CorvinLabs/CorvinOS)
  and runs its installer in a terminal, then connects by itself. If CorvinOS is installed but not
  running, the view offers **Start CorvinOS**.
- Installing needs `git`. The CorvinOS chat needs the Claude Code CLI; the install dialog offers
  to install it as well when it is missing.
- Voice input records with `arecord` (Linux) or `ffmpeg` (Linux, macOS, Windows).

## Privacy

The extension only talks to a CorvinOS console on this computer (127.0.0.1, localhost or ::1).
It sends what you type, and the editor context when that switch is on. It has no telemetry.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `corvinos.consoleUrl` | `http://127.0.0.1:8765` | Address of the local console |
| `corvinos.voice.language` | IDE language | Language for speech, e.g. `de` |
| `corvinos.voice.autoSend` | `true` | Send the transcript when a recording ends |
| `corvinos.voice.maxSeconds` | `120` | Longest recording |
| `corvinos.voice.inputDevice` | default | Microphone to record from |
| `corvinos.install.directory` | `~/CorvinOS` | Where **Install CorvinOS** puts CorvinOS |

## Commands

`CorvinOS: Ask about the selection`, `New chat`, `Start or stop voice input`, `Reconnect`,
`Install CorvinOS`, `Open the console in the browser`.
