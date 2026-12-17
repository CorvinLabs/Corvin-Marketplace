# ADR-0013 - In Restricted Mode the setup runs what the workspace did not supply

Status: accepted (2026-12-17) · plugin `integration/ide_chat` 0.6.5
Depends on: ADR-0011 (CorvinOS installs and starts itself with the plugin)
Amends: ADR-0011 ("never in Restricted Mode")

## Context

**Conceptual.** VS Code's Workspace Trust protects a person from CODE THAT COMES FROM THE OPEN FOLDER (tasks, debug configurations, workspace settings that
name programs, extensions that run what a repository ships). For an extension that declares `untrustedWorkspaces.supported: "limited"` VS Code leaves the
rest to the extension: it does not block child processes, terminals or the network; it ignores workspace values only for the settings listed in
`restrictedConfigurations`, and it blocks tasks and debugging.

**Structural.** ADR-0011 made the setup automatic and, to be safe, never ran it in an untrusted workspace. On a fresh VS Code the folder is untrusted at the
moment the extension starts, so the setup did not run, and the person met a Retry button after the install: "installed, but its console is not running".
Nothing the setup runs comes from the folder: the installed `corvinos-serve`, the installer of the CorvinOS checkout (origin checked, address fixed in the
extension) and `git`; the settings that choose where they are (`corvinos.consoleUrl`, `corvinos.install.directory`, `corvinos.install.auto`) are
machine-scoped, which a folder cannot set.

**Implementation.** `autoSetupPlan({ trusted, workspaceOverlap, ... })`; `workspaceOverlap({ folders, paths, realpath })` compares real paths.

## Decision

1. **The trust flag is read, never changed.** The extension asks `vscode.workspace.isTrusted`, never sets trust, never asks VS Code to, and does not
   change a setting to avoid the question.
2. **An untrusted workspace is decided like a trusted one when nothing that would run lies inside an opened folder.** Paths that count: the install folder,
   the `corvinos-serve` binary, `git`. Inside = the same folder or below it (an opened folder INSIDE the install folder does not count: what runs is not in
   what was opened). Real paths; Windows without regard to case or separator style.
3. **When something does lie inside an opened folder, nothing runs, the card names the path, and trusting the workspace runs the setup at once**
   (`onDidGrantWorkspaceTrust`); a press on Retry still asks first.
4. **The strict behaviour stays the default of the pure function** (`workspaceOverlap` = true), so the Java mirror and every enumerated case are unchanged;
   only the VS Code host passes the checked fact.
5. **The declaration says it**: the Workspace Trust capability text names what still runs in Restricted Mode and the one exception, and the three settings are
   listed under `restrictedConfigurations`.

## Consequences

- A fresh install reaches a running console without a button, in a trusted or an untrusted window.
- The remaining limit is narrow and visible: a developer who opens the CorvinOS source folder (or a folder that contains the install) in an untrusted window
  has to trust it once.
- Rejected: ignoring `isTrusted` altogether (then a folder that ships its own `corvinos-serve` or install folder would be run), and always asking (the Retry
  the person complained about).
- Not covered: a malicious extension or a hostile user-level `PATH` - Workspace Trust does not claim to stop them either.
