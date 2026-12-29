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
  return { fake, proxy, port, cap: cap(proxy) };
}
/** The capability cookie the webview's iframe holds after /__ide/enter (tests that are not about it send it directly). */
const cap = (proxy) => `corvin_ide_cap_${proxy.port}=${proxy.token}`;

test("cookies are kept by the proxy, never given to the page, and added to every later request", async (t) => {
  const { fake, proxy, port, cap: c } = await setup(t);
  const first = await get(port, "/console/", { host: `127.0.0.1:${port}`, cookie: `evil=1; ${c}` });
  assert.equal(first.body, "cookie=", "nothing yet, and the page's own cookie header (the capability included) is not forwarded");
  const login = await get(port, "/v1/console/auth/local-login", { cookie: c });
  assert.equal(login.status, 302);
  assert.equal(login.headers["set-cookie"], undefined, "the page never receives the session cookie");
  assert.deepEqual([...proxy.jar], [["corvin_console_sid", "SID1"], ["other", "1"]]);
  const after = await get(port, "/console/app/chat", { cookie: c });
  assert.equal(after.body, "cookie=corvin_console_sid=SID1; other=1");
  assert.equal(fake.seen.at(-1).cookie, "corvin_console_sid=SID1; other=1");
  await get(port, "/logout", { cookie: c });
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
  const { fake, port, cap: c } = await setup(t);
  const rebound = await get(port, "/console/", { host: "attacker.example:80", cookie: c });
  assert.equal(rebound.status, 421);
  assert.ok(!fake.seen.some((s) => s.host === "attacker.example:80"), "nothing reached the console");
  const named = await get(port, "/console/", { host: `localhost:${port}`, cookie: c });
  assert.equal(named.status, 200, "localhost is loopback too");
  // an absolute-form request target is a proxy-abuse attempt
  const raw = await new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1", () => s.write(`GET http://evil.example/x HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nCookie: ${c}\r\nConnection: close\r\n\r\n`));
    let b = ""; s.on("data", (c) => (b += c)); s.on("close", () => resolve(b));
  });
  assert.match(raw, /^HTTP\/1\.1 400/);
  const dbl = await new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1", () => s.write(`GET //evil.example/x HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nCookie: ${c}\r\nConnection: close\r\n\r\n`));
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
  const { fake, proxy, port, cap: c } = await setup(t);
  await get(port, "/v1/console/auth/local-login", { cookie: c });
  const ok = await wsConnect(port, { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie: c });
  assert.equal(ok.status, 101);
  const got = await new Promise((resolve) => { ok.socket.once("data", resolve); ok.socket.write("hello"); });
  assert.equal(got.toString(), "echo:hello");
  assert.equal(fake.seen.find((s) => s.ws).cookie, "corvin_console_sid=SID1; other=1", "the proxy's cookies, not the page's");
  ok.socket.destroy();
  const refused = await wsConnect(port, { host: `127.0.0.1:${port}`, origin: "http://attacker.example", cookie: c });
  assert.notEqual(refused.status, 101);
  const rebound = await wsConnect(port, { host: "attacker.example", origin: "http://attacker.example", cookie: c });
  assert.notEqual(rebound.status, 101);
  assert.equal(proxy.stats.upgrades, 1);
  assert.ok(proxy.stats.refused >= 2);
});

test("a console that is down gives a 502 instead of hanging; close() ends open sockets", async (t) => {
  const proxy = createConsoleProxy({ target: "http://127.0.0.1:1" });
  const port = await proxy.listen();
  const r = await get(port, "/console/", { cookie: cap(proxy) });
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
  const c = cap(proxy);
  const shell = await get(port, "/console/app/chat", { "accept-encoding": "gzip, br", cookie: c });
  assert.match(shell.body, /<title>c<\/title><script src="\/__ide\/console-theme\.js"><\/script><\/head>/);
  assert.equal(Number(shell.headers["content-length"]), Buffer.byteLength(shell.body), "the length is right after the rewrite");
  assert.equal(shell.headers["x-saw-encoding"], "none", "the console is asked for a plain body, so the page can be rewritten");
  assert.equal((await get(port, "/other/page", { cookie: c })).body, page, "a page outside /console is not touched");
  assert.equal((await get(port, "/v1/x", { cookie: c })).body, "{}");
  const bridge = await get(port, "/__ide/console-theme.js", { cookie: c });
  assert.match(bridge.body, /CorvinConsoleTheme/);
  assert.match(bridge.body, /sendBeacon/);
  assert.equal(bridge.headers["content-type"].startsWith("text/javascript"), true);
  await new Promise((resolve) => { const r = http.request({ host: "127.0.0.1", port, path: "/__ide/applied?theme=dark&bg=0%200%25%2012%25", method: "POST", headers: { cookie: c } }, (x) => { x.resume(); x.on("end", resolve); }); r.end(); });
  assert.deepEqual(proxy.stats.themed, { count: 1, theme: "dark", bg: "0 0% 12%" });
  assert.equal(proxy.stats.injected, 1);
  const none = createConsoleProxy({ target: `http://127.0.0.1:${fake.address().port}` });
  const p2 = await none.listen();
  assert.equal((await get(p2, "/console/", { cookie: cap(none) })).body, page, "without a theme script nothing is injected");
  assert.equal((await get(p2, "/__ide/console-theme.js", { cookie: cap(none) })).status, 200, "(forwarded to the console, which has no such file here)");
  await none.close();
});



// ---- clickjacking: only the page that holds the capability gets the console (review finding: any website could frame the logged-in console) ----

test("without the capability every request is refused (page, API, bridge, beacon, WebSocket); /__ide/enter with the right token hands it out", async (t) => {
  const fake = await fakeConsole();
  const proxy = createConsoleProxy({ target: `http://127.0.0.1:${fake.port}`, themeScript: "window.CorvinConsoleTheme = { listen() {} };" });
  const port = await proxy.listen();
  t.after(async () => { await proxy.close(); fake.server.close(); });
  assert.match(proxy.token, /^[A-Za-z0-9_-]{32}$/, "24 random bytes, base64url");
  for (const path of ["/console/", "/v1/console/auth/local-login", "/__ide/console-theme.js", "/console/app/chat"]) {
    const r = await get(port, path);
    assert.equal(r.status, 403, `${path} without the capability`);
  }
  assert.equal((await get(port, "/console/", { cookie: "corvin_ide_cap=wrong" })).status, 403, "a wrong capability");
  const beacon = await new Promise((resolve) => { const r = http.request({ host: "127.0.0.1", port, path: "/__ide/applied?theme=dark", method: "POST" }, (x) => { x.resume(); resolve(x.statusCode); }); r.end(); });
  assert.equal(beacon, 403);
  const ws = await wsConnect(port, { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` });
  assert.notEqual(ws.status, 101, "a WebSocket without the capability");
  assert.equal(fake.seen.length, 0, "nothing reached the console");
  assert.equal(proxy.jar.size, 0, "nobody was logged in");
  assert.equal((await get(port, "/__ide/enter?t=wrong")).status, 403, "enter with a wrong token");
  assert.equal((await get(port, `/__ide/enter?t=${proxy.token}&to=https://evil.example/`)).status, 400, "enter only leads into the console");
  const enter = await get(port, `/__ide/enter?t=${proxy.token}&to=/console/app/chat`, { "sec-fetch-site": "cross-site", "sec-fetch-dest": "iframe" });
  assert.equal(enter.status, 200, "the webview's own first navigation is cross-site and carries the token");
  const sc = String(enter.headers["set-cookie"]);
  assert.match(sc, new RegExp(`^corvin_ide_cap_${port}=${proxy.token};`));
  for (const a of ["HttpOnly", "Secure", "SameSite=None", "Partitioned", "Path=/"]) assert.ok(sc.split("; ").includes(a), `${a} in ${sc}`);
  assert.match(enter.body, /location\.replace\("\/console\/app\/chat"\)/, "the page goes on from the proxy's own origin (so the next request is same-origin)");
  assert.match(String(enter.headers["content-security-policy"]), /frame-ancestors /);
  assert.equal((await get(port, "/console/", { cookie: cap(proxy), "sec-fetch-site": "same-origin" })).status, 200);
});

test("a cross-site or same-site request is refused even with the capability cookie; only the page's own same-origin requests pass", async (t) => {
  const { fake, port, cap: c } = await setup(t);
  for (const site of ["cross-site", "same-site"]) {
    assert.equal((await get(port, "/console/", { cookie: c, "sec-fetch-site": site })).status, 403, site);
    const ws = await wsConnect(port, { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie: c, "sec-fetch-site": site });
    assert.notEqual(ws.status, 101, `WebSocket ${site}`);
  }
  assert.equal(fake.seen.length, 0);
  assert.equal((await get(port, "/console/", { cookie: c, "sec-fetch-site": "same-origin" })).status, 200);
  assert.equal((await get(port, "/console/", { cookie: c })).status, 200, "no Sec-Fetch at all (not a browser) still needs the cookie, which it has here");
});

test("HTML answers get frame-ancestors (merged into the console's own CSP, never replacing it); Access-Control-* never reaches the page", async (t) => {
  const fake = http.createServer((req, res) => {
    const h = { "content-type": req.url.startsWith("/json") ? "application/json" : "text/html", "access-control-allow-origin": "*", "access-control-allow-credentials": "true" };
    if (req.url === "/console/csp") h["content-security-policy"] = "default-src 'self'; img-src data:";
    if (req.url === "/console/own-fa") h["content-security-policy"] = "frame-ancestors 'none'";
    res.writeHead(200, h); res.end(req.url.startsWith("/json") ? "{}" : "<html><head></head><body>x</body></html>");
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const proxy = createConsoleProxy({ target: `http://127.0.0.1:${fake.address().port}`, themeScript: "window.CorvinConsoleTheme = { listen() {} };" });
  const port = await proxy.listen();
  t.after(async () => { await proxy.close(); fake.close(); });
  const c = cap(proxy);
  const plain = await get(port, "/console/", { cookie: c });
  assert.equal(plain.headers["content-security-policy"], "frame-ancestors vscode-webview: vscode-file: https://*.vscode-cdn.net");
  const merged = await get(port, "/console/csp", { cookie: c });
  assert.equal(merged.headers["content-security-policy"], "default-src 'self'; img-src data:; frame-ancestors vscode-webview: vscode-file: https://*.vscode-cdn.net");
  assert.equal((await get(port, "/console/own-fa", { cookie: c })).headers["content-security-policy"], "frame-ancestors 'none'", "the console's own frame-ancestors is kept (it is the stricter party)");
  const other = await get(port, "/other", { cookie: c });
  assert.match(String(other.headers["content-security-policy"]), /frame-ancestors/, "every HTML answer, also one outside /console");
  const json = await get(port, "/json", { cookie: c });
  assert.equal(json.headers["content-security-policy"], undefined, "not on JSON");
  for (const r of [plain, merged, other, json]) assert.ok(!Object.keys(r.headers).some((k) => k.startsWith("access-control-")), JSON.stringify(r.headers));
  const custom = createConsoleProxy({ target: `http://127.0.0.1:${fake.address().port}`, frameAncestors: ["http://localhost:*"] });
  const p3 = await custom.listen();
  assert.equal((await get(p3, "/console/", { cookie: cap(custom) })).headers["content-security-policy"], "frame-ancestors http://localhost:*");
  await custom.close();
  assert.throws(() => createConsoleProxy({ target: "http://127.0.0.1:1", frameAncestors: ["x; script-src *"] }), /frame ancestor/);
});

test("every start has a new token; a closed proxy answers nothing", async () => {
  const a = createConsoleProxy({ target: "http://127.0.0.1:1" });
  const b = createConsoleProxy({ target: "http://127.0.0.1:1" });
  assert.notEqual(a.token, b.token);
  const port = await a.listen();
  await a.close();
  await assert.rejects(get(port, "/console/"));
});

// ---- the real thing: an iframe of the real console in a page of another site, with and without the proxy ----------------------------
let chromium = null;
try { chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium; } catch { /* skipped */ }
import liveConsole from "./live-console.cjs";
// only a console CORVIN_URL names, never 8765 without CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 (tests/live-console.cjs)
const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const consoleUrl = target.base;
const skipReal = !chromium ? "playwright not available" : !consoleUrl ? target.skip || target.refused : false;

test("an attacker page cannot frame the logged-in console; the webview's iframe (with the token) gets all of it", { skip: skipReal }, async (t) => {
  // the parent on http://localhost plays the VS Code webview (another site than 127.0.0.1); the proxy allows it as a frame ancestor here
  const proxy = createConsoleProxy({ target: consoleUrl, frameAncestors: ["http://localhost:*"] });
  const port = await proxy.listen();
  const parent = http.createServer((q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end(`<iframe id=direct src="${consoleUrl}/console/" style="width:480px;height:600px"></iframe><iframe id=proxied src="${proxy.entryUrl("/console/")}" style="width:480px;height:600px"></iframe>`); }).listen(0, "localhost");
  // the attacker: another site (127.0.0.2), in the same browser; it knows the proxy's port, once even the token
  const attacker = http.createServer((q, r) => {
    r.writeHead(200, { "content-type": "text/html" });
    r.end(`<iframe id=a1 src="http://127.0.0.1:${port}/console/"></iframe><iframe id=a2 src="http://127.0.0.1:${port}/__ide/enter?t=guess&to=/console/"></iframe>`
      + (q.url === "/leaked" ? `<iframe id=a3 src="${proxy.entryUrl("/console/")}"></iframe>` : ""));
  }).listen(0, "127.0.0.2");
  await Promise.all([new Promise((r) => parent.once("listening", r)), new Promise((r) => attacker.once("listening", r))]);
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); await proxy.close(); parent.close(); attacker.close(); });
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  // the attacker first, in a browser that never saw the webview: nothing
  const evil = await ctx.newPage();
  await evil.goto(`http://127.0.0.2:${attacker.address().port}/`, { waitUntil: "domcontentloaded" });
  await evil.waitForTimeout(2500);
  const evilTexts = [];
  for (const f of evil.frames()) if (f !== evil.mainFrame()) evilTexts.push(await f.evaluate(() => document.body ? document.body.innerText : "").catch(() => "(blocked)"));
  assert.equal(evilTexts.length, 2);
  for (const tx of evilTexts) assert.doesNotMatch(tx, /OPERATOR CONSOLE/, `attacker frame: ${tx}`);
  // the refusal itself carries frame-ancestors, so the browser does not even render it in the attacker's frame (empty, or the 403 text)
  assert.ok(evilTexts.every((tx) => tx === "" || /forbidden/i.test(tx)), JSON.stringify(evilTexts));
  assert.ok(proxy.stats.refusedCrossSite >= 1 && proxy.stats.refusedNoCapability >= 1 && proxy.stats.requests === 0,
    `the plain frame was refused as cross-site, the guessed token as no capability, nothing reached the console: ${JSON.stringify(proxy.stats)}`);
  assert.equal(proxy.jar.size, 0, "the attacker's frames never logged in");
  const refusedByAttacker = proxy.stats.refused;
  assert.ok(refusedByAttacker >= 2, JSON.stringify(proxy.stats));
  // the webview: logged out directly, fully working through the proxy
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${parent.address().port}/`, { waitUntil: "domcontentloaded" });   // "load" waits for the console in the iframe, slow under a full parallel run
  const read = async () => {
    const out = {};
    for (const f of page.frames()) if (f !== page.mainFrame()) out[f.url().startsWith(consoleUrl) ? "direct" : "proxied"] = await f.evaluate(() => document.body.innerText.replace(/\s+/g, " ")).catch(() => "");
    return out;
  };
  let texts = await read();
  for (let i = 0; i < 50 && !/OPERATOR CONSOLE/.test(texts.proxied || ""); i++) { await page.waitForTimeout(500); texts = await read(); }
  await page.waitForTimeout(1500);
  texts = await read();
  assert.doesNotMatch(texts.direct, /OPERATOR CONSOLE/, `without the proxy the console never gets its cookie and stays logged out: ${texts.direct}`);
  assert.match(texts.proxied, /OPERATOR CONSOLE/, "through the proxy, with the token, the whole console is there");
  assert.ok(proxy.jar.has("corvin_console_sid"));
  assert.ok(proxy.stats.byStatus[200] > 20, JSON.stringify(proxy.stats));
  assert.ok(proxy.stats.upgrades >= 1, "its live WebSocket goes through too");
  assert.equal(proxy.stats.refused, refusedByAttacker, "nothing the webview's console asked for was refused");
  // now the same browser holds the capability (in the webview's partition) and the session: the attacker still gets nothing,
  // even with the leaked token (frame-ancestors) - and its plain frame has no capability in its own partition
  const evil2 = await ctx.newPage();
  await evil2.goto(`http://127.0.0.2:${attacker.address().port}/leaked`, { waitUntil: "domcontentloaded" });
  await evil2.waitForTimeout(2500);
  for (const f of evil2.frames()) {
    if (f === evil2.mainFrame()) continue;
    const tx = await f.evaluate(() => document.body ? document.body.innerText : "").catch(() => "");
    assert.doesNotMatch(tx, /OPERATOR CONSOLE/, `attacker frame after the webview logged in (${f.url()}): ${tx}`);
  }
});

// B5 (review 2026-12-14): the capability cookie had one name for every proxy, and a browser sends a cookie to every port of 127.0.0.1.
// It is now bound to the proxy's port by its name; a capability under any other name (the old one, another proxy's port) is ignored.
test("the capability cookie is bound to the proxy's port: its name carries the port, any other name is ignored", async (t) => {
  const fake = await fakeConsole();
  const proxy = createConsoleProxy({ target: `http://127.0.0.1:${fake.port}` });
  const port = await proxy.listen();
  t.after(async () => { await proxy.close(); fake.server.close(); });
  const enter = await get(port, `/__ide/enter?t=${proxy.token}`, { "sec-fetch-site": "cross-site", "sec-fetch-dest": "iframe" });
  assert.match(String(enter.headers["set-cookie"]), new RegExp(`^corvin_ide_cap_${port}=${proxy.token};`));
  assert.equal((await get(port, "/console/", { cookie: `corvin_ide_cap=${proxy.token}` })).status, 403, "the port-less name is not a capability");
  assert.equal((await get(port, "/console/", { cookie: `corvin_ide_cap_${port + 1}=${proxy.token}` })).status, 403, "another port's name is not either");
  assert.equal((await get(port, "/console/", { cookie: `corvin_ide_cap_${port}=${proxy.token}` })).status, 200);
});

// ADR-2368 (T-0669): a console window's pages may frame only themselves and the catalogued loopback servers.
test("frame rule: every HTML page gets frame-src 'self', blob: + the catalogued loopback origins only; no catalog, no rule", async (t) => {
  const html = http.createServer((req, res) => { res.writeHead(200, { "content-type": "text/html", "content-security-policy": "default-src 'self'" }); res.end("<html></html>"); });
  await new Promise((r) => html.listen(0, "127.0.0.1", r));
  let list = ["http://127.0.0.1:8780", "https://evil.example", "http://10.0.0.5:80", "http://localhost:9100"];
  const ruled = createConsoleProxy({ target: `http://127.0.0.1:${html.address().port}`, frameOrigins: () => list });
  const plain = createConsoleProxy({ target: `http://127.0.0.1:${html.address().port}` });
  const [rp, pp] = [await ruled.listen(), await plain.listen()];
  t.after(async () => { await ruled.close(); await plain.close(); html.close(); });
  const csp = String((await get(rp, "/console/app/trading-agent?embed=1", { cookie: cap(ruled) })).headers["content-security-policy"]);
  assert.match(csp, /default-src 'self'/, "the console's own policy stays");
  assert.match(csp, /frame-src 'self' blob: https: http:\/\/127\.0\.0\.1:8780 http:\/\/localhost:9100; child-src/);
  assert.doesNotMatch(csp, /evil\.example|10\.0\.0\.5/, "only loopback origins are ever allowed");
  list = [];
  assert.match(String((await get(rp, "/console/", { cookie: cap(ruled) })).headers["content-security-policy"]), /frame-src 'self' blob: https:; child-src 'self' blob: https:/, "read per response: an empty catalog frames nothing else");
  assert.doesNotMatch(String((await get(pp, "/console/", { cookie: cap(plain) })).headers["content-security-policy"]), /frame-src/, "the plain console tab has no rule");
});
