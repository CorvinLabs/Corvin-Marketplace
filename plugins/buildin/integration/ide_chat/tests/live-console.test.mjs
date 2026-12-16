// The live tests never reach a console on their own (review 2026-12-16 round 8): tests/live-console.cjs decides which console a live test
// may use, and every live test (tests/e2e-live-*.test.mjs, tests/e2e-slash-commands.test.mjs, vscode/test/run.js for the chat suite) asks it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import lc from "./live-console.cjs";

const here = dirname(fileURLToPath(import.meta.url));
// a child test run of its own (not a subtest of this runner: NODE_TEST_CONTEXT would switch it to the runner's binary protocol)
const { NODE_TEST_CONTEXT: _ctx, ...baseEnv } = process.env;
const runTests = (file, env) => spawnSync(process.execPath, ["--test", "--test-reporter=tap", join(here, file)], { env, encoding: "utf8", timeout: 60000 });

test("a live test runs only against a console CORVIN_URL names, and refuses 8765 without the opt-in", () => {
  const t = lc.liveConsoleTarget;
  assert.equal(t({}).base, null);
  assert.match(t({}).skip, /set CORVIN_URL/);
  assert.equal(t({}).refused, null, "no CORVIN_URL: skipped, not failed");
  assert.equal(t({ CORVIN_URL: "http://127.0.0.1:8742/" }).base, "http://127.0.0.1:8742");
  for (const url of ["http://127.0.0.1:8765", "http://localhost:8765/", "http://[::1]:8765", "http://my-host:8765/console"]) {
    const r = t({ CORVIN_URL: url });
    assert.equal(r.base, null, url);
    assert.match(r.refused, /port 8765, the operator's own console/, url);
    assert.equal(t({ CORVIN_URL: url, CORVIN_E2E_ALLOW_LIVE_CONSOLE: "1" }).base, url.replace(/\/+$/, ""), `${url} with the opt-in`);
    assert.equal(t({ CORVIN_URL: url, CORVIN_E2E_ALLOW_LIVE_CONSOLE: "yes" }).base, null, "only the exact opt-in value");
  }
  assert.match(t({ CORVIN_URL: "not a url" }).refused, /not a URL/);
  assert.match(t({ CORVIN_URL: "file:///etc/passwd" }).refused, /not http/);
});

test("no live test keeps its own default console", () => {
  const files = readdirSync(here).filter((f) => /^e2e-(live-.*|slash-commands)\.test\.mjs$/.test(f));
  assert.ok(files.length >= 4, files.join(", "));
  for (const f of files) {
    const s = readFileSync(join(here, f), "utf8");
    assert.ok(!/8765/.test(s.replace(/^\/\/.*$/gm, "")), `${f} names port 8765 outside a comment`);
    assert.match(s, /liveConsoleTarget\(\)/, `${f} asks tests/live-console.cjs`);
  }
  assert.ok(!/8765/.test(readFileSync(join(here, "..", "vscode", "test", "suite.js"), "utf8").replace(/^\s*\/\/.*$/gm, "")), "suite.js keeps no default");
});

test("each live test, run with CORVIN_URL on 8765, fails with the refusal and creates nothing; without CORVIN_URL it skips", () => {
  for (const f of ["e2e-live-console.test.mjs", "e2e-live-attachments.test.mjs", "e2e-slash-commands.test.mjs"]) {
    const r = runTests(f, { ...baseEnv, CORVIN_URL: "http://127.0.0.1:8765", CORVIN_E2E_ALLOW_LIVE_CONSOLE: "" });
    assert.notEqual(r.status, 0, `${f} on 8765 must fail`);
    assert.match(r.stdout + r.stderr, /the operator's own console/, f);
    assert.match(r.stdout, /# pass 0/, `${f}: nothing but the refusal ran`);
    const { CORVIN_URL: _u, ...noUrl } = baseEnv;
    const s = runTests(f, noUrl);
    assert.equal(s.status, 0, `${f} without CORVIN_URL: ${s.stdout.slice(-400)}`);
    assert.match(s.stdout, /# skipped [1-9]/, `${f} skipped`);
    assert.match(s.stdout, /# fail 0/, f);
  }
  const run = spawnSync(process.execPath, [join(here, "..", "vscode", "test", "run.js")], { env: { ...baseEnv, CORVIN_URL: "http://127.0.0.1:8765", CORVIN_E2E_SUITE: "", VSCODE_BIN: "/nonexistent" }, encoding: "utf8", timeout: 60000 });
  assert.equal(run.status, 2, `run.js refuses the chat suite on 8765: ${run.stderr}`);
  assert.match(run.stderr, /the operator's own console/);
});
