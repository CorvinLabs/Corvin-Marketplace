// The side chat view (CONCEPT-0150, T-0654; minimal T-0655/T-0656; plugin ADR-0021). A dockable view `corvinos.sideChat` with its own small
// controller - NOT a second ChatController, which keeps exactly one live surface. It is bound to the main chat that is open:
//
//   - the main chat's ONE side session (console kind "side", parent_sid = the main chat, ADR-2363) is looked up when the main chat changes
//     and created only on the first send / pin / note (a main chat that never used the side chat gets none);
//   - the side session is an ordinary console session with its own ChatConnection, so its turns pass the same gates and are recorded like
//     any other; history comes back from GET /chat/sessions/{sid}/turns after a restart;
//   - "To agent (btw)" sends a note to the MAIN chat's running answer - only after the page showed the exact text and the person clicked
//     "Send to agent"; with no running answer the button is disabled (the console would answer no_active_stream anyway);
//   - the idea board (ADR-2364) of the side session: answers pinned as message cards, notes, unpin. Drawings on the board, reorder and
//     "to agent" with files are not part of this minimal pane (T-0656 stays open for them).
//
// The main ChatController tells this one `{ sid, title, running }` in-process (setMain); nothing of it travels over the network.
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { uploadPaths } = require("./attachments");

const SID_RE = /^[A-Za-z0-9_-]{8,64}$/;

class SideChatController {
  /** deps: { context, getClient(): CorvinClient|null, loadClient(): Promise<module>, mainCtl: ChatController, log(msg) } */
  constructor(deps) {
    this.context = deps.context;
    this.getClient = deps.getClient;
    this.loadClient = deps.loadClient;
    // The main ChatController - NOT for its chat, only for its mic (standaloneStartRecording/
    // standaloneStopRecording, operator request 2026-12-23: "same functions as the main chat").
    // Reusing it is what already keeps the Voice Summary panel's mic from fighting the main
    // chat's over one microphone (CONCEPT-0150's original risk) - the side chat gets the same
    // guarantee for free instead of owning a second Recorder instance.
    this.mainCtl = deps.mainCtl || null;
    this.log = deps.log || (() => {});
    this.view = null;
    this.main = null;        // { sid, title, running }
    this.sideSid = null;     // the main chat's side session, once it exists
    this.conn = null;
    this.board = { version: 1, cards: [] };
    this._gen = 0;
    this._ready = null;      // resolves when this.conn is connected
    // Canvas panel (ADR-2371 / CONCEPT-0154; side-chat wiring, CONCEPT-0171): one open canvas at a time, scoped to this side
    // session (owner_scope "chat", owner_ref = sideSid). canvasWs is a receive-only live feed of ops OTHER actors (another tab,
    // or the agent via its own inbox drain) just committed - this view's own submissions already get their result from the
    // REST response.
    this.canvas = null;      // the open canvas (server shape + agent_inbox_path), or null
    this.canvasWs = null;
    this._canvasFrom = new Map();     // canvas id -> { sid, client } it was opened with: what is saved late goes there
    this._canvasUsed = false;         // the page has asked for drawings
    this.retryMs = 1000;
    this._canvasGen = 0;              // bumped by closeCanvas() itself - its own generation, not the chat's _gen
    this._canvasReconnectAttempt = 0;
  }

  html(webview) {
    const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
    webview.options = { enableScripts: true, localResourceRoots: [] };
    return fs.readFileSync(path.join(this.context.extensionPath, "media", "sideChat.html"), "utf8").split("{{NONCE}}").join(nonce);
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((m) => { this.onMessage(m).catch((e) => this.post({ type: "error", message: e.message })); });
    view.onDidDispose(() => { if (this.view === view) this.view = null; });
  }

  // the view and, once detached into a window of its own (ownWindow.detachable, ADR-0023), its panel: both show the same side chat
  post(m) { for (const s of [this.view, this.panel]) if (s) s.webview.postMessage(m); }

  postState() {
    this.post({ type: "state", main: this.main, side: this.sideSid ? { sid: this.sideSid } : null });
  }

  /** From the main ChatController: the open main chat and whether it is answering. A new main chat switches to its own side session. */
  setMain(main) {
    const next = main && SID_RE.test(main.sid || "") ? { sid: main.sid, title: String(main.title || ""), running: !!main.running } : null;
    const switched = (next && next.sid) !== (this.main && this.main.sid);
    if (switched && this.sideSid && this.mainCtl?.call?.sid === this.sideSid) this.mainCtl.call.stop();
    this.main = next;
    if (switched) this.switchTo().catch((e) => this.log(`side chat: ${e.message}`));
    else this.postState();
  }

  dropConnection() {
    this._gen++;
    if (this.conn) { try { this.conn.close(); } catch { /* gone */ } }
    this.conn = null;
    this._ready = null;
    this.dropCanvas();
  }

  /** Closes the open drawing AND tells the page: a page that still shows it would wait for answers that never come. */
  dropCanvas() {
    const wasOpen = !!this.canvas;
    this.closeCanvas();
    if (wasOpen) { this.post({ type: "canvasState", canvas: null }); this.post({ type: "canvasList", canvases: [] }); }
  }

  /** `status` (HTTP) tells the page a refusal from "no answer": only a refused op is given up. */
  canvasFailed(request, e, extra = {}) {
    this.post({ type: "canvasError", for: request, message: String((e && e.message) || e).slice(0, 300), ...(e && e.status ? { status: e.status } : {}), ...extra });
  }

  /** The open drawing no longer exists (deleted in another window). */
  async canvasGone() {
    this.closeCanvas();
    this.post({ type: "canvasState", canvas: null });
    await this.canvasList();
    this.canvasFailed("canvasOpen", "This drawing was deleted.");
  }

  /** What was not saved when the page left a drawing. It belongs to the chat that drawing was opened in, whichever chat is open
   * now. Every op is safe to repeat; a refused one is skipped, one without an answer is tried again for about a minute. */
  async canvasFlush({ canvasId, ops }) {
    const from = this._canvasFrom.get(canvasId);
    if (!from) return;
    for (const { op, layer } of ops) {
      for (let attempt = 0; attempt < 7; attempt++) {
        try { await from.client.appendCanvasOp(from.sid, canvasId, op, layer, 0); break; } catch (e) {
          if (e && e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status)) { this.log(`side chat: a change to a drawing was refused (${e.message})`); break; }
          await new Promise((r) => setTimeout(r, Math.min(this.retryMs * 2 ** attempt, 15000)));
        }
      }
    }
  }

  closeCanvas() {
    this._canvasGen++;  // invalidates any in-flight reconnect timer for the socket just closed, deliberate or not
    if (this.canvasWs) { try { this.canvasWs.close(); } catch { /* gone */ } }
    this.canvasWs = null;
    this.canvas = null;
  }

  async canvasList() {
    this._canvasUsed = true;
    if (!this.sideSid) { this.post({ type: "canvasList", canvases: [] }); return; }
    const client = this.getClient();
    try {
      const canvases = await client.listCanvases(this.sideSid);
      this.post({ type: "canvasList", canvases });
    } catch (e) {
      this.post({ type: "canvasList", error: String(e.message || e).slice(0, 300) });   // the page keeps the list it has
    }
  }

  /** Opens (or creates, if `canvasId` is omitted) a canvas and starts its live feed. Only one canvas is open per side chat at a
   * time - opening a second one closes the first's socket first. */
  async openCanvas({ canvasId, title }) {
    let gen = this._gen, canvasGen = this._canvasGen;
    try {
      const sid = await this.ensureSide();
      const client = this.getClient();
      this.closeCanvas();         // bumps _canvasGen - captured fresh, after the bump
      gen = this._gen;
      canvasGen = this._canvasGen;
      const canvas = canvasId ? await client.getCanvas(sid, canvasId) : await client.createCanvas(sid, title || "Untitled");
      this._canvasFrom.set(canvas.canvas_id, { sid, client });
      if (gen !== this._gen || canvasGen !== this._canvasGen) return;
      this.canvas = canvas;
      this.post({ type: "canvasState", canvas });
      this._canvasReconnectAttempt = 0;
      this._connectCanvasSocket(sid, canvas.canvas_id, canvasGen);
    } catch (e) {
      if (gen !== this._gen || canvasGen !== this._canvasGen) return;
      if (!this.canvas) this.post({ type: "canvasState", canvas: null });      // the previous one is closed: show the list
      this.canvasFailed("canvasOpen", e);
      await this.canvasList();
    }
  }

  /** Opens the canvas's live-broadcast socket, reconnecting with a short backoff on an
   * unexpected close (operator 2026-12-24: "nach dem zeichnen des agenten soll das bild auch
   * gleich upgedatet werden") - a dropped socket (a network hiccup, the console restarting,
   * an idle timeout) used to leave the page silently stale: the canvas still looked "open" but
   * no OTHER actor's op - the agent's inbox-drain commits included - ever arrived again until
   * the person closed and reopened the panel by hand. Stops reconnecting on its own the moment
   * `canvasGen` goes stale - closeCanvas() bumps `_canvasGen` on EVERY close, deliberate (the
   * toggle button, switching main chats) or not, so a person-initiated close never keeps
   * silently redialling a canvas they have since left. A dedicated generation counter, not the
   * chat's own `_gen`: closeCanvas() alone must invalidate THIS without also invalidating
   * whatever else `_gen` guards for the chat connection. */
  _connectCanvasSocket(sid, canvasId, canvasGen) {
    const client = this.getClient();
    const attempt = this._canvasReconnectAttempt;
    this.canvasWs = client.openCanvasSocket(sid, canvasId, {
      onOpen: () => {
        if (canvasGen !== this._canvasGen) return;
        this._canvasReconnectAttempt = 0;
        if (attempt > 0) this.canvasRefresh().catch(() => {});   // what was drawn while the socket was down
      },
      onEvent: (ev) => { if (canvasGen === this._canvasGen && this.canvasWs) this.post({ type: "canvasStreamEvent", event: ev }); },
      onClose: () => {
        if (canvasGen !== this._canvasGen) return;
        this.canvasWs = null;
        this._canvasReconnectAttempt = attempt + 1;
        const delayMs = Math.min(1000 * 2 ** attempt, 15000);
        setTimeout(() => { if (canvasGen === this._canvasGen) this._connectCanvasSocket(sid, canvasId, canvasGen); }, delayMs);
      },
    });
  }

  /** Renames or deletes a drawing from the list (or the open one), then sends the list again. */
  async canvasManage({ type, canvasId, title }) {
    if (!this.sideSid) return;
    const client = this.getClient();
    const gen = this._canvasGen;
    const isOpen = !!this.canvas && this.canvas.canvas_id === canvasId;
    try {
      if (type === "canvasRename") {
        const renamed = await client.renameCanvas(this.sideSid, canvasId, String(title || ""));
        if (isOpen && gen === this._canvasGen) { this.canvas = renamed; this.post({ type: "canvasState", canvas: renamed }); }
      } else {
        await client.deleteCanvas(this.sideSid, canvasId);
        if (isOpen && gen === this._canvasGen) { this.closeCanvas(); this.post({ type: "canvasState", canvas: null }); }
      }
    } catch (e) {
      this.canvasFailed(type, e);
    }
    await this.canvasList();
  }

  /** Reads the open canvas again: another actor changed layers, or live events were missed. */
  async canvasRefresh() {
    if (!this.canvas) return;
    const client = this.getClient();
    const gen = this._canvasGen;
    try {
      const fresh = await client.getCanvas(this.canvas.owner_ref, this.canvas.canvas_id);
      if (gen !== this._canvasGen) return;   // closed or switched meanwhile
      this.canvas = fresh;
      this.post({ type: "canvasState", canvas: fresh });
    } catch (e) {
      if (gen !== this._canvasGen) return;
      if (e && e.status === 404) await this.canvasGone();
      else this.canvasFailed("canvasRefresh", e);
    }
  }

  async canvasOp({ op, layer, baseVersion, opId }) {
    if (!this.canvas) { this.post({ type: "canvasState", canvas: null }); this.canvasFailed("canvasOp", "No canvas is open."); return; }
    const client = this.getClient();
    const gen = this._canvasGen;
    try {
      const canvas = await client.appendCanvasOp(this.canvas.owner_ref, this.canvas.canvas_id, op, layer, baseVersion);
      if (gen !== this._canvasGen) return;   // saved, but the person has closed or switched the canvas since
      this.canvas = canvas;
      this.post({ type: "canvasState", canvas, opId });
    } catch (e) {
      if (gen !== this._canvasGen) return;
      if (e && e.status === 404) { await this.canvasGone(); return; }
      // A stale base_version (409) means another actor (the agent, another tab) committed meanwhile: re-fetch rather than
      // parse the opaque error text (corvin-client.mjs's generic error shaping does not surface structured 409 detail here),
      // so the page can redraw from the real current state and let the person retry their stroke on top of it.
      if (e && e.status === 409) {
        try {
          const fresh = await client.getCanvas(this.canvas.owner_ref, this.canvas.canvas_id);
          if (gen !== this._canvasGen) return;
          this.canvas = fresh;
          this.post({ type: "canvasState", canvas: fresh, staleOp: true, opId });
          return;
        } catch { /* fall through to the generic error */ }
      }
      this.canvasFailed("canvasOp", e, { opId });
    }
  }

  async canvasUploadAsset({ reqId, dataB64, name, mime }) {
    if (!this.canvas) { this.post({ type: "canvasAssetResult", id: reqId, ok: false, error: "No canvas is open." }); return; }
    const client = this.getClient();
    try {
      const data = Buffer.from(String(dataB64 || ""), "base64");
      const r = await client.uploadCanvasAsset(this.canvas.owner_ref, this.canvas.canvas_id, { name: String(name || "image.png"), mime: String(mime || "image/png"), data });
      this.post({ type: "canvasAssetResult", id: reqId, ok: true, assetId: r.asset_id });
    } catch (e) {
      this.post({ type: "canvasAssetResult", id: reqId, ok: false, error: String(e.message || e).slice(0, 300) });
    }
  }

  async canvasFetchAsset({ reqId, assetId }) {
    if (!this.canvas) { this.post({ type: "canvasAssetFetched", id: reqId, assetId, ok: false, error: "No canvas is open." }); return; }
    const client = this.getClient();
    try {
      const { mime, data } = await client.canvasAsset(this.canvas.owner_ref, this.canvas.canvas_id, assetId);
      this.post({ type: "canvasAssetFetched", id: reqId, assetId, ok: true, mime, b64: Buffer.from(data).toString("base64") });
    } catch (e) {
      this.post({ type: "canvasAssetFetched", id: reqId, assetId, ok: false, error: String(e.message || e).slice(0, 300) });
    }
  }

  /** "Save as image..." (operator 2026-12-24: "bilder laden oder speichern soll funktionieren") - the
   * rendered stage is already a flattened PNG the moment the page calls canvas.toDataURL(), so this is
   * a plain save-to-disk, same shape as the main chat's own saveMedia (extension.js): a native Save
   * dialog, then write the bytes - no server round-trip, no asset/layer involved. */
  async canvasExportPng({ dataB64, suggestedName }) {
    const safe = String(suggestedName || "drawing.png").replace(/[\\/:*?"<>|]/g, "_").slice(0, 200) || "drawing.png";
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(os.homedir(), safe)), filters: { Image: ["png"] }, title: "Save the drawing as an image",
    });
    if (!target) return;
    try {
      await vscode.workspace.fs.writeFile(target, Buffer.from(String(dataB64 || ""), "base64"));
      vscode.window.showInformationMessage(`Saved ${path.basename(target.fsPath || target.path)}.`);
    } catch (e) {
      vscode.window.showErrorMessage(`The drawing could not be saved: ${e.message}`);
    }
  }

  /** Looks up (never creates) the side session of the current main chat and shows its history and board. */
  async switchTo() {
    this.dropConnection();
    const gen = this._gen;
    this.sideSid = null;
    this.board = { version: 1, cards: [] };
    this.postState();
    this.post({ type: "history", turns: [] });
    this.post({ type: "board", board: this.board });
    const client = this.getClient();
    if (!client || !this.main) return;
    const all = await client.listSessions({ includeSide: true });
    if (gen !== this._gen) return;
    const side = all.find((s) => s && s.kind === "side" && s.parent_sid === this.main.sid);
    if (!side) return;
    await this.attach(side.sid, gen);
  }

  async attach(sid, gen) {
    const client = this.getClient();
    this.sideSid = sid;
    this.postState();
    const [turns, board] = await Promise.all([client.turns(sid).catch(() => []), client.getBoard(sid).catch(() => ({ version: 1, cards: [] }))]);
    if (gen !== this._gen) return;
    this.board = board;
    this.post({ type: "history", turns });
    this.post({ type: "board", board });
    if (this._canvasUsed) await this.canvasList();      // the page shows drawings: now those of this chat
    if (gen !== this._gen) return;
    await this.connect(sid, gen);
  }

  async connect(sid, gen) {
    const { ChatConnection } = await this.loadClient();
    if (gen !== this._gen) return;
    let resolveReady;
    this._ready = new Promise((r) => { resolveReady = r; });
    const conn = new ChatConnection(this.getClient(), sid, {
      onEvent: (ev) => {
        if (this.conn !== conn) return;
        this.post({ type: "event", event: ev });
        this.mainCtl?.callHears(sid, ev);
      },
      onState: (st) => { if (st === "connected") resolveReady(true); },
      onGone: () => { if (this.conn === conn) { this.sideSid = null; this.dropConnection(); this.postState(); } },
    });
    this.conn = conn;
    await conn.start();
  }

  /** The recorder knows its owner by this function: start and stop must pass the same one. */
  micPoster() { return (this._micPoster ||= (msg) => this.post(msg)); }

  /** The side session of the main chat, created now if it does not exist yet (lazily, on the first send / pin / note). */
  async ensureSide() {
    if (this.sideSid) return this.sideSid;
    const gen = this._gen;
    if (this._ensuring && this._ensuring.gen === gen) return this._ensuring.promise;      // two actions at once share one session
    const mine = { gen, promise: this._createSide(gen).finally(() => { if (this._ensuring === mine) this._ensuring = null; }) };
    this._ensuring = mine;
    return mine.promise;
  }

  async _createSide(gen) {
    const client = this.getClient();
    if (!client) throw new Error("CorvinOS is not connected.");
    if (!this.main) throw new Error("Open a chat first: the side chat belongs to the main chat.");
    const s = await client.sideSession(this.main.sid);
    const moved = () => { if (gen !== this._gen) throw new Error("The main chat was changed meanwhile. Nothing was sent; try again."); };
    moved();
    this.sideSid = s.sid;
    this.postState();
    const board = await client.getBoard(s.sid).catch(() => ({ version: 1, cards: [] }));
    moved();
    this.board = board;
    await this.connect(s.sid, gen);
    return s.sid;
  }

  /** The canvas's identity, appended to whatever is sent to an agent - the MAIN chat via btw(),
   * or (CONCEPT-0155) this side session's OWN conversation via send() - so either one can call
   * assistant.canvas_draw / assistant.canvas_import_image on THIS canvas instead of guessing a
   * path, or not knowing one is even open. A plain text suffix, since both channels carry text
   * only. Asks for SEVERAL small calls (one stroke/shape each) rather than one big one - not a
   * backend requirement, purely a prompting nudge - so a person with the panel open sees the
   * drawing build up op by op instead of appearing all at once (operator 2026-12-24: "vielleicht
   * kann man dem agenten ja beim malen zuschauen" - the live per-op broadcast this already
   * reaches already supports that; the only missing piece was an agent drawing in one shot). */
  canvasHintSuffix() {
    if (!this.canvas) return "";
    return `\n\n[Canvas open: inbox_path=${this.canvas.agent_inbox_path}, base_version=${this.canvas.version}, ` +
      `owner_scope=chat, owner_ref=${this.canvas.owner_ref}, canvas_id=${this.canvas.canvas_id}. ` +
      `Use assistant.canvas_draw (and assistant.canvas_import_image first for a new image) to draw on it - ` +
      `several separate calls, one stroke or shape each, roughly in the order you would actually draw it ` +
      `(outline first, then details), so the person watching sees it build up instead of appearing all at once. ` +
      `Set layer.group="turn-${Date.now().toString(36)}" on every layer you add in this reply, so it shows as one layer group.]`;
  }

  async send(text) {
    await this.ensureSide();
    const ok = await Promise.race([this._ready, new Promise((r) => setTimeout(() => r(false), 15000))]);
    if (!ok || !this.conn || !this.conn.send(text + this.canvasHintSuffix())) throw new Error("The side chat could not reach the console. Try again.");
  }

  /** A /btw note to the MAIN chat's running answer - called only after the page's preview and its explicit "Send to agent". */
  async btw(text) {
    const client = this.getClient();
    if (!client || !this.main) return { status: "failed", reason: "no main chat" };
    const clientId = `side${crypto.randomBytes(9).toString("hex")}`;
    const full = text + this.canvasHintSuffix();
    try {
      const r = await client.btw(this.main.sid, full, "text", clientId);
      return { status: String(r?.status || "failed"), reason: r?.reason ? String(r.reason) : undefined };
    } catch (e) {
      return { status: "failed", reason: String(e.message || e).slice(0, 200) };
    }
  }

  async saveBoard(cards) {
    const sid = await this.ensureSide();
    const board = { version: 1, cards: cards.map((c, i) => ({ ...c, order: i })) };
    await this.getClient().putBoard(sid, board);
    this.board = board;
    this.post({ type: "board", board });
  }

  newId() { return `c${crypto.randomBytes(6).toString("hex")}`; }

  /** A human-drawn sketch (T-0656): the page already rendered the PNG client-side (CorvinDrawingCanvas,
   * same tool as the main chat's attach-sketch, T-0651) and hands it here as base64, same shape as
   * attachData in the main ChatController. Uploaded through the normal attachment route, then pinned
   * as a drawing card - no new backend path beyond the board route itself. */
  async attachDrawing({ pngB64, pngName, jsonB64, jsonName, caption }) {
    const sid = await this.ensureSide();
    const client = this.getClient();
    if (!client) throw new Error("CorvinOS is not connected.");
    if (typeof pngB64 !== "string" || typeof pngName !== "string") throw new Error("missing drawing PNG");
    const items = [{ name: pngName.slice(0, 200), mime: "image/png", data: new Uint8Array(Buffer.from(pngB64, "base64")) }];
    if (typeof jsonB64 === "string" && typeof jsonName === "string") {
      items.push({ name: jsonName.slice(0, 200), mime: "application/json", data: new Uint8Array(Buffer.from(jsonB64, "base64")) });
    }
    await client.uploadAttachments(sid, items);
    const cards = (this.board.cards || []).slice().sort((a, b) => a.order - b.order);
    await this.saveBoard([...cards, {
      id: this.newId(), kind: "drawing", ref: `attachments/${pngName.slice(0, 200)}`,
      ...(typeof caption === "string" && caption.trim() ? { text: caption.trim().slice(0, 2000) } : {}),
    }]);
  }

  /** The PNG bytes of a board drawing card, for the page to show a thumbnail (CSP allows only data:/blob:
   * image sources - this webview has no local-resource access at all, so the host must read and
   * base64-encode the file itself; mirrors ChatController.fetchMedia for the main chat). */
  async fetchMedia(reqId, ref) {
    const sid = this.sideSid;
    const client = this.getClient();
    if (!sid || !client) { this.post({ type: "mediaResult", id: reqId, ok: false, error: "no side chat yet" }); return; }
    try {
      const { mime, data } = await client.workdirFile(sid, ref);
      this.post({ type: "mediaResult", id: reqId, ok: true, mime, b64: Buffer.from(data).toString("base64") });
    } catch (e) {
      this.post({ type: "mediaResult", id: reqId, ok: false, error: String(e.message || e).slice(0, 200) });
    }
  }

  attachedReply(files, failed, sid = this.sideSid) {
    this.post({ type: "attached", files, failed, sid });
  }

  /** Same functions as the main chat's attach (operator request 2026-12-23): a file/folder picker,
   * uploaded into the side session's own workdir - lazily created first if needed. Mirrors
   * ChatController.attachPick/attachPaths exactly, just against `ensureSide()` instead of `this.sid`. */
  async attachPick(kind) {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: kind === "files", canSelectFolders: kind === "folder", canSelectMany: true,
      openLabel: kind === "folder" ? "Attach folder" : "Attach", title: kind === "folder" ? "Attach a folder to the side chat" : "Attach files to the side chat",
      ...(folder ? { defaultUri: folder } : {}),
    });
    if (!uris?.length) return this.attachedReply([], []);
    const client = this.getClient();
    if (!client) return this.attachedReply([], [{ name: "files", error: "CorvinOS is not connected" }]);
    let sid;
    try {
      sid = await this.ensureSide();
    } catch (e) {
      return this.attachedReply([], [{ name: "files", error: e.message }]);
    }
    const local = uris.filter((u) => u.scheme === "file").map((u) => u.fsPath);
    const remote = uris.filter((u) => u.scheme !== "file");
    try {
      const r = local.length ? await uploadPaths(client, sid, local) : { files: [], failed: [] };
      if (remote.length && typeof this.mainCtl?.uploadUris === "function") {
        const far = await this.mainCtl.uploadUris(sid, remote);
        r.files.push(...far.files);
        r.failed.push(...far.failed);
      } else for (const u of remote) r.failed.push({ name: u.path.split("/").pop() || "file", error: "cannot be read from this window" });
      this.attachedReply(r.files, r.failed, sid);
    } catch (e) {
      this.attachedReply([], [{ name: "files", error: e.message }], sid);
    }
  }

  /** Files the page read itself (a drop, a pasted image): [{name, mime, b64}]. */
  async attachData(files) {
    const client = this.getClient();
    if (!client) return this.attachedReply([], [{ name: "files", error: "CorvinOS is not connected" }]);
    let sid;
    try {
      sid = await this.ensureSide();
    } catch (e) {
      return this.attachedReply([], [{ name: "files", error: e.message }]);
    }
    const list = (Array.isArray(files) ? files : []).slice(0, 10).filter((f) => f && typeof f.b64 === "string" && typeof f.name === "string" && f.b64.length <= 30_000_000);
    if (!list.length) return this.attachedReply([], [{ name: "files", error: "nothing to attach" }], sid);
    const failed = [];
    const items = [];
    for (const f of list) {
      const data = new Uint8Array(Buffer.from(f.b64, "base64"));
      if (!data.length) failed.push({ name: f.name.slice(0, 200), error: "is empty" });
      else items.push({ name: f.name.slice(0, 200), mime: typeof f.mime === "string" ? f.mime.slice(0, 100) : "", data });
    }
    if (!items.length) return this.attachedReply([], failed, sid);
    try {
      this.attachedReply(await client.uploadAttachments(sid, items), failed, sid);
    } catch (e) {
      this.attachedReply([], [...failed, ...items.map((i) => ({ name: i.name, error: e.message }))], sid);
    }
  }

  async onMessage(m) {
    if (!m || typeof m !== "object") return;
    const cards = () => (this.board.cards || []).slice().sort((a, b) => a.order - b.order);
    if (["openAt", "openRef", "openLink", "revealPath"].includes(m.type)) {
      if (this.mainCtl) await this.mainCtl.followLink(m);
    } else if (m.type === "attachDrawing") {
      await this.attachDrawing(m);
      return;
    } else if (m.type === "fetchMedia" && typeof m.id === "string" && typeof m.ref === "string") {
      await this.fetchMedia(m.id, m.ref);
      return;
    } else if (m.type === "ready") {
      this.postState();
      if (this.sideSid) {
        const client = this.getClient();
        this.post({ type: "history", turns: await client.turns(this.sideSid).catch(() => []) });
      }
      this.post({ type: "board", board: this.board });
      this.post({ type: "canvasState", canvas: this.canvas });
      if (this.sideSid) await this.canvasList();
    } else if (m.type === "send" && typeof m.text === "string") {
      const text = m.text.slice(0, 20000);
      try { await this.send(text); } catch (e) { this.post({ type: "sendFailed", text, message: String(e.message || e) }); }
    } else if (m.type === "cancel") {
      if (this.conn) this.conn.cancel();
    } else if (m.type === "callToggle") {
      if (this.mainCtl) await this.mainCtl.toggleCall(await this.ensureSide(), (msg) => this.post(msg));
    } else if (m.type === "micStart") {
      if (this.mainCtl) await this.mainCtl.standaloneStartRecording(this.micPoster());
    } else if (m.type === "micStop") {
      if (this.mainCtl) await this.mainCtl.standaloneStopRecording(this.micPoster());
    } else if (m.type === "attachPick") {
      await this.attachPick(m.kind === "folder" ? "folder" : "files");
    } else if (m.type === "attachData") {
      await this.attachData(m.files);
    } else if (m.type === "btw" && typeof m.text === "string") {
      const text = m.text.slice(0, 4000);
      const r = await this.btw(text);
      this.post({ type: "btwResult", ...r, text });
    } else if (m.type === "pin" && typeof m.text === "string") {
      const ref = typeof m.ref === "string" && /^turn:\d{1,6}$/.test(m.ref) ? m.ref : undefined;
      await this.saveBoard([...cards(), { id: this.newId(), kind: "message", ...(ref ? { ref } : {}), text: m.text.slice(0, 2000) }]);
    } else if (m.type === "note" && typeof m.text === "string" && m.text.trim()) {
      await this.saveBoard([...cards(), { id: this.newId(), kind: "note", text: m.text.trim().slice(0, 2000) }]);
    } else if (m.type === "unpin" && typeof m.id === "string") {
      await this.saveBoard(cards().filter((c) => c.id !== m.id));
    } else if (m.type === "canvasList") {
      await this.canvasList();
    } else if (m.type === "canvasOpen") {
      await this.openCanvas({ canvasId: typeof m.canvasId === "string" ? m.canvasId : undefined, title: typeof m.title === "string" ? m.title : undefined });
    } else if (m.type === "canvasRefresh") {
      await this.canvasRefresh();
    } else if ((m.type === "canvasRename" || m.type === "canvasDelete") && typeof m.canvasId === "string") {
      await this.canvasManage(m);
    } else if (m.type === "canvasClose") {
      this.closeCanvas();
      this.post({ type: "canvasState", canvas: null });
      await this.canvasList();
    } else if (m.type === "canvasOp" && typeof m.op === "string" && m.layer && typeof m.baseVersion === "number") {
      await this.canvasOp({ op: m.op, layer: m.layer, baseVersion: m.baseVersion, opId: m.opId });
    } else if (m.type === "canvasFlush" && typeof m.canvasId === "string" && Array.isArray(m.ops)) {
      await this.canvasFlush(m);
    } else if (m.type === "canvasUploadAsset" && typeof m.id === "string") {
      await this.canvasUploadAsset({ reqId: m.id, dataB64: m.dataB64, name: m.name, mime: m.mime });
    } else if (m.type === "canvasFetchAsset" && typeof m.id === "string" && typeof m.assetId === "string") {
      await this.canvasFetchAsset({ reqId: m.id, assetId: m.assetId });
    } else if (m.type === "canvasExportPng" && typeof m.dataB64 === "string") {
      await this.canvasExportPng({ dataB64: m.dataB64, suggestedName: m.suggestedName });
    }
  }

  dispose() { this.dropConnection(); }
}

module.exports = { SideChatController };
