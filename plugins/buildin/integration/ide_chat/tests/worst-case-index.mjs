// The memory and time of an ~8 MiB anchor index (review 2026-12-16 round 8: compiling every entry when the index was read cost 0.15-0.8 GB
// and 1.4 s). Run with --expose-gc by tests/worst-case.test.mjs, one process per shape (node --expose-gc worst-case-index.mjs <i>); prints
// one JSON line per shape of tests/kb-nav-worst-case.json `index`.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const A = createRequire(import.meta.url)("../vscode/src/anchors.js");
const W = JSON.parse(readFileSync(join(here, "kb-nav-worst-case.json"), "utf8"));
// one shape per process (argv[2] = its index), so one shape's garbage never lands in another's measurement
for (const shape of process.argv[2] !== undefined ? [W.index[Number(process.argv[2])]] : W.index) {
  const ents = [];
  let size = 0;
  let n = 0;
  while (size < 8 * 1024 * 1024 - 5000) {
    let p = ((shape.wild ? `*x${n}/` : `x${n}/`) + shape.piece.repeat(2100)).slice(0, 2040);
    if (shape.tail) p = p.slice(0, -shape.tail.length) + shape.tail;
    // a fresh copy of the text, as JSON.parse would make it (no shared rope with the generator)
    ents.push({ key: `k${n}`, id: `ADR-${1000 + (n % 9000)}`, type: "decision", status: "accepted", title: "t", former_ids: [], paths: [p], docs: [], commits: [],
      evidence: null, parent: null, rels: { implements: [], depends_on: [], supersedes: [] } });
    size += p.length + 60;
    n++;
  }
  const json = JSON.stringify({ kb: { project: "p", anchor_repo: null, graph_state: "ok", entities: n, anchors: n, skipped: 0, built_at: null }, etag: null, truncated: false, entities: ents });
  ents.length = 0;
  globalThis.gc();
  const body = JSON.parse(json);
  globalThis.gc();
  // the JS heap AND the typed arrays' backing stores (kept outside it, in arrayBuffers): a packed pattern lives mostly in the latter
  const used = () => { const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
  const h0 = used();
  const t0 = performance.now();
  const ix = new A.AnchorIndex(A.parseAnchors(body));
  const buildMs = performance.now() - t0;
  let maxQuery = 0;
  let exhausted = 0;
  for (let q = 0; q < 20; q++) {
    const b = A.globBudget();
    const t1 = performance.now();
    ix.constraining({ homeRel: q % 2 ? `src/main${q}.py` : `x${q}/${"a".repeat(30)}` }, b);
    maxQuery = Math.max(maxQuery, performance.now() - t1);
    if (b.exhausted) exhausted++;
  }
  globalThis.gc();
  const mb = (used() - h0) / 1048576;
  console.log(JSON.stringify({ name: shape.name, entries: n, buildMs, maxQueryMs: maxQuery, heapMB: mb, exhaustedQueries: exhausted, capHit: ix.compileCapHit, compiled: ix.compiledChars }));
  if (!ix || !body || !json) throw new Error("unreachable");  // keeps the text and the parsed body alive until after the measurement
}
