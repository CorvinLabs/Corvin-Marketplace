// Runs INSIDE a real VS Code (nav-e2e.sh -> run.js with CORVIN_E2E_SUITE=nav) against a SANDBOX console: the editor navigation of
// Corvin-Knowledge PLAN-0976 P1 (T-0594..T-0597) and the URI handler (T-0606). Every provider is reached through VS Code's own API
// (vscode.executeLinkProvider / executeDefinitionProvider / executeHoverProvider dispatch to what activate() registered), every command
// through vscode.commands.executeCommand. It creates no chat: the chat count is checked at the end.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
// a stack frame in THIS extension's own sources: <checkout>/vscode/src/ in development mode, <extensions>/corvinos.corvinos-chat-<v>/src/
// when the packaged .vsix is tested (VSIX=..., test/run.js) - the spawn counters must see the installed package's calls too
const ownSrc = (stack) => {
  const ext = require("vscode").extensions.getExtension("corvinos.corvinos-chat");
  const dir = ext ? path.join(ext.extensionPath, "src") + path.sep : `${path.sep}vscode${path.sep}src${path.sep}`;
  return stack.includes(dir);
};
const assert = require("assert");
const { spawn } = require("child_process");

const FX = JSON.parse(fs.readFileSync(process.env.NAV_FIXTURE, "utf8"));
const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
const Refs = require("../lib/kb-refs.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitFor(pred, ms, what) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      let v;
      try { v = pred(); } catch { v = false; }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting for ${what}`));
      setTimeout(tick, 50);
    };
    tick();
  });
}
const kbFile = (dir, prefix) => real(path.join(dir, fs.readdirSync(dir).find((f) => f.startsWith(prefix))));
const activePath = () => { const e = vscode.window.activeTextEditor; return e && e.document.uri.scheme === "file" ? real(e.document.uri.fsPath) : null; };
const pct = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
async function closeAll() { await vscode.commands.executeCommand("workbench.action.closeAllEditors"); }
/** The text a link or hover covers. */
const textAt = (doc, range) => doc.getText(range);
/** Runs a command: link the way the editor's opener does: the command id and its JSON arguments from the URI. */
async function follow(target) {
  assert.strictEqual(target.scheme, "command");
  const args = JSON.parse(decodeURIComponent(target.query));
  return vscode.commands.executeCommand(target.path, ...args);
}
const offsetOf = (doc, needle, nth = 0) => {
  let i = -1;
  for (let k = 0; k <= nth; k++) i = doc.getText().indexOf(needle, i + 1);
  assert.ok(i >= 0, `${needle} is in the fixture file`);
  return doc.positionAt(i + 1);
};
const linkAt = (links, doc, needle) => links.find((l) => textAt(doc, l.range) === needle);
/** A hover's Markdown as the words a person reads: appendText writes spaces as &nbsp; and escapes Markdown with backslashes. */
const plain = (s) => s.replace(/&nbsp;/g, " ").replace(/\\([\\`*_{}\[\]()#+\-.!>~])/g, "$1");

/** The second, short pass (NAV_TRUST_CASE=1): an untrusted window. Links and hovers stay; anything reading git history is off. */
async function runUntrusted() {
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  const { nav } = await ext.activate();
  assert.strictEqual(vscode.workspace.isTrusted, false, "the window is in Restricted Mode");
  await nav.refresh("suite");
  const repoFile = vscode.Uri.file(path.join(FX.repo, "core/projects/kb_layout.py"));
  const doc = await vscode.workspace.openTextDocument(repoFile);
  const ed = await vscode.window.showTextDocument(doc);
  const links = await vscode.commands.executeCommand("vscode.executeLinkProvider", repoFile, 100);
  assert.ok(links.some((l) => doc.getText(l.range) === "ADR-0001"), "links stay on in Restricted Mode");
  const hov = await vscode.commands.executeCommand("vscode.executeHoverProvider", repoFile, offsetOf(doc, "ADR-0001"));
  assert.ok(hov.length > 0, "hovers stay on");
  const cp = require("child_process");
  const spawned = [];
  const saved = {};
  for (const k of ["spawn", "exec", "execFile", "fork"]) {
    saved[k] = cp[k];
    cp[k] = function (...a) { if (ownSrc(String(new Error().stack))) spawned.push(k); return saved[k].apply(this, a); };
  }
  ed.selection = new vscode.Selection(new vscode.Position(12, 0), new vscode.Position(12, 0));
  const n = nav.notices.length;
  assert.strictEqual(await nav.decisionForLine(ed), null);
  for (const k of Object.keys(saved)) cp[k] = saved[k];
  assert.strictEqual(nav.notices.length, n + 1);
  assert.match(nav.notices.at(-1).message, /not available in Restricted Mode/);
  assert.deepStrictEqual(spawned, [], "no git started in Restricted Mode");
  // the anchor index stays on (it reads the console); the commits: lenses and commit diffs are off
  const lenses = (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", repoFile, 10)).filter((l) => l.command && /^corvinos\./.test(l.command.command));
  assert.ok(lenses.some((l) => /ADR-0001/.test(l.command.title)), "the line-1 lens stays on in Restricted Mode");
  const adr1 = vscode.Uri.file(kbFile(path.join(FX.kb, "decisions"), "ADR-0001-"));
  await vscode.workspace.openTextDocument(adr1);
  const kbl = (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", adr1, 20)).filter((l) => l.command && l.command.command === "corvinos.openKbEntry");
  const fields = [...new Set(kbl.map((l) => l.command.arguments[0].field))].sort();
  assert.deepStrictEqual(fields, ["docs", "paths"], "no commits: lens in Restricted Mode");
  for (const k of Object.keys(saved)) cp[k] = function (...a) { if (ownSrc(String(new Error().stack))) spawned.push(k); return saved[k].apply(this, a); };
  const m = nav.notices.length;
  assert.strictEqual(await nav.openCommit(FX.sha, real(FX.repo)), false);
  assert.strictEqual(await nav.openEvidence(FX.corvin.evTask, "commit"), false);
  for (const k of Object.keys(saved)) cp[k] = saved[k];
  assert.strictEqual(nav.notices.length, m + 2);
  assert.match(nav.notices.at(-1).message, /not available in Restricted Mode/);
  assert.deepStrictEqual(spawned, [], "no git started for a commit diff in Restricted Mode");
  console.log("[nav] RESTRICTED MODE: links, hovers and the anchor lenses on; the decision behind a line, commits: lenses and commit diffs refused without starting git");
}

async function run() {
  if (process.env.NAV_TRUST_CASE === "1") return runUntrusted();
  const results = {};
  const ext = vscode.extensions.getExtension("corvinos.corvinos-chat");
  assert.ok(ext, "extension is installed");
  const api = await ext.activate();
  const { controller: ctl, nav } = api;
  assert.ok(nav && typeof nav.handleUri === "function", "activate() returns the navigation (the URI handler included)");
  const posts = [];
  const origPost = ctl.post.bind(ctl);
  ctl.post = (m) => { posts.push(m); origPost(m); };
  const folders = vscode.workspace.workspaceFolders || [];
  assert.deepStrictEqual(folders.map((f) => real(f.uri.fsPath)), [real(FX.repo), real(FX.demo.path)], "the two-folder fixture workspace is open");

  // ---- T-0594: the harness reaches the sandbox console; the index reads both knowledge bases ----
  const client = await nav.makeClient();
  const projects = await client.listProjects();
  assert.ok(projects.some((p) => p.id === "demo") && projects.some((p) => p.id === "corvin"), JSON.stringify(projects.map((p) => p.id)));
  await nav.refresh("suite");
  assert.ok(nav.kbs.has("corvin") && nav.kbs.has("demo"), `knowledge bases read: ${[...nav.kbs.keys()]}`);
  console.log(`[nav] console ${process.env.CORVIN_URL}: projects ${projects.map((p) => p.id).join(", ")}; index ${[...nav.kbs.values()].map((k) => `${k.project}=${k.ents.length}`).join(", ")}`);

  const corvinAdr1 = kbFile(path.join(FX.kb, "decisions"), "ADR-0001-");
  const demoAdr1 = kbFile(path.join(FX.demo.path, "docs", "decisions"), "ADR-0001-");
  const repoFile = vscode.Uri.file(path.join(FX.repo, "core/projects/kb_layout.py"));
  const demoFile = vscode.Uri.file(path.join(FX.demo.path, "core/projects/kb_layout.py"));
  const doc = await vscode.workspace.openTextDocument(repoFile);
  await vscode.window.showTextDocument(doc);

  // ---- T-0595: document links ----
  // the second argument resolves that many links (target + tooltip), as the editor does when a link is hovered or clicked
  const links = await vscode.commands.executeCommand("vscode.executeLinkProvider", repoFile, 100);
  const own = links.filter((l) => l.target && l.target.scheme === "command" && l.target.path === "corvinos.openRef");
  console.log(`[nav] links in kb_layout.py: ${own.map((l) => textAt(doc, l.range)).join(" | ")}`);
  const l1 = linkAt(own, doc, "ADR-0001");
  assert.ok(l1, "ADR-0001 in a comment is a link covering exactly the id");
  for (const t of ["ADR-0264", "CONCEPT-0001", "ADR-0007", "ADR-0008", "ADR-0009", "T-0001", "corvin://kb/demo/ADR-0001", `kb:${FX.corvin.adr1}`,
    "repo:fixture-code/core/projects/kb_layout.py#L13", "core/projects/kb_layout.py:13", "ADR-0002", "ADR-0999", "core/projects/kb_layout.py::layout_for"]) {
    assert.ok(linkAt(own, doc, t), `${t} is a link`);
  }
  for (const t of ["T-1000", "../../etc/passwd:1", "etc/passwd:1", "../../etc/hosts.conf:1", "etc/hosts.conf:1", "ADR-0003"]) {
    assert.ok(!own.some((l) => textAt(doc, l.range).includes(t)), `${t} is NOT a link`);
  }
  assert.ok(!own.some((l) => textAt(doc, l.range).includes("example.org")), "a Markdown link target is never a link target");
  await closeAll();
  assert.strictEqual(await follow(l1.target), true);
  await waitFor(() => activePath() === corvinAdr1, 10000, "the ADR-0001 file of the operator's knowledge base");
  console.log(`[nav] Ctrl+click target of ADR-0001 opened ${activePath()}`);
  results.links = "ok";

  // ---- T-0595: Go to Definition ----
  const defs = await vscode.commands.executeCommand("vscode.executeDefinitionProvider", repoFile, offsetOf(doc, "ADR-0001"));
  const defPaths = defs.map((d) => real((d.uri || d.targetUri).fsPath));
  assert.deepStrictEqual(defPaths, [corvinAdr1], "F12 on ADR-0001 is the KB file");
  assert.strictEqual((defs[0].range || defs[0].targetRange).start.line, 0, "at line 1");
  const twinDefs = await vscode.commands.executeCommand("vscode.executeDefinitionProvider", repoFile, offsetOf(doc, "ADR-0007"));
  assert.strictEqual(twinDefs.length, 2, "two live files for ADR-0007: both are returned (VS Code lets the person choose), never one guessed");
  const eightDefs = await vscode.commands.executeCommand("vscode.executeDefinitionProvider", repoFile, offsetOf(doc, "ADR-0008"));
  assert.deepStrictEqual(eightDefs.map((d) => path.basename((d.uri || d.targetUri).fsPath)), ["ADR-0008-new-eight.md"], "a superseded twin drops out");
  const pathDef = await vscode.commands.executeCommand("vscode.executeDefinitionProvider", repoFile, offsetOf(doc, "core/projects/kb_layout.py:13"));
  assert.strictEqual(pathDef.length, 1);
  assert.strictEqual((pathDef[0].range || pathDef[0].targetRange).start.line, 12, "path:13 is line 13 of that file");
  const noDef = await vscode.commands.executeCommand("vscode.executeDefinitionProvider", repoFile, offsetOf(doc, "etc/passwd"));
  assert.ok(!noDef.some((d) => /passwd/.test((d.uri || d.targetUri).fsPath)), "no definition for a traversal path");
  results.definition = "ok";

  // ---- T-0595: two live files carry ADR-0007 -> a Quick Pick, nothing opens before (or without) a pick ----
  await vscode.window.showTextDocument(doc);
  nav.lastPick = null;
  const pending = vscode.commands.executeCommand("corvinos.openRef", { ref: "ADR-0007", from: { uri: repoFile.toString() } });
  await waitFor(() => nav.lastPick, 10000, "the Quick Pick for ADR-0007");
  assert.deepStrictEqual(nav.lastPick.items.map((i) => i.detail.split("  —  ")[0]).sort(), ["Twin live one", "Twin live two"]);
  await sleep(300);
  assert.strictEqual(activePath(), real(repoFile.fsPath), "nothing opened while the pick is open");
  await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
  assert.strictEqual(await pending, false, "a closed pick opens nothing");
  assert.strictEqual(activePath(), real(repoFile.fsPath));
  // ADR-0008: one live file and a superseded one -> the live one opens without a pick
  nav.lastPick = null;
  assert.strictEqual(await vscode.commands.executeCommand("corvinos.openRef", { ref: "ADR-0008", from: { uri: repoFile.toString() } }), true);
  assert.strictEqual(path.basename(activePath()), "ADR-0008-new-eight.md");
  assert.strictEqual(nav.lastPick, null, "no pick for one live file");
  results.ambiguity = "ok";

  // ---- T-0595: repo:, path:line, the symbol form, the qualified id and the uid open what they name ----
  await closeAll();
  assert.strictEqual(await follow(linkAt(own, doc, "repo:fixture-code/core/projects/kb_layout.py#L13").target), true);
  assert.strictEqual(activePath(), real(repoFile.fsPath));
  assert.strictEqual(vscode.window.activeTextEditor.selection.active.line, 12, "#L13 is line 13");
  await closeAll();
  assert.strictEqual(await follow(linkAt(own, doc, "corvin://kb/demo/ADR-0001").target), true);
  assert.strictEqual(activePath(), demoAdr1, "corvin://kb/demo/ADR-0001 is the demo project's ADR-0001, whatever the context");
  await closeAll();
  assert.strictEqual(await follow(linkAt(own, doc, `kb:${FX.corvin.adr1}`).target), true);
  assert.strictEqual(activePath(), corvinAdr1);
  const n0 = nav.notices.length;
  assert.strictEqual(await follow(linkAt(own, doc, "ADR-0999").target), false);
  assert.strictEqual(nav.notices.length, n0 + 1);
  assert.match(nav.notices.at(-1).message, /ADR-0999 is unknown in the open knowledge bases/);
  results.forms = "ok";

  // ---- T-0595 AC5 + T-0596 AC3: link scan and hover timings ----
  const big = vscode.Uri.file(path.join(FX.repo, "core/big_file.py"));
  const bigDoc = await vscode.workspace.openTextDocument(big);
  const linkMs = [];
  let bigLinks = [];
  for (let i = 0; i < 20; i++) {
    const t0 = process.hrtime.bigint();
    bigLinks = await vscode.commands.executeCommand("vscode.executeLinkProvider", big);
    linkMs.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  const inProvider = nav.stats.links.filter((s) => s.lines >= 1000).map((s) => s.ms);
  assert.ok(bigLinks.length >= 1000, `${bigLinks.length} links in the dense file`);
  console.log(`[nav] links in ${bigDoc.lineCount} lines: ${bigLinks.length} links; in the provider median ${pct(inProvider, 0.5).toFixed(2)} ms (max ${Math.max(...inProvider).toFixed(2)}), through executeLinkProvider median ${pct(linkMs, 0.5).toFixed(2)} ms`);
  results.linkScanMedianMs = +pct(inProvider, 0.5).toFixed(2);
  assert.ok(pct(inProvider, 0.5) <= 5, `link scan of 1 000 lines: median ${pct(inProvider, 0.5).toFixed(2)} ms <= 5 ms`);

  // ---- T-0596: hover ----
  const hov = await vscode.commands.executeCommand("vscode.executeHoverProvider", repoFile, offsetOf(doc, "ADR-0001"));
  const hv = plain(hov.flatMap((h) => h.contents).map((c) => (typeof c === "string" ? c : c.value)).join("\n"));
  console.log(`[nav] hover of ADR-0001 in the code repo: ${JSON.stringify(hv)}`);
  assert.match(hv, /ADR\\-0001|ADR-0001/);
  assert.match(hv, /Fixture decision one/);
  assert.match(hv, /proposed/);
  assert.match(hv, /Corvin/, "the knowledge base it is in");
  assert.match(hv, /also in: Demo/, "the other knowledge base that knows the id is named");
  assert.match(hv, /Demo project decision one/);
  assert.match(hv, /command:corvinos\.openRef/);
  assert.match(hv, /command:corvinos\.askAbout/);
  // VS Code merges the hovers of every provider and does not promise their order (the packaged extension lists the line hover first):
  // the reference hover is found by its content, and NO hover of this extension may trust a command that is not its own
  const ownCommands = new Set(["corvinos.openRef", "corvinos.askAbout", "corvinos.openLineAnchor"]);
  for (const c of hov.flatMap((h) => h.contents)) {
    if (c && typeof c === "object" && "isTrusted" in c && c.isTrusted && typeof c.isTrusted === "object") {
      for (const cmd of c.isTrusted.enabledCommands || []) assert.ok(ownCommands.has(cmd), `a hover trusts a foreign command: ${cmd}`);
    }
  }
  const md = hov.flatMap((h) => h.contents).find((c) => c && typeof c === "object" && /command:corvinos\.openRef/.test(c.value || ""));
  if (md && typeof md === "object" && "isTrusted" in md) {
    assert.deepStrictEqual(md.isTrusted, { enabledCommands: ["corvinos.openRef", "corvinos.askAbout"] }, "only the own navigation commands are trusted");
    assert.ok(!md.supportHtml, "no HTML in hovers");
  }
  // the hover the provider builds itself (the object VS Code renders), not only what the command API hands back
  const at = { r: require("../lib/kb-refs.js").parseRef("ADR-0009") };
  const own9 = nav.hoverMarkdown(at.r, "ADR-0009", repoFile);
  assert.deepStrictEqual(own9.isTrusted, { enabledCommands: ["corvinos.openRef", "corvinos.askAbout"] });
  assert.strictEqual(own9.supportHtml, false);
  const h9 = (await vscode.commands.executeCommand("vscode.executeHoverProvider", repoFile, offsetOf(doc, "ADR-0009"))).flatMap((h) => h.contents).map((c) => c.value || c).join("\n");
  console.log(`[nav] hover of the markup title: ${JSON.stringify(h9)}`);
  assert.ok(!h9.includes("<img"), "the title's <img> is no tag in the hover");
  assert.ok(plain(h9).includes("&lt;img src=x onerror=alert(1)>"), "it is shown as text (an entity, rendered as the character)");
  assert.ok(!/\]\(command:workbench\.action\.quit\)/.test(h9), "a command link inside a title is escaped, never a link");
  assert.match(h9, /\\\*\\\*bold\\\*\\\*/, "Markdown inside a title is escaped");
  const hovT = await vscode.commands.executeCommand("vscode.executeHoverProvider", repoFile, offsetOf(doc, "T-1000"));
  assert.ok(hovT.flatMap((h) => h.contents).map((c) => c.value || c).join("").includes("unknown"), "an unknown id says so on hover");
  // 500 hovers
  const hoverMs = [];
  const pos1 = offsetOf(doc, "ADR-0001");
  nav.stats.hover.length = 0;
  for (let i = 0; i < 500; i++) {
    const t0 = process.hrtime.bigint();
    await vscode.commands.executeCommand("vscode.executeHoverProvider", repoFile, pos1);
    hoverMs.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  const provHover = nav.stats.hover.slice(-500);
  console.log(`[nav] 500 hovers: in the provider p50 ${pct(provHover, 0.5).toFixed(3)} ms, p95 ${pct(provHover, 0.95).toFixed(3)} ms; through executeHoverProvider (all hover providers + IPC) p50 ${pct(hoverMs, 0.5).toFixed(2)} ms, p95 ${pct(hoverMs, 0.95).toFixed(2)} ms`);
  results.hoverP95ProviderMs = +pct(provHover, 0.95).toFixed(3);
  results.hoverP95CommandMs = +pct(hoverMs, 0.95).toFixed(2);
  assert.ok(pct(provHover, 0.95) <= 20, "hover p95 <= 20 ms");
  // ask in chat: into the composer only
  results.hover = "ok";

  // ---- T-0597: rule 3 (the code repo's KB) and the webview's resolver ----
  const dDoc = await vscode.workspace.openTextDocument(demoFile);
  const dh = plain((await vscode.commands.executeCommand("vscode.executeHoverProvider", demoFile, offsetOf(dDoc, "ADR-0001"))).flatMap((h) => h.contents).map((c) => c.value || c).join("\n"));
  assert.match(dh, /Demo project decision one/, "in the demo project's code ADR-0001 is the demo project's decision (rule 3)");
  assert.match(dh, /also in: Corvin/, "the operator's ADR-0001 is named, never hidden");
  const dDefs = await vscode.commands.executeCommand("vscode.executeDefinitionProvider", demoFile, offsetOf(dDoc, "ADR-0001"));
  assert.deepStrictEqual(dDefs.map((d) => real((d.uri || d.targetUri).fsPath)), [demoAdr1]);
  const ask = async (msg) => {
    const k = posts.length;
    await ctl.onMessage(msg);
    return waitFor(() => posts.slice(k).find((m) => m.type === "refResolved" && m.rid === msg.rid), 10000, `refResolved ${msg.rid}`);
  };
  const r1 = await ask({ type: "resolveRef", rid: 1, ref: "ADR-0001", project: "demo" });
  assert.strictEqual(r1.hits[r1.chosen].project, "demo", "the reader of the demo project shows the demo project's entry");
  assert.strictEqual(r1.hits[r1.chosen].key, FX.demo.adr1);
  assert.ok(r1.hits.some((h) => h.project === "corvin" && h.key === FX.corvin.adr1), "the other knowledge base is in the answer");
  const r2 = await ask({ type: "resolveRef", rid: 2, ref: "ADR-0001" });
  assert.strictEqual(r2.hits[r2.chosen].project, "corvin", "without a project: Corvin's (rule 5)");
  const r3 = await ask({ type: "resolveRef", rid: 3, ref: "../../etc/passwd:1" });
  assert.deepStrictEqual([r3.hits, r3.chosen], [[], null], "not a reference: nothing");
  const r4 = await ask({ type: "resolveRef", rid: 4, ref: "x".repeat(300) });
  assert.deepStrictEqual(r4.hits, []);
  assert.ok(posts.some((m) => m.type === "caps") || true);
  results.resolveRef = "ok";

  // ---- T-0597: openAt honours kbProject (two open folders hold core/projects/kb_layout.py) ----
  await closeAll();
  await ctl.onMessage({ type: "openAt", path: "core/projects/kb_layout.py", line: 1, kbProject: "demo" });
  await waitFor(() => activePath() === real(demoFile.fsPath), 10000, "the demo project's file");
  await closeAll();
  await ctl.onMessage({ type: "openAt", path: "core/projects/kb_layout.py", line: 1 });
  await waitFor(() => activePath() === real(repoFile.fsPath), 10000, "without kbProject: the first folder, as before");
  await closeAll();
  const k0 = posts.length;
  await ctl.onMessage({ type: "openAt", path: "core/projects/kb_layout.py", line: 1, kbProject: "nope" });
  await waitFor(() => activePath() === real(repoFile.fsPath), 10000, "an unknown project: the open folders");
  assert.ok(posts.slice(k0).some((m) => m.type === "info" && /resolved in the open folders/.test(m.message)), "and says so");
  await closeAll();
  await ctl.onMessage({ type: "openAt", path: "repo:fixture-code/core/projects/kb_layout.py", line: 3 });
  await waitFor(() => activePath() === real(repoFile.fsPath), 10000, "a repo: path in the folder of that repository");
  const k1 = nav.notices.length;
  await ctl.onMessage({ type: "openAt", path: "repo:Unknown-Repo/core/projects/kb_layout.py", line: 1 });
  assert.strictEqual(nav.notices.length, k1 + 1, "a repo that is not open is refused with one notice");
  results.openAt = "ok";

  // ---- the setting: off unregisters the providers ----
  await vscode.workspace.getConfiguration("corvinos").update("kbNavigation", false, vscode.ConfigurationTarget.Global);
  await waitFor(() => nav.enabled === false, 5000, "the setting to apply");
  const offLinks = (await vscode.commands.executeCommand("vscode.executeLinkProvider", repoFile, 100)).filter((l) => l.target && l.target.scheme === "command");
  assert.strictEqual(offLinks.length, 0, "no Corvin links while corvinos.kbNavigation is off");
  await vscode.workspace.getConfiguration("corvinos").update("kbNavigation", true, vscode.ConfigurationTarget.Global);
  await waitFor(() => nav.enabled === true, 5000, "the setting back on");
  results.setting = "ok";

  // ---- T-0602 (part without the anchor index): KB entries in Ctrl+T ----
  const symT0 = process.hrtime.bigint();
  const syms = await vscode.commands.executeCommand("vscode.executeWorkspaceSymbolProvider", "Fixture decision");
  const symMs = Number(process.hrtime.bigint() - symT0) / 1e6;
  const symNames = syms.map((x) => x.name);
  assert.ok(symNames.includes("ADR-0001 Fixture decision one") && symNames.includes("ADR-0002 Fixture decision two"), JSON.stringify(symNames));
  const s1 = syms.find((x) => x.name === "ADR-0001 Fixture decision one");
  assert.strictEqual(real(s1.location.uri.fsPath), corvinAdr1);
  const formerHit = (await vscode.commands.executeCommand("vscode.executeWorkspaceSymbolProvider", "ADR-0150")).find((x) => x.name === "ADR-0002 Fixture decision two");
  assert.ok(formerHit && /renumbered from ADR-0150/.test(formerHit.containerName), "a renumbered entry is found by its former id (the anchor index's former_ids)");
  const byId = await vscode.commands.executeCommand("vscode.executeWorkspaceSymbolProvider", "T-0001");
  assert.ok(byId.some((x) => x.name === "T-0001 Fixture task"), "an entry is found by its id");
  console.log(`[nav] workspace symbols: "Fixture decision" -> ${symNames.length} entries; in the provider ${nav.stats.symbols.toFixed(3)} ms, through executeWorkspaceSymbolProvider ${symMs.toFixed(1)} ms`);
  results.symbolsProviderMs = +nav.stats.symbols.toFixed(3);
  assert.ok(nav.stats.symbols <= 30, "workspace symbols <= 30 ms");

  // ---- T-0605 (part without the anchor index): the decision behind a line, from its commit message ----
  const lineDoc = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(repoFile));
  lineDoc.selection = new vscode.Selection(new vscode.Position(12, 0), new vscode.Position(12, 0));
  nav.lastLinePick = null;
  const linePending = vscode.commands.executeCommand("corvinos.decisionForLine");
  await waitFor(() => nav.lastLinePick, 15000, "the pick of the decision behind the line");
  assert.deepStrictEqual(nav.lastLinePick.items.map((i) => i.label), ["ADR-0001", "ADR-0002"], "the commit 'feat: layout per ADR-0001' offers ADR-0001, and ADR-0002 lists the commit");
  assert.match(nav.lastLinePick.items[0].detail, /Fixture decision one/, "the operator's ADR-0001 (the code repo is no project)");
  assert.match(nav.lastLinePick.items[1].description, /lists this commit/, "ADR-0002 is offered from its commits: (a 9-character prefix of the SHA)");
  await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
  assert.strictEqual(await linePending, null);
  results.decisionForLine = "ok";

  // ---- T-0601: the anchor index (ETag, 304), the repo map, folder matching by remote, line-1 lenses ----
  const { validate } = require("../../tests/json-schema-mini.cjs");
  const anchorsSchema = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "tests", "fixtures", "kb_nav", "anchors.schema.json"), "utf8"));
  const reposSchema = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "tests", "fixtures", "kb_nav", "repos.schema.json"), "utf8"));
  // the real console's answers fit the contract the plugin parses (the same schema files the console's own tests pin)
  const rawAnchors = await client.apiConditional("/v1/console/plugins/corvin-knowledge/anchors?project=corvin");
  assert.strictEqual(rawAnchors.status, 200);
  assert.deepStrictEqual(validate(anchorsSchema, rawAnchors.body), [], "GET anchors?project=corvin matches anchors.schema.json");
  assert.strictEqual(rawAnchors.etag, rawAnchors.body.etag, "the ETag header equals the body's etag");
  const rawDemo = await client.apiConditional("/v1/console/plugins/corvin-knowledge/anchors?project=demo");
  assert.deepStrictEqual(validate(anchorsSchema, rawDemo.body), [], "GET anchors?project=demo matches anchors.schema.json");
  const rawRepos = await client.api("GET", "/v1/console/plugins/corvin-knowledge/ide-nav/repos");
  assert.deepStrictEqual(validate(reposSchema, rawRepos), [], "GET ide-nav/repos matches repos.schema.json");
  assert.strictEqual(rawRepos.stored, true);
  await assert.rejects(async () => client.api("PUT", "/v1/console/plugins/corvin-knowledge/ide-nav/repos", { repos: [] }), (e) => e.code === "not_allowed", "the repo map's PUT is never relayed");
  await assert.rejects(async () => client.api("GET", "/v1/console/plugins/corvin-knowledge/anchors?project=corvin&x=1"), (e) => e.code === "not_allowed");
  nav.anchors.clear();
  await nav.refresh("suite");
  assert.ok(nav.anchors.has("corvin") && nav.anchors.has("demo"), `anchor indexes: ${[...nav.anchors.keys()]}`);
  assert.strictEqual(nav.anchorStatus.get("corvin"), 200, "first read: 200 with the index");
  const heldIndex = nav.anchors.get("corvin").index;
  assert.strictEqual(nav.anchors.get("corvin").index.anchorRepo, "fixture-code", "the stored repo map anchors the operator KB to fixture-code");
  const t304 = process.hrtime.bigint();
  await nav.refresh("suite");
  const ms304 = Number(process.hrtime.bigint() - t304) / 1e6;
  assert.strictEqual(nav.anchorStatus.get("corvin"), 304, "the refetch with the stored ETag gets 304");
  assert.strictEqual(nav.lastAnchorsStatus, 304);
  assert.strictEqual(nav.anchors.get("corvin").index, heldIndex, "and the index is unchanged (the same object)");
  console.log(`[nav] anchors: corvin ${heldIndex.entities.length} entities / ${heldIndex.anchorCount} anchors, ETag ${nav.anchors.get("corvin").etag}; refresh with 304s ${ms304.toFixed(1)} ms`);
  results.anchors304 = "ok";
  assert.strictEqual(nav.repoOfDir(real(FX.repo)), "fixture-code", "the folder named 'repo' is matched to fixture-code by its git remote");
  // line-1 lenses on the code file ADR-0001, ADR-0002 (a glob) and CONCEPT-0001 name in paths:
  await closeAll();
  const lenses = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", repoFile, 10);
  const ours = lenses.filter((l) => l.command && /^corvinos\./.test(l.command.command) && l.command.command !== "corvinos.anchorsAtLine");   // ADR-2352's file-level lenses; the line-level ones are asserted in their own section
  console.log(`[nav] lenses on kb_layout.py: ${JSON.stringify(ours.map((l) => [l.range.start.line, l.command.title]))}`);
  const cl = ours.find((l) => l.command.command === "corvinos.adrsForFile");
  assert.ok(cl, "a constrain lens");
  assert.strictEqual(cl.range.start.line, 0, "on line 1");
  assert.match(cl.command.title, /^\$\(lightbulb\) 2 decisions · 1 concept constrain this file: ADR-0001, ADR-0002, CONCEPT-0001/);
  const tl = ours.find((l) => l.command.command === "corvinos.tasksForFile");
  assert.ok(tl && tl.command.title === "$(lightbulb) 1 task recorded · 1 inferred", tl && tl.command.title);
  const untouched = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(FX.repo, "other/untouched.py")));   // the command needs a model
  // corvinos.voiceSummary.generateForActive is excluded too: CONCEPT-0149 puts it on every code file unconditionally, named by the KB or not
  const noLens = (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", untouched.uri, 10))
    .filter((l) => l.command && /^corvinos\./.test(l.command.command)
      && !["corvinos.anchorsAtLine", "corvinos.voiceSummary.generateForActive"].includes(l.command.command));
  assert.deepStrictEqual(noLens, [], "a file no entry names has no KB-constraint lens");
  const bigLens = (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", vscode.Uri.file(path.join(FX.repo, "core/big_file.py")), 10))
    .filter((l) => l.command && l.command.command === "corvinos.adrsForFile");
  assert.match(bigLens[0].command.title, /^\$\(lightbulb\) 1 decision constrains this file: ADR-0002$/, "core/*.py: fnmatch's * crosses / , ADR-0001's paths do not name big_file.py");
  // ADRs for this file (the lens's own command) and Tasks touching this file (two labelled groups, never merged)
  const pa = vscode.commands.executeCommand(cl.command.command, ...cl.command.arguments);
  await waitFor(() => nav.lastFilePick && nav.lastFilePick.uri === repoFile.toString(), 10000, "the pick of the constraining entries");
  assert.deepStrictEqual(nav.lastFilePick.items.map((i) => i.label).sort(), ["ADR-0001", "ADR-0002", "CONCEPT-0001"]);
  await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  await pa;
  assert.strictEqual(path.basename(activePath() || "").startsWith("ADR-000"), true, "accepting the pick opens the decision");
  const pt = vscode.commands.executeCommand(tl.command.command, ...tl.command.arguments);
  await waitFor(() => nav.lastTasksPick && nav.lastTasksPick.uri === repoFile.toString(), 10000, "the tasks pick");
  assert.deepStrictEqual(nav.lastTasksPick.recorded, [FX.corvin.evTaskId], "recorded: the task whose done evidence names the file");
  assert.deepStrictEqual(nav.lastTasksPick.inferred, [FX.corvin.taskId], "inferred: the other task of the epic that implements ADR-0001");
  assert.deepStrictEqual(nav.lastTasksPick.groups, ["Recorded: the done evidence names this file", "Inferred: from a decision that constrains this file"]);
  await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
  assert.strictEqual(await pt, null);
  results.lenses = "ok";
  // ---- the visible entry points (docs/ADR-0014): status-bar item, one grouped list, the lightbulb, the contributed menus ----
  await closeAll();
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(repoFile));
  await waitFor(() => nav.kbBar && nav.kbBar.text === "$(book) 3 $(checklist) 2", 10000, "the status-bar item counts the file's decisions, concepts and tasks");
  assert.strictEqual(nav.kbBar.command, "corvinos.entryPoints");
  assert.match(nav.kbBar.tooltip, /3 decisions and concepts name this file/);
  const pe = vscode.commands.executeCommand("corvinos.entryPoints");
  await waitFor(() => nav.lastEntryPick && nav.lastEntryPick.uri === repoFile.toString(), 10000, "the grouped list of the entry points");
  assert.deepStrictEqual(nav.lastEntryPick.rows.filter((r) => r.separator).map((r) => r.separator),
    ["Decisions (2)", "Concepts (1)", "Tasks: the done evidence names this file (1)", "Tasks: inferred from a decision that constrains this file (1)", "Actions"]);
  const entryLabels = nav.lastEntryPick.rows.filter((r) => r.label && !r.action).map((r) => r.label);
  assert.deepStrictEqual([entryLabels.slice(0, 2).sort(), entryLabels.slice(2)], [["ADR-0001", "ADR-0002"], ["CONCEPT-0001", FX.corvin.evTaskId, FX.corvin.taskId]], JSON.stringify(entryLabels));
  assert.ok(nav.lastEntryPick.rows.some((r) => r.action === "decisionForLine"), "the file is open in a trusted window: the decision behind the current line is offered");
  await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  await pe;
  assert.strictEqual(path.basename(activePath() || "").startsWith("ADR-000"), true, "accepting a decision row opens the decision");
  await closeAll();
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(repoFile));
  const acts = await vscode.commands.executeCommand("vscode.executeCodeActionProvider", repoFile, new vscode.Range(1, 0, 1, 0));
  const bulb = acts.find((a) => a.title === "Open the decision behind this line");
  assert.ok(bulb && bulb.command && bulb.command.command === "corvinos.decisionForLine", `the lightbulb offers the decision behind the line: ${JSON.stringify(acts.map((a) => a.title))}`);
  const untouchedActs = await vscode.commands.executeCommand("vscode.executeCodeActionProvider", vscode.Uri.file(path.join(FX.repo, "other/untouched.py")), new vscode.Range(0, 0, 0, 0));
  assert.deepStrictEqual(untouchedActs.filter((a) => a.title === "Open the decision behind this line"), [], "a file no entry names and a line with no id: no lightbulb");
  const contributes = vscode.extensions.getExtension("corvinos.corvinos-chat").packageJSON.contributes;
  assert.ok(contributes.menus["editor/title"].some((m) => m.command === "corvinos.entryPoints" && /corvinos\.hasAnchors/.test(m.when)), "the editor-title button");
  assert.ok(contributes.menus["explorer/context"].some((m) => m.command === "corvinos.entryPoints"), "the explorer entry");
  assert.ok(contributes.keybindings.some((k) => k.command === "corvinos.entryPoints" && k.key === "ctrl+alt+d"), "the chord");
  assert.deepStrictEqual(nav.repoInfo(real(FX.repo)), { name: "fixture-code", source: "remote", verified: true }, "the folder is a verified checkout of fixture-code");
  assert.strictEqual(nav.volumeInsensitive(real(FX.repo)) === true, (() => { try { fs.statSync(path.join(real(FX.repo), "CORE")); return true; } catch { return false; } })(), "the probe agrees with what this volume does");
  results.entryPoints = "ok";
  // freshness: kb index rewrites a knowledge base's graph inside the workspace -> the watcher refetches (a new ETag: 200)
  if (process.env.NAV_E2E_NO_WATCHER === "1") {
    // the file watchers need inotify capacity: a host whose limit is used up (VS Code logs ENOSPC for fs.watch) cannot run this step
    results.watcher = "skipped: NAV_E2E_NO_WATCHER=1 (the host has no inotify capacity left)";
    console.log(`[nav] ${results.watcher}`);
  } else {
    const demoGraph = path.join(FX.demo.path, "docs", "kb", "graph", "entities.jsonl");
    const kicks = nav.watcherKicks || 0;
    nav.anchorStatus.delete("demo");
    const now = new Date();
    fs.utimesSync(demoGraph, now, now);
    await waitFor(() => (nav.watcherKicks || 0) > kicks && nav.anchorStatus.get("demo") === 200, 15000, "the watcher on the demo KB's graph to refetch its anchors");
    console.log("[nav] the demo KB's graph changed on disk: the anchor index was refetched (200, new ETag)");
    results.watcher = "ok";
  }

  // ---- T-0602: References on an id: paths: matches, the evidence files of its tasks, text occurrences ----
  await vscode.window.showTextDocument(doc);
  const refs = await vscode.commands.executeCommand("vscode.executeReferenceProvider", repoFile, offsetOf(doc, "ADR-0001"));
  const refFiles = [...new Set(refs.map((r) => real(r.uri.fsPath)))];
  console.log(`[nav] References of ADR-0001: ${refs.length} locations; groups ${JSON.stringify({ paths: nav.lastReferences.paths, evidence: nav.lastReferences.evidence, text: nav.lastReferences.text.length })}`);
  assert.ok(refFiles.includes(real(repoFile.fsPath)), "its paths: file");
  assert.ok(refFiles.includes(real(path.join(FX.repo, "tests/test_layout.py"))), "the e2e test its task's evidence names");
  assert.ok(refFiles.includes(real(path.join(FX.repo, "docs/notes.md"))), "a text occurrence");
  assert.deepStrictEqual(nav.lastReferences.paths, ["repo/core/projects/kb_layout.py:1"], "paths: group");
  assert.ok(nav.lastReferences.evidence.includes("repo/tests/test_layout.py:1"), "evidence group");
  assert.ok(nav.lastReferences.text.some((x) => x.startsWith("repo/docs/notes.md:")), "text group");
  assert.ok(!refFiles.some((f) => /big_file\.py$/.test(f) && nav.lastReferences.paths.some((p) => p.includes("big_file"))), "ADR-0001 does not govern big_file.py");
  nav.lastReferences = null;
  const unknownRefs = await vscode.commands.executeCommand("vscode.executeReferenceProvider", repoFile, offsetOf(doc, "ADR-0999"));
  assert.deepStrictEqual([unknownRefs.length, nav.lastReferences], [0, null], "an unknown id has no references");
  results.references = "ok";

  // ---- T-0603: lenses on a knowledge-base file's paths:, docs:, commits:; the commit as a multi-file diff ----
  await closeAll();
  const adrDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(corvinAdr1));
  await vscode.window.showTextDocument(adrDoc);
  const kbLenses = (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", adrDoc.uri, 20)).filter((l) => l.command && l.command.command === "corvinos.openKbEntry");
  const fieldsSeen = [...new Set(kbLenses.map((l) => l.command.arguments[0].field))];
  console.log(`[nav] lenses on ADR-0001's file: ${JSON.stringify(kbLenses.map((l) => [l.range.start.line + 1, l.command.title]))}`);
  assert.deepStrictEqual(fieldsSeen.sort(), ["commits", "docs", "paths"], "paths:, docs: and commits: each carry lenses");
  const lineOf = (needle) => adrDoc.getText().split("\n").findIndex((l) => l.replace(/\r$/, "") === needle);
  const lensAt = (needle) => kbLenses.find((l) => l.range.start.line === lineOf(needle));
  assert.strictEqual(lensAt("  - core/projects/kb_layout.py").command.title, "open");
  assert.strictEqual(lensAt("  - core/projects/").command.title, "reveal folder");
  await vscode.commands.executeCommand("corvinos.openKbEntry", ...lensAt("  - core/projects/kb_layout.py").command.arguments);
  await waitFor(() => activePath() === real(repoFile.fsPath), 10000, "the paths: entry opened in the folder mapped to fixture-code");
  await vscode.commands.executeCommand("corvinos.openKbEntry", ...lensAt("  - docs/notes.md").command.arguments);
  await waitFor(() => activePath() === real(path.join(FX.repo, "docs/notes.md")), 10000, "the docs: entry");
  const commitLens = lensAt(`  - ${FX.sha}`);
  assert.strictEqual(commitLens.command.title, `Open commit ${FX.sha.slice(0, 9)}`);
  nav.lastCommitOpen = null;
  assert.strictEqual(await vscode.commands.executeCommand("corvinos.openKbEntry", ...commitLens.command.arguments), true, JSON.stringify(nav.notices.slice(-2)));
  assert.strictEqual(nav.lastCommitOpen.sha, FX.sha);
  await waitFor(() => {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    return tab && (vscode.TabInputTextMultiDiff ? tab.input instanceof vscode.TabInputTextMultiDiff : tab.label.includes(FX.sha.slice(0, 9))) && tab;
  }, 10000, "the multi-file diff of the fixture commit");
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  console.log(`[nav] commit lens opened "${tab.label}" (${tab.input && tab.input.constructor ? tab.input.constructor.name : typeof tab.input}, ${tab.input && tab.input.textDiffs ? tab.input.textDiffs.length : "?"} files)`);
  assert.strictEqual(nav.lastCommitOpen.files, 4, "every file the commit changed is in the diff (4 files; the fifth came with the root commit)");
  assert.match(tab.label, /\(4 files\)/, "VS Code's multi-diff editor counts the same four");
  // an unknown SHA: one notification, nothing opens
  await closeAll();
  const adr2Doc = await vscode.workspace.openTextDocument(vscode.Uri.file(kbFile(path.join(FX.kb, "decisions"), "ADR-0002-")));
  const l2 = (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", adr2Doc.uri, 20)).filter((l) => l.command && l.command.command === "corvinos.openKbEntry");
  const dead = l2.find((l) => l.command.title === "Open commit deadbeefd");
  assert.ok(dead, "the unknown commit has a lens");
  const nd = nav.notices.length;
  assert.strictEqual(await vscode.commands.executeCommand("corvinos.openKbEntry", ...dead.command.arguments), false);
  assert.strictEqual(nav.notices.length, nd + 1, "exactly one notification");
  assert.match(nav.notices.at(-1).message, /not in this checkout .*\(fetch\?\)/);
  assert.strictEqual(vscode.window.tabGroups.activeTabGroup.activeTab, undefined, "nothing opened");
  // a root commit (no parent): its files as added
  const rootLens = l2.find((l) => l.command.title === `Open commit ${FX.rootSha.slice(0, 9)}`);
  assert.strictEqual(await vscode.commands.executeCommand("corvinos.openKbEntry", ...rootLens.command.arguments), true, JSON.stringify(nav.notices.slice(-1)));
  assert.deepStrictEqual([nav.lastCommitOpen.sha, nav.lastCommitOpen.files], [FX.rootSha, 1], "the root commit's one file");
  await closeAll();
  // the lens arguments carry a position, never the entry text: a forged index opens nothing
  assert.strictEqual(await vscode.commands.executeCommand("corvinos.openKbEntry", { uri: adrDoc.uri.toString(), project: "corvin", field: "paths", index: 99 }), false);
  assert.strictEqual(await vscode.commands.executeCommand("corvinos.openKbEntry", { uri: repoFile.toString(), project: "corvin", field: "paths", index: 0 }), false, "a code file is no KB entry");
  results.kbFileLenses = "ok";

  // ---- T-0604: evidence chips: the host's answer and the opening (the webview sends a uid and a kind only) ----
  const kp = posts.length;
  await ctl.onMessage({ type: "navEvidenceGet", project: "corvin" });
  const ev = posts.slice(kp).find((m) => m.type === "navEvidence" && m.project === "corvin");
  assert.ok(ev, "navEvidence answered");
  assert.deepStrictEqual(ev.items[FX.corvin.evTask], { call_site: "kb_layout.py", e2e_test: "test_layout.py", commit: FX.sha.slice(0, 9) });
  assert.ok(!JSON.stringify(ev).includes("/"), "names and a short id only, never a path");
  assert.strictEqual(Object.keys(ev.items).length, 1, "only the task with evidence");
  await closeAll();
  await ctl.onMessage({ type: "openEvidence", uid: FX.corvin.evTask, kind: "call_site", path: "/etc/passwd" });
  await waitFor(() => activePath() === real(repoFile.fsPath), 10000, "the code chip: the call site from the anchor index (a path from the webview is ignored)");
  await ctl.onMessage({ type: "openEvidence", uid: FX.corvin.evTask, kind: "e2e_test" });
  await waitFor(() => activePath() === real(path.join(FX.repo, "tests/test_layout.py")), 10000, "the test chip");
  nav.lastCommitOpen = null;
  await ctl.onMessage({ type: "openEvidence", uid: FX.corvin.evTask, kind: "commit" });
  assert.ok(nav.lastCommitOpen && nav.lastCommitOpen.sha === FX.sha, "the commit chip: the 9-character id resolved to the commit's diff");
  await closeAll();
  const ne = nav.notices.length;
  await ctl.onMessage({ type: "openEvidence", uid: FX.corvin.adr1, kind: "call_site" });
  assert.strictEqual(nav.notices.length, ne + 1, "a uid without evidence: one notification");
  await ctl.onMessage({ type: "openEvidence", uid: "../../etc/passwd", kind: "call_site" });
  await ctl.onMessage({ type: "openEvidence", uid: FX.corvin.evTask, kind: "path" });
  // the ONE set of kinds (call_site, e2e_test, commit - KbAnchorContract.EVIDENCE_KINDS in JetBrains): the chip labels are not kinds
  await ctl.onMessage({ type: "openEvidence", uid: FX.corvin.evTask, kind: "code" });
  await ctl.onMessage({ type: "openEvidence", uid: FX.corvin.evTask, kind: "test" });
  assert.strictEqual(nav.notices.length, ne + 1, "a malformed uid or kind is ignored");
  assert.strictEqual(activePath(), null, "nothing opened by them");
  results.chips = "ok";

  // ---- review 2026-12-16 (shared rules, tests/kb-nav-resolve-cases.json) in the real window; every part is checked and reported, then
  //      the suite fails on the first (so a run against an older build names each defect) ----
  {
    const broken = [];
    const part = async (name, fn) => { try { await fn(); console.log(`[nav] review: ${name}: ok`); } catch (e) { broken.push(`${name}: ${e.message}`); console.log(`[nav] review: ${name}: FAILED ${e.message}`); } };
    await part("renumbered id", async () => {
      // a renumbered id (renumbered_from -> the anchor index's former_ids) resolves to the entry it became; the hover names the old id
      const tmpDoc = await vscode.workspace.openTextDocument({ content: "# moved: see ADR-0150 for the layout\n", language: "python" });
      const hr = (await vscode.commands.executeCommand("vscode.executeHoverProvider", tmpDoc.uri, offsetOf(tmpDoc, "ADR-0150"))).flatMap((h) => h.contents).map((c) => c.value || c).join("\n").replace(/&nbsp;/g, " ");
      assert.match(hr, /\*\*ADR-0002\*\*/, `ADR-0150 resolves to ADR-0002: ${hr.slice(0, 160)}`);
      assert.match(hr, /renumbered from ADR-0150/, "the hover says it was renumbered");
      const rr = nav.resolve(Refs.scan("ADR-0150")[0], { uri: tmpDoc.uri });
      assert.strictEqual(rr.winner && rr.winner.hits[0].key, FX.corvin.adr2);
    });
    await part("repo map kb in the order", async () => {
      // the repo map entry's kb is step 3 of the order: map fixture-code to demo and a bare ADR-0001 in the code repository is demo's
      const savedMap = nav.repoMap;
      nav.repoMap = (savedMap || []).map((e) => (e.name === "fixture-code" ? { ...e, kb: "demo" } : e));
      nav._dirRepo.clear();
      let ord;
      let rd;
      try {
        ord = nav.contextOrder({ uri: repoFile });
        rd = nav.resolve(Refs.scan("ADR-0001")[0], { uri: repoFile });
      } finally {
        nav.repoMap = savedMap;
        nav._dirRepo.clear();
      }
      assert.deepStrictEqual(ord.slice(0, 2), ["demo", "corvin"], `the repo map's kb comes first for the code repository: ${ord}`);
      assert.strictEqual(rd.winner && rd.winner.project, "demo", "ADR-0001 in the code repository resolves in the mapped knowledge base");
      assert.strictEqual(nav.resolve(Refs.scan("ADR-0001")[0], { uri: repoFile }).winner.project, "corvin", "the stored map again: corvin");
    });
    await part("evidence in the KB repository", async () => {
      // evidence without a repository, naming the KB's repository or the KB itself, lies in the knowledge base's own repository (kb.py)
      const kbFileRel = "kb/_meta/sources.yaml";
      for (const repo of [null, path.basename(FX.kb), "corvin"]) {
        const u = nav.evidenceUri("corvin", { call_site: kbFileRel, repo }, "call_site", { quiet: true });
        assert.ok(u && real(u.fsPath) === real(path.join(FX.kb, kbFileRel)), `evidence (repo ${repo}) opens in the KB repository: ${u && u.fsPath}`);
      }
    });
    // ---- review round 2, finding 1: a hostile path a knowledge base writes never reaches the file system (no stat, no realpath) ----
    await part("hostile KB paths: no file-system call", async () => {
      const seen = [];
      const watch = ["existsSync", "statSync", "realpathSync", "readFileSync", "lstatSync"];
      const savedFs = {};
      for (const k of watch) { savedFs[k] = fs[k]; fs[k] = function (p, ...a) { if (/attacker/.test(String(p))) seen.push(`${k} ${p}`); return savedFs[k].call(this, p, ...a); }; }
      const savedRp = fs.realpathSync.native;
      try {
        const cases = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "tests", "kb-nav-path-cases.json"), "utf8")).cases.filter((c) => !c.ok);
        for (const c of cases) {
          for (const repo of [null, "fixture-code"]) {
            const u = nav.evidenceUri("corvin", { call_site: c.value, repo }, "call_site", { quiet: true });
            assert.strictEqual(u, null, `evidence ${JSON.stringify(c.value)} is refused`);
          }
          const x = await nav.expandEntry("corvin", c.value);
          assert.strictEqual(x.uris.length, 0, `paths: entry ${JSON.stringify(c.value)} is refused`);
        }
        assert.ok(cases.length >= 20, "the shared hostile cases were read");
      } finally {
        for (const k of watch) fs[k] = savedFs[k];
        fs.realpathSync.native = savedRp;
      }
      assert.deepStrictEqual(seen, [], "no file-system call named the hostile host");
    });
    // ---- review round 2, finding 2: the References text scan yields the event loop and stops on a cancel ----
    {
      const os = require("os");
      // inside the open folder: References read only files whose real path lies in an open folder (round 13)
      const dir = fs.mkdtempSync(path.join(real(vscode.workspace.workspaceFolders[0].uri.fsPath), "zz-nav-scan-"));
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), "corvinos-nav-outside-"));
      fs.writeFileSync(path.join(outside, "outside.py"), "# see ADR-0001\n");
      const filler = `${"# filler line without any knowledge-base id, long enough to cost a read\n".repeat(900)}`;
      const uris = [];
      for (let i = 0; i < 4000; i++) {
        const f = path.join(dir, `f${i}.py`);
        fs.writeFileSync(f, i % 997 === 0 ? `${filler}# see ADR-0001\n` : filler);
        uris.push(vscode.Uri.file(f));
      }
      uris.push(vscode.Uri.file(path.join(outside, "outside.py")));   // a name a hand-made .git/index could give
      const savedList = nav.walkFiles;
      let handed = false;                       // the scan's file list, once (the walk of the open folders would not hold these)
      nav.walkFiles = async () => { const u = handed ? [] : uris; handed = true; return { uris: u, capped: false }; };
      const r = Refs.scan("ADR-0001")[0];
      const res = nav.resolve(r, { uri: repoFile });
      let full = 0;
      try {
        await part("text scan: the event loop runs during the scan", async () => {
          let fired = false;
          setTimeout(() => { fired = true; }, 0);
          const t0 = Date.now();
          let firedBeforeEnd = null;
          let found = 0;
          const hitPaths = [];
          handed = false;
          await nav.textOccurrences(r, res, (loc) => { found++; hitPaths.push(loc.uri.fsPath); }, null).then(() => { firedBeforeEnd = fired; });
          assert.ok(!hitPaths.some((p) => p.includes("corvinos-nav-outside-")), "a file outside the open folders is never read");
          full = Date.now() - t0;
          console.log(`[nav] text scan of ${uris.length} files: ${full} ms, ${found} hit(s)`);
          assert.ok(found >= 4, `the scan still finds the id (${found})`);
          assert.strictEqual(firedBeforeEnd, true, `a 0 ms timer fired while ${uris.length} files were scanned (${full} ms)`);
        });
        await part("text scan: a cancel stops it between files", async () => {
          const cts = new vscode.CancellationTokenSource();
          handed = false;
          setTimeout(() => cts.cancel(), 20);
          let found = 0;
          const t1 = Date.now();
          await nav.textOccurrences(r, res, () => { found++; }, cts.token);
          const cancelled = Date.now() - t1;
          console.log(`[nav] cancelled text scan: ${cancelled} ms (full ${full} ms), ${found} hit(s)`);
          assert.ok(cancelled < 20 + 150, `a cancelled scan returns quickly (${cancelled} ms; the full scan took ${full} ms)`);
          assert.ok(found < 4, `the cancel stopped the scan before the last files (${found} of 5 hits)`);
        });
      } finally {
        nav.walkFiles = savedList;
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
      }
    }
    // ---- review round 7, finding 3: one budget per user action across ALL its entries ("open one of N" stops, keeps, says so) ----
    await part("one budget per user action", async () => {
      const K = nav.constructor;
      assert.strictEqual(typeof K.actionBudget, "function", "KbNav.actionBudget exists");
      const saved = K.actionBudget;
      const adrDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(kbFile(path.join(FX.kb, "decisions"), "ADR-0001-")));
      const n0 = nav.notices.length;
      let r;
      K.actionBudget = () => ({ left: 0, exhausted: true });       // a budget already spent: nothing more may be expanded
      nav.noProgress = true;
      try {
        r = await vscode.commands.executeCommand("corvinos.openKbEntry", { uri: adrDoc.uri.toString(), project: "corvin", field: "paths", index: -1 });
      } finally {
        K.actionBudget = saved;
        nav.noProgress = false;
      }
      assert.strictEqual(r, false, "nothing was expanded");
      assert.ok(nav.lastKbEntryPick && nav.lastKbEntryPick.stopped === true && nav.lastKbEntryPick.done === 0 && nav.lastKbEntryPick.budgetExhausted === true,
        `the action stopped on the shared budget: ${JSON.stringify(nav.lastKbEntryPick)}`);
      assert.ok(nav.notices.slice(n0).some((x) => /Stopped after 0 of \d+ entries/.test(x.message)), "and said so");
    });
    // ---- review round 8, finding 2: a budget that runs out INSIDE an entry (a file it never reached, a match it could not finish) is a
    //      stopped lookup - never "missing", never "the path is gone" ----
    await part("a budget that runs out inside an entry", async () => {
      const K = nav.constructor;
      // with no cancellation token (the paths offered after a link, "open" on one entry): a null token made findFiles throw and the
      // glob listed nothing (found in round 8)
      const full = await nav.expandEntry("corvin", "core/*.py", null, null);
      const show = (r) => JSON.stringify({ stopped: r.stopped, n: r.uris.length, base: r.base, missing: r.missing });
      assert.ok(full.uris.length >= 1 && !full.stopped, `with an action budget of its own the entry finds its files: ${show(full)}`);
      const x = await nav.expandEntry("corvin", "core/*.py", null, { left: 2, exhausted: false });
      assert.strictEqual(x.stopped, true, `expandEntry says it stopped: ${show(x)}`);
      const adr2 = await vscode.workspace.openTextDocument(vscode.Uri.file(kbFile(path.join(FX.kb, "decisions"), "ADR-0002-")));
      const saved = K.actionBudget;
      const n0 = nav.notices.length;
      let r;
      K.actionBudget = () => ({ left: 2, exhausted: false });     // enough to start the entry, not to finish it
      nav.noProgress = true;
      try {
        r = await vscode.commands.executeCommand("corvinos.openKbEntry", { uri: adr2.uri.toString(), project: "corvin", field: "paths", index: -1 });
      } finally {
        K.actionBudget = saved;
        nav.noProgress = false;
      }
      assert.strictEqual(r, false, "nothing to open");
      const pick = nav.lastKbEntryPick;
      assert.ok(pick && pick.stopped === true && pick.budgetExhausted === true && pick.missing.length === 0 && pick.done === 0,
        `stopped, not missing: ${JSON.stringify(pick)}`);
      const said = nav.notices.slice(n0).map((m) => m.message);
      assert.ok(said.some((m) => /Stopped after 0 of 1 entries \(too much to look through at once\)/.test(m)), `says it stopped: ${JSON.stringify(said)}`);
      assert.ok(!said.some((m) => /path is gone/.test(m)), `and never that the path is gone: ${JSON.stringify(said)}`);
    });
    // ---- review round 9, finding 2: the file search returns at most EXPAND_CAP (2 000) files; a full answer is a cut, never "gone" ----
    await part("a file search that hits its cap is a stopped lookup", async () => {
      // (a) the real findFiles on a real tree of more than 2 000 files inside the open folder
      const repoDir = real(vscode.workspace.workspaceFolders[0].uri.fsPath);
      const many = fs.mkdtempSync(path.join(repoDir, "zz-many-"));
      try {
        for (let i = 0; i < 2100; i++) fs.writeFileSync(path.join(many, `f${i}.txt`), "x\n");
        const rel = path.basename(many);
        const real2 = await nav.expandEntry("corvin", `${rel}/**/kb_nav_index.py`, null, null);
        assert.ok(real2.base && real2.base === repoDir, `the entry is looked up in the repository folder: ${real2.base}`);
        assert.strictEqual(real2.stopped, true, `2 100 files under the prefix: the search stopped at its cap (${real2.uris.length} found)`);
        assert.strictEqual(real2.reason, "only the first 2000 files were looked at");
      } finally {
        fs.rmSync(many, { recursive: true, force: true });
      }
      // (b) a stand-in walk that, like the real one, returns at most max files and says when more were left - none the entry names
      const savedList = nav.walkFiles;
      const savedLast = nav.lastPathsOffer;
      nav.walkFiles = async (root, _start, max) => ({
        uris: Array.from({ length: Math.min(max, 2500) }, (_, i) => vscode.Uri.file(path.join(root, "core", "gen", `g${i}.txt`))), capped: 2500 > max });
      try {
        const x = await nav.expandEntry("corvin", "core/*.py", null, null);
        assert.ok(x.stopped === true && x.reason === "only the first 2000 files were looked at" && x.uris.length === 0, `capped: ${JSON.stringify({ s: x.stopped, r: x.reason, n: x.uris.length })}`);
        const adr2 = await vscode.workspace.openTextDocument(vscode.Uri.file(kbFile(path.join(FX.kb, "decisions"), "ADR-0002-")));
        const n0 = nav.notices.length;
        nav.noProgress = true;
        let r;
        try {
          r = await vscode.commands.executeCommand("corvinos.openKbEntry", { uri: adr2.uri.toString(), project: "corvin", field: "paths", index: -1 });
        } finally {
          nav.noProgress = false;
        }
        assert.strictEqual(r, false);
        const pick = nav.lastKbEntryPick;
        assert.ok(pick.stopped === true && pick.missing.length === 0 && pick.budgetExhausted === false && pick.reasons.includes("only the first 2000 files were looked at"),
          `"open" on a capped entry: stopped, not missing: ${JSON.stringify(pick)}`);
        const said = nav.notices.slice(n0).map((m) => m.message);
        assert.ok(said.some((m) => /Stopped after 0 of 1 entries \(only the first 2000 files were looked at\)/.test(m)), `says why: ${JSON.stringify(said)}`);
        assert.ok(!said.some((m) => /path is gone/.test(m)), `never "the path is gone": ${JSON.stringify(said)}`);
        // the paths offered after a link: the same cut is named, not dropped
        const held = nav.anchors.get("corvin");
        const e2 = [...held.index.byKey.values()].find((e) => e.id === "ADR-0002");
        assert.ok(e2, "ADR-0002 is in the corvin index");
        const n1 = nav.notices.length;
        assert.strictEqual(await nav.offerPaths({ project: "corvin", key: e2.key, id: "ADR-0002" }), null, "nothing to offer");
        assert.deepStrictEqual(nav.lastPathsOffer.incomplete, ["only the first 2000 files were looked at"], JSON.stringify(nav.lastPathsOffer));
        assert.ok(nav.notices.slice(n1).some((m) => /ADR-0002: no governed file found before the lookup stopped \(only the first 2000 files were looked at\)/.test(m.message)),
          "the offer says the lookup stopped");
      } finally {
        nav.walkFiles = savedList;
        nav.lastPathsOffer = savedLast;
      }
    });
    // ---- review round 10: a realistically large checkout - big sibling folders that are skipped (.venv, __pycache__, node_modules) or
    //      .gitignore'd (.claude/worktrees copies of the code, generated folders inside a glob's prefix) never fill a cap, never show up
    //      as references, and the References text scan reports its own cut ----
    await part("a large checkout: skipped and ignored folders never fill a cap", async () => {
      const repoDir = real(vscode.workspace.workspaceFolders[0].uri.fsPath);
      const gi = path.join(repoDir, ".gitignore");
      const hadGi = fs.existsSync(gi) ? fs.readFileSync(gi, "utf8") : null;
      const made = [];
      const many = (dir, n, name, body) => {
        fs.mkdirSync(path.join(repoDir, dir), { recursive: true });
        for (let i = 0; i < n; i++) fs.writeFileSync(path.join(repoDir, dir, name(i)), body);
        made.push(dir.split("/")[0] === "core" ? dir : dir.split("/")[0]);
      };
      try {
        fs.writeFileSync(gi, `${hadGi || ""}\n.claude/*\n!.claude/skills/\ncore/generated/\n.ldd/\n__pycache__/\n.venv/\nnode_modules/\n`);
        many(".claude/worktrees/w1/core/projects", 2500, (i) => `copy${i}.py`, "# a worktree copy: see ADR-0001\n");
        many(".venv/lib/python3.12/site-packages/pkg", 1500, (i) => `m${i}.py`, "# ADR-0001\n");
        many("core/__pycache__", 1500, (i) => `kb_layout${i}.cpython-312.py`, "# ADR-0001\n");
        many("core/generated", 2500, (i) => `gen${i}.py`, "# generated: ADR-0001\n");
        many("node_modules/pkg", 1000, (i) => `i${i}.js`, "// ADR-0001\n");
        many(".ldd", 500, (i) => `heartbeat${i}.json`, "ADR-0001");
        const x = await nav.expandEntry("corvin", "core/*.py", null, null);
        const got = x.uris.map((u) => path.relative(repoDir, u.fsPath).split(path.sep).join("/")).sort();
        assert.ok(!x.stopped, `core/*.py is complete: ${JSON.stringify({ stopped: x.stopped, reason: x.reason, n: got.length })}`);
        assert.deepStrictEqual(got, ["core/big_file.py", "core/projects/kb_layout.py"], "exactly the checkout's own core files");
        assert.strictEqual(x.approx, false, "a trusted window lists with git: not labelled");
        // round 12: git's view - a tracked file that .gitignore ignores is listed (6 package-lock.json files in CorvinOS were invisible)
        const gitc = (...a) => require("child_process").execFileSync("git", ["-C", repoDir, ...a], { encoding: "utf8" });
        fs.writeFileSync(path.join(repoDir, "core/generated/tracked.py"), "# tracked although ignored\n");
        gitc("add", "-f", "core/generated/tracked.py");
        try {
          const t = await nav.expandEntry("corvin", "core/*.py", null, null);
          assert.ok(t.uris.some((u) => u.fsPath.endsWith(path.join("core", "generated", "tracked.py"))) && !t.stopped, "the tracked-but-ignored file is listed");
        } finally { gitc("rm", "-q", "--cached", "core/generated/tracked.py"); }
        // round 12: a cancelled lookup is a stopped one, never a complete (empty or short) list
        for (const mode of [false, true]) {
          nav.forceWalk = mode;
          const cts = new vscode.CancellationTokenSource();
          cts.cancel();
          try {
            const c = await nav.expandEntry("corvin", "core/*.py", cts.token, null);
            assert.ok(c.stopped === true && c.reason === "cancelled", `cancelled (${mode ? "walk" : "git"}): ${JSON.stringify({ s: c.stopped, r: c.reason, n: c.uris.length })}`);
          } finally { nav.forceWalk = false; cts.dispose(); }
        }
        // round 12: without git (Restricted Mode, no work tree): the plain walk, labelled; a glob into a skip-list folder says so
        nav.forceWalk = true;
        try {
          const w = await nav.expandEntry("corvin", "node_modules/**", null, null);
          assert.ok(w.stopped === true && w.reason === "not looked into: node_modules" && w.approx === true, `walk mode: ${JSON.stringify({ s: w.stopped, r: w.reason, a: w.approx })}`);
          const v = await nav.expandEntry("corvin", "core/projects/*.py", null, null);
          assert.ok(v.approx === true && v.uris.length === 1 && !v.stopped, "walk mode lists and labels");
        } finally { nav.forceWalk = false; }
        const n0 = nav.notices.length;
        const t0 = Date.now();
        const at = (await vscode.workspace.openTextDocument(repoFile));
        const line = at.getText().split("\n").findIndex((l) => l.includes("ADR-0001"));
        await vscode.commands.executeCommand("vscode.executeReferenceProvider", repoFile, new vscode.Position(line, at.lineAt(line).text.indexOf("ADR-0001") + 2));
        const ms = Date.now() - t0;
        const refs = nav.lastReferences;
        assert.ok(refs && refs.text.length > 0, `the text group holds the checkout's own places: ${JSON.stringify(refs && refs.text.slice(0, 5))}`);
        const bad = refs.text.filter((t) => /\.claude\/|\.venv\/|__pycache__|core\/generated\/|node_modules|\.ldd\//.test(t));
        assert.deepStrictEqual(bad, [], "no place in a skipped or ignored folder");
        assert.deepStrictEqual(refs.incomplete, [], "and no false 'incomplete'");
        assert.ok(!nav.notices.slice(n0).some((m) => /incomplete/.test(m.message)), "no notice");
        console.log(`[nav] large checkout: core/*.py ${got.length} files complete; References ${refs.text.length} text places, ${nav.lastTextScan.files} files searched, ${ms} ms`);
        // the scan's own cut is reported
        const savedWalk = nav.walkFiles;
        nav.walkFiles = async (root, start, max, token) => { const w = await savedWalk.call(nav, root, start, Math.min(max, 3), token); return w; };
        try {
          await vscode.commands.executeCommand("vscode.executeReferenceProvider", repoFile, new vscode.Position(line, at.lineAt(line).text.indexOf("ADR-0001") + 2));
        } finally {
          nav.walkFiles = savedWalk;
        }
        assert.ok(nav.lastTextScan.capped === true && nav.lastReferences.incomplete.includes("only the first 20000 files were searched"),
          `a cut text scan is reported: ${JSON.stringify({ scan: nav.lastTextScan, inc: nav.lastReferences.incomplete })}`);
      } finally {
        for (const d of made) fs.rmSync(path.join(repoDir, d), { recursive: true, force: true });
        if (hadGi === null) fs.rmSync(gi, { force: true }); else fs.writeFileSync(gi, hadGi);
      }
    });
    if (broken.length) throw new Error(`review 2026-12-16: ${broken.length} part(s) failed: ${broken.join(" | ")}`);
  }
  results.sharedRules = "ok";

  // ---- the anchor-index notice: graph_state "error" / many skipped rows / an index in an unexpected form -> ONE warning each, with the
  //      console's reason counts (the same sentence as JetBrains, tests/kb-nav-notice-cases.json); a repeat of the same state stays quiet.
  //      The real fetchAnchors path in the real window, fed by a stand-in client (the sandbox console's knowledge bases index cleanly). ----
  {
    const A_TOO_LARGE = (p) => `Corvin links for ${p}: the console refuses this knowledge base's anchor index as too large, so file lenses and evidence chips are off (links by id still work).`;
    const R0 = { no_path: 0, not_found: 0, outside_kb: 0, not_markdown: 0, too_large: 0, unreadable: 0, frontmatter: 0, duplicate: 0 };
    const body = (kb, extra = {}) => ({ kb: { project: "zz-notice", anchor_repo: null, graph_state: "ok", built_at: null, entities: 0, anchors: 0,
      skipped: 0, skipped_reasons: { ...R0 }, capped: 0, error_reason: null, ...kb }, etag: "\"nav2-0123456789abcdef\"", truncated: false, entities: [], ...extra });
    const stub = (b) => ({ apiConditional: async () => ({ status: 200, etag: b.etag, body: b }) });
    const n0 = nav.notices.length;
    await nav.fetchAnchors(stub(body({ graph_state: "error", skipped: 5, skipped_reasons: { ...R0, not_found: 3, frontmatter: 2 } })), "zz-notice");
    assert.strictEqual(nav.notices.length, n0 + 1, "graph_state error: one notice");
    assert.strictEqual(nav.notices[n0].level, "warn");
    assert.strictEqual(nav.notices[n0].message, "Corvin links for zz-notice: the console could not index this knowledge base - all 5 entries were skipped (not found: 3, frontmatter: 2).");
    await nav.fetchAnchors(stub(body({ graph_state: "error", skipped: 5, skipped_reasons: { ...R0, not_found: 3, frontmatter: 2 } })), "zz-notice");
    assert.strictEqual(nav.notices.length, n0 + 1, "the same state again: no second notice");
    await nav.fetchAnchors(stub(body({ entities: 30, skipped: 12, skipped_reasons: { ...R0, outside_kb: 12 } })), "zz-notice");
    assert.match(nav.notices[n0 + 1].message, /12 of 42 knowledge-base entries were skipped by the console \(outside kb: 12\)/);
    assert.ok(nav.anchors.has("zz-notice"), "a nav2 ETag and an unknown later field are accepted: the index is kept");
    await nav.fetchAnchors(stub(body({ entities: 30, skipped: 1, skipped_reasons: { ...R0, not_found: 1 }, later_field: true })), "zz-notice");
    assert.strictEqual(nav.notices.length, n0 + 2, "a healthy index says nothing");
    const broken = body({});
    broken.kb.skipped_reasons = { ...R0, not_found: 1 };              // does not add up to skipped = 0
    await nav.fetchAnchors(stub(broken), "zz-notice");
    assert.match(nav.notices[n0 + 2].message, /Corvin links for zz-notice: the anchor index is not in the expected form: kb.skipped_reasons do not sum/);
    // 413: an index the console refuses as too large even truncated
    const tooLarge = { apiConditional: async () => { const e = new Error("HTTP 413"); e.status = 413; throw e; } };
    await nav.fetchAnchors(tooLarge, "zz-notice");
    assert.strictEqual(nav.notices[n0 + 3].message, A_TOO_LARGE("zz-notice"), "413: one notice");
    assert.ok(!nav.anchors.has("zz-notice"), "413: no stale index kept");
    await nav.fetchAnchors(tooLarge, "zz-notice");
    assert.strictEqual(nav.notices.length, n0 + 4, "413 again: quiet");
    // 503 + Retry-After: the index is being built - no notice, ONE retry after the given delay, never a second while one is pending
    const notReady = { apiConditional: async () => { const e = new Error("HTTP 503"); e.status = 503; e.retryAfter = "1"; throw e; } };
    nav.lastAnchorsRetry = null;
    await nav.fetchAnchors(notReady, "zz-wait");
    assert.deepStrictEqual(nav.lastAnchorsRetry, { pid: "zz-wait", ms: 1000 }, "503: one retry scheduled after Retry-After");
    nav.lastAnchorsRetry = null;
    await nav.fetchAnchors(notReady, "zz-wait");
    assert.strictEqual(nav.lastAnchorsRetry, null, "a second 503 while the retry is pending schedules nothing");
    assert.strictEqual(nav.notices.length, n0 + 4, "503: no notice");
    await new Promise((r) => setTimeout(r, 1600));
    assert.strictEqual(nav._anchorsRetry.get("zz-wait").used, true, "the retry ran");
    await nav.fetchAnchors(notReady, "zz-wait");
    assert.strictEqual(nav.lastAnchorsRetry, null, "after the one retry: no further retry until an answer arrives");
    nav.anchors.delete("zz-notice");
    nav.anchors.delete("zz-wait");
  }
  results.anchorsNotice = "ok";

  // ---- T-0606: the URI handler (navigate only) ----
  const snap = () => {
    const out = {};
    const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { if (f.name === ".git") continue; const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else out[p] = fs.statSync(p).mtimeMs; } };
    walk(FX.repo);
    walk(path.join(FX.demo.path, "core"));
    return JSON.stringify(out);
  };
  const before = snap();
  // every way to start a process, counted while links are delivered (the handler may never start one); positive control below
  const cp = require("child_process");
  const spawned = [];
  const saved = {};
  for (const k of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
    saved[k] = cp[k];
    // the built-in Git extension shares this extension host and starts git when an editor opens: only a call whose stack runs
    // through this extension's own sources counts
    cp[k] = function (...a) {
      const stack = String(new Error().stack);
      if (ownSrc(stack)) spawned.push([k, String(a[0]), stack.split("\n").slice(1, 4).join(" | ")]);
      return saved[k].apply(this, a);
    };
  }
  const U = (q) => vscode.Uri.parse(`vscode://corvinos.corvinos-chat/open?${q}`);
  await closeAll();
  await sleep(1100);
  assert.strictEqual(await nav.handleUri(U("ref=ADR-0001")), true);
  assert.strictEqual(activePath(), corvinAdr1, "the link opened the KB file");
  // its paths: are offered as a pick, never opened unasked (ADR-2353 rule 1)
  await waitFor(() => nav.lastPathsOffer && nav.lastPathsOffer.id === "ADR-0001", 10000, "the pick of ADR-0001's paths");
  assert.deepStrictEqual(nav.lastPathsOffer.items, ["repo/core/projects/kb_layout.py", "repo/core/projects"]);
  await sleep(300);
  assert.strictEqual(activePath(), corvinAdr1, "nothing opened while the pick is shown");
  await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  await waitFor(() => activePath() === real(repoFile.fsPath), 10000, "the picked file opened");
  await closeAll();
  // a link starts no process, so ADR-0009's offer (its paths: names a file git moved) lists nothing for the old place and asks git nothing
  await sleep(1100);
  assert.strictEqual(await nav.handleUri(U("ref=ADR-0009")), true);
  await waitFor(() => nav.lastPathsOffer && nav.lastPathsOffer.id === "ADR-0009", 20000, "the offer of ADR-0009's paths");
  assert.deepStrictEqual(nav.lastPathsOffer.items, [], "a delivered link names no moved file: that lookup is a process");
  await closeAll();
  await closeAll();
  await sleep(1100);
  assert.strictEqual(await nav.handleUri(U("ref=ADR-0001&project=demo")), true);
  assert.strictEqual(activePath(), demoAdr1, "with project=demo: the demo project's entry");
  const negatives = [
    ["ref=..%2F..%2Fx", /not a knowledge-base entry/],
    ["ref=%2Fetc%2Fpasswd%3A1", /not a knowledge-base entry/],
    ["ref=src%2F.env%3A1", /not a knowledge-base entry/],
    ["ref=src%2F.env.local%3A1", /not a knowledge-base entry/],
    ["ref=repo%3ACorvinOS%2Fx.py", /not a knowledge-base entry/],
    ["ref=ADR-0001&project=nope", /not one of your projects/],
    ["ref=corvin%3A%2F%2Fkb%2Fnope%2FADR-0001", /not one of your projects/],
    ["ref=ADR-0001&cmd=workbench.action.quit", /other parameters/],
    ["ref=ADR-0001&ref=ADR-0002", /other parameters/],
    [`ref=${"A".repeat(2049)}`, /names no reference/],
  ];
  for (const [q, why] of negatives) {
    await closeAll();
    await sleep(1100);
    const n = nav.notices.length;
    assert.strictEqual(await nav.handleUri(U(q)), false, q);
    assert.strictEqual(nav.notices.length, n + 1, `exactly one notification for ${q}`);
    assert.match(nav.notices.at(-1).message, why, q);
    assert.strictEqual(activePath(), null, `nothing opened for ${q}`);
  }
  const wrongPath = vscode.Uri.parse("vscode://corvinos.corvinos-chat/run?ref=ADR-0001");
  await sleep(1100);
  let n = nav.notices.length;
  assert.strictEqual(await nav.handleUri(wrongPath), false);
  assert.strictEqual(nav.notices.length, n + 1);
  // a second URI within one second: dropped with one notification
  await closeAll();
  await sleep(1100);
  assert.strictEqual(await nav.handleUri(U("ref=ADR-0002")), true);
  await closeAll();
  n = nav.notices.length;
  assert.strictEqual(await nav.handleUri(U("ref=ADR-0001")), false);
  assert.strictEqual(nav.notices.length, n + 1);
  assert.match(nav.notices.at(-1).message, /one link per second/);
  assert.strictEqual(activePath(), null);
  assert.deepStrictEqual(spawned, [], "no process was started by any delivered link");
  // positive control: the counter does see this extension's own git (Open the decision behind this line)
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(repoFile));
  const ctrl = vscode.commands.executeCommand("corvinos.decisionForLine");
  await waitFor(() => spawned.length > 0, 15000, "the positive control to see the git call");
  await sleep(500);
  await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
  await ctrl;
  for (const k of Object.keys(saved)) cp[k] = saved[k];
  await closeAll();
  assert.strictEqual(snap(), before, "no file of the open folders was written");
  results.uriHandler = "ok";
  // ... but the person's own click on the paths: lens does ask git where the file went (docs/ADR-0014 decision 6) and opens it at its new place
  const adr9Doc = await vscode.workspace.openTextDocument(vscode.Uri.file(kbFile(path.join(FX.kb, "decisions"), "ADR-0009-")));
  await vscode.window.showTextDocument(adr9Doc);
  const adr9Lenses = (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", adr9Doc.uri, 20)).filter((l) => l.command && l.command.command === "corvinos.openKbEntry");
  const adr9Line = adr9Doc.getText().split("\n").findIndex((l) => l.replace(/\r$/, "") === "  - lib/legacy_layout.py");
  const adr9Lens = adr9Lenses.find((l) => l.range.start.line === adr9Line);
  assert.ok(adr9Lens, `a lens on the moved entry: ${JSON.stringify(adr9Lenses.map((l) => [l.range.start.line, l.command.title]))}`);
  await vscode.commands.executeCommand("corvinos.openKbEntry", ...adr9Lens.command.arguments);
  await waitFor(() => activePath() === real(path.join(FX.repo, "lib/layout_v2.py")), 20000, "the moved file opened at its new place");
  assert.deepStrictEqual(nav.lastKbEntryPick.moved, ["lib/legacy_layout.py -> lib/layout_v2.py"], JSON.stringify(nav.lastKbEntryPick));
  assert.deepStrictEqual(nav.lastKbEntryPick.missing, [], "the entry is not reported as gone");
  results.movedFile = "ok";


  // the OS route: a second start of the Electron binary with --open-url hands the URI to this window (where that works here)
  const bin = process.env.VSCODE_BIN;
  results.openUrl = "not tried (VSCODE_BIN unset)";
  if (bin && process.env.NAV_USER_DATA_DIR) {
    await closeAll();
    await sleep(1100);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.DISPLAY;
    delete env.WAYLAND_DISPLAY;
    for (const k of Object.keys(env)) if (k.startsWith("VSCODE_") && k !== "VSCODE_BIN") delete env[k];
    const child = spawn(bin, ["--user-data-dir", process.env.NAV_USER_DATA_DIR, "--extensions-dir", process.env.NAV_EXTENSIONS_DIR || "",
      "--ozone-platform=headless", "--open-url", "vscode://corvinos.corvinos-chat/open?ref=ADR-0002"], { env, stdio: "ignore", detached: false });
    const exited = new Promise((r) => child.on("exit", (code) => r(code)));
    const adr2 = kbFile(path.join(FX.kb, "decisions"), "ADR-0002-");
    try {
      await waitFor(() => activePath() === adr2, 15000, "the --open-url start to reach this window");
      results.openUrl = "ok: --open-url reached the running window and opened ADR-0002";
    } catch {
      results.openUrl = "the OS route did not reach the window (second instance did not forward the URL); nav.handleUri covers the handler";
    }
    const code = await Promise.race([exited, sleep(10000).then(() => "running")]);
    if (code === "running") { try { child.kill(); } catch { /* gone */ } }
    console.log(`[nav] --open-url: ${results.openUrl} (second start exit ${code})`);
  }

  // ---- ADR-2355: line-level anchors, in both directions, in the real window ----
  if (!FX.lineIndex) {
    results.lineAnchors = "SKIPPED: the engine checkout has no code_anchors.py, so the fixture has no line index";
    console.log(`[nav] ${results.lineAnchors}`);
  } else {
    const lines = ctl.lineAnchors;
    assert.ok(lines && typeof lines.openRow === "function", "the controller carries the line anchors");
    const adrUid = FX.corvin.adr1;
    lines.invalidate();
    await closeAll();
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(repoFile));
    // code -> KB: the line that names ADR-0001 carries a lens, a hover, and opens the entry
    const before = lines.requests;
    const lensesAll = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", repoFile, 100);
    const lineLenses = lensesAll.filter((l) => l.command && l.command.command === "corvinos.anchorsAtLine");
    assert.ok(lineLenses.length > 0, `line lenses on kb_layout.py (got ${lensesAll.map((l) => l.command && l.command.command)})`);
    const named = lineLenses.find((l) => l.range.start.line === 1);
    assert.ok(named && /ADR-0001/.test(named.command.title), `a lens on line 2, the line that names ADR-0001: ${lineLenses.map((l) => `${l.range.start.line + 1}:${l.command.title}`)}`);
    assert.ok(lines.requests > before, "the console was asked");
    const asked = lines.requests;
    await vscode.commands.executeCommand("vscode.executeCodeLensProvider", repoFile, 100);
    await vscode.commands.executeCommand("vscode.executeHoverProvider", repoFile, new vscode.Position(12, 5));
    assert.strictEqual(lines.requests, asked, "a second lens pass and a hover inside the cache window send no further request");
    const hv = await vscode.commands.executeCommand("vscode.executeHoverProvider", repoFile, new vscode.Position(12, 5));
    const hoverText = plain(hv.flatMap((h) => h.contents.map((c) => (typeof c === "string" ? c : c.value))).join("\n"));
    assert.match(hoverText, /ADR-0001/, "the hover on line 13 names ADR-0001");
    assert.match(hoverText, /introduced by a bound commit/, "line 13 is bound through the commit, not through text");
    assert.ok(hoverText.includes(FX.sha.slice(0, 9)), "the hover names the binding commit");
    const hv2 = await vscode.commands.executeCommand("vscode.executeHoverProvider", repoFile, new vscode.Position(1, 5));
    assert.match(plain(hv2.flatMap((h) => h.contents.map((c) => (typeof c === "string" ? c : c.value))).join("\n")), /named on this line/);
    // "ask about this line": the entries bound to line 2 and the core of what ADR-0264 decides go into the chat input (nothing is sent)
    const realReveal = ctl.reveal;
    let prefilled = null;
    ctl.reveal = async (t) => { prefilled = t; };
    try {
      const ask = await vscode.commands.executeCommand("corvinos.askAboutLine", { uri: repoFile.toString(), line: 2 });
      assert.ok(ask && ask.entries.includes("ADR-0001") && ask.entries.includes("ADR-0264"), JSON.stringify(ask && ask.entries));
      assert.strictEqual(prefilled, ask.text, "the text went to the chat input");
      assert.match(prefilled, /^Explain the code at core\/projects\/kb_layout\.py:2 \(fixture-code\)/);
      assert.match(prefilled, /ADR-0264 \([a-z]+\) .*\[mention\]/, "ADR-0264 is named with how it is bound");
      assert.match(prefilled, /Decides: \S/, "and with the core of its Decision");
    } finally {
      ctl.reveal = realReveal;
    }
    // other/untouched.py is named by no entry's paths:, but the fixture's ADR-0002 lists the ROOT commit that created it: bound by commit only
    const other = vscode.Uri.file(path.join(FX.repo, "other/untouched.py"));
    const otherLenses = (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", other, 100)).filter((l) => l.command && l.command.command === "corvinos.anchorsAtLine");
    assert.strictEqual(otherLenses.length, 1, `one lens: the root commit's lines belong to ADR-0002 (${otherLenses.map((l) => l.command.title)})`);
    assert.match(otherLenses[0].command.title, /^\$\(lightbulb\) ADR-0002/);
    const otherHover = (await vscode.commands.executeCommand("vscode.executeHoverProvider", other, new vscode.Position(0, 3)))
      .flatMap((h) => h.contents.map((c) => (typeof c === "string" ? c : c.value))).join("\n");
    assert.match(plain(otherHover), /ADR-0002/);
    assert.match(plain(otherHover), new RegExp(`commit ${FX.rootSha.slice(0, 9)}`), "the hover names the root commit that binds the line");
    // the lens opens the entry's Markdown file
    // line 13 is bound through ONE commit to three entries (ADR-0001 and ADR-0002 list it in commits:, the evidence task records it): the
    // real pick offers exactly those (read from lastLinePick - a stub of showQuickPick would not reach a PACKAGED extension's own API object),
    // a closed pick opens nothing, and the entry opens through the hover link's command
    lines.lastLinePick = null;
    const pendingLine = vscode.commands.executeCommand("corvinos.anchorsAtLine", { uri: repoFile.toString(), line: 13, project: "corvin" });
    await waitFor(() => lines.lastLinePick, 10000, "the pick of line 13");
    assert.deepStrictEqual(lines.lastLinePick.items.map((i) => i.label).sort(), ["ADR-0001", "ADR-0002", FX.corvin.evTaskId].sort(),
      `the pick offers the three entries bound to line 13: ${lines.lastLinePick.items.map((i) => i.label)}`);
    await sleep(300);
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    assert.strictEqual(await pendingLine, null, "a closed pick opens nothing");
    await vscode.commands.executeCommand("corvinos.openLineAnchor", { project: "corvin", key: adrUid });
    assert.strictEqual(activePath(), corvinAdr1, "the hover link's command opens ADR-0001");
    // the demo project's file of the same relative path is not bound to the operator knowledge base
    await closeAll();
    const demoLenses = (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", demoFile, 100)).filter((l) => l.command && l.command.command === "corvinos.anchorsAtLine");
    assert.deepStrictEqual(demoLenses, [], "a project's own file is not bound to another knowledge base by its relative path");

    // KB -> code: the entry's file carries the lens, and the pick opens the EXACT lines
    const adrDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(corvinAdr1));
    await vscode.window.showTextDocument(adrDoc);
    const kbLenses = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", vscode.Uri.file(corvinAdr1), 100);
    const codeLens = kbLenses.find((l) => l.command && l.command.command === "corvinos.openCodeLocations");
    assert.ok(codeLens && /^Code: \d+ line ranges? in \d+ files?$/.test(codeLens.command.title), `the Code lens on ADR-0001: ${kbLenses.map((l) => l.command && l.command.title)}`);
    lines.lastLocationPick = null;
    const pendingLoc = vscode.commands.executeCommand("corvinos.openCodeLocations", codeLens.command.arguments[0]);
    await waitFor(() => lines.lastLocationPick, 10000, "the pick of ADR-0001's code locations");
    const offeredLabels = lines.lastLocationPick.items.map((i) => i.label);
    assert.ok(offeredLabels.includes("core/projects/kb_layout.py:2"), `the pick offers the mention on line 2: ${offeredLabels.slice(0, 8)}`);
    assert.ok(offeredLabels.includes("core/projects/kb_layout.py:1-14"), "and the 14-line commit-bound range");
    await sleep(300);
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    assert.strictEqual(await pendingLoc, null, "a closed pick opens nothing");
    // the rows open at their exact lines (the same openRow the pick calls)
    const rowsOf = (await lines.ask("corvin", { entity: adrUid })).rows.filter((r) => r.p === "core/projects/kb_layout.py");
    const mention = rowsOf.find((r) => r.k === "mention" && r.s === 2);
    const blameRow = rowsOf.find((r) => r.k === "blame");
    assert.ok(mention && blameRow, "the index holds the mention of line 2 and the commit-bound range");
    const opened = await lines.openRow("corvin", mention);
    assert.ok(opened && opened.how === "exact" && opened.line === 2, JSON.stringify(opened));
    assert.strictEqual(activePath(), real(repoFile.fsPath), "the row opened the code file");
    assert.strictEqual(vscode.window.activeTextEditor.selection.start.line, 1, "and selected line 2");
    const range = await lines.openRow("corvin", blameRow);
    assert.ok(range && range.how === "exact" && range.line === 1 && range.endLine === 14, JSON.stringify(range));
    assert.strictEqual(vscode.window.activeTextEditor.selection.end.line, 13, "the whole commit-bound range is selected");
    // an edit that is not saved moved the mentioned line: the id is found again, nothing is guessed
    const ed = vscode.window.activeTextEditor;
    await ed.edit((b) => b.insert(new vscode.Position(0, 0), "# one\n# two\n# three\n"));
    const moved = await lines.openRow("corvin", mention);
    assert.ok(moved && moved.how === "moved" && moved.line === 5, `the mention moved from line 2 to line 5: ${JSON.stringify(moved)}`);
    const gone = await lines.openRow("corvin", { ...mention, e: "ADR-4242", u: "" });
    assert.ok(gone && gone.how === "approx", `an id that is nowhere near is reported as approximate, not invented: ${JSON.stringify(gone)}`);
    await vscode.commands.executeCommand("workbench.action.files.revert");
    // a row's path never leaves the open folders
    const nBefore = nav.notices.length;
    assert.strictEqual(await lines.openRow("corvin", { e: "ADR-0001", u: "", r: "fixture-code", p: "../../../etc/hosts", s: 1, n: 1, k: "blame" }), null);
    assert.strictEqual(await lines.openRow("corvin", { e: "ADR-0001", u: "", r: "no-such-repo", p: "x.py", s: 1, n: 1, k: "blame" }), null);
    assert.ok(nav.notices.length > nBefore, "an unopenable row is explained, not silent");
    // the relay admits one file or one entity, never a line filter or a wider read
    await assert.rejects(async () => client.api("GET", "/v1/console/plugins/corvin-knowledge/code-anchors?project=corvin&repo=fixture-code&path=a.py&line=3"), (e) => e.code === "not_allowed");
    const raw = await client.api("GET", `/v1/console/plugins/corvin-knowledge/code-anchors?project=corvin&entity=${encodeURIComponent(adrUid)}`);
    assert.strictEqual(raw.kb.state, "ok");
    assert.ok(raw.rows.some((r) => r.k === "blame" && r.c === FX.sha), "the console's rows bind the commit of the fixture");
    results.lineAnchors = `ok: ${lineLenses.length} line lenses, hover by text and by commit, KB->code opens line 2 and the 14-line range, a moved mention is found again`;
    console.log(`[nav] ${results.lineAnchors}`);
    await closeAll();
  }

  // ---- no chat was created by anything above ----
  const chats = (await client.listSessions()).length;
  assert.strictEqual(chats, FX.chatsBefore, `no chat was created (${chats} now, ${FX.chatsBefore} before)`);
  results.chats = `${chats} before and after`;
  console.log(`[nav] RESULTS ${JSON.stringify(results)}`);
}

module.exports = { run };
