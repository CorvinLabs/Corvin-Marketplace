import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { syncOnce, KEY_SYNCED } = createRequire(import.meta.url)("../vscode/src/versionSync.js");

function setup({ enabled = true, check = { has_update: true }, busy = false, installFails = false, synced } = {}) {
  const state = new Map(synced ? [[KEY_SYNCED, synced]] : []);
  const calls = [];
  const notices = [];
  const client = {
    async _request(method, path) {
      calls.push(`${method} ${path.replace("/v1/console/settings/", "")}`);
      if (path.endsWith("auto-update")) return { enabled };
      if (path.endsWith("update/check")) return check;
      if (installFails) throw new Error("409");
      return { success: true };
    },
  };
  const run = () => syncOnce({
    version: "2.0.0", client, isBusy: () => busy, notify: (m) => notices.push(m), log: () => {},
    globalState: { get: (k) => state.get(k), update: async (k, v) => state.set(k, v) },
  });
  return { run, state, calls, notices };
}

test("a new version starts the console's updater once", async () => {
  const s = setup({ synced: "1.0.0" });
  assert.equal(await s.run(), "done");
  assert.equal(await s.run(), "done");
  assert.equal(s.calls.filter((c) => c === "POST update/install").length, 1);
  assert.equal(s.notices.length, 1);
});

test("the same version asks nothing", async () => {
  const s = setup({ synced: "2.0.0" });
  await s.run();
  assert.deepEqual(s.calls, []);
});

test("auto-update off, or nothing to update: no install", async () => {
  for (const opts of [{ enabled: false }, { check: { has_update: false } }]) {
    const s = setup(opts);
    assert.equal(await s.run(), "done");
    assert.ok(!s.calls.includes("POST update/install"));
    assert.equal(s.state.get(KEY_SYNCED), "2.0.0");
  }
});

test("busy, offline, already running or refused: asked again later", async () => {
  for (const opts of [{ busy: true }, { check: { has_update: false, error: "git fetch failed" } },
    { check: { has_update: true, running: true } }, { installFails: true }]) {
    const s = setup(opts);
    assert.equal(await s.run(), "retry");
    assert.equal(s.state.get(KEY_SYNCED), undefined);
  }
});
