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
  let turnNo = 0;

  const md = (node, text) => {
    try { node.textContent = ""; node.appendChild(window.CorvinMarkdown.render(text)); } catch { node.textContent = text; }
  };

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

  function setBusy(on) {
    busy = on;
    sendBtn.textContent = on ? "Stop" : "Send";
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
      if (c.ref) {
        const ref = document.createElement("span");
        ref.className = "muted side-card-ref";
        ref.textContent = c.ref;
        head.append(ref);
      }
      const un = button("Unpin", "side-unpin", () => vscode.postMessage({ type: "unpin", id: c.id }));
      head.append(un);
      const body = document.createElement("div");
      body.className = "side-card-text";
      body.textContent = c.text || "";
      const toAgent = button("To agent (btw)", "side-card-btw", () => openPreview(c.text || c.ref || ""));
      card.append(head, body, toAgent);
      boardList.append(card);
    }
  }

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
    bubble("user", text);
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

  // The canvas panel (ADR-2371/CONCEPT-0154 backend; CONCEPT-0171 side-chat wiring): mounted lazily on first toggle-open, so a
  // side chat that never draws pays nothing for it. `vscode.postMessage` is the same channel this page already uses.
  let canvasPanel = null;
  const canvasHost = $("side-canvas-host");
  const canvasToggle = $("side-canvas-toggle");
  canvasToggle.addEventListener("click", () => {
    const opening = canvasHost.hidden;
    canvasHost.hidden = !opening;
    canvasToggle.setAttribute("aria-expanded", String(opening));
    if (opening && !canvasPanel && window.CorvinCanvasPanel) {
      canvasPanel = window.CorvinCanvasPanel.mount(canvasHost, { post: (m) => vscode.postMessage(m) });
      vscode.postMessage({ type: "canvasList" });
    }
  });

  window.addEventListener("message", (e) => {
    const m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.type === "state") { state = { ...state, ...m }; renderTarget(); }
    else if (m.type === "history") renderHistory(Array.isArray(m.turns) ? m.turns : []);
    else if (m.type === "event" && m.event) onEvent(m.event);
    else if (m.type === "board") renderBoard(m.board);
    else if (/^canvas/.test(m.type)) { if (canvasPanel) canvasPanel.handle(m); }
    else if (m.type === "btwResult") {
      const words = { injected: "delivered to the running answer", queued: "queued - delivered when the answer reads input", no_active_stream: "not delivered - the main chat is not answering", refused: `refused${m.reason ? ` (${m.reason})` : ""}`, failed: `failed${m.reason ? ` (${m.reason})` : ""}` };
      status.textContent = `Note: ${words[m.status] || m.status}`;
      // every state that did not deliver puts the text back, so nothing is lost (CONCEPT-0107)
      if (m.status !== "injected" && m.status !== "queued" && m.text) openPreview(m.text);
    } else if (m.type === "error") line("error", String(m.message || "Error"));
  });
  renderTarget();
  vscode.postMessage({ type: "ready" });
})();
