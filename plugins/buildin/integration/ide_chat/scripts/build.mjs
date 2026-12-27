// Assembles the shared webview and client into both IDE packages.
// Run from the plugin root: node scripts/build.mjs
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const write = (p, s) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), s); };
const copy = (a, b) => { mkdirSync(dirname(join(root, b)), { recursive: true }); copyFileSync(join(root, a), join(root, b)); };

const parts = {
  CHAT_CSS: read("shared/webview/chat.css"),
  SYNTAX_JS: read("shared/webview/syntax.js"),
  MARKDOWN_JS: read("shared/webview/markdown.js"),
  CHAT_JS: read("shared/webview/chat.js"),
  SLASH_JS: read("shared/webview/slash.js"),
  RICH_JS: read("shared/webview/rich.js"),
  // the sketch surface and its own format corvin.drawing v1 (CONCEPT-0150, T-0651)
  DRAWING_FORMAT_JS: read("shared/webview/drawing-format.js"),
  DRAWING_CANVAS_JS: read("shared/webview/drawing-canvas.js"),
  // Corvin plugins' own IDE windows (CONCEPT-0152, ADR-2365): the spec renderer and the page of one window
  SURFACE_SPEC_JS: read("shared/webview/surface-spec.js"),
  SURFACE_WINDOW_JS: read("shared/webview/surface-window.js"),
  // the side chat page (CONCEPT-0150, T-0654; plugin ADR-0021)
  SIDE_CHAT_JS: read("shared/webview/side-chat.js"),
  // the canvas panel (ADR-2371/CONCEPT-0154 backend; CONCEPT-0171 side-chat wiring): multi-canvas, layers, agent collaboration
  CANVAS_PANEL_JS: read("../../media/canvas_studio/src/canvas-panel.js"), // the canvas_studio plugin owns the paint program
  ONBOARD_JS: read("shared/webview/onboard.js"),
  ONBOARD_MODEL_JS: read("shared/webview/onboard-model.js"),
  GRAPH_LAYOUT_JS: read("shared/webview/graph-layout.js"),
  // the reference grammar (ADR-2351): one file for the webview of both IDEs and, copied below, for the VS Code host's require
  KB_REFS_JS: read("shared/webview/kb-refs.js"),
  WORKBENCH_JS: read("shared/webview/workbench.js"),
  // the CorvinTV tab (CONCEPT-0147), mounted by workbench.js
  CORVINTV_JS: read("shared/webview/corvintv.js"),
  CORVINTV_CSS: read("shared/webview/corvintv.css"),
  // the cost-and-efficiency chip model (console /efficiency, ADR-2324): pure, shared by both IDEs
  COST_CHIP_JS: read("shared/webview/cost-chip.js"),
  // the Decision panel (plugin ADR-0017): one dockable view, independent of the chat
  DECISION_JS: read("shared/webview/decision.js"),
};
for (const [k, v] of Object.entries(parts)) {
  if (/<\/(script|style)/i.test(v)) throw new Error(`${k} must not contain a closing script/style tag`);
  if (v.includes("{{")) throw new Error(`${k} must not contain a template placeholder`);
}
// The task views (Board, Table, Timeline, Graph, Team, Activity) are one file each: tv-<name>.js registers itself with TaskViews (tv-0-common.js
// comes first) and tv-<name>.css holds its styles. Each is its own <script>, so a mistake in one view cannot stop another from loading. (The
// "tv-" prefix predates CONCEPT-0147's CorvinTV video tab; that tab is a separate feature, corvintv.js, not part of this glob.)
const tvFiles = readdirSync(join(root, "shared/webview")).filter((f) => /^tv-.+\.(js|css)$/.test(f)).sort();
const tvJs = tvFiles.filter((f) => f.endsWith(".js"));
const tvCss = tvFiles.filter((f) => f.endsWith(".css"));
for (const f of tvFiles) {
  const v = read(`shared/webview/${f}`);
  if (/<\/(script|style)/i.test(v)) throw new Error(`${f} must not contain a closing script/style tag`);
  if (v.includes("{{")) throw new Error(`${f} must not contain a template placeholder`);
}
parts.TV_CSS = tvCss.map((f) => read(`shared/webview/${f}`)).join("\n");
parts.TV_SCRIPTS = tvJs.map((f) => `<script nonce="{{NONCE}}">${read(`shared/webview/${f}`)}</script>`).join("\n");
let html = read("shared/webview/chat.html.tpl");      // kept as .html.tpl: see the side chat below (the chat.html trap)
for (const [k, v] of Object.entries(parts)) html = html.split(`{{${k}}}`).join(v);
const left = [...html.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).filter((k) => k !== "NONCE" && k !== "THEME_CSS");
if (left.length) throw new Error(`Unfilled placeholders: ${left.join(", ")}`);

write("vscode/media/chat.html", html);
write("jetbrains/src/main/resources/webview/chat.html", html);

// The Decision panel (plugin ADR-0017): its own small bundle, assembled from the same shared parts - VS Code only for now.
let decisionHtml = read("shared/webview/adr-panel.html");
for (const [k, v] of Object.entries(parts)) decisionHtml = decisionHtml.split(`{{${k}}}`).join(v);
const decisionLeft = [...decisionHtml.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).filter((k) => k !== "NONCE");
if (decisionLeft.length) throw new Error(`adr-panel.html: unfilled placeholders: ${decisionLeft.join(", ")}`);
write("vscode/media/decision.html", decisionHtml);

// One Corvin plugin window (CONCEPT-0152): a page the generic host (vscode/src/surfaceHost.js) fills - VS Code only for now.
// The template is kept as .html.tpl: a new .html file in the work tree was removed seconds after it was written (the chat.html trap).
let surfaceHtml = read("shared/webview/surface-window.html.tpl");
for (const [k, v] of Object.entries(parts)) surfaceHtml = surfaceHtml.split(`{{${k}}}`).join(v);
const surfaceLeft = [...surfaceHtml.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).filter((k) => k !== "NONCE");
if (surfaceLeft.length) throw new Error(`surface-window.html: unfilled placeholders: ${surfaceLeft.join(", ")}`);
write("vscode/media/surface.html", surfaceHtml);

// The side chat (CONCEPT-0150, T-0654): its own small page, not a second copy of the main chat page - VS Code only for now. A .tpl for the same reason.
let sideHtml = read("shared/webview/side-chat.html.tpl");
for (const [k, v] of Object.entries(parts)) sideHtml = sideHtml.split(`{{${k}}}`).join(v);
const sideLeft = [...sideHtml.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).filter((k) => k !== "NONCE");
if (sideLeft.length) throw new Error(`side-chat.html: unfilled placeholders: ${sideLeft.join(", ")}`);
write("vscode/media/sideChat.html", sideHtml);
// The settings window (ADR-2368: one menu) - also kept as .html.tpl (the chat.html trap: a media/*.html edited in place vanished).
write("vscode/media/settings.html", read("shared/webview/settings.html.tpl"));
copy("shared/client/corvin-client.mjs", "vscode/lib/corvin-client.mjs");
copy("shared/client/setup.mjs", "vscode/lib/setup.mjs");
copy("shared/client/lang-detect.mjs", "vscode/lib/lang-detect.mjs");
// the host checks a drawing Corvin wants to load into a sketch BEFORE it asks the person (ADR-2367, surface.tool load)
copy("shared/webview/drawing-format.js", "vscode/lib/drawing-format.js");
copy("shared/client/voice-check.mjs", "vscode/lib/voice-check.mjs");
copy("shared/client/console-ready.mjs", "vscode/lib/console-ready.mjs");
copy("shared/client/diffmodel.mjs", "vscode/lib/diffmodel.mjs");
copy("shared/webview/kb-refs.js", "vscode/lib/kb-refs.js");
copy("shared/nav/kb-walk.cjs", "vscode/lib/kb-walk.js");
copy("shared/nav/walk-skip.json", "vscode/lib/kb-walk-skip.json");
copy("shared/nav/walk-skip.json", "jetbrains/src/main/resources/kbnav/walk-skip.json");
copy("shared/client/console-theme.cjs", "vscode/media/console-theme.js");
copy("shared/client/console-control.cjs", "vscode/media/console-control.js");      // ADR-2370: element control in console windows
copy("shared/client/console-theme.cjs", "jetbrains/src/main/resources/webview/console-theme.js");
copy("shared/icon/corvinos-chat-mono.svg", "vscode/media/activity.svg");

const color = read("shared/icon/corvinos-chat.svg");
const pluginIcon = color.replace('width="128" height="128"', 'width="40" height="40"');
write("jetbrains/src/main/resources/META-INF/pluginIcon.svg", pluginIcon);
write("jetbrains/src/main/resources/META-INF/pluginIcon_dark.svg", pluginIcon);
const mono = read("shared/icon/corvinos-chat-mono.svg").replace('width="24" height="24"', 'width="16" height="16"');
write("jetbrains/src/main/resources/icons/toolWindow.svg", mono.replaceAll("currentColor", "#6C707E"));
write("jetbrains/src/main/resources/icons/toolWindow_dark.svg", mono.replaceAll("currentColor", "#CED0D6"));
// the CorvinOS Console tool window: the same prompt mark inside a window frame, so the two stripe buttons can be told apart
const consoleMono = read("shared/icon/corvinos-console-mono.svg").replace('width="24" height="24"', 'width="16" height="16"');
write("jetbrains/src/main/resources/icons/consoleToolWindow.svg", consoleMono.replaceAll("currentColor", "#6C707E"));
write("jetbrains/src/main/resources/icons/consoleToolWindow_dark.svg", consoleMono.replaceAll("currentColor", "#CED0D6"));
console.log("build: webview, client and icons written for vscode/ and jetbrains/");
