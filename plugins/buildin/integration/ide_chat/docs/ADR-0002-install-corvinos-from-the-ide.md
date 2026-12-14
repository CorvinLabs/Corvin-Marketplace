# ADR-0002 — Installing CorvinOS from the IDE is one confirmed click, never automatic

**Status:** accepted (2026-12-13), amended 2026-12-14 (install review) · plugin `integration/ide_chat`

## Context

The operator asked that installing the IDE plugin from the VS Code or JetBrains marketplace also
installs CorvinOS. Neither store runs code at install time, and both reject extensions that install
other software unasked. CorvinOS installs only from a clone of its public repository (ADR-2215 in
Corvin-Knowledge): `git clone … && ./install.sh` (Linux/macOS) or `install.ps1` (Windows).

## Decision

- When no console answers, the chat view shows a setup card: **Install CorvinOS** (no
  `corvinos-serve` found) or **Start CorvinOS** (found, not running), plus **Retry**. The card names
  where the installer runs (the terminal in VS Code, the Run window in JetBrains).
- Install asks first. The dialog is built by ONE shared function (`installDialog` in
  `shared/client/setup.mjs`, mirrored by `CorvinSetup.installDialog`; `tests/print-plans.mjs` and
  `PrintPlans` print both and `jetbrains/test.sh` requires them byte-identical): the directory, the
  commands that run, the downloads and the console port. It runs the official installer in a visible
  terminal (VS Code) or Run tool window (JetBrains): `git clone --depth 1 <repo> <dir>` unless `<dir>`
  already is a checkout, then `sh ./install.sh [--with-claude-code]` or
  `install.ps1 -NoBrowser [-Port <n>] [-NoClaudeCode]`.
  - `sh ./install.sh`: the installer is POSIX sh, so a checkout without the execute bit still runs.
  - No `--autostart`: `install.sh` parses it but never reads the variable, so the dialog no longer
    promises a start at login. It says what happens: the console is started.
- **Claude Code.** When the CLI is missing, Linux and macOS offer **Install** (adds
  `--with-claude-code`, Anthropic's installer) and **Install without Claude Code**. `install.ps1` has
  no switch that installs it (`-NoClaudeCode` only skips its detection), so on Windows the dialog says
  so and the setup card offers **Install Claude Code** (the plugin's own path, with its own
  confirmation) once CorvinOS runs. Chaining that installer after `install.ps1` was rejected: it would
  start a second download minutes after the person's click, while they may be away.
- **Port.** The port of the console address (`corvinos.consoleUrl` / the JetBrains setting) goes to
  `install.ps1 -Port` and to `corvinos-serve --port` (Start, both hosts). `install.sh` has no port
  option and always starts the console on 8765; with another port in the address the dialog warns
  ("set the address to 127.0.0.1:8765, or change the port after installing").
- **Which folders are used.** A checkout needs the installer, `pyproject.toml` and `.corvin_repo` (the
  marker both installers demand), and before its installer runs the script checks that its `origin` is
  CorvinLabs/CorvinOS (https or ssh, with or without `.git`, any case). A folder with an installer
  but no marker, or with another origin, is refused with a sentence: a foreign project's `install.sh`
  never runs. An existing checkout is installed from the code that is there: nothing is pulled (a pull
  would change a developer's branch; CorvinOS's own update command does that), and the dialog says so.
- **Interrupted download.** A git folder whose origin is CorvinLabs/CorvinOS is completed
  (`fetch --depth 1` + `reset --hard FETCH_HEAD`) only when it has no commit of its own AND
  `git status --porcelain --untracked-files=no` shows nothing but deletions (what a cut-off checkout
  leaves; a reset only restores those). Any changed or staged file refuses it.
- **End of the install** (`installEnded`, shared): exit 0 keeps polling `/v1/console/healthz` for 5
  minutes; "installed, but the console is not serving" (`install.sh` 2, `install.ps1` 3) keeps polling
  too, recomputes the card (it now offers **Start CorvinOS**) and says so; any other code, or a
  terminal/Run tab closed or stopped before the end, unlocks the card with the reason.
- The directory comes from a machine-scoped setting (default `~/CorvinOS`) and is quoted for the
  shell; the command is never assembled from workspace data.
- **Claude Code sign-in** runs `claude auth login` by the absolute path the plugin resolved, with
  fixed arguments: VS Code in its own terminal (`createTerminal({shellPath, shellArgs})`, a `.cmd`
  shim through `cmd.exe` by absolute path), never typed into the person's shell (Windows cmd looks in
  the current folder first). JetBrains starts it in a pseudo terminal (`PtyCommandLine`) shown in a
  terminal emulator in the Run window (`TerminalExecutionConsole`): the sign-in is an interactive
  program that needs a TTY. The platform classes are used instead of the Terminal plugin, so no
  optional plugin dependency is needed. A failed Claude Code install unlocks its button at once.

## Known limits (not built)

- `install.ps1` moves to a free port when another user's console holds the requested one; the
  plugin keeps polling the address it knows and reports "did not come up".
- No version check of the console, no self-signed HTTPS, no guard against two installs started from
  two IDE windows at once, no WSL/Windows mixed setup; macOS and arm64 are covered by the scripts'
  tests, not by runs on those machines.
- `install.sh` opens a browser tab when a display is present (it has no `--no-browser`); changing that
  belongs to CorvinOS's installer.

## Consequences

The user sees and approves every step; nothing runs at plugin install time. A store reviewer finds no
hidden installer. The installer itself (its pins and checks) stays the single source of truth;
`tests/install-plan.test.mjs` checks the plans' flags, exit codes and the `.corvin_repo` marker against
a CorvinOS checkout, so a changed installer fails the plugin's tests instead of the person's install.
