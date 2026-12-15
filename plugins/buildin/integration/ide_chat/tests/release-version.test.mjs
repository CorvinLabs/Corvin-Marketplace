// One version everywhere a store, a package manager or the client reads it (the release workflow checks the tag against vscode/package.json;
// this test makes every other place agree, so a release never ships half bumped).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const v = JSON.parse(read("vscode/package.json")).version;

test("every version field is the package's version", () => {
  assert.match(v, /^\d+\.\d+\.\d+$/);
  const found = {
    "package.json": JSON.parse(read("package.json")).version,
    "package-lock.json": JSON.parse(read("package-lock.json")).version,
    "package-lock.json packages['']": JSON.parse(read("package-lock.json")).packages[""].version,
    "vscode/package-lock.json": JSON.parse(read("vscode/package-lock.json")).version,
    "vscode/package-lock.json packages['']": JSON.parse(read("vscode/package-lock.json")).packages[""].version,
    "plugin.json": JSON.parse(read("plugin.json")).version,
    "plugin.yaml": /^version:\s*(\S+)/m.exec(read("plugin.yaml"))[1],
    "setup.py": /version="([^"]+)"/.exec(read("setup.py"))[1],
    "provider.py": /version = "([^"]+)"/.exec(read("provider.py"))[1],
    "plugin.xml": /<version>([^<]+)<\/version>/.exec(read("jetbrains/src/main/resources/META-INF/plugin.xml"))[1],
    "corvin-client.mjs CLIENT_VERSION": /CLIENT_VERSION = "([^"]+)"/.exec(read("shared/client/corvin-client.mjs"))[1],
    "CorvinClient.java CLIENT_VERSION": /CLIENT_VERSION = "([^"]+)"/.exec(read("jetbrains/src/main/java/com/corvinlabs/corvinos/chat/CorvinClient.java"))[1],
  };
  for (const [where, got] of Object.entries(found)) assert.equal(got, v, `${where} is ${got}, the package is ${v}`);
});

test("the changelogs and the JetBrains change notes describe this version; the README points at its packages", () => {
  const esc = v.replace(/\./g, "\\.");
  assert.match(read("CHANGELOG.md"), new RegExp(`^## ${esc}( |$)`, "m"));
  assert.match(read("vscode/CHANGELOG.md"), new RegExp(`^## ${esc}( |$)`, "m"), "the workflow refuses a tag without it");
  assert.match(read("RELEASE-NOTES.md"), new RegExp(`^## ${esc}( |$)`, "m"));
  assert.match(read("jetbrains/src/main/resources/META-INF/plugin.xml"), new RegExp(`<change-notes><!\\[CDATA\\[<p>${esc}`));
  const readme = read("README.md");
  assert.ok(readme.includes(`corvinos-chat-${v}.vsix`) && readme.includes(`corvinos-chat-jetbrains-${v}.zip`));
});

test("nothing public names Jira, and no UI text carries an ADR id", () => {
  for (const p of ["CHANGELOG.md", "vscode/CHANGELOG.md", "RELEASE-NOTES.md", "vscode/README.md", "README.md", "vscode/package.json", "jetbrains/src/main/resources/META-INF/plugin.xml"]) {
    const s = read(p);
    assert.doesNotMatch(s, /\bjira\b/i, p);
  }
  const pkg = JSON.parse(read("vscode/package.json"));
  const texts = JSON.stringify([pkg.description, pkg.displayName, pkg.contributes]);
  assert.doesNotMatch(texts, /\bADR-\d{4}\b/, "no ADR id in commands, settings or views");
});

test("both store descriptions link the website and the CorvinOS repository", () => {
  const readme = read("vscode/README.md");
  const xml = read("jetbrains/src/main/resources/META-INF/plugin.xml");
  const description = /<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/.exec(xml)[1];
  for (const url of ["https://corvin-labs.com/", "https://github.com/CorvinLabs/CorvinOS"]) {
    assert.ok(readme.includes(`](${url})`), `vscode/README.md links ${url}`);
    assert.ok(description.includes(`href="${url}"`), `the JetBrains description links ${url}`);
  }
  // the JetBrains rules want a description that starts with Latin characters: the voice summary must stay first
  assert.match(description.replace(/<[^>]+>/g, "").trim().slice(0, 40), /^[\x20-\x7e]+$/);
});

test("the store pages' Resources point at the right places (VS Code Marketplace: Issues, Repository, Homepage, License, Changelog)", () => {
  const pkg = JSON.parse(read("vscode/package.json"));
  // Homepage is the product website; Repository, Issues and "Project Details" (read from the repository) are the CorvinOS project
  assert.equal(pkg.displayName, "CorvinOS: The Amplifier for Claude Code");
  assert.equal(pkg.homepage, "https://corvin-labs.com/", "Homepage is the CorvinOS website");
  assert.equal(pkg.repository.url, "https://github.com/CorvinLabs/CorvinOS.git", "Repository is the CorvinOS repository");
  assert.equal(pkg.repository.directory, undefined, "no sub-folder: it would not exist in the CorvinOS repository");
  assert.equal(pkg.bugs.url, "https://github.com/CorvinLabs/CorvinOS/issues", "Issues is the tracker of that repository");
  // License and Changelog are built from these files (vsce packs LICENSE as LICENSE.txt and CHANGELOG.md; the Marketplace links both)
  assert.equal(pkg.license, "Apache-2.0");
  assert.match(read("vscode/LICENSE"), /Apache License/);
  assert.match(read("vscode/CHANGELOG.md"), /^# Changelog/m);
  // the JetBrains page shows the vendor link: the website too
  assert.match(read("jetbrains/src/main/resources/META-INF/plugin.xml"), /<vendor url="https:\/\/corvin-labs\.com\/">CorvinLabs<\/vendor>/);
  // the descriptions still link the website and the CorvinOS repository
  assert.ok(read("vscode/README.md").includes("](https://github.com/CorvinLabs/CorvinOS)"));
});
