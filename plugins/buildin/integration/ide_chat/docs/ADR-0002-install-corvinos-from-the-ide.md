# ADR-0002 — Installing CorvinOS from the IDE is one confirmed click, never automatic

**Status:** superseded by ADR-0011 (2026-12-17, 0.7.0: CorvinOS installs and starts itself with the plugin; no Start button) · was accepted (2026-12-13), amended 2026-12-14 (install review), amended 2026-12-15 (onboarding view), amended 2026-12-16 (update, repair, tripwire) · plugin `integration/ide_chat`

**Amendment 2026-12-15 (0.5.3):** the setup card is an onboarding view. It shows the steps check, download, install, start the
console and connect the chat with a live state derived from file facts the host re-reads every 3 s (install directory, `corvinos-serve`,
the health check), the time since the run started, where the output is (terminal / Run window "CorvinOS install", on Windows the log in
`%TEMP%`), and after a failure Repair (the installer again, confirmed as before) and Show the terminal. VS Code's automatic first install
opens the chat so the view is in sight; JetBrains has no automatic setup and shows the view for its Install / Start buttons. Nothing about
what runs or what is asked first changes. Protocol: `docs/PROTOCOL.md` § Onboarding view.

**Amendment 2026-12-16 (0.5.6, a field report on Windows):** a re-run of the installer never brought an existing checkout's own fixes in
(the checkout stayed on its old state, including an uninstaller that deleted the web interface under a running console). Three changes:
1. **An existing checkout is brought up to date before its installer runs - a fast-forward only.** After the origin check: the default
   branch is read from `git ls-remote --symref https://github.com/CorvinLabs/CorvinOS.git HEAD` (the address itself, never the folder's
   remote), fetched into `FETCH_HEAD` only, and merged with `merge --ff-only` - and only when the checkout is on that branch, its tracked
   files are unchanged (`status --porcelain --untracked-files=no` empty) and `HEAD` is an ancestor of the fetched tip. A dirty tree, commits
   of its own, another branch or a detached HEAD, or no connection to GitHub leave the folder exactly as it is; the terminal says which, and
   the installer runs on the code that is there. No step of the update can stop the install. Every git command in the folder keeps the
   hardening (no hooks, fsmonitor, ssh command or credential helper of the folder's own). This replaces "nothing is pulled": the reason for
   that rule (a pull would change a developer's branch) does not apply to a fast-forward that runs only on a clean default branch.
2. **Repair runs the installer in repair mode** (`install.sh --repair`, `install.ps1 -Repair`, the same plan machinery and checks, `-Port`
   as before) and only on a folder that holds a CorvinOS checkout. It is offered in the onboarding view as before, and newly while the
   console answers but its web interface is missing (ADR-0009 amendment).
3. **A console the boot tripwire refused is explained, never acted on.** When the run's output (VS Code: the run's log file - the Windows
   transcript in `%TEMP%`, install.sh's log; JetBrains: the Run window's output and the same files) carries the tripwire's words
   (`chain_replaced`, `audit_chain_intact`, `tail_truncated`, "boot tripwire refused", `TripwireError`), the run ends as `chainRefused`:
   leftovers of an earlier installation block the start; the hint names the CorvinOS uninstaller of the checkout (it backs up first and
   asks before removing) and then Install. The plugin never deletes anything, never runs the uninstaller and never touches the audit
   files; the tripwire is not bypassed or weakened in any way.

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
  `install.ps1 -Port` (always, also 8765: without it `install.ps1` moves to the next free port when
  8765 is busy, while the IDE waits on 8765) and to `corvinos-serve --port` (Start, both hosts). Both
  hosts read the port with one pattern (`portOf`): blanks around the address are ignored, a port
  outside 1-65535 counts as 8765, and the parity test pins odd addresses (`h_x`, `:0`, `:99999`). `install.sh` has no port
  option and always starts the console on 8765; with another port in the address the dialog warns
  ("set the address to 127.0.0.1:8765, or change the port after installing").
- **Which folders are used.** A checkout needs the installer, `pyproject.toml` and `.corvin_repo` (the
  marker both installers demand), and before its installer runs the script checks that its `origin` is
  CorvinLabs/CorvinOS (https or ssh, with or without `.git`, any case). A folder with an installer
  but no marker, or with another origin, is refused with a sentence: a foreign project's `install.sh`
  never runs. **Forks are refused too** (an `origin` such as `you/CorvinOS`): the plugin cannot tell a
  fork's installer from a foreign one; install from CorvinLabs/CorvinOS or run your fork's installer
  yourself. A checkout without `.git` (a ZIP download) is refused before the confirmation, because its
  origin cannot be checked. An existing checkout is installed from the code that is there, after a fast-forward to GitHub's default
  branch when that is safe (amendment 2026-12-16; before 0.5.6 nothing was pulled), and the dialog says so.
- **Interrupted download.** A git folder whose origin is CorvinLabs/CorvinOS is completed
  (`fetch --depth 1 https://github.com/CorvinLabs/CorvinOS.git HEAD` + `reset --hard FETCH_HEAD`) only
  when it has no commit of its own AND `git status --porcelain --untracked-files=no` shows nothing but
  deletions (what a cut-off checkout leaves; a reset only restores those). Any changed or staged file
  refuses it, and so does a folder without a commit that holds anything besides `.git`, and any
  untracked file the reset would overwrite unless it holds exactly the download's own content (at
  HEAD or at the fetched tip; compared with `git hash-object`): that is the person's work.
  The folder's own git settings are not trusted: `.git` must be a plain directory (no link, no
  `commondir`), and `.git/config` (read with `git config --file`, which follows no includes) may hold
  only what an interrupted clone writes (`core.*` basics, `remote.origin.url/fetch`,
  `branch.*.remote/merge`); `core.fsmonitor`, hooks, `sshCommand`, `http.*`, includes, filters,
  `insteadOf` or credential helpers refuse it. Every git command in an existing folder also runs with
  `-c core.fsmonitor= -c core.hooksPath=<null device> -c core.sshCommand=ssh -c credential.helper=`,
  and the fetch names the address instead of `origin`. The person's global `http.proxy` /
  `http.sslVerify` stay in force (a fresh clone honours them too).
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
