// The knowledge graph (plugin ADR-0006): the island layout ported from the console, and the drawn view in a real Chromium - the whole
// graph is visible (nothing clipped at an edge), it fits on load, after a resize and with the Fit button, whatever the size.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try {
  chromium = createRequire(join(process.env.PLAYWRIGHT_DIR ?? root, "node_modules", "x.js"))("playwright").chromium;
} catch { /* skipped below */ }
const skip = !chromium && "playwright not available (set PLAYWRIGHT_DIR)";

// the layout module on its own (it has no DOM)
const GL = (() => {
  const box = {};
  new Function("window", readFileSync(join(root, "shared/webview/graph-layout.js"), "utf8"))(box);
  return box.CorvinGraphLayout;
})();

/** `clusters` linked groups of `size` entries each (a ring plus a hub) and `loose` entries without a link. */
function sample(clusters, size, loose) {
  const nodes = [], edges = [];
  for (let c = 0; c < clusters; c++) {
    for (let i = 0; i < size; i++) nodes.push({ id: `c${c}-${i}`, label: `ADR-${c}${String(i).padStart(2, "0")}`, title: `Entry ${c}.${i}`, type: i === 0 ? "decision" : "concept", status: ["accepted", "proposed", "done", "open"][(c + i) % 4] });
    for (let i = 1; i < size; i++) edges.push({ from_id: `c${c}-0`, to_id: `c${c}-${i}`, relation: "related" }, { from_id: `c${c}-${i}`, to_id: `c${c}-${(i % (size - 1)) + 1}`, relation: "related" });
  }
  for (let i = 0; i < loose; i++) nodes.push({ id: `l${i}`, label: `NOTE-${i}`, title: `Loose ${i}`, type: "note", status: "proposed" });
  return { nodes, edges };
}

test("islands: linked groups become islands, loose entries share one, no two islands touch and no two entries overlap", () => {
  const { nodes, edges } = sample(4, 12, 9);
  const lay = GL.islandLayout(nodes, edges);
  assert.equal(lay.positions.size, nodes.length);
  assert.equal(lay.islands.filter((i) => !i.loose).length, 4);
  assert.equal(lay.islands.filter((i) => i.loose).length, 1);
  assert.equal(lay.islands.find((i) => i.loose).count, 9);
  for (let a = 0; a < lay.islands.length; a++) for (let b = a + 1; b < lay.islands.length; b++) {
    const A = lay.islands[a], B = lay.islands[b];
    assert.ok(Math.hypot(A.cx - B.cx, A.cy - B.cy) >= A.r + B.r + GL.ISLAND_GAP - 1e-6, "islands keep their gap");
  }
  const pts = [...lay.positions.values()];
  let min = Infinity;
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) min = Math.min(min, Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y));
  assert.ok(min >= GL.NODE_PITCH * 0.55, `entries keep their distance (${min.toFixed(1)})`);
});

test("islands: the same graph always gives the same picture, and empty or single-entry graphs do not break", () => {
  const { nodes, edges } = sample(3, 8, 5);
  const a = GL.islandLayout(nodes, edges), b = GL.islandLayout([...nodes].reverse(), [...edges].reverse());
  for (const [id, p] of a.positions) assert.deepEqual(b.positions.get(id), p, id);
  assert.equal(GL.islandLayout([], []).positions.size, 0);
  const one = GL.islandLayout([{ id: "x", label: "X" }], []);
  assert.equal(one.positions.size, 1);
  assert.ok(Number.isFinite(GL.fitTransform(GL.worldBox(one, 12, 26), 300, 200, 22, 1.4).scale));
});

test("fit: the whole box lands inside the view with the padding on every side, for any view shape", () => {
  const { nodes, edges } = sample(6, 20, 40);
  const lay = GL.islandLayout(nodes, edges);
  const box = GL.worldBox(lay, 12, 26);
  for (const [w, h] of [[300, 260], [520, 300], [200, 600], [1200, 700], [90, 90]]) {
    const t = GL.fitTransform(box, w, h, 22, 1.4);
    const x0 = box.minX * t.scale + t.ox, x1 = box.maxX * t.scale + t.ox, y0 = box.minY * t.scale + t.oy, y1 = box.maxY * t.scale + t.oy;
    const pad = w < 100 ? 0 : 22 - 0.5;
    assert.ok(x0 >= pad && y0 >= pad && x1 <= w - pad && y1 <= h - pad, `${w}x${h}: [${x0.toFixed(1)},${y0.toFixed(1)}]-[${x1.toFixed(1)},${y1.toFixed(1)}]`);
    assert.ok(t.scale <= 1.4);
  }
});

const html = readFileSync(join(root, "vscode/media/chat.html"), "utf8")
  .split("{{NONCE}}").join("testnonce123").split("{{THEME_CSS}}").join("");

async function openGraph(t, clusters, size, loose, viewport = { width: 520, height: 760 }) {
  const { nodes, edges } = sample(clusters, size, loose);
  const FIX = {
    "GET /v1/console/projects": { projects: [{ id: "demo", title: "Demo", path: "/p/demo", template: "software-development" }] },
    "GET /v1/console/task-tracking/items?scope=project:demo": { items: [] },
    "GET /v1/console/plugins/corvin-knowledge/graph?project=demo": { graph_state: "ok", repo_path: "/p/demo/docs", entities: nodes, relations: edges },
  };
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript((fix) => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => {
      window.__posted.push(m);
      if (m.type === "api") {
        const key = `${m.method} ${m.path}`;
        setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: key in fix ? { type: "apiResult", id: m.id, ok: true, data: fix[key] } : { type: "apiResult", id: m.id, ok: false, error: { message: `no fixture for ${key}` } } })), 5);
      }
    } });
  }, FIX);
  await page.route("http://corvin.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://corvin.test/");
  const send = (msg) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), msg);
  await send({ type: "state", conn: "connected", sid: "s1", sessions: [{ sid: "s1", title: "IDE chat" }] });
  await send({ type: "wbContext", attached: { id: "demo", title: "Demo" }, folder: { id: "demo" }, sep: "/" });
  await page.click('#tabs [data-view="kb"]');
  await page.waitForSelector("#kb-list .wb-row");
  // the graph shows the whole (filtered) graph up to 250 entries; larger ones show the top matches, so keep the fixtures below that
  return { page, send, errors };
}

/** Where the drawn pixels are: the bounding box of everything not transparent, and whether anything touches the outer 2px. */
const inked = (page) => page.evaluate(() => {
  const c = document.getElementById("kb-graph");
  const w = c.width, h = c.height;
  const d = c.getContext("2d").getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1, edge = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!d[(y * w + x) * 4 + 3]) continue;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) edge++;
  }
  return { w, h, x0, y0, x1, y1, edge, dpr: window.devicePixelRatio };
});

test("the graph fits the view on load: nothing is cut off at an edge, and it uses the space", { skip }, async (t) => {
  const { page, errors } = await openGraph(t, 5, 18, 30);              // 5 islands + loose = 120 entries
  const k = await inked(page);
  assert.equal(k.edge, 0, `nothing touches the border (${JSON.stringify(k)})`);
  assert.ok(k.x0 >= 4 && k.y0 >= 4 && k.x1 <= k.w - 4 && k.y1 <= k.h - 4, JSON.stringify(k));
  assert.ok((k.x1 - k.x0) > k.w * 0.45 || (k.y1 - k.y0) > k.h * 0.45, `the picture fills the view, not a corner (${JSON.stringify(k)})`);
  assert.ok(await page.isVisible("#kb-zoom-in") && await page.isVisible("#kb-fit"));
  assert.match(await page.textContent("#kb-legend"), /accepted/);
  assert.deepEqual(errors, []);
});

test("a resize fits it again; zoom and pan can lose the picture, the Fit button and a double click bring all of it back", { skip }, async (t) => {
  const { page } = await openGraph(t, 4, 14, 20, { width: 700, height: 760 });
  await page.setViewportSize({ width: 360, height: 700 });              // a narrow side bar
  await page.waitForTimeout(150);
  let k = await inked(page);
  assert.equal(k.edge, 0, `narrow: ${JSON.stringify(k)}`);
  assert.ok(k.x1 <= k.w - 4 && k.x0 >= 4);
  for (let i = 0; i < 4; i++) await page.click("#kb-zoom-in");
  const zoomed = await inked(page);
  assert.ok(zoomed.edge > 0 || zoomed.x1 - zoomed.x0 > k.x1 - k.x0, "zoomed in: part of it is outside the view (that is what zoom is)");
  await page.click("#kb-fit");
  k = await inked(page);
  assert.equal(k.edge, 0, `Fit brings it all back: ${JSON.stringify(k)}`);
  await page.mouse.move(100, 400);
  await page.mouse.wheel(0, -600);
  await page.dblclick("#kb-graph", { position: { x: 4, y: 4 } });      // an empty corner: a double click on an entry would open it
  await page.waitForTimeout(150);
  k = await inked(page);
  assert.equal(k.edge, 0, `a double click fits too: ${JSON.stringify(k)}`);
});

test("one entry, and many small islands, also fit", { skip }, async (t) => {
  for (const [c, s, l] of [[0, 0, 1], [30, 3, 0], [1, 40, 0]]) {
    const { page } = await openGraph(t, c, s, l);
    const k = await inked(page);
    assert.ok(k.x1 > 0, "something is drawn");
    assert.equal(k.edge, 0, `${c}x${s}+${l}: ${JSON.stringify(k)}`);
  }
});

test("clicking an entry still opens it in the reader", { skip }, async (t) => {
  const { page } = await openGraph(t, 2, 6, 3);
  const pos = await page.evaluate(() => { const r = document.getElementById("kb-graph").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, left: r.left, top: r.top }; });
  let hit = false;
  for (let gy = 6; gy < pos.h && !hit; gy += 9) for (let gx = 6; gx < pos.w && !hit; gx += 9) {
    await page.mouse.move(pos.left + gx, pos.top + gy);
    if (await page.evaluate(() => document.getElementById("kb-graph").style.cursor === "pointer")) { await page.mouse.down(); await page.mouse.up(); hit = true; }
  }
  assert.ok(hit, "an entry can be found and clicked");
  await page.waitForSelector("#reader:not([hidden])", { timeout: 3000 }).catch(() => {});
  assert.ok(await page.evaluate(() => window.__posted.some((m) => m.type === "api" && /corvin-knowledge\/doc\//.test(m.path))), "the reader asked for the document");
});
