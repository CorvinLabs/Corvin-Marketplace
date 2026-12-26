// The one place that turns "a file somebody named" into something a person can read (plugin ADR-0039). Every link - the chat's, the
// side chat's, the Decision panel's, the "Running" board's, a plugin window's - ends here: Markdown is shown rendered in the CorvinOS
// Markdown panel, everything else in the editor VS Code has for it, a change side by side. Nothing fails silently.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { isSecretName, isSecretPath } = require("./attachments");
const DocLink = require("./doclink");

const GIT_SCHEME = "corvinos-git";
const KEY_REPOS = "corvinos.knownRepos";
const MAX_REPOS = 12;
const MAX_NAMED = 5000;
const MAX_RENDERED = 200_000;        // what the Markdown panel renders (shared/webview/decision.js); a longer file opens as text
const isMarkdown = (p) => /\.(md|markdown|mdown)$/i.test(p);

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const statOf = (p) => { try { return fs.statSync(p); } catch { return null; } };

/** The git checkout a path lies in (the path itself may be gone), or null. The home folder and the disk root never count as one. */
function repoOf(p) {
  let d = path.resolve(p);
  while (!statOf(d)?.isDirectory()) { const up = path.dirname(d); if (up === d) return null; d = up; }
  for (d = real(d); d !== path.dirname(d) && d !== real(os.homedir()); d = path.dirname(d)) if (fs.existsSync(path.join(d, ".git"))) return d;
  return null;
}

/** git's output as a Buffer, or null when it failed. Nothing a repository configures runs; not in Restricted Mode. */
function git(repo, ...args) {
  if (vscode.workspace.isTrusted === false) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("git", ["-c", "core.fsmonitor=false", "-C", repo, ...args], { maxBuffer: 32 * 1024 * 1024, encoding: "buffer", timeout: 15000 },
      (err, out) => resolve(err ? null : out));
  });
}
const text = (b) => (b === null ? null : b.toString("utf8").trim());

/**
 * A comparison in a VS Code window of its own (`corvinos.diff.openIn: tab` keeps it a tab). The same comparison asked for again replaces
 * its earlier window instead of piling up a second one.
 */
async function showDiff(left, right, label, options) {
  if (vscode.workspace.getConfiguration("corvinos").get("diff.openIn") === "tab") {
    await vscode.commands.executeCommand("vscode.diff", left, right, label, { ...options, preview: true });
    return;
  }
  const groups = vscode.window.tabGroups;
  const earlier = (groups && groups.all ? groups.all : []).flatMap((g) => g.tabs)
    .filter((t) => t.label === label && t.input && t.input.modified && t.input.modified.path === right.path);
  if (earlier.length) await groups.close(earlier);      // its window closes with it
  // First the empty window, then the comparison into it: moving a finished tab depends on which window has the focus.
  let own = true;
  try { await vscode.commands.executeCommand("workbench.action.newEmptyEditorWindow"); }
  catch { own = false; }             // a VS Code without floating windows: a tab
  // Not a preview tab: the next click would replace what stands in the window.
  await vscode.commands.executeCommand("vscode.diff", left, right, label,
    { ...options, ...(own ? { viewColumn: vscode.ViewColumn.Active } : {}), preview: !own, preserveFocus: false });
}

class FileOpener {
  /** @param {{context: any, ctl: any, view: any, rendered: () => boolean}} deps `rendered`: false when the person wants raw Markdown files */
  constructor({ context, ctl, view, rendered }) {
    this.context = context;
    this.ctl = ctl;
    this.view = view;
    this.rendered = rendered;
    this.named = new Set();          // files the console itself named (a run's list): those may be opened wherever they are
    this.blobs = new Map();
    this.seq = 0;
    this.repos = (context.globalState.get(KEY_REPOS) || []).filter((r) => typeof r === "string" && fs.existsSync(path.join(r, ".git")));
  }

  provider() { return { provideTextDocumentContent: (uri) => this.blobs.get(uri.query) ?? "" }; }

  /** Remembers what the console named, and the checkouts those files lie in, so that a later short path is found there too. */
  learn(paths) {
    const before = this.repos.length;
    for (const p of paths) {
      if (typeof p !== "string" || this.named.has(p)) continue;
      if (this.named.size >= MAX_NAMED) this.named.clear();
      this.named.add(p);
      const repo = repoOf(p);
      // a throw-away checkout under the temp folder would shadow the lasting one
      if (repo && !this.repos.includes(repo) && !repo.startsWith(real(os.tmpdir()) + path.sep)) this.repos = [repo, ...this.repos].slice(0, MAX_REPOS);
    }
    if (this.repos.length !== before) this.context.globalState.update(KEY_REPOS, this.repos);
  }

  /** Every checkout this window knows: the open folders', the knowledge bases', then those the console's files lie in. */
  roots() {
    const open = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file").map((f) => repoOf(f.uri.fsPath));
    const kbs = this.ctl.nav ? [...this.ctl.nav.kbs.values()].map((kb) => kb.repo && path.isAbsolute(kb.repo) ? repoOf(kb.repo) : null) : [];
    return [...new Set([...open, ...kbs, ...this.repos].filter(Boolean))];
  }

  /** The checkout called `name`, or null. */
  repoNamed(name, remoteName) {
    const want = String(name).toLowerCase();
    return this.roots().find((r) => path.basename(r).toLowerCase() === want)
      || this.roots().find((r) => String(remoteName(r) || "").toLowerCase() === want) || null;
  }

  /** May this be opened without a question? The console named it or it is part of a checkout - and it does not hold credentials. */
  allowed(p) {
    const r = real(p);
    if (isSecretName(path.basename(r)) || isSecretPath(r.split(path.sep))) return false;
    return this.named.has(p) || !!repoOf(r);
  }

  /** `p` as a uri when it exists: at once when `allowed`, after a question otherwise. null: not there; false: the person said no. */
  async take(p, quiet) {
    if (!statOf(p)) return null;
    if (this.allowed(p)) return vscode.Uri.file(p);
    if (quiet) return null;
    const yes = await vscode.window.showWarningMessage(`${p} is outside the open folders. Open it?`, "Open");
    return yes === "Open" ? vscode.Uri.file(p) : false;
  }

  /**
   * A path the open folders do not have. `hint.base`: the folder of the document the link stands in; `hint.fits(uri)`: only a file this
   * holds for. Returns a uri, null (nothing found) or false (the person was asked and chose nothing).
   */
  async find(p, hint = {}) {
    const quiet = !!hint.quiet;
    const { parts } = DocLink.relativeParts(p);
    if (!parts.length) return null;
    if (path.isAbsolute(p)) {
      const there = await this.take(p, quiet);
      if (there !== null || quiet) return there;
      // gone (a removed worktree, a moved checkout): the longest tail of the path that a known checkout still has
      for (let i = 1; i < parts.length - 1; i++) {
        for (const root of this.roots()) {
          const twin = path.join(root, ...parts.slice(i));
          if (statOf(twin) && this.allowed(twin)) {
            vscode.window.showInformationMessage(`${p} no longer exists. Showing the same file in ${root}.`);
            return vscode.Uri.file(twin);
          }
        }
      }
      return null;
    }
    if (hint.base) {
      const there = await this.take(path.resolve(hint.base, p.replace(/\\/g, "/")), quiet);
      if (there !== null) return there;
    }
    if (quiet) return null;
    let hits = [...this.named].filter((f) => parts.length === 1 && path.basename(f) === parts[0] && statOf(f));
    if (!hits.length) hits = this.roots().map((r) => path.join(r, ...parts)).filter((f) => statOf(f));
    if (!hits.length) {
      for (const root of this.roots()) {
        const out = await git(root, "ls-files", "-co", "--exclude-standard", "-z", "--", `:(glob)**/${parts.join("/").replace(/[*?[\]\\]/g, "\\$&")}`);
        if (out) hits.push(...out.toString("utf8").split("\0").filter(Boolean).slice(0, 40).map((f) => path.join(root, f)));
      }
    }
    hits = [...new Set(hits)].filter((f) => this.allowed(f));
    if (hint.fits) {
      const fit = [];
      for (const f of hits) if (await hint.fits(vscode.Uri.file(f))) fit.push(f);
      if (fit.length || hint.mustFit) hits = fit;
    }
    if (hits.length < 2) return hits.length ? vscode.Uri.file(hits[0]) : null;
    const sel = await vscode.window.showQuickPick(hits.map((f) => ({ label: path.basename(f), description: path.dirname(f), file: f })),
      { placeHolder: `${hits.length} files match ${p}: which one should open?`, matchOnDescription: true });
    return sel ? vscode.Uri.file(sel.file) : false;
  }

  /**
   * Shows what is not text: a folder in the explorer, a Markdown file rendered. True when it did; false leaves it to the editor.
   * `at.source` asks for the file itself.
   */
  async present(uri, at = {}) {
    if (uri.scheme !== "file") return false;
    const st = statOf(uri.fsPath);
    if (st && st.isDirectory()) { await this.reveal(uri); return true; }
    if (!st || at.source || !isMarkdown(uri.fsPath) || !this.rendered() || st.size > MAX_RENDERED) return false;
    const markdown = fs.readFileSync(uri.fsPath, "utf8");
    let line = Number(at.line) > 1 ? Number(at.line) : 0;
    if (at.anchor && !line) {
      line = DocLink.anchorLine(markdown, at.anchor) || 0;
      if (!line) vscode.window.showInformationMessage(`${path.basename(uri.fsPath)} has no section "${at.anchor}"; it is shown from the top.`);
    }
    await this.view.show({ entity: { title: path.basename(uri.fsPath) }, markdown, filePath: uri.fsPath, file: uri.fsPath, line });
    return true;
  }

  async reveal(uri) {
    await vscode.commands.executeCommand(vscode.workspace.getWorkspaceFolder(uri) ? "revealInExplorer" : "revealFileInOS", uri);
  }

  blob(name, content) {
    const id = String(++this.seq);
    this.blobs.set(id, content);
    while (this.blobs.size > 60) this.blobs.delete(this.blobs.keys().next().value);
    return vscode.Uri.from({ scheme: GIT_SCHEME, path: `/${name}`, query: id });
  }

  /**
   * What happened to a file since `since` (ms; without it: since the last commit), side by side: the last commit before that moment on the
   * left, the file now on the right. Comparing with the newest commit would show nothing once a run has committed its work.
   */
  async diff(file, since) {
    const name = path.basename(file);
    const say = (m) => { vscode.window.showInformationMessage(m); };
    const repo = repoOf(file);
    const here = statOf(file);
    const plain = async (why) => { say(`${name}: ${why} The file is shown instead.`); await this.ctl.openAt(file, 1, 1, undefined, { source: true }); };
    if (!repo) return plain(here ? "it is not in a git repository, so there is no earlier version to compare with." : "its folder is gone.");
    const base = (since && text(await git(repo, "rev-list", "-1", `--before=${new Date(since).toISOString()}`, "HEAD"))) || text(await git(repo, "rev-parse", "HEAD"));
    if (!base) return plain("git could not be read here.");
    // the folder may be gone with the file: the real path of what is left, then the rest
    let up = file;
    while (!statOf(up)) up = path.dirname(up);
    const rel = path.relative(repo, path.join(real(up), path.relative(up, file))).split(path.sep).join("/");
    let before = await git(repo, "show", `${base}:${rel}`);
    if (before === null && !here) {
      const gone = text(await git(repo, "log", "-1", "--format=%H", "--", rel));
      before = gone ? await git(repo, "show", `${gone}^:${rel}`) : null;
      if (before === null) return say(`${file} no longer exists, and git has no version of it.`);
    }
    if ((before && before.includes(0)) || (here && fs.readFileSync(file).includes(0))) return plain("it is not a text file, so it has no line-by-line comparison.");
    let what = before === null ? "new file" : !here ? "deleted" : since ? "before the run ↔ now" : "last commit ↔ now";
    if (!since && before && here && before.equals(fs.readFileSync(file))) {
      // already committed: the version before the commit that changed it last
      const last = text(await git(repo, "log", "-1", "--format=%H", "--", rel));
      const older = last ? await git(repo, "show", `${last}^:${rel}`) : null;
      if (older) { before = older; what = "before its last commit ↔ now"; }
    }
    const left = this.blob(name, before ? before.toString("utf8") : "");
    const right = here ? vscode.Uri.file(file) : this.blob(name, "");
    await showDiff(left, right, `${name} (${what})`, { viewColumn: this.ctl.editorColumn() });
    if (before && here && before.equals(fs.readFileSync(file))) say(`${name} is unchanged since ${since ? "the run began" : "the last commit"}.`);
    return undefined;
  }
}

module.exports = { FileOpener, GIT_SCHEME, repoOf, isMarkdown, showDiff };
