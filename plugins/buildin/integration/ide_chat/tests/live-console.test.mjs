// The live tests never reach a console on their own (review 2026-12-16 rounds 8 and 9): tests/live-console.cjs decides which console a
// live test may use (ClientE2E.liveConsoleRefusal in Java, held to the same tests/live-console-cases.json), and EVERY test file that reads
// CORVIN_URL or creates chats asks it - or is listed below with the reason it cannot reach a real console. A new file that does neither
// fails here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import lc from "./live-console.cjs";

const here = dirname(fileURLToPath(import.meta.url));
const plugin = join(here, "..");
// a child test run of its own (not a subtest of this runner: NODE_TEST_CONTEXT would switch it to the runner's binary protocol)
const { NODE_TEST_CONTEXT: _ctx, ...baseEnv } = process.env;
const runTests = (file, env) => spawnSync(process.execPath, ["--test", "--test-reporter=tap", join(here, file)], { env, encoding: "utf8", timeout: 120000 });

test("a live test runs only against a console CORVIN_URL names, and refuses port 8765 in every form without the opt-in", () => {
  const t = lc.liveConsoleTarget;
  assert.equal(t({}).base, null);
  assert.match(t({}).skip, /set CORVIN_URL/);
  assert.equal(t({}).refused, null, "no CORVIN_URL: skipped, not failed");
  assert.equal(t({ CORVIN_URL: "http://127.0.0.1:8742/" }).base, "http://127.0.0.1:8742");
  assert.equal(t({ CORVIN_URL: "http://127.0.0.1:8742/console/" }).base, "http://127.0.0.1:8742", "a path never changes the console used");
  const { cases } = JSON.parse(readFileSync(join(here, "live-console-cases.json"), "utf8"));
  assert.ok(cases.length >= 15);
  for (const c of cases) {
    const r = t({ CORVIN_URL: c.url, CORVIN_E2E_ALLOW_LIVE_CONSOLE: c.optIn });
    assert.equal(!!r.refused, c.refused, `${JSON.stringify(c)}: ${r.refused || r.base}`);
    if (c.refused && /:8765\b/.test(c.url)) assert.match(r.refused, /port 8765, the operator's own console/, c.url);
  }
});

// every file a test run executes or starts: Node tests and helpers, the VS Code suites and harnesses, the Java tests and the IDE harness
function testFiles() {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (n === "node_modules" || n === "fixtures") continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(mjs|cjs|js|java|sh)$/.test(n)) out.push(p);
    }
  };
  for (const d of ["tests", "vscode/test", "jetbrains/test", "jetbrains/src/test", "jetbrains/test.sh"].map((x) => join(plugin, x))) {
    try { if (statSync(d).isDirectory()) walk(d); else out.push(d); } catch { /* absent */ }
  }
  return out;
}
const READS_URL = /\benv\.CORVIN_URL\b|process\.env\[["']CORVIN_URL["']\]|getenv\(\s*"CORVIN_URL"|getenv\(\)\.getOrDefault\(\s*"CORVIN_URL"|\$\{?CORVIN_URL/;
const CREATES = /\.createSession\(|new ChatConnection\(|\.createChat\(/;
const GATED = /liveConsoleTarget\(\)|liveConsoleRefusal\(/;
// files that read CORVIN_URL or call a session API without the gate, each with the evidence that it cannot reach a real console
const EXEMPT = {
  "tests/live-console.cjs": [/function liveConsoleTarget/, "the gate itself"],
  "tests/host-attachments-tasks.test.mjs": [/createSession: async \(title\) =>/, "a stand-in client object, no console"],
  "tests/ide-control.test.mjs": [/openSocket: \(_sid, h\)/, "a stand-in client object with a fake socket, no console"],
  "tests/setup-sequence.test.mjs": [/createServer\(/, "a fake console on an ephemeral port (node:http)"],
  "vscode/test/suite.js": [/assert\.ok\(base, "CORVIN_URL names the console/, "started only by run.js, which asks liveConsoleTarget()"],
  "vscode/test/surface-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=surface), which asks liveConsoleTarget()"],
  "vscode/test/element-control-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=element-control), which asks liveConsoleTarget()"],
  "vscode/test/console-control-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=console-control), which asks liveConsoleTarget()"],
  "vscode/test/console-look-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=console-look), which asks liveConsoleTarget()"],
  "vscode/test/windows-groups-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=windows-groups), which asks liveConsoleTarget()"],
  "vscode/test/console-restart-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=console-restart), which asks liveConsoleTarget()"],
  "vscode/test/console-panels-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=console-panels), which asks liveConsoleTarget()"],
  "vscode/test/autonomy-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=autonomy), which asks liveConsoleTarget()"],
  "vscode/test/embedded-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=embedded), which asks liveConsoleTarget()"],
  "vscode/test/layout-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL && process\.env\.CORVIN_E2E_PROFILE_DIR, "CORVIN_URL and CORVIN_E2E_PROFILE_DIR are set/, "started only by run.js (CORVIN_E2E_SUITE=layout), which asks liveConsoleTarget()"],
  "vscode/test/chat-windows-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=chat-windows), which asks liveConsoleTarget()"],
  "vscode/test/own-window-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=own-window), which asks liveConsoleTarget()"],
  "vscode/test/windows-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=windows), which asks liveConsoleTarget()"],
  "vscode/test/upgrade-place-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=upgrade-place), which asks liveConsoleTarget()"],
  "vscode/test/layout-diag-suite.js":[/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=layout-diag), which asks liveConsoleTarget()"],
  "vscode/test/running-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL && home && claude, "CORVIN_URL, CORVIN_E2E_HOME/, "started only by run.js (CORVIN_E2E_SUITE=running), which asks liveConsoleTarget()"],
  "vscode/test/reclick-suite.js":[/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=reclick), which asks liveConsoleTarget()"],
  "vscode/test/console-workspace-suite.js":[/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=console-workspace), which asks liveConsoleTarget()"],
  "vscode/test/sidebar-suite.js":[/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=sidebar), which asks liveConsoleTarget()"],
  "vscode/test/side-chat-suite.js":[/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=side-chat), which asks liveConsoleTarget()"],
  "vscode/test/surface-multi-suite.js": [/assert\.ok\(process\.env\.CORVIN_URL, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=surface-multi), which asks liveConsoleTarget()"],
  "vscode/test/sketch-suite.js": [/assert\.ok\(base, "CORVIN_URL names the console/, "started only by run.js (CORVIN_E2E_SUITE=sketch), which asks liveConsoleTarget()"],
  "vscode/test/nav-suite.js": [/process\.env\.CORVIN_URL\}: projects/, "started only by nav-e2e.sh against the console it starts itself; reads the URL for a log line"],
  "vscode/test/nav-e2e.sh": [/if \[ "\$URL" != "http:\/\/127\.0\.0\.1:\$PORT" \]/, "starts its own console; any other URL and port 8765 are refused (exit 2, self-checked)"],
  "jetbrains/test/ide-e2e.sh": [/if \[ "\$URL" != "http:\/\/127\.0\.0\.1:\$PORT" \]/, "starts its own console; any other URL and port 8765 are refused (exit 2, self-checked)"],
  "jetbrains/src/test/java/com/corvinlabs/corvinos/chat/HttpErrorsE2E.java": [/HttpServer\.create\(/, "a fake console (the JDK's HttpServer) on an ephemeral port"],
};

test("every test file that reads CORVIN_URL or creates chats asks the gate, or says why it cannot reach a real console", () => {
  const files = testFiles();
  assert.ok(files.length > 40, `the walk found the test files (${files.length})`);
  const seen = new Set();
  const bad = [];
  for (const f of files) {
    const rel = relative(plugin, f).split("\\").join("/");
    const s = readFileSync(f, "utf8");
    if (!READS_URL.test(s) && !CREATES.test(s) && !GATED.test(s)) continue;
    seen.add(rel);
    if (EXEMPT[rel]) {
      if (!EXEMPT[rel][0].test(s)) bad.push(`${rel}: exempt (${EXEMPT[rel][1]}) but its evidence is gone`);
      continue;
    }
    if (!GATED.test(s)) bad.push(`${rel}: reads CORVIN_URL or creates chats without tests/live-console.cjs / ClientE2E.liveConsoleRefusal`);
    if (/CORVIN_URL\s*(\?\?|\|\|)\s*["'`]http/.test(s)) bad.push(`${rel}: falls back to a console of its own when CORVIN_URL is unset`);
  }
  for (const k of Object.keys(EXEMPT)) if (!seen.has(k)) bad.push(`${k}: listed as exempt but no longer reads CORVIN_URL or creates chats - remove it`);
  assert.deepEqual(bad, []);
  for (const must of ["tests/e2e-live-console.test.mjs", "tests/e2e-live-attachments.test.mjs", "tests/e2e-live-project.test.mjs", "tests/e2e-slash-commands.test.mjs",
    "tests/e2e-voice-single-owner.test.mjs", "tests/console-theme.test.mjs", "tests/console-proxy.test.mjs", "vscode/test/run.js",
    "jetbrains/src/test/java/com/corvinlabs/corvinos/chat/ClientE2E.java"]) assert.ok(seen.has(must), `${must} is among the files checked`);
  // Java: the gate runs before the first client is made
  const j = readFileSync(join(plugin, "jetbrains/src/test/java/com/corvinlabs/corvinos/chat/ClientE2E.java"), "utf8");
  const main = j.slice(j.indexOf("public static void main("));
  assert.ok(main.indexOf("liveConsoleRefusal(") > 0 && main.indexOf("liveConsoleRefusal(") < main.indexOf("new CorvinClient(base)"), "ClientE2E refuses before it connects");
  assert.ok(!/matches\("\.\*:8765/.test(j), "no suffix pattern decides it any more");
});

test("each live test, run with CORVIN_URL on 8765 (with a path too), fails with the refusal before it touches the console; without CORVIN_URL it skips", () => {
  const live = ["e2e-live-console.test.mjs", "e2e-live-attachments.test.mjs", "e2e-slash-commands.test.mjs"];
  for (const f of [...live, "e2e-voice-single-owner.test.mjs", "console-theme.test.mjs", "console-proxy.test.mjs"]) {
    for (const url of ["http://127.0.0.1:8765", "http://127.0.0.1:8765/console/"]) {
      const r = runTests(f, { ...baseEnv, CORVIN_URL: url, CORVIN_E2E_ALLOW_LIVE_CONSOLE: "" });
      assert.notEqual(r.status, 0, `${f} on ${url} must fail`);
      assert.match(r.stdout + r.stderr, /the operator's own console/, `${f} ${url}`);
      assert.match(r.stdout, /# fail 1\b/, `${f} ${url}: only the refusal fails`);
      if (live.includes(f)) assert.match(r.stdout, /# pass 0\b/, `${f} ${url}: nothing but the refusal ran`);
    }
    const { CORVIN_URL: _u, ...noUrl } = baseEnv;
    const s = runTests(f, noUrl);
    assert.equal(s.status, 0, `${f} without CORVIN_URL: ${s.stdout.slice(-400)}`);
    assert.match(s.stdout, /# skipped [1-9]/, `${f} skipped its live part`);
    assert.match(s.stdout, /# fail 0/, f);
  }
  for (const url of ["http://127.0.0.1:8765", "http://localhost:8765/console/"]) {
    const run = spawnSync(process.execPath, [join(plugin, "vscode", "test", "run.js")], { env: { ...baseEnv, CORVIN_URL: url, CORVIN_E2E_SUITE: "", VSCODE_BIN: "/nonexistent" }, encoding: "utf8", timeout: 60000 });
    assert.equal(run.status, 2, `run.js refuses the chat suite on ${url}: ${run.stderr}`);
    assert.match(run.stderr, /the operator's own console/);
  }
});
