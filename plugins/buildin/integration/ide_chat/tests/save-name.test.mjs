// The file name offered in the Save dialog of a chat file (VS Code host). The same case list as the JetBrains host
// (tests/save-name.json, jetbrains PlatformFixesE2E), so both IDEs name a saved file alike on every operating system.
import "./sandbox-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const A = createRequire(import.meta.url)(join(root, "vscode/src/attachments.js"));
const { cases } = JSON.parse(readFileSync(join(root, "tests/save-name.json"), "utf8"));

test("saveName follows the shared case list, including Windows' reserved device names and trailing dots", () => {
  assert.equal(typeof A.saveName, "function", "attachments.js exports saveName");
  const wrong = cases.filter(([name, path, want]) => A.saveName(name, path) !== want).map(([name, path, want]) => `${JSON.stringify(name)} ${JSON.stringify(path)} -> ${JSON.stringify(A.saveName(name, path))}, want ${JSON.stringify(want)}`);
  assert.deepEqual(wrong, []);
});

test("saveName keeps the old rules: no path separators or invisible characters, at most 120 characters, never empty", () => {
  assert.equal(A.saveName("x".repeat(130), ""), "x".repeat(120));
  assert.equal(A.saveName("\u00a0 rep\u200bort\u0007.pdf \ufeff", ""), "rep_ort_.pdf _");
  assert.equal(A.saveName("\u2028line", ""), "_line");
  assert.doesNotMatch(A.saveName("a\\b/c:d*e?f\"g<h>i|j", ""), /[\\/:*?"<>|]/);
});

test("the VS Code host saves under that name", () => {
  const src = readFileSync(join(root, "vscode/src/extension.js"), "utf8");
  const body = src.slice(src.indexOf("async saveMedia(p, name)"), src.indexOf("async reveal(prefill)"));
  assert.match(body, /saveName\(name, p\)/, "saveMedia asks saveName for the default name");
});
