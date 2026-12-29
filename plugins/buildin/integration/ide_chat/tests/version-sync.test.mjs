import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { syncOnce, KEY_SYNCED, KEY_STARTED, AWAY_LIMIT } = createRequire(import.meta.url)("../vscode/src/versionSync.js");

function setup({ enabled = true, check = { has_update: true }, busy = false, installFails = false, synced, fallbackWorks = true } = {}) {
  const state = new Map(synced ? [[KEY_SYNCED, synced]] : []);
  const calls = [];
  const notices = [];
  const fallbacks = [];
  const world = { check, away: false };
  const client = {
    async _request(method, path) {
      if (world.away) throw new Error("ECONNREFUSED");
      calls.push(`${method} ${path.replace("/v1/console/settings/", "")}`);
      if (path.endsWith("auto-update")) return { enabled };
      if (path.endsWith("update/check")) return world.check;
      if (installFails) throw new Error("409");
      return { success: true };
    },
  };
  const run = () => syncOnce({
    version: "2.0.0", client, isBusy: () => busy, notify: (m) => notices.push(m), log: () => {},
    globalState: { get: (k) => state.get(k), update: async (k, v) => state.set(k, v) },
    fallback: async () => { fallbacks.push(1); return fallbackWorks; },
  });
  return { run, state, calls, notices, fallbacks, world };
}

test("a new version starts the console's updater once and follows it to its end", async () => {
  const s = setup({ synced: "1.0.0" });
  assert.equal(await s.run(), "retry");
  s.world.check = { has_update: false, last_update: { status: "success" } };
  assert.equal(await s.run(), "done");
  assert.equal(s.calls.filter((c) => c === "POST update/install").length, 1);
  assert.equal(s.notices.length, 1);
  assert.equal(s.fallbacks.length, 0);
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

test("a failed or cut-off update goes to Claude Code, and the version stays open while that cannot run", async () => {
  for (const status of ["failed", "interrupted"]) {
    const s = setup();
    await s.run();
    s.world.check = { has_update: true, last_update: { status } };
    assert.equal(await s.run(), "retry", "one reading is not a verdict");
    assert.equal(s.fallbacks.length, 0);
    assert.equal(await s.run(), "done");
    assert.equal(s.fallbacks.length, 1);
    assert.equal(s.calls.filter((c) => c === "POST update/install").length, 1, "never started twice");
  }
  const s = setup({ fallbackWorks: false });
  await s.run();
  s.world.check = { has_update: true, last_update: { status: "failed" } };
  await s.run();
  assert.equal(await s.run(), "retry");
  assert.equal(s.state.get(KEY_SYNCED), undefined);
});

test("cut off by the console's restart, then successful: no Claude Code; a run still going is waited for", async () => {
  const s = setup();
  await s.run();
  for (const check of [{ last_update: { status: "interrupted" } }, { last_update: { status: "running" } },
    { has_update: false, last_update: { status: "success" } }]) {
    s.world.check = check;
    await s.run();
  }
  assert.equal(s.fallbacks.length, 0);
  assert.equal(s.state.get(KEY_SYNCED), "2.0.0");
});

test("a console that does not come back after the update goes to Claude Code; one answer resets the count", async () => {
  const s = setup();
  await s.run();
  s.world.away = true;
  for (let i = 1; i < AWAY_LIMIT; i++) assert.equal(await s.run(), "retry");
  s.world.away = false;
  s.world.check = { running: true };
  await s.run();
  assert.equal(s.state.get(KEY_STARTED).away, 0);
  s.world.away = true;
  for (let i = 1; i < AWAY_LIMIT; i++) await s.run();
  assert.equal(s.fallbacks.length, 0);
  assert.equal(await s.run(), "done");
  assert.equal(s.fallbacks.length, 1);
});

test("a console that was never reached starts no fallback from here (the setup ladder owns that)", async () => {
  const s = setup();
  s.world.away = true;
  for (let i = 0; i < AWAY_LIMIT + 2; i++) assert.equal(await s.run(), "retry");
  assert.equal(s.fallbacks.length, 0);
});
