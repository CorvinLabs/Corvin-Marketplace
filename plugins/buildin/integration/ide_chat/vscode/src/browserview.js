// The CorvinOS browser, seen from inside VS Code. The assistant drives a real browser through the console's `corvin-browser` tool (open a page,
// read it, click, type, scroll ...); this editor tab shows that browser live - the current page as a picture, what the assistant just did, and
// what it waits for - so the person watches the assistant surf without leaving the editor, can pause or stop it, and answers here when the
// console wants a yes for a sensitive step (it declines by itself after two minutes). The tab opens when the assistant starts to surf; a tab
// the person closed comes back only when such a question waits.
//
// The pictures come from the console over the extension's own login (the same login the chat uses, so the sessions the assistant opens are
// the ones listed here); the webview itself never talks to the network: it gets images as data and posts back only `pick` / `pause` / `close` / `confirm`.
"use strict";
const vscode = require("vscode");
const crypto = require("crypto");

const PANEL_TYPE = "corvinos.browserView";
const POLL_MS = 800;
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const REQUEST_MS = 8000;
const IN_USE_MS = 5 * 60_000;       // how long after its last step the assistant still counts as surfing

const page = (nonce) => `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
body{margin:0;font:13px var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);display:flex;flex-direction:column;height:100vh}
#bar{display:flex;gap:8px;align-items:center;padding:6px 10px;border-bottom:1px solid var(--vscode-panel-border)}
#bar select,#bar button{font:inherit;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground);border:0;padding:3px 8px;border-radius:3px;cursor:pointer}
#state{flex:1;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#main{flex:1;display:flex;min-height:0}
#shot{flex:1;display:flex;align-items:center;justify-content:center;background:#111;min-width:0}
#shot img{max-width:100%;max-height:100%;object-fit:contain}
#log{width:300px;overflow:auto;border-left:1px solid var(--vscode-panel-border);padding:6px 10px;font-size:12px}
#log div{padding:2px 0;border-bottom:1px dotted var(--vscode-panel-border);word-break:break-word}
#ask{padding:8px 10px;border-bottom:1px solid var(--vscode-panel-border);background:var(--vscode-inputValidation-warningBackground)}
#ask div{display:flex;gap:8px;align-items:center;padding:2px 0}
#ask span{flex:1;word-break:break-word}
#ask button{font:inherit;border:0;padding:3px 10px;border-radius:3px;cursor:pointer;color:var(--vscode-button-foreground);background:var(--vscode-button-background)}
#ask button:disabled{opacity:.5}
#ask[hidden]{display:none}
#empty{opacity:.7;padding:20px;text-align:center}
</style></head><body>
<div id="bar"><select id="pick" aria-label="Browser session"></select><span id="state">Waiting for the assistant to open a page ...</span>
<button id="pause" disabled>Pause</button><button id="close" disabled>Close session</button></div>
<div id="ask" role="alert" hidden></div>
<div id="main"><div id="shot"><div id="empty">Ask the assistant to open a website. You will see it here.</div></div><div id="log"></div></div>
<script nonce="${nonce}">
const api = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
let sid = null, paused = false, asked = "";
const MAX_LOG = 300;
$("pick").onchange = () => api.postMessage({ type: "pick", sid: $("pick").value });
$("pause").onclick = () => api.postMessage({ type: "pause", sid, paused: !paused });
$("close").onclick = () => api.postMessage({ type: "close", sid });
function empty(text) { $("shot").textContent = ""; const d = document.createElement("div"); d.id = "empty"; d.textContent = text; $("shot").appendChild(d); }
function questions(list) {
  const key = JSON.stringify([sid, list]);
  if (key === asked) return;
  asked = key;
  const box = $("ask"); box.textContent = ""; box.hidden = !list.length;
  for (const q of list) {
    const row = document.createElement("div"), t = document.createElement("span"), mine = sid;
    t.textContent = "The assistant wants to: " + q.text;
    row.appendChild(t);
    for (const [label, approved] of [["Allow", true], ["Decline", false]]) {
      const b = document.createElement("button"); b.textContent = label; b.disabled = true;
      setTimeout(() => { b.disabled = false; }, 600);            // a question that just appeared under the pointer is not answered by accident
      b.onclick = () => { for (const x of row.querySelectorAll("button")) x.disabled = true; api.postMessage({ type: "confirm", sid: mine, id: q.id, approved }); };
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}
window.addEventListener("message", (e) => {
  const m = e.data || {};
  if (m.type === "sessions") {
    if (sid !== m.current) { $("log").textContent = ""; empty("Loading the page ..."); }
    sid = m.current; paused = !!m.paused;
    const sel = $("pick"), ids = m.sessions.join(" ");
    if (sel.dataset.ids !== ids) { sel.dataset.ids = ids; sel.textContent = ""; for (const s of m.sessions) { const o = document.createElement("option"); o.value = s; o.textContent = "Session " + s.slice(0, 6); sel.appendChild(o); } }
    sel.value = sid;
    $("pause").disabled = $("close").disabled = false;
    $("pause").textContent = paused ? "Resume" : "Pause";
    $("state").textContent = m.pending.length ? "Waiting for your answer" : paused ? "Paused" : "Live";
    questions(m.pending);
  }
  if (m.type === "frame" && m.sid === sid) { let img = $("shot").querySelector("img"); if (!img) { $("shot").textContent = ""; img = document.createElement("img"); img.alt = "The page the assistant is looking at"; $("shot").appendChild(img); } img.src = "data:image/jpeg;base64," + m.data; }
  if (m.type === "actions" && m.sid === sid) { const log = $("log"); for (const a of m.items) { const d = document.createElement("div"); d.textContent = a; log.appendChild(d); } while (log.childNodes.length > MAX_LOG) log.firstChild.remove(); log.scrollTop = log.scrollHeight; }
  if (m.type === "none") { sid = null; questions([]); $("log").textContent = ""; $("pick").textContent = ""; $("pick").dataset.ids = ""; $("pause").disabled = $("close").disabled = true; $("state").textContent = "Waiting for the assistant to open a page ..."; empty("No browser session is open. Ask the assistant to open a website."); }
  if (m.type === "problem") $("state").textContent = m.text;
});
api.postMessage({ type: "ready" });
</script></body></html>`;

const text = (v, n = 120) => (typeof v === "string" ? v.slice(0, n) : "");

/** One short line for an action the console reports: `{action, host?, role?, name?, ok?, reason?}`. */
function actionLine(a) {
  if (!a || typeof a !== "object") return "";
  const what = text(a.action) || "action";
  const on = [text(a.role), text(a.name) && `"${text(a.name)}"`].filter(Boolean).join(" ");
  return [what.replace(/_/g, " "), on, text(a.host, 200) && `on ${text(a.host, 200)}`, a.ok === false ? `- not done${text(a.reason) ? `: ${text(a.reason, 200)}` : ""}` : ""].filter(Boolean).join(" ");
}

const SID = /^[\w-]{1,64}$/;

class BrowserView {
  /** @param {{client: () => any, now?: () => number}} deps - the current console client (login, base URL), or null while none is connected */
  constructor(deps) {
    this.client = deps.client;
    this.now = deps.now || Date.now;
    this.panel = null;
    this.timer = null;
    this.current = null;
    this.usedAt = 0;
    this.closedByPerson = false;
    this.reset();
  }

  reset() { this.since = new Map(); this.paused = new Set(); this.lastFrame = null; this.busy = false; }

  /** The assistant is surfing: show it, unless the person closed the tab - then only a waiting question opens it again (see tick). */
  inUse() {
    this.usedAt = this.now();
    if (!this.panel && !this.closedByPerson) this.open().catch(() => {});
    this.poll();
  }

  poll() { if (!this.timer) { this.timer = setInterval(() => { this.tick().catch(() => {}); }, POLL_MS); this.timer.unref?.(); } }

  async open() {
    this.closedByPerson = false;
    if (this.panel) { this.panel.reveal(undefined, true); return { opened: true, already: true }; }
    const panel = vscode.window.createWebviewPanel(PANEL_TYPE, "CorvinOS Browser", { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
    this.panel = panel;
    this.reset();
    this.current = null;
    const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
    panel.webview.onDidReceiveMessage((m) => { this.onMessage(m).catch((e) => this.problem(e)); });
    panel.onDidDispose(() => { if (this.panel === panel) { this.panel = null; this.closedByPerson = true; } });
    panel.webview.html = page(nonce);
    this.poll();
    return { opened: true, already: false };
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  dispose() { this.stop(); const p = this.panel; this.panel = null; if (p) p.dispose(); }

  post(m) { if (this.panel) this.panel.webview.postMessage(m); }
  problem(e) { this.post({ type: "problem", text: `The console did not do that: ${text(e && e.message, 200) || "unknown error"}` }); }

  /** Through the chat's own client: its login (renewed when it ran out), its CSRF token, its errors. */
  call(method, pathname, body, options = {}) {
    const c = this.client();
    if (!c) throw new Error("no console connection");
    return c._request(method, `/v1/console${pathname}`, body, { timeoutMs: REQUEST_MS, ...options });
  }

  async onMessage(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "ready") { this.since.clear(); this.lastFrame = null; await this.tick(); return; }
    if (typeof m.sid !== "string" || !SID.test(m.sid)) return;
    if (m.type === "pick") { this.current = m.sid; this.since.delete(m.sid); this.lastFrame = null; await this.tick(); return; }
    if (m.type === "pause") {
      await this.call("POST", `/browser/${m.sid}/pause`, { paused: !!m.paused });
      if (m.paused) this.paused.add(m.sid); else this.paused.delete(m.sid);
      return;
    }
    if (m.type === "close") { await this.call("POST", `/browser/${m.sid}/close`, {}); return; }
    if (m.type === "confirm" && typeof m.id === "string" && SID.test(m.id)) await this.call("POST", `/browser/${m.sid}/confirm`, { id: m.id, approved: m.approved === true });
  }

  async tick() {
    if (this.busy) return;
    const surfing = this.now() - this.usedAt < IN_USE_MS;
    if (!this.panel && !surfing) { this.stop(); return; }
    this.busy = true;
    try {
      const info = ((await this.call("GET", "/browser/sessions")) || {}).sessions;
      const list = (Array.isArray(info) ? info : []).filter((s) => s && typeof s.session === "string" && SID.test(s.session));
      const waiting = list.find((s) => s.pending_confirms > 0);
      if (waiting && surfing && (!this.panel || !this.panel.visible)) { await this.open(); this.current = waiting.session; }
      if (!this.panel || !this.panel.visible) return;
      const ids = list.map((s) => s.session);
      for (const k of this.since.keys()) if (!ids.includes(k)) { this.since.delete(k); this.paused.delete(k); }
      if (!ids.length) { this.current = null; this.post({ type: "none" }); return; }
      if (!ids.includes(this.current)) { this.current = ids[ids.length - 1]; this.since.delete(this.current); this.lastFrame = null; }
      const sid = this.current;
      const a = (await this.call("GET", `/browser/${sid}/actions?since=${this.since.get(sid) || 0}`)) || {};
      if (sid !== this.current) return;                 // another session was picked meanwhile
      const pending = (Array.isArray(a.pending) ? a.pending : []).filter((p) => p && typeof p.id === "string").map((p) => ({ id: p.id, text: actionLine(p) }));
      this.post({ type: "sessions", sessions: ids, current: sid, paused: this.paused.has(sid), pending });
      const items = (Array.isArray(a.actions) ? a.actions : []).map(actionLine).filter(Boolean);
      if (items.length) this.post({ type: "actions", sid, items });
      if (Number.isInteger(a.next)) this.since.set(sid, a.next);
      const fr = await this.call("GET", `/browser/${sid}/frame.jpg`, undefined, { raw: true });
      if (fr.status !== 200 || sid !== this.current) return;
      const data = Buffer.from(await fr.arrayBuffer());
      if (data.length > MAX_FRAME_BYTES || (this.lastFrame && data.equals(this.lastFrame))) return;        // the same picture is not sent again
      this.lastFrame = data;
      this.post({ type: "frame", sid, data: data.toString("base64") });
    } catch (e) {
      if (!e || e.status !== 404) this.post({ type: "problem", text: "The console does not answer. Trying again ..." });     // 404: the session just ended
    } finally { this.busy = false; }
  }
}

module.exports = { BrowserView, actionLine, PANEL_TYPE };
