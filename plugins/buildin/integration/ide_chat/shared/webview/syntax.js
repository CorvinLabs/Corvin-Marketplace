// Syntax colours for code in the chat: Markdown fences, tool calls (a Bash/PowerShell command, the parameters of any tool) and diffs.
// ONE implementation for the webview (inlined into chat.html and the Decision panel by scripts/build.mjs). `tokenize` is pure - text in,
// [class, text] pairs out, and the pairs always join back to the input - so it is tested without a browser; `highlight` builds
// <span class="tk-..."> elements (never an HTML string: tool input and answers are untrusted, and the page's CSP allows no inline style).
// The colours are those of VS Code's own default themes, Dark+ and Light+ (shared/webview/chat.css).
(function (root) {
  "use strict";

  /** Longer text is shown plain: tokenising it would stall the view while an answer streams. */
  const MAX_CHARS = 30000;

  const words = (s) => new Set(s.split(" "));
  const R = (re, cls) => ({ re, cls });
  const DQ = /"(?:[^"\\\n]|\\.)*"?/y;
  const SQ = /'(?:[^'\\\n]|\\.)*'?/y;
  const NUM = /\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/y;
  const BLOCK = /\/\*[\s\S]*?(?:\*\/|$)/y;

  // ---- generic scanner: ordered sticky rules, the first that matches at the position wins ----------------------------------------
  // A rule's `cls` is a class name, null (plain, but consumed whole), or a function (match, source, index) -> class.
  function scan(code, rules) {
    const out = [];
    let plain = "";
    let i = 0;
    const flush = () => { if (plain) { out.push([null, plain]); plain = ""; } };
    outer: while (i < code.length) {
      for (const r of rules) {
        r.re.lastIndex = i;
        const m = r.re.exec(code);
        if (!m || m[0].length === 0) continue;
        const cls = typeof r.cls === "function" ? r.cls(m, code, i) : r.cls;
        if (cls === undefined) continue;                 // the rule declined this match: try the next rule
        if (cls === null) plain += m[0];
        else { flush(); out.push([cls, m[0]]); }
        i += m[0].length;
        continue outer;
      }
      plain += code[i++];
    }
    flush();
    return out;
  }

  /** Identifier rule of a C-like or scripting language. */
  function ident(sets, opts) {
    return R(/[A-Za-z_$][\w$]*/y, (m, code, i) => {
      const w = m[0];
      if (sets.ctl && sets.ctl.has(w)) return "ctl";
      if (sets.kw && sets.kw.has(w)) return "kw";
      if (sets.lit && sets.lit.has(w)) return "lit";
      if (sets.bi && sets.bi.has(w)) return "bi";
      if (code[i + w.length] === "(") return "fn";
      if (opts && opts.types && /^[A-Z][A-Za-z0-9_]*$/.test(w) && w.length > 1) return "ty";
      return null;
    });
  }

  // ---- shell ---------------------------------------------------------------------------------------------------------------------
  const SH_CTL = words("if then else elif fi for while until do done case esac in function select");
  const SH_THEN_CMD = words("if then else elif while until do time !");   // a command follows these
  const SH_WRAP = words("sudo xargs exec nohup time command env nice");
  const SH_WORD = /(?:[^\s"'$`|&;<>()\\]|\\.)+/y;
  const SH_VAR = /\$(?:\{[^}\n]*\}?|[A-Za-z_]\w*|[\d#@*?$!-])/y;
  const SH_HEREDOC = /<<-?[ \t]*(["']?)([A-Za-z_]\w*)\1/y;
  const SH_ASSIGN = /^([A-Za-z_]\w*)(\+?=)(.*)$/s;

  function tokShell(code) {
    const out = [];
    const emit = (cls, t) => {
      const last = out[out.length - 1];
      if (last && last[0] === cls) last[1] += t; else out.push([cls, t]);
    };
    const pending = [];          // heredoc terminators whose body starts after the next newline
    let i = 0;
    let cmd = true;              // the next word is a command
    let wrap = false;            // ... because it follows sudo/xargs: only the very next word
    let afterAssign = false;     // FOO=bar: a command follows the next blank
    let assignEnd = -1;          // ... unless something other than the value comes first
    let loopHead = false;        // inside "for x" / "case x" / "select x": the word "in" is a keyword
    const sticky = (re) => { re.lastIndex = i; const m = re.exec(code); return m && m[0].length ? m : null; };
    while (i < code.length) {
      const ch = code[i];
      if (ch === "\n") {
        emit(null, "\n"); i++;
        for (const h of pending.splice(0)) {
          const start = i;
          while (i < code.length) {
            const nl = code.indexOf("\n", i);
            const end = nl < 0 ? code.length : nl;
            const line = code.slice(i, end);
            i = nl < 0 ? code.length : nl + 1;
            if ((h.dash ? line.replace(/^\t+/, "") : line) === h.tag) break;
          }
          if (i > start) emit("str", code.slice(start, i));
        }
        cmd = true; wrap = false; afterAssign = false; loopHead = false;
        continue;
      }
      if (ch === " " || ch === "\t") {
        const m = sticky(/[ \t]+/y);
        emit(null, m[0]); i += m[0].length;
        if (afterAssign) { cmd = true; afterAssign = false; }
        continue;
      }
      if (ch === "\\" && code[i + 1] === "\n") { emit(null, "\\\n"); i += 2; continue; }
      if (afterAssign && i !== assignEnd) afterAssign = false;   // only the value directly after "=" belongs to the assignment
      if (ch === "#" && (i === 0 || /\s/.test(code[i - 1]))) {
        const m = sticky(/#[^\n]*/y);
        emit("cmt", m[0]); i += m[0].length;
        continue;
      }
      let m;
      if (ch === "<" && (m = sticky(SH_HEREDOC))) {
        emit(null, m[0]); i += m[0].length;
        pending.push({ tag: m[2], dash: m[0][2] === "-" });
        cmd = false;
        continue;
      }
      if (ch === '"' && (m = sticky(DQ))) { emit("str", m[0]); i += m[0].length; cmd = false; continue; }
      if (ch === "'" && (m = sticky(SQ))) { emit("str", m[0]); i += m[0].length; cmd = false; continue; }
      if (ch === "$" && code[i + 1] === "(") { emit(null, "$("); i += 2; cmd = true; continue; }
      if (ch === "$" && (m = sticky(SH_VAR))) { emit("var", m[0]); i += m[0].length; cmd = false; continue; }
      if (ch === "(") { emit(null, ch); i++; cmd = true; continue; }
      if (ch === "|" || ch === "&" || ch === ";") {
        const m2 = sticky(/&&|\|\||\|&|;;|[|;&]/y);
        emit(null, m2[0]); i += m2[0].length;
        cmd = !(ch === "&" && (code[i] === ">" )); wrap = false; afterAssign = false; loopHead = false;
        continue;
      }
      if (ch === ">" || ch === "<" || ch === ")" || ch === "`" || ch === "\\") {
        emit(null, ch); i++;
        cmd = ch === "`";
        continue;
      }
      m = sticky(SH_WORD);
      if (!m) { emit(null, ch); i++; continue; }
      const w = m[0];
      i += w.length;
      if (cmd) {
        const a = !wrap && SH_ASSIGN.exec(w);
        if (a) {
          emit("var", a[1]); emit(null, a[2]);
          if (a[3]) emit(/^https?:\/\/|\//.test(a[3]) ? "str" : null, a[3]);
          cmd = false; afterAssign = true; assignEnd = i;
        } else if (SH_CTL.has(w)) {
          emit("ctl", w);
          cmd = SH_THEN_CMD.has(w);
          loopHead = w === "for" || w === "case" || w === "select";
        } else if (SH_THEN_CMD.has(w)) {
          emit("ctl", w); cmd = true;
        } else if (/^--?[A-Za-z]/.test(w)) {
          emit("opt", w); cmd = false; wrap = false;
        } else if (w === "{" || w === "}") {
          emit(null, w); cmd = w === "{";
        } else {
          emit("fn", w);
          cmd = SH_WRAP.has(w); wrap = cmd;
        }
        continue;
      }
      wrap = false;
      if (w === "in" && loopHead) { emit("ctl", w); loopHead = false; continue; }
      const o = /^(--?[A-Za-z][\w-]*)(=.*)?$/s.exec(w);
      if (o) { emit("opt", o[1]); if (o[2]) emit(null, o[2]); }
      else if (/^https?:\/\//.test(w) || /\//.test(w)) emit("str", w);
      else if (/^\d+$/.test(w)) emit("num", w);
      else emit(null, w);
    }
    return out;
  }

  // ---- PowerShell ----------------------------------------------------------------------------------------------------------------
  const PS_CTL = words("if else elseif foreach for while do until switch function filter param return begin process end try catch finally throw break continue exit trap data");
  const PS_OPS = words("-eq -ne -gt -lt -ge -le -like -notlike -match -notmatch -and -or -not -xor -contains -notcontains -in -notin -is -isnot -as -replace -split -join -f -ceq -cne -ieq");
  const POWERSHELL = [
    R(/<#[\s\S]*?(?:#>|$)/y, "cmt"),
    R(/#[^\n]*/y, (m, code, i) => (i === 0 || /[\s;({]/.test(code[i - 1]) ? "cmt" : undefined)),
    R(/@"[\s\S]*?(?:\n"@|$)|@'[\s\S]*?(?:\n'@|$)/y, "str"),
    R(/"(?:[^"`\n]|`.|"")*"?/y, "str"),
    R(/'(?:[^'\n]|'')*'?/y, "str"),
    R(/\$(?:\{[^}\n]*\}?|(?:\w+:)?\w+|[?$^_])/y, "var"),
    R(/-[A-Za-z]+/y, (m, code, i) => (i === 0 || /[\s({,]/.test(code[i - 1]) ? (PS_OPS.has(m[0].toLowerCase()) ? "kw" : "opt") : undefined)),
    R(/[A-Za-z]{1,40}-[A-Za-z]\w{0,60}/y, "fn"),
    R(NUM, "num"),
    R(/\[[A-Za-z][\w.,\[\] ]*\]/y, "ty"),
    R(/[A-Za-z_]\w*/y, (m) => (PS_CTL.has(m[0].toLowerCase()) ? "ctl" : null)),
  ];

  // ---- data and markup -----------------------------------------------------------------------------------------------------------
  const JSON_RULES = [
    R(/"(?:[^"\\\n]|\\.)*"(?=\s*:)/y, "key"),
    R(DQ, "str"),
    R(BLOCK, "cmt"),
    R(/\/\/[^\n]*/y, "cmt"),
    R(/-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/y, "num"),
    R(/\b(?:true|false|null)\b/y, "lit"),
  ];

  const YAML_RULES = [
    R(/#[^\n]*/y, (m, code, i) => (i === 0 || /\s/.test(code[i - 1]) ? "cmt" : undefined)),
    R(/(?:"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|[A-Za-z0-9_.\/][\w.\/ -]{0,80}?)(?=[ \t]*:(?:[ \t]|\n|$))/y, (m, code, i) => {
      for (let j = i - 1; j >= 0 && code[j] !== "\n"; j--) if (!/[ \t-]/.test(code[j])) return undefined;   // a key opens its line
      return "key";
    }),
    R(DQ, "str"),
    R(SQ, "str"),
    R(/[&*][\w-]+/y, "var"),
    R(/-?\b\d+(?:\.\d+)?\b/y, "num"),
    R(/\b(?:true|false|null|yes|no|on|off)\b/y, "lit"),
  ];

  const INI_RULES = [
    R(/[;#][^\n]*/y, (m, code, i) => { for (let j = i - 1; j >= 0 && code[j] !== "\n"; j--) if (!/[ \t]/.test(code[j])) return undefined; return "cmt"; }),
    R(/\[[^\]\n]*\]/y, "ty"),
    R(/[\w.-]{1,80}(?=[ \t]*=)/y, "attr"),
    R(DQ, "str"), R(SQ, "str"),
    R(NUM, "num"),
    R(/\b(?:true|false)\b/y, "lit"),
  ];

  const CSS_RULES = [
    R(BLOCK, "cmt"),
    R(DQ, "str"), R(SQ, "str"),
    R(/@[\w-]+/y, "ctl"),
    R(/#[0-9a-fA-F]{3,8}\b/y, "num"),
    R(/-?\d*\.?\d+(?:px|em|rem|%|vh|vw|ms|s|deg|fr|ch)?\b/y, (m, code, i) => (i > 0 && /[\w-]/.test(code[i - 1]) ? undefined : "num")),
    R(/[-\w]{1,60}(?=\s*:(?!:)[^;{}\n]{0,200}[;}\n])/y, (m, code, i) => { for (let j = i - 1; j >= 0; j--) { if (/\s/.test(code[j])) continue; return code[j] === "{" || code[j] === ";" || code[j] === "\n" ? "attr" : undefined; } return undefined; }),
    R(/[.#][A-Za-z_][\w-]*|::?[a-z-]+/y, "sel"),
    R(/\b[a-z]{1,40}(?=\s*[{,])/y, "sel"),
    R(/[-\w]{1,60}(?=\()/y, "fn"),
  ];

  const XML_RULES = [
    R(/<!--[\s\S]*?(?:-->|$)/y, "cmt"),
    R(/<![A-Za-z][^>\n]*>?/y, "ty"),
    R(/<\/?[A-Za-z][\w:.-]*/y, "tag"),
    R(/[A-Za-z_:][\w:.-]{0,60}(?=\s*=)/y, "attr"),
    R(DQ, "str"), R(SQ, "str"),
    R(/&[#\w]+;/y, "num"),
  ];

  const SQL_KW = words("select from where and or not in is null like between join left right inner outer full cross on as group by order having limit offset insert into values update set delete create table alter drop index view primary key foreign references default unique distinct union all case when then else end exists asc desc with returning if begin commit rollback");
  const SQL_RULES = [
    R(/--[^\n]*/y, "cmt"), R(BLOCK, "cmt"),
    R(SQ, "str"), R(/"(?:[^"\n]|"")*"?/y, "var"),
    R(NUM, "num"),
    R(/[A-Za-z_]\w*/y, (m, code, i) => (SQL_KW.has(m[0].toLowerCase()) ? "kw" : code[i + m[0].length] === "(" ? "fn" : null)),
  ];

  // ---- C-like and scripting languages --------------------------------------------------------------------------------------------
  const JS_RULES = [
    R(/\/\/[^\n]*/y, "cmt"), R(BLOCK, "cmt"),
    R(DQ, "str"), R(SQ, "str"), R(/`(?:[^`\\]|\\.)*`?/y, "str"),
    R(NUM, "num"),
    ident({
      ctl: words("if else for while do switch case default break continue return throw try catch finally await yield import export from"),
      kw: words("const let var function class extends new delete typeof instanceof void in of async static get set this super interface type enum implements public private protected readonly declare namespace abstract as satisfies keyof"),
      lit: words("true false null undefined NaN Infinity"),
      bi: words("console window document Math JSON Object Array Promise Map Set Date Error RegExp Number String Boolean Symbol"),
    }, { types: true }),
  ];

  const PY_RULES = [
    R(/#[^\n]*/y, "cmt"),
    R(/[rRbBfFuU]{0,2}(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)/y, "str"),
    R(/@[A-Za-z_][\w.]*/y, "fn"),
    R(NUM, "num"),
    ident({
      ctl: words("if elif else for while break continue return raise try except finally with yield await import from pass assert"),
      kw: words("def class lambda in is not and or as global nonlocal del async self cls"),
      lit: words("True False None"),
      bi: words("print len range list dict set tuple str int float bool open isinstance super enumerate zip map filter sorted sum min max abs any all type id repr"),
    }, { types: true }),
  ];

  const DIFF_LINE = (code) => {
    const out = [];
    for (const ln of code.match(/[^\n]*\n|[^\n]+/g) || []) {
      const cls = /^(?:\+\+\+|---|diff |index )/.test(ln) ? "meta" : ln[0] === "+" ? "add" : ln[0] === "-" ? "del" : ln.startsWith("@@") ? "meta" : null;
      const body = ln.endsWith("\n") ? ln.slice(0, -1) : ln;
      out.push([body ? cls : null, body]);
      if (body !== ln) out.push([null, "\n"]);
    }
    return out;
  };

  const SCANNERS = {
    powershell: POWERSHELL, json: JSON_RULES, yaml: YAML_RULES, ini: INI_RULES, css: CSS_RULES, xml: XML_RULES, sql: SQL_RULES,
    js: JS_RULES, python: PY_RULES,
  };
  const ALIAS = {
    sh: "shell", bash: "shell", zsh: "shell", shell: "shell", shellscript: "shell", fish: "shell",
    powershell: "powershell", ps1: "powershell", pwsh: "powershell", psm1: "powershell", psd1: "powershell",
    json: "json", jsonc: "json", json5: "json", yaml: "yaml", yml: "yaml", toml: "ini", ini: "ini", conf: "ini", cfg: "ini", env: "ini",
    css: "css", scss: "css", less: "css", html: "xml", htm: "xml", xml: "xml", svg: "xml", vue: "xml", xhtml: "xml",
    sql: "sql", js: "js", javascript: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", typescript: "js", tsx: "js",
    py: "python", python: "python", pyi: "python", diff: "diff", patch: "diff",
  };

  /** [class, text] pairs of `code` in `lang`; class null = plain. The texts always join back to `code`. */
  function tokenize(code, lang) {
    const text = String(code ?? "");
    const key = ALIAS[String(lang ?? "").toLowerCase()];
    if (!key || !text || text.length > MAX_CHARS) return [[null, text]];
    try {
      if (key === "shell") return tokShell(text);
      if (key === "diff") return DIFF_LINE(text);
      return scan(text, SCANNERS[key]);
    } catch {
      return [[null, text]];
    }
  }

  /** The language (an alias `tokenize` knows) of a file path, either slash style, or null: the file is shown plain. */
  function languageForPath(path) {
    const name = String(path ?? "").split(/[\\/]/).pop().toLowerCase();
    const dot = name.lastIndexOf(".");
    if (dot < 0) return null;
    const ext = name.slice(dot + 1);
    return ALIAS[ext] ? ext : null;
  }

  /** Fill `node` with the coloured tokens of `code`; plain text when there is nothing to colour. */
  function highlight(node, code, lang) {
    const toks = tokenize(code, lang);
    if (toks.length === 1 && toks[0][0] === null) { node.textContent = toks[0][1]; return node; }
    const frag = document.createDocumentFragment();
    for (const [cls, t] of toks) {
      if (cls === null) { frag.appendChild(document.createTextNode(t)); continue; }
      const s = document.createElement("span");
      s.className = `tk-${cls}`;
      s.textContent = t;
      frag.appendChild(s);
    }
    node.textContent = "";
    node.appendChild(frag);
    return node;
  }

  root.CorvinSyntax = { tokenize, highlight, languageForPath, MAX_CHARS };
  if (typeof module !== "undefined" && module.exports) module.exports = root.CorvinSyntax;
})(typeof window !== "undefined" ? window : globalThis);
