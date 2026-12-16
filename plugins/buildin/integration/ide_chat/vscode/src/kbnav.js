// Navigation between code and the knowledge bases inside VS Code's own editor (Corvin-Knowledge CONCEPT-0146, ADR-2351, ADR-2353):
// Ctrl+click (document links), F12 (definition) and hover on a Corvin reference in any file, the `corvinos.openRef` command those
// links run, the resolver the chat webview asks (`resolveRef`) and the navigate-only URI handler `vscode://corvinos.corvinos-chat/open`.
// What text IS a reference is decided by lib/kb-refs.js (the shared grammar); this file decides WHICH entity or file it names.
//
// Data: the console's existing read-only routes only (`GET /v1/console/projects`, `GET .../corvin-knowledge/graph?project=<id>`), read
// through the relay allowlist into one in-memory index per knowledge base. Providers read that index and never call the console while
// answering; a background refresh runs on first use, on window focus after 60 s, when the workbench reloads a graph, and on
// "Refresh knowledge-base links". Nothing here writes a file or sends a chat message; the one process it starts is `git blame` / `git show`
// for "Open the decision behind this line", and only in a trusted window (never from a link or the URI handler).
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const Refs = require("../lib/kb-refs.js");

const PID_RE = /^[a-z0-9][a-z0-9-]{0,27}$/;
/** Where kb.py writes each type (sources.yaml of the template); the same table openKbFile used. */
const DIRS = { decision: ["decisions"], concept: ["concepts"], idea: ["ideas"], plan: ["implementation-plans", "implementation"],
  review: ["adversarial-reviews", "reviews"], note: ["notes"], initiative: ["kb/initiatives"], epic: ["kb/epics"], task: ["kb/tasks"] };
const MAX_SCAN_CHARS = 1 << 20;                    // files above 1 MB are not scanned for links
const SKIP_PATH_RE = /[\\/](?:node_modules|\.git|dist)(?:[\\/]|$)/;
const STALE_MS = 60_000;
const NAV_COMMANDS = ["corvinos.openRef", "corvinos.askAbout"];
const URI_REF_MAX = 2048;
const TYPE_LABEL = { decision: "decision", concept: "concept", idea: "idea", plan: "plan", review: "review", note: "note", task: "task", epic: "epic", initiative: "initiative" };

/** A command: URI for a document link / hover link. The arguments are JSON built from the matched text only (ADR-2353 rule 4). */
function commandUri(command, arg) {
  return vscode.Uri.parse(`command:${command}?${encodeURIComponent(JSON.stringify([arg]))}`);
}

const inside = (base, p) => { const r = path.relative(base, p); return !!r && !r.startsWith("..") && !path.isAbsolute(r); };
const insideOrSame = (base, p) => p === base || inside(base, p);
function realpath(p) { try { return fs.realpathSync(p); } catch { return p; } }

/**
 * The entity's own Markdown file on this machine, or null. The folder is the knowledge base's `repo_path` from the console, the file
 * name comes from the graph; the result must lie inside that knowledge base AND inside the registered project folder after following
 * links (openKbFile's containment rule, now shared by the chat's "open the file" button, F12, the links and the URI handler).
 */
function locateKbFile({ repo, home, type, file }) {
  if (typeof file !== "string" || !/^[\w.-]{1,200}\.md$/.test(file) || typeof repo !== "string" || !path.isAbsolute(repo)) return null;
  if (typeof home !== "string" || !path.isAbsolute(home)) return null;
  const root = realpath(repo);
  const own = realpath(home);
  for (const d of DIRS[type] || []) {
    const cand = path.join(repo, ...d.split("/"), file);
    if (!fs.existsSync(cand)) continue;
    const real = realpath(cand);
    if (!inside(root, real) || !insideOrSame(own, real)) continue;
    return real;
  }
  return null;
}

/** The repository a folder is a checkout of, read from its .git/config (a file read, no process): `owner/name` lowercased, or null. */
function remoteName(dir) {
  try {
    let git = path.join(dir, ".git");
    const st = fs.statSync(git);
    if (st.isFile()) {                                // a worktree or submodule: "gitdir: <path>"
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(git, "utf8"));
      if (!m) return null;
      git = path.resolve(dir, m[1].trim());
      const common = path.join(git, "commondir");
      if (fs.existsSync(common)) git = path.resolve(git, fs.readFileSync(common, "utf8").trim());
    }
    const conf = fs.readFileSync(path.join(git, "config"), "utf8");
    const m = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/.exec(conf);
    if (!m) return null;
    const url = m[1].replace(/\.git$/, "").replace(/\/+$/, "");
    return url.split(/[/:]/).slice(-1)[0] || null;
  } catch {
    return null;
  }
}

class KbNav {
  /**
   * @param {object} deps
   * @param {() => Promise<object>} deps.makeClient  a CorvinClient for the current console URL (its `api` enforces the relay allowlist)
   * @param {object} deps.ctl                       the ChatController: resolveFile, insideFolder, editorColumn, reveal
   * @param {(dir: string) => boolean} deps.isCorvinSource  a folder that is Corvin's own source checkout
   */
  constructor({ makeClient, ctl, isCorvinSource }) {
    this.makeClient = makeClient;
    this.ctl = ctl;
    this.isCorvinSource = isCorvinSource || (() => false);
    this.kbs = new Map();             // project id -> { project, title, repo, home, ents, byId, byKey }
    this.projects = [];               // the console's project list (id, title, path)
    this.chatProject = null;          // the project attached to the open chat (resolution rule 4)
    this.loadedAt = 0;
    this.loading = null;
    this.lastError = null;
    this.notices = [];                // every notification this module showed (the navigation suite counts them)
    this.stats = { hover: [], links: [] };
    this._lastUri = 0;
    this._folderRepo = new Map();
    this.enabled = true;
  }

  // ---- data ------------------------------------------------------------------------------------------------------------------------

  /** Reads the projects and the graphs of the knowledge bases in use; one run at a time. `wait` returns the run's promise. */
  refresh(reason = "") {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const client = await this.makeClient();
        const projects = (await client.listProjects()).filter((p) => p && PID_RE.test(p.id));
        this.projects = projects;
        const want = this.wantedProjects(projects);
        const loaded = await Promise.all(want.map((pid) => this.fetchKb(client, pid).catch(() => null)));
        const next = new Map();
        for (const kb of loaded) if (kb) next.set(kb.project, kb);
        for (const [pid, kb] of this.kbs) if (!next.has(pid) && projects.some((p) => p.id === pid)) next.set(pid, kb);   // on-demand ones stay
        this.kbs = next;
        this.loadedAt = Date.now();
        this.lastError = null;
      } catch (e) {
        this.lastError = e && e.message ? e.message : String(e);
        this.loadedAt = Date.now();      // a console that is not running is asked again after STALE_MS, not on every keystroke
      } finally {
        this.loading = null;
      }
      void reason;
    })();
    return this.loading;
  }

  /** Starts a refresh in the background when nothing was read yet or the data is older than a minute; never waits. */
  touch() {
    if (!this.enabled) return;
    if (!this.loading && (!this.loadedAt || Date.now() - this.loadedAt > STALE_MS)) this.refresh("stale").catch(() => {});
  }

  /** Waits for data: the first read, or a running one. */
  async ready() {
    if (this.loading) await this.loading;
    if (!this.loadedAt) await this.refresh("first use");
  }

  /** corvin, the chat's project, and every registered project whose folder is (or holds, or lies in) an open workspace folder. */
  wantedProjects(projects) {
    const out = new Set(["corvin"]);
    if (this.chatProject) out.add(this.chatProject);
    const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file").map((f) => realpath(f.uri.fsPath));
    for (const p of projects) {
      if (p.id === "corvin" || typeof p.path !== "string" || !p.path) continue;
      const pp = realpath(p.path);
      if (folders.some((f) => insideOrSame(f, pp) || insideOrSame(pp, f))) out.add(p.id);
    }
    return [...out].filter((pid) => projects.some((p) => p.id === pid));
  }

  async fetchKb(client, pid) {
    const g = await client.api("GET", `/v1/console/plugins/corvin-knowledge/graph?project=${pid}`);
    return this.makeKb(pid, g);
  }

  /** Feeds a graph the workbench just read (the same GET) into the index, so the editor follows the workbench's reload. */
  ingestGraph(pid, g) {
    if (!PID_RE.test(String(pid)) || !g || typeof g !== "object") return;
    const kb = this.makeKb(pid, g);
    if (kb) this.kbs.set(pid, kb);
    this.touch();                     // the project list (registered folders) comes with the first refresh
  }

  makeKb(pid, g) {
    if (!g || !Array.isArray(g.entities)) return null;
    const proj = this.projects.find((p) => p.id === pid);
    const ents = [];
    const byId = new Map();
    const byKey = new Map();
    for (const e of g.entities) {
      if (!e || typeof e.id !== "string" || typeof e.label !== "string") continue;
      const ent = { key: e.id.slice(0, 64), id: e.label.slice(0, 40), type: String(e.type || "").slice(0, 20), title: String(e.title || "").slice(0, 300),
        status: String(e.status || "").slice(0, 30), file: typeof e.file === "string" ? e.file.slice(0, 220) : "", project: pid };
      ents.push(ent);
      byKey.set(ent.key, ent);
      const id = Refs.normalise(ent.id) || ent.id;
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(ent);
    }
    return { project: pid, title: proj ? String(proj.title || pid) : pid, repo: typeof g.repo_path === "string" ? g.repo_path : "",
      home: proj && typeof proj.path === "string" ? proj.path : "", ents, byId, byKey };
  }

  /** The project's knowledge base, read now if it is registered and not in the index yet (an explicit corvin://kb/<project>/ ref). */
  async ensureKb(pid) {
    if (this.kbs.has(pid)) return this.kbs.get(pid);
    await this.ready();
    if (this.kbs.has(pid) || !this.projects.some((p) => p.id === pid)) return this.kbs.get(pid) || null;
    try {
      const kb = await this.fetchKb(await this.makeClient(), pid);
      if (kb) this.kbs.set(pid, kb);
      return kb;
    } catch {
      return null;
    }
  }

  setChatProject(pid) {
    const next = pid && PID_RE.test(pid) ? pid : null;
    if (next === this.chatProject) return;
    this.chatProject = next;
    if (next && !this.kbs.has(next) && this.loadedAt) this.ensureKb(next).catch(() => {});
  }

  /** True when a knowledge base in use knows this id (bare T-/E-/I- ids are links only then, ADR-2351 decision 3). */
  knows(id) {
    for (const kb of this.kbs.values()) if (kb.byId.has(id)) return true;
    return false;
  }

  // ---- resolution (ADR-2351 decisions 4-6) ---------------------------------------------------------------------------------------

  /** The knowledge bases to ask, in order, for a reference written in `from.uri` / shown in `from.project`. */
  contextOrder(from) {
    const order = [];
    const add = (pid) => { if (pid && !order.includes(pid)) order.push(pid); };
    const uri = from && from.uri ? (typeof from.uri === "string" ? vscode.Uri.parse(from.uri) : from.uri) : null;
    if (uri && uri.scheme === "file") {
      const p = realpath(uri.fsPath);
      // 2. the KB the containing document belongs to
      for (const kb of this.kbs.values()) if (kb.repo && inside(realpath(kb.repo), p)) add(kb.project);
      // 3. the KB of the code repo the document lives in: a registered project folder, or Corvin's own checkout -> corvin
      for (const pr of this.projects) {
        if (pr.id !== "corvin" && typeof pr.path === "string" && pr.path && inside(realpath(pr.path), p)) add(pr.id);
      }
      const folder = vscode.workspace.getWorkspaceFolder(uri);
      if (folder && folder.uri.scheme === "file" && this.isCorvinSource(folder.uri.fsPath)) add("corvin");
    }
    // 4. the project the reader shows / the chat is attached to
    if (from && from.project && PID_RE.test(from.project)) add(from.project);
    add(this.chatProject);
    // 5. the built-in corvin KB
    add("corvin");
    return order;
  }

  /** Candidates for one id in one KB: kb_model.Index.resolve - superseded twins drop out, two live files stay two (ambiguous). */
  static candidates(kb, id) {
    const hits = kb.byId.get(id) || [];
    const live = hits.filter((h) => h.status !== "superseded");
    return live.length ? live : hits;
  }

  /**
   * Resolves an entity reference (a kb-refs result) synchronously from the index:
   * {winner: {project, title, hits} | null, others: [{project, title, hits}], ambiguous, order}.
   */
  resolve(r, from) {
    const res = { winner: null, others: [], ambiguous: false, order: [] };
    if (!r || !Refs.isEntity(r)) return res;
    if (r.kind === "uid" || (r.kind === "qualified" && Refs.ULID_RE.test(r.ref))) {
      const key = r.kind === "uid" ? r.value : r.ref;
      const kbs = r.kind === "qualified" ? [this.kbs.get(r.project)].filter(Boolean) : [...this.kbs.values()];
      for (const kb of kbs) {
        const e = kb.byKey.get(key);
        if (e) { res.winner = { project: kb.project, title: kb.title, hits: [e] }; break; }
      }
      return res;
    }
    const id = r.kind === "qualified" ? r.ref : r.value;
    if (r.kind === "qualified") {
      const kb = this.kbs.get(r.project);
      const hits = kb ? KbNav.candidates(kb, id) : [];
      if (hits.length) res.winner = { project: kb.project, title: kb.title, hits };
      res.ambiguous = hits.length > 1;
      res.order = [r.project];
      return res;
    }
    res.order = this.contextOrder(from);
    const asked = [...res.order, ...[...this.kbs.keys()].filter((p) => !res.order.includes(p))];
    for (const pid of asked) {
      const kb = this.kbs.get(pid);
      if (!kb) continue;
      const hits = KbNav.candidates(kb, id);
      if (!hits.length) continue;
      if (!res.winner && res.order.includes(pid)) res.winner = { project: pid, title: kb.title, hits };
      else res.others.push({ project: pid, title: kb.title, hits });
    }
    if (!res.winner && res.others.length) res.winner = res.others.shift();    // only a KB outside the order knows it: still not hidden
    res.ambiguous = !!res.winner && res.winner.hits.length > 1;
    return res;
  }

  /** Same, after making sure the data (and an explicitly named project's KB) is there. */
  async resolveAsync(r, from) {
    await this.ready();
    if (r && r.kind === "qualified") await this.ensureKb(r.project);
    if (from && from.project && PID_RE.test(from.project)) await this.ensureKb(from.project);
    return this.resolve(r, from);
  }

  /** The local file of an entity, or null (KB on another machine, outside the registered folder, not found). */
  fileOf(ent) {
    const kb = this.kbs.get(ent.project);
    if (!kb) return null;
    const p = locateKbFile({ repo: kb.repo, home: kb.home, type: ent.type, file: ent.file });
    return p ? vscode.Uri.file(p) : null;
  }

  // ---- opening ---------------------------------------------------------------------------------------------------------------------

  notify(message, level = "info") {
    this.notices.push({ level, message, at: Date.now() });
    if (this.notices.length > 200) this.notices.shift();
    const show = level === "warn" ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    show(message);
  }

  /** Picks one of several live entities that carry one id; never guesses (ADR-2351 decision 5). Resolves to the entity or null. */
  async pick(hits, id) {
    const items = hits.map((h) => ({ label: h.id, description: `${h.status} · ${h.project}`, detail: `${h.title}  —  ${h.file}`, h }));
    this.lastPick = { id, items: items.map((i) => ({ label: i.label, description: i.description, detail: i.detail })) };
    const chosen = await vscode.window.showQuickPick(items, { placeHolder: `${hits.length} live entries carry ${id}: which one?`, matchOnDetail: true });
    return chosen ? chosen.h : null;
  }

  async openEntity(ent) {
    const uri = this.fileOf(ent);
    if (!uri) {
      this.notify(`${ent.id} (${ent.title}) is in the knowledge base of "${ent.project}", but its file is not on this machine or not inside the registered folder.`);
      return false;
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, { preview: true, viewColumn: this.ctl.editorColumn() });
    return true;
  }

  /** The open workspace folder that is a checkout of repository `name`: by folder name, then by the origin remote's last segment. */
  folderForRepo(name) {
    const want = String(name).toLowerCase();
    const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file");
    const byName = folders.find((f) => f.name.toLowerCase() === want);
    if (byName) return byName;
    for (const f of folders) {
      if (!this._folderRepo.has(f.uri.fsPath)) this._folderRepo.set(f.uri.fsPath, remoteName(f.uri.fsPath));
      const r = this._folderRepo.get(f.uri.fsPath);
      if (r && r.toLowerCase() === want) return f;
    }
    return null;
  }

  /** A `repo:<Repo>/<path>` reference as a file (or folder) uri inside the folder mapped to that repo; null (and one notice) otherwise. */
  async uriForRepoPath(r) {
    const folder = this.folderForRepo(r.repo);
    if (!folder) {
      this.notify(`${r.repo} is not open in this window, so repo:${r.repo}/${r.path} cannot be opened here.`);
      return null;
    }
    const parts = r.path.split("/").filter(Boolean);
    if (!parts.length || parts.includes("..")) return null;
    const u = vscode.Uri.joinPath(folder.uri, ...parts);
    if (!(await this.ctl.insideFolder(folder, u))) {
      this.notify(`repo:${r.repo}/${r.path} leaves the folder ${folder.name}, so it is not opened.`);
      return null;
    }
    try { await vscode.workspace.fs.stat(u); } catch {
      this.notify(`repo:${r.repo}/${r.path} does not exist in ${folder.name}.`);
      return null;
    }
    return u;
  }

  async showAt(uri, line, col) {
    const doc = await vscode.workspace.openTextDocument(uri);
    const ed = await vscode.window.showTextDocument(doc, { preview: true, viewColumn: this.ctl.editorColumn() });
    const l = Math.min(Math.max((line || 1) - 1, 0), Math.max(doc.lineCount - 1, 0));
    const c = Math.min(Math.max((col || 1) - 1, 0), doc.lineAt(l).text.length);
    const pos = new vscode.Position(l, c);
    ed.selection = new vscode.Selection(pos, pos);
    ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    return ed;
  }

  /** A relative path from a file: the folder of that file first (a two-folder workspace opens the neighbour), then every open folder. */
  async uriForPath(p, fromUri) {
    const from = fromUri ? (typeof fromUri === "string" ? vscode.Uri.parse(fromUri) : fromUri) : null;
    const folder = from ? vscode.workspace.getWorkspaceFolder(from) : null;
    const rel = String(p).replace(/\\/g, "/").split("/");
    if (folder && !path.isAbsolute(p) && !/^[A-Za-z]:[\\/]/.test(p) && !rel.includes("..")) {
      const u = vscode.Uri.joinPath(folder.uri, ...rel.filter(Boolean));
      try {
        if ((await vscode.workspace.fs.stat(u)).type & vscode.FileType.File && (await this.ctl.insideFolder(folder, u))) return u;
      } catch { /* not in this folder: every open folder below */ }
    }
    return this.ctl.resolveFile(p);
  }

  /**
   * `corvinos.openRef`: what a document link, a hover link or the URI handler runs. `arg.ref` is the matched text, `arg.from.uri` the
   * document it was written in, `arg.from.project` the project a view shows. Opens, picks on ambiguity, or says why not (one notice).
   */
  async openRef(arg) {
    const a = arg && typeof arg === "object" ? arg : {};
    const r = typeof a.ref === "string" && a.ref.length <= URI_REF_MAX ? Refs.parseRef(a.ref) : null;
    const from = a.from && typeof a.from === "object" ? { uri: typeof a.from.uri === "string" ? a.from.uri : undefined,
      project: typeof a.from.project === "string" && PID_RE.test(a.from.project) ? a.from.project : undefined } : {};
    if (!r) { this.notify("That is not a Corvin reference."); return false; }
    if (Refs.isEntity(r)) {
      const res = await this.resolveAsync(r, from);
      const shown = r.kind === "qualified" ? `corvin://kb/${r.project}/${r.ref}` : r.kind === "uid" ? `kb:${r.value}` : r.value;
      if (!res.winner) {
        const names = [...this.kbs.values()].map((k) => k.title).join(", ") || "none could be read";
        this.notify(`${shown} is unknown in the open knowledge bases (${names}).`);
        return false;
      }
      const ent = res.ambiguous ? await this.pick(res.winner.hits, shown) : res.winner.hits[0];
      if (!ent) return false;
      return this.openEntity(ent);
    }
    if (r.kind === "path") {
      const u = await this.uriForPath(r.path, from.uri);
      if (!u) return false;
      await this.showAt(u, r.line, r.col);
      return true;
    }
    if (r.kind === "repoPath") {
      const u = await this.uriForRepoPath(r);
      if (!u) return false;
      if (r.path.endsWith("/")) { await vscode.commands.executeCommand("revealInExplorer", u); return true; }
      await this.showAt(u, r.line, r.col);
      return true;
    }
    if (r.kind === "symbol" && r.path) {
      const u = await this.uriForPath(r.path, from.uri);
      if (!u) return false;
      const ed = await this.showAt(u, 1, 1);
      await this.revealSymbol(ed, r.name);
      return true;
    }
    this.notify(`${a.ref} cannot be opened from here.`);
    return false;
  }

  /** Moves the cursor to a name (`Class::method`, `Class.method` or `func`) from the file's own outline; stays at line 1 otherwise. */
  async revealSymbol(ed, name) {
    let syms = [];
    try { syms = (await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", ed.document.uri)) || []; } catch { return; }
    const parts = String(name).split(/::|\./).filter(Boolean);
    let level = syms;
    let hit = null;
    for (const part of parts) {
      hit = (level || []).find((s) => s.name === part || s.name.startsWith(`${part}(`));
      if (!hit) break;
      level = hit.children;
    }
    if (!hit) {
      const flat = [];
      const walk = (xs) => { for (const s of xs || []) { flat.push(s); walk(s.children); } };
      walk(syms);
      hit = flat.find((s) => s.name === parts[parts.length - 1]);
    }
    if (!hit) return;
    const pos = (hit.selectionRange || hit.range || hit.location.range).start;
    ed.selection = new vscode.Selection(pos, pos);
    ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  /** The webview's resolver call: {hits, chosen, ambiguous}; on ambiguity the person picks here, in the IDE. */
  async resolveForView(refText, project) {
    const r = typeof refText === "string" && refText.length <= 200 ? Refs.parseRef(refText) : null;
    if (!r || !Refs.isEntity(r)) return { hits: [], chosen: null, ambiguous: false };
    const res = await this.resolveAsync(r, { project: project && PID_RE.test(project) ? project : undefined });
    if (!res.winner) return { hits: [], chosen: null, ambiguous: false };
    const all = [...res.winner.hits, ...res.others.flatMap((o) => o.hits)];
    const hits = all.map((h) => ({ project: h.project, key: h.key, id: h.id, type: h.type, title: h.title, status: h.status }));
    if (!res.ambiguous) return { hits, chosen: 0, ambiguous: false };
    const ent = await this.pick(res.winner.hits, r.value);
    return { hits, chosen: ent ? all.indexOf(ent) : null, ambiguous: true };
  }

  // ---- providers -------------------------------------------------------------------------------------------------------------------

  /** Whether a document is scanned at all: not too large, not minified, not in node_modules/.git/dist. */
  scannable(doc) {
    if (!this.enabled) return false;
    if (doc.uri.scheme === "file" && SKIP_PATH_RE.test(doc.uri.fsPath)) return false;
    if (/\.min\.(?:js|css|mjs)$/i.test(doc.uri.path)) return false;
    const n = doc.getText().length;
    if (n > MAX_SCAN_CHARS) return false;
    return !(doc.lineCount > 0 && n / doc.lineCount > 1000);              // a minified bundle: very long lines
  }

  /** Whether a scanned reference becomes a link in the editor. */
  linkable(r) {
    if (Refs.isEntity(r)) return r.kind !== "id" || !Refs.NEEDS_KNOWN.has(r.prefix) || this.knows(r.value);
    if (r.kind === "path") return r.line !== undefined;                 // a bare path in code is left to the language's own links
    if (r.kind === "repoPath") return true;
    return r.kind === "symbol" && !!r.path;
  }

  /**
   * The links of a document: ranges only (the grammar, no resolution); target and tooltip are filled by resolveDocumentLink when the
   * editor needs them (hover over a link, Ctrl+click). That keeps a dense file inside the 5 ms per 1 000 lines budget.
   */
  provideDocumentLinks(doc) {
    this.touch();
    if (!this.scannable(doc)) return [];
    const t0 = process.hrtime.bigint();
    const text = doc.getText();
    const out = [];
    const uri = doc.uri.toString();
    for (const r of Refs.scan(text)) {
      if (!this.linkable(r)) continue;
      const link = new vscode.DocumentLink(new vscode.Range(doc.positionAt(r.start), doc.positionAt(r.end)));
      link.corvin = { ref: text.slice(r.start, r.end), r, uri };
      out.push(link);
    }
    this.stats.links.push({ ms: Number(process.hrtime.bigint() - t0) / 1e6, lines: doc.lineCount, links: out.length });
    if (this.stats.links.length > 1000) this.stats.links.shift();
    return out;
  }

  /** Target and tooltip of one link: a command URI built from the matched text only (ADR-2353 rule 4). */
  resolveDocumentLink(link) {
    const c = link && link.corvin;
    if (!c) return link;
    link.target = commandUri("corvinos.openRef", { ref: c.ref, from: { uri: c.uri } });
    link.tooltip = this.tooltip(c.r, vscode.Uri.parse(c.uri));
    return link;
  }

  tooltip(r, uri) {
    if (!Refs.isEntity(r)) return r.kind === "repoPath" ? `Open ${r.value} in the folder of ${r.repo}` : `Open ${r.path || r.value}`;
    const res = this.resolve(r, { uri });
    if (!res.winner) return `${r.value}: unknown in the open knowledge bases`;
    const e = res.winner.hits[0];
    return res.ambiguous ? `${e.id}: ${res.winner.hits.length} live entries in ${res.winner.title} - choose one` : `${e.id} ${e.title} (${res.winner.title})`;
  }

  /** The reference under the cursor, from the grammar run over that one line. */
  static refAt(doc, pos) {
    const line = doc.lineAt(pos.line).text;
    if (line.length > 20_000) return null;
    const r = Refs.scan(line).find((x) => pos.character >= x.start && pos.character <= x.end);
    return r ? { r, range: new vscode.Range(pos.line, r.start, pos.line, r.end), text: line.slice(r.start, r.end) } : null;
  }

  async provideDefinition(doc, pos) {
    if (!this.scannable(doc)) return null;
    const at = KbNav.refAt(doc, pos);
    if (!at) return null;
    const { r } = at;
    if (Refs.isEntity(r)) {
      const res = this.resolve(r, { uri: doc.uri });
      if (!res.winner) { this.touch(); return null; }
      // two live files for one id: both are returned and VS Code lets the person choose (peek list) - never a guess
      const locs = res.winner.hits.map((h) => this.fileOf(h)).filter(Boolean).map((u) => new vscode.Location(u, new vscode.Position(0, 0)));
      return locs.length ? locs : null;
    }
    if (r.kind === "path" || (r.kind === "symbol" && r.path)) {
      const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
      const rel = r.path.replace(/\\/g, "/").split("/");
      if (!folder || rel.includes("..") || path.isAbsolute(r.path)) return null;
      const u = vscode.Uri.joinPath(folder.uri, ...rel.filter(Boolean));
      try {
        if (!((await vscode.workspace.fs.stat(u)).type & vscode.FileType.File) || !(await this.ctl.insideFolder(folder, u))) return null;
      } catch { return null; }
      return new vscode.Location(u, new vscode.Position(Math.max((r.line || 1) - 1, 0), Math.max((r.col || 1) - 1, 0)));
    }
    return null;
  }

  provideHover(doc, pos) {
    if (!this.scannable(doc)) return null;
    const t0 = process.hrtime.bigint();
    try {
      const at = KbNav.refAt(doc, pos);
      if (!at || !Refs.isEntity(at.r)) return null;
      this.touch();
      return new vscode.Hover(this.hoverMarkdown(at.r, at.text, doc.uri), at.range);
    } finally {
      this.stats.hover.push(Number(process.hrtime.bigint() - t0) / 1e6);
      if (this.stats.hover.length > 2000) this.stats.hover.shift();
    }
  }

  /**
   * The hover: id, type, status and title of the winner, the knowledge base it is in, every other knowledge base that also knows the
   * id, and two command links. KB text is appended as TEXT (escaped), never as Markdown or HTML; only the own navigation commands are
   * trusted (ADR-2353 rule 4).
   */
  hoverMarkdown(r, text, uri) {
    const md = new vscode.MarkdownString(undefined, false);
    // appendText escapes Markdown; `&` and `<` are escaped too, so no title can ever form an HTML tag or an entity of its own
    const appendText = md.appendText.bind(md);
    md.appendText = (v) => appendText(String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;"));
    md.isTrusted = { enabledCommands: NAV_COMMANDS };
    md.supportHtml = false;
    const res = this.resolve(r, { uri });
    const shown = text;
    if (!res.winner) {
      md.appendText(`${shown}: unknown in the open knowledge bases`);
      const names = [...this.kbs.values()].map((k) => k.title);
      md.appendText(names.length ? ` (${names.join(", ")}).` : this.lastError ? " (the console could not be read)." : " (not read yet).");
      return md;
    }
    const e = res.winner.hits[0];
    md.appendMarkdown("**");
    md.appendText(e.id);
    md.appendMarkdown("** · ");
    md.appendText(`${TYPE_LABEL[e.type] || e.type} · ${e.status} · ${res.winner.title}`);
    md.appendMarkdown("\n\n");
    md.appendText(e.title);
    if (res.ambiguous) {
      md.appendMarkdown("\n\n");
      md.appendText(`${res.winner.hits.length} live entries carry this id in ${res.winner.title}: ${res.winner.hits.map((h) => `${h.title} (${h.status})`).join("; ")}. Opening asks which one.`);
    }
    if (r.kind === "uid" && r.id && r.id !== e.id) {
      md.appendMarkdown("\n\n");
      md.appendText(`The reference says ${r.id}; the entry is ${e.id} now.`);
    }
    if (res.others.length) {
      md.appendMarkdown("\n\n");
      md.appendText(`also in: ${res.others.map((o) => `${o.title} (${o.hits.map((h) => `${h.id} ${h.title}`).join("; ")})`).join(" · ")}`);
    }
    const arg = { ref: shown, from: { uri: uri.toString() } };
    md.appendMarkdown(`\n\n[Open](${commandUri("corvinos.openRef", arg)}) · [Ask in chat](${commandUri("corvinos.askAbout", { ref: shown })})`);
    return md;
  }

  /**
   * Ctrl+T: knowledge-base entries next to code symbols (T-0602, the part that needs no anchor index): an entry matches when its id starts
   * with the query or its title holds every word of it. Only entries whose file is on this machine are offered (a symbol needs a place).
   */
  provideWorkspaceSymbols(query) {
    const t0 = process.hrtime.bigint();
    const q = String(query || "").trim().toLowerCase();
    this.touch();
    if (q.length < 2 || !this.enabled) return [];
    const words = q.split(/\s+/).filter(Boolean);
    const out = [];
    for (const kb of this.kbs.values()) {
      for (const e of kb.ents) {
        const id = e.id.toLowerCase();
        const title = e.title.toLowerCase();
        if (!(id.startsWith(q) || words.every((w) => title.includes(w) || id.includes(w)))) continue;
        const uri = this.fileOf(e);
        if (!uri) continue;
        out.push(new vscode.SymbolInformation(`${e.id} ${e.title}`, vscode.SymbolKind.File, `${kb.title} · ${e.type} · ${e.status}`,
          new vscode.Location(uri, new vscode.Position(0, 0))));
        if (out.length >= 100) break;
      }
      if (out.length >= 100) break;
    }
    this.stats.symbols = Number(process.hrtime.bigint() - t0) / 1e6;
    return out;
  }

  /**
   * "Open the decision behind this line" (T-0605, the part that needs no anchor index): git blame of the ONE line under the cursor, the
   * knowledge ids its commit message names (the same grammar, commit-message context), resolved like a link; a pick of them. It runs git,
   * so it is off in Restricted Mode (ADR-2353 rule 5). The reverse map (decisions whose `commits:` list the SHA) needs the anchor index.
   */
  async decisionForLine(editor) {
    const ed = editor || vscode.window.activeTextEditor;
    if (!vscode.workspace.isTrusted) { this.notify("Open the decision behind this line is not available in Restricted Mode: it reads the git history."); return null; }
    if (!ed || ed.document.uri.scheme !== "file") { this.notify("Open a file of a git repository first."); return null; }
    const folder = vscode.workspace.getWorkspaceFolder(ed.document.uri);
    if (!folder || folder.uri.scheme !== "file") { this.notify("The file is not in an open folder."); return null; }
    const line = ed.selection.active.line + 1;
    const rel = path.relative(folder.uri.fsPath, ed.document.uri.fsPath);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    let gitBin = "git";
    try {
      const g = vscode.extensions.getExtension("vscode.git");
      const p = g && g.isActive && g.exports && g.exports.getAPI ? g.exports.getAPI(1).git.path : "";
      if (p) gitBin = p;
    } catch { /* the plain git on PATH */ }
    const git = (args) => new Promise((resolve) => {
      require("child_process").execFile(gitBin, ["-C", folder.uri.fsPath, ...args], { timeout: 10_000, maxBuffer: 1 << 20, windowsHide: true },
        (err, stdout) => resolve(err ? null : String(stdout)));
    });
    const blame = await git(["blame", "--porcelain", "-L", `${line},${line}`, "--", rel]);
    const sha = blame && /^([0-9a-f]{40}) /.exec(blame);
    if (!sha) { this.notify(`Line ${line} has no recorded commit (not in git, or the file is not committed).`); return null; }
    if (/^0+$/.test(sha[1])) { this.notify(`Line ${line} is not committed yet.`); return null; }
    const msg = (await git(["show", "-s", "--format=%B", sha[1]])) || "";
    const seen = new Set();
    const items = [];
    for (const r of Refs.scan(msg, { context: "commits" })) {
      if (!Refs.isEntity(r)) continue;
      const res = this.resolve(r, { uri: ed.document.uri });
      for (const h of res.winner ? res.winner.hits : []) {
        if (seen.has(h.key)) continue;
        seen.add(h.key);
        items.push({ label: h.id, description: `${h.status} · ${res.winner.title}`, detail: h.title, h });
      }
    }
    const short = sha[1].slice(0, 9);
    this.lastLinePick = { sha: sha[1], items: items.map((i) => ({ label: i.label, description: i.description, detail: i.detail })) };
    if (!items.length) { this.notify(`The commit ${short} of line ${line} names no knowledge-base entry.`); return null; }
    const chosen = await vscode.window.showQuickPick(items, { placeHolder: `Line ${line} was last changed in ${short}: the entries its message names` });
    if (!chosen) return null;
    await this.openEntity(chosen.h);
    return chosen.h;
  }

  // ---- outside -> IDE (ADR-2353) ---------------------------------------------------------------------------------------------------

  /**
   * vscode://corvinos.corvinos-chat/open?ref=<entity reference>[&project=<id>]. Navigate only: an entity id, a corvin://kb/<project>/
   * reference or kb:<uid>, never a path, repo: path, symbol or commit; `project` must be one the console lists for this session. One
   * navigation per second; a status bar message says a link did it. Opens the entity's KB file (a pick when two live files carry the id).
   */
  async handleUri(uri) {
    const refuse = (why) => { this.notify(`A link asked to open something in VS Code and was refused: ${why}`, "warn"); return false; };
    const now = Date.now();
    if (now - this._lastUri < 1000) return refuse("only one link per second is followed.");
    this._lastUri = now;
    if (!this.enabled) return refuse("knowledge-base navigation is switched off (setting corvinos.kbNavigation).");
    if (!uri || uri.path !== "/open") return refuse(`unknown link ${uri ? uri.path : ""}.`);
    let q;
    try { q = new URLSearchParams(uri.query); } catch { return refuse("the link could not be read."); }
    const keys = [...q.keys()];
    if (keys.some((k) => k !== "ref" && k !== "project") || keys.filter((k) => k === "ref").length !== 1 || keys.filter((k) => k === "project").length > 1) {
      return refuse("the link carries other parameters than ref and project.");
    }
    const ref = q.get("ref") || "";
    if (!ref || ref.length > URI_REF_MAX) return refuse("the link names no reference.");
    const r = Refs.parseRef(ref);
    if (!r || !(r.kind === "id" || r.kind === "qualified" || r.kind === "uid")) return refuse(`${ref.slice(0, 120)} is not a knowledge-base entry (a link may only name an entry, never a file).`);
    const project = q.get("project");
    if (project !== null) {
      if (!PID_RE.test(project)) return refuse("the project name is not valid.");
      let listed;
      try { listed = (await (await this.makeClient()).listProjects()).some((p) => p && p.id === project); } catch { return refuse("the console did not answer, so the project could not be checked."); }
      if (!listed) return refuse(`the project "${project}" is not one of your projects.`);
    }
    if (r.kind === "qualified") {
      let listed;
      try { listed = (await (await this.makeClient()).listProjects()).some((p) => p && p.id === r.project); } catch { return refuse("the console did not answer, so the project could not be checked."); }
      if (!listed) return refuse(`the project "${r.project}" is not one of your projects.`);
    }
    vscode.window.setStatusBarMessage(`Opened from a link: ${ref.slice(0, 120)}`, 5000);
    this.lastUriRef = ref;
    return this.openRef({ ref, from: project ? { project } : {} });
  }
}

module.exports = { KbNav, locateKbFile, remoteName, commandUri, NAV_COMMANDS, DIRS };
