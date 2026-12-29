// The "Import surface..." flow through VS Code's own UI, in a normal (not test-mode) VS Code: VS Code refuses modal dialogs while it runs
// an extension test, so this one starts the editor with this extension in development mode and drives it like a person over the DevTools
// protocol - command palette "CorvinOS: Import surface...", the file picker (VS Code's simple dialog: a path is typed), the preview
// dialog "Install this Corvin window?" and its "Install" button. It saves a screenshot of the dialog and checks the window was installed.
//
// Usage: CORVIN_URL=... [CORVIN_E2E_ALLOW_LIVE_CONSOLE=1] PLAYWRIGHT_DIR=... VSCODE_BIN=... CORVIN_E2E_SHOT_DIR=... node test/ui-import-dialog.mjs
// It imports a copy of the shipped sketch window under its own id (e2e-sketch-dialog) and uninstalls it again; the empty chat the
// extension's first connect creates is removed as well. Exit 0 = the dialog was shown, "Install" installed the window.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const target = require(path.join(here, "..", "..", "tests", "live-console.cjs")).liveConsoleTarget();
if (!target.base) { console.error(`[ui-import] ${target.refused || target.skip}`); process.exit(target.refused ? 2 : 0); }
const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_DIR, "node_modules", "x.js"))("playwright");
const { CorvinClient } = await import(path.join(here, "..", "..", "shared", "client", "corvin-client.mjs"));

const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v);
const shipped = JSON.parse(fs.readFileSync(path.join(here, "..", "..", "..", "sketch_window", "sketch_window.corvin-surface.json"), "utf8"));
const doc = { ...shipped, surface: { ...shipped.surface, id: "e2e-sketch-dialog" } };
delete doc.integrity;
doc.integrity = { sha256: createHash("sha256").update(canonical(Object.fromEntries(Object.entries(doc).filter(([k]) => k !== "integrity"))), "utf8").digest("hex") };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "corvin-ui-import-"));
const file = path.join(tmp, "sketch-an-idea.corvin-surface.json");
fs.writeFileSync(file, JSON.stringify(doc, null, 2));
fs.mkdirSync(path.join(tmp, "user", "User"), { recursive: true });
fs.writeFileSync(path.join(tmp, "user", "User", "settings.json"), JSON.stringify({
  "corvinos.consoleUrl": target.base, "window.dialogStyle": "custom", "files.simpleDialog.enable": true,
  "workbench.startupEditor": "none", "security.workspace.trust.enabled": false,
}));

const probe = new CorvinClient({ baseUrl: target.base });
await probe.login();
const before = new Set((await probe.listSessions({ includeSide: true })).map((s) => s.sid));
const port = Number(process.env.CORVIN_E2E_CDP_PORT || 9341);
const args = ["--extensionDevelopmentPath", path.join(here, ".."), "--user-data-dir", path.join(tmp, "user"), "--extensions-dir", path.join(tmp, "ext"),
  "--disable-extensions", "--skip-welcome", "--skip-release-notes", "--disable-gpu", "--new-window", `--remote-debugging-port=${port}`];
if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && process.platform === "linux") args.push("--ozone-platform=headless");
const code = spawn(process.env.VSCODE_BIN || "code", args, { stdio: "ignore", env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let exit = 1;
let browser;
try {
  let page = null;
  for (let i = 0; i < 120 && !page; i++) {
    try {
      browser ??= await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      for (const c of browser.contexts()) for (const p of c.pages()) if (/workbench/.test(p.url())) page = p;
    } catch { /* not up yet */ }
    if (!page) await sleep(500);
  }
  if (!page) throw new Error("no VS Code window over CDP");
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.locator(".monaco-workbench").waitFor({ timeout: 60000 });
  await sleep(6000);                                    // the extension activates on startup and logs in to the console
  // the command palette, as a person opens it
  await page.keyboard.press("F1");
  await page.locator(".quick-input-widget input").waitFor({ timeout: 15000 });
  await page.keyboard.type("CorvinOS: Import surface");
  await sleep(800);
  await page.keyboard.press("Enter");
  // VS Code's simple file dialog: the path is typed into its box
  const box = page.locator(".quick-input-widget input");
  await box.waitFor({ timeout: 15000 });
  await sleep(800);
  await box.fill(file);
  await sleep(600);
  await page.keyboard.press("Enter");
  const dialog = page.locator(".monaco-dialog-box");
  await dialog.waitFor({ timeout: 30000 });
  const text = await dialog.innerText();
  if (!/Install this Corvin window\?/.test(text) || !/sha256/.test(text)) throw new Error(`unexpected dialog: ${text.slice(0, 300)}`);
  await sleep(500);
  const dir = process.env.CORVIN_E2E_SHOT_DIR;
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, "corvin-import-surface-preview-dialog.png") });
    console.log(`[ui-import] screenshot ${path.join(dir, "corvin-import-surface-preview-dialog.png")}`);
  }
  await dialog.getByRole("button", { name: "Install" }).click();
  let installed = false;
  for (let i = 0; i < 40 && !installed; i++) {
    installed = ((await probe.ideSurfaces()).surfaces || []).some((s) => s.plugin_id === "surface-e2e-sketch-dialog");
    if (!installed) await sleep(500);
  }
  if (!installed) throw new Error("Install did not install the window");
  await sleep(2500);
  if (dir) await page.screenshot({ path: path.join(dir, "corvin-import-surface-installed-window.png") });
  console.log("[ui-import] the preview dialog was shown; Install installed surface-e2e-sketch-dialog");
  exit = 0;
} catch (e) {
  console.error(`[ui-import] FAILED: ${e.message}`);
  if (browser && process.env.CORVIN_E2E_SHOT_DIR) {
    for (const c of browser.contexts()) for (const p of c.pages()) if (/workbench/.test(p.url())) await p.screenshot({ path: path.join(process.env.CORVIN_E2E_SHOT_DIR, "debug-ui-import.png") }).catch(() => {});
  }
} finally {
  try { await browser?.close(); } catch { /* gone */ }
  code.kill("SIGTERM");
  await sleep(1500);
  await probe._request("POST", "/v1/console/plugins/surface-e2e-sketch-dialog/disable").catch(() => {});
  await probe._request("DELETE", "/v1/console/plugins/surface-e2e-sketch-dialog").catch(() => {});
  for (const s of (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid) && (x.turn_count ?? 0) === 0)) {
    await probe.deleteSession(s.sid).catch(() => {});
  }
  const left = ((await probe.ideSurfaces()).surfaces || []).filter((s) => s.plugin_id.startsWith("surface-e2e-"));
  const chats = (await probe.listSessions({ includeSide: true })).filter((x) => !before.has(x.sid));
  console.log(`[ui-import] cleanup: ${left.length} e2e window(s), ${chats.length} new chat(s) left`);
  if (left.length || chats.length) exit = 1;
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(exit);
