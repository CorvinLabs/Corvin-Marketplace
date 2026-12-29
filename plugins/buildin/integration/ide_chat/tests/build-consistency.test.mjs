// scripts/build.mjs copies shared/webview/settings.html.tpl to vscode/media/settings.html verbatim (no {{...}} substitution,
// unlike chat.html/decision.html/surface.html/sideChat.html) - the .tpl exists ONLY because editing vscode/media/*.html in place
// vanishes (see build.mjs's own comment). Editing the built file instead of the .tpl (as happened once, T-0671/0.6.79) means the
// next `node scripts/build.mjs` - run, per README, "after every change under shared/" - silently discards the edit.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("settings.html.tpl is the single source of truth: a build never changes vscode/media/settings.html", () => {
  const before = readFileSync(join(root, "vscode/media/settings.html"), "utf8");
  const r = spawnSync(process.execPath, [join(root, "scripts/build.mjs")], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const after = readFileSync(join(root, "vscode/media/settings.html"), "utf8");
  assert.equal(after, readFileSync(join(root, "shared/webview/settings.html.tpl"), "utf8"), "built file must equal its .tpl source");
  assert.equal(after, before, "a build must not change vscode/media/settings.html - edit shared/webview/settings.html.tpl instead");
});
