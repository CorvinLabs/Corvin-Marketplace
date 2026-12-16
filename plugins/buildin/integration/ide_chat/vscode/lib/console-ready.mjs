// Is the CorvinOS console REALLY there? A console that answers its health check has not shown that it serves its web interface:
//   - the gateway mounts the console through an opt-in import; when that import fails, /v1/console/* and /console/ are gone (404) while
//     the gateway's own /healthz still answers 200 (CLAUDE.md "A bare 404 on /console is a BACKEND import failure"),
//   - a console that booted without its built web UI answers /console/ with a 503 "build failed" page until it is restarted,
//   - a console in API-only (headless) mode answers /v1/console/healthz and serves no /console/ at all (404),
//   - a first install is still building the web UI while the API already answers.
// In all of them /v1/console/healthz is 200 (or the gateway's /healthz is), yet the page a person opens says "Not Found".
// So "ready" means: /v1/console/healthz is 200 AND GET /console/ is 200 text/html. Everything else says WHY, in one sentence, and what to do.
// CorvinClient.java (classifyConsole / probeConsole) makes the same decision and says the same sentences: tests/print-console-ready.mjs and
// jetbrains/test.sh diff the two byte for byte.

export const PROBE_TIMEOUT_MS = 2500;

const WHAT = "The console answers, but its web interface is not available.";
// What the Repair CorvinOS action does (the hosts offer it when the install folder holds a CorvinOS checkout: install.sh --repair /
// install.ps1 -Repair through the same install plan). The installers rebuild what is broken and restart a console that does not serve.
const REPAIR = "Press Repair CorvinOS: it runs the CorvinOS installer again in repair mode, which rebuilds what is broken (the web interface too) and restarts the console; your data is kept.";
/** The verdicts a repair run can fix (a timeout or another program on the port it cannot). */
export const REPAIRABLE = Object.freeze(["build_failed", "page_missing", "page_error", "not_mounted"]);

/** The installer's repair command, as a person types it in the CorvinOS folder. */
function repairCommand(platform) {
  return platform === "win32" ? "install.ps1 -Repair" : "sh install.sh --repair";
}

/** Where the console's own log is on this platform, as a sentence ("" when there is no one place to name). */
function logHint(platform) {
  if (platform === "linux") return " The journal says why: journalctl --user -u corvin-webui.";
  if (platform === "win32") return " Its error log says why: console-stderr.log in %TEMP%\\corvinos-install-<time> (when the installer started it).";
  return "";
}

/** The next step for a console that answers without its web interface, without the Repair action (platform-correct commands only). */
function manualNext(kind, platform) {
  const win = platform === "win32";
  switch (kind) {
    case "build_failed":
      return win
        ? `Run the CorvinOS installer again in repair mode (${repairCommand(platform)} in the CorvinOS folder), then press Retry.`
        : "Rebuild the web interface (scripts/console-deploy.sh in the CorvinOS folder), restart the console, then press Retry.";
    case "page_missing":
      return `Run the CorvinOS installer again in repair mode (${repairCommand(platform)} in the CorvinOS folder), or restart the console without API-only mode; then press Retry.`;
    case "page_error":
      return `Restart the console, then press Retry.${logHint(platform)}`;
    case "not_mounted":
      return platform === "linux"
        ? "Look for the reason: journalctl --user -u corvin-webui | grep 'failed to import'. Fix it, restart the console, then press Retry."
        : win
          ? "Look for \"failed to import\" in the console's error log (console-stderr.log in %TEMP%\\corvinos-install-<time> when the installer started it). Fix it, restart the console, then press Retry."
          : "Look for \"failed to import\" in the console's log. Fix it, restart the console, then press Retry.";
    default:
      return "";
  }
}

/**
 * Pure: the three answers a probe collected -> the verdict.
 * @param {{health:{status:number|null}, gateway?:{status:number|null}|null, page?:{status:number|null, contentType?:string}|null,
 *   platform?:string, repair?:boolean}} r
 *   status null = no answer (refused, timed out). `gateway` is the gateway's own /healthz, asked only when the console's health is not 200;
 *   `page` is GET /console/ (redirects followed), asked only when the console's health is 200. `platform` ("linux", "darwin", "win32")
 *   chooses the commands the next step names (never a .sh script or journalctl on Windows); `repair` = the host can offer Repair CorvinOS
 *   (its install folder holds a CorvinOS checkout).
 * @returns {{state:"ready"|"ui_unavailable"|"down", kind:string, status:number, reason:string, next:string, repair:boolean}}
 *   state: ready = health 200 and the page is HTML; ui_unavailable = something of CorvinOS answers but the web interface does not;
 *   down = nothing answers (or what answers is no CorvinOS console). repair = offer the Repair CorvinOS action for this verdict.
 */
export function classifyConsole({ health, gateway = null, page = null, platform = defaultPlatform(), repair = false } = {}) {
  const hs = Number.isInteger(health?.status) ? health.status : null;
  const v = (state, kind, status, reason, next) => {
    if (state !== "ui_unavailable" || !REPAIRABLE.includes(kind)) return { state, kind, status, reason, next, repair: false };
    const manual = manualNext(kind, platform);
    if (!repair) return { state, kind, status, reason, next: manual, repair: false };
    // build_failed / page_missing: the manual step IS a repair run; the others keep the manual step as the fallback
    const after = kind === "page_missing" ? " A console started in API-only mode needs a restart without it instead."
      : kind === "build_failed" ? "" : ` If it stays this way: ${manual}`;
    return { state, kind, status, reason, next: REPAIR + after, repair: true };
  };
  if (hs === 200) {
    const ps = Number.isInteger(page?.status) ? page.status : null;
    const type = String(page?.contentType ?? "").toLowerCase();
    if (ps === 200 && /^text\/html(?:[;\s]|$)/.test(type)) return v("ready", "ready", 200, "", "");
    if (ps === null) return v("ui_unavailable", "page_unreachable", 0, `${WHAT} The page /console/ did not answer in time.`, "Press Retry. If it stays this way, restart the console.");
    if (ps === 200) return v("ui_unavailable", "page_wrong_type", 200, `${WHAT} /console/ answered, but not with a web page (${type ? type.split(";")[0] : "no content type"}).`, "Another program may be using this address. Check the console address in the settings, then press Retry.");
    if (ps === 503) return v("ui_unavailable", "build_failed", 503, `${WHAT} The console started without its built web interface (HTTP 503, "build failed").`);
    if (ps === 404) return v("ui_unavailable", "page_missing", 404, `${WHAT} /console/ answered "Not Found" (HTTP 404): its web interface files are missing (an uninstall or a cleanup removed them while the console ran), the console runs in API-only mode, or its web interface is not mounted.`);
    return v("ui_unavailable", "page_error", ps, `${WHAT} /console/ answered HTTP ${ps}.`);
  }
  const gs = Number.isInteger(gateway?.status) ? gateway.status : null;
  if (hs !== null && gs === 200) {
    return v("ui_unavailable", "not_mounted", hs, `The CorvinOS gateway answers, but the console is not loaded (the console's own health check answered HTTP ${hs}). A console that failed to import is left out of the gateway.`);
  }
  return v("down", hs === null ? "unreachable" : "not_a_console", hs ?? 0, "", "");
}

function defaultPlatform() {
  return typeof process !== "undefined" && process && process.platform ? process.platform : "linux";
}

async function ask(fetchImpl, url, { follow = false, ms = PROBE_TIMEOUT_MS } = {}) {
  try {
    const r = await fetchImpl(url, { redirect: follow ? "follow" : "manual", signal: AbortSignal.timeout(ms) });
    const contentType = r.headers?.get?.("content-type") ?? "";
    try { await r.arrayBuffer?.(); } catch { /* the body is not needed */ }
    return { status: r.status, contentType };
  } catch {
    return { status: null, contentType: "" };
  }
}

/**
 * Asks the console. `base` is a checked base URL (no trailing slash); `platform` and `repair` go to classifyConsole. Real requests: /v1/console/healthz, then (answered 200) /console/,
 * or (not 200) the gateway's /healthz.
 */
export async function probeConsole(base, { fetchImpl = globalThis.fetch, timeoutMs = PROBE_TIMEOUT_MS, platform = defaultPlatform(), repair = false } = {}) {
  const b = String(base).replace(/\/+$/, "");
  const health = await ask(fetchImpl, `${b}/v1/console/healthz`, { ms: timeoutMs });
  if (health.status === 200) {
    const page = await ask(fetchImpl, `${b}/console/`, { follow: true, ms: timeoutMs });
    return classifyConsole({ health, page, platform, repair });
  }
  if (health.status === null) return classifyConsole({ health, platform, repair });
  const gateway = await ask(fetchImpl, `${b}/healthz`, { ms: timeoutMs });
  return classifyConsole({ health, gateway, platform, repair });
}

/** The state the host sends to the chat view (state.consoleUi): facts and sentences, nothing else. `null` = not asked yet. */
export function consoleUiFacts(v) {
  if (!v) return null;
  return { state: v.state, kind: v.kind, status: v.status, reason: v.reason, next: v.next, repair: !!v.repair };
}
