// Every link to a file, clicked in the real page inside a real VS Code (open-run.js): the "Running" board, the Markdown panel, the chat,
// the side chat. Checked is what the person then sees - the text in the panel, the file and line in the editor, both sides of a diff.
// The one stand-in is the run itself: its task record and transcript are written here, no model is called.
"use strict";
const vscode = require("vscode");
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const cdp = require("./cdp");

const until = async (pred, what, ms = 20000) => {
  const t0 = Date.now();
  for (;;) {
    let v;
    try { v = await pred(); } catch { v = null; }
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
};
const failures = [];
const step = async (name, fn) => {
  try { await fn(); console.log(`[open] ok   ${name}`); } catch (e) { failures.push(name); console.log(`[open] FAIL ${name}: ${e && e.message}`); }
};
const tab = () => vscode.window.tabGroups.activeTabGroup.activeTab;
const closeAll = () => vscode.commands.executeCommand("workbench.action.closeAllEditors");
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };

exports.run = async () => {
  const dir = process.env.OPEN_E2E_DIR;
  const home = process.env.CORVIN_E2E_HOME;
  const claude = process.env.CLAUDE_CONFIG_DIR;
  const git = (repo, ...a) => execFileSync("git", ["-C", repo, "-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a],
    { env: { ...process.env, GIT_COMMITTER_DATE: a.date || "", ...(git.at ? { GIT_COMMITTER_DATE: git.at, GIT_AUTHOR_DATE: git.at } : {}) } });

  // `app` is the open folder; `other` a checkout that is NOT open in this window (the usual case for a run's files)
  const app = path.join(dir, "app");
  const other = path.join(dir, "other");
  for (const r of [app, other]) { fs.mkdirSync(r, { recursive: true }); git(r, "init", "-q"); }
  git.at = "2020-01-01T00:00:00Z";
  put(path.join(app, "src/in.js"), "// in the open folder\n".repeat(30));
  const f = {
    committed: put(path.join(other, "src/committed.js"), "const before = 1;\n"),
    dirty: put(path.join(other, "src/dirty.py"), "before = 1\n"),
    deleted: put(path.join(other, "src/deleted.js"), "was = 1;\n"),
    doc: put(path.join(other, "docs/guide.md"), "---\nid: X\n---\n# Guide\n\n| Col | Val |\n| --- | --- |\n| a | b |\n\nSee [code](../src/committed.js#L1), [next](next.md#deep-part), [pic](pic.png), "
      + "[gone](nowhere.md), [folder](../src/) and [abs](" + path.join(other, "src/dirty.py") + ":1).\n"),
    next: put(path.join(other, "docs/next.md"), `# Next\n\n${"filler\n\n".repeat(80)}## Deep part\n\nhere it is\n`),
    pic: path.join(other, "docs/pic.png"),
    bin: path.join(other, "data.bin"),
  };
  fs.writeFileSync(f.pic, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  fs.writeFileSync(f.bin, Buffer.from([0, 1, 2, 3, 0, 255]));
  for (const r of [app, other]) { git(r, "add", "-A"); git(r, "commit", "-qm", "before the run"); }
  // the run: changes and COMMITS one file, leaves one changed, deletes one, writes a new one
  fs.writeFileSync(f.committed, "const after = 2;\n");
  git.at = null;
  git(other, "add", "-A"); git(other, "commit", "-qm", "the run's own commit");
  fs.writeFileSync(f.dirty, "after = 2\n");
  fs.rmSync(f.deleted);
  f.fresh = put(path.join(other, "src/fresh.ts"), "export const fresh = true;\n");
  f.moved = path.join(dir, "removed-worktree", "src", "committed.js");          // its checkout is gone; `other` has the same file
  f.loose = put(path.join(dir, "loose/notes.txt"), "no repository here\n");

  const api = await vscode.extensions.getExtension("corvinos.corvinos-chat").activate();
  const ctl = api.controller;
  await vscode.commands.executeCommand("corvinos.openChat");
  await until(() => ctl.connState === "connected" && ctl.sid, "a connected chat", 60000);
  const said = [];
  const post = ctl.post.bind(ctl);
  ctl.post = (m) => { if (m.type === "info") said.push(m.message); return post(m); };

  const kbTask = await until(() => fs.readdirSync(path.join(process.env.CORVIN_KB_REPO, "kb/tasks")).find((x) => /^T-\d+/.test(x)), "a task in the fixture");
  const workdir = path.join(home, "tenants", "_default", "sessions", `web:${ctl.sid}`);
  const now = Date.now() / 1000;
  put(path.join(workdir, "tasks", "e2e.json"), JSON.stringify({ task_id: "e2e", chat_key: `web:${ctl.sid}`, status: "running", created_at: now - 30, started_at: now - 29,
    input: { instruction: `Do ${/^T-\d+/.exec(kbTask)[0]}`, persona: "assistant" } }));
  const calls = Object.values(f).map((file) => JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(),
    message: { content: [{ type: "tool_use", name: file === f.fresh ? "Write" : "Edit", input: { file_path: file } }] } }));
  put(path.join(claude, "projects", workdir.replace(/[^A-Za-z0-9]/g, "-"), "s.jsonl"), `${calls.join("\n")}\n`);

  await vscode.commands.executeCommand("corvinos.running.focus");
  const listed = await until(() => cdp.inWebview("[data-file]", (d) => [...d.querySelectorAll("[data-file]")].map((a) => a.dataset.file)), "the run's files", 60000);
  await step("the board lists every file of the run", () => assert.deepStrictEqual([...listed].sort(), Object.values(f).sort()));

  // a real click on the link itself, wherever it is folded away
  const click = (attr, value) => cdp.inWebview(`[${attr}]`, (d, a) => {
    const el = [...d.querySelectorAll(`[${a.attr}]`)].find((x) => x.getAttribute(a.attr) === a.value);
    if (!el) throw new Error(`no ${a.attr} ${a.value}`);
    el.click();
    return true;
  }, { attr, value });
  const panelText = () => cdp.inWebview("#d-body", (d) => `${d.querySelector("#d-title").innerText}\n${d.querySelector("#d-body").innerText}`);
  const editorOn = (file, what) => until(() => vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri.fsPath === file && vscode.window.activeTextEditor, what || path.basename(file));

  for (const [name, file, lang] of [["code outside the open folder", f.committed, "javascript"], ["python", f.dirty, "python"], ["a new file", f.fresh, "typescript"], ["a file outside any repository", f.loose, "plaintext"]]) {
    await step(`Running: ${name} opens as code`, async () => {
      await closeAll(); await click("data-file", file);
      assert.strictEqual((await editorOn(file)).document.languageId, lang);
    });
  }
  await step("Running: Markdown opens rendered, with its table", async () => {
    await closeAll(); await click("data-file", f.doc);
    await until(async () => /Guide/.test(await panelText()), "the rendered guide");
    assert.ok(await cdp.inWebview("#d-body", (d) => !!d.querySelector("table td") && !!d.querySelector("h3")));
    if (process.env.CORVIN_E2E_SHOT_DIR) await cdp.shot("open-markdown.png");
  });
  await step("Running: an image opens in the image viewer", async () => {
    await closeAll(); await click("data-file", f.pic);
    await until(() => tab()?.input?.viewType === "imagePreview.previewEditor" && tab().input.uri.fsPath === f.pic, "the image preview");
  });
  await step("Running: a binary file opens a tab, not an error", async () => {
    await closeAll(); await click("data-file", f.bin);
    await until(() => tab()?.input?.uri?.fsPath === f.bin, "the binary file's tab");
  });
  await step("Running: a file of a removed worktree opens its twin in the checkout", async () => {
    await closeAll(); await click("data-file", f.moved); await editorOn(f.committed);
  });
  await step("Running: a deleted file says so", async () => {
    await closeAll(); said.length = 0; await click("data-file", f.deleted);
    await until(() => said.some((m) => m.includes("does not exist")), "a word about it");
  });

  const diffOf = async (file) => {
    await closeAll(); await click("data-diff", file);
    const input = await until(() => tab()?.input?.original && tab().input, `the diff of ${path.basename(file)}`);
    const side = async (u) => (await vscode.workspace.openTextDocument(u)).getText();
    return { before: await side(input.original), after: await side(input.modified), label: tab().label };
  };
  for (const [name, file, before, after] of [
    ["a change the run committed", f.committed, "const before = 1;\n", "const after = 2;\n"], ["a change not committed", f.dirty, "before = 1\n", "after = 2\n"],
    ["a new file", f.fresh, "", "export const fresh = true;\n"], ["a deleted file", f.deleted, "was = 1;\n", ""]]) {
    await step(`diff: ${name}`, async () => { const d = await diffOf(file); assert.deepStrictEqual([d.before, d.after], [before, after]); });
  }
  await step("diff: opens in a window of its own, side by side, and only one per comparison", async () => {
    await closeAll();
    for (let i = 0; i < 2; i++) {
      await click("data-diff", f.dirty);
      await new Promise((r) => setTimeout(r, 2500));
    }
    const views = [];
    for (const w of await cdp.windows()) {
      const n = await w.evaluate(() => ({ main: !!document.querySelector(".part.activitybar"), diffs: [...document.querySelectorAll(".monaco-diff-editor")].filter((e) => e.offsetWidth > 0).map((e) => e.classList.contains("side-by-side")) }));
      views.push(n);
    }
    console.log(`[open]      windows ${JSON.stringify(views)}`);
    const away = views.filter((v) => !v.main && v.diffs.length);
    assert.ok(away.length >= 1 && away.every((v) => v.diffs.every(Boolean)), JSON.stringify(views));
    const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((t) => ({ label: t.label, col: g.viewColumn, modified: t.input?.modified?.fsPath, kind: t.input?.constructor?.name })));
    assert.strictEqual(tabs.filter((t) => t.label.startsWith("dirty.py")).length, 1, JSON.stringify(tabs));
  });
  await step("diff: side by side, also in a narrow editor", async () => {
    await vscode.workspace.getConfiguration("corvinos").update("diff.openIn", "tab", vscode.ConfigurationTarget.Global);
    await diffOf(f.committed);
    await vscode.commands.executeCommand("workbench.action.splitEditorRight");
    const page = await cdp.workbench();
    const seen = await until(() => page.evaluate(() => {
      const all = [...document.querySelectorAll(".monaco-diff-editor")].filter((e) => e.offsetWidth > 0);
      return all.length && { side: all.every((e) => e.classList.contains("side-by-side")), widths: all.map((e) => e.offsetWidth) };
    }), "a diff editor on screen");
    console.log(`[open]      diff editors ${JSON.stringify(seen)}`);
    if (process.env.CORVIN_E2E_SHOT_DIR) await cdp.shot("open-diff.png");
    assert.ok(seen.side && Math.min(...seen.widths) < 900, JSON.stringify(seen));
  });

  await step("Running: a knowledge-base task opens rendered", async () => {
    await closeAll();
    const file = await cdp.inWebview("[data-kb]", (d) => { const a = d.querySelector("[data-kb]"); a.click(); return a.dataset.kb; });
    const title = /^title:\s*['"]?(.*?)['"]?$/m.exec(fs.readFileSync(file, "utf8"))[1];
    await until(async () => (await panelText()).includes(title), "the task's text");
  });

  // links inside a rendered document start from that document's folder
  const inDoc = async (text) => {
    await ctl.openAt(f.doc, 1, 1);
    await until(async () => /Guide/.test(await panelText()), "the guide");
    await cdp.inWebview("#d-body", (d, t) => { [...d.querySelectorAll("a.md-link")].find((a) => a.textContent === t).click(); return true; }, text);
  };
  await step("document link: code at a line", async () => { await closeAll(); await inDoc("code"); await editorOn(f.committed); });
  await step("document link: absolute path", async () => { await closeAll(); await inDoc("abs"); await editorOn(f.dirty); });
  await step("document link: a section of another document is scrolled to", async () => {
    await closeAll(); await inDoc("next");
    await until(async () => /here it is/.test(await panelText()), "the next document");
    await until(() => cdp.inWebview("#d-body", (d) => { const h = [...d.querySelectorAll(".md-h")].find((x) => /Deep part/.test(x.textContent)); const r = h.getBoundingClientRect(); return r.top >= -5 && r.top < d.defaultView.innerHeight; }), "the section in view");
  });
  await step("document link: image", async () => { await closeAll(); await inDoc("pic"); await until(() => tab()?.input?.uri?.fsPath === f.pic, "the image"); });
  await step("document link: a missing file says so", async () => { said.length = 0; await inDoc("gone"); await until(() => said.some((m) => m.includes("nowhere.md")), "a word about it"); });
  await step("document: the source button opens the file itself", async () => {
    await closeAll(); await ctl.openAt(f.doc, 1, 1);
    await until(async () => /Guide/.test(await panelText()), "the guide");
    await cdp.inWebview("#d-body", (d) => { d.querySelector("#d-file-btn").click(); return true; });
    await editorOn(f.doc);
  });

  // the chat and the side chat: the page's own renderer draws the link, the click is real
  await vscode.commands.executeCommand("corvinos.sideChat.focus");
  for (const [view, root] of [["chat", "#log"], ["side chat", "#side-log"]]) {
    const press = (md) => cdp.inWebview(root, (d, t) => {
      const box = d.createElement("div");
      box.className = "msg assistant";
      box.appendChild(d.defaultView.CorvinMarkdown.render(t));
      d.querySelector("#log, #side-log").appendChild(box);
      box.querySelector("a.md-link").click();
      box.remove();
      return true;
    }, md);
    await step(`${view}: a file in the open folder, at its line`, async () => {
      await closeAll(); await press("[x](src/in.js#L12)");
      const ed = await editorOn(path.join(app, "src/in.js"));
      await until(() => ed.selection.start.line === 11, "line 12");
    });
    await step(`${view}: a file of another checkout by absolute path`, async () => { await closeAll(); await press(`[x](${f.dirty})`); await editorOn(f.dirty); });
    await step(`${view}: a file of another checkout by its short path`, async () => { await closeAll(); await press("[x](src/committed.js)"); await editorOn(f.committed); });
    await step(`${view}: Markdown opens rendered`, async () => { await closeAll(); await press(`[x](${f.next})`); await until(async () => /here it is/.test(await panelText()), "the document"); });
  }
  await step("\"Active tasks\" is shown rendered", async () => {
    await closeAll(); await vscode.commands.executeCommand("corvinos.activeTasks.open");
    await until(async () => /Active tasks/.test(await panelText()) && await cdp.inWebview("#d-body", (d) => !!d.querySelector("table")), "the table of runs");
  });
  await closeAll();
  console.log(`[open] ${failures.length ? `${failures.length} FAILED: ${failures.join("; ")}` : "every link opened what it names"}`);
  assert.strictEqual(failures.length, 0, failures.join("; "));
};
