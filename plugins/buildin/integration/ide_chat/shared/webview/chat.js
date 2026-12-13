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
  const ctxToggle = $("ctx-toggle");
  const ctxLabel = $("ctx-label");
  const consoleBtn = $("open-console");
  const moveBtn = $("move-chat");
  const setupBox = $("setup");
  const setupText = $("setup-text");
  const setupInstall = $("setup-install");
  const setupStart = $("setup-start");
  const setupRetry = $("setup-retry");

  const state = {
    conn: "connecting",
    sid: null,
    busy: false,
    recording: false,
    transcribing: false,
    voiceOut: true,
    voiceIn: true,
    current: null,
    tools: new Map(),
  };
  // rich.js (attachments, media, background tasks) builds on these; it loads right after this file.
  window.CorvinChatUi = {
    state, log, input, chatSel, post,
    scrollDown: () => scrollDown(),
    updateControls: () => updateControls(),
    bubble: (role, text) => bubble(role, text),
    line: (cls, text) => line(cls, text),
  };
  const rich = () => window.CorvinRich || null;

  // ---- rendering ---------------------------------------------------------
  function scrollDown() {
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
    if (nearBottom) log.scrollTop = log.scrollHeight;
  }

  function line(cls, text) {
    const d = document.createElement("div");
    d.className = `line ${cls}`;
    d.textContent = text;
    log.appendChild(d);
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
    log.appendChild(outer);
    scrollDown();
    return { node: col, outer, body, text: text ?? "", all: text ?? "", timer: null, split: false };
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
    s.textContent = `${name || "tool"}${sum ? ` · ${sum.slice(0, 120)}` : ""}`;
    d.appendChild(s);
    if (input != null) {
      const pre = document.createElement("pre");
      let txt;
      try { txt = typeof input === "string" ? input : JSON.stringify(input, null, 2); } catch { txt = String(input); }
      pre.textContent = txt.length > 6000 ? `${txt.slice(0, 6000)}\n...` : txt;
      d.appendChild(pre);
    }
    const parent = state.current ? state.current.node : log;
    parent.appendChild(d);
    if (id) state.tools.set(String(id), d);
    scrollDown();
    return d;
  }

  function toolDiff(ev) {
    const d = state.tools.get(String(ev.id ?? ""));
    const host = d ?? toolBlock("change", null, ev.id);
    const pre = document.createElement("pre");
    pre.className = "diff";
    if (typeof ev.diff === "string") {
      const MAX_DIFF_LINES = 4000;
      const all = ev.diff.split("\n");
      for (const ln of all.slice(0, MAX_DIFF_LINES)) {
        const span = document.createElement("span");
        span.className = ln.startsWith("+") ? "add" : ln.startsWith("-") ? "del" : ln.startsWith("@@") ? "hunk" : "";
        span.textContent = `${ln}\n`;
        pre.appendChild(span);
      }
      if (all.length > MAX_DIFF_LINES) {
        const more = document.createElement("span");
        more.className = "hunk";
        more.textContent = `... ${all.length - MAX_DIFF_LINES} more lines not shown`;
        pre.appendChild(more);
      }
    } else {
      pre.textContent = ev.diff_withheld ? `Diff not shown (${ev.diff_withheld})` : "Changed";
    }
    host.appendChild(pre);
    host.open = true;
    scrollDown();
  }

  function finishTurn() {
    const cur = state.current;
    if (cur) {
      clearTimeout(cur.timer);
      cur.timer = null;
      renderMarkdownInto(cur.body, cur.text);
      cur.outer.classList.remove("streaming");
      if (state.voiceOut && cur.all.trim()) {
        setSpeaking(true);
        post({ type: "speak", text: cur.all });
      }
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
        if (!state.current) log.querySelectorAll('[data-interrupted="1"]').forEach((n) => (n.closest(".msg") ?? n).remove());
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
        line("muted", "A note was not delivered: the answer had already finished.");
        break;
      case "btw_status":
        line("muted", `Note: ${String(ev.status ?? "")}`);
        break;
      case "artifact":
        if (rich()) rich().artifact(ev);
        else line("muted", `File: ${String(ev.name ?? ev.path ?? "artifact")}`);
        break;
      case "voice":
        if (rich()) rich().voice(ev);
        break;
      case "bg_status":
        if (rich()) rich().bgStatus(ev);
        break;
      case "done":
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

  function renderHistory(turns) {
    if (state.current) clearTimeout(state.current.timer);
    if (rich()) rich().reset();
    log.textContent = "";
    state.current = null;
    state.tools.clear();
    setBusy(false);
    if (!turns.length) {
      line("muted hint", "Ask CorvinOS anything. The active file and your selection are sent along when context is on.");
      return;
    }
    for (const t of turns) {
      const parts = Array.isArray(t.parts) ? t.parts : [];
      if (t.role === "user") {
        const joined = parts.filter((p) => p && p.kind === "text" && typeof p.text === "string").map((p) => p.text).join("\n\n");
        // the console's attachment block comes first, the editor-context block after it (the host builds it in that order)
        const att = rich() ? rich().splitAttachments(joined) : { text: joined, files: [] };
        const shown = stripContext(att.text);
        const b = bubble("user", shown.text || (att.files.length ? "(attachments)" : ""), t.ts);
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
        // generated files belong to the answer that made them: shown below its text
        for (const a of cur.pendingArtifacts || []) rich().artifact(a, cur.node);
        state.current = null;
      }
    }
    log.scrollTop = log.scrollHeight;
  }

  // ---- controls ----------------------------------------------------------
  function setBusy(b) {
    state.busy = b;
    sendBtn.textContent = b ? "Stop" : "Send";
    sendBtn.title = b ? "Stop the answer" : "Send (Enter)";
    input.placeholder = b ? "Add a note to the answer..." : "Ask CorvinOS...";
    input.title = b ? "Sent as a /btw note to the running answer. Esc stops the answer." : "Enter sends, Shift+Enter adds a new line.";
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
    sendBtn.disabled = !live && !state.busy;
    micBtn.disabled = !state.voiceIn || state.transcribing || (!live && !state.recording);
    micBtn.classList.toggle("recording", state.recording);
    micBtn.textContent = state.recording ? "Stop" : state.transcribing ? "..." : "Mic";
    micBtn.title = !state.voiceIn ? "No recorder found (see README)" : state.recording ? "Stop and send the recording" : "Speak to CorvinOS";
    speakBtn.classList.toggle("on", state.voiceOut);
    speakBtn.setAttribute("aria-pressed", String(state.voiceOut));
    delBtn.disabled = !state.sid;
  }

  function submit() {
    const text = input.value.trim();
    const hasAtt = !!(rich() && rich().hasPending());
    if (!text && !hasAtt) return;
    if (rich() && rich().isUploading() && !state.busy) {
      line("muted", "Files are still being uploaded. Send again in a moment, so they go with this message.");
      return;
    }
    hideSlash();
    // /new and /stop (and the aliases) are performed by the view itself, like the console's composer.
    const local = window.CorvinSlash.localAction(text);
    if (local) {
      input.value = "";
      autoGrow();
      post({ type: local });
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
      post({ type: "btw", text: note });
      line("muted", `Note sent: ${note}`);
    } else {
      // A /btw note needs a running answer; with none, the rest is an ordinary message.
      const plain = /^\/btw(\s|$)/i.test(text) ? text.replace(/^\/btw\s*/i, "") : text;
      if (!plain && !hasAtt) {
        input.value = "";
        return;
      }
      // A slash command is dispatched by the console only as the whole message, so attachments wait for the next plain one.
      const withFiles = hasAtt && !plain.startsWith("/");
      const attachments = withFiles ? rich().take() : [];
      if (hasAtt && !withFiles) line("muted", "Attachments go with your next plain message, not with a command.");
      const shown = bubble("user", plain || "(attachments)");
      if (attachments.length) shown.node.append(rich().chipsFor(attachments));
      post({ type: "send", text: plain, includeContext: ctxToggle.checked, attachments });
      setBusy(true);
      currentAssistant();                                  // the answer's row with its dots, as in the console
    }
    input.value = "";
    autoGrow();
  }

  // ---- slash command palette ---------------------------------------------
  const slashBox = $("slash");
  let slashItems = [];
  let slashSel = 0;

  function hideSlash() {
    slashBox.hidden = true;
    slashItems = [];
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
      row.setAttribute("role", "option");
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
      submit();
    } else if (e.key === "Escape" && state.busy) {
      post({ type: "cancel" });
    }
  });
  input.addEventListener("input", () => {
    autoGrow();
    slashSel = 0;                       // typing starts the choice over; only the arrow keys move the highlight
    updateSlash();
  });
  micBtn.addEventListener("click", () => post({ type: state.recording ? "recordStop" : "recordStart" }));
  speakBtn.addEventListener("click", () => {
    state.voiceOut = !state.voiceOut;
    if (!state.voiceOut) stopSpeaking();
    post({ type: "setVoiceOut", on: state.voiceOut });
    updateControls();
  });
  newBtn.addEventListener("click", () => post({ type: "newChat" }));
  delBtn.addEventListener("click", () => { if (state.sid) post({ type: "deleteChat", sid: state.sid }); });
  chatSel.addEventListener("change", () => { if (chatSel.value) post({ type: "switchChat", sid: chatSel.value }); });
  chatSel.addEventListener("focus", () => post({ type: "refreshChats" }));
  ctxToggle.addEventListener("change", () => post({ type: "setContext", on: ctxToggle.checked }));
  consoleBtn.addEventListener("click", () => post({ type: "openConsole" }));
  moveBtn.addEventListener("click", () => post({ type: "moveChat" }));
  $("moved-here").addEventListener("click", () => post({ type: "useHere" }));
  setupInstall.addEventListener("click", () => post({ type: "installCorvin" }));
  setupStart.addEventListener("click", () => post({ type: "startCorvin" }));
  setupRetry.addEventListener("click", () => post({ type: "retry" }));

  function renderSetup(setup) {
    if (!setup || typeof setup !== "object" || state.conn === "connected") {
      setupBox.hidden = true;
      return;
    }
    setupBox.hidden = false;
    let text;
    if (setup.busy === "installing") text = "Installing CorvinOS in the terminal. The chat connects by itself when the console is up.";
    else if (setup.busy === "starting") text = "Starting CorvinOS...";
    else if (setup.canStart) text = "CorvinOS is installed but its console is not running.";
    else text = "CorvinOS was not found on this computer. Install it to use the chat.";
    if (typeof setup.hint === "string" && setup.hint) text += `\n${setup.hint}`;
    setupText.textContent = text;
    setupInstall.hidden = !!setup.canStart;
    setupInstall.disabled = !setup.canInstall || !!setup.busy;
    setupStart.hidden = !setup.canStart;
    setupStart.disabled = !!setup.busy;
  }
  // A middle click must not open the page in a new browser window.
  document.addEventListener("auxclick", (e) => e.preventDefault());
  log.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest("a.md-link");
    if (a) {
      e.preventDefault();
      post({ type: "openLink", url: a.dataset.url });
    }
  });

  // ---- audio -------------------------------------------------------------
  let player = null;
  // The voice summary is the signature feature: the button shows while it is being prepared and read.
  function setSpeaking(on) {
    speakBtn.classList.toggle("speaking", on);
    speakBtn.setAttribute("aria-busy", String(on));
  }
  function stopSpeaking() {
    if (player) {
      player.pause();
      try { URL.revokeObjectURL(player.src); } catch { /* already gone */ }
      player = null;
    }
    setSpeaking(false);
  }
  function playAudio(mime, b64) {
    if (!/^audio\/[\w.+-]+$/.test(mime) || typeof b64 !== "string") return;
    if (!state.voiceOut) { setSpeaking(false); return; }          // switched off while the summary was being prepared
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      if (player) { player.pause(); URL.revokeObjectURL(player.src); }
      player = new Audio(url);
      setSpeaking(true);
      player.addEventListener("ended", () => { URL.revokeObjectURL(url); setSpeaking(false); }, { once: true });
      player.addEventListener("error", () => setSpeaking(false), { once: true });
      player.play().catch(() => { setSpeaking(false); line("muted", "Audio could not start. Click the Voice summary button twice to allow playback."); });
    } catch {
      line("error", "The audio answer could not be played.");
    }
  }

  // ---- messages from the host --------------------------------------------
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (!m || typeof m !== "object" || typeof m.type !== "string") return;
    switch (m.type) {
      case "state": {
        if (typeof m.conn === "string") state.conn = m.conn;
        if ("sid" in m) state.sid = m.sid ?? null;
        if (typeof m.recording === "boolean") state.recording = m.recording;
        if (typeof m.transcribing === "boolean") state.transcribing = m.transcribing;
        if (typeof m.voiceOut === "boolean") state.voiceOut = m.voiceOut;
        if (typeof m.voiceIn === "boolean") state.voiceIn = m.voiceIn;
        if (typeof m.canMove === "boolean") moveBtn.hidden = !m.canMove;
        if (typeof m.includeContext === "boolean") ctxToggle.checked = m.includeContext;
        if (Array.isArray(m.sessions)) {
          chatSel.textContent = "";
          for (const s of m.sessions) {
            if (!s || typeof s.sid !== "string") continue;
            const o = document.createElement("option");
            o.value = s.sid;
            o.textContent = String(s.title || "Untitled chat").slice(0, 80);
            chatSel.appendChild(o);
          }
        }
        if (state.sid) chatSel.value = state.sid;
        renderSetup(m.setup);
        if (state.conn !== "connected" && state.conn !== "connecting" && state.busy) setBusy(false);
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
      case "transcript": {
        const t = String(m.text ?? "").trim();
        if (!t) { line("muted", "Nothing was understood."); break; }
        hideSlash();
        if (m.autoSend && !state.busy) {
          input.value = t;
          submit();
        } else {
          input.value = input.value ? `${input.value} ${t}` : t;
          autoGrow();
          input.focus();
        }
        break;
      }
      case "audio":
        playAudio(String(m.mime ?? ""), m.base64);
        break;
      case "context":
        ctxLabel.textContent = m.file ? `${String(m.file).slice(-60)}${m.selectionLines ? ` · ${Number(m.selectionLines)} lines selected` : ""}` : "no active file";
        break;
      case "speakDone":
        setSpeaking(false);
        break;
      case "moved":
        document.body.classList.add("moved");
        $("moved").hidden = false;
        break;
      case "active":
        document.body.classList.remove("moved");
        $("moved").hidden = true;
        break;
      case "prefill":
        hideSlash();
        input.value = String(m.text ?? "");
        autoGrow();
        input.focus();
        break;
      case "error":
        line("error", String(m.message ?? "Error"));
        break;
      case "info":
        if (/Speech output failed/i.test(String(m.message ?? ""))) setSpeaking(false);
        line("muted", String(m.message ?? ""));
        break;
      default:
        if (rich()) rich().handle(m);
        break;
    }
  });

  setBusy(false);
  updateControls();
  post({ type: "ready" });
})();
