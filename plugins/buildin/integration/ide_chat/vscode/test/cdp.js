// Screenshots and real clicks in the running test VS Code, over the Chrome DevTools Protocol: run.js starts VS Code with
// --remote-debugging-port=$CORVIN_E2E_CDP_PORT, and a suite connects Playwright (PLAYWRIGHT_DIR names a directory whose node_modules has it)
// to that port. The workbench window is one page; every webview (chat, side chat, plugin windows) is a frame inside it, so a screenshot
// shows what a person would see, and a click on a webview button goes through the real page, not through the host's message handler.
"use strict";
const path = require("path");
const fs = require("fs");
const { createRequire } = require("module");

let page = null;

async function workbench() {
  if (page) return page;
  const port = process.env.CORVIN_E2E_CDP_PORT;
  if (!port || !process.env.PLAYWRIGHT_DIR) throw new Error("CORVIN_E2E_CDP_PORT and PLAYWRIGHT_DIR are needed for screenshots");
  const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_DIR, "node_modules", "x.js"))("playwright");
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  for (let i = 0; i < 50 && !page; i++) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (/workbench/.test(p.url())) page = p;
    if (!page) await new Promise((r) => setTimeout(r, 200));
  }
  if (!page) throw new Error("no workbench page over CDP");
  return page;
}

/** A PNG of the whole VS Code window into $CORVIN_E2E_SHOT_DIR/<name>. Returns the path. */
async function shot(name) {
  const p = await workbench();
  const dir = process.env.CORVIN_E2E_SHOT_DIR;
  if (!dir) throw new Error("CORVIN_E2E_SHOT_DIR is not set");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  await new Promise((r) => setTimeout(r, 600));        // let the webviews paint
  await p.screenshot({ path: file });
  console.log(`[cdp] screenshot ${file}`);
  return file;
}

/** The (nested) webview frame that contains `selector`, waiting up to `ms`. */
async function frameWith(selector, ms = 20000) {
  const p = await workbench();
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    for (const f of p.frames()) {
      try { if (await f.$(selector)) return f; } catch { /* a frame that went away */ }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no frame with ${selector}`);
}

/**
 * Runs `fn` (a function, serialised) inside the content document of every webview whose document matches `selector`, and returns the
 * results. A webview is an out-of-process frame Playwright does not reach over this connection, so this talks to each webview target
 * directly (/json/list + Runtime.evaluate); its content sits in the same-origin inner frame `#active-frame`. `fn(doc, arg)` may be async.
 */
async function inWebviews(selector, fn, arg) {
  const port = process.env.CORVIN_E2E_CDP_PORT;
  const WS = require(path.join(__dirname, "..", "..", "node_modules", "ws"));
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const out = [];
  for (const t of list) {
    if (!/^vscode-webview:/.test(t.url || "") || !t.webSocketDebuggerUrl) continue;
    const expr = `(() => { if (typeof document === "undefined") return { skip: true }; const f = document.querySelector('iframe#active-frame'); const d = f && f.contentDocument;
      if (!d || !d.querySelector(${JSON.stringify(selector)})) return { skip: true };
      const v = (${fn.toString()})(d, ${JSON.stringify(arg ?? null)});
      return v && typeof v.then === "function" ? v.then((x) => ({ value: x })) : { value: v }; })()`;
    const res = await new Promise((resolve) => {
      const ws = new WS(t.webSocketDebuggerUrl, { perMessageDeflate: false });
      const done = (v) => { try { ws.close(); } catch { /* closed */ } resolve(v); };
      ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: expr, awaitPromise: true, returnByValue: true } })));
      ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.id === 1) done(m.result?.result?.value ?? { value: { error: String(m.result?.exceptionDetails?.exception?.description || m.result?.exceptionDetails?.text || JSON.stringify(m).slice(0, 300)) } }); });
      ws.on("error", () => done({ skip: true }));
      setTimeout(() => done({ skip: true }), 8000);
    });
    if (res && !res.skip) out.push(res.value ?? res);
  }
  return out;
}

/** Waits until some webview's document matches `selector`, then runs `fn` there (see inWebviews); returns the first result. */
async function inWebview(selector, fn, arg, ms = 20000) {
  const t0 = Date.now();
  for (;;) {
    const r = await inWebviews(selector, fn, arg);
    if (r.length) return r[0];
    if (Date.now() - t0 > ms) throw new Error(`no webview with ${selector}`);
    await new Promise((res) => setTimeout(res, 400));
  }
}

/** Every VS Code window page over CDP: the main workbench and each window an editor was moved into ("Move Editor into New Window"). */
async function windows() {
  const p = await workbench();
  // a window an editor was moved into is an about:blank page the main window fills (VS Code's auxiliary windows)
  return p.context().pages().filter((x) => /^vscode-file:|^about:blank/.test(x.url()));
}

module.exports = { workbench, shot, frameWith, inWebviews, inWebview, windows };
