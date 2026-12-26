// Minimal Markdown renderer for chat answers. It builds DOM nodes and only ever
// sets textContent, never innerHTML, so model output cannot inject markup.
(function (root) {
  "use strict";

  const SAFE_LINK = /^(https?:|mailto:)/i;

  // ---- links to local documents ---------------------------------------------------------------------------------------------------
  // `[parser](src/app/parser.py#L42)` is what an assistant writes most. Such a target is a place in the IDE, never a web address: it is
  // turned into the host's `openAt` data (path, line, column, end line, heading anchor) and opened by the host, which alone decides what
  // is inside an open folder. Every platform form is read the same way: `C:\p\a.py:9`, `file:///C:/p/a.py#L3`, `file:///home/u/a%20b.py`,
  // `vscode://file/home/u/a.py:5:2`, `./a.md`, `../a.md#heading`. Any other scheme (javascript:, data:, ...) is not a place: it stays text.
  const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
  const WIN_DRIVE = /^[A-Za-z]:[\\/]/;
  const decode = (t) => { try { return decodeURIComponent(t); } catch (e) { return t; } };

  /** {path, line?, col?, endLine?, anchor?} for a target that names a file or folder, else null. Pure: no DOM, no I/O. */
  function localTarget(url) {
    if (typeof url !== "string" || !url || url.length > 2000 || /[\u0000-\u001f\u007f]/.test(url)) return null;
    let rest = url;
    if (WIN_DRIVE.test(rest)) { /* a Windows drive path: no scheme */ }
    else if (/^file:/i.test(rest)) rest = rest.replace(/^file:(?:\/\/(?:localhost)?)?/i, "");     // file:///C:/x -> /C:/x ; file:///home/u -> /home/u
    else if (/^vscode(?:-insiders)?:\/\/file(?=\/)/i.test(rest)) rest = rest.replace(/^vscode(?:-insiders)?:\/\/file/i, "");
    else if (SCHEME.test(rest)) return null;
    const out = {};
    const h = rest.indexOf("#");
    let frag = "";
    if (h >= 0) { frag = rest.slice(h + 1); rest = rest.slice(0, h); }
    const q = rest.indexOf("?");
    if (q >= 0) rest = rest.slice(0, q);                                // ?plain=1 and the like are not part of a file name
    rest = decode(rest);
    if (/^\/[A-Za-z]:[\\/]/.test(rest)) rest = rest.slice(1);          // /C:/x (from file:///C:/x) -> C:/x
    const sfx = /^(.*?[^:\\/]):(\d{1,7})(?::(\d{1,5}))?$/.exec(rest);
    if (sfx) { rest = sfx[1]; out.line = Number(sfx[2]); if (sfx[3]) out.col = Number(sfx[3]); }
    while (/^\.[\\/]/.test(rest)) rest = rest.slice(2);                // ./a/b -> a/b
    if (!rest || rest === ".") return null;                              // a bare "#heading" names no document
    out.path = rest;
    if (frag) {
      const lr = /^L(\d{1,7})(?:C(\d{1,5}))?(?:-L?(\d{1,7})(?:C(\d{1,5}))?)?$/i.exec(frag);
      if (lr) {
        out.line = Number(lr[1]);
        if (lr[2]) out.col = Number(lr[2]);
        if (lr[3] && Number(lr[3]) >= out.line) out.endLine = Number(lr[3]);
      } else out.anchor = decode(frag).slice(0, 200);
    }
    return out;
  }

  /** The host message a clicked `a.md-link` stands for, or null: openAt / revealPath (a folder) / the knowledge reader id / openLink. */
  function linkMessage(a) {
    const d = a && a.dataset;
    if (!d) return null;
    if (d.path) {
      if (/[\\/]$/.test(d.path)) return { type: "revealPath", path: d.path.replace(/[\\/]+$/, "") };
      const m = { type: "openAt", path: d.path, line: Number(d.line) || 1 };
      if (d.col) m.col = Number(d.col);
      if (d.endLine) m.endLine = Number(d.endLine);
      if (d.anchor) m.anchor = d.anchor;
      return m;
    }
    return d.url ? { type: "openLink", url: d.url } : null;
  }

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
        const kb = root.CorvinKbRefs && !SAFE_LINK.test(url) ? root.CorvinKbRefs.parseRef(url) : null;
        const local = !SAFE_LINK.test(url) && !(kb && root.CorvinKbRefs.isEntity(kb)) ? localTarget(url) : null;
        if (SAFE_LINK.test(url) || (kb && root.CorvinKbRefs.isEntity(kb)) || local) {
          const a = el("a", "md-link", sourceOf(m[5], map));
          a.setAttribute("href", "#");
          if (SAFE_LINK.test(url)) a.dataset.url = url;                  // (attribute order is pinned by the golden output in tests/markdown.test.mjs)
          else if (local) {
            a.dataset.path = local.path;
            for (const k of ["line", "col", "endLine", "anchor"]) if (local[k] !== undefined) a.dataset[k] = String(local[k]);
          } else a.dataset.kbid = kb.kind === "qualified" ? `corvin://kb/${kb.project}/${kb.ref}` : kb.kind === "uid" ? `kb:${kb.value}` : kb.value;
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

  /** The cells of a table row; `\|` is a literal bar. */
  function cells(row) {
    const t = row.trim().replace(/^\|/, "").replace(/(^|[^\\])\|$/, "$1");
    return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  }
  const isRule = (row) => row !== undefined && row.length < 2000 && row.includes("-") && row.includes("|") && cells(row).every((c) => /^:?-+:?$/.test(c));

  /** `lines`: every block names the line of the source it starts on (`data-line`), so a reader can be taken to a place. */
  function render(src, depth = 0, lines_ = false) {
    const frag = document.createDocumentFragment();
    const lines = String(src ?? "").replace(/\r\n?/g, "\n").split("\n");
    let i = 0;
    let at = 0;                                         // where the block being read starts
    const add = (node, ln = at) => { if (lines_) node.dataset.line = String(ln + 1); frag.appendChild(node); };
    let para = [];
    let paraAt = 0;
    let list = null;
    let nextNonBlank = -1;

    const flushPara = () => {
      if (!para.length) return;
      const p = el("p");
      para.forEach((ln, k) => {
        if (k) p.appendChild(el("br"));
        inline(ln, p);
      });
      add(p, paraAt);
      para = [];
    };
    const flushList = () => { list = null; };

    while (i < lines.length) {
      const line = lines[i];
      at = i;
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
        const code = el("code");
        const text = body.join("\n");
        if (root.CorvinSyntax && lang) root.CorvinSyntax.highlight(code, text, lang[1]); else code.textContent = text;
        pre.appendChild(code);
        wrap.appendChild(pre);
        add(wrap);
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        flushPara(); flushList();
        const n = el(`h${Math.min(6, h[1].length + 2)}`, "md-h");
        inline(headingText(h[2]), n);
        add(n);
        i++;
        continue;
      }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
        flushPara(); flushList();
        add(el("hr"));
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
        add(bq);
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
          add(list.node);
        }
        const item = el("li");
        if (lines_) item.dataset.line = String(at + 1);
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
      if (line.includes("|") && !para.length && isRule(lines[i + 1])) {
        flushList();
        const table = el("table", "md-table");
        const row = (src_, tag) => { const tr = el("tr"); for (const c of cells(src_)) { const td = el(tag); inline(c, td); tr.appendChild(td); } table.appendChild(tr); };
        row(line, "th");
        for (i += 2; i < lines.length && lines[i].includes("|"); i++) row(lines[i], "td");
        add(table);
        continue;
      }
      flushList();
      if (!para.length) paraAt = i;
      para.push(line);
      i++;
    }
    flushPara();
    return frag;
  }

  root.CorvinMarkdown = { render, localTarget, linkMessage };
})(typeof window !== "undefined" ? window : globalThis);
