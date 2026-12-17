// Imported first by every test that loads a host (VS Code's extension.js with a stubbed vscode module). The hosts' setup code looks for
// corvinos-serve, git and claude on PATH and in the home folder, and the automatic setup (docs/ADR-0011) writes a lock and an attempt
// record into a per-user folder. A test must never find or start the person's real CorvinOS or write into their own folders, so:
//  - the per-user state folder (XDG_STATE_HOME, LOCALAPPDATA), HOME / USERPROFILE and CORVIN_HOME point into a throw-away folder;
//  - every PATH entry that holds a real corvinos-serve is dropped (a test that needs one puts its own stand-in first on PATH).
// Measured 2026-12-17: before this, a Retry test found ~/.local/bin/corvinos-serve and started it against the live installation.
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "corvin-ide-state-"));
const home = join(dir, "home");
mkdirSync(home);
process.env.XDG_STATE_HOME = join(dir, "state");
process.env.LOCALAPPDATA = join(dir, "local");
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.CORVIN_HOME = join(dir, "corvin-home");
const key = process.platform === "win32" ? (Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "Path") : "PATH";
const serve = process.platform === "win32" ? ["corvinos-serve.exe", "corvinos-serve.cmd", "corvinos-serve.bat", "corvinos-serve"] : ["corvinos-serve"];
process.env[key] = String(process.env[key] ?? "").split(delimiter).filter((d) => d && !serve.some((n) => existsSync(join(d, n)))).join(delimiter);
export const STATE_HOME = dir;
