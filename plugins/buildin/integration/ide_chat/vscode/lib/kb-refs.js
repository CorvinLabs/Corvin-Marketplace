// The reference grammar of plugin-wide navigation (Corvin-Knowledge ADR-2351): which text names a knowledge entity, a file, a symbol or
// a commit. ONE implementation for the webview (inlined into chat.html by scripts/build.mjs) and the VS Code host (copied to
// vscode/lib/kb-refs.js and loaded with require). Pure functions, no I/O and no DOM; tests/kb-refs-cases.json pins every form, and the
// JetBrains port reads the same cases. A reference is only ever derived from the text it matched: a Markdown link target or any other
// URL is masked and never becomes a reference (ADR-2353 rule 4).
(function (root) {
  "use strict";

  const ULID = "[0-9A-HJKMNP-TV-Z]{26}";
  const ULID_RE = new RegExp(`^${ULID}$`);
  const ID_SRC = "(?:ADR|CONCEPT|IDEA|PLAN|REVIEW|NOTE)-\\d{3,5}|[TE]-\\d{3,5}|I-\\d{2,3}";
  const ID_RE = new RegExp(`^(?:${ID_SRC})$`);
  const PROJECT_RE = /^[a-z0-9][a-z0-9-]{0,27}$/;
  const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
  /** The entity type an id prefix names (the directory kb.py writes it to). */
  const TYPE_OF = { ADR: "decision", CONCEPT: "concept", IDEA: "idea", PLAN: "plan", REVIEW: "review", NOTE: "note", T: "task", E: "epic", I: "initiative" };
  /** Bare T-/E-/I- ids collide with part numbers and error codes: callers link them only when a knowledge base knows them. */
  const NEEDS_KNOWN = new Set(["T", "E", "I"]);

  // a path segment, a file name with an extension, and the two line-suffix forms (:line[:col] and #Lnn[-Lmm])
  const SEG = "[\\w.@~+-]+";
  const FILE = `(?:[A-Za-z]:[\\\\/])?(?:${SEG}[\\\\/])*${SEG}\\.[A-Za-z][A-Za-z0-9]{0,7}`;
  const SUFFIX = "(?:#L(\\d{1,7})(?:-L(\\d{1,7}))?|:(\\d{1,7})(?::(\\d{1,5}))?)";

  // Masks: text inside them is never a reference. A URL (only a well-formed corvin://kb/ reference escapes it) and a Markdown link
  // target "](...)".
  const URL_RE = /\b[A-Za-z][A-Za-z0-9+.-]{1,31}:\/\/[^\s<>"'`]+/g;
  const MD_TARGET_RE = /\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/g;

  // One entry per form; `prio` decides between two matches that start at the same offset (lower wins). `needle`: a form is not run
  // at all on text that lacks it; `notAfter`: the character before a match must not be one of these (checked by hand where a
  // look-behind at every offset would cost more than the form itself - the 5 ms per 1 000 lines budget).
  const FORMS = [
    { kind: "qualified", prio: 0, needle: "corvin://kb/", re: new RegExp(`corvin://kb/([a-z0-9][a-z0-9-]{0,27})/(${ULID}|(?:${ID_SRC}))(?![\\w-])`, "g") },
    { kind: "uid", prio: 1, needle: "kb:", notAfter: /[\w-]/, re: new RegExp(`kb:(${ULID})(?:@(${ID_SRC}))?(?![\\w-])`, "g") },
    { kind: "repoPath", prio: 2, needle: "repo:", notAfter: /[\w/.:-]/, re: new RegExp(`repo:([A-Za-z0-9][A-Za-z0-9._-]{0,99})/((?:${SEG}/)*(?:${SEG})?)${SUFFIX}?`, "g") },
    // the submodule form is computed by submodules() (the same matches as this pattern with its (?:[\w.-]+/)* prefix, in linear time):
    // as a regex it was tried from every "/" of a long a/a/a/... run - n^2 (review 2026-12-16 round 3)
    { kind: "submodule", prio: 3, needle: "corvin_decisions/", re: /corvin_decisions\/decisions\/(ADR-\d{3,5})(?:-[\w.-]*)?\.md(?![\w/])/g },
    // path and symbol: the start guard excludes EVERY path-segment character (\w . @ ~ + -) and the separators, so a run of them is
    // tried once from its start, not from each of its characters (a run of n "@" cost n^2 when "@ ~ +" were left out)
    { kind: "symbol", prio: 4, needle: "::", re: new RegExp(`(?<![\\w./:\\\\@~+-])(${FILE})::([A-Za-z_][\\w]*(?:(?:::|\\.)[A-Za-z_][\\w]*)*)`, "g") },
    { kind: "path", prio: 5, needle: ".", re: new RegExp(`(?<![\\w./:\\\\@~+-])(${FILE})${SUFFIX}?(?![\\w/])`, "g") },
    { kind: "commit", prio: 6, needle: "commit:", notAfter: /[\w-]/, re: /commit:([0-9a-f]{7,40})(?![\w-])/g },
    { kind: "sha", prio: 7, re: /(?<![\w-])([0-9a-f]{7,40})(?![\w-])/g },
    { kind: "id", prio: 8, needle: "-", re: new RegExp(`(?<![\\w-])(${ID_SRC})(?![\\w-])`, "g") },
  ];

  const SYMBOL_RE = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\(\))?$/;
  /** An inline-code name that is worth a symbol search: snake_case, qualified, a call, camelCase or PascalCase (the chat's old rule). */
  function looksLikeSymbol(t) {
    if (typeof t !== "string" || t.length < 3 || t.length > 80 || !SYMBOL_RE.test(t)) return false;
    return /[_.]|\(\)$|[a-z][A-Z]|^[A-Z][a-z]+[A-Z]/.test(t);
  }

  /** An entity id as the engine stores it (kb_lib.norm_id): ADR- with 3-4 digits is zero-padded to four; a uid is returned unchanged. */
  function normalise(id) {
    if (typeof id !== "string") return null;
    const s = id.trim();
    if (ULID_RE.test(s)) return s;
    const adr = /^adr-(\d{3,4})$/i.exec(s);
    if (adr) return `ADR-${adr[1].padStart(4, "0")}`;
    return ID_RE.test(s) ? s : null;
  }

  /** corvin://kb/<project>/<id-or-uid> -> {project, ref}, or null. */
  function parseQualified(s) {
    const m = /^corvin:\/\/kb\/([^/]+)\/([^/]+)$/.exec(typeof s === "string" ? s.trim() : "");
    if (!m || !PROJECT_RE.test(m[1])) return null;
    const ref = normalise(m[2]);
    return ref ? { project: m[1], ref } : null;
  }

  const hasDotDot = (p) => p.split(/[\\/]/).includes("..");

  const SUB_NEEDLE = "corvin_decisions/decisions/";
  const SUB_CORE = /corvin_decisions\/decisions\/(ADR-\d{3,5})(?:-[\w.-]*)?\.md(?![\w/])/y;
  const SUB_SEG = /[\w.-]/;
  const SUB_WORD = /[\w-]/;
  /**
   * The submodule references of `s`: [[start, end, adr]] - EXACTLY what the pattern
   * (?<![\w-])(?:[\w.-]+/)*corvin_decisions/decisions/(ADR-\d{3,5})(?:-[\w.-]*)?\.md(?![\w/]) finds with a global search (leftmost start,
   * the greedy folder prefix reaching the farthest core of its chain), computed in linear time: as a regex the prefix was tried from every
   * position of a long chain (n^2; ".", "-" and "-/" between occurrences: seconds). A chain is a maximal stretch of [\w.-] and "/" without
   * "//"; a core right after a "/" (or at the chain's start) is reached from every earlier start of the chain, a core inside a segment only
   * from itself. The JetBrains port (KbRefs.submodules) is the same walk; tests/kb-refs-cases.json and the fuzz in jetbrains/test.sh pin it.
   */
  function submodules(s) {
    const out = [];
    const cores = new Map();
    for (let k = s.indexOf(SUB_NEEDLE); k >= 0; k = s.indexOf(SUB_NEEDLE, k + 1)) {
      SUB_CORE.lastIndex = k;
      const m = SUB_CORE.exec(s);
      if (m) cores.set(k, [k + m[0].length, m[1]]);
    }
    if (!cores.size) return out;
    const n = s.length;
    let from = 0;
    let i = 0;
    while (i < n) {
      if (!(SUB_SEG.test(s[i]) || s[i] === "/")) { i++; continue; }
      const cs = i;
      let ce = i + 1;
      while (ce < n && (SUB_SEG.test(s[ce]) || (s[ce] === "/" && s[ce - 1] !== "/"))) ce++;
      let lastChain = -1;
      for (let p = cs; p < ce; p++) if (cores.has(p) && (p === cs || s[p - 1] === "/")) lastChain = p;
      for (let p = Math.max(from, cs); p < ce; p++) {
        if (s[p] === "/") continue;
        if (p > 0 && SUB_WORD.test(s[p - 1])) continue;             // the look-behind (?<![\w-])
        const k = lastChain >= p ? lastChain : cores.has(p) ? p : -1;  // greedy: the farthest core the chain reaches
        if (k < 0) continue;
        const [end, adr] = cores.get(k);
        out.push([p, end, adr]);
        from = end;
        p = end - 1;
        if (lastChain < from) lastChain = -1;
      }
      i = ce;
    }
    return out;
  }

  function build(form, m, opts) {
    const start = m.index;
    const text = m[0];
    const end = start + text.length;
    const num = (v) => (v === undefined ? undefined : Number(v));
    switch (form.kind) {
      case "qualified": {
        const ref = normalise(m[2]);
        return ref && { start, end, kind: "qualified", value: ref, project: m[1], ref };
      }
      case "uid":
        return { start, end, kind: "uid", value: m[1], ...(m[2] ? { id: normalise(m[2]) } : {}) };
      case "repoPath": {
        let p = m[2];
        let e = end;
        const suffixed = m[3] !== undefined || m[5] !== undefined;
        if (!suffixed) { const t = p.replace(/[.]+$/, ""); e -= p.length - t.length; p = t; }   // a sentence's full stop is not part of it
        if (!p || hasDotDot(p) || !REPO_RE.test(m[1])) return null;
        return { start, end: e, kind: "repoPath", value: `repo:${m[1]}/${p}`, repo: m[1], path: p,
          ...(m[3] !== undefined ? { line: num(m[3]), ...(m[4] !== undefined ? { lineEnd: num(m[4]) } : {}) } : {}),
          ...(m[5] !== undefined ? { line: num(m[5]), ...(m[6] !== undefined ? { col: num(m[6]) } : {}) } : {}) };
      }
      case "submodule":
        return { start, end, kind: "submodule", value: normalise(m[1]), path: text };
      case "symbol":
        if (hasDotDot(m[1])) return null;
        return { start, end, kind: "symbol", value: `${m[1]}::${m[2]}`, path: m[1], name: m[2] };
      case "path": {
        const p = m[1];
        const suffixed = m[2] !== undefined || m[4] !== undefined;
        if (!/[\\/]/.test(p) && !suffixed) return null;            // "v1.2" or "e.g": a dot alone is not a file
        if (hasDotDot(p)) return null;                              // never a link target outside the folder (ADR-2351)
        return { start, end, kind: "path", value: p, path: p,
          ...(m[2] !== undefined ? { line: num(m[2]), ...(m[3] !== undefined ? { lineEnd: num(m[3]) } : {}) } : {}),
          ...(m[4] !== undefined ? { line: num(m[4]), ...(m[5] !== undefined ? { col: num(m[5]) } : {}) } : {}) };
      }
      case "commit":
        return { start, end, kind: "commit", value: m[1] };
      case "sha":
        // a bare SHA is a commit only where the text IS a list of commits: `commits:`, done_evidence.commit, a commit message
        return opts.commits && /\d/.test(m[1]) && /[a-f]/.test(m[1]) ? { start, end, kind: "commit", value: m[1] } : null;
      case "id": {
        const v = normalise(m[1]);
        return v && { start, end, kind: "id", value: v, prefix: v.split("-")[0] };
      }
      default:
        return null;
    }
  }

  /**
   * Every reference in `text`, in order and without overlaps: [{start, end, kind, value, ...}] with kind one of id, qualified, uid,
   * path, repoPath, submodule, symbol, commit. `opts.context`: "inline-code" also takes a whole-text name such as `Parser.run` as a
   * symbol; "commits" (a commits: list, done_evidence.commit or a commit message) also takes a bare 7-40 hex SHA as a commit.
   */
  function scan(text, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const commits = o.context === "commits" || o.commits === true;
    const s = typeof text === "string" ? text : "";
    if (!s) return [];
    const masks = [];
    URL_RE.lastIndex = 0;
    for (let m; (m = URL_RE.exec(s)) !== null;) masks.push([m.index, m.index + m[0].length]);
    MD_TARGET_RE.lastIndex = 0;
    for (let m; (m = MD_TARGET_RE.exec(s)) !== null;) masks.push([m.index + 2, m.index + m[0].length - 1]);
    // merged into disjoint, sorted spans, so one binary search answers "does [a, b) touch a mask"
    masks.sort((a, b) => a[0] - b[0]);
    const spans = [];
    for (const m of masks) {
      const top = spans[spans.length - 1];
      if (top && m[0] <= top[1]) top[1] = Math.max(top[1], m[1]); else spans.push([m[0], m[1]]);
    }
    const masked = (a, b) => {
      let lo = 0, hi = spans.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (spans[mid][0] < b) lo = mid + 1; else hi = mid; }
      return lo > 0 && spans[lo - 1][1] > a;
    };
    const found = [];
    for (const form of FORMS) {
      if (form.kind === "sha" && !commits) continue;
      if (form.needle && !s.includes(form.needle)) continue;
      form.re.lastIndex = 0;
      if (form.kind === "submodule") {
        for (const [st, end, adr] of submodules(s)) {
          const r = { start: st, end, kind: "submodule", value: normalise(adr), path: s.slice(st, end) };
          if (!masked(r.start, r.end)) found.push({ r, prio: form.prio });
        }
        continue;
      }
      for (let m; (m = form.re.exec(s)) !== null;) {
        if (m[0] === "") { form.re.lastIndex++; continue; }
        if (form.notAfter && m.index > 0 && form.notAfter.test(s[m.index - 1])) continue;
        const r = build(form, m, { commits });
        // a well-formed corvin://kb/ reference is the one URL that IS a reference; every other URL (a malformed one too) is masked
        if (r && (r.kind === "qualified" || !masked(r.start, r.end))) found.push({ r, prio: form.prio });
      }
    }
    found.sort((a, b) => a.r.start - b.r.start || a.prio - b.prio || b.r.end - a.r.end);
    const out = [];
    let last = 0;
    for (const { r } of found) {
      if (r.start < last) continue;
      out.push(r);
      last = r.end;
    }
    if (o.context === "inline-code" && looksLikeSymbol(s.trim()) && !out.some((r) => r.start === 0 && r.end === s.length)) {
      const name = s.trim().replace(/\(\)$/, "");
      return [{ start: 0, end: s.length, kind: "symbol", value: name, name }];
    }
    return out;
  }

  /** The single reference that IS the whole string (surrounding blanks allowed), or null: how a message or a URI names one target. */
  function parseRef(s, opts) {
    if (typeof s !== "string") return null;
    const t = s.trim();
    if (!t || t.length > 2048) return null;
    const refs = scan(t, opts);
    return refs.length === 1 && refs[0].start === 0 && refs[0].end === t.length ? refs[0] : null;
  }

  /** True for the kinds that name a knowledge entity (and resolve through a knowledge base, not the file system). */
  function isEntity(r) {
    return !!r && (r.kind === "id" || r.kind === "qualified" || r.kind === "uid" || r.kind === "submodule");
  }

  /** The id prefix of an entity reference's id ("ADR", "T", ...), or "" for a uid. */
  function prefixOf(id) {
    const m = /^([A-Z]+)-/.exec(String(id || ""));
    return m ? m[1] : "";
  }

  root.CorvinKbRefs = { scan, parseRef, normalise, parseQualified, isEntity, looksLikeSymbol, prefixOf, TYPE_OF, NEEDS_KNOWN, ULID_RE, PROJECT_RE, REPO_RE };
  if (typeof module !== "undefined" && module.exports) module.exports = root.CorvinKbRefs;
})(typeof window !== "undefined" ? window : globalThis);
