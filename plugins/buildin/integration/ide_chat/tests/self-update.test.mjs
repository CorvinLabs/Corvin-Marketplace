// The extension keeps itself current (vscode/src/selfUpdate.js): asks the Marketplace, installs in the background, switches when idle.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";

const { SelfUpdater, marketplaceVersion, compareVersions, AWAY_MS } = createRequire(import.meta.url)("../vscode/src/selfUpdate.js");

function setup(over = {}) {
  const done = { installs: [], restarts: 0, offers: [] };
  const world = { enabled: true, latest: "0.7.0", busy: false, focused: false, answer: false, installFails: false, ...over };
  world.time = 1;
  const u = new SelfUpdater({
    now: () => world.time,
    enabled: () => world.enabled, installedVersion: "0.6.0", latestVersion: async () => world.latest,
    install: async (v) => { if (world.installFails) throw new Error("offline"); done.installs.push(v); },
    busy: () => world.busy, focused: () => world.focused, restart: () => { done.restarts++; },
    offer: async (v) => { done.offers.push(v); return world.answer; }, log: () => {},
  });
  return { u, world, done };
}

test("versions compare by number, not by text", () => {
  assert.equal(compareVersions("0.6.9", "0.6.119"), -1);
  assert.equal(compareVersions("0.7.0", "0.6.119"), 1);
  assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
});

test("a newer version is installed once and switched to after the window was away for a while, not at once", async () => {
  const s = setup();
  await s.u.tick();
  await s.u.tick();
  assert.deepEqual(s.done.installs, ["0.7.0"]);
  assert.equal(s.done.restarts, 0);
  s.world.time += AWAY_MS;
  await s.u.trySwitch();
  assert.equal(s.done.restarts, 1);
});

test("nothing is interrupted: busy waits, a focused window is asked once", async () => {
  const s = setup({ busy: true, focused: false });
  await s.u.tick();
  assert.equal(s.done.restarts, 0);
  Object.assign(s.world, { busy: false, focused: true });
  await s.u.trySwitch();
  await s.u.trySwitch();
  assert.deepEqual(s.done.offers, ["0.7.0"]);
  assert.equal(s.done.restarts, 0);
  s.world.focused = false;
  await s.u.trySwitch();
  s.world.time += AWAY_MS;
  await s.u.trySwitch();
  assert.equal(s.done.restarts, 1);
});

test("off, offline, same or older version: nothing is installed; a failed install is tried again", async () => {
  for (const over of [{ enabled: false }, { latest: "" }, { latest: "0.6.0" }, { latest: "0.5.0" }]) {
    const s = setup(over);
    await s.u.tick();
    assert.deepEqual([s.done.installs, s.done.restarts], [[], 0]);
  }
  const s = setup({ installFails: true });
  await s.u.tick();
  assert.equal(s.done.restarts, 0);
  s.world.installFails = false;
  await s.u.tick();
  assert.deepEqual(s.done.installs, ["0.7.0"]);
});

function fakeRequest(body) {
  return (_url, _opts, onResponse) => {
    const req = new EventEmitter();
    req.destroy = () => req.emit("close");
    req.end = () => {
      const res = new EventEmitter();
      res.setEncoding = () => {};
      onResponse(res);
      res.emit("data", body);
      res.emit("end");
    };
    return req;
  };
}

test("the Marketplace answer: pre-releases are skipped, a broken answer is no version", async () => {
  const pre = { key: "Microsoft.VisualStudio.Code.PreRelease", value: "true" };
  const body = JSON.stringify({ results: [{ extensions: [{ versions: [{ version: "0.9.0", properties: [pre] }, { version: "0.8.0" }] }] }] });
  assert.equal(await marketplaceVersion({ request: fakeRequest(body) }), "0.8.0");
  assert.equal(await marketplaceVersion({ request: fakeRequest("<html>") }), "");
});

test("live: the real Marketplace names a version of this extension", { skip: !process.env.CORVIN_LIVE_MARKETPLACE }, async () => {
  assert.match(await marketplaceVersion(), /^\d+\.\d+\.\d+$/);
});
