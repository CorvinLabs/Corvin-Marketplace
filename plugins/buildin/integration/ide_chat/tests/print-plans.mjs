// Prints the install plans (and the Claude Code installer) the shared client builds for a fixed list of cases, one JSON line per case:
//   <case>\t{"shell":...,"args":[...],"display":...,"resumes":...,"hasCheckout":...}   or   <case>\t{"error":"..."}
// The JetBrains plugin prints the same lines from Java (jetbrains/src/test/.../PrintPlans.java); jetbrains/test.sh diffs the two, so both
// IDEs are known to run byte-identical scripts. The folders the cases look at are created here, under argv[2] (default /tmp/corvin-plan-parity).
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installPlan } from "../shared/client/setup.mjs";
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
make("checkout", ["install.sh", "install.ps1", "pyproject.toml"]);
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
  ["partial", "partial"],
  ["empty", "empty"],
  ["occupied", "occupied"],
  ["typographic", "‘quoted’"],
];
const lines = [];
const add = (name, f) => {
  let out;
  try {
    const p = f();
    out = { shell: p.shell, args: p.args, display: p.display, resumes: p.resumes, hasCheckout: p.hasCheckout };
  } catch (e) {
    out = { error: e.message };
  }
  lines.push(`${name}\t${JSON.stringify(out)}`);
};
for (const platform of ["linux", "win32"]) {
  for (const withClaudeCode of [false, true]) {
    for (const [name, sub] of dirs) {
      add(`${platform}/${withClaudeCode ? "claude" : "noclaude"}/${name}`, () => installPlan({ dir: d(sub), withClaudeCode, platform }));
    }
    add(`${platform}/${withClaudeCode ? "claude" : "noclaude"}/relative`, () => installPlan({ dir: "relative/dir", withClaudeCode, platform }));
  }
}
const { installCommand } = createRequire(import.meta.url)("../vscode/src/claude.js");
for (const platform of ["linux", "win32"]) add(`claude-installer/${platform}`, () => installCommand(platform));
console.log(lines.join("\n"));
