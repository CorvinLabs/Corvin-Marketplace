<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-{{NONCE}}'; script-src 'nonce-{{NONCE}}'; img-src data: blob:;">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Corvin window</title>
<style nonce="{{NONCE}}">
{{CHAT_CSS}}
html, body { height: 100%; margin: 0; }
body { display: flex; flex-direction: column; overflow: hidden; }
/* in a narrow side-bar slot the AI notice goes below the title instead of squeezing it into a column (it is never hidden) */
#surface-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; padding: 6px 10px; border-bottom: 1px solid var(--border); font-size: 12px; }
#surface-title { flex: 1 0 auto; font-weight: 600; }
#surface-bar .muted { flex: 0 1 auto; font-size: 11px; }
#surface-host { flex: 1 1 auto; min-height: 0; padding: 10px; overflow: auto; }
.surface-status { padding: 4px 10px; font-size: 12px; }
.surface-status[hidden], #surface-rating[hidden] { display: none; }
.surface-status.tone-error, .surface-error { color: var(--error); }
.surface-status.tone-warn { color: var(--warning, #d29922); }
.surface-error { border: 1px solid var(--error); }
.surface-input { background: var(--surface); color: var(--fg); border: 1px solid var(--border); border-radius: 6px; padding: 4px 6px; font: inherit; }
.surface-button, #surface-rating button { align-self: flex-start; background: var(--surface); color: var(--fg); border: 1px solid var(--border); border-radius: 6px; padding: 4px 10px; font: inherit; cursor: pointer; }
.surface-button:hover { border-color: var(--accent); }
.surface-table { border-collapse: collapse; font-size: 12px; }
.surface-table td, .surface-table th { border: 1px solid var(--border); padding: 2px 6px; }
.surface-label { font-size: 12px; color: var(--muted); }
#surface-rating { display: flex; gap: 4px; align-items: center; padding: 4px 10px; font-size: 12px; }
</style>
</head>
<body>
<div id="surface-bar"><span id="surface-title"></span><span class="muted">Corvin plugin window - AI answers are AI-generated</span></div>
<div id="surface-host"></div>
<div id="surface-status" class="surface-status" role="status" hidden></div>
<div id="surface-rating" hidden><span>Was the answer helpful?</span>
  <button type="button" data-rating="1" aria-label="Rate 1 of 5">1</button><button type="button" data-rating="2" aria-label="Rate 2 of 5">2</button>
  <button type="button" data-rating="3" aria-label="Rate 3 of 5">3</button><button type="button" data-rating="4" aria-label="Rate 4 of 5">4</button>
  <button type="button" data-rating="5" aria-label="Rate 5 of 5">5</button></div>
<script nonce="{{NONCE}}">{{DRAWING_FORMAT_JS}}</script>
<script nonce="{{NONCE}}">{{DRAWING_CANVAS_JS}}</script>
<script nonce="{{NONCE}}">{{MARKDOWN_JS}}</script>
<script nonce="{{NONCE}}">{{SURFACE_SPEC_JS}}</script>
<script nonce="{{NONCE}}">{{SURFACE_WINDOW_JS}}</script>
</body>
</html>
