// Thin client for the CorvinOS console chat API, used by the VS Code host.
// No chat logic lives here: it authenticates, opens a chat, relays events and
// ships audio. The server contract is core/console/corvin_console/routes/chat.py
// and routes/voice.py in CorvinOS; docs/PROTOCOL.md describes what is used.
import WebSocket from "ws";
import { detectLanguage } from "./lang-detect.mjs";

export const CLIENT_NAME = "CorvinOS-IDE-Chat";
export const CLIENT_VERSION = "0.6.124";
const COOKIE = "corvin_console_sid";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export const LIMITS = Object.freeze({
  promptChars: 100_000,
  selectionChars: 20_000,
  openFiles: 20,
  btwChars: 4_000,
  ttsChars: 50_000,
  audioBytes: 25 * 1024 * 1024,
  titleChars: 120,
  // the console's own caps (attachments_common.py): 50 MB a file, 10 files a request; the folder walk stops at 200 files
  attachBytes: 50 * 1024 * 1024,
  attachFiles: 10,
  folderFiles: 200,
  // how much of a generated file the chat shows inline (it travels through the host as base64)
  mediaBytes: 25 * 1024 * 1024,
  // a rendered video: to play it in the view, and to save it to disk
  videoBytes: 120 * 1024 * 1024,
  videoSaveBytes: 1024 * 1024 * 1024,
});

const SID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * What kind of failure a request that got no HTTP answer was: "timeout" (the console took too long: it may be busy, so this is a
 * connection error, not "nothing runs here"), "tls" (the TLS handshake failed: an https:// address whose console speaks plain http, or a certificate
 * problem - the address is the thing to fix) or "unreachable" (nothing answers: the setup question; this includes an http:// address
 * whose console speaks https, which closes the connection without an HTTP answer). The error and its causes are
 * walked. Mirrored by CorvinClient.transportCode (tests/print-plans.mjs and PrintPlans compare them).
 */
export function transportCode(e) {
  // The error, its causes and - for Node's happy-eyeballs AggregateError - every attempt: on Windows `localhost` tries ::1 first, which
  // times out (ETIMEDOUT, the code the AggregateError itself carries), then 127.0.0.1 is refused. That is "nothing runs here".
  const all = [];
  const walk = (x, depth) => {
    if (!x || typeof x !== "object" || depth > 6 || all.length > 32 || all.includes(x)) return;
    all.push(x);
    if (Array.isArray(x.errors)) for (const y of x.errors) walk(y, depth + 1);
    walk(x.cause, depth + 1);
  };
  walk(e, 0);
  const names = all.map((x) => String(x.name ?? ""));
  const codes = all.map((x) => String(x.code ?? ""));
  // any attempt that was refused or found no route: nothing answers (a connect timeout alone says the same)
  if (codes.some((c) => /^(ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EADDRNOTAVAIL|ENOTFOUND|EAI_AGAIN)$/.test(c))) return "unreachable";
  if (codes.some((c) => /^(ERR_SSL_|ERR_TLS_|EPROTO$|CERT_|UNABLE_TO_VERIFY|DEPTH_ZERO_SELF_SIGNED|SELF_SIGNED_CERT)/.test(c))) return "tls";
  // only a console that took the connection and then did not answer in time is a "timeout" (CorvinClient.java alike): our own request
  // timeout, or the server's headers/body that never came. ETIMEDOUT and UND_ERR_CONNECT_TIMEOUT are connects that never happened.
  if (names.some((n) => n === "TimeoutError" || n === "AbortError")
    || codes.some((c) => /^UND_ERR_(HEADERS|BODY)_TIMEOUT$/.test(c))) return "timeout";
  return "unreachable";
}

// No request waits for ever: a console that took the connection and then hangs must end in an error the view can show (and try again).
const TIMEOUT = Object.freeze({ login: 30_000, read: 60_000, write: 180_000, speech: 180_000, transcribe: 300_000 });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** The connection broke while the console is there (a reused connection it had just closed, a reset handshake): the same request again works.
 *  Not a refused connection: nothing listens, and the setup must hear that at once. */
export function connectionDropped(e) {
  const codes = [];
  const walk = (x, depth) => {
    if (!x || typeof x !== "object" || depth > 6 || codes.length > 32) return;
    codes.push(String(x.code ?? ""));
    if (Array.isArray(x.errors)) for (const y of x.errors) walk(y, depth + 1);
    walk(x.cause, depth + 1);
  };
  walk(e, 0);
  return !codes.includes("ECONNREFUSED") && codes.some((c) => c === "ECONNRESET" || c === "EPIPE" || c === "UND_ERR_SOCKET");
}

/** The CorvinError for a request that got no HTTP answer, by its transport code. */
function transportError(e, where) {
  const code = transportCode(e);
  const why = e?.cause?.code ?? e?.code ?? e?.message ?? String(e);
  if (code === "timeout") return new CorvinError(`The CorvinOS console${where} did not answer in time (${why}).`, { code });
  if (code === "tls") return new CorvinError(`The console address${where} does not speak the expected protocol (${why}). Check http:// or https:// in the address.`, { code });
  const err = new CorvinError(`CorvinOS console not reachable${where} (${why})`, { code });
  err.dropped = connectionDropped(e);
  return err;
}

export class CorvinError extends Error {
  constructor(message, { status, code, detail, retryAfter } = {}) {
    super(message);
    this.name = "CorvinError";
    this.status = status;
    this.code = code;
    this.detail = detail; // the console's structured reason (message, reason_class), when it sent one
    this.retryAfter = retryAfter ?? null; // the raw Retry-After header of an error answer (a 503 "not ready yet"), else null
  }
}

/**
 * The console only grants a session to a loopback peer, so the client only
 * talks to a loopback console. This also keeps editor content from being sent
 * to a host named by a settings file.
 */
export function validateBaseUrl(raw) {
  let u;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    throw new CorvinError(`Invalid console URL: ${raw}`, { code: "bad_url" });
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new CorvinError("The console URL must use http or https", { code: "bad_url" });
  }
  if (!LOOPBACK.has(u.hostname)) {
    throw new CorvinError(
      "The console URL must point at this machine (127.0.0.1, localhost or ::1)",
      { code: "not_loopback" },
    );
  }
  if (u.username || u.password) throw new CorvinError("The console URL must not carry credentials", { code: "bad_url" });
  return `${u.protocol}//${u.host}`;
}

const PID = "[a-z0-9][a-z0-9-]{0,27}";
const API_ALLOW = [
  ["GET", /^\/v1\/console\/projects$/],
  ["GET", /^\/v1\/console\/projects\/templates$/],
  ["GET", new RegExp(`^/v1/console/projects/${PID}$`)],
  ["GET", new RegExp(`^/v1/console/projects/${PID}/health$`)],
  ["GET", /^\/v1\/console\/voice\/status$/],
  ["GET", /^\/v1\/console\/setup\/status$/],
  ["POST", /^\/v1\/console\/projects\/plan$/],
  ["POST", /^\/v1\/console\/projects$/],
  ["POST", /^\/v1\/console\/projects\/adopt$/],
  ["POST", new RegExp(`^/v1/console/projects/${PID}/repair$`)],
  ["PUT", new RegExp(`^/v1/console/projects/${PID}/features$`)],
  ["PUT", new RegExp(`^/v1/console/projects/${PID}/settings$`)],
  // the workbench views (plugin ADR-0006): one project's board, knowledge graph and one entity, read-only
  ["GET", new RegExp(`^/v1/console/task-tracking/items\\?scope=project:${PID}$`)],
  ["GET", new RegExp(`^/v1/console/plugins/corvin-knowledge/graph\\?project=${PID}$`)],
  ["GET", new RegExp(`^/v1/console/plugins/corvin-knowledge/doc/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\\?project=${PID}$`)],
  // the task views (plugin ADR-0007), all read-only: who is on the project's team and who worked on what in a week, one card's history, the console's runs
  ["GET", new RegExp(`^/v1/console/task-tracking/team/members\\?scope=project:${PID}$`)],
  ["GET", new RegExp(`^/v1/console/task-tracking/kb/week\\?(?:week=\\d{4}-W\\d{2}&)?scope=project:${PID}(?:&week=\\d{4}-W\\d{2})?$`)],
  ["GET", /^\/v1\/console\/task-tracking\/items\/[A-Za-z0-9][A-Za-z0-9._:-]{0,79}\/kb-history$/],
  // code <-> knowledge-base navigation (Corvin-Knowledge ADR-2352 decision 7): one knowledge base's read-only anchor index (paths, docs,
  // commits, task evidence) and the tenant's repo map. Reads only; the repo map's PUT is console-only and never relayed.
  ["GET", new RegExp(`^/v1/console/plugins/corvin-knowledge/anchors\\?project=${PID}$`)],
  // line-level anchors (ADR-2355): the rows that bind knowledge entries to lines of ONE file or the code locations of ONE entry; reads only
  ["GET", new RegExp(`^/v1/console/plugins/corvin-knowledge/code-anchors\\?project=${PID}&(?:repo=[A-Za-z0-9][A-Za-z0-9._-]{0,99}&path=[A-Za-z0-9._~%-]{1,3072}|entity=[A-Za-z0-9._%-]{1,200})$`)],
  ["GET", /^\/v1\/console\/plugins\/corvin-knowledge\/ide-nav\/repos$/],
  ["GET", /^\/v1\/console\/initiatives\/tasks(?:\?(?:types=[a-z_,]{0,200}|finished_limit=\d{1,4}|finished_since=\d{1,12}(?:\.\d+)?)(?:&(?:types=[a-z_,]{0,200}|finished_limit=\d{1,4}|finished_since=\d{1,12}(?:\.\d+)?)){0,2})?$/],
  // CorvinTV (CONCEPT-0147 D1): the video tab reads the template list, starts a job from a brief
  // (optionally bound to the chosen project, D2), polls its progress, stops it, and reads the saved
  // styles, the quality record and the storage use. Deleting a video is not relayed: the host asks the
  // person first (CorvinClient.deleteVideo). Style, asset and canvas editing stay in the console.
  ["GET", /^\/v1\/console\/video\/templates$/],
  ["POST", /^\/v1\/console\/video\/jobs$/],
  ["GET", /^\/v1\/console\/video\/jobs\/job_[0-9a-f]{8}\/progress$/],
  ["POST", /^\/v1\/console\/video\/jobs\/job_[0-9a-f]{8}\/cancel$/],
  ["GET", /^\/v1\/console\/video\/jobs\/job_[0-9a-f]{8}\/quality-metrics$/],
  ["GET", /^\/v1\/console\/video\/styles$/],
  ["GET", /^\/v1\/console\/video\/overview$/],
  // "My videos" library (agent-wait-time viewing): the tab's own finished jobs, read-only, to replay through the
  // same videoMedia relay a just-finished job already uses - no new write surface.
  ["GET", /^\/v1\/console\/video\/jobs\?limit=\d{1,3}$/],
];

/**
 * The only console calls the chat view may make through the host: reading templates, projects and
 * readiness, setting up a project, reading one project's tasks and knowledge base, and starting/
 * watching/stopping a CorvinTV video job. No deletes, no commits of the person's own files, no chats, no
 * writes to tasks or knowledge.
 */
export function isAllowedApi(method, path) {
  if (typeof method !== "string" || typeof path !== "string") return false;
  return API_ALLOW.some(([m, re]) => m === method && re.test(path));
}

export function assertSid(sid) {
  if (typeof sid !== "string" || !SID_RE.test(sid)) throw new CorvinError("Invalid chat id", { code: "bad_sid" });
  return sid;
}

function longestBacktickRun(s) {
  let best = 0;
  for (const m of s.matchAll(/`+/g)) best = Math.max(best, m[0].length);
  return best;
}

/**
 * Editor context is folded into the prompt text, so the server needs no new
 * field. The fence is longer than any backtick run inside the selection, so a
 * selection cannot close it early.
 */
export function withContext(prompt, ctx = {}) {
  const text = String(prompt ?? "");
  // A console command must stay first in the text, or the console treats it as a question.
  if (text.trimStart().startsWith("/")) return text;
  // The question always arrives whole (up to the limit); the context shrinks to fit beside it:
  // first the open-editors list goes, then the selection is cut, then the context is left out.
  const question = text.slice(0, LIMITS.promptChars);
  const room = LIMITS.promptChars - question.length;
  let block = contextBlock(ctx, LIMITS.selectionChars, true);
  if (block.length > room) block = contextBlock(ctx, LIMITS.selectionChars, false);
  if (block.length > room && ctx.selection) {
    const fixed = contextBlock({ ...ctx, selection: undefined }, 0, false).length + 200;
    const fit = room - fixed;
    block = fit >= 200 ? contextBlock(ctx, fit, false) : contextBlock({ ...ctx, selection: undefined }, 0, false);
  }
  if (block.length > room) block = "";
  return block + question;
}

function contextBlock(ctx, selectionChars, withOpenFiles) {
  const parts = [];
  // Single-line fields: no line breaks, and no angle brackets, so a file name cannot close or
  // reopen the <ide-context> block and pose as the user's own words.
  const clean = (s, n) => String(s ?? "").replace(/[\r\n\u2028\u2029]+/g, " ").replace(/</g, "\u2039").replace(/>/g, "\u203a").slice(0, n);
  if (ctx.file) parts.push(`Active file: ${clean(ctx.file, 500)}${ctx.language ? ` (${clean(ctx.language, 40)})` : ""}`);
  if (ctx.selection) {
    let sel = String(ctx.selection);
    let note = "";
    if (sel.length > selectionChars) {
      sel = sel.slice(0, selectionChars);
      note = ` (truncated to ${selectionChars} characters)`;
    }
    const fence = "`".repeat(Math.max(3, longestBacktickRun(sel) + 1));
    const where = ctx.selectionRange ? ` ${clean(ctx.selectionRange, 60)}` : "";
    parts.push(`Selected text${where}${note}:\n${fence}${clean(ctx.language ?? "", 40)}\n${sel}\n${fence}`);
  }
  if (withOpenFiles && Array.isArray(ctx.openFiles) && ctx.openFiles.length) {
    parts.push(`Open editors: ${ctx.openFiles.slice(0, LIMITS.openFiles).map((f) => clean(f, 200)).join(", ")}`);
  }
  return parts.length ? `<ide-context>\n${parts.join("\n")}\n</ide-context>\n\n` : "";
}

/** The block the console's chat page puts in front of a message with attachments; the server recognises exactly this shape. */
export const ATTACH_HEADER = "[Files in the session workdir \u2014 read them with the Read or Bash tool]";

/** A mime type that can stand in the attachment block: anything else (a newline, a space) would let a stored value write into the prompt. */
export function safeMime(m) {
  return /^[\w.+-]{1,60}\/[\w.+-]{1,60}$/.test(String(m ?? "")) ? String(m) : "application/octet-stream";
}

/** The path the console answers for a stored attachment: one name below ``attachments/``, any language, no separators or control characters. */
export function isAttachmentPath(p) {
  if (typeof p !== "string" || !p.startsWith("attachments/")) return false;
  const name = p.slice("attachments/".length);
  return name.length >= 1 && name.length <= 255 && !/[\/\\\x00-\x1f\u2028\u2029]/.test(name) && name !== "." && name !== "..";
}

/** ``attachments`` as the upload answered them: [{name, size, mime, path}]. */
export function withAttachments(text, attachments = []) {
  const list = (Array.isArray(attachments) ? attachments : []).filter((a) => a && isAttachmentPath(a.path));
  if (!list.length) return text;
  const lines = list.map((a) => `- ${a.path} (${(Number(a.size) / 1024).toFixed(1)} KB, ${safeMime(a.mime)})`);
  const header = [ATTACH_HEADER, ...lines].join("\n");
  return String(text ?? "").trim() ? `${header}\n\n${text}` : header;
}

const WORKDIR_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,511}$/;
const TASK_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const VIDEO_JOB_ID_RE = /^job_[0-9a-f]{8}$/;      // same shape as the console's own _JOB_ID_RE (video_producer_api.py)

/** A folder's files as flat attachment names (the console folds the directory into the name: ``src/app.ts`` -> ``src__app.ts``). */
export function flattenAttachmentName(relativePath) {
  return String(relativePath ?? "").split(/[\\/]+/).filter(Boolean).join("__");
}

export class CorvinClient {
  /** @param {{baseUrl?: string, fetchImpl?: typeof fetch, WebSocketImpl?: any}} opts */
  constructor({ baseUrl = "http://127.0.0.1:8765", fetchImpl = globalThis.fetch, WebSocketImpl = WebSocket } = {}) {
    this.baseUrl = validateBaseUrl(baseUrl);
    this.fetch = fetchImpl;
    this.WebSocket = WebSocketImpl;
    this.cookie = null;
    this.csrf = null;
    this.tenant = null;
    this._loginPromise = null;
  }

  _headers(extra = {}) {
    // CorvinClient.java sends the byte-identical user-agent, so the console cannot tell VS
    // Code and JetBrains apart from that alone - this header is what the stats page's
    // per-IDE adoption numbers (corvin-labs.com/stats) are keyed on.
    const h = { "user-agent": `${CLIENT_NAME}/${CLIENT_VERSION}`, "x-corvin-ide-kind": "vscode", ...extra };
    if (this.cookie) h.cookie = `${COOKIE}=${this.cookie}`;
    return h;
  }

  /** Localhost auto-login: the cookie comes with the 302, the CSRF token from whoami. */
  login() {
    this._loginPromise ??= this._login().finally(() => { this._loginPromise = null; });
    return this._loginPromise;
  }

  async _login() {
    let r;
    try {
      r = await this.fetch(`${this.baseUrl}/v1/console/auth/local-login`, {
        redirect: "manual",
        headers: this._headers(),
        signal: AbortSignal.timeout(TIMEOUT.login),
      });
    } catch (e) {
      throw transportError(e, ` at ${this.baseUrl}`);
    }
    if (r.status === 403) {
      throw new CorvinError("The console refused the local login (CORVIN_LOCAL_AUTOLOGIN=0, or not a loopback address)", { status: 403, code: "login_refused" });
    }
    const raw = typeof r.headers.getSetCookie === "function" ? r.headers.getSetCookie() : [r.headers.get("set-cookie") ?? ""];
    let sid = null;
    for (const c of raw) {
      const m = new RegExp(`(?:^|[;,\\s])${COOKIE}=([^;]+)`).exec(` ${c}`);
      if (m) { sid = m[1]; break; }
    }
    if (!sid) throw new CorvinError(`Login failed (HTTP ${r.status}): no session cookie`, { status: r.status, code: "login_failed" });
    this.cookie = sid;
    const who = await this._request("GET", "/v1/console/auth/whoami", undefined, { retry: false });
    // the shape is checked (CorvinClient.java alike): a missing or non-string CSRF token is login_failed; a non-string tenant is none
    if (typeof who?.csrf_token !== "string" || !who.csrf_token) throw new CorvinError("Login failed: no CSRF token", { status: 200, code: "login_failed" });
    this.csrf = who.csrf_token;
    this.tenant = typeof who.tenant_id === "string" ? who.tenant_id : undefined;
    return who;
  }

  /** One request. A read whose connection broke is asked again (twice, shortly after); a write never is: it may have been done. */
  async _request(method, path, body, opts = {}) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this._requestOnce(method, path, body, opts);
      } catch (e) {
        if (method !== "GET" || !e?.dropped || attempt >= 3) throw e;
        await pause(150 * attempt);
      }
    }
  }

  async _requestOnce(method, path, body, { retry = true, raw = false, form, timeoutMs = method === "GET" ? TIMEOUT.read : TIMEOUT.write, ifNoneMatch } = {}) {
    if (!this.cookie && retry) await this.login();
    const headers = this._headers();
    if (ifNoneMatch && method === "GET") headers["if-none-match"] = ifNoneMatch;
    if (method !== "GET") headers["x-csrf-token"] = this.csrf ?? "";
    let payload;
    if (form) payload = form;
    else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    let r;
    try {
      r = await this.fetch(this.baseUrl + path, { method, headers, body: payload, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      if (e?.name === "TimeoutError") throw new CorvinError(`${method} ${path} did not answer in ${Math.round(timeoutMs / 1000)} s`, { code: "timeout" });
      throw transportError(e, "");
    }
    if ((r.status === 401 || r.status === 403) && retry) {
      this.cookie = null;
      await this.login();
      return this._requestOnce(method, path, body, { retry: false, raw, form, timeoutMs, ifNoneMatch });
    }
    if (r.status === 304 && ifNoneMatch) return raw ? r : { notModified: true };
    if (!r.ok) {
      const retryAfter = r.headers && typeof r.headers.get === "function" ? r.headers.get("retry-after") : null;
      let raw = "";
      try { raw = (await r.json())?.detail ?? ""; } catch { /* not JSON */ }
      // Only these fields cross into the view, each checked: the id of a project (the holder of an id that is taken) and whether it is the
      // folder asked about (POST /projects/adopt, feature projects.id_taken_detail). Nothing else of an error body is passed on.
      const structured = raw && typeof raw === "object" && typeof raw.message === "string" && raw.message
        ? {
          message: String(raw.message ?? "").slice(0, 400),
          reason_class: String(raw.reason_class ?? "").slice(0, 60),
          ...(typeof raw.project_id === "string" && new RegExp(`^${PID}$`).test(raw.project_id) ? { project_id: raw.project_id } : {}),
          ...(typeof raw.same_folder === "boolean" ? { same_folder: raw.same_folder } : {}),
        }
        : undefined;
      const text = typeof raw === "string" ? raw : String(raw?.message ?? JSON.stringify(raw)).slice(0, 300);
      // http_<status>: the console answered with an error (CorvinClient.java uses the same codes)
      throw new CorvinError(structured?.message || `${method} ${path} failed: HTTP ${r.status}${text ? ` (${text})` : ""}`, { status: r.status, code: `http_${r.status}`, detail: structured, retryAfter: retryAfter ? String(retryAfter).slice(0, 64) : null });
    }
    if (raw) return r;
    if (r.status === 204) return null;
    let bodyText;
    try { bodyText = await r.text(); } catch (e) { throw transportError(e, ""); }       // the time limit covers the body too
    if (!bodyText) return {};
    try {
      return JSON.parse(bodyText);
    } catch {
      throw new CorvinError("The console returned an unreadable answer", { status: r.status, code: "bad_answer" });
    }
  }

  /** The chats of the chat list: main chats only. A side chat (ADR-2363, kind "side") belongs to its main chat and is shown in the
   * side chat view, never as a chat of its own; `{ includeSide: true }` returns every session. */
  async listSessions({ includeSide = false } = {}) {
    const d = await this._request("GET", "/v1/console/chat/sessions");
    const all = Array.isArray(d?.sessions) ? d.sessions : [];
    return includeSide ? all : all.filter((s) => (s?.kind || "main") !== "side");
  }

  /** The side chat of main chat `parentSid` (ADR-2363): the console returns the existing one or creates it (outside the chat cap). */
  async sideSession(parentSid) {
    const d = await this._request("POST", "/v1/console/chat/sessions", { title: "", kind: "side", parent_sid: assertSid(parentSid) });
    if (!d?.session || typeof d.session.sid !== "string" || !SID_RE.test(d.session.sid) || d.session.kind !== "side") {
      throw new CorvinError("The console returned no side chat", { code: "bad_answer" });
    }
    return d.session;
  }

  /** The idea board of a chat (ADR-2364): `{ version: 1, cards: [...] }`, an empty board when there is none. */
  async getBoard(sid) {
    const d = await this._request("GET", `/v1/console/chat/sessions/${assertSid(sid)}/board`);
    return d?.board && Array.isArray(d.board.cards) ? d.board : { version: 1, cards: [] };
  }

  putBoard(sid, board) {
    return this._request("PUT", `/v1/console/chat/sessions/${assertSid(sid)}/board`, board);
  }

  async createSession(title = "") {
    const d = await this._request("POST", "/v1/console/chat/sessions", { title: String(title).slice(0, LIMITS.titleChars) });
    if (!d?.session || typeof d.session !== "object" || typeof d.session.sid !== "string" || !SID_RE.test(d.session.sid)) {
      throw new CorvinError("The console returned no chat id", { code: "bad_answer" });
    }
    return d.session;
  }

  deleteSession(sid) { return this._request("DELETE", `/v1/console/chat/sessions/${assertSid(sid)}`); }

  async renameSession(sid, title) {
    const d = await this._request("PATCH", `/v1/console/chat/sessions/${assertSid(sid)}`, { title: String(title).slice(0, LIMITS.titleChars) });
    return d?.session;
  }

  async turns(sid, limit = 500) {
    const d = await this._request("GET", `/v1/console/chat/sessions/${assertSid(sid)}/turns?limit=${Math.max(1, Math.min(limit, 2000))}&voice_recaps=true`);
    return Array.isArray(d?.turns) ? d.turns : [];
  }

  /** `clientId` (8-64 of [A-Za-z0-9_-]) makes a retried note a no-op and names it in `btw_flushed` / `btw_undelivered` (T-0655). */
  btw(sid, instruction, via = "text", clientId) {
    const text = String(instruction ?? "").trim().slice(0, LIMITS.btwChars);
    if (!text) throw new CorvinError("Empty note");
    const body = { instruction: text, via: via === "voice" ? "voice" : "text" };
    if (typeof clientId === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(clientId)) body.client_id = clientId;
    return this._request("POST", `/v1/console/chat/sessions/${assertSid(sid)}/btw`, body);
  }

  // ---- Corvin plugins' own IDE windows (CONCEPT-0152, ADR-2365/2366) ----------------------------------------------------------------
  /** The tenant's enabled plugin windows: { protocol, surfaces: [{ plugin_id, title, places, default_place, content, actions, ... }] }. */
  ideSurfaces() {
    return this._request("GET", "/v1/console/ide/surfaces");
  }

  /** Run one declared action of a window; the console audits first, records a learning run, answers (chat_prompt -> { prompt }). */
  surfaceInvoke(pluginId, action, values) {
    return this._request("POST", `/v1/console/ide/surfaces/${encodeURIComponent(String(pluginId).slice(0, 80))}/invoke`,
      { action: String(action).slice(0, 48), values: values && typeof values === "object" ? values : {} });
  }

  /** Preview (mode "preview") or install (mode "confirm" with the previewed sha256) a shared corvin.surface file (text or object). */
  surfaceImport(file, mode = "preview", sha256 = undefined) {
    return this._request("POST", "/v1/console/ide/surfaces/import",
      { file, mode: mode === "confirm" ? "confirm" : "preview", ...(sha256 ? { sha256 } : {}) });
  }

  /** The window as a corvin.surface v1 file: { name, text }. */
  async surfaceExport(pluginId) {
    const r = await this._request("GET", `/v1/console/ide/surfaces/${encodeURIComponent(String(pluginId).slice(0, 80))}/export`,
      undefined, { raw: true });
    const cd = (r.headers.get("content-disposition") ?? "").match(/filename="([^"]{1,120})"/);
    return { name: cd ? cd[1] : `${pluginId}.corvin-surface.json`, text: await r.text() };
  }

  /** Rate one run of a window's learning loop through the console's skill rating route (ADR-0534 gate). */
  rateRun(skill, rating, runId) {
    return this._request("POST", `/v1/console/skills/${encodeURIComponent(String(skill).slice(0, 128))}/rating`,
      { rating: Math.max(1, Math.min(5, Math.round(Number(rating) || 0))), task_id: String(runId).slice(0, 64) });
  }

  /** A fixed, already localised sentence, spoken as written (no summary). Returns {mime, data}. */
  async greeting(text, lang) {
    const r = await this._request("POST", "/v1/console/voice/tts", { text, lang, system_generated: true }, { raw: true, timeoutMs: TIMEOUT.speech });
    const mime = (r.headers.get("content-type") ?? "").split(";")[0].trim();
    const data = new Uint8Array(await r.arrayBuffer());
    if (!mime.startsWith("audio/") || !data.length) throw new CorvinError("The console returned no audio", { code: "bad_answer" });
    return { mime, data };
  }

  async transcribe(audio, mime = "audio/wav", lang) {
    if (!audio?.length) throw new CorvinError("No audio was recorded");
    if (audio.length > LIMITS.audioBytes) throw new CorvinError("The recording is too long");
    const build = () => {
      const form = new FormData();
      const ext = mime.includes("wav") ? "wav" : mime.includes("ogg") ? "ogg" : "webm";
      form.append("audio", new Blob([audio], { type: mime }), `speech.${ext}`);
      if (lang && /^[a-zA-Z]{2,8}$/.test(lang)) form.append("lang", lang);
      return form;
    };
    if (!this.cookie) await this.login();
    // What was said must not be lost to a hiccup: an expired session, a dropped connection or a failing engine (5xx) gets a second attempt
    // with the same recording. A timeout does not: the engine already had minutes.
    for (let attempt = 1; ; attempt++) {
      try {
        return await this._request("POST", "/v1/console/voice/transcribe", undefined, { form: build(), retry: false, timeoutMs: TIMEOUT.transcribe });
      } catch (e) {
        if (attempt > 1) throw e;
        if (e.status === 401 || e.status === 403) await this.login();
        else if (e.dropped || e.status === 500 || e.status === 502 || e.status === 503) await pause(700);
        else throw e;
      }
    }
  }

  /**
   * Uploads files into the chat's working folder (``POST /chat/sessions/{sid}/attachments``, multipart, up to 10 a request).
   * ``files`` = [{name, data: Uint8Array, mime}]. Returns what the console stored: [{name, size, mime, path}].
   */
  async uploadAttachments(sid, files) {
    assertSid(sid);
    if (!Array.isArray(files) || !files.length) throw new CorvinError("There is nothing to attach");
    for (const f of files) {
      if (!f?.data?.length) throw new CorvinError(`${f?.name || "A file"} is empty`, { code: "empty" });
      if (f.data.length > LIMITS.attachBytes) throw new CorvinError(`${f.name} is larger than ${LIMITS.attachBytes / 1024 / 1024} MB`, { code: "too_large" });
    }
    const stored = [];
    for (let i = 0; i < files.length; i += LIMITS.attachFiles) {
      const batch = files.slice(i, i + LIMITS.attachFiles);
      const build = () => {
        const form = new FormData();
        for (const f of batch) form.append("files", new Blob([f.data], { type: f.mime || "application/octet-stream" }), String(f.name));
        return form;
      };
      const url = `/v1/console/chat/sessions/${sid}/attachments`;
      if (!this.cookie) await this.login();
      let d;
      try {
        d = await this._request("POST", url, undefined, { form: build(), retry: false, timeoutMs: 180_000 });
      } catch (e) {
        if (e.status !== 401 && e.status !== 403) throw e;
        await this.login();
        d = await this._request("POST", url, undefined, { form: build(), retry: false, timeoutMs: 180_000 });
      }
      for (const a of Array.isArray(d?.attachments) ? d.attachments : []) {
        if (a && typeof a.path === "string") stored.push({ name: String(a.name ?? ""), size: Number(a.size) || 0, mime: String(a.mime ?? ""), path: a.path });
      }
    }
    return stored;
  }

  /** A file the chat's working folder holds (a generated image, a recorded voice summary, an upload). Returns {mime, data}. */
  async workdirFile(sid, relPath, { maxBytes = LIMITS.mediaBytes } = {}) {
    assertSid(sid);
    const rel = String(relPath ?? "").replace(/^\/+/, "");
    if (!WORKDIR_PATH_RE.test(rel) || rel.split("/").includes("..")) throw new CorvinError("This file cannot be shown here", { code: "bad_path" });
    const url = `/v1/console/chat/sessions/${sid}/workdir/${rel.split("/").map(encodeURIComponent).join("/")}`;
    const r = await this._request("GET", url, undefined, { raw: true, timeoutMs: 120_000 });
    const mime = (r.headers.get("content-type") ?? "application/octet-stream").split(";")[0].trim();
    const declared = Number(r.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      try { await r.body?.cancel(); } catch { /* the body is not needed */ }
      throw new CorvinError("This file is too large to show here", { code: "too_large" });
    }
    const data = new Uint8Array(await r.arrayBuffer());
    if (data.length > maxBytes) throw new CorvinError("This file is too large to show here", { code: "too_large" });
    return { mime, data };
  }

  /** Background and queued tasks of one chat (``view=summary``): {now, tasks:[{task_id, status, ...}]}. */
  async tasks(sid, limit = 20) {
    assertSid(sid);
    const d = await this._request("GET", `/v1/console/chat/sessions/${sid}/tasks?view=summary&limit=${Math.max(1, Math.min(Number(limit) || 20, 100))}`);
    return { now: Number(d?.now) || 0, tasks: Array.isArray(d?.tasks) ? d.tasks.filter((t) => t && typeof t.task_id === "string") : [] };
  }

  /** A finished CorvinTV job's rendered file (CONCEPT-0147 D1), for inline playback. Returns {mime, data}, same shape as workdirFile. */
  videoFile(jobId, { maxBytes = LIMITS.videoBytes, timeoutMs = 120_000 } = {}) {
    return this._videoBytes(jobId, "download", "video/mp4", maxBytes, timeoutMs);
  }

  /** The first slide of a finished video, for its card in the list. Returns {mime, data}. */
  videoPoster(jobId) { return this._videoBytes(jobId, "poster", "image/png", LIMITS.mediaBytes, 30_000); }

  /** Deletes one finished video (the console refuses one that is still being made). Only after the host has asked the person. */
  async deleteVideo(jobId) {
    if (!VIDEO_JOB_ID_RE.test(String(jobId))) throw new CorvinError("Invalid job id", { code: "bad_job" });
    return this._request("DELETE", `/v1/console/video/jobs/${jobId}`);
  }

  /** The text of one PDF attached to a video brief, read by the console. Nothing is stored there. */
  async videoPdfText(name, data) {
    if (!this.cookie) await this.login();
    const form = new FormData();
    form.append("files", new Blob([data], { type: "application/pdf" }), String(name).slice(-120));
    const d = await this._request("POST", "/v1/console/video/attachments/extract", undefined, { form, retry: false });
    return String(d?.sources?.[0]?.text ?? "");
  }

  async _videoBytes(jobId, what, fallbackMime, maxBytes, timeoutMs) {
    if (!VIDEO_JOB_ID_RE.test(String(jobId))) throw new CorvinError("Invalid job id", { code: "bad_job" });
    const url = `/v1/console/video/videos/${jobId}/${what}`;
    const r = await this._request("GET", url, undefined, { raw: true, timeoutMs });
    const mime = (r.headers.get("content-type") ?? fallbackMime).split(";")[0].trim();
    const declared = Number(r.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      try { await r.body?.cancel(); } catch { /* the body is not needed */ }
      throw new CorvinError("This video is too large to play here; save it instead", { code: "too_large" });
    }
    const data = new Uint8Array(await r.arrayBuffer());
    if (data.length > maxBytes) throw new CorvinError("This video is too large to play here; save it instead", { code: "too_large" });
    return { mime, data };
  }

  /** Cancels one task of a chat. */
  cancelTask(sid, taskId) {
    assertSid(sid);
    if (!TASK_ID_RE.test(String(taskId))) throw new CorvinError("Invalid task id", { code: "bad_task" });
    return this._request("DELETE", `/v1/console/chat/sessions/${sid}/tasks/${encodeURIComponent(String(taskId))}`);
  }

  /** A call the chat view asked for. Refuses anything outside the allowlist. */
  api(method, path, body) {
    if (!isAllowedApi(method, path)) throw new CorvinError(`Not allowed: ${method} ${path}`, { code: "not_allowed" });
    return this._request(method, path, body);
  }

  /**
   * A read through the relay allowlist with `If-None-Match`: {status: 304} when the console's copy is the one the caller holds, else
   * {status: 200, etag, body}. Refuses anything outside the allowlist, like `api`.
   */
  async apiConditional(path, etag) {
    if (!isAllowedApi("GET", path)) throw new CorvinError(`Not allowed: GET ${path}`, { code: "not_allowed" });
    const r = await this._request("GET", path, undefined, { raw: true, ifNoneMatch: typeof etag === "string" && etag ? etag : undefined });
    const tag = r.headers.get("etag");
    if (r.status === 304) return { status: 304, etag: tag || etag || null };
    const text = await r.text();
    let body;
    try { body = text ? JSON.parse(text) : {}; } catch { throw new CorvinError("The console returned an unreadable answer", { status: r.status, code: "bad_answer" }); }
    return { status: r.status, etag: tag, body };
  }

  /**
   * The Corvin project a folder belongs to, or null: the one registered AT the folder, else the one whose folder CONTAINS it (a person who opens
   * a subfolder of a project is still in that project - the deepest registered folder wins). Paths are compared after resolving links, without
   * a trailing separator, and without regard to case on Windows (a drive letter's case differs between what VS Code and the console store).
   */
  async projectAt(folder, realpath = (p) => p, { platform = process.platform } = {}) {
    const fold = (p) => {
      const x = String(realpath(p) ?? "").replace(/[\\/]+$/, "");
      return platform === "win32" ? x.toLowerCase().replace(/\\/g, "/") : x;
    };
    const want = fold(folder);
    if (!want) return null;
    const d = await this._request("GET", "/v1/console/projects");
    const list = (Array.isArray(d?.projects) ? d.projects : []).filter((p) => typeof p?.path === "string" && p.path);
    const exact = list.find((p) => fold(p.path) === want);
    if (exact) return exact;
    const within = list.filter((p) => { const root = fold(p.path); return root && want.startsWith(root + "/"); });
    within.sort((a, b) => fold(b.path).length - fold(a.path).length);       // the deepest root
    return within[0] ?? null;
  }

  /** Cost and token-efficiency of one chat (console ADR-2324): the figures the chat's cost chip shows. */
  chatEfficiency(sid) {
    return this._request("GET", `/v1/console/chat/sessions/${assertSid(sid)}/efficiency`);
  }

  /** The project a chat is attached to now: {project_id, title, ...}; project_id is null when none. */
  chatAttachment(sid) {
    return this._request("GET", `/v1/console/projects/chat-attachment?session_id=${assertSid(sid)}`);
  }

  /** The projects this tenant has (the person may attach any of them to a chat). */
  async listProjects() {
    const d = await this._request("GET", "/v1/console/projects");
    return (Array.isArray(d?.projects) ? d.projects : []).filter((p) => p && typeof p.id === "string");
  }

  /** Takes the project off a chat; the chat then runs without one. */
  detachProject(sid) {
    return this._request("POST", "/v1/console/projects/detach", { session_id: assertSid(sid) });
  }

  /** Connects a chat to a project (the assistant then sees the project's rules and, with write access, its files). */
  attachProject(projectId, sid) {
    if (!new RegExp(`^${PID}$`).test(projectId)) throw new CorvinError("Invalid project id", { code: "bad_project" });
    return this._request("POST", `/v1/console/projects/${projectId}/attach`, { session_id: assertSid(sid) });
  }

  /**
   * What this console can do beyond the basics: the names `GET /v1/console/version` lists under `features` (a Set). A console that predates the
   * list has none, so every name is a "no". Asked once per client; a console that does not answer counts as having none (the answer then fails
   * on its own, and the plain behaviour is the safe one).
   */
  async consoleFeatures() {
    if (this._features) return this._features;
    let names = [];
    try {
      const v = await this._request("GET", "/v1/console/version");
      if (Array.isArray(v?.features)) names = v.features.filter((x) => typeof x === "string");
      this._features = new Set(names);
    } catch {
      return new Set();                       // not cached: the next call asks again
    }
    return this._features;
  }

  /** The language code to send to a console that cannot read the answer's language itself: the text's own, else the IDE's, else English. */
  _ownLanguage(text, hint) {
    return detectLanguage(text, hint) || (hint ? hint.split("-")[0].toLowerCase() : "en");
  }

  /**
   * Returns {mime, data: Uint8Array}. The console condenses long answers before speaking them.
   * With `claim` ({ turnId, origin }) the console lets ONE client of the chat speak the turn (plugin ADR-0010):
   * the answer is `null` when another client speaks it - nothing was synthesised and this client stays silent.
   *
   * A summary that failed on the way (a dropped connection, a 5xx, an answer without audio) is asked for once more, without the claim: the
   * first request already took it, and a second claim for the same turn would be refused - the summary would stay silent.
   */
  async tts(text, lang = "auto", sid, claim, hint) {
    try {
      return await this._ttsOnce(text, lang, sid, claim, hint);
    } catch (e) {
      if (!(e?.dropped || e?.status >= 500 || e?.code === "no_audio")) throw e;
      if (e?.dropped && claim?.origin === false) return null;      // nobody knows whether the claim was granted: a watcher stays silent
      await pause(600);
      return this._ttsOnce(text, lang, sid, undefined, hint);
    }
  }

  async _ttsOnce(text, lang, sid, claim, hint) {
    const t = String(text ?? "").trim().slice(0, LIMITS.ttsChars);
    if (!t) throw new CorvinError("Nothing to speak");
    const BCP47 = /^[a-zA-Z]{2,8}(-[a-zA-Z0-9]{1,8})*$/;
    const safeLang = BCP47.test(lang) ? lang : "auto";
    const goodHint = typeof hint === "string" && BCP47.test(hint) ? hint : "";
    // "auto": the language of the ANSWER decides the voice. A console that has the feature reads it itself (`hint`, the IDE language, is only
    // its fallback for a text that names none). An OLDER console would take "auto" for an unknown language and speak the answer with the
    // IDE's voice (a German answer with an English accent): there the language is decided here, from the text, and sent as a plain code.
    let sendLang = safeLang;
    let sendHint = "";
    if (safeLang.toLowerCase() === "auto") {
      if (!this._autoLangUnsupported && (await this.consoleFeatures()).has("voice.tts.lang_auto")) {
        sendLang = "auto";
        sendHint = goodHint;
      } else {
        sendLang = this._ownLanguage(t, goodHint);
      }
    }
    // With the chat's id the console also keeps the audio in the chat, so the console shows a player for it.
    if (claim?.origin === false && this._claimUnsupported) return null;
    const named = sid && SID_RE.test(sid);
    const claimed = named && !this._claimUnsupported && claim?.turnId && /^[A-Za-z0-9_:.-]{1,128}$/.test(claim.turnId);
    const body = {
      text: t,
      lang: sendLang,
      ...(sendHint ? { lang_hint: sendHint } : {}),
      ...(named ? { sid } : {}),
    };
    let r;
    let fellBack = false;
    if (claimed) {
      try {
        r = await this._request("POST", "/v1/console/voice/tts", { ...body, turn_id: claim.turnId, origin: claim.origin === true }, { raw: true, timeoutMs: TIMEOUT.speech });
      } catch (e) {
        // A console that predates the claim rejects the unknown fields (HTTP 422, extra=forbid): speak without them, as before, and
        // remember it, so there is neither silence nor a rejected request per turn.
        if (e?.status !== 422) throw e;
        if (claim.origin === false) return null;      // a watcher never speaks unasked: without claims two clients would
        fellBack = true;
      }
    }
    if (!r) {
      try {
        r = await this._request("POST", "/v1/console/voice/tts", body, { raw: true, timeoutMs: TIMEOUT.speech });
      } catch (e) {
        if (!(sendLang === "auto" && e?.status === 422)) throw e;
        this._autoLangUnsupported = true;          // a console that rejects the field: the language is decided here from now on
        r = await this._request("POST", "/v1/console/voice/tts", { text: t, lang: this._ownLanguage(t, goodHint), ...(named ? { sid } : {}) }, { raw: true, timeoutMs: TIMEOUT.speech });
      }
    }
    if (fellBack) this._claimUnsupported = true;   // only once the plain request worked: the claim fields were the problem
    if (r.status === 204 && r.headers.get("x-corvin-voice-owner") === "other") return null;   // another client speaks this turn
    const mime = (r.headers.get("content-type") ?? "audio/mpeg").split(";")[0].trim();
    let data;
    try {
      data = new Uint8Array(await r.arrayBuffer());          // the time limit covers the body too
    } catch (e) {
      if (e?.name === "TimeoutError" || e?.name === "AbortError") throw new CorvinError("The speech audio did not arrive in time", { code: "timeout" });
      throw transportError(e, "");
    }
    if (!mime.startsWith("audio/") || !data.length) {
      // the console says why no voice spoke (X-Corvin-Voice-Reason): a person can act on that, not on "no audio"
      const why = (r.headers.get("x-corvin-voice-reason") ?? "").replace(/^say\.py:\s*/, "").slice(0, 200);
      throw new CorvinError(`The console returned no audio${why ? ` (${why})` : ""}`, { code: "no_audio" });
    }
    // What the console says about the voice that spoke it (X-Corvin-TTS-*): voice-check.mjs compares it with the answer's language, so a
    // wrong-language voice is explained instead of silently heard. An older console sends none of it: the fields are "".
    const h = (k) => r.headers.get(k) ?? "";
    return { mime, data, lang: h("x-corvin-lang"),
      voice: { provider: h("x-corvin-tts-provider"), voice: h("x-corvin-tts-voice"), model: h("x-corvin-tts-model"), lastResort: h("x-corvin-tts-last-resort"),
        skipped: h("x-corvin-tts-skipped"), langSource: h("x-corvin-lang-source") } };
  }

  // ---- canvas panel (ADR-2371 / CONCEPT-0154; side-chat wiring) -------------------------------------------------------------
  // owner_scope is always "chat" from this client (a side chat's own sid as owner_ref); "project" exists server-side but has no
  // caller here. Every REST call mirrors the shape of core/console/corvin_console/routes/canvas_routes.py exactly.
  async listCanvases(ownerRef) {
    const d = await this._request("GET", `/v1/console/canvas/sets/chat/${assertSid(ownerRef)}`);
    return Array.isArray(d?.canvases) ? d.canvases : [];
  }

  createCanvas(ownerRef, title = "Untitled") {
    return this._request("POST", `/v1/console/canvas/sets/chat/${assertSid(ownerRef)}`, { title: String(title).slice(0, 120) });
  }

  getCanvas(ownerRef, canvasId) {
    return this._request("GET", `/v1/console/canvas/chat/${assertSid(ownerRef)}/${encodeURIComponent(canvasId)}`);
  }

  renameCanvas(ownerRef, canvasId, title) {
    return this._request("PATCH", `/v1/console/canvas/chat/${assertSid(ownerRef)}/${encodeURIComponent(canvasId)}`, { title: String(title).slice(0, 120) });
  }

  deleteCanvas(ownerRef, canvasId) {
    return this._request("DELETE", `/v1/console/canvas/chat/${assertSid(ownerRef)}/${encodeURIComponent(canvasId)}`);
  }

  /** `op` in add_stroke_layer|add_image_layer|add_text_layer; `layer` is a plain object matching core.canvas.models.Layer's
   * fields (added_by is set server-side, never trusted from here). A 409 (stale base_version) reaches the caller as a
   * CorvinError (status 409, code "http_409") - the route's detail shape ({reason, base_version, current_version}) has no
   * `message` field, so `_requestOnce`'s generic structured-detail passthrough does not surface it (by design, narrow
   * allowlist); the caller re-fetches via getCanvas() to learn the current version instead of parsing the opaque message. */
  appendCanvasOp(ownerRef, canvasId, op, layer, baseVersion) {
    return this._request("POST", `/v1/console/canvas/chat/${assertSid(ownerRef)}/${encodeURIComponent(canvasId)}/ops`,
      { op, layer, base_version: baseVersion });
  }

  /** Uploads an image file as a new canvas asset; returns `{asset_id}` for a following add_image_layer op. */
  async uploadCanvasAsset(ownerRef, canvasId, { name, mime, data }) {
    const form = () => {
      const f = new FormData();
      f.append("file", new Blob([data], { type: mime }), name.slice(0, 200));
      return f;
    };
    return this._request("POST", `/v1/console/canvas/chat/${assertSid(ownerRef)}/${encodeURIComponent(canvasId)}/assets`,
      undefined, { form: form(), retry: false, timeoutMs: 60_000 });
  }

  async canvasAsset(ownerRef, canvasId, assetId) {
    const url = `/v1/console/canvas/chat/${assertSid(ownerRef)}/${encodeURIComponent(canvasId)}/assets/${encodeURIComponent(assetId)}`;
    const r = await this._request("GET", url, undefined, { raw: true, timeoutMs: 60_000 });
    const mime = r.headers.get("content-type") || "image/png";
    return { mime, data: new Uint8Array(await r.arrayBuffer()) };
  }

  /** Receive-only: every op committed by ANY viewer (including the agent's own inbox drain) of this canvas. The caller's own
   * submission result still comes back from appendCanvasOp's REST response - this is for what OTHER actors just did. */
  openCanvasSocket(ownerRef, canvasId, { onEvent, onClose, onOpen } = {}) {
    const url = this.baseUrl.replace(/^http/, "ws") + `/v1/console/canvas/chat/${assertSid(ownerRef)}/${encodeURIComponent(canvasId)}/stream`;
    const ws = new this.WebSocket(url, { headers: this._headers(), maxPayload: 16 * 1024 * 1024 });
    ws.on("open", () => onOpen?.());
    ws.on("message", (d) => {
      let ev;
      try { ev = JSON.parse(d.toString()); } catch { return; }
      if (ev && typeof ev === "object" && typeof ev.type === "string") onEvent?.(ev);
    });
    ws.on("error", () => { /* the close handler reports it */ });
    ws.on("close", (code) => onClose?.(code));
    return ws;
  }

  /** The voice call of one chat: binary microphone frames up, events with WAV audio down. */
  openVoiceCall(sid, { onEvent, onClose } = {}) {
    assertSid(sid);
    const url = this.baseUrl.replace(/^http/, "ws") + `/v1/console/chat/sessions/${sid}/voice-call`;
    const ws = new this.WebSocket(url, { headers: this._headers(), maxPayload: 16 * 1024 * 1024 });
    ws.on("message", (d) => {
      let ev;
      try { ev = JSON.parse(d.toString()); } catch { return; }
      if (ev && typeof ev === "object" && typeof ev.type === "string") onEvent?.(ev);
    });
    ws.on("error", () => { /* the close handler reports it */ });
    ws.on("close", (code) => onClose?.(code));
    return ws;
  }

  /** Opens one streaming socket. Reconnecting is ChatConnection's job. */
  openSocket(sid, { onEvent, onClose, onOpen } = {}) {
    assertSid(sid);
    const url = this.baseUrl.replace(/^http/, "ws") + `/v1/console/chat/sessions/${sid}/stream`;
    const ws = new this.WebSocket(url, { headers: this._headers(), maxPayload: 16 * 1024 * 1024 });
    ws.on("open", () => onOpen?.());
    ws.on("message", (d) => {
      let ev;
      try { ev = JSON.parse(d.toString()); } catch { return; }
      if (ev && typeof ev === "object" && typeof ev.type === "string") onEvent?.(ev);
    });
    ws.on("error", () => { /* the close handler reports it */ });
    ws.on("close", (code) => onClose?.(code));
    return ws;
  }
}

/**
 * One chat with a live socket: reconnects with backoff, logs in again on 4401,
 * reports 4404 (chat deleted) to the caller, and sends keepalive pings.
 */
export class ChatConnection {
  /** `ide`: `{host, actions(), handle(req) -> {id, ok, result|error}}` - lets the console steer the IDE through this socket (docs/PROTOCOL.md, "IDE control"). */
  constructor(client, sid, { onEvent, onState, onGone, ide } = {}) {
    this.client = client;
    this.ide = ide ?? null;
    this.sid = assertSid(sid);
    this.onEvent = onEvent ?? (() => {});
    this.onState = onState ?? (() => {});
    this.onGone = onGone ?? (() => {});
    this.ws = null;
    this.closed = false;
    this.busy = false;
    this.attempt = 0;
    this._timer = null;
    this._ping = null;
  }

  async start() {
    if (!this.client.cookie) await this.client.login();
    this._open();
  }

  _open() {
    if (this.closed || this.ws) return;
    this.onState("connecting");
    const ws = this.client.openSocket(this.sid, {
      onOpen: () => {
        clearInterval(this._ping);
        this._ping = setInterval(() => this._send({ type: "ping" }), 25_000);
        this.hello();
      },
      onEvent: (ev) => {
        if (ev.type === "ide") { this._ide(ev); return; }
        // A console from before IDE control answers the hello with an error: it simply does not steer, nothing the person has to read.
        if (ev.type === "error" && /^unknown type: 'ide_(hello|result)'$/.test(String(ev.message))) return;
        if (ev.type === "ready") {
          this.attempt = 0;
          this.onState("connected");
        }
        if (ev.type === "delta" || ev.type === "tool_use" || ev.type === "engine" || ev.type === "turn_attach") this.busy = true;
        if (ev.type === "done") this.busy = false;
        if (ev.type !== "pong") this.onEvent(ev);
      },
      onClose: (code) => this._closed(code),
    });
    this.ws = ws;
  }

  async _closed(code) {
    clearInterval(this._ping);
    this.ws = null;
    if (this.busy) {
      this.busy = false;
      this.onEvent({ type: "done", interrupted: true });
    }
    if (this.closed) return;
    if (code === 4404) {
      this.closed = true;
      this.onState("gone");
      this.onGone();
      return;
    }
    this.onState("reconnecting");
    // On 4401, and after a few failed attempts, log in again: that also tells whether the console
    // is gone (then the view offers Start/Install while this keeps retrying in the background).
    if (code === 4401 || this.attempt >= 2) {
      try {
        await this.client.login();
      } catch (e) {
        if (this.closed) return;
        // the console is gone (unreachable) or answers with an error: either way the chat cannot reconnect by itself, so the view goes
        // to its offline state (Start/Install, or the connection error with Retry) with the reason; the retries continue meanwhile
        this.onState("offline", e);
      }
    }
    if (this.closed) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempt++, 5));
    this._timer = setTimeout(() => this._open(), delay);
  }

  /** Tells the console which IDE actions this window allows (again whenever the person changes the setting). */
  hello() {
    if (!this.ide) return false;
    return this._send({ type: "ide_hello", host: this.ide.host ?? "ide", ...(this.ide.window ? { window: this.ide.window } : {}), actions: this.ide.actions() });
  }

  /** Autonomous control was armed or ended (ADR-2369): the console records it in the audit chain. False when not connected. */
  ideAutonomy(msg) {
    if (!this.ide) return false;
    return this._send({ type: "ide_autonomy", event: msg.event, level: msg.level, ...(msg.minutes ? { minutes: msg.minutes } : {}), ...(msg.reason ? { reason: msg.reason } : {}) });
  }

  async _ide(req) {
    if (!this.ide) return;                       // this window never said hello: not its request
    const ws = this.ws;
    let res;
    // origin (ADR-2369): whether the person wrote this turn in THIS window - only then may an armed autonomy level skip the question
    const origin = req?.origin === "this_window" ? "this_window" : "other";
    try { res = await this.ide.handle(req, this.sid, { alive: () => this.ws === ws && this.connected, origin }); }
    catch (e) { res = { id: String(req?.id ?? ""), ok: false, error: `failed: ${String(e?.message ?? e).slice(0, 200)}` }; }
    if (JSON.stringify(res).length > 1_000_000) res = { id: res.id, ok: false, error: "the answer is larger than 1 MB" };
    if (this.ws === ws) this._send({ type: "ide_result", ...res });      // a new socket never asked
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  get connected() { return !!this.ws && this.ws.readyState === 1; }

  send(text, { voiceOn = false } = {}) {
    const t = String(text ?? "").slice(0, LIMITS.promptChars);
    if (!t.trim()) return false;
    const ok = this._send({ type: "user", text: t, voice_on: !!voiceOn });
    if (ok) this.busy = true;
    return ok;
  }

  cancel() { return this._send({ type: "cancel" }); }

  close() {
    this.closed = true;
    clearTimeout(this._timer);
    clearInterval(this._ping);
    try { this.ws?.close(1000); } catch { /* already closed */ }
    this.ws = null;
  }
}
