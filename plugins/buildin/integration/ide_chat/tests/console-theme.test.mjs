// The console in the IDE's colours (plugin ADR-0008): the colour mapping on its own, and the real console taking the colours through the proxy.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const T = require(join(root, "shared/client/console-theme.cjs"));
const { createConsoleProxy } = require(join(root, "vscode/src/console-proxy.js"));
const themeSrc = readFileSync(join(root, "shared/client/console-theme.cjs"), "utf8");

// the colours real IDE themes give (VS Code Dark+, Light+, High Contrast; JetBrains New UI dark and light)
const IDE = {
  vscodeDark: { background: "#1e1e1e", foreground: "#cccccc", muted: "#9d9d9d", border: "#80808059", accent: "#0e639c", accentForeground: "#ffffff", error: "#f48771", input: "#3c3c3c" },
  vscodeLight: { background: "#ffffff", foreground: "#3b3b3b", muted: "#717171", border: "#e5e5e5", accent: "#005fb8", accentForeground: "#ffffff", error: "#a1260d", input: "#ffffff" },
  highContrast: { background: "#000000", foreground: "#ffffff", muted: "#ffffff", border: "#6fc3df", accent: "#000000", accentForeground: "#ffffff", error: "#f48771", input: "#000000" },
  jetbrainsDark: { background: "#2b2d30", foreground: "#dfe1e5", muted: "#868a91", border: "#393b40", accent: "#3574f0", accentForeground: "#ffffff", error: "#f75464", input: "#2b2d30" },
  jetbrainsLight: { background: "#f7f8fa", foreground: "#000000", muted: "#6c707e", border: "#ebecf0", accent: "#3574f0", accentForeground: "#ffffff", error: "#db5860", input: "#ffffff" },
};
const rgbOf = (triple) => {
  const [h, s, l] = triple.split(" ").map((x, i) => (i === 0 ? +x : +x.replace("%", "") / 100));
  const a = s * Math.min(l, 1 - l);
  const f = (n) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return { r: f(0), g: f(8), b: f(4), a: 1 };
};

test("colours parse (hex short and long, with alpha, rgb and rgba) and garbage is refused", () => {
  assert.deepEqual(T.parseColor("#fff"), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(T.parseColor("#1e1e1e"), { r: 30, g: 30, b: 30, a: 1 });
  assert.equal(Math.round(T.parseColor("#80808059").a * 100), 35);
  assert.deepEqual(T.parseColor("rgb(30, 30, 30)"), { r: 30, g: 30, b: 30, a: 1 });
  assert.equal(T.parseColor("rgba(0,0,0,0.5)").a, 0.5);
  for (const bad of ["", "red", "#12", "#12345", "nonsense", null, undefined, 5, "var(--x)"]) assert.equal(T.parseColor(bad), null, String(bad));
});

test("every IDE theme maps to a readable console: text on background, text on cards, accent text on the accent, muted text", () => {
  for (const [name, ide] of Object.entries(IDE)) {
    const r = T.consoleTokens(ide);
    assert.ok(r, name);
    assert.equal(r.theme, name.toLowerCase().includes("light") ? "light" : "dark", `${name}: light or dark follows the background`);
    const c = (k) => rgbOf(r.tokens[`--${k}`]);
    assert.ok(T.contrast(c("foreground"), c("background")) >= 4.5, `${name}: foreground on background ${T.contrast(c("foreground"), c("background")).toFixed(1)}`);
    assert.ok(T.contrast(c("card-foreground"), c("card")) >= 4.5, `${name}: text on a card`);
    assert.ok(T.contrast(c("primary-foreground"), c("primary")) >= 3, `${name}: text on the accent ${T.contrast(c("primary-foreground"), c("primary")).toFixed(1)}`);
    assert.ok(T.contrast(c("muted-foreground"), c("background")) >= 3, `${name}: muted text`);
    assert.ok(T.contrast(c("destructive-foreground"), c("destructive")) >= 3, `${name}: text on an error`);
    for (const k of ["background", "foreground", "card", "popover", "muted", "border", "input", "ring", "primary", "secondary", "accent", "destructive"]) assert.match(r.tokens[`--${k}`], /^\d{1,3}(?:\.\d)? \d{1,3}(?:\.\d)?% \d{1,3}(?:\.\d)?%$/, `${name} --${k}`);
    assert.ok(!Object.keys(r.tokens).some((k) => k.startsWith("--viz-")), "data colours are never touched");
  }
});

test("a translucent border is flattened over the background; missing colours are derived; an unreadable background gives nothing", () => {
  const r = T.consoleTokens({ background: "#1e1e1e", foreground: "#cccccc", border: "#ffffff80" });
  assert.ok(rgbOf(r.tokens["--border"]).r > 100, "white at 50% over dark is a mid grey, not white and not black");
  const only = T.consoleTokens({ background: "#ffffff" });
  assert.equal(only.theme, "light");
  assert.ok(T.contrast(rgbOf(only.tokens["--foreground"]), rgbOf(only.tokens["--background"])) >= 7, "a missing foreground is black on light");
  assert.equal(T.consoleTokens({ background: "var(--x)" }), null);
  assert.equal(T.consoleTokens(null), null);
});

test("apply() sets data-theme and the tokens on <html> and leaves everything else alone", () => {
  const set = {}; const attrs = {};
  const doc = { documentElement: { setAttribute: (k, v) => { attrs[k] = v; }, style: { setProperty: (k, v) => { set[k] = v; }, colorScheme: "" } } };
  assert.equal(T.apply(doc, IDE.vscodeLight), true);
  assert.equal(attrs["data-theme"], "light");
  assert.ok(set["--background"] && set["--accent"] && !Object.keys(set).some((k) => k.startsWith("--viz")));
  assert.equal(T.apply(doc, { background: "nope" }), false);
});

// ---- the real console through the proxy: the bridge is injected and the colours arrive ---------------------------------------------------
let chromium = null;
try { chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium; } catch { /* skipped */ }
import liveConsole from "./live-console.cjs";
// only a console CORVIN_URL names, never 8765 without CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 (tests/live-console.cjs)
const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const consoleUrl = target.base;
const skipReal = !chromium ? "playwright not available" : !consoleUrl ? target.skip || target.refused : false;

test("the real console follows the IDE: dark, light, high contrast and a change while it is open", { skip: skipReal }, async (t) => {
  // the parent (http://localhost) plays the editor tab's webview page: it is allowed as a frame ancestor and enters with the proxy's token
  const proxy = createConsoleProxy({ target: consoleUrl, themeScript: themeSrc, frameAncestors: ["http://localhost:*"] });
  await proxy.listen();
  // the parent plays the editor tab's webview page: it answers the console's request for colours and can switch theme
  const parent = http.createServer((q, r) => {
    r.writeHead(200, { "content-type": "text/html" });
    r.end(`<iframe id=c src="${proxy.entryUrl("/console/")}" style="width:900px;height:640px"></iframe><script>
      window.ide = ${JSON.stringify(IDE.vscodeDark)};
      const f = document.getElementById("c");
      const send = () => f.contentWindow && f.contentWindow.postMessage({ type: "corvin-ide-colors", colors: window.ide }, "*");
      window.addEventListener("message", (e) => { if (e.source === f.contentWindow && e.data && e.data.type === "corvin-ide-colors-request") send(); });
      window.setIde = (c) => { window.ide = c; send(); };</script>`);
  }).listen(0, "localhost");
  await new Promise((r) => parent.once("listening", r));
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); await proxy.close(); parent.close(); });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await page.goto(`http://localhost:${parent.address().port}/`, { waitUntil: "domcontentloaded" });   // "load" waits for the console in the iframe, slow under a full parallel run
  const frame = () => page.frames().find((f) => f !== page.mainFrame());
  const bodyBg = () => frame().evaluate(() => getComputedStyle(document.body).backgroundColor);
  const state = () => frame().evaluate(() => ({ theme: document.documentElement.getAttribute("data-theme"), ide: document.documentElement.getAttribute("data-ide-theme"), bg: getComputedStyle(document.documentElement).getPropertyValue("--background").trim() }));
  const expectBg = (ide) => { const c = T.parseColor(ide.background); return `rgb(${c.r}, ${c.g}, ${c.b})`; };
  const until = async (pred, what) => { for (let i = 0; i < 60; i++) { if (await pred()) return; await page.waitForTimeout(500); } assert.fail(`timeout: ${what}`); };
  await until(async () => (await state().catch(() => ({}))).ide === "1", "the console to take the IDE colours");
  assert.ok(proxy.stats.injected >= 1, "the bridge was injected into the console's HTML");
  await until(async () => (await bodyBg()) === expectBg(IDE.vscodeDark), `body background ${expectBg(IDE.vscodeDark)}`);
  assert.equal((await state()).theme, "dark");
  for (const name of ["vscodeLight", "highContrast", "jetbrainsDark", "jetbrainsLight", "vscodeDark"]) {
    await page.evaluate((c) => window.setIde(c), IDE[name]);
    await until(async () => (await bodyBg()) === expectBg(IDE[name]), `${name}: the console's background follows`);
    assert.equal((await state()).theme, T.consoleTokens(IDE[name]).theme, name);
  }
  await page.screenshot({ path: "/tmp/tv-shots/console-ide-dark.png" });
  await page.evaluate((c) => window.setIde(c), IDE.vscodeLight);
  await page.waitForTimeout(800);
  await page.screenshot({ path: "/tmp/tv-shots/console-ide-light.png" });
});
