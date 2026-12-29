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

test("glob fuzz: 50 000 random pattern/path pairs give Python's own fnmatch answer (tests/glob-fuzz.py, fixed seed)", (t) => {
  const py = spawnSync("python3", ["-I", join(here, "glob-fuzz.py"), "50000", "20261216"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (py.status !== 0) { t.skip(`python3 not available: ${py.stderr}`); return; }
  const lines = py.stdout.split("\n").filter(Boolean);
  assert.equal(lines.length, 50000);
  const bad = [];
  for (const line of lines) {
    const c = JSON.parse(line);
    if (A.fnmatch(c.name, c.pat) !== c.result && bad.length < 10) bad.push(line);
  }
  assert.deepEqual(bad, [], "pairs where the matcher and Python disagree");
});

test("glob perf: every adversarial pattern of tests/kb-nav-glob-perf.json answers within its budget (no backtracking)", () => {
  const P = JSON.parse(readFileSync(join(here, "kb-nav-glob-perf.json"), "utf8"));
  const b = (parts) => parts.map(([s, n]) => s.repeat(n)).join("");
  assert.ok(P.cases.length >= 8);
  const slow = [];
  for (const c of P.cases) {
    const pat = b(c.pattern), path = b(c.path);
    const t0 = performance.now();
    if (c.patterns) A.globMatchAny(path, Array.from({ length: c.patterns }, (_, i) => pat + i));
    else A.fnmatch(path, pat);
    const ms = performance.now() - t0;
    if (ms > (c.budget_ms || P.budget_ms)) slow.push(`${c.name}: ${ms.toFixed(0)} ms`);
  }
  assert.deepEqual(slow, []);
  // the same answers as Python on these shapes, at a size Python's own matcher still finishes
  const small = [["*a*a*a*b", "src/aaaa.py", false], ["*?*?#", "abc#", true], ["[!a]*[!a]*", "bxb", true], ["*[a-z]*!", "qq!", true], ["*[a*[a", "[a[a", true]];
  for (const [p, n, want] of small) assert.equal(A.fnmatch(n, p), want, `${p} ~ ${n}`);
});

const VALID = {
  kb: { project: "corvin", anchor_repo: "CorvinOS", graph_state: "ok", built_at: "2026-12-16T12:00:00Z", entities: 4, anchors: 5, skipped: 0,
    skipped_reasons: { no_path: 0, not_found: 0, outside_kb: 0, not_markdown: 0, too_large: 0, unreadable: 0, frontmatter: 0, duplicate: 0 }, capped: 0, error_reason: null },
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
  // refused by the schema AND by the parser: a wrong type, a missing field, reasons that do not add up
  const bad = [
    (x) => { delete x.truncated; }, (x) => { x.kb.project = "Bad_Project"; }, (x) => { x.kb.graph_state = "stale"; },
    (x) => { x.kb.entities = -1; }, (x) => { x.kb.anchor_repo = "../x"; }, (x) => { x.entities = {}; }, (x) => { delete x.kb; },
    (x) => { delete x.kb.skipped_reasons.frontmatter; }, (x) => { x.kb.skipped_reasons.not_found = -1; }, (x) => { x.kb.skipped_reasons.no_path = 1.5; },
    (x) => { x.kb.skipped_reasons = [0, 0]; },
    (x) => { x.kb.capped = -1; }, (x) => { x.kb.capped = "3"; }, (x) => { x.kb.skipped_reasons.duplicate = -1; },
  ];
  for (const mut of bad) {
    const x = clone(VALID);
    mut(x);
    assert.ok(validate(ANCHORS, x).length > 0, `the schema refuses ${mut}`);
    assert.throws(() => A.parseAnchors(x), A.AnchorsInvalid, `the parser refuses ${mut}`);
  }
  // the sum rule is the schema's description, not expressible in it: the parser checks it
  const off = clone(VALID);
  off.kb.skipped = 2;
  off.kb.skipped_reasons.not_found = 1;
  assert.throws(() => A.parseAnchors(off), /do not sum/);
  // tolerated by the parser (the contract grows additively; the ETag is opaque - nav1, nav2, ...): an addition is ignored, not copied
  for (const mut of [(x) => { x.extra = 1; }, (x) => { x.kb.surprise = true; }, (x) => { x.etag = "\"nav2-3f9c2a1b7d4e8f60\""; },
    (x) => { x.etag = "\"nav17-00000000000000000000\""; }, (x) => { x.kb.skipped_reasons.later_reason = 0; }]) {
    const x = clone(VALID);
    mut(x);
    const p = A.parseAnchors(x);
    assert.equal(p.entities.length, 5, `${mut}`);
    assert.ok(!("surprise" in p.kb) && !("extra" in p), "additions are not copied");
    assert.ok(!("later_reason" in p.kb.skipped_reasons), "unknown reasons are not copied");
  }
  for (const etag of ["", "x".repeat(129), "nav1 1", "\"nav1\n\""]) {
    const x = clone(VALID);
    x.etag = etag;
    assert.throws(() => A.parseAnchors(x), A.AnchorsInvalid, `an ETag that is no header value is refused: ${JSON.stringify(etag)}`);
  }
});

test("kb.skipped_reasons: parsed when served (sum = skipped), null from a console that predates it", () => {
  const x = clone(VALID);
  x.kb.skipped = 3;
  Object.assign(x.kb.skipped_reasons, { not_found: 2, frontmatter: 1 });
  assert.deepEqual(validate(ANCHORS, x), []);
  assert.deepEqual(A.parseAnchors(x).kb.skipped_reasons, { no_path: 0, not_found: 2, outside_kb: 0, not_markdown: 0, too_large: 0, unreadable: 0, frontmatter: 1, duplicate: 0 });
  const interim = clone(x);
  delete interim.kb.skipped_reasons.duplicate;                       // a console between the two builds: duplicate read as 0
  assert.equal(A.parseAnchors(interim).kb.skipped_reasons.duplicate, 0);
  const budget = clone(VALID);
  Object.assign(budget.kb, { graph_state: "error", error_reason: "budget_exceeded", entities: 0, anchors: 0 });
  budget.entities = [];
  assert.deepEqual(validate(ANCHORS, budget), []);
  assert.equal(A.parseAnchors(budget).kb.error_reason, "budget_exceeded");
  // core round 7: graph_unreadable is in the schema's enum; the parser reads it and the notice names it
  const unread = clone(budget);
  unread.kb.error_reason = "graph_unreadable";
  assert.deepEqual(validate(ANCHORS, unread), [], "graph_unreadable is a valid payload");
  assert.equal(A.anchorsNotice(A.parseAnchors(unread).kb, false), "Corvin links for corvin: the console could not index this knowledge base (graph unreadable); file lenses and evidence chips are off.");
  // core round 8: build_failed (an unexpected error during the build) is in the enum too; named like any other reason
  const failed = clone(budget);
  failed.kb.error_reason = "build_failed";
  assert.deepEqual(validate(ANCHORS, failed), [], "build_failed is a valid payload");
  assert.equal(A.anchorsNotice(A.parseAnchors(failed).kb, false), "Corvin links for corvin: the console could not index this knowledge base (build failed); file lenses and evidence chips are off.");
  // ANY error_reason is accepted (core adds graph_unreadable, later more): never a refusal, a non-string reads as none
  for (const [v, want] of [["graph_unreadable", "graph_unreadable"], ["a_reason_from_2027", "a_reason_from_2027"], [3, null], [null, null], ["", null]]) {
    const y = clone(budget);
    y.kb.error_reason = v;
    assert.equal(A.parseAnchors(y).kb.error_reason, want, JSON.stringify(v));
  }
  const old = clone(VALID);
  delete old.kb.skipped_reasons;
  assert.equal(A.parseAnchors(old).kb.skipped_reasons, null);
  assert.deepEqual(A.SKIP_REASONS, ANCHORS.properties.kb.properties.skipped_reasons.required, "the parser's reasons are the schema's, in its order");
});

test("the anchor-index notice (graph_state error, many skipped rows) - the shared cases of both hosts", () => {
  const cases = JSON.parse(readFileSync(join(here, "kb-nav-notice-cases.json"), "utf8")).cases;
  assert.ok(cases.length >= 10);
  for (const c of cases) assert.equal(A.anchorsNotice(c.kb, c.truncated === true), c.expected, JSON.stringify(c));
  assert.equal(A.anchorsTooLargeNotice("corvin"), "Corvin links for corvin: the console refuses this knowledge base's anchor index as too large, so file lenses and evidence chips are off (links by id still work).");
  const java = readFileSync(join(here, "../jetbrains/src/main/java/com/corvinlabs/corvinos/chat/KbAnchorContract.java"), "utf8");
  const jm = /tooLargeNotice\(String project\) \{\s*return "Corvin links for " \+ project \+ "(.*?)"\s*\+ "(.*?)";/s.exec(java);
  assert.ok(jm, "KbAnchorContract.tooLargeNotice");
  assert.equal(`Corvin links for X${jm[1]}${jm[2]}`, A.anchorsTooLargeNotice("X"), "the 413 sentence is the same in Java");
  // a truncated index (the console empties paths, docs, commits, evidence, former_ids and rels) parses: empty lists, no evidence
  const t = clone(VALID);
  t.truncated = true;
  for (const e of t.entities) { e.paths = []; e.docs = []; e.commits = []; e.evidence = null; e.former_ids = []; e.rels = {}; }
  delete t.entities[1].rels;
  const pt = A.parseAnchors(t);
  assert.equal(pt.entities.length, 5);
  assert.deepEqual(pt.entities[1].rels, { implements: [], depends_on: [], supersedes: [] });
  assert.equal(A.anchorsNotice(pt.kb, pt.truncated), "Corvin links for corvin: the knowledge base is too large for the anchor index - its entries come without paths, docs, commits and evidence, so file lenses and evidence chips are off.");
  assert.equal(pt.kb.capped, 0);
  // through the parser: a console's error payload yields the notice with its reason counts
  const x = clone(VALID);
  Object.assign(x.kb, { graph_state: "error", entities: 0, anchors: 0, skipped: 5 });
  x.kb.skipped_reasons.not_found = 5;
  x.entities = [];
  assert.deepEqual(validate(ANCHORS, x), []);
  assert.equal(A.anchorsNotice(A.parseAnchors(x).kb), "Corvin links for corvin: the console could not index this knowledge base - all 5 entries were skipped (not found: 5).");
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
  assert.equal(titles.constrain, "$(lightbulb) 1 decision constrains this file: ADR-0264");
  assert.equal(titles.tasks, "$(lightbulb) 1 task recorded · 1 inferred");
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

test("ONE set of evidence kinds: the webview sends, VS Code and JetBrains accept exactly call_site, e2e_test, commit", () => {
  const board = readFileSync(join(here, "../shared/webview/tv-board.js"), "utf8");
  const m = /for \(const \[kind, label, what\] of \[(.*?)\]\) \{/.exec(board);
  assert.ok(m, "the chip list of tv-board.js");
  const sent = [...m[1].matchAll(/\["([a-z0-9_]+)",/g)].map((x) => x[1]);
  assert.deepEqual(sent, A.EVIDENCE_KINDS);
  const java = readFileSync(join(here, "../jetbrains/src/main/java/com/corvinlabs/corvinos/chat/KbAnchorContract.java"), "utf8");
  const j = /EVIDENCE_KINDS = List\.of\((.*?)\);/.exec(java);
  assert.ok(j, "KbAnchorContract.EVIDENCE_KINDS");
  assert.deepEqual([...j[1].matchAll(/"([a-z0-9_]+)"/g)].map((x) => x[1]), A.EVIDENCE_KINDS);
  for (const label of ["code", "test"]) assert.ok(!A.EVIDENCE_KINDS.includes(label), `the chip label ${label} is not a kind`);
});

test("503 + Retry-After (index being built): the one retry's delay, the same rule in both hosts", () => {
  const cases = JSON.parse(readFileSync(join(here, "kb-nav-notice-cases.json"), "utf8")).retry_after;
  assert.ok(cases.length >= 10);
  for (const [h, want] of cases) assert.equal(A.retryAfterSeconds(h), want, JSON.stringify(h));
});

test("the index's lazy, pre-checked glob matching answers exactly what fnmatch answers (Python's fuzz pairs through AnchorIndex.matching)", (t) => {
  const py = spawnSync("python3", ["-I", join(here, "glob-fuzz.py"), "6000", "7"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (py.status !== 0) { t.skip(`python3 not available: ${py.stderr}`); return; }
  const pairs = py.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.pat && c.name && !c.pat.endsWith("/") && !/^[/~]/.test(c.pat) && !c.name.startsWith("/")
    && !c.pat.includes("\\") && !c.name.includes("\\"));          // the index reads "\\" as a separator in both (the console's rule); "/" and "~" patterns never enter it
  const ents = pairs.map((c, i) => ({ key: `K${i}`, id: `ADR-${String(i % 10000).padStart(4, "0")}`, type: "decision", status: "accepted", title: "t", realization: null,
    former_ids: [], paths: [c.pat], docs: [], commits: [], evidence: null, parent: null, rels: { implements: [], depends_on: [], supersedes: [] } }));
  const ix = new A.AnchorIndex(A.parseAnchors({ kb: { project: "corvin", anchor_repo: "CorvinOS", graph_state: "ok", built_at: null, entities: ents.length, anchors: ents.length, skipped: 0 },
    etag: null, truncated: false, entities: ents }));
  // the bucket an index files a pattern under (compile() in anchors.js): its first segment when that is literal and a "/" follows, else "*"
  const bucketOf = (pat) => { const f = pat.split("/")[0]; return f && !/[*?[]/.test(f) && pat.includes("/") ? f : "*"; };
  let bad = 0, n = 0;
  for (let i = 0; i < pairs.length; i++) {
    const c = pairs[i];
    const hits = new Set(ix.matching({ repo: "CorvinOS", repoRel: c.name }, "paths").map((e) => e.key));
    for (const j of [i, (i * 7) % pairs.length, (i * 13 + 5) % pairs.length]) {
      const other = pairs[j];
      const b = bucketOf(other.pat);
      if (b !== "*" && b !== c.name.split("/")[0]) continue;      // a pattern of another first-segment bucket is never asked for this name
      n++;
      if (hits.has(`K${j}`) !== A.fnmatch(c.name, other.pat)) bad++;
    }
  }
  assert.ok(n > 3000, `${n} comparisons`);
  assert.equal(bad, 0);
});
