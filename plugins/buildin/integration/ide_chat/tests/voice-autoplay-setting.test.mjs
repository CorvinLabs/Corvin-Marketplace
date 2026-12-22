// The setting that switches the automatic start of the voice summary off is declared, defaults to on, and both hosts hand it to the view.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");

test("VS Code declares corvinos.voice.autoplay (boolean, default on) and the host sends it with every summary", () => {
  const pkg = JSON.parse(read("vscode/package.json"));
  const allProps = Object.assign({}, ...[pkg.contributes.configuration].flat().map((c) => c.properties));
  const s = allProps["corvinos.voice.autoplay"];
  assert.equal(s.type, "boolean");
  assert.equal(s.default, true);
  assert.match(read("vscode/src/extension.js"), /id: job\.id, autoplay: cfg\(\)\.get\("voice\.autoplay"\) !== false/);
});

test("JetBrains has the same setting: a field, a checkbox, and the flag on the audio message", () => {
  const j = (f) => read(`jetbrains/src/main/java/com/corvinlabs/corvinos/chat/${f}`);
  assert.match(j("CorvinSettings.java"), /public boolean voiceAutoplay = true;/);
  const ui = j("CorvinSettingsConfigurable.java");
  for (const re of [/voiceAutoplay = new JBCheckBox/, /voiceAutoplay\.isSelected\(\) != d\.voiceAutoplay/, /d\.voiceAutoplay = voiceAutoplay\.isSelected\(\)/, /voiceAutoplay\.setSelected\(d\.voiceAutoplay\)/]) assert.match(ui, re);
  assert.match(j("SpeakQueue.java"), /o\.addProperty\("autoplay", autoplay\.getAsBoolean\(\)\)/);
  assert.match(j("ChatPanel.java"), /CorvinSettings\.get\(\)\.data\(\)\.voiceOut, \(\) -> CorvinSettings\.get\(\)\.data\(\)\.voiceAutoplay\)/);
});
