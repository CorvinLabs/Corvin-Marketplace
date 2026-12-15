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

/**
 * Pure: the three answers a probe collected -> the verdict.
 * @param {{health:{status:number|null}, gateway?:{status:number|null}|null, page?:{status:number|null, contentType?:string}|null}} r
 *   status null = no answer (refused, timed out). `gateway` is the gateway's own /healthz, asked only when the console's health is not 200;
 *   `page` is GET /console/ (redirects followed), asked only when the console's health is 200.
 * @returns {{state:"ready"|"ui_unavailable"|"down", kind:string, status:number, reason:string, next:string}}
 *   state: ready = health 200 and the page is HTML; ui_unavailable = something of CorvinOS answers but the web interface does not;
 *   down = nothing answers (or what answers is no CorvinOS console).
 */
export function classifyConsole({ health, gateway = null, page = null } = {}) {
  const hs = Number.isInteger(health?.status) ? health.status : null;
  const v = (state, kind, status, reason, next) => ({ state, kind, status, reason, next });
  if (hs === 200) {
    const ps = Number.isInteger(page?.status) ? page.status : null;
    const type = String(page?.contentType ?? "").toLowerCase();
    if (ps === 200 && /^text\/html(?:[;\s]|$)/.test(type)) return v("ready", "ready", 200, "", "");
    if (ps === null) return v("ui_unavailable", "page_unreachable", 0, `${WHAT} The page /console/ did not answer in time.`, "Press Retry. If it stays this way, restart the console.");
    if (ps === 200) return v("ui_unavailable", "page_wrong_type", 200, `${WHAT} /console/ answered, but not with a web page (${type ? type.split(";")[0] : "no content type"}).`, "Another program may be using this address. Check the console address in the settings, then press Retry.");
    if (ps === 503) return v("ui_unavailable", "build_failed", 503, `${WHAT} The console started without its built web interface (HTTP 503, "build failed").`, "Rebuild the web interface (scripts/console-deploy.sh in the CorvinOS folder), restart the console, then press Retry.");
    if (ps === 404) return v("ui_unavailable", "page_missing", 404, `${WHAT} /console/ answered "Not Found" (HTTP 404): the console runs in API-only mode, or its web interface is not mounted.`, "Restart the console without API-only mode, then press Retry.");
    return v("ui_unavailable", "page_error", ps, `${WHAT} /console/ answered HTTP ${ps}.`, "Restart the console, then press Retry. The journal says why: journalctl --user -u corvin-webui.");
  }
  const gs = Number.isInteger(gateway?.status) ? gateway.status : null;
  if (hs !== null && gs === 200) {
    return v("ui_unavailable", "not_mounted", hs, `The CorvinOS gateway answers, but the console is not loaded (the console's own health check answered HTTP ${hs}). A console that failed to import is left out of the gateway.`,
      "Look for the reason: journalctl --user -u corvin-webui | grep 'failed to import'. Fix it, restart the console, then press Retry.");
  }
  return v("down", hs === null ? "unreachable" : "not_a_console", hs ?? 0, "", "");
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
 * Asks the console. `base` is a checked base URL (no trailing slash). Real requests: /v1/console/healthz, then (answered 200) /console/,
 * or (not 200) the gateway's /healthz.
 */
export async function probeConsole(base, { fetchImpl = globalThis.fetch, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const b = String(base).replace(/\/+$/, "");
  const health = await ask(fetchImpl, `${b}/v1/console/healthz`, { ms: timeoutMs });
  if (health.status === 200) {
    const page = await ask(fetchImpl, `${b}/console/`, { follow: true, ms: timeoutMs });
    return classifyConsole({ health, page });
  }
  if (health.status === null) return classifyConsole({ health });
  const gateway = await ask(fetchImpl, `${b}/healthz`, { ms: timeoutMs });
  return classifyConsole({ health, gateway });
}

/** The state the host sends to the chat view (state.consoleUi): facts and sentences, nothing else. `null` = not asked yet. */
export function consoleUiFacts(v) {
  if (!v) return null;
  return { state: v.state, kind: v.kind, status: v.status, reason: v.reason, next: v.next };
}
