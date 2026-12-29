// The extension keeps itself current: VS Code's own auto-update can be off, is slow to look, and never touches a
// package that was installed from a file. So the extension asks the Marketplace itself, lets VS Code install the newer
// version in the background and then switches over (restart of the extension host) when nothing runs here and nobody has looked at the window for a while.
// The new version then updates CorvinOS (versionSync.js).
"use strict";
const https = require("https");

const EXTENSION_ID = "corvinos.corvinos-chat";
const FIRST_DELAY_MS = 20_000;
const EVERY_MS = 60 * 60_000;
const SWITCH_POLL_MS = 30_000;
/** A restart also restarts every other extension: without asking only when the window has not been looked at for this long. */
const AWAY_MS = 10 * 60_000;

/** -1, 0, 1 for two "x.y.z" versions; anything unreadable counts as 0.0.0. */
function compareVersions(a, b) {
  const parts = (v) => String(v || "").split(".").slice(0, 3).map((n) => parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  return 0;
}

/** The newest version the Marketplace offers ("" when it cannot be asked). */
function marketplaceVersion({ id = EXTENSION_ID, request = https.request } = {}) {
  const body = JSON.stringify({ filters: [{ criteria: [{ filterType: 7, value: id }] }], flags: 0x1 | 0x10 });
  return new Promise((resolve) => {
    const req = request("https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery", {
      method: "POST", timeout: 20_000,
      headers: { "Content-Type": "application/json", Accept: "application/json;api-version=3.0-preview.1", "Content-Length": Buffer.byteLength(body) },
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => { text += d; if (text.length > 2_000_000) req.destroy(); });
      res.on("error", () => resolve(""));
      res.on("end", () => {
        try {
          const versions = JSON.parse(text).results[0].extensions[0].versions;
          // a pre-release is not an update for someone on the release
          const release = versions.find((v) => !(v.properties || []).some((p) => p.key === "Microsoft.VisualStudio.Code.PreRelease" && p.value === "true"));
          resolve(String(release?.version || ""));
        } catch { resolve(""); }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(""));
    req.on("close", () => resolve(""));
    req.end(body);
  });
}

/**
 * `host` carries the facts and actions: enabled(), installedVersion, latestVersion(), install(version), busy() (a turn,
 * an install, a recording, a debug session), focused(), restart(), offer(version) -> Promise<boolean>, log(line).
 */
class SelfUpdater {
  constructor(host) {
    this.host = host;
    this.installed = "";          // installed and waiting for the switch
    this.offered = "";
    this.awaySince = 0;
    this.now = host.now || Date.now;
    this.timers = [];
    this.stopped = false;
  }

  /** One look at the Marketplace, and the install when it has something newer. */
  async check() {
    const h = this.host;
    if (!h.enabled()) return "disabled";
    const latest = await h.latestVersion();
    if (!latest) return "unknown";
    if (compareVersions(latest, this.installed || h.installedVersion) <= 0) return this.installed ? "waiting" : "current";
    try {
      await h.install(latest);
    } catch (e) {
      h.log(`extension update ${latest}: ${e.message}`);
      return "failed";
    }
    // the editor's own gallery may hold an older version than the Marketplace: restarting for it would never end
    if (h.onDisk && !h.onDisk(latest)) { h.log(`extension update ${latest}: this editor did not install it`); return "failed"; }
    this.installed = latest;
    return "installed";
  }

  /** Switches to the installed version when nothing would be interrupted. */
  async trySwitch() {
    const h = this.host;
    this.awaySince = h.focused() ? 0 : this.awaySince || this.now();
    if (!this.installed || !h.enabled()) return false;
    if (h.busy()) return false;
    if (!h.focused()) {
      if (this.now() - this.awaySince < AWAY_MS) return false;
      h.restart();                                            // nobody has been looking for a while
      return true;
    }
    if (this.offered === this.installed) return false;        // asked once: the switch comes when the window loses focus
    this.offered = this.installed;
    const yes = await h.offer(this.installed);
    if (yes && !h.busy()) { h.restart(); return true; }
    return false;
  }

  async tick() {
    await this.check();
    await this.trySwitch();
  }

  start() {
    const later = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); this.timers.push(t); };
    const every = (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); this.timers.push(t); };
    const safe = (fn) => () => { if (!this.stopped) fn().catch((e) => this.host.log(`extension update: ${e.message}`)); };
    later(safe(() => this.tick()), FIRST_DELAY_MS);
    every(safe(() => this.tick()), EVERY_MS);
    every(safe(() => this.trySwitch()), SWITCH_POLL_MS);
    return { dispose: () => this.dispose() };
  }

  dispose() {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }
}

module.exports = { SelfUpdater, marketplaceVersion, compareVersions, EXTENSION_ID, AWAY_MS };
