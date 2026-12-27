// A new extension version updates CorvinOS (vscode/src/versionSync.js), against the real console of an installed system whose
// checkout is behind origin/main: the console's own updater downloads, rebuilds, restarts and verifies, and the sync follows it
// to its end. Run inside the container made by tests/fresh/run.sh (KEEP=1), after setting the checkout back.
//   node tests/fresh/update-in-fresh-system.mjs [--minutes 30]
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { syncOnce } = require(join(root, "vscode/src/versionSync.js"));
const { CorvinClient } = await import(pathToFileURL(join(root, "vscode/lib/corvin-client.mjs")).href);
const minutes = Number(process.argv.find((a, i) => process.argv[i - 1] === "--minutes") || 30);

const base = "http://127.0.0.1:8765";
const store = new Map();
const globalState = { get: (k) => store.get(k), update: async (k, v) => { store.set(k, v); } };
const events = [];
let fallbacks = 0;
const deadline = Date.now() + minutes * 60_000;
let result = "retry";
while (result !== "done" && Date.now() < deadline) {
  result = await syncOnce({
    version: "9.9.9", globalState, client: new CorvinClient({ baseUrl: base }), isBusy: () => false,
    notify: (m) => events.push(m), log: (l) => { events.push(l); console.error(l); },
    fallback: async () => { fallbacks++; return false; },
  });
  // the extension looks every 5 minutes; a minute here keeps "away for long" meaning minutes, not one restart
  if (result !== "done") await new Promise((r) => setTimeout(r, 60_000));
}
const client = new CorvinClient({ baseUrl: base });
const check = await client._request("GET", "/v1/console/settings/update/check", undefined, { timeoutMs: 120_000 });
const page = await fetch(`${base}/console/`).then((r) => r.status, () => 0);
const out = {
  ok: result === "done" && check.has_update === false && check.last_update?.status === "success" && page === 200 && fallbacks === 0,
  result, hasUpdateLeft: check.has_update, lastUpdate: check.last_update?.status, failedPhase: check.last_update?.failed_phase,
  consoleStatus: page, fallbacks, events,
};
console.log(JSON.stringify(out, null, 1));
process.exit(out.ok ? 0 : 1);
