// Prints the install plans, the install confirmation, the end-of-install decisions and the Claude Code installer the shared client builds
// for a fixed list of cases, one JSON line per case:
//   <case>\t{"shell":...,"args":[...],"display":...,"resumes":...,"hasCheckout":...}   or   <case>\t{"error":"..."}
// The JetBrains plugin prints the same lines from Java (jetbrains/src/test/.../PrintPlans.java); jetbrains/test.sh diffs the two, so both
// IDEs are known to run byte-identical scripts and show the same texts. The real folders the "linux" cases look at are created here,
// under argv[2] (default /tmp/corvin-plan-parity); the "v-*" cases answer the file checks from a fixed table instead, so the Windows
// branches (checkout, interrupted download, foreign folder) are compared on any OS.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installPlan, installDialog, installEnded, startArgs, startFailedHint, portOf, installProgress } from "../shared/client/setup.mjs";
import { createRequire } from "node:module";

const root = process.argv[2] || "/tmp/corvin-plan-parity";
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const d = (name) => join(root, name);
const make = (name, files = [], dirs = []) => {
  mkdirSync(d(name), { recursive: true });
  for (const f of files) writeFileSync(join(d(name), f), "x");
  for (const x of dirs) mkdirSync(join(d(name), x), { recursive: true });
};
make("checkout", ["install.sh", "install.ps1", "pyproject.toml", ".corvin_repo"], [".git"]);
make("zip", ["install.sh", "install.ps1", "pyproject.toml", ".corvin_repo"]);
make("nomarker", ["install.sh", "install.ps1", "pyproject.toml"]);
make("partial", [], [".git"]);
make("empty");
make("occupied", ["notes.txt"]);

// [case name, directory ("" = a path that does not exist), platforms]
const dirs = [
  ["fresh", "fresh"],
  ["space", "with space"],
  ["umlaut", "Übersicht äöü"],
  ["apostrophe", "apos'trophe"],
  ["checkout", "checkout"],
  ["zip", "zip"],
  ["nomarker", "nomarker"],
  ["partial", "partial"],
  ["empty", "empty"],
  ["occupied", "occupied"],
  ["typographic", "‘quoted’"],
];

// A file table instead of the disk: [platform, root, separator].
const VIRTUAL = [["win32", "C:\\Users\\Jörg O'Brien\\parity", "\\"], ["linux", "/v/parity", "/"]];
const virtualProbe = (base, sep) => {
  const files = new Set();
  const add = (name, entries) => { files.add(base + sep + name); for (const e of entries) files.add(base + sep + name + sep + e); };
  add("checkout", ["install.ps1", "install.sh", "pyproject.toml", ".corvin_repo", ".git"]);
  add("nomarker", ["install.ps1", "install.sh", "pyproject.toml"]);
  add("zip", ["install.ps1", "install.sh", "pyproject.toml", ".corvin_repo"]);
  add("foreign", ["install.ps1", "install.sh", "pyproject.toml", ".git"]);
  add("partial", [".git"]);
  add("empty", []);
  add("occupied", ["notes.txt"]);
  return { exists: (p) => files.has(p), isEmptyDir: (p) => p === base + sep + "empty" };
};
const VCASES = ["fresh", "checkout", "zip", "nomarker", "foreign", "partial", "empty", "occupied"];

const lines = [];
const out = (name, o) => lines.push(`${name}\t${JSON.stringify(o)}`);
const add = (name, f) => {
  let o;
  try {
    const p = f();
    o = { shell: p.shell, args: p.args, display: p.display, resumes: p.resumes, hasCheckout: p.hasCheckout };
  } catch (e) {
    o = { error: e.message };
  }
  out(name, o);
};
for (const platform of ["linux", "win32"]) {
  for (const withClaudeCode of [false, true]) {
    for (const [name, sub] of dirs) {
      add(`${platform}/${withClaudeCode ? "claude" : "noclaude"}/${name}`, () => installPlan({ dir: d(sub), withClaudeCode, platform }));
    }
    add(`${platform}/${withClaudeCode ? "claude" : "noclaude"}/relative`, () => installPlan({ dir: "relative/dir", withClaudeCode, platform }));
  }
}
for (const [platform, base, sep] of VIRTUAL) {
  const probe = virtualProbe(base, sep);
  for (const withClaudeCode of [false, true]) {
    for (const port of [8765, 8799]) {
      for (const c of VCASES) {
        add(`v-${platform}/${withClaudeCode ? "claude" : "noclaude"}/${port}/${c}`, () => installPlan({ dir: base + sep + c, withClaudeCode, platform, port, probe }));
      }
    }
  }
  for (const claudeMissing of [false, true]) {
    for (const port of [8765, 8799]) {
      for (const place of ["terminal", "Run window"]) {
        for (const c of ["fresh", "checkout", "zip", "partial", "occupied"]) {
          const name = `dialog/${platform}/${claudeMissing ? "noclaude" : "claude"}/${port}/${place}/${c}`;
          try {
            out(name, installDialog({ dir: base + sep + c, platform, port, claudeMissing, place, probe }));
          } catch (e) {
            out(name, { error: e.message });
          }
        }
      }
    }
  }
}
for (const platform of ["linux", "win32"]) {
  for (const code of [0, 1, 2, 3, 4, 130, null]) {
    for (const place of ["terminal", "Run window"]) out(`ended/${platform}/${code}/${place}`, installEnded({ code, platform, place }));
  }
}
for (const url of ["http://127.0.0.1:8765", "http://127.0.0.1:8799", "http://localhost", "https://127.0.0.1", "not a url", " http://127.0.0.1:8799 ",
  "\thttp://localhost:8799/console/", "http://h_x:8799", "http://h:0", "http://h:99999", "http://h:-5", "http://h:65535", "http://h:1", "HTTPS://h",
  "http://[::1]:8800/", "http://u:p@h:8801", "ftp://h", "", "http://h:080", "http://h:8799x"]) {
  const port = portOf(url);
  out(`start/${url}`, { port, args: startArgs(port), failed: startFailedHint(1, port) });
}
// the onboarding view's Download step and the connection row's Claude Code version: the same answer in both hosts
for (const [platform, base, sep] of VIRTUAL) {
  const probe = virtualProbe(base, sep);
  for (const c of VCASES) out(`progress/${platform}/${c}`, { checkout: installProgress({ dir: base + sep + c, platform, probe }).checkout });
}
const { installCommand, versionOf } = createRequire(import.meta.url)("../vscode/src/claude.js");
for (const platform of ["linux", "win32"]) add(`claude-installer/${platform}`, () => installCommand(platform));
for (const v of ["2.1.3 (Claude Code)", "claude v1.0.44", "1.2.3-beta.1 (Claude Code)", "no version", "", "  10.20 \n"]) out(`claude-version/${JSON.stringify(v)}`, { version: versionOf(v) });
// review round 2: how a request that got no HTTP answer is classed, and the view's error kind for each code (Java builds the same cases
// from its own exception types in PrintPlans)
const { transportCode } = await import("../shared/client/corvin-client.mjs");
const { errorKindOf } = await import("../shared/client/setup.mjs");
const failed = (code) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
const TRANSPORT = {
  refused: failed("ECONNREFUSED"),
  "tls-version": failed("ERR_SSL_WRONG_VERSION_NUMBER"),
  "tls-handshake": failed("EPROTO"),
  "tls-cert": failed("DEPTH_ZERO_SELF_SIGNED_CERT"),
  "connect-timeout": failed("UND_ERR_CONNECT_TIMEOUT"),
  "request-timeout": Object.assign(new Error("timeout"), { name: "TimeoutError" }),
  // Node's happy-eyeballs: ::1 timed out first (the AggregateError's own code), 127.0.0.1 refused - Java reports a ConnectException
  "aggregate-timeout-refused": Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new AggregateError(
    [Object.assign(new Error("ETIMEDOUT"), { code: "ETIMEDOUT" }), Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" })], ""), { code: "ETIMEDOUT" }) }),
  "connect-etimedout": failed("ETIMEDOUT"),
  "headers-timeout": failed("UND_ERR_HEADERS_TIMEOUT"),
};
for (const [k, e] of Object.entries(TRANSPORT)) out(`transport/${k}`, { code: transportCode(e), kind: errorKindOf(transportCode(e)) });
for (const c of ["", "unreachable", "tls", "bad_url", "not_loopback", "timeout", "login_failed", "login_refused", "http_500", "bad_answer"]) out(`error-kind/${c}`, { kind: errorKindOf(c || null) });
for (const st of [0, 404, 502]) out(`error-kind-status/${st}`, { kind: errorKindOf(null, st) });
// 0.5.5: Repair CorvinOS (install.sh --repair / install.ps1 -Repair through the same plan), its confirmation, the end of a run whose console
// the boot tripwire refused (chain_replaced: only explained, never acted on), the uninstaller it names and where a host reads the run's output
const { uninstallCommand, installLogSources, chainRefused } = await import("../shared/client/setup.mjs");
for (const [platform, base, sep] of VIRTUAL) {
  const probe = virtualProbe(base, sep);
  for (const c of VCASES) {
    const name = `repair/v-${platform}/${c}`;
    try {
      const p = installPlan({ dir: base + sep + c, platform, port: 8799, probe, repair: true });
      out(name, { shell: p.shell, args: p.args, display: p.display, resumes: p.resumes, hasCheckout: p.hasCheckout, repair: p.repair });
    } catch (e) {
      out(name, { error: e.message });
    }
  }
  for (const place of ["terminal", "Run window"]) {
    for (const c of ["checkout", "fresh", "partial"]) {
      const name = `repair-dialog/${platform}/${place}/${c}`;
      try {
        out(name, installDialog({ dir: base + sep + c, platform, port: 8799, claudeMissing: true, place, probe, repair: true }));
      } catch (e) {
        out(name, { error: e.message });
      }
    }
  }
  const LOGS = ["", "The boot tripwire refused to start: the audit chain under CORVIN_HOME does", "TripwireError: audit_chain_intact: chain_replaced", "Address already in use"];
  for (const code of [0, 1, 2, 3, null]) {
    for (let i = 0; i < LOGS.length; i++) {
      for (const repair of [false, true]) {
        out(`ended-log/${platform}/${code}/${i}/${repair ? "repair" : "install"}`, installEnded({ code, platform, place: "terminal", log: LOGS[i], target: base + sep + "checkout", repair }));
      }
    }
  }
  out(`uninstall/${platform}`, { target: uninstallCommand({ target: base + sep + "checkout", platform }), none: uninstallCommand({ target: "", platform }) });
}
for (const log of ["", "chain_replaced", "x tail_truncated", "boot tripwire refused", "tripwire", "CHAIN_REPLACED"]) out(`chain-refused/${JSON.stringify(log)}`, { refused: chainRefused(log) });
const ENVS = [{}, { TEMP: "C:\\T" }, { TMP: "C:\\U" }, { CORVIN_INSTALL_LOG: "/x/log" }, { XDG_STATE_HOME: "/s" }];
for (const platform of ["linux", "win32"]) {
  ENVS.forEach((env, i) => {
    for (const home of ["/home/a", ""]) out(`log-sources/${platform}/${i}/${home || "nohome"}`, { sources: installLogSources({ platform, env, home }) });
  });
}
// readRunLog on real files: the newest matching log written since the run began (UTF-16 NULs dropped), a stale or foreign one never
{
  const { readRunLog } = await import("../shared/client/setup.mjs");
  const { utimesSync } = await import("node:fs");
  const logs = join(root, "logs");
  mkdirSync(logs, { recursive: true });
  const at = (name, text, sec) => { writeFileSync(join(logs, name), text); utimesSync(join(logs, name), sec, sec); };
  at("corvinos-setup-old.log", "chain_replaced (an older run)", 1_700_000_000);
  at("corvinos-setup-new.log", Buffer.from("R\u0000e\u0000a\u0000s\u0000o\u0000n\u0000: chain_replaced", "utf8"), 1_800_000_100);
  at("corvinos-setup-mid.log", "an earlier line of this run", 1_800_000_050);
  at("other.log", "TripwireError newest but foreign", 1_800_000_200);
  at("install.log", "install.sh output: tail_truncated", 1_800_000_000);
  const dirSrc = [{ dir: logs, prefix: "corvinos-setup-", suffix: ".log" }];
  out("run-log/dir-since-run", { log: readRunLog(dirSrc, 1_800_000_000_000) });
  out("run-log/dir-too-late", { log: readRunLog(dirSrc, 1_900_000_000_000) });
  out("run-log/file", { log: readRunLog([{ file: join(logs, "install.log") }], 1_800_000_000_000) });
  out("run-log/missing", { log: readRunLog([{ file: join(logs, "nope.log") }, { dir: join(root, "nodir"), prefix: "a", suffix: "b" }], 0) });
}
// 0.6.3, docs/ADR-0011: the automatic setup's decision (every combination of its facts), its card sentences, the per-user folder and
// the install-folder check it blocks on (the virtual table: Windows and Linux)
{
  const { autoSetupPlan, autoSetupHint, autoStateDir, installFolderProblem } = await import("../shared/client/setup.mjs");
  const NOW = 1_800_000_000_000;
  const STATES = [["none", {}], ["recent", { attempts: 2, lastAttemptAt: NOW - 59 * 60_000, lastError: "x" }], ["old", { attempts: 2, lastAttemptAt: NOW - 61 * 60_000, lastError: "x" }]];
  const B = [false, true];
  for (const enabled of B) for (const manual of B) for (const trusted of B) for (const remote of B) for (const consoleUp of B) for (const serve of B)
    for (const git of B) for (const folder of ["", "F"]) for (const lockHeld of B) for (const triedStart of B) for (const scheduledRetry of B) for (const [sname, state] of STATES) {
      const bits = [enabled, manual, trusted, remote, consoleUp, serve, git, !!folder, lockHeld, triedStart, scheduledRetry].map((b) => (b ? 1 : 0)).join("");
      out(`auto-plan/${bits}/${sname}`, autoSetupPlan({ enabled, manual, trusted, remote, consoleUp, serve: serve ? "/x/corvinos-serve" : null, git: git ? "/usr/bin/git" : null,
        folderProblem: folder, lockHeld, state, now: NOW, triedStart, scheduledRetry }));
    }
  const REASONS = ["untrusted-workspace", "remote-window", "attempt-in-progress", "no-lock", "backoff", "git-missing", "folder-refused", "running", "disabled", "not-installed"];
  const ERRS = ["", "x", "Ends with a dot.", "  spaced out!  ", "Two lines\nhere?"];
  const AGO = [0, 1, 59 * 60_000 + 1, 60 * 60_000, 3 * 60 * 60_000];
  for (const reason of REASONS) ERRS.forEach((e, i) => AGO.forEach((ago) => {
    // (Gson drops a null member: "no sentence" is printed as none: true by both)
    const h = autoSetupHint({ action: "none", reason }, { lastError: e, folderProblem: "The folder F is refused.", now: NOW, lastAttemptAt: NOW - ago });
    out(`auto-hint/${reason}/${i}/${ago}`, h ? { h } : { none: true });
  }));
  const ENVS2 = [{}, { LOCALAPPDATA: "C:\\Users\\a b\\AppData\\Local" }, { XDG_STATE_HOME: "/s" }, { XDG_STATE_HOME: "rel" }, { XDG_STATE_HOME: "" }];
  for (const platform of ["linux", "darwin", "win32"]) ENVS2.forEach((env, i) => {
    for (const home of ["/home/a b", "C:\\Users\\a", ""]) out(`auto-dir/${platform}/${i}/${home || "nohome"}`, { dir: autoStateDir({ platform, env, home }) });
  });
  for (const [platform, base, sep] of VIRTUAL) {
    const probe = virtualProbe(base, sep);
    for (const c of VCASES) out(`auto-folder/${platform}/${c}`, { problem: installFolderProblem({ dir: base + sep + c, platform, port: 8799, probe }) });
    out(`auto-folder/${platform}/relative`, { problem: installFolderProblem({ dir: "relative", platform, port: 8799, probe }) });
  }
}
console.log(lines.join("\n"));
