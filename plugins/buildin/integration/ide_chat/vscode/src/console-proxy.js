"use strict";
// A loopback pass-through to the CorvinOS console, owned by the VS Code extension host, so the console can be shown inside a webview.
//
// Why it exists: a webview is a different site from http://127.0.0.1:<port>, and the console's session cookie is SameSite=Strict - an iframe
// of the console inside a webview therefore never sends it and stays logged out. This proxy keeps the console's cookies ITSELF (a jar in
// this process, never in the browser): the page in the iframe talks to the proxy, the proxy adds the cookies and forwards. The console
// still decides everything (login, CSRF, audit); nothing is added to it and no request is changed except cookies and hop-by-hop headers.
//
// What it does NOT widen: the console already gives a credential-less session to any process on this computer (its local-login, loopback only,
// ADR-0241/0243), so a process that can reach this proxy could log in directly. The proxy binds 127.0.0.1 only, answers only for a loopback
// host name (a page on the web that points a DNS name at 127.0.0.1 gets nothing: DNS rebinding), and refuses a WebSocket from another origin.
const http = require("http");
const net = require("net");

const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "proxy-connection"]);

/** Parses "name=value; Path=/; ..." from a Set-Cookie header: the name and the value, and whether it deletes the cookie. */
function parseSetCookie(line) {
  const first = String(line).split(";")[0];
  const eq = first.indexOf("=");
  if (eq < 1) return null;
  const name = first.slice(0, eq).trim();
  const value = first.slice(eq + 1).trim();
  const attrs = String(line).split(";").slice(1).map((s) => s.trim().toLowerCase());
  const expired = attrs.some((a) => a === "max-age=0" || a.startsWith("max-age=-"))
    || attrs.some((a) => a.startsWith("expires=") && Date.parse(a.slice(8)) < Date.now());
  return { name, value, remove: value === "" || expired };
}

/**
 * @param {{ target: string, themeScript?: string }} opts target: the console's base URL, e.g. http://127.0.0.1:8765;
 *   themeScript: the source of console-theme (see shared/client/console-theme.cjs): served at /__ide/console-theme.js and referenced from the console's
 *   HTML, so the console can take the IDE's colours (the proxy changes nothing else in a page)
 * @returns {{ listen(): Promise<number>, close(): Promise<void>, stats: object, jar: Map<string,string>, port: number|null }}
 */
function createConsoleProxy({ target, themeScript = "" }) {
  const t = new URL(target);
  if (t.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]", "::1"].includes(t.hostname)) {
    throw new Error("The console proxy only fronts a console on this computer (http, loopback).");
  }
  const tPort = Number(t.port || 80);
  const tHost = t.hostname === "localhost" ? "127.0.0.1" : t.hostname.replace(/^\[|\]$/g, "");
  const jar = new Map();
  const stats = { requests: 0, byStatus: {}, upgrades: 0, refused: 0, injected: 0, themed: { count: 0, theme: null, bg: null }, lastError: null };
  const BRIDGE_PATH = "/__ide/console-theme.js";
  // The page tells the proxy when it has taken the IDE's colours (a beacon, theme name and background token only): the evidence a test reads.
  const bridgeJs = `${themeScript}
;(function () {
  var T = window.CorvinConsoleTheme; if (!T) return; T.listen(window);
  var last = "";
  new MutationObserver(function () {
    var h = document.documentElement;
    if (h.getAttribute("data-ide-theme") !== "1") return;
    var v = h.getAttribute("data-theme") + "|" + h.style.getPropertyValue("--background");
    if (v === last) return; last = v;
    try { navigator.sendBeacon("${"/__ide/applied"}?theme=" + encodeURIComponent(h.getAttribute("data-theme")) + "&bg=" + encodeURIComponent(h.style.getPropertyValue("--background"))); } catch (e) { /* nothing to report to */ }
  }).observe(document.documentElement, { attributes: true });
})();
`;
  const TAG = `<script src="${BRIDGE_PATH}"></script>`;
  const sockets = new Set();
  let port = null;

  // The name must be loopback (any port: a remote window reaches this through a forwarded port); anything else is DNS rebinding.
  const hostOk = (h) => typeof h === "string" && /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(h);
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const absorb = (setCookies) => {
    for (const line of setCookies || []) {
      const c = parseSetCookie(line);
      if (!c) continue;
      if (c.remove) jar.delete(c.name); else jar.set(c.name, c.value);
    }
  };
  const outHeaders = (req) => {
    const h = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && k !== "cookie" && k !== "accept-encoding") h[k] = v;   // plain bodies: a page can be rewritten
    const c = cookieHeader();
    if (c) h.cookie = c;
    return h;
  };
  const refuse = (res, code, why) => {
    stats.refused++;
    res.writeHead(code, { "content-type": "text/plain" });
    res.end(why);
  };

  const server = http.createServer((req, res) => {
    if (!hostOk(req.headers.host)) return refuse(res, 421, "wrong host");
    if (typeof req.url !== "string" || !req.url.startsWith("/") || req.url.startsWith("//")) return refuse(res, 400, "bad target");
    if (req.method === "POST" && req.url.split("?")[0] === "/__ide/applied") {
      const q = new URL(req.url, "http://x").searchParams;
      stats.themed = { count: stats.themed.count + 1, theme: String(q.get("theme") || "").slice(0, 10), bg: String(q.get("bg") || "").slice(0, 30) };
      res.writeHead(204); return res.end();
    }
    if (themeScript && req.method === "GET" && req.url.split("?")[0] === BRIDGE_PATH) {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" });
      return res.end(bridgeJs);
    }
    stats.requests++;
    const up = http.request({ host: tHost, port: tPort, method: req.method, path: req.url, headers: outHeaders(req) }, (r) => {
      absorb(r.headers["set-cookie"]);
      const h = {};
      for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k) && k !== "set-cookie") h[k] = v;
      stats.byStatus[r.statusCode] = (stats.byStatus[r.statusCode] || 0) + 1;
      const isPage = themeScript && r.statusCode === 200 && /^text\/html/i.test(String(r.headers["content-type"] || "")) && req.url.startsWith("/console");
      if (!isPage) { res.writeHead(r.statusCode || 502, r.statusMessage, h); r.pipe(res); return; }
      // the console's HTML shell: one script tag is added before </head>, nothing else is changed
      const chunks = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => {
        let html = Buffer.concat(chunks).toString("utf8");
        html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${TAG}</head>`) : TAG + html;
        stats.injected++;
        const body = Buffer.from(html, "utf8");
        h["content-length"] = String(body.length);
        res.writeHead(200, r.statusMessage, h);
        res.end(body);
      });
    });
    up.on("error", (e) => { stats.lastError = e.message; if (!res.headersSent) refuse(res, 502, "the console did not answer"); else res.destroy(); });
    req.pipe(up);
  });
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });

  // WebSocket (the chat stream and the console's live panels): the same cookies, bytes piped both ways.
  server.on("upgrade", (req, socket, head) => {
    const bad = () => { stats.refused++; socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); socket.destroy(); };
    if (!hostOk(req.headers.host) || typeof req.url !== "string" || !req.url.startsWith("/") || req.url.startsWith("//")) return bad();
    const origin = req.headers.origin;
    if (origin && origin.toLowerCase() !== `http://${String(req.headers.host).toLowerCase()}`) return bad();   // only the page this proxy served
    stats.upgrades++;
    const up = net.connect(tPort, tHost, () => {
      const h = outHeaders(req);
      h.connection = "Upgrade";
      h.upgrade = req.headers.upgrade || "websocket";
      let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
      for (const [k, v] of Object.entries(h)) for (const one of Array.isArray(v) ? v : [v]) raw += `${k}: ${one}\r\n`;
      up.write(`${raw}\r\n`);
      if (head && head.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    sockets.add(up); sockets.add(socket);
    const end = () => { up.destroy(); socket.destroy(); sockets.delete(up); sockets.delete(socket); };
    up.on("error", (e) => { stats.lastError = e.message; end(); });
    socket.on("error", end); up.on("close", end); socket.on("close", end);
  });

  return {
    stats, jar,
    get port() { return port; },
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => { port = server.address().port; server.off("error", reject); resolve(port); });
      });
    },
    close() {
      return new Promise((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); });
    },
  };
}

module.exports = { createConsoleProxy, parseSetCookie };
