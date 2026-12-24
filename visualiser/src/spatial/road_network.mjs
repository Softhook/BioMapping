/**
 * Road network for Street view: the OpenStreetMap ways a person can walk
 * along, joined where they share a node, so a street drawn with a few clicks
 * can follow the real road between them.
 *
 * Pure maths in a flat metre grid (StreetStrip.frame). Built from the
 * reconstructed OSM geometry the app already loads for the walks
 * (analyzer.osmGeoms: { ways, nodeMap }).
 *
 * Pavements drawn as their own ways (footway=sidewalk) and the crossings
 * between them are left out: they run beside the road, and a street that
 * hopped between road and pavement would zigzag for nothing. Ways nobody
 * walks on (motorways, ones being built or only planned) are left out too.
 */

const SKIP_HIGHWAY = new Set([
  'motorway',
  'motorway_link',
  'proposed',
  'construction',
  'abandoned',
  'disused',
  'raceway',
  'bus_guideway',
  'platform',
  'elevator',
  'corridor',
  'services',
  'rest_area',
]);
const SKIP_FOOTWAY = new Set(['sidewalk', 'crossing']);

/** Smallest-first queue of [cost, node] for the shortest-path search. */
class Heap {
  constructor() {
    this.cost = [];
    this.node = [];
  }
  get size() {
    return this.cost.length;
  }
  push(c, n) {
    const { cost, node } = this;
    let i = cost.length;
    cost.push(c);
    node.push(n);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (cost[p] <= c) break;
      cost[i] = cost[p];
      node[i] = node[p];
      i = p;
    }
    cost[i] = c;
    node[i] = n;
  }
  pop() {
    const { cost, node } = this;
    const top = node[0];
    const c = cost.pop();
    const n = node.pop();
    if (cost.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= cost.length) break;
        const r = l + 1;
        const m = r < cost.length && cost[r] < cost[l] ? r : l;
        if (cost[m] >= c) break;
        cost[i] = cost[m];
        node[i] = node[m];
        i = m;
      }
      cost[i] = c;
      node[i] = n;
    }
    return top;
  }
}

export const RoadNetwork = {
  /** A click this close to a road lands on it; further away it stays put. */
  SNAP_M: 40,
  GRID_M: 40,

  /** True for an OSM way a walker can follow along a street. */
  isWalkable(way) {
    const t = way?.tags;
    if (!t?.highway || SKIP_HIGHWAY.has(t.highway)) return false;
    if (t.highway === 'footway' && SKIP_FOOTWAY.has(t.footway)) return false;
    if (t.area === 'yes') return false;
    return true;
  },

  /**
   * The network from one or more osmGeoms ({ ways, nodeMap }), in `frame`'s
   * metres. Ways repeated across walks (same id) are taken once.
   */
  build(geomsList, frame) {
    const index = new Map();
    const xs = [];
    const ys = [];
    const adj = [];
    const segs = [];
    const seen = new Set();
    const nodeOf = (id, c) => {
      let k = index.get(id);
      if (k === undefined) {
        k = xs.length;
        index.set(id, k);
        const q = frame.toXY(c.lat, c.lon);
        xs.push(q.x);
        ys.push(q.y);
        adj.push([]);
      }
      return k;
    };
    for (const geoms of geomsList) {
      if (!geoms?.ways || !geoms.nodeMap) continue;
      for (const way of geoms.ways) {
        if (seen.has(way.id) || !this.isWalkable(way) || !way.nodes) continue;
        seen.add(way.id);
        let prev = -1;
        for (const id of way.nodes) {
          const c = geoms.nodeMap.get(id);
          if (!c) {
            prev = -1;
            continue;
          }
          const k = nodeOf(id, c);
          if (prev >= 0 && prev !== k) {
            const len = Math.hypot(xs[k] - xs[prev], ys[k] - ys[prev]);
            adj[prev].push(k, len);
            adj[k].push(prev, len);
            segs.push(prev, k);
          }
          prev = k;
        }
      }
    }
    const net = { xs, ys, adj, segs, grid: new Map() };
    const G = this.GRID_M;
    for (let s = 0; s < segs.length; s += 2) {
      const a = segs[s];
      const b = segs[s + 1];
      const x0 = Math.floor(Math.min(xs[a], xs[b]) / G);
      const x1 = Math.floor(Math.max(xs[a], xs[b]) / G);
      const y0 = Math.floor(Math.min(ys[a], ys[b]) / G);
      const y1 = Math.floor(Math.max(ys[a], ys[b]) / G);
      for (let gx = x0; gx <= x1; gx++)
        for (let gy = y0; gy <= y1; gy++) {
          const key = `${gx},${gy}`;
          let cell = net.grid.get(key);
          if (!cell) {
            cell = [];
            net.grid.set(key, cell);
          }
          cell.push(s);
        }
    }
    return net;
  },

  /** Number of road pieces (for "no roads here" checks). */
  size(net) {
    return net ? net.segs.length / 2 : 0;
  },

  /**
   * The nearest place on a road within SNAP_M of q:
   * { seg, u, x, y, d } (u = how far along that piece, 0–1), or null.
   */
  snap(net, q) {
    if (!net) return null;
    const G = this.GRID_M;
    const gx = Math.floor(q.x / G);
    const gy = Math.floor(q.y / G);
    const { xs, ys, segs } = net;
    let best = null;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const list = net.grid.get(`${gx + dx},${gy + dy}`);
        if (!list) continue;
        for (const s of list) {
          const a = segs[s];
          const b = segs[s + 1];
          const ex = xs[b] - xs[a];
          const ey = ys[b] - ys[a];
          const L2 = ex * ex + ey * ey || 1e-9;
          const u = Math.max(
            0,
            Math.min(1, ((q.x - xs[a]) * ex + (q.y - ys[a]) * ey) / L2),
          );
          const x = xs[a] + u * ex;
          const y = ys[a] + u * ey;
          const d = Math.hypot(q.x - x, q.y - y);
          if (d <= this.SNAP_M && (!best || d < best.d))
            best = { seg: s, u, x, y, d };
        }
      }
    return best;
  },

  /**
   * The shortest way along the roads from snap `p` to snap `q`, as metre
   * points from p to q; null when no road joins them.
   */
  route(net, p, q) {
    const { xs, ys, adj, segs } = net;
    const A = -1; // the start, before the first road node
    const pA = segs[p.seg];
    const pB = segs[p.seg + 1];
    const qA = segs[q.seg];
    const qB = segs[q.seg + 1];
    const lenOf = (a, b) => Math.hypot(xs[b] - xs[a], ys[b] - ys[a]);
    // Both on the same piece of road: straight along it.
    if (p.seg === q.seg)
      return [
        { x: p.x, y: p.y },
        { x: q.x, y: q.y },
      ];
    const dist = new Map();
    const prev = new Map();
    const heap = new Heap();
    const lp = lenOf(pA, pB);
    const lq = lenOf(qA, qB);
    // From the start, along its own piece to either end.
    const start = [
      [pA, p.u * lp],
      [pB, (1 - p.u) * lp],
    ];
    for (const [k, c] of start) {
      const prevDist = dist.get(k);
      if (prevDist === undefined || c < prevDist) {
        dist.set(k, c);
        prev.set(k, A);
        heap.push(c, k);
      }
    }
    // Either end of the target's piece leads on to the target itself.
    const toB = new Map([
      [qA, q.u * lq],
      [qB, (1 - q.u) * lq],
    ]);
    let found = Infinity;
    let via = -1;
    const done = new Set();
    while (heap.size) {
      const k = heap.pop();
      if (done.has(k)) continue;
      done.add(k);
      const dk = dist.get(k);
      if (dk >= found) break;
      const goalCost = toB.get(k);
      if (goalCost !== undefined && dk + goalCost < found) {
        found = dk + goalCost;
        via = k;
      }
      const list = adj[k];
      for (let i = 0; i < list.length; i += 2) {
        const m = list[i];
        const c = dk + list[i + 1];
        const prevDist = dist.get(m);
        if (prevDist === undefined || c < prevDist) {
          dist.set(m, c);
          prev.set(m, k);
          heap.push(c, m);
        }
      }
    }
    if (via < 0) return null;
    const ids = [];
    for (let k = via; k !== A; k = prev.get(k)) ids.push(k);
    ids.reverse();
    return [
      { x: p.x, y: p.y },
      ...ids.map((k) => ({ x: xs[k], y: ys[k] })),
      { x: q.x, y: q.y },
    ].filter(
      (pt, i, arr) => i === 0 || pt.x !== arr[i - 1].x || pt.y !== arr[i - 1].y,
    );
  },
};
