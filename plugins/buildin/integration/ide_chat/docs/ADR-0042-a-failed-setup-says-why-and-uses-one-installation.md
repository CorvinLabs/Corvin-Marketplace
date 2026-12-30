---
id: ide_chat-ADR-0042
status: accepted
depends_on: [ide_chat-ADR-0011, ide_chat-ADR-0013, ide_chat-ADR-0041]
paths:
  - shared/client/setup.mjs
  - vscode/src/extension.js
  - vscode/src/claudeFallback.js
  - shared/webview/onboard-model.js
  - jetbrains/src/main/java/com/corvinlabs/corvinos/chat/CorvinSetup.java
  - jetbrains/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java
  - tests/fresh/windows-scenarios.mjs
  - ../../../../.github/workflows/ide-chat-windows-setup.yml
docs:
  - README.md
  - docs/WINDOWS-TEST.md
---

# ADR-0042: A failed setup says why, a cut-off one goes on, and the IDE uses one installation

Status: accepted (2026-12-30)

## Context

A Windows user saw "CorvinOS did not come up ... The IDE was closed before the setup ended" again and again, with *Start the console:
failed*, while `corvinos-serve` started by hand worked. The cause on that machine was never seen, because the setup hid it:

- The attempt record was written BEFORE an attempt with the text "The IDE was closed before the setup ended.", and only a normal end
  replaced it (`try/finally`, no `catch`). Any exception, and any reload of the window, left that sentence behind - and the next start
  read it as a failed attempt and waited an hour.
- The start on Windows (WMI, then a one-shot task, then a child of the IDE) recorded nothing about which way was taken or why one failed,
  and a start that was still booting after 3 minutes was replaced by an installer run that stopped it.
- The install folder was always the setting or `~/CorvinOS`. Measured on a GitHub Windows runner, `install.ps1` installs ONE uv tool,
  editable from the checkout it ran in (`uv-receipt.toml`: `editable = "C:/Users/runneradmin/CorvinOS"`); a CorvinOS installed anywhere
  else made every repair clone a second CorvinOS into `~/CorvinOS` and re-point that tool at it.
- The Windows console boot test in CorvinOS CI had `continue-on-error: true` and never ran (pytest rejected `--timeout`).

## Decision

1. **The attempt record has a phase.** It is written `running` with the step (`start`, `install`, `repair`, `claude`) and a sentence
   that says only what is known if nobody comes back ("did not finish: the IDE window was closed, reloaded or stopped while ...").
   An attempt still `running` whose lock is free was cut off, not failed: it is resumed at the next start without the hourly wait,
   at most `MAX_RESUMES` (3) times in a row. Every end writes over it - success removes it, a failure or an exception (`catch`) names
   its cause and the diagnostics report. JetBrains reads and writes the same fields (`CorvinSetup.AutoState`).
2. **One installation, by a fixed order** (`findInstallations`): the setting; else the checkout the installed `corvinos-serve` runs
   (the uv tool's editable source); else `~/CorvinOS` when it holds a checkout; else the checkout a `corvinos-serve` on PATH belongs
   to (`<checkout>/.venv`); else `~/CorvinOS` for a new installation. Install, repair, Claude Code and the diagnostics use it; the other
   installations are named in the report and left alone. The started `corvinos-serve` stays the first on PATH (the installers put their
   shim there), so tests that place a stand-in on PATH keep it.
3. **Starting on Windows:** first the installer's own autostart task (`schtasks /Run \CorvinOS\CorvinOS-AutoRestart`, when its launcher
   names this port) - the Task Scheduler starts it outside the IDE's job object with the installer's environment; then WMI
   (its PID is kept), a one-shot task, a child of the IDE. Every way tried and its answer is kept (`startTrail`). While the started
   process lives the host waits up to `START_MAX_MINUTES` (10) instead of 3; when it ends the card says so with its last output.
   A console the IDE starts gets `PYTHONUTF8=1`, as the installer's launcher sets it.
4. **Causes, not exit codes.** A failed installer run names its cause from its own output (`installFailureCause`: a Group Policy that
   forbids scripts - said, never worked around -, the network, a full disk, a long path, a lock) and its last lines. A program that is
   not CorvinOS on the console's port is named (process, PID, path) and nothing is started against it. The PowerShell that runs the
   installer is Windows PowerShell when it exists, else `pwsh`.
5. **The diagnostics report** (`setup-diagnostics.txt` in the per-user setup folder) is written on every failed attempt and by the
   command *CorvinOS: Create Setup Diagnostics Report* / the card's *Diagnostics report* button: system, elevation, probe, port owner,
   installations, attempt record, start trail, start / installer / repair output. `redact()` removes the home folder, user and computer
   name, e-mail and IP addresses and anything shaped like a key, token, password or session before it is written.
6. **Claude Code as the repair agent** runs after every failed setup, update or web-interface repair when the CLI is installed and
   signed in - once per cause and hour, not once per hour. It is visible (a notification and the *CorvinOS Setup* output with every
   command it runs and every answer), honours `corvinos.install.claudeFallback`, runs only in the installation of point 2, gets the
   installer / updater / status commands as its only commands (`--permission-mode dontAsk`, editing, web and sub-agent tools
   disallowed, no bypass), is refused when the IDE itself runs elevated, and gets the diagnostics as `<untrusted-diagnostics>` with
   control characters and its closing tag removed. The console decides whether it worked, never its own report.
7. **Proof on real Windows, blocking.** `.github/workflows/ide-chat-windows-setup.yml` runs `tests/fresh/windows-scenarios.mjs` after a
   real `install.ps1` run started by the plugin's own `ChatController`: an install folder with spaces and a second installation, the IDE
   closed while the console starts (a kill-on-close job object, as VS Code runs its extension host), a foreign program on the port,
   `pwsh` only, a Group Policy that forbids scripts, WMI refusing `Win32_Process.Create`. CorvinOS CI runs the `ide-closed` scenario
   against every commit's own `install.ps1` and fails the build when its console does not come up that way.

8. **The setup lock beats** (amendment, 0.6.127): the VS Code holder rewrites `beatAt` every `AUTO_LOCK_BEAT_SECONDS` (20); a lock
   whose beat is older than `AUTO_LOCK_BEAT_STALE_SECONDS` (70) is free whatever its PID answers, and a window that finds the lock held
   looks again by itself (armRecheck). Measured in CorvinOS CI: an IDE closed during a start left a lock whose PID was alive again a
   minute later (Windows reuses PIDs), and the next IDE waited for a setup nobody ran. A lock without a beat (JetBrains) keeps the PID
   rule; JetBrains reads the beat of a VS Code lock.

## Alternatives

- Keep the pre-written sentence and add a `catch`: an IDE reload still reads as a failure and waits an hour. Rejected.
- Prefer the installers' shim over PATH: deterministic, but it escapes a test's stand-in and started real consoles on a developer's
  machine during the unit tests (2026-12-30). Rejected; the install DIRECTORY follows the uv tool, the started binary follows PATH.
- Let the IDE kill or work around what blocks it (a foreign process on the port, an execution policy): not the IDE's call. Rejected.
- Give Claude Code edit rights so it can fix more: an unattended agent reading attacker-controllable log text with write access is
  the risk ADR-0041 already rejected.

## Consequences

Without Claude Code (not installed, signed out, turned off, elevated IDE) the deterministic ladder - start, installer, repair - runs
exactly as before, and the card and report say why Claude Code was skipped. JetBrains shares the attempt record semantics; it has no
diagnostics report, no port-owner check and no Claude Code repair yet (stated gap). A cause outside the installer (a policy, a foreign
program, the network) is named, not fixed.
