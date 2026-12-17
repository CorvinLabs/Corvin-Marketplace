"use strict";
// Line-level navigation between code and the knowledge base (Corvin-Knowledge ADR-2355).
//
// The anchor index of ADR-2352 binds an entity to FILES. This module adds the LINE: for the file in the editor it asks the console for
// the rows that bind knowledge entities to lines of THIS file (`GET .../corvin-knowledge/code-anchors?project=<id>&repo=<Repo>&path=<rel>`),
// and for a knowledge-base entry it asks for the code locations of THAT entity (`...&entity=<id>`). It then offers
//
//   code -> KB : a lens above each anchored line range, a hover on every line of a range, `corvinos.anchorsAtLine` for the cursor line;
//   KB -> code : a lens on a knowledge-base file ("Code: n locations") and `corvinos.openCodeLocations`, which opens the EXACT lines.
//
// Rows are data from a repository: a path from a row is only ever joined onto a folder the window has open, after links are followed
// (`openRow`), and the id a `mention` row names is looked for again in the live document, so an uncommitted edit that moved a line
// does not send the person to the wrong one. Nothing here writes, and nothing runs a process.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");

const PID_RE = /^[a-z0-9][a-z0-9-]{0,27}$/;
const TTL_MS = 45 * 1000;
const FAIL_TTL_MS = 20 * 1000;
const MAX_LENSES = 60;
const MOVE_WINDOW = 60;                  // how far from the recorded line a mentioned id is looked for in the live document
const inside = (base, p) => { const r = path.relative(base, p); return !!r && !r.startsWith("..") && !path.isAbsolute(r); };
function realpath(p) { try { return fs.realpathSync(p); } catch { return p; } }
const { LINE_KINDS, RANK, KIND_WORDS, QUALITY_WORDS, mdEscape, codeAnchorsPath, lineRows, rowsAt, lensTitle, extractSection, composePrompt } = require("./lineanchors-core");

class LineAnchors {
  /** @param {object} nav the KbNav: kbs, makeClient, locFor, baseFor, inWorkspace, graphEntity, openEntity, notify, ctl */
  constructor(nav) {
    this.nav = nav;
    this.cache = new Map();                 // `${pid}\0${repo}\0${path}` or `${pid}\0entity\0${id}` -> { at, rows, state }
    this.inflight = new Map();
    this._changed = new vscode.EventEmitter();
    this.onChanged = this._changed.event;
    this.requests = 0;                      // GETs actually sent (the suite reads it to prove the cache holds)
    this.last = null;                       // the last answer shown, for the suite
  }

  invalidate() {
    this.cache.clear();
    this._changed.fire();
  }

  dispose() { this._changed.dispose(); }

  // ---- data ------------------------------------------------------------------------------------------------------------------------

  async ask(pid, q) {
    const key = q.entity ? `${pid}\0entity\0${q.entity}` : `${pid}\0${q.repo}\0${q.path}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < (hit.state === "ok" ? TTL_MS : FAIL_TTL_MS)) return hit;
    if (this.inflight.has(key)) return this.inflight.get(key);
    const run = (async () => {
      let res = { at: Date.now(), rows: [], state: "unreachable", kb: null };
      try {
        const client = await this.nav.makeClient();
        this.requests += 1;
        const body = await client.api("GET", codeAnchorsPath(pid, q));
        const kb = body && typeof body === "object" ? body.kb : null;
        res = { at: Date.now(), rows: Array.isArray(body && body.rows) ? body.rows : [], state: kb && kb.state ? String(kb.state) : "ok", kb,
          truncated: !!(body && body.truncated) };
      } catch { /* a console that is not running, or a build without the route: no rows, asked again soon */ }
      this.cache.set(key, res);
      this.inflight.delete(key);
      return res;
    })();
    this.inflight.set(key, run);
    return run;
  }

  /** Rows for one open file, across every knowledge base in use: [{pid, title, rows}]. */
  async forFile(uri) {
    if (!uri || uri.scheme !== "file") return [];
    await this.nav.ready();
    const out = [];
    for (const [pid, kb] of this.nav.kbs) {
      if (!PID_RE.test(pid)) continue;
      const loc = this.nav.locFor(uri, pid);
      if (!loc || !loc.repo || !loc.repoRel) continue;
      const res = await this.ask(pid, { repo: loc.repo, path: loc.repoRel });
      if (res.rows.length) out.push({ pid, title: kb && kb.title ? kb.title : pid, rows: res.rows, state: res.state });
    }
    return out;
  }

  titleOf(pid, row) {
    const kb = this.nav.kbs.get(pid);
    const ent = kb && (kb.byKey.get(row.u || row.e) || kb.byKey.get(row.e));
    return ent && ent.title ? ent.title : "";
  }

  statusOf(pid, row) {
    const kb = this.nav.kbs.get(pid);
    const ent = kb && (kb.byKey.get(row.u || row.e) || kb.byKey.get(row.e));
    return ent && ent.status ? ent.status : "";
  }

  // ---- code -> KB ------------------------------------------------------------------------------------------------------------------

  async provideCodeLenses(doc) {
    if (!this.nav.enabled || doc.uri.scheme !== "file") return [];
    this.nav.touch();
    const own = this.nav.kbOfDocument(doc);
    if (own) return this.kbFileLenses(doc, own);
    if (!this.nav.scannable(doc)) return [];
    const groups = await this.forFile(doc.uri);
    const lenses = [];
    for (const g of groups) {
      const byStart = new Map();
      for (const r of lineRows(g.rows)) {
        if (!byStart.has(r.s)) byStart.set(r.s, []);
        byStart.get(r.s).push(r);
      }
      for (const [start, rows] of [...byStart].sort((a, b) => a[0] - b[0])) {
        if (lenses.length >= MAX_LENSES) break;
        const line = Math.min(Math.max(start - 1, 0), Math.max(doc.lineCount - 1, 0));
        lenses.push(new vscode.CodeLens(new vscode.Range(line, 0, line, 0), {
          title: lensTitle(rows, (r) => this.titleOf(g.pid, r)), command: "corvinos.anchorsAtLine",
          arguments: [{ uri: doc.uri.toString(), line: start, project: g.pid }],
          tooltip: `${rows.length} knowledge ${rows.length === 1 ? "entry" : "entries"} bound to this line (${g.title})`,
        }));
      }
    }
    this.lastLenses = { uri: doc.uri.toString(), titles: lenses.map((l) => l.command.title), lines: lenses.map((l) => l.range.start.line + 1) };
    return lenses;
  }

  async provideHover(doc, pos) {
    if (!this.nav.enabled || doc.uri.scheme !== "file" || !this.nav.scannable(doc)) return null;
    const groups = await this.forFile(doc.uri);
    const line = pos.line + 1;
    const md = new vscode.MarkdownString("", true);
    md.isTrusted = { enabledCommands: ["corvinos.openLineAnchor"] };
    md.supportHtml = false;
    let n = 0;
    for (const g of groups) {
      for (const r of rowsAt(g.rows, line)) {
        if (n >= 8) break;
        n += 1;
        const arg = encodeURIComponent(JSON.stringify({ project: g.pid, key: r.u || r.e }));
        const status = this.statusOf(g.pid, r);
        const q = r.q ? ` - ${QUALITY_WORDS[r.q] || mdEscape(r.q)}` : "";
        md.appendMarkdown(`[${mdEscape(r.e)}](command:corvinos.openLineAnchor?${arg}) ${mdEscape(this.titleOf(g.pid, r))}\n\n`);
        md.appendMarkdown(`${mdEscape(KIND_WORDS[r.k] || r.k)}${status ? `, ${mdEscape(status)}` : ""}${r.c ? `, commit ${mdEscape(r.c.slice(0, 9))}` : ""}`
          + `${r.sym ? `, in ${mdEscape(r.sym)}` : ""}${q}\n\n`);
      }
    }
    this.lastHover = { uri: doc.uri.toString(), line, count: n };
    return n ? new vscode.Hover(md) : null;
  }

  /** `corvinos.anchorsAtLine`: the entries bound to a line (the cursor's, when none is given); one click opens the entry. */
  async anchorsAtLine(arg) {
    const ed = vscode.window.activeTextEditor;
    const a = arg && typeof arg === "object" ? arg : {};
    const uri = typeof a.uri === "string" ? vscode.Uri.parse(a.uri) : ed && ed.document.uri;
    const line = Number.isInteger(a.line) ? a.line : ed ? ed.selection.active.line + 1 : 0;
    if (!uri || !line) return null;
    const groups = await this.forFile(uri);
    const items = [];
    for (const g of groups) {
      if (a.project && g.pid !== a.project) continue;
      for (const r of rowsAt(g.rows, line)) {
        items.push({ label: r.e, description: `${r.k}${this.statusOf(g.pid, r) ? ` · ${this.statusOf(g.pid, r)}` : ""} · ${g.title}`,
          detail: `${this.titleOf(g.pid, r)}${r.c ? `  —  commit ${r.c.slice(0, 9)}` : ""}${r.sym ? `  —  ${r.sym}` : ""}`, pid: g.pid, row: r });
      }
    }
    this.lastLinePick = { uri: uri.toString(), line, items: items.map((i) => ({ label: i.label, description: i.description, detail: i.detail })) };
    if (!items.length) { this.nav.notify(`No knowledge entry is bound to line ${line} of this file.`); return null; }
    const chosen = items.length === 1 ? items[0] : await vscode.window.showQuickPick(items, { placeHolder: `Knowledge bound to line ${line}`, matchOnDetail: true });
    if (!chosen) return null;
    return this.openLineAnchor({ project: chosen.pid, key: chosen.row.u || chosen.row.e });
  }


  /**
   * `corvinos.askAboutLine`: puts the line's recorded knowledge into the chat's input - the entries bound to the line (strongest first),
   * each with its status, how it is bound, and the core of its Decision - and opens the chat. Nothing is sent: the person reads and sends.
   */
  async askAboutLine(arg) {
    const ed = vscode.window.activeTextEditor;
    const a = arg && typeof arg === "object" ? arg : {};
    const uri = typeof a.uri === "string" ? vscode.Uri.parse(a.uri) : ed && ed.document.uri;
    const line = Number.isInteger(a.line) ? a.line : ed ? ed.selection.active.line + 1 : 0;
    if (!uri || !line) return null;
    const groups = await this.forFile(uri);
    const entries = [];
    const seen = new Set();
    let client = null;
    for (const g of groups) {
      const loc = this.nav.locFor(uri, g.pid);
      for (const r of rowsAt(g.rows, line)) {
        const key = `${g.pid}\0${r.u || r.e}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const e = { id: r.e, status: this.statusOf(g.pid, r), title: this.titleOf(g.pid, r), kind: r.k, commit: r.c || "", sym: r.sym || "",
          decision: "", dependsOn: [], repo: loc && loc.repo, rel: loc && loc.repoRel };
        if (entries.length < 6) {
          try {
            client = client || await this.nav.makeClient();
            const d = await client.api("GET", `/v1/console/plugins/corvin-knowledge/doc/${encodeURIComponent(r.u || r.e)}?project=${g.pid}`);
            e.decision = extractSection(d && d.markdown, "Decision", 500) || extractSection(d && d.markdown, "The Method", 500);
            const fm = d && d.frontmatter;
            if (fm && Array.isArray(fm.depends_on)) e.dependsOn = fm.depends_on.map(String);
          } catch { /* the entry is named without its text */ }
        }
        entries.push(e);
      }
    }
    if (!entries.length) { this.nav.notify(`No knowledge entry is bound to line ${line} of this file.`); return null; }
    const first = entries[0];
    const text = composePrompt({ repo: first.repo || "repository", path: first.rel || path.basename(uri.fsPath), line, entries });
    this.lastAsk = { uri: uri.toString(), line, entries: entries.map((e) => e.id), text };
    await this.nav.ctl.reveal(text);
    return this.lastAsk;
  }

  /** `corvinos.openLineAnchor` {project, key}: opens the entry's Markdown file (hover link and pick). */
  async openLineAnchor(arg) {
    const a = arg && typeof arg === "object" ? arg : {};
    if (!PID_RE.test(String(a.project)) || typeof a.key !== "string" || a.key.length > 64) return false;
    await this.nav.ready();
    const kb = this.nav.kbs.get(a.project);
    const ent = kb && (kb.byKey.get(a.key) || kb.byKey.get(String(a.key).toUpperCase()));
    if (!ent) { this.nav.notify(`${a.key} is not in the knowledge base "${a.project}" any more.`); return false; }
    return this.nav.openEntity(ent);
  }

  // ---- KB -> code ------------------------------------------------------------------------------------------------------------------

  /** The entity a knowledge-base file describes: its frontmatter `uid:` or `id:`. */
  static entityOf(doc) {
    if (!doc || doc.lineCount < 2 || doc.lineAt(0).text.trim() !== "---") return null;
    let uid = null; let id = null; let anchors = -1;
    for (let i = 1; i < Math.min(doc.lineCount, 400); i++) {
      const t = doc.lineAt(i).text;
      if (t.trim() === "---") break;
      let m;
      if ((m = /^uid:\s*['"]?([0-9A-Z]{26})['"]?\s*$/.exec(t))) uid = m[1];
      else if ((m = /^id:\s*['"]?([A-Za-z0-9._-]{1,64})['"]?\s*$/.exec(t))) id = m[1];
      else if (/^anchors:\s*$/.test(t)) anchors = i;
    }
    return uid || id ? { key: uid || id, id, uid, anchorsLine: anchors } : null;
  }

  async kbFileLenses(doc, own) {
    const ent = LineAnchors.entityOf(doc);
    if (!ent) return [];
    const res = await this.ask(own.pid, { entity: ent.key });
    const rows = res.rows;
    if (!rows.length) return [];
    const counts = { lines: 0, files: new Set(), kinds: new Set() };
    for (const r of rows) {
      counts.files.add(`${r.r}:${r.p}`);
      counts.kinds.add(r.k);
      if (LINE_KINDS.has(r.k) && r.s > 0) counts.lines += 1;
    }
    const arg = { project: own.pid, entity: ent.key };
    const at = (line) => new vscode.Range(line, 0, line, 0);
    const lenses = [new vscode.CodeLens(at(0), {
      title: `Code: ${counts.lines} line ${counts.lines === 1 ? "range" : "ranges"} in ${counts.files.size} ${counts.files.size === 1 ? "file" : "files"}`,
      command: "corvinos.openCodeLocations", arguments: [arg],
      tooltip: `Where this entry is bound to code: ${[...counts.kinds].sort((a, b) => RANK[a] - RANK[b]).join(", ")}`,
    })];
    const declared = rows.filter((r) => r.k === "declared");
    if (declared.length && ent.anchorsLine >= 0) {
      lenses.push(new vscode.CodeLens(at(ent.anchorsLine), { title: `Open ${declared.length} declared ${declared.length === 1 ? "anchor" : "anchors"}`,
        command: "corvinos.openCodeLocations", arguments: [{ ...arg, kinds: ["declared"] }] }));
    }
    this.lastKbLenses = { uri: doc.uri.toString(), entity: ent.key, titles: lenses.map((l) => l.command.title), rows: rows.length };
    return lenses;
  }

  /** `corvinos.openCodeLocations` {project, entity, kinds?}: a pick of the entity's code locations; the chosen one opens at its exact lines. */
  async openCodeLocations(arg) {
    const a = arg && typeof arg === "object" ? arg : {};
    if (!PID_RE.test(String(a.project)) || typeof a.entity !== "string" || !a.entity) return null;
    const res = await this.ask(a.project, { entity: a.entity });
    const kinds = Array.isArray(a.kinds) ? new Set(a.kinds) : null;
    const rows = res.rows.filter((r) => !kinds || kinds.has(r.k)).filter((r) => r.k !== "touched");
    if (!rows.length) { this.nav.notify(`No code location is recorded for ${a.entity}.`); return null; }
    const items = [];
    let lastKind = null;
    for (const r of rows) {
      if (r.k !== lastKind) { items.push({ label: KIND_WORDS[r.k] || r.k, kind: vscode.QuickPickItemKind.Separator }); lastKind = r.k; }
      const range = r.s > 0 ? `:${r.s}${r.n > 1 ? `-${r.s + r.n - 1}` : ""}` : "";
      items.push({ label: `${r.p}${range}`, description: `${r.r}${r.sym ? ` · ${r.sym}` : ""}${r.c ? ` · ${r.c.slice(0, 9)}` : ""}${r.q ? ` · ${r.q}` : ""}`, row: r });
    }
    this.lastLocationPick = { entity: a.entity, items: items.filter((i) => i.row).map((i) => ({ label: i.label, description: i.description })) };
    const chosen = items.filter((i) => i.row).length === 1 ? items.find((i) => i.row)
      : await vscode.window.showQuickPick(items, { placeHolder: `Code bound to ${a.entity}`, matchOnDescription: true });
    if (!chosen || !chosen.row) return null;
    return this.openRow(a.project, chosen.row);
  }

  /**
   * Opens a row at its lines: {uri, line, how} or null. The file is `base/path` for a base folder the window has open, after links; a
   * `mention` row's id is looked for again near the recorded line (an uncommitted edit may have moved it), and when it is gone the
   * enclosing symbol of the row is used. `how`: exact | moved | symbol | approx.
   */
  async openRow(pid, row) {
    await this.nav.ready();
    const base = this.nav.baseFor(pid, row.r) || this.nav.baseFor(pid, null);
    if (!base || !this.nav.inWorkspace(base)) {
      this.nav.notify(`The repository ${row.r} is not open in this window, so ${row.p} cannot be opened.`);
      return null;
    }
    const uri = vscode.Uri.joinPath(vscode.Uri.file(base), ...String(row.p).split("/").filter(Boolean));
    if (!inside(realpath(base), realpath(uri.fsPath))) return null;
    let doc;
    try { doc = await vscode.workspace.openTextDocument(uri); } catch {
      this.nav.notify(`${row.p} is not in this checkout of ${row.r} (the index may be older than the checkout).`);
      return null;
    }
    const total = doc.lineCount;
    let first = row.s > 0 ? row.s - 1 : 0;
    let last = row.s > 0 ? row.s + Math.max(row.n, 1) - 2 : 0;
    let how = row.s > 0 ? "exact" : "file";
    if (row.s > 0 && row.k === "mention" && !(first < total && doc.lineAt(first).text.includes(row.e))) {
      let found = -1;
      for (let d = 1; d <= MOVE_WINDOW && found < 0; d++) {
        for (const l of [first - d, first + d]) if (l >= 0 && l < total && doc.lineAt(l).text.includes(row.e)) { found = l; break; }
      }
      if (found >= 0) { how = "moved"; last = found + (last - first); first = found; } else how = "approx";
    }
    if (how === "approx" || (row.s > 0 && first >= total)) {
      const sym = await this.symbolRange(doc, row.sym);
      if (sym) { how = "symbol"; first = sym.start.line; last = sym.end.line; } else { how = "approx"; first = Math.min(first, total - 1); last = Math.min(last, total - 1); }
    }
    first = Math.max(0, Math.min(first, total - 1));
    last = Math.max(first, Math.min(last, total - 1));
    const sel = new vscode.Selection(first, 0, last, doc.lineAt(last).text.length);
    const ed = await vscode.window.showTextDocument(doc, { preview: true, viewColumn: this.nav.ctl.editorColumn(), selection: sel });
    ed.revealRange(sel, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    this.lastOpened = { uri: uri.toString(), line: first + 1, endLine: last + 1, how, entity: row.e, kind: row.k };
    return this.lastOpened;
  }

  async symbolRange(doc, name) {
    if (!name) return null;
    const leaf = String(name).split(".").pop();
    let syms;
    try { syms = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", doc.uri); } catch { return null; }
    const walk = (list) => {
      for (const s of list || []) {
        if (s.name === leaf) return s.range;
        const inner = walk(s.children);
        if (inner) return inner;
      }
      return null;
    };
    return walk(syms);
  }
}

module.exports = { LineAnchors, codeAnchorsPath, lineRows, rowsAt, lensTitle };
