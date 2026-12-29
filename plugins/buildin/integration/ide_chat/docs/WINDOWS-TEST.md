# Testing the CorvinOS chat 0.6.0 on a clean Windows machine

This guide is for a tester who starts with a Windows computer that has never seen CorvinOS. It checks that the VS Code extension sets
CorvinOS up by itself, shows what it is doing, and that the chat works afterwards. It takes about 20 minutes (the download and
install are most of it). 0.6.0 adds two-way navigation between code, the knowledge base and tasks, on top of 0.5.6 (the Windows install fix and the
repair work). Three further checks (repair, update of an existing folder, leftovers of an earlier install) follow; they
take about 15 minutes more.

## Before you start

- Windows 10 or 11 (64 bit), a normal user account (no administrator rights are needed).
- VS Code 1.106 or newer (`code --version`).
- git for Windows installed (`git --version`). The automatic setup needs it and says so when it is missing.
- No CorvinOS installed: no `CorvinOS` folder in your user folder, no `.corvin` folder, no `%USERPROFILE%\.config\corvin-voice`
  folder, nothing listening on port 8765 (`netstat -ano | findstr :8765` prints nothing). If any of them is there, do the reset
  below first.
- Internet access to github.com.
- The file `corvinos-chat-0.6.0.vsix` (from `dist/` of the release).

Note: the automatic setup downloads CorvinOS from GitHub `main`. Changes that exist only on a developer's machine are not in it; the
console is the pushed one.

## Install the extension

Either:

```powershell
code --install-extension corvinos-chat-0.6.0.vsix
```

or in VS Code: *Extensions* view, the `...` menu, *Install from VSIX...*, pick the file. Then open an empty window or any folder.

## What should happen in the first minutes

1. The CorvinOS chat opens by itself and shows the **onboarding view**: five steps with their live state: check this computer,
   download, install, start the console, connect the chat. It also shows the time since the setup started and where the installer's
   output is.
2. A terminal named **CorvinOS install** opens and shows the installer working (git clone, then `install.ps1`). The same output is
   kept in a log: `%TEMP%\corvinos-setup-<time>.log` (open it with `explorer %TEMP%`).
3. When the install is done the console starts. The chat's header shows **two small status dots** (no text; hover for the words): the
   first is Claude Code, the second is the CorvinOS console. The console dot turns green only when the console really serves its web
   interface, not merely when it answers a health check. While it is not ready the chat names the state and the reason, with a *Retry*
   button.
4. The onboarding view gives way to the chat.

If Claude Code is not installed or not signed in, the first dot says so and the chat shows what to do; that is a separate step and not
part of the CorvinOS install.

## What to check

- The onboarding view moved through the five steps and none stayed on a spinner without a reason.
- The **CorvinOS console** tab opens (command palette: *CorvinOS: Open the console*) and shows the console's web interface, not an
  error page.
- Both dots are green.
- Send a short message with Voice on. The answer's spoken summary plays **once**.
- Close and reopen VS Code: the chat reconnects without installing again (the extension finds the existing install).
- Set `corvinos.install.auto` to `false` (0.6.3; before: `corvinos.autoInstall`), remove the install (see below), reload: nothing is installed by itself, and the chat offers an
  *Install CorvinOS* button instead.
- No hint anywhere names `scripts/console-deploy.sh`, `journalctl` or another `.sh` script.
- **The install terminal does not end at once with exit code 1** (fixed in 0.5.5, kept in 0.6.0). Before 0.5.5 VS Code replaced
  `${env:ProgramFiles(x86)}` in the install command with an unquoted `C:\Program Files (x86)`, PowerShell stopped on a syntax error
  before its first line and no log was written. Expected now: the **CorvinOS install** terminal shows the clone and `install.ps1`
  working, and `%TEMP%\corvinos-setup-<time>.log` exists. The same holds for the **CorvinOS repair** terminal below, its update step,
  and the download after an uninstall: none of them ends with exit code 1 before its first line.

## Repair: the console answers but its web interface is gone (new in 0.5.6)

This is what an uninstall that ran while the console was running left behind: the console's API answers, `/console/` is "Not Found".

1. With CorvinOS installed and the console running, rename the console's built web interface (it is restored by the repair):
   `Rename-Item $HOME\CorvinOS\core\console\corvin_console\web-next\dist dist.test-away`
2. In VS Code run *CorvinOS: Open the console*, or look at the chat.
3. Expected: the chat and the console tab say "The console answers but its web interface is not available", name the reason
   ("its web interface files are missing ...") and offer **Repair CorvinOS** and **Retry**. Nothing says "ready" or "running". The
   console dot is amber, not green.
4. Press **Repair CorvinOS** and confirm the dialog (title "Repair CorvinOS on this computer?"). A terminal **CorvinOS repair** runs
   `install.ps1 ... -Repair`. The chat shows "Repairing CorvinOS".
5. Expected: when the installer has rebuilt the web interface the chat and the console tab return by themselves (or after *Retry*).
   No second console was started (`netstat -ano | findstr :8765` shows one listener).
6. Clean up: `Remove-Item -Recurse -Force $HOME\CorvinOS\core\console\corvin_console\web-next\dist.test-away`.

## An existing CorvinOS folder is updated first (new in 0.5.6)

1. With CorvinOS installed, note its commit: `git -C $HOME\CorvinOS log -1 --format=%h`.
2. Make it older: `git -C $HOME\CorvinOS fetch --depth 3 origin` then `git -C $HOME\CorvinOS reset --hard HEAD~1`
   (this throws nothing of yours away on a test machine).
3. Press *Repair CorvinOS* (or *Install CorvinOS* with the console stopped). The terminal first says "The CorvinOS folder was brought
   up to date from GitHub (fast-forward)." and the commit is GitHub's again.
4. Make a change of your own (`Add-Content $HOME\CorvinOS\README.md "x"`) and run it again: the terminal says "The CorvinOS folder has
   changes of its own. It is left as it is, and the installer runs on the code that is there." and your change is still there. Undo
   it with `git -C $HOME\CorvinOS checkout -- README.md`.

## Leftovers of an earlier install: "chain_replaced" (new in 0.5.6)

When an earlier CorvinOS was removed only in part (for example its folder deleted by hand), records of its audit chain stay in
`%USERPROFILE%\.config\corvin-voice`. A new install then stops with exit code 3: the console's boot check refuses an audit chain that
does not match them (`chain_replaced`). That check is deliberate and cannot be switched off.

Expected in 0.6.0: after such an install the chat says that leftovers of an earlier CorvinOS installation block the start, and names
the uninstaller:

```powershell
powershell -ExecutionPolicy Bypass -File $HOME\CorvinOS\uninstall.ps1
```

It backs up first and asks before it removes anything. After it, press *Install* again. The extension itself never deletes anything,
never runs the uninstaller and never touches the audit files; check that nothing in `%USERPROFILE%\.config\corvin-voice` changed
before you ran the uninstaller yourself.

## Navigation between code, knowledge base and tasks (new in 0.6.0)

Open any folder with source files and a CorvinOS project. These checks work with the console the automatic setup installs:

- A reference such as `ADR-0001`, `T-0001` or `docs/readme.md:12` in a code file, a Markdown file or a chat answer is a link. Ctrl+click
  (or F12) opens the knowledge-base entry or the file. Hovering shows its title and status.
- Ctrl+T finds a knowledge-base entry by title or id; "CorvinOS: Decision behind this line" (editor context menu) lists the decisions
  named in the commit that last changed the line (needs git).
- Shift+F12 on an id lists the places that name it. A long list says "incomplete" instead of silently cutting.
- Turning the setting `corvinos.kbNavigation` off removes the links, hovers, lenses and the URI handler.

**Known limit of this test round:** the lenses "N decisions constrain this file", the task evidence chips and the "Open in VS Code"
links in the console need a console that has the anchor index endpoint. The automatic setup downloads CorvinOS from GitHub `main`,
and that endpoint is not on `main` yet, so these three things stay absent on a fresh Windows machine. That is expected for this
round, not a failure. Please note whether the links, hover, F12 and Shift+F12 above work.

## Reset between runs (touches nothing else)

1. Uninstall the extension (*Extensions*, the gear, *Uninstall*).
2. Bring the install folder's uninstaller up to date first: an uninstaller from before 2026-12-16 did not stop a running console and
   deleted the web interface under it (the "web interface is gone" state above). `git -C $HOME\CorvinOS pull --ff-only` (or press
   *Repair CorvinOS* once, which updates the folder).
3. Remove CorvinOS from your user profile with its own script from the install folder:

   ```powershell
   cd $HOME\CorvinOS
   .\uninstall.ps1 -DryRun     # shows what would be removed
   .\uninstall.ps1             # stops CorvinOS first, asks, makes a backup zip, then removes
   ```

   The script only touches this user's CorvinOS processes, scheduled tasks, shortcuts and data (including
   `%USERPROFILE%\.config\corvin-voice`, after the backup). Check that nothing listens on port 8765 afterwards
   (`netstat -ano | findstr :8765`); if something does, close it from the Task Manager before the next run.
4. Delete only the install folder: `Remove-Item -Recurse -Force $HOME\CorvinOS`.
5. Delete the setup logs if you want a clean slate: `Remove-Item $env:TEMP\corvinos-setup-*.log`.

Do not delete anything else; VS Code's other extensions and settings are not involved. Never delete or edit the audit files by hand.

## What to send back when it fails

- The setup log: the newest `%TEMP%\corvinos-setup-<time>.log`.
- The text of the onboarding view (select all in the chat, or a screenshot), with the step that failed.
- The output of the installer's own diagnosis, in a PowerShell window:

  ```powershell
  cd $HOME\CorvinOS
  .\install.ps1 -Check        # read-only; exit code 0 healthy, 1 a check failed, 2 the diagnosis could not run
  corvin diagnose install     # if the corvin command exists after the install
  ```

- `code --version`, `git --version`, and your Windows version (`winver`).
- Whether something else already used port 8765 (`netstat -ano | findstr :8765`).
