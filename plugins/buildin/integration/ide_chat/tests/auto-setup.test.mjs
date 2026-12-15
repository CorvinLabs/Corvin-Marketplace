// The decision behind corvinos.autoInstall: what the extension does on its own when it starts and no console answers.
import test from "node:test";
import assert from "node:assert/strict";
import { autoSetupPlan, AUTO_SETUP_MAX_ATTEMPTS, AUTO_SETUP_RETRY_HOURS } from "../vscode/lib/setup.mjs";

const NOW = 1_800_000_000_000;
const base = { serve: null, git: "/usr/bin/git", now: NOW };

test("nothing installed: install", () => assert.deepEqual(autoSetupPlan(base), { action: "install", reason: "not-installed" }));
test("installed, not running: start first", () => assert.equal(autoSetupPlan({ ...base, serve: "/x/corvinos-serve" }).action, "start"));
test("a running console: nothing to do (a second activation starts nothing)", () => assert.equal(autoSetupPlan({ ...base, consoleUp: true }).reason, "running"));
test("the setting off, an untrusted workspace and a remote window each do nothing", () => {
  assert.equal(autoSetupPlan({ ...base, enabled: false }).reason, "disabled");
  assert.equal(autoSetupPlan({ ...base, trusted: false }).reason, "untrusted-workspace");
  assert.equal(autoSetupPlan({ ...base, remote: true }).reason, "remote-window");
});
test("no git: blocked, said out loud", () => assert.deepEqual(autoSetupPlan({ ...base, git: null }), { action: "blocked", reason: "git-missing" }));
test("an attempt a few seconds ago is still running: no second one", () =>
  assert.equal(autoSetupPlan({ ...base, state: { attempts: 1, lastAttemptAt: NOW - 5_000 } }).reason, "attempt-in-progress"));
test("after the maximum of attempts it waits, then tries again", () => {
  const h = 3_600_000;
  assert.equal(autoSetupPlan({ ...base, state: { attempts: AUTO_SETUP_MAX_ATTEMPTS, lastAttemptAt: NOW - h } }).reason, "gave-up-for-now");
  assert.equal(autoSetupPlan({ ...base, state: { attempts: AUTO_SETUP_MAX_ATTEMPTS, lastAttemptAt: NOW - (AUTO_SETUP_RETRY_HOURS + 1) * h } }).action, "install");
});
test("a start that did not help moves on to the installer", () =>
  assert.deepEqual(autoSetupPlan({ ...base, serve: "/x/corvinos-serve", triedInstall: true }).action, "install"));
