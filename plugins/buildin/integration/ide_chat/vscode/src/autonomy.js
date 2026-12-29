// Autonomous IDE control (Corvin-Knowledge ADR-2369 + Amendment 1, CONCEPT-0153; T-0672, T-0675).
//
// The setting `corvinos.ide.autonomy` only chooses a LEVEL - off | fill | press. Nothing runs without a question until the PERSON arms it,
// for one chat of this VS Code window and a bounded time; it is never armed by Corvin, never persisted (a restart, a chat switch, a change
// of the setting, the end of the time or the breaker end it), and Stop ends it at once. What a level lifts is decided in ideactions.js
// (`autonomyFor`), and the absolute bounds there are checked before this module is consulted - no level reaches them.
//
// This module holds no VS Code UI: the extension draws the status-bar item, the chat band and the log from `onChange` / `onAction`.
"use strict";

const LEVELS = ["off", "fill", "press"];
/** The durations a person may choose; never more than 8 hours. */
const DURATIONS_MIN = [15, 60, 240, 480];
const MAX_MINUTES = 480;
/** Brakes: at most this many autonomous actions per minute (more are asked), and this many refused or failed ones in a row disarm. */
const RATE_PER_MIN = 30;
const BREAKER_AFTER = 3;
const BREAKER_WINDOW_MS = 10 * 60_000;
const LOG_KEEP = 200;

const rank = (level) => Math.max(0, LEVELS.indexOf(level));

class Autonomy {
  /** deps: { level(): string - the setting, now?(): number, report?(msg) - to the console (ide_autonomy), setTimer?, clearTimer? } */
  constructor(deps) {
    this.levelSetting = deps.level;
    this.now = deps.now || Date.now;
    this.report = deps.report || (() => {});
    this.onLog = deps.onLog || (() => {});
    this.setTimer = deps.setTimer || setTimeout;
    this.clearTimer = deps.clearTimer || clearTimeout;
    this.armed = null;          // { chatKey, level, until, minutes }
    this.timer = null;
    this.recent = [];           // times of autonomous actions in the last minute
    this.strikes = 0;           // refused / failed in a row while armed
    this.log = [];              // { at, action, target, outcome }
    this.listeners = new Set();
  }

  setting() { const l = this.levelSetting(); return LEVELS.includes(l) ? l : "off"; }
  onChange(fn) { this.listeners.add(fn); return { dispose: () => this.listeners.delete(fn) }; }
  changed() { for (const fn of this.listeners) { try { fn(this.state()); } catch { /* a listener's own problem */ } } }

  /** What the UI shows: { armed, level, chatKey, remainingMs }. */
  state() {
    if (!this.armed) return { armed: false, level: this.setting() };
    return { armed: true, level: this.armed.level, chatKey: this.armed.chatKey, remainingMs: Math.max(0, this.armed.until - this.now()) };
  }

  /**
   * The person arms it - from a command or the status bar, never from a message of Corvin (the command is a `corvinos.*` command, which
   * `command.run` never reaches, and no element of any window starts it). Throws with a reason the person can act on.
   */
  arm(chatKey, minutes) {
    const level = this.setting();
    if (level === "off") throw new Error('Autonomous control is off: choose a level in Settings > CorvinOS > Autonomy (corvinos.ide.autonomy) first.');
    if (!chatKey) throw new Error("Open a chat first: autonomous control is armed for one chat.");
    const m = Number(minutes);
    if (!Number.isInteger(m) || m < 1 || m > MAX_MINUTES) throw new Error(`The duration must be 1 to ${MAX_MINUTES} minutes.`);
    if (this.armed) this.disarm("stop", { silent: true });
    this.armed = { chatKey, level, until: this.now() + m * 60_000, minutes: m };
    this.strikes = 0;
    this.badTimes = [];
    this.recent = [];
    this.timer = this.setTimer(() => this.disarm("expiry"), m * 60_000);
    this.report({ event: "armed", level, minutes: m });
    this.changed();
    return this.state();
  }

  /** Ends it (reasons: stop, expiry, chat_switch, restart, breaker, setting, disconnect). Idempotent. */
  disarm(reason, { silent = false } = {}) {
    if (!this.armed) return false;
    const level = this.armed.level;
    this.armed = null;
    if (this.timer) { this.clearTimer(this.timer); this.timer = null; }
    if (!silent) this.report({ event: "disarmed", level, reason });
    this.changed();
    return true;
  }

  /** Armed for this chat right now (the time is checked here too, not only by the timer). */
  armedFor(chatKey) {
    if (!this.armed) return null;
    if (this.now() >= this.armed.until) { this.disarm("expiry"); return null; }
    return this.armed.chatKey === chatKey ? this.armed : null;
  }

  /** May `need` ("fill" | "press") run without a question for this chat? Also takes one slot of the rate limit when it says yes. */
  permits(chatKey, need) {
    const a = this.armedFor(chatKey);
    if (!a || rank(a.level) < rank(need)) return { ok: false, why: a ? "level" : "not_armed" };
    const t = this.now();
    this.recent = this.recent.filter((x) => t - x < 60_000);
    if (this.recent.length >= RATE_PER_MIN) return { ok: false, why: "rate_limit" };
    this.recent.push(t);
    return { ok: true };
  }

  /** After an action while armed: an autonomous success resets the strikes; a refusal or an autonomous failure counts. */
  record(chatKey, entry) {
    const a = this.armedFor(chatKey);
    if (entry.mode === "autonomous" || entry.mode === "refused") {
      const e = { at: new Date(this.now()).toISOString(), action: entry.action, target: entry.target || "", outcome: entry.outcome, mode: entry.mode };
      this.log.push(e);
      if (this.log.length > LOG_KEEP) this.log.splice(0, this.log.length - LOG_KEEP);
      try { this.onLog(e); } catch { /* the log's own problem */ }
    }
    if (!a) return;
    // a refusal, a request that failed its checks, or an autonomous action that failed - within BREAKER_WINDOW_MS, however many successes
    // lie between them (review 2026-12-21 finding 7: a success must not wipe the count, or refusal-success-refusal never trips it)
    const bad = entry.mode === "refused" || entry.mode === "error" || (entry.mode === "autonomous" && entry.outcome !== "ok");
    if (!bad) return;
    const t = this.now();
    this.badTimes = (this.badTimes || []).filter((x) => t - x < BREAKER_WINDOW_MS);
    this.badTimes.push(t);
    this.strikes = this.badTimes.length;
    if (this.strikes >= BREAKER_AFTER) this.disarm("breaker");
    else this.changed();
  }
}

module.exports = { Autonomy, LEVELS, DURATIONS_MIN, MAX_MINUTES, RATE_PER_MIN, BREAKER_AFTER, BREAKER_WINDOW_MS };
