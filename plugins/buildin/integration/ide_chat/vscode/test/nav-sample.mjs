// The P1 acceptance measurement of Corvin-Knowledge PLAN-0976 / T-0596: what share of the ADR-NNNN mentions in 200 CorvinOS code files
// the editor resolves to an entity of the operator's knowledge base. The mentions are found with the SAME grammar the editor uses
// (lib/kb-refs.js scan, kind "id", prefix ADR) and looked up the way the editor's index does (the console's /graph mapping of
// kb/graph/entities.jsonl: node = uid or id, label = id, the last row per node wins; ids normalised like kb_lib.norm_id; superseded
// twins drop out, two live files are "ambiguous" - a pick, never a guess).
//
//   CORVINOS_DIR=<CorvinOS checkout> [KB_GRAPH=<Corvin-Knowledge>/kb/graph/entities.jsonl] [NAV_SAMPLE_ALL=1] node vscode/test/nav-sample.mjs
//
// Read only: git ls-files and file reads in the checkout, one read of entities.jsonl. Prints `resolved NN.N%` and every unresolved id.
// --p2 and --chips (below) measure the anchor index instead.
// Default sample: every n-th of the code files that mention ADR- at all (sorted), 200 of them; NAV_SAMPLE_ALL=1: every n-th code file.
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const Refs = createRequire(import.meta.url)(join(here, "..", "lib", "kb-refs.js"));
const dir = process.env.CORVINOS_DIR;
if (!dir || !existsSync(join(dir, ".git"))) { console.error("CORVINOS_DIR must name a CorvinOS checkout"); process.exit(2); }

// ---- P2 / P3 (Corvin-Knowledge PLAN-0976, T-0601 acceptance 3+4, T-0604 acceptance 3) ----------------------------------------------
//   NAV_CONSOLE=http://127.0.0.1:8799 CORVINOS_DIR=<CorvinOS> [KB_DIR=<the console's knowledge base>] node vscode/test/nav-sample.mjs --p2
//   NAV_CONSOLE=http://127.0.0.1:8799 CORVINOS_DIR=<CorvinOS> KB_DIR=<the console's knowledge base> [PROJECTS_ROOT=<folder of the sibling repos>] \
//     node vscode/test/nav-sample.mjs --chips
// NAV_CONSOLE is a SANDBOX console (never 8765) started on a read-only COPY of the operator knowledge base (CORVIN_KB_REPO=<copy>): the
// anchor index is read through the plugin's own client and allowlist, and computed with the extension's own vscode/src/anchors.js.
//   --p2:    first-build and 304 times; 20 sampled decisions with paths: -> the lens of a file each names lists the decision (20/20);
//            50 sampled CorvinOS files -> the lens's decision set equals scripts/adr_graph.py's (concepts, repo: and trailing-/ excluded).
//   --chips: every task with done_evidence -> the chips that work on this machine (file present in its repository, commit present).
const mode = process.argv.includes("--p2") ? "p2" : process.argv.includes("--chips") ? "chips" : null;
if (mode) {
  const A = createRequire(import.meta.url)(join(here, "..", "src", "anchors.js"));
  const url = process.env.NAV_CONSOLE || "";
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || /:8765$/.test(url)) { console.error("NAV_CONSOLE must be a sandbox console on 127.0.0.1 (never 8765)"); process.exit(2); }
  const { CorvinClient } = await import(join(here, "..", "lib", "corvin-client.mjs"));
  const c = new CorvinClient({ baseUrl: url });
  await c.login();
  const path0 = "/v1/console/plugins/corvin-knowledge/anchors?project=corvin";
  const t0 = process.hrtime.bigint();
  const first = await c.apiConditional(path0);
  const firstMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const again = [];
  let last = first;
  for (let i = 0; i < 20; i++) {
    const t = process.hrtime.bigint();
    last = await c.apiConditional(path0, first.etag);
    again.push([Number(process.hrtime.bigint() - t) / 1e6, last.status]);
  }
  const s304 = again.filter(([, st]) => st === 304).map(([ms]) => ms).sort((a, b) => a - b);
  const ix = new A.AnchorIndex(A.parseAnchors(first.body));
  const head = `CorvinOS ${execFileSync("git", ["-C", dir, "rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }).trim()}; KB ${first.body.kb.project} anchor_repo=${ix.anchorRepo} ${ix.entities.length} entities, ${ix.anchorCount} paths/docs entries, skipped ${first.body.kb.skipped}, truncated ${first.body.truncated}, ${(JSON.stringify(first.body).length / 1048576).toFixed(2)} MiB`;
  console.log(`[nav-sample] ${head}`);
  console.log(`[nav-sample] GET anchors (first, includes the console's build): ${firstMs.toFixed(0)} ms; refetch with the ETag: ${s304.length}/20 answered 304, median ${s304.length ? s304[Math.floor(s304.length / 2)].toFixed(1) : "-"} ms, max ${s304.length ? s304[s304.length - 1].toFixed(1) : "-"} ms`);
  const files = execFileSync("git", ["-C", dir, "ls-files"], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n").filter(Boolean).sort();
  const repo = ix.anchorRepo || "CorvinOS";
  const plain = (ps) => ps.filter((p) => !p.startsWith("repo:") && !p.endsWith("/"));
  if (mode === "p2") {
    // 20 decisions with plain paths: entries, every n-th by id; for each one file it names (the first existing literal, else the first glob match)
    const decs = ix.entities.filter((e) => e.type === "decision" && plain(e.paths).length).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const fileSet = new Set(files);
    const withFile = [];
    for (const d of decs) {
      const lit = plain(d.paths).find((p) => !/[*?[]/.test(p) && fileSet.has(p));
      const f = lit || files.find((x) => A.globMatchAny(x, plain(d.paths)));
      if (f) withFile.push([d, f]);
    }
    const step = Math.max(1, Math.floor(withFile.length / 20));
    const sample = [];
    for (let i = 0; i < withFile.length && sample.length < 20; i += step) sample.push(withFile[i]);
    let named = 0, inTitle = 0;
    for (const [d, f] of sample) {
      const set = ix.constraining({ repo, repoRel: f });
      const t = A.lensTitles(set, ix.tasksFor({ repo, repoRel: f }));
      const ok = set.some((e) => e.key === d.key);
      if (ok) named++;
      if (t.constrain && t.constrain.includes(d.id)) inTitle++;
      console.log(`  ${ok ? "ok  " : "MISS"} ${d.id} -> ${f}  [lens: ${t.constrain || "-"}]`);
    }
    console.log(`[nav-sample] decisions with a plain paths: entry that names an existing CorvinOS file: ${withFile.length} of ${decs.length}; sample every ${step}th`);
    console.log(`lens ${named}/${sample.length} (the decision is in the lens's list; its id is among the up to 3 ids in the lens title for ${inTitle}/${sample.length})`);
    // 50 files: every n-th of the CorvinOS files that a plain decision path names, compared with adr_graph.py run as a library
    const governed = files.filter((f) => decs.some((d) => A.globMatchAny(f, plain(d.paths))));
    const st2 = Math.max(1, Math.floor(governed.length / 50));
    const fs50 = [];
    for (let i = 0; i < governed.length && fs50.length < 50; i += st2) fs50.push(governed[i]);
    const kbDir = process.env.KB_DIR;
    if (!kbDir || !existsSync(join(kbDir, "decisions"))) { console.error("KB_DIR must name the console's knowledge base (its decisions/ is what adr_graph.py reads)"); process.exit(2); }
    const py = execFileSync("python3", ["-I", "-c", [
      "import sys, json; sys.path.insert(0, sys.argv[1] + '/scripts'); import adr_graph as g",
      "from pathlib import Path; nodes = g.load_graph(Path(sys.argv[2]))",
      "print(json.dumps({f: sorted(n.id for n in g.adrs_for_path(f, nodes)) for f in json.load(sys.stdin)}))",
    ].join("\n"), dir, join(kbDir, "decisions")], { input: JSON.stringify(fs50), encoding: "utf8", maxBuffer: 64 << 20 });
    const ref = JSON.parse(py);
    let agree = 0, agreeNoDup = 0;
    const diffs = [];
    // an id carried by two decision files: adr_graph.py keys its graph by id, so the later file replaces the earlier one (both stay in the
    // anchor index and the lens, ADR-2351 decision 5) - counted separately, never hidden
    const perId = new Map();
    for (const e of ix.entities) if (e.type === "decision" && e.id) perId.set(e.id, (perId.get(e.id) || 0) + 1);
    const dup = new Set([...perId].filter(([, n]) => n > 1).map(([id]) => id));
    for (const f of fs50) {
      const mine = [...new Set(ix.constraining({ repo, repoRel: f }).filter((e) => e.type === "decision" && A.globMatchAny(f, plain(e.paths))).map((e) => e.id))].sort();
      const theirs = ref[f];
      if (JSON.stringify(mine) === JSON.stringify(theirs)) agree++;
      else diffs.push(`  DIFF ${f}: lens ${JSON.stringify(mine)} / adr_graph ${JSON.stringify(theirs)}${mine.concat(theirs).some((x) => dup.has(x)) ? `  (ids carried by two files here: ${[...new Set(mine.concat(theirs).filter((x) => dup.has(x)))].join(", ")})` : ""}`);
      if (JSON.stringify(mine.filter((x) => !dup.has(x))) === JSON.stringify(theirs.filter((x) => !dup.has(x)))) agreeNoDup++;
    }
    console.log(`[nav-sample] files named by a plain decision path: ${governed.length}; sample every ${st2}th; ${fs50.filter((f) => ref[f].length).length} of them have >= 1 decision per adr_graph.py`);
    for (const d of diffs) console.log(d);
    console.log(`[nav-sample] decision ids carried by two files in this KB: ${dup.size} (${[...dup].sort().join(", ")})`);
    console.log(`agree ${agree}/${fs50.length}`);
    console.log(`agree ${agreeNoDup}/${fs50.length} with the ids carried by two files left out on both sides`);
    process.exit(named === sample.length && sample.length === 20 && agree === fs50.length && fs50.length === 50 ? 0 : 1);
  }
  // --chips
  const kbDir = process.env.KB_DIR;
  const projRoot = process.env.PROJECTS_ROOT || dirname(dir);
  if (!kbDir || !existsSync(kbDir)) { console.error("KB_DIR must name the console's knowledge base (evidence without a repo is relative to it)"); process.exit(2); }
  const tasks = ix.entities.filter((e) => e.type === "task" && e.evidence);
  const kbName = basename(kbDir);
  const baseOf = (r) => (!r || r === kbName || r === "Corvin-Knowledge" ? kbDir : join(projRoot, r));
  const git = (d, ...a) => { try { execFileSync("git", ["-C", d, ...a], { stdio: "ignore" }); return true; } catch { return false; } };
  const kinds = { call_site: [0, 0], e2e_test: [0, 0], commit: [0, 0] };
  let working = 0;
  const broken = [];
  const gone = [];
  for (const t of tasks) {
    const ev = t.evidence;
    const base = baseOf(ev.repo);
    const here2 = {};
    for (const k of ["call_site", "e2e_test"]) {
      if (!ev[k]) continue;
      const okp = existsSync(base) && !ev[k].split("/").includes("..") && existsSync(join(base, ev[k]));
      kinds[k][okp ? 0 : 1]++;
      here2[k] = okp;
      if (!okp) gone.push(`  ${k} gone: ${t.id} ${ev.repo || "(KB)"}:${ev[k]}`);
    }
    if (ev.commit) {
      const okc = A.SHA_RE.test(ev.commit.toLowerCase()) && existsSync(base) && git(base, "cat-file", "-e", `${ev.commit}^{commit}`);
      kinds.commit[okc ? 0 : 1]++;
      here2.commit = okc;
    }
    if (Object.values(here2).some(Boolean)) working++;
    else broken.push(`  BROKEN ${t.id} repo=${ev.repo || "(KB)"} ${JSON.stringify(ev)}`);
  }
  console.log(`[nav-sample] tasks with done_evidence: ${tasks.length}; KB ${kbDir}; sibling repos under ${projRoot}`);
  for (const [k, [ok, bad]] of Object.entries(kinds)) console.log(`  ${k}: ${ok} working, ${bad} broken`);
  for (const b of broken) console.log(b);
  for (const g of gone) console.log(g);
  console.log(`chips ${working}/${tasks.length} tasks with >= 1 working chip`);
  process.exit(0);
}

const graphFile = process.env.KB_GRAPH || join(process.env.HOME || "", "projects", "Corvin-Knowledge", "kb", "graph", "entities.jsonl");
if (!existsSync(graphFile)) { console.error(`no knowledge graph at ${graphFile} (set KB_GRAPH)`); process.exit(2); }
const N = Number(process.env.NAV_SAMPLE_SIZE || 200);
const CODE = /\.(py|js|mjs|cjs|ts|tsx|jsx|sh|java|kt|go|rs|yaml|yml|toml)$/;

// ---- the index, as the editor builds it from GET /graph ----
const byNode = new Map();
for (const line of readFileSync(graphFile, "utf8").split("\n")) {
  if (!line.trim()) continue;
  let row;
  try { row = JSON.parse(line); } catch { continue; }
  const node = row.uid || row.id;
  if (node) byNode.set(node, { id: row.id || row.uid, status: row.status || "proposed" });
}
const byId = new Map();
for (const e of byNode.values()) {
  const id = Refs.normalise(e.id) || e.id;
  if (!byId.has(id)) byId.set(id, []);
  byId.get(id).push(e);
}

// ---- the sample ----
const commit = execFileSync("git", ["-C", dir, "rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }).trim();
const files = execFileSync("git", ["-C", dir, "ls-files"], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n")
  .filter((f) => CODE.test(f) && !/(^|\/)(node_modules|dist|vendor)\//.test(f)).sort();
const read = (f) => { try { const s = readFileSync(join(dir, f), "utf8"); return s.length > (1 << 20) ? null : s; } catch { return null; } };
const pool = process.env.NAV_SAMPLE_ALL ? files : files.filter((f) => { const s = read(f); return s !== null && /\bADR-\d/.test(s); });
const step = Math.max(1, Math.floor(pool.length / N));
const sample = [];
for (let i = 0; i < pool.length && sample.length < N; i += step) sample.push(pool[i]);

let mentions = 0, resolved = 0, ambiguous = 0, viaSuperseded = 0, filesWith = 0;
const unresolved = new Map();
const t0 = process.hrtime.bigint();
for (const f of sample) {
  const text = read(f);
  if (text === null) continue;
  let here = 0;
  for (const r of Refs.scan(text)) {
    let id = null;
    if (r.kind === "id" && r.prefix === "ADR") id = r.value;
    else if (r.kind === "submodule") id = r.value;
    else if (r.kind === "qualified" && /^ADR-/.test(r.ref)) id = r.ref;
    if (!id) continue;
    mentions++;
    here++;
    const hits = byId.get(id) || [];
    const live = hits.filter((h) => h.status !== "superseded");
    if (!hits.length) { unresolved.set(id, [...(unresolved.get(id) || []), f]); continue; }
    resolved++;
    if (live.length > 1) ambiguous++;
    if (!live.length) viaSuperseded++;
  }
  if (here) filesWith++;
}
const ms = Number(process.hrtime.bigint() - t0) / 1e6;
const share = mentions ? (100 * resolved) / mentions : 0;
console.log(`[nav-sample] CorvinOS ${commit} (${dir}); graph ${graphFile} (${byNode.size} entities, ${byId.size} ids)`);
console.log(`[nav-sample] sample: ${sample.length} of ${pool.length} ${process.env.NAV_SAMPLE_ALL ? "code files" : "code files that mention ADR-"} (every ${step}th, sorted); ${filesWith} with a mention; scanned in ${ms.toFixed(0)} ms`);
console.log(`[nav-sample] ADR mentions: ${mentions}; resolved ${resolved} (${share.toFixed(1)}%); of these ${ambiguous} ambiguous (two live files: a pick), ${viaSuperseded} only superseded`);
console.log(`[nav-sample] unresolved ids (${unresolved.size}):`);
for (const [id, where] of [...unresolved].sort()) console.log(`  ${id}  x${where.length}  e.g. ${where[0]}`);
console.log(`resolved ${share.toFixed(1)}%`);
process.exit(share >= 95 ? 0 : 1);
