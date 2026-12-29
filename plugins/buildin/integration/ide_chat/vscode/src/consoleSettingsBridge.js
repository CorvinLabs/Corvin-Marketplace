"use strict";
// The read/write bridge behind the "Console", "Secrets" and "Connectors" pages of the Settings window (operator 2026-12-22: these
// used to be Windows-list entries that just opened a live console panel - now their values are read and written here, through the
// same REST routes the console's own React pages call, so nothing duplicates the tenant's state and a plain `contributes.configuration`
// property never has to hold a secret.
//
//   - "console": corvinos.console.* mirrors GET/PUT /settings/auto-update, /settings/service-tier, /settings/delegation-budget.
//     These are plain flags/numbers (no secret), so they are real `contributes.configuration` properties (package.json) - this module
//     is only the sync: it pulls the live value into the local VS Code setting on open, and pushes a local edit back with PUT.
//   - "secrets": the BYOK API keys (ADR-0047). Never a `contributes.configuration` property - that would land the value, in clear
//     text, in settings.json with no encryption and no audit, defeating the vault it belongs in. The value lives only as long as
//     it takes to encrypt it (Node's own `crypto`, RSA-OAEP-SHA256, same algorithm the console's browser page uses) and forward the
//     ciphertext to POST /byok/secrets/{key} - this module never writes the plaintext anywhere.
//   - "connectors": enable + the non-secret "extra" fields are read/written as plain values; a connector's own api_key goes straight
//     to PUT /connectors/{cid} (the body the console's own page sends - the server stores it in its own vault, never this plugin).
const vscode = require("vscode");
const crypto = require("crypto");

const NS = "corvinos.";
const BUDGET_KEY_OF = {
  "console.delegationBudget.timeoutSeconds": "timeout_seconds", "console.delegationBudget.maxWorkerTurns": "max_worker_turns",
  "console.delegationBudget.maxLoops": "max_loops", "console.delegationBudget.maxWallTime": "max_wall_time",
  "console.delegationBudget.maxTotalWorkers": "max_total_workers", "console.delegationBudget.maxDepth": "max_depth",
};
const KNOWN_BYOK_KEYS = ["anthropic_api_key", "openai_api_key", "stt_openai_api_key", "stt_local_whisper_api_key", "openrouter_api_key", "ollama_api_key"];

const cfg = () => vscode.workspace.getConfiguration();

class ConsoleSettingsBridge {
  /** getClient(): CorvinClient|null - same accessor every other bridge in this extension uses. */
  constructor({ getClient, log = () => {} } = {}) {
    this.getClient = getClient;
    this.log = log;
    this._pubkeyPem = null;
    this._pubkeyClient = null;   // the CorvinClient instance _pubkeyPem was fetched for - a new one (reconnect, a different consoleUrl) must refetch
    // The value refresh() itself last wrote per key (not a blanket "is refresh running" flag) - onConfigChanged tells its OWN
    // echo apart from a genuine concurrent edit by comparing against this, so an edit made WHILE refresh()'s several awaited
    // cfg().update() calls are still in flight is never silently dropped (only a value refresh() itself just set is skipped).
    this._lastRefreshed = new Map();
    this._pendingAffects = null;   // merged (OR) onDidChangeConfigurationEvent-likes since the last debounce fired
    this._debounceTimer = null;
    this._sub = vscode.workspace.onDidChangeConfiguration((e) => this.onConfigChanged(e));
  }

  dispose() { this._sub.dispose(); clearTimeout(this._debounceTimer); }

  /**
   * Debounced (400ms): two rapid edits of the same key (e.g. clicking a number spinner twice) used to fire two concurrent PUTs
   * whose responses could land out of order, so `_lastRefreshed`'s baseline could end up tracking the OLDER of the two values
   * even though the tenant actually stored the newer one. Collapsing them into one _applyChanges() call, reading cfg().get() at
   * the time it actually runs (always the latest value), means only the final value is ever sent or recorded as a baseline.
   */
  onConfigChanged(e) {
    const prev = this._pendingAffects;
    this._pendingAffects = { affectsConfiguration: (key) => e.affectsConfiguration(key) || (prev ? prev.affectsConfiguration(key) : false) };
    clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      const affects = this._pendingAffects;
      this._pendingAffects = null;
      this._applyChanges(affects).catch((err) => this.log(`console settings: ${err && err.message || err}`));
    }, 400);
  }

  /** Pull the live backend values into the local corvinos.console.* settings (so the Settings window and the native editor read the tenant's real state). */
  async refresh() {
    const client = this.getClient && this.getClient();
    if (!client) return;
    const [auto, tier, budget] = await Promise.all([
      client._request("GET", "/v1/console/settings/auto-update").catch(() => null),
      client._request("GET", "/v1/console/settings/service-tier").catch(() => null),
      client._request("GET", "/v1/console/settings/delegation-budget").catch(() => null),
    ]);
    const target = vscode.ConfigurationTarget.Global;
    const set = async (shortKey, value) => { this._lastRefreshed.set(shortKey, value); await cfg().update(NS + shortKey, value, target); };
    if (auto && typeof auto.enabled === "boolean") await set("console.autoUpdate", auto.enabled);
    if (tier && typeof tier.always_on === "boolean") await set("console.alwaysOnService", tier.always_on);
    if (budget && budget.values) {
      for (const [longKey, shortKey] of Object.entries(BUDGET_KEY_OF)) {
        if (shortKey in budget.values) await set(longKey, budget.values[shortKey]);
      }
    }
  }

  /** A local edit of corvinos.console.* (native Settings editor, or the Settings window) - push it to the backend. Any key whose
   * CURRENT value still matches what refresh() itself last set is its own echo, not an edit, and is left alone. */
  async _applyChanges(e) {
    const client = this.getClient && this.getClient();
    if (!client) return;
    const isEcho = (shortKey) => this._lastRefreshed.has(shortKey) && this._lastRefreshed.get(shortKey) === cfg().get(NS + shortKey);
    // A rejected or only-partially-applied PUT must not leave the local setting claiming a state the tenant never reached -
    // every branch below that can fail calls this.refresh() to pull the real, current value back in (never just drops the PUT).
    if (e.affectsConfiguration(NS + "console.autoUpdate") && !isEcho("console.autoUpdate")) {
      const val = !!cfg().get(NS + "console.autoUpdate");
      await client._request("PUT", "/v1/console/settings/auto-update", { enabled: val })
        .catch((err) => { this.log(`auto-update: ${err.message}`); vscode.window.showErrorMessage(`CorvinOS: could not save auto-update (${err.message}).`); return null; })
        .then((r) => (r ? this._lastRefreshed.set("console.autoUpdate", val) : this.refresh()));
    }
    if (e.affectsConfiguration(NS + "console.alwaysOnService") && !isEcho("console.alwaysOnService")) {
      const val = !!cfg().get(NS + "console.alwaysOnService");
      const r = await client._request("PUT", "/v1/console/settings/service-tier", { enabled: val })
        .catch((err) => { this.log(`service-tier: ${err.message}`); vscode.window.showErrorMessage(`CorvinOS: could not save the always-on service (${err.message}).`); return null; });
      if (!r) await this.refresh();
      else if (r.applied === false) {
        if (r.manual_command) vscode.window.showInformationMessage(`CorvinOS: run this yourself to finish - ${r.manual_command}`);
        await this.refresh();   // not actually applied yet - the setting must read back the real (unchanged) state, not the wish
      } else {
        // actually applied - THIS value (not refresh()'s) is now the known-good baseline, so flipping it back later isn't mistaken for an echo
        this._lastRefreshed.set("console.alwaysOnService", val);
      }
    }
    const changedBudget = Object.keys(BUDGET_KEY_OF).filter((k) => e.affectsConfiguration(NS + k) && !isEcho(k));
    if (changedBudget.length) {
      const body = {};
      for (const k of changedBudget) body[BUDGET_KEY_OF[k]] = cfg().get(NS + k);
      // A value outside its [min, max] (the type="number" input has no enforced range) is rejected with an HTTP 400 - a thrown
      // CorvinError, never a 200 body with an `errors` array - so the failure must be surfaced here, not read off a response.
      await client._request("PUT", "/v1/console/settings/delegation-budget", body)
        .catch((err) => {
          this.log(`delegation-budget: ${err.message}`);
          vscode.window.showErrorMessage(`CorvinOS delegation budget: ${err.message} - the value you set was not saved to your tenant.`);
          return null;
        })
        .then((r) => { if (r) for (const k of changedBudget) this._lastRefreshed.set(k, cfg().get(NS + k)); else return this.refresh(); });
    }
  }

  // ---- secrets (BYOK, ADR-0047) --------------------------------------------------------------------------------------------------

  /** Presence only - never a value (the route itself never returns one). */
  async listSecrets() {
    const client = this.getClient && this.getClient();
    if (!client) return { keys: KNOWN_BYOK_KEYS.map((k) => ({ key_name: k, present: false })), reachable: false };
    try {
      const r = await client._request("GET", "/v1/console/byok/secrets");
      return { keys: r.keys || [], reachable: true };
    } catch (e) {
      this.log(`byok list: ${e.message}`);
      return { keys: KNOWN_BYOK_KEYS.map((k) => ({ key_name: k, present: false })), reachable: false };
    }
  }

  /** `getClient()` returns a NEW CorvinClient after every reconnect (a changed consoleUrl, the console restarting) - caching the
   * PEM across that would encrypt a later secret with a stale instance's key, which the new instance's vault cannot decrypt. */
  async _pubkey(client) {
    if (this._pubkeyPem && this._pubkeyClient === client) return this._pubkeyPem;
    const r = await client._request("GET", "/v1/console/byok/pubkey");
    this._pubkeyPem = r.pubkey_pem;
    this._pubkeyClient = client;
    return this._pubkeyPem;
  }

  /** Encrypts `value` with the instance's own RSA public key (RSA-OAEP-SHA256, same as the console's browser page) and forwards only
   * the ciphertext - the plaintext never touches a setting, the filesystem, or this module's own state once this call returns. */
  async setSecret(keyName, value) {
    const client = this.getClient && this.getClient();
    if (!client) throw new Error("not connected to a console");
    const pem = await this._pubkey(client);
    const ciphertext = crypto.publicEncrypt(
      { key: pem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      Buffer.from(value, "utf8"),
    ).toString("base64");
    return client._request("POST", `/v1/console/byok/secrets/${encodeURIComponent(keyName)}`, { ciphertext, algorithm: "RSA-OAEP-SHA256" });
  }

  /** DELETE /byok/secrets/{key} is re-auth-gated (deps.verify_reauth): it refuses an absent/empty token and compares it, in constant
   * time, against the session's OWN sid_fingerprint - the same possession proof the console's browser page reads from its own
   * `/auth/whoami` before every delete (web-next/src/lib/reauth.ts). `client.login()` already fetched it once but never kept it
   * (only csrf/tenant survive on the client object), so this asks whoami again, fresh, right before the delete it gates. */
  async deleteSecret(keyName) {
    const client = this.getClient && this.getClient();
    if (!client) throw new Error("not connected to a console");
    const who = await client._request("GET", "/v1/console/auth/whoami");
    // WhoamiResponse's field is named "fingerprint" (auth_routes.py) - it is the same value deps.verify_reauth compares against
    // the session record's own sid_fingerprint, just under the API's own name.
    const reAuthToken = typeof who?.fingerprint === "string" ? who.fingerprint : null;
    if (!reAuthToken) throw new Error("could not re-authenticate this session");
    return client._request("DELETE", `/v1/console/byok/secrets/${encodeURIComponent(keyName)}`, { re_auth_token: reAuthToken });
  }

  // ---- quality gates (read-only - a dashboard, nothing here is ever set) --------------------------------------------------------

  /** Each gate's CURRENT pass/warn/fail counts (the backend's status response also carries last_24h/last_7d windows - not
   * surfaced here, this page shows only current) plus its open failures (scope=current: the newest verdict per artifact that
   * is fail/warn, however old - not "today's", despite how that might read; the backend's own `hours` window is for
   * scope=window, which this page does not use). Nothing to write back, so no update*() method exists for this page (unlike
   * console/secrets/connectors above, which all have one). */
  async getQuality() {
    const client = this.getClient && this.getClient();
    if (!client) return { gates: {}, gatesTotal: 0, eventsTotal: 0, failures: [], reachable: false };
    try {
      const [status, failures] = await Promise.all([
        client._request("GET", "/v1/console/api/quality/gates/status"),
        client._request("GET", "/v1/console/api/quality/gates/failures?scope=current&limit=20").catch(() => ({ failures: [] })),
      ]);
      return { gates: status.summary || {}, gatesTotal: status.gates_total || 0, eventsTotal: status.events_total || 0, failures: failures.failures || [], reachable: true };
    } catch (e) {
      this.log(`quality: ${e.message}`);
      return { gates: {}, gatesTotal: 0, eventsTotal: 0, failures: [], reachable: false };
    }
  }

  // ---- AI Quality Settings (LDD layers + Quality Gate & Disciplines - the former "Quality" Windows-list entry that carried the
  // master/presets/12-layer "AI Quality Settings" console page, not to be confused with the read-only gates dashboard above,
  // which kept the plain "quality" id; operator 2026-12-22: "dieses fenster für Quaility soll in settings integriert werden
  // und aus dem menü raus") -----------------------------------------------------------------------------------------------------

  /** Both halves of the console's `ldd.tsx` page in one round trip: GET /ldd (master/presets/12 layers) and GET /quality-layers
   * (its own master + a handful of quality disciplines). Two independent backends (`ldd.py` / `quality_layers.py`), each reachable
   * on its own, so one being down must not blank out the other. */
  async getLddQuality() {
    const client = this.getClient && this.getClient();
    const empty = { reachable: false, masterEnabled: false, presets: [], layers: [], qualityReachable: false, qualityGloballyEnabled: false, qualityLayers: [] };
    if (!client) return empty;
    const [ldd, quality] = await Promise.all([
      client._request("GET", "/v1/console/ldd").catch((e) => { this.log(`ldd: ${e.message}`); return null; }),
      client._request("GET", "/v1/console/quality-layers").catch((e) => { this.log(`quality-layers: ${e.message}`); return null; }),
    ]);
    return {
      reachable: !!ldd,
      masterEnabled: ldd ? !!ldd.master_enabled : false,
      presets: ldd ? (ldd.presets || []) : [],
      layers: ldd ? (ldd.layers || []) : [],
      autoOptinActive: ldd ? !!ldd.auto_optin_active : false,
      qualityReachable: !!quality,
      qualityGloballyEnabled: quality ? !!quality.globally_enabled : false,
      qualityLayers: quality ? (quality.layers || []) : [],
    };
  }

  async setLddMaster(enabled) {
    const client = this.getClient && this.getClient();
    if (!client) throw new Error("not connected to a console");
    return client._request("PUT", "/v1/console/ldd/master", { enabled: !!enabled });
  }

  async setLddLayer(layer, enabled) {
    const client = this.getClient && this.getClient();
    if (!client) throw new Error("not connected to a console");
    return client._request("PUT", `/v1/console/ldd/layers/${encodeURIComponent(layer)}`, { enabled: !!enabled });
  }

  async applyLddPreset(name) {
    const client = this.getClient && this.getClient();
    if (!client) throw new Error("not connected to a console");
    return client._request("POST", `/v1/console/ldd/presets/${encodeURIComponent(name)}`, {});
  }

  async setQualityLayerMaster(enabled) {
    const client = this.getClient && this.getClient();
    if (!client) throw new Error("not connected to a console");
    return client._request("PUT", "/v1/console/quality-layers/master", { enabled: !!enabled });
  }

  async setQualityLayer(layer, enabled) {
    const client = this.getClient && this.getClient();
    if (!client) throw new Error("not connected to a console");
    return client._request("PUT", `/v1/console/quality-layers/layers/${encodeURIComponent(layer)}`, { enabled: !!enabled });
  }

  // ---- connectors (ADR-0039 Phase 8) ---------------------------------------------------------------------------------------------

  async listConnectors() {
    const client = this.getClient && this.getClient();
    if (!client) return { connectors: [], reachable: false };
    try {
      const r = await client._request("GET", "/v1/console/connectors");
      return { connectors: r.connectors || [], reachable: true };
    } catch (e) {
      this.log(`connectors list: ${e.message}`);
      return { connectors: [], reachable: false };
    }
  }

  /** `apiKey`: only forwarded in this one PUT body (the same thing the console's own page sends) - never read back, never stored here. */
  async updateConnector(cid, { enabled, apiKey, extra } = {}) {
    const client = this.getClient && this.getClient();
    if (!client) throw new Error("not connected to a console");
    const body = { enabled: enabled !== false, extra: extra || {} };
    if (apiKey) body.api_key = apiKey;
    return client._request("PUT", `/v1/console/connectors/${encodeURIComponent(cid)}`, body);
  }
}

module.exports = { ConsoleSettingsBridge, KNOWN_BYOK_KEYS };
