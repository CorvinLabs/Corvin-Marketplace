// A model of the part of the VS Code API the chat host uses to open a file: workspace folders, Uri, fs.stat/readFile, findFiles,
// openTextDocument/showTextDocument with a Selection, showQuickPick and commands. Files are REAL (a temp folder); positions, URIs and
// selections behave as VS Code defines them, on Windows (drive letters, backslashes), macOS and Linux alike. Not a mock of the code under
// test: nothing here knows about resolveFile, findByName or openAt.
"use strict";
const fs = require("node:fs");
const nodePath = require("node:path");

class Uri {
  constructor(scheme, p, query = "") { this.scheme = scheme; this.path = p; this.query = query; }
  static file(p) {
    let q = String(p).replace(/\\/g, "/");
    if (/^[A-Za-z]:\//.test(q)) q = `/${q}`;                       // C:/x -> /C:/x, as VS Code stores it
    return new Uri("file", q);
  }
  static from(o) { return new Uri(o.scheme, o.path || "", o.query || ""); }
  static parse(s) { const m = /^([A-Za-z][\w+.-]*):\/\/([^/]*)(\/[^?#]*)?(?:\?([^#]*))?/.exec(s); return new Uri(m ? m[1] : "file", m ? decodeURIComponent(m[3] || "") : s, m && m[4] || ""); }
  static joinPath(base, ...parts) { return new Uri(base.scheme, nodePath.posix.join(base.path, ...parts), base.query); }
  with(c) { return new Uri(c.scheme ?? this.scheme, c.path ?? this.path, c.query ?? this.query); }
  get fsPath() {
    const p = this.path;
    return /^\/[A-Za-z]:\//.test(p) ? p.slice(1).replace(/\//g, "\\") : p;     // /C:/x -> C:\x ; /home/x unchanged
  }
  toString() { return `${this.scheme}://${this.path}`; }
}
// on a non-Windows host a "C:\x" is just a name; a real VS Code on Windows turns it into a drive path: the model follows the host OS
if (process.platform !== "win32") Uri.file = (p) => new Uri("file", String(p).replace(/\\/g, "/"));

class Position { constructor(line, character) { this.line = line; this.character = character; } }
class Range { constructor(a, b) { this.start = a; this.end = b; } }
class Selection extends Range {
  constructor(anchor, active) { super(anchor, active); this.anchor = anchor; this.active = active; }
  get start() { return this._s(); }
  _s() { return this.anchor.line < this.active.line || (this.anchor.line === this.active.line && this.anchor.character <= this.active.character) ? this.anchor : this.active; }
  get end() { return this._s() === this.anchor ? this.active : this.anchor; }
  set start(_v) { /* Range's constructor assigns it; the order is derived */ }
  set end(_v) { /* same */ }
}

const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };

function makeVscode({ folders }) {
  const state = { activeEditor: null, opened: [], pick: null, picked: null };
  const folderObjs = folders.map((d, index) => ({ uri: Uri.file(d), name: nodePath.basename(d), index }));
  const toFs = (u) => u.fsPath;
  const rel = (u) => {
    for (const f of folderObjs) { const r = nodePath.relative(f.uri.fsPath, u.fsPath); if (r && !r.startsWith("..") && !nodePath.isAbsolute(r)) return r.split(nodePath.sep).join("/"); }
    return u.fsPath;
  };
  const walk = (dir, out, skip) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(e.name)) continue;
      const full = nodePath.join(dir, e.name);
      if (e.isDirectory()) walk(full, out, skip); else out.push(full);
    }
  };
  const vscode = {
    Uri, Position, Range, Selection, FileType,
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    ConfigurationTarget: { Global: 1 },
    env: { language: "en", openExternal: async () => true },
    extensions: {},
    workspace: {
      workspaceFolders: folderObjs,
      getConfiguration: () => ({ get: (_k, d) => (d === undefined ? "" : d), update: async () => undefined }),
      asRelativePath: (u, withFolder) => { const r = rel(u.fsPath ? u : Uri.file(String(u))); return withFolder === true ? `${folderObjs[0].name}/${r}` : r; },   // like VS Code: the folder name in front on request
      fs: {
        stat: async (u) => { const st = fs.statSync(toFs(u)); return { type: st.isDirectory() ? FileType.Directory : FileType.File, mtime: st.mtimeMs, size: st.size }; },
        readFile: async (u) => fs.readFileSync(toFs(u)),
      },
      findFiles: async (glob, _exclude, max = 100) => {
        const m = /^\*\*\/(.+)$/.exec(glob);
        const tail = m ? m[1] : glob;
        const out = [];
        for (const f of folderObjs) {
          const all = [];
          walk(f.uri.fsPath, all, new Set(["node_modules", ".git"]));
          for (const p of all) {
            const r = nodePath.relative(f.uri.fsPath, p).split(nodePath.sep).join("/");
            if (r === tail || r.endsWith(`/${tail}`)) out.push(Uri.file(p));
          }
        }
        return out.slice(0, max);
      },
      openTextDocument: async (u) => {
        const text = fs.readFileSync(toFs(u), "utf8");
        const lines = text.split(/\r?\n/);
        if (lines.at(-1) === "") lines.pop();
        return { uri: u, getText: () => text, lineCount: lines.length, lineAt: (i) => ({ text: lines[i] ?? "" }) };
      },
    },
    window: {
      registerWebviewPanelSerializer: () => ({ dispose() {} }),
      visibleTextEditors: [],
      showWarningMessage: async () => undefined,
      showTextDocument: async (doc) => {
        const ed = { document: doc, selection: new Selection(new Position(0, 0), new Position(0, 0)), revealed: null, revealRange(r) { this.revealed = r; } };
        state.activeEditor = ed;
        return ed;
      },
      showQuickPick: async (items, opts) => { state.lastPick = { items, opts }; return state.pick ? state.pick(items, opts) : undefined; },
    },
    commands: {
      executeCommand: async (cmd, uri) => { state.opened.push({ command: cmd, file: uri && uri.fsPath }); },
      registerCommand: () => ({ dispose() {} }),
    },
  };
  return { vscode, state };
}

module.exports = { makeVscode, Uri };
