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
  function inline(text, parent) {
    // the link's label and target are matched atomically ((?=(x))\N: a class that excludes its own closer gains nothing from giving
    // characters back) and a target ends at the next "](" - "[a](" repeated scanned 2 000 characters from every "[" before
    // (review 2026-12-16 round 6: 100k characters took ~110 ms on every streaming render)
    const re = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*(?=\S)([^*\n]*?\S)\*\*|__(?=\S)([^_\n]*?\S)__|\*(?=\S)([^*\n]*?\S)\*(?!\w)|(?<![\w])_(?=\S)([^_\n]*?\S)_(?![\w])|\[(?=([^\]\n]{1,500}))\7\]\((?=((?:(?!\]\()[^)\s]){1,2000}))\8\)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      if (m[1] !== undefined) parent.appendChild(el("code", "md-code", m[2].replace(/^ (.*) $/, "$1")));
      else if (m[3] !== undefined || m[4] !== undefined) {
        const b = el("strong");
        inline(m[3] ?? m[4], b);
        parent.appendChild(b);
      } else if (m[5] !== undefined || m[6] !== undefined) {
        const i = el("em");
        inline(m[5] ?? m[6], i);
        parent.appendChild(i);
      } else if (m[7] !== undefined) {
        const url = m[8];
        if (SAFE_LINK.test(url)) {
          const a = el("a", "md-link", m[7]);
          a.setAttribute("href", "#");
          a.dataset.url = url;
          a.title = url;
          parent.appendChild(a);
        } else {
          parent.appendChild(document.createTextNode(m[0]));
        }
      }
      last = re.lastIndex;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  const MAX_QUOTE_DEPTH = 8;

  function render(src, depth = 0) {
    const frag = document.createDocumentFragment();
    const lines = String(src ?? "").replace(/\r\n?/g, "\n").split("\n");
    let i = 0;
    let para = [];
    let list = null;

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
        inline(h[2].replace(/\s+#+\s*$/, ""), n);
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
        // A blank line ends a list unless the next non-blank line continues it (a loose list).
        let k = i + 1;
        while (k < lines.length && !lines[k].trim()) k++;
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
