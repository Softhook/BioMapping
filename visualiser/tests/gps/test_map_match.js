/**
 * Unit tests for map_match.mjs (MapMatcher) — pure HMM-Viterbi global
 * sequence map matching, no DOM/Leaflet dependency.
 *
 * Run: node --test tests/gps/test_map_match.js  (or `npm test` for the whole suite)
 */

const { assert, assertEq, assertClose } = require('../support/asserts.js');
const test = require('node:test');

// map_match.mjs references the global `GeoUtils` (bare identifier, not
// window.GeoUtils) for haversine distance — load the real implementation
// onto Node's `global` before requiring, same pattern as tests/osm/test_osm_enrichment.js.
global.GeoUtils = require('../../src/gps/geo_utils.mjs').GeoUtils;

const { BuildingAvoidance } = require('../../src/gps/building_avoidance.mjs');
const { MapMatcher } = require('../../src/gps/map_match.mjs');

const METERS_PER_DEG_LAT = 111320.0;

function metersToLatDeg(m) {
  return m / METERS_PER_DEG_LAT;
}

function way(id, coordinates, highway = 'residential') {
  return { type: 'way', id, tags: { highway }, coordinates };
}

// ─── match(): basic input handling ───────────────────────────────────────

test('match: empty evalPoints returns an empty Map', () => {
  const result = MapMatcher.match([], [], 50);
  assert.ok(result instanceof Map);
  assert.strictEqual(result.size, 0);
});

test('match: single point with no nearby roads passes through unchanged with alpha=0', () => {
  const raw = [{ time: 0 }];
  const evalPoints = [{ idx: 0, lat: 5, lon: 5, nearby: [] }];
  const result = MapMatcher.match(evalPoints, raw, 50);
  const r = result.get(0);
  assert.strictEqual(r.wayId, null);
  assert.strictEqual(r.alpha, 0);
  assert.strictEqual(r.lat, 5);
  assert.strictEqual(r.lon, 5);
  assert.strictEqual(r.dist, Infinity);
});

test('match: single point right on a road snaps with alpha near 1 and wayId set', () => {
  const w = way('W1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 0.001 },
  ]);
  const raw = [{ time: 0 }];
  const evalPoints = [{ idx: 0, lat: 0, lon: 0.0005, nearby: [w] }];
  const result = MapMatcher.match(evalPoints, raw, 50);
  const r = result.get(0);
  assert.strictEqual(r.wayId, 'W1');
  assert.ok(
    r.alpha > 0.99,
    `expected alpha ~1 for a fix exactly on the road, got ${r.alpha}`,
  );
  assert.ok(r.dist < 1e-6);
});

test('match: result Map keys are raw-array indices (pt.idx), not sequence position', () => {
  const w = way('W1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 0.001 },
  ]);
  const raw = [{ time: 0 }, {}, {}, { time: 3 }, { time: 4 }]; // idx 1,2 skipped from evalPoints
  const evalPoints = [
    { idx: 0, lat: 0, lon: 0.0, nearby: [w] },
    { idx: 3, lat: 0, lon: 0.0005, nearby: [w] },
    { idx: 4, lat: 0, lon: 0.001, nearby: [w] },
  ];
  const result = MapMatcher.match(evalPoints, raw, 50);
  assert.deepStrictEqual(
    [...result.keys()].sort((a, b) => a - b),
    [0, 3, 4],
  );
});

test('match: matchRadius override excludes roads outside the custom radius', () => {
  const w = way('W1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 0.001 },
  ]);
  const raw = [{ time: 0 }];
  // ~11 m off the road.
  const evalPoints = [
    { idx: 0, lat: metersToLatDeg(11), lon: 0.0005, nearby: [w] },
  ];
  const withDefault = MapMatcher.match(evalPoints, raw, 50).get(0);
  assert.strictEqual(withDefault.wayId, 'W1');

  const withTightRadius = MapMatcher.match(evalPoints, raw, 5).get(0);
  assert.strictEqual(
    withTightRadius.wayId,
    null,
    'a 5 m radius should exclude a road 11 m away',
  );
});

test('match: decoupled pullRadius keeps wayId matched via searchRadius while applying the tighter pull roll-off', () => {
  const m = metersToLatDeg;
  const w = way('W1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: m(100) },
  ]);
  const bldg = rectBuilding('B1', 4, 24, 10, 90);
  const raw = [{ time: 0 }, { time: 3 }, { time: 6 }];
  const evalPoints = [
    { idx: 0, lat: m(1), lon: m(20), nearby: [w, bldg] }, // within 2 m pullRadius → pulled
    { idx: 1, lat: m(3), lon: m(40), nearby: [w, bldg] }, // 3 m (> 2 m pullRadius), outside building → alpha=0, wayId still W1
    { idx: 2, lat: m(6), lon: m(60), nearby: [w, bldg] }, // 6 m (> 2 m pullRadius), 2 m inside building → pushed onto pavement
  ];

  const result = MapMatcher.match(evalPoints, raw, 25, null, 2);
  for (let i = 0; i < 3; i++) {
    assert.strictEqual(
      result.get(i).wayId,
      'W1',
      `point ${i} should stay matched to W1 via 25 m searchRadius`,
    );
  }
  assert.ok(
    result.get(0).alpha > 0.4 && result.get(0).alpha < 0.6,
    `point at 1 m with 2 m pullRadius should have alpha ~0.5 (got ${result.get(0).alpha})`,
  );
  assert.strictEqual(
    result.get(1).alpha,
    0,
    'point outside 2 m pullRadius and outside buildings should stay unpulled (alpha=0)',
  );
  assert.ok(
    !MapMatcher._pointInBuilding(result.get(2).lat, result.get(2).lon, bldg),
    'shallow building overlap should still be pushed onto pavement even at 2 m pullRadius',
  );
});

// ─── match(): connected multi-way path with a turn (synthetic road network) ─

test('match: sequence turning through two connected ways (L-shaped junction) snaps each leg correctly', () => {
  // Eastbound leg then a 90-degree turn north, sharing an exact junction
  // coordinate so the two ways are topologically connected.
  const wayA = way('A', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 0.0006 },
    { lat: 0, lon: 0.0012 },
  ]);
  const wayB = way('B', [
    { lat: 0, lon: 0.0012 },
    { lat: 0.0006, lon: 0.0012 },
    { lat: 0.0012, lon: 0.0012 },
  ]);
  const nearby = [wayA, wayB];

  const offset = metersToLatDeg(3); // ~3 m noisy lateral offset, well inside SIGMA_M-scale confidence

  const evalPoints = [
    { idx: 0, lat: offset, lon: 0.0, nearby }, // on A, offset north
    { idx: 1, lat: offset, lon: 0.0003, nearby },
    { idx: 2, lat: offset, lon: 0.0006, nearby },
    { idx: 3, lat: offset, lon: 0.0009, nearby },
    { idx: 4, lat: 0.0003, lon: 0.0012 + offset, nearby }, // on B, offset east
    { idx: 5, lat: 0.0006, lon: 0.0012 + offset, nearby },
    { idx: 6, lat: 0.0009, lon: 0.0012 + offset, nearby },
    { idx: 7, lat: 0.0012, lon: 0.0012 + offset, nearby },
  ];
  const raw = evalPoints.map((_, i) => ({ time: i }));

  const result = MapMatcher.match(evalPoints, raw, 50);
  assert.strictEqual(result.size, 8);

  for (const idx of [0, 1, 2, 3]) {
    const r = result.get(idx);
    assert.strictEqual(
      r.wayId,
      'A',
      `point ${idx} should snap to way A (before the turn)`,
    );
    assert.ok(
      r.alpha > 0.8,
      `point ${idx} should have high snap confidence, got alpha=${r.alpha}`,
    );
  }
  for (const idx of [4, 5, 6, 7]) {
    const r = result.get(idx);
    assert.strictEqual(
      r.wayId,
      'B',
      `point ${idx} should snap to way B (after the turn)`,
    );
    assert.ok(
      r.alpha > 0.8,
      `point ${idx} should have high snap confidence, got alpha=${r.alpha}`,
    );
  }
});

test('match: one noisy GPS fix near a disconnected side street does not pull the path off the main road', () => {
  // This exercises the exact invariant documented at the top of map_match.mjs:
  // "One noisy GPS fix near a side street won't pull the path off the main
  // road if all other fixes are clearly on the main road." The decoy way is
  // geometrically closer to the noisy fix than the main road is, but it is
  // NOT topologically connected to the main way (endpoints >5 m apart), so
  // detouring onto it and back costs two DISCONNECTED_PENALTY_M transitions
  // — vastly outweighing the small emission-probability gain.
  const wayMain = way('MAIN', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 0.0015 },
  ]);
  const decoyLat = -metersToLatDeg(20); // 20 m south, parallel, disconnected
  const wayDecoy = way('DECOY', [
    { lat: decoyLat, lon: 0 },
    { lat: decoyLat, lon: 0.0015 },
  ]);
  const nearby = [wayMain, wayDecoy];

  const mainOffset = metersToLatDeg(3); // trace normally hugs the main road, 3 m off
  const noisyLat = decoyLat + metersToLatDeg(3); // but fix #2 drifts to within 3 m of the decoy

  const evalPoints = [
    { idx: 0, lat: mainOffset, lon: 0.0, nearby },
    { idx: 1, lat: mainOffset, lon: 0.0003, nearby },
    { idx: 2, lat: noisyLat, lon: 0.0006, nearby }, // noisy fix, much closer to the decoy
    { idx: 3, lat: mainOffset, lon: 0.0009, nearby },
    { idx: 4, lat: mainOffset, lon: 0.0012, nearby },
  ];
  const raw = evalPoints.map((_, i) => ({ time: i }));

  const result = MapMatcher.match(evalPoints, raw, 50);

  for (const idx of [0, 1, 2, 3, 4]) {
    assert.strictEqual(
      result.get(idx).wayId,
      'MAIN',
      `point ${idx} should stay on MAIN despite fix 2's proximity to the disconnected decoy`,
    );
  }
});

test('match: a large time gap (> MAX_GAP_S) breaks the Markov chain instead of forcing a transition', () => {
  // Two clusters of points on two *unrelated*, far-apart, disconnected roads,
  // separated by a 100 s gap (> MAX_GAP_S=30). Each point should still snap
  // to its own nearby road (emission-only) rather than being dragged toward
  // consistency with the other cluster's road.
  const wayA = way('A', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 0.001 },
  ]);
  const wayB = way('B', [
    { lat: 1, lon: 1 },
    { lat: 1, lon: 1.001 },
  ]);

  const evalPoints = [
    { idx: 0, lat: 0, lon: 0.0002, nearby: [wayA] },
    { idx: 1, lat: 0, lon: 0.0005, nearby: [wayA] },
    { idx: 2, lat: 1, lon: 1.0002, nearby: [wayB] },
    { idx: 3, lat: 1, lon: 1.0005, nearby: [wayB] },
  ];
  const raw = [{ time: 0 }, { time: 1 }, { time: 101 }, { time: 102 }];

  const result = MapMatcher.match(evalPoints, raw, 50);
  assert.strictEqual(result.get(0).wayId, 'A');
  assert.strictEqual(result.get(1).wayId, 'A');
  assert.strictEqual(result.get(2).wayId, 'B');
  assert.strictEqual(result.get(3).wayId, 'B');
});

test('match: a gap point with zero candidates does not corrupt the rest of the sequence (backtrace safeguard)', () => {
  const w = way('A', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 0.001 },
  ]);
  const evalPoints = [
    { idx: 0, lat: 0, lon: 0.0002, nearby: [w] },
    { idx: 1, lat: 9, lon: 9, nearby: [] }, // stranded far from any road
    { idx: 2, lat: 0, lon: 0.0008, nearby: [w] },
  ];
  const raw = evalPoints.map((_, i) => ({ time: i }));

  assert.doesNotThrow(() => {
    const result = MapMatcher.match(evalPoints, raw, 50);
    assert.strictEqual(result.size, 3);
    assert.strictEqual(result.get(0).wayId, 'A');
    assert.strictEqual(result.get(1).wayId, null);
    assert.strictEqual(result.get(2).wayId, 'A');
  });
});

test('match: road-class penalty breaks an EXACT distance tie in favour of a footway over a residential road', () => {
  // _logEmit deliberately ignores road class (see its docstring — "excluded
  // ... to avoid double-counting"), so class only affects effDist-based
  // candidate ORDERING, not the Viterbi score itself. With a single eval
  // point, a genuine dist tie leaves both candidates with an identical
  // emission log-prob, so the backtrace's strict `>` comparison picks
  // whichever candidate sorted first — and effDist sorts the footway first
  // thanks to its -8 m class bonus. This test documents that tie-break
  // mechanism; it is NOT evidence that class preference survives a real
  // distance difference (see the "does not override" test below for that).
  const residential = way(
    'RES',
    [
      { lat: metersToLatDeg(9), lon: 0 },
      { lat: metersToLatDeg(9), lon: 0.001 },
    ],
    'residential',
  );
  const footway = way(
    'FOOT',
    [
      { lat: -metersToLatDeg(9), lon: 0 },
      { lat: -metersToLatDeg(9), lon: 0.001 },
    ],
    'footway',
  );
  const raw = [{ time: 0 }];
  const evalPoints = [
    { idx: 0, lat: 0, lon: 0.0005, nearby: [residential, footway] },
  ];

  const result = MapMatcher.match(evalPoints, raw, 50);
  assert.strictEqual(result.get(0).wayId, 'FOOT');
});

test('match: road-class penalty does NOT override a real distance difference in the final match', () => {
  // Companion to the tie-break test above: once the raw perpendicular
  // distances actually differ, _logEmit's pure-distance Gaussian dominates
  // and the closer road wins regardless of class, even though the farther
  // footway still sorts first in the effDist-ranked candidate list.
  const residential = way(
    'RES',
    [
      { lat: metersToLatDeg(2), lon: 0 },
      { lat: metersToLatDeg(2), lon: 0.001 },
    ],
    'residential',
  );
  const footway = way(
    'FOOT',
    [
      { lat: -metersToLatDeg(8), lon: 0 },
      { lat: -metersToLatDeg(8), lon: 0.001 },
    ],
    'footway',
  );
  const raw = [{ time: 0 }];
  const evalPoints = [
    { idx: 0, lat: 0, lon: 0.0005, nearby: [residential, footway] },
  ];

  const cands = MapMatcher._getCandidates(
    0,
    0.0005,
    [residential, footway],
    50,
    NaN,
    NaN,
  );
  assert.strictEqual(
    cands[0].wayId,
    'FOOT',
    'sanity check: the farther footway should still rank first by effDist',
  );

  const result = MapMatcher.match(evalPoints, raw, 50);
  assert.strictEqual(
    result.get(0).wayId,
    'RES',
    'the genuinely closer road should win the actual match despite ranking second',
  );
});

test('match: non-highway / malformed geometries in `nearby` are ignored, not crashed on', () => {
  const notAWay = { type: 'node', tags: {}, coordinates: [] };
  const noHighwayTag = {
    type: 'way',
    tags: {},
    coordinates: [
      { lat: 0, lon: 0 },
      { lat: 0, lon: 0.001 },
    ],
  };
  const tooFewCoords = way('SHORT', [{ lat: 0, lon: 0 }]);
  const w = way('OK', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 0.001 },
  ]);

  const raw = [{ time: 0 }];
  const evalPoints = [
    {
      idx: 0,
      lat: 0,
      lon: 0.0005,
      nearby: [notAWay, noHighwayTag, tooFewCoords, w],
    },
  ];

  assert.doesNotThrow(() => {
    const result = MapMatcher.match(evalPoints, raw, 50);
    assert.strictEqual(result.get(0).wayId, 'OK');
  });
});

test('match: speed/course-aware candidate ranking breaks an EXACT distance tie in favour of the heading-aligned segment', () => {
  // Same tie-break mechanism as the road-class test above: _logEmit ignores
  // bearingDiffRad entirely (by design, see its docstring), so heading only
  // shifts effDist-based candidate ORDERING. With both ways passing exactly
  // through the fix (dist=0 for each), the emission scores are identical and
  // the backtrace's strict `>` falls through to whichever candidate sorted
  // first — which effDist puts as the heading-aligned one.
  const eastWest = way('EW', [
    { lat: 0, lon: -0.001 },
    { lat: 0, lon: 0.001 },
  ]);
  const northSouth = way('NS', [
    { lat: -0.001, lon: 0 },
    { lat: 0.001, lon: 0 },
  ]);
  const raw = [{ time: 0, speedKts: 5, course: 90 }]; // moving due east (~2.57 m/s, above SPEED_GATE)
  const evalPoints = [
    { idx: 0, lat: 0, lon: 0, nearby: [eastWest, northSouth] },
  ];

  const result = MapMatcher.match(evalPoints, raw, 50);
  assert.strictEqual(
    result.get(0).wayId,
    'EW',
    'heading-aware ranking should prefer the way aligned with travel direction',
  );
});

// ─── Internal geometry/probability helpers (documented invariants) ────────

test('_snapAlpha: 1.0 at the road, 0.0 at/beyond the radius, cosine roll-off at the midpoint', () => {
  assert.strictEqual(MapMatcher._snapAlpha(0, 50), 1.0);
  assert.strictEqual(MapMatcher._snapAlpha(50, 50), 0.0);
  assert.strictEqual(MapMatcher._snapAlpha(75, 50), 0.0);
  assert.ok(Math.abs(MapMatcher._snapAlpha(25, 50) - 0.5) < 1e-9);
});

test('_logEmit: probability strictly decreases as distance from the road increases', () => {
  const close = MapMatcher._logEmit(1, NaN);
  const mid = MapMatcher._logEmit(10, NaN);
  const far = MapMatcher._logEmit(30, NaN);
  assert.ok(close > mid && mid > far);
});

// ─── Path network (route distance between candidates) ─────────────────────

// A candidate on segment `segIdx` of `w`, snapped at (lat, lon).
function cand(w, segIdx, lat, lon) {
  return {
    wayId: w.id,
    coords: w.coordinates,
    segIdx,
    snapLat: lat,
    snapLon: lon,
    dist: 0,
  };
}
function routeDist(ways, c1, c2) {
  const graph = MapMatcher._buildGraph([ways.map((w) => cand(w, 0, 0, 0))]);
  return MapMatcher._routeDist(c1, c2, MapMatcher._routesFrom(graph, c1, 500));
}
const M = metersToLatDeg;

test('route: same way, forward and reverse distances agree', () => {
  const w = way('W', [
    { lat: 0, lon: 0 },
    { lat: M(10), lon: 0 },
    { lat: M(20), lon: 0 },
  ]);
  const c1 = cand(w, 0, M(5), 0);
  const c2 = cand(w, 1, M(15), 0);
  const fwd = routeDist([w], c1, c2);
  assert.ok(Math.abs(fwd - 10) < 0.05, `expected 10 m, got ${fwd}`);
  assert.ok(Math.abs(routeDist([w], c2, c1) - fwd) < 1e-6);
});

test('route: a path joining part-way along another way is connected there', () => {
  // SIDE starts at MAIN's middle node — a T-junction, not an end-to-end join.
  const main = way('MAIN', [
    { lat: 0, lon: 0 },
    { lat: M(20), lon: 0 },
    { lat: M(40), lon: 0 },
  ]);
  const side = way('SIDE', [
    { lat: M(20), lon: 0 },
    { lat: M(20), lon: M(30) },
  ]);
  const d = routeDist(
    [main, side],
    cand(main, 0, M(15), 0),
    cand(side, 0, M(20), M(5)),
  );
  assert.ok(
    Math.abs(d - 10) < 0.05,
    `expected 5 m to the junction + 5 m along, got ${d}`,
  );
});

test('route: on a closed way, crossing the shared end node is a short step, not a lap', () => {
  // A square loop about 111 m a side; first and last points are the same node.
  const loop = way('L', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 0.001 },
    { lat: 0.001, lon: 0.001 },
    { lat: 0.001, lon: 0 },
    { lat: 0, lon: 0 },
  ]);
  // 1 m before the end node on the last side, 1 m after it on the first.
  const d = routeDist([loop], cand(loop, 3, M(1), 0), cand(loop, 0, 0, M(1)));
  assert.ok(d < 3, `expected ~2 m across the end node, got ${d.toFixed(1)} m`);
});

test('route: unconnected ways have no route; a dangling end within JOIN_GAP_M is joined', () => {
  const a = way('A', [
    { lat: 0, lon: 0 },
    { lat: M(20), lon: 0 },
  ]);
  const far = way('FAR', [
    { lat: M(10), lon: M(30) },
    { lat: M(30), lon: M(30) },
  ]);
  assert.strictEqual(
    routeDist([a, far], cand(a, 0, M(10), 0), cand(far, 0, M(20), M(30))),
    Infinity,
  );
  const near = way('NEAR', [
    { lat: M(20), lon: M(3) }, // ends 3 m from A's end node, not on it
    { lat: M(20), lon: M(20) },
  ]);
  const d = routeDist(
    [a, near],
    cand(a, 0, M(10), 0),
    cand(near, 0, M(20), M(10)),
  );
  assert.ok(Math.abs(d - 20) < 0.1, `expected 10 + 3 + 7 m, got ${d}`);
});

test('step mismatch: zero when the snap moves with the walker, the GPS step when it stands still', () => {
  const w = way('W', [
    { lat: 0, lon: 0 },
    { lat: M(100), lon: 0 },
  ]);
  // Walker 5 m east of the road, walking north 4 m.
  const g1 = [M(10), M(5)];
  const g2 = [M(14), M(5)];
  const along = MapMatcher._stepMismatchM(
    cand(w, 0, M(10), 0),
    cand(w, 0, M(14), 0),
    ...g1,
    ...g2,
  );
  assert.ok(along < 0.01, `parallel step should cost nothing, got ${along}`);
  const stuck = MapMatcher._stepMismatchM(
    cand(w, 0, M(10), 0),
    cand(w, 0, M(10), 0),
    ...g1,
    ...g2,
  );
  assert.ok(
    Math.abs(stuck - 4) < 0.01,
    `a snap left behind should cost the 4 m step, got ${stuck}`,
  );
  const back = MapMatcher._stepMismatchM(
    cand(w, 0, M(10), 0),
    cand(w, 0, M(6), 0),
    ...g1,
    ...g2,
  );
  assert.ok(
    Math.abs(back - 8) < 0.01,
    `a snap stepping back should cost 8 m, got ${back}`,
  );
});

test('match: a walker crossing a street on a crossing that joins the pavements part-way along follows the crossing', () => {
  // Two pavements running north, 12 m apart; a crossing joins them at a
  // middle node of each.  The walker comes north up the west pavement,
  // crosses on the crossing, and carries on up the east pavement.
  const west = way(
    'WEST',
    [
      { lat: 0, lon: 0 },
      { lat: M(30), lon: 0 },
      { lat: M(60), lon: 0 },
    ],
    'footway',
  );
  const east = way(
    'EAST',
    [
      { lat: 0, lon: M(12) },
      { lat: M(30), lon: M(12) },
      { lat: M(60), lon: M(12) },
    ],
    'footway',
  );
  const crossing = way(
    'X',
    [
      { lat: M(30), lon: 0 },
      { lat: M(30), lon: M(12) },
    ],
    'footway',
  );
  const nearby = [west, east, crossing];
  const track = [
    [10, 0.5],
    [16, 0.5],
    [22, 0.5],
    [28, 0.5],
    [30.5, 3],
    [30.5, 6],
    [30.5, 9],
    [32, 11.5],
    [38, 11.5],
    [44, 11.5],
    [50, 11.5],
  ];
  const evalPoints = track.map(([n, e], idx) => ({
    idx,
    lat: M(n),
    lon: M(e),
    nearby,
  }));
  const raw = evalPoints.map((_, i) => ({ time: i * 3 }));
  const result = MapMatcher.match(evalPoints, raw, 25);
  assert.deepStrictEqual(
    [4, 5, 6].map((i) => result.get(i).wayId),
    ['X', 'X', 'X'],
    'the fixes on the crossing should snap to the crossing',
  );
  assert.strictEqual(result.get(0).wayId, 'WEST');
  assert.strictEqual(result.get(10).wayId, 'EAST');
});

test('viterbi: a long gap breaks the chain only when the walker also moved far across it', () => {
  const w = way('W', [
    { lat: 0, lon: 0 },
    { lat: metersToLatDeg(200), lon: 0 },
  ]);
  const run = (northAfterGap) => {
    const pts = [10, 13, 16, northAfterGap];
    const evalPoints = pts.map((n, idx) => ({
      idx,
      lat: metersToLatDeg(n),
      lon: metersToLatDeg(1),
      nearby: [w],
    }));
    const raw = [0, 2, 4, 64].map((time) => ({ time })); // 60 s gap before the last
    const cands = MapMatcher._collectAllCandidates(evalPoints, raw, 25);
    const { B } = MapMatcher._viterbiForward(
      evalPoints,
      raw,
      cands,
      MapMatcher._buildGraph(cands),
    );
    return Array.from(B[3]).some((b) => b >= 0);
  };
  assert.ok(run(17), 'standing still for 60 s should keep the chain');
  assert.ok(!run(70), 'moving 54 m across a 60 s gap should break it');
});

test('pavements mapped separately: such roads are not snap candidates, other roads are', () => {
  const sep = MapMatcher._pavementsMappedSeparately.bind(MapMatcher);
  assert.ok(sep({ sidewalk: 'separate' }));
  assert.ok(sep({ 'sidewalk:both': 'separate' }));
  assert.ok(sep({ 'sidewalk:left': 'separate', 'sidewalk:right': 'no' }));
  assert.ok(
    !sep({ 'sidewalk:left': 'separate', 'sidewalk:right': 'yes' }),
    'an unmapped pavement remains',
  );
  assert.ok(!sep({ sidewalk: 'both' }));
  assert.ok(!sep({}));
});

test('match: a walker beside a road whose pavements are mapped separately snaps to the pavement, not the centre line', () => {
  const road = {
    type: 'way',
    id: 'ROAD',
    tags: { highway: 'primary', sidewalk: 'separate' },
    coordinates: [
      { lat: 0, lon: 0 },
      { lat: metersToLatDeg(100), lon: 0 },
    ],
  };
  const pavement = way(
    'PAVE',
    [
      { lat: 0, lon: metersToLatDeg(7) },
      { lat: metersToLatDeg(100), lon: metersToLatDeg(7) },
    ],
    'footway',
  );
  // GPS runs nearer the centre line (2 m) than the pavement (5 m).
  const evalPoints = [10, 13, 16, 19, 22].map((n, idx) => ({
    idx,
    lat: metersToLatDeg(n),
    lon: metersToLatDeg(2),
    nearby: [road, pavement],
  }));
  const raw = evalPoints.map((_, i) => ({ time: i * 2 }));
  const result = MapMatcher.match(evalPoints, raw, 25);
  for (const r of result.values()) assert.strictEqual(r.wayId, 'PAVE');
});

test('speed limit: allowed step follows the chip speed, falls back to Max Speed', () => {
  // 1 kt ≈ 0.514 m/s.  Rows 0..2 over 2 s at 2.917 kt ≈ 1.5 m/s.
  const raw = [0, 1, 2].map((time) => ({ time, speedKts: 2.916 }));
  const allowed = MapMatcher._allowedStepM(raw, 0, 2);
  const want =
    (1.5 + MapMatcher.SPEED_MARGIN_MS) * 2 + MapMatcher.SPEED_SLACK_M;
  assert.ok(
    Math.abs(allowed - want) < 0.01,
    `expected ${want}, got ${allowed}`,
  );
  const noSpeed = [0, 1, 2].map((time) => ({ time }));
  const fallback =
    (3 + MapMatcher.SPEED_MARGIN_MS) * 2 + MapMatcher.SPEED_SLACK_M;
  assert.ok(
    Math.abs(MapMatcher._allowedStepM(noSpeed, 0, 2) - fallback) < 0.01,
  );
});

test('speed limit: a route longer than the allowed step costs the excess', () => {
  const within = MapMatcher._logTrans(10, 10, 0, 12);
  const beyond = MapMatcher._logTrans(10, 10, 0, 4);
  assert.ok(
    Math.abs(within - beyond - 6 / MapMatcher.BETA_M) < 1e-9,
    'a 6 m overrun should cost 6/β log units',
  );
  assert.strictEqual(
    MapMatcher._logTrans(10, Infinity, 0, 4),
    MapMatcher._logTrans(10, Infinity),
    'no route keeps the disconnected penalty only',
  );
});

test('match: passing a connected side-road junction on a steady heading does not detour onto the side road', () => {
  // Main road runs east, split at the junction (lon 0.0006); a side road
  // leaves the junction due north.  The walker keeps course 90° but one fix
  // (GPS drift) lands nearer the side road than the main road.  Without a
  // heading term the connected side road is a cheap detour.
  const mainA = way('MAIN_A', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 0.0006 },
  ]);
  const mainB = way('MAIN_B', [
    { lat: 0, lon: 0.0006 },
    { lat: 0, lon: 0.0012 },
  ]);
  const side = way('SIDE', [
    { lat: 0, lon: 0.0006 },
    { lat: metersToLatDeg(60), lon: 0.0006 },
  ]);
  const nearby = [mainA, mainB, side];
  const lat = metersToLatDeg(14); // walking a verge 14 m north of the main road
  const evalPoints = [
    0.0003, 0.0004, 0.0005, 0.000595, 0.0006, 0.000605, 0.0007, 0.0008, 0.0009,
  ].map((lon, idx) => ({ idx, lat, lon, nearby }));
  const raw = evalPoints.map((_, i) => ({
    time: i,
    speedKts: 2.5,
    course: 90,
  }));

  const result = MapMatcher.match(evalPoints, raw, 50);

  for (let idx = 0; idx < evalPoints.length; idx++) {
    assert.notStrictEqual(
      result.get(idx).wayId,
      'SIDE',
      `point ${idx} must not snap onto the side road`,
    );
  }
});

test('match: an acute (30°) Y-junction side road is not detoured onto either, at a steady heading', () => {
  // Side road leaves the junction at 30° to the walker's direction of travel
  // (roads are rarely 90°).  Fixes drift beside the side road for a few samples.
  const J = 0.0006;
  const mainA = way('MAIN_A', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: J },
  ]);
  const mainB = way('MAIN_B', [
    { lat: 0, lon: J },
    { lat: 0, lon: 0.0012 },
  ]);
  const cosLat = 1; // test area is at the equator
  const len = 0.0005; // ≈ 55 m
  const ang = (30 * Math.PI) / 180;
  const side = way('SIDE', [
    { lat: 0, lon: J },
    { lat: len * Math.sin(ang), lon: J + (len * Math.cos(ang)) / cosLat },
  ]);
  const nearby = [mainA, mainB, side];
  // Walk east on a line 3 m north of the main road; near the junction that
  // line sits nearer the side road than the main road.
  const lat = metersToLatDeg(6);
  const evalPoints = [
    0.0003, 0.0004, 0.0005, 0.00062, 0.00065, 0.00068, 0.0007, 0.0008, 0.0009,
  ].map((lon, idx) => ({ idx, lat, lon, nearby }));
  const raw = evalPoints.map((_, i) => ({
    time: i,
    speedKts: 2.5,
    course: 90,
  }));
  const result = MapMatcher.match(evalPoints, raw, 50);
  for (let idx = 0; idx < evalPoints.length; idx++) {
    assert.notStrictEqual(result.get(idx).wayId, 'SIDE', `point ${idx}`);
  }
});

test('match: a reported near-zero speed suppresses the heading term even when fixes wander', () => {
  const main = way('MAIN', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 0.001 },
  ]);
  const nearby = [main];
  // ~8 m of stationary wander east–west; the road runs east–west so any
  // fake chord would align anyway — use a north–south wander instead.
  const evalPoints = [0, 1, 2, 3].map((i) => ({
    idx: i,
    lat: metersToLatDeg(i % 2 ? 4 : -4),
    lon: 0.0005,
    nearby,
  }));
  const raw = evalPoints.map((_, i) => ({ time: i, speedKts: 0, course: 0 }));
  const cands = MapMatcher._collectAllCandidates(evalPoints, raw, 50);
  for (const c of cands) {
    for (const cand of c) assert.ok(Number.isNaN(cand.bearingDiffRad));
  }
});

test('match: a real turn onto a short link road (only route to the next road) is kept, not stripped as a glitch', () => {
  // A runs east to the junction J; LINK leaves J due north for ~12 m; T then
  // continues east from the top of LINK.  A and T share no node: LINK is the
  // only way between them, so the walker genuinely turned onto it.
  const J = 0.0006;
  const topLat = metersToLatDeg(12);
  const A = way('A', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: J },
  ]);
  const LINK = way('LINK', [
    { lat: 0, lon: J },
    { lat: topLat, lon: J },
  ]);
  const T = way('T', [
    { lat: topLat, lon: J },
    { lat: topLat, lon: 0.0012 },
  ]);
  const nearby = [A, LINK, T];
  const m = (x) => x / 111320; // metres → degrees (equator)
  const track = [];
  for (let x = 0; x < 67; x += 4) track.push({ lat: 0, lon: m(x) }); // east on A
  for (let y = 4; y < 12; y += 4) track.push({ lat: m(y), lon: J }); // north on LINK
  for (let x = 4; x <= 40; x += 4) track.push({ lat: topLat, lon: J + m(x) }); // east on T
  const evalPoints = track.map((p, idx) => ({ idx, ...p, nearby }));
  const raw = evalPoints.map((_, i) => ({
    time: i,
    speedKts: 2.5,
    course: NaN,
  }));

  const result = MapMatcher.match(evalPoints, raw, 50);
  const ways = evalPoints.map((p) => result.get(p.idx).wayId);
  assert.ok(ways.includes('LINK'), `LINK was stripped: ${ways.join(',')}`);
});

test('match: a finely drawn footpath beside the road does not crowd the road out of the candidates', () => {
  // The walker is on road R. Footpath F runs 6 m away with a node every
  // metre, so a dozen of its pieces rank ahead of R (its footway bonus
  // outweighs the 6 m) and one road alone fills a short candidate list.
  // R must still be a candidate, and win on distance.
  const m = (x) => x / 111320; // metres → degrees (equator)
  const R = way('R', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: m(150) },
  ]);
  const fNodes = [];
  for (let x = 0; x <= 150; x++) fNodes.push({ lat: m(6), lon: m(x) });
  const F = way('F', fNodes, 'footway');
  const nearby = [R, F];
  const evalPoints = [];
  for (let x = 30; x <= 120; x += 3) {
    evalPoints.push({ idx: evalPoints.length, lat: 0, lon: m(x), nearby });
  }
  const raw = evalPoints.map((_, i) => ({ time: i }));

  const result = MapMatcher.match(evalPoints, raw, 25);
  const ways = evalPoints.map((p) => result.get(p.idx).wayId);
  assert.deepStrictEqual(
    ways,
    ways.map(() => 'R'),
    ways.join(','),
  );
});

// ─── Building avoidance ──────────────────────────────────────────────────

function rectBuilding(id, latMinM, latMaxM, lonMinM, lonMaxM, type = 'yes') {
  const m = metersToLatDeg;
  const coords = [
    { lat: m(latMinM), lon: m(lonMinM) },
    { lat: m(latMinM), lon: m(lonMaxM) },
    { lat: m(latMaxM), lon: m(lonMaxM) },
    { lat: m(latMaxM), lon: m(lonMinM) },
    { lat: m(latMinM), lon: m(lonMinM) },
  ];
  return {
    type: 'way',
    id,
    nodes: [1, 2, 3, 4, 1],
    tags: { building: type },
    coordinates: coords,
  };
}

test('building avoidance: GPS drift skirting a building edge is pulled onto the pavement, not the road centre', () => {
  const m = metersToLatDeg;
  const road = way('R1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: m(100) },
  ]);
  const bldg = rectBuilding('B1', 4, 24, 10, 90);
  const nearby = [road, bldg];

  // GPS fix 13 m north of the road (9 m inside the building). With radius 25 m,
  // default alpha ≈ 0.47 would place the blended point at ~6.9 m (2.9 m inside
  // the wall at 4 m). Building avoidance should pull it just past the wall by
  // BUILDING_MARGIN_M (~0.4 m → lat ≈ 3.6 m, on the pavement), NOT to lat = 0.
  const evalPoints = [
    { idx: 0, lat: m(13), lon: m(30), nearby },
    { idx: 1, lat: m(13), lon: m(40), nearby },
    { idx: 2, lat: m(13), lon: m(50), nearby },
  ];
  const raw = [{ time: 0 }, { time: 5 }, { time: 10 }];

  const result = MapMatcher.match(evalPoints, raw, 25);
  for (const pt of evalPoints) {
    const r = result.get(pt.idx);
    assert.strictEqual(r.wayId, 'R1');
    assert.ok(
      !MapMatcher._pointInBuilding(r.lat, r.lon, bldg),
      `point ${pt.idx} should be pushed outside building (lat=${(r.lat * METERS_PER_DEG_LAT).toFixed(2)}m)`,
    );
    const latM = r.lat * METERS_PER_DEG_LAT;
    assert.ok(
      latM <= 3.7 && latM >= 3.2,
      `expected point on pavement ~0.4 m outside wall (3.2..3.7 m), got ${latM.toFixed(2)} m`,
    );
    assert.ok(
      r.alpha < 0.85,
      `should stay on pavement, not road centre (alpha=${r.alpha.toFixed(3)})`,
    );
  }
});

test('building avoidance: long walk shallowly grazing a building edge is still pushed outside', () => {
  const m = metersToLatDeg;
  const road = way('R1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: m(120) },
  ]);
  const bldg = rectBuilding('B1', 4, 24, 0, 120);
  const nearby = [road, bldg];

  // 30 s sustained walk moving steadily (3 s per step), blended point is ~2.9 m
  // inside the wall (≤ BUILDING_MAX_PUSH_DEPTH_M) → skirting, pushed to pavement.
  const evalPoints = [];
  const raw = [];
  for (let i = 0; i <= 10; i++) {
    evalPoints.push({ idx: i, lat: m(13), lon: m(10 + i * 10), nearby });
    raw.push({ time: i * 3 });
  }

  const result = MapMatcher.match(evalPoints, raw, 25);
  for (const pt of evalPoints) {
    const r = result.get(pt.idx);
    assert.ok(
      !MapMatcher._pointInBuilding(r.lat, r.lon, bldg),
      `shallow grazing point ${pt.idx} should be pushed outside even over 30 s`,
    );
  }
});

test('building avoidance: stationary indoor stay collapsed to one eval point is preserved', () => {
  const m = metersToLatDeg;
  const road = way('R1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: m(100) },
  ]);
  const bldg = rectBuilding('B1', 4, 24, 10, 90);
  const nearby = [road, bldg];

  // Walker enters a café (lat 13 m → blended ~6.9 m, 2.9 m inside wall) and
  // sits still for 60 s — 3 m thinning collapses the whole stay to ONE eval
  // point (idx 1 at t=5, next eval point idx 2 exiting the door at t=65).
  const evalPoints = [
    { idx: 0, lat: m(2), lon: m(38), nearby },
    { idx: 1, lat: m(13), lon: m(40), nearby },
    { idx: 2, lat: m(2), lon: m(42), nearby },
  ];
  const raw = [{ time: 0 }, { time: 5 }, { time: 65 }];

  const result = MapMatcher.match(evalPoints, raw, 25);
  const stay = result.get(1);
  assert.strictEqual(
    stay.indoor,
    true,
    'stationary café stay should be flagged indoor',
  );
  assert.ok(
    MapMatcher._pointInBuilding(stay.lat, stay.lon, bldg),
    'stationary café stay should remain inside the building',
  );
});

test('building avoidance: deep indoor position or weak far-side match is not yanked across a building', () => {
  const m = metersToLatDeg;
  const road = way('R1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: m(100) },
  ]);
  const bldg = rectBuilding('B1', 4, 34, 10, 90);
  const nearby = [road, bldg];

  // Fix at 18 m from road (radius 25 m → default alpha ≈ 0.18, blended lat ≈ 14.7 m,
  // 10.7 m inside wall > BUILDING_MAX_PUSH_DEPTH_M): kept inside, not yanked.
  const evalPoints = [
    { idx: 0, lat: m(2), lon: m(20), nearby },
    { idx: 1, lat: m(18), lon: m(40), nearby },
    { idx: 2, lat: m(2), lon: m(60), nearby },
  ];
  const raw = [{ time: 0 }, { time: 3 }, { time: 6 }];

  const result = MapMatcher.match(evalPoints, raw, 25);
  const deep = result.get(1);
  assert.strictEqual(deep.indoor, true);
  assert.ok(
    MapMatcher._pointInBuilding(deep.lat, deep.lon, bldg),
    'point >5 m inside building should not be yanked across the building',
  );
});

test('building avoidance: multipolygon courtyard (inner ring) is not treated as indoors', () => {
  const m = metersToLatDeg;
  const road = way('R1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: m(100) },
  ]);
  const outer = rectBuilding('B_OUT', 4, 40, 10, 90);
  const inner = rectBuilding('B_IN', 12, 32, 25, 75);
  const bldgRel = {
    type: 'relation',
    id: 'REL1',
    tags: { building: 'yes' },
    outerWays: [outer],
    innerWays: [inner],
  };
  const nearby = [road, bldgRel];

  // Fix at lat 18 m (blended lat ~14.7 m) is inside the courtyard [12..32 m].
  const evalPoints = [{ idx: 0, lat: m(18), lon: m(50), nearby }];
  const raw = [{ time: 0 }];
  const defaultAlpha = MapMatcher._snapAlpha(18, 25);

  const result = MapMatcher.match(evalPoints, raw, 25);
  const r = result.get(0);
  assert.ok(
    Math.abs(r.alpha - defaultAlpha) < 1e-6,
    `courtyard point should keep default alpha (${defaultAlpha.toFixed(3)}), got ${r.alpha.toFixed(3)}`,
  );
});

test('building avoidance: building passages and open roofs are exempted', () => {
  const m = metersToLatDeg;
  const passage = {
    type: 'way',
    id: 'P1',
    tags: { highway: 'footway', tunnel: 'building_passage' },
    coordinates: [
      { lat: m(10), lon: 0 },
      { lat: m(10), lon: m(100) },
    ],
  };
  const solidBldg = rectBuilding('B1', 4, 24, 10, 90, 'yes');
  const evalPassage = [
    { idx: 0, lat: m(11), lon: m(50), nearby: [passage, solidBldg] },
  ];
  const resPassage = MapMatcher.match(evalPassage, [{ time: 0 }], 25).get(0);
  assert.strictEqual(resPassage.passage, true);
  assert.ok(
    MapMatcher._pointInBuilding(resPassage.lat, resPassage.lon, solidBldg),
    'point on tunnel=building_passage should stay inside building footprint',
  );

  const road = way('R1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: m(100) },
  ]);
  const canopy = rectBuilding('B2', 4, 24, 10, 90, 'roof');
  const evalCanopy = [
    { idx: 0, lat: m(13), lon: m(50), nearby: [road, canopy] },
  ];
  const resCanopy = MapMatcher.match(evalCanopy, [{ time: 0 }], 25).get(0);
  assert.ok(
    Math.abs(resCanopy.alpha - MapMatcher._snapAlpha(13, 25)) < 1e-6,
    'building=roof should not push points out',
  );
});

test('building avoidance: GPS dropout while walking past is not misread as a stationary indoor dwell', () => {
  const m = metersToLatDeg;
  const road = way('R1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: m(120) },
  ]);
  const bldg = rectBuilding('B1', 4, 24, 10, 90);
  const nearby = [road, bldg];

  // Walker grazes building wall at x=30 m (t=5 s), then GPS drops out for 20 s
  // while they keep walking 30 m down the street to x=60 m (t=25 s, ~1.5 m/s).
  // That's a walking dropout, NOT a stationary indoor stay → push to pavement.
  const evalPoints = [
    { idx: 0, lat: m(2), lon: m(10), nearby },
    { idx: 1, lat: m(13), lon: m(30), nearby },
    { idx: 2, lat: m(2), lon: m(60), nearby },
  ];
  const raw = [{ time: 0 }, { time: 5 }, { time: 25 }];

  const result = MapMatcher.match(evalPoints, raw, 25);
  const graze = result.get(1);
  assert.ok(
    !MapMatcher._pointInBuilding(graze.lat, graze.lon, bldg),
    'walking GPS dropout while grazing wall should still be pushed onto pavement',
  );
});

test('building avoidance: never introduces a doubling-back hairpin tail around a building corner', () => {
  const m = metersToLatDeg;
  // Road ends at lon = 45 m (a dead-end / corner). Walker passes east at
  // lon = 45 → 46 → 49 m; point 1 drifts north into a building at lat 10 m,
  // lon 47 m, so its nearest road point is backwards at (0, 45). Pushing it
  // strongly along (10, 47) → (0, 45) would pull it west of point 0, creating
  // a doubling-back hairpin tail. The hairpin guard must reject that push.
  const entries = [
    {
      pt: { idx: 0, lat: m(3), lon: m(46), nearby: [] },
      cand: { isPassage: false },
      res: {
        lat: m(3),
        lon: m(46),
        roadLat: 0,
        roadLon: m(45),
        alpha: 0.5,
        wayId: 'R1',
        dist: 3,
      },
    },
    {
      pt: {
        idx: 1,
        lat: m(10),
        lon: m(47),
        nearby: [rectBuilding('B1', 4, 20, 40, 60)],
      },
      cand: { isPassage: false },
      res: {
        lat: m(7),
        lon: m(46.2),
        roadLat: 0,
        roadLon: m(43), // oblique backwards pull
        alpha: 0.3,
        wayId: 'R1',
        dist: 10.8,
      },
    },
    {
      pt: { idx: 2, lat: m(3), lon: m(50), nearby: [] },
      cand: { isPassage: false },
      res: {
        lat: m(3),
        lon: m(50),
        roadLat: 0,
        roadLon: m(50),
        alpha: 0.5,
        wayId: 'R1',
        dist: 3,
      },
    },
  ];
  const raw = [{ time: 0 }, { time: 2 }, { time: 4 }];
  const lonBefore = entries[1].res.lon;
  MapMatcher._avoidBuildings(entries, raw);
  assert.strictEqual(
    entries[1].res.lon,
    lonBefore,
    'push that would pull point backwards into a hairpin tail must be rejected',
  );
});

test('building avoidance: all-or-nothing run commit prevents a single stranded spike inside a building', () => {
  const m = metersToLatDeg;
  const bldg = rectBuilding('B1', 4, 24, 10, 90);
  // 3-point run inside a building: points 0 and 2 need a 3 m push (≤ 6 m),
  // but point 1 needs a 7 m oblique push (> BUILDING_MAX_PUSH_M = 6 m).
  // Pushing 0 and 2 while leaving 1 inside would create a 7 m spike/tail.
  const entries = [
    {
      pt: { idx: 0, lat: m(12), lon: m(30), nearby: [bldg] },
      cand: { isPassage: false },
      res: {
        lat: m(6),
        lon: m(30),
        roadLat: 0,
        roadLon: m(30),
        alpha: 0.5,
        wayId: 'R1',
        dist: 12,
      },
    },
    {
      pt: { idx: 1, lat: m(12), lon: m(40), nearby: [bldg] },
      cand: { isPassage: false },
      res: {
        lat: m(8.5),
        lon: m(40),
        roadLat: 0,
        roadLon: m(25),
        alpha: 0.29,
        wayId: 'R1',
        dist: 19,
      },
    },
    {
      pt: { idx: 2, lat: m(12), lon: m(50), nearby: [bldg] },
      cand: { isPassage: false },
      res: {
        lat: m(6),
        lon: m(50),
        roadLat: 0,
        roadLon: m(50),
        alpha: 0.5,
        wayId: 'R1',
        dist: 12,
      },
    },
  ];
  const raw = [{ time: 0 }, { time: 3 }, { time: 6 }];
  MapMatcher._avoidBuildings(entries, raw);
  // None of the three points should have been pushed (all stay consistently inside).
  for (let i = 0; i < 3; i++) {
    assert.strictEqual(
      entries[i].res.indoor,
      true,
      `point ${i} should stay consistent with its run`,
    );
  }
});

test('spur-hop collapse: 1-point A -> B -> A hop onto a connected spur while walking straight is collapsed back onto A', () => {
  const m = metersToLatDeg;
  // Straight walk along A; point 1 is matched onto B (e.g. a nearby driveway
  // or parallel path) even though the raw GPS walked straight along A.
  const evalPoints = [
    { idx: 0, lat: m(1), lon: m(0) },
    { idx: 1, lat: m(2), lon: m(10) }, // raw GPS stays within 1 m of straight line
    { idx: 2, lat: m(1), lon: m(20) },
  ];
  const allCands = [
    [{ wayId: 'A', dist: 1 }],
    [
      { wayId: 'B', dist: 1.5 },
      { wayId: 'A', dist: 2.0 },
    ],
    [{ wayId: 'A', dist: 1 }],
  ];
  const path = new Int32Array([0, 0, 0]);
  MapMatcher._collapseSpurHops(evalPoints, path, allCands);
  assert.strictEqual(
    allCands[1][path[1]].wayId,
    'A',
    '1-point A->B->A snap tail should collapse back onto A',
  );
});

test('spur-hop collapse: genuine side-street excursion (> 6 m raw deviation) is preserved', () => {
  const m = metersToLatDeg;
  const evalPoints = [
    { idx: 0, lat: m(0), lon: m(0) },
    { idx: 1, lat: m(7), lon: m(10) }, // walked 7 m up the side street
    { idx: 2, lat: m(0), lon: m(20) },
  ];
  const allCands = [
    [{ wayId: 'A', dist: 0 }],
    [
      { wayId: 'B', dist: 1 },
      // Close enough to B's distance that only the 6 m rule keeps B.
      { wayId: 'A', dist: 7 },
    ],
    [{ wayId: 'A', dist: 0 }],
  ];
  const path = new Int32Array([0, 0, 0]);
  MapMatcher._collapseSpurHops(evalPoints, path, allCands);
  assert.strictEqual(
    allCands[1][path[1]].wayId,
    'B',
    'real 7 m detour down B must not be collapsed back onto A',
  );
});

test('spur-hop collapse: A -> B -> C -> B sequence still collapses the nested B -> C -> B spur', () => {
  const m = metersToLatDeg;
  const evalPoints = [
    { idx: 0, lat: m(0), lon: m(0) },
    { idx: 1, lat: m(1), lon: m(10) },
    { idx: 2, lat: m(2), lon: m(20) },
    { idx: 3, lat: m(1), lon: m(30) },
  ];
  const allCands = [
    [{ wayId: 'A', dist: 0 }],
    [{ wayId: 'B', dist: 1 }],
    [
      { wayId: 'C', dist: 1.5 },
      { wayId: 'B', dist: 2.0 },
    ],
    [{ wayId: 'B', dist: 1 }],
  ];
  const path = new Int32Array([0, 0, 0, 0]);
  MapMatcher._collapseSpurHops(evalPoints, path, allCands);
  assert.strictEqual(
    allCands[2][path[2]].wayId,
    'B',
    'nested B->C->B spur immediately after a way transition A->B must not be skipped',
  );
});

test('building avoidance: never mutates roadLat/roadLon when a road itself overlaps a building', () => {
  const m = metersToLatDeg;
  const road = way('R1', [
    { lat: m(5), lon: 0 },
    { lat: m(5), lon: m(100) },
  ]);
  const bldg = rectBuilding('B1', 4, 24, 10, 90);
  const nearby = [road, bldg];

  const evalPoints = [{ idx: 0, lat: m(5), lon: m(50), nearby }];
  const r = MapMatcher.match(evalPoints, [{ time: 0 }], 25).get(0);
  assert.ok(
    Math.abs(r.roadLat - m(5)) < 1e-9,
    'roadLat must stay on the mapped road geometry',
  );
});

// ─── IMU motion & gyroscope integration ──────────────────────────────────

test('IMU gyro turn: anticlockwise (+90°) gyro matches a left turn and penalises straight or right', () => {
  // Walking East (90° CW from North), then turning left (North, 0° CW) = −90° CW = +90° CCW.
  const cEast = {
    wayId: 'E',
    segIdx: 0,
    alignedBearingRad: Math.PI / 2,
    segBearing: Math.PI / 2,
  };
  const cNorth = {
    wayId: 'N',
    segIdx: 0,
    alignedBearingRad: 0,
    segBearing: 0,
  };
  const cSouth = {
    wayId: 'S',
    segIdx: 0,
    alignedBearingRad: Math.PI,
    segBearing: Math.PI,
  };

  // Integrate +π/2 rad over 1 s (anticlockwise = left turn) → CW turn = −π/2.
  const raw = [{ time: 0 }, { time: 0.5 }, { time: 1.0 }];
  const motion = {
    turnValid: new Uint8Array([1, 1, 1]),
    yawRateRadS: new Float64Array([Math.PI / 2, Math.PI / 2, Math.PI / 2]),
  };
  const gyroCW = MapMatcher._integratedGyroTurnCWRad(raw, 0, 2, motion);
  assert.ok(Math.abs(gyroCW - -Math.PI / 2) < 1e-9);

  const penLeft = MapMatcher._gyroTurnPenalty(cEast, cNorth, gyroCW);
  const penStraight = MapMatcher._gyroTurnPenalty(cEast, cEast, gyroCW);
  const penRight = MapMatcher._gyroTurnPenalty(cEast, cSouth, gyroCW);
  assert.strictEqual(
    penLeft,
    0,
    'matching left turn should incur zero penalty',
  );
  assert.ok(
    penStraight > 2,
    `staying straight should be penalised (got ${penStraight})`,
  );
  assert.ok(
    penRight > penStraight,
    `opposite right turn should be penalised most (got ${penRight})`,
  );

  // When device was flipped (turnValid = 0), gyro turn returns NaN and penalty is 0.
  const flipped = {
    turnValid: new Uint8Array([1, 0, 0]),
    yawRateRadS: new Float64Array([Math.PI / 2, Math.PI / 2, Math.PI / 2]),
  };
  assert.ok(
    Number.isNaN(MapMatcher._integratedGyroTurnCWRad(raw, 0, 2, flipped)),
  );
  assert.strictEqual(MapMatcher._gyroTurnPenalty(cEast, cSouth, NaN), 0);
});

test('IMU speed & stillness: isStill caps allowed step to slack, and step speed replaces 3 m/s fallback', () => {
  const raw = Array.from({ length: 11 }, (_, i) => ({ time: i })); // 10 s, no speedKts
  const stillMotion = {
    valid: new Uint8Array(11).fill(1),
    isStill: new Uint8Array(11).fill(1),
    speedMs: new Float64Array(11).fill(0),
  };
  const allowedStill = MapMatcher._allowedStepM(raw, 0, 10, stillMotion);
  assert.strictEqual(
    allowedStill,
    MapMatcher.SPEED_SLACK_M,
    'when IMU says still, allowed step should collapse to SPEED_SLACK_M',
  );

  const walkMotion = {
    valid: new Uint8Array(11).fill(1),
    isStill: new Uint8Array(11).fill(0),
    speedMs: new Float64Array(11).fill(1.2),
  };
  const allowedWalk = MapMatcher._allowedStepM(raw, 0, 10, walkMotion);
  const allowedNoImu = MapMatcher._allowedStepM(raw, 0, 10, null);
  assert.ok(
    allowedWalk < allowedNoImu - 10,
    `IMU walking speed (1.2 m/s → ${allowedWalk.toFixed(1)}m) should be tighter than 3 m/s fallback (${allowedNoImu.toFixed(1)}m)`,
  );
});

test('IMU stillness in building avoidance: sitting still in a café stays inside even when GPS drifts', () => {
  const m = metersToLatDeg;
  const road = way('R1', [
    { lat: 0, lon: 0 },
    { lat: 0, lon: m(100) },
  ]);
  const bldg = rectBuilding('B1', 4, 24, 10, 90);
  const nearby = [road, bldg];

  // Raw timeline of 21 seconds; walker is still inside café from t=1..20,
  // even though GPS drifted 15 m away at idx 20 (which would fail the
  // GPS-only speed check stepM / dwellS < 0.3).
  const raw = Array.from({ length: 21 }, (_, i) => ({ time: i }));
  const motion = {
    valid: new Uint8Array(21).fill(1),
    isStill: new Uint8Array(21).fill(1),
    turnValid: new Uint8Array(21).fill(1),
    yawRateRadS: new Float64Array(21).fill(0),
    speedMs: new Float64Array(21).fill(0),
  };
  motion.isStill[0] = 0;

  const evalPoints = [
    { idx: 0, lat: m(2), lon: m(30), nearby },
    { idx: 1, lat: m(13), lon: m(40), nearby }, // inside café
    { idx: 20, lat: m(2), lon: m(55), nearby }, // 18 m jump on exit
  ];

  const result = MapMatcher.match(evalPoints, raw, 25, motion);
  const stay = result.get(1);
  assert.strictEqual(
    stay.indoor,
    true,
    'IMU-confirmed stationary café stay must stay indoor',
  );
  assert.ok(MapMatcher._pointInBuilding(stay.lat, stay.lon, bldg));
});

test('IMU fixes: long pause disables gyro integration, near-90° course leaves alignedBearingRad NaN, and pause+walk uses moving time', () => {
  // 1. Long 30 s pause (> GYRO_MAX_SPAN_S = 10 s) returns NaN from gyro integration.
  const pauseRaw = [{ time: 0 }, { time: 30 }];
  const pauseMotion = {
    turnValid: new Uint8Array([1, 1]),
    yawRateRadS: new Float64Array([0.1, 0.1]),
  };
  assert.ok(
    isNaN(MapMatcher._integratedGyroTurnCWRad(pauseRaw, 0, 1, pauseMotion)),
    'gyro turn should not integrate across a 30 s pause',
  );

  // 2. Near-perpendicular course (89° vs 0° north road) leaves alignedBearingRad NaN.
  const northRoad = way('N', [
    { lat: 0, lon: 0 },
    { lat: metersToLatDeg(50), lon: 0 },
  ]);
  const cands = MapMatcher._getCandidates(0, 0, [northRoad], 25, 1.5, 89);
  assert.ok(
    isNaN(cands[0].alignedBearingRad),
    'near-90° course must not lock in a fragile signed road bearing',
  );

  // 3. Waiting still for 20 s then walking for 3 s at 1.5 m/s allows moving time
  //    (3 * (1.5 + 1.0) + 5 = 12.5 m), not just SPEED_SLACK_M (5 m).
  const raw23 = Array.from({ length: 24 }, (_, i) => ({ time: i }));
  const isStill = new Uint8Array(24).fill(1);
  const speedMs = new Float64Array(24).fill(0);
  for (let i = 21; i <= 23; i++) {
    isStill[i] = 0;
    speedMs[i] = 1.5;
  }
  const allowed = MapMatcher._allowedStepM(raw23, 0, 23, {
    valid: new Uint8Array(24).fill(1),
    isStill,
    speedMs,
  });
  assert.ok(
    Math.abs(
      allowed -
        (3 * (1.5 + MapMatcher.SPEED_MARGIN_MS) + MapMatcher.SPEED_SLACK_M),
    ) < 1e-6,
    `expected 12.5 m allowed step for 20 s still + 3 s walking, got ${allowed.toFixed(2)} m`,
  );

  // 4. Same 20 s still + 3 s walking when GPS Doppler speedKts is ALSO present
  //    (0 kts during the pause, ~2.916 kts = 1.5 m/s while walking): the still
  //    zeros must not dilute the moving-period speed average.
  const raw23WithGps = Array.from({ length: 24 }, (_, i) => ({
    time: i,
    speedKts: i >= 21 ? 1.5 / GeoUtils.KNOTS_TO_MS : 0,
  }));
  const allowedBoth = MapMatcher._allowedStepM(raw23WithGps, 0, 23, {
    valid: new Uint8Array(24).fill(1),
    isStill,
    speedMs,
  });
  assert.ok(
    Math.abs(
      allowedBoth -
        (3 * (1.5 + MapMatcher.SPEED_MARGIN_MS) + MapMatcher.SPEED_SLACK_M),
    ) < 1e-6,
    `expected 12.5 m allowed step with both GPS speedKts and IMU isStill, got ${allowedBoth.toFixed(2)} m`,
  );
});

test('building avoidance: boundary hairpin at rStart-1 is caught even when the boundary point itself did not move', () => {
  const m = metersToLatDeg;
  const bldg = rectBuilding('B1', 4, 20, 10, 60);
  // Path moves east: (3, 10) -> (3, 15) -> (6, 16) [inside building, last point].
  // Point 2's road point is backwards at (0, 11), so pushing point 2 out along
  // (6, 16) -> (0, 11) puts it at ~(3.6, 14) — west of point 1 (3, 15)!
  // That creates a >120° hairpin reversal AT point 1 (rStart - 1), which itself
  // did not move. _introducesHairpin must compare before(k-1,k,k+1) vs after(k-1,k,k+1).
  const entries = [
    {
      pt: { idx: 0, lat: m(3), lon: m(10), nearby: [] },
      cand: { isPassage: false },
      res: {
        lat: m(3),
        lon: m(10),
        roadLat: 0,
        roadLon: m(10),
        alpha: 0.5,
        wayId: 'R1',
        dist: 3,
      },
    },
    {
      pt: { idx: 1, lat: m(3), lon: m(15), nearby: [] },
      cand: { isPassage: false },
      res: {
        lat: m(3),
        lon: m(15),
        roadLat: 0,
        roadLon: m(15),
        alpha: 0.5,
        wayId: 'R1',
        dist: 3,
      },
    },
    {
      pt: { idx: 2, lat: m(9), lon: m(18), nearby: [bldg] },
      cand: { isPassage: false },
      res: {
        lat: m(6),
        lon: m(16),
        roadLat: 0,
        roadLon: m(12),
        alpha: 1 / 3,
        wayId: 'R1',
        dist: 10.8,
      },
    },
  ];
  const raw = [{ time: 0 }, { time: 2 }, { time: 4 }];
  const lonBefore = entries[2].res.lon;
  MapMatcher._avoidBuildings(entries, raw);
  assert.strictEqual(
    entries[2].res.lon,
    lonBefore,
    'push that creates a hairpin reversal at the bordering point rStart-1 must be rejected',
  );
  assert.strictEqual(entries[2].res.indoor, true);
});

test('_getCandidates and _buildGraph skip non-road highway tags (proposed, construction, platform)', () => {
  const coords = [
    { lat: 0, lon: 0 },
    { lat: 0.001, lon: 0 },
  ];
  const fakeWays = [
    {
      type: 'way',
      id: 'p1',
      tags: { highway: 'proposed' },
      coordinates: coords,
    },
    {
      type: 'way',
      id: 'c1',
      tags: { highway: 'construction' },
      coordinates: coords,
    },
    {
      type: 'way',
      id: 'f1',
      tags: { highway: 'footway' },
      coordinates: coords,
    },
  ];
  const cands = MapMatcher._getCandidates(0.0005, 0, fakeWays, 30, 0, NaN);
  assert.deepStrictEqual(
    cands.map((c) => c.wayId),
    ['f1'],
  );
  const graph = MapMatcher._buildGraph([[]], [{ nearby: fakeWays }]);
  const seenWays = new Set();
  for (const node of graph.values()) {
    for (const id of node.ways) seenWays.add(id);
  }
  assert.deepStrictEqual([...seenWays], ['f1']);
});

test('map-match angular difference is never negative and never exceeds π', () => {
  const deg = (x) => (x * Math.PI) / 180;
  for (let c = 0; c < 360; c += 5) {
    for (let b = -175; b <= 180; b += 5) {
      const d = MapMatcher._angularDiff(deg(c), deg(b));
      assert.ok(
        d >= 0 && d <= Math.PI + 1e-12,
        `course ${c} bearing ${b}: ${d}`,
      );
    }
  }
  // 350° vs 280° (atan2 −80°) is 70°, not −70°.
  const d = MapMatcher._angularDiff(deg(350), deg(-80));
  assert.ok(Math.abs(d - deg(70)) < 1e-9);
});

test('_angularDiff: direct and wraparound', () => {
  assertClose(
    MapMatcher._angularDiff(0, 0),
    0,
    1e-9,
    '_angularDiff same angle → 0',
  );
  assertClose(
    MapMatcher._angularDiff(0, Math.PI),
    Math.PI,
    1e-9,
    '_angularDiff opposite angles → π',
  );
  assertClose(
    MapMatcher._angularDiff(0.1, 2 * Math.PI - 0.1),
    0.2,
    1e-9,
    '_angularDiff wraps around 2π correctly',
  );
});

test('_getCandidates: keeps to the search radius, with the right distance', () => {
  const near = {
    type: 'way',
    id: 'R1',
    tags: { highway: 'residential' },
    coordinates: [
      { lat: 0, lon: 0 },
      { lat: 0, lon: 0.001 },
    ],
  };
  const far = {
    type: 'way',
    id: 'R2',
    tags: { highway: 'footway' },
    coordinates: [
      { lat: 0.01, lon: 0 },
      { lat: 0.01, lon: 0.001 },
    ],
  }; // ~1113 m away

  const cands = MapMatcher._getCandidates(
    0.00005,
    0.0005,
    [near, far],
    50,
    NaN,
    NaN,
  );
  assertEq(
    cands.length,
    1,
    '_getCandidates — excludes way beyond the search radius',
  );
  assertEq(cands[0].wayId, 'R1', '_getCandidates — keeps the in-radius way');
  assertClose(
    cands[0].dist,
    5.566,
    0.1,
    '_getCandidates — perpendicular distance computed correctly',
  );
  assertClose(
    cands[0].effDist,
    cands[0].dist,
    1e-9,
    '_getCandidates — no bearing data → effDist=dist (residential penalty=0)',
  );
});

test('_getCandidates: a road-class penalty re-ranks roads at equal distance', () => {
  const residential = {
    type: 'way',
    id: 'Residential',
    tags: { highway: 'residential' },
    coordinates: [
      { lat: 0.00009, lon: 0 },
      { lat: 0.00009, lon: 0.001 },
    ],
  };
  const footway = {
    type: 'way',
    id: 'Footway',
    tags: { highway: 'footway' },
    coordinates: [
      { lat: -0.00009, lon: 0 },
      { lat: -0.00009, lon: 0.001 },
    ],
  };
  const cands = MapMatcher._getCandidates(
    0,
    0.0005,
    [residential, footway],
    50,
    NaN,
    NaN,
  );
  assertEq(
    cands.length,
    2,
    '_getCandidates — both equidistant ways within radius',
  );
  assertEq(
    cands[0].wayId,
    'Footway',
    '_getCandidates — footway penalty (-8) ranks it ahead at equal raw distance',
  );
});

test('match: three points beside a straight road all snap to it', () => {
  const way = {
    type: 'way',
    id: 'W1',
    tags: { highway: 'residential' },
    coordinates: [
      { lat: 0, lon: 0 },
      { lat: 0, lon: 0.001 },
      { lat: 0, lon: 0.002 },
    ],
  };
  const raw = [{ time: 0 }, { time: 1 }, { time: 2 }];
  const offsetDeg = 3.3 / 111320; // ~3.3 m north of the road
  const evalPoints = [
    { idx: 0, lat: offsetDeg, lon: 0.0, nearby: [way] },
    { idx: 1, lat: offsetDeg, lon: 0.001, nearby: [way] },
    { idx: 2, lat: offsetDeg, lon: 0.002, nearby: [way] },
  ];
  const results = MapMatcher.match(evalPoints, raw, 50);
  assertEq(results.size, 3, 'match() — one result per evaluation point');
  for (const idx of [0, 1, 2]) {
    const r = results.get(idx);
    assertEq(
      r.wayId,
      'W1',
      `match() — point ${idx} snapped to the only nearby way`,
    );
    assert(
      r.alpha > 0.9,
      `match() — point ${idx} close to road → high snap confidence (alpha=${r.alpha.toFixed(3)})`,
    );
    assert(
      r.lat < offsetDeg,
      `match() — point ${idx} blended position pulled toward the road`,
    );
  }
});

test('building avoidance: the walls of a building with a courtyard are its outer and inner outlines', () => {
  const M = 1 / METERS_PER_DEG_LAT;
  const square = (half) => ({
    type: 'way',
    coordinates: [
      [-half, -half],
      [-half, half],
      [half, half],
      [half, -half],
      [-half, -half],
    ].map(([y, x]) => ({ lat: y * M, lon: x * M })),
  });
  const block = {
    type: 'relation',
    tags: { building: 'yes', type: 'multipolygon' },
    outerWays: [square(20)],
    innerWays: [square(5)],
  };
  const wall = (y, x) => BuildingAvoidance._distanceToWall(y * M, x * M, block);
  assert.ok(Math.abs(wall(18, 0) - 2) < 0.01, 'near the street');
  assert.ok(Math.abs(wall(6, 0) - 1) < 0.01, 'near the courtyard');
  assert.ok(Math.abs(wall(30, 0) - 10) < 0.01, 'outside it');
});
