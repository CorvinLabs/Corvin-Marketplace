<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-{{NONCE}}'; script-src 'nonce-{{NONCE}}'; media-src blob:; img-src data: blob:;">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CorvinOS Chat</title>
<style nonce="{{NONCE}}">{{THEME_CSS}}
{{CHAT_CSS}}
{{TV_CSS}}
{{CORVINTV_CSS}}</style>
</head>
<body data-view="chat">
<header>
  <select id="chats" aria-label="Chat"></select>
  <button id="new-chat" type="button" class="icon" title="New chat" aria-label="New chat"><span data-icon="plus"></span></button>
  <button id="speak" type="button" class="icon" title="Voice summary: every answer is read to you as a short spoken summary" aria-label="Voice summary" aria-pressed="false"><span data-icon="speaker"></span></button>
  <button id="open-console" type="button" class="icon" title="Open the CorvinOS console in the browser" aria-label="Open the console"><span data-icon="external"></span></button>
  <button id="open-settings" type="button" class="icon" title="This chat: its project, delete it - and the way to CorvinOS Settings, where every setting is" aria-label="This chat" aria-expanded="false"><span data-icon="sliders"></span></button>
  <button id="fullscreen" type="button" class="icon" title="Full screen: the chat fills the window (press again to restore)" aria-label="Full screen" aria-pressed="false" hidden><span data-icon="maximize"></span></button>
  <button id="cost-chip" type="button" class="cost-chip" aria-haspopup="true" aria-expanded="false" aria-label="Cost and efficiency of this chat" hidden></button>
  <span id="conn-bar" role="group" aria-label="Connections"></span>
  <span id="status" role="status" data-conn="connecting">Connecting...</span>
</header>
<nav id="tabs" role="tablist" aria-label="Views">
  <button type="button" role="tab" id="tab-chat" data-view="chat" aria-selected="true" aria-controls="log" aria-label="Chat" title="Chat"><span data-icon="chat"></span><span class="tab-label">Chat</span><span class="tab-dot" hidden></span></button>
  <button type="button" role="tab" id="tab-projects" data-view="projects" aria-selected="false" aria-controls="view-projects" aria-label="Projects" title="Projects: switch, open, create one from a template"><span data-icon="projects"></span><span class="tab-label">Projects</span></button>
  <button type="button" role="tab" id="tab-tasks" data-view="tasks" aria-selected="false" aria-controls="view-tasks" aria-label="Tasks" title="The project's tasks: initiatives, epics and tasks with their state"><span data-icon="tasks"></span><span class="tab-label">Tasks</span><span class="tab-count" id="tab-tasks-count"></span></button>
  <button type="button" role="tab" id="tab-kb" data-view="kb" aria-selected="false" aria-controls="view-kb" aria-label="Knowledge" title="Knowledge: decisions (ADRs), concepts and plans, as a list and a graph"><span data-icon="graph"></span><span class="tab-label">Knowledge</span></button>
  <button type="button" role="tab" id="tab-video" data-view="video" aria-selected="false" aria-controls="view-video" aria-label="CorvinTV" title="CorvinTV: a short narrated video made from your code"><span data-icon="video"></span><span class="tab-label">CorvinTV</span></button>
</nav>
<section id="cost-pop" role="dialog" aria-label="Cost and efficiency of this chat" hidden>
  <dl id="cost-rows"></dl>
  <ul id="cost-notes"></ul>
</section>
<section id="settings" hidden>
  <div class="set-row" id="set-place-row" hidden>
    <span class="set-label">Settings</span>
    <span class="set-value">where the chat opens, voice, autonomy, console pages</span>
    <span class="set-actions">
      <button id="set-open-settings" type="button" class="icon" title="Open CorvinOS Settings - every setting is there, in one place" aria-label="Open CorvinOS Settings"><span data-icon="goto"></span></button>
    </span>
  </div>
  <div class="set-row">
    <span class="set-label">Project</span>
    <span id="set-project" class="set-value">none</span>
    <span class="set-actions">
      <button id="set-attach" type="button" class="icon" title="Attach a project: choose which Corvin project this chat works in" aria-label="Attach a project"><span data-icon="link"></span></button>
      <button id="set-detach" type="button" class="icon" title="Detach the project from this chat" aria-label="Detach the project" hidden><span data-icon="x"></span></button>
      <button id="set-setup" type="button" class="icon" title="Set up this folder as a Corvin project: a knowledge base, tasks and rules" aria-label="Set up this folder as a project"><span data-icon="folder-plus"></span></button>
    </span>
  </div>
  <div class="set-row">
    <span class="set-label">Chat</span>
    <span class="set-actions">
      <button id="delete-chat" type="button" class="icon" title="Delete this chat (it is deleted in the console too)" aria-label="Delete this chat"><span data-icon="trash"></span></button>
    </span>
  </div>
</section>
<section id="moved" hidden>
  <span>This chat is open in another place.</span>
  <button id="moved-here" type="button" class="primary">Use the chat here</button>
</section>
<section id="autonomy" role="status" aria-live="polite" hidden>
  <span id="autonomy-text">Corvin operates VS Code without asking each time.</span>
  <button id="autonomy-stop" type="button" class="primary">Stop</button>
</section>
<div id="cards">
<section id="convert" hidden>
  <div class="cv-main">
    <span class="cv-text"><strong>This folder is not a CorvinOS project yet.</strong> <span class="muted">One click adds a knowledge base, tasks and rules; your files stay as they are.</span></span>
    <button id="convert-run" type="button" class="primary">Make it a CorvinOS project</button>
    <button id="convert-alt" type="button" hidden>Check again</button>
  </div>
  <div class="cv-opts">
    <label class="wz-row"><input id="convert-write" type="checkbox" checked> Let Corvin edit files in this project</label>
    <button id="convert-options" type="button" class="link">Options</button>
    <button id="convert-new" type="button" class="link" title="Create a separate new project instead of converting this folder">New project instead</button>
  </div>
  <div id="convert-log" aria-live="polite"></div>
</section>
<section id="onboard" hidden>
  <button id="onboard-fold" type="button" class="fold" aria-expanded="true" title="Fold or unfold the setup check"><span class="fold-dots" id="onboard-dots" aria-hidden="true"></span><span class="fold-text" id="onboard-sum">Setup</span><span class="fold-chev" data-icon="chevron" aria-hidden="true"></span></button>
  <div id="onboard-list" role="list"></div>
  <div id="wizard" hidden>
    <p id="wizard-mode"></p>
    <input id="wizard-name" type="text" maxlength="120" placeholder="Project name" aria-label="Project name" hidden>
    <label class="wz-row">Template <select id="wizard-template" aria-label="Template"></select></label>
    <p id="wizard-desc" class="muted"></p>
    <label class="wz-row"><input id="wizard-access" type="checkbox" checked> Let Corvin edit files in this project (needed for the assistant to change your code)</label>
    <div class="setup-row">
      <button id="wizard-run" type="button" class="primary" disabled>Set up project</button>
      <button id="wizard-cancel" type="button">Close</button>
    </div>
    <div id="wizard-log" aria-live="polite"></div>
  </div>
</section>
<section id="setup" hidden aria-labelledby="setup-title">
  <div class="su-head"><strong id="setup-title">Welcome to CorvinOS</strong><span id="setup-elapsed" class="su-elapsed" role="timer" aria-live="off" hidden></span></div>
  <p id="setup-text"></p>
  <div class="setup-row">
    <button id="setup-install" type="button" class="primary">Install CorvinOS</button>
    <button id="setup-repair" type="button" hidden>Repair (run the installer again)</button>
    <button id="setup-show" type="button" hidden>Show the terminal</button>
    <button id="setup-diag" type="button" hidden>Diagnostics report</button>
    <button id="setup-close" type="button" hidden>Close</button>
  </div>
  <div id="setup-steps" class="su-steps" role="list" aria-label="Setup steps"></div>
  <p id="setup-expect" class="muted su-note" hidden></p>
  <p id="setup-where" class="muted su-note" hidden></p>
  <p id="setup-help" class="muted su-note" hidden></p>
</section>
<section id="activity" aria-live="polite" hidden></section>
</div>
<main id="log" aria-live="polite"></main>
<button id="to-bottom" type="button" class="icon round" title="Jump to the newest message" aria-label="Jump to the newest message" hidden><span data-icon="arrow-down"></span></button>
<section id="view-tasks" class="wb-view" role="tabpanel" aria-labelledby="tab-tasks" hidden>
  <div class="wb-bar">
    <button type="button" class="icon wb-refresh" title="Read again" aria-label="Refresh"><span data-icon="refresh"></span></button>
  </div>
  <div class="wb-bar">
    <input id="tasks-filter" type="search" placeholder="Filter tasks" aria-label="Filter tasks">
    <span class="seg" id="tasks-status" role="group" aria-label="Status">
      <button type="button" data-st="" class="on">All</button>
      <button type="button" data-st="open">Open</button>
      <button type="button" data-st="in_progress">Doing</button>
      <button type="button" data-st="blocked">Blocked</button>
      <button type="button" data-st="done">Done</button>
    </span>
  </div>
  <div class="wb-bar tv-switchbar">
    <span class="seg tv-switch" id="tasks-views" role="group" aria-label="Task views">
      <button type="button" class="icon" data-tv="list" title="List: initiatives, epics and tasks as a tree" aria-label="List"><span data-icon="list"></span></button>
      <button type="button" class="icon" data-tv="board" title="Board: one column per status" aria-label="Board"><span data-icon="columns"></span></button>
      <button type="button" class="icon" data-tv="table" title="Table: sortable, with status, priority, assignee and deadline" aria-label="Table"><span data-icon="table"></span></button>
      <button type="button" class="icon" data-tv="timeline" title="Timeline: bars from start to deadline" aria-label="Timeline"><span data-icon="timeline"></span></button>
      <button type="button" class="icon" data-tv="graph" title="Graph: how each initiative breaks down" aria-label="Graph"><span data-icon="graph"></span></button>
      <button type="button" class="icon" data-tv="team" title="Team: members and who worked on what this week" aria-label="Team"><span data-icon="users"></span></button>
      <button type="button" class="icon" data-tv="activity" title="Activity: runs of the console (chats, background work, workflows)" aria-label="Activity"><span data-icon="activity"></span></button>
    </span>
  </div>
  <div id="tasks-summary" class="wb-summary"></div>
  <div id="tasks-list" class="wb-list"></div>
  <div id="tasks-host" class="tv-host" hidden></div>
</section>
<section id="view-kb" class="wb-view" role="tabpanel" aria-labelledby="tab-kb" hidden>
  <div class="wb-bar">
    <button type="button" class="icon wb-refresh" title="Read again" aria-label="Refresh"><span data-icon="refresh"></span></button>
  </div>
  <div class="wb-bar">
    <input id="kb-search" type="search" placeholder="Search id or title, e.g. ADR-0004 or cache" aria-label="Search the knowledge base">
  </div>
  <div id="kb-types" class="wb-chips" role="group" aria-label="Types"></div>
  <div id="kb-graph-wrap">
    <canvas id="kb-graph" aria-label="Knowledge graph: drag to move, wheel to zoom, double-click to fit"></canvas>
    <div class="kb-tools" role="group" aria-label="Graph view">
      <button id="kb-zoom-in" type="button" class="icon xs" title="Zoom in" aria-label="Zoom in"><span data-icon="plus"></span></button>
      <button id="kb-zoom-out" type="button" class="icon xs" title="Zoom out" aria-label="Zoom out"><span data-icon="minus"></span></button>
      <button id="kb-3d" type="button" class="icon xs" aria-pressed="false" title="Show the graph in 3D (drag to turn it); press again for the flat view" aria-label="3D view"><span data-icon="cube"></span></button>
      <button id="kb-fit" type="button" class="icon xs" title="Fit the whole graph into the view" aria-label="Fit the whole graph"><span data-icon="fit"></span></button>
    </div>
    <div id="kb-graph-note" class="muted"></div>
  </div>
  <div id="kb-legend" class="kb-legend" aria-label="Status colours"></div>
  <div id="kb-list" class="wb-list"></div>
</section>
<section id="view-video" class="wb-view" role="tabpanel" aria-labelledby="tab-video" hidden>
  <div id="tv-stage" class="tv-stage">
    <div id="tv-screen" class="tv-screen">
      <div class="tv-idle">
        <svg class="tv-logo" viewBox="12 12 96 96" role="img" aria-label="CorvinOS"><path fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" d="M28 40 L56 60 L28 80"/><rect fill="currentColor" x="66" y="72" width="30" height="9" rx="2"/><circle cx="80" cy="50" r="10" fill="#C9A227"/><circle cx="80" cy="50" r="10" fill="none" stroke="currentColor" stroke-width="2"/></svg>
        <p class="tv-ph">Describe your video below</p>
        <div class="tv-bar" aria-hidden="true"><span></span></div>
      </div>
    </div>
    <div class="tv-controls">
      <button type="button" id="tv-prev" class="icon" aria-label="Previous video" title="Previous video" disabled><span data-icon="back"></span></button>
      <button type="button" id="tv-next" class="icon" aria-label="Next video" title="Next video" disabled><span data-icon="goto"></span></button>
      <span id="tv-title" class="tv-title" aria-live="polite">CorvinTV</span>
      <button type="button" id="tv-revise" class="icon" aria-label="Change this video" title="Change this video: say what should be different" hidden><span data-icon="pencil"></span></button>
      <button type="button" id="tv-quality" class="icon" aria-label="Quality" title="Quality: what was measured in this video" aria-expanded="false" hidden><span data-icon="gauge"></span></button>
      <button type="button" id="tv-save" class="icon" aria-label="Save to this computer" title="Save to this computer" hidden><span data-icon="download"></span></button>
      <button type="button" id="tv-full" class="icon" aria-label="Full screen" title="Full screen" aria-pressed="false"><span data-icon="maximize"></span></button>
    </div>
    <div id="tv-quality-pop" hidden></div>
  </div>
  <section id="tv-make" class="tv-make" aria-label="Make a video">
    <div id="tv-jobs"></div>
    <form id="video-form" novalidate>
      <div id="tv-attach-bar" hidden></div>
      <div class="tv-ctx">
        <span id="tv-attach" class="ctx-actions" role="group" aria-label="Attach to the video" hidden>
          <button id="tv-attach-files" type="button" class="icon" title="Attach files the video is about (or drop them here)" aria-label="Attach files"><span data-icon="paperclip"></span></button>
          <button id="tv-attach-folder" type="button" class="icon" title="Attach a whole folder" aria-label="Attach a folder"><span data-icon="folder"></span></button>
        </span>
        <button id="tv-template" type="button" class="tv-chip" aria-haspopup="listbox" aria-expanded="false" aria-controls="tv-tiles" hidden><span class="tv-chip-icon"></span><span class="tv-chip-text"></span><span class="tv-chev" data-icon="chevron"></span></button>
        <label id="tv-style-chip" class="tv-chip" title="The look of the video" hidden><span data-icon="palette"></span><select id="tv-style" aria-label="Look"></select></label>
        <button id="tv-project" type="button" class="icon sm on" aria-pressed="true" aria-label="File the video in the project" hidden><span data-icon="projects"></span></button>
      </div>
      <div id="tv-templates" hidden>
        <div id="tv-tiles" class="tv-tiles" role="listbox" aria-label="Templates"></div>
        <p id="video-desc" class="muted"></p>
      </div>
      <select id="video-template" aria-label="Template" hidden></select>
      <div id="tv-options" hidden></div>
      <div class="tv-foot">
        <textarea id="video-task" rows="1" maxlength="4000" placeholder="Describe your video" title="Enter makes the video, Shift+Enter adds a new line." aria-label="What should the video be about?"></textarea>
        <button id="video-mic" type="button" class="icon round" aria-label="Voice input"><span data-icon="mic"></span></button>
        <button id="video-start" type="submit" class="primary icon round" aria-label="Make the video" title="Make the video (Enter)" disabled><span data-icon="send"></span></button>
      </div>
    </form>
    <p id="video-status" class="sr-only" role="status"></p>
    <div id="video-log" aria-live="polite"></div>
  </section>
  <section id="tv-list-mine" class="tv-mine" aria-label="My videos">
    <div class="wb-bar">
      <strong class="tv-mine-title">My videos <span id="tv-count-mine" class="tv-count"></span></strong>
      <span id="tv-storage" class="tv-store" hidden></span>
      <label class="tv-toggle" title="Play the next one automatically"><span data-icon="repeat"></span><input type="checkbox" id="video-mine-autoplay" aria-label="Play the next one automatically"></label>
      <button type="button" id="tv-studio" class="icon" aria-label="Open the studio" title="Studio: looks, images, canvas, code and settings of your videos (opens the console)" hidden><span data-icon="external"></span></button>
      <button type="button" class="icon wb-refresh" aria-label="Refresh the list" title="Refresh"><span data-icon="refresh"></span></button>
    </div>
    <div id="video-mine-list" class="wb-list"></div>
  </section>
</section>
<section id="view-projects" class="wb-view" role="tabpanel" aria-labelledby="tab-projects" hidden>
  <div class="wb-bar">
    <button id="proj-new" type="button" class="primary icon-text" title="New project from a template" aria-label="New project from a template"><span data-icon="folder-plus"></span><span class="bt-label">New</span></button>
    <button id="proj-folder" type="button" class="icon-text" title="Open a folder as a project: choose a folder, CorvinOS registers it and adds the knowledge base, tasks and rules. Your files stay as they are." aria-label="Open a folder as a project" hidden><span data-icon="folder-open"></span><span class="bt-label">Folder</span></button>
    <button type="button" class="icon wb-refresh" title="Read again" aria-label="Refresh"><span data-icon="refresh"></span></button>
  </div>
  <form id="proj-form" hidden>
    <label class="wz-row">Name <input id="proj-name" type="text" maxlength="120" required placeholder="My project"></label>
    <label class="wz-row">Template <select id="proj-template"></select></label>
    <p id="proj-desc" class="muted"></p>
    <div class="wz-row">Folder <span id="proj-where" class="muted">CorvinOS chooses (its projects folder)</span> <button id="proj-pick" type="button" hidden>Choose...</button></div>
    <label class="wz-row"><input id="proj-write" type="checkbox" checked> Let Corvin edit files in this project</label>
    <div class="setup-row"><button id="proj-create" type="submit" class="primary">Create and open</button><button id="proj-cancel" type="button">Cancel</button></div>
    <div id="proj-log" aria-live="polite"></div>
  </form>
  <div id="proj-list" class="wb-list"></div>
</section>
<section id="reader" class="wb-view" role="dialog" aria-label="Reader" hidden>
  <div class="wb-bar">
    <button id="reader-back" type="button" class="icon" title="Back" aria-label="Back"><span data-icon="back"></span></button>
    <span id="reader-id" class="rd-id"></span>
    <span class="set-actions">
      <button id="reader-graph" type="button" class="icon" title="Show in the graph" aria-label="Show in the graph"><span data-icon="graph"></span></button>
      <button id="reader-file" type="button" class="icon" title="Open the Markdown file in the editor" aria-label="Open the file"><span data-icon="file-code"></span></button>
      <button id="reader-ask" type="button" class="icon" title="Ask about this in the chat" aria-label="Ask in the chat"><span data-icon="chat"></span></button>
    </span>
  </div>
  <div id="reader-body"></div>
</section>
<div id="attach-bar" hidden></div>
<div class="ctx">
  <span class="ctx-actions" role="group" aria-label="Attach to the message">
    <button id="attach-files" type="button" class="icon sm" title="Attach files (or drop them here, or paste an image)" aria-label="Attach files"><span data-icon="paperclip"></span></button>
    <button id="attach-folder" type="button" class="icon sm" title="Attach a whole folder" aria-label="Attach a folder"><span data-icon="folder"></span></button>
    <button id="attach-sketch" type="button" class="icon sm" title="Draw a sketch and attach it (PNG for the model, plus the editable drawing)" aria-label="Draw a sketch"><span data-icon="pencil"></span></button>
    <button id="open-side-chat" type="button" class="icon sm" title="Open the side chat (idea board) - a second conversation next to this one; nothing you say there reaches the running agent unless you choose to send it" aria-label="Open side chat"><span data-icon="lightbulb"></span></button>
  </span>
  <span class="ctx-sep" aria-hidden="true"></span>
  <button id="ctx-toggle" type="button" class="icon sm on" aria-pressed="true" title="Editor context is sent with every message: the active file and your selection. Click to switch it off." aria-label="Editor context"><span data-icon="file-code"></span></button>
  <button id="ctx-label" type="button" class="ctx-chip" hidden title="Open this file in the editor"></button>
  <button id="proj-chip" type="button" class="ctx-chip proj-chip" aria-haspopup="listbox" aria-expanded="false" aria-controls="proj-pop" title="The project this chat works in: click to choose another"><span data-icon="projects"></span><span class="pc-text">No project</span></button>
</div>
<section id="proj-pop" hidden aria-label="Choose the project of this chat">
  <input id="proj-pop-filter" type="search" placeholder="Search projects" aria-label="Search projects" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="proj-pop-list" aria-expanded="false">
  <div id="proj-pop-list" role="listbox" aria-label="Projects"></div>
  <div class="pp-foot">
    <button id="proj-pop-none" type="button" class="link">No project for this chat</button>
    <button id="proj-pop-manage" type="button" class="link">Manage projects</button>
  </div>
</section>
<footer>
  <div id="slash" role="listbox" aria-label="Commands" hidden></div>
  <textarea id="input" rows="1" aria-label="Message"></textarea>
  <button id="mic" type="button" class="icon round" aria-label="Voice input"><span data-icon="mic"></span></button>
  <button id="call" type="button" class="icon round" aria-label="Start voice call" title="Start voice call" aria-pressed="false"><span data-icon="phone"></span></button>
  <button id="send" type="button" class="primary icon round" data-state="send" aria-label="Send"><span data-icon="send"></span></button>
</footer>
<script nonce="{{NONCE}}">{{ONBOARD_MODEL_JS}}</script>
<script nonce="{{NONCE}}">{{KB_REFS_JS}}</script>
<script nonce="{{NONCE}}">{{COST_CHIP_JS}}</script>
<script nonce="{{NONCE}}">{{SYNTAX_JS}}</script>
<script nonce="{{NONCE}}">{{MARKDOWN_JS}}</script>
<script nonce="{{NONCE}}">{{SLASH_JS}}</script>
<script nonce="{{NONCE}}">{{CHAT_JS}}</script>
<script nonce="{{NONCE}}">{{DRAWING_FORMAT_JS}}</script>
<script nonce="{{NONCE}}">{{DRAWING_CANVAS_JS}}</script>
<script nonce="{{NONCE}}">{{RICH_JS}}</script>
<script nonce="{{NONCE}}">{{ONBOARD_JS}}</script>
<script nonce="{{NONCE}}">{{GRAPH_LAYOUT_JS}}</script>
{{TV_SCRIPTS}}
<script nonce="{{NONCE}}">{{CORVINTV_JS}}</script>
<script nonce="{{NONCE}}">{{WORKBENCH_JS}}</script>
</body>
</html>
