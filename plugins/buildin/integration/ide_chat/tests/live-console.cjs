// Which console a LIVE test may talk to (review 2026-12-16 round 8). The live tests create and delete chats, and a console keeps at most 50
// chats - creating one more deletes the oldest. So a live test never picks a console on its own: it runs only when CORVIN_URL names one
// explicitly, and it refuses port 8765 - in every host form and with any path - (the operator's own console) unless CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 says that is intended.
"use strict";

const OPT_IN = "CORVIN_E2E_ALLOW_LIVE_CONSOLE";
const LIVE_PORT = "8765";

/** {base, skip, refused}: base is the console to use (null when none), skip a reason to skip, refused a reason to FAIL. */
function liveConsoleTarget(env = process.env) {
  const raw = (env.CORVIN_URL || "").trim();
  if (!raw) return { base: null, skip: "set CORVIN_URL to a sandbox console to run (a live test never defaults to a console)", refused: null };
  let u;
  try { u = new URL(raw); } catch { return { base: null, skip: null, refused: `CORVIN_URL is not a URL: ${raw}` }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { base: null, skip: null, refused: `CORVIN_URL is not http(s): ${raw}` };
  const port = u.port || (u.protocol === "https:" ? "443" : "80");
  if (port === LIVE_PORT && env[OPT_IN] !== "1") {
    return { base: null, skip: null, refused: `refused: CORVIN_URL ${raw} is on port ${LIVE_PORT}, the operator's own console - a test chat there can delete a real one. Use a sandbox console, or set ${OPT_IN}=1 if this really is a test console.` };
  }
  // the console's origin: a path in CORVIN_URL (".../console/") never changes which console it is, nor the requests the tests make
  return { base: u.origin, skip: null, refused: null };
}

module.exports = { liveConsoleTarget, OPT_IN, LIVE_PORT };
