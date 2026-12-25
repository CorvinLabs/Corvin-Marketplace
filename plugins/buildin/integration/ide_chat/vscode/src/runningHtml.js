// The cards of the "Running" side bar section. Pure (no `vscode` import) so it runs under plain Node.
"use strict";
const { duration } = require("./activeTasksFormat");

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const line = (v) => String(v ?? "").replace(/[\r\n]+/g, " ").trim();

// The colour of a card's edge and tile. A running record is split by its last sign of life, else every card looks alike.
const STATES = {
  paused: { tile: "waiting", color: "var(--vscode-charts-yellow)" },
  failed: { tile: "failed", color: "var(--vscode-charts-red)" },
  running: { tile: "active", color: "var(--vscode-charts-green)" },
  quiet: { tile: "quiet", color: "var(--vscode-charts-orange)" },
  pending: { tile: "queued", color: "var(--vscode-charts-purple)" },
  stale: { tile: "stale", color: "var(--vscode-disabledForeground)" },
};
const OTHER = { tile: "queued", color: "var(--vscode-descriptionForeground)" };
const state = (status) => (Object.hasOwn(STATES, status) ? STATES[status] : OTHER);
const QUIET_MS = 2 * 60 * 1000;
/** Minutes without a sign of life, or 0 while the run is visibly working. */
function quietFor(r, now) {
  const last = Date.parse(r.active_at || "");
  return r.status === "running" && now - last > QUIET_MS ? Math.round((now - last) / 60000) : 0;
}
const toneOf = (r, now) => (quietFor(r, now) ? "quiet" : r.status);
const dot = (status) => (["done", "completed", "succeeded"].includes(status) ? "var(--vscode-charts-green)" : state(status).color);
const MARK = { edited: "✎", written: "＋", read: "👁" };
const VERB = { edited: "editing", written: "writing", read: "reading" };
const base = (p) => String(p).split(/[\\/]/).pop();
const folder = (p) => String(p).split(/[\\/]/).slice(-3, -1).join("/");
const started = (r) => Date.parse(r.started_at || r.created_at || "") || 0;

function card(r, i, now) {
  const s = state(toneOf(r, now));
  const quiet = quietFor(r, now);
  const key = esc(`${r.type || r.type_label}:${r.id ?? i}`);
  const steps = r.steps && Array.isArray(r.steps.items) ? r.steps.items : [];
  const total = Number(r.steps && r.steps.total) || steps.length;
  const begun = started(r);
  const facts = [["Status", r.raw_status || r.status], ["Started", begun && new Date(begun).toLocaleString()], ["Kind", r.subtype], ["Detail", r.detail], ["Stale", r.stale_reason], ["ID", r.id]]
    .filter(([, v]) => line(v)).map(([k, v]) => `<dt>${k}</dt><dd>${esc(line(v))}</dd>`).join("");
  const stepRows = steps.map((x) => `<li><i style="background:${dot(x.status)}"></i><span>${esc(line(x.title) || "(untitled)")}</span><em>${esc([x.agent_type, x.status, duration(x, now)].filter(Boolean).join(" · "))}</em></li>`).join("");
  const dots = steps.map((x) => `<i style="background:${dot(x.status)}" title="${esc(line(x.title))}"></i>`).join("");
  const now_ = r.files && r.files.last;
  const items = r.files && Array.isArray(r.files.items) ? r.files.items : [];
  const row = (f) => `<li><span class="mark">${MARK[f.action] || "·"}</span><a data-file="${esc(f.path)}" title="${esc(f.path)}">${esc(base(f.path))}</a><em>${esc(folder(f.path))}</em>${f.action === "read" ? "" : `<a data-diff="${esc(f.path)}">diff</a>`}</li>`;
  const more = items.length - 5;
  const files = items.length ? `<div class="files"><div class="head">Files (${Number(r.files.total) || items.length})</div><ul>${items.slice(0, 5).map(row).join("")}</ul>${more > 0 ? `<details data-key="${key}:files"><summary>${more} more</summary><ul>${items.slice(5).map(row).join("")}</ul></details>` : ""}</div>` : "";
  const watch = r.chat_sid ? `<button data-watch="${esc(r.chat_sid)}">Watch live</button>` : "";
  const tasks = Array.isArray(r.kb) ? r.kb : [];
  const task = (k) => `<li class="kbtask"><a data-kb="${esc(k.path)}" title="${esc(k.path)}">${esc(k.id)} ${esc(line(k.title))}</a><em>${esc([k.status, k.via].filter(Boolean).join(" · "))}</em>${k.epic ? `<em>Epic ${k.epic_path ? `<a data-kb="${esc(k.epic_path)}">${esc(k.epic)} ${esc(line(k.epic_title))}</a>` : esc(k.epic)}</em>` : ""}</li>`;
  const kb = tasks.length ? `<details class="files" data-key="${key}:kb"><summary>▸ KB tasks (${tasks.length}): ${esc(tasks.map((k) => k.id).join(", "))}</summary><ul>${tasks.map(task).join("")}</ul></details>` : `<div class="files"><div class="head">No KB task named</div></div>`;
  return `<div class="card" style="--c:${s.color}"><details data-key="${key}"><summary>
<div class="top"><span class="kind">${esc(r.type_label || r.type || "other")}</span><span class="time">${esc(duration(r, now))}</span></div>
<div class="title">${esc(line(r.title) || "(untitled)")}</div>
<div class="sub"><b>${esc(r.raw_status || r.status || "unknown")}</b>${quiet ? ` · quiet for ${quiet} min` : ""}${total ? ` · ${total} steps <span class="dots">${dots}</span>` : ""}</div>
${now_ ? `<div class="now">Now: ${VERB[now_.action] || ""} ${esc(base(now_.path))}</div>` : ""}
</summary><dl>${facts}</dl>${stepRows ? `<ul>${stepRows}</ul>` : ""}<button data-open>Open all details</button></details>${kb}${files}${watch}</div>`;
}

/** The body of the section for the console's answer: count tiles, live runs as cards, dead records folded away. */
function board(data, now) {
  const runs = (Array.isArray(data && data.active) ? data.active : []).filter((r) => r && typeof r === "object");
  if (!runs.length) return `<p class="empty">Nothing is running.</p>`;
  runs.sort((a, b) => started(b) - started(a));      // newest on top
  const count = {};
  for (const r of runs) { const t = state(toneOf(r, now)).tile; count[t] = (count[t] || 0) + 1; }
  const tiles = Object.values(STATES).filter((s) => count[s.tile])
    .map((s) => `<div class="tile" style="--c:${s.color}"><strong>${count[s.tile]}</strong>${s.tile}</div>`).join("");
  const live = runs.filter((r) => r.status !== "stale");
  const dead = runs.filter((r) => r.status === "stale");
  return `<div class="tiles">${tiles}</div>`
    + (live.length ? live.map((r, i) => card(r, i, now)).join("") : `<p class="empty">Nothing is running right now.</p>`)
    + (dead.length ? `<details class="stale" data-key="stale"><summary>Stale · ${dead.length} with no sign of life</summary>${dead.map((r, i) => card(r, i, now)).join("")}</details>` : "");
}

/** The page around it. The script only swaps the body, keeping what the person had unfolded. */
function page(nonce) {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>
body{padding:8px;color:var(--vscode-foreground);font:var(--vscode-font-size) var(--vscode-font-family)}
.tiles{display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap}
.tile{flex:1;min-width:56px;padding:4px 6px;border-radius:6px;background:var(--vscode-editorWidget-background);border-top:2px solid var(--c);font-size:11px;text-align:center}
.tile strong{display:block;font-size:18px;color:var(--c)}
.card{margin-bottom:6px;padding:6px 8px;border-radius:6px;background:var(--vscode-editorWidget-background);border-left:3px solid var(--c)}
summary{cursor:pointer;list-style:none}
.top{display:flex;justify-content:space-between;gap:8px;font-size:11px;color:var(--vscode-descriptionForeground)}
.kind{text-transform:uppercase;letter-spacing:.04em}.time{font-variant-numeric:tabular-nums}
.title{margin:2px 0;font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.sub{font-size:11px;color:var(--vscode-descriptionForeground)}.sub b{color:var(--c);font-weight:600}
i{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:3px;flex:none}
dl{display:grid;grid-template-columns:auto 1fr;gap:2px 8px;margin:6px 0;font-size:11px}dt{color:var(--vscode-descriptionForeground)}dd{margin:0;overflow-wrap:anywhere}
ul{list-style:none;padding:0;margin:4px 0;font-size:11px}li{display:flex;align-items:baseline;gap:4px}li span{flex:1;overflow-wrap:anywhere}li em{color:var(--vscode-descriptionForeground);font-style:normal}
button{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);border:0;border-radius:4px;padding:3px 8px;cursor:pointer}
.stale>summary{list-style:revert;padding:4px 0;color:var(--vscode-descriptionForeground)}
.empty{color:var(--vscode-descriptionForeground)}
.now{font-size:11px;margin-top:2px;color:var(--vscode-textLink-foreground)}
.kbtask{flex-direction:column;gap:0;margin-bottom:4px;white-space:normal!important}.files{margin-top:4px}.files .head,.files summary{font-size:11px;color:var(--vscode-descriptionForeground)}.files ul{margin:2px 0}.files li{white-space:nowrap}.files em{flex:1;overflow:hidden;text-overflow:ellipsis}.mark{width:12px;flex:none}
a{color:var(--vscode-textLink-foreground);cursor:pointer}a:hover{text-decoration:underline}
</style></head><body><div id="root"><p class="empty">Reading...</p></div>
<script nonce="${nonce}">
const api = acquireVsCodeApi(), root = document.getElementById("root");
addEventListener("message", (e) => {
  const open = new Set([...root.querySelectorAll("details[open]")].map((d) => d.dataset.key));
  root.innerHTML = e.data.html;
  for (const d of root.querySelectorAll("details")) d.open = open.has(d.dataset.key);
});
root.addEventListener("click", (e) => {
  const t = e.target.closest("[data-open],[data-file],[data-diff],[data-watch],[data-kb]");
  if (!t) return;
  const d = t.dataset;
  api.postMessage(d.file ? { file: d.file } : d.diff ? { diff: d.diff } : d.watch ? { watch: d.watch } : d.kb ? { kb: d.kb } : "open");
});
api.postMessage("ready");
</script></body></html>`;
}

module.exports = { board, page, esc };
