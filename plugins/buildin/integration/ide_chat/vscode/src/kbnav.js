// Navigation between code and the knowledge bases inside VS Code's own editor (Corvin-Knowledge CONCEPT-0146, ADR-2351, ADR-2353):
// Ctrl+click (document links), F12 (definition) and hover on a Corvin reference in any file, the `corvinos.openRef` command those
// links run, the resolver the chat webview asks (`resolveRef`) and the navigate-only URI handler `vscode://corvinos.corvinos-chat/open`.
// What text IS a reference is decided by lib/kb-refs.js (the shared grammar); this file decides WHICH entity or file it names.
//
// Data: the console's read-only routes only (`GET /v1/console/projects`, `GET .../corvin-knowledge/graph?project=<id>`, the anchor index
// `GET .../corvin-knowledge/anchors?project=<id>` with If-None-Match, the repo map `GET .../corvin-knowledge/ide-nav/repos`, ADR-2352), read
// through the relay allowlist into in-memory indexes per knowledge base (the anchor ETag is remembered in globalState; the index itself
// lives in memory only, so the ETag is sent only while the matching index is held - a 304 carries no body). Providers read that index and never call the console while
// answering; a background refresh runs on first use, on window focus after 60 s, when the workbench reloads a graph, and on
// "Refresh knowledge-base links" (and the anchor index also when `kb index` rewrites the graph of a knowledge base inside the workspace).
// Nothing here writes a file or sends a chat message; the one process it starts is `git blame` / `git show` for "Open the decision behind
// this line", and commit diffs go through VS Code's own Git extension - both only in a trusted window (never from a link or the URI handler).
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const Refs = require("../lib/kb-refs.js");
const Walk = require("../lib/kb-walk.js");             // shared/nav/kb-walk.cjs: the same walk, skip list and .gitignore rules as KbWalk.java
const A = require("./anchors.js");
const R = require("./kbresolve.js");
const P = require("./pathid.js");                  // what "the same file" means on every platform (docs/ADR-0014)
const E = require("./entrypoints.js");             // the words and groups of the visible entry points

const PID_RE = /^[a-z0-9][a-z0-9-]{0,27}$/;
/** Where kb.py writes each type (sources.yaml of the template); the same table openKbFile used. */
const DIRS = { decision: ["decisions"], concept: ["concepts"], idea: ["ideas"], plan: ["implementation-plans", "implementation"],
  review: ["adversarial-reviews", "reviews"], note: ["notes"], initiative: ["kb/initiatives"], epic: ["kb/epics"], task: ["kb/tasks"] };
const MAX_SCAN_CHARS = 1 << 20;                    // files above 1 MB are not scanned for links
const SKIP_PATH_RE = /[\\/](?:node_modules|\.git|dist)(?:[\\/]|$)/;
const STALE_MS = 60_000;
const NAV_COMMANDS = ["corvinos.openRef", "corvinos.askAbout"];
const ANCHORS_PATH = (pid) => `/v1/console/plugins/corvin-knowledge/anchors?project=${pid}`;
const REPOS_PATH = "/v1/console/plugins/corvin-knowledge/ide-nav/repos";
const REF_CAP = 500;                                // References: at most this many locations
const EXPAND_CAP = 2000;                            // files looked at per expanded glob
const PER_FILE_REFS = 50;
const TEXT_SCAN_CAP = 20000;
const LOOKUP_DEADLINE_MS = 15000;                   // a glob lookup without a progress to cancel (one entry, the paths offered after a link)                        // References: files searched for the id across the open folders (then: "incomplete")                           // References: text occurrences per file
const URI_REF_MAX = 2048;
const TYPE_LABEL = { decision: "decision", concept: "concept", idea: "idea", plan: "plan", review: "review", note: "note", task: "task", epic: "epic", initiative: "initiative" };

/** A command: URI for a document link / hover link. The arguments are JSON built from the matched text only (ADR-2353 rule 4). */
function commandUri(command, arg) {
  return vscode.Uri.parse(`command:${command}?${encodeURIComponent(JSON.stringify([arg]))}`);
}

const inside = (base, p) => { const r = path.relative(base, p); return !!r && !r.startsWith("..") && !path.isAbsolute(r); };
const insideOrSame = (base, p) => p === base || inside(base, p);
function realpath(p) { return P.realpath(p); }      // native on Windows (true casing, 8.3 names expanded, no \\?\ prefix); the input when it does not exist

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

/** The remotes of a folder's git config (worktree and submodule .git files followed): [{name, url}], origin first; [] when none. */
function readRemotes(dir) {
  try {
    let git = path.join(dir, ".git");
    const st = fs.statSync(git);
    if (st.isFile()) {
      if (st.size > 1 << 16) return [];               // a worktree's .git file is one line
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(git, "utf8"));
      if (!m) return [];
      git = path.resolve(dir, m[1].trim());
      const common = path.join(git, "commondir");
      if (fs.existsSync(common)) git = path.resolve(git, fs.readFileSync(common, "utf8").trim());
    }
    const conf = path.join(git, "config");
    if (fs.statSync(conf).size > 1 << 20) return [];   // as KbNav.originUrl: a git config above 1 MiB is not read
    return A.remotesOfGitConfig(fs.readFileSync(conf, "utf8"));
  } catch {
    return [];
  }
}

class KbNav {
  /**
   * @param {object} deps
   * @param {() => Promise<object>} deps.makeClient  a CorvinClient for the current console URL (its `api` enforces the relay allowlist)
   * @param {object} deps.ctl                       the ChatController: resolveFile, insideFolder, editorColumn, reveal
   * @param {(dir: string) => boolean} deps.isCorvinSource  a folder that is Corvin's own source checkout
   */
  constructor({ makeClient, ctl, isCorvinSource, globalState, workspaceState }) {
    this.makeClient = makeClient;
    this.globalState = globalState || null;
    this.workspaceState = workspaceState || null;
    this.anchors = new Map();         // project id -> { index: AnchorIndex, etag, at }   (in memory only)
    this.anchorStatus = new Map();    // project id -> last HTTP status of GET anchors (200, 304, 404, 0 = not reachable)
    this.lastAnchorsStatus = null;    // the last one of any project (the navigation suite reads it)
    this.repoMap = null;              // [{name, remotes, kb}] from GET ide-nav/repos, or null (not read / not available)
    this._dirRepo = new Map();        // git root folder -> {name, source, verified} (or null), cleared when the map changes
    this._volume = new Map();         // git root / project folder -> does its volume compare names without case (true / false / null = unknown), probed once
    this._watchers = new Map();       // knowledge-base repo path -> FileSystemWatcher on its kb/graph/*.jsonl
    this._anchorsChanged = new vscode.EventEmitter();
    this.onAnchorsChanged = this._anchorsChanged.event;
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
        await this.refreshAnchors(client, [...next.keys()]);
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
    if (kb && this.loadedAt) this.refreshAnchorsOf(pid);   // the workbench's graph reload refreshes the anchor index too (ETag: usually a 304)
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
      const client = await this.makeClient();
      const kb = await this.fetchKb(client, pid);
      if (kb) {
        this.kbs.set(pid, kb);
        this.fetchAnchors(client, pid).then(() => this._anchorsChanged.fire()).catch(() => {});
      }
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

  /** The knowledge bases to ask, in order, for a reference written in `from.uri` / shown in `from.project` (kbresolve.contextOrder). */
  contextOrder(from) {
    const facts = { docKbs: [], projectKbs: [], repoMapKb: null, corvinSource: false, fromProject: from && from.project, chatProject: this.chatProject };
    const uri = from && from.uri ? (typeof from.uri === "string" ? vscode.Uri.parse(from.uri) : from.uri) : null;
    if (uri && uri.scheme === "file") {
      const p = realpath(uri.fsPath);
      // 2. the KB the containing document belongs to
      for (const kb of this.kbs.values()) if (kb.repo && inside(realpath(kb.repo), p)) facts.docKbs.push(kb.project);
      // 3. the KB of the code repo the document lives in: a registered project folder, the repo map's `kb` for the document's repository,
      //    Corvin's own checkout -> corvin
      for (const pr of this.projects) {
        if (pr.id !== "corvin" && typeof pr.path === "string" && pr.path && inside(realpath(pr.path), p)) facts.projectKbs.push(pr.id);
      }
      const folder = vscode.workspace.getWorkspaceFolder(uri);
      if (folder && folder.uri.scheme === "file") {
        const name = this.repoOfDir(this.gitRootOf(p, folder.uri.fsPath));
        const entry = name ? (this.repoMap || []).find((e) => e.name === name) : null;
        if (entry && entry.kb) facts.repoMapKb = entry.kb;
        facts.corvinSource = this.isCorvinSource(folder.uri.fsPath);
      }
    }
    return R.contextOrder(facts);
  }

  /** The lookups kbresolve.resolveInKb asks of one knowledge base: by id (graph), by former id (the anchor index's former_ids). */
  lookups(kb) {
    const held = this.anchors.get(kb.project);
    let alias = held && held.index._aliasKb === kb ? held.index._aliasMap : null;   // rebuilt when either side was reread
    if (held && !alias) {
      alias = new Map();
      for (const e of held.index.entities) {
        for (const f of e.formerIds || []) {
          const n = Refs.normalise(f) || f;
          if (!alias.has(n)) alias.set(n, []);
          if (kb.byKey.has(e.key)) alias.get(n).push(kb.byKey.get(e.key));
        }
      }
      held.index._aliasMap = alias;
      held.index._aliasKb = kb;
    }
    return { project: kb.project, byId: (id) => kb.byId.get(id) || [], byAlias: (id) => (alias && alias.get(id)) || [] };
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
      const one = kb ? R.resolveInKb(this.lookups(kb), id) : { keys: [], alias: null };
      const hits = one.keys.map((k) => kb.byKey.get(k)).filter(Boolean);
      if (hits.length) res.winner = { project: kb.project, title: kb.title, hits, alias: one.alias };
      res.ambiguous = hits.length > 1;
      res.order = [r.project];
      return res;
    }
    res.order = this.contextOrder(from);
    // the shared rule (kbresolve.resolveId): the first KB of the order that answers wins, a renumbered id through its former ids
    const out = R.resolveId([...this.kbs.values()].map((kb) => this.lookups(kb)), res.order, id);
    const hitsOf = (h) => { const kb = this.kbs.get(h.project); return { project: h.project, title: kb.title, hits: h.keys.map((k) => kb.byKey.get(k)).filter(Boolean), alias: h.alias }; };
    if (out.winner) res.winner = hitsOf(out.winner);
    res.others = out.others.map(hitsOf);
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

  /**
   * Opens a decision, concept or task: rendered as Markdown (the Decision panel or the chat's reader - plugin ADR-0017), the raw
   * file otherwise. The rendered path needs no local file (the console serves the content), so it is tried first and also
   * succeeds for an entity whose file is not on this machine; only the file-based fallback below needs one.
   */
  async openEntity(ent) {
    if (await this.ctl.openEntityRendered(ent)) return true;
    const uri = this.fileOf(ent);
    if (!uri) {
      this.notify(`${ent.id} (${ent.title}) is in the knowledge base of "${ent.project}", but its file is not on this machine or not inside the registered folder.`);
      return false;
    }
    if (this.ctl.opener && await this.ctl.opener.present(uri)) return true;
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
    const known = !folder && this.ctl.opener ? this.ctl.opener.repoNamed(r.repo, remoteName) : null;
    if (known) {
      const p = r.path.split("/").includes("..") ? null : await this.ctl.opener.find(path.join(known, ...r.path.split("/").filter(Boolean)), { quiet: true });
      if (p) return p;
      this.notify(`repo:${r.repo}/${r.path} does not exist in ${known}.`);
      return null;
    }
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
      this.lastOpened = ent;
      return this.openEntity(ent);
    }
    if (r.kind === "path") {
      const u = await this.uriForPath(r.path, from.uri);
      if (!u) return false;
      if (this.ctl.opener && await this.ctl.opener.present(u, { line: r.line })) return true;
      await this.showAt(u, r.line, r.col);
      return true;
    }
    if (r.kind === "repoPath") {
      const u = await this.uriForRepoPath(r);
      if (!u) return false;
      if (this.ctl.opener && await this.ctl.opener.present(u, { line: r.line })) return true;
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
    if (res.winner.alias) {
      md.appendMarkdown("\n\n");
      md.appendText(`renumbered from ${res.winner.alias}`);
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
   * Ctrl+T: knowledge-base entries next to code symbols (T-0602): an entry matches when its id (or, from the anchor index, a former id it
   * was renumbered from) starts with the query or its title holds every word of it. Only entries whose file is on this machine are offered (a symbol needs a place).
   */
  provideWorkspaceSymbols(query) {
    const t0 = process.hrtime.bigint();
    const q = String(query || "").trim().toLowerCase();
    this.touch();
    if (q.length < 2 || !this.enabled) return [];
    const words = q.split(/\s+/).filter(Boolean);
    const out = [];
    for (const kb of this.kbs.values()) {
      const held = this.anchors.get(kb.project);
      for (const e of kb.ents) {
        const id = e.id.toLowerCase();
        const title = e.title.toLowerCase();
        // a renumbered entry is found by its former id too (the anchor index carries renumbered_from as former_ids)
        const a = held && held.index.byKey.get(e.key);
        const former = a && a.formerIds.length ? a.formerIds.find((f) => f.toLowerCase().startsWith(q)) : null;
        if (!(id.startsWith(q) || former || words.every((w) => title.includes(w) || id.includes(w)))) continue;
        const uri = this.fileOf(e);
        if (!uri) continue;
        out.push(new vscode.SymbolInformation(`${e.id} ${e.title}`, vscode.SymbolKind.File, `${kb.title} · ${e.type} · ${e.status}${former ? ` · renumbered from ${former}` : ""}`,
          new vscode.Location(uri, new vscode.Position(0, 0))));
        if (out.length >= 100) break;
      }
      if (out.length >= 100) break;
    }
    this.stats.symbols = Number(process.hrtime.bigint() - t0) / 1e6;
    return out;
  }

  /**
   * "Open the decision behind this line" (T-0605): git blame of the ONE line under the cursor, the
   * knowledge ids its commit message names (the same grammar, commit-message context), resolved like a link; a pick of them. It runs git,
   * so it is off in Restricted Mode (ADR-2353 rule 5). Plus the reverse map from the anchor index: entities whose `commits:` list the SHA.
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
    const gitBin = this.gitBin();
    if (!gitBin) { this.notify("No git was found outside the open folders, so the history of this line cannot be read."); return null; }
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
    // the reverse map (T-0605): every entity whose `commits:` lists this commit
    for (const { pid, title, ent } of this.entitiesForCommit(sha[1])) {
      const g = this.graphEntity(pid, ent);
      if (seen.has(g.key)) continue;
      seen.add(g.key);
      items.push({ label: g.id, description: `${g.status} · ${title} · lists this commit`, detail: g.title, h: g });
    }
    const short = sha[1].slice(0, 9);
    this.lastLinePick = { sha: sha[1], items: items.map((i) => ({ label: i.label, description: i.description, detail: i.detail })) };
    if (!items.length) { this.notify(`The commit ${short} of line ${line} names no knowledge-base entry.`); return null; }
    const chosen = await vscode.window.showQuickPick(items, { placeHolder: `Line ${line} was last changed in ${short}: the entries its message names` });
    if (!chosen) return null;
    await this.openEntity(chosen.h);
    return chosen.h;
  }

  // ---- the anchor index (ADR-2352, T-0601) ------------------------------------------------------------------------------------------

  /** Reads the repo map and the anchor index of each knowledge base in use (ETag: a 304 keeps the index in memory). Never throws. */
  async refreshAnchors(client, pids) {
    try {
      const m = await client.api("GET", REPOS_PATH);
      const repos = m && Array.isArray(m.repos) ? m.repos.filter((r) => r && typeof r.name === "string" && A.REPO_NAME_RE.test(r.name)).slice(0, 64)
        .map((r) => ({ name: r.name, remotes: Array.isArray(r.remotes) ? r.remotes.filter((x) => typeof x === "string").slice(0, 16) : [],
          kb: typeof r.kb === "string" && PID_RE.test(r.kb) ? r.kb : null })) : [];
      if (JSON.stringify(repos) !== JSON.stringify(this.repoMap)) { this.repoMap = repos; this.forgetFolders(); }
    } catch {
      if (this.repoMap === null) this.repoMap = [];
    }
    await Promise.all(pids.map((pid) => this.fetchAnchors(client, pid).catch(() => null)));
    this.syncWatchers();
    this._anchorsChanged.fire();
  }

  /** GET anchors for one knowledge base with If-None-Match when its index is held; 404 = a console without the route (P1 behaviour). */
  async fetchAnchors(client, pid) {
    if (!PID_RE.test(pid)) return null;
    const cur = this.anchors.get(pid);
    let res;
    try {
      res = await client.apiConditional(ANCHORS_PATH(pid), cur && cur.index ? cur.etag : undefined);
    } catch (e) {
      const status = e && Number.isInteger(e.status) ? e.status : 0;
      this.anchorStatus.set(pid, status);
      this.lastAnchorsStatus = status;
      if (status === 404) this.anchors.delete(pid);      // gone (an older console, or the project was removed)
      // 413: the console refuses an index that is too large even truncated - say so once instead of showing no lenses silently
      if (status === 413) { this.anchors.delete(pid); this.anchorsNoticeOnce(pid, A.anchorsTooLargeNotice(pid)); }
      // 503 with Retry-After: the console is still building the index (no cache yet) - not an error: keep what is held, say nothing,
      // and retry ONCE after the given delay (1..30 s); a second 503 waits for the next ordinary refresh
      if (status === 503) { this.scheduleAnchorsRetry(pid, e.retryAfter); return cur || null; }
      return null;
    }
    this.anchorStatus.set(pid, res.status);
    this.lastAnchorsStatus = res.status;
    if (this._anchorsRetry) { const st = this._anchorsRetry.get(pid); if (st && !st.pending) this._anchorsRetry.delete(pid); }   // an answer: the next 503 may retry again
    if (res.status === 304 && cur) { cur.at = Date.now(); return cur; }
    if (res.status !== 200) return null;
    let parsed;
    try { parsed = A.parseAnchors(res.body); } catch (e) {
      this.anchorError = e.message;
      this.anchorsNoticeOnce(pid, `Corvin links for ${pid}: ${e.message}; the file lenses and task links are off until the console serves a readable index.`);
      return null;
    }
    if (parsed.kb.project !== pid) return null;
    // graph_state "error", a truncated index or many skipped rows: say so once (with the console's reason counts) instead of showing fewer lenses silently
    this.anchorsNoticeOnce(pid, A.anchorsNotice(parsed.kb, parsed.truncated));
    const entry = { index: new A.AnchorIndex(parsed), etag: res.etag || parsed.etag || null, at: Date.now() };
    this.anchors.set(pid, entry);
    if (this.globalState && entry.etag) this.globalState.update(`corvinos.nav.anchorsEtag.${pid}`, entry.etag);
    return entry;
  }

  /** One retry of a knowledge base's anchor index after a 503 "not ready yet"; never a second one until a fetch succeeds. */
  scheduleAnchorsRetry(pid, retryAfter) {
    if (!this._anchorsRetry) this._anchorsRetry = new Map();
    const st = this._anchorsRetry.get(pid);
    if (st && (st.pending || st.used)) return false;
    const ms = A.retryAfterSeconds(retryAfter) * 1000;
    const entry = { pending: true, used: false, ms, timer: null };
    entry.timer = setTimeout(() => { entry.pending = false; entry.used = true; this.refreshAnchorsOf(pid); }, ms);
    if (entry.timer && typeof entry.timer.unref === "function") entry.timer.unref();
    this._anchorsRetry.set(pid, entry);
    this.lastAnchorsRetry = { pid, ms };
    return true;
  }

  /** Shows a warning about one knowledge base's anchor index once per distinct sentence (a 304 or the same state again stays quiet). */
  anchorsNoticeOnce(pid, message) {
    if (!this._anchorsNoticed) this._anchorsNoticed = new Map();
    if (!message) { this._anchorsNoticed.delete(pid); return; }
    if (this._anchorsNoticed.get(pid) === message) return;
    this._anchorsNoticed.set(pid, message);
    this.notify(message, "warn");
  }

  /** Refetches the anchor index of one knowledge base (its graph was rewritten, or the workbench reloaded it). */
  async refreshAnchorsOf(pid) {
    try {
      const client = await this.makeClient();
      await this.fetchAnchors(client, pid);
      this._anchorsChanged.fire();
    } catch { /* the next refresh tries again */ }
  }

  /** A watcher on kb/graph/*.jsonl of every knowledge base whose folder lies inside an open workspace folder (kb index rewrites both). */
  syncWatchers() {
    const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file").map((f) => realpath(f.uri.fsPath));
    const want = new Map();
    for (const kb of this.kbs.values()) {
      if (!kb.repo || !path.isAbsolute(kb.repo)) continue;
      const r = realpath(kb.repo);
      if (folders.some((f) => insideOrSame(f, r))) want.set(r, kb.project);
    }
    for (const [r, w] of this._watchers) if (!want.has(r)) { w.dispose(); this._watchers.delete(r); }
    for (const [r, pid] of want) {
      if (this._watchers.has(r)) continue;
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(r), "kb/graph/*.jsonl"));
      let t = null;
      const kick = () => { clearTimeout(t); t = setTimeout(() => { this.watcherKicks = (this.watcherKicks || 0) + 1; this.refreshAnchorsOf(pid); }, 800); };
      w.onDidChange(kick); w.onDidCreate(kick);
      this._watchers.set(r, w);
    }
  }

  /** A small lightbulb before every Corvin knowledge-entity reference (ADR-NNNN, T-NNNN, ...) in the editor, so the link is visible
   *  on sight instead of only on hover/Ctrl+click (plugin ADR-0017 follow-up). Plain file paths are not decorated. */
  get linkDecoration() {
    return (this._linkDecoration ??= vscode.window.createTextEditorDecorationType({ before: { contentText: "💡", margin: "0 4px 0 0" } }));
  }

  /** Recomputes the lightbulb decorations of one visible editor; a no-op outside a Corvin-scannable document. */
  decorateEditor(editor) {
    if (!editor || !this.scannable(editor.document)) { if (editor) editor.setDecorations(this.linkDecoration, []); return; }
    const doc = editor.document;
    const text = doc.getText();
    if (text.length > 2_000_000) return;    // same budget as provideDocumentLinks' own scan
    const ranges = [];
    for (const r of Refs.scan(text)) {
      if (!this.linkable(r) || !Refs.isEntity(r)) continue;
      const pos = doc.positionAt(r.start);
      ranges.push(new vscode.Range(pos, pos));
    }
    editor.setDecorations(this.linkDecoration, ranges);
  }

  dispose() {
    for (const w of this._watchers.values()) w.dispose();
    this._watchers.clear();
    if (this._anchorsRetry) for (const st of this._anchorsRetry.values()) clearTimeout(st.timer);
    if (this._linkDecoration) this._linkDecoration.dispose();
  }

  /** The names a folder can be matched to: the repo map's entries plus every knowledge base's anchor repository. */
  repoNames() {
    const out = new Map();
    for (const r of this.repoMap || []) out.set(r.name, r);
    for (const { index } of this.anchors.values()) if (index.anchorRepo && !out.has(index.anchorRepo)) out.set(index.anchorRepo, { name: index.anchorRepo, remotes: [], kb: index.project });
    return [...out.values()];
  }

  /**
   * The repository name of a checkout folder (ADR-2352 decision 5, T-0601; order and certainty in pathid.chooseRepo, ADR-0014 decision 4): by
   * its normalised git remotes (read from .git/config - a file read, no process; any remote, a worktree's .git file followed), then the
   * name the repository commits in `.corvin-repo`, then a remote's last segment, then the folder name (a guess), then the person's remembered
   * pick (workspaceState), then - for Corvin's own source - the operator knowledge base's anchor repository. null when nothing matches.
   */
  repoOfDir(dir) {
    const i = this.repoInfo(dir);
    return i ? i.name : null;
  }

  /** {name, source, verified} of a checkout folder (see repoOfDir), cached; `verified: false` is the folder-name guess. */
  repoInfo(dir) {
    if (this._dirRepo.has(dir)) return this._dirRepo.get(dir);
    const picks = (this.workspaceState && this.workspaceState.get("corvinos.nav.folderRepo")) || {};
    let corvinSource = null;
    if (this.isCorvinSource(dir)) {
      const c = this.anchors.get("corvin");
      corvinSource = c && c.index.anchorRepo ? c.index.anchorRepo : "CorvinOS";
    }
    const found = P.chooseRepo({ names: this.repoNames(), remotes: readRemotes(dir).map((r) => r.url), marker: P.readMarker(dir),
      folderName: path.basename(dir), pick: typeof picks[dir] === "string" ? picks[dir] : null, corvinSource });
    this._dirRepo.set(dir, found);
    return found;
  }

  /** Forget what was learned about folders (the workspace folders changed, the repository map did): identities and volume probes. */
  forgetFolders() {
    this._dirRepo.clear();
    this._volume.clear();
  }

  /** Does the volume of `base` compare names without case? Probed once per folder (pathid.probeCaseInsensitive); null = unknown (keep exact). */
  volumeInsensitive(base) {
    if (!this._volume.has(base)) this._volume.set(base, P.probeCaseInsensitive(base));
    return this._volume.get(base);
  }

  /** The open folder (git root or workspace folder) that is a checkout of repository `name`, as a file path; null when none is open. */
  dirOfRepo(name) {
    if (!name) return null;
    for (const f of (vscode.workspace.workspaceFolders || []).filter((x) => x.uri.scheme === "file")) {
      const root = realpath(f.uri.fsPath);
      if (this.repoOfDir(root) === name) return root;
    }
    const f = this.folderForRepo(name);                 // P1's rule: folder name or the origin remote's last segment
    return f ? realpath(f.uri.fsPath) : null;
  }

  /** "Which repository is this folder?" when nothing matched it: the person's pick, kept in this workspace's state. */
  async pickRepoForFolder(arg) {
    const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file");
    let folder = arg && arg.folder ? folders.find((f) => f.uri.toString() === arg.folder) : null;
    if (!folder) {
      const fp = folders.length === 1 ? { f: folders[0] } : await vscode.window.showQuickPick(folders.map((f) => ({ label: f.name, description: f.uri.fsPath, f })), { placeHolder: "Which folder?" });
      if (!fp) return null;
      folder = fp.f;
    }
    const dir = realpath(folder.uri.fsPath);
    const names = this.repoNames();
    if (!names.length) { this.notify("The console names no repositories yet (no anchor index could be read)."); return null; }
    const chosen = await vscode.window.showQuickPick(names.map((n) => ({ label: n.name, description: n.kb ? `knowledge base ${n.kb}` : "" })), { placeHolder: `${folder.name} is a checkout of which repository?` });
    if (!chosen || !this.workspaceState) return null;
    const picks = { ...(this.workspaceState.get("corvinos.nav.folderRepo") || {}) };
    picks[dir] = chosen.label;
    await this.workspaceState.update("corvinos.nav.folderRepo", picks);
    this.forgetFolders();
    this._anchorsChanged.fire();
    return chosen.label;
  }

  /** The git root of a file inside an open folder (nearest folder holding .git, at most the workspace folder), as a real path. */
  gitRootOf(file, folderPath) {
    let d = path.dirname(file);
    const top = realpath(folderPath);
    for (let i = 0; i < 64; i++) {
      if (fs.existsSync(path.join(d, ".git"))) return d;
      if (d === top || !inside(top, d)) break;
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
    return top;
  }

  /** Where a file lies in the terms of knowledge base `pid` (AnchorIndex.relFor): repo + repoRel, homeRel, kbRel. */
  locFor(uri, pid) {
    if (!uri || uri.scheme !== "file") return null;
    const file = realpath(uri.fsPath);
    const loc = {};
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder && folder.uri.scheme === "file") {
      const root = this.gitRootOf(file, folder.uri.fsPath);
      const name = this.repoOfDir(root);
      if (name && inside(root, file)) {
        loc.repo = name;
        loc.repoRel = path.relative(root, file).split(path.sep).join("/");
        loc.insensitive = this.volumeInsensitive(root) === true;        // probed per volume, never guessed from the operating system
      }
    }
    const proj = this.projects.find((p) => p.id === pid);
    if (pid !== "corvin" && proj && typeof proj.path === "string" && proj.path) {
      const home = realpath(proj.path);
      if (inside(home, file)) {
        loc.homeRel = path.relative(home, file).split(path.sep).join("/");
        if (loc.insensitive === undefined) loc.insensitive = this.volumeInsensitive(home) === true;
      }
    }
    const kb = this.kbs.get(pid);
    if (kb && kb.repo && path.isAbsolute(kb.repo)) {
      const r = realpath(kb.repo);
      if (inside(r, file)) {
        loc.kbRel = path.relative(r, file).split(path.sep).join("/");
        loc.kbRepoName = path.basename(r);
        if (loc.insensitive === undefined) loc.insensitive = this.volumeInsensitive(r) === true;
      }
    }
    return loc;
  }

  /** Every knowledge base's decisions/concepts constraining a file and its recorded/inferred tasks: [{pid, title, index, loc, constraining, tasks}]. */
  anchorsForFile(uri) {
    const out = [];
    for (const [pid, { index }] of this.anchors) {
      const loc = this.locFor(uri, pid);
      if (!loc) continue;
      // one glob budget per knowledge base and file (A.GLOB_STEP_BUDGET steps): a crafted paths: list cannot stall the extension host;
      // when it runs out, the lenses show what was found so far and one notice says the list was not finished
      const budget = A.globBudget();
      const constraining = index.constraining(loc, budget);
      const tasks = index.tasksFor(loc, budget);
      if (budget.exhausted) this.globBudgetNotice(pid, uri);
      if (index.compileCapHit && !(this._compileCapNoticed || (this._compileCapNoticed = new Set())).has(pid)) {
        this._compileCapNoticed.add(pid);
        this.notify(`Corvin links for ${pid}: the knowledge base holds more paths: patterns than the editor compiles (${A.MAX_COMPILED_CHARS} characters) - some decisions and tasks are not shown on files.`, "warn");
      }
      if (!constraining.length && !tasks.recorded.length && !tasks.inferred.length) continue;
      const kb = this.kbs.get(pid);
      out.push({ pid, title: kb ? kb.title : pid, index, loc, constraining, tasks });
    }
    return out;
  }

  /** The work one user action may spend expanding knowledge-base entries, across ALL its entries: 20 glob budgets. */
  /** Why a lookup stopped when its action budget ran out (the same words as ProjectPaths.listGlob). */
  static get STOP_BUDGET() {
    return "too much to look through at once";
  }

  /** A cancellation token that fires after LOOKUP_DEADLINE_MS (a lookup with no progress to cancel); dispose() when done. */
  static deadline(ms = LOOKUP_DEADLINE_MS) {
    const cts = new vscode.CancellationTokenSource();
    const t = setTimeout(() => cts.cancel(), ms);
    return { token: cts.token, dispose: () => { clearTimeout(t); cts.dispose(); } };
  }

  static actionBudget() {
    return { left: 20 * A.GLOB_STEP_BUDGET, exhausted: false };
  }

  /** One notice per knowledge base and file when its paths: globs ran out of the step budget (the lens list is incomplete). */
  globBudgetNotice(pid, uri) {
    if (!this._globNoticed) this._globNoticed = new Set();
    const k = `${pid}\0${uri.toString()}`;
    this.globBudgetHits = (this.globBudgetHits || 0) + 1;
    if (this._globNoticed.has(k)) return;
    this._globNoticed.add(k);
    this.notify(`Corvin links for ${pid}: the knowledge base's paths: patterns are too costly to check against ${path.basename(uri.fsPath)} in full - the decisions and tasks shown for it may be incomplete.`, "warn");
  }

  /** An anchor-index entity as an index entity the openers understand (the graph's entry with the same key, else built from it). */
  graphEntity(pid, a) {
    const kb = this.kbs.get(pid);
    const g = kb && kb.byKey.get(a.key);
    return g || { key: a.key, id: a.id || a.key, type: a.type, title: a.title, status: a.status, file: "", project: pid };
  }

  /** Whether a document is an entity file of a knowledge base in use: {pid, kb} or null. */
  kbOfDocument(doc) {
    if (!doc || doc.uri.scheme !== "file" || !/\.md$/i.test(doc.uri.fsPath)) return null;
    const file = realpath(doc.uri.fsPath);
    for (const kb of this.kbs.values()) {
      if (!kb.repo || !path.isAbsolute(kb.repo)) continue;
      if (inside(realpath(kb.repo), file) && doc.lineCount > 1 && doc.lineAt(0).text.trim() === "---") return { pid: kb.project, kb };
    }
    return null;
  }

  provideCodeLenses(doc) {
    this.touch();
    if (!this.enabled || doc.uri.scheme !== "file") return [];
    const own = this.kbOfDocument(doc);
    if (own) return this.kbFileLenses(doc, own);
    if (!this.scannable(doc)) return [];
    const found = this.anchorsForFile(doc.uri);
    if (!found.length) return [];
    const constraining = found.flatMap((f) => f.constraining);
    const tasks = { recorded: found.flatMap((f) => f.tasks.recorded), inferred: found.flatMap((f) => f.tasks.inferred) };
    const t = A.lensTitles(constraining, tasks);
    const range = new vscode.Range(0, 0, 0, 0);
    const arg = { uri: doc.uri.toString() };
    const lenses = [];
    if (t.constrain) lenses.push(new vscode.CodeLens(range, { title: t.constrain, command: "corvinos.adrsForFile", arguments: [arg], tooltip: "The decisions and concepts whose paths: name this file" }));
    if (t.tasks) lenses.push(new vscode.CodeLens(range, { title: t.tasks, command: "corvinos.tasksForFile", arguments: [arg], tooltip: "Recorded: a task's done evidence names this file. Inferred: its epic implements a decision that constrains it." }));
    return lenses;
  }

  /** The file a command is about: a `{uri: "<string>"}` argument (a lens), a uri string, a Uri (the explorer, the editor title), else the active editor's. */
  uriOf(arg) {
    if (arg && typeof arg.uri === "string") return vscode.Uri.parse(arg.uri);
    if (typeof arg === "string" && arg) return vscode.Uri.parse(arg);
    if (arg && typeof arg === "object" && typeof arg.scheme === "string" && typeof arg.fsPath === "string") return arg;
    const ed = vscode.window.activeTextEditor;
    return ed && ed.document ? ed.document.uri : null;
  }

  /**
   * `corvinos.entryPoints` (status-bar item, editor-title button, explorer entry, Ctrl+Alt+D): the decisions, concepts and tasks that name
   * this file in ONE grouped list, plus the actions that belong to the moment (ADR-0014 decision 1). Opens the picked entity; an action row
   * runs "the decision behind this line" or asks which repository the folder is.
   */
  async entryPoints(arg) {
    const uri = this.uriOf(arg);
    if (!uri || uri.scheme !== "file") return null;
    await this.ready();
    const found = this.anchorsForFile(uri);
    const ed = vscode.window.activeTextEditor;
    const line = !!ed && !!ed.document && ed.document.uri.toString() === uri.toString() && vscode.workspace.isTrusted !== false;
    let guessed = false;
    let folderArg = null;
    const folder = vscode.workspace.getWorkspaceFolder ? vscode.workspace.getWorkspaceFolder(uri) : null;
    if (folder && folder.uri.scheme === "file") {
      const info = this.repoInfo(this.gitRootOf(realpath(uri.fsPath), folder.uri.fsPath));
      guessed = !!info && info.verified === false;
      folderArg = { folder: folder.uri.toString() };
    }
    const model = E.listModel(found, { line, guessed });
    this.lastEntryPick = { uri: uri.toString(), rows: model.map((r) => (r.kind === "separator" ? { separator: r.label } : { label: r.label, description: r.description, detail: r.detail, action: r.action || null })) };
    if (!model.length) { this.notify("No decision, concept or task in the open knowledge bases names this file."); return null; }
    const items = model.map((r) => (r.kind === "separator" ? { label: r.label, kind: vscode.QuickPickItemKind.Separator } : { label: r.label, description: r.description, detail: r.detail, row: r }));
    const chosen = await vscode.window.showQuickPick(items, { placeHolder: "Decisions, concepts and tasks for this file", matchOnDetail: true });
    if (!chosen || !chosen.row) return null;
    const row = chosen.row;
    if (row.kind === "action") {
      if (row.action === "decisionForLine") return this.decisionForLine();
      if (row.action === "pickRepo") return this.pickRepoForFolder(folderArg);
      return null;
    }
    await this.openEntity(this.graphEntity(row.pid, row.ent));
    return row.ent;
  }

  /** The lightbulb: "the decision behind this line" on a line that carries a knowledge-base id, or on request in a file decisions name. */
  provideCodeActions(doc, range, ctx) {
    this.touch();
    if (!this.enabled || !doc || doc.uri.scheme !== "file" || vscode.workspace.isTrusted === false || !this.scannable(doc)) return [];
    const idLine = E.lineHasId(doc.lineAt(range.start.line).text);
    const invoked = !!ctx && !!vscode.CodeActionTriggerKind && ctx.triggerKind === vscode.CodeActionTriggerKind.Invoke;
    if (!idLine && !(invoked && this.anchorsForFile(doc.uri).length)) return [];
    const title = "Open the decision behind this line";
    const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
    action.command = { command: "corvinos.decisionForLine", title };
    return [action];
  }

  /** `corvinos.adrsForFile`: a pick of the decisions and concepts constraining the file (all knowledge bases, the KB named). */
  async adrsForFile(arg) {
    const uri = this.uriOf(arg);
    if (!uri) return null;
    await this.ready();
    const found = this.anchorsForFile(uri);
    const items = [];
    for (const f of found) {
      if (!f.constraining.length) continue;
      items.push({ label: f.title, kind: vscode.QuickPickItemKind.Separator });
      for (const e of f.constraining) items.push({ label: e.id || e.key, description: `${e.type} · ${e.status}`, detail: e.title, ent: this.graphEntity(f.pid, e) });
    }
    this.lastFilePick = { uri: uri.toString(), items: items.filter((i) => i.ent).map((i) => ({ label: i.label, description: i.description, detail: i.detail })) };
    if (!this.lastFilePick.items.length) { this.notify("No decision or concept in the open knowledge bases names this file in its paths:."); return null; }
    const chosen = await vscode.window.showQuickPick(items, { placeHolder: "Decisions and concepts that constrain this file", matchOnDetail: true });
    if (!chosen || !chosen.ent) return null;
    await this.openEntity(chosen.ent);
    return chosen.ent;
  }

  /** `corvinos.tasksForFile`: recorded and inferred tasks in two labelled groups, never merged (ADR-2351 decision 8). */
  async tasksForFile(arg) {
    const uri = this.uriOf(arg);
    if (!uri) return null;
    await this.ready();
    const found = this.anchorsForFile(uri);
    const recorded = found.flatMap((f) => f.tasks.recorded.map((t) => ({ ...t, pid: f.pid, title: f.title })));
    const inferred = found.flatMap((f) => f.tasks.inferred.map((t) => ({ ...t, pid: f.pid, title: f.title })));
    const row = (t) => ({ label: t.ent.id || t.ent.key, description: `${t.ent.status} · ${t.title}`, detail: `${t.ent.title}  —  ${t.why}`, ent: this.graphEntity(t.pid, t.ent) });
    const items = [];
    if (recorded.length) items.push({ label: "Recorded: the done evidence names this file", kind: vscode.QuickPickItemKind.Separator }, ...recorded.map(row));
    if (inferred.length) items.push({ label: "Inferred: from a decision that constrains this file", kind: vscode.QuickPickItemKind.Separator }, ...inferred.map(row));
    this.lastTasksPick = { uri: uri.toString(), recorded: recorded.map((t) => t.ent.id || t.ent.key), inferred: inferred.map((t) => t.ent.id || t.ent.key),
      groups: items.filter((i) => i.kind === vscode.QuickPickItemKind.Separator).map((i) => i.label) };
    if (!items.length) { this.notify("No task in the open knowledge bases touches this file."); return null; }
    const chosen = await vscode.window.showQuickPick(items, { placeHolder: "Tasks that touch this file", matchOnDetail: true });
    if (!chosen || !chosen.ent) return null;
    await this.openEntity(chosen.ent);
    return chosen.ent;
  }

  /** The anchor-index entry of a graph entity (same key), with its project; null when the knowledge base has no anchor index. */
  anchorOf(ent) {
    const a = ent && this.anchors.get(ent.project);
    const x = a && a.index.byKey.get(ent.key);
    return x ? { pid: ent.project, index: a.index, ent: x } : null;
  }

  /** The base folder (a real path) a KB's repo-relative entry is relative to: its repository's open folder, or the project folder. */
  baseFor(pid, repo) {
    const a = this.anchors.get(pid);
    const anchorRepo = a ? a.index.anchorRepo : null;
    if (repo && repo !== anchorRepo) return this.dirOfRepo(repo);
    if (anchorRepo) return this.dirOfRepo(anchorRepo);
    const proj = this.projects.find((p) => p.id === pid);
    return pid !== "corvin" && proj && typeof proj.path === "string" && path.isAbsolute(proj.path) ? realpath(proj.path) : null;
  }

  /** True when a real path lies inside an open workspace folder (after links). */
  inWorkspace(p) {
    return (vscode.workspace.workspaceFolders || []).some((f) => f.uri.scheme === "file" && insideOrSame(realpath(f.uri.fsPath), p));
  }

  /**
   * The files one `paths:`/`docs:` entry names inside its base folder: [{uri, folder?}]. A literal path is one stat; a trailing `/` is the
   * folder itself; a glob is expanded with the console's semantics (fnmatch, `*` crosses `/`) under its literal prefix. Only inside an
   * open workspace folder, never through `..`, at most EXPAND_CAP files looked at.
   */
  async expandEntry(pid, pattern, token, budget, opts = {}) {
    // the text first (kbresolve.safeKbPath): an absolute, UNC, drive or ".." path never reaches the file system
    const safe = R.safeKbPath(String(pattern));
    if (safe.refused) return { base: null, uris: [], missing: false, refused: safe.refused };
    const { repo, rest } = safe;
    const base = this.baseFor(pid, repo);
    if (!base || !this.inWorkspace(base)) return { base, uris: [], missing: !base };
    // one budget per USER ACTION (KbNav.actionBudget: shared by every entry the action expands - "open one of N", References, the
    // paths offered after a link); an entry expanded on its own gets one of its own. An entry costs 1 step, each file looked at 1 more.
    const b = budget || KbNav.actionBudget();
    if (b.exhausted || b.left < 1) { b.exhausted = true; return { base, uris: [], stopped: true, reason: KbNav.STOP_BUDGET }; }
    b.left -= 1;
    const baseUri = vscode.Uri.file(base);
    if (rest.endsWith("/")) {
      const u = vscode.Uri.joinPath(baseUri, ...rest.split("/").filter(Boolean));
      try { if ((await vscode.workspace.fs.stat(u)).type & vscode.FileType.Directory && inside(base, realpath(u.fsPath))) return { base, uris: [u], folder: true }; } catch { /* missing */ }
      return { base, uris: [] };
    }
    if (!/[*?[]/.test(rest)) {
      const u = vscode.Uri.joinPath(baseUri, ...rest.split("/").filter(Boolean));
      try { if ((await vscode.workspace.fs.stat(u)).type & vscode.FileType.File && inside(base, realpath(u.fsPath))) return { base, uris: [u] }; } catch { /* missing */ }
      // a file that is gone: where did git move it (ADR-0014 decision 6)? only when the caller is a user action that asked for it
      const moved = opts.moved ? await this.movedFile(base, rest) : null;
      return moved ? { base, uris: [], moved } : { base, uris: [] };
    }
    const segs = rest.split("/");
    const lit = [];
    for (const sgm of segs.slice(0, -1)) { if (/[*?[]/.test(sgm)) break; lit.push(sgm); }
    const prefix = lit.join("/");
    let hits = [];
    // the files below the glob's literal prefix: git's own list in a trusted window (shared/nav/kb-walk.cjs, the same as JetBrains), else
    // a plain walk labelled "may include ignored files" - at most EXPAND_CAP files, `capped` when more were left (round 9)
    let w = { uris: [], capped: false, cancelled: false, startSkipped: false, mode: "walk" };
    try { w = await this.walkFiles(base, prefix, EXPAND_CAP, token); hits = w.uris; } catch { hits = []; }
    const uris = [];
    for (const u of hits) {
      if (b.exhausted) break;
      if (b.left < 1) { b.exhausted = true; break; }
      b.left -= 1;
      const rel = path.relative(base, u.fsPath).split(path.sep).join("/");
      if (!A.fnmatch(rel, rest, b)) continue;
      const real = realpath(u.fsPath);
      // git also lists a tracked file that is deleted in the working tree: only files that exist, inside the folder after links
      try { if (!(await fs.promises.stat(u.fsPath)).isFile()) continue; } catch { continue; }
      if (inside(base, real)) uris.push(u);
    }
    uris.sort((a, b) => a.fsPath.localeCompare(b.fsPath));
    // the budget ran out while this entry was looked through (a file it never reached, or a glob match it could not finish), or the file
    // search hit its cap: the list is incomplete, never "no file" (review 2026-12-16 rounds 8 and 9) - with the reason
    const approx = !!w.approx;                            // (a part) without git: the list may include files .gitignore ignores
    if (w.cancelled || (token && token.isCancellationRequested)) return { base, uris, stopped: true, reason: "cancelled", approx };
    if (b.exhausted) return { base, uris, stopped: true, reason: KbNav.STOP_BUDGET, approx };
    if (w.capped) return { base, uris, stopped: true, reason: `only the first ${EXPAND_CAP} files were looked at`, approx };
    if (w.startSkipped) return { base, uris, stopped: true, reason: `not looked into: ${prefix}`, approx };
    return { base, uris, approx };
  }

  /** Where git moved `rest` (a repository-relative file that no longer exists) to: {to, uri} when the new name exists inside `base`; else null. */
  async movedFile(base, rest) {
    if (vscode.workspace.isTrusted === false) return null;            // a process: only in a trusted window, like blame
    const git = this.gitBin();
    if (!git) return null;
    const to = await P.movedTo(git, base, rest);
    if (!to) return null;
    const safe = R.safeKbPath(to);
    if (safe.refused) return null;
    const u = vscode.Uri.joinPath(vscode.Uri.file(base), ...safe.rest.split("/"));
    try {
      if (!((await vscode.workspace.fs.stat(u)).type & vscode.FileType.File) || !inside(base, realpath(u.fsPath))) return null;
    } catch { return null; }
    return { to: safe.rest, uri: u };
  }

  // ---- References (T-0602) ----------------------------------------------------------------------------------------------------------

  /**
   * Shift+F12 on an entity id: (a) the files its `paths:` name, expanded in its anchor folder; (b) the done-evidence files of its tasks
   * (recorded); (c) the places the id is written in the open folders. Ordered in that sequence (VS Code's References view has no group
   * labels; `lastReferences` keeps the groups), at most REF_CAP locations, cancellable.
   */
  async provideReferences(doc, pos, _ctx, token) {
    if (!this.scannable(doc)) return null;
    const at = KbNav.refAt(doc, pos);
    if (!at || !Refs.isEntity(at.r)) return null;
    const res = await this.resolveAsync(at.r, { uri: doc.uri });
    if (!res.winner) return null;
    const groups = { paths: [], evidence: [], text: [] };
    const out = [];
    const seen = new Set();
    const add = (group, loc) => {
      const k = `${loc.uri.toString()}#${loc.range.start.line}`;
      if (seen.has(k) || out.length >= REF_CAP) return;
      seen.add(k);
      out.push(loc);
      groups[group].push(`${vscode.workspace.asRelativePath(loc.uri, true)}:${loc.range.start.line + 1}`);
    };
    const hits = [...res.winner.hits, ...res.others.flatMap((o) => o.hits)];
    const budget = KbNav.actionBudget();                 // one budget for every paths: entry this request expands
    const incomplete = new Set();                        // why the governed files are not all listed (said once, below)
    for (const h of hits) {
      const a = this.anchorOf(h);
      if (!a) continue;
      for (const p of a.ent.paths) {
        if (token && token.isCancellationRequested) return out;
        if (budget.exhausted) break;
        const x = await this.expandEntry(a.pid, p, token, budget);
        if (x.stopped) incomplete.add(x.reason || KbNav.STOP_BUDGET);
        for (const u of x.uris) if (!x.folder) add("paths", new vscode.Location(u, new vscode.Position(0, 0)));
      }
      for (const t of a.index.tasksOf(a.ent)) {
        for (const kind of ["call_site", "e2e_test"]) {
          const u = this.evidenceUri(a.pid, t.evidence, kind, { quiet: true });
          if (u) add("evidence", new vscode.Location(u, new vscode.Position(0, 0)));
        }
      }
    }
    const scan = await this.textOccurrences(at.r, res, (loc) => add("text", loc), token);
    if (scan && scan.capped) incomplete.add(`only the first ${TEXT_SCAN_CAP} files were searched`);
    if (out.length >= REF_CAP) incomplete.add(`only the first ${REF_CAP} places are listed`);
    if (incomplete.size) this.notify(`References of ${at.text} are incomplete (${[...incomplete].join("; ")}).`, "warn");
    this.lastReferences = { ref: at.text, ...groups, incomplete: [...incomplete], approx: !!(scan && scan.approx) };
    if (scan && scan.approx && !this.approxNoticed) {
      this.approxNoticed = true;
      this.notify("References searched the open folders without git (Restricted Mode, or no git here): the places may include files your .gitignore ignores.");
    }
    return out;
  }

  /**
   * Every place in the open folders where the grammar finds a reference that resolves to the same entity (text scan; at most
   * PER_FILE_REFS per file, so one dense file cannot crowd out the others under the overall cap). Asynchronous per file (fs.promises): the
   * extension host's event loop runs between two files, and the cancellation token is honoured between files - a scan of the 5 000-file cap
   * blocked the host for 0.5-1.3 s and ignored a cancel (review 2026-12-16). `this.walkFiles` is the shared walk (a test may replace it).
   */
  async textOccurrences(r, res, add, token) {
    const keys = new Set([...res.winner.hits, ...res.others.flatMap((o) => o.hits)].map((h) => h.key));
    const needles = [...new Set([r.kind === "qualified" ? r.ref : r.value, ...[...res.winner.hits, ...res.others.flatMap((o) => o.hits)].map((h) => h.id), ...[...keys]])].filter(Boolean);
    const stats = { files: 0, read: 0, cancelled: false, capped: false };
    this.lastTextScan = stats;
    // the open folders' files as walkFiles lists them (git's view in a trusted window; review 2026-12-16 round 10: findFiles ignored
    // .gitignore, so worktree copies filled a silent 5 000-file cut), at most TEXT_SCAN_CAP files in all - a cut is reported
    // (stats.capped -> "References ... are incomplete"), and so is a list that may include ignored files (stats.approx)
    const files = [];
    for (const f of vscode.workspace.workspaceFolders || []) {
      if (f.uri.scheme !== "file") continue;
      if (token && token.isCancellationRequested) { stats.cancelled = true; return stats; }
      let w;
      try { w = await this.walkFiles(f.uri.fsPath, "", TEXT_SCAN_CAP - files.length, token); } catch { continue; }
      files.push(...w.uris);
      if (w.approx) stats.approx = true;
      if (w.cancelled) { stats.cancelled = true; return stats; }
      if (w.capped) { stats.capped = true; break; }
    }
    stats.files = files.length;
    for (const u of files) {
      if (token && token.isCancellationRequested) { stats.cancelled = true; return stats; }
      if (u.scheme !== "file" || SKIP_PATH_RE.test(u.fsPath)) continue;
      // only a file that really lies in an open folder (round 13: a hand-made .git/index can name ../outside.md; kb-walk drops such
      // names, and this check holds for links too)
      if (!this.inWorkspace(realpath(u.fsPath))) continue;
      let text;
      try {
        const st = await fs.promises.stat(u.fsPath);
        if (!st.isFile() || st.size > MAX_SCAN_CHARS) continue;
        if (token && token.isCancellationRequested) { stats.cancelled = true; return stats; }
        text = await fs.promises.readFile(u.fsPath, "utf8");
        stats.read++;
      } catch { continue; }
      if (!needles.some((n) => text.includes(n))) continue;
      const lines = text.split("\n");
      let inFile = 0;
      for (let i = 0; i < lines.length && inFile < PER_FILE_REFS; i++) {
        if (!needles.some((n) => lines[i].includes(n))) continue;
        for (const x of Refs.scan(lines[i])) {
          if (!Refs.isEntity(x)) continue;
          const rr = this.resolve(x, { uri: u });
          const all = rr.winner ? [...rr.winner.hits, ...rr.others.flatMap((o) => o.hits)] : [];
          if (all.some((h) => keys.has(h.key))) { add(new vscode.Location(u, new vscode.Range(i, x.start, i, x.end))); inFile++; }
        }
      }
    }
    return stats;
  }

  /**
   * The files below `root`/`startRel` as the navigation sees them (shared/nav/kb-walk.cjs, KbWalk.java in JetBrains): git's own list in a
   * trusted window, else a plain walk that skips walk-skip.json and may include ignored files; at most `max`:
   * {uris, capped, cancelled, startSkipped, mode: "git" | "walk"}. A method so a test can hand a lookup a large file list.
   */
  async walkFiles(root, startRel, max, token) {
    const exclude = this.workspaceDirs();
    const w = await Walk.listFiles(root, startRel, { max, token, trusted: vscode.workspace.isTrusted && !this.forceWalk, exclude,
      gitBin: this.gitBin() || undefined });
    return { uris: w.files.map((rel) => vscode.Uri.file(path.join(root, ...rel.split("/")))), capped: w.capped, cancelled: w.cancelled,
      startSkipped: w.startSkipped, mode: w.mode, approx: w.approx };
  }

  /** The open folders on disk (the git executable is never taken from inside one of them). */
  workspaceDirs() {
    return (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath);
  }

  // forceWalk (a test switch): list as an untrusted window would - the plain walk

  /**
   * The git VS Code's own Git extension uses when it is an absolute path outside the open folders, else the first git on PATH outside
   * them (never the current folder; Walk.resolveGit). null: no usable git.
   */
  gitBin() {
    let p = null;
    try {
      const g = vscode.extensions.getExtension("vscode.git");
      p = g && g.isActive && g.exports && g.exports.getAPI ? g.exports.getAPI(1).git.path : null;
    } catch { /* the plain git on PATH */ }
    return Walk.resolveGit(this.workspaceDirs(), p || null);
  }

  // ---- task evidence (T-0604) -------------------------------------------------------------------------------------------------------

  /**
   * The file a task's done_evidence names (`kind` call_site / e2e_test) as a uri, or null with one notice (unless quiet). Evidence without
   * a repo is relative to the knowledge base's own repository (kb.py's rule); with a repo, to that repository's open folder. The path comes
   * from the anchor index only - never from the webview - and must stay inside its base after following links.
   */
  evidenceUri(pid, ev, kind, { quiet = false } = {}) {
    const say = (m) => { if (!quiet) this.notify(m); return null; };
    const p = ev && ev[kind];
    if (!p) return say(`The task records no ${kind === "call_site" ? "call site" : "end-to-end test"}.`);
    // the text first (kbresolve.safeKbPath): an absolute, UNC, drive or ".." path never reaches the file system
    const safe = R.safeKbPath(String(p));
    if (safe.refused) return say(`${p} is not a path inside a repository.`);
    let { repo, rest } = safe;
    repo = repo || ev.repo || null;
    let base = null;
    const kb = this.kbs.get(pid);
    // kbresolve.evidenceBase (kb.py's _repo_dir): no repo, the KB's own repository's name or the KB's id -> the KB's own repository
    const where = R.evidenceBase(repo, kb && kb.repo, pid);
    if (where.kb) { repo = null; base = kb && kb.repo && path.isAbsolute(kb.repo) ? realpath(kb.repo) : null; }
    else base = this.dirOfRepo(repo);
    if (!base) return say(`${repo || "The knowledge base's repository"} is not open in this window, so ${rest} cannot be opened here.`);
    const file = path.join(base, ...rest.split("/"));
    if (!fs.existsSync(file)) return say(`${rest} does not exist in ${path.basename(base)} (moved or deleted since the task was done).`);
    if (!inside(base, realpath(file))) return say(`${rest} leaves ${path.basename(base)}, so it is not opened.`);
    return vscode.Uri.file(file);
  }

  /** The chips a task card may show, per uid, for the webview: {uid: {call_site?: name, e2e_test?: name, commit?: short}}. */
  evidenceChips(pid) {
    const a = this.anchors.get(pid);
    const out = {};
    if (!a) return out;
    for (const e of a.index.entities) {
      if (e.type !== "task" || !e.evidence || !/^[0-9A-Z]{26}$/.test(e.key)) continue;
      const c = {};
      if (e.evidence.call_site) c.call_site = path.posix.basename(e.evidence.call_site).slice(0, 80);
      if (e.evidence.e2e_test) c.e2e_test = path.posix.basename(e.evidence.e2e_test).slice(0, 80);
      if (e.evidence.commit && A.SHA_RE.test(e.evidence.commit.toLowerCase())) c.commit = e.evidence.commit.slice(0, 9).toLowerCase();
      if (Object.keys(c).length) out[e.key] = c;
    }
    return out;
  }

  /** `openEvidence` from a task card: the webview sends a uid and a kind only; everything else comes from the anchor index. */
  async openEvidence(uid, kind) {
    if (typeof uid !== "string" || !/^[0-9A-Z]{26}$/.test(uid) || !A.EVIDENCE_KINDS.includes(kind)) return false;
    let hit = null;
    for (const [pid, { index }] of this.anchors) { const e = index.byKey.get(uid); if (e && e.evidence) { hit = { pid, e }; break; } }
    if (!hit) { this.notify("That task has no recorded evidence in the anchor index (refresh the knowledge-base links?)."); return false; }
    this.lastEvidenceOpen = { uid, kind };
    if (kind === "commit") {
      const sha = hit.e.evidence.commit && hit.e.evidence.commit.toLowerCase();
      if (!sha || !A.SHA_RE.test(sha)) { this.notify("The task records no commit."); return false; }
      const repo = hit.e.evidence.repo;
      const kb = this.kbs.get(hit.pid);
      const base = R.evidenceBase(repo, kb && kb.repo, hit.pid).kb ? (kb && kb.repo && path.isAbsolute(kb.repo) ? realpath(kb.repo) : null) : this.dirOfRepo(repo);
      if (!base) { this.notify(`${repo || "The knowledge base's repository"} is not open in this window, so the commit cannot be shown here.`); return false; }
      return this.openCommit(sha, base);
    }
    const u = this.evidenceUri(hit.pid, hit.e.evidence, kind);
    if (!u) return false;
    await this.showAt(u, 1, 1);
    return true;
  }

  // ---- commits (T-0603, T-0605) -----------------------------------------------------------------------------------------------------

  /**
   * One commit as a multi-file diff through VS Code's own Git extension (`getAPI(1)`: repository of the folder, getCommit, diffBetween
   * parent..sha, shown with `vscode.changes`). Trusted windows only (ADR-2353 rule 5); a SHA the local clone does not have says so.
   */
  async openCommit(sha, dir) {
    if (!vscode.workspace.isTrusted) { this.notify("Commit diffs are not available in Restricted Mode: they read the git history."); return false; }
    sha = String(sha || "").toLowerCase();
    if (!A.SHA_RE.test(sha)) { this.notify(`${sha.slice(0, 40)} is not a commit id.`); return false; }
    let api = null;
    try {
      const g = vscode.extensions.getExtension("vscode.git");
      if (g) { const ex = g.isActive ? g.exports : await g.activate(); api = ex && ex.getAPI ? ex.getAPI(1) : null; }
    } catch { api = null; }
    if (!api) { this.notify("The built-in Git extension is not available, so the commit cannot be shown."); return false; }
    const root = vscode.Uri.file(dir);
    let repo = api.getRepository(root) || api.repositories.find((r) => realpath(r.rootUri.fsPath) === realpath(dir)) || null;
    if (!repo && typeof api.openRepository === "function") { try { repo = await api.openRepository(root); } catch { repo = null; } }
    if (!repo) { this.notify(`${path.basename(dir)} is not a git repository the Git extension knows.`); return false; }
    let commit;
    try { commit = await repo.getCommit(sha); } catch { commit = null; }
    if (!commit) { this.notify(`Commit ${sha.slice(0, 9)} is not in this checkout of ${path.basename(dir)} (fetch?).`); return false; }
    const parent = commit.parents && commit.parents[0] ? commit.parents[0] : null;
    const ADDED = new Set([1, 11]);        // Status.INDEX_ADDED, UNTRACKED-like additions
    const DELETED = new Set([2, 6]);       // Status.INDEX_DELETED, DELETED
    let resources = [];
    if (parent) {
      let changes = [];
      try { changes = await repo.diffBetween(parent, commit.hash); } catch { changes = []; }
      resources = changes.map((c) => [c.uri, ADDED.has(c.status) ? undefined : api.toGitUri(c.originalUri || c.uri, parent), DELETED.has(c.status) ? undefined : api.toGitUri(c.uri, commit.hash)]);
    } else {
      // a root commit: the Git extension's diffBetween compares through a merge base, which a root commit does not have - its files are
      // listed with the extension's own git binary (`diff-tree --root`, read only, trusted windows only) and shown as added
      const out = await new Promise((resolve) => {
        require("child_process").execFile(api.git.path || "git", ["-C", repo.rootUri.fsPath, "diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "-z", commit.hash],
          { timeout: 10_000, maxBuffer: 4 << 20, windowsHide: true }, (err, stdout) => resolve(err ? "" : String(stdout)));
      });
      resources = out.split("\0").filter(Boolean).slice(0, 2000).map((rel) => {
        const u = vscode.Uri.joinPath(repo.rootUri, ...rel.split("/"));
        return [u, undefined, api.toGitUri(u, commit.hash)];
      });
    }
    const title = `${commit.hash.slice(0, 9)} ${String(commit.message || "").split("\n")[0].slice(0, 80)}`;
    this.lastCommitOpen = { sha: commit.hash, files: resources.length, title };
    if (!resources.length) { this.notify(`Commit ${commit.hash.slice(0, 9)} changes no file.`); return false; }
    await vscode.commands.executeCommand("vscode.changes", title, resources);
    return true;
  }

  /** Every entity of the knowledge bases in use whose `commits:` list this commit: [{pid, title, ent}]. */
  entitiesForCommit(sha) {
    const out = [];
    for (const [pid, { index }] of this.anchors) for (const e of index.forCommit(sha)) out.push({ pid, title: (this.kbs.get(pid) || {}).title || pid, ent: e });
    return out;
  }

  // ---- KB-file lenses (T-0603) ------------------------------------------------------------------------------------------------------

  /**
   * The `paths:`, `docs:`, `commits:` keys of a document's frontmatter with their entries and lines (block or inline list): the shared
   * hand-written parser (kbresolve.frontmatterLists = KbAnchorContract.frontmatterLists) over at most its first FM_MAX_LINES lines; a
   * document above MAX_SCAN_CHARS has none (review 2026-12-16 round 6: the list regexes backtracked on a long blank run).
   */
  static frontmatterLists(doc) {
    if (doc.lineCount < 2 || doc.getText().length > MAX_SCAN_CHARS) return {};
    const lines = [];
    for (let i = 0; i < Math.min(doc.lineCount, R.FM_MAX_LINES); i++) lines.push(doc.lineAt(i).text);
    return R.frontmatterLists(lines);
  }

  /**
   * Lenses on a knowledge-base file's frontmatter: `paths:` (the code it governs: open / reveal a folder / pick the matches of a glob),
   * `docs:` (the docs that explain it; a separate group, ADR-0264), `commits:` (the commits that built it, as a multi-file diff - trusted
   * windows only). The commands carry the document and the entry's position, never the entry text: the handler re-reads the document.
   */
  kbFileLenses(doc, own) {
    const lists = KbNav.frontmatterLists(doc);
    const lenses = [];
    const uri = doc.uri.toString();
    const at = (line) => new vscode.Range(line, 0, line, 0);
    for (const field of ["paths", "docs"]) {
      const l = lists[field];
      if (!l || !l.items.length) continue;
      const what = field === "paths" ? `Open ${l.items.length === 1 ? "the constrained file" : `one of ${l.items.length} constrained entries`}` : `Open ${l.items.length === 1 ? "the doc" : `one of ${l.items.length} docs`}`;
      lenses.push(new vscode.CodeLens(at(l.line), { title: what, command: "corvinos.openKbEntry", arguments: [{ uri, project: own.pid, field, index: -1 }],
        tooltip: field === "paths" ? "paths: - the code this entry governs" : "docs: - the documentation that explains it" }));
      l.items.forEach((it, index) => {
        if (it.line === l.line) return;
        const v = it.value;
        const title = v.endsWith("/") ? "reveal folder" : /[*?[]/.test(v) ? "pick a match" : "open";
        lenses.push(new vscode.CodeLens(at(it.line), { title, command: "corvinos.openKbEntry", arguments: [{ uri, project: own.pid, field, index }] }));
      });
    }
    const c = lists.commits;
    if (c && c.items.length && vscode.workspace.isTrusted) {
      c.items.forEach((it, index) => {
        if (!A.SHA_RE.test(it.value.toLowerCase())) return;
        lenses.push(new vscode.CodeLens(at(it.line === c.line ? c.line : it.line), { title: `Open commit ${it.value.slice(0, 9)}`, command: "corvinos.openKbEntry", arguments: [{ uri, project: own.pid, field: "commits", index }] }));
      });
    }
    this.lastKbFileLenses = { uri, fields: lenses.map((x) => x.command.arguments[0].field) };
    return lenses;
  }

  /** `corvinos.openKbEntry` {uri, project, field, index}: re-reads the KB document and opens the entry (index -1: a pick of all). */
  async openKbEntry(arg) {
    const a = arg && typeof arg === "object" ? arg : {};
    if (!["paths", "docs", "commits"].includes(a.field) || typeof a.uri !== "string" || !Number.isInteger(a.index)) return false;
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(a.uri));
    const own = this.kbOfDocument(doc);
    if (!own) { this.notify("That file is not an entry of a knowledge base in use."); return false; }
    const l = KbNav.frontmatterLists(doc)[a.field];
    if (!l || !l.items.length) return false;
    if (a.field === "commits") {
      const it = l.items[a.index];
      if (!it) return false;
      const sha = it.value.toLowerCase();
      const held = this.anchors.get(own.pid);
      const base = this.baseFor(own.pid, null);
      if (!base) { this.notify(`The repository this knowledge base governs (${held && held.index.anchorRepo ? held.index.anchorRepo : "its project folder"}) is not open in this window.`); return false; }
      return this.openCommit(sha, base);
    }
    const entries = a.index === -1 ? l.items : [l.items[a.index]].filter(Boolean);
    const options = [];
    let missing = [];
    // one budget for the whole action, and for "open one of N" a cancellable progress: it stops when the person cancels or the budget
    // runs out, keeps what it found and says so
    const budget = KbNav.actionBudget();
    const reasons = new Set();
    let done = 0;
    let approx = false;
    // the person clicked a lens: a missing literal file may be asked of git where it went (docs/ADR-0014 decision 6) - at most five
    // lookups per click, each one a git process, in a trusted window only
    const moves = { left: 5 };
    const movedNote = [];
    const expandAll = async (token) => {
      for (const it of entries) {
        if ((token && token.isCancellationRequested) || budget.exhausted) break;
        const x = await this.expandEntry(own.pid, it.value, token, budget, { moved: moves.left-- > 0 });
        if (x.approx) approx = true;
        if (x.stopped) reasons.add(x.reason || KbNav.STOP_BUDGET);
        else done++;                                   // an entry cut short (budget, file cap) is not done
        if (!x.uris.length && !x.stopped && !x.moved) missing.push(it.value);
        if (x.moved) {
          movedNote.push(`${it.value} -> ${x.moved.to}`);
          options.push({ label: vscode.workspace.asRelativePath(x.moved.uri, true), description: `moved from ${it.value}`, u: x.moved.uri, folder: false });
        }
        for (const u of x.uris) options.push({ label: vscode.workspace.asRelativePath(u, true), description: x.folder ? "folder" : it.value === vscode.workspace.asRelativePath(u, false) ? "" : it.value, u, folder: !!x.folder });
      }
    };
    if (entries.length > 1 && !this.noProgress) {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Looking up the entries", cancellable: true }, (_p, token) => expandAll(token));
    } else {
      const d = KbNav.deadline();                    // one entry, no progress: a deadline instead (round 12)
      try { await expandAll(d.token); } finally { d.dispose(); }
    }
    const stopped = done < entries.length || budget.exhausted || reasons.size > 0;
    if (budget.exhausted) reasons.add(KbNav.STOP_BUDGET);
    if (stopped) this.notify(`Stopped after ${done} of ${entries.length} entries${reasons.size ? ` (${[...reasons].join("; ")})` : ""} - the list shows what was found so far.`, "warn");
    this.lastKbEntryPick = { field: a.field, items: options.map((o) => o.label), missing, stopped, done, budgetExhausted: budget.exhausted, reasons: [...reasons], approx, moved: movedNote };
    if (!options.length) {
      // a lookup that stopped has already said so; a complete one says what it found - a glob "matched no file", a plain path does not
      // exist here (round 12: never "the path is gone" for a glob)
      const names = entries.map((e) => e.value).join(", ").slice(0, 200);
      if (!stopped) {
        this.notify(entries.some((e) => /[*?[]/.test(e.value))
          ? `${names}: no file matched in this window${approx ? " (looked up without git, so ignored files were included)" : ""}.`
          : `${names}: nothing to open in this window (the repository is not open, or the file does not exist).`);
      }
      return false;
    }
    // a list that was cut short says so where the choice is made, not only in a notice that may have faded; and it never opens its one
    // hit unasked (another file may be the one meant)
    let chosen = options.length === 1 && !stopped ? options[0] : await vscode.window.showQuickPick(options, { placeHolder: `${a.field === "paths" ? "Constrained files" : "Docs"} of this entry${stopped ? ` - incomplete (${[...reasons].join("; ")})` : ""}${approx ? " - may include ignored files" : ""}`, matchOnDescription: true });
    if (!chosen) return false;
    if (chosen.folder) { await vscode.commands.executeCommand("revealInExplorer", chosen.u); return true; }
    await this.showAt(chosen.u, 1, 1);
    return true;
  }

  /** After a link opened an entity: its `paths:` offered as a pick (never opened unasked, ADR-2353 rule 1). Not awaited by the handler. */
  async offerPaths(ent) {
    const a = this.anchorOf(ent);
    if (!a || !a.ent.paths.length) return null;
    const items = [];
    const budget = KbNav.actionBudget();                 // one budget for every entry offered after the link
    const cut = new Set();                               // why the offer is not the whole list (review 2026-12-16 round 9: it was cut silently)
    if (a.ent.paths.length > 50) cut.add(`only the first 50 of ${a.ent.paths.length} entries`);
    let approx = false;
    const d = KbNav.deadline();                          // the offer runs unasked after a link: bounded in time (round 12)
    try {
      for (const p of a.ent.paths.slice(0, 50)) {
        if (budget.exhausted) { cut.add(KbNav.STOP_BUDGET); break; }
        if (d.token.isCancellationRequested) { cut.add("it took too long"); break; }
        const x = await this.expandEntry(a.pid, p, d.token, budget);       // never a process here: a delivered link starts none (ADR-2353 rule 1)
        if (x.approx) approx = true;
        if (x.stopped) cut.add(x.reason === "cancelled" ? "it took too long" : x.reason || KbNav.STOP_BUDGET);
        if (x.uris.length > 50) cut.add("at most 50 files per entry");
        for (const u of x.uris.slice(0, 50)) items.push({ label: vscode.workspace.asRelativePath(u, true), description: x.folder ? "folder" : p, u, folder: !!x.folder });
      }
    } finally { d.dispose(); }
    this.lastPathsOffer = { id: ent.id, items: items.map((i) => i.label), incomplete: [...cut], approx };
    if (!items.length) {
      if (cut.size) this.notify(`${ent.id}: no governed file found before the lookup stopped (${[...cut].join("; ")}).`, "warn");
      return null;
    }
    const chosen = await vscode.window.showQuickPick(items, { placeHolder: `${ent.id} governs these files${cut.size ? ` (incomplete - ${[...cut].join("; ")})` : ""}${approx ? " (may include ignored files)" : ""} - pick one to open (Esc keeps only the decision open)` });
    if (!chosen) return null;
    if (chosen.folder) { await vscode.commands.executeCommand("revealInExplorer", chosen.u); return chosen.u; }
    await this.showAt(chosen.u, 1, 1);
    return chosen.u;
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
    this.lastOpened = null;
    this.lastPathsOffer = null;
    const ok = await this.openRef({ ref, from: project ? { project } : {} });
    // the entity's own paths: are OFFERED (a pick), never opened unasked (ADR-2353 rule 1); the handler does not wait for the person
    if (ok && this.lastOpened) this.offerPaths(this.lastOpened).catch(() => {});
    return ok;
  }
}

module.exports = { KbNav, locateKbFile, remoteName, readRemotes, commandUri, NAV_COMMANDS, DIRS };
