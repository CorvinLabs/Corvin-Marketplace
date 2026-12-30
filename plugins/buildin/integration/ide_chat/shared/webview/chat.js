// Chat view shared by the VS Code and JetBrains hosts. It renders what the host
// relays from the CorvinOS console and sends user intents back; it holds no
// credentials and talks to no server itself. Message contract: docs/PROTOCOL.md.
(function () {
  "use strict";

  // ---- host bridge -------------------------------------------------------
  const queue = [];
  let hostPost = null;
  if (typeof acquireVsCodeApi === "function") {
    const api = acquireVsCodeApi();
    hostPost = (m) => api.postMessage(m);
  }
  function post(msg) {
    if (hostPost) hostPost(msg);
    else queue.push(msg);
  }
  window.__corvinPost = post; // used by onboard.js
  // JetBrains injects window.corvinHostPost(jsonString) after the page loads.
  window.addEventListener("corvin-host-ready", () => {
    if (typeof window.corvinHostPost !== "function") return;
    hostPost = (m) => window.corvinHostPost(JSON.stringify(m));
    while (queue.length) hostPost(queue.shift());
  });

  // ---- elements ----------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const log = $("log");
  const input = $("input");
  const sendBtn = $("send");
  const micBtn = $("mic");
  const speakBtn = $("speak");
  const chatSel = $("chats");
  const newBtn = $("new-chat");
  const delBtn = $("delete-chat");
  const statusEl = $("status");
  const ctxBtn = $("ctx-toggle");
  const ctxLabel = $("ctx-label");
  // The editor-context switch is a symbol, not a sentence; `checked` keeps the on/off state the rest of the file reads.
  const ctxToggle = {
    get checked() { return ctxBtn.getAttribute("aria-pressed") === "true"; },
    set checked(v) {
      ctxBtn.setAttribute("aria-pressed", String(!!v));
      ctxBtn.classList.toggle("on", !!v);
      // the tooltip says what happens now and what a click does; it followed the page's first state only
      ctxBtn.title = v
        ? "Editor context is sent with every message: the active file and your selection. Click to switch it off."
        : "Editor context is off: the active file and your selection are not sent. Click to switch it on.";
    },
  };
  const consoleBtn = $("open-console");
  const settingsBtn = $("open-settings");
  const settingsBox = $("settings");
  const setupBox = $("setup");
  const setupText = $("setup-text");
  const setupInstall = $("setup-install");
  const setupRepair = $("setup-repair");
  const setupShow = $("setup-show");
  const setupDiag = $("setup-diag");
  const setupClose = $("setup-close");
  const connBar = $("conn-bar");
  const model = window.CorvinOnboardModel;

  const state = {
    eff: null,                        // the console's cost-and-efficiency answer for the chat on screen (chip)
    conn: "connecting",
    sid: null,
    busy: false,
    recording: false,
    transcribing: false,
    voiceOut: true,
    lastSpeakAt: 0,             // when this view last asked for a spoken summary (its own live "voice" event is then not shown as a row)
    voiceIn: true,
    current: null,
    tools: new Map(),
    // Spoken summaries: only for an answer THIS view asked for (the console fans every running turn out to all views of the chat,
    // so a second IDE sees the same events), and only the newest request is ever played.
    asked: false,
    voiceClaims: false,         // the host lets the console decide which client speaks a turn: then a turn this view did not send may ask too
    spoken: "",                 // the turn (its text, when it has no id) last asked for: a replay asks nothing
    askedText: "",              // the question last sent from here, to find its answer when the connection was lost meanwhile
    speakSeq: 0,
    hostSpeakDone: false,       // the host said (state.speakDone) or showed that it sends speakDone; then no text fallback
    // Onboarding (setup view) and the connection row: the host's setup facts, its console address and the Claude Code check.
    setup: null,
    consoleUrl: "",
    consoleUi: undefined,     // the host's check of the console's web interface: undefined = not reported, null = not asked yet
    claude: null,
    ran: false,                 // this view saw a start or an install running: the steps are finished on "connecting" and "connected"
    connectError: "",           // an error the host reported while the chat was being opened after such a run
  };
  // rich.js (attachments, media, background tasks) builds on these; it loads right after this file.
  window.CorvinChatUi = {
    state, log, input, chatSel, post,
    scrollDown: (force) => scrollDown(force),
    renderMarkdown: (node, text) => renderMarkdownInto(node, text),
    updateControls: () => updateControls(),
    bubble: (role, text) => bubble(role, text),
    line: (cls, text) => line(cls, text),
    icon: (name) => icon(name),
    sendRecording: () => sendRecording(),
    /** Another tab with a text field of its own (CorvinTV) speaks and types like the chat: {input, mic, send, note}. */
    addComposer: (view, c) => { composers[view] = c; c.mic.addEventListener("click", () => toggleDictation()); updateControls(); },
    fold: (...a) => fold(...a),
  };
  const rich = () => window.CorvinRich || null;
  // The text fields that can be spoken into, by the tab they are in.
  const composers = { chat: { input, mic: micBtn, send: () => submit(), note: (text, cls) => line(cls === "err" ? "error" : "muted", text) } };
  // the console's own error sentences, said for a person (an attach refused while a project is being set up)
  const human = (text, project) => (window.CorvinOnboardModel ? window.CorvinOnboardModel.humanError(text, project) : text);

  // Foldable cards (setup check, background activity): the person's choice is remembered per card, in this view's own storage.
  function foldPref(key) { try { return localStorage.getItem(`corvinos.fold.${key}`) === "1"; } catch { return false; } }
  function fold(section, key, button) {
    const apply = (c) => {
      section.classList.toggle("collapsed", c);
      button.setAttribute("aria-expanded", String(!c));
    };
    apply(foldPref(key));
    button.addEventListener("click", () => {
      const c = !section.classList.contains("collapsed");
      try { localStorage.setItem(`corvinos.fold.${key}`, c ? "1" : "0"); } catch { /* unavailable: the choice lasts for this view only */ }
      apply(c);
    });
  }

  // ---- symbols instead of words on buttons (each button keeps a tooltip and an aria-label) --------------------------------------
  const ICONS = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    list: '<path d="M8.5 6.5h11M8.5 12h11M8.5 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01"/>',
    columns: '<rect x="4" y="5" width="4.6" height="14" rx="1"/><rect x="9.7" y="5" width="4.6" height="9" rx="1"/><rect x="15.4" y="5" width="4.6" height="12" rx="1"/>',
    table: '<rect x="4" y="5" width="16" height="14" rx="1.5"/><path d="M4 10h16M4 14.5h16M10 5v14"/>',
    timeline: '<path d="M4 7h9M8 12h10M6 17h7"/><path d="M4 4v16" opacity=".5"/>',
    users: '<circle cx="9" cy="9" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="8" r="2.4"/><path d="M16 13.4a4.6 4.6 0 0 1 4.5 4.1"/>',
    activity: '<path d="M3.5 12h4l2.5-6.5 4 13 2.5-6.5h4"/>',
    minus: '<path d="M5 12h14"/>',
    pin: '<path d="M12 17v5"/><path d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
    fit: '<path d="M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15"/>',
    speaker: '<path d="M4 10v4h4l5 4V6l-5 4H4z"/><path d="M16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/>',
    "speaker-off": '<path d="M4 10v4h4l5 4V6l-5 4H4z"/><path d="M17 9.5l4 5M21 9.5l-4 5"/>',
    sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    phone: '<path d="M5 4h4l2 5-2.500 1.500a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    send: '<path d="M12 19V5M5.5 11.5L12 5l6.5 6.5"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="1.5"/>',
    dots: '<circle cx="6" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="18" cy="12" r="1"/>',
    paperclip: '<path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8"/>',
    folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2H9l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z"/>',
    "folder-plus": '<path d="M3.5 7.5a2 2 0 0 1 2-2H9l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12h9.4l.8-12M10 11v5M14 11v5"/>',
    external: '<path d="M14 4.5h5.5V10M19.5 4.5L11 13M17 14v4.5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1H10"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    download: '<path d="M12 4.5v10M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>',
    play: '<path d="M8 5.5v13l10-6.5z"/>',
    "layout-left": '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M10 5v14"/>',
    "layout-right": '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M14 5v14"/>',
    chevron: '<path d="M6.5 9.5L12 15l5.5-5.5"/>',
    cube: '<path d="M12 3.5l7.5 4.2v8.6L12 20.5l-7.5-4.2V7.7z"/><path d="M4.5 7.7L12 12l7.5-4.3M12 12v8.5"/>',
    "plane": '<path d="M4 8l8-3.5L20 8l-8 3.5z"/><path d="M4 12.5l8 3.5 8-3.5M4 16.5l8 3.5 8-3.5" opacity=".6"/>',
    "folder-open": '<path d="M3.5 18.5l2.2-8a1.5 1.5 0 0 1 1.4-1.1H20l-2.2 8.2a1.5 1.5 0 0 1-1.4 1.1z"/><path d="M3.5 18.5V6.5a2 2 0 0 1 2-2H9l2 2.2h6a2 2 0 0 1 2 2v.7"/>',
    "list-tree": '<path d="M4 6h4M4 12h4M4 18h4M12 6h8M12 12h8M12 18h8"/>',
    "file-code": '<path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10.5A.5.5 0 0 1 6.5 20V4a.5.5 0 0 1 .5-.5z"/><path d="M14 3.5V8h4.5M10.5 12.5l-1.7 1.7 1.7 1.7M13.5 12.5l1.7 1.7-1.7 1.7"/>',
    diff: '<path d="M8.5 4.5v8M4.5 8.5h8"/><path d="M12 17.5h7.5"/>',
    goto: '<path d="M5 12h12M12 6.5l5.5 5.5-5.5 5.5"/>',
    "layout-tab": '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 10h16"/>',
    maximize: '<path d="M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15"/>',
    minimize: '<path d="M9 4.5V9H4.5M19.5 9H15V4.5M15 19.5V15h4.5M4.5 15H9v4.5"/>',
    chat: '<path d="M5 5.5h14a1 1 0 0 1 1 1V15a1 1 0 0 1-1 1h-8l-4.5 3.5V16H5a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1z"/>',
    tasks: '<path d="M9.5 6.5h10M9.5 12h10M9.5 17.5h10"/><path d="M4 6.5l1.3 1.3L7.5 5.3M4 12l1.3 1.3L7.5 10.8"/><circle cx="5.5" cy="17.5" r="1.3"/>',
    graph: '<circle cx="6" cy="7" r="2.2"/><circle cx="18" cy="6" r="2.2"/><circle cx="12" cy="17.5" r="2.2"/><path d="M8 8l2.9 7.6M16.4 7.6l-3.3 8M8.2 6.8l7.6-.6"/>',
    book: '<path d="M5 4.5h9.5a2 2 0 0 1 2 2V19.5H7a2 2 0 0 1-2-2z"/><path d="M5 17.5a2 2 0 0 1 2-2h9.5M19 7v12.5"/>',
    refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="M15.5 15.5l4 4"/>',
    "arrow-down": '<path d="M12 5v14M5.5 12.5L12 19l6.5-6.5"/>',
    back: '<path d="M19 12H5M11 5.5L4.5 12l6.5 6.5"/>',
    projects: '<rect x="4" y="4.5" width="7" height="7" rx="1.5"/><rect x="13" y="4.5" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><path d="M16.5 13.5v6M13.5 16.5h6"/>',
    // CorvinTV: its templates and its buttons
    route: '<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8.2 18H15a3.2 3.2 0 0 0 0-6.4H9a3.2 3.2 0 0 1 0-6.4h6.8"/>',
    bug: '<rect x="8" y="8" width="8" height="11" rx="4"/><path d="M9.5 8a2.5 2.5 0 0 1 5 0M4 13h4M16 13h4M5 7.5l3.2 2.2M19 7.5l-3.2 2.2M5.5 19l2.8-2M18.500 19l-2.8-2M12 11v8"/>',
    cap: '<path d="M2.500 9.500L12 5l9.500 4.500L12 14z"/><path d="M6.500 11.500V16c1.500 1.600 3.400 2.300 5.500 2.300s4-.7 5.500-2.300v-4.500M21.500 9.500V15"/>',
    briefcase: '<rect x="3.500" y="7.500" width="17" height="12" rx="2"/><path d="M9 7.500V5.500a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3.500 12.500h17M12 11.500v2"/>',
    help: '<circle cx="12" cy="12" r="8.500"/><path d="M9.700 9.500a2.400 2.400 0 1 1 3.500 2.200c-.8.4-1.200.9-1.200 1.800M12 16.800h.01"/>',
    megaphone: '<path d="M4 10v4h3l9 4.500v-13L7 10z"/><path d="M7.500 14l1.200 5h2.300l-1-4M19 9.500a4 4 0 0 1 0 5"/>',
    alert: '<path d="M12 4.500l8.500 15h-17z"/><path d="M12 10.500v4M12 17h.01"/>',
    tag: '<path d="M4 4.500h7.500l8.500 8.500-7 7L4.500 11.500z"/><circle cx="8.500" cy="8.800" r="1.200"/>',
    flask: '<path d="M9.500 4h5M10.500 4v6L5 18.500a1 1 0 0 0 .9 1.500h12.200a1 1 0 0 0 .9-1.500L13.500 10V4M7.800 14.500h8.400"/>',
    layers: '<path d="M12 4l8.500 4.500L12 13 3.500 8.500z"/><path d="M3.500 12.500L12 17l8.500-4.500M3.500 16.200L12 20.700l8.500-4.500"/>',
    steps: '<path d="M4 19.500h4.500V15H13v-4.500h4.500V6H21"/>',
    globe: '<circle cx="12" cy="12" r="8.500"/><path d="M3.500 12h17M12 3.500c2.500 2.500 3.600 5.400 3.600 8.500s-1.100 6-3.600 8.500c-2.500-2.500-3.600-5.400-3.600-8.500S9.500 6 12 3.500z"/>',
    film: '<rect x="3.500" y="5" width="17" height="14" rx="2"/><path d="M8 5v14M16 5v14M3.500 9.700H8M3.500 14.300H8M16 9.700h4.500M16 14.300h4.500"/>',
    palette: '<path d="M12 3.500a8.500 8.500 0 0 0 0 17c1.300 0 1.800-.8 1.800-1.700 0-1.300-1-1.500-1-2.500 0-.9.700-1.500 1.700-1.500h2a4 4 0 0 0 4-4c0-4-3.800-7.300-8.500-7.300z"/><path d="M7.500 12h.01M9.500 8h.01M14.500 8h.01"/>',
    clock: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3.500 2"/>',
    pencil: '<path d="M4.500 19.500l1-4L16 5l3 3L8.500 18.500z"/><path d="M14 7l3 3"/>',
    check: '<path d="M5 12.500l4.500 4.500L19 7.500"/>',
    gauge: '<path d="M4.500 17.500a8.500 8.500 0 1 1 15 0"/><path d="M12 14.500l4-5M12 14.500h.01"/>',
    repeat: '<path d="M4.500 11V9.500a3 3 0 0 1 3-3h11M15.500 3.500l3 3-3 3M19.500 13v1.500a3 3 0 0 1-3 3h-11M8.500 20.500l-3-3 3-3"/>',
    video: '<rect x="4" y="6.5" width="12" height="11" rx="1.5"/><path d="M16 10.5l4-2.3v7.6l-4-2.3z"/>',
    lightbulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-6 6c0 2.5 1.5 3.8 2.3 4.6.5.5.7 1 .7 1.4v1h6v-1c0-.4.2-.9.7-1.4C16.5 12.8 18 11.5 18 9a6 6 0 0 0-6-6z"/>',
  };
  function icon(name) {
    return `<svg class="svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ""}</svg>`;
  }
  function setIcon(btn, name, label) {
    btn.innerHTML = icon(name);                     // static markup from the table above, never text from a message
    if (label) btn.setAttribute("aria-label", label);
  }
  for (const el of document.querySelectorAll("[data-icon]")) el.innerHTML = icon(el.dataset.icon);

  // Native controls (the audio player of a voice summary, scroll bars, form fields) follow `color-scheme`, not our colours: left alone
  // they are drawn light on a dark IDE. The scheme is taken from the brightness of the background the host's theme gives the page, and
  // re-read when the host changes theme (VS Code changes the classes of <body>; JetBrains reloads the page).
  function applyColorScheme() {
    const m = /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(getComputedStyle(document.body).backgroundColor);
    if (!m) return;
    const lum = (0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3]) / 255;
    document.documentElement.style.colorScheme = lum < 0.5 ? "dark" : "light";
    document.documentElement.dataset.scheme = lum < 0.5 ? "dark" : "light";      // the code colours (chat.css) follow it
  }
  applyColorScheme();
  new MutationObserver(applyColorScheme).observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
  new MutationObserver(applyColorScheme).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });

  // ---- rendering ---------------------------------------------------------
  // The chat follows the newest message. Whether the person is "at the end" is decided from their own scrolling, BEFORE new content
  // lands: measuring after a large block (an answer, a diff, a history) was appended read as "scrolled up" and stopped following.
  // Scrolled up on purpose, the view stays put and a button offers the way back down.
  let stick = true;
  const toBottom = $("to-bottom");
  const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  function placeToBottom() {
    if (!toBottom) return;
    toBottom.hidden = stick || log.offsetParent === null;
    if (!toBottom.hidden) {
      const r = log.getBoundingClientRect();
      toBottom.style.top = `${Math.max(r.top + 8, r.bottom - 44)}px`;
    }
  }
  function pin() {
    log.scrollTop = log.scrollHeight;
  }
  // While a history is built (renderHistory, "Show earlier messages") its messages go into a detached fragment and nothing is measured:
  // a scroll per message forced a layout per message, which made a long history quadratic (4000 messages froze the view for a minute).
  let sink = null;
  const put = (node) => (sink || log).appendChild(node);
  function scrollDown(force) {
    if (sink) return;
    if (force === true) stick = true;
    if (stick) pin();
    placeToBottom();
  }
  log.addEventListener("scroll", () => {
    if (log.offsetParent === null) return;          // a hidden view reports 0/0/0, which is not the person's choice
    stick = atEnd();
    placeToBottom();
  }, { passive: true });
  // Content that grows on its own (a picture that loads, a card that unfolds, a re-rendered answer) keeps the end in view too.
  new MutationObserver(() => { if (stick) requestAnimationFrame(pin); placeToBottom(); })
    .observe(log, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["open", "class", "hidden"] });
  log.addEventListener("load", () => { if (stick) pin(); }, true);
  window.addEventListener("resize", () => { if (stick) pin(); placeToBottom(); });
  if (toBottom) toBottom.addEventListener("click", () => scrollDown(true));

  function line(cls, text) {
    const d = document.createElement("div");
    d.className = `line ${cls}`;
    d.textContent = text;
    put(d);
    scrollDown();
    return d;
  }

  function addCodeActions(container) {
    container.querySelectorAll(".md-pre").forEach((wrap) => {
      if (wrap.querySelector(".code-actions")) return;
      const bar = document.createElement("div");
      bar.className = "code-actions";
      const code = () => wrap.querySelector("code")?.textContent ?? "";
      const mk = (label, title, fn) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.title = title;
        b.addEventListener("click", fn);
        bar.appendChild(b);
      };
      mk("Copy", "Copy to clipboard", () => post({ type: "copy", text: code() }));
      mk("Insert", "Insert at the cursor in the active editor", () => post({ type: "insert", text: code() }));
      wrap.prepend(bar);
    });
  }

  // Very long text is shown as plain text; a renderer failure never loses the text.
  const MAX_MARKDOWN_CHARS = 200000;
  function renderMarkdownInto(node, text) {
    if (text.length > MAX_MARKDOWN_CHARS) {
      node.textContent = text;
      return;
    }
    try {
      const frag = window.CorvinMarkdown.render(text);
      node.textContent = "";
      node.appendChild(frag);
      addCodeActions(node);
      linkifyRefs(node);
    } catch {
      node.textContent = text;
    }
  }

  // The time of a message: the recorded one when the console has it (seconds or milliseconds), otherwise now.
  function clock(ts) {
    const n = Number(ts);
    const d = Number.isFinite(n) && n > 0 ? new Date(n > 1e12 ? n : n * 1000) : new Date();
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  // A message is a row: an avatar (answers only) and a column with the role line, then the text, tool calls and files of that message.
  // `node` is the column, so everything the rest of the view appends to a message lands in the right place.
  function bubble(role, text, ts) {
    const outer = document.createElement("div");
    outer.className = `msg ${role}`;
    if (role === "assistant") {
      const av = document.createElement("div");
      av.className = "av";
      av.setAttribute("aria-hidden", "true");
      outer.appendChild(av);
    }
    const col = document.createElement("div");
    col.className = "col";
    const meta = document.createElement("div");
    meta.className = "meta";
    const who = document.createElement("span");
    who.className = "role";
    who.textContent = role === "user" ? "You" : "Corvin";
    const when = document.createElement("span");
    when.className = "time";
    when.textContent = clock(ts);
    meta.append(who, when);
    const body = document.createElement("div");
    body.className = "body";
    if (role === "assistant") renderMarkdownInto(body, text ?? "");
    else body.textContent = text ?? "";
    col.append(meta, body);
    outer.appendChild(col);
    put(outer);
    scrollDown();
    return { node: col, outer, body, text: text ?? "", all: text ?? "", timer: null, split: false };
  }

  // A note to the running answer: a message of the person's own, in the side chat's colour. One the answer can no longer
  // take is sent as an ordinary message once that answer is finished - nothing typed is lost.
  const notes = new Map();          // clientId -> { shown, text }
  const resend = [];
  function noteBubble(text, ts) {
    const b = bubble("user", text, ts);
    b.outer.classList.add("note");
    b.outer.querySelector(".role").textContent = "You \u00b7 note to the running answer";
    return b;
  }
  function sendNote(text) {
    const clientId = `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    stick = true;
    notes.set(clientId, { shown: noteBubble(text), text });
    post({ type: "btw", text, clientId });
  }
  function noteState(clientId, status, reason) {
    const n = notes.get(clientId);
    if (!n) return false;
    notes.delete(clientId);
    if (status === "undelivered") {
      resend.push(n);
      if (!state.busy) setTimeout(flushNotes, 0);
    } else if (status === "refused") {
      n.shown.outer.classList.add("refused");
      n.shown.outer.querySelector(".role").textContent = `You \u00b7 note not sent${reason ? `: ${reason}` : ""}`;
    }
    return true;
  }
  function flushNotes() {
    if (state.busy || !resend.length || state.conn !== "connected") return;
    const all = resend.splice(0);
    for (const n of all) n.shown.outer.remove();
    const text = all.map((n) => n.text).join("\n\n");
    stick = true;
    bubble("user", text);
    post({ type: "send", text, includeContext: ctxToggle.checked, attachments: [] });
    state.asked = true;
    state.askedText = text;
    setBusy(true);
    currentAssistant();
  }

  // Text that arrives after a tool call goes into a new segment below that call.
  function segmentFor(cur) {
    if (cur.split) {
      clearTimeout(cur.timer);
      cur.timer = null;
      renderMarkdownInto(cur.body, cur.text);
      const body = document.createElement("div");
      body.className = "body";
      cur.node.appendChild(body);
      cur.body = body;
      cur.text = "";
      cur.split = false;
    }
    return cur;
  }

  function currentAssistant() {
    if (!state.current) {
      state.current = bubble("assistant", "");
      state.current.outer.classList.add("streaming");      // dots until the first words, then a cursor at the end of the text
    }
    return state.current;
  }

  // Long answers are shown as plain text while they stream and rendered once at the end, so the
  // repeated Markdown pass cannot freeze the view.
  const LIVE_MARKDOWN_CHARS = 20000;
  function scheduleRender(cur) {
    if (cur.timer) return;
    cur.timer = setTimeout(() => {
      cur.timer = null;
      if (cur.text.length > LIVE_MARKDOWN_CHARS) cur.body.textContent = cur.text;
      else renderMarkdownInto(cur.body, cur.text);
      scrollDown();
    }, cur.text.length > LIVE_MARKDOWN_CHARS ? 400 : 80);
  }

  function summariseInput(input) {
    if (input == null) return "";
    if (typeof input === "string") return input;
    for (const k of ["file_path", "path", "command", "pattern", "url", "query", "description"]) {
      if (typeof input[k] === "string") return input[k];
    }
    return "";
  }

  function toolBlock(name, input, id) {
    const d = document.createElement("details");
    d.className = "tool";
    const s = document.createElement("summary");
    const sum = summariseInput(input);
    const obj = input && typeof input === "object" ? input : null;
    // A shell tool's command is shown as the code it is: coloured, with its real line breaks, instead of one line of JSON.
    const command = obj && typeof obj.command === "string" ? obj.command : null;
    const shell = /powershell|pwsh/i.test(name || "") ? "powershell" : "bash";
    s.append(`${name || "tool"}${sum ? " · " : ""}`);
    if (sum) {
      const sc = document.createElement("span");
      if (window.CorvinSyntax) window.CorvinSyntax.highlight(sc, sum.slice(0, 120), command !== null && sum === command ? shell : null);
      else sc.textContent = sum.slice(0, 120);
      s.appendChild(sc);
    }
    d.appendChild(s);
    const codePre = (txt, lang, testId) => {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      const shown = txt.length > 6000 ? `${txt.slice(0, 6000)}\n...` : txt;
      if (window.CorvinSyntax) window.CorvinSyntax.highlight(code, shown, lang); else code.textContent = shown;
      if (testId) pre.dataset.part = testId;
      pre.appendChild(code);
      d.appendChild(pre);
    };
    if (command !== null) {
      codePre(command, shell, "command");
      const rest = Object.fromEntries(Object.entries(obj).filter(([k]) => k !== "command"));
      if (Object.keys(rest).length) codePre(JSON.stringify(rest, null, 2), "json", "params");
    } else if (input != null) {
      let txt;
      try { txt = typeof input === "string" ? input : JSON.stringify(input, null, 2); } catch { txt = String(input); }
      codePre(txt, typeof input === "string" ? null : "json", "params");
    }
    d._input = input;
    const fp = input && typeof input === "object" && typeof input.file_path === "string" ? input.file_path : "";
    if (fp) {
      const row = document.createElement("div");
      row.className = "tool-file";
      row.appendChild(fileButton(fp, 0));
      d.insertBefore(row, d.children[1] || null);
    }
    if (state.current) state.current.node.appendChild(d);
    else put(d);
    if (id) state.tools.set(String(id), d);
    scrollDown();
    return d;
  }

  // A path the person can click: it opens in the IDE's own editor (the host checks the file is inside the open folders).
  function fileButton(filePath, line, label) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "file-ref";
    b.dataset.path = filePath;
    if (line) b.dataset.line = String(line);
    b.textContent = label || filePath;
    b.title = `${filePath}${line ? `:${line}` : ""} - open in the editor`;
    return b;
  }

  // Unified diff text of the console ("@@ -a,b +c,d @@" then lines starting with a space, + or -) as rows with real file line numbers.
  function parseDiff(text) {
    const rows = [];
    let oldN = 0, newN = 0, add = 0, del = 0;
    for (const ln of String(text).split("\n")) {
      const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(ln);
      if (h) { oldN = +h[1]; newN = +h[2]; rows.push({ k: "hunk", text: ln }); continue; }
      if (ln.startsWith("\\")) continue;                                  // "\ No newline at end of file"
      if (ln.startsWith("+")) { rows.push({ k: "add", n: newN, text: ln.slice(1) }); newN++; add++; }
      else if (ln.startsWith("-")) { rows.push({ k: "del", n: oldN, at: newN, text: ln.slice(1) }); oldN++; del++; }
      else if (ln.length) { rows.push({ k: "ctx", n: newN, text: ln.slice(1) }); oldN++; newN++; }
    }
    return { rows, add, del };
  }

  const MAX_DIFF_ROWS = 4000;
  function toolDiff(ev) {
    const d = state.tools.get(String(ev.id ?? ""));
    const host = d ?? toolBlock("change", null, ev.id);
    const box = document.createElement("div");
    box.className = "diffv";
    const filePath = host._input && typeof host._input === "object" && typeof host._input.file_path === "string" ? host._input.file_path : "";
    if (typeof ev.diff === "string") {
      const { rows, add, del } = parseDiff(ev.diff);
      const lang = window.CorvinSyntax ? window.CorvinSyntax.languageForPath(filePath) : null;
      const head = document.createElement("div");
      head.className = "diff-head";
      const stats = document.createElement("span");
      stats.className = "diff-stats";
      const a = document.createElement("span"); a.className = "add"; a.textContent = `+${add}`;
      const r = document.createElement("span"); r.className = "del"; r.textContent = `-${del}`;
      stats.append(a, " ", r);
      head.appendChild(filePath ? fileButton(filePath, 0) : document.createTextNode("Change"));
      head.appendChild(stats);
      if (filePath) {
        const first = rows.find((x) => x.k === "add" || x.k === "del");
        const open = document.createElement("button");
        open.type = "button";
        open.className = "icon xs diff-open";
        open.innerHTML = icon("diff");
        open.title = "Open this change as a side-by-side diff in the editor";
        open.setAttribute("aria-label", "Open the diff in the editor");
        open.addEventListener("click", () => post({ type: "openDiff", path: filePath, diff: String(ev.diff).slice(0, 200000), truncated: ev.diff_truncated === true, line: first ? (first.n || first.at || 1) : 1 }));
        head.appendChild(open);
      }
      box.appendChild(head);
      const body = document.createElement("div");
      body.className = "diff-body";
      for (const row of rows.slice(0, MAX_DIFF_ROWS)) {
        const el = document.createElement("div");
        if (row.k === "hunk") { el.className = "dl hunk"; el.textContent = row.text; body.appendChild(el); continue; }
        el.className = `dl ${row.k}`;
        const ln = document.createElement("span"); ln.className = "ln"; ln.textContent = row.k === "del" ? "" : String(row.n);
        const sg = document.createElement("span"); sg.className = "sg"; sg.textContent = row.k === "add" ? "+" : row.k === "del" ? "-" : " ";
        const tx = document.createElement("span"); tx.className = "tx";
        if (window.CorvinSyntax && lang) window.CorvinSyntax.highlight(tx, row.text, lang); else tx.textContent = row.text;
        el.append(ln, sg, tx);
        if (filePath) {
          el.dataset.path = filePath;
          el.dataset.line = String(row.k === "del" ? Math.max(1, row.at || 1) : row.n);
          el.classList.add("go");
          el.title = `Go to ${filePath}:${el.dataset.line}`;
        }
        body.appendChild(el);
      }
      if (rows.length > MAX_DIFF_ROWS) {
        const more = document.createElement("div");
        more.className = "dl hunk";
        more.textContent = `... ${rows.length - MAX_DIFF_ROWS} more lines not shown`;
        body.appendChild(more);
      }
      if (ev.diff_truncated) {
        const more = document.createElement("div");
        more.className = "dl hunk";
        more.textContent = "The console shortened this change; the full diff is in the file.";
        body.appendChild(more);
      }
      box.appendChild(body);
    } else {
      const note = document.createElement("div");
      note.className = "dl hunk";
      note.textContent = ev.diff_withheld ? `Diff not shown (${ev.diff_withheld})` : "Changed";
      box.appendChild(note);
    }
    host.appendChild(box);
    host.classList.add("has-diff");           // the diff says it better than the raw tool input
    host.open = true;
    scrollDown();
  }

  // Paths and names in an answer are links into the IDE: `src/app.py:42` opens the file at that line, a name such as `parse_rows`
  // or `Parser.run()` asks the IDE's own symbol search, and a knowledge id (ADR-0042, T-0007, corvin://kb/<project>/ADR-0001,
  // kb:<uid>) opens the entity in the Knowledge reader (workbench.js). What is a reference is decided by the ONE grammar of
  // kb-refs.js (Corvin-Knowledge ADR-2351), never by a regex of this file. Text only, never markup.
  const Refs = window.CorvinKbRefs;
  /** The text a kb-ref button hands to CorvinWorkbench.openId: the id, the qualified form or kb:<uid>, as the grammar matched it. */
  function entityRef(r) {
    if (r.kind === "qualified") return `corvin://kb/${r.project}/${r.ref}`;
    if (r.kind === "uid") return `kb:${r.value}`;
    return r.value;
  }
  function kbButton(r, label) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "kb-ref";
    b.dataset.kbid = entityRef(r);
    b.textContent = label;
    b.title = `Open ${b.dataset.kbid} in the knowledge reader`;
    return b;
  }
  /** One text node with its references as buttons; `kinds` limits which kinds become buttons. */
  function linkifyText(n, kinds) {
    const text = n.nodeValue;
    if (!text || text.length < 4) return;
    let last = 0, frag = null;
    for (const r of Refs.scan(text)) {
      if (!kinds.has(r.kind)) continue;
      const label = text.slice(r.start, r.end);
      let node = null;
      if (Refs.isEntity(r)) node = window.CorvinWorkbench ? kbButton(r, label) : null;
      else if (r.kind === "path") node = fileButton(r.path, r.line || 0, label);
      else if (r.kind === "repoPath") node = fileButton(`repo:${r.repo}/${r.path}`, r.line || 0, label);   // the host maps the repo to its folder
      else if (r.kind === "symbol" && r.path) node = fileButton(r.path, 0, label);
      if (!node) continue;
      frag = frag || document.createDocumentFragment();
      if (r.start > last) frag.appendChild(document.createTextNode(text.slice(last, r.start)));
      frag.appendChild(node);
      last = r.end;
    }
    if (frag) {
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      n.replaceWith(frag);
    }
  }
  function textNodes(root, skip) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest(skip) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  }
  const PROSE_KINDS = new Set(["id", "qualified", "uid", "submodule", "path", "repoPath", "symbol"]);
  const ENTITY_KINDS = new Set(["id", "qualified", "uid", "submodule"]);
  // Knowledge ids only (paths are left alone): what the reader's Markdown gets, and ids inside inline code.
  function linkifyIds(root) {
    if (!window.CorvinWorkbench) return;
    for (const n of textNodes(root, "a, button, pre, .code-actions")) linkifyText(n, ENTITY_KINDS);
  }
  function linkifyRefs(root) {
    for (const n of textNodes(root, "a, button, pre, .code-actions, code.md-code")) linkifyText(n, PROSE_KINDS);
    linkifyIds(root);
    for (const c of root.querySelectorAll("code.md-code")) {
      if (c.closest("a, button") || c.querySelector("button")) continue;
      const t = c.textContent.trim();
      const r = Refs.parseRef(t, { context: "inline-code" });
      if (r && (r.kind === "path" || r.kind === "repoPath" || (r.kind === "symbol" && r.path))) {
        const p = r.kind === "repoPath" ? `repo:${r.repo}/${r.path}` : r.path;
        c.replaceWith(Object.assign(fileButton(p, r.line || 0, t), { className: "file-ref in-code" }));
      } else if (r && r.kind === "symbol") {
        c.classList.add("sym-ref");
        c.dataset.symbol = r.value;
        c.title = `Find ${c.dataset.symbol} in the project`;
      }
    }
  }

  const squeeze = (t) => String(t || "").replace(/\s+/g, "");
  const summaries = new Map();       // request id -> { sid, key, node }: where the player belongs once its audio arrives

  /**
   * Asks the host for the spoken summary of a finished answer. A question sent from here always asks. So does a turn this view only
   * watched (the chat was reopened while the answer ran): the console grants a turn to one client, so nobody speaks it twice.
   */
  function requestSummary(cur) {
    const text = cur.result || cur.all;
    const turn = cur.turn || text;
    if (state.onCall || !state.voiceOut || !text.trim()) return;
    if (!state.asked && (!state.voiceClaims || turn === state.spoken)) return;
    state.spoken = turn;
    state.lastSpeakAt = Date.now();
    const id = ++state.speakSeq;
    summaries.set(id, { sid: state.sid, key: squeeze(text), node: cur.node });
    if (state.asked) setSpeaking(true);
    post({ type: "speak", text, id, ...(state.asked ? {} : { origin: false }) });
  }

  /** Remembers what a summary of this answer can be recognised by: its text blocks, when it ended (seconds), its turn. */
  function markAnswer(node, blocks, at, turn) {
    const texts = blocks.map(squeeze).filter(Boolean);
    node.corvinAnswer = { all: texts.join(""), last: texts.at(-1) || "", texts, at, turn: turn || "" };
  }
  const answers = () => [...log.querySelectorAll(".msg.assistant:not(.streaming) > .col")].filter((n) => n.corvinAnswer).reverse();
  /** The newest answer that IS this text; else the one that closes with it; else the one that holds it as a block (a note followed). */
  function answerNode(key, taken) {
    const free = key ? answers().filter((n) => !taken || !taken.has(n)) : [];
    return free.find((n) => n.corvinAnswer.all === key) || free.find((n) => n.corvinAnswer.last === key) || free.find((n) => n.corvinAnswer.texts.includes(key)) || null;
  }
  /** The console names the turn of a recording, or when its task ended; without either it is the newest answer. */
  function recordingNode(ev) {
    const all = answers();
    if (ev.turn_id) { const n = all.find((x) => x.corvinAnswer.turn === ev.turn_id); if (n) return n; }
    if (ev.completed_at) return all.find((x) => x.corvinAnswer.at <= ev.completed_at + 5) || null;
    return all[0] || null;
  }

  /** The answer to a question asked here ended while the connection was lost: its summary is asked for from the record. */
  function summaryAfterReload(turns) {
    if (!state.asked || state.busy || turns.length < 2) return;
    const [q, a] = turns.slice(-2);
    const text = (t) => (Array.isArray(t.parts) ? t.parts : []).filter((p) => p && p.kind === "text" && typeof p.text === "string" && p.text.trim()).map((p) => p.text);
    if (a.role !== "assistant" || q.role !== "user" || !text(q).join("\n").includes(state.askedText)) return;      // it still runs, or was never sent
    const node = answers()[0];
    const spoken = (a.parts || []).some((p) => p && /^voice\b/.test(p.label || "") && /^voice\//.test(p.path || ""));
    if (node && !spoken && text(a).length) requestSummary({ result: text(a).at(-1), all: "", node });
    state.asked = false;
  }

  function finishTurn() {
    const cur = state.current;
    if (cur) {
      clearTimeout(cur.timer);
      cur.timer = null;
      renderMarkdownInto(cur.body, cur.text);
      cur.outer.classList.remove("streaming");
      markAnswer(cur.node, [cur.result || cur.all], Date.now() / 1000, cur.turn);
      requestSummary(cur);
      state.asked = false;                           // one question, one summary: a replay of this turn is silent
    }
    state.current = null;
    setBusy(false);
  }

  // Ends the current answer without speaking it (connection replaced or lost).
  function abandonTurn(note) {
    const cur = state.current;
    if (cur) {
      clearTimeout(cur.timer);
      cur.timer = null;
      renderMarkdownInto(cur.body, cur.text);
      cur.outer.classList.remove("streaming");
      if (note) cur.node.dataset.interrupted = "1";
    }
    state.current = null;
    setBusy(false);
  }

  function handleEvent(ev) {
    switch (ev.type) {
      case "ready":
        break;
      case "delta": {
        if (typeof ev.text !== "string") break;
        setBusy(true);
        const cur = segmentFor(currentAssistant());
        cur.text += ev.text;
        cur.all += ev.text;
        scheduleRender(cur);
        break;
      }
      case "result": {
        const cur = currentAssistant();
        // The text the console files the recording under (its voice_key): speaking anything else loses the player at the next reload.
        if (!ev.interim && typeof ev.text === "string" && ev.text.trim()) { cur.result = ev.text; cur.turn = typeof ev.turn_id === "string" ? ev.turn_id : ""; }
        if (!cur.all.trim() && typeof ev.text === "string" && ev.text.trim()) {
          segmentFor(cur);
          cur.text = ev.text;
          cur.all = ev.text;
          scheduleRender(cur);
        }
        break;
      }
      case "tool_use": {
        setBusy(true);
        const cur = currentAssistant();
        toolBlock(String(ev.name ?? "tool"), ev.input, ev.id);
        cur.split = true;
        break;
      }
      case "turn_attach": {
        // The console replays a turn that is still running (after a reconnect, or one started
        // elsewhere): drop a partial answer cut off by the lost connection, then show the replay.
        const own = state.current;
        if (!own) log.querySelectorAll('[data-interrupted="1"]').forEach((n) => (n.closest(".msg") ?? n).remove());
        // the own question's answer row, still only dots: the replay takes its place instead of leaving an empty row above it
        if (own && !own.all.trim() && !own.node.querySelector(".tool, .artifact")) {
          clearTimeout(own.timer);
          own.outer.remove();
          state.current = null;
        }
        abandonTurn(false);
        setBusy(true);
        currentAssistant();
        if (ev.truncated) line("muted", "Part of this answer is shown when it is finished.");
        break;
      }
      case "turn_resync":
        line("muted", "The view fell behind; the full answer is shown when it is finished.");
        break;
      case "tool_diff":
        toolDiff(ev);
        break;
      case "error":
        line("error", String(ev.message ?? "Error"));
        break;
      case "notice":
      case "info":
        if (ev.message) line("muted", String(ev.message).trim());
        break;
      case "btw_undelivered":
        // a note of another window or client is only mentioned; this view's own is sent again as a message
        if (!noteState(ev.client_id, "undelivered")) line("muted", "A note was not delivered: the answer had already finished.");
        break;
      case "btw_flushed":
        notes.delete(ev.client_id);
        break;
      case "btw_status":
        line("muted", `Note: ${String(ev.status ?? "")}`);
        break;
      case "artifact":
        if (rich()) rich().artifact(ev);
        else line("muted", `File: ${String(ev.name ?? ev.path ?? "artifact")}`);
        break;
      case "voice":
        // The console pushes a "voice" event for every summary it synthesises, also for the one THIS view asked for and plays itself:
        // a player row for it would be a second, silent copy of what was just spoken. Recordings of other clients and replays stay.
        if (state.voiceOut && Date.now() - state.lastSpeakAt < 180000) break;
        if (rich()) rich().voice(ev, recordingNode(ev));
        break;
      case "voice_recap": {
        // The voice summary of a finished task. It stands in where the answer has no player: nobody spoke it, or speaking it failed.
        if (!rich() || summaries.size) break;
        const node = recordingNode(ev);
        const au = node && rich().voice(ev, node);
        if (au && node === state.unspoken && state.voiceOut && !state.recording && !state.recStarting) {
          rich().loadVoice(au).then((url) => { if (url && !player) speakClip(au, url, NaN); });
        }
        break;
      }
      case "bg_status":
        if (rich()) rich().bgStatus(ev);
        break;
      case "done":
        askEfficiency();
        if (ev.interrupted) {
          abandonTurn(true);
          line("muted", "Connection lost. Reconnecting; the answer keeps running in CorvinOS.").dataset.interrupted = "1";
        } else {
          finishTurn();
        }
        break;
      default:
        break;
    }
  }

  // Recorded user text starts with the <ide-context> block the host added; show only the question.
  function stripContext(text) {
    if (!text.startsWith("<ide-context>\n")) return { text, ctx: false };
    const lines = text.split("\n");
    let k = 1;
    while (k < lines.length) {
      const ln = lines[k];
      if (ln === "</ide-context>") {
        return { text: lines.slice(k + 1).join("\n").replace(/^\n/, ""), ctx: true };
      }
      if (ln.startsWith("Selected text")) {
        const f = /^(`{3,})/.exec(lines[k + 1] || "");
        if (!f) break;
        k += 2;
        while (k < lines.length && lines[k] !== f[1]) k++;
      }
      k++;
    }
    return { text, ctx: false };
  }

  // A long history shows its newest part; the rest comes on request, a page at a time, above what is shown.
  const HISTORY_ALL = 300;          // up to this many messages are drawn at once
  const HISTORY_PAGE = 200;         // beyond that: the newest 200, and "Show earlier messages" for 200 more each time
  let history = { turns: [], from: 0 };

  /** The messages of `turns` as a detached fragment (nothing is laid out until it is inserted). */
  function buildTurns(turns) {
    const live = state.current;
    const frag = document.createDocumentFragment();
    sink = frag;
    try {
      for (const t of turns) {
        const parts = Array.isArray(t.parts) ? t.parts : [];
        if (t.role === "user") {
          const joined = parts.filter((p) => p && p.kind === "text" && typeof p.text === "string").map((p) => p.text).join("\n\n");
          // the console's attachment block comes first, the editor-context block after it (the host builds it in that order)
          const att = rich() ? rich().splitAttachments(joined) : { text: joined, files: [] };
          const shown = stripContext(att.text);
          const b = (t.btw ? noteBubble : (x, ts) => bubble("user", x, ts))(shown.text || (att.files.length ? "(attachments)" : ""), t.ts);
          if (att.files.length) b.node.append(rich().chipsFor(att.files));
          if (shown.ctx) b.node.title = "Sent with editor context";
        } else if (t.role === "assistant") {
          // Parts in their recorded order: text, tool call, text after the call, ...
          const cur = bubble("assistant", "", t.ts);
          state.current = cur;
          for (const p of parts) {
            if (!p) continue;
            if (p.kind === "tool") {
              toolBlock(String(p.name ?? "tool"), p.input, p.id);
              if (typeof p.diff === "string" || p.diff_withheld) toolDiff({ id: p.id, diff: p.diff, diff_truncated: p.diff_truncated, diff_withheld: p.diff_withheld });
              cur.split = true;
            } else if (p.kind === "text" && typeof p.text === "string") {
              segmentFor(cur);
              cur.text += (cur.text ? "\n\n" : "") + p.text;
            } else if (p.kind === "artifact" && rich()) {
              cur.pendingArtifacts = cur.pendingArtifacts || [];
              cur.pendingArtifacts.push(p);
            }
          }
          renderMarkdownInto(cur.body, cur.text);
          markAnswer(cur.node, parts.map((p) => (p && p.kind === "text" && typeof p.text === "string" ? p.text : "")), Number(t.ts) || 0);
          // generated files belong to the answer that made them: shown below its text
          for (const a of cur.pendingArtifacts || []) rich().artifact(a, cur.node);
          state.current = null;
        }
      }
    } finally {
      sink = null;
      state.current = live;               // an answer that is streaming meanwhile keeps its own row
    }
    return frag;
  }

  function earlierButton() {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "show-earlier";
    b.textContent = `Show earlier messages (${history.from} more)`;
    b.title = `Show ${Math.min(HISTORY_PAGE, history.from)} earlier messages of this chat`;
    b.addEventListener("click", showEarlier);
    return b;
  }

  /** Adds the previous page of messages above the shown ones; the message the person was looking at stays where it was on screen. */
  function showEarlier() {
    const btn = log.querySelector(".show-earlier");
    if (!btn || !history.from) return;
    const anchor = btn.nextElementSibling;
    const before = anchor ? anchor.getBoundingClientRect().top : 0;
    const to = history.from;
    history.from = Math.max(0, to - HISTORY_PAGE);
    const frag = buildTurns(history.turns.slice(history.from, to));
    if (history.from) {
      btn.after(frag);
      btn.textContent = `Show earlier messages (${history.from} more)`;
      btn.title = `Show ${Math.min(HISTORY_PAGE, history.from)} earlier messages of this chat`;
    } else {
      btn.replaceWith(frag);
    }
    if (anchor) log.scrollTop += anchor.getBoundingClientRect().top - before;
  }

  function renderHistory(turns) {
    if (state.current) clearTimeout(state.current.timer);
    if (rich()) rich().reset();
    if (historySid && historySid !== state.sid) dropClips();      // another chat; the same chat keeps its players across the reload (restoreClips)
    historySid = state.sid;
    log.textContent = "";
    state.current = null;
    state.tools.clear();
    setBusy(false);
    history = { turns, from: turns.length > HISTORY_ALL ? turns.length - HISTORY_PAGE : 0 };
    if (!turns.length) {
      dropClips();
      return;
    }
    const frag = buildTurns(history.from ? turns.slice(history.from) : turns);
    if (history.from) log.appendChild(earlierButton());
    log.appendChild(frag);
    restoreClips();
    summaryAfterReload(turns);
    scrollDown(true);
  }

  // ---- controls ----------------------------------------------------------
  // During an answer the button stops it while the box is empty and sends the typed text as a /btw note otherwise; its symbol and
  // label follow what a click would do.
  function updateSend() {
    const mode = !state.busy ? "send" : input.value.trim() ? "note" : "stop";
    sendBtn.dataset.state = mode;
    setIcon(sendBtn, mode === "stop" ? "stop" : "send", mode === "stop" ? "Stop the answer" : mode === "note" ? "Send note" : "Send");
    sendBtn.title = mode === "stop" ? "Stop the answer" : mode === "note" ? "Send note: the text goes to the running answer as a /btw note (Enter)" : "Send (Enter)";
  }
  function setBusy(b) {
    state.busy = b;
    updateSend();
    input.placeholder = b ? "Add a note to the answer..." : "Ask CorvinOS...";
    input.title = b ? "Sent as a /btw note to the running answer. Esc stops the answer." : "Enter sends, Shift+Enter adds a new line.";
    if (!b && resend.length) setTimeout(flushNotes, 0);
  }

  function updateControls() {
    const labels = {
      connecting: "Connecting...",
      connected: "Connected",
      reconnecting: "Reconnecting...",
      offline: "Console offline",
      gone: "Chat deleted",
    };
    statusEl.textContent = labels[state.conn] ?? state.conn;
    statusEl.dataset.conn = state.conn;
    const live = state.conn === "connected";
    // connected: the row below names both connections (Claude Code and the console), so the header does not repeat "Connected"
    statusEl.hidden = live && !!connBar;
    renderConnBar();
    sendBtn.disabled = !live && !state.busy;
    for (const { mic } of Object.values(composers)) {
      mic.disabled = !state.voiceIn || state.transcribing || (!live && !state.recording);
      mic.classList.toggle("recording", state.recording);
      setIcon(mic, state.recording ? "stop" : state.transcribing ? "dots" : "mic", state.recording ? "Stop the recording: your words go into the text field" : state.transcribing ? "Transcribing" : "Voice input");
      mic.title = !state.voiceIn ? "No recorder found (see README)" : state.recording ? "Stop the recording: your words go into the text field" : state.transcribing ? "Your words are being written down" : "Speak to CorvinOS";
    }
    speakBtn.classList.toggle("on", state.voiceOut);
    setIcon(speakBtn, state.voiceOut ? "speaker" : "speaker-off", "Voice summary");
    speakBtn.setAttribute("aria-pressed", String(state.voiceOut));
    delBtn.disabled = !state.sid;
  }

  function submit() {
    const text = input.value.trim();
    const hasAtt = !!(rich() && rich().hasPending());
    if (!text && !hasAtt) return;
    state.corvinPrefill = false;       // the person sent it (submit runs on their key or click, never on dictation while the flag is set)
    if (rich() && rich().isUploading() && !state.busy) {
      line("muted", "Files are still being uploaded. Send again in a moment, so they go with this message.");
      return;
    }
    hideSlash();
    // /new and /stop (and the aliases) are performed by the view itself, like the console's composer.
    const local = window.CorvinSlash.localAction(text);
    if (local) {
      input.value = "";
      state.dictated = "";        // the box is empty now; a stale match here would hijack the next Space press into a new recording
      autoGrow();
      post({ type: local });
      return;
    }
    if (state.conn !== "connected") {
      line("muted", "CorvinOS is not connected right now. Your message stays in the box; send it once the header says Connected.");
      return;
    }
    if (state.busy) {
      if (!text) {
        line("muted", "The attachments go with your next message, once this answer is done.");
        return;
      }
      if (text.startsWith("/") && !/^\/btw(\s|$)/i.test(text)) {
        line("muted", "An answer is running. Wait for it to finish, or use /stop.");
        return;
      }
      const note = text.replace(/^\/btw\s*/i, "");
      if (!note) return;
      sendNote(note);
    } else {
      // A /btw note needs a running answer; with none, the rest is an ordinary message.
      const plain = /^\/btw(\s|$)/i.test(text) ? text.replace(/^\/btw\s*/i, "") : text;
      if (!plain && !hasAtt) {
        input.value = "";
        state.dictated = "";
        return;
      }
      // A slash command is dispatched by the console only as the whole message, so attachments wait for the next plain one.
      const withFiles = hasAtt && !plain.startsWith("/");
      const attachments = withFiles ? rich().take() : [];
      if (hasAtt && !withFiles) line("muted", "Attachments go with your next plain message, not with a command.");
      stick = true;                                        // what the person just sent is always shown, with the answer below it
      const shown = bubble("user", plain || "(attachments)");
      if (attachments.length) shown.node.append(rich().chipsFor(attachments));
      post({ type: "send", text: plain, includeContext: ctxToggle.checked, attachments });
      state.asked = true;
      state.askedText = plain;
      setBusy(true);
      currentAssistant();                                  // the answer's row with its dots, as in the console
    }
    input.value = "";
    state.dictated = "";
    autoGrow();
  }

  // ---- slash command palette ---------------------------------------------
  const slashBox = $("slash");
  let slashItems = [];
  let slashSel = 0;

  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-controls", "slash");
  input.setAttribute("aria-expanded", "false");
  function syncSlashAria() {
    const open = !slashBox.hidden && slashItems.length > 0;
    input.setAttribute("aria-expanded", String(open));
    if (open) input.setAttribute("aria-activedescendant", `slash-opt-${slashSel}`);
    else input.removeAttribute("aria-activedescendant");
  }
  function hideSlash() {
    slashBox.hidden = true;
    slashItems = [];
    syncSlashAria();
  }

  function pickSlash(i) {
    const c = slashItems[i];
    if (!c) return;
    input.value = c.args ? `${c.cmd} ` : `${c.cmd} `;
    hideSlash();
    autoGrow();
    input.focus();
  }

  function renderSlash() {
    slashBox.textContent = "";
    slashItems.forEach((c, i) => {
      const row = document.createElement("div");
      row.className = `slash-item${i === slashSel ? " sel" : ""}`;
      row.id = `slash-opt-${i}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === slashSel));
      const code = document.createElement("code");
      code.textContent = c.cmd;
      const args = document.createElement("span");
      args.className = "args";
      args.textContent = c.args;
      const desc = document.createElement("span");
      desc.className = "desc";
      desc.textContent = c.desc;
      row.append(code, args, desc);
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        pickSlash(i);
      });
      slashBox.appendChild(row);
    });
    slashBox.hidden = slashItems.length === 0;
    syncSlashAria();
    const sel = slashBox.querySelector(".slash-item.sel");      // the highlighted row stays inside the list's own scroll area
    if (sel && !slashBox.hidden) {
      if (sel.offsetTop < slashBox.scrollTop) slashBox.scrollTop = sel.offsetTop;
      else if (sel.offsetTop + sel.offsetHeight > slashBox.scrollTop + slashBox.clientHeight) slashBox.scrollTop = sel.offsetTop + sel.offsetHeight - slashBox.clientHeight;
    }
  }

  function updateSlash() {
    const v = input.value;
    // Only while the first word is being typed or a known command is being completed.
    const found = v.startsWith("/") ? window.CorvinSlash.match(v) : [];
    const exact = found.length === 1 && found[0].cmd === v.trim().toLowerCase();
    slashItems = exact ? [] : found;
    slashSel = Math.min(slashSel, Math.max(0, slashItems.length - 1));
    renderSlash();
  }

  function autoGrow() {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
    updateSend();
  }

  sendBtn.addEventListener("click", () => {
    if (state.busy && !input.value.trim()) post({ type: "cancel" });
    else submit();
  });
  input.addEventListener("keydown", (e) => {
    if (!slashBox.hidden && slashItems.length && !e.isComposing) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        slashSel = (slashSel + (e.key === "ArrowDown" ? 1 : slashItems.length - 1)) % slashItems.length;
        renderSlash();
        return;
      }
      // Enter sends a command that is typed in full, unless the person moved the highlight to another row with the arrows.
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !(window.CorvinSlash.isComplete(input.value) && slashSel === 0))) {
        e.preventDefault();
        pickSlash(slashSel);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        hideSlash();
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!sendRecording()) submit();
    } else if (e.key === "Escape" && state.busy) {
      post({ type: "cancel" });
    }
  });
  // Holding Space is all it takes: Space down starts speaking, Space up stops (the text lands in the message box).
  // Holding it again continues the dictation; Enter sends. Space types a space as soon as the person writes by keyboard.
  // The words go into the field the recording was started from (the chat's or CorvinTV's), also when another tab is in front by then.
  // The mic button has no "hold" gesture, so a click still toggles start/stop the same way Space used to.
  state.recStarting = false;
  state.sendAfter = false;
  state.dictated = "";
  state.dictateInto = null;
  state.recFailed = false;
  state.heldAudio = null;
  state.spaceHeld = false;
  const front = () => composers[document.body.dataset.view || "chat"] || null;
  function sendRecording() {
    if (state.recording || state.transcribing) {
      state.sendAfter = true;
      if (state.recording) post({ type: "recordStop" });
      return true;
    }
    if (state.recStarting) { state.recStarting = false; state.dictateInto = null; post({ type: "recordStop" }); }
    return false;
  }
  function startDictation() {
    if (state.transcribing || state.recording || state.recStarting || micBtn.disabled) return;
    silence();                                            // never record the own voice
    state.dictateInto = front();
    state.recStarting = true;
    post({ type: "recordStart" });
  }
  function stopDictation() {
    if (!state.recording && !state.recStarting) return;
    if (!state.recording) state.dictateInto = null;        // stopped before it began
    state.recStarting = false;
    post({ type: "recordStop" });
  }
  function toggleDictation() {
    if (state.transcribing) return;
    if (state.recording || state.recStarting) stopDictation();
    else startDictation();
  }
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const c = front();
    if (!c) return;                                       // a tab without a text field of its own is in front
    const t = e.target;
    const nowhere = t === document.body || t === document.documentElement;
    if (e.key === "Enter") {
      if (!nowhere) return;                               // the message box handles its own Enter; buttons stay buttons
      e.preventDefault();
      // Enter on the page never sends text Corvin prepared: the person sends it from the box itself (re-review finding B)
      if (state.corvinPrefill && c.input === input) { input.focus(); return; }
      if (!sendRecording() && c.input.value.trim()) c.send();
      return;
    }
    if (e.key !== " ") return;
    const dictating = state.recording || state.recStarting || state.transcribing;
    if (t === c.input) { if (!dictating && c.input.value !== "" && c.input.value !== state.dictated) return; }
    else if (!nowhere) return;
    e.preventDefault();
    if (!e.repeat && !dictating) { state.spaceHeld = true; startDictation(); }
  });
  document.addEventListener("keyup", (e) => {
    if (e.key !== " " || !state.spaceHeld) return;
    state.spaceHeld = false;
    stopDictation();
  });
  // A held Space whose keyup never arrives (alt-tab, a native dialog stealing focus) must not leave the
  // microphone open: the same Escape-hatch a lost connection already needs (state.recFailed below).
  window.addEventListener("blur", () => {
    if (state.spaceHeld) { state.spaceHeld = false; stopDictation(); }
  });
  input.addEventListener("input", () => {
    autoGrow();
    if (!input.value.trim()) state.corvinPrefill = false;      // the box no longer holds Corvin's prepared text
    slashSel = 0;                       // typing starts the choice over; only the arrow keys move the highlight
    updateSlash();
  });
  micBtn.addEventListener("click", () => toggleDictation());
  const callBtn = $("call");
  callBtn.addEventListener("click", () => { stopSpeaking(); post({ type: "callToggle" }); });
  const showCall = (phase, heard) => {
    state.onCall = phase !== "off";
    const label = state.onCall ? `End voice call (${phase})${heard ? `: ${heard}` : ""}` : "Start voice call";
    callBtn.classList.toggle("on", state.onCall);
    callBtn.setAttribute("aria-pressed", String(state.onCall));
    callBtn.setAttribute("aria-label", label);
    callBtn.title = label;
    input.placeholder = state.onCall ? `Voice call: ${phase}${heard ? ` - "${heard}"` : ""}` : "";
  };
  // What the call heard goes out like a typed message; a draft in the box is kept.
  const sendSpoken = (text) => {
    const draft = input.value;
    input.value = text;
    submit();
    input.value = draft;
    autoGrow();
  };
  speakBtn.addEventListener("click", () => {
    if (swallowSpeakClick) { swallowSpeakClick = false; return; }  // this very press started the waiting summary (the capture handler ran first): it is not a switch
    state.voiceOut = !state.voiceOut;
    if (!state.voiceOut) stopSpeaking();
    post({ type: "setVoiceOut", on: state.voiceOut });
    updateControls();
  });
  newBtn.addEventListener("click", () => post({ type: "newChat" }));
  delBtn.addEventListener("click", () => { if (state.sid) post({ type: "deleteChat", sid: state.sid }); });
  chatSel.addEventListener("change", () => { if (chatSel.value) post({ type: "switchChat", sid: chatSel.value }); });
  chatSel.addEventListener("focus", () => post({ type: "refreshChats" }));
  ctxBtn.addEventListener("click", () => { ctxToggle.checked = !ctxToggle.checked; post({ type: "setContext", on: ctxToggle.checked }); });
  ctxLabel.addEventListener("click", () => { if (state.ctxFile) post({ type: "openAt", path: state.ctxFile, line: state.ctxLine || 1 }); });
  consoleBtn.addEventListener("click", () => post({ type: "openConsole" }));
  // Settings: every management action lives here instead of being a button of its own in the main area.
  function showSettings(open) {
    settingsBox.hidden = !open;
    settingsBtn.setAttribute("aria-expanded", String(open));
    settingsBtn.classList.toggle("on", open);
    if (open) post({ type: "settingsOpen" });
  }
  settingsBtn.addEventListener("click", () => showSettings(settingsBox.hidden));
  // ONE settings place (ADR-2368, T-0671): this popup only holds what acts on THIS chat (its project, delete); settings live in CorvinOS Settings
  if ($("set-open-settings")) $("set-open-settings").addEventListener("click", () => { showSettings(false); post({ type: "openSettings" }); });
  $("set-attach").addEventListener("click", () => post({ type: "attachProjectPick" }));
  $("set-detach").addEventListener("click", () => post({ type: "detachProject" }));
  $("set-setup").addEventListener("click", () => { showSettings(false); if (window.CorvinOnboard) window.CorvinOnboard.openWizard(); else post({ type: "wizard" }); });
  function renderSettings(m) {
    $("set-place-row").hidden = !m.canPlace;          // a host that has the settings window (VS Code)
    const p = m.project && typeof m.project === "object" ? m.project : null;
    $("set-project").textContent = p ? String(p.title || p.id) : "none";
    $("set-project").classList.toggle("muted", !p);
    $("set-detach").hidden = !p;
    $("set-setup").hidden = m.folderIsProject === true || m.hasFolder === false;
  }
  $("moved-here").addEventListener("click", () => post({ type: "useHere" }));
  // Autonomous IDE control (ADR-2369): this page can only STOP it - it shows Corvin's own text, so nothing here arms it.
  $("autonomy-stop").addEventListener("click", () => post({ type: "autonomyStop" }));
  // The person came to this chat (clicked into it, or opened its side bar while it was already showing): it takes the chat over. A side bar
  // that was already visible changes no visibility, so without this the chat stayed in the other one until "Use the chat here" was clicked.
  window.addEventListener("focus", () => { if (document.body.classList.contains("moved")) post({ type: "useHere" }); });
  // the setup step (docs/ADR-0011): labelled Install CorvinOS or Set CorvinOS up now by onboard-model.js (there is no Retry button: the host tries again by itself); the host starts or installs
  setupInstall.addEventListener("click", () => post({ type: "installCorvin" }));
  setupRepair.addEventListener("click", () => post({ type: "installCorvin", repair: true }));
  setupShow.addEventListener("click", () => post({ type: "showInstaller" }));
  if (setupDiag) setupDiag.addEventListener("click", () => post({ type: "setupDiagnostics" }));
  setupClose.addEventListener("click", () => { state.ran = false; renderSetup(); });

  // The connection dots: Claude Code and the Corvin console, one tiny dot each. No text: the sentence is the dot's tooltip and its accessible
  // name. Green = really working (the console's dot also needs its web interface served), amber = connecting / answering without its web
  // interface, red = offline or missing, grey = not known yet.
  function renderConnBar() {
    if (!connBar || !model) return;
    const items = model.connectionItems({ conn: state.conn, consoleUrl: state.consoleUrl, claude: state.claude, consoleUi: state.consoleUi });
    connBar.hidden = false;
    connBar.textContent = "";
    for (const it of items) {
      const d = document.createElement("span");
      d.className = `cb-dot ${it.state}`;
      d.dataset.id = it.id;
      d.dataset.state = it.state;
      d.setAttribute("role", "img");
      d.setAttribute("aria-label", it.title);
      d.title = it.title;
      connBar.appendChild(d);
    }
  }

  // The onboarding view: what is being set up, step by step, how long it has run, where the output is and what to do when it failed.
  // It replaces the old one-line setup card; the host's facts arrive in state.setup, every sentence comes from onboard-model.js.
  let setupTick = null;
  let readyTimer = null;
  const ACTION_BUTTONS = { install: setupInstall, repair: setupRepair, show: setupShow, diagnostics: setupDiag, dismiss: setupClose };
  function renderSetup() {
    const v = model ? model.onboardingView({ setup: state.setup, conn: state.conn, now: Date.now(), ran: state.ran, connectError: state.connectError, consoleUi: state.consoleUi }) : null;
    if (!v) {
      setupBox.hidden = true;
      clearInterval(setupTick);
      setupTick = null;
      return;
    }
    setupBox.hidden = false;
    setupBox.classList.toggle("failed", v.failed || !!v.connectionError);
    setupBox.classList.toggle("done", v.done);
    setupBox.setAttribute("aria-busy", String(!!v.busy));
    $("setup-title").textContent = v.title;
    setupText.textContent = v.text;
    const steps = $("setup-steps");
    steps.textContent = "";
    for (const st of v.steps) {
      const li = document.createElement("div");
      li.setAttribute("role", "listitem");
      li.className = `su-step ${st.state}`;
      li.dataset.step = st.id;
      li.dataset.state = st.state;
      if (st.state === "active") li.setAttribute("aria-current", "step");
      const mark = document.createElement("span");
      mark.className = "su-mark";
      mark.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "su-label";
      label.textContent = st.label;
      const word = document.createElement("span");
      word.className = "su-state";
      word.textContent = { done: "done", active: "in progress", failed: "failed", todo: "" }[st.state] || "";
      li.append(mark, label);
      if (st.detail) {
        const d = document.createElement("span");
        d.className = "su-detail";
        d.textContent = st.detail;
        li.appendChild(d);
      }
      li.appendChild(word);
      steps.appendChild(li);
    }
    const el = $("setup-elapsed");
    el.hidden = !v.elapsed;
    el.textContent = v.elapsed ? `${v.elapsed}` : "";
    el.title = v.elapsed ? "Time since the setup started" : "";
    for (const [id, text] of [["setup-expect", v.expect], ["setup-where", v.where], ["setup-help", v.help]]) {
      $(id).hidden = !text;
      $(id).textContent = text || "";
    }
    const wanted = new Map(v.actions.map((a) => [a.id, a]));
    for (const [id, b] of Object.entries(ACTION_BUTTONS)) {
      if (!b) continue;
      const a = wanted.get(id);
      b.hidden = !a;
      if (!a) continue;
      b.textContent = a.label;
      b.disabled = !!a.disabled;
      b.classList.toggle("primary", !!a.primary);
    }
    // the clock runs while something runs; it stops by itself when the view goes away
    if (v.busy && !setupTick) setupTick = setInterval(() => renderSetup(), 1000);
    if (!v.busy && setupTick) { clearInterval(setupTick); setupTick = null; }
    // ready: the finished steps stay a moment, then the view makes room for the chat
    if (!v.done) { clearTimeout(readyTimer); readyTimer = null; }
    else if (!readyTimer) readyTimer = setTimeout(() => { readyTimer = null; state.ran = false; renderSetup(); }, 8000);
  }
  // A middle click must not open the page in a new browser window.
  document.addEventListener("auxclick", (e) => e.preventDefault());
  log.addEventListener("click", (e) => {
    const t = e.target.closest ? e.target : e.target.parentElement;
    const ref = t && t.closest && t.closest(".file-ref, .dl.go");
    if (ref && ref.dataset.path) {
      e.preventDefault();
      post({ type: "openAt", path: ref.dataset.path, line: Number(ref.dataset.line) || 1 });
      return;
    }
    const kb = t && t.closest && t.closest(".kb-ref");
    if (kb && kb.dataset.kbid && window.CorvinWorkbench) {
      window.CorvinWorkbench.openId(kb.dataset.kbid);
      return;
    }
    const sym = t && t.closest && t.closest(".sym-ref");
    if (sym && sym.dataset.symbol) {
      post({ type: "gotoSymbol", name: sym.dataset.symbol });
      return;
    }
    const a = e.target.closest && e.target.closest("a.md-link");
    if (a) {
      e.preventDefault();
      if (a.dataset.kbid) { if (window.CorvinWorkbench) window.CorvinWorkbench.openId(a.dataset.kbid); return; }
      const msg = window.CorvinMarkdown.linkMessage(a);
      if (msg) post(msg);
    }
  });

  // ---- audio -------------------------------------------------------------
  // The voice summary is the signature feature and it must start BY ITSELF. A browser only lets a page make sound once the person has used
  // that page (a click or a key) and a view that was just created has not been used yet: play() then fails with NotAllowedError. That is
  // not an error to explain ("click twice"): the summary is kept and starts at the person's next click or key press, whatever it is.
  let player = null;                 // the element that speaks now
  let pending = null;                // { el, url } a summary the browser refused to start yet; the next gesture starts it
  let hintLine = null;               // the one-line note that says so
  let audioCtx = null;               // unlocked by the first gesture; the way out when an element cannot decode what the console sent
  let swallowSpeakClick = false;     // the press on the Voice summary button that started a waiting summary: its click must not also switch the voice off
  // The players of this chat's summaries. A history reload (a joined turn's end, a reconnect) redraws the log: they are put back, also
  // while they play. A blob is freed only when its player is gone for good.
  let clips = [];                    // { el, row, url, key }
  let historySid = null;
  function dropClip(c) {
    if (player === c.el || (mirror && mirror.el === c.el)) stopSpeaking();
    if (state.heldAudio && state.heldAudio.el === c.el) state.heldAudio = null;
    c.row.remove();
    URL.revokeObjectURL(c.url);
  }
  function dropClips() { clips.splice(0).forEach(dropClip); }
  function restoreClips() {
    const newest = clips[clips.length - 1];
    const taken = new Set();
    clips = clips.reverse().filter((c) => {
      const node = answerNode(c.key, taken) || (c === newest ? log : null);      // the record may lag behind the answer just heard
      if (!node) { dropClip(c); return false; }
      if (node !== log) { taken.add(node); rich().dropRecording(node); }
      node.append(c.row);
      return true;
    }).reverse();
  }

  function setSpeaking(on) {
    speakBtn.classList.toggle("speaking", on);
    speakBtn.setAttribute("aria-busy", String(on));
  }
  function clearHint() {
    if (hintLine && hintLine.parentNode) hintLine.parentNode.removeChild(hintLine);
    hintLine = null;
  }
  // Never frees the blob: the element is the player in the chat and stays playable.
  function release(el) {
    if (!el) return;
    el.onended = el.onerror = el.onpause = el.onplaying = null;
    try { el.pause(); } catch { /* gone */ }
    delete el.pause;                 // decodeFallback() replaced it for the time it played
  }
  function stopSpeaking() {
    const old = player;
    const waiting = pending;
    player = null;                    // BEFORE pause(): the pause rejects the element's own play() promise, and that is no failure
    pending = null;
    stopNative();
    if (old) release(old);
    if (waiting && waiting.el !== old) release(waiting.el);
    clearHint();
    setSpeaking(false);
  }
  let nativeId = null;                                   // the summary the host plays right now
  // While the host speaks (the view may not yet), the player in the chat is its remote control: it runs along and carries a Stop
  // button. A click on Stop, play or the position bar is the person's first gesture, so from then on the player plays by itself.
  let mirror = null;                                     // { el, button, timer, at }
  function startMirror(el) {
    const row = el.closest(".artifact.voice");
    if (!row) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "icon sm voice-stop";
    setIcon(button, "stop", "Stop the voice summary");
    button.title = "Stop the voice summary";
    button.addEventListener("click", () => { stopNative(); setSpeaking(false); });
    row.prepend(button);
    const started = performance.now();
    const m = mirror = { el, button, at: 0, timer: setInterval(() => {
      const end = Number.isFinite(el.duration) ? el.duration : Infinity;
      m.at = Math.min((performance.now() - started) / 1000, end);
      el.currentTime = m.at;
    }, 200) };
    el.currentTime = 0;
  }
  function endMirror() {
    if (!mirror) return;
    clearInterval(mirror.timer);
    mirror.button.remove();
    mirror = null;
  }
  function stopNative() {
    endMirror();
    if (nativeId !== null) { nativeId = null; post({ type: "stopAudio" }); }
  }
  function onNativePlaying(id, on) {
    if (on) {
      let el = null;
      if (player && player.corvinId === id) { el = player; player = null; pending = null; release(el); }
      clearHint();                  // it speaks: "starts with your next click" is no longer true, also when the element gave up meanwhile
      nativeId = id;
      setSpeaking(true);
      if (el) startMirror(el);
    } else if (nativeId === id) {
      nativeId = null;
      endMirror();
      setSpeaking(false);
    }
  }
  function ensureContext() {
    if (audioCtx) return audioCtx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { audioCtx = new AC(); } catch { audioCtx = null; }
    return audioCtx;
  }
  /** Starts what the browser would not start before, from inside the gesture (the only place it is allowed to). */
  function startPending() {
    const w = pending;
    if (!w || w.el !== player) { pending = null; clearHint(); return; }
    pending = null;
    post({ type: "stopAudio" });                        // the host may just be about to play the same summary
    w.el.play().then(clearHint, (e) => fail(w.el, w.url, e));
  }
  function unlockAudio(ev) {
    if (ev && ev.type === "pointerdown") swallowSpeakClick = false;     // a press that never became a click must not eat the next real one
    const ctx = ensureContext();
    if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
    if (pending && !(ev && ev.target === pending.el)) {          // on the player itself its own button decides
      if (ev && ev.type === "pointerdown" && ev.target && ev.target.closest && ev.target.closest("#speak")) swallowSpeakClick = true;
      startPending();
    }
  }
  for (const ev of ["pointerdown", "keydown", "touchstart"]) window.addEventListener(ev, unlockAudio, { capture: true, passive: true });

  function fail(el, url, e) {
    if (el !== player) return;        // replaced or stopped meanwhile: the old element's interrupted play() is not a failure
    if (e && e.name === "NotAllowedError") {
      pending = { el, url };
      setSpeaking(true);
      if (!hintLine) hintLine = line("muted", "The voice summary is ready. It starts with your next click or key press.");
      if (Number.isFinite(el.corvinId)) post({ type: "playBlocked", id: el.corvinId });   // the host plays it without a click
      return;
    }
    if (e && e.name === "AbortError") return;
    // The element could not decode it (NotSupportedError): the audio engine has its own decoders.
    const name = (e && e.name) || "unknown";
    decodeFallback(el, url, name);
  }
  async function decodeFallback(el, url, name) {
    const ctx = ensureContext();
    try {
      if (!ctx) throw new Error("no audio engine");
      const data = await (await fetch(url)).arrayBuffer();
      const buf = await ctx.decodeAudioData(data);
      if (el !== player) return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => { if (player === el) { release(el); player = null; setSpeaking(false); } };
      el.pause = () => { try { src.stop(); } catch { /* ended */ } };      // stopSpeaking() stops this one the same way
      if (ctx.state === "suspended") await ctx.resume();
      src.start();
    } catch (err) {
      if (el !== player) return;
      release(el);
      player = null;
      setSpeaking(false);
      line("error", `The voice summary could not be played (${name}${err && err.name && err.name !== name ? `, then ${err.name}` : ""}).`);
    }
  }
  // A computer whose audio output hangs gives no error: play() succeeds and the position stays at the start. Say so, never stay silent.
  const STALL_MS = 4000;
  function checkAudible(el) {
    if (el !== player || el === (pending && pending.el) || el.paused || el.ended || el.currentTime >= 0.25) return;
    setSpeaking(false);
    line("error", "The voice summary makes no sound: the audio output of this computer is not playing. Choose another output device or restart the computer's audio service.");
  }
  function silence() {
    stopSpeaking();
    for (const a of log.querySelectorAll(".artifact.voice audio")) a.pause();
  }
  /** Every summary is shown under its answer the moment it arrives; then it is played, unless a reason says not to. */
  function playAudio(mime, b64, id, autoplay) {
    if (!/^audio\/[\w.+-]+$/.test(mime) || typeof b64 !== "string") return;
    const req = summaries.get(id);
    summaries.delete(id);
    const here = !req || req.sid === state.sid;
    const outdated = Number.isFinite(id) && id < state.speakSeq;          // a newer summary was asked for meanwhile
    const play = autoplay !== false && state.voiceOut && !state.onCall && !outdated;
    if (!here && !play) return;                                           // its chat was left; the console keeps the recording
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      let el;
      if (here && rich() && rich().voiceClip) {
        const key = req ? req.key : "";
        const clip = rich().voiceClip(url, req && req.node.isConnected ? req.node : answerNode(key));
        clips.push({ ...clip, url, key });
        el = clip.el;
      } else el = new Audio(url);
      if (!play) { if (!outdated) setSpeaking(false); return; }
      if (state.recording || state.recStarting) state.heldAudio = { el, url, id };      // never into an open microphone: spoken once it closed
      else speakClip(el, url, id);
    } catch {
      line("error", "The audio answer could not be played.");
    }
  }
  function speakClip(el, url, id) {
    stopSpeaking();                                               // the one that spoke before ends here; its interrupted play() stays silent
    el.corvinId = id;
    player = el;
    setSpeaking(true);
    el.onended = () => { if (player === el) { release(el); player = null; setSpeaking(false); } };
    el.onerror = () => { if (player === el) fail(el, url, { name: "NotSupportedError" }); };
    el.onpause = () => { if (player === el && !el.ended) setSpeaking(false); };         // paused with the player's own button
    el.onplaying = () => {
      if (player !== el) return;
      setSpeaking(true);
      if (pending && pending.el === el) { pending = null; clearHint(); }        // started by its own button
    };
    el.play().catch((e) => fail(el, url, e));
    setTimeout(() => checkAudible(el), STALL_MS);
  }
  // One voice at a time: a player started by hand ends the others, and the host's own playback.
  log.addEventListener("play", (e) => {
    for (const a of log.querySelectorAll(".artifact.voice audio")) if (a !== e.target && !a.paused) a.pause();
    if (nativeId !== null && e.target !== player) { stopNative(); setSpeaking(false); }
  }, true);
  // Spoken by the host and the person drags the position: the player takes over from there.
  log.addEventListener("seeking", (e) => {
    if (!mirror || e.target !== mirror.el || Math.abs(e.target.currentTime - mirror.at) < 0.4) return;
    const el = mirror.el;
    const at = el.currentTime;
    speakClip(el, el.src, NaN);
    el.currentTime = at;
  }, true);

  // ---- cost and efficiency of this chat (console /efficiency, shown as a chip; model in cost-chip.js) ----
  const costChip = $("cost-chip");
  const costPop = $("cost-pop");
  let costTimer = null;
  function renderCost() {
    const model = window.CorvinCost ? window.CorvinCost.chipModel(state.eff) : { hidden: true };
    costChip.hidden = !!model.hidden;
    if (model.hidden) { costPop.hidden = true; costChip.setAttribute("aria-expanded", "false"); return; }
    costChip.textContent = model.text;
    costChip.dataset.level = model.level;
    costChip.setAttribute("aria-label", model.label);
    costChip.title = `${model.label}. Click for the details.`;
    const rows = $("cost-rows");
    rows.textContent = "";
    for (const [k, v] of model.rows) {
      const dt = document.createElement("dt"); dt.textContent = k;
      const dd = document.createElement("dd"); dd.textContent = v;
      rows.append(dt, dd);
    }
    const notes = $("cost-notes");
    notes.textContent = "";
    for (const n of model.notes) { const li = document.createElement("li"); li.textContent = n; notes.append(li); }
  }
  /** Ask the host for this chat's figures; coalesced, so a burst of events asks once. */
  function askEfficiency() {
    clearTimeout(costTimer);
    costTimer = setTimeout(() => { if (state.sid) post({ type: "refreshEfficiency", sid: state.sid }); }, 300);
  }
  costChip.addEventListener("click", () => {
    costPop.hidden = !costPop.hidden;
    costChip.setAttribute("aria-expanded", String(!costPop.hidden));
    if (!costPop.hidden) askEfficiency();
  });

  // The chat list is drawn again only when it differs: every state message carries it, and a list that is rebuilt closes under the pointer.
  let chatsKey = "";
  // Status dot (operator request 2026-12-23): a native <select>'s <option> cannot be styled
  // per-item, so a coloured-circle emoji is the one cross-platform way to show it inline -
  // green/yellow/red render in their own colour regardless of the option's text colour.
  const STATUS_DOT = { busy: "\u{1F7E1}", error: "\u{1F534}", idle: "\u{1F7E2}" };
  function renderChats(sessions) {
    const list = sessions.filter((s) => s && typeof s.sid === "string")
      .map((s) => [s.sid, String(s.title || "Untitled chat").slice(0, 80), s.status || "idle"]);
    const key = JSON.stringify(list);
    if (key === chatsKey) return;
    chatsKey = key;
    const have = new Map([...chatSel.options].map((o) => [o.value, o]));
    const wanted = list.map(([sid, title, status]) => {
      const o = have.get(sid) || document.createElement("option");
      o.value = sid;
      const label = `${STATUS_DOT[status] || STATUS_DOT.idle} ${title}`;
      if (o.dataset.title !== label) { o.dataset.title = label; o.textContent = label; }
      return o;
    });
    chatSel.replaceChildren(...wanted);
  }

  // ---- messages from the host --------------------------------------------
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (!m || typeof m !== "object" || typeof m.type !== "string") return;
    switch (m.type) {
      case "btwState":
        noteState(m.clientId, m.status, m.reason);
        break;
      case "efficiency":
        // only the chat on screen: a late answer for the chat left behind is dropped
        if (m.sid === state.sid) { state.eff = m.data && typeof m.data === "object" ? m.data : null; renderCost(); }
        break;
      case "state": {
        if (typeof m.conn === "string" && m.conn !== state.conn) state.connectError = "";   // a new connection state ends an earlier error
        if (m.conn === "offline") state.effStale = true;          // figures asked for while the console was away came back empty
        const backAgain = m.conn === "connected" && state.effStale === true;
        if (backAgain) state.effStale = false;
        if (typeof m.conn === "string") state.conn = m.conn;
        const prevSid = state.sid;
        if ("sid" in m) state.sid = m.sid ?? null;
        if (state.sid !== prevSid) state.asked = false;           // another chat: a question asked in the old one is not answered here
        if (state.sid !== prevSid) { state.eff = null; renderCost(); if (state.sid) askEfficiency(); }   // another chat: its own figures, never the old one's
        else if (backAgain && state.sid) askEfficiency();
        if (!settingsBox.hidden && state.sid !== prevSid) post({ type: "settingsOpen" });      // another chat: its project, not the old one's
        if (typeof m.recording === "boolean") {
          // started by the shortcut, not by this view: the words go to the field in front
          if (m.recording && !state.recording && !state.recStarting) { silence(); state.dictateInto = front(); }
          state.recording = m.recording;
          if (m.recording) state.recStarting = false;
        }
        if (typeof m.transcribing === "boolean") state.transcribing = m.transcribing;
        if (!state.recording && !state.transcribing && !state.recStarting) {
          if (state.recFailed) { state.recFailed = false; state.sendAfter = false; state.dictateInto = null; }
          if (state.heldAudio) { const held = state.heldAudio; state.heldAudio = null; if (state.voiceOut) speakClip(held.el, held.url, held.id); }      // the summary that waited for the microphone
        }
        if (typeof m.voiceOut === "boolean") state.voiceOut = m.voiceOut;
        if (typeof m.voiceIn === "boolean") state.voiceIn = m.voiceIn;
        if (typeof m.includeContext === "boolean") ctxToggle.checked = m.includeContext;
        if (typeof m.voiceClaims === "boolean") state.voiceClaims = m.voiceClaims;
        if (m.speakDone === true) state.hostSpeakDone = true;     // the host ends every summary without audio with speakDone (and its id)
        if (Array.isArray(m.sessions)) renderChats(m.sessions);
        if (state.sid && chatSel.value !== state.sid) chatSel.value = state.sid;
        // A missing setup means none unless the console is offline: a host that sends it only while offline (PyCharm before 0.5.3)
        // must not leave an old run (its busy state and clock) on the screen once the chat is connecting or connected.
        if ("setup" in m) state.setup = m.setup && typeof m.setup === "object" ? m.setup : null;
        else if (state.conn !== "offline") state.setup = null;
        if (typeof m.consoleUrl === "string") state.consoleUrl = m.consoleUrl.slice(0, 300);
        if ("consoleUi" in m) {
          const u = m.consoleUi;
          state.consoleUi = u && typeof u === "object"
            ? { state: String(u.state || "").slice(0, 20), kind: String(u.kind || "").slice(0, 40), status: Number(u.status) || 0, reason: String(u.reason || "").slice(0, 600), next: String(u.next || "").slice(0, 900), repair: u.repair === true }
            : null;
        }
        if (state.setup && (state.setup.busy === "installing" || state.setup.busy === "starting")) state.ran = true;
        // a failed run ends the onboarding run; the view keeps showing the failure while offline
        if (state.conn === "offline" && state.setup && !state.setup.busy && state.setup.hint) state.ran = false;
        renderSetup();
        // the connection is gone: the answer row is closed (marked interrupted), so the next answer gets a row of its own below the next question
        if (state.conn !== "connected" && state.conn !== "connecting" && (state.busy || state.current)) abandonTurn(true);
        updateControls();
        if (rich()) rich().onState();
        break;
      }
      case "history":
        renderHistory(Array.isArray(m.turns) ? m.turns : []);
        break;
      case "event":
        if (m.event && typeof m.event === "object" && typeof m.event.type === "string") handleEvent(m.event);
        break;
      case "callState":
        showCall(String(m.phase), String(m.heard ?? ""));
        break;
      case "callDelegate":
        sendSpoken(String(m.text ?? ""));
        break;
      case "transcript": {
        const t = String(m.text ?? "").trim();
        const sendNow = state.sendAfter;
        state.sendAfter = false;
        state.recStarting = false;
        state.recFailed = false;
        const into = state.dictateInto;
        state.dictateInto = null;
        if (into && into.input !== input) {
          if (!t) { into.note("Nothing was understood."); if (sendNow && into.input.value.trim()) into.send(); break; }
          into.input.value = into.input.value ? `${into.input.value.replace(/\s+$/, "")} ${t}` : t;
          state.dictated = into.input.value;
          into.input.dispatchEvent(new Event("input"));
          if (sendNow) into.send(); else if (front() === into) into.input.focus();
          break;
        }
        if (!t) { line("muted", "Nothing was understood."); if (sendNow && input.value.trim() && !state.corvinPrefill) submit(); break; }
        hideSlash();
        input.value = input.value ? `${input.value.replace(/\s+$/, "")} ${t}` : t;
        state.dictated = input.value;                     // while the text is as dictated, Space records on
        autoGrow();
        // text Corvin put into the box is never sent by dictation's auto-send: the person sends it with a key or a click
        if (state.corvinPrefill && (sendNow || m.autoSend)) { line("muted", "Not sent: the box holds text Corvin prepared. Send it yourself."); input.focus(); }
        else if (sendNow || (m.autoSend && !state.busy)) submit();
        else input.focus();
        break;
      }
      case "nativePlaying":
        onNativePlaying(Number(m.id), m.on === true);
        break;
      case "focusInput":
        window.focus();
        input.focus();
        break;
      case "voiceNotice":
        // the voice that read the summary does not match the answer's language: one muted line with the console's own reason (once per language)
        if (typeof m.text === "string" && m.text) { const l = line("muted", m.text.slice(0, 600)); l.dataset.voiceNotice = String(m.kind || ""); }
        break;
      case "audio":
        playAudio(String(m.mime ?? ""), m.base64, typeof m.id === "number" ? m.id : NaN, m.autoplay);
        break;
      case "context":
        // Only a real file shows as a chip (its name; a click opens it); with no active file there is nothing to say.
        state.ctxFile = m.file ? String(m.file).slice(0, 1000) : null;
        state.ctxLine = Number(m.line) > 0 ? Number(m.line) : 0;
        ctxLabel.hidden = !state.ctxFile;
        if (state.ctxFile) {
          const base = state.ctxFile.split(/[\\/]/).pop();
          ctxLabel.textContent = `${base}${m.selectionLines ? ` · ${Number(m.selectionLines)} lines` : ""}`;
          ctxLabel.title = `${state.ctxFile} - click to open`;
        }
        break;
      case "speakDone":
        // the host's answer for a summary that brings no audio (speech failed, or the request was dropped): it ends the waiting only
        // for the newest request; one for an older request says nothing about the summary still being prepared
        state.hostSpeakDone = true;
        if (m.failed === true && summaries.has(m.id)) state.unspoken = summaries.get(m.id).node;
        summaries.delete(m.id);
        if (!(typeof m.id === "number" && m.id < state.speakSeq)) {
          setSpeaking(false);
          state.lastSpeakAt = 0;           // nothing is played here: a recording the console announces now is shown
        }
        break;
      case "settings":
        renderSettings(m);
        break;
      case "themeVars": {
        // The IDE changed its theme while this view was open (PyCharm: the host recomputes the colours; VS Code changes its own variables):
        // set them on <html>, where inline custom properties beat the stylesheet's :root rule, and re-read light or dark.
        const vars = m.vars && typeof m.vars === "object" ? m.vars : {};
        for (const [k, v] of Object.entries(vars)) {
          if (/^--vscode-[A-Za-z0-9-]{1,60}$/.test(k) && typeof v === "string" && v.length <= 200 && !/[;{}<>]/.test(v)) document.documentElement.style.setProperty(k, v);
        }
        applyColorScheme();
        break;
      }
      case "moved":
        for (const v of document.querySelectorAll("video, audio")) v.pause();      // the chat goes on elsewhere; a hidden view must not sound
        document.body.classList.add("moved");
        $("moved").hidden = false;
        break;
      case "active":
        document.body.classList.remove("moved");
        $("moved").hidden = true;
        break;
      case "autonomy": {
        const band = $("autonomy");
        if (!band) break;
        band.hidden = !m.armed;
        if (m.armed) {
          const s = Math.ceil(Number(m.remainingMs || 0) / 1000);
          $("autonomy-text").textContent = `Corvin operates VS Code without asking each time (${String(m.levelText || m.level || "")}) - ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} left. It never sends, rates, consents or runs commands.`;
        }
        break;
      }
      case "prefill":
        if (m.quiet) {
          // Corvin's own press (ADR-2369, review 2026-12-21 finding 2): never over the person's draft, never with the focus, and marked
          // as not yet confirmed - dictation's auto-send will not send it. The person reads it and sends it, or not.
          if (input.value.trim()) { line("muted", "Corvin prepared a message for the chat; your draft was kept and nothing was replaced."); break; }
          input.value = String(m.text ?? "");
          autoGrow();
          state.corvinPrefill = true;
          line("muted", "Corvin put a message into the box below. Read it - only you can send it.");
          break;
        }
        hideSlash();
        // a half-written message is kept above what is asked for (a "/" that only opened the command list is none)
        input.value = !/^\s*(\/\S*)?\s*$/.test(input.value) ?`${input.value.trimEnd()}\n\n${String(m.text ?? "")}` : String(m.text ?? "");
        autoGrow();
        input.focus();
        break;
      case "restoreText":
        if (typeof m.text === "string" && !input.value.trim()) { input.value = m.text; autoGrow(); }
        break;
      case "error":
        // Said where the person speaks. An error of something else while the microphone runs must not take the dictation its field: the
        // state message that follows a failed recording ends it.
        if (state.dictateInto && state.dictateInto.input !== input) state.dictateInto.note(human(String(m.message ?? "Error")), "err");
        if (state.recording || state.transcribing) state.recFailed = true;
        else { state.sendAfter = false; state.recStarting = false; state.dictateInto = null; }          // it never started
        line("error", human(String(m.message ?? "Error"), m.project));
        // after a setup run, an error while the chat is being opened ends the "Connecting the chat" step (it would spin forever)
        if (state.ran && state.conn === "connecting") { state.connectError = human(String(m.message ?? "Error")).slice(0, 500); renderSetup(); }
        break;
      case "info":
        // fallback for a host without speakDone only: a host with it may be reporting an OLDER summary while a newer one is prepared
        if (!state.hostSpeakDone && /Speech output failed/i.test(String(m.message ?? ""))) setSpeaking(false);
        line("muted", human(String(m.message ?? ""), m.project));
        break;
      case "readiness": {
        // onboard.js draws the setup check; the connection row takes the Claude Code item from it (state and version)
        const c = Array.isArray(m.items) ? m.items.find((i) => i && i.id === "claude") : null;
        state.claude = c && typeof c === "object" ? { state: String(c.state || ""), version: typeof c.version === "string" ? c.version.slice(0, 40) : "", detail: String(c.detail || "").slice(0, 300) } : null;
        renderConnBar();
        break;
      }
      default:
        if (rich()) rich().handle(m);
        break;
    }
  });

  setBusy(false);
  updateControls();
  post({ type: "ready" });
})();
