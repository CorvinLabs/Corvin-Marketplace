"use strict";
// Voice Summary for files and ADRs (Corvin-Knowledge CONCEPT-0149): a profile-driven, didactic summary of the
// file the person has open, shown next to the code (CodeLens + a sidebar view) instead of only on chat answers.
//
// Thin client (plugin ADR-0001): no model call happens here directly. Every summary and every follow-up question
// is sent as an ordinary chat turn through the SAME gated pipeline normal chat uses (CorvinClient + ChatConnection,
// shared/client/corvin-client.mjs) - the same model routing, the same L34 data-flow gate, the same audit trail.
// This module only builds the prompt, keeps one dedicated hidden chat session per workspace so summaries do not
// clutter the person's own chat list, and caches the result by (file content hash, profile, format version).
//
// MVP scope (CONCEPT-0149 Abschnitt 2): two profiles only, "beginner" and "practitioner". No hover provider, no
// diff summaries, no team profiles, no cross-tenant shared cache, no dedicated per-file conversation thread for
// the question field - a question is forwarded into the ordinary chat view (see voiceSummaryView.js) instead.

const crypto = require("crypto");
const path = require("path");

/** Bumped whenever the prompt or the expected section headings change, so an old cache entry never masquerades as the new format. */
const FORMAT_VERSION = 1;

/** The only two profiles this MVP offers (CONCEPT-0149 Abschnitt 2); more are additive, never a breaking rename. */
const PROFILES = Object.freeze({
  beginner: {
    label: "Beginner",
    instruction:
      "Write for someone new to this codebase. Explain every term you use, prefer short sentences, and include a " +
      "small glossary of the non-obvious words you had to use. Keep it concrete: point at real names and steps " +
      "rather than describing the file in the abstract.",
  },
  practitioner: {
    label: "Practitioner",
    instruction:
      "Write for someone who will change this file today. Assume familiarity with the language and the general " +
      "shape of the codebase; do not explain basic syntax. Focus on what a change here must respect (entry points, " +
      "invariants, tests) rather than restating what the code visibly does line by line.",
  },
});

const DEFAULT_PROFILE = "practitioner";

/** Target length of a generated summary, in minutes read aloud at a natural pace (user feedback 2026-12-24:
 * "die länge der voice summary soll einstellbar sein... in minuten"). ~150 wpm is the usual estimate for
 * natural spoken pace; turned into a word-count target because a model has a real sense of word counts and
 * no real sense of speech duration, so "about N minutes" alone is a much weaker instruction than "about
 * N*150 words" even though minutes is what the person actually sets and sees. */
const WORDS_PER_MINUTE = 150;
const DEFAULT_LENGTH_MINUTES = 2;
const MIN_LENGTH_MINUTES = 1;
const MAX_LENGTH_MINUTES = 10;

/** Section headings the model is told to use verbatim - CONCEPT-0149 Abschnitt 5, shortened to what the MVP renders. */
const CODE_HEADINGS = Object.freeze(["Purpose", "Where it sits", "Main flow", "Watch out for", "Glossary"]);
const ADR_HEADINGS = Object.freeze(["Decision", "Problem", "What is now forbidden", "Status"]);
const DOC_HEADINGS = Object.freeze(["What it is about", "Key points", "What follows from it", "Glossary"]);

/** What each kind of file is called in the prompt, and the sections its summary has. */
const KINDS = Object.freeze({
  code: { what: "a source file", headings: CODE_HEADINGS },
  adr: { what: "an architecture decision record (ADR)", headings: ADR_HEADINGS },
  doc: { what: "a Markdown document", headings: DOC_HEADINGS },
});
const kindOf = (kind) => KINDS[kind] || KINDS.code;

/** Lockfiles, generated bundles and binaries never get a summary sent to a model (CONCEPT-0149 Abschnitt 8). */
const EXCLUDED_BASENAME_RE = /^(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|Cargo\.lock|poetry\.lock)$/i;
const EXCLUDED_PATH_RE = /[\\/](node_modules|dist|out|build|\.git|__pycache__)[\\/]/;
const EXCLUDED_EXT_RE = /\.(min\.js|min\.css|map|lock|png|jpg|jpeg|gif|webp|ico|pdf|zip|tar|gz|woff2?|ttf|wasm|so|dylib|dll|exe|bin)$/i;

/** code, when the file is plain source; doc, when it is any other Markdown document; adr, when it is a Corvin-Knowledge-style decision record. Pure (no fs access: the caller
 * already has the content in hand, from the open editor - never a second read of the file). */
function detectKind(filePath, content) {
  const base = path.basename(String(filePath || ""));
  if (/^ADR-\d+/i.test(base) || /[\\/]decisions[\\/]/.test(String(filePath || ""))) return "adr";
  if (/^-{3}\s*$/m.test(String(content || "").slice(0, 20)) && /^id:\s*ADR-\d+/m.test(String(content || "").slice(0, 400))) return "adr";
  return /\.(md|markdown|mdown)$/i.test(base) ? "doc" : "code";
}

/** Whether this file should ever be offered a Voice Summary at all (CONCEPT-0149 Abschnitt 8, "binary/generated/lockfile"). */
function isExcluded(filePath) {
  const p = String(filePath || "");
  const base = path.basename(p);
  return EXCLUDED_BASENAME_RE.test(base) || EXCLUDED_PATH_RE.test(p) || EXCLUDED_EXT_RE.test(p);
}

/** sha256 hex of the file's content - the cache key's primary component (CONCEPT-0149 Abschnitt 4: content hash, not commit id). */
function contentHash(content) {
  return crypto.createHash("sha256").update(String(content || ""), "utf8").digest("hex");
}

/** One string a Map can key on: content hash + relative path + profile + target length + format version. The path is part of
 * the key only so two identical files at different paths do not share a "Where it sits" answer that names the wrong
 * location; the length is part of it so changing `voiceSummary.lengthMinutes` and regenerating never returns a cached
 * summary written for a different target length. */
function cacheKey({ filePath, profile, content, lengthMinutes }) {
  return [contentHash(content), String(filePath || ""), String(profile || DEFAULT_PROFILE), String(lengthMinutes || DEFAULT_LENGTH_MINUTES), FORMAT_VERSION].join("\u0000");
}

/** A code fence longer than any run of backticks in the file, so the file's text cannot end its own block. */
const fenceFor = (body) => "`".repeat(Math.max(3, ...(String(body).match(/`+/g) || []).map((r) => r.length + 1)));

const MAX_CHARS = 60_000; // ~15k tokens of raw text; above this the file is summarised from a truncation, clearly marked (Abschnitt 8)

/** The chat turn's text. Headings are demanded verbatim so the webview and the E2E test can both split the answer into sections
 * without an extra model call - the one piece of structure this MVP asks the model to hold to. */
/** The sentence that fixes the language of an answer to the one set under Voice; "" when none is set there (the console's
 * own language setting then applies). */
function languageRule(language) {
  const code = String(language || "").trim().split("-")[0].toLowerCase();
  if (!code) return "";
  let name = code;
  try { name = new Intl.DisplayNames(["en"], { type: "language" }).of(code) || code; } catch { /* not a language code: said as it is */ }
  return `Write every sentence in ${name}, whatever language the file or these instructions are in. Keep code names as they are.`;
}

function buildPrompt({ kind, profile, filePath, content, lengthMinutes, language }) {
  const p = PROFILES[profile] || PROFILES[DEFAULT_PROFILE];
  const { what, headings } = kindOf(kind);
  const truncated = String(content || "").length > MAX_CHARS;
  const body = truncated ? `${String(content).slice(0, MAX_CHARS)}\n\n[... truncated: the file continues past this point ...]` : String(content || "");
  const minutes = Math.max(MIN_LENGTH_MINUTES, Math.min(MAX_LENGTH_MINUTES, Math.round(lengthMinutes) || DEFAULT_LENGTH_MINUTES));
  const words = minutes * WORDS_PER_MINUTE;
  return [
    `You are writing a short, didactic "Voice Summary" of ${what} for a person reading it in their editor, so they can`,
    "understand AI-generated content instead of only trusting it. Audience and depth:",
    p.instruction,
    "",
    `Target length: about ${minutes} minute${minutes === 1 ? "" : "s"} read aloud at a natural pace, roughly ${words} words ` +
      "total across all sections combined. Shorter is fine if the file is genuinely simple - never pad with filler to reach it.",
    "",
    "Reply in Markdown using EXACTLY these level-2 headings, in this order, and no others:",
    ...headings.map((h) => `## ${h}`),
    "",
    languageRule(language) && `${languageRule(language)} Only the headings above stay exactly as written.`,
    truncated ? `The file was too large and is shown truncated below; say so once under "${headings[0]}" if that limits your answer.` : "",
    `File: ${filePath || "(unsaved)"}`,
    fenceFor(body),
    body,
    fenceFor(body),
  ].filter((l) => l !== "").join("\n");
}

/** A follow-up question about the same file, for the small chat embedded under the Voice Summary (Abschnitt 6: collapsed by
 * default, "Frage oder Anmerkung"). Sent on the SAME hidden session as `buildPrompt`'s turns, so a prior summary of this or
 * another file may already be in that session's history - the file is repeated here anyway so the answer is correct even
 * when no summary was generated first (e.g. a question asked right away, or about a different file than the last summary). */
function buildQuestionPrompt({ kind, filePath, content, question, language }) {
  const truncated = String(content || "").length > MAX_CHARS;
  const body = truncated ? `${String(content).slice(0, MAX_CHARS)}\n\n[... truncated: the file continues past this point ...]` : String(content || "");
  const { what } = kindOf(kind);
  return [
    `A person reading ${what} in their editor has a follow-up question about it. Answer briefly and plainly, in Markdown`,
    "without headings (this is a short chat reply, not another full summary); reference concrete lines or symbols where helpful.",
    ...(languageRule(language) ? [languageRule(language)] : []),
    "",
    `File: ${filePath || "(unsaved)"}`,
    fenceFor(body),
    body,
    fenceFor(body),
    "",
    `Question: ${String(question || "").trim()}`,
  ].join("\n");
}

/** { "Purpose": "text...", ... } from the model's Markdown answer, split on the SAME level-2 headings it was told to use. A
 * heading the model dropped is simply absent (never invented) - a missing key is a real signal, not a bug to paper over. */
function parseSections(markdown, headings) {
  const text = String(markdown || "");
  const out = {};
  const hs = headings || CODE_HEADINGS;
  for (let i = 0; i < hs.length; i++) {
    const h = hs[i];
    const re = new RegExp(`^##\\s+${h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m");
    const m = re.exec(text);
    if (!m) continue;
    const start = m.index + m[0].length;
    let end = text.length;
    for (let j = i + 1; j < hs.length; j++) {
      const re2 = new RegExp(`^##\\s+${hs[j].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m");
      const m2 = re2.exec(text.slice(start));
      if (m2) { end = start + m2.index; break; }
    }
    // the next ANY level-2 heading also ends a section, even one not on our list (the model adding an extra section)
    const anyNext = /^##\s+/m.exec(text.slice(start));
    if (anyNext && start + anyNext.index < end) end = start + anyNext.index;
    out[h] = text.slice(start, end).trim();
  }
  return out;
}

/** A small Map-backed cache, bounded so a long session does not grow it forever. Process memory only for this MVP (CONCEPT-0149
 * open question 6, "shared cache", is left for a later iteration - see the concept's open questions). */
class VoiceSummaryCache {
  constructor(maxEntries = 200) {
    this.maxEntries = maxEntries;
    this.map = new Map();
  }

  get(key) { return this.map.get(key); }

  set(key, value) {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) this.map.delete(this.map.keys().next().value);
  }

  /** Every cached entry for this file path, any profile (used to show "stale" when the file changed under a cached entry). */
  forPath(filePath) {
    return [...this.map.entries()].filter(([k]) => k.split("\u0000")[1] === String(filePath || ""));
  }

  invalidatePath(filePath) {
    for (const [k] of this.forPath(filePath)) this.map.delete(k);
  }
}

/**
 * Drives exactly one ChatConnection for the Voice Summary feature, reused across files and questions so the editor does not pile up
 * a new visible chat per CodeLens click. Created lazily (connecting costs a round trip); turns are serialised (a ChatConnection
 * answers one turn at a time, same as the main chat view).
 * @param {{client: import("../../../shared/client/corvin-client.mjs").CorvinClient, ChatConnection: Function, title?: string}} opts
 */
class VoiceSummarySession {
  constructor({ client, ChatConnection, title = "Voice Summary", mayCreate = null }) {
    this.client = client;
    this.mayCreate = mayCreate;          // asks before a new chat would push the person's oldest one out of a full console
    this.ChatConnection = ChatConnection;
    this.title = title;
    this.sid = null;
    this.conn = null;
    this._queue = Promise.resolve();
  }

  async _ensureConnected() {
    if (this.conn && this.conn.connected) return;
    if (!this.sid) {
      if (this.mayCreate && !(await this.mayCreate())) throw new Error("The console is full of chats and none was given up: no Voice Summary was made.");
      const session = await this.client.createSession(this.title);
      this.sid = session.sid;
    }
    const events = [];
    const states = [];
    // `onGone` (server code 4404: this session no longer exists - e.g. the console restarted or swept it) must clear
    // `this.sid`, mirroring the main chat's own onGone/recoverFromGone (extension.js). Without this, `_ensureConnected`
    // keeps reusing the dead sid forever: every future call reopens a ChatConnection against a session the server has
    // already forgotten, which never reaches "connected" and only fails after the full 20s timeout below - Voice
    // Summary would stay broken until the window reloads, surviving no console restart.
    const conn = new this.ChatConnection(this.client, this.sid, {
      onEvent: (e) => events.push(e),
      onState: (s) => states.push(s),
      onGone: () => { if (this.sid === conn.sid) { this.sid = null; this.conn = null; } },
    });
    conn._events = events; // the one place this module reaches into ChatConnection's innards; kept private to this file
    conn._states = states;
    await conn.start();
    await new Promise((resolve, reject) => {
      const t0 = Date.now();
      const t = setInterval(() => {
        if (states.includes("connected")) { clearInterval(t); resolve(); }
        else if (states.includes("gone")) { clearInterval(t); reject(new Error("Voice Summary session was deleted in the console; retry")); }
        else if (states.includes("offline") || Date.now() - t0 > 20_000) { clearInterval(t); reject(new Error("Voice Summary chat did not connect")); }
      }, 100);
    });
    this.conn = conn;
  }

  /** One turn, start to finish: connects if needed, sends `prompt`, waits for "done", returns the concatenated delta text.
   * Serialised through `_queue` so two near-simultaneous calls (two files opened quickly) do not interleave on one connection. */
  ask(prompt, { timeoutMs = 120_000 } = {}) {
    const run = this._queue.then(() => this._askOnce(prompt, timeoutMs));
    this._queue = run.catch(() => {}); // a failed turn must not wedge the queue for the next caller
    return run;
  }

  async _askOnce(prompt, timeoutMs) {
    await this._ensureConnected();
    const conn = this.conn;
    const events = conn._events;
    const from = events.length;
    if (!conn.send(prompt)) throw new Error("Voice Summary chat is not ready");
    await new Promise((resolve, reject) => {
      const t0 = Date.now();
      const t = setInterval(() => {
        const seen = events.slice(from);
        const done = seen.find((e) => e.type === "done");
        const failed = seen.find((e) => e.type === "error");
        if (done && (failed || done.interrupted)) { clearInterval(t); reject(new Error(failed ? String(failed.message || "the answer failed") : "the connection was lost while the answer ran")); }
        else if (done) { clearInterval(t); resolve(); }
        else if (Date.now() - t0 > timeoutMs) {
          clearInterval(t);
          // the late answer must never be taken for the reply to the next question: end the turn and this connection
          try { conn.cancel?.(); conn.close?.(); } catch { /* already gone */ }
          if (this.conn === conn) this.conn = null;
          reject(new Error(`Voice Summary turn timed out after ${timeoutMs}ms`));
        }
      }, 150);
    });
    return events.slice(from).filter((e) => e.type === "delta").map((e) => e.text).join("");
  }

  async dispose() {
    if (this.conn) { try { this.conn.close(); } catch { /* already gone */ } this.conn = null; }
    if (this.sid) { try { await this.client.deleteSession(this.sid); } catch { /* console may already be gone */ } this.sid = null; }
  }
}

module.exports = {
  FORMAT_VERSION, PROFILES, DEFAULT_PROFILE, CODE_HEADINGS, ADR_HEADINGS, DOC_HEADINGS, kindOf,
  DEFAULT_LENGTH_MINUTES, MIN_LENGTH_MINUTES, MAX_LENGTH_MINUTES,
  detectKind, isExcluded, contentHash, cacheKey, buildPrompt, buildQuestionPrompt, languageRule, parseSections,
  VoiceSummaryCache, VoiceSummarySession,
};
