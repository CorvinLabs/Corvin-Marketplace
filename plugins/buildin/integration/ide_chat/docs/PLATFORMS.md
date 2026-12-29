# Platforms: what runs where, and how that was checked

## Where the plugin runs

- **Windows 10/11 (x64, ARM64), macOS 12+ (Intel and Apple Silicon), Linux (x64, ARM64)**: wherever PyCharm 2025.2 or newer runs with its
  bundled browser (JCEF).
- **One download for every system.** The JetBrains plugin is a single ZIP with one JAR of Java code. It has no native library, no
  platform-specific file and no bundled Node: the operating system and the CPU are the IDE's business.
- **Editions.** From 2025.3 JetBrains ships one PyCharm (the former Community and Professional editions are the same download; the free or
  paid licence does not matter to the plugin). The plugin depends on `com.intellij.modules.platform` and `com.intellij.modules.jcef`
  only: no Python, no Java and no Professional-only module. A test (`PlatformFixesE2E`) fails if one of those is added.
- **PyCharm 2025.2 (the last standalone Community edition) is supported.** `since-build` is 252; `build.sh` compiles against the
  oldest supported platform, the three calls that differ are looked up at run time (`Compat.java`), and JCEF is an optional dependency
  (it is a module of its own only from 2025.3). Checked with the Plugin Verifier against PC-252 and PY-263, and by starting
  Community 2025.2 with the plugin. 2025.1 and older are not supported.
- **No browser, no chat.** An IDE or runtime without JCEF shows a note instead of the chat (and the Console window says why it cannot open).

## What differs between the systems, and what the plugin does about it

| Area | What differs | What the plugin does | How it was checked |
|---|---|---|---|
| Microphone | Java Sound offers different capture formats on Windows, macOS and Linux: some devices only 44.1 or 48 kHz, some only stereo or big-endian | Tries 16 kHz mono first, then every 16-bit format from 16 to 48 kHz, mono or stereo, either byte order; converts to 16 kHz mono itself (channels averaged, rate reduced with a box filter) | Unit tests: the order of formats, the conversion of five formats (length, volume, pitch), the average of two channels. Real devices: Linux only |
| Microphone permission | macOS hands an app without the microphone permission a stream of zeros, with no error | A recording of pure silence is refused with where to allow it (macOS: Privacy and Security, Microphone; Windows: Privacy and security, Microphone) | Unit test of the silence check and its message. The system prompt itself: not run |
| Finding `claude` and `git` | A GUI IDE (Dock, Toolbox, snap) does not get the shell's PATH; installers use different folders | PATH first, then the usual folders: `~/.local/bin`, `~/.claude/local`, npm, Bun, Volta, Nix, Homebrew (Apple Silicon and Intel), Linuxbrew, snap; on Windows also `%APPDATA%\npm`, `%ProgramFiles%\Git\cmd`, WinGet links. On Windows `.exe`, `.cmd` and `.bat` come before an extensionless script | Unit tests with a temporary home, for both the Windows and the macOS/Linux branch |
| Installing CorvinOS and Claude Code | PowerShell on Windows, `sh` elsewhere; quoting differs | One plan per system, written once for both IDEs: the Node and the Java plan are compared byte for byte (242 cases), the PowerShell is parsed and dry-run with stubs under `pwsh` | Linux and `pwsh` on Linux. A real Windows PowerShell 5.1: not run |
| Paths | Drive letters and backslashes, case-insensitive disks (Windows, macOS), long paths | `java.nio.file.Path` for every file path; a path from the chat may use `/` or `\` and a drive letter; "inside the open folders" is decided on real paths | Unit tests of the path rules; Windows path semantics on Linux: simulated only |
| Names of saved files | Windows rejects `CON`, `NUL`, `COM1`, a trailing dot or space | One rule in both IDEs (`tests/save-name.json`): reserved names get a `_` in front, trailing dots and spaces go, forbidden characters become `_`. Applied on every system, so a file opens on any other | 31 shared cases, run by Node and by Java |
| Secrets in a folder you attach | Hard links: `unix:nlink` exists on Linux and macOS, not on Windows | Hard links to secrets are skipped where the system reports them; on Windows they are not detected | Unit test; Windows: the gap is real and stays |
| Keyboard shortcuts | Ctrl on Windows and Linux is Cmd on macOS; `Ctrl+Alt+V` is already "Introduce Variable" | The plugin defines none. Every action (Ask about the selection, Attach to chat, New chat, Voice input) is in the Keymap: Settings, Keymap, search "CorvinOS". A test fails if a shortcut is added without its macOS keymap entries | Source check in `PlatformFixesE2E` |
| Fonts, colours | System font names differ (`.AppleSystemUIFont`, Segoe UI, Cantarell) | The IDE's font name is cleaned, quoted, and followed by `system-ui, sans-serif`; every colour comes from the IDE theme | Rendered in Chromium with a dark and a light theme; the real fonts of Windows and macOS: not seen |
| Text encoding | Windows' default code page is not UTF-8 | Every conversion between text and bytes names UTF-8 | Source search: no conversion without a charset |

## Not checked on real hardware (be honest about it)

There is no Windows or macOS machine here. These were **not** run, and are the first things to try on one:

1. The microphone with a real device, and the macOS permission prompt on the first recording.
2. The install button end to end on Windows (PowerShell 5.1) and on macOS.
3. Moving `docs/` while the IDE has the folder open on Windows (open files can block a rename; the error is reported, the folder is not touched).
4. Dragging files from Finder or Explorer onto the chat (the drop of the IDE's own Project view was tested).
5. A PyCharm without JCEF (the note is shown; this was read in the code, not seen).
6. The look of the chat with the system fonts of Windows and macOS and on a HiDPI screen.
