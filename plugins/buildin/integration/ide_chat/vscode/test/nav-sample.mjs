// The P1 acceptance measurement of Corvin-Knowledge PLAN-0976 / T-0596: what share of the ADR-NNNN mentions in 200 CorvinOS code files
// the editor resolves to an entity of the operator's knowledge base. The mentions are found with the SAME grammar the editor uses
// (lib/kb-refs.js scan, kind "id", prefix ADR) and looked up the way the editor's index does (the console's /graph mapping of
// kb/graph/entities.jsonl: node = uid or id, label = id, the last row per node wins; ids normalised like kb_lib.norm_id; superseded
// twins drop out, two live files are "ambiguous" - a pick, never a guess).
//
//   CORVINOS_DIR=<CorvinOS checkout> [KB_GRAPH=<Corvin-Knowledge>/kb/graph/entities.jsonl] [NAV_SAMPLE_ALL=1] node vscode/test/nav-sample.mjs
//
// Read only: git ls-files and file reads in the checkout, one read of entities.jsonl. Prints `resolved NN.N%` and every unresolved id.
// Default sample: every n-th of the code files that mention ADR- at all (sorted), 200 of them; NAV_SAMPLE_ALL=1: every n-th code file.
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const Refs = createRequire(import.meta.url)(join(here, "..", "lib", "kb-refs.js"));
const dir = process.env.CORVINOS_DIR;
if (!dir || !existsSync(join(dir, ".git"))) { console.error("CORVINOS_DIR must name a CorvinOS checkout"); process.exit(2); }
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
