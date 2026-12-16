// The anchor index client (Corvin-Knowledge ADR-2352, T-0601..T-0605): the console's contract files are copied here byte-for-byte
// (tests/fixtures/kb_nav/ <- CorvinOS core/console/tests/fixtures/kb_nav/), the glob semantics are the console's kb_nav_index.glob_match_any
// (its shared glob_cases.json, and python3's fnmatch on extra cases), and the payload parsing is checked against anchors.schema.json.
//   node --test tests/anchors.test.mjs        (CORVINOS_DIR=<CorvinOS checkout with the kb_nav fixtures>: also the byte-identity check)
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const A = require("../vscode/src/anchors.js");
const { validate } = require("./json-schema-mini.cjs");
const FX = join(here, "fixtures", "kb_nav");
const load = (n) => JSON.parse(readFileSync(join(FX, n), "utf8"));
const ANCHORS = load("anchors.schema.json");
const REPOS = load("repos.schema.json");
const GLOB = load("glob_cases.json");

test("the contract files are byte-identical to the console's copies (while a CorvinOS checkout with them is named)", (t) => {
  const core = process.env.CORVINOS_DIR ? join(process.env.CORVINOS_DIR, "core/console/tests/fixtures/kb_nav") : null;
  if (!core || !existsSync(core)) { t.skip("CORVINOS_DIR does not name a CorvinOS checkout with core/console/tests/fixtures/kb_nav"); return; }
  for (const n of ["anchors.schema.json", "repos.schema.json", "glob_cases.json"]) {
    assert.ok(readFileSync(join(FX, n)).equals(readFileSync(join(core, n))), `${n} differs from ${join(core, n)} - copy it again`);
  }
});

test("glob parity: every case of the console's glob_cases.json", () => {
  assert.ok(GLOB.cases.length >= 20);
  for (const c of GLOB.cases) {
    const got = A.globMatchAny(c.rel, c.patterns, { anchorRepo: c.anchor_repo ?? null });
    assert.equal(got, c.expected, `${JSON.stringify(c)}`);
  }
});

// fnmatch corners beyond the shared cases: answered by python3's own fnmatch.fnmatchcase (POSIX fnmatch.fnmatch) at test time
const EXTRA = [
  ["a/b/c.py", "a*c.py"], ["a/b/c.py", "a/*/c.py"], ["a.py", "*.py"], ["a.PY", "*.py"], ["x/y", "x?y"], ["x\ny", "x?y"],
  ["file]", "file]"], ["a[b", "a[b"], ["ab", "a[!b]"], ["ac", "a[!b]"], ["a-", "a[a-]"], ["a-", "a[-a]"], ["a]", "a[]]"],
  ["a]", "a[!]]"], ["ab", "a[!]]"], ["a\\b", "a[\\]b"], ["a\\b", "a\\b"], ["a.b", "a.b"], ["axb", "a.b"], ["a+b", "a+b"],
  ["a(b)", "a(b)"], ["a{b}", "a{b}"], ["a$", "a$"], ["a^", "a^"], ["a|b", "a|b"], ["m", "[z-a]"], ["b", "[a-c-e]"], ["-", "[a-c-e]"],
  ["d", "[a-c-e]"], ["&", "[&&]"], ["~", "[~~]"], ["core/plugins/x", "core/**/x"], ["core/x", "core/**/x"], ["", "*"], ["", ""],
  ["abc", "***"], ["a/b", "a/b/"], ["é", "?"], ["😀", "?"], ["^", "[^]"], ["!", "[!!]"], ["a", "[!!]"], ["[", "[[]"], ["b", "[a-]"],
];
test("fnmatch corners agree with python3's fnmatch (POSIX)", (t) => {
  const py = spawnSync("python3", ["-I", "-c", "import fnmatch,json,sys; print(json.dumps([fnmatch.fnmatchcase(n,p) for n,p in json.load(sys.stdin)]))"],
    { input: JSON.stringify(EXTRA), encoding: "utf8" });
  if (py.status !== 0) { t.skip(`python3 not available: ${py.stderr}`); return; }
  const want = JSON.parse(py.stdout);
  EXTRA.forEach(([n, p], i) => assert.equal(A.fnmatch(n, p), want[i], `fnmatch(${JSON.stringify(n)}, ${JSON.stringify(p)}): python ${want[i]}`));
});

const VALID = {
  kb: { project: "corvin", anchor_repo: "CorvinOS", graph_state: "ok", built_at: "2026-12-16T12:00:00Z", entities: 4, anchors: 5, skipped: 0 },
  etag: "\"nav1-3f9c2a1b7d4e8f60\"", truncated: false,
  entities: [
    { key: "01KYYNRSD8SGBVQ1HPWD7V0YSS", id: "ADR-0264", type: "decision", status: "accepted", title: "ADR Decision Graph", realization: "unplanned",
      former_ids: ["ADR-0263"], paths: ["scripts/adr_graph.py", "core/plugins/", "repo:Corvin-Marketplace/plugins/**"], docs: ["docs/claude-ref/adr-gate.md"],
      commits: ["a5cd89352bd249699fb06c03145186c996b0740d"], evidence: null, parent: null, rels: { implements: [], depends_on: [], supersedes: [] } },
    { key: "01KYYNRSD8SGBVQ1HPWD7V0YST", id: "E-001", type: "epic", status: "", title: "Epic", realization: null, former_ids: [], paths: [], docs: [],
      commits: [], evidence: null, parent: "I-01", rels: { implements: ["ADR-0264"], depends_on: [], supersedes: [] } },
    { key: "01KYYNRSD8SGBVQ1HPWD7V0YSU", id: "T-0001", type: "task", status: "open", title: "Inferred task", realization: null, former_ids: [], paths: [],
      docs: [], commits: [], evidence: null, parent: "E-001", rels: { implements: [], depends_on: [], supersedes: [] } },
    { key: "01KYYNRSD8SGBVQ1HPWD7V0YSV", id: "T-0002", type: "task", status: "done", title: "Recorded task", realization: null, former_ids: [], paths: [],
      docs: [], commits: [], evidence: { call_site: "scripts/adr_graph.py", e2e_test: "tests/test_adr_graph.py", commit: "a5cd89352", repo: "CorvinOS" },
      parent: "E-001", rels: { implements: [], depends_on: [], supersedes: [] } },
    { key: "01KYYNRSD8SGBVQ1HPWD7V0YSW", id: "T-0003", type: "task", status: "done", title: "KB-repo evidence", realization: null, former_ids: [], paths: [],
      docs: [], commits: [], evidence: { call_site: "scripts/kb.py", e2e_test: null, commit: null, repo: null },
      parent: null, rels: { implements: [], depends_on: [], supersedes: [] } },
  ],
};
const clone = (x) => JSON.parse(JSON.stringify(x));

test("anchors.schema.json: a full payload is valid and parsed; every schema-invalid top-level shape is refused by the parser too", () => {
  assert.deepEqual(validate(ANCHORS, VALID), []);
  const p = A.parseAnchors(clone(VALID));
  assert.equal(p.entities.length, 5);
  assert.equal(p.kb.anchor_repo, "CorvinOS");
  const empty = { kb: { ...VALID.kb, graph_state: "missing", built_at: null, entities: 0, anchors: 0 }, etag: null, truncated: false, entities: [] };
  assert.deepEqual(validate(ANCHORS, empty), [], "a missing graph is 200 with entities [] and a null etag");
  assert.equal(A.parseAnchors(empty).entities.length, 0);
  const bad = [
    (x) => { x.extra = 1; }, (x) => { delete x.truncated; }, (x) => { x.kb.project = "Bad_Project"; }, (x) => { x.kb.graph_state = "stale"; },
    (x) => { x.etag = "\"nav2-3f9c2a1b7d4e8f60\""; }, (x) => { x.etag = "nav1-3f9c2a1b7d4e8f60"; }, (x) => { x.kb.entities = -1; },
    (x) => { x.kb.anchor_repo = "../x"; }, (x) => { x.kb.surprise = true; }, (x) => { x.entities = {}; },
  ];
  for (const mut of bad) {
    const x = clone(VALID);
    mut(x);
    assert.ok(validate(ANCHORS, x).length > 0, `the schema refuses ${mut}`);
    assert.throws(() => A.parseAnchors(x), A.AnchorsInvalid, `the parser refuses ${mut}`);
  }
});

test("absolute machine paths never enter the index (the schema forbids them; the parser drops them anyway)", () => {
  for (const abs of ["/etc/passwd", "~/x", "C:\\x", "c:/x", "\\\\server\\x"]) {
    const x = clone(VALID);
    x.entities[0].paths.push(abs);
    x.entities[3].evidence.call_site = abs;
    assert.ok(validate(ANCHORS, x).length > 0, `${abs} is refused by the schema`);
    const p = A.parseAnchors(x);
    assert.ok(!p.entities[0].paths.includes(abs), abs);
    assert.equal(p.entities[3].evidence.call_site, null, abs);
  }
});

test("repos.schema.json and the editor's remote normaliser: the console's normalised remotes are what the editor compares", () => {
  const map = { version: 1, stored: true, repos: [{ name: "CorvinOS", remotes: ["github.com/CorvinLabs/CorvinOS"], kb: "corvin" }, { name: "Corvin-Marketplace", remotes: [], kb: null }] };
  assert.deepEqual(validate(REPOS, map), []);
  assert.ok(validate(REPOS, { ...map, repos: [{ name: "x", remotes: ["https://user:tok@github.com/a/b"], kb: null }] }).length > 0, "user information is refused");
  for (const [raw, want] of [
    ["https://github.com/CorvinLabs/CorvinOS.git", "github.com/CorvinLabs/CorvinOS"], ["git@github.com:CorvinLabs/CorvinOS.git", "github.com/CorvinLabs/CorvinOS"],
    ["ssh://git@GitHub.com/CorvinLabs/CorvinOS", "github.com/CorvinLabs/CorvinOS"], ["https://user:token@github.com/CorvinLabs/CorvinOS/", "github.com/CorvinLabs/CorvinOS"],
    ["http://git.local:8080/team/repo.git", "git.local:8080/team/repo"], ["github.com/CorvinLabs/CorvinOS", "github.com/CorvinLabs/CorvinOS"],
    ["file:///srv/repo.git", null], ["../other", null], ["https://github.com/only-owner", null], ["https://h/a/b?x=1", null],
  ]) {
    const got = A.normaliseRemote(raw);
    assert.equal(got, want, raw);
    if (got) assert.deepEqual(validate(REPOS, { version: 1, stored: false, repos: [{ name: "x", remotes: [got], kb: null }] }), [], `${got} is a valid stored remote`);
  }
  assert.deepEqual(A.remotesOfGitConfig('[core]\n\tbare = false\n[remote "upstream"]\n\turl = git@github.com:a/b.git\n[remote "origin"]\n\turl = https://github.com/c/d.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n'),
    [{ name: "origin", url: "https://github.com/c/d.git" }, { name: "upstream", url: "git@github.com:a/b.git" }]);
});

test("AnchorIndex: constraining entries, recorded and inferred tasks (never merged), commits, the repo selector", () => {
  const ix = new A.AnchorIndex(A.parseAnchors(clone(VALID)));
  const inOs = { repo: "CorvinOS", repoRel: "scripts/adr_graph.py" };
  assert.deepEqual(ix.constraining(inOs).map((e) => e.id), ["ADR-0264"]);
  assert.deepEqual(ix.constraining({ repo: "CorvinOS", repoRel: "core/plugins/registry.py" }).map((e) => e.id), ["ADR-0264"], "a trailing / names a folder");
  assert.deepEqual(ix.constraining({ repo: "CorvinOS", repoRel: "core/pluginsx/registry.py" }), []);
  assert.deepEqual(ix.constraining({ repo: "Corvin-Marketplace", repoRel: "plugins/a/b.js" }).map((e) => e.id), ["ADR-0264"], "repo:<Repo>/ selects the repository");
  assert.deepEqual(ix.constraining({ repo: "Other", repoRel: "scripts/adr_graph.py" }), [], "an unqualified path is the anchor repository's only");
  assert.deepEqual(ix.constraining({ repoRel: "scripts/adr_graph.py" }), [], "a file of no known repository has no place");
  assert.deepEqual(ix.matching({ repo: "CorvinOS", repoRel: "docs/claude-ref/adr-gate.md" }, "docs").map((e) => e.id), ["ADR-0264"]);
  assert.deepEqual(ix.constraining({ repo: "CorvinOS", repoRel: "docs/claude-ref/adr-gate.md" }), [], "docs: is never paths:");
  const tasks = ix.tasksFor(inOs);
  assert.deepEqual(tasks.recorded.map((x) => x.ent.id), ["T-0002"]);
  assert.deepEqual(tasks.inferred.map((x) => x.ent.id), ["T-0001"], "T-0002 is recorded, so it is not listed again as inferred");
  assert.match(tasks.inferred[0].why, /inferred from E-001 \(implements ADR-0264\)/);
  assert.deepEqual(ix.tasksFor({ repo: "CorvinOS", repoRel: "tests/test_adr_graph.py" }).recorded.map((x) => x.ent.id), ["T-0002"]);
  assert.deepEqual(ix.tasksFor({ repo: "Other", repoRel: "scripts/kb.py" }).recorded, [], "evidence without a repo is the knowledge base's own repository");
  assert.deepEqual(ix.tasksFor({ kbRel: "scripts/kb.py" }).recorded.map((x) => x.ent.id), ["T-0003"]);
  assert.deepEqual(ix.forCommit("a5cd89352bd249699fb06c03145186c996b0740d").map((e) => e.id), ["ADR-0264"]);
  assert.deepEqual(ix.forCommit("a5cd893").map((e) => e.id), ["ADR-0264"], "a short id finds the longer entry");
  assert.deepEqual(ix.forCommit("b5cd89352bd249699fb06c03145186c996b0740d"), []);
  assert.deepEqual(ix.forCommit("../../x"), []);
  assert.deepEqual(ix.tasksOf(ix.byKey.get(VALID.entities[0].key)).map((e) => e.id).sort(), ["T-0001", "T-0002"]);
  assert.deepEqual(ix.byId.get("ADR-0263").map((e) => e.id), ["ADR-0264"], "a former id finds the current entity");
  const titles = A.lensTitles(ix.constraining(inOs), tasks);
  assert.equal(titles.constrain, "1 decision constrains this file: ADR-0264");
  assert.equal(titles.tasks, "1 task recorded · 1 inferred");
});

test("a project knowledge base (no anchor repository) is anchored to the project folder", () => {
  const x = clone(VALID);
  x.kb.project = "demo";
  x.kb.anchor_repo = null;
  const ix = new A.AnchorIndex(A.parseAnchors(x));
  assert.deepEqual(ix.constraining({ homeRel: "scripts/adr_graph.py", repo: "demo-repo", repoRel: "scripts/adr_graph.py" }).map((e) => e.id), ["ADR-0264"]);
  assert.deepEqual(ix.constraining({ repo: "CorvinOS", repoRel: "scripts/adr_graph.py" }), [], "outside the project folder an unqualified path names nothing");
});

// the bound is generous on purpose: the whole node suite runs its files in parallel (measured alone: ~60 ms; under the full suite ~460 ms)
test("lookup speed: 4 000 patterns, 1 000 files under 1 s (about 1 ms per file at worst)", () => {
  const x = clone(VALID);
  x.entities = [];
  for (let i = 0; i < 1000; i++) {
    x.entities.push({ ...clone(VALID.entities[0]), key: `K${i}`, id: `ADR-${String(i).padStart(4, "0")}`, former_ids: [], commits: [],
      paths: [`core/mod${i % 50}/file${i}.py`, `core/mod${i % 50}/`, `scripts/*${i}.py`, `repo:Corvin-Marketplace/plugins/p${i}/**`], docs: [] });
  }
  const ix = new A.AnchorIndex(A.parseAnchors(x));
  assert.equal(ix.anchorCount, 4000);
  const t0 = process.hrtime.bigint();
  let n = 0;
  for (let i = 0; i < 1000; i++) n += ix.constraining({ repo: "CorvinOS", repoRel: `core/mod${i % 50}/file${i}.py` }).length;
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(n >= 1000);
  assert.ok(ms < 1000, `${ms.toFixed(1)} ms`);
});
