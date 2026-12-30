# ADR-0041: The extension updates itself; Claude Code is the last step of setup and update

Status: accepted (2026-12-27)

## Context

A release has to reach every installation, and CorvinOS has to be reachable afterwards without a person doing anything. VS Code's
auto-update can be off and never touches a package installed from a file. The start/repair ladder (ADR-0011) ended in a message.

## Decision

1. The extension asks the Marketplace hourly, installs with `workbench.extensions.installExtension` (no version argument, which would
   pin) and restarts the extension host only when nothing runs (chat, setup, recording, debug session, task), by itself only after
   10 minutes in the background: the restart also restarts other extensions, whose work cannot be seen from here. Default on.
2. CorvinOS keeps one updater (`update.sh` / `update.ps1`, started through the console); the extension follows it to its end.
3. When that fails, or start and repair do not bring a console up, `claude -p --safe-mode --setting-sources user --permission-mode dontAsk` runs in the
   checkout with an allow-list: installer, updater, `git status`, status and restart of the console service. Default on, once an
   hour, never in a remote window or on a folder an untrusted workspace could have written. The prompt goes in on stdin; log text is
   marked as data.

## Alternatives

- Claude Code with full permissions: repairs more, but an unattended agent with a shell on every installation is a risk no user was
  asked about, and log text could steer it. Rejected.
- Only VS Code's auto-update: does not reach file installs or switched-off settings.

## Consequences

The fallback can only do what the installer and updater can, plus retry and diagnose; a cause outside them (no git, full disk, a
foreign process on the port) is reported, not fixed. The extension now makes one outbound request (the Marketplace query).

Amended by ADR-0042 (2026-12-30): the fallback runs once per cause and hour, after every failed setup, update or repair; it is shown
line by line in the *CorvinOS Setup* output, gets the setup diagnostics as untrusted data, has editing, web and sub-agent tools
disallowed, is refused when the IDE runs elevated, and works in the installation the IDE resolved (not always `~/CorvinOS`).
