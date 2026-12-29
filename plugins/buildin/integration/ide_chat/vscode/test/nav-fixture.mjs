// Builds the fixture of the navigation suite (Corvin-Knowledge T-0594) in a folder of its own. Never touches a real knowledge base:
// the engine files are COPIED from KB_SCRIPTS (a Corvin-Knowledge checkout's scripts/, read only) and every entity is written into
// the fixture.
//
//   node nav-fixture.mjs kb <root>                 the operator's knowledge base (<root>/kb) and a code repository (<root>/repo)
//   node nav-fixture.mjs project <root> <console>  a registered project "demo" with its own knowledge base, through the console's API,
//                                                 and the two-folder workspace file the suite opens (<root>/nav.code-workspace)
//
// <root>/fixture.json collects what the suite needs (uids, paths, the chat count before the run).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [mode, rootArg, consoleUrl] = process.argv.slice(2);
if (!rootArg || !["kb", "project"].includes(mode)) {
  console.error("usage: nav-fixture.mjs kb <root> | project <root> <console url>");
  process.exit(2);
}
const root = resolve(rootArg);
const FIX = join(root, "fixture.json");
const fixture = existsSync(FIX) ? JSON.parse(readFileSync(FIX, "utf8")) : {};
const save = () => writeFileSync(FIX, `${JSON.stringify(fixture, null, 1)}\n`);
const gitEnv = { ...process.env, KB_ACTOR: "nav-e2e", GIT_AUTHOR_NAME: "nav-e2e", GIT_AUTHOR_EMAIL: "nav-e2e@corvin.local", GIT_COMMITTER_NAME: "nav-e2e",
  GIT_COMMITTER_EMAIL: "nav-e2e@corvin.local", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, env: gitEnv, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status}): ${r.stderr || r.stdout}`);
  return r.stdout;
}
const git = (cwd, ...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], cwd);
function kb(repo, engine, ...args) {
  const out = run("python3", [join(engine, "kb.py"), "--repo", repo, ...args], repo);
  try { return JSON.parse(out); } catch { return out; }
}
function write(p, text) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}
/** Sets (or replaces) one top-level frontmatter key of a knowledge-base file: `lines` are the YAML lines of its value block. */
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
const fileOf = (dir, id) => join(dir, readdirSync(dir).find((f) => f.startsWith(`${id}-`) && f.endsWith(".md")));

const entity = (id, uid, title, status, extra = "") =>
  `---\nid: ${id}\nuid: ${uid}\ntitle: '${title.replace(/'/g, "''")}'\nstatus: ${status}\ncreated: '2026-12-16T10:00:00+00:00'\n${extra}---\n\n# ${id} — ${title}\n\nFixture entry of the navigation suite.\n`;

const SOURCES = `sources:
  - name: kb
    root: .
    writable: true
    dirs:
      decisions: decision
      concepts: concept
      ideas: idea
      implementation-plans: plan
      adversarial-reviews: review
      notes: note
      kb/initiatives: initiative
      kb/epics: epic
      kb/tasks: task
`;

/** The code file the suite opens; every reference the cases need, one per line (the suite finds them by text). */
function layoutPy(uidOfAdr1) {
  return [
    "# Fixture code for the CorvinOS navigation suite (not real code).",
    "# Governed by ADR-0001; see also ADR-0264 and CONCEPT-0001.",
    "# Twin id with two live files: ADR-0007. Superseded twin: ADR-0008.",
    "# Markup in a title: ADR-0009.",
    "# Part number, unknown: T-1000. Known task: T-0001.",
    "# Never a link: ../../etc/passwd:1 and ../../etc/hosts.conf:1",
    `# Qualified: corvin://kb/demo/ADR-0001 and the uid kb:${uidOfAdr1}`,
    "# Repo path: repo:fixture-code/core/projects/kb_layout.py#L13",
    "# Path with a line: core/projects/kb_layout.py:13",
    "# Markdown link: [ADR-0002](https://example.org/ADR-0003)",
    "# Unknown decision: ADR-0999",
    "# Symbol: core/projects/kb_layout.py::layout_for",
    "def layout_for(name):",
    "    return name",
    "",
  ].join("\n");
}

function bigFile() {
  const lines = [];
  for (let i = 0; i < 1000; i++) {
    lines.push([
      `value_${i} = compute(${i})  # see ADR-0001 and core/projects/kb_layout.py:${(i % 12) + 1}`,
      `if flag_${i}:  # T-0001 https://example.org/a/b.py:${i}`,
      `    pass  # repo:fixture-code/core/projects/kb_layout.py#L${(i % 12) + 1} corvin://kb/demo/ADR-0001`,
      `# plain words without any reference ${i}`,
    ][i % 4]);
  }
  return `${lines.join("\n")}\n`;
}

if (mode === "kb") {
  const engine = process.env.KB_SCRIPTS;
  if (!engine || !existsSync(join(engine, "kb.py"))) { console.error("KB_SCRIPTS must name a Corvin-Knowledge checkout's scripts/ folder"); process.exit(2); }
  // ---- the operator's knowledge base (the console's built-in project "corvin") ----
  const K = join(root, "kb");
  const scripts = join(K, "scripts");
  mkdirSync(scripts, { recursive: true });
  for (const f of ["kb.py", "kb_lib.py", "kb_model.py"]) cpSync(join(engine, f), join(scripts, f));
  write(join(K, "kb/_meta/sources.yaml"), SOURCES);
  write(join(K, ".gitignore"), "__pycache__/\n.kb-cache/\nkb/anchors/\n");
  git(K, "init", "-q");
  git(K, "symbolic-ref", "HEAD", "refs/heads/main");
  git(K, "add", "-A");
  git(K, "commit", "-qm", "fixture: knowledge base of the navigation suite");
  const adr1 = kb(K, scripts, "new", "decision", "--title", "Fixture decision one");
  const adr2 = kb(K, scripts, "new", "decision", "--title", "Fixture decision two");
  const concept = kb(K, scripts, "new", "concept", "--title", "Fixture concept");
  const ini = kb(K, scripts, "new", "initiative", "--title", "Fixture initiative");
  // the epic implements ADR-0001: its tasks are "inferred" for every file ADR-0001's paths: name (ADR-2351 decision 8)
  const epic = kb(K, scripts, "new", "epic", "--title", "Fixture epic", "--initiative", ini.id, "--link", `implements=${adr1.id}`);
  const task = kb(K, scripts, "new", "task", "--title", "Fixture task", "--epic", epic.id);
  const evTask = kb(K, scripts, "new", "task", "--title", "Fixture evidence task", "--epic", epic.id);

  // ---- a code repository: origin remote names "fixture-code", one commit whose message names an ADR (written before the anchors,
  // which list its SHA) ----
  const R = join(root, "repo");
  write(join(R, "core/projects/kb_layout.py"), layoutPy(adr1.uid));
  write(join(R, "core/big_file.py"), bigFile());
  write(join(R, "docs/notes.md"), "# Notes\n\nSee ADR-0001 and T-0001; the twin ADR-0007.\n");
  write(join(R, "tests/test_layout.py"), "# The end-to-end test the fixture evidence task records.\ndef test_layout():\n    assert True\n");
  write(join(R, "other/untouched.py"), "# A file no knowledge-base entry names.\n");
  git(R, "init", "-q");
  git(R, "symbolic-ref", "HEAD", "refs/heads/main");
  git(R, "remote", "add", "origin", "https://github.com/CorvinLabs/fixture-code.git");
  git(R, "add", "other/untouched.py");
  git(R, "commit", "-qm", "chore: start the fixture repository");                  // the root commit (no parent: diff-tree --root)
  const rootSha = run("git", ["-C", R, "rev-parse", "HEAD"]).trim();
  git(R, "add", "-A");
  git(R, "commit", "-qm", "feat: layout per ADR-0001");
  const sha = run("git", ["-C", R, "rev-parse", "HEAD"]).trim();
  // later commits (the anchors' commit stays the feat commit above): a file is added, then renamed - ADR-0009's paths: still names the
  // old place (docs/ADR-0014 decision 6)
  write(join(R, "lib/legacy_layout.py"), "# A file git renames below: ADR-0009's paths: still names the old place.\n");
  git(R, "add", "lib/legacy_layout.py");
  git(R, "commit", "-qm", "chore: add the legacy layout file");
  git(R, "mv", "lib/legacy_layout.py", "lib/layout_v2.py");
  git(R, "commit", "-qm", "refactor: rename the legacy layout file");

  // ---- the anchors (ADR-2352): paths/docs/commits of decisions and a concept, a done task's evidence ----
  const dec = join(K, "decisions");
  setFront(fileOf(dec, adr1.id), "paths", ["paths:", "  - core/projects/kb_layout.py", "  - core/projects/"]);
  setFront(fileOf(dec, adr1.id), "docs", ["docs:", "  - docs/notes.md"]);
  setFront(fileOf(dec, adr1.id), "commits", ["commits:", `  - ${sha}`]);
  setFront(fileOf(dec, adr2.id), "paths", ["paths:", "  - core/*.py"]);
  setFront(fileOf(dec, adr2.id), "renumbered_from", ["renumbered_from:", "  - ADR-0150"]);
  setFront(fileOf(dec, adr2.id), "commits", ["commits:", `  - ${sha.slice(0, 9)}`, "  - deadbeefdeadbeef", `  - ${rootSha}`]);
  setFront(fileOf(join(K, "concepts"), concept.id), "paths", ["paths:", "  - core/projects/kb_layout.py"]);
  const evFile = fileOf(join(K, "kb/tasks"), evTask.id);
  setFront(evFile, "status", ["status: done"]);
  setFront(evFile, "definition_of_done", ["definition_of_done: the fixture layout file exists and its test passes"]);
  setFront(evFile, "done_evidence", [`done_evidence: {"call_site": "core/projects/kb_layout.py", "commit": "${sha.slice(0, 9)}", "e2e_test": "tests/test_layout.py", "exit_code": "0", "repo": "fixture-code"}`]);
  // two live files carry ADR-0007 (ambiguous: never guessed); ADR-0008 has a superseded twin (the live one wins); a title with markup
  write(join(K, "decisions/ADR-0007-twin-live-one.md"), entity("ADR-0007", "01M9ZG0000000000000000TWNA", "Twin live one", "accepted"));
  write(join(K, "decisions/ADR-0007-twin-live-two.md"), entity("ADR-0007", "01M9ZG0000000000000000TWNB", "Twin live two", "proposed"));
  write(join(K, "decisions/ADR-0008-old-eight.md"), entity("ADR-0008", "01M9ZG0000000000000000E1GA", "Old eight", "superseded"));
  write(join(K, "decisions/ADR-0008-new-eight.md"), entity("ADR-0008", "01M9ZG0000000000000000E1GB", "New eight", "accepted"));
  write(join(K, "decisions/ADR-0009-markup.md"), entity("ADR-0009", "01M9ZG0000000000000000MKP9", "Title with <img src=x onerror=alert(1)> and **bold** [link](command:workbench.action.quit)", "proposed", "paths:\n  - lib/legacy_layout.py\n"));
  // a few real decisions, copied (never linked) from the Corvin-Knowledge checkout the engine came from
  const realDir = join(engine, "..", "decisions");
  const real = [];
  for (const n of ["ADR-0264", "ADR-0516", "ADR-2351"]) {
    const f = existsSync(realDir) ? readdirSync(realDir).find((x) => x.startsWith(`${n}-`) && x.endsWith(".md")) : null;
    if (f) { cpSync(join(realDir, f), join(K, "decisions", f)); real.push(n); }
  }
  git(K, "add", "-A");
  git(K, "commit", "-qm", "fixture: twins, markup and real decisions");
  kb(K, scripts, "index");
  git(K, "add", "-A");
  git(K, "commit", "-qm", "fixture: graph", "--allow-empty");
  // the twins are deliberate: recorded in the fixture's own (new) baseline, so `kb heal` - the console's projector runs it - keeps them
  kb(K, scripts, "baseline", "--init");
  kb(K, scripts, "index");
  // the line-level index (Corvin-Knowledge ADR-2355): built by the engine checkout's own code_anchors.py over the fixture's two repositories;
  // an engine checkout without it leaves `lineIndex` false and the suite says it skipped that part
  const caScript = join(engine, "code_anchors.py");
  let lineIndex = false;
  if (existsSync(caScript)) {
    run("python3", ["-I", caScript, "--kb", K, "build", "--repo-map", `fixture-code=${R}`], K);
    lineIndex = existsSync(join(K, "kb/anchors/anchors.jsonl"));
  }
  const graph = readFileSync(join(K, "kb/graph/entities.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const twins = graph.filter((e) => e.id === "ADR-0007");
  if (twins.length !== 2) throw new Error(`the fixture lost its ADR-0007 twins: ${JSON.stringify(twins)}`);

  Object.assign(fixture, {
    root, kb: K, repo: R, engine: scripts, sha, rootSha, lineIndex,
    corvin: { adr1: adr1.uid, adr2: adr2.uid, concept: concept.uid, conceptId: concept.id, task: task.uid, taskId: task.id, epicId: epic.id,
      evTask: evTask.uid, evTaskId: evTask.id, real,
      twins: ["01M9ZG0000000000000000TWNA", "01M9ZG0000000000000000TWNB"], eightLive: "01M9ZG0000000000000000E1GB", markup: "01M9ZG0000000000000000MKP9" },
  });
  save();
  console.log(`[nav-fixture] knowledge base ${K} (${graph.length} entities), code ${R}`);
}

if (mode === "project") {
  if (!consoleUrl || /:8765\b/.test(consoleUrl)) { console.error("a sandbox console URL is required (never 8765)"); process.exit(2); }
  const { CorvinClient } = await import(join(here, "..", "lib", "corvin-client.mjs"));
  const c = new CorvinClient({ baseUrl: consoleUrl });
  await c.login();
  fixture.chatsBefore = (await c.listSessions()).length;
  // the repo map (ADR-2352 decision 5): the code repository is anchored to the operator's knowledge base by its remote - the folder is
  // named "repo", so the editor must match it by the remote it reads from .git/config. A console-only write (CSRF, audit-first); the
  // plugin never relays it.
  const map = await c._request("PUT", "/v1/console/plugins/corvin-knowledge/ide-nav/repos",
    { repos: [{ name: "fixture-code", remotes: ["https://github.com/CorvinLabs/fixture-code.git"], kb: "corvin" }] });
  if (!map || map.stored !== true || map.repos[0].remotes[0] !== "github.com/CorvinLabs/fixture-code") throw new Error(`repo map not stored: ${JSON.stringify(map)}`);
  // a managed, knowledge-only project: its folder lives in the sandbox HOME of the console (never the person's projects root)
  const plan = await c.api("POST", "/v1/console/projects/plan", { template: "knowledge-only", title: "Demo", project_id: "demo", storage: "managed" });
  const made = await c.api("POST", "/v1/console/projects", { plan_id: plan.plan_id });
  const demo = made.project.path;
  if (!demo.startsWith(root)) throw new Error(`the project was created outside the sandbox: ${demo}`);
  const docs = join(demo, "docs");
  const adr = kb(docs, fixture.engine, "new", "decision", "--title", "Demo project decision one");
  write(join(demo, "core/projects/kb_layout.py"), "# The demo project's own code: ADR-0001 here is the demo project's decision.\ndef layout_for(name):\n    return name.upper()\n");
  // the graph of the project is (re)built by the console on its next read
  const g = await c.api("GET", "/v1/console/plugins/corvin-knowledge/graph?project=demo");
  if (!g.entities.some((e) => e.label === "ADR-0001")) throw new Error(`the demo project's graph has no ADR-0001: ${JSON.stringify(g).slice(0, 400)}`);
  Object.assign(fixture, { demo: { path: demo, adr1: adr.uid } });
  const ws = join(root, "nav.code-workspace");
  writeFileSync(ws, JSON.stringify({ folders: [{ path: fixture.repo }, { path: demo }], settings: {} }, null, 1));
  fixture.workspace = ws;
  save();
  console.log(`[nav-fixture] project demo at ${demo} (ADR-0001 = ${adr.uid}); ${fixture.chatsBefore} chat(s) before the run`);
}
