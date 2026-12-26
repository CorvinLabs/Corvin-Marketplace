// The CorvinOS Decision panel (plugin ADR-0017): a dockable view that shows one decision, concept or task rendered as Markdown,
// next to the code, independently of the chat. The host pushes `{type: "show", entity, markdown, filePath}` whenever a code-bound
// reference is opened (CodeLens, hover link, Ctrl+click); this file only renders it and relays clicks back to the host. It never
// fetches anything itself and never sets innerHTML — same rule as markdown.js: only textContent, so model/document text cannot
// inject markup.
(function () {
  "use strict";
  const vscodeApi = acquireVsCodeApi();
  const post = (m) => vscodeApi.postMessage(m);
  const $ = (id) => document.getElementById(id);
  const empty = $("d-empty");
  const root = $("d-root");
  const titleEl = $("d-title");
  const metaEl = $("d-meta");
  const bodyEl = $("d-body");
  const fileBox = $("d-file-box");
  const fileBtn = $("d-file-btn");
  const fileLabel = $("d-file-label");

  // Same guard as chat.js's renderMarkdownInto: a renderer failure, or a document too long to be worth parsing, never loses the text.
  const MAX_MARKDOWN_CHARS = 200000;
  function renderMarkdownInto(node, text) {
    // the frontmatter as the YAML it is; the line count stays, so a line of the file is still that line here
    const s = String(text ?? "").replace(/^---\r?\n([\s\S]*?\r?\n)---(?=\r?\n|$)/, "```yaml\n$1```");
    if (s.length > MAX_MARKDOWN_CHARS || !window.CorvinMarkdown) { node.textContent = s; return; }
    try {
      const frag = window.CorvinMarkdown.render(s, 0, true);
      node.textContent = "";
      node.appendChild(frag);
    } catch {
      node.textContent = s;
    }
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function show(msg) {
    const ent = msg.entity && typeof msg.entity === "object" ? msg.entity : {};
    empty.hidden = true;
    root.hidden = false;
    titleEl.textContent = String(ent.title || ent.id || "");
    metaEl.textContent = "";
    if (ent.id) metaEl.appendChild(el("span", `pill${ent.status ? ` st-${ent.status}` : ""}`, ent.status ? `${ent.id} · ${ent.status}` : ent.id));
    if (ent.project) metaEl.appendChild(el("span", "muted", ent.project));
    const read = el("button", "file-ref d-read", "Read aloud");
    read.type = "button";
    read.title = "Read a spoken summary of this document aloud. Click again to stop.";
    read.addEventListener("click", () => post({ type: "readAloud" }));
    metaEl.appendChild(read);
    renderMarkdownInto(bodyEl, msg.markdown);
    if (typeof msg.filePath === "string" && msg.filePath) {
      fileBox.hidden = false;
      fileBtn.textContent = msg.filePath;
      const own = msg.filePath === msg.file;
      fileLabel.textContent = own ? "Source file" : "In the code";
      fileBtn.onclick = () => post({ type: "openAt", path: msg.filePath, line: 1, ...(own ? { source: true } : {}) });
    } else {
      fileBox.hidden = true;
      fileBtn.onclick = null;
    }
    if (!msg.keep) jumpTo(Number(msg.line) || 0);
  }

  /** To the block that holds `line` of the document, marked for a moment; without a line to the top. */
  function jumpTo(line) {
    let at = null;
    if (line > 1) for (const b of bodyEl.querySelectorAll("[data-line]")) if (Number(b.dataset.line) <= line) at = b;
    if (!at) { window.scrollTo(0, 0); return; }
    at.scrollIntoView({ block: "start" });
    at.classList.add("d-hit");
    setTimeout(() => at.classList.remove("d-hit"), 2500);
  }

  // Links inside the rendered body: a file reference opens in the editor, a knowledge-entity reference (ADR-0042, T-0007, ...)
  // is resolved and re-shown here by the host - same click shape as the chat's reader (workbench.js), scoped to this one body.
  bodyEl.addEventListener("click", (e) => {
    const t = e.target.closest ? e.target : e.target.parentElement;
    const a = t && t.closest ? t.closest("a.md-link") : null;
    if (!a) return;
    e.preventDefault();
    if (a.dataset.kbid) { post({ type: "openRef", ref: a.dataset.kbid }); return; }
    const msg = window.CorvinMarkdown ? window.CorvinMarkdown.linkMessage(a) : null;
    if (msg) post(msg);
  });

  window.addEventListener("message", (e) => {
    const m = e.data;
    if (m && typeof m === "object" && m.type === "show") show(m);
  });

  post({ type: "ready" });
})();
