// The Windows-only cmd.exe command line ChatController.spawnServeLogged hands to Win32_Process.Create (Corvin-Knowledge ADR, "on
// Windows the console the IDE starts no longer dies when the IDE window closes" - 0.6.17, follow-up robustness pass). Pure and
// exported precisely so this can be checked without a real cmd.exe: no Windows machine runs this test suite.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const vscodeStub = { workspace: { getConfiguration: () => ({ get: () => "" }) }, env: { language: "en" }, window: { showWarningMessage: async () => undefined }, commands: {}, extensions: {} };
function loadExtension() {
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscodeStub : realLoad.call(this, request, ...rest); };
  try { return require(join(root, "vscode/src/extension.js")); } finally { Module._load = realLoad; }
}
const { winStartCmdline } = loadExtension();

test("a path with spaces (the common case: C:\\Users\\<First Last>\\...) stays one token, quoted", () => {
  const cmd = winStartCmdline("C:\\Users\\Jane Doe\\.corvin\\bin\\corvinos-serve.exe", ["serve", "--port", "8765"], "C:\\Users\\Jane Doe\\AppData\\Local\\Temp\\corvin-start.log");
  assert.equal(cmd,
    'cmd.exe /d /c "set "PYTHONUTF8=1" && ' +
    '"C:\\Users\\Jane Doe\\.corvin\\bin\\corvinos-serve.exe" "serve" "--port" "8765"' +
    ' > "C:\\Users\\Jane Doe\\AppData\\Local\\Temp\\corvin-start.log" 2>&1"');
});

test("more than two quote characters in the tail: cmd.exe's /C rule strips only the outer pair, every inner quote survives", () => {
  const cmd = winStartCmdline("C:\\p\\serve.exe", ["a b"], "C:\\p\\log.txt");
  // cmd.exe's own documented /C behaviour: "exactly two quotes" is the ONLY case where it preserves quoting as literally written;
  // with more than two (always true here: one pair per token plus the outer pair) it strips just the first and last quote
  // character of the whole tail and leaves every other quote alone - which is exactly the shape asserted below.
  const stripped = cmd.replace(/^cmd\.exe \/d \/c "set "PYTHONUTF8=1" && /, "").replace(/"$/, "");
  assert.equal(stripped, '"C:\\p\\serve.exe" "a b" > "C:\\p\\log.txt" 2>&1');
  assert.equal((cmd.match(/"/g) || []).length, 2 /* outer */ + 2 /* set "PYTHONUTF8=1" */ + 2 /* serve */ + 2 /* one arg */ + 2 /* log */, "more than two quotes in the tail, every time");
});

test("a literal double quote in an input is dropped, never lets an argument escape its own quoting", () => {
  const cmd = winStartCmdline('C:\\p\\se"rve.exe', ['a"rg'], 'C:\\p\\lo"g.txt');
  assert.doesNotMatch(cmd, /serve\.exe" "a"rg|se"rve/, "a quote inside a token never splits it into two tokens");
  assert.equal(cmd, 'cmd.exe /d /c "set "PYTHONUTF8=1" && "C:\\p\\serve.exe" "arg" > "C:\\p\\log.txt" 2>&1"');
});

test("no arguments and an empty logPath still produce a syntactically closed, quoted command", () => {
  const cmd = winStartCmdline("serve", [], "");
  assert.equal(cmd, 'cmd.exe /d /c "set "PYTHONUTF8=1" && "serve"  > "" 2>&1"');
  assert.equal((cmd.match(/"/g) || []).length % 2, 0, "every quote is paired");
});
