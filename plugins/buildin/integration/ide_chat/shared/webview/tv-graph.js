// The graph view of the task switcher (plugin ADR-0007): how one initiative was broken down, as a tidy top-down tree. Ported from the console's
// graph-view.tsx / graph-layout.ts (ADR-2060): the initiative on top, every level of its breakdown below, same-type leaf parts grouped in
// labelled frames, dependencies drawn across, prerequisites from outside the initiative in a column on the left. Read-only: it shows and opens.
//
// window.TaskViews.graphModel is the pure part (no DOM): choices, scope, layout, state counts, fit. The drawing is SVG with our own pan and zoom.
(function (root) {
  "use strict";
  const TV = root.TaskViews;
  if (!TV) return;

  // ---- the model --------------------------------------------------------------------------------------------------------------------
  // Smaller than the console's 240x76 nodes: this view lives in a 360-520 px side bar.
  const NODE_W = 168, NODE_H = 44;
  const GAP_X = 12;           // between sibling subtrees
  const GAP_LEVEL = 40;       // between a parent and its children
  const GRID_GAP_Y = 8;       // between grid rows
  const GROUP_AT = 3;         // this many parts or more -> same-type leaf parts are grouped in a frame
  const MAX_GRID_COLS = 12;
  const FRAME_PAD = 10, FRAME_LABEL = 16;
  const CLOSED = ["complete", "archived"];
  const CONTAINER_KINDS = new Set(["initiative", "epic", "story"]);
  const LOOSE_SCOPE = "__loose";
  const CATEGORY_LABEL = { gate: "Gate", checkpoint: "Checkpoint", precondition: "Precondition", criterion: "Criterion", adr: "Decision record" };

  const arr = (v) => (Array.isArray(v) ? v : []);
  const ids = (it) => String(it.id);
  const sortKey = (it) => (Number.isFinite(Number(it.sort_key)) ? Number(it.sort_key) : 0);
  const byOrder = (a, b) => sortKey(a) - sortKey(b) || ids(a).localeCompare(ids(b));
  const isContainer = (it) => TV.kindMeta(it.kind).container;

  /** Where an item stands right now: derived from status + dependencies + runs. An unknown status is "idle" and keeps its own label. */
  function nodeState(it) {
    if (Number(it.running_runs) > 0) return "running";
    if (CLOSED.includes(it.status)) return "done";
    if (it.status === "blocked") return "blocked";
    if (!(it.status in TV.STATUS_META)) return "idle";
    if (arr(it.waiting_on).length > 0) return "waiting";
    if (it.status === "in_progress") return "active";
    return "ready";
  }
  const STATE_META = {
    running: { label: "Running now", order: 0 }, active: { label: "In progress", order: 1 }, ready: { label: "Ready to start", order: 2 },
    waiting: { label: "Waiting on a dependency", order: 3 }, blocked: { label: "Blocked", order: 4 }, done: { label: "Done", order: 5 },
    idle: { label: "Other status", order: 6 },
  };
  /** The mark colour of a state, from the shared status colours; null = a hollow mark. */
  const STATE_FILL = { running: TV.COLORS.in_progress, active: TV.COLORS.in_progress, ready: null, waiting: null, blocked: TV.COLORS.blocked, done: TV.COLORS.complete, idle: null };

  function typeKey(it) { return it.category || it.kind; }
  function typeLabel(it) { return (it.category && CATEGORY_LABEL[it.category]) || TV.kindMeta(it.kind).label; }
  function typeName(key) { return CATEGORY_LABEL[key] || TV.kindMeta(key).label; }
  const IRREGULAR = { criterion: "criteria", dependency: "dependencies", story: "stories" };
  function plural(n, word) { const w = word.toLowerCase(); return `${n} ${n === 1 ? w : IRREGULAR[w] || (w.endsWith("s") ? w : `${w}s`)}`; }

  /** The top-level work items: parent missing or outside the list. */
  function topLevel(items) {
    const have = new Set(items.map(ids));
    return items.filter((i) => !i.parent_id || !have.has(String(i.parent_id)));
  }
  /** The graphs to choose from: every top-level container, plus the loose top-level work items as one more graph. */
  function graphChoices(items) {
    const tops = topLevel(items);
    const out = tops.filter((i) => CONTAINER_KINDS.has(i.kind)).map((i) => ({ id: ids(i), roots: [i] }));
    const loose = tops.filter((i) => !CONTAINER_KINDS.has(i.kind));
    if (loose.length) out.push({ id: LOOSE_SCOPE, roots: loose });
    return out;
  }
  function childrenMap(items) {
    const have = new Set(items.map(ids));
    const m = new Map();
    for (const it of items) if (it.parent_id && have.has(String(it.parent_id))) { const p = String(it.parent_id); (m.get(p) || m.set(p, []).get(p)).push(it); }
    return m;
  }
  function subtree(roots, kids) {
    const out = [], seen = new Set(), stack = [...roots];
    while (stack.length) {
      const it = stack.pop();
      if (seen.has(ids(it))) continue;
      seen.add(ids(it));
      out.push(it);
      for (const k of kids.get(ids(it)) || []) stack.push(k);
    }
    return out;
  }
  function scopeRoots(items, scope) {
    if (scope === LOOSE_SCOPE) return topLevel(items).filter((i) => !CONTAINER_KINDS.has(i.kind));
    return items.filter((i) => ids(i) === scope);
  }
  /** One graph's items (its subtree, optionally without closed work) plus one hop of outside prerequisites. */
  function scopeItems(items, scope, hideDone) {
    const kids = childrenMap(items);
    let picked = subtree(scopeRoots(items, scope), kids);
    if (hideDone) {
      const openBelow = (id, depth) => depth < 64 && (kids.get(id) || []).some((c) => !CLOSED.includes(c.status) || openBelow(ids(c), depth + 1));
      picked = picked.filter((i) => !CLOSED.includes(i.status) || openBelow(ids(i), 0));
    }
    const inside = new Set(picked.map(ids));
    const byId = new Map(items.map((i) => [ids(i), i]));
    const outside = [];
    for (const it of picked) for (const d of arr(it.depends_on)) {
      const dep = byId.get(String(d));
      if (dep && !inside.has(ids(dep))) { inside.add(ids(dep)); outside.push(dep); }
    }
    return [...picked, ...outside];
  }
  /** Ids a scope pulled in only as outside prerequisites. */
  function externalIds(items, scope) {
    const own = new Set(subtree(scopeRoots(items, scope), childrenMap(items)).map(ids));
    return new Set(scopeItems(items, scope, false).map(ids).filter((id) => !own.has(id)));
  }

  /**
   * Columns of a group of n parts so that the group is about `aspect` (width / height). The whole drawing should be about 1.3 wide, so a
   * parent that spreads its parts over several units hands each of them a share of that: five epics of 49 tasks become five narrow blocks,
   * one epic of 250 tasks one wide block.
   */
  const ASPECT = 1.3, MIN_ASPECT = 0.3;
  function gridCols(n, aspect) {
    const ratio = (NODE_H + GRID_GAP_Y) / (NODE_W + GAP_X);
    return Math.min(MAX_GRID_COLS, n, Math.max(1, Math.ceil(Math.sqrt(aspect * n * ratio))));
  }

  /**
   * Tidy top-down tree of `items` (one scope). Roots are the items whose parent is not in `items`; `external` ids go in a column left of them.
   * Positions depend on STRUCTURE only (ids, parents, dependencies, order), never on status, so a poll recolours without moving anything.
   * Returns { nodes:[{id,depth,x,y}], frames:[{id,parentId,groupKey,count,x,y,w,h}], edges:[{id,source,target,kind}], bounds, key }.
   */
  function treeLayout(items, external) {
    external = external || new Set();
    const sorted = [...items].sort(byOrder);
    const byId = new Map(sorted.map((i) => [ids(i), i]));
    const kids = new Map();
    const roots = [];
    for (const it of sorted) {
      const id = ids(it);
      if (external.has(id)) continue;
      const p = it.parent_id != null ? String(it.parent_id) : "";
      if (p && p !== id && byId.has(p) && !external.has(p)) (kids.get(p) || kids.set(p, []).get(p)).push(id);
      else roots.push(id);
    }
    const isLeaf = (id) => !(kids.get(id) || []).length;
    const blocks = new Map();
    const onPath = new Set();
    const measure = (id, aspect) => {
      const hit = blocks.get(id);
      if (hit) return hit;
      onPath.add(id);
      const ks = (kids.get(id) || []).filter((k) => !onPath.has(k));   // never recurse into a cycle
      // 1. which units: a framed group of same-type leaf parts, or a part with its own subtree
      const specs = [];
      if (ks.length >= GROUP_AT) {
        const groups = new Map();
        for (const k of ks) if (isLeaf(k)) { const key = typeKey(byId.get(k)); (groups.get(key) || groups.set(key, []).get(key)).push(k); }
        const emitted = new Set();
        for (const k of ks) {      // units in the order of their first part
          const g = isLeaf(k) ? groups.get(typeKey(byId.get(k))) : null;
          if (g && g.length >= 2) {
            const key = typeKey(byId.get(k));
            if (emitted.has(key)) continue;
            emitted.add(key);
            specs.push({ kind: "grid", key, ids: g });
          } else specs.push({ kind: "node", id: k });
        }
      } else for (const k of ks) specs.push({ kind: "node", id: k });
      // 2. their sizes, each with its share of the target aspect
      const share = Math.max(MIN_ASPECT, aspect / Math.max(1, specs.length));
      const units = specs.map((u) => {
        if (u.kind === "node") { const b = measure(u.id, share); return { kind: "node", id: u.id, w: b.w, h: b.h }; }
        const cols = gridCols(u.ids.length, share), rows = Math.ceil(u.ids.length / cols);
        return {
          kind: "grid", key: u.key, ids: u.ids, cols,
          w: cols * NODE_W + (cols - 1) * GAP_X + 2 * FRAME_PAD,
          h: rows * NODE_H + (rows - 1) * GRID_GAP_Y + 2 * FRAME_PAD + FRAME_LABEL,
        };
      });
      const unitsW = units.reduce((s, u) => s + u.w, 0) + Math.max(0, units.length - 1) * GAP_X;
      const b = { w: Math.max(NODE_W, unitsW), h: units.length ? NODE_H + GAP_LEVEL + Math.max(...units.map((u) => u.h)) : NODE_H, units, unitsW };
      onPath.delete(id);
      blocks.set(id, b);
      return b;
    };

    const nodes = [], frames = [], placed = new Set(), placedParent = new Map();
    const place = (id, x0, y0, depth) => {
      if (placed.has(id)) return;
      placed.add(id);
      const b = blocks.get(id) || measure(id, ASPECT);
      nodes.push({ id, depth, x: x0 + (b.w - NODE_W) / 2, y: y0 });
      const top = y0 + NODE_H + GAP_LEVEL;
      let x = x0 + (b.w - b.unitsW) / 2;
      for (const u of b.units) {
        if (u.kind === "node") { if (!placed.has(u.id)) placedParent.set(u.id, id); place(u.id, x, top, depth + 1); }
        else {
          const fid = `grid:${id}:${u.key}`;
          frames.push({ id: fid, parentId: id, groupKey: u.key, count: u.ids.length, partIds: u.ids, x, y: top, w: u.w, h: u.h });
          u.ids.forEach((k, i) => {
            placed.add(k);
            nodes.push({ id: k, depth: depth + 1, x: x + FRAME_PAD + (i % u.cols) * (NODE_W + GAP_X), y: top + FRAME_PAD + FRAME_LABEL + Math.floor(i / u.cols) * (NODE_H + GRID_GAP_Y) });
          });
        }
        x += u.w + GAP_X;
      }
    };
    let x = 0;
    const startRoot = (r) => { if (placed.has(r)) return; place(r, x, 0, 0); x += measure(r, ASPECT).w + GAP_X * 3; };
    for (const r of roots) startRoot(r);
    for (const it of sorted) if (!external.has(ids(it))) startRoot(ids(it));   // members of a parent cycle have no root: they start a tree of their own
    const ext = sorted.filter((i) => external.has(ids(i)));
    ext.forEach((it, i) => nodes.push({ id: ids(it), depth: -1, x: -(NODE_W + GAP_X * 4), y: i * (NODE_H + GRID_GAP_Y) }));

    // breakdown edges: parent -> part, or parent -> the frame around a grouped part
    const edges = [];
    const gridded = new Set();
    for (const f of frames) for (const k of f.partIds) gridded.add(k);
    for (const n of nodes) {
      if (gridded.has(n.id) || !placedParent.has(n.id)) continue;
      edges.push({ id: `h:${placedParent.get(n.id)}>${n.id}`, source: placedParent.get(n.id), target: n.id, kind: "hierarchy" });
    }
    for (const f of frames) edges.push({ id: `h:${f.parentId}>${f.id}`, source: f.parentId, target: f.id, kind: "hierarchy" });
    const have = new Set(sorted.map(ids));
    for (const it of sorted) for (const d of arr(it.depends_on)) {
      const dep = String(d);
      if (have.has(dep) && dep !== ids(it)) edges.push({ id: `d:${dep}>${ids(it)}`, source: dep, target: ids(it), kind: "dependency" });
    }

    // extent of everything drawn, dependency curves included
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const grow = (ax, ay, bx, by) => { x0 = Math.min(x0, ax); y0 = Math.min(y0, ay); x1 = Math.max(x1, bx); y1 = Math.max(y1, by); };
    for (const n of nodes) grow(n.x, n.y, n.x + NODE_W, n.y + NODE_H);
    for (const f of frames) grow(f.x, f.y, f.x + f.w, f.y + f.h);
    const pos = new Map(nodes.map((n) => [n.id, n]));
    for (const e of edges) {
      if (e.kind !== "dependency") continue;
      const c = depCurve(pos.get(e.source), pos.get(e.target));
      if (!c) continue;
      for (let t = 0; t <= 1.0001; t += 0.1) { const p = bezier(c, t); grow(p[0], p[1], p[0], p[1]); }
    }
    if (!nodes.length) { x0 = y0 = 0; x1 = y1 = 1; }
    const key = [sorted.map((i) => `${ids(i)}<${i.parent_id == null ? "" : i.parent_id}<${arr(i.depends_on).join("+")}<${sortKey(i)}`).join(","), [...external].sort().join(",")].join("|");
    return { nodes, frames, edges, bounds: { x0, y0, x1, y1 }, key };
  }
  /** Bezier control points of a dependency: right side of the prerequisite -> left side of the dependent item. */
  function depCurve(s, t) {
    if (!s || !t) return null;
    const sx = s.x + NODE_W, sy = s.y + NODE_H / 2, tx = t.x, ty = t.y + NODE_H / 2;
    const off = Math.min(60, Math.max(24, Math.abs(tx - sx) / 2));
    return [[sx, sy], [sx + off, sy], [tx - off, ty], [tx, ty]];
  }
  function bezier(c, t) {
    const u = 1 - t, a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t;
    return [a * c[0][0] + b * c[1][0] + d * c[2][0] + e * c[3][0], a * c[0][1] + b * c[1][1] + d * c[2][1] + e * c[3][1]];
  }

  /** Counts per state over WORK items (containers summarise, they do not count). */
  function stateCounts(items) {
    const c = { running: 0, active: 0, ready: 0, waiting: 0, blocked: 0, done: 0, idle: 0 };
    for (const it of items) if (!isContainer(it)) c[nodeState(it)] += 1;
    return c;
  }
  /** Shape of one breakdown, for the header line. */
  function breakdownStats(layout, byId) {
    const inside = layout.nodes.filter((n) => n.depth >= 0);
    const per = new Map();
    for (const n of inside) { const it = byId.get(n.id); if (it && n.depth !== 0) per.set(typeKey(it), (per.get(typeKey(it)) || 0) + 1); }
    return {
      levels: inside.length ? Math.max(...inside.map((n) => n.depth)) + 1 : 0, items: inside.length,
      perKind: [...per.entries()].sort((a, b) => b[1] - a[1]), dependencies: layout.edges.filter((e) => e.kind === "dependency").length,
    };
  }
  /** The transform that puts `bounds` inside W x H with `pad` free on every side (never magnified above maxK); the box is centred. */
  function fitTransform(b, W, H, pad, maxK) {
    const w = Math.max(1, b.x1 - b.x0), h = Math.max(1, b.y1 - b.y0);
    const k = Math.max(0.01, Math.min((W - 2 * pad) / w, (H - 2 * pad) / h, maxK));
    return { k, tx: (W - w * k) / 2 - b.x0 * k, ty: (H - h * k) / 2 - b.y0 * k };
  }
  /** The graph to show first: where something runs, else the biggest. */
  function defaultScope(choices) {
    let best = null;
    for (const c of choices) if (!best || c.running > best.running || (c.running === best.running && c.items > best.items)) best = c;
    return best ? best.id : null;
  }
  function describeChoices(items) {
    const kids = childrenMap(items);
    return graphChoices(items).map((c) => {
      const all = subtree(c.roots, kids);
      const work = all.filter((i) => !isContainer(i));
      const root = c.roots.length === 1 ? c.roots[0] : null;
      return {
        id: c.id, root, title: root ? String(root.title || "Untitled") : "Items without an initiative",
        items: all.length, work: work.length, done: work.filter((i) => CLOSED.includes(i.status)).length,
        running: all.filter((i) => Number(i.running_runs) > 0).length,
      };
    });
  }

  TV.graphModel = {
    NODE_W, NODE_H, GAP_X, GAP_LEVEL, FRAME_PAD, FRAME_LABEL, LOOSE_SCOPE, STATE_META, STATE_FILL,
    nodeState, graphChoices, describeChoices, defaultScope, scopeItems, externalIds, treeLayout, stateCounts, breakdownStats, fitTransform, depCurve, typeLabel,
  };

  // ---- the drawing ------------------------------------------------------------------------------------------------------------------
  const SVGNS = "http://www.w3.org/2000/svg";
  const PAD = 20;                  // free space around the whole graph, in screen px (>= 16)
  const K_MIN = 0.02, K_MAX = 3, K_FIT_MAX = 1;
  const LABEL_K = 0.5;             // labels are drawn from this zoom on; below it a node is its mark and its colour
  const remembered = new Map();    // project id -> { scope, hideDone, view }: a redraw (the filter, new data) keeps the graph that was open and the place in it

  const svgEl = (tag, attrs, text) => {
    const n = document.createElementNS(SVGNS, tag);
    if (attrs) for (const k of Object.keys(attrs)) n.setAttribute(k, String(attrs[k]));
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const f1 = (n) => Math.round(n * 10) / 10;

  TV.register("graph", (host, env) => {
    const items = env.items.filter((i) => i && i.id != null);
    const choices = describeChoices(items);
    if (!choices.length) { host.appendChild(TV.empty("No initiative to draw. Ask the chat to plan some, or open the list view.")); return { dispose() {} }; }

    const mem = remembered.get(env.pid) || {};
    let scope = choices.some((c) => c.id === mem.scope) ? mem.scope : defaultScope(choices);
    let hideDone = !!mem.hideDone;
    const filtering = !!(env.q || env.status);

    const wrap = TV.el("div", "tv-g");
    const bar = TV.el("div", "tv-g-bar");
    const select = TV.el("select", "tv-g-select");
    select.setAttribute("aria-label", "Initiative");
    for (const c of choices) {
      const o = TV.el("option", "", `${c.title} (${c.done}/${c.work} done${c.running ? `, ${c.running} running` : ""})`);
      o.value = c.id;
      o.title = c.title;
      select.appendChild(o);
    }
    select.value = scope;
    const btn = (text, label, cls) => { const b = TV.el("button", `tv-g-btn ${cls || ""}`, text); b.type = "button"; b.title = label; b.setAttribute("aria-label", label); return b; };
    const bOut = btn("−", "Zoom out", "tv-g-zoom"), bIn = btn("+", "Zoom in", "tv-g-zoom"), bFit = btn("Fit", "Fit the whole graph", "tv-g-fit");
    const bDone = btn("Hide done", "Hide finished work", "tv-g-done");
    bDone.setAttribute("aria-pressed", String(hideDone));
    bar.append(select, bOut, bIn, bFit, bDone);
    const info = TV.el("p", "tv-g-info muted");
    info.setAttribute("data-testid", "graph-breakdown");
    const surface = TV.el("div", "tv-g-surface");
    surface.setAttribute("role", "figure");
    const legend = TV.el("div", "tv-g-legend");
    legend.setAttribute("aria-label", "Legend");
    const hint = TV.el("p", "tv-g-hint muted", "Drag to move, wheel or +/− to zoom, double-click to fit. Click a box to read it.");
    wrap.append(bar, info, surface, legend, hint);
    host.appendChild(wrap);

    let svg = null, world = null, W = 0, H = 0, view = { k: 1, tx: 0, ty: 0 }, current = null, drag = null, swallow = false;
    let mctx = null, fontFam = "";
    const win = host.ownerDocument.defaultView || window;

    function fitText(text, maxPx, size, weight) {
      if (!mctx) return text.length * size * 0.56 <= maxPx ? text : text.slice(0, Math.max(1, Math.floor(maxPx / (size * 0.56)) - 1)) + "…";
      mctx.font = `${weight} ${size}px ${fontFam}`;
      if (mctx.measureText(text).width <= maxPx) return text;
      let lo = 0, hi = text.length;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (mctx.measureText(text.slice(0, mid).trimEnd() + "…").width <= maxPx) lo = mid; else hi = mid - 1; }
      return text.slice(0, lo).trimEnd() + "…";
    }
    function applyView() {
      if (!world) return;
      world.setAttribute("transform", `translate(${f1(view.tx)} ${f1(view.ty)}) scale(${view.k})`);
      svg.classList.toggle("tv-g-lo", view.k < LABEL_K);
    }
    function fit() {
      if (!current || W < 40 || H < 40) return;
      view = fitTransform(current.layout.bounds, W, H, PAD, K_FIT_MAX);
      remembered.set(env.pid, { scope, hideDone });
      applyView();
    }
    /** The person moved or zoomed: this place is kept until they fit the graph, choose another one or the area changes size. */
    function keepView() { remembered.set(env.pid, { scope, hideDone, view }); }
    function zoomAt(px, py, factor) {
      const k = Math.max(K_MIN, Math.min(K_MAX, view.k * factor));
      if (k === view.k) return;
      const r = k / view.k;
      view = { k, tx: px - (px - view.tx) * r, ty: py - (py - view.ty) * r };
      keepView();
      applyView();
    }

    function drawScope() {
      const choice = choices.find((c) => c.id === scope);
      const inScope = scopeItems(items, scope, hideDone);
      const external = externalIds(items, scope);
      const byId = new Map(inScope.map((i) => [ids(i), i]));
      const layout = treeLayout(inScope, external);
      const counts = stateCounts(inScope.filter((i) => !external.has(ids(i))));
      current = { layout, byId, external };

      surface.textContent = "";
      svg = svgEl("svg", { class: "tv-g-svg", width: "100%", height: "100%", role: "img", "aria-label": `Breakdown graph of ${choice.title}: ${layout.nodes.length} items` });
      svg.style.touchAction = "none";
      svg.style.setProperty("--tvg-blocked", TV.COLORS.blocked);
      svg.style.setProperty("--tvg-complete", TV.COLORS.complete);
      const defs = svgEl("defs");
      const marker = (id, color) => {
        const m = svgEl("marker", { id, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto" });
        m.appendChild(svgEl("path", { d: "M0 1 L10 5 L0 9 z", fill: color }));
        return m;
      };
      const uid = `tvg${Math.floor(Math.random() * 1e9)}`;
      defs.append(marker(`${uid}o`, TV.COLORS.blocked), marker(`${uid}m`, TV.COLORS.complete));
      world = svgEl("g", { class: "tv-g-world" });
      const gFrames = svgEl("g"), gHier = svgEl("g"), gDep = svgEl("g"), gNodes = svgEl("g");
      world.append(gFrames, gHier, gDep, gNodes);
      svg.append(defs, world);
      surface.appendChild(svg);

      const cs = win.getComputedStyle(svg);
      fontFam = cs.fontFamily || "sans-serif";
      try { mctx = mctx || document.createElement("canvas").getContext("2d"); } catch { mctx = null; }

      const pos = new Map(layout.nodes.map((n) => [n.id, n]));
      const frameById = new Map(layout.frames.map((f) => [f.id, f]));
      const dimmed = (it) => filtering && !env.visible(it);
      const dim = new Set();
      for (const n of layout.nodes) { const it = byId.get(n.id); if (it && dimmed(it)) dim.add(n.id); }

      for (const f of layout.frames) {
        const g = svgEl("g", { class: `tv-g-frame${f.partIds.every((k) => dim.has(k)) && dim.size ? " tv-g-dim" : ""}` });
        g.appendChild(svgEl("rect", { x: f.x, y: f.y, width: f.w, height: f.h, rx: 8, ry: 8 }));
        const label = fitText(plural(f.count, typeName(f.groupKey)), f.w - 16, 9.5, 600);
        g.appendChild(svgEl("text", { class: "tv-g-txt tv-g-flabel", x: f.x + 8, y: f.y + 12 }, label));
        gFrames.appendChild(g);
      }
      for (const e of layout.edges) {
        const s = pos.get(e.source) || frameById.get(e.source), t = pos.get(e.target) || frameById.get(e.target);
        if (!s || !t) continue;
        const dimEdge = dim.has(e.source) || dim.has(e.target);
        if (e.kind === "hierarchy") {
          const sx = s.x + NODE_W / 2, sy = s.y + NODE_H, tx = t.x + (t.w !== undefined ? t.w : NODE_W) / 2, ty = t.y, d = (ty - sy) / 2;
          gHier.appendChild(svgEl("path", { class: `tv-g-edge${dimEdge ? " tv-g-dim" : ""}`, d: `M${f1(sx)} ${f1(sy)}C${f1(sx)} ${f1(sy + d)} ${f1(tx)} ${f1(ty - d)} ${f1(tx)} ${f1(ty)}` }));
        } else {
          const c = depCurve(s, t);
          const src = byId.get(e.source);
          const open = !!src && !CLOSED.includes(src.status);
          const p = svgEl("path", {
            class: `tv-g-dep ${open ? "tv-g-dep-open" : "tv-g-dep-met"}${dimEdge ? " tv-g-dim" : ""}`,
            d: `M${f1(c[0][0])} ${f1(c[0][1])}C${f1(c[1][0])} ${f1(c[1][1])} ${f1(c[2][0])} ${f1(c[2][1])} ${f1(c[3][0])} ${f1(c[3][1])}`,
            "marker-end": `url(#${uid}${open ? "o" : "m"})`,
          });
          p.appendChild(svgEl("title", null, open ? "Waits for this" : "Dependency met"));
          gDep.appendChild(p);
        }
      }
      const tabbable = layout.nodes.length <= 80;
      for (const n of layout.nodes) {
        const it = byId.get(n.id);
        if (!it) continue;
        const state = nodeState(it), st = TV.statusMeta(it.status), ext = current.external.has(n.id);
        const full = String(it.title == null ? "" : it.title);
        const container = isContainer(it);
        const stateText = Number(it.running_runs) > 0 ? `${it.running_runs} running` : container || state === "idle" ? st.label : STATE_META[state].label;
        const g = svgEl("g", { class: `tv-g-node tv-g-st-${CSS_SAFE(it.status)}${container ? " tv-g-container" : ""}${n.depth === 0 ? " tv-g-root" : ""}${ext ? " tv-g-ext" : ""}${state === "done" ? " tv-g-done-node" : ""}${dim.has(n.id) ? " tv-g-dim" : ""}`, transform: `translate(${f1(n.x)} ${f1(n.y)})`, "data-id": ids(it), "data-state": state, "data-status": String(it.status) });
        if (st.fill) g.style.setProperty("--st", st.fill);
        if (tabbable) { g.setAttribute("tabindex", "0"); g.setAttribute("role", "button"); }
        g.setAttribute("aria-label", `${full}. ${typeLabel(it)}, ${stateText}`);
        g.appendChild(svgEl("title", null, [full, `${typeLabel(it)} · ${st.label}`, state !== "done" && state !== "idle" ? STATE_META[state].label : "", ext ? "Outside this initiative: something here waits for it" : "", ...arr(it.live_run_titles).map(String)].filter(Boolean).join("\n")));
        g.appendChild(svgEl("rect", { class: "tv-g-box", x: 0, y: 0, width: NODE_W, height: NODE_H, rx: 7, ry: 7 }));
        g.appendChild(svgEl("rect", { class: "tv-g-stripe", x: 0, y: 6, width: 3.5, height: NODE_H - 12, rx: 1.75 }));
        const mark = svgEl("g", { class: "tv-g-mark", transform: "translate(14 17)" });
        mark.appendChild(svgEl("circle", { r: 5.5 }));
        if (it.status === "complete") mark.appendChild(svgEl("path", { d: "M-2.6 0.2L-0.8 2.2L2.8 -2", class: "tv-g-glyph" }));
        else if (it.status === "blocked") mark.appendChild(svgEl("path", { d: "M-2.6 0H2.6", class: "tv-g-glyph" }));
        g.appendChild(mark);
        g.appendChild(svgEl("text", { class: "tv-g-txt tv-g-title", x: 26, y: 20 }, fitText(full || "Untitled", NODE_W - 26 - 8, 11.5, container ? 650 : 500)));
        g.appendChild(svgEl("text", { class: "tv-g-txt tv-g-sub", x: 26, y: 34 }, fitText(`${ext ? "External" : typeLabel(it)} · ${stateText}`, NODE_W - 26 - 8, 9.5, 400)));
        gNodes.appendChild(g);
      }

      // legend: the same counts as the console's "Where we are", each with its mark (never colour alone: the label and the count)
      legend.textContent = "";
      for (const s of Object.keys(STATE_META).sort((a, b) => STATE_META[a].order - STATE_META[b].order)) {
        if (!counts[s] && s === "idle") continue;
        const chip = TV.el("span", `tv-g-chip${counts[s] ? "" : " zero"}`);
        chip.setAttribute("data-state", s);
        chip.setAttribute("data-count", String(counts[s]));
        const sw = TV.el("span", `tv-g-sw tv-g-sw-${s}`);
        if (STATE_FILL[s]) sw.style.background = STATE_FILL[s];
        chip.append(sw, TV.el("span", "", STATE_META[s].label), TV.el("b", "", counts[s]));
        legend.appendChild(chip);
      }
      const stats = breakdownStats(layout, byId);
      const deps = stats.dependencies;
      info.textContent = `${choice.title} — ${plural(Math.max(0, stats.items - 1), "item")} over ${plural(Math.max(0, stats.levels - 1), "level")}${deps ? ` · ${plural(deps, "dependency")}` : ""}`;
      info.title = info.textContent;
      if (!layout.nodes.length) { surface.appendChild(TV.el("p", "tv-g-none muted", hideDone ? "Nothing open here. Turn off “Hide done” to see the finished breakdown." : "No items to draw.")); }
      const kept = remembered.get(env.pid);
      if (kept && kept.view && kept.scope === scope) { view = kept.view; applyView(); } else { applyView(); fit(); }
    }

    // ---- interaction
    function open(g) {
      const it = current && current.byId.get(g.getAttribute("data-id"));
      if (it) env.open(it);
    }
    const onClick = (e) => {
      if (swallow) return;
      const g = e.target.closest && e.target.closest(".tv-g-node");
      if (g) open(g);
    };
    const onKey = (e) => {
      const g = e.target.closest && e.target.closest(".tv-g-node");
      if (g && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); open(g); }
    };
    const onDown = (e) => {
      if (e.button !== 0 || !e.target.closest || !surface.contains(e.target)) return;
      drag = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty, moved: false };
    };
    const onMove = (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      view = { k: view.k, tx: drag.tx + dx, ty: drag.ty + dy };
      keepView();
      applyView();
    };
    const onUp = () => {
      if (!drag) return;
      swallow = drag.moved;
      drag = null;
      if (swallow) setTimeout(() => { swallow = false; }, 0);
    };
    const onWheel = (e) => {
      e.preventDefault();
      const r = surface.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-Math.max(-120, Math.min(120, e.deltaY)) * 0.0015));
    };
    const onDbl = (e) => { if (!(e.target.closest && e.target.closest(".tv-g-node"))) fit(); };
    surface.addEventListener("click", onClick);
    surface.addEventListener("keydown", onKey);
    surface.addEventListener("pointerdown", onDown);
    surface.addEventListener("wheel", onWheel, { passive: false });
    surface.addEventListener("dblclick", onDbl);
    win.addEventListener("pointermove", onMove);
    win.addEventListener("pointerup", onUp);
    win.addEventListener("pointercancel", onUp);
    const centre = () => ({ x: W / 2, y: H / 2 });
    bIn.addEventListener("click", () => { const c = centre(); zoomAt(c.x, c.y, 1.25); });
    bOut.addEventListener("click", () => { const c = centre(); zoomAt(c.x, c.y, 0.8); });
    bFit.addEventListener("click", fit);
    bDone.addEventListener("click", () => {
      hideDone = !hideDone;
      bDone.setAttribute("aria-pressed", String(hideDone));
      remembered.set(env.pid, { scope, hideDone });
      drawScope();
    });
    select.addEventListener("change", () => {
      scope = select.value;
      remembered.set(env.pid, { scope, hideDone });
      drawScope();
    });

    // the whole graph stays in view whenever the area changes size
    let ro = null;
    const measureArea = () => { const r = surface.getBoundingClientRect(); W = r.width; H = r.height; };
    measureArea();
    drawScope();
    if (typeof win.ResizeObserver === "function") {
      ro = new win.ResizeObserver(() => {
        const r = surface.getBoundingClientRect();
        if (Math.abs(r.width - W) < 0.5 && Math.abs(r.height - H) < 0.5) return;
        W = r.width; H = r.height;
        fit();
      });
      ro.observe(surface);
    }

    return {
      dispose() {
        if (ro) { ro.disconnect(); ro = null; }
        win.removeEventListener("pointermove", onMove);
        win.removeEventListener("pointerup", onUp);
        win.removeEventListener("pointercancel", onUp);
      },
    };
  });

  function CSS_SAFE(v) { return String(v == null ? "unknown" : v).replace(/[^a-z0-9_-]/gi, "_"); }
})(typeof window !== "undefined" ? window : globalThis);
