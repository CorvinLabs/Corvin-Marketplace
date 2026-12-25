// Attachments (files, folders, drops, pasted images), generated media in the chat, and background tasks of every chat.
// Shared by the VS Code and JetBrains hosts. It renders what the host relays from the console and sends intents back; it holds no
// credentials and fetches nothing itself: every byte goes through the host (the console's session cookie lives there).
// Message contract: docs/PROTOCOL.md.
(function () {
  "use strict";

  const ui = window.CorvinChatUi;
  if (!ui) return;
  const $ = (id) => document.getElementById(id);
  const post = ui.post;

  const LIMITS = { dropBytes: 20 * 1024 * 1024, files: 200, batchFiles: 10, batchBytes: 20 * 1024 * 1024 };
  const AUTO = { image: 6 * 1024 * 1024, text: 1024 * 1024, audio: 10 * 1024 * 1024, video: 8 * 1024 * 1024 };
  const MAX_INLINE = 25 * 1024 * 1024;
  const TEXT_SHOWN = 10000;
  const RECENT_S = 120;
  const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".idea", ".vscode", ".gradle"]); // same list as the host
  // Files that typically hold credentials or a private key are left out of a dropped FOLDER (a file dropped on its own is the person's
  // choice). Same rule as the hosts' own folder attachments (vscode/src/attachments.js, the JetBrains host; tests/secret-rule.json checks all
  // three). A browser drop has no path above the dropped folder and no link count, so those two checks are the hosts' only.
  // ---- secret rule (begin)
  const SECRET_DIRS = new Set([".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker"]);
  const SECRET_FILES = new Set([".env", ".npmrc", ".pypirc", ".netrc", ".pgpass", "credentials.json", ".envrc", ".git-credentials", ".vault-token",
    "application_default_credentials.json", ".htpasswd", ".dev.vars", "kubeconfig", "secrets.yaml", "secrets.yml"]);
  const ENV_EXAMPLES = new Set([".env.example", ".env.sample", ".env.template"]);
  const SECRET_EXT = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".tfvars", ".tfvars.json", ".tfstate", ".tfstate.backup", ".ppk", ".kdbx"];
  function isSecretName(name) {
    const n = String(name).toLowerCase();
    if (SECRET_FILES.has(n)) return true;
    if (n.startsWith(".env.") && !ENV_EXAMPLES.has(n)) return true;
    if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(n) && !n.endsWith(".pub")) return true;
    if (SECRET_EXT.some((e) => n.endsWith(e))) return true;
    return /^service-account.*\.json$/.test(n);
  }
  const isSecretDir = (name) => SECRET_DIRS.has(String(name).toLowerCase());
  /** A path (folder names from the top) that runs through a secret folder: one of SECRET_DIRS, or `gh` right below `.config`. */
  function isSecretPath(parts) {
    const p = [...parts].map((x) => String(x).toLowerCase());
    return p.some((n, i) => isSecretDir(n) || (n === "gh" && p[i - 1] === ".config"));
  }
  // ---- secret rule (end)
  const SECRET_LEFT_OUT = "left out: may hold a secret (attach it on its own if you mean to send it)";

  // ---- small helpers -----------------------------------------------------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function sizeLabel(n) {
    const v = Number(n) || 0;
    if (v >= 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} MB`;
    return `${Math.max(v / 1024, 0.1).toFixed(1)} KB`;
  }
  function b64FromBytes(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(out);
  }
  function bytesFromB64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function kindOf(mime, name) {
    const m = String(mime || "").toLowerCase();
    const n = String(name || "").toLowerCase();
    if (m.startsWith("image/")) return "image";
    if (m.startsWith("audio/")) return "audio";
    if (m.startsWith("video/")) return "video";
    if (m.startsWith("text/") || m === "application/json" || /\.(md|csv|json|txt|log|yaml|yml|xml)$/.test(n)) return "text";
    return "other";
  }

  // ---- fetching media through the host ----------------------------------
  let reqSeq = 0;
  const waiting = new Map();
  const blobs = new Map(); // "<sid>|<path>" -> {url, mime}; revoked when the chat is redrawn
  const retired = [];      // blob URLs of older versions of a rewritten file: an older card still shows them, so they live until clearMedia
  const inflight = new Map(); // key -> Promise: two cards for one file share one request (and one blob URL)
  function fetchMedia(path, { fresh = false } = {}) {
    const key = `${ui.state.sid}|${path}`;
    // the file may have been rewritten: read it again, but leave the older version to the card that shows it
    if (fresh && blobs.has(key) && !inflight.has(key)) { retired.push(blobs.get(key).url); blobs.delete(key); }
    if (blobs.has(key)) return Promise.resolve(blobs.get(key));
    if (inflight.has(key)) return inflight.get(key);
    const p = new Promise((resolve, reject) => {
      const id = `m${++reqSeq}`;
      const timer = setTimeout(() => { if (waiting.delete(id)) reject(new Error("The console did not answer in time.")); }, 130000);
      waiting.set(id, { resolve, reject, key, timer });
      post({ type: "media", id, path });
    }).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }
  function onMediaResult(m) {
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    clearTimeout(w.timer);
    if (!m.ok) { w.reject(new Error(String(m.error || "The file could not be loaded."))); return; }
    const mime = String(m.mime || "application/octet-stream");
    const blob = new Blob([bytesFromB64(String(m.b64 || ""))], { type: mime });
    const entry = { url: URL.createObjectURL(blob), mime, blob };
    blobs.set(w.key, entry);
    w.resolve(entry);
  }
  function clearMedia() {
    for (const e of blobs.values()) URL.revokeObjectURL(e.url);
    blobs.clear();
    for (const u of retired.splice(0)) URL.revokeObjectURL(u);
    for (const [id, w] of waiting) { clearTimeout(w.timer); w.reject(new Error("The chat was redrawn.")); waiting.delete(id); }
    inflight.clear();
  }

  // ---- generated media in the chat --------------------------------------
  function artifactCard(a, { live = false } = {}) {
    const path = String(a.path || a.name || "");
    const name = String(a.name || path.split("/").pop() || "file");
    const mime = String(a.mime || "");
    const kind = kindOf(mime, name);
    const size = Number(a.size) || 0;
    const card = el("div", "artifact");
    const head = el("div", "artifact-head");
    head.append(el("span", "artifact-name", name));
    if (a.label) head.append(el("span", "badge", String(a.label)));
    if (size) head.append(el("span", "artifact-size", sizeLabel(size)));
    const save = el("button", "artifact-save icon sm");
    save.innerHTML = ui.icon("download");
    save.type = "button";
    save.title = "Save a copy to your computer";
    save.setAttribute("aria-label", "Save a copy");
    save.addEventListener("click", () => post({ type: "saveMedia", path, name }));
    head.append(save);
    card.append(head);
    const body = el("div", "artifact-body");
    card.append(body);

    const note = (t) => { body.textContent = ""; body.append(el("div", "line muted", t)); };
    const load = async () => {
      body.textContent = "";
      body.append(el("div", "line muted", "Loading..."));
      try {
        const m = await fetchMedia(path, { fresh: live });
        body.textContent = "";
        if (kind === "image") {
          const img = el("img", "artifact-img");
          img.alt = name;
          img.src = m.url;
          body.append(img);
        } else if (kind === "audio") {
          const au = el("audio");
          au.controls = true;
          au.src = m.url;
          body.append(au);
        } else if (kind === "video") {
          const v = el("video", "artifact-video");
          v.controls = true;
          v.src = m.url;
          body.append(v);
        } else if (kind === "text") {
          const text = await m.blob.text();
          const pre = el("pre", "artifact-text", text.slice(0, TEXT_SHOWN));
          if (window.CorvinSyntax) window.CorvinSyntax.highlight(pre, text.slice(0, TEXT_SHOWN), window.CorvinSyntax.languageForPath(name));
          body.append(pre);
          if (text.length > TEXT_SHOWN) body.append(el("div", "line muted", `Showing the first ${TEXT_SHOWN} characters. Save the file to read all of it.`));
        }
      } catch (e) {
        note(`${e.message || "The file could not be loaded."} Use Save... to get it.`);
      }
    };

    if (kind === "other") {
      note("Use Save... to open this file on your computer.");
    } else if (size && size > MAX_INLINE) {
      note(`This file is ${sizeLabel(size)}, too large to show here. Use Save... to get it.`);
    } else if (!size || size <= (AUTO[kind] ?? 0)) {
      load();
    } else {
      const b = el("button", "", `Show (${sizeLabel(size)})`);
      b.type = "button";
      b.addEventListener("click", load);
      body.append(b);
    }
    return card;
  }

  function addArtifact(a, host) {
    if (host && isVoice(a)) { addVoice(a, host, { history: true }); return null; }
    const card = artifactCard(a, { live: !host });      // an event in the live stream (no host node) names a file just written
    (host || ui.log).append(card);
    ui.scrollDown();
    return card;
  }

  // A voice summary is always shown unfolded, as one slim player row below its answer.
  const voiceRows = new Set();      // recordings already shown: the console announces one more than once (live push, replay, history)
  function voiceRow(host) {
    const row = el("div", "artifact voice");
    const au = el("audio");
    au.controls = true;
    au.setAttribute("controlslist", "nodownload noplaybackrate");     // no overflow menu: in a narrow side bar it would take the play button's place
    au.setAttribute("aria-label", "Voice summary of the answer");
    row.append(au);
    (host || ui.log).append(row);
    ui.scrollDown();
    return { row, el: au };
  }
  const isVoice = (a) => /^voice\b/.test(String(a.label || "")) && /^audio\//.test(String(a.mime || ""));

  // A long chat holds many recordings: each is fetched when its row comes into view.
  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { seen.unobserve(e.target); const au = e.target.querySelector("audio"); if (au) loadVoice(au); }
  }, { root: ui.log, rootMargin: "300px" });

  const RECORDING = ":scope > .artifact.voice:not([data-segment])";
  const dropRecording = (answer) => answer.querySelectorAll(RECORDING).forEach((r) => r.remove());

  /** Loads a recording's audio once; resolves to its address, or to null when it could not be loaded (the row then offers another try). */
  function loadVoice(au) {
    return au.corvinLoad ? (au.corvinLoading ??= au.corvinLoad()) : Promise.resolve(au.src || null);
  }

  /**
   * A recording the console keeps with the chat, below the answer it belongs to. One player per answer; the numbered parts of a full
   * read-aloud ("voice 2/3") are players of their own. Returns the player it added.
   */
  function addVoice(ev, answer, { history = false } = {}) {
    const path = String(ev.path || "");
    const segment = /\d+\/\d+/.test(String(ev.label || ""));
    if (!path || (!history && voiceRows.has(path))) return null;
    voiceRows.add(path);
    if (answer && !segment && answer.querySelector(RECORDING)) return null;
    const { row, el: au } = voiceRow(answer);
    if (segment) row.dataset.segment = "1";
    au.corvinLoad = async () => {
      try {
        au.src = (await fetchMedia(path)).url;
        return au.src;
      } catch {
        au.corvinLoading = null;
        const b = el("button", "icon sm");
        b.innerHTML = ui.icon("play");
        b.type = "button";
        b.title = "The voice summary could not be loaded. Try again";
        b.setAttribute("aria-label", b.title);
        b.addEventListener("click", () => { b.replaceWith(au); loadVoice(au); });
        au.replaceWith(b);
        return null;
      }
    };
    seen.observe(row);
    return au;
  }

  /** A summary this view received as audio. Returns { row, el } so the caller plays this very player. */
  function addVoiceClip(url, answer) {
    if (answer) dropRecording(answer);         // the history may have brought the console's recording of it a moment earlier
    const clip = voiceRow(answer);
    clip.el.preload = "auto";
    clip.el.src = url;
    return clip;
  }

  // ---- attachments -------------------------------------------------------
  const bar = $("attach-bar");
  const filesBtn = $("attach-files");
  const folderBtn = $("attach-folder");
  let pending = []; // [{name, size, mime, path}] stored by the console, sent with the next message
  let uploading = 0;
  let toast = null;
  let lastSid = null;

  function renderPending() {
    bar.textContent = "";
    bar.hidden = !pending.length && !uploading && !toast;
    if (uploading) bar.append(el("span", "muted", "Uploading..."));
    for (const a of pending) {
      const chip = el("span", "chip");
      chip.title = `${a.path} - removing it only drops it from this message; the file stays in the chat's folder`;
      chip.append(el("span", "chip-name", a.name), el("span", "chip-size", sizeLabel(a.size)));
      const x = el("button", "chip-x icon xs");
      x.innerHTML = ui.icon("x");
      x.type = "button";
      x.setAttribute("aria-label", `Do not send ${a.name}`);
      x.addEventListener("click", () => { pending = pending.filter((p) => p !== a); renderPending(); ui.updateControls(); });
      chip.append(x);
      bar.append(chip);
    }
    if (toast) bar.append(el("span", "chip-err", toast));
    ui.updateControls();
  }
  function say(t) { toast = t; renderPending(); setTimeout(() => { if (toast === t) { toast = null; renderPending(); } }, 9000); }

  function onAttached(m) {
    uploading = Math.max(0, uploading - 1);
    // an upload belongs to the chat it was made in: files that arrive after a switch are not carried into another chat
    const other = typeof m.sid === "string" && ui.state.sid && m.sid !== ui.state.sid;
    if (other && Array.isArray(m.files) && m.files.length) { say("The files were attached to another chat. Attach them again here."); return; }
    for (const f of Array.isArray(m.files) ? m.files : []) {
      if (f && typeof f.path === "string") pending.push({ name: String(f.name || ""), size: Number(f.size) || 0, mime: String(f.mime || ""), path: f.path });
    }
    const failed = Array.isArray(m.failed) ? m.failed : [];
    if (failed.length) say(failed.slice(0, 3).map((f) => `${f.name}: ${f.error}`).join("; ") + (failed.length > 3 ? ` (+${failed.length - 3} more)` : ""));
    else renderPending();
  }

  filesBtn.addEventListener("click", () => { uploading += 1; renderPending(); post({ type: "attachPick", kind: "files" }); });
  folderBtn.addEventListener("click", () => { uploading += 1; renderPending(); post({ type: "attachPick", kind: "folder" }); });

  // ---- sketch (T-0651, CONCEPT-0150): draw, then attach the PNG (what the model sees) and the editable corvin.drawing file ------------
  // Both go through the same upload as a pasted image (sendFiles -> attachData -> the host -> the console's attachments of this chat).
  // The tool itself is the stand-alone module drawing-canvas.js (openDialog); this is only its place in the chat composer.
  const sketchBtn = $("attach-sketch");
  let sketch = null;
  function openSketch() {
    if (!window.CorvinDrawingCanvas || (sketch && sketch.isOpen())) return;
    sketch = window.CorvinDrawingCanvas.openDialog({
      id: "sketch-pop", attachId: "sketch-attach", cancelId: "sketch-cancel",
      title: "Sketch - attached to your next message", attachLabel: "Attach sketch",
      onEmpty: () => say("The sketch is empty."),
      onCancel: () => sketchBtn?.focus(),
      onSave: async ({ json, png }) => {
        sketchBtn?.focus();
        try {
          const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
          await sendFiles([{ file: png, name: `sketch-${stamp}.png` },
            { file: new Blob([json], { type: "application/json" }), name: `sketch-${stamp}.drawing.json` }]);
        } catch (err) { say(`The sketch could not be attached: ${err.message || err}`); }
      },
    });
  }
  sketchBtn?.addEventListener("click", openSketch);
  $("open-side-chat")?.addEventListener("click", () => post({ type: "openSideChat" }));

  // Files from a drop, a paste or the browser's own picker are read here and handed to the host in small batches.
  async function sendFiles(items) {
    if (!items.length) return;
    const skipped = [];
    const ok = [];
    for (const it of items) {
      if (!it.file.size) { skipped.push(`${it.name} (is empty)`); continue; }
      if (it.file.size > LIMITS.dropBytes) { skipped.push(`${it.name} (over ${LIMITS.dropBytes / 1024 / 1024} MB: use Files... to attach it)`); continue; }
      ok.push(it);
    }
    if (skipped.length) say(`${toast ? `${toast} ` : ""}Not attached: ${skipped.slice(0, 2).join("; ")}${skipped.length > 2 ? ` (+${skipped.length - 2} more)` : ""}`);
    let batch = [];
    let bytes = 0;
    const flush = () => {
      if (!batch.length) return;
      uploading += 1;
      post({ type: "attachData", files: batch });
      batch = [];
      bytes = 0;
      renderPending();
    };
    for (const it of ok) {
      const data = new Uint8Array(await it.file.arrayBuffer());
      if (batch.length >= LIMITS.batchFiles || bytes + data.length > LIMITS.batchBytes) flush();
      batch.push({ name: it.name, mime: it.file.type || "application/octet-stream", b64: b64FromBytes(data) });
      bytes += data.length;
    }
    flush();
  }

  // A dropped folder arrives as FileSystemEntry objects; walk it (never into .git, node_modules, ...) and fold the path into the
  // name the way the console does (src/app.ts -> src__app.ts).
  let capped = false;
  let secrets = [];
  async function walk(entry, prefix, out) {
    if (out.length >= LIMITS.files) { capped = true; return; }
    const flat = (prefix + entry.name).split("/").join("__");
    if (entry.isFile) {
      if (prefix && isSecretName(entry.name)) { secrets.push(flat); return; }      // prefix: the file came out of a dropped folder
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ file, name: flat, folder: !!prefix });
    } else if (entry.isDirectory) {
      if (SKIP_DIRS.has(entry.name)) return;
      if (isSecretPath([...prefix.split("/").filter(Boolean), entry.name])) { secrets.push(flat); return; }   // also a dropped .ssh itself
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const child of batch) { if (out.length >= LIMITS.files) { capped = true; break; } await walk(child, `${prefix}${entry.name}/`, out); }
      }
    }
  }
  async function collect(dt, tell = say) {
    const out = [];
    capped = false;
    secrets = [];
    const entries = [...(dt.items || [])].map((i) => (typeof i.webkitGetAsEntry === "function" ? i.webkitGetAsEntry() : null)).filter(Boolean);
    if (entries.length) {
      for (const e of entries) await walk(e, "", out);
    } else {
      for (const f of dt.files || []) out.push({ file: f, name: f.name });
    }
    const notes = [];
    if (secrets.length) notes.push(`Not attached: ${secrets.slice(0, 3).join(", ")}${secrets.length > 3 ? ` (+${secrets.length - 3} more)` : ""} - ${SECRET_LEFT_OUT}.`);
    if (capped) notes.push(`Only the first ${LIMITS.files} files of the folder were attached.`);
    if (notes.length) tell(notes.join(" "));
    return out;
  }

  ui.toBase64 = b64FromBytes;
  let dragDepth = 0;
  const overlay = (on) => document.body.classList.toggle("dragging", on);
  window.addEventListener("dragenter", (e) => { if (e.dataTransfer?.types?.includes("Files")) { dragDepth += 1; overlay(true); e.preventDefault(); } });
  window.addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); });
  window.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) overlay(false); });
  window.addEventListener("drop", async (e) => {
    dragDepth = 0;
    overlay(false);
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    const tv = ui.dropTarget && ui.dropTarget();             // the CorvinTV tab is in front: the files are material for the video
    if (tv) { try { await tv.addFiles(await collect(e.dataTransfer, (t) => tv.note(t, "err"))); } catch (err) { tv.note(`Could not read the dropped files: ${err.message || err}`, "err"); } return; }
    try { await sendFiles(await collect(e.dataTransfer)); } catch (err) { say(`Could not read the dropped files: ${err.message || err}`); }
  });
  ui.input.addEventListener("paste", async (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    // a copied cell or paragraph can carry an image AND text: the text still pastes, the image is attached as well
    if (!e.clipboardData.getData("text/plain")) e.preventDefault();
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    try {
      await sendFiles(files.map((f, i) => ({ file: f, name: f.name && f.name !== "image.png" ? f.name : `pasted-${stamp}${files.length > 1 ? `-${i + 1}` : ""}.${(f.type.split("/")[1] || "bin").replace(/[^a-z0-9]/gi, "")}` })));
    } catch (err) { say(`Could not read the pasted file: ${err.message || err}`); }
  });

  // Recorded user text may start with the block the console writes for attachments; show the files as chips instead.
  const HEADER_RE = /^\[Files in the session workdir[^\n]*\]((?:\n- [^\n]*)*)\n*/;
  function splitAttachments(text) {
    const m = HEADER_RE.exec(text);
    if (!m) return { text, files: [] };
    const files = m[1].split("\n").filter(Boolean).map((l) => {
      const mm = /^- (\S.*?) \(([\d.]+) KB, ([^)]*)\)$/.exec(l);
      return mm ? { path: mm[1], name: mm[1].replace(/^attachments\//, ""), size: Number(mm[2]) * 1024, mime: mm[3] } : { path: l.slice(2), name: l.slice(2), size: 0, mime: "" };
    });
    return { text: text.slice(m[0].length), files };
  }
  function chipsFor(files) {
    const row = el("div", "chips");
    for (const f of files) {
      const chip = el("span", "chip");
      chip.title = f.path;
      chip.append(el("span", "chip-name", f.name));
      if (f.size) chip.append(el("span", "chip-size", sizeLabel(f.size)));
      row.append(chip);
    }
    return row;
  }

  // ---- background tasks --------------------------------------------------
  const activity = $("activity");
  let bg = { open: 0, children: [] };
  let tasks = { sid: null, now: 0, list: [], recvAt: 0 };
  let overview = {};
  let bgHideTimer = null;

  function ageLabel(s) {
    const v = Math.max(0, Number(s) || 0);
    return v < 90 ? `${Math.round(v)} s` : v < 5400 ? `${Math.round(v / 60)} min` : `${(v / 3600).toFixed(1)} h`;
  }
  // The strip folds into one line; the person's choice is remembered.
  const actBar = el("button", "fold");
  actBar.type = "button";
  actBar.title = "Fold or unfold the background activity";
  const actSum = el("span", "fold-text", "Background activity");
  actBar.append(actSum, el("span", "fold-chev"));
  actBar.lastChild.innerHTML = ui.icon("chevron");
  ui.fold(activity, "activity", actBar);
  // The strip is drawn again every few seconds; a Cancel the person pressed stays pressed until the task ends, and the focus stays on the
  // control it was on (a redraw used to drop both).
  const cancelling = new Set();
  function renderActivity() {
    const had = document.activeElement && activity.contains(document.activeElement) ? document.activeElement : null;
    const focusTask = had && had.dataset ? had.dataset.task : null;
    activity.replaceChildren(actBar);
    const rows = [];
    if (bg.children.length) {
      const head = el("div", "act-head", bg.open ? `Background: ${bg.open} running in this answer` : "Background work finished");
      rows.push(head);
      for (const c of bg.children.slice(0, 8)) {
        const r = el("div", `act-row ${c.state === "running" ? "running" : c.state === "failed" ? "failed" : "done"}`);
        r.append(el("span", "act-dot"), el("span", "act-kind", String(c.kind || "task")), el("span", "act-label", String(c.label || c.id || "")), el("span", "act-age", ageLabel(c.age_s)));
        rows.push(r);
      }
    }
    // "recent" is judged by the console's clock as of the last answer plus the seconds that passed here since, so a finished task leaves
    // the strip on time even when nothing else changed
    const nowEff = tasks.now + (tasks.recvAt ? (Date.now() - tasks.recvAt) / 1000 : 0);
    const shown = tasks.list.filter((t) => t.status === "pending" || t.status === "running" || (t.ended_at && nowEff - t.ended_at <= RECENT_S));
    if (shown.length) {
      rows.push(el("div", "act-head", "Tasks in this chat"));
      for (const t of shown.slice(0, 8)) {
        const live = t.status === "pending" || t.status === "running";
        const r = el("div", `act-row ${live ? "running" : t.status === "failed" ? "failed" : "done"}`);
        r.append(el("span", "act-dot"), el("span", "act-kind", String(t.status)), el("span", "act-label", String(t.instruction_preview || t.task_id)));
        if (live) {
          const x = el("button", "act-cancel icon xs");
          x.innerHTML = ui.icon("x");
          x.title = "Cancel this task";
          x.setAttribute("aria-label", "Cancel this task");
          x.type = "button";
          x.dataset.task = String(t.task_id);
          x.disabled = cancelling.has(String(t.task_id));
          x.addEventListener("click", () => { x.disabled = true; cancelling.add(String(t.task_id)); post({ type: "cancelTask", sid: tasks.sid, taskId: t.task_id }); });
          r.append(x);
        } else if (t.duration_ms) {
          r.append(el("span", "act-age", ageLabel(t.duration_ms / 1000)));
        }
        rows.push(r);
      }
    }
    activity.hidden = !rows.length;
    const running = bg.open + shown.filter((t) => t.status === "pending" || t.status === "running").length;
    actSum.textContent = running ? `Background activity - ${running} running` : "Background activity";
    for (const r of rows) activity.append(r);
    const live = new Set(shown.filter((t) => t.status === "pending" || t.status === "running").map((t) => String(t.task_id)));
    for (const id of [...cancelling]) if (!live.has(id)) cancelling.delete(id);
    if (had === actBar) actBar.focus({ preventScroll: true });
    else if (focusTask) {
      const again = [...activity.querySelectorAll(".act-cancel")].find((b) => b.dataset.task === focusTask);
      if (again) again.focus({ preventScroll: true });
    }
  }
  function onBgStatus(ev) {
    bg = { open: Number(ev.open) || 0, children: Array.isArray(ev.children) ? ev.children.filter((c) => c && typeof c === "object") : [] };
    clearTimeout(bgHideTimer);
    renderActivity();
    if (!bg.open && bg.children.length) bgHideTimer = setTimeout(() => { bg = { open: 0, children: [] }; renderActivity(); }, 20000);
  }
  function onTasks(m) {
    // an overview-only message (another chat changed) keeps the open chat's list as it is
    if (Array.isArray(m.tasks)) tasks = { sid: m.sid || ui.state.sid, now: Number(m.now) || 0, list: m.tasks, recvAt: Date.now() };
    else if (m.sid && m.sid !== tasks.sid) tasks = { sid: m.sid, now: 0, list: [], recvAt: 0 };
    if (m.overview && typeof m.overview === "object") overview = m.overview;
    renderActivity();
    applyOverview();
  }
  // Every chat of the list shows its own task state in the chat selector, not only the open one.
  function applyOverview() {
    for (const o of ui.chatSel.options) {
      const s = overview[o.value];
      const base = o.dataset.title ?? o.textContent;
      o.dataset.title = base;
      const parts = [];
      if (s?.running) parts.push(`${s.running} running`);
      if (s?.pending) parts.push(`${s.pending} queued`);
      if (s?.failed) parts.push(`${s.failed} failed`);
      o.textContent = parts.length ? `${base}  [${parts.join(", ")}]` : base;
    }
  }

  // ---- hooks for chat.js -------------------------------------------------
  window.CorvinRich = {
    artifact: addArtifact,
    voice: addVoice,
    voiceClip: addVoiceClip,
    loadVoice,
    dropRecording,
    bgStatus: onBgStatus,
    splitAttachments,
    chipsFor,
    reset() { clearMedia(); voiceRows.clear(); bg = { open: 0, children: [] }; renderActivity(); },
    /** The attachments to send with the next plain message (and forget them). */
    take() { const t = pending; pending = []; renderPending(); return t; },
    hasPending() { return pending.length > 0; },
    isUploading() { return uploading > 0; },
    onState() {
      // another chat is open now: what was waiting to be sent, and the old chat's task list, do not belong to it
      if (ui.state.sid && lastSid && ui.state.sid !== lastSid) {
        if (pending.length) { pending = []; say("The attachments of the other chat were not carried over."); }
        tasks = { sid: ui.state.sid, now: 0, list: [], recvAt: 0 };
        renderActivity();
      }
      if (ui.state.sid) lastSid = ui.state.sid;
      applyOverview();
    },
    handle(m) {
      switch (m.type) {
        case "attached": onAttached(m); return true;
        case "attaching": uploading += 1; renderPending(); return true;
        case "restoreAttachments":
          // a message that could not be sent: its files are uploaded already, so they wait for the retry
          if (!m.sid || m.sid === ui.state.sid) {
            for (const f of Array.isArray(m.attachments) ? m.attachments : []) {
              if (f && typeof f.path === "string" && !pending.some((p) => p.path === f.path)) pending.push({ name: String(f.name || ""), size: Number(f.size) || 0, mime: String(f.mime || ""), path: f.path });
            }
            renderPending();
          }
          return true;
        case "mediaResult": onMediaResult(m); return true;
        case "tasks": onTasks(m); return true;
        default: return false;
      }
    },
  };
  renderPending();
  setInterval(() => { if (tasks.list.length && !activity.hidden) renderActivity(); }, 10000);
})();
