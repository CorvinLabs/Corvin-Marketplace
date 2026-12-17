# ADR-0011 - CorvinOS installs and starts itself with the plugin

Status: accepted (2026-12-17) · plugin `integration/ide_chat` 0.6.3
Supersedes: ADR-0002 (installing CorvinOS from the IDE is one confirmed click, never automatic)
Depends on: ADR-0001 (thin client), ADR-0009 (ready means the web interface serves)

(The number ADR-0006 was asked for; it is taken by the IDE workbench, so this record is the next free one.)

> **Amendment 2026-12-17 (0.6.11) - there is no Retry button; the window tries again by itself until the console is live.**
> The person asked for an installation that runs through without a click. What changed, and what the text below says about Retry no longer holds:
> - **No Retry anywhere.** The card shows states, the reason, "Show the terminal", and - only where the host must not act without a yes (an untrusted
>   folder or project, a remote window, no lock to write) or after its last automatic attempt (`gaveUp`) - one button, **Set CorvinOS up now**
>   (the message `installCorvin`, the old Retry's path). With the automatic setup off: **Install CorvinOS**, or **Set CorvinOS up now** for an
>   installed CorvinOS, and Repair. Still no Start button.
> - **Automatic retries, staggered:** after a failed attempt the window tries again 30 s, 1, 2 and 5 minutes later and then every 10 minutes, up to
>   12 attempts (about an hour and a half); the card says when (`nextAttemptAt`). The hourly limit now binds only a NEW start of the IDE, not the
>   window's own follow-ups (`scheduledRetry`). VS Code: `scheduleAutoRetry`; JetBrains: the same in `ChatPanel` (it had no retry at all before).
> - **It looks again by itself:** while the card shows "offline", every 15 s (`armRecheck`) the window asks whether a console answers now (the
>   autostart, another IDE) and, for what only the person can fix (git installed, a corrected address or folder), asks the setup to look again,
>   silently. "Install git; CorvinOS notices it within half a minute."
> - **Proof:** `tests/fresh/run.sh` runs the real host class on a bare Ubuntu (only git and curl) with nothing pressed and requires a connected chat
>   on a console that serves its web interface and no Retry button in any state of the card; `BLOCK_GITHUB_SECONDS=100` makes the first attempts
>   fail for real and requires the window to carry on by itself. `tests/auto-activation.test.mjs` pins the retries beyond two (positive control: the
>   old limit makes it fail).
> - **Not covered:** Windows and macOS (the plan and sentences are compared with the Java mirror, no run on those systems), and a failure that
>   repeats every time (it stops after the 12th attempt and says so).

## Context

**Conceptual.** A person installs "CorvinOS" from the VS Code Marketplace or the JetBrains Marketplace and expects CorvinOS. Until 0.6.0
they got a chat view with a card: *Install CorvinOS* (a confirmation dialog, then the installer) or *Start CorvinOS*. VS Code already
started or installed CorvinOS by itself since 0.5.1 (`corvinos.autoInstall`), JetBrains never did, and both still showed a Start button.
The operator decided that the plugin sets CorvinOS up by itself in both IDEs: no Start button, no manual install step. ADR-0002's rule
"one confirmed click, never automatic" is replaced.

**Structural.** Neither store runs code when an extension is installed, so "with the plugin" means: the first time the IDE runs the
plugin (VS Code activation at `onStartupFinished`, JetBrains when a project opens). CorvinOS installs only from a clone of its public
repository with its own installer (Corvin-Knowledge ADR-2215), which takes minutes and downloads uv, Python packages and Node.js. Two
IDE windows (or both IDEs) can start at the same moment. A run can fail for reasons the plugin cannot fix (no git, no network, a folder
of the person's own at the install path).

**Implementation.** The install plan (`installPlan`, `setup.mjs` / `CorvinSetup.java`, byte-identical) and the end-of-run decision
(`installEnded`) are mature and stay as they are. What was missing: one decision for both hosts, a guard across windows and IDEs, a limit
for failing runs, a JetBrains trigger, and a card without Start.

## Decision

- **When no console answers, the plugin sets CorvinOS up without a question.** Installed (`corvinos-serve` found): it is started detached
  (`corvinos-serve --no-browser --port <port of the console address>`). Not installed: the existing install plan runs in the visible
  terminal "CorvinOS install" (VS Code) or the Run window (JetBrains) - `git clone --depth 1` + `sh ./install.sh [--with-claude-code]`,
  or `install.ps1 -NoBrowser -Port <n>` on Windows - with the Claude Code CLI when it is missing (Linux/macOS; `install.ps1` cannot
  install it, so the card's readiness check offers it once CorvinOS runs). A start that does not bring the console up moves on to the
  installer (which repairs). Then the host polls `/v1/console/healthz` (and `/console/`, ADR-0009) and connects the chat.
  `install.sh --autostart` is still not passed: on CorvinOS main the flag is parsed and never read (`FORCE_AUTOSTART`), so it would
  promise nothing.
- **One decision for both hosts**, pure and tested: `autoSetupPlan` in `shared/client/setup.mjs`, mirrored by
  `CorvinSetup.autoSetupPlan`; every combination of its facts (3 072 cases), its card sentences (`autoSetupHint`), the per-user folder and
  the folder check are compared byte for byte by `tests/print-plans.mjs` / `PrintPlans` in `jetbrains/test.sh`. Order: console answers →
  nothing; setting off, untrusted workspace / project, remote window → nothing (Retry: the confirmed path of 0.6.0); another run (lock) →
  nothing; failed less than an hour ago → nothing (Retry does not wait); installed → start; git missing → blocked; the install folder
  exists and is no CorvinOS checkout → blocked (never touched); else install.
- **One run at a time, across windows and IDEs:** an exclusive lock file `auto-setup.lock` in a per-user folder (`%LOCALAPPDATA%`,
  `~/Library/Application Support`, `$XDG_STATE_HOME` or `~/.local/state`, then `corvinos-ide`; 0700/0600), with PID and time: stale when
  its process ended or after 60 minutes; given back only by its token. In addition one run per window (`_autoBusy` / `autoBusy`).
- **A limit for failing runs:** the attempt record `auto-setup.json` (`attempts`, `lastAttemptAt`, `lastError`) is written before a run
  starts and removed when a console answers. Within an hour of an attempt that did not succeed no automatic run starts; the card shows
  the reason and **Retry**, which tries at once. "Blocked" (git missing, a foreign folder) counts as an attempt, so its notification
  repeats at most hourly.
- **Never unasked where it should not:** not in a VS Code window in Restricted Mode (`workspace.isTrusted`), not in a remote / dev
  container window (`env.remoteName`), not in an untrusted JetBrains project (`TrustedProjects.isProjectTrusted`) or a remote-development
  backend (`IdeProductMode.isBackend` (0.6.6; before: the internal `AppMode.isRemoteDevHost`, which the Marketplace verifier reports)). There the card says why; Retry takes the confirmed path. The install folder comes only from the
  machine-scoped setting (default `~/CorvinOS`), quoted for the shell; nothing is taken from workspace data.
- **Opt-out:** `corvinos.install.auto` (machine scope, default on; an explicit `corvinos.autoInstall: false` of 0.5.1-0.6.0 still counts
  while the new one is not set) and the JetBrains setting "Set CorvinOS up by itself". Off: the card offers Install CorvinOS (asks first)
  or Retry (starts an installed CorvinOS), as before minus the Start button.
- **Said once:** the first automatic run shows a non-blocking notification - what happens, and the setting that turns it off.
- **The card shows states, not choices.** Checking, downloading, installing, starting, connecting, failed with the reason - and Retry,
  the only setup button (`installCorvin` without `repair`). The Start button and the `startCorvin` message are removed from the webview,
  both hosts and the protocol. Repair stays for the separate state "the console answers but its web interface is gone" (ADR-0009).
- **JetBrains trigger:** `CorvinAutoStart` (`postStartupActivity`) checks the facts when a project opens and shows the CorvinOS tool
  window when there is something to do; the chat panel runs the setup on its first offline state, so the Run window and the onboarding
  view are the same as for a manual install.

## Alternatives considered

- **Keep ADR-0002 (one confirmed click).** The safest with the stores and the least surprising, but the operator's product decision is
  that installing the plugin is installing CorvinOS. Rejected by the operator.
- **Install silently in the background (no terminal).** Fewer windows, but a run of minutes that downloads software must be visible and
  stoppable, and the person needs its output when it fails. Rejected.
- **Install at plugin install time.** Not possible: neither store runs code at install time.
- **A lock in IDE storage only (VS Code `globalState`, as in 0.5.1-0.6.0).** Shared by VS Code windows but not with JetBrains, and it never
  ended when a window crashed before its timeout. Replaced by the file lock with PID staleness.
- **Give up after N attempts (0.5.1: 3 attempts, then 6 hours).** A permanent give-up hides a fixed network; an hourly limit keeps trying
  slowly and Retry is always there. Chosen: at most one automatic attempt per hour.
- **Restart a console that goes away during the session.** Not part of this decision: the automatic setup runs when the IDE (or a JetBrains
  project) starts. A console that stops later is shown on the card with Retry.

## Consequences

- **Store guidelines - the open risk.** The VS Code Marketplace and the JetBrains Marketplace review extensions that download and run
  software. Mitigations, all in this record: nothing runs at install time; nothing runs in untrusted or remote windows; only the official
  installer from the public CorvinOS repository runs, in a visible terminal / Run window; one notification says what happens and how to turn
  it off; a single setting turns it off; at most one automatic attempt per hour; the listing and README say it in their first lines. A
  reviewer can still reject it. Fallback without code changes: ship with the setting's default `false` (the 0.6.0 behaviour minus Start).
- The decision, sentences, folder and lock format are identical in both IDEs by test; the hosts differ only in the trigger and the window
  that shows the output.
- Windows and macOS are covered by the plan/decision parity tests and the scripts' own tests, not by runs on those machines.
- Tests: `tests/auto-setup.test.mjs` (decision, sentences, folder, lock and record on real files, a race of 8 processes, source pins),
  `tests/auto-activation.test.mjs` (VS Code `activate()` with stand-ins for git, the installer and corvinos-serve: install, start, already
  running, setting off, lock held, failed + hourly limit + Retry, untrusted), `jetbrains/test.sh` (`PrintPlans` parity, `AutoSetupE2E`:
  the lock and record shared between the two IDEs), the webview tests (no Start button, Retry only).
