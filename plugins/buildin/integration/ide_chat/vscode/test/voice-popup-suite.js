// Runs INSIDE a real VS Code with a fresh profile (test/run.js, CORVIN_E2E_SUITE=voice-popup; VSIX=<package> tests the package itself)
// against the voice sandbox console CORVIN_URL names (CorvinOS core/console/tests/voice_sandbox_console.py). Real mouse clicks over CDP
// (CORVIN_E2E_CDP_PORT). docs/ADR-0040, end to end:
//   1. with a code file open, a click on the yellow button opens the popup right above it, and it stays open;
//   2. its buttons work: a new summary is made and heard, jumps and Play again, the length, a typed question with its answer;
//   3. a decision of the knowledge base rendered in the CorvinOS Markdown panel, another Markdown document there, and VS Code's own
//      Markdown preview can each be read: the button is there, and the prompt holds that document;
//   4. "Read aloud" in the Markdown panel; the style "top" still opens the input line.
"use strict";
const vscode = require("vscode");
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cdp = require("./cdp");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, ms, what) {
  const t0 = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await sleep(100);
  }
}
const log = (m) => console.log(`[popup-e2e] ${m}`);
const ANSWER = "The clock says noon";

async function run() {
  const target = require(path.join(__dirname, "..", "..", "tests", "live-console.cjs")).liveConsoleTarget();
  assert.ok(target.base, target.refused || target.skip);
  const ctl = (await vscode.extensions.getExtension("corvinos.corvinos-chat").activate()).controller;
  const page = await cdp.workbench();
  await (await page.context().newCDPSession(page)).send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor(() => ctl.connState === "connected" && ctl.client, 60000, "a connected console").catch(async () => { await ctl.init(); });
  await sleep(5000);                                    // the greeting of a new installation
  await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
  await vscode.commands.executeCommand("notifications.clearAll");
  const engine = ctl.voiceSummary;
  let started = 0;
  ctl.player.onPlayingChange(({ playing }) => { if (playing) started++; });
  const prompts = [];
  const ensure = engine._ensureSession.bind(engine);
  engine._ensureSession = async () => {
    const s = await ensure();
    if (!s.__spied) { s.__spied = true; const ask = s.ask.bind(s); s.ask = (p, o) => { prompts.push(p); return ask(p, o); }; }
    return s;
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corvin-popup-"));
  const write = (name, text) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  const code = write("clock.js", "// tells the time\nmodule.exports = () => new Date();\n");
  const adr = write("decisions/ADR-0815-one-clock.md", "---\nid: ADR-0815\nstatus: accepted\n---\n\n# ADR-0815 - One clock\n\n## Decision\n\nThere is exactly ONE-CLOCK-MARKER.\n");
  const doc = write("notes/README-CLOCK.md", "# About clocks\n\nDOC-MARKER: clocks tick.\n");
  ctl.opener.learn([adr, doc]);

  await page.evaluate(() => {
    window.__focus = [];
    const note = (k) => (e) => window.__focus.push(`${k}@${Math.round(performance.now()) % 100000}:${e.target.tagName || "window"}.${String(e.target.className || "").slice(0, 24)}`);
    window.addEventListener("focusin", note("in"), true); window.addEventListener("focusout", note("out"), true); window.addEventListener("mousedown", note("down"), true);
  });
  const button = page.locator(".statusbar-item", { hasText: /Voice Summary|Reading aloud|Preparing|Answering/ });
  const popup = page.locator(".monaco-hover", { hasText: "Length:" });
  const press = async (name) => { await popup.locator("a", { hasText: name }).first().click(); };
  const idle = () => waitFor(() => !engine.working && !ctl.player.isPlaying(), 60000, "an idle Voice Summary");
  const openPopup = async () => {
    await button.click();
    await popup.waitFor({ state: "visible", timeout: 5000 }).catch(async () => {
      throw new Error(`no popup after a click on the button; focus went: ${await page.evaluate(() => window.__focus.slice(-8).join(" > "))}`);
    });
  };
  try {
    // 1. the place
    await vscode.window.showTextDocument(vscode.Uri.file(code));
    await button.waitFor({ state: "visible", timeout: 10000 });
    await openPopup();
    await page.mouse.move(500, 300);                    // away from both: a pinned popup stays
    await sleep(1500);
    assert.ok(await popup.isVisible(), "the popup stays open when the mouse leaves");
    const b = await button.boundingBox();
    const p = await popup.boundingBox();
    log(`button ${JSON.stringify(b)} popup ${JSON.stringify(p)}`);
    assert.ok(p.y + p.height <= b.y + 2 && b.y - (p.y + p.height) < 24, "directly above the button");
    assert.ok(p.x < b.x + b.width && p.x + p.width > b.x, "and over it, not beside it");
    assert.match(await popup.innerText(), /clock\.js/);
    if (process.env.CORVIN_E2E_SHOT_DIR) await cdp.shot("popup.png");

    // every click, from 0.3 s after a document was opened (before that VS Code still hands the focus to the document)
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Escape");
      await popup.waitFor({ state: "hidden", timeout: 3000 });
      if (i % 2) await ctl.openAt(i % 4 === 1 ? adr : doc); else await vscode.window.showTextDocument(vscode.Uri.file(code));
      await sleep(300 + i * 40);
      await openPopup();
      await sleep(700);
      assert.ok(await popup.isVisible(), `opening ${i + 1}: the popup stayed`);
    }
    await vscode.window.showTextDocument(vscode.Uri.file(code));
    await waitFor(() => engine.activeTarget().filePath === code, 5000, "the code file in front again");
    await openPopup();
    log("12 of 12 clicks open it");

    // 2. the buttons
    let before = started;
    await press("Read a new summary");
    await waitFor(() => started > before, 60000, "the summary being read aloud");
    assert.ok(prompts.at(-1).includes("tells the time"), "the prompt holds the file");
    await idle();
    if (!(await popup.isVisible())) await openPopup();
    await waitFor(async () => /Play again/.test(await popup.innerText()), 5000, "the last clip in the popup");
    if (process.env.CORVIN_E2E_SHOT_DIR) await cdp.shot("popup-clip.png");
    before = started;
    await press("Play again");
    await waitFor(() => started > before, 5000, "the replay");
    await idle();
    const minutes = engine.lengthMinutes();
    if (!(await popup.isVisible())) await openPopup();
    await popup.locator("a:has(.codicon-add)").click();
    await waitFor(() => engine.lengthMinutes() === minutes + 1, 5000, "a longer summary");
    if (!(await popup.isVisible())) await openPopup();
    await waitFor(async () => (await popup.innerText()).includes(`${minutes + 1} min`), 5000, "the new length in the popup");
    await press("Type a question");
    await page.locator(".quick-input-widget input").first().waitFor({ state: "visible", timeout: 5000 });
    await page.keyboard.type("What time is it?");
    await page.keyboard.press("Enter");
    await waitFor(() => /Question: What time is it\?/.test(prompts.at(-1)), 10000, "the question on its way");
    await idle();
    await sleep(3500);                                  // the answer is spoken beside the text
    await idle();
    if (!(await popup.isVisible())) await openPopup();
    await waitFor(async () => (await popup.innerText()).includes(ANSWER), 5000, "the answer in the popup");
    if (process.env.CORVIN_E2E_SHOT_DIR) await cdp.shot("popup-answer.png");
    await page.keyboard.press("Escape");
    await waitFor(async () => !(await popup.isVisible()), 3000, "Escape closes the popup");
    log("buttons work");

    // 3. Markdown, rendered
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await waitFor(async () => !(await button.isVisible()), 5000, "no button without a file");
    for (const [file, kind, marker] of [[adr, "adr", "ONE-CLOCK-MARKER"], [doc, "doc", "DOC-MARKER"]]) {
      await ctl.openAt(file);
      await waitFor(() => { const t = engine.activeTarget(); return t && t.kind === kind; }, 10000, `${path.basename(file)} as the subject`);
      await openPopup();
      assert.ok((await popup.innerText()).includes(path.basename(file)), await popup.innerText());
      before = started;
      await press("Read a new summary");
      await waitFor(() => started > before, 60000, `${path.basename(file)} read aloud`);
      assert.ok(prompts.at(-1).includes(marker), "the prompt holds the document");
      await idle();
      await page.keyboard.press("Escape");
      log(`${kind} in the Markdown panel read aloud`);
    }
    // 4. the panel's own button
    before = started;
    const count = prompts.length;
    fs.appendFileSync(doc, "\nChanged.\n");
    await ctl.openAt(doc);
    await sleep(800);
    if (process.env.CORVIN_E2E_SHOT_DIR) await cdp.shot("panel.png");
    await cdp.inWebview(".d-read", (d) => { d.querySelector(".d-read").click(); return true; });
    await waitFor(() => started > before, 60000, "Read aloud in the panel");
    assert.ok(prompts.length > count && prompts.at(-1).includes("Changed."));
    await idle();
    // VS Code's own preview
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("markdown.showPreview", vscode.Uri.file(doc));
    await waitFor(() => { const t = engine.activeTarget(); return t && t.filePath === doc; }, 10000, "VS Code's Markdown preview as the subject");
    await button.waitFor({ state: "visible", timeout: 5000 });
    log("panel button and VS Code preview work");
    await vscode.workspace.getConfiguration("corvinos").update("voiceSummary.popupStyle", "top", vscode.ConfigurationTarget.Global);
    await vscode.window.showTextDocument(vscode.Uri.file(code));
    await button.click();
    await page.locator(".quick-input-widget", { hasText: "Voice Summary - clock.js" }).waitFor({ state: "visible", timeout: 5000 });
    log("the input line at the top is still there on request");
  } catch (e) {
    if (process.env.CORVIN_E2E_SHOT_DIR) await cdp.shot("popup-failed.png").catch(() => {});
    throw e;
  } finally {
    await engine.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { run };
