<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-{{NONCE}}'; script-src 'nonce-{{NONCE}}'; img-src data: blob:;">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Side chat</title>
<style nonce="{{NONCE}}">
{{CHAT_CSS}}
/* the side chat's own accent, so it never reads as the main chat (CONCEPT-0150 section 2) */
:root { --side: var(--vscode-charts-purple, #b180d7); --side-soft: color-mix(in srgb, var(--side) 14%, var(--bg)); --side-line: color-mix(in srgb, var(--side) 45%, var(--bg)); }
html, body { height: 100%; margin: 0; }
body { display: flex; flex-direction: column; overflow: hidden; border-top: 2px solid var(--side); }
#side-head { display: flex; flex-direction: column; gap: 2px; padding: 6px 10px; border-bottom: 1px solid var(--border); background: var(--side-soft); }
#side-title { font-weight: 600; font-size: 12px; color: var(--side); letter-spacing: .02em; }
#side-target { font-size: 12px; color: var(--muted); }
#side-target.running { color: var(--fg); }
#side-target.running::before { content: ""; display: inline-block; width: 7px; height: 7px; margin-right: 6px; border-radius: 50%; background: var(--side); vertical-align: middle; }
#side-log { flex: 1 1 auto; min-height: 60px; overflow-y: auto; padding: 10px 10px 4px; }
#side-log .msg.user .body { background: var(--side-soft); border-color: var(--side-line); }
.side-line { font-size: 12px; margin: 4px 0 10px; }
.side-line.error { color: var(--error); }
.side-msg-tools { display: flex; gap: 6px; margin-top: 4px; }
.side-msg-tools button, .side-card button, #side-note-add, #side-board-toggle { font-size: 11px; padding: 2px 8px; }
#side-board-toggle { display: flex; align-items: center; gap: 6px; width: 100%; justify-content: flex-start; border: 0; border-top: 1px solid var(--border); border-radius: 0; background: var(--surface); }
#side-board-count { background: var(--side); color: var(--bg); border-radius: 8px; padding: 0 6px; font-size: 10px; }
#side-board { max-height: 40%; overflow-y: auto; padding: 6px 10px; border-top: 1px solid var(--border); }
#side-board[hidden], #side-preview[hidden] { display: none; }
.side-card { border: 1px solid var(--side-line); border-left: 3px solid var(--side); border-radius: 6px; padding: 6px 8px; margin: 0 0 6px; background: var(--surface); }
.side-card-head { display: flex; align-items: center; gap: 6px; font-size: 11px; }
.side-card-kind { text-transform: uppercase; letter-spacing: .05em; color: var(--side); font-weight: 600; }
.side-card-ref { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side-card-text { font-size: 12px; white-space: pre-wrap; margin: 4px 0; max-height: 7.5em; overflow: hidden; }
.side-note-row { display: flex; gap: 6px; margin-top: 4px; }
#side-note { flex: 1; min-width: 0; background: var(--surface); color: var(--fg); border: 1px solid var(--border); border-radius: 6px; padding: 3px 6px; font: inherit; font-size: 12px; }
#side-preview { border-top: 1px solid var(--side-line); padding: 6px 10px; background: var(--side-soft); }
#side-preview-text { width: 100%; box-sizing: border-box; min-height: 60px; background: var(--bg); color: var(--fg); border: 1px solid var(--side-line); border-radius: 6px; font: inherit; font-size: 12px; padding: 4px 6px; resize: vertical; }
.side-preview-row { display: flex; gap: 6px; align-items: center; margin-top: 4px; font-size: 11px; }
.side-preview-row .muted { flex: 1; }
#side-status { font-size: 11px; color: var(--muted); padding: 2px 10px; min-height: 14px; }
#side-composer { display: flex; gap: 6px; padding: 6px 10px 10px; border-top: 1px solid var(--border); }
#side-input { flex: 1; min-width: 0; resize: none; min-height: 36px; max-height: 140px; background: var(--surface); color: var(--fg); border: 1px solid var(--side-line); border-radius: 8px; padding: 6px 8px; font: inherit; }
#side-composer .buttons { display: flex; flex-direction: column; gap: 4px; }
#side-send { background: var(--side); color: var(--bg); border: 0; }
#side-canvas-toggle { display: flex; align-items: center; gap: 6px; width: 100%; justify-content: flex-start; border: 0; border-top: 1px solid var(--border); border-radius: 0; background: var(--surface); font-size: 11px; padding: 2px 8px; }
#side-canvas-host { max-height: 55%; min-height: 220px; overflow: hidden; border-top: 1px solid var(--border); display: flex; }
#side-canvas-host[hidden] { display: none; }
.canvas-panel { width: 100%; }
.canvas-picker-bar, .canvas-bar { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px 8px; align-items: center; }
.canvas-picker-list { padding: 0 8px 8px; overflow-y: auto; }
.canvas-picker-row { display: flex; align-items: center; gap: 8px; padding: 3px 0; border-bottom: 1px solid var(--border); }
.canvas-picker-open { background: none; border: 0; color: var(--side); text-decoration: underline; cursor: pointer; font: inherit; flex: 1; text-align: left; }
.canvas-empty, .canvas-layers-empty { font-size: 11px; padding: 6px 0; }
.canvas-tool, .canvas-new, .canvas-refresh, .canvas-image, .canvas-close { font-size: 11px; padding: 2px 8px; }
.canvas-tool[aria-pressed="true"] { background: var(--side); color: var(--bg); }
.canvas-fill-label { font-size: 11px; display: flex; align-items: center; gap: 3px; }
.canvas-color { width: 24px; height: 22px; padding: 0; border: 1px solid var(--border); }
.canvas-stage { background: var(--bg); }
.canvas-stage-canvas { background: #fff; }
.canvas-layers { border-left: 1px solid var(--border); font-size: 11px; padding: 4px; }
.canvas-layer-row { display: flex; align-items: center; gap: 4px; padding: 2px 0; }
.canvas-layer-kind { flex: 1; text-transform: capitalize; }
.canvas-layer-who { border-radius: 6px; padding: 0 4px; font-size: 9px; }
.who-agent { background: var(--side); color: var(--bg); }
.who-user { background: var(--border); }
</style>
</head>
<body>
<div id="side-head">
  <span id="side-title">SIDE CHAT</span>
  <span id="side-target" role="status">Agent: no chat open</span>
</div>
<div id="side-log" aria-live="polite"></div>
<button type="button" id="side-canvas-toggle" aria-expanded="false">Canvas (draw with the agent)</button>
<div id="side-canvas-host" hidden></div>
<button type="button" id="side-board-toggle" aria-expanded="true">Idea board <span id="side-board-count">0</span></button>
<div id="side-board">
  <div id="side-board-list"></div>
  <div class="side-note-row"><input id="side-note" type="text" maxlength="2000" placeholder="A note for the board"><button type="button" id="side-note-add">Add note</button></div>
</div>
<div id="side-preview" hidden>
  <textarea id="side-preview-text" maxlength="4000" aria-label="The note for the running agent"></textarea>
  <div class="side-preview-row"><span class="muted">This exact text goes to the running answer of the main chat as a /btw note.</span>
    <button type="button" id="side-preview-cancel">Cancel</button><button type="button" id="side-preview-send" class="primary">Send to agent</button></div>
</div>
<div id="side-status" role="status"></div>
<div id="side-composer">
  <textarea id="side-input" rows="2" maxlength="20000" placeholder="Ask on the side - does not reach the agent"></textarea>
  <div class="buttons"><button type="button" id="side-send">Send</button><button type="button" id="side-btw" disabled>To agent (btw)</button></div>
</div>
<script nonce="{{NONCE}}">{{MARKDOWN_JS}}</script>
<script nonce="{{NONCE}}">{{CANVAS_PANEL_JS}}</script>
<script nonce="{{NONCE}}">{{SIDE_CHAT_JS}}</script>
</body>
</html>
