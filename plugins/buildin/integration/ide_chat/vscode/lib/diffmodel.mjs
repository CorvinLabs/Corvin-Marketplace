// The change a tool made, as the console reports it (unified-diff hunks with real file line numbers), turned back into the text the
// file had BEFORE the change. The IDE hosts show that text on the left of a side-by-side diff, so the person reviews the change with
// the IDE's own diff view instead of a picture of one. Pure functions: no file or network access here.

/** Parses "@@ -a,b +c,d @@" hunks whose lines start with a space, "+" or "-". Returns [] for anything that is not such a diff. */
export function parseUnified(text) {
  const hunks = [];
  let cur = null;
  for (const ln of String(text ?? "").split("\n")) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(ln);
    if (h) {
      cur = { oldStart: +h[1], oldLines: h[2] === undefined ? 1 : +h[2], newStart: +h[3], newLines: h[4] === undefined ? 1 : +h[4], lines: [] };
      hunks.push(cur);
      continue;
    }
    if (!cur || ln.startsWith("\\")) continue;                       // "\ No newline at end of file"
    const t = ln[0];
    if (t === "+" || t === "-" || t === " ") cur.lines.push({ t, s: ln.slice(1) });
    // a context line that was trimmed to nothing - but only while the hunk still lacks one: the empty piece after the diff's last newline
    // is no line, and counted as one it made every change that ends its file look as if it did not fit
    else if (ln === "" && cur.lines.filter((l) => l.t !== "+").length < cur.oldLines && cur.lines.filter((l) => l.t !== "-").length < cur.newLines) cur.lines.push({ t: " ", s: "" });
  }
  return hunks;
}

/**
 * Undoes the hunks on the file as it is NOW. Every line the change added or left in place must still be in the file at the position
 * the console reported; if the file moved on since, the answer is { ok: false } and the host opens the file at the line instead of
 * showing a wrong "before".
 */
export function reverseApply(current, hunks) {
  if (!Array.isArray(hunks) || !hunks.length) return { ok: false, reason: "no hunks" };
  const text = String(current ?? "");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const endsWithEol = lines.length > 1 && lines[lines.length - 1] === "";
  if (endsWithEol) lines.pop();
  const ordered = [...hunks].sort((a, b) => b.newStart - a.newStart);
  let prevStart = Infinity;
  for (const h of ordered) {
    const after = h.lines.filter((l) => l.t !== "-").map((l) => l.s);
    const before = h.lines.filter((l) => l.t !== "+").map((l) => l.s);
    const at = after.length === 0 ? h.newStart : h.newStart - 1;       // a hunk with no new-side lines sits AFTER line newStart
    if (at < 0 || at + after.length > lines.length) return { ok: false, reason: "outside the file" };
    if (at + after.length > prevStart) return { ok: false, reason: "overlapping hunks" };
    for (let k = 0; k < after.length; k++) {
      if (lines[at + k] !== after[k]) return { ok: false, reason: `line ${at + k + 1} differs` };
    }
    lines.splice(at, after.length, ...before);
    prevStart = at;
  }
  const body = lines.join(eol);
  return { ok: true, before: lines.length && (endsWithEol || body) ? body + (endsWithEol && lines.length ? eol : "") : "" };
}

/** First changed new-file line of a diff (where to put the cursor), or 1. */
export function firstChangedLine(hunks) {
  for (const h of hunks ?? []) {
    let n = h.newStart;
    for (const l of h.lines) {
      if (l.t === "+") return Math.max(1, n);
      if (l.t === "-") return Math.max(1, n);
      n++;
    }
  }
  return 1;
}
