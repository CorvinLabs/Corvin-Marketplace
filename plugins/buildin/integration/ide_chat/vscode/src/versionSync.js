// When the extension arrives in a new version, CorvinOS is updated too. The extension does not update anything itself: it asks the
// console to run its own updater (update.sh / update.ps1: origin/main, verify, roll back on failure). Asked once per extension version.
"use strict";

const KEY_SYNCED = "corvinos.consoleSyncedForVersion";
const FIRST_DELAY_MS = 15_000;
const RETRY_MS = 5 * 60_000;
const MAX_ATTEMPTS = 24;

/** One attempt. "done": nothing more to do for this version. "retry": not decided yet (no console, offline, busy, update running). */
async function syncOnce({ version, globalState, client, isBusy, notify, log }) {
  if (globalState.get(KEY_SYNCED) === version) return "done";
  const done = async () => { await globalState.update(KEY_SYNCED, version); return "done"; };
  try {
    const setting = await client._request("GET", "/v1/console/settings/auto-update");
    if (setting?.enabled === false) { log(`CorvinOS is not updated with extension ${version}: auto-update is off`); return done(); }
    const check = await client._request("GET", "/v1/console/settings/update/check", undefined, { timeoutMs: 120_000 });
    if (check?.error) { log(`update check: ${check.error}`); return "retry"; }
    if (check?.running) return "retry";
    if (!check?.has_update) return done();
    if (isBusy()) return "retry";          // the updater restarts the console: a running answer would be cut off
    await client._request("POST", "/v1/console/settings/update/install", {});
    await done();                          // one start per version: a failed update is rolled back and must not loop
    notify(`The CorvinOS extension is now ${version}, so CorvinOS is being updated too. The console restarts when it is done.`);
    return "done";
  } catch (e) {
    log(`update with extension ${version}: ${e.message}`);
    return "retry";
  }
}

/** Runs `syncOnce` shortly after activation and again while it is undecided. Returns a disposable. */
function startVersionSync({ version, globalState, makeClient, isBusy, notify, log }) {
  let timer = null;
  let attempts = 0;
  let stopped = false;
  const attempt = async () => {
    if (stopped || globalState.get(KEY_SYNCED) === version) return;
    attempts += 1;
    let result = "retry";
    try {
      result = await syncOnce({ version, globalState, client: await makeClient(), isBusy, notify, log });
    } catch (e) {
      log(`update with extension ${version}: ${e.message}`);
    }
    if (result === "retry" && !stopped && attempts < MAX_ATTEMPTS) timer = setTimeout(attempt, RETRY_MS);
  };
  if (globalState.get(KEY_SYNCED) !== version) timer = setTimeout(attempt, FIRST_DELAY_MS);
  return { dispose: () => { stopped = true; clearTimeout(timer); } };
}

module.exports = { syncOnce, startVersionSync, KEY_SYNCED };
