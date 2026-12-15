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
console.log(lines.join("\n"));
