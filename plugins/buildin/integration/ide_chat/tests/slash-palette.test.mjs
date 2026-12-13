// The IDE chat's command list must stay equal to the console's own palette. Runs when a CorvinOS
// checkout sits next to the Corvin-Marketplace checkout (CORVIN_REPO overrides the path).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = process.env.CORVIN_REPO ?? join(here, "..", "..", "..", "..", "..", "..", "CorvinOS");
const palette = join(repo, "core/console/corvin_console/web-next/src/components/chat/SlashCommandPalette.tsx");
await import("../shared/webview/slash.js");
const ours = globalThis.CorvinSlash;

test("local matching and actions", () => {
  assert.equal(ours.localAction("/new"), "newChat");
  assert.equal(ours.localAction("/CANCEL"), "cancel");
  assert.equal(ours.localAction("/new chat please"), null);
  assert.deepEqual(ours.match("/use-engine a").map((c) => c.cmd), ["/use-engine acs"]);
  assert.deepEqual(ours.match("hello"), []);
  assert.deepEqual(ours.match("/x\ny"), []);
});

test("the command list equals the console's palette", { skip: !existsSync(palette) && "no CorvinOS checkout" }, () => {
  const src = readFileSync(palette, "utf8");
  const block = src.slice(src.indexOf("export const SLASH_COMMANDS"), src.indexOf("] as const"));
  const theirs = [...block.matchAll(/cmd:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(theirs.length >= 15, "parsed the console's list");
  assert.deepEqual(ours.COMMANDS.map((c) => c.cmd), theirs);
});
