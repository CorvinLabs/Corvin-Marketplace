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
/* Icon buttons - same shapes as chat.html (operator request 2026-12-23). */
.svg { width: 16px; height: 16px; display: block; pointer-events: none; }
button.icon { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; padding: 0; border-radius: 50%; background: transparent; color: var(--fg); border: 1px solid transparent; cursor: pointer; }
button.icon:hover:not(:disabled) { background: var(--surface-2); }
button.icon:disabled { opacity: .45; cursor: default; }
button.icon.sm { width: 24px; height: 24px; color: var(--muted); border-radius: 6px; }
button.icon.sm .svg { width: 14px; height: 14px; }
button.icon.round { width: 38px; height: 38px; }
button.icon.round .svg { width: 18px; height: 18px; }
.side-ctx { display: flex; align-items: center; gap: 2px; padding: 4px 10px; border-top: 1px solid var(--border); }
.side-ctx-sep { flex: 1; }
#side-composer { display: flex; gap: 6px; padding: 6px 10px 10px; align-items: flex-end; }
#side-input { flex: 1; min-width: 0; resize: none; min-height: 38px; max-height: 140px; background: var(--surface); color: var(--fg); border: 1px solid var(--side-line); border-radius: var(--radius); padding: 8px 10px; font: inherit; line-height: 1.45; }
#side-send.stop, #side-send[data-state="stop"] { background: var(--error); color: #fff; }
/* "Stop" interrupts a running answer - a red button is the user-feedback cue the operator asked for (2026-12-22). */
#side-send.stop { background: var(--error); color: #fff; }
#side-mic.recording { background: var(--error); color: #fff; animation: side-mic-pulse 1.2s infinite; }
@keyframes side-mic-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .55; } }
#side-mic.starting, #side-mic.transcribing { opacity: .7; }
/* Flex-grow like #side-log (operator 2026-12-24: "das Zeichenpanel soll auch gross sein, damit
   man genug sieht") - without it, a flex item with no intrinsic height collapses to min-height
   the moment #side-log's own flex:1 claims the free space first. */
#side-canvas-host { flex: 1 1 auto; max-height: 82%; min-height: 320px; overflow: hidden; border-top: 1px solid var(--border); display: flex; }
#side-canvas-host[hidden] { display: none; }
#side-canvas-toggle[aria-expanded="true"] { background: var(--side); color: var(--bg); border-radius: 6px; }
.canvas-panel { width: 100%; --cp-bg: var(--bg); --cp-surface: var(--surface); --cp-fg: var(--fg); --cp-border: var(--border); --cp-accent: var(--side); }
.canvas-picker-bar, .canvas-bar { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px 8px; align-items: center; }
.canvas-picker-list { padding: 0 8px 8px; overflow-y: auto; }
.canvas-picker-row { display: flex; align-items: center; gap: 8px; padding: 3px 0; border-bottom: 1px solid var(--border); }
.canvas-picker-open { background: none; border: 0; color: var(--side); text-decoration: underline; cursor: pointer; font: inherit; flex: 1; text-align: left; }
.canvas-empty, .canvas-layers-empty { font-size: 11px; padding: 6px 0; }
.canvas-tool, .canvas-new, .canvas-refresh, .canvas-image, .canvas-save, .canvas-close { font-size: 11px; padding: 2px 8px; }
.canvas-tool[aria-pressed="true"] { background: var(--side); color: var(--bg); }
/* A corner icon button floating over the stage (operator 2026-12-24: "der maximize button soll in
   der ecke sein und ein symbol haben") - a semi-opaque backdrop so it reads against light AND dark
   drawing content, not just the page's own background like every other icon button here. */
.canvas-maximize { background: color-mix(in srgb, var(--surface) 85%, transparent); border: 1px solid var(--border); }
.canvas-maximize[aria-pressed="true"] { background: var(--side); color: var(--bg); border-color: var(--side); }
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
.side-card-thumb { display: block; width: 100%; max-height: 160px; margin: 4px 0; padding: 0; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); cursor: zoom-in; overflow: hidden; }
.side-card-thumb img { display: block; width: 100%; max-height: 160px; object-fit: contain; }
.side-card-thumb.side-card-thumb-error { padding: 10px; font-size: 11px; color: var(--muted); cursor: default; }
#side-lightbox { position: fixed; inset: 0; z-index: 50; display: flex; flex-direction: column; background: color-mix(in srgb, #000 82%, transparent); }
#side-lightbox[hidden] { display: none; }
.lightbox-bar { display: flex; align-items: center; gap: 8px; padding: 8px 12px; color: #fff; }
.lightbox-count { flex: 1; font-size: 12px; opacity: .85; }
.lightbox-bar button { background: color-mix(in srgb, #fff 14%, transparent); color: #fff; border: 1px solid color-mix(in srgb, #fff 25%, transparent); border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer; }
.lightbox-bar button:hover:not(:disabled) { background: color-mix(in srgb, #fff 24%, transparent); }
.lightbox-bar button:disabled { opacity: .4; cursor: default; }
.lightbox-stage { flex: 1 1 auto; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 10px 50px; position: relative; }
.lightbox-stage img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 4px; background: #fff; }
.lightbox-nav { position: absolute; top: 50%; transform: translateY(-50%); background: color-mix(in srgb, #fff 16%, transparent); color: #fff; border: 1px solid color-mix(in srgb, #fff 25%, transparent); border-radius: 50%; width: 36px; height: 36px; font-size: 16px; cursor: pointer; }
.lightbox-nav:hover:not(:disabled) { background: color-mix(in srgb, #fff 28%, transparent); }
.lightbox-nav:disabled { opacity: .3; cursor: default; }
.lightbox-prev { left: 8px; }
.lightbox-next { right: 8px; }
</style>
</head>
<body>
<div id="side-head">
  <span id="side-title">SIDE CHAT</span>
  <span id="side-target" role="status">Agent: no chat open</span>
</div>
<div id="side-log" aria-live="polite"></div>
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
<div class="side-ctx">
  <button type="button" id="side-canvas-toggle" class="icon sm" title="Canvas - draw together with the agent" aria-label="Canvas - draw together with the agent" aria-expanded="false"><span data-icon="pencil"></span></button>
  <button type="button" id="side-attach-files" class="icon sm" title="Attach files" aria-label="Attach files"><span data-icon="paperclip"></span></button>
  <button type="button" id="side-attach-folder" class="icon sm" title="Attach a folder" aria-label="Attach a folder"><span data-icon="folder"></span></button>
  <span class="side-ctx-sep"></span>
  <button type="button" id="side-btw" disabled>To agent (btw)</button>
</div>
<div id="side-canvas-host" hidden></div>
<div id="side-composer">
  <textarea id="side-input" rows="1" maxlength="20000" placeholder="Ask on the side - does not reach the agent"></textarea>
  <button type="button" id="side-mic" class="icon round" aria-label="Voice input"><span data-icon="mic"></span></button>
  <button type="button" id="side-send" class="icon round" data-state="send" aria-label="Send"><span data-icon="send"></span></button>
</div>
<div id="side-lightbox" hidden role="dialog" aria-modal="true" aria-label="Drawing viewer">
  <div class="lightbox-bar">
    <span id="lightbox-count" class="lightbox-count"></span>
    <button type="button" id="lightbox-draw">Draw on this with the agent</button>
    <button type="button" id="lightbox-close">Close</button>
  </div>
  <div class="lightbox-stage">
    <button type="button" id="lightbox-prev" class="lightbox-nav lightbox-prev" aria-label="Previous image">&#8249;</button>
    <img id="lightbox-img" alt="">
    <button type="button" id="lightbox-next" class="lightbox-nav lightbox-next" aria-label="Next image">&#8250;</button>
  </div>
</div>
<script nonce="{{NONCE}}">{{MARKDOWN_JS}}</script>
<script nonce="{{NONCE}}">{{CANVAS_PANEL_JS}}</script>
<script nonce="{{NONCE}}">{{SIDE_CHAT_JS}}</script>
</body>
</html>
