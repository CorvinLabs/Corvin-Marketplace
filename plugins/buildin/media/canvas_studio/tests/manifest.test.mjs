// The manifest, the provider and the marketplace index have to agree, or the install route refuses the plugin or the
// sidebar entry never appears.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "plugin.json"), "utf8"));
const yaml = readFileSync(join(root, "plugin.yaml"), "utf8");
const index = JSON.parse(readFileSync(join(root, "../../../../index/plugins.json"), "utf8"));

test("the paint program ships with the plugin", () => {
  assert.ok(existsSync(join(root, "src/canvas-panel.js")));
});

test("manifest, yaml and provider name the same plugin and version", () => {
  const provider = readFileSync(join(root, "provider.py"), "utf8");
  assert.match(yaml, /^plugin_id: canvas_studio$/m);
  assert.match(provider, /plugin_id = "canvas_studio"/);
  for (const text of [yaml, provider]) assert.ok(text.includes(manifest.version));
});

test("the console panel names the page the console ships", () => {
  assert.match(yaml, /component: CanvasStudioPage/);
  assert.match(yaml, /route: canvas-studio/);
});

test("the marketplace index lists the plugin in every section", () => {
  const id = manifest.id;
  assert.ok(index.plugins.some((p) => p.id === id));
  assert.equal(index.by_id[id].version, manifest.version);
  assert.ok(JSON.stringify(index.by_category).includes(id));
  assert.ok(JSON.stringify(index.by_tier).includes(id));
});
