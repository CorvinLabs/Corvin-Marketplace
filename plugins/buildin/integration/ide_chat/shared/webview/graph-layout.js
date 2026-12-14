// Layout of the knowledge graph, ported from the Corvin console's Knowledge Graph explorer (pages/corvin-knowledge/island-layout.ts):
// the graph is split into communities ("islands", Louvain modularity), each island is laid out on its own (best-connected entry in the
// middle, neighbours spiralling out in breadth-first order) and the islands are packed so that no two touch. Positions are fixed, so no
// physics runs, nothing collapses into a clump and nothing drifts off to the side - which is what made the old force layout clip.
// Pure functions, no DOM: the view (workbench.js) draws what this returns, and the layout test loads this file on its own.
(function (root) {
  "use strict";

  /** Minimum distance between two node centres, and the free space between two islands (world units; the view scales them). */
  const NODE_PITCH = 46;
  const ISLAND_GAP = 70;
  const SPIRAL_SCALE = NODE_PITCH * 1.1;
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
  /** The ring drawn around an island lies this far outside its outermost node. */
  const RING_MARGIN = 24;

  // One pass of local moving; returns the community per node and whether any node moved.
  function localMoving(nbr) {
    const n = nbr.length;
    const k = nbr.map((m) => { let t = 0; for (const w of m.values()) t += w; return t; });
    const m2 = k.reduce((a, b) => a + b, 0);
    const comm = Array.from({ length: n }, (_, i) => i);
    const tot = [...k];
    let moved = false;
    if (m2 === 0) return { comm, moved };
    for (let pass = 0; pass < 30; pass++) {
      let changed = false;
      for (let i = 0; i < n; i++) {
        const own = comm[i];
        const kin = new Map();
        for (const [j, w] of nbr[i]) if (j !== i) kin.set(comm[j], (kin.get(comm[j]) || 0) + w);
        tot[own] -= k[i];
        const gain = (c) => (kin.get(c) || 0) - (tot[c] * k[i]) / m2;
        let best = own;
        let bestGain = gain(own);
        for (const c of [...kin.keys()].sort((a, b) => a - b)) {
          const g = gain(c);
          if (g > bestGain + 1e-12) { best = c; bestGain = g; }
        }
        tot[best] += k[i];
        if (best !== own) { comm[i] = best; changed = true; moved = true; }
      }
      if (!changed) break;
    }
    return { comm, moved };
  }

  // Louvain community detection: robust to bridge edges and hubs, deterministic.
  function communities(keys, adj) {
    const index = new Map(keys.map((k, i) => [k, i]));
    let nbr = keys.map((k) => new Map((adj.get(k) || []).map((n) => [index.get(n), 1])));
    let members = keys.map((_, i) => [i]);
    for (let level = 0; level < 10; level++) {
      const { comm, moved } = localMoving(nbr);
      if (!moved) break;
      const ids = [...new Set(comm)].sort((a, b) => a - b);
      const compact = new Map(ids.map((c, i) => [c, i]));
      const next = ids.map(() => new Map());
      const nextMembers = ids.map(() => []);
      nbr.forEach((row, u) => {
        const cu = compact.get(comm[u]);
        nextMembers[cu].push(...members[u]);
        for (const [v, w] of row) { const cv = compact.get(comm[v]); next[cu].set(cv, (next[cu].get(cv) || 0) + w); }
      });
      nbr = next;
      members = nextMembers;
    }
    const label = new Map();
    for (const group of members) {
      const rep = group.map((i) => keys[i]).sort()[0];
      for (const i of group) label.set(keys[i], rep);
    }
    return label;
  }

  // Breadth-first order from the best-connected member, so linked nodes end up near each other.
  function bfsOrder(members, adj) {
    const inGroup = new Set(members);
    const deg = (k) => (adj.get(k) ? adj.get(k).length : 0);
    const byRank = [...members].sort((a, b) => deg(b) - deg(a) || (a < b ? -1 : 1));
    const seen = new Set();
    const out = [];
    for (const start of byRank) {
      if (seen.has(start)) continue;
      seen.add(start);
      const queue = [start];
      for (let i = 0; i < queue.length; i++) {
        out.push(queue[i]);
        const next = (adj.get(queue[i]) || []).filter((n) => inGroup.has(n) && !seen.has(n)).sort();
        for (const n of next) { seen.add(n); queue.push(n); }
      }
    }
    return out;
  }

  /**
   * nodes: [{id, label?, title?}], edges: [{from_id, to_id}].
   * Returns { positions: Map(id -> {x, y}), islands: [{id, name, count, cx, cy, r, loose}], islandOf: Map(id -> island id) }.
   */
  function islandLayout(nodes, edges) {
    const byKey = new Map(nodes.map((n) => [n.id, n]));
    const keys = [...byKey.keys()].sort();
    const adjSet = new Map(keys.map((k) => [k, new Set()]));
    for (const e of edges) {
      if (e.from_id === e.to_id || !byKey.has(e.from_id) || !byKey.has(e.to_id)) continue;
      adjSet.get(e.from_id).add(e.to_id);
      adjSet.get(e.to_id).add(e.from_id);
    }
    const adj = new Map([...adjSet].map(([k, s]) => [k, [...s].sort()]));

    const groups = new Map();
    for (const [k, l] of communities(keys, adj)) {
      if (!groups.has(l)) groups.set(l, []);
      groups.get(l).push(k);
    }
    const linked = [...groups.values()].filter((g) => g.length > 1);
    const loose = [...groups.values()].filter((g) => g.length === 1).map((g) => g[0]).sort();

    const build = (id, name, members, isLoose) => {
      const order = isLoose ? members : bfsOrder(members, adj);
      const local = new Map();
      order.forEach((k, i) => {
        const r = SPIRAL_SCALE * Math.sqrt(i);
        local.set(k, { x: r * Math.cos(i * GOLDEN_ANGLE), y: r * Math.sin(i * GOLDEN_ANGLE) });
      });
      const r = SPIRAL_SCALE * Math.sqrt(Math.max(order.length - 1, 0)) + NODE_PITCH * 0.6;
      return { island: { id, name, count: order.length, cx: 0, cy: 0, r, loose: isLoose }, local };
    };

    const locals = linked.map((members) => {
      const head = bfsOrder(members, adj)[0];
      const n = byKey.get(head);
      const title = String((n && n.title) || "");
      return build(head, `${(n && n.label) || head}${title ? ` · ${title.length > 30 ? `${title.slice(0, 29)}…` : title}` : ""}`, members, false);
    });
    if (loose.length > 0) locals.push(build("__unlinked__", "Unlinked", loose, true));
    locals.sort((a, b) => b.island.r - a.island.r || (a.island.id < b.island.id ? -1 : 1));

    // Pack: walk an outward spiral from the middle and take the first spot that touches no island.
    const placed = [];
    for (const l of locals) {
      const isl = l.island;
      for (let step = 0; ; step++) {
        const rad = 10 * step;
        const ang = 0.7 * step;
        const cx = rad * Math.cos(ang);
        const cy = rad * Math.sin(ang);
        if (placed.every((p) => Math.hypot(p.cx - cx, p.cy - cy) >= p.r + isl.r + ISLAND_GAP)) {
          isl.cx = cx;
          isl.cy = cy;
          break;
        }
      }
      placed.push(isl);
    }

    const positions = new Map();
    const islandOf = new Map();
    for (const l of locals) {
      for (const [k, p] of l.local) {
        positions.set(k, { x: p.x + l.island.cx, y: p.y + l.island.cy });
        islandOf.set(k, l.island.id);
      }
    }
    return { positions, islands: locals.map((l) => l.island), islandOf };
  }

  /**
   * The box that holds EVERYTHING drawn: every island ring (which holds its nodes and their labels' anchor points) and, when there are
   * no islands, every node with `nodeR` around it. `labelH` extra room above each ring is for the island's name.
   */
  function worldBox(layout, nodeR, labelH) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const i of layout.islands) {
      const r = i.r + RING_MARGIN;
      minX = Math.min(minX, i.cx - r); maxX = Math.max(maxX, i.cx + r);
      minY = Math.min(minY, i.cy - r - labelH); maxY = Math.max(maxY, i.cy + r);
    }
    for (const p of layout.positions.values()) {
      minX = Math.min(minX, p.x - nodeR); maxX = Math.max(maxX, p.x + nodeR);
      minY = Math.min(minY, p.y - nodeR); maxY = Math.max(maxY, p.y + nodeR);
    }
    if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 1, maxY: 1 };
    return { minX, minY, maxX, maxY };
  }

  /** Scale and offset that put the whole box inside a w x h view with `pad` pixels free on every side, centred. Never zooms in past maxScale. */
  function fitTransform(box, w, h, pad, maxScale) {
    const bw = Math.max(1, box.maxX - box.minX);
    const bh = Math.max(1, box.maxY - box.minY);
    const scale = Math.min(maxScale, Math.max(0.01, (w - 2 * pad)) / bw, Math.max(0.01, (h - 2 * pad)) / bh);
    return {
      scale,
      ox: (w - bw * scale) / 2 - box.minX * scale,
      oy: (h - bh * scale) / 2 - box.minY * scale,
    };
  }

  root.CorvinGraphLayout = { islandLayout, worldBox, fitTransform, NODE_PITCH, ISLAND_GAP, RING_MARGIN };
})(typeof window !== "undefined" ? window : globalThis);
