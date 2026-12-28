/**
 * Unit tests for geo_utils.mjs (GeoUtils) — pure geographic geometry helpers
 * used by the Bio Mapping GSR analyser map.
 *
 * Run: node --test tests/gps/test_geo_utils.js  (or `npm test` for the whole suite)
 */

const assert = require('node:assert');
const test = require('node:test');

const { GeoUtils } = require('../../src/gps/geo_utils.mjs');

const closeTo = (actual, expected, tolerance, msg) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${msg || ''} expected ${actual} to be within ${tolerance} of ${expected}`,
  );
};

// ---------------------------------------------------------------------------
// haversineMeters
// ---------------------------------------------------------------------------

test('haversineMeters: identical points are 0m apart', () => {
  assert.strictEqual(GeoUtils.haversineMeters(51.5, -0.1, 51.5, -0.1), 0);
});

test('haversineMeters: one degree of longitude along the equator matches R * radians(1) exactly (great-circle arc)', () => {
  // On the equator, the shortest path between two points at lat=0 IS the
  // equator itself (a great circle), so the haversine formula reduces
  // exactly to R * deltaAngleInRadians.
  const expected = GeoUtils.EARTH_RADIUS_M * (Math.PI / 180);
  const actual = GeoUtils.haversineMeters(0, 0, 0, 1);
  closeTo(actual, expected, 1e-6);
});

test('haversineMeters: one degree of latitude is close to the nominal 111.32km/deg constant', () => {
  const d = GeoUtils.haversineMeters(0, 0, 1, 0);
  closeTo(
    d,
    GeoUtils.METERS_PER_DEG_LAT,
    200,
    'one degree of latitude should be ~111.32km',
  );
});

test('haversineMeters: distance is symmetric (A->B === B->A)', () => {
  const ab = GeoUtils.haversineMeters(51.5074, -0.1278, 48.8566, 2.3522);
  const ba = GeoUtils.haversineMeters(48.8566, 2.3522, 51.5074, -0.1278);
  assert.strictEqual(ab, ba);
});

test('haversineMeters: London to Paris is approximately the well-known ~343km great-circle distance', () => {
  const d = GeoUtils.haversineMeters(51.5074, -0.1278, 48.8566, 2.3522);
  closeTo(d, 343500, 5000, 'London-Paris great circle distance');
});

// ---------------------------------------------------------------------------
// distanceToSegmentMeters
// ---------------------------------------------------------------------------

test('distanceToSegmentMeters: point exactly on the segment (interior) is ~0m away', () => {
  const d = GeoUtils.distanceToSegmentMeters(0, 5, 0, 0, 0, 10);
  closeTo(d, 0, 1e-6);
});

test('distanceToSegmentMeters: point at an endpoint is ~0m away', () => {
  const d = GeoUtils.distanceToSegmentMeters(0, 0, 0, 0, 0, 10);
  closeTo(d, 0, 1e-6);
});

test('distanceToSegmentMeters: perpendicular offset from an interior point projects cleanly to the METERS_PER_DEG_LAT scale', () => {
  // Segment runs along lat=0 from lon 0 to lon 10; probing at lon=5 keeps
  // the projection strictly interior (t=0.5), so the whole offset is a
  // pure latitude delta of 0.001 degrees.
  const d = GeoUtils.distanceToSegmentMeters(0.001, 5, 0, 0, 0, 10);
  closeTo(d, 0.001 * GeoUtils.METERS_PER_DEG_LAT, 0.5);
});

test('distanceToSegmentMeters: point beyond the segment end clamps to the nearest endpoint (t clamped to 1)', () => {
  // Same lon-only segment; point at lon=15 is 5 degrees past lon2=10.
  const d = GeoUtils.distanceToSegmentMeters(0, 15, 0, 0, 0, 10);
  closeTo(d, 5 * GeoUtils.METERS_PER_DEG_LAT, 1);
});

test('distanceToSegmentMeters: point before the segment start clamps to the nearest endpoint (t clamped to 0)', () => {
  const d = GeoUtils.distanceToSegmentMeters(0, -5, 0, 0, 0, 10);
  closeTo(d, 5 * GeoUtils.METERS_PER_DEG_LAT, 1);
});

test('distanceToSegmentMeters: zero-length segment (both endpoints identical) degrades to plain point distance', () => {
  // Pure latitude offset (lon=0 everywhere) so the cosLat longitude scaling
  // factor cancels out entirely, giving an exact expected value.
  const d = GeoUtils.distanceToSegmentMeters(2, 0, 0, 0, 0, 0);
  closeTo(d, 2 * GeoUtils.METERS_PER_DEG_LAT, 1e-6);
});

// ---------------------------------------------------------------------------
// projectPointToSegment — the snap primitive road-matching is built on. Only
// tested transitively before (via _projectToWay comparing itself to it); these
// are direct known-answer checks on the returned foot-of-perpendicular.
// ---------------------------------------------------------------------------

test('projectPointToSegment: interior point snaps to the foot of the perpendicular', () => {
  // Segment A(0,0)–B(0,1) runs due east along the equator; P sits 0.001° north
  // of its midpoint, so the closest point is (0, 0.5) and the distance is the
  // pure latitude offset.
  const r = GeoUtils.projectPointToSegment(0.001, 0.5, 0, 0, 0, 1);
  closeTo(r.lat, 0, 1e-9, 'snapped lat is on the segment');
  closeTo(r.lon, 0.5, 1e-6, 'snapped lon is the midpoint');
  closeTo(
    r.distance,
    0.001 * GeoUtils.METERS_PER_DEG_LAT,
    0.05,
    'distance = latitude offset',
  );
});

test('projectPointToSegment: a point past an endpoint clamps to that endpoint (t in [0,1])', () => {
  const past = GeoUtils.projectPointToSegment(0, 2, 0, 0, 0, 1); // beyond B
  closeTo(past.lat, 0, 1e-9);
  closeTo(past.lon, 1, 1e-9, 'clamps to endpoint B, not the infinite line');

  const before = GeoUtils.projectPointToSegment(0, -3, 0, 0, 0, 1); // behind A
  closeTo(before.lon, 0, 1e-9, 'clamps to endpoint A');
});

test('projectPointToSegment: a point already on the segment has ~zero distance and snaps to itself', () => {
  const r = GeoUtils.projectPointToSegment(0, 0.25, 0, 0, 0, 1);
  closeTo(r.distance, 0, 1e-6);
  closeTo(r.lon, 0.25, 1e-9);
});

// ---------------------------------------------------------------------------
// chaikinSmooth
// ---------------------------------------------------------------------------

test('chaikinSmooth: null/undefined input returns an empty array', () => {
  assert.deepStrictEqual(GeoUtils.chaikinSmooth(null), []);
  assert.deepStrictEqual(GeoUtils.chaikinSmooth(undefined), []);
});

test('chaikinSmooth: empty array input returns the same empty array unchanged', () => {
  const empty = [];
  assert.strictEqual(GeoUtils.chaikinSmooth(empty), empty);
});

test('chaikinSmooth: fewer than 3 points is returned unchanged (same reference) — nothing to smooth', () => {
  const pts = [
    { lat: 0, lon: 0 },
    { lat: 1, lon: 1 },
  ];
  assert.strictEqual(GeoUtils.chaikinSmooth(pts), pts);
});

test('chaikinSmooth: iterations=0 returns the deduplicated point list converted to {lat,lon,lng} form, unsmoothed', () => {
  // Accepts [lat, lon] array-pairs too; a consecutive exact duplicate is
  // collapsed before any smoothing pass runs.
  const result = GeoUtils.chaikinSmooth(
    [
      [0, 0],
      [0, 0],
      [5, 5],
      [10, 0],
    ],
    0,
    false,
  );
  assert.strictEqual(
    result.length,
    3,
    'the consecutive duplicate [0,0] should be collapsed',
  );
  assert.deepStrictEqual(result[0], { lat: 0, lon: 0, lng: 0 });
  assert.deepStrictEqual(result[1], { lat: 5, lon: 5, lng: 5 });
  assert.deepStrictEqual(result[2], { lat: 10, lon: 0, lng: 0 });
});

test('chaikinSmooth: a null/falsy element in the points array is treated as {lat:0,lon:0}', () => {
  const result = GeoUtils.chaikinSmooth(
    [null, { lat: 1, lon: 1 }, { lat: 2, lon: 2 }],
    0,
    false,
  );
  assert.strictEqual(result.length, 3);
  assert.deepStrictEqual(result[0], { lat: 0, lon: 0, lng: 0 });
});

test('chaikinSmooth: accepts Leaflet-style LatLng objects exposing lat()/lng() as methods', () => {
  const latlng = (lat, lng) => ({ lat: () => lat, lng: () => lng });
  const result = GeoUtils.chaikinSmooth(
    [latlng(1, 2), latlng(3, 4), latlng(5, 6)],
    0,
    false,
  );
  assert.deepStrictEqual(result, [
    { lat: 1, lon: 2, lng: 2 },
    { lat: 3, lon: 4, lng: 4 },
    { lat: 5, lon: 6, lng: 6 },
  ]);
});

test('chaikinSmooth: one iteration on an open 3-point path anchors the endpoints and inserts 2 cut points per segment', () => {
  const pts = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 10 },
    { lat: 10, lon: 10 },
  ];
  const result = GeoUtils.chaikinSmooth(pts, 1, false);
  // 2 segments * 2 cut-points + 2 anchored endpoints = 6 points.
  assert.strictEqual(result.length, 6);
  const expected = [
    { lat: 0, lon: 0, lng: 0 },
    { lat: 0, lon: 2.5, lng: 2.5 },
    { lat: 0, lon: 7.5, lng: 7.5 },
    { lat: 2.5, lon: 10, lng: 10 },
    { lat: 7.5, lon: 10, lng: 10 },
    { lat: 10, lon: 10, lng: 10 },
  ];
  assert.deepStrictEqual(result, expected);
});

test('chaikinSmooth: closed square loop dedupes the repeated closing vertex and re-closes the smoothed ring', () => {
  const square = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 10 },
    { lat: 10, lon: 10 },
    { lat: 10, lon: 0 },
    { lat: 0, lon: 0 }, // explicit closing vertex, same as first
  ];
  const result = GeoUtils.chaikinSmooth(square, 1, true);
  // 4 segments (wraps around) * 2 cut points + 1 re-appended closing point = 9.
  assert.strictEqual(result.length, 9);
  assert.deepStrictEqual(result[0], { lat: 0, lon: 2.5, lng: 2.5 });
  assert.deepStrictEqual(
    result[result.length - 1],
    result[0],
    'ring should be re-closed: last point === first point',
  );
});

test('chaikinSmooth: more iterations shortens total path length (progressively rounder, converging corner-cut)', () => {
  // NOTE: "distance from the nearest sample point to the original corner"
  // is NOT a valid measure of rounding here — it's confounded by point
  // density (more iterations = more samples = a sample happens to land
  // closer purely by resolution, even with zero further smoothing).
  // Verified numerically: for this exact corner, that metric goes 2.5 ->
  // 1.98 -> 1.82 -> ... i.e. it looks like it's "proving" progressive
  // rounding, but a *distance-to-the-polyline-as-a-path* check shows the
  // curve's closest approach to the corner is already at its converged
  // limit after a single iteration for this symmetric right-angle corner —
  // the earlier metric's improvement was pure sampling-density artifact.
  //
  // Total path length IS a true, monotonically-decreasing invariant of
  // Chaikin corner-cutting: each cut replaces a corner with a chord,
  // strictly shortening the path, converging toward the limit spline's
  // (shorter) length. That's what "progressively rounder" actually means
  // here, and it holds regardless of how densely the result is sampled.
  const pts = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 10 },
    { lat: 10, lon: 10 },
  ];
  const pathLength = (poly) => {
    let len = 0;
    for (let i = 0; i < poly.length - 1; i++) {
      len += Math.hypot(
        poly[i + 1].lat - poly[i].lat,
        poly[i + 1].lon - poly[i].lon,
      );
    }
    return len;
  };
  const original = pathLength(pts);
  const one = GeoUtils.chaikinSmooth(pts, 1, false);
  const three = GeoUtils.chaikinSmooth(pts, 3, false);
  const lenOne = pathLength(one);
  const lenThree = pathLength(three);

  assert.ok(
    lenOne < original,
    'even one corner cut should shorten the path below the sharp-cornered original',
  );
  assert.ok(
    lenThree < lenOne,
    'more iterations should shorten the path further, converging toward the limit curve',
  );
  assert.ok(
    three.length > one.length,
    'more iterations should also produce more points',
  );
});

// ---------------------------------------------------------------------------
// pointInPolygon
// ---------------------------------------------------------------------------

const SQUARE_OBJ = [
  { lat: 0, lon: 0 },
  { lat: 0, lon: 10 },
  { lat: 10, lon: 10 },
  { lat: 10, lon: 0 },
];
const SQUARE_ARR = [
  [0, 0],
  [0, 10],
  [10, 10],
  [10, 0],
];

test('pointInPolygon: point clearly inside a square ({lat,lon} form) returns true', () => {
  assert.strictEqual(GeoUtils.pointInPolygon(5, 5, SQUARE_OBJ), true);
});

test('pointInPolygon: point clearly outside a square ({lat,lon} form) returns false', () => {
  assert.strictEqual(GeoUtils.pointInPolygon(15, 15, SQUARE_OBJ), false);
});

test('pointInPolygon: accepts [lat,lon] array-pair polygon vertices identically to object form', () => {
  assert.strictEqual(GeoUtils.pointInPolygon(5, 5, SQUARE_ARR), true);
  assert.strictEqual(GeoUtils.pointInPolygon(15, 15, SQUARE_ARR), false);
});

test('pointInPolygon: point just outside one edge of the square returns false', () => {
  assert.strictEqual(GeoUtils.pointInPolygon(5, 10.5, SQUARE_OBJ), false);
});

test('pointInPolygon: empty polygon never contains any point', () => {
  assert.strictEqual(GeoUtils.pointInPolygon(0, 0, []), false);
});

test('pointInPolygon: works on a non-convex (L-shaped) polygon', () => {
  const lShape = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 10 },
    { lat: 5, lon: 10 },
    { lat: 5, lon: 5 },
    { lat: 10, lon: 5 },
    { lat: 10, lon: 0 },
  ];
  // Inside the "notch" cut out of the L (top-right of the L's bounding box) -> outside the shape.
  assert.strictEqual(GeoUtils.pointInPolygon(8, 8, lShape), false);
  // Inside the solid part of the L.
  assert.strictEqual(GeoUtils.pointInPolygon(2, 2, lShape), true);
  assert.strictEqual(GeoUtils.pointInPolygon(8, 2, lShape), true);
});

// ---------------------------------------------------------------------------
// shoelaceArea
// ---------------------------------------------------------------------------

test('shoelaceArea: unit square (object form) has area 1', () => {
  assert.strictEqual(GeoUtils.shoelaceArea(SQUARE_OBJ), 100); // 10x10 square from SQUARE_OBJ above
});

test('shoelaceArea: accepts [lat,lon] array-pair vertices identically to object form', () => {
  assert.strictEqual(GeoUtils.shoelaceArea(SQUARE_ARR), 100);
});

test('shoelaceArea: right triangle matches 0.5*base*height', () => {
  const tri = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 6 },
    { lat: 4, lon: 0 },
  ];
  assert.strictEqual(GeoUtils.shoelaceArea(tri), 12);
});

test('shoelaceArea: is winding-direction independent (reversed ring gives the same area)', () => {
  const reversed = [...SQUARE_OBJ].reverse();
  assert.strictEqual(
    GeoUtils.shoelaceArea(reversed),
    GeoUtils.shoelaceArea(SQUARE_OBJ),
  );
});

test('shoelaceArea: fewer than 3 points is degenerate — area 0', () => {
  assert.strictEqual(GeoUtils.shoelaceArea([]), 0);
  assert.strictEqual(GeoUtils.shoelaceArea([{ lat: 0, lon: 0 }]), 0);
  assert.strictEqual(
    GeoUtils.shoelaceArea([
      { lat: 0, lon: 0 },
      { lat: 1, lon: 1 },
    ]),
    0,
  );
});

test('shoelaceArea: collinear (degenerate, zero-width) points have zero area', () => {
  const line = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 5 },
    { lat: 0, lon: 10 },
  ];
  assert.strictEqual(GeoUtils.shoelaceArea(line), 0);
});

// ---------------------------------------------------------------------------
// getGeodesicScale
// ---------------------------------------------------------------------------

test('getGeodesicScale: returns correct meters per degree at equator and poles', () => {
  const eq = GeoUtils.getGeodesicScale(0);
  assert.strictEqual(eq.degToMeterLat, 111320);
  closeTo(eq.degToMeterLon, 111320, 1e-6);

  const lat60 = GeoUtils.getGeodesicScale(60);
  assert.strictEqual(lat60.degToMeterLat, 111320);
  closeTo(lat60.degToMeterLon, 111320 * 0.5, 1e-6);
});

// ---------------------------------------------------------------------------
// distanceMeters & distanceMetersSq
// ---------------------------------------------------------------------------

test('distanceMetersSq and distanceMeters: computes accurate Euclidean distances on flat-earth model', () => {
  const dSq = GeoUtils.distanceMetersSq(0, 0, 0.001, 0.001);
  const d = GeoUtils.distanceMeters(0, 0, 0.001, 0.001);
  closeTo(d * d, dSq, 1e-6);
  closeTo(d, 157.4302, 0.01);
});

// ---------------------------------------------------------------------------
// computeBounds & expandBounds
// ---------------------------------------------------------------------------

test('computeBounds: computes bounding box from objects, arrays, and applies margin padding', () => {
  assert.strictEqual(GeoUtils.computeBounds([]), null);

  const pts = [
    { lat: 51.5, lon: -0.1 },
    { lat: 51.6, lon: -0.05 },
  ];
  const bounds = GeoUtils.computeBounds(pts);
  assert.strictEqual(bounds.minLat, 51.5);
  assert.strictEqual(bounds.maxLat, 51.6);
  assert.strictEqual(bounds.minLon, -0.1);
  assert.strictEqual(bounds.maxLon, -0.05);

  const padded = GeoUtils.computeBounds(pts, 0.1);
  closeTo(padded.minLat, 51.49, 1e-6);
  closeTo(padded.maxLat, 51.61, 1e-6);
});

test('expandBounds: expands bounds accurately by buffer meters', () => {
  const bounds = { minLat: 51.5, maxLat: 51.52, minLon: -0.1, maxLon: -0.08 };
  const expanded = GeoUtils.expandBounds(bounds, 1113.2); // ~0.01 deg lat
  closeTo(expanded.minLat, 51.49, 1e-4);
  closeTo(expanded.maxLat, 51.53, 1e-4);
});

// ---------------------------------------------------------------------------
// bboxAreaKm2, bboxIntersects & unionBBox
// ---------------------------------------------------------------------------

test('bboxAreaKm2: computes realistic area in square km', () => {
  const bbox = { minLat: 0, maxLat: 1, minLon: 0, maxLon: 1 };
  const area = GeoUtils.bboxAreaKm2(bbox);
  closeTo(area, 111.32 * 111.32, 1);
});

test('bboxIntersects and unionBBox: tests overlap and union correctly', () => {
  const a = { minLat: 0, maxLat: 2, minLon: 0, maxLon: 2 };
  const b = { minLat: 1, maxLat: 3, minLon: 1, maxLon: 3 };
  const c = { minLat: 5, maxLat: 6, minLon: 5, maxLon: 6 };

  assert.strictEqual(GeoUtils.bboxIntersects(a, b), true);
  assert.strictEqual(GeoUtils.bboxIntersects(a, c), false);

  const union = GeoUtils.unionBBox([a, b, c]);
  assert.deepStrictEqual(union, { minLat: 0, maxLat: 6, minLon: 0, maxLon: 6 });
});

// ---------------------------------------------------------------------------
// bearingRad & bearingDeg
// ---------------------------------------------------------------------------

test('bearingDeg and bearingRad: accurately calculate forward azimuth across cardinal and diagonal directions', () => {
  // Due North
  closeTo(GeoUtils.bearingDeg(0, 0, 1, 0), 0, 1e-6, 'North bearing');
  closeTo(GeoUtils.bearingRad(0, 0, 1, 0), 0, 1e-6, 'North bearing rad');

  // Due East along equator
  closeTo(GeoUtils.bearingDeg(0, 0, 0, 1), 90, 1e-6, 'East bearing');
  closeTo(
    GeoUtils.bearingRad(0, 0, 0, 1),
    Math.PI / 2,
    1e-6,
    'East bearing rad',
  );

  // Due South
  closeTo(GeoUtils.bearingDeg(1, 0, 0, 0), 180, 1e-6, 'South bearing');
  closeTo(GeoUtils.bearingRad(1, 0, 0, 0), Math.PI, 1e-6, 'South bearing rad');

  // Due West along equator
  closeTo(GeoUtils.bearingDeg(0, 1, 0, 0), 270, 1e-6, 'West bearing');
  closeTo(
    GeoUtils.bearingRad(0, 1, 0, 0),
    -Math.PI / 2,
    1e-6,
    'West bearing rad',
  );

  // North-East diagonal (at equator)
  closeTo(GeoUtils.bearingDeg(0, 0, 1, 1), 45, 0.5, 'North-East bearing');

  // South-West diagonal
  closeTo(GeoUtils.bearingDeg(1, 1, 0, 0), 225, 0.5, 'South-West bearing');
});

// ---------------------------------------------------------------------------
// bboxContains
// ---------------------------------------------------------------------------

test('bboxContains: containment, tolerance and missing inputs', () => {
  const outer = { minLat: 0, minLon: 0, maxLat: 1, maxLon: 1 };
  assert.strictEqual(
    GeoUtils.bboxContains(outer, {
      minLat: 0.2,
      minLon: 0.2,
      maxLat: 0.8,
      maxLon: 0.8,
    }),
    true,
  );
  assert.strictEqual(GeoUtils.bboxContains(outer, outer), true, 'equal counts');
  assert.strictEqual(
    GeoUtils.bboxContains(outer, {
      minLat: 0,
      minLon: 0,
      maxLat: 1.1,
      maxLon: 1,
    }),
    false,
    'sticks out on one side',
  );
  assert.strictEqual(
    GeoUtils.bboxContains(outer, {
      minLat: 0,
      minLon: 0,
      maxLat: 1.0004,
      maxLon: 1,
    }),
    true,
    'within the default 0.0005° tolerance',
  );
  assert.strictEqual(GeoUtils.bboxContains(null, outer), false);
  assert.strictEqual(GeoUtils.bboxContains(outer, undefined), false);
});

test('distanceToSegmentMeters: east-west offset at London latitude matches haversine', () => {
  // North-south segment along lon 0; point 0.001° east of its middle.
  const lat = 51.5;
  const d = GeoUtils.distanceToSegmentMeters(
    lat,
    0.001,
    lat - 0.01,
    0,
    lat + 0.01,
    0,
  );
  const truth = GeoUtils.haversineMeters(lat, 0, lat, 0.001);
  // Without the cos(latitude) correction this would be ~1.6x too far.
  assert.ok(Math.abs(d - truth) / truth < 0.01, `got ${d}, want ~${truth}`);
});

test('distanceToSegmentMeters: diagonal offset at 60°N matches haversine to the foot point', () => {
  const r = GeoUtils.projectPointToSegment(
    60.0005,
    10.002,
    60,
    10,
    60.001,
    10.004,
  );
  const truth = GeoUtils.haversineMeters(60.0005, 10.002, r.lat, r.lon);
  assert.ok(
    Math.abs(r.distance - truth) < 0.05,
    `got ${r.distance}, want ~${truth}`,
  );
});

test('haversine of antipodal points is half the circumference, not NaN', () => {
  // This pair rounds the haversine term to 1.0000000000000002.
  const lat = -82.49999999999991;
  const d = GeoUtils.haversineMeters(lat, -179.9, -lat, 0.1);
  assert.ok(Math.abs(d - Math.PI * GeoUtils.EARTH_RADIUS_M) < 1, `${d}`);
});

test('pointInOsmGeom: a building with a courtyard holds what is in its walls, not in its yard', () => {
  const ring = (d) => ({
    coordinates: [
      { lat: -d, lon: -d },
      { lat: -d, lon: d },
      { lat: d, lon: d },
      { lat: d, lon: -d },
      { lat: -d, lon: -d },
    ],
  });
  const building = {
    type: 'relation',
    outerWays: [ring(10)],
    innerWays: [ring(4)],
  };
  const inside = (lat, lon, geom = building) =>
    GeoUtils.pointInOsmGeom(lat, lon, geom);
  assert.strictEqual(inside(7, 0), true, 'in the walls');
  assert.strictEqual(inside(0, 0), false, 'in the yard');
  assert.strictEqual(inside(20, 0), false, 'outside');

  // Only part of the outline was sent: it holds nothing.
  const part = {
    nodes: [1, 2, 3],
    coordinates: ring(10).coordinates.slice(0, 3),
  };
  assert.strictEqual(
    inside(-9, 0, { type: 'relation', outerWays: [part] }),
    false,
  );
});
