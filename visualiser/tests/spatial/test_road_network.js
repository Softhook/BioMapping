/**
 * Road network for Street view (src/spatial/road_network.mjs) on a small
 * made-up OSM street map: snapping a click to a road, the shortest way along
 * the roads, pavements drawn as their own ways left out, and no route between
 * roads that don't meet.
 */
const assert = require('node:assert');
const test = require('node:test');

const { RoadNetwork } = require('../../src/spatial/road_network.mjs');
const { StreetStrip } = require('../../src/spatial/street_strip.mjs');

const frame = StreetStrip.frame({ lat: 51.5, lon: -0.1 });

/**
 * osmGeoms from metre points: nodes { id: [x, y] }, ways [{ id, tags, nodes }].
 */
function geoms(nodes, ways) {
  const nodeMap = new Map();
  for (const [id, [x, y]] of Object.entries(nodes))
    nodeMap.set(Number(id), frame.toLatLon(x, y));
  return { nodeMap, ways };
}

const road = (id, nodes, tags = { highway: 'residential' }) => ({
  id,
  tags,
  nodes,
});

// An L-shaped road 1-2-3 (200 m east, then 200 m north), a side road 2-4
// south, a pavement beside the first stretch, and a separate road far away.
const town = geoms(
  {
    1: [0, 0],
    2: [200, 0],
    3: [200, 200],
    4: [200, -150],
    5: [0, 6],
    6: [200, 6],
    7: [1000, 1000],
    8: [1100, 1000],
  },
  [
    road(10, [1, 2, 3]),
    road(11, [2, 4]),
    road(12, [5, 6], { highway: 'footway', footway: 'sidewalk' }),
    road(13, [7, 8]),
    road(14, [7, 8], { highway: 'motorway' }),
  ],
);

const lengthOf = (pts) => {
  let s = 0;
  for (let i = 1; i < pts.length; i++)
    s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return s;
};

test('pavements drawn as their own ways and motorways are left out', () => {
  const net = RoadNetwork.build([town], frame);
  // 1-2, 2-3, 2-4 and 7-8: four pieces of road.
  assert.strictEqual(RoadNetwork.size(net), 4);
});

test('a click lands on the nearest road within 40 m, else nowhere', () => {
  const net = RoadNetwork.build([town], frame);
  const p = RoadNetwork.snap(net, { x: 100, y: 25 });
  assert.ok(Math.abs(p.x - 100) < 1e-6 && Math.abs(p.y) < 1e-6);
  assert.strictEqual(RoadNetwork.snap(net, { x: 100, y: 80 }), null);
});

test('two clicks either side of the corner follow the road round it', () => {
  const net = RoadNetwork.build([town], frame);
  const a = RoadNetwork.snap(net, { x: 50, y: 0 });
  const b = RoadNetwork.snap(net, { x: 200, y: 150 });
  const r = RoadNetwork.route(net, a, b);
  // 150 m to the corner, then 150 m north (not the 212 m diagonal).
  assert.ok(Math.abs(lengthOf(r) - 300) < 1e-6, `length ${lengthOf(r)}`);
  assert.ok(
    r.some((q) => Math.hypot(q.x - 200, q.y) < 1e-6),
    'goes through the corner',
  );
});

test('a route takes the shortest way, not a side road', () => {
  const net = RoadNetwork.build([town], frame);
  const a = RoadNetwork.snap(net, { x: 0, y: 0 });
  const b = RoadNetwork.snap(net, { x: 200, y: 200 });
  const r = RoadNetwork.route(net, a, b);
  assert.ok(Math.abs(lengthOf(r) - 400) < 1e-6);
  assert.ok(!r.some((q) => q.y < -1), 'never goes down the side road');
});

test('two points on the same piece of road are joined directly', () => {
  const net = RoadNetwork.build([town], frame);
  const a = RoadNetwork.snap(net, { x: 20, y: 0 });
  const b = RoadNetwork.snap(net, { x: 120, y: 0 });
  assert.strictEqual(RoadNetwork.route(net, a, b).length, 2);
});

test('roads that do not meet have no route', () => {
  const net = RoadNetwork.build([town], frame);
  const a = RoadNetwork.snap(net, { x: 50, y: 0 });
  const b = RoadNetwork.snap(net, { x: 1050, y: 1000 });
  assert.strictEqual(RoadNetwork.route(net, a, b), null);
});

test('the same way loaded with two walks is used once', () => {
  const net = RoadNetwork.build([town, town], frame);
  assert.strictEqual(RoadNetwork.size(net), 4);
});

test('on a tangle of streets the route is the shortest there is, point by point along roads', () => {
  // A 6 x 6 grid of corners, each nudged off its place, with a third of the
  // streets missing. The numbers come from a fixed sequence, the same each run.
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const N = 6;
  const nodes = {};
  for (let i = 0; i < N * N; i++)
    nodes[i + 1] = [
      (i % N) * 100 + rand() * 60,
      Math.floor(i / N) * 100 + rand() * 60,
    ];
  const ways = [];
  const best = Array.from({ length: N * N }, (_, i) =>
    Array.from({ length: N * N }, (_, j) => (i === j ? 0 : Infinity)),
  );
  const street = (i, j) => {
    if (rand() < 0.33) return;
    ways.push(road(100 + ways.length, [i + 1, j + 1]));
    const [x0, y0] = nodes[i + 1];
    const [x1, y1] = nodes[j + 1];
    best[i][j] = best[j][i] = Math.hypot(x1 - x0, y1 - y0);
  };
  for (let i = 0; i < N * N; i++) {
    if (i % N < N - 1) street(i, i + 1);
    if (i < N * (N - 1)) street(i, i + N);
  }
  const isStreet = best.map((row) => row.map(Number.isFinite));
  // Every pair's shortest distance the slow, simple way (Floyd-Warshall).
  for (let k = 0; k < N * N; k++)
    for (let i = 0; i < N * N; i++)
      for (let j = 0; j < N * N; j++)
        best[i][j] = Math.min(best[i][j], best[i][k] + best[k][j]);

  const net = RoadNetwork.build([geoms(nodes, ways)], frame);
  const xy = (i) => ({ x: nodes[i + 1][0], y: nodes[i + 1][1] });
  const cornerAt = (p) => {
    for (let i = 0; i < N * N; i++)
      if (Math.hypot(xy(i).x - p.x, xy(i).y - p.y) < 1e-3) return i;
    return -1;
  };
  let compared = 0;
  for (let i = 0; i < N * N; i++) {
    for (let j = i + 1; j < N * N; j += 3) {
      const a = RoadNetwork.snap(net, xy(i));
      const b = RoadNetwork.snap(net, xy(j));
      if (!a || !b) continue; // a corner with no street left
      const r = RoadNetwork.route(net, a, b);
      if (!Number.isFinite(best[i][j])) {
        assert.strictEqual(r, null, `${i} to ${j}: they do not meet`);
        continue;
      }
      assert.ok(
        Math.abs(lengthOf(r) - best[i][j]) < 1e-3,
        `${i} to ${j}: ${lengthOf(r)} m, shortest is ${best[i][j]} m`,
      );
      const corners = r.map(cornerAt);
      assert.strictEqual(corners[0], i);
      assert.strictEqual(corners.at(-1), j);
      for (let k = 1; k < corners.length; k++)
        assert.ok(isStreet[corners[k - 1]][corners[k]], `${corners}`);
      compared++;
    }
  }
  assert.ok(compared > 100, `${compared} routes compared`);
});
