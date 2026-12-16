// Drives the chat tool window's JCEF page of a test PyCharm through the Chrome DevTools Protocol (the IDE runs with
// -Dide.browser.jcef.debug.port=<port>, set only by jetbrains/test/ide-e2e.sh). It goes through the page's REAL paths: the Knowledge
// reader's openId (which asks the host's resolveRef when the host announces it) and the host bridge window.corvinHostPost for the
// openAt / openEvidence messages a click in the reader or on a task card sends. Prints one JSON line per step.
//
//   PLAYWRIGHT_DIR=<folder with node_modules/playwright-core> node cdp-webview.mjs <port> <fixture.json>
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [port, fixturePath] = process.argv.slice(2);
const dir = process.env.PLAYWRIGHT_DIR;
if (!port || !fixturePath || !dir) {
  console.error("usage: PLAYWRIGHT_DIR=<dir> node cdp-webview.mjs <port> <fixture.json>");
  process.exit(2);
}
const require = createRequire(join(dir, "package.json"));
const { chromium } = require("playwright-core");
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const out = (o) => console.log(JSON.stringify(o));
// the task with done evidence (jb-fixture.mjs records it: the VS Code fixture's evidence task, or T-0001 of an older fixture)
const ev = fixture.jb && fixture.jb.evTask ? fixture.jb : { evTask: fixture.corvin.task, callSite: "core/projects/kb_layout.py", e2eTest: "docs/notes.md" };
const base = (p) => p.split("/").pop();

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
let page = null;
for (let i = 0; i < 60 && !page; i++) {
  for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (p.url().startsWith("file:///jbcefbrowser/")) page = p;
  if (!page) await new Promise((r) => setTimeout(r, 500));
}
if (!page) { out({ step: "page", ok: false, why: "the chat page was not found over CDP" }); process.exit(1); }
await page.waitForFunction(() => window.CorvinWorkbench && typeof window.corvinHostPost === "function", null, { timeout: 30000 });
out({ step: "page", ok: true, url: page.url().slice(0, 60) });

// the host must have announced resolveRef and navChips (caps)
await page.evaluate(() => {
  window.__navSeen = [];
  window.addEventListener("message", (e) => { if (e.data && (e.data.type === "refResolved" || e.data.type === "caps" || e.data.type === "navEvidence")) window.__navSeen.push(e.data); });
});

// 1. the reader opens an id: workbench openId -> resolveRef (host) -> refResolved -> the reader shows the entity
await page.evaluate(() => window.CorvinWorkbench.openId("ADR-0001"));
let resolved = null;
try {
  resolved = await page.waitForFunction(() => (window.__navSeen || []).find((m) => m.type === "refResolved") || null, null, { timeout: 30000 });
  resolved = await resolved.jsonValue();
} catch { resolved = null; }
let readerText = "";
try {
  await page.waitForFunction(() => {
    const r = document.getElementById("reader-body");
    return r && !r.closest("[hidden]") && /Fixture decision one/.test(document.body.innerText);
  }, null, { timeout: 30000 });
  readerText = await page.evaluate(() => (document.getElementById("reader-title") || document.getElementById("reader-body")).innerText.slice(0, 200));
} catch { readerText = ""; }
out({ step: "resolveRef", ok: !!resolved && Array.isArray(resolved.hits) && resolved.hits.length > 0 && resolved.chosen === 0 && /Fixture decision one/.test(readerText),
  hits: resolved ? resolved.hits.map((h) => `${h.project}/${h.id}`) : null, chosen: resolved ? resolved.chosen : null, reader: readerText });

// 2. openAt with the reader's kbProject: a path from the corvin knowledge base opens in the folder the repo map gives it
await page.evaluate(() => window.corvinHostPost(JSON.stringify({ type: "openAt", path: "core/projects/kb_layout.py", line: 13, kbProject: "corvin" })));
out({ step: "openAt", sent: true });
await new Promise((r) => setTimeout(r, 2500));

// 3a. the task board asks which tasks carry evidence (caps.navChips): the host answers navEvidence with file NAMES - call site and test,
//     no commit (commit diffs are a JetBrains gap, so no chip that can only say so)
await page.evaluate(() => window.corvinHostPost(JSON.stringify({ type: "navEvidenceGet", project: "corvin" })));
let chips = null;
try {
  chips = await page.waitForFunction(() => (window.__navSeen || []).find((m) => m.type === "navEvidence" && m.project === "corvin") || null, null, { timeout: 30000 });
  chips = await chips.jsonValue();
} catch { chips = null; }
const mine = chips && chips.items ? chips.items[ev.evTask] : null;
out({ step: "navEvidence", ok: !!mine && mine.call_site === base(ev.callSite) && mine.e2e_test === base(ev.e2eTest) && !("commit" in mine)
  && !JSON.stringify(chips.items).includes("/"), items: chips ? chips.items : null });

// 3b. the chip LABEL "test" is not a kind (one set: call_site, e2e_test, commit): the host ignores it
await page.evaluate((uid) => window.corvinHostPost(JSON.stringify({ type: "openEvidence", uid, kind: "test" })), ev.evTask);
out({ step: "openEvidenceLabel", sent: true });
await new Promise((r) => setTimeout(r, 1500));

// 3c. an evidence chip: the uid only; the host takes the path from the anchor index
await page.evaluate((uid) => window.corvinHostPost(JSON.stringify({ type: "openEvidence", uid, kind: "e2e_test" })), ev.evTask);
out({ step: "openEvidence", sent: true, uid: ev.evTask });
await new Promise((r) => setTimeout(r, 2500));
// 4. review 2026-12-16: evidence that names NO repository lies in the knowledge base's own repository (kb.py), not the anchor folder
if (fixture.jb && fixture.jb.kbTask) {
  await page.evaluate((uid) => window.corvinHostPost(JSON.stringify({ type: "openEvidence", uid, kind: "call_site" })), fixture.jb.kbTask);
  out({ step: "openEvidenceKbRepo", sent: true, uid: fixture.jb.kbTask });
  await new Promise((r) => setTimeout(r, 2500));
}
// 5. review 2026-12-16 (ADR-2353 rule 2): a kbProject path into a registered project folder that is NOT open in this window
if (fixture.demo && fixture.demo.path) {
  await page.evaluate(() => window.corvinHostPost(JSON.stringify({ type: "openAt", path: "core/projects/kb_layout.py", line: 2, kbProject: "demo" })));
  out({ step: "openAtUnopenedProject", sent: true });
  await new Promise((r) => setTimeout(r, 2500));
}
process.exit(0);           // never browser.close(): over CDP it could close the IDE's own JCEF browser
