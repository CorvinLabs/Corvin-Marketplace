// The CorvinOS browser, seen from inside VS Code. The assistant drives a real browser through the console's `corvin-browser` tool (open a page,
// read it, click, type, scroll ...); this editor tab shows that browser live - the current page as a picture, what the assistant just did, and
// what it waits for - so the person watches the assistant surf without leaving the editor, and can pause or stop it.
//
// The pictures come from the console over the extension's own login (the same login the chat uses, so the sessions the assistant opens are
// the ones listed here); the webview itself never talks to the network: it gets images as data and posts back only `pause` / `close`.
"use strict";
const vscode = require("vscode");
const crypto = require("crypto");

const PANEL_TYPE = "corvinos.browserView";
const POLL_MS = 800;
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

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
#empty{opacity:.7;padding:20px;text-align:center}
</style></head><body>
<div id="bar"><select id="pick" aria-label="Browser session"></select><span id="state">Waiting for the assistant to open a page ...</span>
<button id="pause">Pause</button><button id="close">Close session</button></div>
<div id="main"><div id="shot"><div id="empty">Ask the assistant to open a website. You will see it here.</div></div><div id="log"></div></div>
<script nonce="${nonce}">
const api = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
let sid = null, paused = false;
$("pick").onchange = () => { sid = $("pick").value; api.postMessage({ type: "pick", sid }); };
$("pause").onclick = () => { paused = !paused; api.postMessage({ type: "pause", sid, paused }); $("pause").textContent = paused ? "Resume" : "Pause"; };
$("close").onclick = () => api.postMessage({ type: "close", sid });
window.addEventListener("message", (e) => {
  const m = e.data || {};
  if (m.type === "sessions") {
    sid = m.current; const sel = $("pick"); sel.textContent = "";
    for (const s of m.sessions) { const o = document.createElement("option"); o.value = s; o.textContent = "Session " + s.slice(0, 6); o.selected = s === sid; sel.appendChild(o); }
    $("state").textContent = m.sessions.length ? (m.pending ? "Waiting for your approval in the chat ..." : "Live") : "Waiting for the assistant to open a page ...";
  }
  if (m.type === "frame") { let img = $("shot").querySelector("img"); if (!img) { $("shot").textContent = ""; img = document.createElement("img"); img.alt = "The page the assistant is looking at"; $("shot").appendChild(img); } img.src = "data:image/jpeg;base64," + m.data; }
  if (m.type === "actions") { const log = $("log"); for (const a of m.items) { const d = document.createElement("div"); d.textContent = a; log.appendChild(d); } log.scrollTop = log.scrollHeight; }
  if (m.type === "none") { $("shot").textContent = ""; const d = document.createElement("div"); d.id = "empty"; d.textContent = "No browser session is open."; $("shot").appendChild(d); }
});
api.postMessage({ type: "ready" });
</script></body></html>`;

/** One short line for an action the console reports ({seq, kind/tool, summary/url ...}); unknown shapes still say something. */
function actionLine(a) {
  if (!a || typeof a !== "object") return "";
  const what = a.summary || a.description || a.action || a.kind || a.tool || "action";
  const where = a.url ? ` ${String(a.url).slice(0, 200)}` : "";
  return `${String(what).slice(0, 120)}${where}`.trim();
}

class BrowserView {
  /** @param {{client: () => any}} deps - the current console client (login cookie, base URL), or null while none is connected */
  constructor(deps) {
    this.client = deps.client;
    this.panel = null;
    this.timer = null;
    this.current = null;
    this.since = new Map();
    this.busy = false;
  }

  async open() {
    if (this.panel) { this.panel.reveal(undefined, true); return { opened: true, already: true }; }
    const panel = vscode.window.createWebviewPanel(PANEL_TYPE, "CorvinOS Browser", { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
    this.panel = panel;
    const nonce = crypto.randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "");
    panel.webview.html = page(nonce);
    panel.webview.onDidReceiveMessage((m) => { this.onMessage(m).catch(() => {}); });
    panel.onDidDispose(() => { this.stop(); this.panel = null; });
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, POLL_MS);
    return { opened: true, already: false };
  }

  stop() { clearInterval(this.timer); this.timer = null; this.current = null; this.since.clear(); }

  get(pathname) {
    const c = this.client();
    if (!c) throw new Error("no console connection");
    return fetch(`${c.baseUrl}/v1/console${pathname}`, { headers: c._headers() });
  }

  async post(pathname, body) {
    const c = this.client();
    if (!c) throw new Error("no console connection");
    return c.api("POST", `/v1/console${pathname}`, body);
  }

  async onMessage(m) {
    if (!m || typeof m !== "object") return;
    const ok = typeof m.sid === "string" && /^[\w-]{1,64}$/.test(m.sid);
    if (m.type === "pick" && ok) { this.current = m.sid; return; }
    if (m.type === "pause" && ok) { await this.post(`/browser/${m.sid}/pause`, { paused: !!m.paused }); return; }
    if (m.type === "close" && ok) { await this.post(`/browser/${m.sid}/close`, {}); return; }
  }

  async tick() {
    if (!this.panel || this.busy || !this.panel.visible) return;
    this.busy = true;
    try {
      const r = await this.get("/browser/sessions");
      if (!r.ok) return;
      const list = ((await r.json()).sessions || []).map((s) => (s && (s.session || s.sid || s.id))).filter((s) => typeof s === "string");
      if (!list.length) { this.current = null; this.panel.webview.postMessage({ type: "none" }); return; }
      if (!this.current || !list.includes(this.current)) this.current = list[list.length - 1];
      const sid = this.current;
      const since = this.since.get(sid) || 0;
      const ar = await this.get(`/browser/${sid}/actions?since=${since}`);
      let pending = false;
      if (ar.ok) {
        const a = await ar.json();
        pending = !!(a.pending && (Array.isArray(a.pending) ? a.pending.length : a.pending));
        if (typeof a.next === "number") this.since.set(sid, a.next);
        const items = (a.actions || []).map(actionLine).filter(Boolean);
        if (items.length) this.panel.webview.postMessage({ type: "actions", items });
      }
      this.panel.webview.postMessage({ type: "sessions", sessions: list, current: sid, pending });
      const fr = await this.get(`/browser/${sid}/frame.jpg`);
      if (fr.status === 200) {
        const buf = Buffer.from(await fr.arrayBuffer());
        if (buf.length <= MAX_FRAME_BYTES) this.panel.webview.postMessage({ type: "frame", sid, data: buf.toString("base64") });
      }
    } finally { this.busy = false; }
  }
}

module.exports = { BrowserView, actionLine, PANEL_TYPE };
