// Minimal Markdown renderer for chat answers. It builds DOM nodes and only ever
// sets textContent, never innerHTML, so model output cannot inject markup.
(function (root) {
  "use strict";

  const SAFE_LINK = /^(https?:|mailto:)/i;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // Inline: `code`, **bold**, *em* / _em_, [text](url). Unmatched markers stay text.
  // Code spans are found first, by hand, in one pass (CommonMark: a backtick run is closed by the next run of EXACTLY the same length; a
  // run without one stays literal; nothing inside a span is anything else). The regex this replaces - (`+)([\s\S]*?[^`])\1(?!`) - was
  // cubic on a backtick run without a closer ("See x" + 4 000 backticks: 4.7 s per render; review 2026-12-16 round 7).
  function codeSpans(text) {
    const runs = [];                                   // [start, length] of every maximal backtick run
    for (let i = 0; i < text.length;) {
      if (text.charCodeAt(i) !== 96) { i++; continue; }
      let j = i;
      while (j < text.length && text.charCodeAt(j) === 96) j++;
      runs.push([i, j - i]);
      i = j;
    }
    const byLen = new Map();                           // run length -> indices of runs of that length, in order
    runs.forEach(([, n], k) => { if (!byLen.has(n)) byLen.set(n, []); byLen.get(n).push(k); });
    const cursor = new Map();                          // run length -> position in byLen (only moves forward)
    const spans = [];                                  // [start, end, contentStart, contentEnd]
    for (let k = 0; k < runs.length; k++) {
      const [st, n] = runs[k];
      const list = byLen.get(n);
      let c = cursor.get(n) || 0;
      while (c < list.length && list[c] <= k) c++;
      cursor.set(n, c);
      if (c >= list.length) continue;                  // no closer: the run is literal text
      const close = list[c];
      const [cst] = runs[close];
      spans.push([st, cst + n, st + n, cst]);
      k = close;                                       // runs inside the span are content
    }
    return spans;
  }

  function codeText(t) {
    // one leading and one trailing blank are dropped when both are there (the old rule: /^ (.*) $/, a single line)
    return t.length >= 2 && t[0] === " " && t[t.length - 1] === " " && !t.includes("\n") ? t.slice(1, -1) : t;
  }

  // Each code span is replaced by ONE placeholder character (a private-use code point the text does not contain) before the emphasis and
  // link pattern runs, so **bold `code`** still works and nothing inside a span is read as a marker; text nodes turn placeholders back
  // into <code> (a link's label and an unsafe link's text get the span's source back, as before).
  function inline(text, parent, spans) {
    if (!spans) {
      const found = codeSpans(text);
      if (!found.length) { inlineRest(text, parent, null); return; }
      const used = new Set();
      for (const ch of text) { const c = ch.codePointAt(0); if (c >= 0xe000 && c <= 0xf8ff) used.add(c); }
      const map = new Map();
      let next = 0xe000;
      let sub = "";
      let last = 0;
      for (const [st, end, cs, ce] of found) {
        while (next <= 0xf8ff && used.has(next)) next++;
        if (next > 0xf8ff) break;                      // more spans than free placeholders: the rest stays text (never reached in practice)
        const ph = String.fromCharCode(next++);
        map.set(ph, { code: codeText(text.slice(cs, ce)), src: text.slice(st, end) });
        sub += text.slice(last, st) + ph;
        last = end;
      }
      sub += text.slice(last);
      inlineRest(sub, parent, map);
      return;
    }
    inlineRest(text, parent, spans);
  }

  /** Text with placeholders: plain text nodes and the <code> of each span. */
  function textWithSpans(t, parent, map) {
    if (!map) { parent.appendChild(document.createTextNode(t)); return; }
    let last = 0;
    for (let i = 0; i < t.length; i++) {
      const sp = map.get(t[i]);
      if (!sp) continue;
      if (i > last) parent.appendChild(document.createTextNode(t.slice(last, i)));
      parent.appendChild(el("code", "md-code", sp.code));
      last = i + 1;
    }
    if (last < t.length) parent.appendChild(document.createTextNode(t.slice(last)));
  }

  /** The source text of a stretch with placeholders (a link's label, an unsafe link shown as text). */
  function sourceOf(t, map) {
    if (!map) return t;
    let out = "";
    for (const ch of t) { const sp = map.get(ch); out += sp ? sp.src : ch; }
    return out;
  }

  // **bold**, *em* / _em_, [text](url) on text whose code spans are placeholders. Each branch's body is a class without its own closer
  // (a lazy scan that stops at the next marker), the link's label and target are matched atomically ((?=(x))\N) and a target ends at the
  // next "](": linear (review 2026-12-16 rounds 6-7; tests/markdown.test.mjs measures every shape in Chromium).
  function inlineRest(text, parent, map) {
    const re = /\*\*(?=\S)([^*\n]*?\S)\*\*|__(?=\S)([^_\n]*?\S)__|\*(?=\S)([^*\n]*?\S)\*(?!\w)|(?<![\w])_(?=\S)([^_\n]*?\S)_(?![\w])|\[(?=([^\]\n]{1,500}))\5\]\((?=((?:(?!\]\()[^)\s]){1,2000}))\6\)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) textWithSpans(text.slice(last, m.index), parent, map);
      if (m[1] !== undefined || m[2] !== undefined) {
        const b = el("strong");
        inline(m[1] ?? m[2], b, map);
        parent.appendChild(b);
      } else if (m[3] !== undefined || m[4] !== undefined) {
        const i = el("em");
        inline(m[3] ?? m[4], i, map);
        parent.appendChild(i);
      } else if (m[5] !== undefined) {
        const url = sourceOf(m[6], map);
        if (SAFE_LINK.test(url)) {
          const a = el("a", "md-link", sourceOf(m[5], map));
          a.setAttribute("href", "#");
          a.dataset.url = url;
          a.title = url;
          parent.appendChild(a);
        } else {
          parent.appendChild(document.createTextNode(sourceOf(m[0], map)));
        }
      }
      last = re.lastIndex;
    }
    if (last < text.length) textWithSpans(text.slice(last), parent, map);
  }

  /** A heading's text without its closing "#" sequence (CommonMark), by hand: /\s+#+\s*$/ backtracked on a long blank run. */
  function headingText(t) {
    let e = t.length;
    while (e > 0 && /\s/.test(t[e - 1])) e--;
    let h = e;
    while (h > 0 && t[h - 1] === "#") h--;
    if (h === e || h === 0 || !/\s/.test(t[h - 1])) return t;     // no closing run, or not after a blank: the "#" are text
    let b = h;
    while (b > 0 && /\s/.test(t[b - 1])) b--;
    return t.slice(0, b);
  }

  const MAX_QUOTE_DEPTH = 8;

  function render(src, depth = 0) {
    const frag = document.createDocumentFragment();
    const lines = String(src ?? "").replace(/\r\n?/g, "\n").split("\n");
    let i = 0;
    let para = [];
    let list = null;
    let nextNonBlank = -1;

    const flushPara = () => {
      if (!para.length) return;
      const p = el("p");
      para.forEach((ln, k) => {
        if (k) p.appendChild(el("br"));
        inline(ln, p);
      });
      frag.appendChild(p);
      para = [];
    };
    const flushList = () => { list = null; };

    while (i < lines.length) {
      const line = lines[i];
      const fence = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence && !(fence[1][0] === "`" && fence[2].includes("`"))) {
        flushPara(); flushList();
        const marker = fence[1];
        const body = [];
        i++;
        while (i < lines.length) {
          const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
          if (close && close[1][0] === marker[0] && close[1].length >= marker.length) break;
          body.push(lines[i]);
          i++;
        }
        i++;
        const wrap = el("div", "md-pre");
        const lang = /^\s*([\w+#.-]+)/.exec(fence[2]);
        if (lang) wrap.dataset.lang = lang[1];
        const pre = el("pre");
        pre.appendChild(el("code", "", body.join("\n")));
        wrap.appendChild(pre);
        frag.appendChild(wrap);
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        flushPara(); flushList();
        const n = el(`h${Math.min(6, h[1].length + 2)}`, "md-h");
        inline(headingText(h[2]), n);
        frag.appendChild(n);
        i++;
        continue;
      }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
        flushPara(); flushList();
        frag.appendChild(el("hr"));
        i++;
        continue;
      }
      const q = /^\s{0,3}>\s?(.*)$/.exec(line);
      if (q) {
        flushPara(); flushList();
        const quote = [];
        while (i < lines.length) {
          const qm = /^\s{0,3}>\s?(.*)$/.exec(lines[i]);
          if (!qm) break;
          quote.push(qm[1]);
          i++;
        }
        const bq = el("blockquote");
        // Deeper levels are shown as text, so nesting cannot exhaust the stack.
        if (depth >= MAX_QUOTE_DEPTH) bq.appendChild(el("p", "", quote.join("\n")));
        else bq.appendChild(render(quote.join("\n"), depth + 1));
        frag.appendChild(bq);
        continue;
      }
      const li = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
      if (li) {
        flushPara();
        const ordered = /\d/.test(li[2]);
        if (!list || list.ordered !== ordered) {
          list = { ordered, node: el(ordered ? "ol" : "ul") };
          if (ordered) {
            const start = parseInt(li[2], 10);
            if (start !== 1) list.node.setAttribute("start", String(start));
          }
          frag.appendChild(list.node);
        }
        const item = el("li");
        if (li[1].length >= 2) item.className = "md-nested";
        inline(li[3], item);
        list.node.appendChild(item);
        i++;
        continue;
      }
      if (!line.trim()) {
        flushPara();
        // A blank line ends a list unless the next non-blank line continues it (a loose list). The next non-blank line is found once
        // per run of blank lines (scanning ahead from each one was quadratic in a long run of empty lines).
        if (nextNonBlank <= i) { nextNonBlank = i + 1; while (nextNonBlank < lines.length && !lines[nextNonBlank].trim()) nextNonBlank++; }
        const k = nextNonBlank;
        const next = k < lines.length ? /^(\s*)([-*+]|\d{1,9}[.)])\s+/.exec(lines[k]) : null;
        if (!list || !next || /\d/.test(next[2]) !== list.ordered) flushList();
        i++;
        continue;
      }
      flushList();
      para.push(line);
      i++;
    }
    flushPara();
    return frag;
  }

  root.CorvinMarkdown = { render };
})(typeof window !== "undefined" ? window : globalThis);
