// IDE control (plugin ADR "the console steers the IDE"): the console asks, this module does - and only what the person allowed.
//
// The console sends `{type:"ide", id, action, args}` over the chat's own socket; `IdeControl.handle()` answers `{ok, result}` or `{ok:false,
// error}`. Four tiers, from harmless to dangerous:
//   read     look: the open file, the selection, problems, a file's text            (setting `corvinos.ide.control` = "view" or "ask")
//   layout   arrange: open a file at a line, show a view, detach the Decision panel (same)
//   change   edit text in a file                                                     ("ask" only, and each time asked - or granted for this chat)
//   danger   run a terminal command, run any VS Code command                         ("ask" only, and asked EVERY time)
// "off" refuses everything. Change and danger need a trusted workspace. Files are reached only below the open folders. Nothing here
// talks to the network; every call is logged through `log` (the extension shows it in the "CorvinOS IDE control" output channel).
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");

const MAX_READ_BYTES = 200 * 1024;
const MAX_READ_LINES = 2000;
const MAX_EDIT_CHARS = 200 * 1024;
const MAX_DIAGNOSTICS = 200;
// What the person approves is shown in full, so these are as long as a dialog can show - a longer request is refused, never cut in the question.
const MAX_COMMAND_CHARS = 1000;
const MAX_ARG_JSON = 1000;
const MAX_PREVIEW_CHARS = 1200;
/** The console gives up after 150 s and tells the assistant so; an answer given later must not run anything behind its back. */
const ANSWER_WITHIN_MS = 140_000;
/** Control characters (a newline runs a second command) and the invisible or direction-changing ones that make a dialog show something else. */
const HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|\udb40[\udc00-\udfff]/;
/** Files that make an editor, git or a build run something: a change there is asked every time, "for this chat" does not cover it. */
const SENSITIVE_FILE = /(^|\/)(\.vscode|\.git|\.idea|\.husky|\.devcontainer|\.github|\.claude)(\/|$)|\.code-workspace$/i;

/** The views `view.show` knows, by the command that shows each. */
const VIEWS = {
  explorer: "workbench.view.explorer", search: "workbench.view.search", git: "workbench.view.scm", debug: "workbench.view.debug",
  extensions: "workbench.view.extensions", problems: "workbench.panel.markers.view.focus", terminal: "workbench.action.terminal.focus",
  output: "workbench.panel.output.focus", chat: "corvinos.openChat", decision: "corvinos.showDecisionPanel",
};
/** `command.run` never reaches these: they end the session, delete or run arbitrary code behind the person's back - or send a message
 *  to a chat assistant (this extension's own `corvinos.*`, VS Code's chat and inline chat: ADR-2369, no self-tasking). */
const FORBIDDEN_COMMAND = /^(_|corvinos\.|runCommands$|workbench\.trust\.|workbench\.action\.(quit|reloadWindow|closeWindow|files\.revert|terminal\.(sendSequence|runSelectedText|runActiveFile)|chat\.)|workbench\.panel\.chat|inlineChat\.|chat\.|interactive\.|workbench\.extensions\.(action\.)?(uninstall|install|enable|disable)|vscode\.(open|openWith)Folder|explorer\.(delete|moveToTrash)|deleteFile|git\.(clean|push|forcePush))/i;
/** Which forbidden commands are a chat send (a refusal recorded as `chat_send`, not only as a forbidden command). */
const CHAT_COMMAND = /^(corvinos\.|workbench\.action\.chat\.|workbench\.panel\.chat|inlineChat\.|chat\.|interactive\.)/i;

// ---- Absolute bounds (ADR-2369 decision 3, Amendment 1): checked on EVERY request, before any question and before any autonomy level is
// consulted; no setting, level or grant lifts them. A refusal carries its `bound` code, which the console records (ide.autonomy.refused).
/** A plugin name that is a chat of this extension rather than a plugin window: the chat's input, send and rating are never operated. */
const CHAT_TARGET = /^(corvinos([.:-].*)?|chat|side-?chat|main-?chat)$/i;
/** The `console:<panel-id>` addressing prefix (ADR-2370) is recognised whatever its case, so "Console:chat"/"CONSOLE:CHAT" cannot slip
 *  past the chat-send and sensitive-panel bounds below the same way a differently-cased plugin id would otherwise defeat a plain
 *  `startsWith("console:")`. Matching case-insensitively only ever widens what is treated as a console target, never narrows it. */
const CONSOLE_PREFIX = /^console:/i;
/** Is `plugin` a `console:` target, and - if so - the exact-case panel id after the prefix (the first 8 characters are the prefix
 *  itself whatever its case, so `slice(8)` keeps the id's own casing for the real catalog lookup). */
const consolePid = (plugin) => (typeof plugin === "string" && CONSOLE_PREFIX.test(plugin) ? plugin.slice(8) : null);
/** Words in a button's action id or label that make pressing it a rating or a consent: Corvin never rates and never consents. Whole words
 *  only ("operate" is not "rate"). Second line of defence: the real rating and the chat's send were never declared elements. */
const RATING_WORDS = new Set(["rate", "rating", "ratings", "rated", "feedback", "thumbs", "thumbsup", "thumbsdown", "helpful", "stars", "upvote", "downvote"]);
const CONSENT_WORDS = new Set(["consent", "consents", "agree", "license", "licence", "licenses", "licences", "install", "import", "disclosure"]);
const words = (s) => String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const refuse = (bound, message) => { const e = new Error(message); e.ide = true; e.bound = bound; return e; };
/** Raises the bound a button falls under, if any. */
function buttonBound(...names) {
  const w = names.flatMap(words);
  if (w.some((x) => RATING_WORDS.has(x))) throw refuse("rating", "Corvin never rates or gives feedback: that is the person's (ADR-2369)");
  if (w.some((x) => CONSENT_WORDS.has(x))) throw refuse("consent", "Corvin never consents, installs, imports or accepts a licence: that is the person's (ADR-2369)");
}

/** Reads of the opened folder itself: off in Restricted Mode, as the trust text promises. */
const READS_FOLDER = new Set(["file.read", "diagnostics", "tabs.list", "editor.active"]);
const err = (message) => { const e = new Error(message); e.ide = true; return e; };
const str = (v, name, max = 1000) => {
  if (typeof v !== "string" || !v || v.length > max) throw err(`${name} must be a non-empty string of at most ${max} characters`);
  return v;
};
const int = (v, name, min = 1, max = 10_000_000) => {
  if (v === undefined || v === null) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw err(`${name} must be a whole number from ${min} to ${max}`);
  return n;
};

/** Is `p` the folder `root` or something in it? (A file named "..x" is.) */
const below = (root, p) => {
  const rel = path.relative(root, p);
  return rel === "" || (rel !== ".." && !/^\.\.[\\/]/.test(rel) && !path.isAbsolute(rel));
};

class IdeControl {
  /**
   * @param {{control: () => string, ask: (tier: string, text: string, chatKey: string) => Promise<boolean>, log?: (line: string) => void,
   *          openChat?: () => Promise<void>, decision?: any}} deps
   */
  constructor(deps) {
    this.control = deps.control;
    this.ask = deps.ask;
    this.log = deps.log || (() => {});
    this.decision = deps.decision || null;
    this.browser = deps.browser || null;
    this.surfaces = deps.surfaces || null;
    this.autonomy = deps.autonomy || null;      // ADR-2369: the armed level (autonomy.js); null = every change is asked
    this.consoles = deps.consoles || null;      // ADR-2370: console windows (consolePanels.js), addressed as console:<panel-id>
    this.now = deps.now || Date.now;
    this.asking = false;
    this.table = this.buildTable();
  }

  /** The action names a console may use now - what `ide_hello` advertises. */
  actions() {
    const mode = this.mode();
    return Object.entries(this.table).filter(([, a]) => this.allowed(a.tier, mode)).map(([name]) => name);
  }

  mode() { const m = this.control(); return m === "off" || m === "ask" ? m : "view"; }
  allowed(tier, mode) { return mode === "ask" || (mode === "view" && (tier === "read" || tier === "layout")); }

  folders() { return (vscode.workspace.workspaceFolders || []).map((f) => f.uri); }

  /** A path below an open folder (relative paths resolve in the first folder that has the file, else the first folder). */
  async resolve(p) {
    const raw = str(p, "path", 1000).replace(/\\/g, "/");
    const roots = this.folders();
    if (!roots.length) throw err("no folder is open");
    const inside = (uri) => roots.some((r) => {
      return below(r.fsPath, uri.fsPath);
    });
    const candidates = path.isAbsolute(raw) || /^[A-Za-z]:\//.test(raw)
      ? [vscode.Uri.file(raw)]
      : roots.map((r) => vscode.Uri.joinPath(r, raw));
    for (const c of candidates) {
      if (!inside(c)) continue;
      try { await vscode.workspace.fs.stat(c); } catch { continue; /* next folder */ }
      if (!(await this.reallyInside(c))) throw err("the path leads outside the open folders (a link)");
      return c;
    }
    if (candidates.every((c) => !inside(c))) throw err("the path is outside the open folders");
    throw err("the file does not exist");
  }

  /** A link inside a folder may point anywhere: the real place decides. Only for files on this machine (other file systems have no links we can read). */
  async reallyInside(uri) {
    if (uri.scheme !== "file") return true;
    const real = await fs.promises.realpath(uri.fsPath);
    for (const r of this.folders()) {
      let root; try { root = await fs.promises.realpath(r.fsPath); } catch { continue; }
      if (below(root, real)) return true;
    }
    return false;
  }

  /** Is this document one of the open folders' files? What lies elsewhere (a private file opened beside the project) is not told. */
  inFolders(uri) { return !!uri && this.folders().some((r) => r.scheme === uri.scheme && below(r.fsPath, uri.fsPath)); }

  rel(uri) {
    for (const r of this.folders()) {
      const rel = path.relative(r.fsPath, uri.fsPath);
      if (below(r.fsPath, uri.fsPath)) return rel.replace(/\\/g, "/");
    }
    return uri.fsPath;
  }

  buildTable() {
    const T = {};
    const def = (name, tier, fn) => { T[name] = { tier, fn }; };

    def("ide.info", "read", async () => ({
      host: "vscode", version: vscode.version, folders: this.folders().map((u) => u.fsPath), trusted: !!vscode.workspace.isTrusted,
      control: this.mode(), activeFile: vscode.window.activeTextEditor && this.inFolders(vscode.window.activeTextEditor.document.uri) ? this.rel(vscode.window.activeTextEditor.document.uri) : null,
      actions: this.actions(),
    }));

    def("editor.active", "read", async () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed) return { open: false };
      if (!this.inFolders(ed.document.uri)) return { open: true, outside: true, note: "the active file is not in an open folder; its name and text are not shared" };
      const sel = ed.selection;
      const text = sel && !sel.isEmpty ? ed.document.getText(sel).slice(0, 20_000) : "";
      return { open: true, path: this.rel(ed.document.uri), language: ed.document.languageId, dirty: ed.document.isDirty, lines: ed.document.lineCount,
        selection: { startLine: sel.start.line + 1, startCol: sel.start.character + 1, endLine: sel.end.line + 1, endCol: sel.end.character + 1, text } };
    });

    def("tabs.list", "read", async () => {
      const tabs = [];
      for (const g of (vscode.window.tabGroups && vscode.window.tabGroups.all) || []) {
        for (const t of g.tabs) {
          const uri = t.input && t.input.uri;
          tabs.push({ label: String(t.label).slice(0, 200), path: this.inFolders(uri) ? this.rel(uri) : null, active: !!t.isActive, dirty: !!t.isDirty, group: g.viewColumn });
        }
      }
      return { tabs: tabs.slice(0, 200) };
    });

    def("diagnostics", "read", async (a) => {
      const uris = a.path ? [await this.resolve(a.path)] : null;
      const all = uris ? uris.map((u) => [u, vscode.languages.getDiagnostics(u)]) : vscode.languages.getDiagnostics();
      const sev = ["error", "warning", "info", "hint"];
      const out = [];
      for (const [uri, ds] of all) {
        if (!this.inFolders(uri)) continue;
        for (const d of ds) {
          if (out.length >= MAX_DIAGNOSTICS) break;
          out.push({ path: this.rel(uri), line: d.range.start.line + 1, col: d.range.start.character + 1, severity: sev[d.severity] || "info", message: String(d.message).slice(0, 500), source: d.source || null });
        }
      }
      return { diagnostics: out, truncated: out.length >= MAX_DIAGNOSTICS };
    });

    def("file.read", "read", async (a) => {
      const uri = await this.resolve(a.path);
      const st = await vscode.workspace.fs.stat(uri);
      if (st.type === vscode.FileType.Directory) throw err("that is a folder");
      if (st.size > 5 * 1024 * 1024) throw err("the file is larger than 5 MB");
      const open = vscode.workspace.textDocuments.find((d) => d.uri.scheme === uri.scheme && d.uri.fsPath === uri.fsPath);     // unsaved edits count; git's old version of the file does not
      let text = open ? open.getText() : Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
      if (text.includes("\u0000")) throw err("the file is binary");
      const lines = text.split(/\r?\n/);
      if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();       // the newline that ends the last line is not a line
      const from = int(a.startLine, "startLine") || 1;
      const to = Math.min(int(a.endLine, "endLine") || lines.length, from + MAX_READ_LINES - 1, lines.length);
      text = lines.slice(from - 1, to).join("\n");
      const truncated = Buffer.byteLength(text) > MAX_READ_BYTES || to < (int(a.endLine, "endLine") || lines.length);
      if (Buffer.byteLength(text) > MAX_READ_BYTES) text = text.slice(0, MAX_READ_BYTES);
      return { path: this.rel(uri), startLine: from, endLine: to, totalLines: lines.length, truncated, text };
    });

    def("file.open", "layout", async (a) => {
      const uri = await this.resolve(a.path);
      const line = int(a.line, "line") || 1, col = int(a.col, "col") || 1, endLine = int(a.endLine, "endLine");
      const doc = await vscode.workspace.openTextDocument(uri);
      const start = new vscode.Position(line - 1, col - 1);
      const end = endLine ? new vscode.Position(endLine - 1, 0) : start;
      const ed = await vscode.window.showTextDocument(doc, { preview: a.preview !== false, selection: new vscode.Range(start, end) });
      ed.revealRange(new vscode.Range(start, end), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      return { opened: this.rel(uri), line };
    });

    def("view.show", "layout", async (a) => {
      const view = str(a.view, "view", 40);
      if (!VIEWS[view]) throw err(`view must be one of: ${Object.keys(VIEWS).join(", ")}`);
      await vscode.commands.executeCommand(VIEWS[view]);
      return { shown: view };
    });

    def("layout.sidebar", "layout", async (a) => {
      const side = a.side === "right" ? "right" : a.side === "left" ? "left" : null;
      if (!side) throw err('side must be "left" or "right"');
      const open = a.open !== false;
      await vscode.commands.executeCommand(side === "left" ? (open ? "workbench.action.focusSideBar" : "workbench.action.closeSidebar")
        : (open ? "workbench.action.focusAuxiliaryBar" : "workbench.action.closeAuxiliaryBar"));
      return { side, open };
    });

    def("layout.panel", "layout", async (a) => {
      await vscode.commands.executeCommand(a.open === false ? "workbench.action.closePanel" : "workbench.action.focusPanel");
      return { open: a.open !== false };
    });

    def("decision.layout", "layout", async (a) => {
      if (!this.decision) throw err("the Decision panel is not available");
      const to = String(a.to || "");
      if (to === "tab") await this.decision.detach();
      else if (to === "window") await this.decision.detach({ float: true });
      else if (to === "dock") await this.decision.dock();
      else throw err('to must be "tab", "window" or "dock"');
      return { decision: to };
    });

    // A Corvin plugin's own window (CONCEPT-0152, ADR-2365): open it at a place it declared, focus it, close it. Only windows the console
    // lists for this tenant exist here; the host (surfaceHost.js) checks the place against the window's declaration.
    def("surface.open", "layout", async (a) => {
      // a console window (ADR-2370): opened like a click in the Windows list - a sensitive one only after the person allowed it
      const consolePanelId = consolePid(a.plugin);
      if (consolePanelId !== null) {
        if (!this.consoles) throw err("console windows are not available");
        const r = await this.consoles.openPanel(consolePanelId);
        return { plugin: a.plugin, opened: r.opened, look: r.look };
      }
      if (!this.surfaces) throw err("plugin windows are not available");
      const place = a.place == null ? undefined : str(a.place, "place", 20);
      return this.surfaces.open(str(a.plugin, "plugin", 80), place);
    });
    def("surface.focus", "layout", async (a) => {
      if (!this.surfaces) throw err("plugin windows are not available");
      return this.surfaces.focus(str(a.plugin, "plugin", 80));
    });
    def("surface.close", "layout", async (a) => {
      if (!this.surfaces) throw err("plugin windows are not available");
      return this.surfaces.close(str(a.plugin, "plugin", 80));
    });

    // Elements INSIDE a plugin window (ADR-2367): declared fields, buttons and tool elements only, through the host (surfaceHost.js),
    // which refuses frame windows, windows or elements their author excluded, closed windows and a stale `rev`. Every change is asked;
    // a window of a community plugin (every imported file) is asked every time, never "for this chat". The rating, the AI notice,
    // dialogs and the chat's input/send are not declared elements of any window, so no address reaches them.
    // a console window (ADR-2370) is addressed as console:<panel-id> and served by ConsolePanels; everything else by the plugin-window host
    const surfaces = (plugin) => {
      if (consolePid(plugin) !== null) { if (!this.consoles) throw err("console windows are not available"); return this.consoles; }
      if (!this.surfaces) throw err("plugin windows are not available");
      return this.surfaces;
    };
    const show = (v) => {
      const s = typeof v === "string" ? v : JSON.stringify(v);
      return s.length > MAX_PREVIEW_CHARS ? `${s.slice(0, MAX_PREVIEW_CHARS)}\n... and ${s.length - MAX_PREVIEW_CHARS} more characters that are not shown here` : s;
    };
    /** What the question calls the window: a console window (ADR-2370) or a plugin window. */
    const kindOf = (w) => (consolePid(w && w.plugin_id) !== null ? "console window" : "plugin window");
    const grantFor = (plan) => ({
      grantKey: `surface:${plan.w.plugin_id}`,
      noGrant: !["builtin", "vetted"].includes(plan.w.origin),       // community / imported: asked every time
      title: `CorvinOS wants to operate the window "${plan.w.title}"`,
    });
    def("surface.read", "read", async (a) => surfaces(a.plugin).controlRead(str(a.plugin, "plugin", 80)));

    // `asked` is the checked plan: a console window acts in exactly that window and page state (ADR-2370, review findings 3-4)
    def("surface.fill", "change", async (a, asked) => surfaces(a.plugin).control(a.plugin, "fill", { element: a.element, value: a.value, rev: a.rev }, { plan: asked }));
    T["surface.fill"].check = async (a) => {
      str(a.plugin, "plugin", 80); str(a.element, "element", 48); str(a.rev, "rev", 64);
      if (typeof a.value === "string" && HIDDEN_CHARS.test(a.value.replace(/[\t\r\n]/g, ""))) throw err("value must not contain invisible characters");
      const plan = await surfaces(a.plugin).controlPlan(a.plugin, "fill", a);
      const v = plan.el.input === "number" ? Number(a.value) : a.value;
      if (plan.el.input === "number" && !Number.isFinite(v)) throw err("the field takes a number");
      if (plan.el.input === "select" && !(plan.el.options || []).includes(v)) throw err(`the field takes one of: ${(plan.el.options || []).join(", ")}`);
      if (plan.el.input !== "number" && plan.el.input !== "select" && (typeof v !== "string" || v.length > plan.el.max_length)) throw err(`the field takes text of at most ${plan.el.max_length} characters`);
      // a sensitive field is asked EVERY time: "for this chat" never covers it (ADR-2369 decision 3; review 2026-12-21 finding 1)
      return { ...plan, grant: plan.el.sensitive ? { ...grantFor(plan), noGrant: true } : grantFor(plan) };
    };
    T["surface.fill"].describe = (a, c) => `Fill the field "${c.el.label}" in the ${kindOf(c.w)} "${c.w.title}" (${c.w.plugin_id}, ${c.w.origin || "community"}) with:\n\n${show(a.value)}`;

    // Pressing runs the window's action exactly as a click: a run is recorded and audited, a prompt lands in the chat box. More than
    // filling a field - so it is a danger action: asked every time, never for the chat, with every value it sends shown in the question.
    // An agent's press never takes the keyboard focus and never overwrites the person's draft in the chat box (review 2026-12-21
    // finding 2: a focused input holding Corvin's prompt would be sent by the person's next Enter, or by dictation's auto-send).
    def("surface.press", "danger", async (a, asked) => surfaces(a.plugin).control(a.plugin, "press", { action: a.action, rev: a.rev }, { quiet: true, plan: asked }));
    T["surface.press"].check = async (a) => {
      str(a.plugin, "plugin", 80); str(a.action, "action", 48); str(a.rev, "rev", 64);
      const plan = await surfaces(a.plugin).controlPlan(a.plugin, "press", a);
      const decl = plan.decl || ((plan.w.actions || []).find((x) => x.id === plan.el.action)) || {};      // a console window gives its own (ADR-2370)
      buttonBound(plan.el.action, plan.el.label, decl.label);            // the label the person sees counts too
      return { ...plan, decl, grant: { ...grantFor(plan), noGrant: true } };
    };
    T["surface.press"].describe = (a, c) => {
      const vals = (c.snap.elements || []).filter((e) => e.type === "field" || e.type === "tool").map((e) => {
        if (e.type === "tool") return `- ${e.label}: the ${e.tool} as it is now`;
        if (e.sensitive) return `- ${e.label}: (a sensitive field - its value is sent, not shown here)`;
        return `- ${e.label}: ${show(e.value == null ? "" : e.value)}`;
      });
      return `Press "${c.el.label}" in the ${kindOf(c.w)} "${c.w.title}" (${c.w.plugin_id}, ${c.w.origin || "community"}). The window's action runs as on a click, with:\n\n${vals.join("\n") || "(no values)"}`;
    };

    // A host tool's operation (T-0666): `get` reads; load/clear/undo change and are asked like a fill.
    def("surface.tool", "read", async (a) => surfaces(a.plugin).control(a.plugin, "tool", { element: a.element, op: a.op, args: a.args || {}, rev: a.rev }));
    T["surface.tool"].tierOf = (a) => (a && a.op === "get" ? "read" : "change");
    T["surface.tool"].check = async (a) => {
      str(a.plugin, "plugin", 80); str(a.element, "element", 48); str(a.op, "op", 20); str(a.rev, "rev", 64);
      if (a.args !== undefined && (typeof a.args !== "object" || Array.isArray(a.args) || JSON.stringify(a.args).length > 400_000)) throw err("args must be an object");
      if (a.op === "load") {
        const F = require("../lib/drawing-format.js");
        const r = F.validate(a.args && a.args.drawing);
        if (!r.ok) throw err(`the drawing is not a valid corvin.drawing: ${r.errors.slice(0, 3).join("; ")}`);
      }
      const plan = await surfaces(a.plugin).controlPlan(a.plugin, "tool", a);
      return { ...plan, grant: grantFor(plan) };
    };
    T["surface.tool"].describe = (a, c) => {
      const d = a.args && a.args.drawing;
      const what = a.op === "load" && d ? `load a drawing (${d.width}x${d.height}, ${(d.strokes || []).length} strokes) - it replaces what is drawn now`
        : a.op === "clear" ? "clear the drawing" : a.op === "undo" ? "undo the last stroke" : a.op;
      return `In the plugin window "${c.w.title}" (${c.w.plugin_id}, ${c.w.origin || "community"}), ${c.el.label}: ${what}`;
    };

    // The assistant's browser (the console's corvin-browser tool) shown live in an editor tab: it opens pages, reads, clicks and types there.
    def("browser.watch", "layout", async () => {
      if (!this.browser) throw err("the browser view is not available");
      return this.browser.open();
    });

    // `check` validates BEFORE the person is asked: a request that cannot run is refused, never put to a yes/no.
    const checkEdit = async (a) => {
      const uri = await this.resolve(a.path);
      const text = typeof a.text === "string" ? a.text : null;
      if (text === null || text.length > MAX_EDIT_CHARS) throw err(`text must be a string of at most ${MAX_EDIT_CHARS} characters`);
      const doc = await vscode.workspace.openTextDocument(uri);
      const s = int(a.startLine, "startLine"), e = int(a.endLine, "endLine");
      if (!s || !e || e < s || e > doc.lineCount) throw err(`startLine and endLine must be lines of the file (1 to ${doc.lineCount}), endLine >= startLine`);
      return { uri, text, doc, s, e, version: doc.version, always: SENSITIVE_FILE.test(this.rel(uri)) };
    };
    def("edit.replace", "change", async (a, asked) => {
      const { uri, text, doc, s, e, version } = await checkEdit(a);
      if (asked && asked.version !== version) throw err("the file changed while the question was open: read it again");     // the lines may have moved
      const range = new vscode.Range(new vscode.Position(s - 1, 0), doc.lineAt(e - 1).rangeIncludingLineBreak.end);
      const we = new vscode.WorkspaceEdit();
      we.replace(uri, range, text && !text.endsWith("\n") && e < doc.lineCount ? text + "\n" : text);
      const ok = await vscode.workspace.applyEdit(we);
      if (!ok) throw err("VS Code refused the edit");
      return { edited: this.rel(uri), startLine: s, endLine: e, saved: false };     // never saved by itself: the person sees the change and saves
    });
    T["edit.replace"].check = checkEdit;
    T["edit.replace"].describe = (a, c) => {
      const t = c.text, shown = t.slice(0, MAX_PREVIEW_CHARS), hidden = HIDDEN_CHARS.test(t.replace(/[\t\r\n]/g, ""));
      return `Replace lines ${c.s}-${c.e} of ${this.rel(c.uri)} with ${t ? `${t.length} characters` : "nothing (delete them)"}`
        + `${hidden ? "\nCAUTION: the new text contains invisible characters" : ""}${t ? `\n\n${shown}` : ""}`
        + `${t.length > shown.length ? `\n... and ${t.length - shown.length} more characters that are not shown here` : ""}`;
    };

    def("terminal.run", "danger", async (a) => {
      const cmd = str(a.command, "command", MAX_COMMAND_CHARS);
      const term = vscode.window.createTerminal({ name: "CorvinOS", cwd: this.folders()[0] });
      term.show(false);
      term.sendText(cmd, true);
      return { started: true, note: "the command runs in the terminal named CorvinOS; its output is not returned" };
    });
    T["terminal.run"].check = async (a) => {
      if (HIDDEN_CHARS.test(str(a.command, "command", MAX_COMMAND_CHARS))) throw err("command must be one line without control or invisible characters");
    };
    T["terminal.run"].describe = (a) => `Run in a terminal:\n\n${a.command}`;

    def("command.run", "danger", async (a) => {
      const id = a.id;       // checked below, before the question
      const result = await vscode.commands.executeCommand(id, ...(a.args || []));
      let json; try { json = JSON.stringify(result === undefined ? null : result); } catch { json = "null"; }
      return { ran: id, result: json.length > 20_000 ? null : JSON.parse(json) };
    });
    T["command.run"].check = async (a) => {
      const id = str(a.id, "id", 200);
      if (!/^[A-Za-z0-9_.\-]+$/.test(id)) throw err("id is not a command id");
      if (CHAT_COMMAND.test(id)) throw refuse("chat_send", "Corvin never sends to a chat or starts a turn itself (no self-tasking, ADR-2369)");
      if (FORBIDDEN_COMMAND.test(id)) throw refuse("forbidden_command", "that command is not available to the console");
      if (a.args !== undefined && (!Array.isArray(a.args) || JSON.stringify(a.args).length > MAX_ARG_JSON)) throw err(`args must be an array of at most ${MAX_ARG_JSON} characters as JSON`);
      if (a.args !== undefined && HIDDEN_CHARS.test(JSON.stringify(a.args))) throw err("args must not contain invisible characters");
    };
    T["command.run"].describe = (a) => `Run the VS Code command ${a.id} with ${JSON.stringify(a.args === undefined ? [] : a.args)}`;
    return T;
  }

  /**
   * One request from the console: `{id, action, args}` -> `{id, ok, result | error}`. Never throws. `alive()` says whether the socket that asked is
   * still open: an answer to a question whose asker is gone (the console already reported a failure) runs nothing.
   */
  /**
   * May this checked change run without a question (ADR-2369 Amendment 1)? Returns the level it needs ("fill" | "press") or null (asked).
   * Only for a turn written in THIS window (`origin`), only declared elements, never a sensitive field, never a file edit, a terminal or
   * a command; a press only in a builtin/vetted window and only for an action that provably does nothing beyond the window - a
   * `chat_prompt` (it fills the chat's input; the person sends) or one its author declared `safe: true`.
   */
  autonomyNeed(action, args, asked, origin) {
    if (!this.autonomy || origin !== "this_window" || !asked) return null;
    if (action === "surface.fill") return asked.el && !asked.el.sensitive ? "fill" : null;
    if (action === "surface.tool") return "fill";
    if (action === "surface.press") {
      const trusted = ["builtin", "vetted"].includes(asked.w && asked.w.origin);
      const harmless = asked.decl && (asked.decl.kind === "chat_prompt" || asked.decl.safe === true);
      return trusted && harmless ? "press" : null;
    }
    return null;
  }

  /** The bounds that hold before anything else, whatever the tier, the setting or the level (ADR-2369 decision 3). */
  preBound(action, args) {
    if (!String(action).startsWith("surface.")) return;
    const plugin = typeof args.plugin === "string" ? args.plugin : "";
    if (CHAT_TARGET.test(plugin)) throw refuse("chat_send", "Corvin never operates the chat itself - its input, its send button or its rating: the person sends (ADR-2369)");
    const consolePanelId = consolePid(plugin);
    if (consolePanelId !== null) {
      // ADR-2370: the console's chat is never a console window; a sensitive panel is never operated - refused before anything else.
      // Matched case-insensitively (CONSOLE_PREFIX, and here too) so "Console:chat"/"console:CHAT" cannot evade this the way a
      // differently-cased id would defeat a plain `=== "chat"` / `startsWith("chat/")` comparison.
      const pid = consolePanelId;
      if (/^chat(\/|$)/i.test(pid)) throw refuse("chat_send", "Corvin never operates the chat itself - the person sends (ADR-2369)");
      const entry = this.consoles && this.consoles.catalog.find((p) => p.id === pid);
      if (entry && entry.sensitive && action !== "surface.open") throw refuse("sensitive", `"${entry.title}" is a sensitive panel: Corvin never operates it (ADR-2370)`);
      if (action === "surface.press") buttonBound(args.action);
      return;
    }
    const w = this.surfaces && this.surfaces.windows && this.surfaces.windows.get(plugin);
    if (w && w.content && w.content.kind !== "spec" && w.content.kind !== "tool") throw refuse("frame", `a ${w.content.kind || "unknown"} window cannot be controlled (only declared spec and tool windows)`);
    if (action === "surface.press") buttonBound(args.action);
  }

  async handle(req, chatKey = "", { alive = () => true, origin = "other" } = {}) {
    const id = req && typeof req.id === "string" && req.id.length <= 64 ? req.id : "";
    let what = "";
    let target = "";
    let mode;                                                                       // asked | autonomous | refused | direct (ADR-2369)
    const line = (s) => JSON.stringify(String(s)).slice(1, -1).slice(0, 1500);       // one line per entry, whatever the request holds
    const done = (ok, body) => {
      // a window element action is logged by its ids only (target), never the question text with its values (review round 2, N1)
      const logged = String(req && req.action).startsWith("surface.") ? target : what;
      this.log(`${ok ? "ok  " : "FAIL"} ${line(req && req.action).slice(0, 60)}${mode && mode !== "direct" ? ` (${mode})` : ""}${logged ? ` [${line(logged)}]` : ""}${ok ? "" : ": " + line(body.error)}`);
      // what the breaker counts: a request that failed its checks before any question counts as an "error" too (review finding 7)
      const counted = mode || (ok ? null : "error");
      if (this.autonomy && counted && counted !== "direct") {
        this.autonomy.record(chatKey, { mode: counted, action: String(req && req.action).slice(0, 60), target, outcome: ok ? "ok" : body.bound || "fail" });
      }
      return { id, ok, ...(mode ? { mode } : {}), ...body };
    };
    try {
      if (!id) throw err("the request has no id");
      const action = req.action;
      const a = Object.hasOwn(this.table, action) ? this.table[action] : null;
      if (!a) throw err(`unknown action ${JSON.stringify(String(action).slice(0, 60))}`);
      const args = req.args && typeof req.args === "object" && !Array.isArray(req.args) ? req.args : {};
      if (typeof args.path === "string") target = args.path.slice(0, 300);
      else if (typeof args.plugin === "string") target = `${args.plugin.slice(0, 80)}${typeof args.element === "string" ? `/${args.element.slice(0, 48)}` : typeof args.action === "string" ? `/${args.action.slice(0, 48)}` : ""}`;
      else if (typeof args.id === "string") target = args.id.slice(0, 200);
      what = target;
      this.preBound(action, args);
      const ctl = this.mode();
      // an action may take its tier from its arguments (a tool's `get` reads, its `load` changes - ADR-2367)
      const tier = typeof a.tierOf === "function" ? a.tierOf(args) : a.tier;
      if (!this.allowed(tier, ctl)) throw err(ctl === "off" ? "IDE control is switched off (setting corvinos.ide.control)" : `${tier} actions need the setting corvinos.ide.control = "ask"`);
      if ((tier === "change" || tier === "danger") && !vscode.workspace.isTrusted) throw err("this workspace is not trusted");
      if (READS_FOLDER.has(action) && !vscode.workspace.isTrusted) throw err("this workspace is not trusted: files, file names and problems are not read in Restricted Mode");
      let asked;
      let busy = false;
      if (tier === "change" || tier === "danger") {
        this.inflight = (this.inflight || 0) + 1;            // changes between their check and their run (re-review finding C)
        busy = true;
      }
      try {
      if (tier === "change" || tier === "danger") {
        asked = await a.check(args);
        what = a.describe(args, asked);
        const need = asked && asked.always ? null : this.autonomyNeed(action, args, asked, origin);
        // never unasked while a question is open or another change is under way: a parallel fill could change what the person is
        // approving, or what an approved press sends (review findings 5 and C)
        const free = need && !this.asking && this.inflight === 1 ? this.autonomy.permits(chatKey, need) : { ok: false };
        if (free.ok) {
          mode = "autonomous";                          // not individually confirmed: the person armed this level for this chat
        } else {
          mode = "asked";
          if (this.asking) throw err("another question is still open in VS Code: wait for its answer");
          this.asking = true;
          const since = this.now();
          let yes; try { yes = await this.ask(asked && asked.always ? "danger" : tier, what, chatKey, (asked && asked.grant) || {}); } finally { this.asking = false; }
          if (!yes) throw err("the person declined");
          if (!alive() || this.now() - since > ANSWER_WITHIN_MS) throw err("the answer came too late: nothing was done");
        }
        if (!this.allowed(tier, this.mode()) || !vscode.workspace.isTrusted) throw err("IDE control was switched off while the question was open");
        if (mode === "autonomous" && !this.autonomy.armedFor(chatKey)) throw err("autonomous control ended before the action ran: nothing was done");
      } else {
        mode = "direct";
      }
      const result = await a.fn(args, asked);
      return done(true, { result });
      } finally {
        if (busy) this.inflight -= 1;
      }
    } catch (e) {
      if (e && e.bound) mode = "refused";
      return done(false, { error: e && e.ide ? e.message : `failed: ${e && e.message ? String(e.message).slice(0, 300) : "unknown error"}`, ...(e && e.bound ? { bound: e.bound } : {}) });
    }
  }
}

/** The question for change and danger: modal, names the exact action; a change may be granted for the rest of the chat, a danger never. */
function makeAsk(grants) {
  /**
   * `opts` (plugin-window elements, ADR-2367): `grantKey` - the grant is per window, so allowing a window's fields for the chat never
   * allows file edits and the other way round; `noGrant` - asked every time (community windows, every press); `title` - names the window.
   */
  return async (tier, text, chatKey, opts = {}) => {
    const key = opts.grantKey ? `${chatKey}::${opts.grantKey}` : chatKey;
    const grantable = tier === "change" && !opts.noGrant;
    if (grantable && grants.has(key)) return true;
    const once = "Allow once";
    const chat = "Allow for this chat";
    const buttons = grantable ? [once, chat] : [once];
    const title = opts.title || (tier === "change" ? "CorvinOS wants to change a file" : "CorvinOS wants to do this in your VS Code");
    const pick = await vscode.window.showWarningMessage(title, { modal: true, detail: text }, ...buttons);
    if (pick === chat && grantable) grants.add(key);
    return pick === once || pick === chat;
  };
}

module.exports = { IdeControl, makeAsk, VIEWS, FORBIDDEN_COMMAND, CHAT_COMMAND, CHAT_TARGET, ANSWER_WITHIN_MS };
