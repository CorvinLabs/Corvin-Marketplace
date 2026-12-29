// The host-side player used when the webview may not start audio (ADR-0016): candidate order, fallback on a missing
// player, and stop. Processes are stand-ins; no audio device is touched.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";

const { Player, commands } = createRequire(import.meta.url)("../vscode/src/player.js");

const fakeSpawn = (exits, seen) => (bin) => {
  seen.push(bin);
  const child = new EventEmitter();
  child.kill = () => child.emit("exit", null);
  const how = exits[bin];
  queueMicrotask(() => {
    if (how === undefined) return child.emit("error", new Error("ENOENT"));
    child.emit("spawn");
    if (how !== "running") child.emit("exit", how);
  });
  return child;
};

test("a missing ffplay falls back to the Windows player; the path is not part of the script", async () => {
  const seen = [];
  const p = new Player({ platform: "win32", spawn: fakeSpawn({ "powershell.exe": 0 }, seen) });
  assert.equal(await p.play(new Uint8Array([1, 2]), "audio/mpeg"), true);
  assert.deepEqual(seen, ["ffplay", "powershell.exe"]);
  assert.doesNotMatch(commands("win32", "mp3", "C:\\x'y\\a.mp3")[1][1].join(" "), /a\.mp3/);
});

test("no player at all says so", async () => {
  const p = new Player({ platform: "linux", spawn: fakeSpawn({}, []) });
  assert.equal(await p.play(new Uint8Array([1]), "audio/wav"), false);
});

test("stop ends the playback without trying the next player", async () => {
  const seen = [];
  const p = new Player({ platform: "darwin", spawn: fakeSpawn({ afplay: "running" }, seen) });
  const done = p.play(new Uint8Array([1]), "audio/mpeg", () => p.stop());
  assert.equal(await done, true);
  assert.deepEqual(seen, ["afplay"]);
});

test("the ffmpeg CorvinOS ships is found when none is installed", async () => {
  const fs = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { bundledFfmpeg } = createRequire(import.meta.url)("../vscode/src/recorder.js");
  const root = fs.mkdtempSync(join(tmpdir(), "corvin-ff-"));
  const none = fs.mkdtempSync(join(tmpdir(), "corvin-ff-home-"));
  const dir = join(root, ".venv", "Lib", "site-packages", "imageio_ffmpeg", "binaries");
  fs.mkdirSync(dir, { recursive: true });
  for (const n of ["README.md", "__init__.py", "ffmpeg-win-x86_64-v7.1.exe"]) fs.writeFileSync(join(dir, n), "x");
  assert.equal(bundledFfmpeg([root], none, {}), join(dir, "ffmpeg-win-x86_64-v7.1.exe"));
  assert.equal(bundledFfmpeg([], none, {}), null);
});

test("findFfmpeg takes the ffmpeg the console names, and only a file that is called ffmpeg", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { findFfmpeg } = createRequire(import.meta.url)("../vscode/src/recorder.js");
  const dir = mkdtempSync(join(tmpdir(), "ff-"));
  const exe = join(dir, "ffmpeg-win-x86_64-v7.1.exe"), other = join(dir, "evil.exe");
  writeFileSync(exe, ""); writeFileSync(other, "");
  const saved = process.env.PATH;
  process.env.PATH = "";
  try {
    assert.equal(findFfmpeg([], exe), exe);
    assert.notEqual(findFfmpeg([], other), other);
    assert.notEqual(findFfmpeg([], join(dir, "ffmpeg-missing")), join(dir, "ffmpeg-missing"));
  } finally { process.env.PATH = saved; rmSync(dir, { recursive: true, force: true }); }
});
