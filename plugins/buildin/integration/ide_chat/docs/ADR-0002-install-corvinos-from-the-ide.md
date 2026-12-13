# ADR-0002 — Installing CorvinOS from the IDE is one confirmed click, never automatic

**Status:** accepted (2026-12-13) · plugin `integration/ide_chat`

## Context

The operator asked that installing the IDE plugin from the VS Code or JetBrains marketplace also
installs CorvinOS. Neither store runs code at install time, and both reject extensions that install
other software unasked. CorvinOS installs only from a clone of its public repository (ADR-2215 in
Corvin-Knowledge): `git clone … && ./install.sh` (Linux/macOS) or `install.ps1` (Windows).

## Decision

- When no console answers, the chat view shows a setup card: **Install CorvinOS** (no
  `corvinos-serve` found) or **Start CorvinOS** (found, not running), plus **Retry**.
- Install asks first (modal dialog naming the directory, the downloads, the console port and, when
  the Claude Code CLI is missing, an option to install it too), then runs the official installer in a
  visible terminal (VS Code) or Run tool window (JetBrains): `git clone --depth 1 <repo> <dir>`
  unless `<dir>` already is a checkout, then `./install.sh --autostart [--with-claude-code]` or
  `install.ps1 [-NoClaudeCode]`. A directory that exists but is no checkout is refused.
- The directory comes from a machine-scoped setting (default `~/CorvinOS`) and is quoted for the
  shell; the command is never assembled from workspace data.
- Start runs `corvinos-serve --no-browser` detached. Both poll `/v1/console/healthz` and connect.

## Consequences

The user sees and approves every step; nothing runs at plugin install time. A store reviewer finds no
hidden installer. The installer itself (its pins and checks) stays the single source of truth.
