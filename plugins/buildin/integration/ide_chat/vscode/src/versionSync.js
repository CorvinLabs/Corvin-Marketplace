// When the extension arrives in a new version, CorvinOS is updated too. The extension does not update anything itself: it asks the
// console to run its own updater (update.sh / update.ps1: origin/main, verify, roll back on failure), started once per extension
// version and followed to its end. When it fails, or the console stays away afterwards, `fallback` (Claude Code) takes over.
"use strict";

const KEY_SYNCED = "corvinos.consoleSyncedForVersion";
const FIRST_DELAY_MS = 15_000;
const RETRY_MS = 5 * 60_000;
const MAX_ATTEMPTS = 24;
const KEY_STARTED = "corvinos.consoleUpdateStarted";
/** So many looks without an answering console after the updater started: it did not come back. */
const AWAY_LIMIT = 4;

/** One attempt. "done": nothing more to do for this version. "retry": not decided yet (no console, offline, busy, update running). */
async function syncOnce({ version, globalState, client, isBusy, notify, log, fallback }) {
  if (globalState.get(KEY_SYNCED) === version) return "done";
  const done = async () => {
    await globalState.update(KEY_SYNCED, version);
    await globalState.update(KEY_STARTED, undefined);
    return "done";
  };
  const started = globalState.get(KEY_STARTED);
  const following = started?.version === version;
  // Claude Code takes over once; when it cannot run now (not signed in, already running) the version stays open.
  const takeOver = async () => ((await fallback?.()) === true ? done() : "retry");
  try {
    const setting = await client._request("GET", "/v1/console/settings/auto-update");
    if (setting?.enabled === false) { log(`CorvinOS is not updated with extension ${version}: auto-update is off`); return done(); }
    const check = await client._request("GET", "/v1/console/settings/update/check", undefined, { timeoutMs: 120_000 });
    const status = check?.last_update?.status;
    const bad = following && !check?.running && (status === "failed" || status === "interrupted");
    // A console that restarted in the middle of the run can report it as cut off before the updater has written its
    // verdict: a failure counts when the next look says the same.
    if (following) await globalState.update(KEY_STARTED, { version, away: 0, failed: bad });
    if (check?.running || status === "running") return "retry";
    if (bad) {
      log(`the update with extension ${version} ${status}${check.last_update.failed_phase ? ` (${check.last_update.failed_phase})` : ""}`);
      return started.failed ? takeOver() : "retry";
    }
    if (check?.error) { log(`update check: ${check.error}`); return "retry"; }
    if (following || !check?.has_update) return done();
    if (isBusy()) return "retry";          // the updater restarts the console: a running answer would be cut off
    await client._request("POST", "/v1/console/settings/update/install", {});
    await globalState.update(KEY_STARTED, { version, away: 0 });   // one start per version: a rolled-back update must not loop
    notify(`The CorvinOS extension is now ${version}, so CorvinOS is being updated too. The console restarts when it is done.`);
    return "retry";
  } catch (e) {
    log(`update with extension ${version}: ${e.message}`);
    if (following) {
      const away = (started.away || 0) + 1;
      await globalState.update(KEY_STARTED, { ...started, version, away });
      if (away >= AWAY_LIMIT) return takeOver();
    }
    return "retry";
  }
}

/** Runs `syncOnce` shortly after activation and again while it is undecided. Returns a disposable. */
function startVersionSync({ version, globalState, makeClient, isBusy, notify, log, fallback }) {
  let timer = null;
  let attempts = 0;
  let stopped = false;
  const attempt = async () => {
    if (stopped || globalState.get(KEY_SYNCED) === version) return;
    attempts += 1;
    let result = "retry";
    try {
      result = await syncOnce({ version, globalState, client: await makeClient(), isBusy, notify, log, fallback });
    } catch (e) {
      log(`update with extension ${version}: ${e.message}`);
    }
    if (result === "retry" && !stopped && attempts < MAX_ATTEMPTS) timer = setTimeout(attempt, RETRY_MS);
  };
  if (globalState.get(KEY_SYNCED) !== version) timer = setTimeout(attempt, FIRST_DELAY_MS);
  return { dispose: () => { stopped = true; clearTimeout(timer); } };
}

module.exports = { syncOnce, startVersionSync, KEY_SYNCED, KEY_STARTED, AWAY_LIMIT };
