"use strict";
// A loopback pass-through to the CorvinOS console, owned by the VS Code extension host, so the console can be shown inside a webview.
//
// Why it exists: a webview is a different site from http://127.0.0.1:<port>, and the console's session cookie is SameSite=Strict - an iframe
// of the console inside a webview therefore never sends it and stays logged out. This proxy keeps the console's cookies ITSELF (a jar in
// this process, never in the browser): the page in the iframe talks to the proxy, the proxy adds the cookies and forwards. The console
// still decides everything (login, CSRF, audit); nothing is added to it and no request is changed except cookies and hop-by-hop headers.
//
// What it must not widen: the console gives a credential-less session to any PROCESS on this computer (local-login, loopback only), but a
// web PAGE in the person's browser could not use it, because the browser never sends the Strict cookie cross-site. The proxy adds the cookie
// itself, so without more it would hand the logged-in console to any page that frames http://127.0.0.1:<port>/ (clickjacking, measured in
// plugin ADR-0008). Hence a capability: a random token (24 bytes) made at start and known only to the editor tab, whose iframe enters through
// /__ide/enter?t=<token>; that sets the proxy's own cookie (HttpOnly; Secure - Chromium accepts it on http://127.0.0.1, a potentially trustworthy
// origin; SameSite=None so it is sent in the webview's cross-site iframe; Partitioned, so it lives only under the webview's top-level site).
// Every other request needs that cookie and must not come from another site (Sec-Fetch-Site cross-site/same-site is refused even with it);
// every HTML answer carries frame-ancestors (only the IDE's webview may frame it); Access-Control-* from the console is never passed on.
// Besides: 127.0.0.1 only, a loopback Host only (DNS rebinding gets nothing), and a WebSocket only from the page this proxy served.
const http = require("http");
const net = require("net");
const crypto = require("crypto");

const CAP_COOKIE = "corvin_ide_cap";
/** The capability cookie's name for the proxy on `port`: a browser sends a cookie to every port of 127.0.0.1, so the name binds it to one. */
const capCookieName = (port) => `${CAP_COOKIE}_${port}`;
// Where the editor tab's iframe lives: VS Code desktop nests it in vscode-webview:// frames inside the vscode-file:// workbench (frame-ancestors
// checks EVERY ancestor, so both are needed); VS Code for the web serves webviews from *.vscode-cdn.net.
const DEFAULT_FRAME_ANCESTORS = ["vscode-webview:", "vscode-file:", "https://*.vscode-cdn.net"];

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
 * @param {{ target: string, themeScript?: string, frameAncestors?: string[] }} opts target: the console's base URL, e.g. http://127.0.0.1:8765;
 *   themeScript: the source of console-theme (see shared/client/console-theme.cjs): served at /__ide/console-theme.js and referenced from the console's
 *   HTML, so the console can take the IDE's colours (the proxy changes nothing else in a page); frameAncestors: who may frame the console
 *   (default: the IDE's webview origins; a test passes the origin of the page that plays the webview)
 * @returns {{ listen(): Promise<number>, close(): Promise<void>, entryUrl(path?: string): string, token: string, stats: object, jar: Map<string,string>, port: number|null }}
 */
function createConsoleProxy({ target, themeScript = "", frameAncestors = DEFAULT_FRAME_ANCESTORS, frameOrigins = null, controlScript = "" }) {
  // controlScript (ADR-2370): console-control.js, served with the theme script - only console WINDOWS pass it, never the plain console tab
  /** `frameOrigins()`: the loopback origins the served pages may frame (the console's panel catalog), or null for no rule. */
  const frameSrcPolicy = () => {
    if (typeof frameOrigins !== "function") return null;
    let list = [];
    try { list = frameOrigins() || []; } catch { list = []; }
    const ok = [...new Set(list.filter((o) => typeof o === "string" && /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/.test(o)))];
    // https: stays open (a video embed, a map - as in the browser); plain http - every server on this computer - only where catalogued
    const src = ["'self'", "blob:", "https:", ...ok].join(" ");       // blob: a preview the page made itself
    return `frame-src ${src}; child-src ${src}`;
  };
  const t = new URL(target);
  if (t.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]", "::1"].includes(t.hostname)) {
    throw new Error("The console proxy only fronts a console on this computer (http, loopback).");
  }
  for (const a of frameAncestors) if (!/^[A-Za-z][\w+.-]*:(?:\/\/[\w*.-]+(?::(?:\d{1,5}|\*))?)?$/.test(a)) throw new Error(`Not a frame ancestor: ${a}`);
  const ANCESTORS = `frame-ancestors ${frameAncestors.join(" ")}`;
  const token = crypto.randomBytes(24).toString("base64url");
  const tokenBuf = Buffer.from(token);
  const tPort = Number(t.port || 80);
  const tHost = t.hostname === "localhost" ? "127.0.0.1" : t.hostname.replace(/^\[|\]$/g, "");
  const jar = new Map();
  const stats = { requests: 0, byStatus: {}, upgrades: 0, refused: 0, refusedNoCapability: 0, refusedCrossSite: 0, injected: 0, themed: { count: 0, theme: null, bg: null }, lastError: null };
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
;(function () {
  // VS Code's webview opens no pop-ups and forgets a hidden page: links that want a new window and the place of the page go to the host.
  if (window.parent === window) return;
  var tell = function (m) { try { window.parent.postMessage(m, "*"); } catch (e) { /* no host */ } };
  var out = function (href) {
    var u; try { u = new URL(href, location.href); } catch (e) { return false; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    tell(u.origin === location.origin ? { type: "corvin-ide-open", path: u.pathname + u.search } : { type: "corvin-ide-open", url: u.href });
    return true;
  };
  window.open = function (href) { if (href) out(String(href)); return null; };
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[target="_blank"]') : null;
    if (a && a.href && out(a.href)) e.preventDefault();
  }, true);
  var at = "";
  var where = function () { var p = location.pathname + location.search; if (p !== at) { at = p; tell({ type: "corvin-ide-location", path: p }); } };
  ["pushState", "replaceState"].forEach(function (k) { var f = history[k]; history[k] = function () { var r = f.apply(this, arguments); where(); return r; }; });
  window.addEventListener("popstate", where);
  where();
})();
${controlScript ? `${controlScript}
;(function () { var C = window.CorvinConsoleControl; if (C) C.listen(window); })();
` : ""}`;
  const TAG = `<script src="${BRIDGE_PATH}"></script>`;
  const sockets = new Set();
  const upstream = new Set();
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
    res.writeHead(code, { "content-type": "text/plain", "content-security-policy": `${ANCESTORS}`, "cache-control": "no-store" });
    res.end(why);
  };
  const sameToken = (v) => { const b = Buffer.from(String(v || "")); return b.length === tokenBuf.length && crypto.timingSafeEqual(b, tokenBuf); };
  /** The capability cookie the browser sent (the page's other cookies are never read or forwarded). */
  const hasCapability = (req) => String(req.headers.cookie || "").split(";").some((c) => {
    const i = c.indexOf("=");
    return i > 0 && c.slice(0, i).trim() === capCookieName(port) && sameToken(c.slice(i + 1).trim());
  });
  // A request made by another site (even another port on 127.0.0.1, which is "same-site") is never the console's own page.
  const fromOtherSite = (req) => ["cross-site", "same-site"].includes(String(req.headers["sec-fetch-site"] || "").toLowerCase());
  /** null when the request may pass; otherwise why not (counted). */
  const gate = (req) => {
    if (fromOtherSite(req)) { stats.refusedCrossSite++; return "forbidden: a request from another site"; }
    if (!hasCapability(req)) { stats.refusedNoCapability++; return "forbidden: no capability (open the console from the IDE)"; }
    return null;
  };
  /** frame-ancestors merged into the console's own CSP; a frame-ancestors the console set itself is kept (it is the stricter party). */
  const withAncestors = (csp) => {
    const own = Array.isArray(csp) ? csp.join(", ") : csp ? String(csp) : "";
    if (!own.trim()) return ANCESTORS;
    if (/(^|;)\s*frame-ancestors\b/i.test(own)) return own;
    return `${own.replace(/;\s*$/, "")}; ${ANCESTORS}`;
  };
  // The entry page: sets the capability, then goes on with location.replace, so the next request is made BY this origin (same-origin) -
  // a redirect would carry the cross-site initiator of the webview's first navigation along the chain.
  const enter = (req, res) => {
    const q = new URL(req.url, "http://x").searchParams;
    if (!sameToken(q.get("t"))) { stats.refusedNoCapability++; return refuse(res, 403, "forbidden: wrong capability"); }
    const to = q.get("to") || "/console/";
    if (!/^\/console(?:[/?#]|$)/.test(to) || to.includes("//") || /[\\<>"'\s]/.test(to)) return refuse(res, 400, "enter only leads into the console");
    const js = `location.replace(${JSON.stringify(to)})`;
    const hash = crypto.createHash("sha256").update(js).digest("base64");
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
      "content-security-policy": `default-src 'none'; script-src 'sha256-${hash}'; ${ANCESTORS}`,
      "set-cookie": `${capCookieName(port)}=${token}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned`,
    });
    res.end(`<!doctype html><meta charset="utf-8"><title>CorvinOS Console</title><script>${js}</script>`);
  };

  const server = http.createServer((req, res) => {
    if (!hostOk(req.headers.host)) return refuse(res, 421, "wrong host");
    if (typeof req.url !== "string" || !req.url.startsWith("/") || req.url.startsWith("//")) return refuse(res, 400, "bad target");
    if (req.method === "GET" && req.url.split("?")[0] === "/__ide/enter") return enter(req, res);
    const why = gate(req);
    if (why) return refuse(res, 403, why);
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
      // the console went away in the middle of its answer (a restart): end ours too, or the window waits for ever
      const broken = () => { if (!res.writableEnded) res.destroy(); };
      r.on("aborted", broken); r.on("error", broken);
      absorb(r.headers["set-cookie"]);
      const h = {};
      // the console's CORS answers are for its own clients; a page served by this proxy never needs them
      for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k) && k !== "set-cookie" && !k.startsWith("access-control-")) h[k] = v;
      if (/^text\/html/i.test(String(r.headers["content-type"] || ""))) {
        h["content-security-policy"] = withAncestors(r.headers["content-security-policy"]);
        // ADR-2368 (T-0669): a console window's page may frame only itself and the catalogued loopback servers - a SECOND policy, so the
        // browser enforces both (the console's own and this one); without a catalog (the plain console tab) nothing is added
        const fs = frameSrcPolicy();
        if (fs) h["content-security-policy"] = [h["content-security-policy"], fs];
      }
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
    upstream.add(up);
    up.on("close", () => upstream.delete(up));
    res.on("close", () => { if (!res.writableFinished) up.destroy(); });      // the page left: a stream nobody reads ends
    req.pipe(up);
  });
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });

  // WebSocket (the chat stream and the console's live panels): the same cookies, bytes piped both ways.
  server.on("upgrade", (req, socket, head) => {
    const bad = () => { stats.refused++; socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); socket.destroy(); };
    if (!hostOk(req.headers.host) || typeof req.url !== "string" || !req.url.startsWith("/") || req.url.startsWith("//")) return bad();
    const origin = req.headers.origin;
    if (origin && origin.toLowerCase() !== `http://${String(req.headers.host).toLowerCase()}`) return bad();   // only the page this proxy served
    if (gate(req)) return bad();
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
    stats, jar, token,
    get port() { return port; },
    /** Where the editor tab's iframe starts: the entry page with the token, going on to `to` (a console path). */
    entryUrl(to = "/console/") { return `http://127.0.0.1:${port}/__ide/enter?t=${token}&to=${encodeURIComponent(to)}`; },
    /** `prefer`: the port of the last time, when it is free - the page's own storage belongs to its address. */
    listen(prefer = 0) {
      const on = (p) => new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(p, "127.0.0.1", () => { port = server.address().port; server.off("error", reject); resolve(port); });
      });
      return Number.isInteger(prefer) && prefer > 1023 && prefer < 65536 ? on(prefer).catch(() => on(0)) : on(0);
    },
    close() {
      return new Promise((resolve) => { for (const u of upstream) u.destroy(); for (const s of sockets) s.destroy(); server.close(() => resolve()); });
    },
  };
}

/** What a console page asked to open outside: its own paths at the console's real address, other sites only as http(s). null: refused. */
function externalUrl(m, base) {
  if (m && typeof m.path === "string" && /^\/console(?:[/?#]|$)/.test(m.path) && !m.path.startsWith("//")) return `${String(base).replace(/\/+$/, "")}${m.path}`;
  if (!m || typeof m.url !== "string") return null;
  try { const u = new URL(m.url); return u.protocol === "https:" || u.protocol === "http:" ? u.href : null; } catch { return null; }
}

/** A page of the console a window may go back to: only its own app pages, nothing that could leave the entry page's quotes. */
const PAGE_PATH = /^\/console\/app\/[A-Za-z0-9/_-]+(?:\?[^\\<>"'\s#]*)?$/;
const pagePath = (p) => (typeof p === "string" && p.length < 600 && PAGE_PATH.test(p) && !p.includes("//") ? p : null);

module.exports = { createConsoleProxy, externalUrl, pagePath, parseSetCookie, CAP_COOKIE, capCookieName, DEFAULT_FRAME_ANCESTORS };
