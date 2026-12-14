// The loopback pass-through that shows the console inside a VS Code webview (vscode/src/console-proxy.js): cookies stay in the proxy,
// nothing but a loopback host is answered, a WebSocket from another origin is refused, and bytes flow both ways. A fake console stands in for
// the real one; the real console is exercised by the browser test below (needs the sandbox console) and by the real VS Code suite.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { createConsoleProxy, parseSetCookie } = createRequire(import.meta.url)(join(root, "vscode/src/console-proxy.js"));

/** A console that sets a Strict cookie on local-login, and tells what cookie each request carried; its WebSocket echoes. */
function fakeConsole() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie || "", host: req.headers.host, origin: req.headers.origin || "" });
    if (req.url === "/v1/console/auth/local-login") { res.writeHead(302, { location: "/console/", "set-cookie": ["corvin_console_sid=SID1; HttpOnly; SameSite=Strict; Path=/", "other=1; Path=/"] }); return res.end(); }
    if (req.url === "/logout") { res.writeHead(200, { "set-cookie": "corvin_console_sid=; Max-Age=0; Path=/" }); return res.end("bye"); }
    if (req.url === "/echo") { res.writeHead(200, { "content-type": "application/json" }); return req.pipe(res, { end: true }).on("pipe", () => {}); }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`cookie=${req.headers.cookie || ""}`);
  });
  server.on("upgrade", (req, socket) => {
    seen.push({ url: req.url, cookie: req.headers.cookie || "", ws: true, origin: req.headers.origin || "" });
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    socket.on("data", (d) => socket.write(Buffer.concat([Buffer.from("echo:"), d])));
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, seen, port: server.address().port })));
}
const get = (port, path, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: "127.0.0.1", port, path, headers }, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: b })); }).on("error", reject);
});
async function setup(t) {
  const fake = await fakeConsole();
  const proxy = createConsoleProxy({ target: `http://127.0.0.1:${fake.port}` });
  const port = await proxy.listen();
  t.after(async () => { await proxy.close(); fake.server.close(); });
  return { fake, proxy, port };
}

test("cookies are kept by the proxy, never given to the page, and added to every later request", async (t) => {
  const { fake, proxy, port } = await setup(t);
  const first = await get(port, "/console/", { host: `127.0.0.1:${port}`, cookie: "evil=1" });
  assert.equal(first.body, "cookie=", "nothing yet, and the page's own cookie header is not forwarded");
  const login = await get(port, "/v1/console/auth/local-login");
  assert.equal(login.status, 302);
  assert.equal(login.headers["set-cookie"], undefined, "the page never receives the session cookie");
  assert.deepEqual([...proxy.jar], [["corvin_console_sid", "SID1"], ["other", "1"]]);
  const after = await get(port, "/console/app/chat");
  assert.equal(after.body, "cookie=corvin_console_sid=SID1; other=1");
  assert.equal(fake.seen.at(-1).cookie, "corvin_console_sid=SID1; other=1");
  await get(port, "/logout");
  assert.equal(proxy.jar.has("corvin_console_sid"), false, "a cookie the console deletes is deleted");
  assert.equal(proxy.jar.has("other"), true);
  assert.ok(proxy.stats.requests === 4 && proxy.stats.byStatus[302] === 1);
});

test("set-cookie parsing: values, deletes by Max-Age and by a past Expires", () => {
  assert.deepEqual(parseSetCookie("a=b; Path=/; HttpOnly"), { name: "a", value: "b", remove: false });
  assert.equal(parseSetCookie("a=; Path=/").remove, true);
  assert.equal(parseSetCookie("a=b; Max-Age=0").remove, true);
  assert.equal(parseSetCookie("a=b; Expires=Thu, 01 Jan 1970 00:00:00 GMT").remove, true);
  assert.equal(parseSetCookie("junk"), null);
});

test("only a loopback host is answered (DNS rebinding gets nothing); a target that is not a path is refused", async (t) => {
  const { fake, port } = await setup(t);
  const rebound = await get(port, "/console/", { host: "attacker.example:80" });
  assert.equal(rebound.status, 421);
  assert.ok(!fake.seen.some((s) => s.host === "attacker.example:80"), "nothing reached the console");
  const named = await get(port, "/console/", { host: `localhost:${port}` });
  assert.equal(named.status, 200, "localhost is loopback too");
  // an absolute-form request target is a proxy-abuse attempt
  const raw = await new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1", () => s.write(`GET http://evil.example/x HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
    let b = ""; s.on("data", (c) => (b += c)); s.on("close", () => resolve(b));
  });
  assert.match(raw, /^HTTP\/1\.1 400/);
  const dbl = await new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1", () => s.write(`GET //evil.example/x HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
    let b = ""; s.on("data", (c) => (b += c)); s.on("close", () => resolve(b));
  });
  assert.match(dbl, /^HTTP\/1\.1 400/);
});

test("a console that is not on this computer is refused at creation", () => {
  assert.throws(() => createConsoleProxy({ target: "http://example.com:8765" }), /on this computer/);
  assert.throws(() => createConsoleProxy({ target: "https://127.0.0.1:8765" }), /on this computer/);
  assert.doesNotThrow(() => createConsoleProxy({ target: "http://localhost:8765" }));
});

function wsConnect(port, headers) {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/v1/console/chat/sessions/s1/stream", headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13", ...headers } });
    req.on("upgrade", (res, socket) => resolve({ status: res.statusCode, socket }));
    req.on("response", (res) => resolve({ status: res.statusCode, socket: null }));
    req.on("error", () => resolve({ status: 0, socket: null }));
    req.end();
  });
}

test("WebSocket: the cookie is added, bytes flow both ways; another origin is refused", async (t) => {
  const { fake, proxy, port } = await setup(t);
  await get(port, "/v1/console/auth/local-login");
  const ok = await wsConnect(port, { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` });
  assert.equal(ok.status, 101);
  const got = await new Promise((resolve) => { ok.socket.once("data", resolve); ok.socket.write("hello"); });
  assert.equal(got.toString(), "echo:hello");
  assert.equal(fake.seen.find((s) => s.ws).cookie, "corvin_console_sid=SID1; other=1", "the proxy's cookies, not the page's");
  ok.socket.destroy();
  const refused = await wsConnect(port, { host: `127.0.0.1:${port}`, origin: "http://attacker.example" });
  assert.notEqual(refused.status, 101);
  const rebound = await wsConnect(port, { host: "attacker.example", origin: "http://attacker.example" });
  assert.notEqual(rebound.status, 101);
  assert.equal(proxy.stats.upgrades, 1);
  assert.ok(proxy.stats.refused >= 2);
});

test("a console that is down gives a 502 instead of hanging; close() ends open sockets", async (t) => {
  const proxy = createConsoleProxy({ target: "http://127.0.0.1:1" });
  const port = await proxy.listen();
  const r = await get(port, "/console/");
  assert.equal(r.status, 502);
  await proxy.close();
});

test("the console's HTML shell gets one script tag, the bridge is served, the page's beacon is recorded; other pages are untouched", async (t) => {
  const page = "<html><head><title>c</title></head><body>hi</body></html>";
  const fake = http.createServer((req, res) => {
    const gz = req.headers["accept-encoding"];
    const type = req.url.startsWith("/console") ? "text/html; charset=utf-8" : req.url.startsWith("/other") ? "text/html" : "application/json";
    res.writeHead(200, { "content-type": type, "x-saw-encoding": String(gz || "none") });
    res.end(req.url.startsWith("/console") || req.url.startsWith("/other") ? page : "{}");
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const proxy = createConsoleProxy({ target: `http://127.0.0.1:${fake.address().port}`, themeScript: "window.CorvinConsoleTheme = { listen() {} };" });
  const port = await proxy.listen();
  t.after(async () => { await proxy.close(); fake.close(); });
  const shell = await get(port, "/console/app/chat", { "accept-encoding": "gzip, br" });
  assert.match(shell.body, /<title>c<\/title><script src="\/__ide\/console-theme\.js"><\/script><\/head>/);
  assert.equal(Number(shell.headers["content-length"]), Buffer.byteLength(shell.body), "the length is right after the rewrite");
  assert.equal(shell.headers["x-saw-encoding"], "none", "the console is asked for a plain body, so the page can be rewritten");
  assert.equal((await get(port, "/other/page")).body, page, "a page outside /console is not touched");
  assert.equal((await get(port, "/v1/x")).body, "{}");
  const bridge = await get(port, "/__ide/console-theme.js");
  assert.match(bridge.body, /CorvinConsoleTheme/);
  assert.match(bridge.body, /sendBeacon/);
  assert.equal(bridge.headers["content-type"].startsWith("text/javascript"), true);
  await new Promise((resolve) => { const r = http.request({ host: "127.0.0.1", port, path: "/__ide/applied?theme=dark&bg=0%200%25%2012%25", method: "POST" }, (x) => { x.resume(); x.on("end", resolve); }); r.end(); });
  assert.deepEqual(proxy.stats.themed, { count: 1, theme: "dark", bg: "0 0% 12%" });
  assert.equal(proxy.stats.injected, 1);
  const none = createConsoleProxy({ target: `http://127.0.0.1:${fake.address().port}` });
  const p2 = await none.listen();
  assert.equal((await get(p2, "/console/")).body, page, "without a theme script nothing is injected");
  assert.equal((await get(p2, "/__ide/console-theme.js")).status, 200, "(forwarded to the console, which has no such file here)");
  await none.close();
});

// ---- the real thing: an iframe of the real console in a page of another site, with and without the proxy ----------------------------
let chromium = null;
try { chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium; } catch { /* skipped */ }
const consoleUrl = process.env.CORVIN_URL;
const skipReal = !chromium ? "playwright not available" : !consoleUrl ? "set CORVIN_URL to a (sandbox) console" : false;

test("the real console in an iframe of a page of another site: logged out directly, fully working through the proxy", { skip: skipReal }, async (t) => {
  const proxy = createConsoleProxy({ target: consoleUrl });
  const port = await proxy.listen();
  const parent = http.createServer((q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end(`<iframe id=direct src="${consoleUrl}/console/" style="width:480px;height:600px"></iframe><iframe id=proxied src="http://127.0.0.1:${port}/console/" style="width:480px;height:600px"></iframe>`); }).listen(0, "localhost");
  await new Promise((r) => parent.once("listening", r));
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); await proxy.close(); parent.close(); });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await page.goto(`http://localhost:${parent.address().port}/`);                    // localhost vs 127.0.0.1: local, but another site (SameSite=Strict)
  const read = async () => {
    const out = {};
    for (const f of page.frames()) if (f !== page.mainFrame()) out[f.url().startsWith(consoleUrl) ? "direct" : "proxied"] = await f.evaluate(() => document.body.innerText.replace(/\s+/g, " ")).catch(() => "");
    return out;
  };
  let texts = await read();
  for (let i = 0; i < 50 && !/OPERATOR CONSOLE/.test(texts.proxied || ""); i++) { await page.waitForTimeout(500); texts = await read(); }   // the page may be slow under load
  await page.waitForTimeout(1500);                                          // and the direct one has had its chance by now
  texts = await read();
  assert.match(texts.direct, /^Loading/, "without the proxy the console never gets its cookie and stays logged out");
  assert.match(texts.proxied, /OPERATOR CONSOLE/, "through the proxy the whole console is there");
  assert.ok(proxy.jar.has("corvin_console_sid"));
  assert.ok(proxy.stats.byStatus[200] > 20, JSON.stringify(proxy.stats));
  assert.ok(proxy.stats.upgrades >= 1, "its live WebSocket goes through too");
  assert.equal(proxy.stats.refused, 0);
});
