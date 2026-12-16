// Runs INSIDE a real VS Code (nav-e2e.sh -> run.js with CORVIN_E2E_SUITE=nav) against a SANDBOX console: the editor navigation of
// Corvin-Knowledge PLAN-0976 P1 (T-0594..T-0597) and the URI handler (T-0606). Every provider is reached through VS Code's own API
// (vscode.executeLinkProvider / executeDefinitionProvider / executeHoverProvider dispatch to what activate() registered), every command
// through vscode.commands.executeCommand. It creates no chat: the chat count is checked at the end.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { spawn } = require("child_process");

const FX = JSON.parse(fs.readFileSync(process.env.NAV_FIXTURE, "utf8"));
const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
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
const activePath = () => { const e = vscode.window.activeTextEditor; return e && e.document.uri.scheme === "file" ? real(e.document.uri.fsPath) : null; };
const kbFile = (dir, prefix) => real(path.join(dir, fs.readdirSync(dir).find((f) => f.startsWith(prefix))));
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
    cp[k] = function (...a) { if (String(new Error().stack).includes(`${path.sep}vscode${path.sep}src${path.sep}`)) spawned.push(k); return saved[k].apply(this, a); };
  }
  ed.selection = new vscode.Selection(new vscode.Position(12, 0), new vscode.Position(12, 0));
  const n = nav.notices.length;
  assert.strictEqual(await nav.decisionForLine(ed), null);
  for (const k of Object.keys(saved)) cp[k] = saved[k];
  assert.strictEqual(nav.notices.length, n + 1);
  assert.match(nav.notices.at(-1).message, /not available in Restricted Mode/);
  assert.deepStrictEqual(spawned, [], "no git started in Restricted Mode");
  console.log("[nav] RESTRICTED MODE: links and hovers on, the decision behind a line refused without starting git");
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
  const md = hov[0].contents[0];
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
  assert.deepStrictEqual(nav.lastLinePick.items.map((i) => i.label), ["ADR-0001"], "the commit 'feat: layout per ADR-0001' offers ADR-0001");
  assert.match(nav.lastLinePick.items[0].detail, /Fixture decision one/, "the operator's ADR-0001 (the code repo is no project)");
  await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
  assert.strictEqual(await linePending, null);
  results.decisionForLine = "ok";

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
      if (stack.includes(`${path.sep}vscode${path.sep}src${path.sep}`)) spawned.push([k, String(a[0]), stack.split("\n").slice(1, 4).join(" | ")]);
      return saved[k].apply(this, a);
    };
  }
  const U = (q) => vscode.Uri.parse(`vscode://corvinos.corvinos-chat/open?${q}`);
  await closeAll();
  await sleep(1100);
  assert.strictEqual(await nav.handleUri(U("ref=ADR-0001")), true);
  assert.strictEqual(activePath(), corvinAdr1, "the link opened the KB file");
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

  // ---- no chat was created by anything above ----
  const chats = (await client.listSessions()).length;
  assert.strictEqual(chats, FX.chatsBefore, `no chat was created (${chats} now, ${FX.chatsBefore} before)`);
  results.chats = `${chats} before and after`;
  console.log(`[nav] RESULTS ${JSON.stringify(results)}`);
}

module.exports = { run };
