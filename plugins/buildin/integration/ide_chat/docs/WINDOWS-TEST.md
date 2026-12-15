# Testing the CorvinOS chat 0.5.4 on a clean Windows machine

This guide is for a tester who starts with a Windows computer that has never seen CorvinOS. It checks that the VS Code extension sets
CorvinOS up by itself, shows what it is doing, and that the chat works afterwards. It takes about 20 minutes (the download and
install are most of it).

## Before you start

- Windows 10 or 11 (64 bit), a normal user account (no administrator rights are needed).
- VS Code 1.106 or newer (`code --version`).
- git for Windows installed (`git --version`). The automatic setup needs it and says so when it is missing.
- No CorvinOS installed: no `CorvinOS` folder in your user folder, no `.corvin` folder, nothing listening on port 8765
  (`netstat -ano | findstr :8765` prints nothing).
- Internet access to github.com.
- The file `corvinos-chat-0.5.4.vsix` (from `dist/` of the release).

Note: the automatic setup downloads CorvinOS from GitHub `main`. That `main` does not yet contain the changes that exist only on the
developer's machine (the single voice owner per turn, and the autostart changes). So on this test the console is the pushed one: the
chat's own voice plays once, but a console tab open on the same chat can still speak the same answer a second time. That is expected
and is not a failure of this test.

## Install the extension

Either:

```powershell
code --install-extension corvinos-chat-0.5.4.vsix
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
- Set `corvinos.autoInstall` to `false`, remove the install (see below), reload: nothing is installed by itself, and the chat offers an
  *Install CorvinOS* button instead.

## Reset between runs (touches nothing else)

1. Uninstall the extension (*Extensions*, the gear, *Uninstall*).
2. Remove CorvinOS from your user profile with its own script from the install folder:

   ```powershell
   cd $HOME\CorvinOS
   .\uninstall.ps1 -DryRun     # shows what would be removed
   .\uninstall.ps1             # asks, makes a backup zip first, then removes
   ```

   The script only touches this user's CorvinOS processes, scheduled tasks, shortcuts and data.
3. Delete only the install folder: `Remove-Item -Recurse -Force $HOME\CorvinOS`.
4. Delete the setup logs if you want a clean slate: `Remove-Item $env:TEMP\corvinos-setup-*.log`.

Do not delete anything else; VS Code's other extensions and settings are not involved.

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
