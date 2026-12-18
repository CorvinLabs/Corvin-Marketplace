"use strict";
// Pure helpers for links from the chat to documents (no vscode API, no file system: the same on Windows, macOS and Linux).

/**
 * A relative path from the chat as clean parts: backslashes and forward slashes are both separators, "." parts and empty parts are
 * dropped, and a ".." removes the part before it. `up` counts the ".." that remain at the start: they point out of the folder the
 * assistant was working in, which the editor cannot know, so the caller looks at what is left (and never goes above an open folder).
 * @returns {{parts: string[], up: number}}
 */
function relativeParts(p) {
  const out = [];
  let up = 0;
  for (const part of String(p ?? "").replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") { if (out.length) out.pop(); else up++; continue; }
    out.push(part);
  }
  return { parts: out, up };
}

/** GitHub's heading slug: lower case, markup and punctuation dropped, spaces to "-". Letters of every script and "_" "-" are kept. */
function slug(text) {
  return String(text)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")              // [text](url) -> text
    .replace(/[`*~]/g, "")
    .replace(/<[^>]*>/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
    .replace(/ /g, "-");
}

/**
 * The 1-based line a "#anchor" of a Markdown document points at: a heading whose GitHub slug equals the anchor (a second heading with the
 * same text is "-1", "-2", ...), an explicit `<a name="x">` / `id="x"`, or a heading whose text equals the anchor ignoring case.
 * null when nothing matches: the caller opens the file at the top and says so.
 */
function anchorLine(text, anchor) {
  const want = String(anchor ?? "").trim().replace(/^#/, "");
  if (!want) return null;
  const wantSlug = want.toLowerCase();
  const lines = String(text).split(/\r?\n/);
  const seen = new Map();
  let fence = null;
  let byText = null;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(ln);
    if (f) { fence = fence === null ? f[1][0] : fence === f[1][0] ? null : fence; continue; }
    if (fence !== null) continue;
    const idm = /<[A-Za-z][^>]*\b(?:id|name)=["']([^"']+)["']/.exec(ln);
    if (idm && idm[1].toLowerCase() === wantSlug) return i + 1;
    const h = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(ln);
    if (!h) continue;
    const base = slug(h[1]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    if ((n ? `${base}-${n}` : base) === wantSlug) return i + 1;
    if (byText === null && h[1].trim().toLowerCase() === wantSlug) byText = i + 1;
  }
  return byText;
}

// What the text editor cannot show: these go to the IDE's own viewer (images, PDF, notebooks, media), the rest opens as text.
const VIEWER_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg", "pdf", "ipynb", "mp3", "wav", "ogg", "mp4", "webm", "mov"]);
function opensInViewer(p) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(p ?? ""));
  return !!m && VIEWER_EXT.has(m[1].toLowerCase());
}

module.exports = { relativeParts, slug, anchorLine, opensInViewer };
