// The VS Code Marketplace listing: what the first screen says, which pictures it shows, and the claims it may not make.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const RAW = "https://raw.githubusercontent.com/CorvinLabs/Corvin-Marketplace/main/plugins/buildin/integration/ide_chat/";

test("a savings percentage is only ever stated as up to and as a measurement of our own", () => {
  const pkg = JSON.parse(read("vscode/package.json"));
  assert.doesNotMatch(pkg.description, /\d+\s*%/, "the short description names no percentage");
  for (const [name, s] of [["vscode/README.md", read("vscode/README.md")],
    ["plugin.xml", read("jetbrains/src/main/resources/META-INF/plugin.xml").split("<change-notes>")[0]]]) {
    assert.match(s, /own measurement/, name);
    assert.match(s, /up to 60 %/i, name);
    assert.match(s, /our own installation|our own measurement/, name);
    assert.doesNotMatch(s, /save up to \d+/i, `${name}: no unqualified "save up to"`);
  }
});

test("the README opens with one sentence and three points: voice summary, costs, Infinite Session", () => {
  const readme = read("vscode/README.md");
  const top = readme.slice(0, readme.indexOf("![")).split("\n").filter((l) => l.startsWith("- **")).map((l) => l.slice(4, l.indexOf(".**")));
  assert.deepEqual(top, ["Voice summary", "Lower model costs", "Infinite Session"]);
});

test("the VS Code page shows only VS Code pictures, and every picture it shows exists in the repository", () => {
  const readme = read("vscode/README.md");
  const imgs = [...readme.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(imgs.length >= 3, "at least three screenshots");
  for (const url of imgs) {
    assert.ok(url.startsWith(RAW), url);
    assert.doesNotMatch(url, /pycharm/i, url);
    assert.ok(existsSync(new URL(`../${url.slice(RAW.length)}`, import.meta.url)), `${url} exists`);
  }
});

test("the PyCharm pictures stay where the JetBrains page links them", () => {
  const xml = read("jetbrains/src/main/resources/META-INF/plugin.xml");
  for (const m of xml.matchAll(/src="([^"]+)"/g)) {
    assert.ok(m[1].startsWith(RAW), m[1]);
    assert.ok(existsSync(new URL(`../${m[1].slice(RAW.length)}`, import.meta.url)), `${m[1]} exists`);
  }
});

test("settings and command tables live in the reference, and the reference lists every setting", () => {
  const readme = read("vscode/README.md");
  assert.doesNotMatch(readme, /^\| Setting \|/m, "no settings table on the Marketplace page");
  assert.match(readme, /docs\/VSCODE-REFERENCE\.md\)/);
  const ref = read("docs/VSCODE-REFERENCE.md");
  const conf = JSON.parse(read("vscode/package.json")).contributes.configuration;
  const props = Object.keys(Object.assign({}, ...[conf].flat().map((c) => c.properties)));
  for (const p of props) assert.ok(ref.includes(`\`${p}\``), `reference lists ${p}`);
});

test("keywords: at most 30 (the Marketplace limit), no duplicates, the search terms the listing is for", () => {
  const { keywords } = JSON.parse(read("vscode/package.json"));
  assert.ok(keywords.length <= 30);
  assert.equal(new Set(keywords).size, keywords.length);
  for (const k of ["claude code", "anthropic", "agent", "mcp", "voice coding", "speech to text", "kanban", "adr", "context engineering"]) {
    assert.ok(keywords.includes(k), k);
  }
});

test("the gallery banner is Corvin's gold with dark text", () => {
  const { galleryBanner } = JSON.parse(read("vscode/package.json"));
  assert.deepEqual(galleryBanner, { color: "#C9A227", theme: "light" });
});
