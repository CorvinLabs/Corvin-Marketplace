// Unit tests for the Voice Summary core (CONCEPT-0149): everything here is pure (no vscode, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectKind, isExcluded, contentHash, cacheKey, buildPrompt, parseSections,
  VoiceSummaryCache, CODE_HEADINGS, ADR_HEADINGS, PROFILES, DEFAULT_PROFILE,
} from "../vscode/src/voiceSummary.js";

test("detectKind: a decisions/ADR-NNNN-*.md path is an ADR, an ordinary source file is code", () => {
  assert.equal(detectKind("/repo/Corvin-Knowledge/decisions/ADR-0149-foo.md", "whatever"), "adr");
  assert.equal(detectKind("ADR-0001-bar.md", "whatever"), "adr");
  assert.equal(detectKind("/repo/src/extension.js", "const x = 1;"), "code");
});

test("detectKind: frontmatter naming an ADR id is an ADR even at an unrelated path", () => {
  const content = "---\nid: ADR-0042\nstatus: proposed\n---\n# Title\n";
  assert.equal(detectKind("/tmp/random-name.md", content), "adr");
});

test("isExcluded: lockfiles, build output and binaries never get a summary", () => {
  for (const p of ["/repo/package-lock.json", "/repo/dist/bundle.min.js", "/repo/node_modules/x/index.js", "/repo/out/a.map", "/repo/a.png"]) {
    assert.ok(isExcluded(p), p);
  }
  assert.ok(!isExcluded("/repo/src/extension.js"));
});

test("contentHash: deterministic, and different for different content", () => {
  assert.equal(contentHash("hello"), contentHash("hello"));
  assert.notEqual(contentHash("hello"), contentHash("hello "));
  assert.equal(contentHash("hello").length, 64);
});

test("cacheKey: same content+path+profile hits the same key; a different profile or a changed file does not", () => {
  const a = cacheKey({ filePath: "x.js", profile: "beginner", content: "same" });
  const b = cacheKey({ filePath: "x.js", profile: "beginner", content: "same" });
  const c = cacheKey({ filePath: "x.js", profile: "practitioner", content: "same" });
  const d = cacheKey({ filePath: "x.js", profile: "beginner", content: "changed" });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.notEqual(a, d);
});

test("buildPrompt: demands the exact headings for the kind, and names the two profiles distinctly", () => {
  const codePrompt = buildPrompt({ kind: "code", profile: "beginner", filePath: "x.js", content: "function f() {}" });
  for (const h of CODE_HEADINGS) assert.ok(codePrompt.includes(`## ${h}`), h);
  const adrPrompt = buildPrompt({ kind: "adr", profile: "practitioner", filePath: "ADR-1.md", content: "# ADR" });
  for (const h of ADR_HEADINGS) assert.ok(adrPrompt.includes(`## ${h}`), h);
  assert.notEqual(PROFILES.beginner.instruction, PROFILES.practitioner.instruction);
});

test("buildPrompt: a very large file is truncated and says so, never silently cut without a note", () => {
  const big = "x".repeat(200_000);
  const prompt = buildPrompt({ kind: "code", profile: DEFAULT_PROFILE, filePath: "big.js", content: big });
  assert.ok(prompt.includes("truncated"));
  assert.ok(prompt.length < big.length + 5_000, "the prompt is not the whole 200k file");
});

test("parseSections: splits a well-formed answer into exactly its headings", () => {
  const md = "## Purpose\nDoes X.\n\n## Where it sits\nCalled by Y.\n\n## Main flow\n1. a\n2. b\n\n## Watch out for\nNothing.\n\n## Glossary\nX: a thing.";
  const sections = parseSections(md, CODE_HEADINGS);
  assert.equal(sections.Purpose, "Does X.");
  assert.equal(sections["Where it sits"], "Called by Y.");
  assert.match(sections["Main flow"], /1\. a/);
  assert.equal(sections.Glossary, "X: a thing.");
});

test("parseSections: a heading the model dropped is simply absent, not invented", () => {
  const md = "## Purpose\nDoes X.\n\n## Main flow\n1. a";
  const sections = parseSections(md, CODE_HEADINGS);
  assert.equal(sections.Purpose, "Does X.");
  assert.equal(sections["Where it sits"], undefined);
  assert.equal(sections["Main flow"], "1. a");
});

test("VoiceSummaryCache: bounded, evicts the oldest first", () => {
  const cache = new VoiceSummaryCache(2);
  cache.set("a", 1); cache.set("b", 2); cache.set("c", 3);
  assert.equal(cache.get("a"), undefined, "the oldest was evicted");
  assert.equal(cache.get("b"), 2);
  assert.equal(cache.get("c"), 3);
});

test("VoiceSummaryCache: invalidatePath removes every profile's entry for one file, not other files", () => {
  const cache = new VoiceSummaryCache();
  const k1 = cacheKey({ filePath: "x.js", profile: "beginner", content: "a" });
  const k2 = cacheKey({ filePath: "x.js", profile: "practitioner", content: "a" });
  const k3 = cacheKey({ filePath: "y.js", profile: "beginner", content: "a" });
  cache.set(k1, 1); cache.set(k2, 2); cache.set(k3, 3);
  cache.invalidatePath("x.js");
  assert.equal(cache.get(k1), undefined);
  assert.equal(cache.get(k2), undefined);
  assert.equal(cache.get(k3), 3);
});

test("a Markdown document that is no decision is a document, with sections of its own and never called a source file", () => {
  assert.equal(detectKind("/kb/concepts/CONCEPT-0149-voice.md", "---\nid: CONCEPT-0149\n---\n# x"), "doc");
  assert.equal(detectKind("README.markdown", "# x"), "doc");
  assert.equal(detectKind("ADR-0042.md", "# x"), "adr", "a decision without a file on this machine");
  const p = buildPrompt({ kind: "doc", profile: "beginner", filePath: "README.md", content: "x".repeat(70000), lengthMinutes: 1 });
  assert.match(p, /a Markdown document/);
  assert.match(p, /## Key points/);
  assert.match(p, /say so once under "What it is about"/);
  assert.doesNotMatch(p, /source file|## Main flow/);
});

test("the prompts name the language set under Voice, and say nothing when none is set", async () => {
  const { createRequire } = await import("node:module");
  const vs = createRequire(import.meta.url)("../vscode/src/voiceSummary.js");
  const args = { kind: "code", filePath: "a.js", content: "x", question: "why?" };
  for (const build of [vs.buildPrompt, vs.buildQuestionPrompt]) {
    assert.match(build({ ...args, language: "de" }), /Write every sentence in German/);
    assert.doesNotMatch(build({ ...args, language: "" }), /Write every sentence in/);
  }
});
