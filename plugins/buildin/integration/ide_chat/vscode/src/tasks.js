// Task state of every chat (VS Code host). The console's own chat shows each chat's background and queued tasks in the sidebar
// row of that chat, not only for the open one; this does the same: the open chat is read every 3 s while something is in flight
// (20 s otherwise), every other chat every 20 s, one request at a time. Pure Node, so it runs under `node --test`.
"use strict";

const FAST_MS = 3000;
const SLOW_MS = 20000;
const RECENT_S = 120;

/** running/pending/recently failed counts from a `view=summary` answer. */
function summarise(res) {
  const now = Number(res?.now) || 0;
  let running = 0;
  let pending = 0;
  let failed = 0;
  for (const t of Array.isArray(res?.tasks) ? res.tasks : []) {
    if (t.status === "running") running += 1;
    else if (t.status === "pending") pending += 1;
    else if (t.status === "failed" && t.ended_at && now - t.ended_at <= RECENT_S) failed += 1;
  }
  return { running, pending, failed };
}

class TaskWatcher {
  /**
   * @param {{getClient: () => any, getSid: () => string|null, getSids: () => string[], post: (m: object) => void,
   *          isActive: () => boolean, now?: () => number, setTimer?: Function, clearTimer?: Function}} deps
   */
  constructor(deps) {
    this.d = deps;
    this.now = deps.now ?? (() => Date.now());
    this.setTimer = deps.setTimer ?? setTimeout;
    this.clearTimer = deps.clearTimer ?? clearTimeout;
    this.summaries = new Map();      // sid -> {running,pending,failed}
    this.fetchedAt = new Map();      // sid -> ms
    this.dead = new Set();           // sids the console answered 404 for
    this.timer = null;
    this.running = false;
    this.lastSent = "";
    this.openRes = null;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.schedule(0);
  }

  stop() {
    this.running = false;
    if (this.timer) this.clearTimer(this.timer);
    this.timer = null;
  }

  /** Forget everything cached (a new console, or another chat list). */
  reset() {
    this.summaries.clear();
    this.fetchedAt.clear();
    this.dead.clear();
    this.lastSent = "";
    this.openRes = null;
  }

  /** Read the open chat now (after a turn ended or a task was cancelled). */
  poke() {
    if (!this.running) return;
    this.fetchedAt.delete(this.d.getSid());
    if (this.busy) { this.again = true; return; }      // a cycle is running: it reads the open chat once more when it ends
    if (this.timer) this.clearTimer(this.timer);
    this.schedule(0);
  }

  schedule(ms) {
    if (!this.running) return;
    if (this.timer) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.busy = true;
      this.cycle().catch(() => {}).finally(() => {
        this.busy = false;
        const again = this.again;
        this.again = false;
        if (again) this.fetchedAt.delete(this.d.getSid());
        this.schedule(again ? 0 : this.nextDelay());
      });
    }, ms);
  }

  nextDelay() {
    const cur = this.summaries.get(this.d.getSid());
    return cur && (cur.running || cur.pending) ? FAST_MS : 5000;
  }

  due(sid) {
    const cur = this.summaries.get(sid);
    const every = sid === this.d.getSid() && cur && (cur.running || cur.pending) ? FAST_MS : SLOW_MS;
    return !this.fetchedAt.has(sid) || this.now() - this.fetchedAt.get(sid) >= every;
  }

  /** Posts the state when it changed: the open chat's tasks (from the last read) and the overview of every chat with work. */
  emit(open) {
    const overview = {};
    for (const [sid, s] of this.summaries) if (s.running || s.pending || s.failed) overview[sid] = s;
    const res = this.openRes && this.openRes.sid === open ? this.openRes.res : null;
    const key = JSON.stringify([open, res?.tasks ?? null, overview]);
    if (key === this.lastSent) return;
    if (!res && !Object.keys(overview).length && !this.lastSent) return;     // nothing to show, nothing shown before
    this.lastSent = key;
    const msg = { type: "tasks", sid: open, overview };
    if (res) { msg.now = res.now; msg.tasks = res.tasks; }
    this.d.post(msg);
  }

  async cycle() {
    const client = this.d.getClient();
    if (!client || !this.d.isActive()) return;
    const open = this.d.getSid();
    const order = [open, ...this.d.getSids().filter((s) => s !== open)].filter((s) => s && !this.dead.has(s));
    for (const sid of order) {
      if (!this.running) return;
      if (!this.due(sid)) continue;
      try {
        const res = await client.tasks(sid, 20);
        this.fetchedAt.set(sid, this.now());
        this.summaries.set(sid, summarise(res));
        if (sid === open) {
          this.openRes = { sid, res };
          this.emit(open);                       // the open chat shows at once; the others follow
        }
      } catch (e) {
        this.fetchedAt.set(sid, this.now());
        if (e?.status === 404) this.dead.add(sid);
      }
      if (sid !== open) await new Promise((r) => this.setTimer(r, 60));   // one chat at a time, never a burst
    }
    this.emit(open);
  }
}

module.exports = { TaskWatcher, summarise, FAST_MS, SLOW_MS, RECENT_S };
