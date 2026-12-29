// Voice Summary (Corvin-Knowledge CONCEPT-0149) against a REAL running console: real login, a real chat turn per file, a real
// model answer - no mock of the component under test. Modelled on e2e-live-project.test.mjs's skip/target pattern; this test never
// adopts a project and never lets the assistant touch the file system, so it is lower-risk than that one and needs no write access.
//   CORVIN_URL=http://127.0.0.1:8799 node --test tests/e2e-voice-summary.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CorvinClient, ChatConnection } from "../shared/client/corvin-client.mjs";
import { VoiceSummarySession, buildPrompt, parseSections, detectKind, CODE_HEADINGS, ADR_HEADINGS } from "../vscode/src/voiceSummary.js";
import liveConsole from "./live-console.cjs";

const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const base = target.base;
const up = base && (await fetch(`${base}/console/`).then((r) => r.ok, () => false));
const skip = !base ? target.skip || target.refused : !up ? "no console running at " + base : false;

const here = fileURLToPath(new URL(".", import.meta.url));
// Three real, different files: two code files of this very plugin, and a real ADR from the canonical knowledge base - none written
// for this test, all already part of a real project.
const FILES = [
  { filePath: "vscode/src/voiceSummary.js", abs: `${here}../vscode/src/voiceSummary.js`, expectKind: "code" },
  { filePath: "shared/client/lang-detect.mjs", abs: `${here}../shared/client/lang-detect.mjs`, expectKind: "code" },
  { filePath: "Corvin-Knowledge/decisions/ADR-0209-smart-voice-summary-context-reasoning.md",
    abs: "/home/shumway/projects/Corvin-Knowledge/decisions/ADR-0209-smart-voice-summary-context-reasoning.md", expectKind: "adr" },
];

test("a real Voice Summary for three different real files of a project, through the real chat pipeline", { skip, timeout: 300000 }, async () => {
  const c = new CorvinClient({ baseUrl: base });
  await c.login();
  const session = new VoiceSummarySession({ client: c, ChatConnection, title: "Voice Summary e2e" });
  try {
    for (const f of FILES) {
      const content = readFileSync(f.abs, "utf8");
      const kind = detectKind(f.filePath, content);
      assert.equal(kind, f.expectKind, `${f.filePath} is detected as ${f.expectKind}`);
      const headings = kind === "adr" ? ADR_HEADINGS : CODE_HEADINGS;
      const prompt = buildPrompt({ kind, profile: "beginner", filePath: f.filePath, content });
      const answer = await session.ask(prompt);
      assert.ok(answer.trim().length > 0, `${f.filePath}: the model answered with text`);
      const sections = parseSections(answer, headings);
      const present = headings.filter((h) => sections[h] && sections[h].trim().length > 0);
      assert.ok(present.length >= Math.ceil(headings.length / 2),
        `${f.filePath}: at least half of ${JSON.stringify(headings)} are present and non-empty, got ${JSON.stringify(Object.keys(sections))}\n---\n${answer.slice(0, 2000)}`);
      // A didactic summary at the "beginner" profile should at minimum be shorter than the whole file it explains.
      assert.ok(answer.length < content.length || content.length < 2000, `${f.filePath}: the summary is not just the file echoed back`);
    }
  } finally {
    await session.dispose();
  }
});

test("the same file at the same profile is served from the cache: one real model call, not two", async (t) => {
  if (skip) { t.skip(skip); return; }
  const { VoiceSummaryCache, cacheKey } = await import("../vscode/src/voiceSummary.js");
  const cache = new VoiceSummaryCache();
  const f = FILES[0];
  const content = readFileSync(f.abs, "utf8");
  const c = new CorvinClient({ baseUrl: base });
  await c.login();
  const session = new VoiceSummarySession({ client: c, ChatConnection, title: "Voice Summary e2e cache" });
  let calls = 0;
  try {
    const kind = detectKind(f.filePath, content);
    const prompt = buildPrompt({ kind, profile: "practitioner", filePath: f.filePath, content });
    const key = cacheKey({ filePath: f.filePath, profile: "practitioner", content });
    for (let i = 0; i < 2; i++) {
      if (cache.get(key)) continue; // the second pass hits the cache and never reaches the model
      calls++;
      const answer = await session.ask(prompt);
      cache.set(key, answer);
    }
    assert.equal(calls, 1, "the model was asked once; the second lookup was served from the cache");
    assert.ok(cache.get(key).length > 0);
  } finally {
    await session.dispose();
  }
});
