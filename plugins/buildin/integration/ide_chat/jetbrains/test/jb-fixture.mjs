// Adds what the JetBrains navigation run needs on top of the VS Code fixture (vscode/test/nav-fixture.mjs, which this never edits):
//
//   node jb-fixture.mjs anchors <root>              anchors in the fixture knowledge base: ADR-0001 names the fixture code in paths:/docs:,
//                                                  E-001 implements ADR-0001, T-0001 records done_evidence (call site, test, commit), a
//                                                  second task T-0002 under E-001 without evidence (an inferred link); then `kb index`
//   node jb-fixture.mjs repomap <root> <console>    the tenant's repo map through the console's own PUT (CSRF, audit-first):
//                                                  fixture-code (its origin remote) -> the knowledge base "corvin"
//
// Only files inside <root> (a fresh temp folder) and the sandbox console are touched; the operator's console (8765) is refused.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const [mode, rootArg, consoleUrl] = process.argv.slice(2);
if (!rootArg || !["anchors", "repomap"].includes(mode)) {
  console.error("usage: jb-fixture.mjs anchors <root> | repomap <root> <console url>");
  process.exit(2);
}
const root = resolve(rootArg);
const FIX = join(root, "fixture.json");
const fixture = JSON.parse(readFileSync(FIX, "utf8"));
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "nav-e2e", GIT_AUTHOR_EMAIL: "nav-e2e@corvin.local", GIT_COMMITTER_NAME: "nav-e2e",
  GIT_COMMITTER_EMAIL: "nav-e2e@corvin.local", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, env: gitEnv, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status}): ${r.stderr || r.stdout}`);
  return r.stdout;
}
const git = (cwd, ...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], cwd);
const kb = (...args) => {
  const out = run("python3", [join(fixture.engine, "kb.py"), "--repo", fixture.kb, ...args], fixture.kb);
  try { return JSON.parse(out); } catch { return out; }
};
function fileOf(dir, id) {
  const d = join(fixture.kb, dir);
  const f = readdirSync(d).find((x) => x.startsWith(`${id}-`) && x.endsWith(".md"));
  if (!f) throw new Error(`no ${id} in ${d}`);
  return join(d, f);
}
/** Sets (or replaces) one top-level frontmatter key: `lines` are the YAML lines of its value block (as nav-fixture.mjs does). */
function setFront(file, key, lines) {
  const text = readFileSync(file, "utf8");
  const end = text.indexOf("\n---", 4);
  const head = text.slice(0, end).split("\n");
  const out = [];
  let skipping = false;
  let done = false;
  for (const l of head) {
    if (skipping && (/^\s/.test(l) || /^-\s/.test(l))) continue;
    skipping = false;
    if (l.startsWith(`${key}:`)) { out.push(...lines); skipping = true; done = true; continue; }
    out.push(l);
  }
  if (!done) out.push(...lines);
  writeFileSync(file, `${out.join("\n")}${text.slice(end)}`);
}
/** Adds YAML lines just before the closing "---" of a frontmatter, replacing an empty `key: []` first. */
function frontmatter(path, replace, add) {
  let t = readFileSync(path, "utf8");
  for (const [k, v] of Object.entries(replace)) {
    const re = new RegExp(`^${k}: \\[\\]$`, "m");
    if (!re.test(t)) throw new Error(`${path} has no empty ${k}`);
    t = t.replace(re, v);
  }
  if (add) {
    const end = t.indexOf("\n---\n", 4);
    t = `${t.slice(0, end)}\n${add}${t.slice(end)}`;
  }
  writeFileSync(path, t);
}

if (mode === "anchors" && fixture.corvin && fixture.corvin.evTask) {
  // the VS Code fixture of 0.6.0 carries the anchors itself (ADR-0001 paths/docs/commits, ADR-0002 core/*.py, a concept, the epic implementing
  // ADR-0001, an evidence task): the JetBrains run uses the SAME data (parity) and only records what its assertions name
  // review 2026-12-16: (1) a done task whose evidence names NO repository - kb.py reads it relative to the knowledge base's own
  // repository, not the anchor folder; under an epic of its own, so the counts of the fixture code file stay as they are; (2) a file in
  // the code repository naming the renumbered ADR-0150 (ADR-0002's renumbered_from)
  const epic = kb("new", "epic", "--title", "Fixture KB-repository epic", "--initiative", "I-01");
  const kbTask = kb("new", "task", "--title", "Fixture KB-repository evidence task", "--epic", epic.id);
  const tf = fileOf("kb/tasks", kbTask.id);
  setFront(tf, "status", ["status: done"]);
  setFront(tf, "definition_of_done", ["definition_of_done: the knowledge base's sources file exists"]);
  setFront(tf, "done_evidence", ['done_evidence: {"call_site": "kb/_meta/sources.yaml", "e2e_test": "kb/_meta/sources.yaml", "exit_code": "0"}']);
  git(fixture.kb, "add", "-A");
  git(fixture.kb, "commit", "-qm", "fixture: a task with evidence in the knowledge base's own repository");
  kb("index");
  git(fixture.kb, "add", "-A");
  git(fixture.kb, "commit", "-qm", "fixture: graph", "--allow-empty");
  writeFileSync(join(fixture.repo, "docs", "renumbered.md"), "See ADR-0150 for the layout.\n");
  Object.assign(fixture, { jb: { sha: fixture.sha, evTask: fixture.corvin.evTask, evTaskId: fixture.corvin.evTaskId, callSite: "core/projects/kb_layout.py",
    e2eTest: "tests/test_layout.py", task2: fixture.corvin.task, task2Id: fixture.corvin.taskId,
    kbTask: kbTask.uid, kbTaskId: kbTask.id, kbEvidence: "kb/_meta/sources.yaml", renumbered: join(fixture.repo, "docs", "renumbered.md") } });
  writeFileSync(FIX, `${JSON.stringify(fixture, null, 1)}\n`);
  console.log(`[jb-fixture] anchors: the VS Code fixture's own (evidence task ${fixture.corvin.evTaskId}, inferred ${fixture.corvin.taskId}); added ${kbTask.id} (evidence in the KB repository), docs/renumbered.md`);
} else if (mode === "anchors") {
  const sha = run("git", ["-C", fixture.repo, "rev-parse", "HEAD"]).trim();
  frontmatter(fileOf("decisions", "ADR-0001"), {
    paths: "paths:\n- core/projects/kb_layout.py\n- core/\n- core/*.py",
    docs: "docs:\n- docs/notes.md",
    commits: `commits:\n- ${sha}`,
  });
  frontmatter(fileOf("kb/epics", "E-001"), {}, "links:\n- rel: implements\n  to: ADR-0001");
  frontmatter(fileOf("kb/tasks", "T-0001"), {},
    `done_evidence:\n  call_site: core/projects/kb_layout.py\n  e2e_test: docs/notes.md\n  commit: ${sha}\n  repo: fixture-code`);
  const t2 = kb("new", "task", "--title", "Fixture task without evidence", "--epic", "E-001");
  git(fixture.kb, "add", "-A");
  git(fixture.kb, "commit", "-qm", "fixture: anchors for the JetBrains navigation run", "--allow-empty");
  kb("index");
  git(fixture.kb, "add", "-A");
  git(fixture.kb, "commit", "-qm", "fixture: graph", "--allow-empty");
  Object.assign(fixture, { jb: { sha, task2: t2.uid, task2Id: t2.id, evTask: fixture.corvin.task, evTaskId: fixture.corvin.taskId,
    callSite: "core/projects/kb_layout.py", e2eTest: "docs/notes.md" } });
  writeFileSync(FIX, `${JSON.stringify(fixture, null, 1)}\n`);
  console.log(`[jb-fixture] anchors: ADR-0001 paths/docs/commits, E-001 implements ADR-0001, T-0001 evidence (${sha.slice(0, 9)}), ${t2.id} inferred`);
}

if (mode === "repomap") {
  if (!consoleUrl || /:8765\b/.test(consoleUrl)) { console.error("a sandbox console URL is required (never 8765)"); process.exit(2); }
  const login = await fetch(`${consoleUrl}/v1/console/auth/local-login`, { redirect: "manual" });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  if (!cookie) throw new Error(`no session cookie (HTTP ${login.status})`);
  const who = await (await fetch(`${consoleUrl}/v1/console/auth/whoami`, { headers: { cookie } })).json();
  const body = { repos: [{ name: "fixture-code", remotes: ["https://github.com/CorvinLabs/fixture-code.git"], kb: "corvin" }] };
  const r = await fetch(`${consoleUrl}/v1/console/plugins/corvin-knowledge/ide-nav/repos`, {
    method: "PUT", headers: { cookie, "content-type": "application/json", "x-csrf-token": who.csrf_token }, body: JSON.stringify(body) });
  const text = await r.text();
  if (r.status !== 200) throw new Error(`PUT ide-nav/repos: HTTP ${r.status} ${text.slice(0, 300)}`);
  console.log(`[jb-fixture] repo map stored: ${text.slice(0, 300)}`);
}
