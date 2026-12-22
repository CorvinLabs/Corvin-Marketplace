<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-{{NONCE}}'; script-src 'nonce-{{NONCE}}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CorvinOS Settings</title>
<style nonce="{{NONCE}}">/*
 * The CorvinOS Settings panel. Layout follows VS Code's own Settings editor: a search box up top, a category tree on the
 * left, a scrollable list of structured setting rows on the right. Colours come only from the host IDE's theme variables -
 * same palette as decision.html / voiceSummary.html, so this view never looks out of place next to the native editor.
 */
:root {
  --bg: var(--vscode-editor-background, #1e1f22);
  --sidebar-bg: var(--vscode-sideBar-background, #181a1c);
  --fg: var(--vscode-foreground, #dfe1e5);
  --muted: var(--vscode-descriptionForeground, #9da0a8);
  --border: var(--vscode-panel-border, var(--vscode-widget-border, #393b40));
  --input-bg: var(--vscode-input-background, #2b2d30);
  --input-fg: var(--vscode-input-foreground, #dfe1e5);
  --input-border: var(--vscode-input-border, var(--border));
  --btn-bg: var(--vscode-button-background, var(--vscode-focusBorder, #3574f0));
  --btn-fg: var(--vscode-button-foreground, #ffffff);
  --btn2-bg: var(--vscode-button-secondaryBackground, color-mix(in srgb, var(--fg) 12%, var(--bg)));
  --btn2-fg: var(--vscode-button-secondaryForeground, var(--fg));
  --code-bg: var(--vscode-textCodeBlock-background, color-mix(in srgb, var(--fg) 8%, var(--bg)));
  --link: var(--vscode-textLink-foreground, #548af7);
  --warn: var(--vscode-editorWarning-foreground, #cca700);
  --font: var(--vscode-font-family, system-ui, sans-serif);
  --mono: var(--vscode-editor-font-family, "JetBrains Mono", monospace);
  --size: var(--vscode-font-size, 13px);
  --accent: var(--btn-bg);
  --surface: color-mix(in srgb, var(--fg) 5%, var(--bg));
  --surface-2: color-mix(in srgb, var(--fg) 9%, var(--bg));
  --list-active: var(--vscode-list-activeSelectionBackground, color-mix(in srgb, var(--accent) 28%, var(--bg)));
  --list-hover: var(--vscode-list-hoverBackground, color-mix(in srgb, var(--fg) 6%, var(--bg)));
}
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  font-family: var(--font); font-size: var(--size); color: var(--fg); background: var(--bg);
  display: flex; flex-direction: column; height: 100vh; overflow: hidden;
}
.topbar {
  display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-bottom: 1px solid var(--border);
  background: var(--bg); flex: 0 0 auto;
}
.topbar h1 { font-size: 14px; font-weight: 600; margin: 0; white-space: nowrap; }
.search-wrap { position: relative; flex: 1 1 auto; max-width: 460px; }
.search-wrap input {
  width: 100%; padding: 6px 10px 6px 28px; border-radius: 4px; border: 1px solid var(--input-border);
  background: var(--input-bg); color: var(--input-fg); font-family: inherit; font-size: inherit;
}
.search-wrap input:focus { outline: 1px solid var(--accent); outline-offset: -1px; }
.search-wrap .icon { position: absolute; left: 8px; top: 50%; transform: translateY(-50%); color: var(--muted); font-size: 12px; pointer-events: none; }
.spacer { flex: 1 1 auto; }
.linkbtn {
  background: none; border: none; color: var(--link); cursor: pointer; font-size: 12px; padding: 4px 6px; white-space: nowrap;
}
.linkbtn:hover { text-decoration: underline; }
.body { flex: 1 1 auto; display: flex; min-height: 0; }
nav.cats {
  width: 220px; flex: 0 0 auto; background: var(--sidebar-bg); border-right: 1px solid var(--border);
  overflow-y: auto; padding: 8px 0;
}
nav.cats button {
  display: flex; justify-content: space-between; align-items: center; width: 100%; text-align: left; background: none;
  border: none; color: var(--fg); font-family: inherit; font-size: 12.5px; padding: 6px 14px; cursor: pointer; border-radius: 0;
}
nav.cats button:hover { background: var(--list-hover); }
nav.cats button.active { background: var(--list-active); font-weight: 600; }
nav.cats button .count { color: var(--muted); font-size: 11px; }
nav.cats .empty { padding: 10px 14px; color: var(--muted); font-size: 12px; }
/* ADR-2368: one settings menu - Editor (this extension's settings), CorvinOS and Plugins (the console's own pages, opened as windows) */
nav.cats .root { padding: 10px 14px 4px; font-size: 10.5px; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); font-weight: 600; }
nav.cats button.console-link .count { font-size: 10.5px; }
section.console-area p { color: var(--muted); font-size: 12px; margin: 4px 0 10px; }
section.console-area .links { display: flex; flex-wrap: wrap; gap: 8px; }
section.console-area button { font-family: inherit; font-size: 12.5px; padding: 6px 12px; cursor: pointer; border: 1px solid var(--border); background: var(--sidebar-bg); color: var(--fg); border-radius: 4px; }
section.console-area button:hover { background: var(--list-hover); }
main.content { flex: 1 1 auto; overflow-y: auto; padding: 18px 28px 60px; }
main.content section { margin-bottom: 30px; scroll-margin-top: 8px; }
main.content section.off-page { display: none; }
main.content .sec-desc { color: var(--muted); font-size: 12px; margin: -6px 0 14px; }
.links .hidden { display: none; }
main.content section h2 {
  font-size: 15px; font-weight: 700; margin: 0 0 4px; padding-bottom: 8px; border-bottom: 1px solid var(--border);
}
.row { padding: 14px 0; border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent); }
.row:last-child { border-bottom: none; }
.row-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.row-title { font-weight: 600; font-size: 13px; }
.row-id { font-family: var(--mono); font-size: 11px; color: var(--muted); margin-top: 2px; }
.row-scope { font-size: 10px; color: var(--muted); border: 1px solid var(--border); border-radius: 3px; padding: 0 4px; margin-left: 6px; vertical-align: 1px; }
.reset-btn {
  background: none; border: 1px solid var(--border); color: var(--muted); border-radius: 3px; font-size: 11px;
  padding: 2px 7px; cursor: pointer; white-space: nowrap; flex: 0 0 auto;
}
.reset-btn:hover { color: var(--fg); border-color: var(--fg); }
.row-desc { color: var(--muted); font-size: 12.5px; margin: 6px 0 10px; line-height: 1.45; }
.row-desc code, .row-id code { background: var(--code-bg); border-radius: 3px; padding: 0 4px; font-family: var(--mono); color: var(--fg); }
.row-desc a { color: var(--link); }
.row-warn {
  background: color-mix(in srgb, var(--warn) 14%, var(--bg)); border: 1px solid color-mix(in srgb, var(--warn) 45%, var(--bg));
  color: var(--fg); border-radius: 4px; padding: 6px 10px; font-size: 12px; margin: 6px 0 10px;
}
.row-control { display: flex; align-items: center; gap: 10px; }
.row-control input[type="text"], .row-control input[type="number"], .row-control select {
  background: var(--input-bg); color: var(--input-fg); border: 1px solid var(--input-border); border-radius: 4px;
  padding: 5px 8px; font-family: inherit; font-size: inherit; min-width: 220px;
}
.row-control input[type="number"] { min-width: 90px; }
.row-control select { min-width: 260px; }
.row-control input:focus, .row-control select:focus { outline: 1px solid var(--accent); outline-offset: -1px; }
label.row-bool { display: flex; align-items: center; gap: 8px; cursor: pointer; font-weight: 600; font-size: 13px; }
label.row-bool input { width: 15px; height: 15px; accent-color: var(--accent); cursor: pointer; }
.enum-legend { margin-top: 8px; display: grid; gap: 3px; }
.enum-legend .item { font-size: 11.5px; color: var(--muted); }
.enum-legend .item b { color: var(--fg); font-family: var(--mono); font-weight: 600; }
.row.not-default .row-title::before { content: "\25cf"; color: var(--accent); font-size: 8px; margin-right: 6px; vertical-align: 2px; }
.row.hidden { display: none; }
section.hidden { display: none; }
.empty-state { color: var(--muted); font-size: 13px; padding: 40px 0; text-align: center; }
/* Secrets (BYOK, ADR-0047) and Connectors (ADR-0039 Phase 8) - the former "API keys" / "Connectors" window-list entries, now pages here. */
.live-row { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent); flex-wrap: wrap; }
.live-row:last-child { border-bottom: none; }
.live-row .label { flex: 1 1 180px; font-weight: 600; font-size: 13px; min-width: 160px; }
.live-row .status { font-size: 11px; color: var(--muted); border: 1px solid var(--border); border-radius: 3px; padding: 1px 6px; white-space: nowrap; }
.live-row .status.set, .live-row .status.connected { color: var(--fg); border-color: var(--accent); }
.live-row input[type="password"], .live-row input[type="text"] {
  background: var(--input-bg); color: var(--input-fg); border: 1px solid var(--input-border); border-radius: 4px;
  padding: 5px 8px; font-family: inherit; font-size: inherit; min-width: 200px; flex: 1 1 200px;
}
.live-row button { font-family: inherit; font-size: 12px; padding: 5px 10px; cursor: pointer; border: 1px solid var(--border); background: var(--sidebar-bg); color: var(--fg); border-radius: 4px; white-space: nowrap; }
.live-row button:hover { background: var(--list-hover); }
.live-row button.danger { border-color: color-mix(in srgb, var(--warn) 60%, var(--border)); }
label.connector-enable { display: flex; align-items: center; gap: 6px; font-size: 12px; cursor: pointer; white-space: nowrap; }
.unreachable-note { color: var(--muted); font-size: 12px; padding: 10px 0; }
/* applyFilter() toggles .hidden on these from a search match (same as .row.hidden above it) - found missing here while fixing
 * the Quality failure rows: a non-matching .live-row was never actually hidden visually, only mis-counted as if it were. */
.live-row.hidden, .quality-failures .item.hidden { display: none; }
/* Quality (read-only gates dashboard - no field in this page is ever written back, see getQuality() in consoleSettingsBridge.js). */
.live-row .gate-counts { display: flex; gap: 8px; font-size: 11px; font-family: var(--mono); }
.live-row .gate-counts span { padding: 1px 6px; border-radius: 3px; border: 1px solid var(--border); white-space: nowrap; }
.live-row .gate-counts .fail { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 50%, var(--border)); }
.quality-failures { margin-top: 4px; }
.quality-failures .item { font-size: 11.5px; color: var(--muted); padding: 3px 0; }
/* AI Quality Settings (LDD layers + Quality Gate & Disciplines) - unlike Quality above, every value here IS written back
 * (setLddMaster/setLddLayer/applyLddPreset/setQualityLayerMaster/setQualityLayer in consoleSettingsBridge.js). */
.ldd-master-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 4px 0 14px; }
.ldd-master-row .badge { font-size: 11px; font-family: var(--mono); border: 1px solid var(--border); border-radius: 3px; padding: 1px 7px; white-space: nowrap; }
.ldd-master-row .badge.on { color: var(--fg); border-color: var(--accent); }
.ldd-master-row .badge.off { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 50%, var(--border)); }
.ldd-master-row button.toggle-btn, .live-row .layer-toggle { font-family: inherit; font-size: 12px; padding: 5px 10px; cursor: pointer; border: 1px solid var(--border); background: var(--sidebar-bg); color: var(--fg); border-radius: 4px; white-space: nowrap; }
.ldd-master-row button.toggle-btn:hover, .live-row .layer-toggle:hover { background: var(--list-hover); }
.ldd-presets { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 18px; }
.ldd-presets button { font-family: inherit; font-size: 12.5px; padding: 6px 12px; cursor: pointer; border: 1px solid var(--border); background: var(--sidebar-bg); color: var(--fg); border-radius: 4px; }
.ldd-presets button:hover { background: var(--list-hover); }
.live-row .layer-meta { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--muted); }
.live-row .layer-meta .state { font-family: var(--mono); }
.live-row .layer-toggle.active { color: var(--fg); border-color: var(--accent); }
.ldd-sub-card { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--border); }
.ldd-sub-card h3 { font-size: 13px; font-weight: 700; margin: 0 0 4px; }
.auto-optin-note { color: var(--warn); font-size: 11.5px; padding: 4px 0 10px; }
</style>
</head>
<body>
<div class="topbar">
  <h1>CorvinOS Settings</h1>
  <div class="search-wrap">
    <span class="icon">&#128269;</span>
    <input id="search" type="text" placeholder="Search settings" autocomplete="off" spellcheck="false">
  </div>
  <div class="spacer"></div>
  <button class="linkbtn" id="openNative">Open in the full Settings editor &#8599;</button>
</div>
<div class="body">
  <nav class="cats" id="cats"></nav>
  <main class="content" id="content"></main>
</div>
<script nonce="{{NONCE}}">
const vscode = acquireVsCodeApi();
let groups = [];

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** Minimal markdown for the descriptions package.json already carries: internal `#corvinos.x#` refs, code spans, bold, links. */
function mdLite(s) {
  if (!s) return "";
  let out = escapeHtml(s);
  out = out.replace(/`#corvinos\.([a-zA-Z0-9_.]+)#`/g, (_, id) => `<code>${id}</code>`);
  out = out.replace(/`([^`]+)`/g, (_, t) => `<code>${t}</code>`);
  out = out.replace(/\[([^\]]+)\]\((https?:[^\s)]+)\)/g, (_, text, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  return out;
}

function slug(title) { return "cat-" + title.replace(/[^a-z0-9]+/gi, "-").toLowerCase(); }

function controlFor(row) {
  const id = `f-${row.key}`;
  if (row.type === "boolean") {
    return `<label class="row-bool" for="${id}"><input id="${id}" type="checkbox" ${row.value ? "checked" : ""}> <span>${escapeHtml(row.label)}</span></label>`;
  }
  if (row.enum) {
    const opts = row.enum.map((v) => `<option value="${escapeHtml(v)}" ${v === row.value ? "selected" : ""}>${escapeHtml(v)}</option>`).join("");
    const legend = row.enumDescriptions
      ? `<div class="enum-legend">${row.enum.map((v, i) => `<div class="item"><b>${escapeHtml(v)}</b> &mdash; ${mdLite(row.enumDescriptions[i] || "")}</div>`).join("")}</div>`
      : "";
    return `<div class="row-control"><select id="${id}">${opts}</select></div>${legend}`;
  }
  if (row.type === "number") {
    const min = row.minimum !== null ? ` min="${row.minimum}"` : "";
    const max = row.maximum !== null ? ` max="${row.maximum}"` : "";
    return `<div class="row-control"><input id="${id}" type="number"${min}${max} value="${escapeHtml(row.value)}"></div>`;
  }
  return `<div class="row-control"><input id="${id}" type="text" value="${escapeHtml(row.value ?? "")}" placeholder="${row.default ? escapeHtml(row.default) : ""}"></div>`;
}

function rowHtml(row) {
  const titleLine = row.type === "boolean" ? "" : `<div class="row-title">${escapeHtml(row.label)}</div>`;
  return `<div class="row ${row.isDefault ? "" : "not-default"}" data-key="${escapeHtml(row.key)}" data-search="${escapeHtml((row.label + " " + row.key + " " + row.description).toLowerCase())}">
    <div class="row-head">
      <div>
        ${titleLine}
        <div class="row-id"><code>corvinos.${escapeHtml(row.key)}</code><span class="row-scope">${escapeHtml(row.scope)}</span></div>
      </div>
      ${row.isDefault ? "" : `<button class="reset-btn" data-reset="${escapeHtml(row.key)}">&#8634; Reset</button>`}
    </div>
    ${row.description ? `<div class="row-desc">${mdLite(row.description)}</div>` : ""}
    ${row.deprecated ? `<div class="row-warn">${mdLite(row.deprecated)}</div>` : ""}
    ${row.type === "boolean" ? `<div class="row-control-bool">${controlFor(row)}</div>` : controlFor(row)}
  </div>`;
}

function render() {
  const cats = document.getElementById("cats");
  const content = document.getElementById("content");
  cats.innerHTML = groups.map((g) => `<button data-target="${slug(g.title)}"><span>${escapeHtml(g.title)}</span><span class="count">${g.properties.length}</span></button>`).join("")
    || `<div class="empty">No settings</div>`;
  content.innerHTML = groups.map((g) => `<section id="${slug(g.title)}"><h2>${escapeHtml(g.title)}</h2>${g.description ? `<p class="sec-desc">${escapeHtml(g.description)}</p>` : ""}${g.properties.map(rowHtml).join("")}</section>`).join("");

  for (const row of content.querySelectorAll(".row")) {
    const key = row.dataset.key;
    const input = row.querySelector("input[type=text], input[type=number], select, input[type=checkbox]");
    if (input) {
      const evt = input.type === "checkbox" || input.tagName === "SELECT" ? "change" : "change";
      input.addEventListener(evt, () => {
        let value = input.type === "checkbox" ? input.checked : input.type === "number" ? Number(input.value) : input.value;
        vscode.postMessage({ type: "update", key, value });
      });
    }
    const resetBtn = row.querySelector(".reset-btn");
    if (resetBtn) resetBtn.addEventListener("click", () => vscode.postMessage({ type: "reset", key }));
  }
  wirePages();
  applyFilter(document.getElementById("search").value);
}

// Pages, not one long scroll (operator 2026-12-21): a section of the nav shows ITS settings alone; a search looks through every page.
let activePage = ((vscode.getState && vscode.getState()) || {}).page || null;
function wirePages() {
  for (const btn of document.querySelectorAll("nav.cats button[data-target]")) {
    if (btn.__wired) continue;
    btn.__wired = true;
    btn.addEventListener("click", () => { document.getElementById("search").value = ""; showPage(btn.dataset.target); applyFilter(""); });
  }
}
// Every "area-*" section (renderConsoleAreas()'s CorvinOS/Plugins, renderLive()'s API Keys/Connectors) is appended to #content
// asynchronously, well after the initial "schema" render - a page restored from vscode.getState() right after a reload, or a
// schema rebuild racing one of those appends, can legitimately name one of these before its section exists yet.
function showPage(id) {
  const sections = [...document.querySelectorAll("main.content section")];
  if (!sections.some((s) => s.id === id)) {
    // still loading, not actually gone: wait for the area to be appended instead of silently falling back to page 0 AND
    // persisting that fallback as the new preference - that used to overwrite a saved area choice with "General" for good.
    // Every EXISTING section is still hidden here (none of them is the target) - returning early without this used to leave
    // them all visible and stacked on top of each other until the area finally got appended.
    if (/^area-/.test(id)) { activePage = id; for (const s of sections) s.classList.add("off-page"); return; }
    id = sections.length ? sections[0].id : null;
  }
  activePage = id;
  if (vscode.setState) vscode.setState({ ...((vscode.getState && vscode.getState()) || {}), page: id });
  for (const s of sections) s.classList.toggle("off-page", s.id !== id);
  for (const b of document.querySelectorAll("nav.cats button[data-target]")) b.classList.toggle("active", b.dataset.target === id);
  document.getElementById("content").scrollTop = 0;
}

function setupScrollspy() {
  const sections = [...document.querySelectorAll("main.content section")];
  const buttons = [...document.querySelectorAll("nav.cats button")];
  if (!sections.length || !("IntersectionObserver" in window)) return;
  const obs = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const btn = buttons.find((b) => b.dataset.target === e.target.id);
      if (!btn) continue;
      buttons.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
    }
  }, { root: document.getElementById("content"), threshold: 0, rootMargin: "0px 0px -70% 0px" });
  sections.forEach((s) => obs.observe(s));
}

function applyFilter(raw) {
  const q = (raw || "").trim().toLowerCase();
  const sections = document.querySelectorAll("main.content section");
  // no search: one page at a time; a search: every page's matches together
  if (!q) showPage(activePage);
  else for (const s of sections) s.classList.remove("off-page");
  let anyVisible = false;
  for (const section of sections) {
    let visibleInSection = 0;
    for (const row of section.querySelectorAll(".row")) {
      const match = !q || row.dataset.search.includes(q) || section.querySelector("h2").textContent.toLowerCase().includes(q);
      row.classList.toggle("hidden", !match);
      if (match) visibleInSection++;
    }
    // the console's pages (CorvinOS, Plugins) are links, not rows: found by their names
    for (const link of section.querySelectorAll(".links [data-console-id]")) {
      const match = !q || link.textContent.toLowerCase().includes(q) || section.querySelector("h2").textContent.toLowerCase().includes(q);
      link.classList.toggle("hidden", !match);
      if (match) visibleInSection++;
    }
    // API Keys / Connectors rows (renderLive()): not .row either, and an empty section here must not read as "no match".
    for (const live of section.querySelectorAll(".live-row")) {
      const match = !q || live.textContent.toLowerCase().includes(q) || section.querySelector("h2").textContent.toLowerCase().includes(q);
      live.classList.toggle("hidden", !match);
      if (match) visibleInSection++;
    }
    // Quality's failure rows (failureItemHtml()): same shape as .live-row above, but a plain .item div, not .live-row - a
    // search term that only appears in a gate's failure reason must still find the section, not just its gate-summary rows.
    for (const item of section.querySelectorAll(".quality-failures .item")) {
      const match = !q || item.textContent.toLowerCase().includes(q) || section.querySelector("h2").textContent.toLowerCase().includes(q);
      item.classList.toggle("hidden", !match);
      if (match) visibleInSection++;
    }
    if (section.querySelector(".unreachable-note") && (!q || section.querySelector("h2").textContent.toLowerCase().includes(q))) visibleInSection = Math.max(visibleInSection, 1);
    section.classList.toggle("hidden", visibleInSection === 0);
    const btn = document.querySelector(`nav.cats button[data-target="${section.id}"]`);
    if (btn) btn.style.display = visibleInSection === 0 ? "none" : "";
    if (visibleInSection) anyVisible = true;
  }
  let empty = document.getElementById("emptyState");
  if (!anyVisible) {
    if (!empty) {
      empty = document.createElement("div");
      empty.id = "emptyState";
      empty.className = "empty-state";
      empty.textContent = "No settings match your search.";
      document.getElementById("content").appendChild(empty);
    }
  } else if (empty) {
    empty.remove();
  }
}

document.getElementById("search").addEventListener("input", (e) => applyFilter(e.target.value));
document.getElementById("openNative").addEventListener("click", () => vscode.postMessage({ type: "openNative" }));

// ADR-2368 (T-0671): ONE settings menu. "Editor" are this extension's settings (stored by VS Code, as above); "CorvinOS" and "Plugins" are the
// console's own settings pages, opened as console windows - their values stay in the tenant, nothing is copied here.
let consoleAreas = null;
function renderConsoleAreas() {
  const cats = document.getElementById("cats");
  const content = document.getElementById("content");
  if (!cats.querySelector(".root")) cats.insertAdjacentHTML("afterbegin", `<div class="root">Editor</div>`);
  const areas = [["CorvinOS", "corvinos", consoleAreas && consoleAreas.core, "The console's own settings - engines, models, voices, channels, keys. They are stored by CorvinOS for this tenant and open here as console windows."],
    ["Plugins", "plugins", consoleAreas && consoleAreas.plugins, "Each installed plugin's page from the console, as a window."]];
  for (const [title, id, list, text] of areas) {
    const items = Array.isArray(list) ? list : [];
    // one page per area in the nav (not one button per console page - that made the nav as long as the list it replaced)
    cats.insertAdjacentHTML("beforeend", `<div class="root">${escapeHtml(title)}</div><button data-target="area-${id}"><span>${escapeHtml(id === "corvinos" ? "Console settings" : "Plugin pages")}</span><span class="count">${items.length || (consoleAreas ? 0 : "-")}</span></button>`);
    content.insertAdjacentHTML("beforeend", `<section id="area-${id}" class="console-area"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(text)}</p><div class="links">`
      + (items.length ? items.map((p) => `<button data-console-id="${escapeHtml(p.id)}">${escapeHtml(p.title)}${p.held ? " (sensitive - allow in VS Code)" : ""}</button>`).join("")
        : `<span class="empty">${consoleAreas ? "none" : "connect the chat to list them"}</span>`) + `</div></section>`);
  }
  for (const b of document.querySelectorAll("[data-console-id]")) b.addEventListener("click", () => vscode.postMessage({ type: "openConsolePanel", id: b.dataset.consoleId }));
  wirePages();
}

/** A key name like "openrouter_api_key" -> "OpenRouter"; "custom_foo" -> "Foo (custom)". */
function secretLabel(keyName) {
  if (keyName.startsWith("custom_")) return `${keyName.slice(7).replace(/_/g, " ")} (custom)`;
  return keyName.replace(/_api_key$/, "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** One quality_gates.py failures row (gate_name/reason - never gate/name/message, those don't exist on the real response) as
 * one line of markup. A standalone function (not inlined into renderLive()'s template literal) so a unit test can call it
 * directly instead of simulating the whole page. Truncates the RAW reason BEFORE escaping, not after: escaping turns one
 * special character into a multi-character entity, and cutting after that can slice an entity in half (a trailing "&am"). */
function failureItemHtml(f) {
  return `<div class="item">${escapeHtml(f.gate_name || "")}: ${escapeHtml(String(f.reason || "").slice(0, 160))}</div>`;
}

/** Creates the button+section scaffold for a live-data page exactly once (API Keys/Connectors/Quality all share it) - every
 * later renderLive() call only replaces its body and count, never re-creates it (that would lose scroll position/listeners). */
function ensureArea(cats, content, id, label, title, description) {
  if (document.getElementById(`area-${id}`)) return;
  cats.insertAdjacentHTML("beforeend", `<button data-target="area-${id}"><span>${escapeHtml(label)}</span><span class="count"></span></button>`);
  content.insertAdjacentHTML("beforeend", `<section id="area-${id}" class="console-area"><h2>${escapeHtml(title)}</h2><p>${description}</p><div id="${id}-list"></div></section>`);
  wirePages();
}
const setAreaCount = (id, n) => { document.querySelector(`nav.cats button[data-target="area-${id}"] .count`).textContent = String(n); };
const setAreaBody = (id, html) => { document.getElementById(`${id}-list`).innerHTML = html; };
const UNREACHABLE_NOTE = `<div class="unreachable-note">Not connected to a console right now.</div>`;

/** Secrets (BYOK, ADR-0047), Connectors (ADR-0039 Phase 8) and Quality (read-only gates dashboard): former window-list entries,
 * now native pages here. Secrets/Connectors values are never echoed back by the backend (those routes only ever report presence)
 * - every field starts empty, a save clears it again. Quality has no field to write back at all (see its block below). */
function renderLive(data) {
  lastLive = data;
  const cats = document.getElementById("cats");
  const content = document.getElementById("content");
  if (!cats.querySelector(".root.live-root")) cats.insertAdjacentHTML("beforeend", `<div class="root live-root">Secrets &amp; Connectors</div>`);

  const secretsHtml = !data.secretsReachable
    ? UNREACHABLE_NOTE
    : (data.secrets || []).map((k) => `<div class="live-row" data-secret="${escapeHtml(k.key_name)}">
        <span class="label">${escapeHtml(secretLabel(k.key_name))}</span>
        <span class="status ${k.present ? "set" : ""}">${k.present ? "set" : "not set"}</span>
        <input type="password" placeholder="New value" autocomplete="off" spellcheck="false">
        <button data-save-secret="${escapeHtml(k.key_name)}">Save</button>
        ${k.present ? `<button class="danger" data-delete-secret="${escapeHtml(k.key_name)}">Delete</button>` : ""}
      </div>`).join("");
  ensureArea(cats, content, "secrets", "API Keys", "API Keys",
    "Bring your own key for Anthropic, OpenAI, OpenRouter and more - encrypted in this window before it ever leaves your machine (RSA-OAEP, same as the console's own page), stored only in your tenant's vault. Never written to a VS Code setting.");
  setAreaCount("secrets", (data.secrets || []).length);
  setAreaBody("secrets", secretsHtml);
  for (const btn of document.querySelectorAll("[data-save-secret]")) btn.addEventListener("click", () => {
    const row = btn.closest(".live-row");
    const input = row.querySelector("input");
    vscode.postMessage({ type: "setSecret", keyName: btn.dataset.saveSecret, value: input.value });
    input.value = "";
  });
  for (const btn of document.querySelectorAll("[data-delete-secret]")) btn.addEventListener("click", () => vscode.postMessage({ type: "deleteSecret", keyName: btn.dataset.deleteSecret }));

  const connectorsHtml = !data.connectorsReachable
    ? UNREACHABLE_NOTE
    // data-extra carries THIS connector's current extra_values back out unchanged on every enable/save - PUT /connectors/{id}
    // overwrites the whole `extra` dict server-side (connectors.py), so never sending it back would silently reset it to defaults.
    : (data.connectors || []).map((c) => `<div class="live-row" data-connector="${escapeHtml(c.id)}" data-extra="${escapeHtml(JSON.stringify(c.extra_values || {}))}">
        <label class="connector-enable"><input type="checkbox" data-enable-connector="${escapeHtml(c.id)}" ${c.enabled ? "checked" : ""}> <span class="label">${escapeHtml(c.name)}</span></label>
        <span class="status ${c.status === "connected" ? "connected" : ""}">${escapeHtml(c.status)}</span>
        ${c.api_key_label ? `<input type="password" placeholder="${escapeHtml(c.api_key_label)}" autocomplete="off" spellcheck="false">
          <button data-save-connector="${escapeHtml(c.id)}">Save key</button>` : ""}
      </div>`).join("");
  ensureArea(cats, content, "connectors", "Connectors", "Connectors",
    "External services workflow nodes can call (Gmail, GitHub, Brave Search, ...). Enabling one is saved for this tenant at once; an API key is forwarded straight to the console - never stored in a VS Code setting.");
  setAreaCount("connectors", (data.connectors || []).length);
  setAreaBody("connectors", connectorsHtml);
  const extraOf = (row) => { try { return JSON.parse(row.dataset.extra || "{}"); } catch { return {}; } };
  for (const cb of document.querySelectorAll("[data-enable-connector]")) cb.addEventListener("change", () => {
    const row = cb.closest(".live-row");
    vscode.postMessage({ type: "updateConnector", id: cb.dataset.enableConnector, enabled: cb.checked, extra: extraOf(row) });
  });
  for (const btn of document.querySelectorAll("[data-save-connector]")) btn.addEventListener("click", () => {
    const row = btn.closest(".live-row");
    const input = row.querySelector("input[type=password]");
    const enabled = row.querySelector("input[type=checkbox]").checked;
    vscode.postMessage({ type: "updateConnector", id: btn.dataset.saveConnector, enabled, apiKey: input.value, extra: extraOf(row) });
    input.value = "";
  });

  // Quality: a read-only gates dashboard (operator 2026-12-22: "Quality pannel soll auch in settings integreirt werden") - no
  // value here is ever written back (no update*() counterpart in consoleSettingsBridge.js, unlike both sections above), so there
  // is no change/click listener to wire at all, only the body below.
  const gates = data.quality || {};
  const gateNames = Object.keys(gates);
  const qualityHtml = !data.qualityReachable
    ? UNREACHABLE_NOTE
    : !gateNames.length
      ? `<div class="unreachable-note">No quality gates configured for this tenant.</div>`
      : gateNames.map((name) => {
          const g = gates[name] || {};
          const c = g.current || {};
          return `<div class="live-row">
            <span class="label">${escapeHtml(name)}</span>
            <span class="gate-counts"><span>${c.pass || 0} pass</span><span>${c.warn || 0} warn</span><span class="${c.fail ? "fail" : ""}">${c.fail || 0} fail</span></span>
            <span class="status">${c.pass_percentage == null ? "no runs yet" : `${Math.round(c.pass_percentage)}% pass`}</span>
          </div>`;
        }).join("");
  const failuresHtml = (data.qualityFailures || []).length
    ? `<div class="quality-failures">${data.qualityFailures.slice(0, 10).map(failureItemHtml).join("")}</div>`
    : "";
  // events_total is fetched for this one line - the lifetime count behind the per-gate pass/warn/fail numbers above, which
  // only ever cover "current"/the recent window. Without this it would be requested and shipped to the webview for nothing.
  const eventsHtml = data.qualityReachable && typeof data.qualityEvents === "number"
    ? `<p class="sec-desc">${data.qualityEvents} gate event${data.qualityEvents === 1 ? "" : "s"} recorded in total for this tenant.</p>` : "";
  ensureArea(cats, content, "quality", "Quality", "Quality",
    "Gate pass/warn/fail counts for this tenant's knowledge base (ADR, concept, idea and implementation-plan gates) - a live read-only view, same numbers as the console's own Quality page.");
  // the backend's own gate count (gates_total), not Object.keys(gates).length: a gate the backend counts but `summary` omits
  // (e.g. zero events) must still show as a gate here, not silently disappear from the nav badge.
  setAreaCount("quality", typeof data.qualityTotal === "number" ? data.qualityTotal : gateNames.length);
  setAreaBody("quality", eventsHtml + qualityHtml + failuresHtml);

  renderLddQuality(data.lddQuality, cats, content);
}

/** One `ldd.layers[]` row (configured/effective + depends_on badge) or one `qualityLayers[]` row (configured only) - a standalone
 * function (not inlined) so the configured/effective text matches ldd.tsx's own wording exactly ("configured: true  effective: true"). */
function lddLayerRowHtml(layer, opts) {
  const onPrefix = (opts && opts.onPrefix) || "ldd";
  const showEffective = !!(opts && opts.showEffective);
  const dep = layer.depends_on ? `<span class="status">&#8618; ${escapeHtml(layer.depends_on)}</span>` : "";
  const meta = showEffective
    ? `<span class="layer-meta"><span>configured: <span class="state">${String(!!layer.configured)}</span></span><span>effective: <span class="state">${String(!!layer.effective)}</span></span></span>`
    // quality-layers.py has no depends_on/effective, only its own human name (e.g. "id" adr_gate -> "name" adr-gate) - shown
    // the same way ldd.tsx's own QualityLayerRow does, as a muted sub-line rather than reusing the dep-badge slot above.
    : (layer.name ? `<span class="status">${escapeHtml(layer.name)}</span>` : "");
  return `<div class="live-row" data-layer="${escapeHtml(layer.id)}">
    <span class="label">${escapeHtml(layer.id)}</span>
    ${dep}
    ${meta}
    <button class="layer-toggle ${layer.configured ? "active" : ""}" data-${onPrefix}-layer="${escapeHtml(layer.id)}" data-enabled="${layer.configured ? "0" : "1"}">${layer.configured ? "ON" : "OFF"}</button>
  </div>`;
}

/** The "AI Quality Settings" page (console panel id "ldd", nav label "Quality" there - not to be confused with the read-only
 * Quality gates dashboard above, which is a DIFFERENT console page; operator 2026-12-22, after first integrating the gates
 * dashboard: "dieses fenster für Quaility soll in settings integriert werden und aus dem menü raus" naming this one by its
 * exact on-screen title, "AI Quality Settings"). Two independent halves, each with its own master switch: the 12 LDD layers
 * (loop_driven_engineering, e2e_driven_iteration, ...) and the Quality Gate & Disciplines sub-card (ADR Gate, docs-as-dod, ...). */
function renderLddQuality(d, cats, content) {
  const data = d || {};
  if (!data.reachable) {
    ensureArea(cats, content, "lddQuality", "AI Quality Settings", "AI Quality Settings",
      "Fine-grained controls for the AI's reasoning and quality behaviours. Turning off a parent setting also disables its dependent settings automatically.");
    setAreaCount("lddQuality", 0);
    setAreaBody("lddQuality", UNREACHABLE_NOTE);
    return;
  }
  const presetsHtml = (data.presets || []).map((p) => `<button data-ldd-preset="${escapeHtml(p)}">${escapeHtml(p)}</button>`).join("");
  const layersHtml = (data.layers || []).map((l) => lddLayerRowHtml(l, { onPrefix: "ldd", showEffective: true })).join("");
  const autoOptinHtml = data.autoOptinActive
    ? `<div class="auto-optin-note">LDD_AUTO_OPTIN=1 is set on the server - every layer is forced ON regardless of what you set here; your changes are saved but have no effect until that env var is removed.</div>`
    : "";
  const qualitySub = data.qualityReachable
    ? `<div class="ldd-sub-card"><h3>Quality Gate &amp; Disciplines</h3>
        <p class="sec-desc">Quality gate and engineering disciplines (ADR Gate, docs-as-definition-of-done, ...). Disable for prototyping, enable for production.</p>
        <div class="ldd-master-row">
          <span class="badge ${data.qualityGloballyEnabled ? "on" : "off"}">master &middot; ${data.qualityGloballyEnabled ? "ON" : "OFF"}</span>
          <button class="toggle-btn" data-quality-master data-enabled="${data.qualityGloballyEnabled ? "0" : "1"}">${data.qualityGloballyEnabled ? "Disable" : "Enable"}</button>
        </div>
        ${(data.qualityLayers || []).map((l) => lddLayerRowHtml(l, { onPrefix: "quality", showEffective: false })).join("")}
      </div>`
    : "";
  const body = `
    <div class="ldd-master-row">
      <span class="badge ${data.masterEnabled ? "on" : "off"}">master &middot; ${data.masterEnabled ? "ON" : "OFF"}</span>
      <button class="toggle-btn" data-ldd-master data-enabled="${data.masterEnabled ? "0" : "1"}">${data.masterEnabled ? "Disable quality checks" : "Enable quality checks"}</button>
    </div>
    ${autoOptinHtml}
    <p class="sec-desc">One-click preset. You can fine-tune individual settings afterwards.</p>
    <div class="ldd-presets">${presetsHtml}</div>
    ${layersHtml}
    ${qualitySub}`;
  ensureArea(cats, content, "lddQuality", "AI Quality Settings", "AI Quality Settings",
    "Fine-grained controls for the AI's reasoning and quality behaviours. Turning off a parent setting also disables its dependent settings automatically. <span class=\"font-mono\">configured</span> reflects your last saved value; <span class=\"font-mono\">effective</span> is what the AI currently uses.");
  setAreaCount("lddQuality", (data.layers || []).length);
  setAreaBody("lddQuality", body);
  for (const btn of document.querySelectorAll("[data-ldd-master]")) btn.addEventListener("click", () => vscode.postMessage({ type: "setLddMaster", enabled: btn.dataset.enabled === "1" }));
  for (const btn of document.querySelectorAll("[data-ldd-preset]")) btn.addEventListener("click", () => vscode.postMessage({ type: "applyLddPreset", name: btn.dataset.lddPreset }));
  for (const btn of document.querySelectorAll("[data-ldd-layer]")) btn.addEventListener("click", () => vscode.postMessage({ type: "setLddLayer", layer: btn.dataset.lddLayer, enabled: btn.dataset.enabled === "1" }));
  for (const btn of document.querySelectorAll("[data-quality-master]")) btn.addEventListener("click", () => vscode.postMessage({ type: "setQualityLayerMaster", enabled: btn.dataset.enabled === "1" }));
  for (const btn of document.querySelectorAll("[data-quality-layer]")) btn.addEventListener("click", () => vscode.postMessage({ type: "setQualityLayer", layer: btn.dataset.qualityLayer, enabled: btn.dataset.enabled === "1" }));
}

// render() replaces #cats/#content wholesale (a plain, non-incremental rebuild) - it would otherwise wipe the API Keys/Connectors
// nav entries and sections renderLive() added. Every "schema" push (a setting change, the console-settings sync writing a value
// back, a reset) therefore re-applies the LAST live data right after, instead of waiting for a fresh "live" message that may not
// come for a while (polling-free: the backend has no push channel for secrets/connectors, so there IS no "fresh" one to wait for).
let lastLive = null;

window.addEventListener("message", (event) => {
  const m = event.data;
  if (!m || typeof m !== "object") return;
  if (m.type === "schema") {
    const q = document.getElementById("search").value;
    groups = m.groups || [];
    consoleAreas = m.console || null;
    render();
    renderConsoleAreas();
    if (lastLive) renderLive(lastLive);
    applyFilter(q);
  }
  if (m.type === "live") {
    // renderLive() inserts #area-secrets/#area-connectors with no "off-page" class (this message usually arrives AFTER the
    // schema pushes, once pushLive()'s own round-trip resolves) - without re-running the pager/filter here they would render
    // visible underneath whatever page is actually active, instead of only showing up once their own nav button is clicked.
    // A secret save or connector update now asks for only ITS OWN page (settingsView.js's pushLive(want)) - merge onto the
    // last full payload rather than replacing it, or the other two pages would read as "reachable: undefined" (empty/unreachable)
    // on every such save, even though nothing about them actually changed.
    renderLive({ ...(lastLive || {}), ...m });
    applyFilter(document.getElementById("search").value);
  }
});

vscode.postMessage({ type: "ready" });
</script>
</body>
</html>
