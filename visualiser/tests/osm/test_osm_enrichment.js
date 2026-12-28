/**
 * OSM environment data for a walk (src/osm/osm_enrichment.mjs): the area to
 * fetch, building shapes from OSM's nodes and ways, the measures at each
 * point (road class, distance to green, water and major roads, counts), and
 * filling them in along the recording. Works on made-up map data; nothing
 * here goes online (see test_overpass_client.js for that).
 *
 * Run: node --test tests/osm/test_osm_enrichment.js
 */
const test = require('node:test');
const { assert, assertEq, assertClose } = require('../support/asserts.js');
const { loadModule } = require('../support/load_module.js');

loadModule(`${__dirname}/../../src/gps/geo_utils.mjs`);
loadModule(`${__dirname}/../../src/spatial/spatial_grid.mjs`);
loadModule(`${__dirname}/../../src/gps/map_match.mjs`);
loadModule(`${__dirname}/../../src/osm/osm_enrichment.mjs`);

const GeoUtils = global.GeoUtils;
const OSMEnricher = global.OSMEnricher;

test('_isValidCoord: a real position is valid', () => {
  assert(
    OSMEnricher._isValidCoord(51.5, -0.1),
    '_isValidCoord valid point → true',
  );
});

test('_isValidCoord: a missing lat or lon is not', () => {
  assert(
    !OSMEnricher._isValidCoord(null, -0.1),
    '_isValidCoord null lat → false',
  );
  assert(
    !OSMEnricher._isValidCoord(51.5, undefined),
    '_isValidCoord undefined lon → false',
  );
});

test('_isValidCoord: NaN is not', () => {
  assert(
    !OSMEnricher._isValidCoord(NaN, -0.1),
    '_isValidCoord NaN lat → false',
  );
});

test('_isValidCoord: (0,0), what a GPS reports before its first fix, is not', () => {
  assert(
    !OSMEnricher._isValidCoord(0, 0),
    '_isValidCoord (0,0) sentinel → false',
  );
  assert(
    !OSMEnricher._isValidCoord(0.0001, 0.0001),
    '_isValidCoord near-(0,0) → false',
  );
});

test('_isValidCoord: out-of-range values are not', () => {
  assert(!OSMEnricher._isValidCoord(100, 0), '_isValidCoord lat>90 → false');
  assert(
    !OSMEnricher._isValidCoord(51.5, -200),
    '_isValidCoord lon<-180 → false',
  );
});

test('calculateBBox: leaves out invalid points and adds the buffer', () => {
  const pts = [
    { lat: 51.5, lon: -0.1 },
    { lat: 51.51, lon: -0.09 },
    { lat: 0, lon: 0 }, // sentinel — must be excluded
  ];
  const bbox = OSMEnricher.calculateBBox(pts, 100);
  assert(bbox !== null, 'calculateBBox returns a bbox when valid points exist');
  // Buffer ≈ 100 m / 111320 m-per-degree ≈ 0.000898°
  const latBuf = 100 / 111320;
  assertClose(
    bbox.minLat,
    51.5 - latBuf,
    1e-6,
    'calculateBBox minLat has buffer applied',
  );
  assertClose(
    bbox.maxLat,
    51.51 + latBuf,
    1e-6,
    'calculateBBox maxLat has buffer applied',
  );
  assert(
    bbox.minLon < -0.1 && bbox.maxLon > -0.09,
    'calculateBBox lon buffer applied',
  );
});

test('calculateBBox: null when no point is valid', () => {
  assertEq(
    OSMEnricher.calculateBBox([{ lat: 0, lon: 0 }], 100),
    null,
    'calculateBBox all-invalid → null',
  );
  assertEq(
    OSMEnricher.calculateBBox([], 100),
    null,
    'calculateBBox empty → null',
  );
});

test('calculateBBoxAreaKm2: a small box at the equator', () => {
  const bbox = { minLat: 0, maxLat: 0.01, minLon: 0, maxLon: 0.01 };
  const area = OSMEnricher.calculateBBoxAreaKm2(bbox);
  // 0.01° ≈ 1.1132 km on a side at the equator → area ≈ 1.239 km²
  assertClose(
    area,
    1.239,
    0.02,
    'calculateBBoxAreaKm2 ≈ 1.24 km² for 0.01°×0.01° at equator',
  );
});

test('setAnalyzerOsmJson / osmJsonFor: records what the data covers, and hands it out only for an area inside it', () => {
  const covered = { minLat: 51, minLon: -0.2, maxLat: 51.1, maxLon: -0.1 };
  const inside = { minLat: 51.02, minLon: -0.18, maxLat: 51.08, maxLon: -0.12 };
  const wider = { minLat: 50.9, minLon: -0.3, maxLat: 51.2, maxLon: 0 };
  const json = { elements: [] };
  const a = { osmGeoms: { stale: true } };

  OSMEnricher.setAnalyzerOsmJson(a, json, covered);
  assertEq(a.osmJson, json, 'setAnalyzerOsmJson — stores the JSON');
  assertEq(a.osmJsonBBox, covered, 'setAnalyzerOsmJson — records its coverage');
  assertEq(a.osmGeoms, null, 'setAnalyzerOsmJson — new JSON drops stale geoms');

  a.osmGeoms = { fresh: true };
  OSMEnricher.setAnalyzerOsmJson(a, json, covered);
  assert(a.osmGeoms?.fresh, 'setAnalyzerOsmJson — same JSON keeps its geoms');

  assertEq(
    OSMEnricher.osmJsonFor(a, inside),
    json,
    'osmJsonFor — covered bbox reuses JSON',
  );
  assertEq(
    OSMEnricher.osmJsonFor(a, wider),
    null,
    'osmJsonFor — wider bbox (radius raised) → null',
  );
  assertEq(
    OSMEnricher.osmJsonFor({ osmJson: json }, inside),
    null,
    'osmJsonFor — unknown coverage → null',
  );
  assertEq(
    OSMEnricher.osmJsonFor({}, inside),
    null,
    'osmJsonFor — no JSON → null',
  );
});

test(`reconstructGeometries: ways get their nodes' coordinates, tagged nodes become points`, () => {
  const osmJson = {
    elements: [
      { type: 'node', id: 1, lat: 51.5, lon: -0.1 },
      { type: 'node', id: 2, lat: 51.501, lon: -0.1 },
      {
        type: 'node',
        id: 3,
        lat: 51.5,
        lon: -0.1003,
        tags: { amenity: 'cafe' },
      },
      { type: 'way', id: 100, nodes: [1, 2], tags: { highway: 'residential' } },
    ],
  };
  const geoms = OSMEnricher.reconstructGeometries(osmJson);
  assertEq(geoms.ways.length, 1, 'reconstructGeometries — one way resolved');
  assertEq(
    geoms.ways[0].coordinates.length,
    2,
    'reconstructGeometries — way coordinates resolved from node refs',
  );
  assertEq(
    geoms.points.length,
    1,
    'reconstructGeometries — one tagged node → point',
  );
  assertEq(geoms.nodeMap.size, 3, 'reconstructGeometries — all nodes indexed');
  assertEq(geoms.relations.length, 0, 'reconstructGeometries — no relations');
});

test('reconstructGeometries: a relation gets its member ways', () => {
  const osmJson = {
    elements: [
      { type: 'node', id: 20, lat: 51.502, lon: -0.103 },
      { type: 'node', id: 21, lat: 51.502, lon: -0.101 },
      { type: 'node', id: 22, lat: 51.503, lon: -0.101 },
      { type: 'node', id: 23, lat: 51.503, lon: -0.103 },
      { type: 'way', id: 210, nodes: [20, 21, 22, 23, 20] },
      {
        type: 'relation',
        id: 300,
        tags: { leisure: 'park' },
        members: [{ type: 'way', ref: 210, role: 'outer' }],
      },
    ],
  };
  const geoms = OSMEnricher.reconstructGeometries(osmJson);
  assertEq(
    geoms.relations.length,
    1,
    'reconstructGeometries — one relation resolved',
  );
  assertEq(
    geoms.relations[0].outerWays.length,
    1,
    'reconstructGeometries — outer way attached',
  );
  assertEq(
    geoms.relations[0].outerWays[0].coordinates.length,
    5,
    'reconstructGeometries — outer way ring has 5 coords',
  );
  assertEq(
    geoms.relations[0].innerWays.length,
    0,
    'reconstructGeometries — no inner ways (no hole)',
  );
});

// Repeated calls with the SAME osmJson reference return the identical
// (===) geoms object instead of rebuilding — the cache collective-mode
// enrichment relies on when several tracks share one fetched osmJson.
test('reconstructGeometries: the same osmJson object is built once', () => {
  const osmJson = {
    elements: [
      { type: 'node', id: 1, lat: 51.5, lon: -0.1 },
      { type: 'node', id: 2, lat: 51.501, lon: -0.1 },
      { type: 'way', id: 100, nodes: [1, 2], tags: { highway: 'residential' } },
    ],
  };
  const first = OSMEnricher.reconstructGeometries(osmJson);
  const second = OSMEnricher.reconstructGeometries(osmJson);
  assert(
    first === second,
    'reconstructGeometries — same osmJson reference returns the cached (===) geoms object, not a fresh rebuild',
  );

  const otherOsmJson = { elements: osmJson.elements.slice() }; // same content, different object identity
  const third = OSMEnricher.reconstructGeometries(otherOsmJson);
  assert(
    third !== first,
    'reconstructGeometries — a different osmJson object (even with identical content) is rebuilt fresh, not cache-hit by content',
  );
});

// Multipolygon relation with a hole: role:'inner' members resolve into
// innerWays, role:'outer' (and anything else) into outerWays.
test('reconstructGeometries: a hole goes to innerWays, the outline to outerWays', () => {
  const osmJson = {
    elements: [
      { type: 'node', id: 40, lat: 51.5, lon: -0.1 },
      { type: 'node', id: 41, lat: 51.5, lon: -0.09 },
      { type: 'node', id: 42, lat: 51.51, lon: -0.09 },
      { type: 'node', id: 43, lat: 51.51, lon: -0.1 },
      { type: 'node', id: 50, lat: 51.503, lon: -0.097 },
      { type: 'node', id: 51, lat: 51.503, lon: -0.093 },
      { type: 'node', id: 52, lat: 51.507, lon: -0.093 },
      { type: 'node', id: 53, lat: 51.507, lon: -0.097 },
      { type: 'way', id: 400, nodes: [40, 41, 42, 43, 40] }, // outer ring
      { type: 'way', id: 401, nodes: [50, 51, 52, 53, 50] }, // inner ring (hole)
      {
        type: 'relation',
        id: 500,
        tags: { leisure: 'park' },
        members: [
          { type: 'way', ref: 400, role: 'outer' },
          { type: 'way', ref: 401, role: 'inner' },
        ],
      },
    ],
  };
  const geoms = OSMEnricher.reconstructGeometries(osmJson);
  assertEq(
    geoms.relations[0].outerWays.length,
    1,
    'reconstructGeometries — outer member → outerWays',
  );
  assertEq(
    geoms.relations[0].innerWays.length,
    1,
    'reconstructGeometries — inner member → innerWays (hole)',
  );
  assertEq(
    geoms.relations[0].innerWays[0].coordinates.length,
    5,
    'reconstructGeometries — inner ring geometry resolved',
  );
});

test('getNearby: finds what is close and leaves out what is far', () => {
  const nearNode = {
    type: 'node',
    id: 1,
    lat: 51.5,
    lon: -0.1,
    tags: { amenity: 'cafe' },
  };
  const nearWay = {
    type: 'way',
    id: 2,
    tags: { highway: 'residential' },
    coordinates: [
      { lat: 51.5001, lon: -0.1001 },
      { lat: 51.5002, lon: -0.1002 },
    ],
  };
  const farWay = {
    type: 'way',
    id: 3,
    tags: { highway: 'residential' },
    coordinates: [
      { lat: 52.0, lon: 1.0 },
      { lat: 52.0001, lon: 1.0001 },
    ],
  };

  const index = OSMEnricher.buildSpatialIndex({
    points: [nearNode],
    ways: [nearWay, farWay],
    relations: [],
  });
  const nearby = index.getNearby(51.5, -0.1);

  assert(
    nearby.some((g) => g.id === 1 && g.type === 'node'),
    'getNearby includes the co-located node',
  );
  assert(
    nearby.some((g) => g.id === 2),
    'getNearby includes a way in the same/neighbouring cell',
  );
  assert(
    !nearby.some((g) => g.id === 3),
    'getNearby excludes a way ~150 km away',
  );

  // De-duplication: querying twice near the same geometry shouldn't double-list it.
  const ids = nearby.map((g) => `${g.type}_${g.id}`);
  assertEq(
    new Set(ids).size,
    ids.length,
    'getNearby returns each geometry at most once',
  );
});

// Repeated calls with the SAME geoms reference return the identical
// (===) index instead of rebuilding — mirrors reconstructGeometries's own
// cache (above), and matters for the same reason: multiple tracks sharing
// one osmJson resolve to the same cached geoms, so they should also resolve
// to the same cached spatial index rather than each re-walking every point/
// way/relation to rebuild it.
test('buildSpatialIndex: the same geometry object is indexed once', () => {
  const geoms = {
    points: [],
    ways: [
      {
        type: 'way',
        id: 1,
        coordinates: [
          { lat: 51.5, lon: -0.1 },
          { lat: 51.51, lon: -0.1 },
        ],
      },
    ],
    relations: [],
  };
  const first = OSMEnricher.buildSpatialIndex(geoms);
  const second = OSMEnricher.buildSpatialIndex(geoms);
  assert(
    first === second,
    'buildSpatialIndex — same geoms reference returns the cached (===) index object, not a fresh rebuild',
  );

  const otherGeoms = { points: [], ways: geoms.ways.slice(), relations: [] }; // same content, different object identity
  const third = OSMEnricher.buildSpatialIndex(otherGeoms);
  assert(
    third !== first,
    'buildSpatialIndex — a different geoms object (even with identical content) is rebuilt fresh, not cache-hit by content',
  );
});

test('_selectEvaluationPoints: one point a second, and always the last', () => {
  const times = [0, 0.3, 0.6, 0.9, 1.2, 1.5, 3.0, 3.05, 5.0];
  const raw = times.map((t) => ({ time: t }));
  const gpsIndices = times.map((_, i) => ({ idx: i, lat: 0, lon: 0 }));
  const points = OSMEnricher._selectEvaluationPoints(raw, gpsIndices);
  const idxs = points.map((p) => p.idx);
  assertEq(
    idxs.length,
    4,
    '_selectEvaluationPoints keeps 4 of 9 points at ≥1s spacing',
  );
  assert(
    idxs[idxs.length - 1] === 8,
    '_selectEvaluationPoints always includes the last GPS fix',
  );
});

test('_selectEvaluationPoints: the last point is kept even within a second of the one before', () => {
  const times = [0, 0.2, 0.4];
  const raw = times.map((t) => ({ time: t }));
  const gpsIndices = times.map((_, i) => ({ idx: i, lat: 0, lon: 0 }));
  const points = OSMEnricher._selectEvaluationPoints(raw, gpsIndices);
  assertEq(
    points.length,
    2,
    '_selectEvaluationPoints force-includes last point → 2 points',
  );
  assertEq(points[1].idx, 2, '_selectEvaluationPoints last point is idx 2');
});

test('_thinPoints: keeps a minimum distance, and the first and last points', () => {
  // ~1 m of latitude per step (111320 m per degree)
  const stepDeg = 1 / 111320;
  const points = [];
  for (let i = 0; i < 5; i++) points.push({ idx: i, lat: i * stepDeg, lon: 0 });
  const kept = OSMEnricher._thinPoints(points, 3); // min 3 m spacing
  const idxs = kept.map((p) => p.idx);
  assertEq(idxs[0], 0, '_thinPoints keeps first point');
  assertEq(idxs[idxs.length - 1], 4, '_thinPoints always keeps last point');
  assert(
    idxs.length < points.length,
    '_thinPoints reduces point count when spacing < minDist',
  );
});

test('_thinPoints: fewer than 3 points come back unchanged', () => {
  const points = [
    { idx: 0, lat: 0, lon: 0 },
    { idx: 1, lat: 1, lon: 1 },
  ];
  const kept = OSMEnricher._thinPoints(points, 3);
  assert(
    kept === points,
    '_thinPoints passes through unchanged when input has <3 points',
  );
});

// Green-space sampling grid: the outer ring must reach the *full* search
// radius, not 2/3 of it (SAMPLING_RINGS / POINTS_PER_RING were off by one so
// the nominal outer ring produced zero points and coverage stopped at ~33 m
// of a 50 m radius).
test('_buildSamplingGrid: the outer ring reaches the full search radius', () => {
  const grid = (OSMEnricher._buildSamplingGrid || global._buildSamplingGrid)(
    51.5,
    -0.1,
    50,
  );
  let maxD = 0;
  for (const p of grid) {
    maxD = Math.max(maxD, GeoUtils.haversineMeters(51.5, -0.1, p.lat, p.lon));
  }
  assert(
    grid.length === 25,
    `_buildSamplingGrid — 1 centre + 8 + 16 = 25 points (got ${grid.length})`,
  );
  assertClose(
    maxD,
    50,
    2,
    `_buildSamplingGrid — outer ring reaches the full radius (max dist ${maxD.toFixed(1)} m, expected ~50)`,
  );
});

const roadGeom = {
  type: 'way',
  id: 'road',
  tags: { highway: 'motorway' },
  coordinates: [
    { lat: 51.5, lon: -0.1 },
    { lat: 51.501, lon: -0.1 },
  ],
};
const buildingGeom = {
  type: 'way',
  id: 'bldg',
  tags: { building: 'yes' },
  coordinates: [
    { lat: 51.5001, lon: -0.101 },
    { lat: 51.5001, lon: -0.1008 },
    { lat: 51.5003, lon: -0.1008 },
    { lat: 51.5003, lon: -0.101 },
  ],
};
const waterGeom = {
  type: 'way',
  id: 'water',
  tags: { natural: 'water' },
  coordinates: [
    { lat: 51.499, lon: -0.105 },
    { lat: 51.4995, lon: -0.105 },
  ],
};
const treeGeom = {
  type: 'node',
  id: 'tree',
  tags: { natural: 'tree' },
  lat: 51.5001,
  lon: -0.1001,
};
const cafeGeom = {
  type: 'node',
  id: 'cafe',
  tags: { amenity: 'cafe' },
  lat: 51.5,
  lon: -0.1003,
};
const parkGeom = {
  type: 'way',
  id: 'park',
  tags: { leisure: 'park' },
  coordinates: [
    { lat: 51.502, lon: -0.103 },
    { lat: 51.502, lon: -0.101 },
    { lat: 51.503, lon: -0.101 },
    { lat: 51.503, lon: -0.103 },
  ],
};
const allGeoms = [
  roadGeom,
  buildingGeom,
  waterGeom,
  treeGeom,
  cafeGeom,
  parkGeom,
];

// Point well inside the park: inPark=1, greenSpacePct=100 (sampling radius
//     50 m is small relative to the ~55-70 m margin to every park edge)
test('_evaluatePosition: well inside a park', () => {
  const m = OSMEnricher._evaluatePosition(51.5025, -0.102, allGeoms, 50);
  assertEq(m.inPark, 1, '_evaluatePosition — point inside park → inPark=1');
  assertEq(
    m.greenSpacePct,
    100,
    '_evaluatePosition — sampling grid fully inside park → 100%',
  );
  assertEq(
    m.roadClass,
    'motorway',
    '_evaluatePosition — nearest (only) road classified correctly',
  );

  // The road (~214 m) and the water (~393 m) are beyond the 150 m limit the
  // distance metrics are measured to, so from here both read "none nearby".
  assertEq(
    m.distMajorRoad,
    999,
    '_evaluatePosition — a major road beyond 150 m reads as none nearby',
  );
  assertEq(
    m.distWater,
    999,
    '_evaluatePosition — water beyond 150 m reads as none nearby',
  );

  // From a point ~100 m from each, the real distance is reported.
  const nearRoad = [51.5005, -0.1015];
  const mRoad = OSMEnricher._evaluatePosition(...nearRoad, allGeoms, 50);
  const expectedRoadDist = GeoUtils.distanceToSegmentMeters(
    ...nearRoad,
    roadGeom.coordinates[0].lat,
    roadGeom.coordinates[0].lon,
    roadGeom.coordinates[1].lat,
    roadGeom.coordinates[1].lon,
  );
  // Measured to the kerb: a two-way motorway with no lanes tag is taken as
  // 2 lanes × 3.25 m, so its kerb sits 3.25 m from the centre line.
  assertClose(
    mRoad.distMajorRoad,
    expectedRoadDist - 3.25,
    0.5,
    '_evaluatePosition — distMajorRoad is the centre-line distance less half the carriageway',
  );

  const nearWater = [51.4992, -0.1038];
  const mWater = OSMEnricher._evaluatePosition(...nearWater, allGeoms, 50);
  const expectedWaterDist = GeoUtils.distanceToSegmentMeters(
    ...nearWater,
    waterGeom.coordinates[0].lat,
    waterGeom.coordinates[0].lon,
    waterGeom.coordinates[1].lat,
    waterGeom.coordinates[1].lon,
  );
  assertClose(
    mWater.distWater,
    expectedWaterDist,
    0.5,
    '_evaluatePosition — distWater matches distanceToSegment',
  );
  if (!(expectedRoadDist < 150 && expectedWaterDist < 150)) {
    throw new Error('test points must sit inside the 150 m limit');
  }

  // Building/tree/amenity are all >250 m away — well outside the 50 m radius.
  assertEq(
    m.buildingDensity,
    0,
    '_evaluatePosition — distant building not counted within 50 m radius',
  );
  assertEq(
    m.treeDensity,
    0,
    '_evaluatePosition — distant tree not counted within 50 m radius',
  );
  assertEq(
    m.amenityCount,
    0,
    '_evaluatePosition — distant amenity not counted within 50 m radius',
  );
});

test('_evaluatePosition: outside the park', () => {
  const m = OSMEnricher._evaluatePosition(51.4, -0.2, allGeoms, 50);
  assertEq(m.inPark, 0, '_evaluatePosition — point outside park → inPark=0');
  assertEq(
    m.greenSpacePct,
    0,
    '_evaluatePosition — sampling grid entirely outside park → 0%',
  );
});

// Querying on/at each feature (distance ≈ 0) counts it — exactly once,
//     since allGeoms holds a single building / tree / amenity.
test('_evaluatePosition: each building, tree and amenity is counted once', () => {
  const mBuilding = OSMEnricher._evaluatePosition(
    51.5002,
    -0.1009,
    allGeoms,
    50,
  ); // on the footprint
  assertEq(
    mBuilding.buildingDensity,
    1,
    '_evaluatePosition — the one building is counted (once) when the query point is on it',
  );

  const mTree = OSMEnricher._evaluatePosition(
    treeGeom.lat,
    treeGeom.lon,
    allGeoms,
    50,
  );
  assertEq(
    mTree.treeDensity,
    1,
    '_evaluatePosition — the one tree is counted (once) at its own coordinate',
  );

  const mCafe = OSMEnricher._evaluatePosition(
    cafeGeom.lat,
    cafeGeom.lon,
    allGeoms,
    50,
  );
  assertEq(
    mCafe.amenityCount,
    1,
    '_evaluatePosition — the one amenity is counted (once) at its own coordinate',
  );
});

// A close motor-traffic road (<=25 m) takes the road-class label over a
//     closer footway; a road further off does not relabel where you are; a
//     footway alone still shows.
test('_evaluatePosition: which road names the place when several are near', () => {
  const footway = {
    type: 'way',
    id: 'fw',
    tags: { highway: 'footway' },
    coordinates: [
      { lat: 51.4999, lon: -0.09996 },
      { lat: 51.5001, lon: -0.09996 },
    ], // ~3 m E
  };
  const closeRes = {
    // ~8 m E
    type: 'way',
    id: 'res',
    tags: { highway: 'residential' },
    coordinates: [
      { lat: 51.4999, lon: -0.09988 },
      { lat: 51.5001, lon: -0.09988 },
    ],
  };
  const near = OSMEnricher._evaluatePosition(
    51.5,
    -0.1,
    [footway, closeRes],
    50,
  );
  assertEq(
    near.roadClass,
    'residential',
    '_evaluatePosition — a close (<=25 m) vehicular road wins the class label over a nearer footway',
  );

  const footOnly = OSMEnricher._evaluatePosition(51.5, -0.1, [footway], 50);
  assertEq(
    footOnly.roadClass,
    'footway',
    '_evaluatePosition — footway still labelled when it is the only highway in range',
  );

  const midRes = {
    // ~28 m E (0.0004° of longitude at 51.5°N)
    type: 'way',
    id: 'res2',
    tags: { highway: 'residential' },
    coordinates: [
      { lat: 51.4999, lon: -0.0996 },
      { lat: 51.5001, lon: -0.0996 },
    ],
  };
  const mid = OSMEnricher._evaluatePosition(51.5, -0.1, [footway, midRes], 50);
  assertEq(
    mid.roadClass,
    'footway',
    '_evaluatePosition — a vehicular road >25 m off does not relabel a location on a footway',
  );
});

// Non-road `highway=*` values (point features, lifecycle tags) are ignored
//     for road classification — the unfiltered `way["highway"]` query pulls
//     them in but they must not win the class label or seed a Roads Profile row.
test('_evaluatePosition: highway=* values that are not roads are ignored', () => {
  const construction = {
    type: 'way',
    id: 'con',
    tags: { highway: 'construction' },
    coordinates: [
      { lat: 51.49995, lon: -0.1 },
      { lat: 51.50005, lon: -0.1 },
    ], // ~0 m
  };
  const platform = {
    type: 'way',
    id: 'plat',
    tags: { highway: 'platform' },
    coordinates: [
      { lat: 51.49995, lon: -0.09999 },
      { lat: 51.50005, lon: -0.09999 },
    ], // ~1 m
  };
  const onlyJunk = OSMEnricher._evaluatePosition(
    51.5,
    -0.1,
    [construction, platform],
    50,
  );
  assertEq(
    onlyJunk.roadClass,
    'none',
    '_evaluatePosition — construction / platform highways do not become the road class',
  );

  const residential = {
    type: 'way',
    id: 'res3',
    tags: { highway: 'residential' },
    coordinates: [
      { lat: 51.4999, lon: -0.0998 },
      { lat: 51.5001, lon: -0.0998 },
    ], // ~14 m
  };
  const mix = OSMEnricher._evaluatePosition(
    51.5,
    -0.1,
    [construction, residential],
    50,
  );
  assertEq(
    mix.roadClass,
    'residential',
    '_evaluatePosition — a real road wins even when a closer highway is a lifecycle/non-road tag',
  );
});

// Buildings are counted by nearest footprint edge (not centroid) and
//     multipolygon `relation["building"]` footprints count too.
test('_evaluatePosition: buildings are counted by nearest wall, multipolygons included', () => {
  const bigBldg = {
    type: 'way',
    id: 'big',
    tags: { building: 'commercial' },
    coordinates: [
      { lat: 51.5001, lon: -0.1 }, // near edge ~11 m N of the query point
      { lat: 51.5001, lon: -0.098 }, // footprint extends ~140 m east
      { lat: 51.502, lon: -0.098 },
      { lat: 51.502, lon: -0.1 },
      { lat: 51.5001, lon: -0.1 },
    ],
  };
  const mBig = OSMEnricher._evaluatePosition(51.5, -0.1, [bigBldg], 50);
  assertEq(
    mBig.buildingDensity,
    1,
    '_evaluatePosition — large building counted by its near edge though its centroid is >50 m away',
  );

  const bldgRelation = {
    type: 'relation',
    id: 'br1',
    tags: { building: 'yes' },
    outerWays: [
      {
        coordinates: [
          { lat: 51.50005, lon: -0.10005 },
          { lat: 51.50005, lon: -0.09995 },
          { lat: 51.50015, lon: -0.09995 },
          { lat: 51.50015, lon: -0.10005 },
          { lat: 51.50005, lon: -0.10005 },
        ],
      },
    ],
  };
  const mRel = OSMEnricher._evaluatePosition(51.5, -0.1, [bldgRelation], 50);
  assertEq(
    mRel.buildingDensity,
    1,
    '_evaluatePosition — a multipolygon relation building is counted',
  );

  const farRel = {
    type: 'relation',
    id: 'br2',
    tags: { building: 'yes' },
    outerWays: [
      {
        coordinates: [
          { lat: 51.503, lon: -0.103 },
          { lat: 51.503, lon: -0.1029 },
          { lat: 51.5031, lon: -0.1029 },
          { lat: 51.5031, lon: -0.103 },
          { lat: 51.503, lon: -0.103 },
        ],
      },
    ],
  };
  const mFarRel = OSMEnricher._evaluatePosition(51.5, -0.1, [farRel], 50);
  assertEq(
    mFarRel.buildingDensity,
    0,
    '_evaluatePosition — a relation building well outside the radius is not counted',
  );
});

// Roads nearby but none of them a major road → the nearest way still sets
//     roadClass, but distMajorRoad stays at the 999 "none" sentinel.
test('_evaluatePosition: only minor roads near: a road class, but no major-road distance', () => {
  const residential = {
    type: 'way',
    id: 'r-only',
    tags: { highway: 'residential' },
    coordinates: [
      { lat: 51.4999, lon: -0.1 },
      { lat: 51.5001, lon: -0.1 },
    ],
  };
  const m = OSMEnricher._evaluatePosition(51.5, -0.1001, [residential], 50);
  assertEq(
    m.roadClass,
    'residential',
    '_evaluatePosition — nearest non-major road still classifies the location',
  );
  assertEq(
    m.distMajorRoad,
    999,
    '_evaluatePosition — no motorway/trunk/primary/secondary nearby → distMajorRoad sentinel 999',
  );
});

// Water distance is also computed for multipolygon `relation` water bodies
//     (a lake mapped as natural=water on a relation), not just `way` water.
test('_evaluatePosition: distance to a lake mapped as a relation', () => {
  const lakeRelation = {
    type: 'relation',
    id: 'lake',
    tags: { natural: 'water' },
    outerWays: [
      {
        coordinates: [
          { lat: 51.5003, lon: -0.1003 },
          { lat: 51.5003, lon: -0.0997 },
          { lat: 51.5007, lon: -0.0997 },
          { lat: 51.5007, lon: -0.1003 },
          { lat: 51.5003, lon: -0.1003 },
        ],
      },
    ],
  };
  const m = OSMEnricher._evaluatePosition(51.5, -0.1, [lakeRelation], 80);
  const nearestEdge = GeoUtils.distanceToSegmentMeters(
    51.5,
    -0.1,
    51.5003,
    -0.1003,
    51.5003,
    -0.0997,
  );
  assert(
    m.distWater < 999,
    '_evaluatePosition — a relation water body produces a real distance, not the sentinel',
  );
  assertClose(
    m.distWater,
    nearestEdge,
    1.5,
    '_evaluatePosition — relation water distance matches the nearest outer-ring edge',
  );
});

// Amenity count spans shops (any `shop=*`), bus stops (`highway=bus_stop`),
//     and way-mapped amenities (counted at their centroid); an `amenity=*`
//     value not in AMENITY_TYPES does not count.
test('_evaluatePosition: amenities include shops, bus stops and mapped outlines', () => {
  const shopNode = {
    type: 'node',
    id: 's1',
    tags: { shop: 'bakery' },
    lat: 51.5001,
    lon: -0.1,
  };
  const busStop = {
    type: 'node',
    id: 'b1',
    tags: { highway: 'bus_stop' },
    lat: 51.5,
    lon: -0.10015,
  };
  const benchNode = {
    type: 'node',
    id: 'x1',
    tags: { amenity: 'bench' },
    lat: 51.50005,
    lon: -0.1,
  };
  const cafeWay = {
    type: 'way',
    id: 'w1',
    tags: { amenity: 'cafe' },
    coordinates: [
      { lat: 51.49995, lon: -0.0999 },
      { lat: 51.49995, lon: -0.09985 },
      { lat: 51.50005, lon: -0.09985 },
      { lat: 51.50005, lon: -0.0999 },
    ],
  };
  const m = OSMEnricher._evaluatePosition(
    51.5,
    -0.1,
    [shopNode, busStop, benchNode, cafeWay],
    50,
  );
  assertEq(
    m.amenityCount,
    3,
    '_evaluatePosition — shop + bus stop + way-mapped cafe counted; amenity=bench (not in AMENITY_TYPES) excluded',
  );
});

// Green space is recognised via `landuse` and `natural` tags too (not only
//     `leisure`), and a multipolygon relation's inner ring (a hole) is excluded
//     from the "in park" test.
test('_evaluatePosition: green space by landuse and natural tags, with holes left out', () => {
  const forestWay = {
    type: 'way',
    id: 'forest',
    tags: { landuse: 'forest' },
    coordinates: [
      { lat: 51.4999, lon: -0.1001 },
      { lat: 51.4999, lon: -0.0999 },
      { lat: 51.5001, lon: -0.0999 },
      { lat: 51.5001, lon: -0.1001 },
      { lat: 51.4999, lon: -0.1001 },
    ],
  };
  assertEq(
    OSMEnricher._evaluatePosition(51.5, -0.1, [forestWay], 20).inPark,
    1,
    '_evaluatePosition — landuse=forest counts as green space',
  );

  const heathWay = {
    type: 'way',
    id: 'heath',
    tags: { natural: 'heath' },
    coordinates: forestWay.coordinates.map((c) => ({ ...c })),
  };
  assertEq(
    OSMEnricher._evaluatePosition(51.5, -0.1, [heathWay], 20).inPark,
    1,
    '_evaluatePosition — natural=heath counts as green space',
  );

  const parkWithHole = {
    type: 'relation',
    id: 'ph',
    tags: { leisure: 'park' },
    outerWays: [
      {
        coordinates: [
          { lat: 51.499, lon: -0.101 },
          { lat: 51.499, lon: -0.099 },
          { lat: 51.501, lon: -0.099 },
          { lat: 51.501, lon: -0.101 },
          { lat: 51.499, lon: -0.101 },
        ],
      },
    ],
    innerWays: [
      {
        coordinates: [
          { lat: 51.4998, lon: -0.1002 },
          { lat: 51.4998, lon: -0.0998 },
          { lat: 51.5002, lon: -0.0998 },
          { lat: 51.5002, lon: -0.1002 },
          { lat: 51.4998, lon: -0.1002 },
        ],
      },
    ],
  };
  assertEq(
    OSMEnricher._evaluatePosition(51.5, -0.1, [parkWithHole], 20).inPark,
    0,
    "_evaluatePosition — a point inside the relation's inner ring (hole) is NOT in the park",
  );
  assertEq(
    OSMEnricher._evaluatePosition(51.5006, -0.1, [parkWithHole], 20).inPark,
    1,
    '_evaluatePosition — inside the outer ring but outside the hole → in the park',
  );
});

// natural=wetland is BOTH blue and green: it counts toward dist_water AND
//     toward in_park / green_pct from the one feature. leisure=playground is
//     NOT green (rubber surfacing + steel, not vegetated nature).
test('_evaluatePosition: a wetland is both water and green', () => {
  const wetlandWay = {
    type: 'way',
    id: 'marsh',
    tags: { natural: 'wetland' },
    coordinates: [
      { lat: 51.4995, lon: -0.1005 },
      { lat: 51.4995, lon: -0.0995 },
      { lat: 51.5005, lon: -0.0995 },
      { lat: 51.5005, lon: -0.1005 },
      { lat: 51.4995, lon: -0.1005 },
    ],
  };
  assert(
    OSMEnricher.isGreenSpace(wetlandWay),
    'isGreenSpace(natural=wetland) → true',
  );
  assert(
    OSMEnricher.isWaterSpace(wetlandWay),
    'isWaterSpace(natural=wetland) → true (still blue)',
  );

  const m = OSMEnricher._evaluatePosition(51.5, -0.1, [wetlandWay], 20);
  assertEq(
    m.inPark,
    1,
    '_evaluatePosition — inside a wetland → in_park = 1 (wetland is green)',
  );
  assertEq(
    m.greenSpacePct,
    100,
    '_evaluatePosition — sampling grid inside the wetland → 100% green',
  );
  assertEq(
    m.distGreen,
    0,
    '_evaluatePosition — standing in the wetland → dist_green = 0',
  );
  const expWater = GeoUtils.distanceToSegmentMeters(
    51.5,
    -0.1,
    51.4995,
    -0.0995,
    51.5005,
    -0.0995,
  );
  assert(
    m.distWater < 999,
    '_evaluatePosition — the same wetland also produces a real dist_water (still blue)',
  );
  assertClose(
    m.distWater,
    expWater,
    0.5,
    '_evaluatePosition — wetland dist_water is the distance to its nearest edge',
  );

  const playgroundWay = {
    type: 'way',
    id: 'pg',
    tags: { leisure: 'playground' },
    coordinates: [
      { lat: 51.4998, lon: -0.1002 },
      { lat: 51.4998, lon: -0.0998 },
      { lat: 51.5002, lon: -0.0998 },
      { lat: 51.5002, lon: -0.1002 },
      { lat: 51.4998, lon: -0.1002 },
    ],
  };
  assert(
    !OSMEnricher.isGreenSpace(playgroundWay),
    'isGreenSpace(leisure=playground) → false',
  );
  const mp = OSMEnricher._evaluatePosition(51.5, -0.1, [playgroundWay], 15);
  assertEq(
    mp.inPark,
    0,
    '_evaluatePosition — standing on a playground → in_park = 0 (not green space)',
  );
  assertEq(
    mp.greenSpacePct,
    0,
    '_evaluatePosition — playground contributes 0% green coverage',
  );
  assertEq(
    mp.distGreen,
    999,
    '_evaluatePosition — a playground is not green, so it does not set dist_green',
  );
});

// osm_dist_green — the "you can see the park from here" channel: 0 inside a
//     green space, the edge distance when outside it, and for a green space
//     with a hole, the distance to the *nearest* boundary (inner hole edge
//     included), not the far outer ring.
test('_evaluatePosition: distance to green is 0 inside it and the edge distance outside', () => {
  const park = {
    type: 'way',
    id: 'park5m',
    tags: { leisure: 'park' },
    coordinates: [
      { lat: 51.501, lon: -0.101 },
      { lat: 51.501, lon: -0.099 },
      { lat: 51.503, lon: -0.099 },
      { lat: 51.503, lon: -0.101 },
      { lat: 51.501, lon: -0.101 },
    ],
  };
  // A point ~55 m south of the park's southern edge (lat 51.5010).
  const outside = OSMEnricher._evaluatePosition(51.5005, -0.1, [park], 50);
  assertEq(outside.inPark, 0, '_evaluatePosition — point is outside the park');
  const expEdge = GeoUtils.distanceToSegmentMeters(
    51.5005,
    -0.1,
    51.501,
    -0.101,
    51.501,
    -0.099,
  );
  assertClose(
    outside.distGreen,
    expEdge,
    0.5,
    '_evaluatePosition — dist_green outside a park is the distance to its nearest edge',
  );
  assert(
    outside.distGreen > 0 && outside.distGreen < 999,
    '_evaluatePosition — a nearby-but-not-entered park gives a real dist_green, not 0 and not the sentinel',
  );

  // Inside the same park → 0.
  assertEq(
    OSMEnricher._evaluatePosition(51.502, -0.1, [park], 30).distGreen,
    0,
    '_evaluatePosition — inside the park → dist_green = 0',
  );

  // No green anywhere in range → sentinel.
  assertEq(
    OSMEnricher._evaluatePosition(51.5005, -0.1, [], 50).distGreen,
    999,
    '_evaluatePosition — no green space in range → dist_green sentinel 999',
  );

  // Green space with a hole: standing in the hole is NOT in the park, and the
  // nearest green boundary is the inner (hole) ring, not the distant outer ring.
  const parkWithHole = {
    type: 'relation',
    id: 'phole',
    tags: { leisure: 'park' },
    outerWays: [
      {
        coordinates: [
          { lat: 51.498, lon: -0.104 },
          { lat: 51.498, lon: -0.096 },
          { lat: 51.502, lon: -0.096 },
          { lat: 51.502, lon: -0.104 },
          { lat: 51.498, lon: -0.104 },
        ],
      },
    ],
    innerWays: [
      {
        coordinates: [
          { lat: 51.4998, lon: -0.1004 },
          { lat: 51.4998, lon: -0.0996 },
          { lat: 51.5002, lon: -0.0996 },
          { lat: 51.5002, lon: -0.1004 },
          { lat: 51.4998, lon: -0.1004 },
        ],
      },
    ],
  };
  const inHole = OSMEnricher._evaluatePosition(51.5, -0.1, [parkWithHole], 40);
  assertEq(
    inHole.inPark,
    0,
    '_evaluatePosition — a point inside the hole is not in the park',
  );
  const expInner = GeoUtils.distanceToSegmentMeters(
    51.5,
    -0.1,
    51.5002,
    -0.0996,
    51.5002,
    -0.1004,
  );
  assertClose(
    inHole.distGreen,
    expInner,
    1.0,
    '_evaluatePosition — dist_green from inside a hole is the distance to the inner (hole) ring, not the far outer ring',
  );
  assert(
    inHole.distGreen < 60,
    '_evaluatePosition — the hole edge (~22 m) is much nearer than the outer ring (~220 m)',
  );
});

// osm_canopy_pct_50m — "am I under / among trees", the other half of
//     perceived green: wood/forest polygons, plus a ~10 m buffer around
//     natural=tree_row ways and natural=tree nodes. Independent of green_pct
//     (a grass park has green_pct high, canopy_pct 0).
test('_evaluatePosition: canopy counts woods, tree rows and single trees', () => {
  // A wood polygon big enough to contain the whole 20 m sampling grid.
  const wood = {
    type: 'way',
    id: 'wood5n',
    tags: { natural: 'wood' },
    coordinates: [
      { lat: 51.499, lon: -0.101 },
      { lat: 51.499, lon: -0.099 },
      { lat: 51.501, lon: -0.099 },
      { lat: 51.501, lon: -0.101 },
      { lat: 51.499, lon: -0.101 },
    ],
  };
  assertEq(
    OSMEnricher._evaluatePosition(51.5, -0.1, [wood], 20).canopyPct,
    100,
    '_evaluatePosition — sampling grid inside a natural=wood polygon → canopy 100%',
  );

  const forest = { ...wood, id: 'forest5n', tags: { landuse: 'forest' } };
  assertEq(
    OSMEnricher._evaluatePosition(51.5, -0.1, [forest], 20).canopyPct,
    100,
    '_evaluatePosition — landuse=forest polygon counts as canopy too',
  );

  // A grass park — green, but no trees.
  const grassPark = { ...wood, id: 'grass5n', tags: { leisure: 'park' } };
  const gp = OSMEnricher._evaluatePosition(51.5, -0.1, [grassPark], 20);
  assertEq(gp.greenSpacePct, 100, '_evaluatePosition — grass park is green');
  assertEq(
    gp.canopyPct,
    0,
    '_evaluatePosition — grass park has no canopy (canopy_pct decoupled from green_pct)',
  );

  // A tree_row way ~2 m from the query point: the centre + nearby grid points
  // fall inside its ~10 m buffer, so canopy is > 0 but < 100.
  const treeRow = {
    type: 'way',
    id: 'row5n',
    tags: { natural: 'tree_row' },
    coordinates: [
      { lat: 51.4999, lon: -0.09997 },
      { lat: 51.5001, lon: -0.09997 },
    ], // ~2 m east, N-S
  };
  const rowM = OSMEnricher._evaluatePosition(51.5, -0.1, [treeRow], 20);
  assert(
    rowM.canopyPct > 0 && rowM.canopyPct < 100,
    `_evaluatePosition — a nearby tree_row gives partial canopy (got ${rowM.canopyPct}%)`,
  );

  // Same tree_row moved ~40 m away → outside every sample point's 10 m buffer.
  const farRow = {
    type: 'way',
    id: 'farrow5n',
    tags: { natural: 'tree_row' },
    coordinates: [
      { lat: 51.4999, lon: -0.09943 },
      { lat: 51.5001, lon: -0.09943 },
    ],
  };
  assertEq(
    OSMEnricher._evaluatePosition(51.5, -0.1, [farRow], 20).canopyPct,
    0,
    '_evaluatePosition — a tree_row well beyond the crown buffer contributes no canopy',
  );

  // A single natural=tree node ~3 m away → the centre sample point is under it.
  const treeNode = {
    type: 'node',
    id: 'tree5n',
    tags: { natural: 'tree' },
    lat: 51.50003,
    lon: -0.1,
  };
  assert(
    OSMEnricher._evaluatePosition(51.5, -0.1, [treeNode], 20).canopyPct > 0,
    '_evaluatePosition — a natural=tree node within the crown buffer adds canopy',
  );

  assertEq(
    OSMEnricher._evaluatePosition(51.5, -0.1, [], 20).canopyPct,
    0,
    '_evaluatePosition — no canopy features → canopy_pct 0',
  );
});

test('_evaluatePosition: nothing near gives the "none" distances and zero counts', () => {
  const m = OSMEnricher._evaluatePosition(0, 0, [], 50);
  assertEq(
    m.roadClass,
    'none',
    '_evaluatePosition — no roads → roadClass "none"',
  );
  assertEq(
    m.distMajorRoad,
    999,
    '_evaluatePosition — no major road → sentinel 999',
  );
  assertEq(m.distWater, 999, '_evaluatePosition — no water → sentinel 999');
  assertEq(m.inPark, 0, '_evaluatePosition — no parks → inPark=0');
  assertEq(
    m.greenSpacePct,
    0,
    '_evaluatePosition — no parks → greenSpacePct=0',
  );
  assertEq(m.canopyPct, 0, '_evaluatePosition — no trees → canopyPct=0');
  assertEq(
    m.distGreen,
    999,
    '_evaluatePosition — no green space → dist_green sentinel 999',
  );
  assertEq(m.buildingDensity, 0, '_evaluatePosition — no buildings → 0');
  assertEq(m.treeDensity, 0, '_evaluatePosition — no trees → 0');
  assertEq(m.amenityCount, 0, '_evaluatePosition — no amenities → 0');
});

test('_projectToTimeline: distances blend between points; road class and counts switch half-way', () => {
  const computedMetrics = [
    {
      idx: 0,
      metrics: {
        roadClass: 'residential',
        inPark: 0,
        distMajorRoad: 100,
        greenSpacePct: 0,
        distGreen: 40,
        canopyPct: 0,
        buildingDensity: 1,
        distWater: 200,
        treeDensity: 0,
        amenityCount: 0,
      },
    },
    {
      idx: 10,
      metrics: {
        roadClass: 'primary',
        inPark: 1,
        distMajorRoad: 0,
        greenSpacePct: 100,
        distGreen: 0,
        canopyPct: 80,
        buildingDensity: 5,
        distWater: 0,
        treeDensity: 3,
        amenityCount: 2,
      },
    },
  ];
  const raw = Array.from({ length: 11 }, () => ({ lat: 51.5, lon: -0.1 }));
  OSMEnricher._projectToTimeline(raw, computedMetrics);

  assertClose(
    raw[5].osm_dist_green,
    20,
    1e-9,
    '_projectToTimeline — dist_green lerps like the other distance fields (40 → 0 at the midpoint)',
  );
  assertClose(
    raw[5].osm_canopy_pct_50m,
    40,
    1e-9,
    '_projectToTimeline — canopy_pct lerps like green_pct (0 → 80 at the midpoint)',
  );
  assertEq(
    raw[0].osm_road_class,
    'residential',
    '_projectToTimeline — first anchor exact',
  );
  assertEq(
    raw[10].osm_road_class,
    'primary',
    '_projectToTimeline — last anchor exact',
  );
  assertClose(
    raw[0].osm_dist_major_road,
    100,
    1e-9,
    '_projectToTimeline — first anchor continuous value exact',
  );
  assertClose(
    raw[10].osm_dist_major_road,
    0,
    1e-9,
    '_projectToTimeline — last anchor continuous value exact',
  );

  // Midpoint: truly continuous values (distance, green %) linearly interpolated;
  // categorical + discrete-count fields step at t>=0.5.
  assertClose(
    raw[5].osm_dist_major_road,
    50,
    1e-9,
    '_projectToTimeline — midpoint lerp of continuous distance',
  );
  assertClose(
    raw[5].osm_green_pct_50m,
    50,
    1e-9,
    '_projectToTimeline — midpoint lerp of green %',
  );
  assertEq(
    raw[5].osm_road_class,
    'primary',
    '_projectToTimeline — categorical switches at t>=0.5',
  );
  assertEq(
    raw[4].osm_road_class,
    'residential',
    '_projectToTimeline — categorical stays prev value at t<0.5',
  );
  // Discrete counts step (no fractional buildings/trees/amenities).
  assertEq(
    raw[4].osm_building_density_50m,
    1,
    '_projectToTimeline — count field holds prev value at t<0.5',
  );
  assertEq(
    raw[5].osm_building_density_50m,
    5,
    '_projectToTimeline — count field steps to next at t>=0.5',
  );
  assertEq(
    raw[4].osm_tree_density_50m,
    0,
    '_projectToTimeline — tree count steps, not lerps (t<0.5)',
  );
  assertEq(
    raw[6].osm_tree_density_50m,
    3,
    '_projectToTimeline — tree count steps, not lerps (t>=0.5)',
  );
  assertEq(
    raw[4].osm_amenity_count_50m,
    0,
    '_projectToTimeline — amenity count steps, not lerps (t<0.5)',
  );
  assertEq(
    raw[6].osm_amenity_count_50m,
    2,
    '_projectToTimeline — amenity count steps, not lerps (t>=0.5)',
  );
});

// Distance fields must NOT lerp across the SENTINEL_DIST marker
// ("no feature within radius" = 999) — a lerp would manufacture bogus
// mid-range distances. When exactly one endpoint is the sentinel the distance
// is censored (> radius), so step at the midpoint: the sentinel half stays
// sentinel rather than being given the real endpoint's (fabricated) near
// distance. Both endpoints sentinel → sentinel. Green % still lerps.
test('_projectToTimeline: a distance never blends with the "none within reach" value', () => {
  const computedMetrics = [
    {
      idx: 0,
      metrics: {
        roadClass: 'residential',
        inPark: 0,
        distMajorRoad: 999,
        greenSpacePct: 0,
        distGreen: 999,
        canopyPct: 0,
        buildingDensity: 1,
        distWater: 999,
        treeDensity: 0,
        amenityCount: 0,
      },
    },
    {
      idx: 10,
      metrics: {
        roadClass: 'primary',
        inPark: 1,
        distMajorRoad: 8,
        greenSpacePct: 100,
        distGreen: 15,
        canopyPct: 50,
        buildingDensity: 5,
        distWater: 12,
        treeDensity: 3,
        amenityCount: 2,
      },
    },
  ];
  const raw = Array.from({ length: 11 }, () => ({ lat: 51.5, lon: -0.1 }));
  OSMEnricher._projectToTimeline(raw, computedMetrics);

  assertClose(
    raw[3].osm_dist_green,
    999,
    1e-9,
    '_projectToTimeline — dist_green: sentinel half stays sentinel (t<0.5)',
  );
  assertClose(
    raw[7].osm_dist_green,
    15,
    1e-9,
    '_projectToTimeline — dist_green: real endpoint on its own half (t>=0.5)',
  );
  assertClose(
    raw[3].osm_dist_major_road,
    999,
    1e-9,
    '_projectToTimeline — sentinel prev endpoint: sentinel half stays sentinel (t<0.5)',
  );
  assertClose(
    raw[7].osm_dist_major_road,
    8,
    1e-9,
    '_projectToTimeline — sentinel prev endpoint: real value on its own half (t>=0.5)',
  );
  assertClose(
    raw[3].osm_dist_water,
    999,
    1e-9,
    '_projectToTimeline — water dist: sentinel half stays sentinel (t<0.5)',
  );
  assertClose(
    raw[7].osm_dist_water,
    12,
    1e-9,
    '_projectToTimeline — water dist: real value on its own half (t>=0.5)',
  );
  assertClose(
    raw[5].osm_green_pct_50m,
    50,
    1e-9,
    '_projectToTimeline — green % still lerps normally alongside a sentinel distance',
  );
});

test('_projectToTimeline: "none" at both ends stays "none" between', () => {
  const computedMetrics = [
    {
      idx: 0,
      metrics: {
        roadClass: 'none',
        inPark: 0,
        distMajorRoad: 999,
        greenSpacePct: 0,
        distGreen: 999,
        canopyPct: 0,
        buildingDensity: 0,
        distWater: 999,
        treeDensity: 0,
        amenityCount: 0,
      },
    },
    {
      idx: 10,
      metrics: {
        roadClass: 'none',
        inPark: 0,
        distMajorRoad: 999,
        greenSpacePct: 0,
        distGreen: 999,
        canopyPct: 0,
        buildingDensity: 0,
        distWater: 999,
        treeDensity: 0,
        amenityCount: 0,
      },
    },
  ];
  const raw = Array.from({ length: 11 }, () => ({ lat: 51.5, lon: -0.1 }));
  OSMEnricher._projectToTimeline(raw, computedMetrics);
  assertClose(
    raw[5].osm_dist_major_road,
    999,
    1e-9,
    '_projectToTimeline — both endpoints sentinel → segment stays sentinel',
  );
  assertClose(
    raw[5].osm_dist_water,
    999,
    1e-9,
    '_projectToTimeline — both endpoints sentinel (water) → segment stays sentinel',
  );
  assertClose(
    raw[5].osm_dist_green,
    999,
    1e-9,
    '_projectToTimeline — both endpoints sentinel (green) → segment stays sentinel',
  );
});

test('_projectToTimeline: a single point fills the whole recording', () => {
  const computedMetrics = [
    {
      idx: 1,
      metrics: {
        roadClass: 'path',
        inPark: 1,
        distMajorRoad: 5,
        greenSpacePct: 80,
        distGreen: 0,
        canopyPct: 65,
        buildingDensity: 2,
        distWater: 10,
        treeDensity: 1,
        amenityCount: 1,
      },
    },
  ];
  const raw = Array.from({ length: 3 }, () => ({ lat: 51.5, lon: -0.1 }));
  OSMEnricher._projectToTimeline(raw, computedMetrics);
  for (let i = 0; i < 3; i++) {
    assertEq(
      raw[i].osm_road_class,
      'path',
      `_projectToTimeline — single-eval broadcast row ${i}`,
    );
    assertClose(
      raw[i].osm_dist_major_road,
      5,
      1e-9,
      `_projectToTimeline — single-eval broadcast continuous row ${i}`,
    );
    assertEq(
      raw[i].osm_dist_green,
      0,
      `_projectToTimeline — single-eval broadcast dist_green row ${i}`,
    );
    assertEq(
      raw[i].osm_canopy_pct_50m,
      65,
      `_projectToTimeline — single-eval broadcast canopy_pct row ${i}`,
    );
  }
});

test('enrichTrack: fills every environment column on every row', () => {
  const osmJson = {
    elements: [
      { type: 'node', id: 1, lat: 51.5, lon: -0.1 },
      { type: 'node', id: 2, lat: 51.501, lon: -0.1 },
      { type: 'way', id: 100, nodes: [1, 2], tags: { highway: 'residential' } },
    ],
  };

  const raw = [];
  for (let i = 0; i < 5; i++) {
    raw.push({ time: i, lat: 51.5 + i * 0.0001, lon: -0.1 });
  }
  const analyzer = { raw };

  OSMEnricher.enrichTrack(analyzer, osmJson, 50);

  assert(analyzer.isEnriched === true, 'enrichTrack sets analyzer.isEnriched');
  assertEq(
    analyzer._dataVersion,
    1,
    'enrichTrack bumps _dataVersion so self-validating caches (e.g. GSRUI env dashboard) recompute',
  );
  assert(
    analyzer.osmGeoms && analyzer.osmGeoms.ways.length === 1,
    'enrichTrack caches reconstructed geometries',
  );
  for (let i = 0; i < raw.length; i++) {
    assertEq(
      raw[i].osm_road_class,
      'residential',
      `enrichTrack — row ${i} classified as residential road`,
    );
  }
  // Every osm_* column is populated end-to-end, not just road class — a
  // regression that dropped a field from _projectToTimeline would leave it
  // undefined on every row and only this catches it.
  for (const f of [
    'osm_dist_major_road',
    'osm_in_park',
    'osm_green_pct_50m',
    'osm_dist_green',
    'osm_canopy_pct_50m',
    'osm_building_density_50m',
    'osm_dist_water',
    'osm_tree_density_50m',
    'osm_amenity_count_50m',
  ]) {
    assert(
      raw.every((r) => typeof r[f] === 'number' && !Number.isNaN(r[f])),
      `enrichTrack — every row has a defined numeric ${f}`,
    );
  }
  // The fixture has only a residential road — no major road, water, park or
  // buildings — so those resolve to their sentinels / zero.
  assertEq(
    raw[2].osm_dist_major_road,
    999,
    'enrichTrack — residential-only fixture → distMajorRoad sentinel 999',
  );
  assertEq(
    raw[2].osm_dist_water,
    999,
    'enrichTrack — no water in fixture → distWater sentinel 999',
  );
  assertEq(
    raw[2].osm_in_park,
    0,
    'enrichTrack — no park in fixture → inPark 0',
  );
  assertEq(
    raw[2].osm_dist_green,
    999,
    'enrichTrack — no green space in fixture → distGreen sentinel 999',
  );
  assertEq(
    raw[2].osm_canopy_pct_50m,
    0,
    'enrichTrack — no trees in fixture → canopy_pct 0',
  );
  assertEq(
    raw[2].osm_building_density_50m,
    0,
    'enrichTrack — no buildings in fixture → building density 0',
  );
});

test('enrichTrack: a clear error when the walk has no valid GPS', () => {
  const analyzer = {
    raw: [{ time: 0, lat: NaN, lon: NaN }],
    getCoordinates() {
      return null;
    },
  };
  let threw = false;
  try {
    OSMEnricher.enrichTrack(analyzer, { elements: [] }, 50);
  } catch (err) {
    threw = true;
    assert(
      /valid GPS/.test(err.message),
      'enrichTrack error message mentions missing GPS',
    );
  }
  assert(threw, 'enrichTrack throws when no valid GPS coordinates exist');
});

// Two tracks enriched against the SAME shared osmJson reference (the
// collective-mode case: ui_enrichment.mjs fetches one osmJson for a union bbox and
// enriches every active track against it) end up with === identical
// analyzer.osmGeoms — reconstructGeometries() isn't redone per track.
test('enrichTrack: two walks sharing one osmJson each get their own values', () => {
  const osmJson = {
    elements: [
      { type: 'node', id: 1, lat: 51.5, lon: -0.1 },
      { type: 'node', id: 2, lat: 51.501, lon: -0.1 },
      { type: 'way', id: 100, nodes: [1, 2], tags: { highway: 'residential' } },
    ],
  };
  function makeAnalyzer() {
    const raw = [];
    for (let i = 0; i < 3; i++)
      raw.push({ time: i, lat: 51.5 + i * 0.0001, lon: -0.1 });
    return { raw };
  }
  const analyzerA = makeAnalyzer();
  const analyzerB = makeAnalyzer();
  OSMEnricher.enrichTrack(analyzerA, osmJson, 50);
  OSMEnricher.enrichTrack(analyzerB, osmJson, 50);
  assert(
    analyzerA.osmGeoms === analyzerB.osmGeoms,
    'enrichTrack — two tracks sharing the same osmJson reference end up with the identical (===) osmGeoms object',
  );
});

// enrichTrack with snapParams.enabled runs the HMM-Viterbi snap branch:
// it populates analyzer.snappedGps for the full timeline AND still stamps the
// osm_* fields; a subsequent non-snap run clears snappedGps back to null.
test('enrichTrack: with snapping on, fills snappedGps and still fills the environment columns', () => {
  const osmJson = {
    elements: [
      { type: 'node', id: 1, lat: 51.5, lon: -0.1 },
      { type: 'node', id: 2, lat: 51.501, lon: -0.1 },
      { type: 'node', id: 3, lat: 51.502, lon: -0.1 },
      {
        type: 'way',
        id: 100,
        nodes: [1, 2, 3],
        tags: { highway: 'residential' },
      },
    ],
  };
  const raw = [];
  const offset = 3 / 111320; // ~3 m east of the N-S road
  for (let i = 0; i < 8; i++) {
    raw.push({ time: i, lat: 51.5 + i * 0.00025, lon: -0.1 + offset });
  }
  const analyzer = {
    raw,
    getCoordinates(i) {
      const r = this.raw[i];
      return { lat: r.lat, lon: r.lon };
    },
  };

  OSMEnricher.enrichTrack(analyzer, osmJson, 50, {
    enabled: true,
    radiusOut: 40,
  });

  assert(analyzer.isEnriched === true, 'enrichTrack (snap) — sets isEnriched');
  assert(
    Array.isArray(analyzer.snappedGps) &&
      analyzer.snappedGps.length === raw.length,
    'enrichTrack (snap) — snappedGps populated across the whole raw timeline',
  );
  const validSnaps = analyzer.snappedGps.filter(
    (s) => s && !isNaN(s.lat) && !isNaN(s.lon),
  );
  assert(
    validSnaps.length === raw.length,
    'enrichTrack (snap) — every row got a real snapped coordinate (gap-fill covers the whole timeline)',
  );
  // The raw track runs ~3 m EAST of an exactly-N-S road at lon -0.1000, so a
  // correct snap must pull every blended position WEST (toward the road) —
  // strictly between the road and the raw fix. A garbage/no-op snap would not.
  for (let i = 0; i < raw.length; i++) {
    const s = analyzer.snappedGps[i];
    assert(
      s.lon < raw[i].lon && s.lon >= -0.1 - 1e-9,
      `enrichTrack (snap) — row ${i} pulled toward the road (snapped lon ${s.lon} between road -0.1000 and raw ${raw[i].lon})`,
    );
  }
  for (let i = 0; i < raw.length; i++) {
    assertEq(
      raw[i].osm_road_class,
      'residential',
      `enrichTrack (snap) — row ${i} still stamped with the road class`,
    );
  }

  OSMEnricher.enrichTrack(analyzer, osmJson, 50); // no snapParams
  assertEq(
    analyzer.snappedGps,
    null,
    'enrichTrack (no snap) — clears any stale snappedGps to null',
  );
});

// _evaluatePosition — distance to a major road runs to the estimated kerb:
// half the carriageway (from width, else lanes, else a default) is taken off
// the centre-line distance, and a point inside the carriageway reads 0.
test('_evaluatePosition: distance to a major road is to the kerb, not the centre line', () => {
  const road = (tags) => ({
    type: 'way',
    id: 'r',
    tags: { highway: 'primary', ...tags },
    coordinates: [
      { lat: 51.5, lon: -0.1 },
      { lat: 51.501, lon: -0.1 },
    ],
  });
  const at = (eastM, tags) =>
    OSMEnricher._evaluatePosition(
      51.5005,
      -0.1 + eastM / (111320 * Math.cos((51.5005 * Math.PI) / 180)),
      [road(tags)],
      50,
    ).distMajorRoad;
  assertClose(
    at(10, {}),
    10 - 3.25,
    0.05,
    'kerb distance — two-way default of 2 lanes',
  );
  assertClose(
    at(10, { oneway: 'yes' }),
    10 - 1.625,
    0.05,
    'kerb distance — one-way primary defaults to 1 lane',
  );
  assertClose(
    at(10, { lanes: '4' }),
    10 - 6.5,
    0.05,
    'kerb distance — from the lanes tag',
  );
  assertClose(
    at(10, { width: '9 m', lanes: '4' }),
    10 - 4.5,
    0.05,
    'kerb distance — width tag wins over lanes',
  );
  assertEq(
    at(1, {}),
    0,
    'kerb distance — a point inside the carriageway reads 0',
  );
});

// _evaluatePosition — walking directly on steps (<= 5 m) keeps 'steps'
// even when a vehicular road is within 25 m, whereas a pavement ('footway')
// beside the same road still attributes to the vehicular road.
test('_evaluatePosition: standing on steps stays "steps" even beside a road', () => {
  const mPerDegLon = 111320 * Math.cos((51.5005 * Math.PI) / 180);
  const wayAt = (id, highway, eastM) => ({
    type: 'way',
    id,
    tags: { highway },
    coordinates: [
      { lat: 51.5, lon: -0.1 + eastM / mPerDegLon },
      { lat: 51.501, lon: -0.1 + eastM / mPerDegLon },
    ],
  });
  const nearbyRoad = wayAt('r1', 'primary', 15);
  const stepsHere = wayAt('s1', 'steps', 2);
  const footwayHere = wayAt('f1', 'footway', 2);

  assertEq(
    OSMEnricher._evaluatePosition(51.5005, -0.1, [nearbyRoad, stepsHere], 50)
      .roadClass,
    'steps',
    'steps within 5 m are not overwritten by a vehicular road 15 m away',
  );
  assertEq(
    OSMEnricher._evaluatePosition(51.5005, -0.1, [nearbyRoad, footwayHere], 50)
      .roadClass,
    'primary',
    'footway within 5 m is still attributed to a vehicular road 15 m away',
  );
  // Steps 8 m away (not on them) still yield to a vehicular road 15 m away.
  const stepsFar = wayAt('s2', 'steps', 8);
  assertEq(
    OSMEnricher._evaluatePosition(51.5005, -0.1, [nearbyRoad, stepsFar], 50)
      .roadClass,
    'primary',
    'steps beyond 5 m yield to a vehicular road within 25 m',
  );
});

test('green/canopy buffer sampling points are area-weighted', () => {
  const g = OSMEnricher._buildSamplingGrid(51.5, -0.1, 50);
  const sum = g.reduce((s, p) => s + p.w, 0);
  assert.ok(Math.abs(sum - 1) < 1e-12);
  // Perimeter ring = annulus 0.75r..r = 7/16 of the disc (was 16/25).
  const perimeter = g.slice(9).reduce((s, p) => s + p.w, 0);
  assert.ok(Math.abs(perimeter - 7 / 16) < 1e-12);
});

test('OSM metrics: no values where there is no position; before the first evaluation point they hold, not extrapolate', () => {
  const metrics = (green, distRoad) => ({
    roadClass: 'residential',
    inPark: 0,
    distMajorRoad: distRoad,
    greenSpacePct: green,
    distGreen: 40,
    canopyPct: 0,
    buildingDensity: 1,
    distWater: 200,
    treeDensity: 0,
    amenityCount: 0,
  });
  // First GPS fix at row 45 (rows 0-44 have no position); first evaluation
  // point at row 50.
  const computed = [
    { idx: 50, metrics: metrics(20, 100) },
    { idx: 60, metrics: metrics(40, 50) },
  ];
  const raw = Array.from({ length: 61 }, (_, i) =>
    i >= 45 ? { lat: 51.5, lon: -0.1 } : { lat: NaN, lon: NaN },
  );
  OSMEnricher._projectToTimeline(raw, computed);
  assert.strictEqual(raw[0].osm_road_class, null);
  assert.ok(Number.isNaN(raw[44].osm_green_pct_50m));
  // Unclamped, row 45 would read green 10 % and a 125 m road distance.
  assert.strictEqual(raw[45].osm_green_pct_50m, 20);
  assert.strictEqual(raw[45].osm_dist_major_road, 100);
  assert.strictEqual(raw[55].osm_green_pct_50m, 30); // still interpolates between fixes
});

test('snapTrackGps: no roads or no rows gives nothing, and leaves the walk alone', () => {
  const walk = () => ({ raw: [{ time: 0, lat: 51.5, lon: -0.1 }] });
  for (const geoms of [null, {}, { ways: [] }]) {
    const a = walk();
    assertEq(OSMEnricher.snapTrackGps(a, geoms), null, 'no roads');
    assert.deepStrictEqual(a, walk());
  }
  const roads = { ways: [{ type: 'way' }] };
  assertEq(OSMEnricher.snapTrackGps({ raw: [] }, roads), null, 'no rows');
  assertEq(OSMEnricher.snapTrackGps(null, roads), null, 'no walk');
});

// --- junctionPassages: which junctions a walk went through ---
// The real snapping and the real junction code, on a made-up crossing: a road
// running west to east, cut in two at the junction 150 m along, where a side
// road goes north. Positions are in metres from the road's west end.
const metres = (x, y) => ({
  lat: 51.5 + y / 111320,
  lon: -0.1 + x / (111320 * Math.cos((51.5 * Math.PI) / 180)),
});
const crossing = () => ({
  elements: [
    { type: 'node', id: 1, ...metres(0, 0) },
    { type: 'node', id: 2, ...metres(150, 0) },
    { type: 'node', id: 3, ...metres(300, 0) },
    { type: 'node', id: 4, ...metres(150, 150) },
    {
      type: 'way',
      id: 'WEST',
      nodes: [1, 2],
      tags: { highway: 'residential' },
    },
    {
      type: 'way',
      id: 'EAST',
      nodes: [2, 3],
      tags: { highway: 'residential' },
    },
    {
      type: 'way',
      id: 'SIDE',
      nodes: [2, 4],
      tags: { highway: 'residential' },
    },
  ],
});

/** A walk through `corners` at 1.5 m/s, one row a second, with its map data. */
function walkThrough(corners, osmJson = crossing()) {
  const raw = [];
  for (let c = 1; c < corners.length; c++) {
    const [x0, y0] = corners[c - 1];
    const [x1, y1] = corners[c];
    const steps = Math.round(Math.hypot(x1 - x0, y1 - y0) / 1.5);
    for (let k = 0; k < steps; k++) {
      const f = k / steps;
      raw.push({
        time: raw.length,
        ...metres(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f),
      });
    }
  }
  const walk = { raw };
  OSMEnricher.enrichTrack(walk, osmJson, 50);
  return walk;
}
// Both walks keep 3 m to the side of the road.
const STRAIGHT_ON = [
  [15, 3],
  [285, 3],
];
const TURNS_NORTH = [
  [15, 3],
  [147, 3],
  [147, 135],
];

const atJunctions = (passages) => passages.filter((p) => p.kind !== 'control');

test('junctionPassages: a walk that turns up the side road is a turn, one that carries on is straight', () => {
  const turned = atJunctions(
    OSMEnricher.junctionPassages(walkThrough(TURNS_NORTH)),
  );
  assert.deepStrictEqual(
    turned.map((p) => [p.decision, p.inWay, p.outWay, p.degree]),
    [['turn', 'WEST', 'SIDE', 3]],
  );
  // Clockwise is positive, so a left turn is about -90 degrees.
  assertClose(turned[0].turnAngleDeg, -90, 15, 'a left turn');
  // The corner is 132 m into the walk.
  assertClose(turned[0].time, 132 / 1.5, 2, 'timed at the corner');

  const straight = atJunctions(
    OSMEnricher.junctionPassages(walkThrough(STRAIGHT_ON)),
  );
  assert.deepStrictEqual(
    straight.map((p) => [p.decision, p.inWay, p.outWay, p.degree]),
    [['straight', 'WEST', 'EAST', 3]],
  );
});

test('junctionPassages: also picks plain stretches of road to compare with, away from the junction', () => {
  const plain = OSMEnricher.junctionPassages(walkThrough(STRAIGHT_ON)).filter(
    (p) => p.kind === 'control',
  );
  assert.deepStrictEqual([...new Set(plain.map((p) => p.inWay))].sort(), [
    'EAST',
    'WEST',
  ]);
  for (const p of plain) {
    const away = GeoUtils.haversineMeters(
      p.lat,
      p.lon,
      metres(150, 0).lat,
      metres(150, 0).lon,
    );
    assert(away >= 30, `${p.key} is ${away} m from the junction`);
  }
});

test('junctionPassages: the motion sensor, when there is one, times the turn', () => {
  const walk = walkThrough(TURNS_NORTH);
  // GPS puts the corner at 88 s; the body turned left from 83 s to 85 s.
  walk.motionSummary = {
    yawRateRadS: new Float64Array(walk.raw.length),
    turnValid: new Uint8Array(walk.raw.length).fill(1),
  };
  walk.motionSummary.yawRateRadS.fill(Math.PI / 6, 83, 86);
  const [turn] = atJunctions(OSMEnricher.junctionPassages(walk));
  assertEq(turn.gyroTurnTimed, true, 'timed by the motion sensor');
  assertEq(turn.timeEnter, 83, 'turn starts');
  assertEq(turn.timeExit, 85, 'turn ends');
});

test('junctionPassages: nothing for a walk without map data, or never near a road', () => {
  assert.deepStrictEqual(OSMEnricher.junctionPassages(null), []);

  // Roads loaded, but the walk's own map step has not finished.
  const notYet = walkThrough(TURNS_NORTH);
  notYet.isEnriched = false;
  assert.deepStrictEqual(OSMEnricher.junctionPassages(notYet), []);

  // Snapped positions kept, but the roads they came from are gone.
  const noRoads = walkThrough(TURNS_NORTH);
  noRoads.snappedGps = OSMEnricher.analysisSnap(noRoads);
  noRoads.osmGeoms = null;
  assert.deepStrictEqual(OSMEnricher.junctionPassages(noRoads), []);

  const emptyMap = walkThrough(TURNS_NORTH, { elements: [] });
  assert.deepStrictEqual(OSMEnricher.junctionPassages(emptyMap), []);

  const inAField = walkThrough([
    [15, 400],
    [285, 400],
  ]);
  assert.deepStrictEqual(OSMEnricher.junctionPassages(inAField), []);
});

test('junctionPassages: remembers its answer until the roads or the snapped walk change', () => {
  const walk = walkThrough(TURNS_NORTH);
  const first = OSMEnricher.junctionPassages(walk);
  assertEq(OSMEnricher.junctionPassages(walk), first, 'same list again');
  assertEq(walk.snappedGps, null, 'the map keeps showing the walk unsnapped');

  // Snapping switched on for the map: the walk now has other positions.
  walk.snappedGps = OSMEnricher.analysisSnap(walk).map((p) => ({ ...p }));
  const resnapped = OSMEnricher.junctionPassages(walk);
  assert(resnapped !== first, 'worked out afresh for the new positions');
  assert.deepStrictEqual(resnapped, first);

  // New roads, without the one going east: the corner is now just a bend,
  // with no choice to make, so it is no longer a junction.
  const noEast = crossing();
  noEast.elements = noEast.elements.filter((e) => e.id !== 'EAST');
  walk.osmGeoms = OSMEnricher.reconstructGeometries(noEast);
  assertEq(atJunctions(first).length, 1, 'a junction on the old roads');
  assert.deepStrictEqual(
    atJunctions(OSMEnricher.junctionPassages(walk)),
    [],
    'worked out afresh for the new roads',
  );
});
