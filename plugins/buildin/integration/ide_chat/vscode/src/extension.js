// VS Code host for the CorvinOS chat: a relay between the shared webview and
// the local CorvinOS console. Chat logic, tools and models all stay on the server.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { AsyncLocalStorage } = require("async_hooks");
// the webview a relayed request is answered in (ChatController.relayFrom; the Task Manager panel, plugin ADR-0023)
const REPLY_TO = new AsyncLocalStorage();
const os = require("os");

/** An installer terminal starts in the home folder, never in the workspace VS Code would pick: cmd.exe and a shell look commands up in
 *  their current folder (cmd before PATH), and NoDefaultCurrentDirectoryInExePath turns that off for cmd. */
function installerWhere() {
  return { cwd: os.homedir(), env: { NoDefaultCurrentDirectoryInExePath: "1" } };
}
const { Recorder, detect, findFfmpeg } = require("./recorder");
const { Player, ffplayAvailable } = require("./player");
const { claudeStatus, installCommand: claudeInstallCommand, loginTerminal } = require("./claude");
const { saveName, uploadPaths, mimeFor, flatten, isSecretName, isSecretDir, isSecretPath, SECRET_LEFT_OUT, SECRET_FOLDER_LEFT_OUT, MAX_FILES, MAX_BYTES, SKIP_DIRS } = require("./attachments");
const { sourcesFromPaths, sourcesFromData } = require("./videosources");
const { TaskWatcher } = require("./tasks");
const { register: registerActiveTasks } = require("./activeTasks");
const { register: registerRunningView } = require("./runningView");
const { FileOpener, GIT_SCHEME, showDiff } = require("./openFile");
const { createConsoleProxy, externalUrl, pagePath } = require("./console-proxy");
const { TurnWatch, maybeAskForReview, SETTING: REVIEW_SETTING } = require("./review");
const { KbNav, locateKbFile } = require("./kbnav");
const { LineAnchors } = require("./lineanchors");
const { DecisionViewProvider, PANEL_TYPE: DECISION_PANEL_TYPE } = require("./decisionView");
const { SettingsPanelProvider, PANEL_TYPE: SETTINGS_PANEL_TYPE, HIDDEN_FROM_WINDOWS } = require("./settingsView");
const { VoiceSummaryViewProvider } = require("./voiceSummaryView");
const { SurfaceHost, SLOTS: SURFACE_SLOTS } = require("./surfaceHost");
const { SideChatController } = require("./sideChat");
const { register: registerWindows } = require("./windowsTree");
const { VoiceCall } = require("./voiceCall");
const { ConsolePanels, PANEL_TYPE: CONSOLE_PAGE_TYPE } = require("./consolePanels");
const { openIn, intoOwnWindow, intoMainWindow, redock, focusMain, detachable, track, placeOfPanel, dockColumn, onPlacesChange } = require("./ownWindow");
const { WorkbenchPanel, PANEL_TYPE: WORKBENCH_PANEL_TYPE } = require("./workbenchPanel");
const { Layout } = require("./layout");
const { VoiceSummaryLens } = require("./voiceSummaryLens");
const { VoiceSummaryEngine } = require("./voiceSummaryEngine");
const { VoiceSummaryPopup, ClipTransport, ACTION: VOICE_POPUP_ACTION } = require("./voiceSummaryPopup");
const { IdeControl, makeAsk } = require("./ideactions");
const { wireAutonomy } = require("./autonomyUi");
const { BrowserView } = require("./browserview");
const Entry = require("./entrypoints");
const DocLink = require("./doclink");
const { startVersionSync } = require("./versionSync");
const { SelfUpdater, marketplaceVersion, EXTENSION_ID } = require("./selfUpdate");
const { runClaudeFallback } = require("./claudeFallback");
const KbRefs = require("../lib/kb-refs.js");

let clientModule;
let setupModule;
const loadClient = () => (clientModule ??= import("../lib/corvin-client.mjs"));
const loadSetup = () => (setupModule ??= import("../lib/setup.mjs"));
let voiceCheckModule;
const loadVoiceCheck = () => (voiceCheckModule ??= import("../lib/voice-check.mjs"));
let readyModule;
const loadReady = () => (readyModule ??= import("../lib/console-ready.mjs"));
// Where this host runs the installer: the setup card and the shared install texts name it.
const INSTALL_PLACE = "terminal";
const ELSEWHERE = "The chat is open in another place.";
const REPAIR_NO_CHECKOUT = "Repair runs the installer in the install folder (setting corvinos.install.directory), and that folder holds no CorvinOS download. Nothing was changed.";
let diffModule;
const loadDiff = () => (diffModule ??= import("../lib/diffmodel.mjs"));
const BEFORE_SCHEME = "corvinos-before";
// The "before" side of an opened diff: virtual, read-only documents the host fills (a few at a time; the oldest is dropped).
const beforeDocs = new Map();
let beforeSeq = 0;

const SID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const KEY_SID = "corvinos.sid";
const KEY_VOICE_OUT = "corvinos.voiceOut";
const KEY_FFMPEG = "corvinos.consoleFfmpeg";       // where the console keeps its own ffmpeg: the recorder of a computer that has none on PATH
const VIDEO_SAVE_BYTES = 1024 * 1024 * 1024;
/** The console's CorvinTV page, at one video when its id is a real one. */
const videoPage = (jobId) => `/console/app/video-producer${/^job_[0-9a-f]{8}$/.test(jobId) ? `?job=${jobId}` : ""}`;
const KEY_GREETED = "corvinos.voiceGreeted";
// Spoken once, after the first connection of a new installation. In the language of the MACHINE (not of VS Code's UI).
const GREETING = {
  de: "Corvin ist bereit. Drücke die Leertaste, um zu sprechen, und noch einmal, um zu pausieren. Mit Enter sendest du ab.",
  en: "Corvin is ready. Press the space bar to speak, and press it again to pause. Press Enter to send.",
};
const KEY_CONTEXT = "corvinos.includeContext";
// A new chat has no title on purpose: the console names it from the first question (like its own chats), so the sidebar shows the topic, not one fixed name.
// Said before anything is registered: the knowledge base needs docs/ for itself (the scaffold never mixes with a person's own files).
const DOCS_OCCUPIED = "This folder already has its own docs/ folder with files in it. Corvin keeps a project's knowledge base in docs/ and never mixes it with your files. Move your docs folder to documentation/ (nothing is deleted or overwritten), then the project can be set up.";
// Where a person's own docs/ goes when Corvin needs docs/ for the knowledge base: the first of these that does not exist yet.
const DOCS_TARGETS = ["documentation", "project-docs", "docs-original"];
// The console keeps at most this many chats per tenant and deletes the oldest one, for good, when a
// new one is created at the limit (chat_runtime._MAX_SESSIONS_PER_TENANT). The plugin never lets
// that happen silently.
const CHAT_CAP = 50;
// A chat is created without asking only below this count, so several IDE windows starting at the
// same moment cannot reach the limit together (the console has no atomic "create if there is room").
const AUTO_CREATE_BELOW = CHAT_CAP - 5;

const NOT_CONNECTED = "CorvinOS is not connected: the console did not answer. Open the CorvinOS chat to start or retry it, then run the command again.";

/** A path as the path of a URI: a Windows path `C:\\x\\y` becomes `/C:/x/y` (a remote Windows folder's uri.path is `/c:/x`). */
function toUriPath(p) {
  const s = String(p).replace(/\\/g, "/");
  return /^[A-Za-z]:\//.test(s) ? `/${s}` : s;
}
/** True when URI path `p` lies inside the folder's URI path; a drive letter compares without case, ".." never passes. */
function uriPathInside(folderPath, p) {
  const norm = (x) => String(x).replace(/^\/([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}:`);
  const f = norm(folderPath).replace(/\/$/, "");
  const q = norm(p);
  return q.startsWith(`${f}/`) && !q.split("/").includes("..");
}

const byActivity = (list) => [...list].sort((a, b) => (b.last_active_at ?? 0) - (a.last_active_at ?? 0));

function cfg() { return vscode.workspace.getConfiguration("corvinos"); }

/**
 * The `cmd.exe /d /c "..."` command line `Win32_Process.Create` runs to start `serve args... > logPath 2>&1` (Windows only). Every
 * token is wrapped in its own quotes and the whole thing in one more pair; cmd.exe's own `/C` quoting rule only strips a SINGLE
 * outer pair when the tail holds more than two quote characters (ours always does), which is exactly what makes a quoted path with
 * spaces in it (a common case: `C:\Users\<first last>\...`) survive intact. Pure and exported for tests - no real cmd.exe can run here.
 */
function winStartCmdline(serve, args, logPath) {
  const q = (v) => `"${String(v).replace(/"/g, "")}"`;
  // PYTHONUTF8=1 as the installer's own launcher sets it (install.ps1 New-HiddenConsoleAction): without it a console the IDE starts reads
  // UTF-8 stores in the ANSI code page (cp1252 on a German Windows) - a console started here and one started at logon must be the same.
  return `cmd.exe /d /c "set "PYTHONUTF8=1" && ${q(serve)} ${args.map(q).join(" ")} > ${q(logPath)} 2>&1"`;
}

/**
 * Runs a program to its end without holding up the editor (spawnSync froze every extension, up to 45 s). Never rejects. Resolves
 * { status, stdout, stderr, error } - `error` the spawn error's code ("ENOENT": the program is not installed).
 */
const runToEnd = (file, args, opts) => new Promise((resolve) => {
  try {
    require("child_process").execFile(file, args, { windowsHide: true, maxBuffer: 1024 * 1024, ...opts }, (e, stdout, stderr) => resolve({
      status: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout: String(stdout || ""), stderr: String(stderr || ""),
      error: e && typeof e.code === "string" ? e.code : "",
    }));
  } catch (e) { resolve({ status: 1, stdout: "", stderr: String(e && e.message || e), error: (e && e.code) || "" }); }
});

/** The installation this window uses (setup.mjs findInstallations: the setting, else the one the installed corvinos-serve runs, ...). */
function installationOf(setup) {
  return setup.findInstallations({ configured: String(cfg().get("install.directory") || "").trim() });
}

/**
 * The corvinos-serve the IDE starts: the first on PATH and in the installers' bin folder (setupState, as always - the installers put their
 * shim there), and only when there is none the installation's own .venv one (setup.mjs serveFor).
 */
function serveOf(setup) {
  return setup.setupState().serve || setup.serveFor(installationOf(setup));
}

/**
 * The autostart task install.ps1 registered for this installation and `port` (Windows): its name, or "" when there is none. The task's
 * hidden launcher (<CORVIN_HOME>\bin\<task>.vbs, UTF-16) names the port the console serves; a task for another port is not used.
 */
function winRegisteredTask(installDir, port, env = process.env) {
  const homes = [env.CORVIN_HOME, installDir ? path.join(installDir, ".corvin") : ""].filter(Boolean);
  const names = ["CorvinOS-AutoRestart", env.USERNAME ? `CorvinOS-AutoRestart-${env.USERNAME}` : ""].filter(Boolean);
  for (const h of homes) for (const n of names) {
    try {
      const buf = fs.readFileSync(path.join(h, "bin", `${n}.vbs`));
      const text = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString("utf16le") : buf.toString("utf8");
      const m = /--port (\d+)/.exec(text);
      if (m && Number(m[1]) === Number(port)) return n;
    } catch { /* no launcher here */ }
  }
  return "";
}

/** True when this IDE runs with administrator rights (Windows: a high-integrity token; elsewhere root). Null when it cannot be told. */
async function isElevated(platform = process.platform) {
  if (platform !== "win32") return typeof process.getuid === "function" ? process.getuid() === 0 : null;
  const r = await runToEnd("whoami", ["/groups"], { timeout: 15_000 });
  if (r.status !== 0) return null;
  return /S-1-16-12288|S-1-16-16384/.test(r.stdout);
}

/**
 * Starts the service the installer registered (systemd / launchd), when there is one. A corvinos-serve beside it would
 * keep the port: after an update the service could not bind and the old code would go on answering.
 */
async function startRegisteredService(port, runDone, platform = process.platform, home = os.homedir()) {
  if (port !== 8765) return false;                      // the registered service always serves the default port
  const run = async (file, args) => (await runDone(file, args, { timeout: 30_000 })).status === 0;
  try {
    if (platform === "linux" && fs.existsSync(path.join(home, ".config", "systemd", "user", "corvin-webui.service"))) {
      await run("systemctl", ["--user", "reset-failed", "corvin-webui.service"]);
      return await run("systemctl", ["--user", "start", "corvin-webui.service"]);
    }
    if (platform === "darwin" && fs.existsSync(path.join(home, "Library", "LaunchAgents", "com.corvin.webui.plist"))) {
      return await run("launchctl", ["kickstart", `gui/${process.getuid()}/com.corvin.webui`]);
    }
  } catch { /* no service manager: corvinos-serve starts it */ }
  return false;
}

/** Where a decision, concept or task referenced from code is shown (plugin ADR-0017): the dockable panel (default), the chat's own
 *  reader, or the raw file as before. Anything unrecognised falls back to "panel" rather than silently landing on "file". */
function decisionTarget() {
  const t = cfg().get("decisionView");
  return t === "chat" || t === "file" ? t : "panel";
}

/**
 * The automatic setup (docs/ADR-0011): `corvinos.install.auto`, default on. An explicit `corvinos.autoInstall: false` (the setting before
 * 0.6.3) still turns it off while the new one is not set in the user settings.
 */
function autoSetupEnabled() {
  const c = cfg();
  const own = typeof c.inspect === "function" ? c.inspect("install.auto") : null;
  if (own && typeof own.globalValue === "boolean") return own.globalValue;
  if (c.get("autoInstall") === false) return false;
  return c.get("install.auto") !== false;
}

function voiceLang() {
  const set = String(cfg().get("voice.language") || "").trim();
  const lang = set || vscode.env.language || "en";
  return lang.split("-")[0].toLowerCase();
}

/** Where CorvinOS was installed, when the person chose a folder (the default places are searched anyway). */
function installRoots() {
  const set = String(cfg().get("install.directory") || "").trim();
  return set ? [set] : [];
}

/** Speech INPUT: only what the person set. Otherwise the speech recognition hears the language itself - forcing
    VS Code's UI language here turned German speech into English text. */
function speechInputLang() {
  return String(cfg().get("voice.language") || "").trim().split("-")[0].toLowerCase() || undefined;
}

/** Empty string ("" = the dropdown's "Auto-detect" choice) when nothing explicit is configured, else the chosen
 * code - the one place that tells "the person picked a language" apart from "use whatever the text/audio implies". */
function configuredVoiceLang() {
  return String(cfg().get("voice.language") || "").trim().split("-")[0].toLowerCase();
}

function machineLang() {
  const set = String(cfg().get("voice.language") || "").trim();
  return (set || Intl.DateTimeFormat().resolvedOptions().locale || vscode.env.language || "en").split("-")[0].toLowerCase();
}

/** Last selected line; a selection ending at column 0 does not include that line. */
function lastLine(sel) {
  return sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line - 1 : sel.end.line;
}

/** Corvin's own source checkout: its docs/ belongs to the code, CI and the build, so it is never moved and the folder is never made a project. */
function isCorvinSource(dir) {
  try {
    const isDir = (...p) => fs.statSync(path.join(dir, ...p)).isDirectory();
    return fs.statSync(path.join(dir, "CLAUDE.md")).isFile() && isDir("core", "console", "corvin_console") && isDir("corvin_operator");
  } catch {
    return false;
  }
}

function editorContext() {
  const ed = vscode.window.activeTextEditor;
  if (!ed) return {};
  // In Restricted Mode only the user's explicit selection goes along: names of files from an
  // untrusted repository are not sent automatically.
  if (!vscode.workspace.isTrusted) {
    const sel = ed.selection;
    const text = sel && !sel.isEmpty ? ed.document.getText(sel) : "";
    return text ? { selection: text, language: ed.document.languageId } : {};
  }
  const doc = ed.document;
  const sel = ed.selection;
  const text = sel && !sel.isEmpty ? doc.getText(sel) : "";
  const openFiles = [];
  for (const g of vscode.window.tabGroups.all) {
    for (const t of g.tabs) {
      const uri = t.input && t.input.uri;
      if (uri) openFiles.push(vscode.workspace.asRelativePath(uri));
    }
  }
  return {
    file: doc.isUntitled ? "untitled" : vscode.workspace.asRelativePath(doc.uri),
    language: doc.languageId,
    selection: text || undefined,
    selectionRange: text ? `lines ${sel.start.line + 1}-${lastLine(sel) + 1}` : undefined,
    openFiles: [...new Set(openFiles)],
  };
}

/** What the view needs to explain a refused attach: the project's id, state and its own reason (strings only, capped). */
function projectFacts(p) {
  if (!p || typeof p !== "object") return undefined;
  const s = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  return { id: s(p.id, 28), title: s(p.title, 120), state: s(p.state, 40), reason: s(p.reason, 400) || s(p.state_reason, 400), stale: p.stale === true };
}

// Session status registry (operator request 2026-12-23): a quick-glance green/amber/red dot per
// chat session, independent of which controller happens to be displaying it right now - shown in
// the chat-switcher dropdown and, for a session open as its own editor tab, on the tab's icon.
// "busy" while a turn is streaming, "error" right after the last turn ended in one, "idle"
// otherwise. Only sessions THIS VS Code window has actually talked to are tracked - there is no
// live information about a session nobody here has open, and this never fabricates one.
const sidStatus = new Map(); // sid -> "idle" | "busy" | "error"
const liveControllers = new Set(); // every ChatController/ChatWindowController instance alive now

function statusIconUri(status) {
  const color = status === "busy" ? "#d29922" : status === "error" ? "#f75464" : "#3fb950";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6" fill="${color}"/></svg>`;
  return vscode.Uri.parse(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
}

function setSidStatus(sid, status) {
  if (!sid || sidStatus.get(sid) === status) return;
  sidStatus.set(sid, status);
  for (const c of liveControllers) {
    if (c.sid === sid && c.panel) { try { c.panel.iconPath = statusIconUri(status); } catch { /* panel gone */ } }
    try { c.postState(); } catch { /* no live surface right now */ }
  }
}

class ChatController {
  constructor(context) {
    this.context = context;
    this.view = null;
    this.client = null;
    this.conn = null;
    this.sid = null;
    this.sessions = [];
    this.connState = "connecting";
    this.consoleUi = null;           // what the last check of the console's web interface found (console-ready.mjs facts); null = not asked yet
    this._uiPoll = null;
    this.recorder = new Recorder();
    this.player = new Player();
    this.transcribing = false;
    this.speaking = false;
    this.voiceIn = true;
    // Which caller's in-flight recording this.recorder is currently holding, as the exact `post`/`poster`
    // function that call started it with - never a generic "main"/"standalone" label, so two different
    // standalone callers (the Voice Summary quickpick and the side chat both go through
    // standaloneStartRecording/standaloneStopRecording) are told apart too. null: nobody's.
    this._recorderOwner = null;
    this.consoleFfmpeg = context.globalState.get(KEY_FFMPEG, "");
    this.pendingPrefill = null;
    this._ctxTimer = null;
    this._gen = 0;
    this.setup = null;
    this.setupBusy = null;
    this.setupRun = null;           // the run the onboarding view shows: { startedAt, auto, terminal, platform, target }
    this.setupProgress = null;      // { checkout, serve, consoleUp }: file facts, refreshed while a setup runs
    this._installTerm = null;
    this._poll = null;
    this.panel = null;              // the editor-tab surface, when open
    this.surfaces = new Set();      // every webview that exists: the left view, the right view, the editor tab
    this.extraSurfaces = new Set(); // webviews of the chat page that are not the chat (the Task Manager panel): they get the state, never the chat
    // Task state of every chat (the open chat fast, the others slowly), read while a surface is visible.
    this.tasks = new TaskWatcher({
      getClient: () => this.client,
      getSid: () => this.sid,
      getSids: () => this.sessions.map((x) => x.sid),
      post: (m) => this.post(m),
      isActive: () => !!this.view && this.view.visible !== false,
    });
    liveControllers.add(this);
  }

  // The voice summary is the product's signature: on from the first start, switchable by the person.
  get voiceOut() {
    const chosen = this.context.globalState.get(KEY_VOICE_OUT);
    return typeof chosen === "boolean" ? chosen : cfg().get("voice.summary") !== false;
  }
  get includeContext() { return this.context.globalState.get(KEY_CONTEXT, true); }

  /** To the live view; with no view, a word for the person (info, error) is shown as a notification instead of being lost. */
  post(msg) {
    // a request relayed from a window of its own (the Task Manager panel, ADR-0023) is answered there, not in the chat
    const replyTo = REPLY_TO.getStore();
    if (replyTo) { replyTo.postMessage(msg); return; }
    if (this.view) { this.view.webview.postMessage(msg); return; }
    if (msg && msg.type === "transcript" && msg.text) { this._undelivered = msg; return; }      // the chat is between two places: kept for the next view
    if (msg && typeof msg.message === "string" && msg.message) {
      if (msg.type === "info") vscode.window.showInformationMessage(msg.message);
      else if (msg.type === "error") vscode.window.showErrorMessage(msg.message);
    }
  }

  /** Tells the side chat (T-0654) which main chat is open and whether it is answering - in-process, nothing over the network. */
  publishMain() {
    if (!this.sideChat) return;
    const s = this.sid ? (this.sessions || []).find((x) => x.sid === this.sid) : null;
    this.sideChat.setMain(this.sid ? { sid: this.sid, title: s ? s.title : "", running: !!this.conn?.busy } : null);
  }

  /**
   * Runs one request of a window of its own (workbenchPanel.js) through this controller's handlers, every reply going to `webview`.
   * The reply target travels with the async context of THIS request only; the caller relays a whitelist that never opens a connection
   * (a socket opened inside would carry the context into its events).
   */
  relayFrom(webview, m) {
    return REPLY_TO.run(webview, () => this.onMessage(m));
  }

  postState(extra = {}) {
    this.publishMain();
    const msg = this.statePayload(extra);
    this.post(msg);
    for (const w of this.extraSurfaces || []) { try { w.postMessage(msg); } catch { /* closed */ } }
  }

  statePayload(extra = {}) {
    return ({
      type: "state",
      conn: this.connState,
      sid: this.sid,
      // status (operator request 2026-12-23): a quick-glance dot in the chat switcher - "idle" for any
      // session this window has not seen a turn transition for, never fabricated as busy/error.
      sessions: this.sessions.map((s) => ({ sid: s.sid, title: s.title, turn_count: s.turn_count, status: sidStatus.get(s.sid) || "idle" })),
      recording: this.recorder.active,
      transcribing: this.transcribing,
      voiceOut: this.voiceOut,
      voiceIn: this.voiceIn,
      includeContext: this.includeContext,
      voiceClaims: true,                   // speak() passes `origin`, so the view may ask for a turn it only watched
      speakDone: true,                     // every summary that brings no audio is released with speakDone (the view needs no text fallback)
      consoleUrl: String(cfg().get("consoleUrl") || ""),
      consoleUi: this.consoleUi,
      // the onboarding view: what the card offers, what runs now (since when, where) and how far the setup has come
      setup: this.setupShown() ? { ...this.setup, diagnostics: true, autoInstall: autoSetupEnabled(), autoPending: this._autoStartPending === true || this._autoBusy === true, busy: this.setupBusy,
        ...(this.setupRun ? { terminal: this.setupRun.terminal, platform: this.setupRun.platform, repair: !!this.setupRun.repair } : {}),   // a failed run still names its terminal
        ...(this.setupBusy ? this.setupRun : {}), progress: this.setupProgress ?? {} } : null,
      ...extra,
    });
  }

  resolveWebviewView(view) {
    this.adopt(view);
  }

  /**
   * Whether the view gets the setup facts: offline, while a start / install / repair runs (a repair runs while the console still answers its
   * API, so the chat may be connected), and after a repair run while the web interface is still missing (its result is said there).
   */
  repairRunning() {
    return this.setupBusy === "installing" && !!(this.setupRun && this.setupRun.repair);
  }

  setupShown() {
    if (this.connState === "offline" || this.setupBusy) return true;
    return !!(this.setupRun && this.setupRun.repair && this.consoleUi && this.consoleUi.state === "ui_unavailable");
  }

  /**
   * One webview of the chat: the left view, the right view or an editor tab. Only one is live at a time. The one the person opens
   * (its `ready`) or comes back to takes over; the others show where the chat went, so there is never a second, silent connection.
   */
  adopt(surface) {
    this.surfaces.add(surface);
    surface.webview.options = { enableScripts: true, localResourceRoots: [] };
    const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
    const tpl = fs.readFileSync(path.join(this.context.extensionPath, "media", "chat.html"), "utf8");
    surface.webview.html = tpl.split("{{NONCE}}").join(nonce).split("{{THEME_CSS}}").join("");
    surface.webview.onDidReceiveMessage((m) => {
      if (surface !== this.view) {
        // a view that is not live waits for nothing: it hears at once that the chat is elsewhere
        if (m?.type === "api") surface.webview.postMessage({ type: "apiResult", id: String(m.id).slice(0, 20), ok: false, error: { message: ELSEWHERE } });
        if (m?.type === "videoMedia") surface.webview.postMessage({ type: "videoResult", id: String(m.id).slice(0, 20), ok: false, error: ELSEWHERE });
        if (m?.type !== "ready" && m?.type !== "useHere") return;   // a surface that is not live only counts when it (re)loads or is asked for
        this.takeOver(surface);
        if (m.type === "useHere") { this.init().catch((e) => this.post({ type: "error", message: e.message })); return; }
      }
      this.onMessage(m).catch((e) => this.post({ type: "error", message: e.message }));
    });
    const onVisible = surface.onDidChangeVisibility ?? surface.onDidChangeViewState;
    onVisible.call(surface, () => {
      if (surface.visible && surface !== this.view) {
        this.takeOver(surface);
        this.init().catch((e) => this.post({ type: "error", message: e.message }));
      }
    });
    surface.onDidDispose(() => {
      this.surfaces.delete(surface);
      if (surface === this.panel) {
        this.panel = null;
        if (this._full) {
          this._full = false;
          for (const s of this.surfaces) s.webview.postMessage({ type: "fullscreen", on: false });
        }
      }
      if (surface !== this.view) return;
      this.view = null;
      this.dropConnection();
      this.player.stop();
      this.tasks.stop();
      // the chat moves to another surface the person can see; what they are saying goes with it
      const next = [...this.surfaces].find((x) => x.visible);
      if (!next && !this._moving) this.recorder.dispose();
      if (next) {
        this.takeOver(next);
        this.init().catch(() => {});
      }
    });
    if (!this.view) {
      this.view = surface;
      this.tasks.start();           // the first surface is live without a takeover; its chat's tasks are read from the start
    }
  }

  /** The video the person took into or out of full screen goes on in the view that is live now. */
  restoreTv() {
    if (!this._tv || !this.view) return;
    this.post({ type: "tvRestore", ...this._tv, expanded: !!this._full });
    this._tv = null;
  }

  /** A change of place on purpose: a view that closes on the way does not end the recording. */
  async moving(fn) {
    this._moving = (this._moving || 0) + 1;
    try { return await fn(); } finally {
      this._moving--;
      if (!this._moving && !this.view) this.recorder.dispose();      // nobody took over
    }
  }

  takeOver(surface) {
    const prev = this.view;
    this.view = surface;
    if (prev && prev !== surface && this.surfaces.has(prev)) prev.webview.postMessage({ type: "moved" });
    surface.webview.postMessage({ type: "active" });
    if (this._undelivered) { const t = this._undelivered; this._undelivered = null; this.post({ ...t, autoSend: false }); }
    this.tasks.start();
  }

  /** The chat as an editor tab beside the current one (it can be dragged anywhere, also to the right). */
  openInEditor() {
    if (this.panel) {
      this.panel.reveal(this.panel.viewColumn, false);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "corvinos.chatEditor", "CorvinOS Chat",
      { viewColumn: dockColumn(), preserveFocus: false },     // the CorvinOS block of the main window (ADR-0025)
      { enableScripts: true, retainContextWhenHidden: true });
    panel.iconPath = vscode.Uri.file(path.join(this.context.extensionPath, "media", "icon.png"));
    this.panel = panel;
    this.adopt(panel);
  }

  /** Shows the chat where the person wants it: the right side bar (the default), the left one or an editor tab. */
  async showChat(where) {
    const place = where || cfg().get("chat.location") || "left";
    if (place === "editor") {
      this.openInEditor();
      return;
    }
    const type = place === "left" ? "corvinos.chat" : "corvinos.chatRight";
    // each view exists only with its choice (ADR-0036: the chat is in ONE place - with the Windows menu by default, or on the right)
    const changed = (cfg().get("chat.location") || "left") !== place;
    if (changed) await cfg().update("chat.location", place, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand(`${type}.focus`);
    if (changed || type === "corvinos.chat") {
      // VS Code adds the view a moment after the setting changed, and a focus before that does nothing
      for (let i = 0; i < 10 && ![...this.surfaces].some((s) => s.viewType === type); i++) {
        await new Promise((r) => setTimeout(r, 100));
        await vscode.commands.executeCommand(`${type}.focus`);
      }
    }
    // A side bar that was already showing changes no visibility, so nothing else would move the chat there: the asked-for place takes it over.
    const surface = [...this.surfaces].find((s) => s.viewType === type);
    if (surface && surface !== this.view) {
      this.takeOver(surface);
      this.init().catch((e) => this.post({ type: "error", message: e.message }));
    }
  }

  /**
   * VS Code remembers a hidden view for good, and the chat is shown on the right only once (showRightOnce): a chat hidden at some point leaves
   * the right bar with the Decision panel alone, and nothing brings the chat back. So when the chat is meant to be on the right and no chat
   * surface is visible, it is shown again (without taking the keyboard) - at startup and whenever the Decision panel opens that bar.
   * Setting `corvinos.chat.revealOnStart` (default on) turns it off. Returns whether it asked VS Code to show the chat.
   */
  async revealRightIfMissing(delayMs = 0) {
    const view = chatViewOf();
    if (!view || cfg().get("chat.revealOnStart") === false) return false;
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));      // a view that is visible resolves within moments of startup
    if ([...this.surfaces].some((s) => s.visible)) return false;
    await vscode.commands.executeCommand(`${view}.open`, { preserveFocus: true });
    return true;
  }

  /** Closes the live connection on purpose; a newer init/openChat makes older ones stop. */
  dropConnection() {
    if (this.call && this.call.sid === this.sid) this.call.stop();      // the call belongs to the chat that goes
    const c = this.conn;
    this.conn = null;
    this._turnId = null;
    // nobody listens to the chat that is left any more: a "busy" would never be taken back, and it holds up both updates
    if (this.sid && sidStatus.get(this.sid) === "busy") setSidStatus(this.sid, "idle");
    c?.close();
    return ++this._gen;
  }

  /** Resolves once a chat is connected (or immediately when one already is); false after `ms`, or sooner when the console is offline. */
  whenReady(ms = 15000) {
    if (this.conn?.connected) return Promise.resolve(true);
    return new Promise((resolve) => {
      const t0 = Date.now();
      // offline for a moment (not just the state before an init that is starting): the setup card is showing, nothing will connect by itself
      const offline = () => this.connState === "offline" && Date.now() - t0 > 1500;
      const tick = () => (this.conn?.connected ? resolve(true) : Date.now() - t0 > ms || offline() ? resolve(false) : setTimeout(tick, 100));
      tick();
    });
  }

  /**
   * One init at a time: a second call while one runs (a surface's `ready` and its visibility event) shares it. An init whose connection was
   * dropped meanwhile (the surface that owned the chat closed: full screen switched off, a tab closed) is stale - it returns without connecting -
   * so it is never shared: the next caller gets a fresh one. Sharing it left the chat at "Connecting..." for good.
   */
  init() {
    if (this._initP && this._initGen === this._gen) return this._initP;
    const p = this._init().finally(() => { if (this._initP === p) this._initP = null; });
    this._initP = p;
    return p;
  }

  /**
   * A console that predates this extension still works, but it cannot read the language of an answer (the voice then follows what the extension
   * guesses) and names no project holder; the voices of the newest console also sound right for every language. Said ONCE per extension
   * version, with what to do: a console updates itself a minute after it starts (README), so a restart is the whole step.
   */
  async noteConsoleAge(client) {
    const features = await client.consoleFeatures();
    if (features.has("voice.tts.lang_auto")) return;
    const KEY = "corvinos.oldConsoleNoticeFor";
    const { version } = require("../package.json");
    if (this.context.globalState.get(KEY) === version) return;
    await this.context.globalState.update(KEY, version);
    vscode.window.showInformationMessage(
      "The CorvinOS console on this computer is older than this extension. It works, but answers may be spoken with the wrong accent and a project folder may not be recognised. "
      + "Restart CorvinOS: it updates itself a minute after it starts (or run \"sh update.sh\" in your CorvinOS folder), then reload this window.",
    ).then(undefined, () => {});
  }

  async _init() {
    const gen = this.dropConnection();
    this._initGen = gen;
    this.connState = "connecting";
    this.consoleUi = null;                 // "ready" is said only after the web interface was asked for again
    this.postState();
    const { CorvinClient } = await loadClient();
    try {
      const client = new CorvinClient({ baseUrl: cfg().get("consoleUrl") });
      // The same console keeps the same login: what belongs to it (the assistant's open browser) would be out of reach with a new one. A login
      // that ran out is renewed by the first request.
      const old = this.client;
      if (old && old.cookie && old.csrf && old.baseUrl === client.baseUrl) Object.assign(client, { cookie: old.cookie, csrf: old.csrf, tenant: old.tenant });
      else await client.login();
      const sessions = await client.listSessions();
      if (gen !== this._gen) return;
      this.client = client;
      this.noteConsoleAge(client).catch(() => {});
      this.project = null;              // a new console knows nothing of the old one's project or attachments
      this._attachedKey = null;
      this.sessions = sessions;
      this.tasks.reset();
    } catch (e) {
      if (gen !== this._gen) return;
      await this.goOffline(e);
      return;
    }
    // A repair run goes on while the chat connects (its console answered its API all along): it ends when the web interface serves
    // (waitForConsole) or the installer ends, not here.
    if (!this.repairRunning()) {
      this.setupBusy = null;
      clearInterval(this._poll);
      this._poll = null;
    }
    const remembered = this.rememberedSid();
    let sid = this.sessions.some((s) => s.sid === remembered) ? remembered : null;
    try {
      if (!sid && this.chatCount() >= AUTO_CREATE_BELOW) {
        // A new chat would delete the oldest one at the limit. A main chat then opens the most recent one instead. A new chat
        // WINDOW asked for an empty chat: it is created, and only at the limit the person confirms the deletion (or gets the recent one).
        if (this.reusesRecentWhenFull() || !(await this.confirmRoomForNewChat())) {
          sid = byActivity(this.sessions)[0].sid;
          this.post({ type: "info", message: `Opened your most recent chat. The console holds at most ${CHAT_CAP} chats; use New to start another.` });
        }
      }
      if (!sid) {
        const created = await this.createChat();
        if (gen !== this._gen) return;
        sid = created.sid;
      }
      await this.openChat(sid, gen);
    } catch (e) {
      // The console answered the login but the chat could not be created or opened (an HTTP error, an unreadable answer): a terminal
      // state that looks again by itself, never a chat left at "Connecting..." for good.
      if (gen === this._gen) {
        this.post({ type: "error", message: e.message });
        this.dropConnection();
        await this.goOffline(e.code || e.status ? e : Object.assign(e, { code: "bad_answer" }));
      }
      return;
    }
    this.voiceIn = !!(await detect(cfg().get("voice.inputDevice"), installRoots(), this.consoleFfmpeg));
    this.postState();
    this.postContext();
    this.refreshReadiness();
    this.checkConsoleUi();
    this.refreshChatsSoon(30_000);
    this.greetOnce().catch(() => {});
  }

  /** Shows the setup card: install, start or retry. */
  async goOffline(err) {
    this.connState = "offline";
    const { setupState, errorKindOf } = await loadSetup();
    const found = setupState();
    // A start or an install that has just begun has no poll yet (it is being set up a few awaits later): it is not ended by this.
    const justStarted = (this.setupBusy === "installing" || this.setupBusy === "starting") && this.setupRun && Date.now() - this.setupRun.startedAt < 60_000;
    if (!this._poll && !justStarted) this.setupBusy = null;
    const unreachable = !err || err.code === "unreachable";
    // what the automatic setup said last (another window installs, the hourly limit, an attempt that failed): kept while nothing answers
    const auto = unreachable && this._autoHint && this._autoHint.hint ? this._autoHint : null;
    this.setup = {
      canStart: !!found.serve,
      canInstall: !!found.git,
      place: INSTALL_PLACE,
      hint: auto ? auto.hint : unreachable
        ? (found.git || found.serve ? "" : "Installing needs git. Install git; CorvinOS notices it within half a minute and goes on by itself.")
        : err.message,
      // what the hint is about: "precheck" (nothing ran: git missing, the folder or the address refused), "run" (a start or install
      // ended without a console), "connection" (a console answered with an error; errorKind says which). Identical in ChatPanel.java.
      hintKind: auto ? auto.kind : unreachable ? "precheck" : "connection",
      needsConsent: !!(auto && auto.needsConsent),
      // the window's own next attempt and whether it stopped trying (see scheduleAutoRetry): kept across the card's rebuilds
      nextAttemptAt: Number(this.setup && this.setup.nextAttemptAt) || 0,
      gaveUp: !!(this.setup && this.setup.gaveUp),
      // "unreachable": no console answers (a setup question); "api": a console refused or failed the chat's login or request, or answered
      // too slowly (not a setup problem: Start or Install would not change it); "address": the address setting is unusable or its TLS handshake failed
      errorKind: errorKindOf(err?.code, err?.status),
    };
    await this.refreshProgress(false).catch(() => {});
    this.postState();
    this.checkConsoleUi();                  // a console that answers but whose chat API is gone is told apart from one that is not there
    this.armRecheck();                      // no Retry button: the window looks again by itself
  }

  /** The chat this controller opens first. The main chat remembers it across restarts; a chat window (ChatWindowController) keeps its own. */
  rememberedSid() { return this.context.globalState.get(KEY_SID); }
  rememberSid(sid) { return this.context.globalState.update(KEY_SID, sid); }

  /** Chats the console holds as far as this window knows: the listed ones plus every create still running (it will be one more). */
  chatCount() { return (this.sessions?.length ?? 0) + (this._creating ?? 0); }

  async createChat() {
    this._creating = (this._creating ?? 0) + 1;
    try {
      const s = await this.client.createSession("");
      this.sessions = await this.client.listSessions();
      if (!this.sessions.some((x) => x.sid === s.sid)) this.sessions.unshift(s);
      return s;
    } finally {
      this._creating -= 1;
    }
  }

  /**
   * New chat (the button, /new, the command). One at a time: two quick clicks at 49 chats used to both count 49 and both create, and the
   * console then deleted the oldest chat without anyone being asked. The next one waits for the one before, then counts again.
   */
  newChat() {
    const run = (this._newChatQueue ?? Promise.resolve()).then(() => this._newChat());
    this._newChatQueue = run.catch(() => {});
    return run;
  }

  async _newChat() {
    if (!this.client) return this.init();
    this.sessions = await this.client.listSessions();
    if (!(await this.confirmRoomForNewChat())) return;
    await this.openChat((await this.createChat()).sid);
  }

  /** Whether a chat without one of its own opens the most recent chat when the console is nearly full (the main chat does). */
  reusesRecentWhenFull() { return true; }

  /** True when a new chat may be created: below the limit at once, at the limit only after the person agreed to the deletion. */
  async confirmRoomForNewChat() {
    if (this.chatCount() < CHAT_CAP) return true;
    // At the limit the console deletes its least recently used chat that is not answering right
    // now. The plugin cannot see other windows' running turns, so it names the likely one and
    // leaves the choice (which spares running turns) to the console.
    const likely = byActivity(this.sessions).filter((x) => !(x.sid === this.sid && this.conn?.busy)).at(-1);
    const ok = await vscode.window.showWarningMessage(
      `The console holds at most ${CHAT_CAP} chats. A new chat permanently deletes your least recently used chat that is not answering right now${likely ? ` (most likely "${likely.title || "Untitled chat"}")` : ""}.`,
      { modal: true }, "Create and delete the oldest");
    return ok === "Create and delete the oldest";
  }

  async reloadHistory(sid) {
    try {
      const turns = await this.client.turns(sid);
      // Never replace the view while a turn runs: it would drop the question just sent.
      if (this.sid === sid && !this.conn?.busy) this.post({ type: "history", turns });
    } catch { /* the live view stays */ }
  }

  /** Opens a chat. `gen` is the caller's generation when it already dropped the connection. */
  async openChat(sid, gen) {
    if (!SID_RE.test(sid)) throw new Error("Invalid chat id");
    const myGen = gen ?? this.dropConnection();
    const { ChatConnection } = await loadClient();
    if (myGen !== this._gen) return;
    this.sid = sid;
    await this.rememberSid(sid);
    this.postState();
    let turns = [];
    let histErr = null;
    try {
      turns = await this.client.turns(sid);
    } catch (e) {
      histErr = e;
    }
    if (myGen !== this._gen) return;
    if (!histErr || this._shownSid !== sid) this.post({ type: "history", turns });      // a failed read never empties the chat on screen
    this._shownSid = sid;
    if (histErr) this.post({ type: "error", message: `History could not be loaded: ${histErr.message}` });
    // After a reconnect the record may hold an answer that finished while the socket was down;
    // reload it unless the console replays a still-running turn (turn_attach follows ready).
    let readies = 0;
    let reloadTimer = null;
    let turnHadError = false;
    const turnWatch = new TurnWatch();
    const conn = new ChatConnection(this.client, sid, {
      ide: this.ideControl ? { host: "vscode", window: this.ideWindow, actions: () => this.ideControl.actions(), handle: (req, key, o) => this.ideControl.handle(req, key, o) } : null,
      onEvent: (ev) => {
        if (this.conn !== conn) return;
        // The first answer that finished without an error asks once for a Marketplace rating (setting corvinos.reviewPrompt).
        if (turnWatch.onEvent(ev)) this.askForReviewOnce();
        // Session status dot (operator request 2026-12-23) - the same busy transitions ChatConnection
        // itself uses (.busy), plus "error" from the distinct error event; "done" without one seen since
        // the last turn started is idle. turnHadError is this connection's own state, not shared.
        if (ev.type === "delta" || ev.type === "tool_use" || ev.type === "engine" || ev.type === "turn_attach") {
          turnHadError = false;
          setSidStatus(sid, "busy");
        } else if (ev.type === "error") {
          turnHadError = true;
          setSidStatus(sid, "error");
        } else if (ev.type === "done") {
          setSidStatus(sid, turnHadError ? "error" : "idle");
          turnHadError = false;
        }
        if (ev.type === "ready" && readies++ > 0) {
          reloadTimer = setTimeout(() => { if (this.conn === conn && !conn.busy) this.reloadHistory(sid); }, 800);
        }
        if (ev.type === "turn_attach") clearTimeout(reloadTimer);
        // The console's id for the turn: the voice summary is claimed under it (one client speaks a turn). Only a `result` that
        // carries it proves the console knows the claim: an older console refuses a request with the extra fields.
        if (ev.type === "turn_started" || ev.type === "turn_attach") this._turnId = typeof ev.turn_id === "string" ? ev.turn_id : null;
        if (ev.type === "result") this._turnId = typeof ev.turn_id === "string" ? ev.turn_id : null;
        this.post({ type: "event", event: ev });
        this.callHears(sid, ev);
        // the side chat's target line and its "To agent (btw)" button follow whether the main chat answers
        if (ev.type === "delta" || ev.type === "turn_attach" || ev.type === "tool_use" || ev.type === "done") this.publishMain();
        // The assistant started to surf: its browser shows in the editor by itself (and asks there for what needs a yes).
        if (ev.type === "tool_use" && this.ideControl && this.ideControl.mode() !== "off" && /corvin-browser/.test(String(ev.name))) this.ideControl.browser.inUse();
        if (ev.type === "done" || ev.type === "result") this.tasks.poke();
        if (ev.type === "done") this.refreshChatsSoon();         // the first answer gives a new chat its title
        if (ev.type === "done") this.refreshPanelsSoon();        // a panel or plugin the turn installed shows at once
        // A turn this view joined (reconnect, or started elsewhere) is reconciled with the record.
        if (ev.type === "done" && ev.attached) this.reloadHistory(sid);
      },
      onState: (st, err) => {
        if (this.conn !== conn) return;
        if (st === "offline") {
          // the reason the reconnect's login failed: unreachable -> Start/Install; an error answer -> the connection error with Retry
          if (this.connState !== "offline") this.goOffline(err ?? null).catch((e) => console.warn(`CorvinOS: ${e.message}`));
          return;
        }
        // While offline the connection keeps retrying in the background; the card stays until it connects.
        if (this.connState === "offline" && st !== "connected" && st !== "gone") return;
        const wasConnected = this.connState === "connected";
        this.connState = st;
        this.postState();
        // plugin windows (CONCEPT-0152): the list is read again whenever the console is reachable again
        if (st === "connected" && !wasConnected && this.surfaceHost) this.surfaceHost.refresh().catch(() => {});
        if (st === "connected" && !wasConnected && this.consolePanels) this.consolePanels.refresh().catch(() => {});      // ADR-2368
        // the Settings window's "API Keys"/"Connectors" live sections (0.6.81): re-pulled right at the actual connect transition,
        // not on every later consolePanels change (catalog refresh, allow-list edit, ...) - those don't need two extra console
        // HTTP calls each, and this.settingsView may still be unset the first time onState fires before activate() assigns it.
        if (st === "connected" && !wasConnected && this.settingsView) this.settingsView.pushLive().catch(() => {});
      },
      onGone: () => {
        if (this.conn !== conn) return;
        this.post({ type: "info", message: "This chat was deleted in the console. Opening another one." });
        this.recoverFromGone().catch((e) => this.post({ type: "error", message: e.message }));
      },
    });
    this.conn = conn;
    this.cancelReload = () => clearTimeout(reloadTimer);
    try {
      await conn.start();
    } catch (e) {
      if (this.conn === conn) {
        this.conn = null;
        conn.close();
        await this.goOffline(e);
      }
      return;
    }
    // Every chat is attached to the project on its own: a new or switched chat would otherwise run without the project.
    this.ensureAttached();
    if (this.pendingPrefill) {
      // a prompt Corvin's press queued stays quiet when it is delivered later (re-review 2026-12-21 finding A)
      this.post({ type: "prefill", text: this.pendingPrefill, ...(this.pendingQuiet ? { quiet: true } : {}) });
      this.pendingPrefill = null;
      this.pendingQuiet = false;
    }
  }

  /** The chat list follows the console by itself: after an answer, and while the view is visible every 30 s (a chat made or renamed elsewhere). */
  /** The console installs a new panel or plugin when a turn ENDS, so the lists are read again shortly after, and once more a
   * little later in case the install was still running. The side bar redraws only when something changed. */
  refreshPanelsSoon(delays = [1500, 6000]) {
    for (const t of this._panelTimers || []) clearTimeout(t);
    if (this._disposed) return;
    this._panelTimers = delays.map((ms) => setTimeout(() => {
      if (this.connState !== "connected") return;
      if (this.consolePanels) this.consolePanels.refresh().catch(() => {});
      if (this.surfaceHost) this.surfaceHost.refresh().catch(() => {});
    }, ms));
    for (const t of this._panelTimers) t.unref?.();
  }

  refreshChatsSoon(ms = 1500) {
    clearTimeout(this._chatsTimer);
    if (this._disposed) return;
    const timer = this._chatsTimer = setTimeout(async () => {
      try {
        if (this.client && this.connState === "connected" && this.view && this.view.visible !== false) {
          const client = this.client;
          const list = await client.listSessions();
          const key = (l) => JSON.stringify(l.map((s) => [s.sid, s.title]));
          if (client === this.client && key(list) !== key(this.sessions) && (!this.sid || list.some((s) => s.sid === this.sid))) {
            this.sessions = list;
            this.postState();
          }
        }
      } catch { /* the next round asks again */ }
      if (timer === this._chatsTimer) this.refreshChatsSoon(30_000);       // an answer asked for a sooner round meanwhile
    }, ms);
    this._chatsTimer.unref?.();
  }

  askForReviewOnce() {
    if (this._reviewChecked) return;
    this._reviewChecked = true;
    maybeAskForReview({
      state: this.context.globalState,
      enabled: () => vscode.workspace.getConfiguration("corvinos").get(REVIEW_SETTING, true) === true,
      isVsCode: () => /visual studio code/i.test(vscode.env.appName || ""),
      ask: (q, ...buttons) => vscode.window.showInformationMessage(q, ...buttons),
      open: (url) => vscode.env.openExternal(vscode.Uri.parse(url)),
    }).catch(() => {});
  }

  async recoverFromGone() {
    this.sessions = await this.client.listSessions();
    const next = this.sessions[0]?.sid ?? (await this.createChat()).sid;
    await this.openChat(next);
  }

  postContext() {
    if (!this.view) return;
    const ed = vscode.window.activeTextEditor;
    if (!ed) {
      this.post({ type: "context" });
      return;
    }
    const sel = ed.selection;
    const lines = sel && !sel.isEmpty ? lastLine(sel) - sel.start.line + 1 : 0;
    this.post({ type: "context", file: ed.document.isUntitled ? undefined : vscode.workspace.asRelativePath(ed.document.uri), selectionLines: lines, line: sel.active.line + 1 });
  }

  scheduleContext() {
    clearTimeout(this._ctxTimer);
    this._ctxTimer = setTimeout(() => this.postContext(), 150);
  }

  async onMessage(m) {
    if (!m || typeof m !== "object" || typeof m.type !== "string") return;
    const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
    switch (m.type) {
      case "ready":
        this.post({ type: "caps", caps: { fullscreen: true, video: true, openKbFile: true, pickFolder: true, resolveRef: !!this.nav, navChips: !!this.nav } });
        this.post({ type: "fullscreen", on: !!this._full });
        this.restoreTv();
        if (this._undelivered) { const t = this._undelivered; this._undelivered = null; this.post({ ...t, autoSend: false }); }
        if (typeof this.autonomyPost === "function") this.autonomyPost();      // the autonomous-control band (ADR-2369)
        await this.init();
        break;
      case "openSettings":
        // the chat popup's way to the one settings menu (ADR-2368, T-0671)
        await vscode.commands.executeCommand("corvinos.openSettings");
        break;
      case "autonomyStop":
        // the chat page may only STOP autonomous control - it shows Corvin's own text, so it never arms it (ADR-2369)
        if (this.autonomy) this.autonomy.disarm("stop");
        break;
      case "wbContext":
        await this.postWorkbenchContext();
        break;
      case "fullscreen":
        this._tv = null;                                  // only CorvinTV's own button takes a video along
        await this.moving(() => this.toggleFullscreen());
        break;
      case "tvFullscreen": {
        // CorvinTV's player asked for full screen, which this webview cannot give itself: the chat goes through the host's full screen, and the
        // video (which one, which second) is handed to the webview that comes up there, so it goes on where it was.
        const st = m.stage && typeof m.stage === "object" ? m.stage : null;
        const id = st ? str(st.id, 64) : "";
        this._tv = st && (st.src === "mine" || st.src === "yt") && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? { src: st.src, id, t: Number.isFinite(st.t) ? Math.max(0, Math.min(Math.floor(st.t), 86400)) : 0 } : null;
        await this.moving(() => this.toggleFullscreen());
        if (!this._full) this.restoreTv();                // the side bar kept its view and sends no `ready`
        break;
      }
      case "revealPath": {
        const uri = await this.resolveFolderOrFile(str(m.path, 1000));
        if (uri) await (this.opener ? this.opener.reveal(uri) : vscode.commands.executeCommand("revealInExplorer", uri));
        break;
      }
      case "openKbFile":
        await this.openKbFile(str(m.project, 28), str(m.uid, 64));
        break;
      case "pickParentFolder": {
        const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
          openLabel: m.mode === "adopt" ? "Open this folder as a project" : "Create the project in this folder", defaultUri: vscode.Uri.file(path.join(os.homedir(), "projects")) });
        if (picked && picked[0] && picked[0].scheme === "file") this.post({ type: "pickedParentFolder", path: picked[0].fsPath });
        break;
      }
      case "attachProjectId": {
        const pid = str(m.pid, 28);
        if (!/^[a-z0-9][a-z0-9-]{0,27}$/.test(pid) || !this.client) return;
        const list = await this.client.listProjects().catch(() => []);
        if (!list.some((p) => p.id === pid)) return;
        await this.chooseProject(pid);
        await this.postWorkbenchContext();
        break;
      }
      case "send": {
        const text = str(m.text, 100_000);
        const { withContext, withAttachments, isAttachmentPath, safeMime } = await loadClient();
        const given = (Array.isArray(m.attachments) ? m.attachments : []).slice(0, MAX_FILES);
        const attachments = given.filter((a) => a && isAttachmentPath(a.path)).map((a) => ({
          name: str(a.name, 255), size: Number(a.size) || 0, mime: safeMime(a.mime), path: a.path }));
        // an attachment the host cannot vouch for is said, never dropped in silence
        if (attachments.length < given.length) {
          this.post({ type: "info", message: `${given.length - attachments.length} attachment(s) were not sent: the name was not one the console stores.` });
        }
        if (!text.trim() && !attachments.length) return;
        if (!this.conn?.connected) {
          this.post({ type: "event", event: { type: "error", message: "Not connected to CorvinOS. The message was not sent." } });
          this.post({ type: "event", event: { type: "done" } });
          this.post({ type: "restoreText", text });
          if (attachments.length) this.post({ type: "restoreAttachments", attachments, sid: this.sid });   // they are uploaded: keep them for the retry
          return;
        }
        // The console's attachment block comes first (the server looks for it at the start of the message), then the editor context.
        const base = m.includeContext === true && text.trim() ? withContext(text, editorContext()) : text;
        const prompt = withAttachments(base, attachments);
        this._turnId = null;                    // a command's reply has no turn: it must not be claimed as the turn before
        this.conn.send(prompt, { voiceOn: this.voiceOut });
        this.publishMain();                     // the side chat may pass notes from now on, not only from the first streamed word
        this.cancelReload?.();
        break;
      }
      case "cancel":
        this.conn?.cancel();
        break;
      case "btw": {
        const text = str(m.text, 4000).trim();
        if (!text || !this.sid) return;
        const clientId = /^[A-Za-z0-9_-]{8,64}$/.test(str(m.clientId, 64)) ? m.clientId : undefined;
        let r;
        try { r = await this.client.btw(this.sid, text, "text", clientId); }
        catch (e) { this.post({ type: "btwState", clientId, status: "refused", reason: e.message }); throw e; }
        if (r?.status && r.status !== "injected" && r.status !== "queued") {
          // no answer is running any more: the view sends it as an ordinary message; a gate's refusal stays refused
          this.post({ type: "btwState", clientId, status: r.status === "no_active_stream" ? "undelivered" : "refused", reason: r.reason || r.status });
        }
        break;
      }
      case "newChat":
        await this.newChat();
        break;
      case "switchChat": {
        const sid = str(m.sid, 128);
        if (!this.sessions.some((s) => s.sid === sid) || sid === this.sid) return;
        await this.openChat(sid);
        break;
      }
      case "deleteChat": {
        const sid = str(m.sid, 128);
        const s = this.sessions.find((x) => x.sid === sid);
        if (!s) return;
        const ok = await vscode.window.showWarningMessage(
          `Delete the chat "${s.title || "Untitled chat"}"? This also removes it from the CorvinOS console.`,
          { modal: true }, "Delete");
        if (ok !== "Delete") return;
        const current = sid === this.sid;
        await this.client.deleteSession(sid);
        if (current) this.dropConnection();
        this.sessions = await this.client.listSessions();
        if (current) await this.openChat(this.sessions[0]?.sid ?? (await this.createChat()).sid);
        else this.postState();
        break;
      }
      case "refreshChats":
        if (!this.client) return;
        this.sessions = await this.client.listSessions();
        this.postState();
        break;
      case "recordStart":
        await this.startRecording();
        break;
      case "callToggle":
        await this.toggleCall(this.sid, (msg) => this.post(msg));
        break;
      case "recordStop":
        await this.stopRecording();
        break;
      case "setVoiceOut":
        await this.context.globalState.update(KEY_VOICE_OUT, m.on === true);
        this.postState();
        break;
      case "setContext":
        await this.context.globalState.update(KEY_CONTEXT, m.on === true);
        break;
      case "playBlocked":
        this.playBlocked(Number(m.id)).catch(() => {});        // not awaited: stopAudio must get through while it plays
        break;
      case "stopAudio":
        this.player.stop();
        break;
      case "speak":
        await this.speak(str(m.text, 50_000), Number.isFinite(Number(m.id)) ? Number(m.id) : undefined, m.origin !== false);
        break;
      case "voiceSummaryActiveFile":
        // The chat's own megaphone button: generate (or reuse the cached) Voice Summary of the active file/ADR and read it
        // aloud through the same TTS path as an answer's spoken summary (CONCEPT-0149). The button is re-enabled either way.
        // Always a FRESH summary from the chat button (never the cache): the person asked for it again on purpose, often to
        // get a somewhat different take, not to re-read the one they already have in the sidebar.
        try { await vscode.commands.executeCommand("corvinos.voiceSummary.generateForActive", { speak: true, force: true }); }
        finally { this.post({ type: "voiceSummaryDone" }); }
        break;
      case "copy":
        await vscode.env.clipboard.writeText(str(m.text, 1_000_000));
        break;
      case "insert": {
        const text = str(m.text, 1_000_000);
        const ed = vscode.window.visibleTextEditors.find((e) => e === vscode.window.activeTextEditor) ?? vscode.window.visibleTextEditors[0];
        if (!ed) {
          vscode.window.showInformationMessage("Open an editor to insert the code.");
          return;
        }
        await ed.edit((b) => b.replace(ed.selection, text));
        break;
      }
      case "moveDocs":
        await this.moveDocs();
        break;
      case "attachBuiltin":
        await this.attachBuiltin();
        break;
      case "openAt": {
        const kbp = str(m.kbProject, 28);
        await this.openAt(str(m.path, 1000), Number(m.line), Number(m.col), /^[a-z0-9][a-z0-9-]{0,27}$/.test(kbp) ? kbp : undefined,
          { endLine: Number(m.endLine), anchor: str(m.anchor, 200) });
        break;
      }
      case "resolveRef": {
        // the Knowledge reader asks the editor's resolver (ADR-2351 decision 9): same order, same "never guess" pick as a Ctrl+click
        const rid = Number.isSafeInteger(m.rid) ? m.rid : null;
        if (rid === null) return;
        const ref = typeof m.ref === "string" ? m.ref : "";
        const pid = str(m.project, 28);
        const parsed = ref.length <= 200 ? KbRefs.parseRef(ref) : null;
        if (!this.nav || !parsed || !KbRefs.isEntity(parsed)) {
          this.post({ type: "refResolved", rid, hits: [], chosen: null, ambiguous: false });
          return;
        }
        let out;
        try {
          out = await this.nav.resolveForView(ref, /^[a-z0-9][a-z0-9-]{0,27}$/.test(pid) ? pid : undefined);
        } catch {
          out = { hits: [], chosen: null, ambiguous: false };
        }
        this.post({ type: "refResolved", rid, ...out });
        break;
      }
      case "navEvidenceGet": {
        // the task board asks which of a project's tasks carry done evidence (T-0604): names and short ids only, never paths
        const pid = str(m.project, 28);
        if (!this.nav || !/^[a-z0-9][a-z0-9-]{0,27}$/.test(pid)) return;
        this._navEvidencePid = pid;
        try {
          await this.nav.ensureKb(pid);
          if (!this.nav.anchors.has(pid)) await this.nav.refreshAnchorsOf(pid);
        } catch { /* sent empty below */ }
        this.post({ type: "navEvidence", project: pid, items: this.nav.evidenceChips(pid) });
        break;
      }
      case "openEvidence": {
        // a chip on a task card: the uid and the kind only; the path or commit comes from the host's anchor index (T-0604)
        if (!this.nav) return;
        const uid = str(m.uid, 26);
        const kind = str(m.kind, 12);
        try { await this.nav.openEvidence(uid, kind); } catch (e) { this.post({ type: "info", message: `The evidence could not be opened: ${e && e.message ? e.message : e}` }); }
        break;
      }
      case "openDiff":
        await this.openDiff(str(m.path, 1000), str(m.diff, 200_000), m.truncated === true, Number(m.line));
        break;
      case "gotoSymbol":
        await this.gotoSymbol(str(m.name, 200));
        break;
      case "openLink": {
        const url = str(m.url, 4000);
        if (!/^(https?:|mailto:)/i.test(url)) return;
        await vscode.env.openExternal(vscode.Uri.parse(url, true));
        break;
      }
      case "settingsOpen":
        await this.postSettings();
        break;
      case "refreshEfficiency":
        await this.postEfficiency(typeof m.sid === "string" ? m.sid : this.sid);
        break;
      case "setLocation": {
        const where = ["left", "right", "editor"].includes(m.where) ? m.where : null;
        if (!where) return;
        await this.moving(async () => {
          await cfg().update("chat.location", where, vscode.ConfigurationTarget.Global);
          await this.showChat(where);
        });
        await this.postSettings();
        break;
      }
      case "attachProjectPick":
        await this.pickProject();
        break;
      case "detachProject":
        await this.chooseProject(null);
        break;
      case "attachPick":
        await this.attachPick(m.kind === "folder" ? "folder" : "files");
        break;
      case "attachData":
        await this.attachData(m.files);
        break;
      case "openSideChat":
        // The composer icon next to the sketch tool (operator request 2026-12-22): same command as
        // "CorvinOS: Open side chat" / the command palette entry, so there is exactly one way this happens.
        await vscode.commands.executeCommand("corvinos.openSideChat");
        break;
      case "media":
        await this.fetchMedia(str(m.id, 20), str(m.path, 512));
        break;
      case "saveMedia":
        await this.saveMedia(str(m.path, 512), str(m.name, 200));
        break;
      case "videoMedia":
        await this.fetchVideoMedia(str(m.id, 20), str(m.jobId, 20), m.kind === "poster");
        break;
      case "videoAttachPick":
        await this.videoAttachPick(m.kind === "folder" ? "folder" : "files", Number(m.room));
        break;
      case "videoAttachData":
        await this.videoAttachData(m.files, Number(m.room));
        break;
      case "videoSave":
        await this.saveVideo(str(m.jobId, 20), str(m.title, 200));
        break;
      case "videoDelete":
        await this.deleteVideo(str(m.jobId, 20), str(m.title, 200));
        break;
      case "cancelTask": {
        const sid = str(m.sid, 128);
        if (!this.client || !this.sessions.some((x) => x.sid === sid)) return;
        try {
          await this.client.cancelTask(sid, str(m.taskId, 128));
        } catch (e) {
          this.post({ type: "info", message: `The task could not be cancelled: ${e.message}` });
        }
        this.tasks.poke();
        break;
      }
      case "retry":
        await this.init();
        break;
      case "setupDiagnostics":
        await this.showSetupDiagnostics();
        break;
      case "showInstaller":
        // the onboarding view's "Show the terminal": the installer's own terminal, while it exists
        if (this._installTerm && !this._installTerm.exitStatus) this._installTerm.show();
        else if (this._installTerm && vscode.window.terminals.includes(this._installTerm)) this._installTerm.show();
        else this.post({ type: "info", message: "The installer's terminal is closed. Install CorvinOS again to see its output." });
        break;
      case "checkSetup":
        await this.refreshReadiness();
        break;
      case "fix":
        await this.fix(str(m.id, 40));
        break;
      case "projectDone":
        this._attachedKey = null;
        await this.refreshReadiness();
        break;
      case "api": {
        const id = str(m.id, 20);
        if (!this.client) {
          // the webview's own relay reaches every view (Tasks/Knowledge/Projects/CorvinTV) before a connection exists; the
          // same wording as the recorder/upload guards below, not a raw "Cannot read properties of null" leaking through.
          this.post({ type: "apiResult", id, ok: false, error: { message: "CorvinOS is not connected" } });
          break;
        }
        try {
          const data = await this.client.api(str(m.method, 8), str(m.path, 300), m.body && typeof m.body === "object" ? m.body : undefined);
          this.post({ type: "apiResult", id, ok: true, data });
          // the workbench's graph reload refreshes the editor's links too (the same GET, read once)
          const gm = /^\/v1\/console\/plugins\/corvin-knowledge\/graph\?project=([a-z0-9][a-z0-9-]{0,27})$/.exec(str(m.path, 300));
          if (gm && m.method === "GET" && this.nav) this.nav.ingestGraph(gm[1], data);
        } catch (e) {
          this.post({ type: "apiResult", id, ok: false, error: { message: e.message, detail: e.detail } });
        }
        break;
      }
      case "openFolder": {
        const p = str(m.path, 1000);
        if (!path.isAbsolute(p)) return;
        const inRemote = vscode.workspace.workspaceFolders?.some((f) => f.uri.scheme !== "file");
        // A window that already holds a folder keeps it: the new project opens beside it. An empty window becomes the project.
        const hasFolder = !!vscode.workspace.workspaceFolders?.length;
        await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(p), { forceNewWindow: !!inRemote || hasFolder });
        break;
      }
      case "installCorvin":
        if (m.repair === true && !(await this.repairPossible())) {
          this.post({ type: "info", message: REPAIR_NO_CHECKOUT });
          await this.refreshProgress(false).catch(() => {});
          break;
        }
        // Install / Set CorvinOS up now on the setup card: the setup decision, chosen by the person (docs/ADR-0011); Repair is its own run (an older view may still send retry)
        if (m.repair === true) await this.installCorvin({ repair: true });
        else await this.setupNow();
        break;
      case "openConsole":
        await this.openConsole(m.page === "video" ? videoPage(str(m.jobId, 20)) : undefined);
        break;
      default:
        break;
    }
  }


  /**
   * One summary is prepared at a time. A request that arrives meanwhile is NOT dropped (the old guard lost the newer summary): the
   * newest one waits and runs next, older waiting ones are replaced. The id goes back with the audio, so the view can drop audio
   * that was outdated by the time it arrived.
   */
  async speak(text, id, origin = true) {
    const turnId = this._turnId;                  // the turn this summary is for, read now: a newer turn may arrive while it waits
    const sid = this.sid;                         // and its chat: the person may open another one meanwhile
    // `origin` false: this view only watched the turn. Without a turn id the console cannot decide who speaks it, so nobody here does.
    if (!this.voiceOut || !text.trim() || !this.client || (!origin && !turnId)) {
      this.post({ type: "speakDone", id });      // the view marked the summary as pending: release it
      return;
    }
    if (this.speaking) {
      // The single pending slot holds only the newest waiting request by design - but the request it REPLACES
      // here must still get its own speakDone, or that id's view is left waiting forever (its only chance at a
      // terminal message was this slot).
      if (this._pendingSpeak) this.post({ type: "speakDone", id: this._pendingSpeak.id });
      this._pendingSpeak = { text, id, turnId, sid, origin };
      return;
    }
    this.speaking = true;
    try {
      let job = { text, id, turnId, sid, origin };
      while (job) {
        this._pendingSpeak = null;
        let failed = false;
        let error = false;
        try {
          // The view that sent the turn speaks it unless a claim was made already; a watcher only when the sender is gone (docs/ADR-0010).
          const heard = await this.client.tts(job.text, configuredVoiceLang() || "auto", job.sid, job.turnId ? { turnId: job.turnId, origin: job.origin } : undefined, voiceLang());
          if (heard) {
            this._lastAudio = { id: job.id, data: heard.data, mime: heard.mime };   // if the view may not play it, the host does
            this.post({ type: "audio", mime: heard.mime, base64: Buffer.from(heard.data).toString("base64"), id: job.id, autoplay: cfg().get("voice.autoplay") !== false });
            await this.noteVoice(heard);
          } else failed = true;             // another client speaks it: no audio here, and no complaint either
        } catch (e) {
          failed = error = true;
          this.post({ type: "info", message: `Speech output failed: ${e.message}` });
        }
        const next = this._pendingSpeak && this.voiceOut ? this._pendingSpeak : null;
        // no audio comes for this one: release the button by message, not by the wording of the info line (unless a newer one runs now)
        if (failed && !next) this.post({ type: "speakDone", id: job.id, ...(error ? { failed: true } : {}) });
        job = next;
      }
      if (this._pendingSpeak) this.post({ type: "speakDone", id: this._pendingSpeak.id });   // dropped: voice output was switched off meanwhile
    } finally {
      this._pendingSpeak = null;
      this.speaking = false;
    }
  }

  /** The view's browser refused to start the summary (no click yet): play it on the machine, so nobody has to click. */
  async playBlocked(id) {
    const a = this._lastAudio;
    if (!a || a.id !== id || !this.voiceOut || cfg().get("voice.autoplay") === false) return;
    let started = false;
    await this.player.play(a.data, a.mime, () => { started = true; this.post({ type: "nativePlaying", id, on: true }); });
    if (started) this.post({ type: "nativePlaying", id, on: false });
  }

  /**
   * Speaks `text` straight through the native OS player, with no webview round-trip (CONCEPT-0149 Voice Summary
   * sidebar panel): `speak()`'s audio goes to the chat webview's own <audio> element and only falls back to
   * `this.player` once that webview reports a blocked autoplay, so it stays silent whenever the chat view is not
   * the one currently resolved (e.g. the person has the Voice Summary panel open instead). Used by the Voice
   * Summary panel's own Generate button and by its embedded Q&A answers, which must be heard regardless of
   * whether the chat view happens to be open.
   */
  /** Returns the clip it spoke ({data, mime}, data a Buffer), or undefined if nothing was spoken - so a caller
   * (the Voice Summary panel's replay bar, user feedback 2026-12-21) can offer the SAME audio again without a
   * second TTS call, instead of only firing the one native playback and discarding the bytes. */
  async speakStandalone(text) {
    if (!text || !text.trim() || !this.client || !this.voiceOut || cfg().get("voice.autoplay") === false) return undefined;
    try {
      // A chosen corvinos.voice.language ALWAYS wins here (user feedback 2026-12-21: "mach das die Sprache... immer
      // aus der Sprache in den Settings genommen wird... jetzt ist mic schlecht weil er falsche Sprachen nutzt,
      // oder autodetect"): passing "auto" unconditionally let the console pick the voice from the ANSWER TEXT's own
      // language (corvin-client.mjs's tts() docs), silently overriding an explicit setting. Empty ("Auto-detect" in
      // the dropdown) keeps exactly that previous behaviour.
      const lang = configuredVoiceLang() || "auto";
      // without a chat id: this is no answer of the chat, and the console would file it as the recording of its last one
      const heard = await this.client.tts(text.trim(), lang, undefined, undefined, voiceLang());
      if (!heard) return undefined;
      // player.play() resolves only once the native player process EXITS - i.e. once the clip has played to the
      // end (player.js's run() resolves on the child's "exit" event). Awaiting that here used to block speakStandalone's
      // whole return on the full playback duration: a long summary's ~2 minute native read-aloud meant the replay bar
      // (what the caller shows from this method's return value) stayed invisible for that same ~2 minutes, which is
      // indistinguishable from "it broke" (user report 2026-12-21/22: "die Voice Summary ist beim Erstellen abgebrochen").
      // Fire-and-forget it instead: native playback keeps happening in the background exactly as before, but the
      // caller gets the clip (and can show the replay player / move on to a follow-up question) as soon as the TTS
      // call itself is done, not after the audio has finished playing out loud.
      this.player.play(heard.data, heard.mime).catch(() => {});
      await this.noteVoice(heard);
      return heard;
    } catch {
      // The panel already shows the text; a failed read-aloud is not itself a user-facing error.
      return undefined;
    }
  }

  /** The first connection of a new installation is greeted aloud, with the chat in front and the keyboard in it. */
  async greetOnce() {
    if (this._greeting || !this.client?.greeting || !this.voiceOut || cfg().get("voice.autoplay") === false) return;
    if (this.context.globalState.get(KEY_GREETED, false)) return;
    this._greeting = true;
    try {
      await this.showChat();
      this.post({ type: "focusInput" });
      const lang = GREETING[machineLang()] ? machineLang() : "en";
      const heard = await this.client.greeting(GREETING[lang], lang);
      let started = false;
      const played = await this.player.play(heard.data, heard.mime, () => { started = true; });
      // id:0 so playAudio()'s staleness guard (`Number.isFinite(id) && id < state.speakSeq`) can actually see this
      // request - a missing id coerces to NaN there, which silently skips the guard instead of just never being stale.
      if (!played && !started) this.post({ type: "audio", mime: heard.mime, base64: Buffer.from(heard.data).toString("base64"), autoplay: true, id: 0 });
      await this.context.globalState.update(KEY_GREETED, true);
    } catch (e) {
      console.warn(`CorvinOS: the welcome could not be spoken: ${e.message}`);   // tried again at the next connection
    } finally {
      this._greeting = false;
    }
  }

  /**
   * A summary read with a voice that does not match the answer's language (an English accent on a German answer) is told ONCE per language and
   * kind per window, with the console's own reason (docs/ADR-0015): the audio is still played, the person just learns why it sounds wrong and
   * what to do. Never an error, never a block, never twice.
   */
  async noteVoice(heard) {
    try {
      const { assess } = await loadVoiceCheck();
      const a = assess({ lang: heard.lang, voice: heard.voice });
      if (a.ok) return;
      const key = `${a.kind}|${a.lang}`;
      this._voiceNoticed = this._voiceNoticed || new Set();
      if (this._voiceNoticed.has(key)) return;
      this._voiceNoticed.add(key);
      this.lastVoiceNotice = a;                       // the suite reads it
      this.post({ type: "voiceNotice", kind: a.kind, text: a.text });
    } catch { /* a notice is never worth a failed summary */ }
  }

  /** A modal yes/no in the IDE. A method of its own so that a test inside a real VS Code can answer it (the dialog refuses to open there). */
  async confirm(message, detail, button) {
    return (await vscode.window.showWarningMessage(message, { modal: true, detail }, button)) === button;
  }

  /**
   * Makes room for Corvin's knowledge base: the person's own docs/ is MOVED (renamed) to a free name next to it, after they confirm.
   * Nothing is deleted, nothing is overwritten (a target that exists is never used), no content is read or changed, and git sees an
   * ordinary rename. Corvin's own source folder is refused: its docs/ is part of the code.
   */
  async moveDocs() {
    const folder = this.workspaceFolder();
    if (!folder) { this.post({ type: "info", message: "Open a folder first." }); return; }
    if (isCorvinSource(folder.path)) { this.post({ type: "info", message: "This is the CorvinOS source folder: its docs/ folder belongs to the code and is not moved." }); return; }
    const from = path.join(folder.path, "docs");
    let st;
    try { st = fs.lstatSync(from); } catch { this.post({ type: "info", message: "There is no docs/ folder here (any more). Checking again." }); await this.refreshReadiness(); return; }
    if (!st.isDirectory() || st.isSymbolicLink()) { this.post({ type: "info", message: "docs is a link or a file, not a folder: it is left alone. Move it yourself, then check again." }); return; }
    const free = DOCS_TARGETS.find((n) => { try { fs.lstatSync(path.join(folder.path, n)); return false; } catch { return true; } });
    if (!free) { this.post({ type: "info", message: `${DOCS_TARGETS.join(", ")} all exist already. Move your docs folder yourself, then check again.` }); return; }
    let count = 0;
    try { count = fs.readdirSync(from).length; } catch { /* the number is only for the question */ }
    const ok = await this.confirm(`Move the folder docs/ to ${free}/?`,
      `${count} item${count === 1 ? "" : "s"} at the top level of docs/ are moved as they are. Nothing is deleted or overwritten. Links in your files that point to docs/ keep the old name, so update them if you have any. Corvin then creates its own docs/ for the knowledge base and tasks.`, "Move");
    if (!ok) return;
    try {
      fs.renameSync(from, path.join(folder.path, free));
    } catch (e) {
      this.post({ type: "error", message: `docs/ could not be moved: ${e.message}` });
      return;
    }
    this.post({ type: "info", message: `Moved docs/ to ${free}/. Nothing was deleted. Checking the folder again.` });
    await this.refreshReadiness();
  }

  /** The built-in Corvin project (its knowledge and tasks) for this chat, instead of turning the source folder into a project. */
  async attachBuiltin() {
    if (!this.client || !this.sid) return;
    let list;
    try { list = await this.client.listProjects(); } catch (e) { this.post({ type: "error", message: `The projects could not be listed: ${e.message}` }); return; }
    const corvin = list.find((p) => p.builtin === true || p.id === "corvin");
    if (!corvin) { this.post({ type: "info", message: "The console has no built-in Corvin project." }); return; }
    await this.chooseProject(corvin.id);
  }

  // ---- the console itself, inside the IDE --------------------------------------------------------------------------------------

  /** The console's address: always the setting `corvinos.consoleUrl` (checked: on this machine), whether or not a chat is connected. */
  async consoleBase() {
    const { validateBaseUrl } = await loadClient();
    return validateBaseUrl(cfg().get("consoleUrl"));
  }

  /**
   * Asks the console whether it REALLY serves (console-ready.mjs): /v1/console/healthz 200 AND GET /console/ 200 text/html, else why not.
   * The answer is remembered (this.consoleUi) and shown by the chat view; while the web interface is missing it is asked again every
   * 3 s, so the view recovers by itself the moment it serves.
   */
  async probeConsole(base) {
    const { probeConsole, consoleUiFacts } = await loadReady();
    // Repair CorvinOS is offered only when the install folder holds the CorvinOS checkout (else it would have nothing to run)
    const v = await probeConsole(base, { platform: process.platform, repair: await this.repairPossible().catch(() => false) });
    this.noteConsoleUi(consoleUiFacts(v));
    return v;
  }

  /** True when something of CorvinOS answers at `base` (its web interface or not: the verdict is this.consoleUi). Never starts a second console on a port that answers. */
  async consoleUp(base) {
    return (await this.probeConsole(base)).state !== "down";
  }

  noteConsoleUi(facts) {
    const changed = JSON.stringify(facts) !== JSON.stringify(this.consoleUi);
    this.consoleUi = facts;
    if (facts && facts.state === "ui_unavailable") {
      if (!this._uiPoll) {
        this._uiPoll = setInterval(() => { this.checkConsoleUi().catch(() => {}); }, 3000);
      }
    } else if (this._uiPoll) {
      clearInterval(this._uiPoll);
      this._uiPoll = null;
    }
    if (changed) this.postState();
  }

  /** Asks about the console at the setting's address; when the web interface came back and the chat is not connected, connects it. */
  async checkConsoleUi() {
    let base;
    try { base = await this.consoleBase(); } catch { return; }
    const was = this.consoleUi && this.consoleUi.state;
    const v = await this.probeConsole(base);
    if (was === "ui_unavailable" && v.state === "ready" && this.connState === "offline" && !this.setupBusy) this.init().catch(() => {});
  }

  /** Says why the console is not shown and OFFERS the browser; nothing is opened unless the person asks. A notification, so it shows without a chat view. */
  async offerBrowser(base, message) {
    const pick = await vscode.window.showInformationMessage(message, "Open in browser");
    if (pick === "Open in browser") await vscode.env.openExternal(vscode.Uri.parse(`${base}/console/`));
  }

  /**
   * The whole CorvinOS console in an editor tab: every page of it, with its real behaviour. A webview cannot hold the console's SameSite=Strict
   * session cookie, so the page is served through console-proxy.js (loopback only, it keeps the cookies itself, and only this tab's iframe holds
   * the capability to use it). `corvinos.console.openIn` = "browser" opens the system browser instead. The address is the setting; a console
   * that does not answer, or cannot be put through the proxy, is reported and the browser is OFFERED, never opened blindly.
   */
  async openConsole(page) {
    // Every open (and every applied address change) takes a new generation; an older one that is still waiting for a health check, the proxy
    // or the external URI stops at its next step, so the tab and the proxy never end on an address the setting no longer holds.
    const gen = (this._consoleGen = (this._consoleGen || 0) + 1);
    this._consoleOpening = gen;
    try { await this._openConsole(gen, page); } finally { if (this._consoleOpening === gen) this._consoleOpening = null; }
  }

  async _openConsole(gen, page = "/console/") {
    const stale = () => gen !== this._consoleGen;
    let base;
    try {
      base = await this.consoleBase();
    } catch (e) {
      if (stale()) return;
      this._dropConsoleTab();                 // its proxy is gone: a tab left on it would be dead
      vscode.window.showInformationMessage(`The console cannot be opened: ${e.message}. Check the setting corvinos.consoleUrl.`);
      return;
    }
    // After a wait: a newer open owns the tab (stop); the setting moved on without one yet (start again on the setting's address).
    const outdated = async () => stale() || (await this.consoleBase().catch(() => null)) !== base || stale();
    const again = () => (stale() ? undefined : this._openConsole(gen, page));
    const probe = await this.probeConsole(base);
    const up = probe.state !== "down";
    if (await outdated()) return again();
    if (probe.state === "ui_unavailable") {
      // The console answers but serves no web interface: the tab says why instead of an iframe with a "Not Found" page, and opens the
      // console by itself the moment /console/ serves (a poll every 3 s). The browser is not offered either: it would show the same page.
      this._showConsoleUnavailable(base, probe);
      return;
    }
    if (!up) {
      this._dropConsoleTab();          // a tab left on an address that does not answer is closed, not left dead
      await this.offerBrowser(base, `The CorvinOS console does not answer at ${base}. Open the CorvinOS chat (it sets CorvinOS up by itself) or check the setting corvinos.consoleUrl, then open the console again.`);
      return;
    }
    if (cfg().get("console.openIn") === "browser") { await vscode.env.openExternal(vscode.Uri.parse(`${base}${page}`)); return; }
    if (this._consolePanel && this._proxy && this._proxy.target === base && !this._consoleMessage && page === "/console/") {
      this._consolePanel.reveal(this._consolePanel.viewColumn ?? vscode.ViewColumn.Active);
      return;
    }
    let proxy;
    try {
      proxy = await this.ensureConsoleProxy(base, gen);
    } catch (e) {
      if (stale()) return;
      this._dropConsoleTab();
      await this.offerBrowser(base, `The console cannot be shown in the editor (${e.message}).`);
      return;
    }
    if (!proxy || (await outdated())) return again();
    const ext = await vscode.env.asExternalUri(vscode.Uri.parse(proxy.entryUrl(page)));   // a remote window forwards the port
    if (await outdated()) return again();
    const frame = `${ext.scheme}://${ext.authority}`;
    let panel = this._consolePanel;
    if (!panel) {
      panel = vscode.window.createWebviewPanel("corvinos.console", "CorvinOS Console", vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
      this._consolePanel = panel;
      // closing the tab ends the proxy (and its capability); the next open starts a new one with a new token. Closed by the person (not by an
      // address that does not answer), an address change later does not bring it back.
      panel.onDidDispose(() => {
        if (this._consolePanel === panel) this._consolePanel = null;
        this._clearConsoleWait();
        this._consoleMessage = false;
        if (!this._droppingTab) this._consoleWanted = 0;
        this.closeConsoleProxy();
      });
      panel.webview.onDidReceiveMessage(async (m) => {
        if (m && (m.type === "external" || m.type === "open")) {
          const to = externalUrl(m.type === "open" ? m : { path: pagePath(m.path) || "/console/" }, await this.consoleBase().catch(() => base));
          if (to) await vscode.env.openExternal(vscode.Uri.parse(to, true));
        }
        if (m && m.type === "retry") this.openConsole().catch(() => {});
        if (m && m.type === "repair") this.repairFromConsoleTab().catch(() => {});
      });
    } else {
      panel.reveal(panel.viewColumn ?? vscode.ViewColumn.Active);
    }
    const nonce = crypto.randomBytes(16).toString("base64");
    this._clearConsoleWait();
    this._consoleMessage = false;
    panel.webview.html = consoleHtml(nonce, frame, ext.toString(true));   // a tab that showed an older address loads the new one here
  }

  _clearConsoleWait() {
    clearInterval(this._consoleWait);
    this._consoleWait = null;
  }

  /**
   * The console tab while the console answers but its web interface is not served: the reason and the next step (never an iframe that
   * would show "Not Found"), Retry, and a poll every 3 s that opens the real console as soon as /console/ serves.
   */
  _showConsoleUnavailable(base, probe) {
    let panel = this._consolePanel;
    if (!panel) {
      panel = vscode.window.createWebviewPanel("corvinos.console", "CorvinOS Console", vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
      this._consolePanel = panel;
      panel.onDidDispose(() => {
        if (this._consolePanel === panel) this._consolePanel = null;
        this._clearConsoleWait();
        this._consoleMessage = false;
        if (!this._droppingTab) this._consoleWanted = 0;
        this.closeConsoleProxy();
      });
      panel.webview.onDidReceiveMessage((m) => {
        if (m && m.type === "retry") this.openConsole().catch(() => {});
        if (m && m.type === "repair") this.repairFromConsoleTab().catch(() => {});
      });
    } else {
      panel.reveal(panel.viewColumn ?? vscode.ViewColumn.Active);
    }
    this._consoleMessage = true;
    panel.webview.html = consoleUnavailableHtml(crypto.randomBytes(16).toString("base64"), probe);
    this._clearConsoleWait();
    let shown = probe;
    this._consoleWait = setInterval(async () => {
      if (this._consolePanel !== panel || !this._consoleMessage) { this._clearConsoleWait(); return; }
      try {
        const now = await this.probeConsole(await this.consoleBase());
        if (this._consolePanel !== panel || !this._consoleMessage) return;
        if (now.state === "ready") { this._clearConsoleWait(); await this.openConsole(); }
        else if (now.state === "ui_unavailable" && (now.kind !== shown.kind || now.repair !== shown.repair)) {
          shown = now;
          panel.webview.html = consoleUnavailableHtml(crypto.randomBytes(16).toString("base64"), now);
        }
      } catch { /* the next tick asks again */ }
    }, 3000);
  }

  /** Repair CorvinOS from the console tab: the same run as the chat view's button (the chat shows its progress). */
  async repairFromConsoleTab() {
    if (!(await this.repairPossible())) {
      vscode.window.showInformationMessage(REPAIR_NO_CHECKOUT);
      return;
    }
    await this.showChat().catch(() => {});
    await this.installCorvin({ repair: true });
  }

  /** Closes the console tab because its address is unusable (not because the person closed it): a later corrected address reopens it. */
  _dropConsoleTab() {
    if (!this._consolePanel) return;
    this._droppingTab = true;
    try { this._consolePanel.dispose(); } finally { this._droppingTab = false; }
  }

  /**
   * `corvinos.consoleUrl` changed. The Settings editor fires on every keystroke (`:87`, `:876`, `:8765`), so the change is applied only once the
   * value has rested for CONSOLE_URL_SETTLE_MS; then the proxy to the old address goes and an open console tab follows to the new one (or closes,
   * with a word). A tab that was open when the editing started is remembered across such a close, so the corrected value opens it again.
   * Resolves when the settled value has been applied.
   */
  consoleUrlChanged() {
    if (this._consolePanel || this._consoleOpening) this._consoleWanted = Date.now() + 120_000;
    clearTimeout(this._urlTimer);
    return new Promise((resolve) => {
      (this._urlWaiters ??= []).push(resolve);
      this._urlTimer = setTimeout(async () => {
        const waiters = this._urlWaiters;
        this._urlWaiters = [];
        try { await this.applyConsoleUrl(); } catch { /* reported by openConsole */ } finally { for (const r of waiters) r(); }
      }, ChatController.CONSOLE_URL_SETTLE_MS);
    });
  }

  async applyConsoleUrl() {
    const want = !!this._consolePanel || (this._consoleWanted || 0) > Date.now();
    this._consoleGen = (this._consoleGen || 0) + 1;       // an open still waiting on the old address stops
    await this.closeConsoleProxy();
    if (!want) return;
    await this.openConsole();
    if (this._consolePanel) this._consoleWanted = 0;
  }

  async closeConsoleProxy() {
    const old = this._proxy;
    this._proxy = null;
    if (old) await old.p.close().catch(() => {});
  }

  /** What the proxy has seen (requests by status, WebSocket upgrades): the evidence a test reads, never shown to a person. */
  consoleStats() { return this._proxy ? { ...this._proxy.p.stats, port: this._proxy.p.port, cookies: [...this._proxy.p.jar.keys()] } : null; }

  /** The proxy to `base`; null when a newer open (generation `gen`) took over while it started, so that open's proxy is the only one listening. */
  async ensureConsoleProxy(base, gen) {
    if (this._proxy && this._proxy.target === base) return this._proxy.p;
    await this.closeConsoleProxy();
    let themeScript = "";
    try { themeScript = fs.readFileSync(path.join(__dirname, "..", "media", "console-theme.js"), "utf8"); } catch { /* the console keeps its own colours */ }
    const p = createConsoleProxy({ target: base, themeScript });          // refuses a console that is not on this computer
    await p.listen();
    if (gen !== undefined && gen !== this._consoleGen) { await p.close().catch(() => {}); return null; }
    const prev = this._proxy;                                             // never overwritten while it still listens
    this._proxy = { target: base, p };
    if (prev) await prev.p.close().catch(() => {});
    return p;
  }

  // ---- navigation: the IDE's own editor, diff view and symbol search ------------------------------------------------

  /** A path from the chat (relative to an open folder, or absolute) as a file inside an open folder; null (and a word to the person) otherwise. */
  async resolveFile(p, hint) {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const quiet = !!(hint && hint.quiet);
    if (!p || p.includes("\0") || (!folders.length && !this.opener)) {
      if (!quiet) this.post({ type: "info", message: folders.length ? "That path is not a file." : "Open a folder first: there is no project folder to look in." });
      return null;
    }
    const candidates = [];
    let leaves = false;                     // a relative path that resolves (through a link) outside the folder
    const absolute = path.isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p);
    if (this.opener && hint && hint.base && !absolute) {      // a link inside a document: from that document's folder first
      const u = await this.opener.find(p, { base: hint.base, quiet: true });
      if (u) return u;
    }
    for (const f of folders) {
      if (absolute) {
        const u = f.uri.scheme === "file" ? vscode.Uri.file(p) : f.uri.with({ path: toUriPath(p) });
        if (await this.insideFolder(f, u)) candidates.push(u);
      } else {
        // "./a", "a/../b" and a leading "../" (out of the folder the assistant worked in, which the editor cannot know) are read lexically;
        // what is left is looked for below every open folder, and insideFolder still decides after following links
        const parts = DocLink.relativeParts(p).parts;
        for (const rel of [parts, parts[0] === f.name ? parts.slice(1) : null]) {      // a multi-root relative path starts with the folder's name
          if (!rel || !rel.length) continue;
          const u = vscode.Uri.joinPath(f.uri, ...rel);
          if (await this.insideFolder(f, u)) candidates.push(u); else leaves = true;
        }
      }
    }
    for (const u of candidates) {
      try {
        const st = await vscode.workspace.fs.stat(u);
        if (st.type & vscode.FileType.File) return u;
      } catch { /* try the next folder */ }
    }
    // The console shortens the file of a tool card to its NAME (its own privacy rule), so `limits.py` may live in any sub folder.
    // A path that is not where the assistant said (it worked in a sub folder, or the open folder is a parent) is looked for as a SUFFIX below
    // the open folders: `docs/a.md` finds `pkg/docs/a.md`. Several hits: a click asks which one, nothing is guessed.
    if (!absolute && !quiet) {
      const tail = DocLink.relativeParts(p).parts.join("/");
      const found = tail ? await this.findByName(tail, hint) : null;
      if (found && this.opener && hint && hint.diff && !hint.truncated && !(await this.fitsDiff(found, hint.diff))) {
        // same name, other content: another checkout may hold the file that was really changed
        const other = await this.opener.find(p, { fits: (u) => this.fitsDiff(u, hint.diff), mustFit: true });
        if (other) return other;
      }
      if (found) return found;
      if (found === false) return null;                      // the person was asked and picked nothing: already said
    }
    if (this.opener) {
      const known = await this.opener.find(p, { quiet, base: hint && hint.base, fits: hint && hint.diff && !hint.truncated ? (u) => this.fitsDiff(u, hint.diff) : null });
      if (known) return known;
      if (known === false) return null;                      // the person was asked and said no
    }
    if (!quiet) this.say((absolute || leaves) && !candidates.length && !this.opener ? `${p} is outside the open folders, so it is not opened from here.` : `${p} does not exist (any more) in the open folders${this.opener ? " or in a repository this window knows" : ""}.`);
    return null;
  }

  /** A link clicked in another view (side chat, a plugin's window): handled as if it stood in the chat. */
  async followLink(m) {
    if (m.type === "openRef") {
      if (this.nav && typeof m.ref === "string" && m.ref.length <= 200) await this.nav.openRef({ ref: m.ref });
      return;
    }
    await this.onMessage(m);
  }

  /** Does the change still sit in this file as the console reported it? */
  async fitsDiff(uri, diffText) {
    const { parseUnified, reverseApply } = await loadDiff();
    try { return reverseApply(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8"), parseUnified(diffText)).ok; } catch { return false; }
  }

  /** A word to the person: in the chat, and as a notification when the chat is not on screen (a click in another view). */
  say(message) {
    this.post({ type: "info", message });
    if (this.opener && !(this.view && this.view.visible) && !(this.panel && this.panel.visible)) vscode.window.showInformationMessage(message);
  }

  /**
   * Inside the folder AFTER following links (a relative `l/id_rsa` with `l -> ~/.ssh` in the repository leaves it). A remote folder has no
   * local realpath: there its URI path is compared (a Windows path `C:\\x` as `/C:/x`, the drive letter without case), and a path that
   * runs through a symbolic link below the folder (workspace.fs.stat reports the link bit of each part) is refused.
   */
  async insideFolder(folder, u) {
    if (folder.uri.scheme === "file") {
      const rel = path.relative(this.realpath(folder.uri.fsPath), this.realpath(u.fsPath));
      return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
    }
    if (!uriPathInside(folder.uri.path, u.path)) return false;
    const base = String(folder.uri.path).replace(/\/$/, "");
    let cur = base;
    for (const part of String(u.path).slice(base.length + 1).split("/").filter(Boolean)) {
      cur = `${cur}/${part}`;
      let st;
      try { st = await vscode.workspace.fs.stat(u.with({ path: cur })); } catch { return true; }   // missing: nothing to follow, the open fails
      if (st.type & vscode.FileType.SymbolicLink) return false;
    }
    return true;
  }

  /**
   * A bare file name looked up in the open folders (build and tool folders skipped). Several files with that name: when the change is
   * known, only those that still contain it at the reported place are kept; of what is left the most recently changed one wins, and
   * the person is told. Returns null when nothing matches.
   */
  async findByName(name, hint) {
    if (!/^[^*?{}\[\]!\\\u0000-\u001f]{1,300}$/.test(name) || name.split("/").includes("..")) return null;
    let hits = [];
    try {
      // the folders the knowledge-base navigation never walks (ONE list for both hosts: shared/nav/walk-skip.json)
      hits = await vscode.workspace.findFiles(`**/${name}`, `{${[...require("../lib/kb-walk.js").SKIP.names.map((n) => `**/${n}/**`), ...require("../lib/kb-walk.js").SKIP.paths.map((q) => `${q}/**`)].join(",")}}`, 40);
    } catch { return null; }
    // findFiles follows symbolic links: every hit must lie inside an open folder after following them, like a typed path.
    const folders = vscode.workspace.workspaceFolders ?? [];
    const kept = [];
    for (const u of hits) {
      for (const f of folders) {
        if (await this.insideFolder(f, u)) { kept.push(u); break; }
      }
    }
    hits = kept;
    if (!hits.length) return null;
    if (hint && hint.diff && !hint.truncated && hits.length > 1) {
      const { parseUnified, reverseApply } = await loadDiff();
      const hunks = parseUnified(hint.diff);
      const fits = [];
      for (const u of hits) {
        try {
          if (reverseApply(Buffer.from(await vscode.workspace.fs.readFile(u)).toString("utf8"), hunks).ok) fits.push(u);
        } catch { /* unreadable: not a candidate */ }
      }
      if (fits.length) hits = fits;
    }
    if (hits.length === 1) return hits[0];
    if (hint && hint.pick) {
      // a click on a link: the person decides, with the folder each file lies in (a guess would open the wrong document silently)
      const items = hits.map((u) => ({ label: path.basename(u.path), description: vscode.workspace.asRelativePath(u, true), uri: u }));
      const sel = await vscode.window.showQuickPick(items, { placeHolder: `${hits.length} files match ${name}: which one should open?`, matchOnDescription: true });
      if (!sel) { this.post({ type: "info", message: `${name} was not opened: ${hits.length} files match it and none was picked.` }); return false; }
      return sel.uri;
    }
    const dated = [];
    for (const u of hits) {
      try { dated.push({ u, t: (await vscode.workspace.fs.stat(u)).mtime }); } catch { /* gone meanwhile */ }
    }
    dated.sort((a, b) => b.t - a.t);
    if (!dated.length) return null;
    this.post({ type: "info", message: `${hits.length} files are called ${name}; opened the most recently changed one (${vscode.workspace.asRelativePath(dated[0].u)}).` });
    return dated[0].u;
  }

  /** Like resolveFile, but a folder is fine too (for "show in the explorer"). Same rules: inside the open folders only, never "..". */
  async resolveFolderOrFile(p, base) {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const rel = String(p || "").replace(/\\/g, "/").split("/").filter(Boolean);
    if (this.opener && rel.length && !String(p).includes("\0")) {
      const u = path.isAbsolute(p) || !folders.length || base ? await this.opener.find(p, { base, quiet: !path.isAbsolute(p) && !!folders.length }) : null;
      if (u || path.isAbsolute(p)) return u || null;
    }
    if (!rel.length || rel.includes("..") || String(p).includes("\0") || path.isAbsolute(p) || !folders.length) {
      this.post({ type: "info", message: "That path is not inside the open folders." });
      return null;
    }
    for (const f of folders) {
      for (const parts of [rel, rel[0] === f.name ? rel.slice(1) : null]) {
        if (!parts || !parts.length) continue;
        const u = vscode.Uri.joinPath(f.uri, ...parts);
        try { await vscode.workspace.fs.stat(u); return u; } catch { /* try the next */ }
      }
    }
    const known = this.opener ? await this.opener.find(p, { base }) : null;
    if (known) return known;
    if (known === null) this.say(`${p} does not exist (any more) in the open folders.`);
    return null;
  }

  /** Column for a file: next to the chat when the chat is an editor tab, otherwise where the person is already editing. */
  editorColumn() {
    return vscode.window.visibleTextEditors[0]?.viewColumn ?? vscode.ViewColumn.Beside;
  }

  /**
   * The folders a path from a knowledge base's `paths:` is relative to (ADR-2351: never "any open folder" when the reference names a KB):
   * a project's own registered folder, or for `corvin` the open checkout of Corvin's source. `undefined` when the project is unknown.
   */
  async kbProjectBases(pid) {
    if (pid === "corvin") {
      return (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file" && isCorvinSource(f.uri.fsPath)).map((f) => f.uri);
    }
    let list = this.nav && this.nav.projects.length ? this.nav.projects : null;
    if (!list || !list.some((x) => x.id === pid)) {
      try { list = this.client ? await this.client.listProjects() : this.nav ? (await this.nav.refresh("openAt"), this.nav.projects) : []; } catch { list = []; }
    }
    const proj = (list || []).find((x) => x && x.id === pid);
    return proj && typeof proj.path === "string" && path.isAbsolute(proj.path) ? [vscode.Uri.file(proj.path)] : undefined;
  }

  async openAt(p, line, col, kbProject, extra) {
    let uri = null;
    if (typeof p === "string" && p.startsWith("repo:")) {
      // repo:<Repo>/<path>: only in the folder mapped to that repository, never in any other open folder
      const r = KbRefs.parseRef(p);
      if (!r || r.kind !== "repoPath" || !this.nav) { this.post({ type: "info", message: `${p} is not a path this window can open.` }); return; }
      uri = await this.nav.uriForRepoPath(r);
      if (!uri) return;
      line = Number.isFinite(line) && line > 1 ? line : r.line;
    } else if (kbProject && !path.isAbsolute(p) && !/^[A-Za-z]:[\\/]/.test(p)) {
      const parts = p.replace(/\\/g, "/").split("/").filter(Boolean);
      const bases = parts.includes("..") ? [] : await this.kbProjectBases(kbProject);
      for (const base of bases || []) {
        const cand = await this.resolveFile(vscode.Uri.joinPath(base, ...parts).fsPath, { quiet: true });
        if (cand) { uri = cand; break; }
      }
      if (!uri) this.post({ type: "info", message: bases === undefined
        ? `The project "${kbProject}" is not registered here; ${p} was resolved in the open folders.`
        : `${p} is not in the folder of "${kbProject}" here; it was resolved in the open folders.` });
    }
    uri = uri || await this.resolveFile(p, { pick: true, base: extra && extra.base });
    if (!uri) return;
    if (this.opener && await this.opener.present(uri, { line, ...extra })) return;
    if (DocLink.opensInViewer(uri.path)) {
      // an image, a PDF, a notebook: the IDE's own viewer, not the text editor (which refuses a binary file)
      try { await vscode.commands.executeCommand("vscode.open", uri, { preview: true, viewColumn: this.editorColumn() }); }
      catch (e) { this.post({ type: "info", message: `${p} could not be opened: ${e.message}` }); }
      return;
    }
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      const ed = await vscode.window.showTextDocument(doc, { preview: true, viewColumn: this.editorColumn() });
      const clampLine = (n) => Math.min(Math.max((Number.isFinite(n) ? Math.trunc(n) : 1) - 1, 0), Math.max(doc.lineCount - 1, 0));
      let l = clampLine(line);
      const anchor = extra && typeof extra.anchor === "string" ? extra.anchor : "";
      if (anchor && !(Number.isFinite(line) && line > 1)) {
        // "doc.md#some-heading": the line of that heading; not found = the top, and the person is told (never a silent miss)
        const at = DocLink.anchorLine(doc.getText(), anchor);
        if (at) l = clampLine(at);
        else this.post({ type: "info", message: `${vscode.workspace.asRelativePath(uri, false)} was opened, but it has no section "${anchor}".` });
      }
      const c = Math.min(Math.max((Number.isFinite(col) ? Math.trunc(col) : 1) - 1, 0), doc.lineAt(l).text.length);
      const pos = new vscode.Position(l, c);
      // A real selection (not only a scroll): the IDE's breadcrumbs, outline and "go back" follow the cursor. A range (#L10-L20) selects its lines.
      const endLine = extra && Number.isFinite(extra.endLine) && extra.endLine > l + 1 ? clampLine(extra.endLine) : -1;
      ed.selection = endLine > l ? new vscode.Selection(new vscode.Position(l, 0), new vscode.Position(endLine, doc.lineAt(endLine).text.length)) : new vscode.Selection(pos, pos);
      ed.revealRange(new vscode.Range(pos, endLine > l ? new vscode.Position(endLine, 0) : pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    } catch (e) {
      // not text after all (an archive, a database): whatever VS Code has for it
      try { await vscode.commands.executeCommand("vscode.open", uri, { preview: true, viewColumn: this.editorColumn() }); }
      catch { this.say(`${p} could not be opened: ${e.message}`); }
    }
  }

  /** The change as the IDE's side-by-side diff: before (rebuilt from the console's hunks) on the left, the file as it is now on the right. */
  async openDiff(p, diffText, truncated, line) {
    const uri = await this.resolveFile(p, { diff: diffText, truncated });
    if (!uri) return;
    const { parseUnified, reverseApply, firstChangedLine } = await loadDiff();
    const hunks = truncated ? [] : parseUnified(diffText);
    const at = firstChangedLine(hunks) || line || 1;
    let rebuilt = { ok: false, reason: truncated ? "the console shortened this change" : "no change to show" };
    if (hunks.length) {
      try {
        const now = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
        rebuilt = reverseApply(now, hunks);
      } catch (e) {
        rebuilt = { ok: false, reason: e.message };
      }
    }
    if (!rebuilt.ok) {
      if (this.opener && uri.scheme === "file") { await this.opener.diff(uri.fsPath); return; }      // git still knows the earlier version
      this.post({ type: "info", message: `The side-by-side view is not available (${rebuilt.reason}); the file is opened at the change.` });
      await this.openAt(p, line || at, 1);
      return;
    }
    const id = String(++beforeSeq);
    beforeDocs.set(id, rebuilt.before);
    while (beforeDocs.size > 20) beforeDocs.delete(beforeDocs.keys().next().value);
    const name = path.basename(uri.path);
    const left = vscode.Uri.from({ scheme: BEFORE_SCHEME, path: `/${name}`, query: id });
    const pos = new vscode.Position(Math.max(at - 1, 0), 0);
    await showDiff(left, uri, `${name} (before the change) ↔ ${name}`, { viewColumn: this.editorColumn(), selection: new vscode.Range(pos, pos) });
  }

  /** Go to a name from the answer with the IDE's own symbol search: one match opens it, several are offered, none opens Go to Symbol prefilled. */
  async gotoSymbol(name) {
    const full = name.replace(/\(\)$/, "");
    const last = full.split(".").pop();
    if (!last || !/^[\w$]+$/.test(last)) return;
    let hits = [];
    try {
      hits = (await vscode.commands.executeCommand("vscode.executeWorkspaceSymbolProvider", last)) || [];
    } catch { /* no language service answered: the search box below takes over */ }
    const container = full.includes(".") ? full.split(".").slice(-2, -1)[0] : "";
    let exact = hits.filter((h) => h.name === last || h.name.startsWith(`${last}(`));
    if (container && exact.some((h) => (h.containerName || "").includes(container))) exact = exact.filter((h) => (h.containerName || "").includes(container));
    if (!exact.length) {
      await vscode.commands.executeCommand("workbench.action.quickOpen", `#${last}`);
      return;
    }
    let pick = exact[0];
    if (exact.length > 1) {
      const chosen = await vscode.window.showQuickPick(exact.slice(0, 50).map((h) => ({
        label: h.name, description: h.containerName || "", detail: `${vscode.workspace.asRelativePath(h.location.uri)}:${h.location.range.start.line + 1}`, h })),
        { placeHolder: `${exact.length} matches for ${last}`, matchOnDetail: true });
      if (!chosen) return;
      pick = chosen.h;
    }
    const doc = await vscode.workspace.openTextDocument(pick.location.uri);
    const ed = await vscode.window.showTextDocument(doc, { preview: true, viewColumn: this.editorColumn() });
    ed.selection = new vscode.Selection(pick.location.range.start, pick.location.range.start);
    ed.revealRange(pick.location.range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  // ---- readiness and project --------------------------------------------

  workspaceFolder() {
    const f = vscode.workspace.workspaceFolders?.[0];
    return f && f.uri.scheme === "file" ? { name: f.name, path: f.uri.fsPath } : null;
  }

  realpath(p) {
    // the native form also gives the real case of a path on Windows and macOS (a drive letter, a folder typed in another case)
    try { return (fs.realpathSync.native || fs.realpathSync)(p); } catch { return p; }
  }

  /** What must be true for the chat to work well, with one action per open item. */
  async computeReadiness() {
    const items = [];
    const folder = this.workspaceFolder();
    const { findExecutable } = await loadSetup();
    const st = await claudeStatus((n) => findExecutable(n));
    if (st.unknown) {
      items.push({ id: "claude", label: "Claude Code", state: "warn", detail: "did not answer in time, so its state is unknown. Check it in a terminal (claude auth status)." });
    } else if (!st.installed) {
      items.push({ id: "claude", label: "Claude Code", state: "todo", detail: st.broken ? "does not start. Reinstall it." : `is not installed. The chat runs on it. One click runs Anthropic\u2019s installer in a terminal (${claudeInstallCommand().display}).`, action: { id: "claude_install", label: "Install Claude Code" } });
    } else if (!st.loggedIn) {
      items.push({ id: "claude", label: "Claude Code", state: "todo", detail: "is installed but not signed in.", action: { id: "claude_login", label: "Sign in" } });
    } else {
      items.push({ id: "claude", label: "Claude Code", state: "ok", detail: "is ready." });
    }
    if (st.version) items[items.length - 1].version = st.version;     // the connection row names it (Claude Code 2.1.3 · ready)
    try {
      const v = await this.client.api("GET", "/v1/console/voice/status");
      const ready = (group) => Object.values(v?.[group] ?? {}).some((x) => x && x.ready === true);
      const tts = ready("tts");
      const stt = ready("stt");
      const loading = /downloading/i.test(String(v?.stt?.local?.detail ?? ""));
      // CorvinOS says where its own ffmpeg is. No recorder yet? it may have arrived with the installation since the chat connected
      if (typeof v?.ffmpeg === "string" && v.ffmpeg && v.ffmpeg !== this.consoleFfmpeg) {
        this.consoleFfmpeg = v.ffmpeg;
        await this.context.globalState.update(KEY_FFMPEG, v.ffmpeg);      // the next window has a microphone from its first moment
      }
      if (!this.voiceIn) {
        this.voiceIn = !!(await detect(cfg().get("voice.inputDevice"), installRoots(), this.consoleFfmpeg));
        if (this.voiceIn) this.postState();
      }
      const noStt = loading ? "is ready; speech input is being set up (the speech model is downloading)."
        : !stt ? "is ready; speech input is not (set it up in the console under Voice)."
          : findFfmpeg(installRoots(), this.consoleFfmpeg) ? "is ready; speech input needs a microphone, and none was found (connect one, or allow microphone access)."
            : "is ready; speech input needs a microphone recorder (install ffmpeg).";
      items.push(tts && stt && this.voiceIn
        ? { id: "voice", label: "Voice summary", state: "ok", detail: "and speech input are ready." }
        : { id: "voice", label: "Voice summary", state: tts ? "warn" : "todo", detail: tts ? noStt : "has no speech engine ready (set one up in the console under Voice)." });
    } catch { /* the console is up; voice status is optional */ }
    const remote = vscode.workspace.workspaceFolders?.[0] && vscode.workspace.workspaceFolders[0].uri.scheme !== "file";
    let known = true;
    let proj = null;
    let docsOccupied = false;
    let builtinPending = null;
    if (remote) {
      known = false;
      items.push({ id: "project", label: "Project", state: "warn", detail: "This folder is on a remote machine. Corvin projects live on this computer, so setup is offered for local folders only." });
    } else if (!folder) {
      items.push({ id: "project", label: "Project", state: "warn", detail: "No folder is open.", action: { id: "project", label: "New project..." } });
    } else {
      try {
        // Corvin's own source folder is no project: its knowledge and tasks live in the built-in Corvin project, which this chat gets instead.
        if (isCorvinSource(folder.path)) {
          const b = await this.builtinProject();
          if (b && b.state === "pending") builtinPending = b; else proj = b;
        } else {
          proj = await this.client.projectAt(folder.path, (p) => this.realpath(p));
        }
      } catch (e) {
        // A console that cannot answer is not "this folder is not a project": no setup is offered on a guess.
        known = false;
        items.push({ id: "project", label: "Project", state: "warn", detail: `The project status could not be read: ${e.message}` });
      }
      const { docsState } = await loadSetup();
      docsOccupied = known && !isCorvinSource(folder.path) && docsState(folder.path) === "occupied" && !(proj && proj.kb);
      if (known && docsOccupied) {
        items.push({ id: "project", label: "Project", state: "warn", detail: DOCS_OCCUPIED, action: { id: "recheck", label: "Check again" } });
      } else if (known && !proj && isCorvinSource(folder.path)) {
        items.push({ id: "project", label: "Project", state: "warn", detail: builtinPending && builtinPending.reason ? builtinPending.reason : "The console has no built-in Corvin project, so this chat cannot be connected to Corvin's knowledge and tasks." });
      } else if (known && !proj) {
        items.push({ id: "project", label: "Project", state: "warn", detail: `"${folder.name}" is not a Corvin project yet: no knowledge base, tasks or rules.`, action: { id: "project", label: "Set up project" } });
      } else if (known && proj.builtin === true) {
        items.push({ id: "project", label: "Project", state: "ok", detail: `"${proj.title || proj.id}" is attached to this chat: Corvin's own knowledge base and tasks.` });
      } else if (known) {
        const missingKb = !proj.kb;
        const readOnly = proj.assistant_access !== "write";
        if (missingKb) items.push({ id: "project", label: "Project", state: "warn", detail: `"${proj.title || proj.id}" has no knowledge base yet.`, action: { id: "project", label: "Complete setup" } });
        else if (readOnly) items.push({ id: "project", label: "Project", state: "warn", detail: `"${proj.title || proj.id}" is set up, but Corvin may only read it. Allowing edits lets the assistant create and change files in this folder; the console\u2019s data rules still apply.`, action: { id: "allow_write", label: "Allow Corvin to edit files" } });
        else items.push({ id: "project", label: "Project", state: "ok", detail: `"${proj.title || proj.id}" is set up with a knowledge base and tasks.` });
      }
    }
    // Not assigned here: only the newest run (refreshReadiness, after its generation checks) may set this.project.
    return { items, known, proj, workspace: { ...(folder ?? { name: "", path: null }), projectId: proj ? proj.id : null, docsOccupied, canConvert: !!folder && known && !proj && !docsOccupied && !remote && !isCorvinSource(folder?.path), corvinSource: !!folder && !remote && isCorvinSource(folder.path) } };
  }

  /** The console's built-in Corvin project (listed with `builtin: true`), or null when the console has none. */
  async builtinProject() {
    const list = await this.client.listProjects();
    return list.find((p) => p.builtin === true || p.id === "corvin") ?? null;
  }

  async refreshReadiness() {
    if (!this.view || !this.client || this.connState === "offline") return;
    const gen = this._gen;
    const seq = (this._readySeq = (this._readySeq ?? 0) + 1);      // a slow earlier run must not overwrite a later one
    try {
      const r = await this.computeReadiness();
      if (gen !== this._gen || seq !== this._readySeq) return;
      if (r.known) this.project = r.proj;
      this.post({ type: "readiness", items: r.items, workspace: r.workspace });
      this.recheckVoice(r.items);
      await this.ensureAttached();
    } catch (e) {
      this.post({ type: "info", message: `Setup check failed: ${e.message}` });
    }
  }

  /** While voice is still being set up (a model downloads) the setup check looks again by itself, for up to 20 minutes. */
  recheckVoice(items) {
    clearTimeout(this._voiceTimer);
    const voice = items.find((i) => i.id === "voice");
    if (voice?.state === "ok") { this._voiceTries = 0; return; }      // no voice item = its status could not be read: look again too
    if ((this._voiceTries = (this._voiceTries ?? 0) + 1) > 60) return;
    this._voiceTimer = setTimeout(() => { this.refreshReadiness().then(() => this.postState()).catch(() => {}); }, 20_000);
    this._voiceTimer.unref?.();
  }

  /** Connects the open chat to the folder's Corvin project, so the assistant sees its rules and files. */
  /** What the Settings area shows: where the chat opens and which project this chat works in. */
  /** The cost and efficiency figures of a chat for its chip. A failed read clears the chip (data: null): a figure is never invented. */
  async postEfficiency(sid) {
    if (!this.client || !sid || sid !== this.sid) return;
    let data = null;
    try { data = await this.client.chatEfficiency(sid); } catch { /* console without the route, or offline: no chip */ }
    if (sid === this.sid) this.post({ type: "efficiency", sid, data });
  }

  async postSettings() {
    let project = null;
    if (this.client && this.sid) {
      try {
        const a = await this.client.chatAttachment(this.sid);
        if (a && a.project_id) project = { id: a.project_id, title: a.title || a.project_id };
      } catch { /* shown as "none" */ }
    }
    this.nav?.setChatProject(project && project.id);
    this.post({ type: "settings", location: cfg().get("chat.location") || "left", canPlace: true, project,
      folderIsProject: !!this.project, hasFolder: !!this.workspaceFolder() });
  }

  /** What the workbench views need: the project of this chat, the project of the open folder, the path separator. */
  async postWorkbenchContext() {
    let attached = null;
    if (this.client && this.sid) {
      try {
        const a = await this.client.chatAttachment(this.sid);
        if (a && a.project_id) attached = { id: a.project_id, title: a.title || a.project_id };
      } catch { /* shown as none */ }
    }
    this.nav?.setChatProject(attached && attached.id);
    this.post({ type: "wbContext", attached, folder: this.project ? { id: this.project.id } : null, sep: path.sep });
  }

  /**
   * Full screen: the chat moves into an editor tab, the side bars close and the editor group is maximized. Pressed again, the group
   * is restored and a chat that came from a side bar goes back there (which shows that side bar again).
   */
  async toggleFullscreen() {
    const run = async (id) => { try { await vscode.commands.executeCommand(id); } catch { /* not in this VS Code version */ } };
    if (!this._full) {
      const v = this.view;
      this._fullFrom = v && v === this.panel ? "editor" : v && v.viewType === "corvinos.chat" ? "left" : "right";
      this._fullOwnsTab = !this.panel;              // a chat tab the person had open before stays open afterwards
      this.openInEditor();
      this.panel?.reveal(this.panel.viewColumn, false);
      await run("workbench.action.closeSidebar");
      await run("workbench.action.closeAuxiliaryBar");
      await run("workbench.action.toggleMaximizeEditorGroup");
      this._full = true;
    } else {
      this._full = false;
      // Only a TOGGLE exists (VS Code 1.150 has no "restore"/"unmaximize" command), and whether a group is maximized is a context key
      // (editorPartMaximizedEditorGroup) that an extension cannot read. So when the person restored the group themselves, this click maximizes
      // it again instead of leaving it; the chat still returns to its side bar and a second click restores. Kept as is, said here.
      await run("workbench.action.toggleMaximizeEditorGroup");
      if (this._fullFrom && this._fullFrom !== "editor") {
        const from = this._fullFrom;
        if (this._fullOwnsTab && this.panel) this.panel.dispose();
        await this.showChat(from);
      }
    }
    for (const s of this.surfaces) s.webview.postMessage({ type: "fullscreen", on: this._full });
  }

  /**
   * Opens a knowledge entity's own Markdown file. The folder is the console's knowledge base of that project (its `repo_path`), the
   * entity's file name comes from the graph; the result must lie inside that knowledge base AND inside the registered project folder.
   */
  async openKbFile(pid, uid) {
    if (!this.client || !/^[a-z0-9][a-z0-9-]{0,27}$/.test(pid) || !/^[0-9A-Z]{26}$/.test(uid)) return;
    try {
      const projects = await this.client.listProjects();
      const proj = projects.find((p) => p.id === pid);
      if (!proj || typeof proj.path !== "string") throw new Error("the project is not registered");
      const g = await this.client._request("GET", `/v1/console/plugins/corvin-knowledge/graph?project=${pid}`);
      const ent = (g && Array.isArray(g.entities) ? g.entities : []).find((e) => e && e.id === uid);
      if (!ent || typeof ent.file !== "string" || !/^[\w.-]{1,200}\.md$/.test(ent.file)) throw new Error("the entry has no file");
      const repo = typeof g.repo_path === "string" ? g.repo_path : "";
      if (!path.isAbsolute(repo)) throw new Error("the knowledge base has no folder");
      // one containment rule for the reader's button, F12, the editor links and the URI handler (kbnav.locateKbFile)
      const found = locateKbFile({ repo, home: proj.path, type: ent.type, file: ent.file });
      if (found) {
        if (this.opener && await this.opener.present(vscode.Uri.file(found))) return;
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(found));
        await vscode.window.showTextDocument(doc, { preview: true, viewColumn: this.editorColumn() });
        return;
      }
      throw new Error(`${ent.file} was not found in the knowledge base`);
    } catch (e) {
      this.post({ type: "info", message: `The file could not be opened: ${e.message}` });
    }
  }

  /** The person's own choice of project for a chat is kept per chat; the folder's project is attached only where they chose nothing. */
  projectChoice(sid) { return this.context.globalState.get(`corvinos.project.${sid}`); }

  /** Lets the person pick any project of the console (or none) for the open chat. */
  async pickProject() {
    if (!this.client || !this.sid) return;
    let list;
    try { list = await this.client.listProjects(); } catch (e) { this.post({ type: "error", message: `The projects could not be listed: ${e.message}` }); return; }
    const items = [{ label: "$(circle-slash) No project", description: "the chat runs without one", pid: null },
      ...list.map((p) => ({ label: p.title || p.id, description: p.id, detail: p.display_path || p.path || "", pid: p.id }))];
    const pick = await vscode.window.showQuickPick(items, { placeHolder: "Which Corvin project should this chat work in?", matchOnDescription: true, matchOnDetail: true });
    if (pick) await this.chooseProject(pick.pid);
  }

  async chooseProject(pid) {
    if (!this.client || !this.sid) return;
    const sid = this.sid;
    try {
      if (pid) await this.client.attachProject(pid, sid);
      else await this.client.detachProject(sid);
      await this.context.globalState.update(`corvinos.project.${sid}`, pid || "none");
      this._attachedKey = pid ? `${sid}:${pid}` : null;
      this.post({ type: "info", message: pid ? `This chat now works in the project "${pid}".` : "This chat now runs without a project." });
    } catch (e) {
      // the project's own facts go along, so the view can say why it cannot be attached (being set up, or its own reason)
      const proj = pid ? (await this.client.listProjects().catch(() => [])).find((p) => p && p.id === pid) : null;
      this.post({ type: "error", message: `The project could not be changed: ${e.message}`, project: projectFacts(proj) });
    }
    await this.postSettings();
  }

  async ensureAttached() {
    if (!this.project || !this.sid || !this.client) return;
    if (this.projectChoice(this.sid)) return;             // the person chose for this chat (a project or none): never override it
    // Read once, before the await: the person may switch chats while the call is running.
    const sid = this.sid;
    const pid = this.project.id;
    const key = `${sid}:${pid}`;
    if (this._attachedKey === key) return;
    try {
      await this.client.attachProject(pid, sid);
      this._attachedKey = key;
    } catch (e) {
      this.post({ type: "info", message: `The chat could not be connected to the project: ${e.message}`, project: projectFacts(this.project) });
      return;
    }
    // The views follow the chat's new project at once (a folder just made a CorvinOS project showed the old project's tasks until a
    // manual refresh): the page learns the attachment and the settings name it.
    if (this.sid === sid) {
      await this.postWorkbenchContext();
      await this.postSettings();
    }
  }

  /** Re-checks every few seconds until Claude Code is installed and signed in (or 15 minutes pass). */
  watchClaude() {
    clearInterval(this._claudeWatch);
    const until = Date.now() + 15 * 60_000;
    let checking = false;
    this._claudeWatch = setInterval(async () => {
      if (Date.now() > until || !this.view) { clearInterval(this._claudeWatch); return; }
      if (checking) return; // a check can take up to 30 s: never two at once
      checking = true;
      try {
        const { findExecutable } = await loadSetup();
        const st = await claudeStatus((n) => findExecutable(n));
        if (st.installed && st.loggedIn && !st.unknown) {
          clearInterval(this._claudeWatch);
          this.refreshReadiness();
        }
      } finally {
        checking = false;
      }
    }, 5000);
  }

  async fix(id) {
    if (id === "claude_install") {
      if (this._claudeInstalling) return;               // one installer at a time: a second click while the question or the install is open
      this._claudeInstalling = true;
      const c = claudeInstallCommand();
      // No second question: the person pressed "Install Claude Code", and the row says what runs (the exact command, in its detail).
      const term = vscode.window.createTerminal({ name: "Claude Code install", shellPath: c.shell, shellArgs: c.args, ...installerWhere() });
      term.show();
      this.watchClaude();
      // Each install owns its lock by a generation number: a finished install's watcher or 30-minute timer never unlocks a later one.
      const gen = this._claudeInstallGen = (this._claudeInstallGen || 0) + 1;
      const unlock = () => { if (this._claudeInstallGen === gen) this._claudeInstalling = false; };
      // its terminal stays open on a failure: say so instead of polling for a Claude Code that will not appear
      let ended = false;
      const failWatch = setInterval(() => {
        const st = term.exitStatus;
        if (!st || ended) return;
        ended = true;
        clearInterval(failWatch);
        unlock();
        if (st.code) this.post({ type: "error", message: `Claude Code could not be installed (exit code ${st.code}). The terminal says why (network, proxy); fix that, then press Install again.` });
        this.refreshReadiness();
      }, 1500);
      setTimeout(() => { clearInterval(failWatch); unlock(); }, 30 * 60_000);
      this.context.subscriptions.push({ dispose: () => clearInterval(failWatch) });
    } else if (id === "recheck") {
      await this.refreshReadiness();
    } else if (id === "claude_login") {
      // By its absolute path with fixed arguments (never typed into a shell): see loginTerminal in claude.js.
      const { findExecutable } = await loadSetup();
      const bin = findExecutable("claude");
      if (!bin) { await this.refreshReadiness(); return; }
      const term = vscode.window.createTerminal(loginTerminal(bin));
      term.show();
      this.watchClaude();
    } else if (id === "allow_write" && this.project) {
      // No dialog: pressing "Allow Corvin to edit files" is the explicit choice (the row says what it allows), and the console still needs
      // its own `confirm: true`, which only this press sends.
      try {
        await this.client.api("PUT", `/v1/console/projects/${this.project.id}/settings`, { assistant_access: "write", confirm: true });
      } catch (e) {
        this.post({ type: "error", message: e.message });
      }
      this._attachedKey = null;
      await this.refreshReadiness();
    }
  }

  /**
   * Polls the console until it answers, then connects. `needReady` (a repair run): until the console REALLY serves its web interface - it
   * answers its API all along, so "answers" would end the repair at once and leave the view on the missing web interface.
   */
  async waitForConsole(maxMinutes, { needReady = false, stillStarting = null, hardMaxMinutes = 0, onTimeout = null } = {}) {
    clearInterval(this._poll);
    let until = Date.now() + maxMinutes * 60_000;
    // `stillStarting`: the start that is being waited for still runs (its process lives) - a slow first boot (a large audit chain to verify,
    // many plugins, a web build) is waited for up to `hardMaxMinutes`, instead of being declared failed and replaced by an installer run
    // that stops it.
    const hardUntil = Date.now() + Math.max(maxMinutes, hardMaxMinutes) * 60_000;
    const { validateBaseUrl } = await loadClient();
    let base;
    try {
      base = validateBaseUrl(cfg().get("consoleUrl"));
    } catch (e) {
      // no poll can ever find a console at this address: the run must not stay busy waiting for one
      this.setupBusy = null;
      this.setup = { ...this.setup, errorKind: "address", hint: `${e.message} (setting: corvinos.consoleUrl)`, hintKind: "precheck" };
      this.postState();
      return;
    }
    this._poll = setInterval(async () => {
      if (Date.now() > until && stillStarting && Date.now() < hardUntil) {
        if (this._stillAsking) return;                  // one look at a time: the tick that asks decides
        this._stillAsking = true;
        let still = false;
        try { still = !!(await stillStarting()); } catch { still = false; } finally { this._stillAsking = false; }
        if (still) until = Math.min(hardUntil, Date.now() + 60_000);
      }
      if (Date.now() > until) {
        clearInterval(this._poll);
        this._poll = null;
        this.setupBusy = null;
        this.setup = { ...this.setup, hint: (onTimeout && onTimeout()) || "The console did not come up. Check the terminal output, then retry.", hintKind: "run" };
        this.postState();
        return;
      }
      const verdict = await this.probeConsole(base);   // the full check: something of CorvinOS answers (ready or not, the view says which)
      const ok = needReady ? verdict.state === "ready" : verdict.state !== "down";
      await this.refreshProgress(verdict.state !== "down").catch(() => {});
      if (ok) {
        clearInterval(this._poll);
        this._poll = null;
        // The run is over: the console answers. Whatever init() meets now (a refused login, a 500) is a connection error, and a
        // still-"starting" run would lock the view on Starting with no buttons (goOffline spares a run of the last minute).
        this.setupBusy = null;
        if (this.connState === "connected") this.postState();
        else await this.init();
      }
    }, 3000);
  }

  /**
   * Repair runs the installer on the install folder (corvinos.install.directory, default ~/CorvinOS): only when that folder holds the
   * CorvinOS download. Someone who installed CorvinOS elsewhere would otherwise get a second copy cloned there.
   */
  async repairPossible() {
    const { installProgress, defaultInstallDir } = await loadSetup();
    const dir = installationOf(await loadSetup()).dir;
    return installProgress({ dir }).checkout;
  }

  /** Re-reads how far the setup has come (download complete, corvinos-serve installed, console answering); posts only a change. */
  async refreshProgress(consoleUp = false) {
    const { installProgress, setupState, defaultInstallDir } = await loadSetup();
    const dir = installationOf(await loadSetup()).dir;
    const p = installProgress({ dir, serve: setupState().serve });
    const next = { checkout: p.checkout, serve: p.serve, consoleUp: !!consoleUp };
    const prev = this.setupProgress;
    this.setupProgress = next;
    if (!prev || prev.checkout !== next.checkout || prev.serve !== next.serve || prev.consoleUp !== next.consoleUp) this.postState();
  }

  /** The port of `corvinos.consoleUrl` (the installer and corvinos-serve are told to use it). */
  async consolePort() {
    const { portOf } = await loadSetup();
    return portOf(String(cfg().get("consoleUrl") || ""));
  }

  /** Recomputes what the setup card can offer (after an install, `corvinos-serve` exists: Retry starts it). */
  async refreshSetup(hint) {
    const { setupState } = await loadSetup();
    const found = setupState();
    this.setup = { ...this.setup, canStart: !!found.serve, canInstall: !!found.git, place: INSTALL_PLACE, hint, hintKind: "run" };
    this.postState();
  }

  /**
   * Install and Start wait for the console at `corvinos.consoleUrl`: an address that cannot be used (not this machine, not http/https)
   * is said before anything runs, so no run is left waiting forever for a console it can never reach. True when it is usable.
   */
  async consoleAddressUsable() {
    const { validateBaseUrl } = await loadClient();
    try {
      validateBaseUrl(cfg().get("consoleUrl"));
      return true;
    } catch (e) {
      this.setup = { ...this.setup, errorKind: "address", hint: `${e.message} (setting: corvinos.consoleUrl)`, hintKind: "precheck" };
      this.postState();
      return false;
    }
  }

  async installCorvin(opts = {}) {
    if (this.setupBusy) return;
    if (!(await this.consoleAddressUsable())) return;
    this.setupBusy = "confirming";                        // taken before the first await: a second click or command is ignored
    this.postState();
    try {
      await this.installCorvinConfirmed(opts);
    } finally {
      if (this.setupBusy === "confirming") { this.setupBusy = null; this.postState(); }
    }
  }

  async installCorvinConfirmed({ auto = false, repair = false } = {}) {
    const setup = await loadSetup();
    const { installPlan, installDialog, installEnded, setupState, defaultInstallDir, INSTALL_WAIT_MINUTES } = setup;
    const found = setupState();
    if (!found.git) {
      this.setup = { ...this.setup, hint: "Installing needs git. Install git; CorvinOS notices it within half a minute and goes on by itself.", hintKind: "precheck" };
      this.postState();
      return;
    }
    const dir = installationOf(await loadSetup()).dir;
    const port = await this.consolePort();
    // The plan first: a folder that does not fit is reported before anything is asked, and the question shows what really runs.
    let dialog;
    try {
      dialog = installDialog({ dir, port, claudeMissing: !found.claude, place: INSTALL_PLACE, repair });
    } catch (e) {
      this.setup = { ...this.setup, hint: `${e.message} (setting: corvinos.install.directory)`, hintKind: "precheck" };
      this.postState();
      return;
    }
    // Automatic setup (corvinos.install.auto, docs/ADR-0011): no question, the plan is the same one the confirmed path runs, with the Claude
    // Code CLI when it is missing (install.sh --with-claude-code; install.ps1 cannot install it, the card offers it once CorvinOS runs).
    let choice;
    if (auto) {
      choice = { withClaudeCode: !found.claude && process.platform !== "win32" };
    } else {
      const pick = await vscode.window.showWarningMessage(dialog.title, { modal: true, detail: dialog.message }, ...dialog.buttons.map((b) => b.label));
      choice = dialog.buttons.find((b) => b.label === pick);
    }
    if (!choice) return;
    let plan;
    try {
      plan = installPlan({ dir, port, withClaudeCode: choice.withClaudeCode, repair, psShell: process.platform === "win32" ? setup.windowsShell() : undefined });
    } catch (e) {
      this.setup = { ...this.setup, hint: `${e.message} (setting: corvinos.install.directory)`, hintKind: "precheck" };
      this.postState();
      return;
    }
    const termName = repair ? "CorvinOS repair" : "CorvinOS install";
    const term = vscode.window.createTerminal({ name: termName, shellPath: plan.shell, shellArgs: plan.args, ...installerWhere() });
    term.show();
    this._installTerm = term;
    this.setupBusy = "installing";
    this.setup = { ...this.setup, errorKind: "unreachable", hint: "", hintKind: "run" };   // what fails from here on is the run, not an earlier connection error
    this.setupRun = { startedAt: Date.now(), auto, terminal: termName, platform: process.platform, target: plan.target, repair };
    await this.refreshProgress(false).catch(() => {});
    this.postState();
    // A failed installer leaves its terminal OPEN (onDidCloseTerminal only fires when the person closes it) and a successful one often
    // closes it at once, so the process's own exit status is watched: installEnded (shared with the JetBrains host) decides.
    let handled = false;
    const startedAt = this.setupRun.startedAt;
    const ended = (code) => {
      if (handled) return;
      handled = true;
      clearInterval(exitWatch);
      sub.dispose();
      // A repair runs while the console still answers its API (the chat may be connected): its end is read either way.
      if (this.setupBusy !== "installing" || (this.connState === "connected" && !repair)) return;
      // What the run printed, as far as this host can read it (VS Code cannot read a terminal): the run's log file. Only read, never changed.
      const log = setup.readRunLog(setup.installLogSources({}), startedAt);
      const end = installEnded({ code: typeof code === "number" ? code : null, place: INSTALL_PLACE, log, target: plan.target, repair });
      if (end.kind === "installed" || end.kind === "consoleDown") {
        // Installed. The console needs a moment (a first uv sync, the web build), or did not come up at all (exit 2 / 3): either way the
        // rest runs by itself - wait, start it, repair once - and the chat connects when the console serves. No button is needed.
        // A repair is over only when the web interface serves.
        this.setupBusy = "starting";
        this.postState();
        this.convergeConsole({ repaired: repair, needReady: repair, graceSeconds: end.kind === "consoleDown" ? 0 : undefined })
          .catch((e) => { this.setupBusy = null; this.setup = { ...this.setup, hint: `CorvinOS is installed, but its console could not be brought up: ${e.message}`, hintKind: "run" }; this.postState(); });
        return;
      }
      this.setupBusy = null;
      clearInterval(this._poll);
      this._poll = null;
      // the cause the run printed (a policy, the network, a full disk), and its last lines: the card says what really happened
      const cause = setup.installFailureCause(log);
      const tail = end.kind === "failed" ? setup.logTail(log, 4, 400) : "";
      this.setup = { ...this.setup, hint: end.hint, hintKind: "run" };
      if (cause || tail) this.setup.hint = `${end.hint}${cause ? ` ${cause}` : ""}${tail ? ` Last output: ${tail.replace(/\s*\n\s*/g, " | ")}` : ""}`;
      this.postState();
    };
    const exitWatch = setInterval(() => { if (term.exitStatus) ended(term.exitStatus.code); }, 1500);
    const sub = vscode.window.onDidCloseTerminal((t) => { if (t === term) ended(t.exitStatus?.code); });
    this.context.subscriptions.push(sub, { dispose: () => clearInterval(exitWatch) });
    await this.waitForConsole(INSTALL_WAIT_MINUTES, { needReady: repair });
  }

  /** Retry on the setup card and the "Set Up CorvinOS Now" command: the setup decision, pressed by the person. */
  async setupNow() {
    return this.autoSetup({ manual: true });
  }

  /**
   * Sets CorvinOS up when no console answers (docs/ADR-0011): when the extension starts (manual false) and when Retry is pressed (manual
   * true). The decision is setup.mjs autoSetupPlan: start the installed CorvinOS (corvinos-serve, detached), otherwise run the installer in
   * the visible terminal without a question; a start that does not bring the console up moves on to the installer. One run at a time - in
   * this window (`_autoBusy`) and across every window and both IDEs (the lock file in autoStateDir); after a failed automatic attempt the next
   * automatic one waits an hour (the attempt record, shared too). Never throws; what happened is on the setup card.
   */
  async autoSetup({ manual = false, retry = false } = {}) {
    if (this._autoBusy) return;
    this._autoBusy = true;
    // an attempt is starting: the time of the next one that the card named belongs to the attempt that just ended
    if (this.setup && this.setup.nextAttemptAt) this.setup = { ...this.setup, nextAttemptAt: 0 };
    try {
      await this._autoSetup(manual, retry);
    } finally {
      this._autoBusy = false;
      this._autoStartPending = false;
      this.postState();                       // the card shows what the next automatic attempt is (nextAttemptAt)
    }
  }

  /**
   * After an automatic attempt that did not bring a console up, the window tries again by itself - 30 s, 1, 2, 5 and then every 10 minutes, up to
   * `autoRetryMax` attempts (about an hour and a half), instead of leaving the person with a Retry button (a first attempt can fail for a while:
   * the network, a slow disk, a download that was cut). The card shows when the next attempt comes (`nextAttemptAt`). Nothing is scheduled for
   * what only the person can fix (git missing, a foreign install folder): armRecheck looks for that. Returns true when an attempt is scheduled;
   * false when they are used up - the card then offers "Set CorvinOS up now" (`gaveUp`), never a Retry.
   */
  scheduleAutoRetry() {
    const delays = this.autoRetryDelays || [30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000];
    const max = this.autoRetryMax ?? 12;
    this._autoRetryCount = this._autoRetryCount || 0;
    if (this._disposed) return false;
    if (!delays.length || this._autoRetryCount >= max) {
      this.setup = { ...(this.setup || {}), gaveUp: true, nextAttemptAt: 0 };
      this.postState();
      return false;
    }
    const ms = delays[Math.min(this._autoRetryCount++, delays.length - 1)];
    clearTimeout(this._autoRetryTimer);
    this._autoRetryTimer = setTimeout(() => { this.autoSetup({ retry: true }).catch(() => {}); }, ms);
    if (this._autoRetryTimer.unref) this._autoRetryTimer.unref();
    this.setup = { ...(this.setup || {}), nextAttemptAt: Date.now() + ms, gaveUp: false };
    this.postState();
    return true;
  }

  /**
   * The setup card has no Retry button: while it shows "offline" the window looks again by itself - every 15 s (`recheckMs`) it asks whether a
   * console answers now (the autostart, another IDE, a start that took long), and for what only the person could fix (git installed, a corrected
   * address or install folder) it asks the automatic setup to look again, silently. It stops when the chat is connected or the view is gone.
   */
  armRecheck() {
    if (this._recheckTimer || this._disposed) return;
    const tick = async () => {
      this._recheckTimer = null;
      if (this._disposed || this.connState !== "offline") return;
      try {
        const base = await this.consoleBase().catch(() => null);
        if (base && !this.setupBusy && (await this.consoleUp(base))) {
          await this.init();                                              // connects; goOffline arms the next look when it fails again
        } else if (base && !this.setupBusy && !this._autoBusy && autoSetupEnabled() && this.setup && this.setup.hintKind === "precheck" && this.setup.needsConsent !== true) {
          await this.autoSetup({ retry: true });
        }
      } catch { /* the next look */ }
      if (!this._disposed && this.connState === "offline" && !this._recheckTimer) this.armRecheck();
    };
    this._recheckTimer = setTimeout(() => { tick().catch(() => {}); }, this.recheckMs ?? 15_000);
    if (this._recheckTimer.unref) this._recheckTimer.unref();
  }

  async _autoSetup(manual, retry = false) {
    const setup = await loadSetup();
    let base;
    try {
      base = await this.consoleBase();
    } catch {
      if (manual) await this.consoleAddressUsable();                       // the card says why: an address that is not on this machine
      return;
    }
    const stateDir = setup.autoStateDir();
    // At window start a console that is just coming up (the autostart service of the login, the other IDE) may not have bound its port yet:
    // a second start would only fight it. A second at most, polled every 100 ms and left the moment it answers - not a fixed wait.
    if (!manual && !retry && !(await this.consoleUp(base))) {
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 100));
        if (await this.consoleUp(base)) break;
      }
    }
    if (await this.consoleUp(base)) {
      this._autoRetryCount = 0;
      clearTimeout(this._autoRetryTimer);
      if (setup.readAutoState(stateDir).attempts) setup.writeAutoState(stateDir, null);   // healthy again: the next failure counts afresh
      if (manual && this.connState !== "connected") await this.init();
      else if (!manual) await this.healWebInterface(base);
      return;
    }
    if (this.setupBusy) return;                                              // a start or an install of this window runs
    const dir = installationOf(setup).dir;
    const port = await this.consolePort();
    // Something that is no CorvinOS console answers on the port: a start cannot bind it and an installer would not help. The card names the
    // program (and the diagnostics report has the details); the window looks again by itself and goes on once the port is free.
    if (this.consoleUi && this.consoleUi.kind === "not_a_console") {
      const owner = await this.portOwner(port).catch(() => null);
      if (owner && !owner.corvin) {
        let hint = setup.portHeldSentence(owner, port);
        if (this._portHint !== hint) {
          this._portHint = hint;
          this._portReport = await this.writeSetupDiagnostics("the console's port is held by another program").catch(() => "");
        }
        if (this._portReport) hint = `${hint} Details: ${this._portReport}`;
        this.setup = { ...(this.setup || {}), hint, hintKind: "precheck", needsConsent: false };
        this._autoHint = { hint, kind: "precheck" };
        this.postState();
        return;
      }
    }
    this._portHint = null;
    // triedStart: the second round, after a start that did not help - this run holds the lock then, so it is not "another window's run"
    const facts = (triedStart) => {
      const found = setup.setupState();
      const state = setup.readAutoState(stateDir);
      // Workspace Trust (docs/ADR-0013): an untrusted workspace does not stop the setup - what runs is not the workspace's - unless the code
      // that would run (the install folder's installer, corvinos-serve, git) lives INSIDE a folder that was opened: an untrusted folder could
      // have put it there. The settings that decide the paths are machine-scoped (a workspace cannot set them), the installer URL is fixed.
      const trusted = vscode.workspace.isTrusted !== false;
      let overlap = null;
      if (!trusted) {
        const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri && f.uri.scheme === "file").map((f) => f.uri.fsPath);
        overlap = setup.workspaceOverlap({ folders, paths: [dir, found.serve, found.git], realpath: (p) => this.realpath(p) });
      }
      this._trustOverlap = overlap;
      const plan = setup.autoSetupPlan({
        enabled: autoSetupEnabled(), manual, trusted, workspaceOverlap: !!overlap, remote: !!vscode.env.remoteName,
        serve: found.serve, git: found.git, folderProblem: setup.installFolderProblem({ dir, port }),
        lockHeld: !triedStart && setup.autoLockHeld(setup.readAutoLock(stateDir)), state, triedStart, scheduledRetry: retry,
      });
      return { found, state, plan };
    };
    let { found, state, plan } = facts(false);
    if (plan.action === "ask") {
      // the person said yes where nothing may run unasked: the installed CorvinOS is started, an installation asks first
      if (found.serve) await this.startCorvin();
      else await this.installCorvin();
      return;
    }
    if (plan.action === "none" || plan.action === "blocked") {
      this.sayAutoPlan(setup, plan, state, dir);
      if (plan.action === "blocked" && !manual && !retry) {
        // said once an hour at most: the attempt record makes the next automatic start "backoff" (the card keeps the reason)
        const h = setup.autoSetupHint(plan, { folderProblem: setup.installFolderProblem({ dir, port }) });
        setup.writeAutoState(stateDir, { attempts: (state.attempts || 0) + 1, lastAttemptAt: Date.now(), lastError: h ? h.hint : "" });
        vscode.window.showWarningMessage(`CorvinOS could not be set up automatically. ${h ? h.hint : ""}`, "Open CorvinOS chat")
          .then((pick) => { if (pick === "Open CorvinOS chat") this.showChat().catch(() => {}); }, () => {});
      }
      if (plan.reason === "attempt-in-progress") {
        this.waitForConsole(setup.INSTALL_WAIT_MINUTES + setup.AFTER_INSTALL_WAIT_MINUTES).catch(() => {});
        this.armRecheck();                 // a holder that stops beating (its IDE was closed) is taken over by the next look
      }
      return;
    }
    this._autoHint = null;
    const lock = this.takeLock(setup, stateDir);
    if (!lock.ok && lock.info) {
      this.sayAutoPlan(setup, { action: "none", reason: "attempt-in-progress" }, state, dir);
      this.waitForConsole(setup.INSTALL_WAIT_MINUTES + setup.AFTER_INSTALL_WAIT_MINUTES).catch(() => {});
      this.armRecheck();
      return;
    }
    // The lock cannot be written at all (no user folder, no rights): nothing runs on its own; a "Set CorvinOS up now" the person chose runs anyway.
    if (!lock.ok && !manual) {
      this.sayAutoPlan(setup, { action: "none", reason: "no-lock" }, state, dir);
      return;
    }
    let ok = false;
    // The record says "running" while the attempt goes on, with the step it is at. Should the IDE end in the middle (closed, reloaded, an
    // extension update), the next start reads an attempt that was cut off - not a failure - and resumes it at once (setup.mjs
    // autoSetupPlan). Every way this attempt ends writes what really happened over it: success removes it, a failure or an error names its cause.
    const resumed = setup.resumeNote(state);
    let attempt = setup.runningAttempt(state, { step: plan.action });
    const mark = (step) => { attempt = { ...attempt, step, lastError: setup.interruptedSentence(step) }; setup.writeAutoState(stateDir, attempt); };
    let crashed = null;
    try {
      setup.writeAutoState(stateDir, attempt);
      // said in the setup output, not on the card: a "run" hint before the start sets its busy state reads as a failure for a moment
      if (resumed) this.setupOutput().appendLine(`${new Date().toISOString()} ${resumed}`);
      if (!manual) this.autoNoticeOnce();
      for (let round = 0; round < 2 && !ok; round++) {
        if (round > 0) {
          ({ found, plan } = facts(true));
          if (plan.action !== "install") { this.sayAutoPlan(setup, plan, state, dir); break; }
        }
        mark(plan.action);
        this._autoRun = true;
        // A first installation takes minutes: the chat opens, so its onboarding view shows every step while it runs.
        if (plan.action === "install") await this.showChat().catch(() => {});
        try {
          if (plan.action === "start") await this.startCorvin();
          else await this.installCorvin({ auto: true });
        } finally {
          this._autoRun = false;
        }
        ok = await this.waitForAutoRun(base, plan.action);
        if (!ok && plan.action !== "start") break;
      }
      if (!ok) {
        mark("claude");
        ok = await this.claudeFallback("setup", { locked: true });
      }
    } catch (e) {
      // An error of the setup itself: said with its message, never hidden behind the "running" record.
      crashed = `The setup stopped on an unexpected error while ${attempt.step === "install" ? "running the installer" : attempt.step === "claude" ? "Claude Code repaired it" : "starting the console"}: ${e && e.message ? e.message : e}`;
      console.warn(`CorvinOS: ${crashed}\n${e && e.stack ? e.stack : ""}`);
      this.setupBusy = null;
      this.setup = { ...(this.setup || {}), hint: crashed, hintKind: "run" };
    } finally {
      try {
        if (!ok) {
          const report = await this.writeSetupDiagnostics(crashed ? "the automatic setup stopped on an error" : "the automatic setup did not bring the console up").catch(() => "");
          let why = crashed || (this.setup && this.setup.hint) || "The console did not come up.";
          if (report && !why.includes(report)) why = `${why} Details: ${report}`;
          this.setup = { ...(this.setup || {}), hint: why, hintKind: "run" };
          setup.writeAutoState(stateDir, { ...attempt, phase: "failed", lastError: why });
          this._autoHint = { hint: why, kind: "run" };
          this.postState();
        } else {
          setup.writeAutoState(stateDir, null);
          this._autoHint = null;
        }
      } finally {
        this.giveLock(setup, stateDir, lock.info);
      }
    }
    // a console that was just started can answer without its web interface (an interrupted build before it stopped)
    if (ok && !manual) await this.healWebInterface(base);
    if (ok || manual) return;
    if (this.scheduleAutoRetry()) return;      // the card says what failed; the window tries again by itself, a notification waits for the last failure
    // not awaited: the run is over while the notification is still open
    vscode.window.showErrorMessage(`CorvinOS could not be set up automatically. ${(this.setup && this.setup.hint) || "The console did not come up."}`, "Open CorvinOS chat")
      .then((pick) => { if (pick === "Open CorvinOS chat") this.showChat().catch(() => {}); }, () => {});
  }

  /**
   * The console answers but its web interface is missing (an interrupted build): nothing above starts or installs then, so
   * the installer's repair runs by itself (at most once an hour, shared with the other windows), and Claude Code after it.
   */
  async healWebInterface(base) {
    const BROKEN = ["build_failed", "page_missing"];
    const setup = await loadSetup();
    const broken = async () => { const v = await this.probeConsole(base); return v.state === "ui_unavailable" && BROKEN.includes(v.kind); };
    if (!autoSetupEnabled() || vscode.env.remoteName || this.setupBusy || !(await broken())) return false;
    await new Promise((r) => setTimeout(r, this.uiGraceMs ?? 20_000));      // an update swaps the build: give it its moment
    if (this.setupBusy || !(await broken()) || !(await this.repairPossible().catch(() => false))) return false;
    const dir = installationOf(setup).dir;
    if (vscode.workspace.isTrusted === false) {
      const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri && f.uri.scheme === "file").map((f) => f.uri.fsPath);
      if (setup.workspaceOverlap({ folders, paths: [dir], realpath: (p) => this.realpath(p) })) return false;
    }
    const stateDir = setup.autoStateDir();
    const state = setup.readAutoState(stateDir);
    if (state.attempts && Date.now() - state.lastAttemptAt < setup.AUTO_RETRY_MINUTES * 60_000) return false;
    const lock = this.takeLock(setup, stateDir);
    if (!lock.ok) return false;
    let attempt = setup.runningAttempt(state, { step: "repair" });
    let up = false;
    try {
      setup.writeAutoState(stateDir, attempt);
      await this.installCorvin({ auto: true, repair: true });
      const until = Date.now() + (setup.INSTALL_WAIT_MINUTES + setup.AFTER_INSTALL_WAIT_MINUTES) * 60_000;
      while (this.setupBusy && Date.now() < until) await new Promise((r) => setTimeout(r, 2000));
      up = (await this.probeConsole(base)).state === "ready";
      if (!up) {
        attempt = { ...attempt, step: "claude", lastError: setup.interruptedSentence("claude") };
        setup.writeAutoState(stateDir, attempt);
        up = await this.claudeFallback("setup", { locked: true });
      }
      return up;
    } catch (e) {
      this.setup = { ...(this.setup || {}), hint: `The web interface repair stopped on an unexpected error: ${e && e.message ? e.message : e}`, hintKind: "run" };
      return false;
    } finally {
      if (up) setup.writeAutoState(stateDir, null);
      else {
        const report = await this.writeSetupDiagnostics("the web interface repair did not bring the console back").catch(() => "");
        const why = `${(this.setup && this.setup.hint) || "The web interface repair did not finish."}${report ? ` Details: ${report}` : ""}`;
        setup.writeAutoState(stateDir, { ...attempt, phase: "failed", lastError: why });
      }
      this.giveLock(setup, stateDir, lock.info);
    }
  }

  /**
   * The last step of the ladder (claudeFallback.js): CorvinOS does not answer and its own installer / updater did not help, so Claude Code
   * repairs it - on any failed setup, update or web interface repair, when the Claude Code CLI is installed and signed in. It is VISIBLE (a
   * notification and the "CorvinOS Setup" output, every command it runs), it honours corvinos.install.claudeFallback (off = never), it runs
   * only inside the CorvinOS checkout this window uses, with the installer / updater / status commands as its only commands, without any
   * permission bypass, never with administrator rights, and the diagnostics it is given are marked as untrusted data (they quote program
   * output). Its own word is never taken: success means the console answers with its web interface afterwards. Once per cause and hour.
   * Without Claude Code the deterministic ladder (start, installer, repair) is all there is, and it runs the same way. `reason`: "setup" | "update".
   */
  async claudeFallback(reason, { locked = false } = {}) {
    const skip = (why) => { this._claudeNote = `skipped: ${why}`; console.warn(`CorvinOS: Claude Code repair ${this._claudeNote}`); return false; };
    if (this._fallbackBusy) return false;
    if (this.setupBusy) return skip("another setup step is still running");
    if (cfg().get("install.claudeFallback") === false) return skip("turned off (setting corvinos.install.claudeFallback)");
    if (vscode.env.remoteName) return skip("a remote window");
    const setup = await loadSetup();
    const inst = installationOf(setup);
    const dir = inst.dir;
    if (!(await this.repairPossible().catch(() => false))) return skip(`no CorvinOS checkout in ${dir} for it to work in`);
    if (vscode.workspace.isTrusted === false) {
      const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri && f.uri.scheme === "file").map((f) => f.uri.fsPath);
      if (setup.workspaceOverlap({ folders, paths: [dir], realpath: (p) => this.realpath(p) })) return skip("the CorvinOS folder lies inside an untrusted workspace");
    }
    const KEY = "corvinos.claudeFallbackAt";
    const cause = String((this.setup && this.setup.hint) || "").replace(/ Details: .*$/, "").slice(0, 200);
    const last = this.context.globalState.get(KEY);
    const lastAt = typeof last === "number" ? last : (last && last.at) || 0;
    const lastCause = last && typeof last === "object" ? last.cause : "";
    if (Date.now() - lastAt < setup.AUTO_RETRY_MINUTES * 60_000 && (!cause || cause === lastCause)) return skip("it already tried this cause within the hour");
    const claude = setup.findExecutable("claude");
    const status = claude ? await claudeStatus((n) => setup.findExecutable(n)) : { installed: false };
    if (!status.installed) return skip("Claude Code is not installed");
    if (!status.loggedIn && !status.unknown) return skip("Claude Code is not signed in");
    if (await isElevated()) return skip("this IDE runs with administrator rights, and the repair agent never runs elevated");
    const stateDir = setup.autoStateDir();
    const lock = locked ? null : this.takeLock(setup, stateDir);
    if (lock && !lock.ok) return skip("another window runs a setup");
    this._fallbackBusy = true;
    const logPath = path.join(stateDir || os.tmpdir(), "claude-repair.log");
    const out = this.setupOutput();
    try {
      const base = await this.consoleBase();
      const port = await this.consolePort();
      await this.context.globalState.update(KEY, { at: Date.now(), cause });
      const report = await this.writeSetupDiagnostics(`before the Claude Code repair (${reason})`).catch(() => "");
      let diagnostics = "";
      try { diagnostics = report ? fs.readFileSync(report, "utf8") : ""; } catch { diagnostics = ""; }
      this.setupBusy = "starting";
      this.postState();
      out.show(true);
      out.appendLine(`\n=== ${new Date().toISOString()} Claude Code repairs CorvinOS in ${dir} (${reason}). Allowed: the installer, the updater and status commands only.`);
      const result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `CorvinOS: Claude Code is repairing the ${reason === "update" ? "update" : "installation"} (see the "CorvinOS Setup" output)`, cancellable: true },
        (_progress, token) => runClaudeFallback({
          claude, dir, reason, port, log: diagnostics, logPath, readDirs: [stateDir].filter(Boolean),
          onLine: (line) => out.appendLine(line),
          onSpawn: (run) => token?.onCancellationRequested?.(() => run.cancel()),
        }),
      );
      const startLog = path.join(os.tmpdir(), setup.START_LOG_NAME);
      if (!(await this.consoleUp(base))) {
        const serve = serveOf(setup);
        if (serve) await this.spawnServeLogged(serve, port, setup.startArgs, startLog);
      }
      // the console decides, not the agent's own report
      const up = await this.awaitConsole(base, (result.ok ? setup.SERVED_WAIT_MINUTES : 1) * 60_000, { needReady: true });
      this._claudeNote = `ran (exit ${result.code}); the console ${up ? "serves afterwards" : "does NOT serve afterwards"}`;
      out.appendLine(`=== the console ${up ? "serves its web interface: repaired" : "still does not serve: not repaired"} (checked by asking the console, not by Claude Code's report)`);
      if (!up) {
        this.setup = { ...this.setup, hintKind: "run", hint: `Claude Code could not bring CorvinOS up. Its report: ${logPath}` };
        vscode.window.showErrorMessage(this.setup.hint);
      }
      return up;
    } catch (e) {
      this._claudeNote = `failed: ${e.message}`;
      console.warn(`CorvinOS: Claude Code repair failed: ${e.message}`);
      return false;
    } finally {
      this._fallbackBusy = false;
      this.setupBusy = null;
      if (lock) this.giveLock(setup, stateDir, lock.info);
      this.postState();
    }
  }

  /**
   * Takes the setup lock shared by every window and both IDEs, and beats it while this window holds it (setup.mjs beatAutoLock): an IDE
   * that is closed stops beating, so the next one does not wait for a setup nobody runs - a PID alone cannot tell, Windows reuses them.
   */
  takeLock(setup, stateDir) {
    const lock = setup.acquireAutoLock(stateDir, { host: "vscode" });
    if (lock.ok && lock.info) {
      const t = setInterval(() => setup.beatAutoLock(stateDir, lock.info), setup.AUTO_LOCK_BEAT_SECONDS * 1000);
      if (t.unref) t.unref();
      (this._lockBeats ??= new Map()).set(lock.info.token, t);
    }
    return lock;
  }

  /** Stops the beat and gives the lock back (only the lock this window took). */
  giveLock(setup, stateDir, info) {
    if (info && this._lockBeats) { clearInterval(this._lockBeats.get(info.token)); this._lockBeats.delete(info.token); }
    setup.releaseAutoLock(stateDir, info);
  }

  /** True when a corvinos-serve for `port` runs (a console started by the installer's task, whose PID the IDE does not get). */
  async serveProcessAlive(port) {
    if (process.platform === "win32") {
      const q = `@(Get-CimInstance Win32_Process -Filter "Name='corvinos-serve.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match '--port ${Number(port)}( |$)' }).Count`;
      for (const shell of ["powershell.exe", "pwsh.exe"]) {
        const r = await runToEnd(shell, ["-NoProfile", "-NonInteractive", "-Command", q], { timeout: 20_000 });
        if (r.error === "ENOENT") continue;
        return r.status === 0 && Number(r.stdout.trim()) > 0;
      }
      return false;
    }
    const r = await runToEnd("pgrep", ["-f", `corvinos-serve.*--port ${Number(port)}( |$)`], { timeout: 10_000 });
    return r.status === 0;
  }

  /** The "CorvinOS Setup" output channel: what the automatic setup and the repair agent do, line by line. */
  setupOutput() {
    if (!this._setupOut) {
      this._setupOut = vscode.window.createOutputChannel ? vscode.window.createOutputChannel("CorvinOS Setup") : { appendLine() {}, show() {}, dispose() {} };
      if (this.context && this.context.subscriptions) this.context.subscriptions.push(this._setupOut);
    }
    return this._setupOut;
  }

  /** The program that listens on `port` (setup.mjs portOwnerCommand / parsePortOwner), null when none or it cannot be told. */
  async portOwner(port) {
    const setup = await loadSetup();
    const c = setup.portOwnerCommand(port);
    for (const file of process.platform === "win32" ? ["powershell.exe", "pwsh.exe"] : [c.file]) {
      const r = await runToEnd(file, c.args, { timeout: 20_000 });
      if (r.error === "ENOENT") continue;
      return setup.parsePortOwner(r.stdout);
    }
    return null;
  }

  /**
   * Writes the setup diagnostics report (setup.mjs diagnosticsReport: everything the setup knows, personal data and secrets removed) to
   * <per-user setup folder>/setup-diagnostics.txt and returns its path ("" when it could not be written). Automatic on every failed attempt;
   * also the command "CorvinOS: Create Setup Diagnostics Report".
   */
  async writeSetupDiagnostics(reason) {
    const setup = await loadSetup();
    const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
    const base = await this.consoleBase().catch(() => "");
    const port = await this.consolePort().catch(() => setup.DEFAULT_PORT);
    const inst = installationOf(setup);
    const found = setup.setupState();
    const stateDir = setup.autoStateDir();
    const probe = base ? await this.probeConsole(base).catch(() => null) : null;
    const facts = {
      reason, host: "vscode", version: require("../package.json").version, platform: process.platform, release: os.release(), arch: process.arch,
      elevated: await isElevated().catch(() => null), base, probe, portOwner: await this.portOwner(port).catch(() => null),
      installations: inst, serve: serveOf(setup), git: found.git, claude: found.claude, folderProblem: setup.installFolderProblem({ dir: inst.dir, port }),
      record: setup.readAutoState(stateDir), hint: this.setup && this.setup.hint, startTrail: this._startTrail || [], servePid: this._servePid || "",
      serveExit: this._serveExit === null || this._serveExit === undefined ? "" : String(this._serveExit), claudeNote: this._claudeNote || "",
      startLog: setup.logTail(read(path.join(os.tmpdir(), setup.START_LOG_NAME)), 40, 6000),
      installLog: setup.logTail(setup.readRunLog(setup.installLogSources({}), 0), 60, 8000),
      claudeLog: setup.logTail(read(path.join(stateDir || os.tmpdir(), "claude-repair.log")), 30, 4000),
    };
    let user = "";
    try { user = os.userInfo().username; } catch { user = process.env.USERNAME || process.env.USER || ""; }
    return setup.writeDiagnostics(stateDir, setup.diagnosticsReport(facts, { user, host: os.hostname() }));
  }

  /** The command "CorvinOS: Create Setup Diagnostics Report": writes the report and opens it. */
  async showSetupDiagnostics() {
    const file = await this.writeSetupDiagnostics("asked for by the person");
    if (!file) { vscode.window.showErrorMessage("The setup diagnostics report could not be written."); return; }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    await vscode.window.showTextDocument(doc, { preview: false });
    vscode.window.showInformationMessage(`The setup diagnostics report is ${file}. Personal data and secrets are removed; read it before you share it.`);
  }

  /** The setup card's sentence for a plan that runs nothing (setup.mjs autoSetupHint). */
  sayAutoPlan(setup, plan, state, dir) {
    const h = setup.autoSetupHint(plan, {
      lastError: state && state.lastError, lastAttemptAt: state && state.lastAttemptAt,
      folderProblem: plan.reason === "folder-refused" ? `${setup.installFolderProblem({ dir })} (setting: corvinos.install.directory)` : "",
    });
    if (h && plan.reason === "untrusted-workspace" && this._trustOverlap) {
      // the general sentence would say "not trusted": say WHICH code is the problem, so the person knows what trusting would allow
      h.hint = `This folder is not trusted, and what would run to set CorvinOS up (${this._trustOverlap}) lies inside a folder you opened - code that could have come from it. `
        + "Trust the workspace and CorvinOS sets itself up at once, or choose \"Set CorvinOS up now\" (an installation asks first).";
    }
    // what only a "yes" of the person starts: an untrusted folder, a remote window, no lock to write (the card offers "Set CorvinOS up now")
    const needsConsent = ["untrusted-workspace", "remote-window", "no-lock"].includes(plan.reason);
    if (h) h.needsConsent = needsConsent;
    this._autoHint = h;                    // kept for a view that goes offline later (goOffline would start from an empty card)
    if (!h) return;
    this.setup = { ...(this.setup || {}), hint: h.hint, hintKind: h.kind, needsConsent };
    this.postState();
  }

  /** Waits (with a progress notification) until the start or the installer brought a console up, or ended without one. */
  async waitForAutoRun(base, action) {
    const setup = await loadSetup();
    const waitMs = (action === "start" ? setup.START_MAX_MINUTES : setup.INSTALL_WAIT_MINUTES + setup.AFTER_INSTALL_WAIT_MINUTES) * 60_000;
    return vscode.window.withProgress(
      // not cancellable: "cancel" would only stop the waiting while the installer runs on, and give the lock away under it (closing the
      // terminal stops the installer, and that ends the run)
      { location: vscode.ProgressLocation.Notification, title: action === "start" ? "CorvinOS: starting the console" : "CorvinOS: setting up (a first installation takes several minutes)", cancellable: false },
      async (_progress, token) => {
        const until = Date.now() + waitMs;
        while (Date.now() < until && !token.isCancellationRequested) {
          if (this.connState === "connected" || (await this.consoleUp(base))) return true;
          if (!this.setupBusy) break;                                      // the start or the installer ended without a console
          await new Promise((r) => setTimeout(r, 2000));
        }
        return this.connState === "connected" || (await this.consoleUp(base));
      },
    );
  }

  /** Once per installation of the extension: what the automatic setup does and how to turn it off (not blocking, nothing waits for it). */
  autoNoticeOnce() {
    const KEY = "corvinos.autoSetupNoticeShown";
    if (this.context.globalState.get(KEY)) return;
    this.context.globalState.update(KEY, true);
    vscode.window.showInformationMessage(
      "CorvinOS sets itself up: no CorvinOS console runs on this computer, so the extension starts it, or installs it from github.com/CorvinLabs/CorvinOS in a terminal you can watch. To turn this off, set corvinos.install.auto to false.",
      "Open settings",
    ).then((pick) => {
      if (pick === "Open settings") vscode.commands.executeCommand("workbench.action.openSettings", "corvinos.install.auto");
    }, () => {});
  }

  /**
   * Polls the console at `base` until it answers (`needReady`: until its web interface serves), then connects the chat and checks that it
   * connected. False when `ms` ran out or `stop()` said the thing that should bring it up is already dead. Used by the ladder, which must
   * know the answer before it takes its next step (waitForConsole only polls in the background).
   */
  async awaitConsole(base, ms, { needReady = false, stop = null } = {}) {
    const until = Date.now() + ms;
    for (;;) {
      const verdict = await this.probeConsole(base);
      const ok = needReady ? verdict.state === "ready" : verdict.state !== "down";
      await this.refreshProgress(verdict.state !== "down").catch(() => {});
      if (ok) {
        this.setupBusy = null;
        if (this.connState !== "connected") await this.init();
        // The chat is connected only when it says so: a console that answers but refused the login is not "live" yet.
        for (let i = 0; i < 20 && this.connState !== "connected"; i++) await new Promise((r) => setTimeout(r, 500));
        this.postState();
        return true;
      }
      if ((stop && stop()) || Date.now() >= until) return false;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  /**
   * corvinos-serve, detached, on the console's port, its output kept in a log file in the temp folder (stdio "ignore" threw the reason away).
   * Returns false when it could not be started at all; `this._serveExit` is set when the process ends with a code.
   */
  async spawnServeLogged(serve, port, startArgs, logPath) {
    const { spawn } = require("child_process");
    this._serveExit = null;
    this._servePid = 0;
    // every way that was tried and what it answered: the true cause of a start that failed is in the diagnostics, not guessed
    const trail = this._startTrail = [];
    if (await startRegisteredService(port, runToEnd)) { trail.push("the service the installer registered: started"); return true; }
    if (process.platform === "win32") {
      // The installer's own autostart task first: the Task Scheduler starts it (no job of the IDE, nothing dies with the window) through the
      // installer's hidden launcher, with the same environment as at logon (CORVIN_HOME, PYTHONUTF8). No WMI, no PowerShell needed.
      const task = winRegisteredTask(installationOf(await loadSetup()).dir, port);
      if (task) {
        const r = await runToEnd("schtasks.exe", ["/Run", "/TN", `\\CorvinOS\\${task}`], { timeout: 30_000 });
        trail.push(`the installer's autostart task ${task}: ${r.status === 0 ? "started" : `refused (exit ${r.status}${r.stderr.trim() ? `: ${r.stderr.trim().slice(0, 200)}` : ""})`}`);
        if (r.status === 0) return true;
      } else {
        trail.push(`no autostart task of the installer for port ${port}`);
      }
    }
    // Windows: a child of the IDE lives in the IDE's job object and dies with it ("the IDE was closed before the setup ended"), which left an
    // empty log and no console. A process made through WMI belongs to no job of ours, so it survives the window. Exit codes are not observable
    // that way (the wait then ends at its deadline); a failed WMI start falls through to the plain spawn below.
    // Two robustness gaps closed here (no real Windows machine could confirm which one hit, so both are): a 20s timeout could read a slow
    // WMI call (an AV scanning every new process, a loaded machine) as "failed" and fall back to the vulnerable path for no real reason;
    // `powershell.exe` (Windows PowerShell 5.1) does not exist on every Windows install - some are PowerShell 7 (`pwsh.exe`) only, by policy
    // or by choice, and ENOENT on a missing binary silently fell through exactly like a genuine WMI failure. `Invoke-CimMethod` ships in both.
    if (process.platform === "win32") {
      const cmdline = winStartCmdline(serve, startArgs(port), logPath);
      for (const shell of ["powershell.exe", "pwsh.exe"]) {
        const r = await runToEnd(shell, ["-NoProfile", "-NonInteractive", "-Command",
          "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:CORVIN_SERVE_CMDLINE }; "
          + "if ($r.ReturnValue -ne 0) { [Console]::Out.Write('rv=' + $r.ReturnValue); exit 3 }; [Console]::Out.Write('pid=' + $r.ProcessId)"],
        { env: { ...process.env, CORVIN_SERVE_CMDLINE: cmdline, PSModulePath: undefined }, windowsHide: true, timeout: 45000 });   // 5.1 must not inherit 7's modules
        if (r.status === 0) {
          // the PID of the cmd.exe that runs corvinos-serve: while it lives the console is still starting; when it ends, it stopped
          this._servePid = Number((/pid=(\d+)/.exec(r.stdout) || [])[1]) || 0;
          trail.push(`WMI Win32_Process.Create via ${shell}: started${this._servePid ? ` (PID ${this._servePid})` : ""}`);
          return true;
        }
        const rv = (/rv=(\d+)/.exec(r.stdout) || [])[1];
        trail.push(`WMI via ${shell}: ${r.error === "ENOENT" ? "not installed" : rv ? `refused (ReturnValue ${rv}${rv === "2" ? ", access denied" : ""})`
          : `failed (exit ${r.status}${r.stderr.trim() ? `: ${r.stderr.trim().replace(/\s+/g, " ").slice(0, 200)}` : ""})`}`);
      }
      // WMI Win32_Process.Create is refused on managed machines (ReturnValue 2, access denied - measured), and the plain spawn below then
      // dies with the IDE. A one-shot scheduled task of the current user (no admin needed) is started by the Task Scheduler service, so
      // it belongs to no job of the IDE either. The task is deleted right after it ran; the console keeps running.
      try {
        const cmdFile = path.join(os.tmpdir(), "corvinos-console-start.cmd");
        fs.writeFileSync(cmdFile, `@echo off\r\n${cmdline.replace(/^cmd\.exe \/d \/c "(.*)"$/, "$1")}\r\n`);
        const TN = "CorvinOS\\IdeConsoleStart";
        const sc = (a) => runToEnd("schtasks.exe", a, { timeout: 30000 });
        const c = await sc(["/Create", "/TN", TN, "/TR", `"${cmdFile}"`, "/SC", "ONCE", "/ST", "00:00", "/F"]);
        if (c.status === 0) {
          const r = await sc(["/Run", "/TN", TN]);
          setTimeout(() => void sc(["/Delete", "/TN", TN, "/F"]), 15000).unref?.();
          trail.push(`a one-shot scheduled task: ${r.status === 0 ? "started" : `refused (exit ${r.status})`}`);
          if (r.status === 0) return true;
        } else {
          trail.push(`a one-shot scheduled task: could not be created (exit ${c.status}${c.stderr.trim() ? `: ${c.stderr.trim().slice(0, 200)}` : ""})`);
        }
      } catch (e) { trail.push(`a one-shot scheduled task: ${e.message}`); }
    }
    let fd = "ignore";
    try { fd = fs.openSync(logPath, "w"); } catch { /* no log: the start still runs */ }
    try {
      const child = spawn(serve, startArgs(port), { detached: true, stdio: ["ignore", fd, fd], windowsHide: true, env: { ...process.env, PYTHONUTF8: "1" } });
      child.on("error", (e) => { this._serveExit = `error: ${e.message}`; });
      child.on("exit", (code) => { this._serveExit = code === null ? "signal" : code; });
      child.unref();
      this._servePid = child.pid || 0;
      trail.push(`a child process of the IDE${process.platform === "win32" ? " (on Windows it ends when the IDE window closes)" : ""}`);
      return true;
    } catch (e) {
      this._serveExit = `error: ${e.message}`;
      return false;
    } finally {
      if (typeof fd === "number") try { fs.closeSync(fd); } catch { /* the child holds its own copy */ }
    }
  }

  /** The last lines a console the host started printed (secret-free: a console prints paths and errors, never credentials), for the hint. */
  startLogTail(logPath) {
    try {
      const text = fs.readFileSync(logPath, "utf8").trim();
      return text ? text.slice(-300).replace(/\s+/g, " ") : "";
    } catch { return ""; }
  }

  /**
   * The installer ended and the console may not answer: walk the ladder of setup.convergePlan with no click. Returns true once the console
   * serves and the chat is connected; false after it ran out of steps (the card then says why; the setup tries again by itself). A repair step starts the
   * installer in repair mode; ITS end calls this again with repaired = true, so the ladder never repairs twice.
   */
  async convergeConsole({ repaired = false, needReady = false, graceSeconds } = {}) {
    const setup = await loadSetup();
    let base;
    try { base = await this.consoleBase(); } catch { this.setupBusy = null; this.postState(); return false; }
    clearInterval(this._poll);
    this._poll = null;
    const port = await this.consolePort();
    const logPath = path.join(os.tmpdir(), setup.START_LOG_NAME);
    let started = false;
    const grace = (graceSeconds ?? setup.CONSOLE_GRACE_SECONDS) * 1000;
    if (await this.awaitConsole(base, grace, { needReady })) return true;
    for (let round = 0; round < 3; round++) {
      const verdict = await this.probeConsole(base);
      const plan = setup.convergePlan({
        consoleUp: verdict.state !== "down", serve: serveOf(setup), started, repaired, repairPossible: await this.repairPossible().catch(() => false),
      });
      if (plan.action === "start") {
        started = true;
        this.setupBusy = "starting";
        this.postState();
        if (await this.spawnServeLogged(serveOf(setup), port, setup.startArgs, logPath)
          && await this.awaitConsole(base, setup.SERVED_WAIT_MINUTES * 60_000, { needReady, stop: () => (this._serveExit !== null && this._serveExit !== 0 && this._serveExit !== "signal") || (!!this._servePid && !setup.pidAlive(this._servePid)) })) return true;
        continue;
      }
      if (plan.action === "repair") {
        // One repair, in the visible terminal, without a question. Its end handler continues the ladder.
        this.setupBusy = null;
        await this.installCorvinConfirmed({ auto: true, repair: true });
        return false;
      }
      break;
    }
    const tail = this.startLogTail(logPath);
    this.setupBusy = null;
    this.setup = { ...this.setup, canStart: !!setup.setupState().serve, hintKind: "run",
      hint: `CorvinOS is installed, but its console did not come up, even after starting it${repaired ? " and repairing it" : ""} automatically.${tail ? ` The last output: ${tail}` : ""} The setup tries again by itself.` };
    this.postState();
    return false;
  }

  async startCorvin() {
    if (this.setupBusy) return;
    if (!(await this.consoleAddressUsable())) return;
    const setupMod = await loadSetup();
    const { startArgs, startFailedHint, START_WAIT_MINUTES, START_MAX_MINUTES, pidAlive } = setupMod;
    const serve = serveOf(setupMod);
    if (!serve) {
      this.setup = { ...this.setup, canStart: false };
      this.postState();
      return;
    }
    const port = await this.consolePort();
    const { START_LOG_NAME } = await loadSetup();
    const logPath = path.join(os.tmpdir(), START_LOG_NAME);
    const failed = (msg) => {
      clearInterval(this._poll);
      this._poll = null;
      this.setupBusy = null;
      this.setup = { ...this.setup, hint: msg, hintKind: "run" };
      this.postState();
    };
    // On the port of corvinos.consoleUrl (the console the chat looks for), detached from the IDE, its output kept in a log.
    if (!await this.spawnServeLogged(serve, port, startArgs, logPath)) {
      failed(`CorvinOS could not be started: ${this._serveExit}`);
      return;
    }
    const pid = this._servePid;
    let lookedAt = 0;
    const exitWatch = setInterval(async () => {
      if (this.setupBusy !== "starting") { clearInterval(exitWatch); return; }
      let code = this._serveExit;
      // a start made through WMI reports no exit code: its process ending IS the answer (looked at every 2 s, and only while nothing answers)
      if ((code === null || code === "signal") && pid && Date.now() - lookedAt > 2000) {
        lookedAt = Date.now();
        if (!pidAlive(pid) && !(await this.consoleUp(await this.consoleBase().catch(() => "")).catch(() => false))) code = "ended";
      }
      if (code === null || code === 0 || code === "signal") return;
      clearInterval(exitWatch);
      const tail = this.startLogTail(logPath);
      failed(typeof code === "number" ? `${startFailedHint(code, port)}${tail ? ` ${tail}` : ""}`
        : code === "ended" ? `CorvinOS stopped right away (the process it was started in, PID ${pid}, ended).${tail ? ` Its last output: ${tail}` : " It printed nothing."}`
          : `CorvinOS could not be started: ${code}`);
    }, 200);
    exitWatch.unref?.();
    this.setupBusy = "starting";
    this.setup = { ...this.setup, errorKind: "unreachable" };   // what fails from here on is the run, not an earlier connection error
    this.setupRun = { startedAt: Date.now(), auto: !!this._autoRun, terminal: "", platform: process.platform };
    this.postState();
    // While the process it was started in lives, a slow first boot is waited for (up to START_MAX_MINUTES); a start whose process is not
    // known (the autostart task) is judged by the console alone, after START_WAIT_MINUTES.
    await this.waitForConsole(START_WAIT_MINUTES, {
      // the process it was started in when that is known (WMI, a child); else (the autostart task) a corvinos-serve for this port
      stillStarting: async () => (pid ? pidAlive(pid) : this.serveProcessAlive(port)), hardMaxMinutes: START_MAX_MINUTES,
      onTimeout: () => {
        const tail = this.startLogTail(logPath);
        return `The console did not answer within ${pid && pidAlive(pid) ? START_MAX_MINUTES : START_WAIT_MINUTES} minutes${pid && pidAlive(pid) ? " although its process still runs" : ""} (started by: ${(this._startTrail || []).slice(-1)[0] || "?"}).${tail ? ` Its last output: ${tail}` : ""}`;
      },
    });
  }

  /** One voice call at a time (one microphone): for the main chat or the side chat, `poster` is the asking view. */
  async toggleCall(sid, poster) {
    const running = this.call;
    if (running) {
      running.stop();
      if (running.sid === sid) return;
    }
    if (!sid || !this.client || this.recorder.active) {
      poster({ type: "error", message: this.recorder.active ? "Stop the recording first." : "Not connected to CorvinOS." });
      poster({ type: "callState", phase: "off" });
      return;
    }
    this.player.stop();
    const call = new VoiceCall({
      client: this.client, sid,
      onState: (s) => {
        if (s.phase === "off" && this.call === call) this.call = null;
        poster({ type: "callState", ...s });
      },
      onDelegate: (text) => poster({ type: "callDelegate", text }),
      onError: (message) => poster({ type: "error", message }),
    });
    this.call = call;
    await call.start({ device: cfg().get("voice.inputDevice"), roots: installRoots(), ffmpeg: this.consoleFfmpeg })
      .catch((e) => call.fail(e.message));
  }

  /** Speaks a finished answer of the chat that is on the call; the annotated follow-up of the same turn is not repeated. */
  callHears(sid, ev) {
    const call = this.call;
    if (!call || call.sid !== sid || ev.type !== "result" || !ev.text || ev.interim) return;
    if (!call.announced) call.announce(ev.text);
    call.announced = !!ev.annotation_pending;
  }

  async startRecording() {
    if (this.recorder.active || this.transcribing || this.call) return;
    if (!this.conn?.connected) {
      this.post({ type: "error", message: "Not connected to CorvinOS." });
      return;
    }
    try {
      await this.recorder.start({
        device: cfg().get("voice.inputDevice"),
        roots: installRoots(),
        ffmpeg: this.consoleFfmpeg,
        maxSeconds: cfg().get("voice.maxSeconds"),
        onAutoStop: () => this.stopRecording().catch((e) => this.post({ type: "error", message: e.message })),
      });
      this._recorderOwner = this.post;      // claimed: only THIS caller's stopRecording() may stop it now
    } catch (e) {
      if (e.message !== "Recording cancelled.") this.post({ type: "error", message: e.message });
    }
    this.postState();
  }

  async stopRecording() {
    if (this.recorder.starting) {
      this.recorder.cancelStart();
      return;
    }
    if (!this.recorder.active || this.transcribing) return;
    if (this._recorderOwner && this._recorderOwner !== this.post) {
      // the shared recorder is busy with a DIFFERENT caller's recording (the Voice Summary quickpick or the side
      // chat, via standaloneStartRecording): stealing it would deliver its transcript to the wrong webview and
      // leave that caller's own mic UI stuck "recording" forever. Resync this view instead of stopping it.
      this.postState();
      return;
    }
    this.transcribing = true;
    this.postState();
    try {
      const { data, mime } = await this.recorder.stop();
      this.postState();
      if (!this.client) throw new Error("Not connected to CorvinOS. The recording was discarded.");
      const r = await this.client.transcribe(data, mime, speechInputLang());
      this.post({ type: "transcript", text: String(r?.text ?? ""), autoSend: cfg().get("voice.autoSend") === true });
    } catch (e) {
      this.post({ type: "error", message: e.message });
    } finally {
      this.transcribing = false;
      if (this._recorderOwner === this.post) this._recorderOwner = null;
      this.postState();
    }
  }

  /**
   * The same recording pipeline as the chat's own mic (startRecording/stopRecording) for a caller with no `conn` of its
   * own - the Voice Summary panel's hidden session (user feedback 2026-12-21: "ein kleiner Chat ... der auch bei Space
   * Taste STT macht"). Needs only `this.client` (not a live chat turn), and reports to `poster` instead of `this.post`,
   * so results land in the CALLER's webview, not the main chat's. The recorder itself is the one shared instance (one
   * microphone, whichever composer is using it), so the chat's own mic and this one can never record at once.
   */
  async standaloneStartRecording(poster) {
    if (this.recorder.active || this._standaloneTranscribing) {
      // busy with someone else's recording (the main chat, or a different standalone caller): say so instead of
      // leaving this caller's mic button believing the click did nothing.
      poster({ type: "micState", recording: this.recorder.active, starting: this.recorder.starting });
      return;
    }
    if (!this.client) { poster({ type: "error", message: "Not connected to CorvinOS." }); return; }
    try {
      await this.recorder.start({
        device: cfg().get("voice.inputDevice"),
        roots: installRoots(),
        ffmpeg: this.consoleFfmpeg,
        maxSeconds: cfg().get("voice.maxSeconds"),
        onAutoStop: () => this.standaloneStopRecording(poster).catch((e) => poster({ type: "error", message: e.message })),
      });
      this._recorderOwner = poster;      // claimed by THIS poster - a different standalone caller or the main chat must not steal it
    } catch (e) {
      if (e.message !== "Recording cancelled.") poster({ type: "error", message: e.message });
    }
    poster({ type: "micState", recording: this.recorder.active, starting: this.recorder.starting });
  }

  async standaloneStopRecording(poster) {
    if (this.recorder.starting) {
      this.recorder.cancelStart();
      poster({ type: "micState", recording: false, starting: false });
      return;
    }
    if (!this.recorder.active || this._standaloneTranscribing) {
      poster({ type: "micState", recording: this.recorder.active, starting: false, transcribing: this._standaloneTranscribing });
      return;
    }
    if (this._recorderOwner && this._recorderOwner !== poster) {
      // owned by a DIFFERENT caller (the main chat, or another standalone one): nothing to stop from THIS
      // caller's point of view - stealing it would deliver the transcript to the wrong webview.
      poster({ type: "micState", recording: false, starting: false });
      return;
    }
    this._standaloneTranscribing = true;
    poster({ type: "micState", recording: false, starting: false, transcribing: true });
    try {
      const { data, mime } = await this.recorder.stop();
      if (!this.client) throw new Error("Not connected to CorvinOS. The recording was discarded.");
      const r = await this.client.transcribe(data, mime, speechInputLang());
      poster({ type: "micTranscript", text: String(r?.text ?? "") });
    } catch (e) {
      poster({ type: "error", message: e.message });
    } finally {
      this._standaloneTranscribing = false;
      if (this._recorderOwner === poster) this._recorderOwner = null;
      poster({ type: "micState", recording: false, starting: false, transcribing: false });
    }
  }

  // ---- attachments, media -------------------------------------------------

  attachedReply(files, failed, sid = this.sid) {
    this.post({ type: "attached", files, failed, sid });
  }

  /** Uploads picked or dropped paths into the open chat and tells the view what the console stored. */
  async attachPaths(uris, { announce = false } = {}) {
    if (!this.client || !this.sid) return this.attachedReply([], [{ name: "files", error: "CorvinOS is not connected" }]);
    const sid = this.sid;
    if (announce) this.post({ type: "attaching" });        // an upload the view did not start itself (Explorer menu, command): it counts it
    const local = uris.filter((u) => u.scheme === "file").map((u) => u.fsPath);
    const other = uris.filter((u) => u.scheme !== "file");
    const stored = [];
    const failed = [];
    try {
      if (local.length) {
        const r = await uploadPaths(this.client, sid, local);
        stored.push(...r.files);
        failed.push(...r.failed);
      }
      if (other.length) {
        const r = await this.uploadUris(sid, other);
        stored.push(...r.files);
        failed.push(...r.failed);
      }
    } catch (e) {
      failed.push({ name: "files", error: e.message });
    }
    this.attachedReply(stored, failed, sid);
  }

  /** Files of a remote window (SSH, WSL, containers): read through VS Code's own file system, never through a local path. */
  async uploadUris(sid, uris) {
    const items = [];
    const failed = [];
    let truncated = false;
    const fsApi = vscode.workspace.fs;
    const walk = async (uri, rel) => {
      if (items.length >= MAX_FILES) { truncated = true; return; }
      const base = path.posix.basename(uri.path);
      let st;
      try { st = await fsApi.stat(uri); } catch { failed.push({ name: base, error: "cannot be read" }); return; }
      if (st.type & vscode.FileType.SymbolicLink) return;
      if (st.type & vscode.FileType.Directory) {
        // also the folder the person picked itself: a picked ~/.ssh is left out whole, like an .ssh inside a picked folder
        if (isSecretDir(base) || isSecretPath(uri.path.split("/").filter(Boolean))) { failed.push({ name: flatten([...rel, base]), error: rel.length ? SECRET_LEFT_OUT : SECRET_FOLDER_LEFT_OUT }); return; }
        if (rel.length && SKIP_DIRS.has(base)) return;
        let entries = [];
        try { entries = await fsApi.readDirectory(uri); } catch { failed.push({ name: base, error: "cannot be read" }); return; }
        entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        for (const [name] of entries) await walk(vscode.Uri.joinPath(uri, name), [...rel, base]);
      } else if (st.type & vscode.FileType.File) {
        const name = flatten([...rel, base]);
        if (rel.length && isSecretName(base)) failed.push({ name, error: SECRET_LEFT_OUT });   // inside a picked folder only
        else if (!st.size) failed.push({ name, error: "is empty" });
        else if (st.size > MAX_BYTES) failed.push({ name, error: `is larger than ${MAX_BYTES / 1024 / 1024} MB` });
        else items.push({ uri, name });
      }
    };
    for (const u of uris) await walk(u, []);
    const stored = [];
    for (let i = 0; i < items.length; i += 10) {
      const read = [];
      for (const it of items.slice(i, i + 10)) {
        try { read.push({ name: it.name, data: new Uint8Array(await fsApi.readFile(it.uri)), mime: mimeFor(it.name) }); } catch (e) { failed.push({ name: it.name, error: "cannot be read" }); }
      }
      if (!read.length) continue;
      try { stored.push(...(await this.client.uploadAttachments(sid, read))); } catch (e) { for (const r of read) failed.push({ name: r.name, error: e.message }); }
    }
    if (truncated) failed.push({ name: "folder", error: `only the first ${MAX_FILES} files were attached` });
    return { files: stored, failed };
  }

  async attachPick(kind) {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: kind === "files", canSelectFolders: kind === "folder", canSelectMany: true,
      openLabel: kind === "folder" ? "Attach folder" : "Attach", title: kind === "folder" ? "Attach a folder to the CorvinOS chat" : "Attach files to the CorvinOS chat",
      ...(folder ? { defaultUri: folder } : {}),
    });
    if (!uris?.length) return this.attachedReply([], []);      // cancelled: the view stops showing "Uploading..."
    await this.attachPaths(uris);
  }

  /** Files the view read itself (a drop, a pasted image): [{name, mime, b64}]. */
  async attachData(files) {
    if (!this.client || !this.sid) return this.attachedReply([], [{ name: "files", error: "CorvinOS is not connected" }]);
    const sid = this.sid;
    const list = (Array.isArray(files) ? files : []).slice(0, 10).filter((f) => f && typeof f.b64 === "string" && typeof f.name === "string" && f.b64.length <= 30_000_000);
    if (!list.length) return this.attachedReply([], [{ name: "files", error: "nothing to attach" }]);
    const failed = [];
    const items = [];
    for (const f of list) {
      const data = new Uint8Array(Buffer.from(f.b64, "base64"));
      // one empty file must not fail the whole group (the console refuses an empty upload for all of them)
      if (!data.length) failed.push({ name: f.name.slice(0, 200), error: "is empty" });
      else items.push({ name: f.name.slice(0, 200), mime: typeof f.mime === "string" ? f.mime.slice(0, 100) : "", data });
    }
    if (!items.length) return this.attachedReply([], failed, sid);
    try {
      this.attachedReply(await this.client.uploadAttachments(sid, items), failed, sid);
    } catch (e) {
      this.attachedReply([], [...failed, ...items.map((i) => ({ name: i.name, error: e.message }))], sid);
    }
  }

  async fetchMedia(id, p) {
    const sid = this.sid;
    if (!id || !this.client || !sid) return this.post({ type: "mediaResult", id, ok: false, error: "CorvinOS is not connected" });
    try {
      const { mime, data } = await this.client.workdirFile(sid, p);
      this.post({ type: "mediaResult", id, ok: true, mime, b64: Buffer.from(data).toString("base64") });
    } catch (e) {
      this.post({ type: "mediaResult", id, ok: false, error: e.message });
    }
  }

  async fetchVideoMedia(id, jobId, poster = false) {
    // CorvinTV (CONCEPT-0147 D1): the finished job's own file, fetched once per job and played inline (media-src blob: in chat.html).
    if (!id || !this.client) return this.post({ type: "videoResult", id, ok: false, error: "CorvinOS is not connected" });
    try {
      const { mime, data } = await (poster ? this.client.videoPoster(jobId) : this.client.videoFile(jobId));
      this.post({ type: "videoResult", id, ok: true, mime, b64: Buffer.from(data).toString("base64") });
    } catch (e) {
      this.post({ type: "videoResult", id, ok: false, error: e.message, ...(e.status === 404 ? { missing: true } : {}) });
    }
  }

  /** Files or a folder as the material of a video: read here, shown as chips in the view, sent with the brief. */
  async videoAttachPick(kind, room) {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: kind === "files", canSelectFolders: kind === "folder", canSelectMany: true,
      openLabel: "Use in the video", title: kind === "folder" ? "Choose the folder the video is about" : "Choose the files the video is about",
      ...(folder ? { defaultUri: folder } : {}),
    });
    const local = (uris || []).filter((u) => u.scheme === "file").map((u) => u.fsPath);
    const failed = (uris || []).filter((u) => u.scheme !== "file").map((u) => ({ name: path.posix.basename(u.path), error: "is not on this computer" }));
    await this._videoSources((readPdf) => sourcesFromPaths(local, readPdf, room || undefined), failed);
  }

  async videoAttachData(files, room) {
    const list = (Array.isArray(files) ? files : []).slice(0, MAX_FILES).filter((f) => f && typeof f.b64 === "string" && typeof f.name === "string" && f.b64.length <= 30_000_000)
      .map((f) => ({ name: f.name.slice(0, 200), folder: f.folder === true, data: new Uint8Array(Buffer.from(f.b64, "base64")) }));
    await this._videoSources((readPdf) => sourcesFromData(list, readPdf, room || undefined), []);
  }

  async _videoSources(read, failed) {
    let sources = [];
    try {
      const r = await read(async (name, data) => {
        if (!this.client) throw new Error("CorvinOS is not connected");
        return this.client.videoPdfText(name, data);
      });
      sources = r.sources;
      failed = [...failed, ...r.failed];
    } catch (e) {
      failed = [...failed, { name: "files", error: e.message }];
    }
    this.post({ type: "videoAttached", sources, failed });
  }

  async saveVideo(jobId, title) {
    const done = (ok, message) => this.post({ type: "videoNote", ok, message });
    if (!this.client) return done(false, "CorvinOS is not connected");
    const name = saveName(`${title.replace(/\s+/g, " ").slice(0, 80) || jobId}.mp4`, "");
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(os.homedir(), "Videos", name)), filters: { Video: ["mp4"] }, title: "Save the video" });
    if (!target) return done(true, "");
    try {
      const { data } = await this.client.videoFile(jobId, { maxBytes: VIDEO_SAVE_BYTES, timeoutMs: 600_000 });
      await vscode.workspace.fs.writeFile(target, data);
      done(true, `Saved ${path.basename(target.fsPath || target.path)}.`);
    } catch (e) {
      done(false, `The video could not be saved: ${e.message}`);
    }
  }

  async deleteVideo(jobId, title) {
    if (!this.client) return this.post({ type: "videoNote", ok: false, message: "CorvinOS is not connected" });
    const ok = await vscode.window.showWarningMessage(`Delete the video "${title || jobId}"?`, { modal: true, detail: "It is removed from CorvinOS for good. A copy you saved or that was filed in a project stays." }, "Delete");
    if (ok !== "Delete") return;
    try {
      await this.client.deleteVideo(jobId);
      this.post({ type: "videoDeleted", jobId });
    } catch (e) {
      this.post({ type: "videoNote", ok: false, message: `The video could not be deleted: ${e.message}` });
    }
  }

  async saveMedia(p, name) {
    const sid = this.sid;
    if (!this.client || !sid || !p) return;
    const safe = saveName(name, p);
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(os.homedir(), safe)), title: "Save a copy of this file" });
    if (!target) return;
    try {
      const { data } = await this.client.workdirFile(sid, p, { maxBytes: 500 * 1024 * 1024 });
      await vscode.workspace.fs.writeFile(target, data);
      this.post({ type: "info", message: `Saved ${path.basename(target.fsPath || target.path)}.` });
    } catch (e) {
      this.post({ type: "error", message: `The file could not be saved: ${e.message}` });
    }
  }

  /**
   * Corvin's own press put a prompt for the chat (review 2026-12-21 finding 2): into the input box WITHOUT taking the focus and never over
   * the person's draft; the page marks it as not yet confirmed, so dictation's auto-send does not send it. The person sends it, or not.
   */
  async prefillQuietly(text) {
    if (!text) return;
    if (this.conn && this.view) this.post({ type: "prefill", text, quiet: true });
    else { this.pendingPrefill = text; this.pendingQuiet = true; }
  }

  async reveal(prefill) {
    if (prefill) { this.pendingPrefill = prefill; this.pendingQuiet = false; }
    await this.showChat();
    if (prefill && this.conn) {
      this.post({ type: "prefill", text: prefill });
      this.pendingPrefill = null;
    }
  }

  dispose() {
    this._disposed = true;
    this.call?.stop();
    clearTimeout(this._autoRetryTimer);
    clearTimeout(this._recheckTimer);
    clearTimeout(this._chatsTimer);
    for (const t of this._panelTimers || []) clearTimeout(t);
    this.tasks.stop();
    clearInterval(this._poll);
    clearInterval(this._claudeWatch);
    this.conn?.close();
    this.recorder.dispose();
    this.player.stop();
    clearTimeout(this._voiceTimer);
    clearTimeout(this._ctxTimer);
    clearTimeout(this._urlTimer);
    clearInterval(this._uiPoll);
    this._clearConsoleWait();
    this._consolePanel?.dispose();
    this.closeConsoleProxy();
  }
}

/** How long `corvinos.consoleUrl` must rest before a change is applied (the Settings editor fires on every keystroke). */
ChatController.CONSOLE_URL_SETTLE_MS = 600;

/** The page of the console tab: a thin bar (reload, open in the browser) over the console in an iframe. */
function consoleHtml(nonce, frameOrigin, src, look, secret) {
  // secret (ADR-2370, review 2026-12-21 finding 1): per console window, known only to the extension and this HTML - the relay forwards an
  // element request ONLY when it carries it, so a frame embedded in the console page (which can post to this window) can never inject one
  const SECRET = typeof secret === "string" && /^[A-Za-z0-9_-]{16,}$/.test(secret) ? secret : "";
  // look (console windows, plugin ADR-0030): "vscode" | "classic" - a switch in the bar flips it live; the plain console tab passes none
  const lookOn = look === "vscode" || look === "classic";
  const csp = `default-src 'none'; frame-src ${frameOrigin}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';`;
  const svg = (d) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
<style nonce="${nonce}">html,body{height:100%;margin:0;padding:0;overflow:hidden;background:var(--vscode-editor-background)}body{display:flex;flex-direction:column}
.bar{display:flex;gap:4px;align-items:center;padding:3px 8px;border-bottom:1px solid var(--vscode-panel-border);font:12px var(--vscode-font-family);color:var(--vscode-descriptionForeground)}
.bar span{flex:1}.bar button{background:transparent;color:var(--vscode-foreground);border:1px solid transparent;border-radius:6px;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
.bar button:hover{background:var(--vscode-toolbar-hoverBackground)}.bar button.look{width:auto;padding:0 8px;font:12px var(--vscode-font-family);border-color:var(--vscode-panel-border)}iframe{flex:1;border:0;width:100%;background:#0b0f19}</style></head>
<body><div class="bar"><span>CorvinOS Console</span>${lookOn ? `<button id="look" class="look" title="Switch between the classic console look and the VS Code look" aria-label="Switch the look">${look === "vscode" ? "VS Code look" : "Classic"}</button>` : ""}
<button id="reload" title="Reload the console" aria-label="Reload the console">${svg('<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4"/>')}</button>
<button id="browser" title="Open the console in the browser" aria-label="Open the console in the browser">${svg('<path d="M14 4.5h5.5V10M19.5 4.5L11 13M17 14v4.5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1H10"/>')}</button></div>
<iframe id="c" src="${src}" allow="clipboard-read; clipboard-write; autoplay; microphone; fullscreen" title="CorvinOS Console"></iframe>
<script nonce="${nonce}">const api=acquireVsCodeApi();const f=document.getElementById("c");const ORIGIN=${JSON.stringify(frameOrigin)};
// A hidden window holds no page: it comes back where it was (its last page is kept in the webview's state), not at its start page.
const START=${JSON.stringify(src)};const PAGE=/^\\/console\\/app\\/[A-Za-z0-9/_-]+(?:\\?[^\\\\<>"'\\s#]*)?$/;
const here=()=>{const s=api.getState();const to=s&&typeof s.to==="string"&&PAGE.test(s.to)&&!s.to.includes("//")?s.to:null;if(!to)return START;const u=new URL(START);u.searchParams.set("to",/[?&]embed=1(&|$)/.test(to)||${lookOn ? "false" : "true"}?to:to+(to.includes("?")?"&":"?")+"embed=1");return u.toString();};
if(here()!==START)f.src=here();
document.getElementById("reload").onclick=()=>{f.src=here();};document.getElementById("browser").onclick=()=>{const s=api.getState();api.postMessage({type:"external",path:s&&s.to?s.to:undefined});};
window.addEventListener("message",(e)=>{const d=e.data;if(!d||typeof d!=="object")return;
if(e.source===f.contentWindow){if(d.type==="corvin-ide-location"&&typeof d.path==="string"){if(PAGE.test(d.path))api.setState({to:d.path});api.postMessage({type:"location",path:d.path});}
else if(d.type==="corvin-ide-open")api.postMessage({type:"open",path:d.path,url:d.url});}
else if(d.type==="corvin-ide-home"){api.setState({});f.src=START;}});
// The console takes the IDE's colours: the webview's own theme variables are sent to it (console-theme.js maps them to the console's tokens), at the start and on every theme change.
const NAMES={background:"--vscode-editor-background",foreground:"--vscode-editor-foreground",muted:"--vscode-descriptionForeground",border:"--vscode-panel-border",accent:"--vscode-button-background",accentForeground:"--vscode-button-foreground",error:"--vscode-errorForeground",input:"--vscode-input-background"};
const colors=()=>{const cs=getComputedStyle(document.documentElement);const o={};for(const k in NAMES)o[k]=cs.getPropertyValue(NAMES[k]).trim();return o;};
const SECRET=${JSON.stringify(SECRET)};let LOOK=${JSON.stringify(lookOn ? look : null)};const font=()=>{const cs=getComputedStyle(document.documentElement);return{family:cs.getPropertyValue("--vscode-font-family").trim(),size:cs.getPropertyValue("--vscode-font-size").trim()};};
const send=()=>{if(f.contentWindow)f.contentWindow.postMessage(Object.assign({type:"corvin-ide-colors",colors:colors()},LOOK?{look:LOOK,font:font()}:{}),ORIGIN);};
const lb=document.getElementById("look");if(lb)lb.onclick=()=>{LOOK=LOOK==="vscode"?"classic":"vscode";lb.textContent=LOOK==="vscode"?"VS Code look":"Classic";send();api.postMessage({type:"look",look:LOOK});};
window.addEventListener("message",(e)=>{if(e.source===f.contentWindow&&e.data&&e.data.type==="corvin-ide-colors-request")send();});
// element control (ADR-2370): a request from the extension goes to the page; ONLY the page's answer goes back - the page can never send a request
window.addEventListener("message",(e)=>{const d=e.data;if(!d||typeof d!=="object")return;if(e.source===f.contentWindow){if(d.type==="corvin-ide-control-result")api.postMessage(d);return;}if(d.type==="corvin-ide-control"&&SECRET&&d.secret===SECRET&&f.contentWindow){const q=Object.assign({},d);delete q.secret;f.contentWindow.postMessage(q,ORIGIN);}});
f.addEventListener("load",send);
const mo=new MutationObserver(send);mo.observe(document.documentElement,{attributes:true,attributeFilter:["style","class"]});mo.observe(document.body,{attributes:true,attributeFilter:["class"]});</script>
</body></html>`;
}

/** The console tab's page while the console answers but serves no web interface: the sentence, the next step (it opens the console by itself, no Retry). */
function consoleUnavailableHtml(nonce, probe) {
  const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const csp = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
<style nonce="${nonce}">body{font:13px var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);padding:32px;max-width:640px;line-height:1.5}
h2{font-size:15px;margin:0 0 10px}p{margin:0 0 10px}.next{color:var(--vscode-descriptionForeground)}button{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;border-radius:4px;padding:5px 14px;cursor:pointer}</style></head>
<body><h2 id="title">The console answers but its web interface is not available</h2>
<p id="reason">${esc(probe.reason)}</p><p class="next" id="next">${esc(probe.next)}</p>
<p class="next">This tab opens the console by itself as soon as it serves its web interface.</p>
${probe.repair ? '<button id="repair" type="button">Repair CorvinOS</button> ' : ""}
<script nonce="${nonce}">const api=acquireVsCodeApi();const rp=document.getElementById("repair");if(rp)rp.onclick=()=>api.postMessage({type:"repair"});</script></body></html>`;
}

/**
 * One more chat, on its own (plugin ADR-0024): the same ChatController - its own console session (`sid`), connection, history, recording
 * and chat switcher - in an editor panel of its own, so several chats are open at once, each docked as a tab or in a window of its own.
 * What belongs to the window as a whole stays with the MAIN chat: the remembered chat, setting up / starting / repairing CorvinOS (a chat
 * window that finds no console says so and looks again by itself, it never starts or installs anything), the chat place setting, full
 * screen, IDE control, the side chat and the greeting.
 */
class ChatWindowController extends ChatController {
  constructor(context, { sid = null, onChange } = {}) {
    super(context);
    this.ownSid = sid;              // null: a new chat is created on the first connect
    this.secondary = true;
    this.onChange = onChange || (() => {});
  }

  rememberedSid() { return this.ownSid; }
  async rememberSid(sid) { this.ownSid = sid; this.onChange(); }
  // "New chat window" means an empty chat: it never opens an existing one just because the console is nearly full.
  reusesRecentWhenFull() { return false; }

  async goOffline() {
    this.connState = "offline";
    this.setup = null;
    this.postState();
    this.post({ type: "info", message: "CorvinOS does not answer. This chat window connects again by itself; the main chat can start CorvinOS." });
    clearTimeout(this._retry);
    this._retry = setTimeout(() => { this.init().catch(() => {}); }, 15_000);
  }

  async greetOnce() {}
  askForReviewOnce() {}
  armRecheck() {}

  /** The chat's title, for the panel and the Windows list. */
  title() {
    const s = this.sid ? (this.sessions || []).find((x) => x.sid === this.sid) : null;
    return (s && s.title) || "New chat";
  }

  postState(extra = {}) {
    super.postState(extra);
    if (this.panel) this.panel.title = `Chat: ${this.title()}`;
    this.onChange();
  }

  async onMessage(m) {
    // the window-wide things are the main chat's (see above)
    if (m && ["fullscreen", "tvFullscreen", "setLocation", "installCorvin", "showInstaller", "fix", "checkSetup"].includes(m.type)) {
      this.post({ type: "info", message: "That is done in the main CorvinOS chat." });
      return;
    }
    return super.onMessage(m);
  }
}

/** Every chat window that is open (ADR-0024): "New chat window" adds one; each is listed in "Windows" with its chat's title. */
class ChatWindows {
  constructor(context) {
    this.context = context;
    this.list = [];
    this.listeners = new Set();
  }

  onChange(fn) { this.listeners.add(fn); return { dispose: () => this.listeners.delete(fn) }; }
  changed() { for (const fn of this.listeners) { try { fn(); } catch { /* the listener's own problem */ } } }

  /** A new chat window: `sid` opens that chat, without one a new chat is created. `float`: in a VS Code window of its own. */
  async open({ sid = null, float = false } = {}) {
    const ctl = new ChatWindowController(this.context, { sid, onChange: () => this.changed() });
    await focusMain();
    const panel = vscode.window.createWebviewPanel("corvinos.chatWindow", "Chat", { viewColumn: dockColumn(), preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true });
    panel.iconPath = vscode.Uri.file(path.join(this.context.extensionPath, "media", "icon.png"));
    track(panel);
    ctl.panel = panel;
    ctl.adopt(panel);
    const entry = { id: crypto.randomUUID(), ctl, panel };
    this.list.push(entry);
    this.watch(entry, panel);
    this.changed();
    if (float) await intoOwnWindow(panel);
    return entry;
  }

  /** The chat window ends with ITS panel - not when the panel is replaced on docking (`dock`). */
  watch(entry, panel) {
    panel.onDidDispose(() => {
      if (entry.panel !== panel) return;
      clearTimeout(entry.ctl._retry);
      entry.ctl.dropConnection();
      try { entry.ctl.dispose?.(); } catch (e) { console.warn(`CorvinOS: ${e.message}`); }
      liveControllers.delete(entry.ctl);
      this.list = this.list.filter((x) => x !== entry);
      this.changed();
    });
  }

  /**
   * Docks a floating chat window into the main window's CorvinOS block: a new panel for the SAME controller (its chat, history and
   * connection go on), then the floating one closes. (VS Code's "Restore Editors into Main Window" acts on the focused window only.)
   */
  async dock(entry) {
    const old = entry.panel;
    if (!old.__corvinFloating) { old.reveal(dockColumn(), false); return entry; }
    const panel = vscode.window.createWebviewPanel("corvinos.chatWindow", old.title || "Chat", { viewColumn: dockColumn(), preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true });
    panel.iconPath = old.iconPath;
    track(panel);
    entry.panel = panel;
    entry.ctl.panel = panel;
    this.watch(entry, panel);
    entry.ctl.adopt(panel);
    entry.ctl.takeOver(panel);
    try { old.dispose(); } catch { /* gone */ }
    this.changed();
    return entry;
  }

  find(id) { return this.list.find((x) => x.id === id) || null; }
}

const KEY_SHOWN = "corvinos.shownRight";

/**
 * The chat's side-bar view at the place the person chose: "left" (the default since 0.6.67, plugin ADR-0036) is the CorvinOS side bar
 * together with the Windows menu, "right" the secondary side bar; "editor" has no view (null).
 */
function chatViewOf() {
  const place = cfg().get("chat.location") || "left";
  return place === "left" ? "corvinos.chat" : place === "right" ? "corvinos.chatRight" : null;
}

/**
 * The chat stands in the right side bar from the first time a folder is opened with the extension; after that VS Code itself remembers whether
 * the person keeps the bar open. It never takes the keyboard, and it stays out of the way of someone who chose another place.
 */
/**
 * One move of the chat, on the first start of 0.6.74 or later (ADR-0036 amendment 2). Up to 0.6.69 "right" meant "the right side bar", and
 * choosing it wrote `corvinos.chat.location: "right"` into the person's settings. Since 0.6.70 "right" is VS Code's SECONDARY side bar - and
 * with `workbench.sideBar.location: right` that bar is on the LEFT. So a person who once chose "right" saw the chat on the left, apart from
 * the Windows menu, while the new default ("left" = with the menu) never applied to them: an explicit setting always wins over a default.
 * That exact combination - the setting "right" written by the person's earlier choice, and the side bar on the right - is moved once to
 * "left" (with the Windows menu, which is on the right), with a notice and Undo. Anyone whose "right" really is on the right keeps it; the
 * move never runs twice (globalState), and Undo is kept.
 */
async function migrateChatPlace(context, ctl) {
  const KEY = "corvinos.chatPlace.migrated.v1";
  if (!context.globalState || context.globalState.get(KEY)) return null;
  await context.globalState.update(KEY, true);
  const own = cfg().inspect ? cfg().inspect("chat.location") : null;
  const sideRight = vscode.workspace.getConfiguration("workbench").get("sideBar.location") === "right";
  if (!own || own.globalValue !== "right" || !sideRight) return null;
  await cfg().update("chat.location", "left", vscode.ConfigurationTarget.Global);
  await new Promise((r) => setTimeout(r, 400));          // VS Code adds the view under the CorvinOS icon a moment after the setting
  await ctl.showChat("left").catch(() => {});
  // the other side bar held only the CorvinOS chat for this person; left open it shows VS Code's own chat there, which reads as
  // "the chat is still on the left" - so it is closed once too (Ctrl+Alt+B or Undo bring it back)
  try { await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar"); } catch { /* a VS Code without it */ }
  // ... and kept closed: VS Code opens that bar again in every workspace by default (workbench.secondarySideBar.defaultVisibility
  // "visibleInWorkspace") - the same switch VS Code's own "Hide the Secondary Side Bar by default" action sets
  const wb = vscode.workspace.getConfiguration("workbench");
  const auxWas = wb.inspect ? (wb.inspect("secondarySideBar.defaultVisibility") || {}).globalValue : undefined;
  try { await wb.update("secondarySideBar.defaultVisibility", "hidden", vscode.ConfigurationTarget.Global); } catch { /* an older VS Code without it */ }
  Promise.resolve(vscode.window.showInformationMessage(
    "CorvinOS: the chat is now under the Windows menu in the right side bar. Your earlier choice had put it in the other side bar, which is on the left with your layout; that bar is closed and stays closed.",
    "Undo",
  )).then(async (pick) => {
    if (pick !== "Undo") return;
    try { await wb.update("secondarySideBar.defaultVisibility", auxWas, vscode.ConfigurationTarget.Global); } catch { /* as above */ }
    await cfg().update("chat.location", "right", vscode.ConfigurationTarget.Global);
    await ctl.showChat("right").catch(() => {});
  }).catch(() => {});
  return "moved";
}

async function showRightOnce(context) {
  const view = chatViewOf();
  if (!context.workspaceState || context.workspaceState.get(KEY_SHOWN) || !view) return false;
  await vscode.commands.executeCommand(`${view}.open`, { preserveFocus: true });
  await context.workspaceState.update(KEY_SHOWN, true);
  return true;
}

/**
 * Option A (user feedback 2026-12-21: "nur ein Textfeld und ein Sende-Button und ein Mikrofon. mehr nicht."):
 * VS Code's QuickPick, not a plain InputBox - the field and two buttons as before, plus (user feedback
 * 2026-12-23: "ein kleiner Mediaplayer... unter dem Textfeld"; 2026-12-24: "vor und zurück spulen") a one-line
 * transport below it once a clip has been spoken: rewind/play-stop/forward. It opens at VS Code's fixed place, top center; what opens
 * above the button is voiceSummaryPopup.js. This one is the `top` style, and the way in without a click on the button.
 * Empty input + accept/send = a fresh summary; typed/dictated text + accept/send = a question about the file -
 * unchanged regardless of what the item list below shows: the transport row is reachable only through its own
 * buttons (`onDidTriggerItemButton`), never through accept or row-selection, so it can never steal either of
 * those two existing actions (clicking the row itself, rather than one of its buttons, falls through to the
 * same accept behaviour as pressing Enter would).
 * Seeking only works through ffplay (the one native player here with a start-offset flag at all) and only once
 * `ffplayAvailable()` has confirmed it can actually be spawned - every other fallback binary (afplay/mpg123/
 * paplay/aplay, the Windows PowerShell path) has no such flag, so rewind/forward are left off the row rather
 * than offered as buttons that would silently do nothing there; plain play/stop still works everywhere via
 * `ctl.player.play()`. There is no VS Code API for an actual draggable slider in a Quick Input popup at all -
 * this transport is the closest real equivalent; a true click-anywhere scrub bar already exists today in the
 * "panel"/"window" popup styles, which host a real `<audio>` element in a webview (media/voiceSummary.html).
 * The mic button uses the SAME standalone recording pipeline the panel's own mic does.
 */
/** The currently-open quickpick's mic toggle, if any - set/cleared by openVoiceSummaryQuickPick itself, called by
 * the corvinos.voiceSummary.quickPickMicToggle command (contributes.keybindings: ctrl+alt+m, when: inQuickOpen). A
 * dedicated chord instead of Space (user feedback 2026-12-21: "gibts keine andere Taste die frei ist... wie
 * Strg+M") - Space inside InputBox can only be made to work by intercepting ordinary typing (onDidChangeValue sees
 * the character only after it landed), which is exactly the awkwardness that prompted the request. Plain Ctrl+M
 * already has a VS Code default (editor.action.toggleTabFocusMode) that wins the chord, hence Ctrl+Alt+M. A real
 * keybinding never touches typed text at all. */
let activeQuickPickMicToggle = null;

async function openVoiceSummaryQuickPick(ctl, engine, transport) {
  const target = engine.activeTarget();
  if (!target) { vscode.window.showInformationMessage("Open a file to use Voice Summary."); return; }
  const box = vscode.window.createQuickPick();
  box.title = `Voice Summary - ${path.basename(target.filePath)}`;
  box.placeholder = "Ask about this file, or leave empty for a fresh summary - Ctrl+Alt+M toggles the mic";
  const micButton = { iconPath: new vscode.ThemeIcon("mic"), tooltip: "Voice input (click or press Ctrl+Alt+M to toggle)" };
  const sendButton = { iconPath: new vscode.ThemeIcon("send"), tooltip: "Send" };
  box.buttons = [micButton, sendButton];
  let recording = false;

  // The transport row (user feedback 2026-12-23/24): `alwaysShow` keeps it visible regardless of whatever the
  // person has typed into the field - QuickPick otherwise fuzzy-filters items against `box.value`, which would
  // hide a label like "Last Voice Summary clip" the moment a typed question didn't happen to match it.
  const REWIND_BTN = { iconPath: new vscode.ThemeIcon("triangle-left"), tooltip: "Back 10s" };
  const FORWARD_BTN = { iconPath: new vscode.ThemeIcon("triangle-right"), tooltip: "Forward 10s" };
  const replayItem = { label: "$(unmute) Last Voice Summary clip", alwaysShow: true };

  // The length row (user feedback 2026-12-24: "die länge der voice summary soll einstellbar sein unter der
  // quickpick in minuten... und soll angezeigt werden") - always present (even before a first generation),
  // showing and adjusting `corvinos.voiceSummary.lengthMinutes`. Applies to the NEXT generation; "empty input
  // + Enter" in this popup always forces a fresh one anyway (see send() below), so a change here is heard on
  // the very next Enter.
  const LENGTH_DOWN_BTN = { iconPath: new vscode.ThemeIcon("remove"), tooltip: "Shorter (-1 min)" };
  const LENGTH_UP_BTN = { iconPath: new vscode.ThemeIcon("add"), tooltip: "Longer (+1 min)" };
  const lengthItem = { label: "", alwaysShow: true, buttons: [LENGTH_DOWN_BTN, LENGTH_UP_BTN] };
  function renderLengthItem() {
    const n = engine.lengthMinutes();
    lengthItem.label = `$(clock) Summary length: ${n} min${n === 1 ? "" : "s"}`;
  }

  function fmtTime(sec) { const s = Math.max(0, Math.round(sec)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }
  function refreshItems() {
    renderLengthItem();
    const items = [lengthItem];
    if (engine.lastClip) {
      const playingNow = ctl.player.isPlaying();
      replayItem.description = playingNow || transport.position > 0 ? fmtTime(transport.now()) : "";
      const playPauseBtn = { iconPath: new vscode.ThemeIcon(playingNow ? "debug-stop" : "play"), tooltip: playingNow ? "Stop" : "Play" };
      replayItem.buttons = transport.seekOk ? [REWIND_BTN, playPauseBtn, FORWARD_BTN] : [playPauseBtn];
      items.push(replayItem);
    }
    box.items = items;
  }
  refreshItems();
  const unsubscribe = transport.onChange(refreshItems);
  async function toggleRecording() {
    if (recording) await ctl.standaloneStopRecording(poster);
    else await ctl.standaloneStartRecording(poster);
  }
  let closed = false;
  const poster = (msg) => {
    if (closed) return;                     // the input is gone: the recording is only ended
    if (msg.type === "micTranscript") {
      box.value = (box.value.trim() ? box.value.trim() + " " : "") + msg.text;
      return;
    }
    if (msg.type === "micState") {
      recording = !!(msg.recording || msg.starting);
      box.busy = !!msg.transcribing;
      micButton.tooltip = recording ? "Stop recording (Ctrl+Alt+M)" : "Voice input (click or press Ctrl+Alt+M to toggle)";
      box.buttons = [micButton, sendButton];
      return;
    }
    if (msg.type === "error") { box.busy = false; vscode.window.showErrorMessage(msg.message); }
  };
  activeQuickPickMicToggle = toggleRecording;
  async function send() {
    const text = box.value.trim();
    box.busy = true;
    try {
      if (!text) await engine.generateForActive({ force: true, speakStandalone: true });
      else {
        const answer = await engine.askAboutActive(text, { speak: true });
        vscode.window.showInformationMessage(answer.length > 300 ? `${answer.slice(0, 300)}...` : answer);
      }
    } catch (e) { vscode.window.showErrorMessage(String((e && e.message) || e)); }
    box.busy = false;
    box.value = "";
  }
  box.onDidTriggerButton(async (btn) => {
    if (btn === sendButton) { await send(); return; }
    if (btn === micButton) await toggleRecording();
  });
  box.onDidTriggerItemButton((e) => {
    if (e.item === lengthItem) {
      if (e.button === LENGTH_DOWN_BTN) engine.setLengthMinutes(engine.lengthMinutes() - 1);
      else if (e.button === LENGTH_UP_BTN) engine.setLengthMinutes(engine.lengthMinutes() + 1);
      refreshItems();
      return;
    }
    if (e.item !== replayItem || !engine.lastClip) return;
    if (e.button === REWIND_BTN) transport.jump(-10);
    else if (e.button === FORWARD_BTN) transport.jump(10);
    else transport.toggle();
  });
  // A click (or Enter) on the replay row itself - NOT one of its own buttons, that is onDidTriggerItemButton above -
  // still reaches QuickPick's onDidAccept, exactly like pressing Enter with no item highlighted (bug, user feedback
  // 2026-12-24: "jetzt wird auch eine erzeugt, wenn man auf alte Voice Summarys drueckt"): send() below always forces
  // a FRESH summary on empty input, so clicking the clip to replay it instead generated a brand new one. Caught here,
  // before send() ever sees it - only when the field is empty (typed text must still reach send() as a question,
  // even if the replay row happens to be the highlighted one).
  box.onDidAccept(() => {
    if (box.activeItems[0] === replayItem && !box.value.trim() && engine.lastClip) { transport.toggle(); return; }
    send();
  });
  box.onDidHide(() => {
    if (activeQuickPickMicToggle === toggleRecording) activeQuickPickMicToggle = null;
    if (recording) { closed = true; ctl.standaloneStopRecording(poster).catch(() => {}); }
    unsubscribe();
    ctl.player.stop();
    box.dispose();
  });
  box.show();
}

/** Option B (user feedback 2026-12-21): the full mic + text mini chat in a window of its own (ownWindow.js's existing
 * float mechanism), not the sidebar - a persistent small window rather than a one-shot popup. */
async function openVoiceSummaryWindow(voiceSummaryView, engine) {
  // Not float:true (user feedback 2026-12-21: "es geht immer noch ein neues Fenster auf... ich will das es
  // aufklappt wie ein chat window") - float:true moves the panel into a whole separate OS window
  // (workbench.action.moveEditorToNewWindow, ownWindow.js). Without it, detach() just reveals the panel as a tab
  // beside the code in THIS window, same as the main chat's own panel - no new window ever opens.
  await voiceSummaryView.detach();
  await engine.generateForActive({ force: true, speakStandalone: true });
}

/**
 * "panel" style (user feedback 2026-12-21: "unten rechts... kannst du es nicht andocken", multiple questions):
 * reveals the SAME Voice Summary webview docked in the bottom panel area (next to Terminal/Output - the closest
 * real docking VS Code offers outside the sidebar/editor-tab axis; drag the tab to the right side of that area for
 * something close to "unten rechts"). Unlike QuickPick/InputBox, this is a full webview, so voiceSummary.html's
 * existing mic-toggle (click or Ctrl+Alt+M) + Enter-to-send + multi-turn Q&A log all work here unchanged.
 */
async function openVoiceSummaryPanel(engine) {
  try { await vscode.commands.executeCommand("corvinos.voiceSummaryBottomPanel.focus"); } catch { /* ignore: the view still resolves once the panel area is shown */ }
  await engine.generateForActive({ force: true, speakStandalone: true });
}

function activate(context) {
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(BEFORE_SCHEME, {
    provideTextDocumentContent: (uri) => beforeDocs.get(uri.query) ?? "",
  }));
  const ctl = new ChatController(context);
  const decisionView = new DecisionViewProvider(context);
  ctl.decisionView = decisionView;
  const settingsView = new SettingsPanelProvider(context, { getClient: () => ctl.client, log: (line) => { if (ideLog) ideLog.appendLine(`${new Date().toISOString()} ${line}`); } });
  // every link to a file ends in this one opener, whichever chat window or view it was clicked in (plugin ADR-0039)
  const opener = new FileOpener({ context, ctl, view: decisionView, rendered: () => decisionTarget() !== "file" });
  ChatController.prototype.opener = opener;
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(GIT_SCHEME, opener.provider()));
  // docked CorvinOS panels open as one block in the main window (ADR-0025)
  decisionView.dockColumn = dockColumn;
  settingsView.dockColumn = dockColumn;
  // Voice Summary (Corvin-Knowledge CONCEPT-0149): a profile-driven didactic summary of the active file or ADR, next to the
  // code. Thin client: every summary is an ordinary chat turn through ctl.client, so it inherits the console's own model
  // routing, L34 gate and audit trail - see voiceSummary.js's header for the full rationale.
  const voiceSummaryView = new VoiceSummaryViewProvider(context);
  const voiceSummaryEngine = new VoiceSummaryEngine({ context, ctl, view: voiceSummaryView, lens: null, loadClient });
  const voiceSummaryLens = new VoiceSummaryLens(voiceSummaryEngine);
  voiceSummaryEngine.lens = voiceSummaryLens;
  ctl.voiceSummaryBusy = () => !!voiceSummaryEngine.working;
  voiceSummaryEngine.markdownView = decisionView;
  const voiceTransport = new ClipTransport({ player: ctl.player, clip: () => voiceSummaryEngine.lastClip, canSeek: ffplayAvailable });
  voiceSummaryEngine.onClip = () => voiceTransport.reset();
  voiceSummaryView.engine = voiceSummaryEngine;
  ctl.voiceSummary = voiceSummaryEngine;
  // The yellow button at the bottom right: the CodeLens on line 1 is easily missed. It opens the popup above itself; while something is
  // read aloud - whoever started it - it says so, and a click stops it.
  const voiceSummaryBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
  voiceSummaryBar.name = "CorvinOS Voice Summary";
  if (vscode.ThemeColor) voiceSummaryBar.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");     // (a host without ThemeColor: plain)
  voiceSummaryBar.command = { command: "corvinos.voiceSummary.openFromStatusBar", title: "Voice Summary", arguments: ["button"] };
  const syncVoiceBar = () => {
    const playing = ctl.player.isPlaying();
    const off = cfg().get("voiceSummary.enabled") === false;
    voiceSummaryBar.text = playing ? "$(megaphone~spin) Reading aloud…" : voiceSummaryEngine.working ? `$(loading~spin) ${voiceSummaryEngine.working}` : "$(megaphone) Voice Summary";
    if (off || cfg().get("voiceSummary.popupStyle") !== "quickpick") {
      voiceSummaryBar.tooltip = playing ? "Voice Summary is reading aloud right now - click to stop" : "Read a spoken summary of the active file, document or ADR aloud (always a fresh one)";
    } else voiceSummaryBar.tooltip = voicePopup.render();
    if (playing || (!off && (voiceSummaryEngine.working || voiceSummaryEngine.activeTarget()))) voiceSummaryBar.show(); else voiceSummaryBar.hide();
  };
  const voicePopup = new VoiceSummaryPopup({ ctl, engine: voiceSummaryEngine, transport: voiceTransport, changed: syncVoiceBar });
  voiceSummaryEngine.onWorking = syncVoiceBar;
  decisionView.changed = () => { voiceSummaryEngine.renderActive(); syncVoiceBar(); };
  context.subscriptions.push(voiceSummaryBar, vscode.window.onDidChangeActiveTextEditor(syncVoiceBar),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("corvinos.voiceSummary")) { syncVoiceBar(); voiceSummaryLens.invalidate(); } }));
  // VS Code's Markdown preview: its file is loaded after its tab is there
  if (vscode.workspace.onDidOpenTextDocument) context.subscriptions.push(vscode.workspace.onDidOpenTextDocument((d) => { if (d.languageId === "markdown") syncVoiceBar(); }));
  if (vscode.window.tabGroups && vscode.window.tabGroups.onDidChangeTabs) context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(syncVoiceBar));
  syncVoiceBar();
  ctl.voiceSummaryView = voiceSummaryView;
  // The console may steer this window (setting corvinos.ide.control: off | view (default) | ask), see src/ideactions.js.
  const ideLog = vscode.window.createOutputChannel ? vscode.window.createOutputChannel("CorvinOS IDE control") : null;
  ctl.ideWindow = crypto.randomUUID();       // two windows can show one chat: the console steers the one the person wrote from
  const ideGrants = new Set();        // chats whose text changes the person allowed; forgotten when the setting changes
  const browserView = new BrowserView({ client: () => ctl.client });
  // Corvin plugins' own IDE windows (CONCEPT-0152, ADR-2365/2366): one generic host, slots + editor tabs, steered by surface.* actions.
  const surfaceHost = new SurfaceHost({
    context, getClient: () => ctl.client, chat: ctl,
    log: (line) => { if (ideLog) ideLog.appendLine(`${new Date().toISOString()} ${line}`); },
  });
  ctl.surfaceHost = surfaceHost;
  surfaceHost.openIn = openIn;
  // The side chat (CONCEPT-0150, T-0654): its own view and controller, bound to the main chat that is open (ctl.publishMain).
  const sideChat = new SideChatController({
    context, getClient: () => ctl.client, loadClient, mainCtl: ctl,
    log: (line) => { if (ideLog) ideLog.appendLine(`${new Date().toISOString()} ${line}`); },
  });
  ctl.sideChat = sideChat;
  // Every window can run in a window of its own (plugin ADR-0023): the side chat and the voice summary get a detachable panel of their page,
  // the Task Manager becomes a panel of its own (before, it was only a tab inside the chat).
  const icon = vscode.Uri.file(path.join(context.extensionPath, "media", "icon.png"));
  detachable(sideChat, { type: "corvinos.sideChatPanel", title: "Side chat", iconPath: icon });
  detachable(voiceSummaryView, { type: "corvinos.voiceSummaryPanel", title: "Voice Summary", iconPath: icon });
  const tasksPanel = new WorkbenchPanel(context, ctl, "tasks");
  ctl.tasksPanel = tasksPanel;
  // Projects, Knowledge and CorvinTV on their own too (ADR-0024); Projects/Knowledge dock back to a tab in the chat,
  // CorvinTV docks to a tab in the main window instead (ADR-0037 - it no longer has a tab in the chat itself)
  const viewPanels = { projects: new WorkbenchPanel(context, ctl, "projects"), kb: new WorkbenchPanel(context, ctl, "kb"), video: new WorkbenchPanel(context, ctl, "video") };
  ctl.viewPanels = viewPanels;
  const dockInChat = (panel, view) => async () => {
    panel.close();
    await ctl.showChat();
    setTimeout(() => ctl.post({ type: "showView", view }), 300);
  };
  // more chats at once (ADR-0024): each chat window is its own ChatController in a panel of its own
  const chatWindows = new ChatWindows(context);
  ctl.chatWindows = chatWindows;
  const placesOf = {
    // window(): in a window of its own; docked(): its home in the side bar / the chat; tab(): a tab in the main window's CorvinOS block;
    // panel(): its editor panel now (null when it is only in its view) - what the saved layout (layout.js, ADR-0025) reads and restores
    chat: { window: async () => { await focusMain(); ctl.openInEditor(); track(ctl.panel); return intoOwnWindow(ctl.panel); }, docked: () => ctl.showChat(),
      tab: () => redock(ctl.panel, async () => { ctl.panel = null; ctl.openInEditor(); return track(ctl.panel); }), panel: () => ctl.panel },
    tasks: { window: () => tasksPanel.open({ float: true }), docked: () => vscode.commands.executeCommand("corvinos.showTasks"),
      tab: () => redock(tasksPanel.panel, () => { tasksPanel.panel = null; return tasksPanel.open(); }), panel: () => tasksPanel.panel, close: () => tasksPanel.close() },
    projects: { window: () => viewPanels.projects.open({ float: true }), docked: dockInChat(viewPanels.projects, "projects"),
      tab: () => redock(viewPanels.projects.panel, () => { viewPanels.projects.panel = null; return viewPanels.projects.open(); }), panel: () => viewPanels.projects.panel, close: () => viewPanels.projects.close() },
    kb: { window: () => viewPanels.kb.open({ float: true }), docked: dockInChat(viewPanels.kb, "kb"),
      tab: () => redock(viewPanels.kb.panel, () => { viewPanels.kb.panel = null; return viewPanels.kb.open(); }), panel: () => viewPanels.kb.panel, close: () => viewPanels.kb.close() },
    // CorvinTV left the chat's tab row (plugin ADR-0037, operator request: "corvintv kann aus dem chat raus"): "Dock" is
    // now the same as "tab" - a tab in the main window's CorvinOS block, never inside the chat's own view switcher -
    // exactly the ADR-0033 shape Decision and Voice Summary already have.
    video: { window: () => viewPanels.video.open({ float: true }),
      docked: () => redock(viewPanels.video.panel, () => { viewPanels.video.panel = null; return viewPanels.video.open(); }),
      tab: () => redock(viewPanels.video.panel, () => { viewPanels.video.panel = null; return viewPanels.video.open(); }), panel: () => viewPanels.video.panel, close: () => viewPanels.video.close() },
    side: { window: () => sideChat.detach({ float: true }), docked: () => vscode.commands.executeCommand("corvinos.sideChat.focus"),
      tab: () => redock(sideChat.panel, () => { sideChat.panel = null; return sideChat.detach(); }), panel: () => sideChat.panel, close: () => sideChat.panel && sideChat.panel.dispose() },
    decision: { window: async () => { await focusMain(); await decisionView.detach(); track(decisionView.panel); return intoOwnWindow(decisionView.panel); }, docked: () => decisionView.dock(),
      tab: () => redock(decisionView.panel, async () => { decisionView.panel = null; await decisionView.detach(); return track(decisionView.panel); }), panel: () => decisionView.panel, close: () => decisionView.panel && decisionView.panel.dispose() },
    voice: { window: () => voiceSummaryView.detach({ float: true }), docked: () => redock(voiceSummaryView.panel, () => { voiceSummaryView.panel = null; return voiceSummaryView.detach(); }),
      tab: () => redock(voiceSummaryView.panel, () => { voiceSummaryView.panel = null; return voiceSummaryView.detach(); }), panel: () => voiceSummaryView.panel, close: () => voiceSummaryView.panel && voiceSummaryView.panel.dispose() },
    settings: { window: async () => { await focusMain(); settingsView.open(); track(settingsView.panel); return intoOwnWindow(settingsView.panel); }, docked: async () => { await focusMain(); settingsView.open(); },
      tab: () => redock(settingsView.panel, async () => { settingsView.panel = null; settingsView.open(); return track(settingsView.panel); }), panel: () => settingsView.panel, close: () => settingsView.panel && settingsView.panel.dispose() },
  };
  // "Windows" under the CorvinOS activity-bar icon (plugin ADR-0022): every window reachable from one icon, always shown
  // Every console panel as a VS Code window (ADR-2368, plugin ADR-0028): the list comes from the running console's panels_catalog
  const consolePanels = new ConsolePanels({
    context, getClient: () => ctl.client, consoleBase: () => ctl.consoleBase(), consoleHtml, dockColumn,
    log: (line) => { if (ideLog) ideLog.appendLine(`${new Date().toISOString()} ${line}`); },
  });
  consolePanels.intoOwnWindow = intoOwnWindow;
  /** A console page the person opens goes where corvinos.windows.openIn says, like every other CorvinOS window. */
  const openPage = async (id, opts) => {
    const r = await consolePanels.openPanel(id, opts);
    const o = r && r.opened && openIn() === "window" ? consolePanels.open.get(r.key) : null;
    if (o) await intoOwnWindow(o.panel).catch(() => {});
    return r;
  };
  ctl.consolePanels = consolePanels;
  settingsView.consolePanels = consolePanels;
  context.subscriptions.push({ dispose: () => consolePanels.dispose() },
    vscode.window.registerWebviewPanelSerializer(CONSOLE_PAGE_TYPE, { deserializeWebviewPanel: async (panel) => { panel.dispose(); } }),
    vscode.commands.registerCommand("corvinos.consolePanel.open", async (arg) => {
      try {
        let id = typeof arg === "string" ? arg : arg && typeof arg.consolePanelId === "string" ? arg.consolePanelId : null;
        if (!id) {
          await consolePanels.refresh();
          // same four ids windowsTree.js hides (settings/api-keys/connectors/quality are Settings-window pages now, not windows) -
          // without this filter the command palette stayed an unfiltered side door to the exact windows operator 2026-12-22 removed
          const pick = await vscode.window.showQuickPick(consolePanels.visible().panels.filter((p) => !HIDDEN_FROM_WINDOWS.has(p.id)).map((p) => ({ label: p.title, description: p.group || "", id: p.id })),
            { title: "Open a console panel as a VS Code window" });
          if (!pick) return null;
          id = pick.id;
        }
        return await openPage(id);
      } catch (e) { vscode.window.showErrorMessage(`CorvinOS: ${e.message}`); return null; }
    }),
    // old and new side by side (plugin ADR-0030): the classic console look stays reachable next to the VS Code look
    vscode.commands.registerCommand("corvinos.consolePanel.openClassic", async (arg) => {
      const id = typeof arg === "string" ? arg : arg && typeof arg.consolePanelId === "string" ? arg.consolePanelId : null;
      if (!id) return null;
      try { return await openPage(id, { look: "classic" }); } catch (e) { vscode.window.showErrorMessage(`CorvinOS: ${e.message}`); return null; }
    }),
    vscode.commands.registerCommand("corvinos.consolePanel.openVsLook", async (arg) => {
      const id = typeof arg === "string" ? arg : arg && typeof arg.consolePanelId === "string" ? arg.consolePanelId : null;
      if (!id) return null;
      try { return await openPage(id, { look: "vscode" }); } catch (e) { vscode.window.showErrorMessage(`CorvinOS: ${e.message}`); return null; }
    }),
    vscode.commands.registerCommand("corvinos.consolePanel.compare", async (arg) => {
      try {
        let id = typeof arg === "string" ? arg : arg && typeof arg.consolePanelId === "string" ? arg.consolePanelId : null;
        if (!id) {
          await consolePanels.refresh();
          const pick = await vscode.window.showQuickPick(consolePanels.visible().panels.filter((p) => !HIDDEN_FROM_WINDOWS.has(p.id)).map((p) => ({ label: p.title, description: p.group || "", id: p.id })),
            { title: "Compare a console panel: VS Code look beside the classic look" });
          if (!pick) return null;
          id = pick.id;
        }
        return await consolePanels.compare(id);
      } catch (e) { vscode.window.showErrorMessage(`CorvinOS: ${e.message}`); return null; }
    }),
    vscode.commands.registerCommand("corvinos.consolePanel.allow", async (arg) => {
      await consolePanels.refresh();
      let id = typeof arg === "string" ? arg : arg && typeof arg.consolePanelId === "string" ? arg.consolePanelId : null;
      if (!id) {
        const pick = await vscode.window.showQuickPick(consolePanels.visible().held.filter((p) => !HIDDEN_FROM_WINDOWS.has(p.id)).map((p) => ({ label: p.title, description: "sensitive", id: p.id })),
          { title: "Allow a sensitive console panel in VS Code" });
        if (!pick) return null;
        id = pick.id;
      }
      await consolePanels.allow(id);
      return consolePanels.openPanel(id).catch((e) => { vscode.window.showErrorMessage(`CorvinOS: ${e.message}`); return null; });
    }),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("corvinos.consolePanels.allow")) consolePanels.refresh().catch(() => {}); }),
  );
  ctl.windowsTree = registerWindows(context, surfaceHost, placesOf, chatWindows, consolePanels);
  // "Active tasks" (Corvin-Knowledge CONCEPT-0157): a Workspace row, next to Tasks/Projects/Knowledge, that opens
  // every active run as a read-only Markdown document - no window/dock machinery needed, it is a plain editor tab.
  registerActiveTasks(context, ctl);
  registerRunningView(context, ctl);
  if (ctl.connState === "connected") consolePanels.refresh().catch(() => {});
  // A panel can also be installed from another chat or window: look again when this window gets the focus, and every 30 s while
  // it has it.
  const lookAgain = () => {
    if (ctl.connState === "connected" && Date.now() - (consolePanels.refreshedAt || 0) > 10000) consolePanels.refresh().catch(() => {});
  };
  const panelPoll = setInterval(() => { if (vscode.window.state?.focused) lookAgain(); }, 30000);
  panelPoll.unref?.();                                             // never the reason a process stays alive
  context.subscriptions.push({ dispose: () => clearInterval(panelPoll) });
  if (vscode.window.onDidChangeWindowState) context.subscriptions.push(vscode.window.onDidChangeWindowState((s) => { if (s.focused) lookAgain(); }));
  for (const p of [tasksPanel, ...Object.values(viewPanels)]) p.onChange = () => ctl.windowsTree.refresh();
  context.subscriptions.push(
    vscode.commands.registerCommand("corvinos.openTaskManager", () => (openIn() === "window" ? placesOf.tasks.window() : tasksPanel.open())),
    vscode.commands.registerCommand("corvinos.openChatWindow", () => chatWindows.open({ float: openIn() === "window" })),
  );
  // The saved layout (ADR-0025) puts the Task Manager, Projects, Knowledge, CorvinTV and the chat windows back - in their place and, for a
  // chat window, with its chat. VS Code's own copy of such a panel after a restart is closed, so there is one source and nothing twice.
  for (const type of [WORKBENCH_PANEL_TYPE, ...Object.values(viewPanels).map((p) => p.spec.type), "corvinos.chatWindow"]) {
    context.subscriptions.push(vscode.window.registerWebviewPanelSerializer(type, { deserializeWebviewPanel: async (panel) => { panel.dispose(); } }));
  }
  const layout = new Layout({ context, places: placesOf, chats: chatWindows, host: surfaceHost, consolePanels });
  ctl.settingsView = settingsView;   // read by onState's connect-transition hook (~line 748) to re-pull the live secrets/connectors
  consolePanels.onChange(() => { layout.changed(); settingsView.push(); });
  ctl.layout = layout;
  context.subscriptions.push(
    onPlacesChange(() => { layout.changed(); ctl.windowsTree.refresh(); }),
    chatWindows.onChange(() => layout.changed()),
    surfaceHost.onChange(() => {
      layout.changed();
      if (layout.pendingSurfaces && surfaceHost.windows.size) layout.restoreSurfaces().catch(() => {});
    }),
    { dispose: () => layout.stop() },
    vscode.commands.registerCommand("corvinos.applyLayout", async (name) => {
      const pick = typeof name === "string" ? name : (await vscode.window.showQuickPick([
        { label: "Focus", description: "only the chat", id: "focus" },
        { label: "Workbench", description: "Task Manager and Knowledge as tabs beside the chat", id: "workbench" },
        { label: "Detached", description: "Task Manager, Knowledge and the side chat each in a window of its own", id: "detached" },
      ], { placeHolder: "Arrange the CorvinOS windows" }))?.id;
      return pick ? layout.apply(pick) : false;
    }),
    vscode.commands.registerCommand("corvinos.saveLayout", () => layout.saveNow({ force: true })),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("corvinos.windows.layoutPreset")) return;
      const v = cfg().get("windows.layoutPreset");
      if (v && v !== "custom") layout.apply(v).catch(() => {});
    }),
  );
  ctl.layoutRestored = new Promise((resolve) => {
    // after the views are up: the saved arrangement comes back (plugin windows once the console lists them)
    setTimeout(() => { layout.restore().catch(() => null).then(resolve); }, 1500);
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("corvinos.sideChat", sideChat, { webviewOptions: { retainContextWhenHidden: true } }),
    // Operator request (2026-12-22): "fully visible side chat" / "a big window I can dock back from" - the
    // sidebar accordion has no supported API to force-collapse a sibling view, so this opens the side chat as
    // a big tab in the shared CorvinOS dock column instead (the exact placesOf.side.tab() shape, ADR-0025) -
    // "Open chat in editor" lands in the SAME column, so both end up as sibling tabs in one big window for
    // free. Closing the tab is the way back: the sidebar's own corvinos.sideChat view keeps working untouched.
    vscode.commands.registerCommand("corvinos.openSideChat", () => redock(sideChat.panel, () => { sideChat.panel = null; return sideChat.detach(); })),
    { dispose: () => sideChat.dispose() },
  );
  ctl.publishMain();
  for (let i = 0; i < SURFACE_SLOTS; i++) {
    context.subscriptions.push(vscode.window.registerWebviewViewProvider(`corvinos.surface.${i + 1}`, surfaceHost.slotProvider(i),
      { webviewOptions: { retainContextWhenHidden: true } }));
  }
  context.subscriptions.push(
    vscode.commands.registerCommand("corvinos.openSurface", () => surfaceHost.pickAndOpen()),
    vscode.commands.registerCommand("corvinos.shareSurface", () => surfaceHost.shareWindow()),
    vscode.commands.registerCommand("corvinos.importSurface", (uri) => surfaceHost.importFile(uri instanceof vscode.Uri ? uri : undefined)),
  );
  // Autonomous control (ADR-2369): a level in the setting, armed only by the person for this chat and a bounded time (src/autonomyUi.js).
  ctl.autonomy = wireAutonomy({ context, ctl, cfg });
  ctl.ideControl = new IdeControl({
    control: () => cfg().get("ide.control") || "view",
    ask: makeAsk(ideGrants),
    log: (line) => { if (ideLog) ideLog.appendLine(`${new Date().toISOString()} ${line}`); },
    decision: decisionView,
    browser: browserView,
    surfaces: surfaceHost,
    autonomy: ctl.autonomy,
    consoles: consolePanels,          // ADR-2370: console windows as console:<panel-id>
  });
  context.subscriptions.push(browserView);
  if (ideLog) context.subscriptions.push(ideLog);
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration("corvinos.ide.control")) return;
    ideGrants.clear();
    if (ctl.conn && typeof ctl.conn.hello === "function") ctl.conn.hello();
  }));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("corvinos.voiceSummary.profile")) { voiceSummaryLens.invalidate(); voiceSummaryEngine.renderActive(); }
  }));
  /**
   * `openEntity`'s first attempt (plugin ADR-0017): the entity rendered as Markdown in the Decision panel or the chat's reader,
   * never the raw file. False when that cannot be done (setting is "file", no console connection, or the fetch failed) - the
   * caller (KbNav.openEntity) then falls back to opening the file exactly as before, so a console that is offline changes nothing.
   */
  ctl.openEntityRendered = async function openEntityRendered(ent) {
    const target = decisionTarget();
    if (target === "file" || !this.client || this.connState !== "connected") return false;
    const key = ent && typeof (ent.id || ent.key) === "string" ? (ent.id || ent.key) : null;
    const pid = ent && typeof ent.project === "string" ? ent.project : null;
    if (!key || !pid) return false;
    let doc;
    try { doc = await this.client.api("GET", `/v1/console/plugins/corvin-knowledge/doc/${encodeURIComponent(key)}?project=${encodeURIComponent(pid)}`); }
    catch { return false; }
    if (!doc || typeof doc !== "object" || typeof doc.markdown !== "string") return false;
    const d = doc.entity && typeof doc.entity === "object" ? doc.entity : {};
    const fm = doc.frontmatter && typeof doc.frontmatter === "object" ? doc.frontmatter : {};
    const rawPaths = fm.paths || fm.path;
    const pathsArr = Array.isArray(rawPaths) ? rawPaths : typeof rawPaths === "string" ? [rawPaths] : [];
    const filePath = pathsArr.find((p) => typeof p === "string" && p && p.length < 400 && !/[\\/]$/.test(p)) || null;
    if (target === "chat") {
      await this.showChat();
      this.post({ type: "openDoc", key, pid });
    } else {
      const own = this.nav ? this.nav.fileOf({ project: pid, type: ent.type || d.type, file: ent.file || d.file }) : null;
      await this.decisionView.show({ file: own ? own.fsPath : null, entity: { id: d.label || key, title: d.title || fm.title || d.label || key, status: d.status || fm.status, project: pid }, markdown: doc.markdown, filePath });
    }
    return true;
  };
  // A command from the palette that needs the console: when none answers, it says so (it used to do nothing after 15 s of waiting).
  const ready = async () => {
    if (await ctl.whenReady()) return true;
    vscode.window.showInformationMessage(NOT_CONNECTED);
    return false;
  };
  // Nothing here connects or touches the network: activation runs at startup (the status bar item), the console is only reached once a
  // chat view resolves or a command asks for it.
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("corvinos.chat", ctl, { webviewOptions: { retainContextWhenHidden: true } }),
    // The same chat in the secondary (right) side bar: its place unless the person chose another one.
    vscode.window.registerWebviewViewProvider("corvinos.chatRight", ctl, { webviewOptions: { retainContextWhenHidden: true } }),
    // The Decision panel (ADR-0017) and Voice Summary have no view beside the chat any more (0.6.62, plugin ADR-0033, operator
    // 2026-12-21: "take decisions and voice summary out of the chat's side bar"): both are editor panels - a tab in the main window or
    // a window of their own - opened from the Windows menu (Workspace) like every other CorvinOS window.
    // Option "panel" (user feedback 2026-12-21: "unten rechts... kannst du es nicht andocken" + hold-Space-to-talk with multiple
    // questions): the SAME provider also resolves into a view in the bottom panel area (next to Terminal/Output) - the one place
    // VS Code lets an extension genuinely dock a webview outside the sidebar/editor-tab axis. `post()` already fans out to every
    // resolved surface (`this.view`/`this.panel`), so this needs no new state - whichever surface is open gets the same content.
    vscode.window.registerWebviewViewProvider("corvinos.voiceSummaryBottomPanel", voiceSummaryView, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.languages.registerCodeLensProvider({ scheme: "file" }, voiceSummaryLens),
    { dispose: () => voiceSummaryLens.dispose() },
    vscode.commands.registerCommand("corvinos.voiceSummary.generateForActive", async (opts) => {
      // the CodeLens (no `speak`/`speakStandalone`) shows the summary: in its open panel, else in a new tab beside the code;
      // the chat's megaphone (`speak`) reads it aloud through the chat webview; a caller passing `speakStandalone` (the
      // status-bar/panel/window/quickpick entry points, and anything driving this command externally) wants the native,
      // webview-independent read-aloud + replay clip instead - dropping it here silently no-opped the whole feature with
      // no error anywhere (E2E 2026-12-22: entry.raw generated fine, but speak/speakStandalone both landed `false`).
      const speak = !!(opts && opts.speak === true);
      const speakStandalone = !!(opts && opts.speakStandalone === true);
      // Always ends up open (user feedback 2026-12-24: "im chat soll voice summary ausgeklappt sein nach der
      // erzeugung und sofort angezeigt werden sobald sie fertig ist") - this used to skip opening the panel
      // for `speak`/`speakStandalone` callers when it wasn't already open, so the chat's megaphone button only
      // ever produced audio with nothing to look at: `detach()` runs BEFORE `generateForActive` below, so the
      // panel is already open (showing whatever was cached, or "idle") by the time generation finishes and
      // pushes the fresh "ready" state into it via `view.show()` - no separate "and then reveal it" step needed.
      if (voiceSummaryView.panel) { try { voiceSummaryView.panel.reveal(undefined, true); } catch { /* disposed meanwhile */ } }
      else await voiceSummaryView.detach();
      // The CodeLens invokes this with (uri, kind) as positional arguments (opts is then a Uri, so `opts.speak`/`opts.speakStandalone`
      // are undefined); the chat's megaphone button passes { speak: true, force: true } (case "voiceSummaryActiveFile" above).
      await voiceSummaryEngine.generateForActive({ force: !!(opts && opts.force === true), speak, speakStandalone });
    }),
    vscode.commands.registerCommand("corvinos.voiceSummary.regenerateForActive", () => voiceSummaryEngine.generateForActive({ force: true })),
    // The status bar button: corvinos.voiceSummary.popupStyle picks the popup above it (default), the input line at the top, the bottom
    // panel (multiple questions, docked), or the tab.
    // While something is already being read aloud, the SAME click stops it instead (user feedback 2026-12-24: the
    // button itself shows a stop icon then, see the status bar item below) - opening a second popup on top of that
    // would be confusing, and the native player can only ever play one clip at a time anyway.
    vscode.commands.registerCommand("corvinos.voiceSummary.openFromStatusBar", async (from) => {
      if (ctl.player.isPlaying()) { ctl.player.stop(); return; }
      if (cfg().get("voiceSummary.enabled") === false) {
        vscode.window.showInformationMessage("Voice Summary is turned off (corvinos.voiceSummary.enabled).");
        return;
      }
      const style = cfg().get("voiceSummary.popupStyle");
      if (style === "top" || (style === "quickpick" && from !== "button")) await openVoiceSummaryQuickPick(ctl, voiceSummaryEngine, voiceTransport);
      else if (style === "quickpick") await voicePopup.open();
      else if (style === "window") await openVoiceSummaryWindow(voiceSummaryView, voiceSummaryEngine);
      else await openVoiceSummaryPanel(voiceSummaryEngine);
    }),
    vscode.commands.registerCommand(VOICE_POPUP_ACTION, (action) => voicePopup.act(action)),
    // The Markdown panel's own button: a spoken summary of the document it shows; a second click stops it.
    vscode.commands.registerCommand("corvinos.voiceSummary.readAloud", async () => {
      if (ctl.player.isPlaying()) { ctl.player.stop(); return; }
      if (!voiceSummaryEngine.working) await voiceSummaryEngine.generateForActive({ speakStandalone: true });
    }),
    // A quick on/off switch (user feedback 2026-12-24: "die voice summary soll auch abschaltbar sein") on top of
    // the corvinos.voiceSummary.enabled setting itself - reachable from the Command Palette without hunting through
    // Settings, and the one thing that still works when the status bar button (which hides itself once off) is gone.
    vscode.commands.registerCommand("corvinos.voiceSummary.toggleEnabled", async () => {
      const next = cfg().get("voiceSummary.enabled") === false;
      await cfg().update("voiceSummary.enabled", next, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(next ? "Voice Summary is on." : "Voice Summary is off.");
    }),
    // Ctrl+Alt+M inside the quickpick popup (contributes.keybindings, when: inQuickOpen) - see activeQuickPickMicToggle above.
    // Plain Ctrl+M is VS Code's own default for editor.action.toggleTabFocusMode and wins the chord (user feedback
    // 2026-12-21: "die Tastenkombination Strg+M geht nicht"); Ctrl+Alt+M has no such default to compete with.
    vscode.commands.registerCommand("corvinos.voiceSummary.quickPickMicToggle", async () => { if (activeQuickPickMicToggle) await activeQuickPickMicToggle(); }),
    vscode.window.onDidChangeActiveTextEditor(() => voiceSummaryEngine.renderActive()),
    { dispose: () => voiceSummaryEngine.dispose() },
    voiceTransport,
    vscode.commands.registerCommand("corvinos.showDecisionPanel", () => (decisionView.panel ? decisionView.panel.reveal(undefined, false) : decisionView.dock())),
    // Free to move: out of its view into an editor tab (drag it to any group), into a window of its own, and back.
    vscode.commands.registerCommand("corvinos.detachDecisionPanel", () => decisionView.detach()),
    vscode.commands.registerCommand("corvinos.floatDecisionPanel", () => decisionView.detach({ float: true })),
    vscode.commands.registerCommand("corvinos.dockDecisionPanel", () => decisionView.dock()),
    vscode.window.registerWebviewPanelSerializer(DECISION_PANEL_TYPE, { deserializeWebviewPanel: async (panel) => { decisionView.adopt(panel); } }),
    vscode.commands.registerCommand("corvinos.openSettings", async () => { await focusMain(); settingsView.open(); track(settingsView.panel); }),
    vscode.window.registerWebviewPanelSerializer(SETTINGS_PANEL_TYPE, { deserializeWebviewPanel: async (panel) => { settingsView.adopt(panel); } }),
    vscode.commands.registerCommand("corvinos.openChat", () => ctl.showChat()),
    vscode.commands.registerCommand("corvinos.openChatLeft", () => ctl.showChat("left")),
    vscode.commands.registerCommand("corvinos.openChatRight", () => ctl.showChat("right")),
    vscode.commands.registerCommand("corvinos.openChatInEditor", () => ctl.showChat("editor")),
    vscode.commands.registerCommand("corvinos.openChatMenu", async () => {
      const pick = await vscode.window.showQuickPick([
        { label: "$(layout-sidebar-right) Right side bar", where: "right" },
        { label: "$(layout-sidebar-left) Left side bar", where: "left" },
        { label: "$(split-horizontal) Editor tab beside", where: "editor" },
      ], { placeHolder: "Where should the CorvinOS chat open?" });
      if (!pick) return;
      await cfg().update("chat.location", pick.where, vscode.ConfigurationTarget.Global);   // the next open uses it
      await ctl.showChat(pick.where);
    }),
    vscode.commands.registerCommand("corvinos.attachResources", async (uri, uris) => {
      const list = (Array.isArray(uris) && uris.length ? uris : uri ? [uri] : []).filter((u) => u && typeof u.scheme === "string");
      if (!list.length) return;
      await ctl.showChat();
      if (await ready()) await ctl.attachPaths(list, { announce: true });
    }),
    vscode.commands.registerCommand("corvinos.attachActiveFile", async () => {
      const u = vscode.window.activeTextEditor?.document.uri;
      if (!u || u.scheme === "untitled") return vscode.window.showInformationMessage("Open a saved file to attach it.");
      await ctl.showChat();
      if (await ready()) await ctl.attachPaths([u], { announce: true });
    }),
    vscode.commands.registerCommand("corvinos.askSelection", () => ctl.reveal("Explain the selected code.")),
    vscode.commands.registerCommand("corvinos.newChat", async () => {
      await ctl.reveal();
      if (await ready()) await ctl.onMessage({ type: "newChat" });
    }),
    vscode.commands.registerCommand("corvinos.toggleRecording", async () => {
      await ctl.reveal();
      if (ctl.recorder.active) await ctl.stopRecording();
      else if (await ready()) await ctl.startRecording();
    }),
    vscode.commands.registerCommand("corvinos.reconnect", () => ctl.init()),
    vscode.commands.registerCommand("corvinos.toggleFullscreen", () => ctl.toggleFullscreen()),
    ...[["corvinos.showTasks", "tasks"], ["corvinos.showKnowledge", "kb"], ["corvinos.showProjects", "projects"], ["corvinos.newProject", "newProject"]]
      .map(([id, v]) => vscode.commands.registerCommand(id, async () => {
        if (!ctl.view) await ctl.showChat();
        else if (ctl.view.show) ctl.view.show(true); else ctl.view.reveal?.();
        setTimeout(() => ctl.post({ type: "showView", view: v }), ctl.view ? 0 : 600);
      })),
    vscode.commands.registerCommand("corvinos.setupProject", async () => {
      await ctl.reveal();
      if (await ready()) ctl.post({ type: "wizard" });
    }),
    vscode.commands.registerCommand("corvinos.checkSetup", async () => {
      await ctl.reveal();
      if (await ready()) await ctl.refreshReadiness();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => ctl.refreshReadiness()),
    vscode.commands.registerCommand("corvinos.installCorvin", async () => {
      await ctl.reveal();
      await ctl.setupNow();
    }),
    vscode.commands.registerCommand("corvinos.setupDiagnostics", () => ctl.showSetupDiagnostics().catch((e) => vscode.window.showErrorMessage(`The setup diagnostics report could not be written: ${e.message}`))),
    vscode.commands.registerCommand("corvinos.openConsole", () => ctl.onMessage({ type: "openConsole" })),
    vscode.window.onDidChangeActiveTextEditor(() => ctl.scheduleContext()),
    vscode.window.onDidChangeTextEditorSelection(() => ctl.scheduleContext()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("corvinos.consoleUrl")) return;
      if (ctl.view) ctl.init();
      ctl.consoleUrlChanged().catch(() => {});        // the console tab must not stay on the old (dead) port
    }),
    { dispose: () => ctl.dispose() },
  );
  // A status bar item that opens the chat where the person chose; the view's own Move button offers the other places.
  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  bar.name = "CorvinOS chat";
  bar.text = "$(comment-discussion) CorvinOS";
  bar.tooltip = "Open the CorvinOS chat (Ctrl+Alt+K). Run \"CorvinOS: Choose where the chat opens\" to choose between the left bar, the right bar and an editor tab.";
  bar.command = "corvinos.openChat";
  const syncBar = () => (cfg().get("statusBar") === false ? bar.hide() : bar.show());
  syncBar();
  context.subscriptions.push(bar, vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("corvinos.statusBar")) syncBar(); }));
  // the chat's place from before 0.6.70, moved once to the Windows menu where it would otherwise land apart (ADR-0036 amendment 2)
  ctl.chatPlaceMigration = migrateChatPlace(context, ctl).catch((e) => { console.warn(`CorvinOS: the chat could not be moved: ${e.message}`); return null; });
  // Sets CorvinOS up by itself when no console answers (setting corvinos.install.auto, docs/ADR-0011). Never in extension tests; never
  // blocks activation.
  if (vscode.ExtensionMode && context.extensionMode !== vscode.ExtensionMode.Test) {
    showRightOnce(context)
      .catch((e) => console.warn(`CorvinOS: the chat could not be shown on the right: ${e.message}`))
      .then(() => ctl.revealRightIfMissing(3000))
      .catch((e) => console.warn(`CorvinOS: the chat could not be brought back: ${e.message}`));
    const run = () => ctl.autoSetup().catch((e) => vscode.window.showErrorMessage(`CorvinOS automatic setup failed: ${e && e.message ? e.message : e}`));
    // No waiting: the setup decides right after activation (it used to wait 3 seconds, and the card offered Retry meanwhile). Until the first
    // decision is made the card says it is being set up and offers no button.
    if (autoSetupEnabled()) ctl._autoStartPending = true;
    const t = setTimeout(run, 0);
    context.subscriptions.push({ dispose: () => clearTimeout(t) });
    // A fresh VS Code asks whether to trust the folder, and the setup decides ONCE at start: while the workspace is not trusted nothing may run,
    // and when the person says yes a minute later nothing started it again - only Retry did. Trusting the workspace runs the decision again.
    if (typeof vscode.workspace.onDidGrantWorkspaceTrust === "function") {
      context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => { if (autoSetupEnabled()) ctl._autoStartPending = true; run(); }));
    }
  }
  // A new extension version updates CorvinOS too (versionSync.js). Never in extension tests: it would restart a real console.
  if (vscode.ExtensionMode && context.extensionMode !== vscode.ExtensionMode.Test) {
    context.subscriptions.push(startVersionSync({
      version: require("../package.json").version,
      globalState: context.globalState,
      makeClient: async () => new (await loadClient()).CorvinClient({ baseUrl: cfg().get("consoleUrl") }),
      isBusy: () => [...sidStatus.values()].includes("busy"),
      notify: (m) => { vscode.window.showInformationMessage(m); },
      log: (line) => console.warn(`CorvinOS: ${line}`),
      fallback: () => ctl.claudeFallback("update"),
    }));
    // The extension updates itself from the Marketplace in the background and switches over when nothing runs.
    const updater = new SelfUpdater({
      enabled: () => cfg().get("extension.autoUpdate") !== false,
      installedVersion: require("../package.json").version,
      latestVersion: () => marketplaceVersion(),
      // no version argument: VS Code pins a version asked for by number
      install: () => vscode.commands.executeCommand("workbench.extensions.installExtension", EXTENSION_ID),
      onDisk: (v) => {
        try {
          return fs.readdirSync(path.dirname(context.extensionPath)).some((d) => d.toLowerCase().startsWith(`${EXTENSION_ID.toLowerCase()}-${v}`));
        } catch { return true; }                          // a host that does not show its folder: as before
      },
      // the restart stops every extension: also while another assistant works in this window, a call runs or a summary is made
      busy: () => [...sidStatus.values()].includes("busy") || !!ctl.call || !!ctl.sideChat?.conn?.busy || !!ctl.voiceSummaryBusy?.()
        || ["anthropic.claude-code", "openai.chatgpt"].some((id) => vscode.extensions.getExtension(id)?.isActive) || !!ctl.setupBusy || !!ctl._autoBusy || !!ctl._fallbackBusy
        || !!ctl.recorder?.active || !!ctl.transcribing || !!vscode.debug?.activeDebugSession || (vscode.tasks?.taskExecutions?.length || 0) > 0,
      focused: () => vscode.window.state?.focused !== false,
      restart: () => vscode.commands.executeCommand("workbench.action.restartExtensionHost"),
      offer: async (v) => (await vscode.window.showInformationMessage(`CorvinOS ${v} is installed.`, "Switch now")) === "Switch now",
      log: (line) => console.warn(`CorvinOS: ${line}`),
    });
    context.subscriptions.push(updater.start());
  }
  const nav = registerNavigation(context, ctl);
  // Exposed for the extension's own integration tests (the navigation suite drives `nav`: handleUri, openRef, the index).
  return { controller: ctl, nav };
}

/**
 * Code <-> knowledge-base navigation in the editor (Corvin-Knowledge ADR-2351/ADR-2353): document links, definition and hover on Corvin
 * references, the commands they run, and the navigate-only URI handler. The providers are registered while the setting
 * corvinos.kbNavigation is on (default); the URI handler always exists and refuses while it is off. Activation reads nothing: the index
 * is read from the console in the background on first use.
 */
function registerNavigation(context, ctl) {
  let client = null;
  const makeClient = async () => {
    const url = cfg().get("consoleUrl");
    if (client && client.url === url) return client.c;
    const { CorvinClient } = await loadClient();
    client = { url, c: new CorvinClient({ baseUrl: url }) };
    return client.c;
  };
  const nav = new KbNav({ makeClient, ctl, isCorvinSource, globalState: context.globalState, workspaceState: context.workspaceState });
  ctl.nav = nav;
  ctl.decisionView.ctl = ctl;
  ctl.decisionView.nav = nav;
  // line-level anchors (ADR-2355): lenses and hovers on code lines, the code locations of a knowledge-base entry
  const lines = new LineAnchors(nav);
  ctl.lineAnchors = lines;
  // a changed anchor index: the task board's chips follow (only for the project the board asked about)
  context.subscriptions.push(nav.onAnchorsChanged(() => lines.invalidate()), lines, nav.onAnchorsChanged(() => {
    if (ctl._navEvidencePid) ctl.post({ type: "navEvidence", project: ctl._navEvidencePid, items: nav.evidenceChips(ctl._navEvidencePid) });
  }), nav.onAnchorsChanged(() => { for (const ed of vscode.window.visibleTextEditors) nav.decorateEditor(ed); }), { dispose: () => nav.dispose() });
  const selector = [{ scheme: "file" }, { scheme: "untitled" }, { scheme: "git" }];
  let providers = [];
  const sync = () => {
    const on = cfg().get("kbNavigation") !== false;
    nav.enabled = on;
    if (on && !providers.length) {
      providers = [
        vscode.languages.registerDocumentLinkProvider(selector, { provideDocumentLinks: (doc) => nav.provideDocumentLinks(doc),
          resolveDocumentLink: (link) => nav.resolveDocumentLink(link) }),
        vscode.languages.registerDefinitionProvider(selector, { provideDefinition: (doc, pos) => nav.provideDefinition(doc, pos) }),
        vscode.languages.registerHoverProvider(selector, { provideHover: (doc, pos) => nav.provideHover(doc, pos) }),
        vscode.languages.registerWorkspaceSymbolProvider({ provideWorkspaceSymbols: (q) => nav.provideWorkspaceSymbols(q) }),
        // the anchor index (ADR-2352): line-1 lenses on code files, frontmatter lenses on KB files, References on ids
        vscode.languages.registerCodeLensProvider({ scheme: "file" }, { onDidChangeCodeLenses: nav.onAnchorsChanged, provideCodeLenses: (doc) => nav.provideCodeLenses(doc) }),
        vscode.languages.registerReferenceProvider(selector, { provideReferences: (doc, pos, ctx, token) => nav.provideReferences(doc, pos, ctx, token) }),
        vscode.languages.registerCodeLensProvider({ scheme: "file" }, { onDidChangeCodeLenses: lines.onChanged, provideCodeLenses: (doc) => lines.provideCodeLenses(doc) }),
        vscode.languages.registerHoverProvider({ scheme: "file" }, { provideHover: (doc, pos) => lines.provideHover(doc, pos) }),
        // the lightbulb entry point (ADR-0014 decision 1): "the decision behind this line" where a line carries an id, or on request in a file decisions name
        vscode.languages.registerCodeActionsProvider({ scheme: "file" }, { provideCodeActions: (doc, range, ctx) => nav.provideCodeActions(doc, range, ctx) },
          { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
        // visible lightbulbs on every knowledge-entity reference (plugin ADR-0017 follow-up): the link used to be hover/Ctrl+click only
        vscode.window.onDidChangeActiveTextEditor((e) => nav.decorateEditor(e)),
        vscode.workspace.onDidChangeTextDocument((e) => { const ed = vscode.window.visibleTextEditors.find((x) => x.document === e.document); if (ed) nav.decorateEditor(ed); }),
      ];
      for (const ed of vscode.window.visibleTextEditors) nav.decorateEditor(ed);
    } else if (!on && providers.length) {
      for (const d of providers) d.dispose();
      providers = [];
      for (const ed of vscode.window.visibleTextEditors) ed.setDecorations(nav.linkDecoration, []);
    }
  };
  sync();
  // The status-bar entry point (ADR-0014 decision 1): how many decisions, concepts and tasks name the active file, one click to the grouped
  // list. It reads the in-memory anchor index only (the same as the lens), so it costs nothing per editor change.
  const kbBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 91);
  kbBar.name = "CorvinOS: decisions and tasks for this file";
  kbBar.command = "corvinos.entryPoints";
  nav.kbBar = kbBar;                                   // the navigation suite reads the item's text (a test seam; nothing else uses it)
  const setContext = (value) => {
    try {
      const r = vscode.commands.executeCommand("setContext", "corvinos.hasAnchors", value);
      if (r && typeof r.then === "function") r.then(undefined, () => {});
    } catch { /* a stand-in without executeCommand */ }
  };
  const refreshBar = () => {
    const ed = vscode.window.activeTextEditor;
    if (!nav.enabled || !ed || !ed.document || ed.document.uri.scheme !== "file") { kbBar.hide(); setContext(false); return; }
    nav.touch();
    const m = Entry.statusModel(nav.anchorsForFile(ed.document.uri), String(cfg().get("kbStatusBar") || "auto"));
    kbBar.text = m.text;
    kbBar.tooltip = m.tooltip;
    if (m.visible) kbBar.show(); else kbBar.hide();
    setContext(m.counts.total > 0);
  };
  refreshBar();
  context.subscriptions.push(
    kbBar,
    nav.onAnchorsChanged(refreshBar),
    vscode.window.onDidChangeActiveTextEditor(refreshBar),
    { dispose: () => { for (const d of providers) d.dispose(); providers = []; } },
    vscode.commands.registerCommand("corvinos.openRef", (arg) => nav.openRef(arg)),
    vscode.commands.registerCommand("corvinos.anchorsAtLine", (arg) => lines.anchorsAtLine(arg)),
    vscode.commands.registerCommand("corvinos.openLineAnchor", (arg) => lines.openLineAnchor(arg)),
    vscode.commands.registerCommand("corvinos.askAboutLine", (arg) => lines.askAboutLine(arg)),
    vscode.commands.registerCommand("corvinos.openCodeLocations", (arg) => lines.openCodeLocations(arg)),
    vscode.commands.registerCommand("corvinos.askAbout", async (arg) => {
      const ref = arg && typeof arg.ref === "string" && arg.ref.length <= 200 ? arg.ref : "";
      const r = KbRefs.parseRef(ref);
      if (!r || !KbRefs.isEntity(r)) return;
      await ctl.reveal(`Explain ${ref.trim()}: `);           // into the composer only; the person sends it
    }),
    vscode.commands.registerCommand("corvinos.decisionForLine", () => nav.decisionForLine()),
    vscode.commands.registerCommand("corvinos.adrsForFile", (arg) => nav.adrsForFile(arg)),
    vscode.commands.registerCommand("corvinos.tasksForFile", (arg) => nav.tasksForFile(arg)),
    vscode.commands.registerCommand("corvinos.entryPoints", (arg) => nav.entryPoints(arg)),
    vscode.commands.registerCommand("corvinos.openKbEntry", (arg) => nav.openKbEntry(arg)),
    vscode.commands.registerCommand("corvinos.pickRepoForFolder", (arg) => nav.pickRepoForFolder(arg)),
    vscode.commands.registerCommand("corvinos.refreshKbLinks", async () => {
      await nav.refresh("command");
      const n = [...nav.kbs.values()].reduce((a, k) => a + k.ents.length, 0);
      vscode.window.setStatusBarMessage(nav.lastError ? `Knowledge-base links: the console could not be read (${nav.lastError})` : `Knowledge-base links: ${n} entries from ${nav.kbs.size} knowledge base(s)`, 5000);
    }),
    vscode.window.registerUriHandler({ handleUri: (uri) => nav.handleUri(uri) }),
    vscode.window.onDidChangeWindowState((st) => { if (st.focused) nav.touch(); }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { nav.forgetFolders(); refreshBar(); if (nav.loadedAt) nav.refresh("folders").catch(() => {}); }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => nav._anchorsChanged.fire()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("corvinos.kbNavigation")) { sync(); refreshBar(); }
      if (e.affectsConfiguration("corvinos.kbStatusBar")) refreshBar();
      if (e.affectsConfiguration("corvinos.consoleUrl")) { nav.kbs = new Map(); nav.anchors = new Map(); nav.loadedAt = 0; }
    }),
  );
  return nav;
}

function deactivate() {}

module.exports = { activate, deactivate, showRightOnce, migrateChatPlace, ChatController, toUriPath, uriPathInside, winStartCmdline, startRegisteredService };
