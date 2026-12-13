// The VS Code recorder with a fake recorder binary on PATH (no microphone is touched).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const skip = process.platform !== "linux" && "fake recorder is a POSIX script";

function fakeBin() {
  const dir = mkdtempSync(join(tmpdir(), "fake-rec-"));
  const script = join(dir, "arecord");
  // Writes a WAV-sized file to the path given last, then waits until stopped.
  writeFileSync(script, '#!/bin/sh\nfor a; do f="$a"; done\nhead -c 40000 /dev/zero > "$f"\ntrap "exit 0" INT TERM\nwhile :; do sleep 0.1; done\n');
  chmodSync(script, 0o755);
  return dir;
}

test("a second start while the first is still starting is refused", { skip }, async () => {
  const bin = fakeBin();
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  const { Recorder } = require("../vscode/src/recorder.js");
  const r = new Recorder();
  try {
    const first = r.start({ maxSeconds: 30 });
    assert.equal(r.active, true, "busy from the first moment");
    await assert.rejects(r.start({ maxSeconds: 30 }), /Already recording/);
    await first;
    const dir = r.dir;
    const { data, mime } = await r.stop();
    assert.equal(mime, "audio/wav");
    assert.ok(data.length >= 2000);
    assert.equal(r.active, false);
    assert.equal(existsSync(dir), false, "temp directory removed");
  } finally {
    r.dispose();
    process.env.PATH = oldPath;
    rmSync(bin, { recursive: true, force: true });
  }
});

test("stop or close during recorder detection never starts the microphone", { skip }, async () => {
  const bin = fakeBin();
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  const { Recorder } = require("../vscode/src/recorder.js");
  try {
    for (const how of ["cancelStart", "dispose"]) {
      const r = new Recorder();
      const p = r.start({ maxSeconds: 30 });
      assert.equal(r.starting, true);
      r[how]();
      await assert.rejects(p, /cancelled/);
      assert.equal(r.proc, null, `no process after ${how}`);
      assert.equal(r.active, false);
    }
  } finally {
    process.env.PATH = oldPath;
    rmSync(bin, { recursive: true, force: true });
  }
});

test("a stop right after the start is no error and returns the clip", { skip }, async () => {
  const bin = fakeBin();
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  const { Recorder } = require("../vscode/src/recorder.js");
  const r = new Recorder();
  try {
    const started = r.start({ maxSeconds: 30 });
    await new Promise((res) => setTimeout(res, 150));
    const { data } = await r.stop();
    assert.ok(data.length >= 2000);
    await started; // must not reject with "could not start"
    assert.equal(r.active, false);
  } finally {
    r.dispose();
    process.env.PATH = oldPath;
    rmSync(bin, { recursive: true, force: true });
  }
});
