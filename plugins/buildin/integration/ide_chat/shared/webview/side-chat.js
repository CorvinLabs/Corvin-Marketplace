// The side chat page (CONCEPT-0150, T-0654/T-0655/T-0656 minimal; plugin ADR-0021). A second, separate conversation next to the main chat:
// it is its own console session (kind "side", parent_sid = the open main chat), so a question here never reaches the running agent. The
// page draws what the host (vscode/src/sideChat.js) sends and asks it for everything - it never talks to the console itself.
//
// host -> page: state {main:{sid,title,running}|null, side:{sid}|null, connection}, history {turns}, event {event}, board {board},
//               btwResult {status, reason?, text}, error {message}
// page -> host: ready, send {text}, cancel, btw {text}, pin {text, ref}, note {text}, unpin {id}
//
// Passing something to the running agent is ALWAYS a preview and an explicit click ("To agent (btw)" -> the exact text -> "Send to agent");
// nothing is ever sent there by itself (CONCEPT-0150 section 5).
(function () {
  "use strict";
  const vscode = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : { postMessage() {} };
  const $ = (id) => document.getElementById(id);

  // Same icon shapes as chat.html's own ICONS map (operator request 2026-12-23) - just the five
  // this page actually uses, not the whole set.
  const ICONS = {
    phone: '<path d="M5 4h4l2 5-2.500 1.500a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    send: '<path d="M12 19V5M5.5 11.5L12 5l6.5 6.5"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="1.5"/>',
    paperclip: '<path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8"/>',
    folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2H9l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z"/>',
    pencil: '<path d="M4.5 19.5l1-4L16 5l3 3L8.5 18.5z"/><path d="M14 7l3 3"/>',
  };
  function iconSvg(name) {
    return `<svg class="svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ""}</svg>`;
  }
  function setIcon(btn, name) {
    const el = btn && btn.querySelector("[data-icon]");
    if (!el) return;
    el.dataset.icon = name;
    el.innerHTML = iconSvg(name);
  }
  for (const el of document.querySelectorAll("[data-icon]")) el.innerHTML = iconSvg(el.dataset.icon);
  const log = $("side-log");
  const input = $("side-input");
  const sendBtn = $("side-send");
  const btwBtn = $("side-btw");
  const target = $("side-target");
  const preview = $("side-preview");
  const previewText = $("side-preview-text");
  const boardList = $("side-board-list");
  const noteInput = $("side-note");
  const status = $("side-status");
  let state = { main: null, side: null, connection: "" };
  let current = null;     // the answer being streamed: { outer, body, text }
  let busy = false;
  let spokenWaiting = "";   // heard on a voice call while an answer was running
  let turnNo = 0;

  const md = (node, text) => {
    try { node.textContent = ""; node.appendChild(window.CorvinMarkdown.render(text)); } catch { node.textContent = text; }
  };

  // a link in an answer opens like in the main chat: the host decides what it is and shows it
  document.addEventListener("click", (e) => {
    const a = e.target.closest ? e.target.closest("a.md-link") : null;
    if (!a) return;
    e.preventDefault();
    const m = a.dataset.kbid ? { type: "openRef", ref: a.dataset.kbid } : window.CorvinMarkdown.linkMessage(a);
    if (m) vscode.postMessage(m);
  });

  function bubble(role, text) {
    const outer = document.createElement("div");
    outer.className = `msg ${role}`;
    const col = document.createElement("div");
    col.className = "col";
    const meta = document.createElement("div");
    meta.className = "meta";
    const who = document.createElement("span");
    who.className = "role";
    who.textContent = role === "user" ? "You" : "Corvin (side)";
    meta.append(who);
    const body = document.createElement("div");
    body.className = "body";
    if (role === "assistant") md(body, text || ""); else body.textContent = text || "";
    col.append(meta, body);
    outer.append(col);
    if (role === "assistant") {
      const tools = document.createElement("div");
      tools.className = "side-msg-tools";
      const pin = button("Pin to board", "side-pin", () => vscode.postMessage({ type: "pin", text: body.textContent.slice(0, 2000), ref: outer.dataset.ref || "" }));
      const pass = button("Pass on as btw", "side-pass", () => openPreview(body.textContent));
      pass.title = "Opens a preview of the note for the running agent; nothing is sent before you click Send to agent";
      tools.append(pin, pass);
      col.append(tools);
    }
    log.append(outer);
    log.scrollTop = log.scrollHeight;
    return { outer, body, text: text || "" };
  }

  function button(label, cls, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }

  function line(cls, text) {
    const d = document.createElement("div");
    d.className = `side-line ${cls}`;
    d.textContent = text;
    log.append(d);
    log.scrollTop = log.scrollHeight;
    return d;
  }

  let lastSent = null;                  // the bubble of the message on its way, taken back when it could not be sent
  function setBusy(on) {
    busy = on;
    if (!on && spokenWaiting) { const t = spokenWaiting; spokenWaiting = ""; setTimeout(() => sendSpoken(t), 0); }
    sendBtn.dataset.state = on ? "stop" : "send";
    sendBtn.classList.toggle("stop", on);
    sendBtn.setAttribute("aria-label", on ? "Stop the answer" : "Send");
    setIcon(sendBtn, on ? "stop" : "send");
  }

  function renderTarget() {
    const m = state.main;
    target.textContent = m ? `Agent: ${m.title || "Untitled chat"} - ${m.running ? "running" : "idle"}` : "Agent: no chat open";
    target.classList.toggle("running", !!(m && m.running));
    btwBtn.disabled = !(m && m.running);
    btwBtn.title = m && m.running ? "Pass a note to the running answer of the main chat (you see it first)" : "Active while the main chat answers";
    $("side-preview-send").disabled = !(m && m.running);
  }

  function renderHistory(turns) {
    log.textContent = "";
    current = null;
    turnNo = 0;
    setBusy(false);                     // another chat, or a page read again: a running answer says so with its next words
    if (!turns.length) line("muted", state.side ? "No messages yet." : "Ask on the side - does not reach the agent. The side chat starts with your first question.");
    for (const t of turns) {
      const parts = Array.isArray(t.parts) ? t.parts : [];
      const text = parts.filter((p) => p && p.kind === "text" && typeof p.text === "string").map((p) => p.text).join("\n\n");
      if (t.btw) continue;
      turnNo++;
      if (t.role === "user") bubble("user", text);
      else if (t.role === "assistant") bubble("assistant", text).outer.dataset.ref = `turn:${turnNo}`;
    }
  }

  function renderBoard(board) {
    boardList.textContent = "";
    const cards = (board && Array.isArray(board.cards) ? board.cards : []).slice().sort((a, b) => a.order - b.order);
    $("side-board-count").textContent = String(cards.length);
    if (!cards.length) {
      const e = document.createElement("div");
      e.className = "muted side-empty";
      e.textContent = "Nothing pinned yet. Pin an answer, or add a note.";
      boardList.append(e);
      return;
    }
    const imageCards = cards.filter((c) => isImageRef(c.ref));
    for (const c of cards) {
      const card = document.createElement("div");
      card.className = `side-card kind-${c.kind}`;
      card.dataset.id = c.id;
      const head = document.createElement("div");
      head.className = "side-card-head";
      const kind = document.createElement("span");
      kind.className = "side-card-kind";
      kind.textContent = c.kind;
      head.append(kind);
      if (c.ref && !isImageRef(c.ref)) {
        const ref = document.createElement("span");
        ref.className = "muted side-card-ref";
        ref.textContent = c.ref;
        head.append(ref);
      }
      const un = button("Unpin", "side-unpin", () => vscode.postMessage({ type: "unpin", id: c.id }));
      head.append(un);
      card.append(head);
      if (isImageRef(c.ref)) {
        const thumbBtn = document.createElement("button");
        thumbBtn.type = "button";
        thumbBtn.className = "side-card-thumb";
        thumbBtn.setAttribute("aria-label", "Open this drawing - view large, navigate, draw together with the agent");
        const thumbImg = document.createElement("img");
        thumbImg.alt = "";
        thumbBtn.append(thumbImg);
        requestMedia(c.ref).then((m) => { thumbImg.src = `data:${m.mime};base64,${m.b64}`; }).catch(() => {
          thumbBtn.classList.add("side-card-thumb-error");
          thumbBtn.textContent = "Could not load this image.";
        });
        thumbBtn.addEventListener("click", () => openLightbox(imageCards, imageCards.indexOf(c)));
        card.append(thumbBtn);
      }
      const body = document.createElement("div");
      body.className = "side-card-text";
      body.textContent = c.text || "";
      const toAgent = button("To agent (btw)", "side-card-btw", () => openPreview(c.text || c.ref || ""));
      card.append(body, toAgent);
      boardList.append(card);
    }
  }

  // A card is an image if its ref names one, regardless of its kind - "drawing" is the agent/
  // sketch-tool path, but "attachment"/"visual" (BOARD_CARD_KINDS) can just as well be a pinned
  // PNG/JPEG. The kind alone is not a reliable signal (operator request 2026-12-23: images as a
  // visible medium, not just a path string).
  const IMAGE_REF_RE = /\.(png|jpe?g|webp|gif)$/i;
  function isImageRef(ref) { return typeof ref === "string" && IMAGE_REF_RE.test(ref); }

  // ---- fetching board-image bytes through the host (SideChatController.fetchMedia) ---------
  const mediaCache = new Map();   // ref -> {mime, b64}
  const mediaWaiters = new Map(); // reqId -> {resolve, reject, ref}
  let mediaReqSeq = 0;
  function requestMedia(ref) {
    if (mediaCache.has(ref)) return Promise.resolve(mediaCache.get(ref));
    return new Promise((resolve, reject) => {
      const id = `sm${++mediaReqSeq}`;
      mediaWaiters.set(id, { resolve, reject, ref });
      vscode.postMessage({ type: "fetchMedia", id, ref });
    });
  }
  function onMediaResult(m) {
    const w = mediaWaiters.get(m.id);
    if (!w) return;
    mediaWaiters.delete(m.id);
    if (m.ok) {
      const entry = { mime: String(m.mime || "image/png"), b64: String(m.b64 || "") };
      mediaCache.set(w.ref, entry);
      w.resolve(entry);
    } else {
      w.reject(new Error(String(m.error || "The image could not be loaded.")));
    }
  }

  // ---- the image lightbox: navigate every drawing card on the board, zoom to full view, jump
  // into the canvas panel to keep drawing on it together with the agent (operator request
  // 2026-12-23: "mach das die bilder als medium sichtbar sind... navigieren und gross machen...
  // und darauf selbst zeichnen kann"). -----------------------------------------------------
  const lightbox = $("side-lightbox");
  const lightboxImg = $("lightbox-img");
  const lightboxCount = $("lightbox-count");
  const lightboxPrev = $("lightbox-prev");
  const lightboxNext = $("lightbox-next");
  let lightboxCards = [];
  let lightboxIndex = -1;

  function showLightboxCard() {
    const c = lightboxCards[lightboxIndex];
    if (!c) return;
    lightboxCount.textContent = `${lightboxIndex + 1} / ${lightboxCards.length}`;
    lightboxPrev.disabled = lightboxNext.disabled = lightboxCards.length < 2;
    lightboxImg.removeAttribute("src");
    lightboxImg.alt = "Loading...";
    requestMedia(c.ref).then((m) => {
      if (lightboxCards[lightboxIndex] !== c) return; // navigated away while this was loading
      lightboxImg.src = `data:${m.mime};base64,${m.b64}`;
      lightboxImg.alt = c.text || c.ref || "Drawing";
    }).catch((e) => { if (lightboxCards[lightboxIndex] === c) lightboxImg.alt = e.message || "Could not load this image."; });
  }

  function openLightbox(cards, index) {
    lightboxCards = cards;
    lightboxIndex = index;
    lightbox.hidden = false;
    showLightboxCard();
  }

  function closeLightbox() {
    lightbox.hidden = true;
    lightboxCards = [];
    lightboxIndex = -1;
  }

  function lightboxStep(delta) {
    if (!lightboxCards.length) return;
    lightboxIndex = (lightboxIndex + delta + lightboxCards.length) % lightboxCards.length;
    showLightboxCard();
  }

  lightboxPrev.addEventListener("click", () => lightboxStep(-1));
  lightboxNext.addEventListener("click", () => lightboxStep(1));
  $("lightbox-close").addEventListener("click", closeLightbox);
  document.addEventListener("keydown", (e) => {
    if (lightbox.hidden) return;
    if (e.key === "Escape") closeLightbox();
    else if (e.key === "ArrowLeft") lightboxStep(-1);
    else if (e.key === "ArrowRight") lightboxStep(1);
  });

  $("lightbox-draw").addEventListener("click", () => {
    const c = lightboxCards[lightboxIndex];
    if (!c) return;
    requestMedia(c.ref).then((m) => {
      const panel = ensureCanvasOpen();
      if (panel) panel.importImage(m.b64, c.ref.split("/").pop(), m.mime);
      closeLightbox();
    }).catch(() => {});
  });

  function openPreview(text) {
    previewText.value = String(text || "").slice(0, 4000);
    preview.hidden = false;
    renderTarget();
    previewText.focus();
  }

  function onEvent(ev) {
    if (ev.type === "delta" && typeof ev.text === "string") {
      if (!current) current = bubble("assistant", "");
      current.text += ev.text;
      md(current.body, current.text);
      setBusy(true);
    } else if (ev.type === "result" && current && !current.text.trim() && typeof ev.text === "string") {
      current.text = ev.text;
      md(current.body, ev.text);
    } else if (ev.type === "error") {
      line("error", String(ev.message || "Error"));
    } else if (ev.type === "done") {
      if (current) { turnNo++; current.outer.dataset.ref = `turn:${turnNo}`; }
      current = null;
      setBusy(false);
      if (ev.interrupted) line("muted", "Connection lost. Reconnecting.");
    }
  }

  function send() {
    if (busy) { vscode.postMessage({ type: "cancel" }); return; }
    const text = input.value.trim();
    if (!text) return;
    log.querySelectorAll(".side-line.muted").forEach((n) => { if (/No messages yet|Ask on the side/.test(n.textContent)) n.remove(); });
    turnNo++;
    lastSent = bubble("user", text);
    input.value = "";
    setBusy(true);
    vscode.postMessage({ type: "send", text });
  }

  sendBtn.addEventListener("click", send);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
  btwBtn.addEventListener("click", () => openPreview(input.value.trim()));
  $("side-preview-cancel").addEventListener("click", () => { preview.hidden = true; });
  $("side-preview-send").addEventListener("click", () => {
    const text = previewText.value.trim();
    if (!text) return;
    preview.hidden = true;
    status.textContent = "Note: sending...";
    vscode.postMessage({ type: "btw", text });
  });
  $("side-note-add").addEventListener("click", () => {
    const text = noteInput.value.trim();
    if (!text) return;
    noteInput.value = "";
    vscode.postMessage({ type: "note", text });
  });
  $("side-board-toggle").addEventListener("click", () => {
    const b = $("side-board");
    b.hidden = !b.hidden;
    $("side-board-toggle").setAttribute("aria-expanded", String(!b.hidden));
  });

  // Mic + attach (operator request 2026-12-23: "same functions as the main chat"). Mic reuses the
  // main ChatController's recorder (sideChat.js's micStart/micStop -> standaloneStartRecording),
  // the same guarantee the Voice Summary panel already relies on so two recordings can never fight
  // over one microphone.
  const micBtn = $("side-mic");
  let micRecording = false;
  micBtn.addEventListener("click", () => {
    vscode.postMessage({ type: micRecording ? "micStop" : "micStart" });
  });
  const callBtn = $("side-call");
  callBtn.addEventListener("click", () => vscode.postMessage({ type: "callToggle" }));
  const sendSpoken = (text) => {
    if (busy) { spokenWaiting = text; status.textContent = "Voice: sent after this answer."; return; }
    const draft = input.value;
    input.value = text;
    send();
    input.value = draft;
  };
  $("side-attach-files").addEventListener("click", () => vscode.postMessage({ type: "attachPick", kind: "files" }));
  $("side-attach-folder").addEventListener("click", () => vscode.postMessage({ type: "attachPick", kind: "folder" }));

  // The canvas panel (ADR-2371/CONCEPT-0154 backend; CONCEPT-0171 side-chat wiring): mounted lazily on first toggle-open, so a
  // side chat that never draws pays nothing for it. `vscode.postMessage` is the same channel this page already uses.
  let canvasPanel = null;
  const canvasHost = $("side-canvas-host");
  const canvasToggle = $("side-canvas-toggle");
  const boardSection = $("side-board");
  // Drawing together needs real room (operator 2026-12-24: "das Zeichenpanel soll auch gross sein, damit man genug sieht") - the
  // idea board competes for the same vertical space, so it is parked (not destroyed - its own toggle still works) while the canvas
  // is open and restored to whatever state the person had it in once the canvas closes again.
  let boardWasHiddenBeforeCanvas = null;
  // Maximizing the canvas (operator 2026-12-24: "der zeichenbereich soll maximierbar sein" / "unten
  // soll auch ein vollwertiger chat sein mit anhaengen und mic") hides this page's OWN chrome -
  // never the composer or the attach/mic row, which stay siblings of #side-canvas-host the whole
  // time and so keep working unchanged - so the panel's own flex:1 (CSS) can claim the freed space.
  // No position:fixed, no re-parenting: a real part of this page's normal flex column, just with
  // fewer, less space-hungry siblings for the moment.
  const MAXIMIZE_HIDDEN_IDS = ["side-head", "side-log", "side-board-toggle", "side-board", "side-preview", "side-status"];
  let hiddenStateBeforeMaximize = null;
  function onCanvasMaximizeChange(maximized) {
    const els = MAXIMIZE_HIDDEN_IDS.map((id) => $(id));
    if (maximized) {
      hiddenStateBeforeMaximize = els.map((e) => e.hidden);
      for (const e of els) e.hidden = true;
      canvasHost.style.maxHeight = "100%";
    } else if (hiddenStateBeforeMaximize) {
      els.forEach((e, i) => { e.hidden = hiddenStateBeforeMaximize[i]; });
      hiddenStateBeforeMaximize = null;
      canvasHost.style.maxHeight = "";
    }
  }
  /** Makes the canvas panel visible and mounted, without touching an already-open one - the
   * toggle button's open half, reused by the lightbox's "Draw on this" button so it does not
   * need its own idea of how the panel gets shown. */
  function ensureCanvasOpen() {
    if (canvasHost.hidden) {
      canvasHost.hidden = false;
      canvasToggle.setAttribute("aria-expanded", "true");
      if (boardWasHiddenBeforeCanvas === null) {
        boardWasHiddenBeforeCanvas = boardSection.hidden;
        boardSection.hidden = true;
        $("side-board-toggle").setAttribute("aria-expanded", "false");
      }
    }
    if (!canvasPanel && window.CorvinCanvasPanel) {
      canvasPanel = window.CorvinCanvasPanel.mount(canvasHost, { post: (m) => vscode.postMessage(m), onMaximizeChange: onCanvasMaximizeChange, maximizeLabels: ["Maximize", "Restore"] });
      vscode.postMessage({ type: "canvasList" });
    }
    return canvasPanel;
  }
  canvasToggle.addEventListener("click", () => {
    if (canvasHost.hidden) { ensureCanvasOpen(); return; }
    if (canvasPanel && canvasPanel.isMaximized()) canvasPanel.setMaximized(false); // restore BEFORE hiding, never leave the panel thinking it still is
    canvasHost.hidden = true;
    canvasToggle.setAttribute("aria-expanded", "false");
    if (boardWasHiddenBeforeCanvas !== null) {
      boardSection.hidden = boardWasHiddenBeforeCanvas;
      $("side-board-toggle").setAttribute("aria-expanded", String(!boardSection.hidden));
      boardWasHiddenBeforeCanvas = null;
    }
  });

  window.addEventListener("message", (e) => {
    const m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.type === "state") { state = { ...state, ...m }; renderTarget(); }
    else if (m.type === "history") renderHistory(Array.isArray(m.turns) ? m.turns : []);
    else if (m.type === "event" && m.event) onEvent(m.event);
    else if (m.type === "board") renderBoard(m.board);
    else if (m.type === "mediaResult" && typeof m.id === "string") onMediaResult(m);
    else if (/^canvas/.test(m.type)) { if (canvasPanel) canvasPanel.handle(m); }
    else if (m.type === "btwResult") {
      const words = { injected: "delivered to the running answer", queued: "queued - delivered when the answer reads input", no_active_stream: "not delivered - the main chat is not answering", refused: `refused${m.reason ? ` (${m.reason})` : ""}`, failed: `failed${m.reason ? ` (${m.reason})` : ""}` };
      status.textContent = `Note: ${words[m.status] || m.status}`;
      // every state that did not deliver puts the text back, so nothing is lost (CONCEPT-0107)
      if (m.status !== "injected" && m.status !== "queued" && m.text) openPreview(m.text);
    } else if (m.type === "callState") {
      const on = m.phase !== "off";
      const label = on ? `End voice call (${m.phase})${m.heard ? `: ${m.heard}` : ""}` : "Start voice call";
      callBtn.classList.toggle("on", on);
      callBtn.setAttribute("aria-pressed", String(on));
      callBtn.setAttribute("aria-label", label);
      callBtn.title = label;
      status.textContent = on ? `Voice call: ${m.phase}${m.heard ? ` - "${m.heard}"` : ""}` : "";
      if (!on) spokenWaiting = "";
    } else if (m.type === "callDelegate" && typeof m.text === "string") {
      sendSpoken(m.text);
    } else if (m.type === "micState") {
      micRecording = !!m.recording;
      micBtn.classList.toggle("recording", micRecording);
      micBtn.classList.toggle("starting", !!m.starting);
      micBtn.classList.toggle("transcribing", !!m.transcribing);
      micBtn.setAttribute("aria-label", m.transcribing ? "Transcribing" : micRecording ? "Stop recording" : "Voice input");
    } else if (m.type === "micTranscript" && typeof m.text === "string") {
      input.value = (input.value ? `${input.value} ` : "") + m.text;
      input.focus();
    } else if (m.type === "attached") {
      const ok = Array.isArray(m.files) ? m.files.length : 0;
      const bad = Array.isArray(m.failed) ? m.failed.length : 0;
      if (ok || bad) status.textContent = `Attached ${ok} file(s)${bad ? `, ${bad} failed` : ""}.`;
    } else if (m.type === "sendFailed") {
      if (lastSent) { lastSent.outer.remove(); lastSent = null; turnNo--; }
      setBusy(false);
      if (typeof m.text === "string") input.value = input.value.trim() ? `${m.text}\n${input.value}` : m.text;
      line("error", String(m.message || "The message was not sent."));
    } else if (m.type === "error") line("error", String(m.message || "Error"));
  });
  renderTarget();
  vscode.postMessage({ type: "ready" });
})();
