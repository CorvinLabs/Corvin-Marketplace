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
const path = require("path");
const crypto = require("crypto");

const SID_RE = /^[A-Za-z0-9_-]{8,64}$/;

class SideChatController {
  /** deps: { context, getClient(): CorvinClient|null, loadClient(): Promise<module>, log(msg) } */
  constructor(deps) {
    this.context = deps.context;
    this.getClient = deps.getClient;
    this.loadClient = deps.loadClient;
    this.log = deps.log || (() => {});
    this.view = null;
    this.main = null;        // { sid, title, running }
    this.sideSid = null;     // the main chat's side session, once it exists
    this.conn = null;
    this.board = { version: 1, cards: [] };
    this._gen = 0;
    this._ready = null;      // resolves when this.conn is connected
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
    this.main = next;
    if (switched) this.switchTo().catch((e) => this.log(`side chat: ${e.message}`));
    else this.postState();
  }

  dropConnection() {
    this._gen++;
    if (this.conn) { try { this.conn.close(); } catch { /* gone */ } }
    this.conn = null;
    this._ready = null;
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
    await this.connect(sid, gen);
  }

  async connect(sid, gen) {
    const { ChatConnection } = await this.loadClient();
    if (gen !== this._gen) return;
    let resolveReady;
    this._ready = new Promise((r) => { resolveReady = r; });
    const conn = new ChatConnection(this.getClient(), sid, {
      onEvent: (ev) => { if (this.conn === conn) this.post({ type: "event", event: ev }); },
      onState: (st) => { if (st === "connected") resolveReady(true); },
      onGone: () => { if (this.conn === conn) { this.sideSid = null; this.dropConnection(); this.postState(); } },
    });
    this.conn = conn;
    await conn.start();
  }

  /** The side session of the main chat, created now if it does not exist yet (lazily, on the first send / pin / note). */
  async ensureSide() {
    if (this.sideSid) return this.sideSid;
    const client = this.getClient();
    if (!client) throw new Error("CorvinOS is not connected.");
    if (!this.main) throw new Error("Open a chat first: the side chat belongs to the main chat.");
    const s = await client.sideSession(this.main.sid);
    const gen = this._gen;
    this.sideSid = s.sid;
    this.postState();
    this.board = await client.getBoard(s.sid).catch(() => ({ version: 1, cards: [] }));
    await this.connect(s.sid, gen);
    return s.sid;
  }

  async send(text) {
    await this.ensureSide();
    const ok = await Promise.race([this._ready, new Promise((r) => setTimeout(() => r(false), 15000))]);
    if (!ok || !this.conn || !this.conn.send(text)) throw new Error("The side chat could not reach the console. Try again.");
  }

  /** A /btw note to the MAIN chat's running answer - called only after the page's preview and its explicit "Send to agent". */
  async btw(text) {
    const client = this.getClient();
    if (!client || !this.main) return { status: "failed", reason: "no main chat" };
    const clientId = `side${crypto.randomBytes(9).toString("hex")}`;
    try {
      const r = await client.btw(this.main.sid, text, "text", clientId);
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

  async onMessage(m) {
    if (!m || typeof m !== "object") return;
    const cards = () => (this.board.cards || []).slice().sort((a, b) => a.order - b.order);
    if (m.type === "attachDrawing") {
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
    } else if (m.type === "send" && typeof m.text === "string") {
      await this.send(m.text.slice(0, 20000));
    } else if (m.type === "cancel") {
      if (this.conn) this.conn.cancel();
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
    }
  }

  dispose() { this.dropConnection(); }
}

module.exports = { SideChatController };
