/**
 * Snap to roads: the rows between two matched points
 * (OSMEnricher._interpolateSnappedGps). Each row's shift blends between the
 * matches either side, and a row that would touch a building goes to the
 * pavement.
 *
 * Run: node --test tests/gps/test_snapped_gps_fill_in.js
 */
const test = require('node:test');
const { assert, assertEq, assertClose } = require('../support/asserts.js');
const { loadModule } = require('../support/load_module.js');
loadModule(`${__dirname}/../../src/gps/map_match.mjs`);
loadModule(`${__dirname}/../../src/osm/osm_enrichment.mjs`);
const MapMatcher = global.MapMatcher;
const OSMEnricher = global.OSMEnricher;
function matched(
  pos,
  shiftLat,
  alpha,
  wayId,
  dist = Math.abs(shiftLat) * 111320,
) {
  return {
    lat: pos.lat + alpha * shiftLat,
    lon: pos.lon,
    roadLat: pos.lat + shiftLat,
    roadLon: pos.lon,
    alpha,
    dist,
    wayId,
  };
}
const NAN_ROW = () => ({ lat: NaN, lon: NaN });

test('_interpolateSnappedGps: no matched rows, nothing changes', () => {
  const sg = [
    { lat: NaN, lon: NaN },
    { lat: NaN, lon: NaN },
    { lat: NaN, lon: NaN },
  ];
  const raw = [{ time: 0 }, { time: 1 }, { time: 2 }];
  OSMEnricher._interpolateSnappedGps(sg, raw);
  assert(
    sg.every((s) => isNaN(s.lat) && isNaN(s.lon)),
    '_interpolateSnappedGps — all-NaN snappedGps stays untouched (no valid anchor to fill from)',
  );
});

// _interpolateSnappedGps — every positioned row before the first matched
// one takes that row's shift and weight: rows at the same position snap to
// the same place, each in its own object.
test('_interpolateSnappedGps: rows before the first match take its shift', () => {
  const anchor = {
    lat: 51.5004, // 0.8 of the way from its position (51.5) to the road
    lon: -0.1,
    roadLat: 51.5005,
    roadLon: -0.1,
    alpha: 0.8,
    dist: 2,
    wayId: 100,
  };
  const sg = [{ lat: NaN, lon: NaN }, { lat: NaN, lon: NaN }, anchor];
  const raw = [
    { time: 0, lat: 51.5, lon: -0.1 },
    { time: 1, lat: 51.5, lon: -0.1 },
    { time: 2, lat: 51.5, lon: -0.1 },
  ];
  OSMEnricher._interpolateSnappedGps(sg, raw);
  assertEq(
    sg[0].lat,
    anchor.lat,
    '_interpolateSnappedGps — fill-before-first: a row at the same position snaps to the same place',
  );
  assertEq(
    sg[1].wayId,
    anchor.wayId,
    "_interpolateSnappedGps — fill-before-first takes the first matched row's wayId",
  );
  assert(
    sg[0] !== anchor && sg[1] !== anchor && sg[0] !== sg[1],
    '_interpolateSnappedGps — fill-before-first gives each earlier index its own object, not a shared reference',
  );
});

// _interpolateSnappedGps — every positioned row after the last matched one
// takes its shift and weight; the matched row itself is left as it was.
test('_interpolateSnappedGps: rows after the last match take its shift', () => {
  const anchor = {
    lat: 51.50005, // halfway from its position (51.5) to the road
    lon: -0.1,
    roadLat: 51.5001,
    roadLon: -0.1,
    alpha: 0.5,
    dist: 1,
    wayId: 100,
  };
  const sg = [anchor, { lat: NaN, lon: NaN }, { lat: NaN, lon: NaN }];
  const originalAnchorRef = sg[0];
  const raw = [
    { time: 0, lat: 51.5, lon: -0.1 },
    { time: 1, lat: 51.5, lon: -0.1 },
    { time: 2, lat: 51.5, lon: -0.1 },
  ];
  OSMEnricher._interpolateSnappedGps(sg, raw);
  assertEq(
    sg[1].lat,
    anchor.lat,
    '_interpolateSnappedGps — fill-after-last: a row at the same position snaps to the same place',
  );
  assertEq(
    sg[2].wayId,
    anchor.wayId,
    "_interpolateSnappedGps — fill-after-last takes the last matched row's wayId",
  );
  assert(
    sg[0] === originalAnchorRef,
    '_interpolateSnappedGps — the matched row itself is left untouched',
  );
});

// _interpolateSnappedGps — rows with no position (before the first GPS fix,
// after the last) get no snap: the end fills stop at the positioned rows.
test('_interpolateSnappedGps: rows with no position get no snap', () => {
  const snap = (lat) => ({
    lat,
    lon: -0.1,
    roadLat: lat,
    roadLon: -0.1,
    alpha: 1,
    dist: 0,
    wayId: 100,
  });
  const nan = () => ({ lat: NaN, lon: NaN });
  const sg = [nan(), nan(), snap(51.5002), nan(), snap(51.5004), nan(), nan()];
  const P = (t) => ({ time: t, lat: 51.5, lon: -0.1 });
  const X = (t) => ({ time: t, lat: NaN, lon: NaN });
  const raw = [X(0), P(1), P(2), P(3), P(4), P(5), X(6)];
  OSMEnricher._interpolateSnappedGps(sg, raw);
  assert(
    isNaN(sg[0].lat) && isNaN(sg[6].lat),
    '_interpolateSnappedGps — rows with no position before/after the fixes stay unsnapped',
  );
  assertEq(
    sg[1].lat,
    51.5002,
    '_interpolateSnappedGps — a positioned row before the first snap is still filled',
  );
  assertEq(
    sg[5].lat,
    51.5004,
    '_interpolateSnappedGps — a positioned row after the last snap is still filled',
  );

  // Same result when the caller passes the positions explicitly.
  const sg2 = [nan(), nan(), snap(51.5002), nan(), snap(51.5004), nan(), nan()];
  OSMEnricher._interpolateSnappedGps(sg2, raw, [{ idx: 1 }, { idx: 5 }]);
  assert(
    isNaN(sg2[0].lat) && isNaN(sg2[6].lat) && sg2[1].lat === 51.5002,
    '_interpolateSnappedGps — explicit positions bound the end fills the same way',
  );
});

// _interpolateSnappedGps — an in-between row is its own position plus the
// shift and weight blended from the matched rows either side.
test('_interpolateSnappedGps: a row in between blends the shifts either side', () => {
  const raw = [
    { time: 0, lat: 51.5, lon: -0.1 },
    { time: 1, lat: 51.5005, lon: -0.1002 },
    { time: 2, lat: 51.501, lon: -0.1 },
  ];
  const sg = [
    matched(raw[0], 0.00002, 0.6, 100),
    NAN_ROW(),
    matched(raw[2], 0.00006, 1.0, 100),
  ];
  OSMEnricher._interpolateSnappedGps(sg, raw);
  // Halfway: shift 0.00004, weight 0.8.
  assertClose(
    sg[1].roadLat,
    51.5005 + 0.00004,
    1e-12,
    '_interpolateSnappedGps — road point is the row position plus the blended shift',
  );
  assertClose(
    sg[1].lat,
    51.5005 + 0.8 * 0.00004,
    1e-12,
    '_interpolateSnappedGps — snapped position applies the blended weight to the blended shift',
  );
  assertClose(
    sg[1].lon,
    -0.1002,
    1e-12,
    "_interpolateSnappedGps — a row off the matched rows' line keeps its own shape (no re-projection)",
  );
  assertClose(
    sg[1].alpha,
    0.8,
    1e-12,
    '_interpolateSnappedGps — weight is blended',
  );
});

// _interpolateSnappedGps — rows use the positions the matcher was given,
// not the raw fixes. A raw fix metres off the smoothed path would otherwise
// carry its offset into the snapped path, which then runs ahead and snaps
// back at every matched row.
test('_interpolateSnappedGps: uses the positions the matcher was given, not the raw fixes', () => {
  const raw = [
    { time: 0, lat: 51.5, lon: -0.1 },
    { time: 1, lat: 51.5008, lon: -0.1001 },
    { time: 2, lat: 51.501, lon: -0.1 },
  ];
  const positions = [
    { idx: 0, lat: 51.5, lon: -0.1 },
    { idx: 1, lat: 51.5005, lon: -0.1 },
    { idx: 2, lat: 51.501, lon: -0.1 },
  ];
  const sg = [
    matched(positions[0], 0.00001, 1, 100),
    NAN_ROW(),
    matched(positions[2], 0.00001, 1, 100),
  ];
  OSMEnricher._interpolateSnappedGps(sg, raw, positions);
  assertClose(
    sg[1].lat,
    51.50051,
    1e-12,
    '_interpolateSnappedGps — in-between row follows the smoothed position, not the raw fix',
  );
});

// _interpolateSnappedGps — a long time gap between matched rows (a walker
// standing still, so the 3 m thinning keeps no rows) is filled like any other:
// leaving those rows unsnapped made the one matched row in the middle a spike.
test('_interpolateSnappedGps: a long wait between matched rows is filled like any other gap', () => {
  const raw = [
    { time: 0, lat: 51.5, lon: -0.1 },
    { time: 60, lat: 51.5, lon: -0.1 },
    { time: 120, lat: 51.5, lon: -0.1 },
  ];
  const sg = [
    matched(raw[0], 0.00005, 0.7, 100),
    NAN_ROW(),
    matched(raw[2], 0.00005, 0.7, 100),
  ];
  OSMEnricher._interpolateSnappedGps(sg, raw);
  assertClose(
    sg[1].lat,
    sg[0].lat,
    1e-12,
    '_interpolateSnappedGps — a standing walker stays snapped through a long gap',
  );
});

// _interpolateSnappedGps — matched rows on different ways: the shift blends
// across, and each row takes the way of the nearer matched row.
test('_interpolateSnappedGps: between two ways the shift blends, and each row takes the nearer way', () => {
  const raw = [0, 1, 2, 3, 4].map((t) => ({ time: t, lat: 51.5, lon: -0.1 }));
  const sg = [
    matched(raw[0], 0.00002, 1, 100),
    NAN_ROW(),
    NAN_ROW(),
    NAN_ROW(),
    matched(raw[4], -0.00002, 1, 200),
  ];
  OSMEnricher._interpolateSnappedGps(sg, raw);
  assertClose(
    sg[2].lat,
    51.5,
    1e-12,
    '_interpolateSnappedGps — shift blends evenly between two ways',
  );
  assertEq(
    sg[1].wayId,
    100,
    '_interpolateSnappedGps — row nearer the first way takes its wayId',
  );
  assertEq(
    sg[3].wayId,
    200,
    '_interpolateSnappedGps — row nearer the second way takes its wayId',
  );
});

// _interpolateSnappedGps — a matched row with no road in range (alpha 0,
// dist Infinity) fades the snap out; dist comes from the nearer matched row
// rather than blending with Infinity.
test('_interpolateSnappedGps: a match with no road in range fades the snap out', () => {
  const raw = [0, 1, 2, 3].map((t) => ({ time: t, lat: 51.5, lon: -0.1 }));
  const sg = [
    matched(raw[0], 0.00003, 0.9, 100, 3.3),
    NAN_ROW(),
    NAN_ROW(),
    {
      lat: 51.5,
      lon: -0.1,
      roadLat: 51.5,
      roadLon: -0.1,
      alpha: 0,
      wayId: null,
      dist: Infinity,
    },
  ];
  OSMEnricher._interpolateSnappedGps(sg, raw);
  assertClose(
    sg[1].alpha,
    0.6,
    1e-12,
    '_interpolateSnappedGps — weight fades towards the unmatched row',
  );
  assertEq(
    sg[1].dist,
    3.3,
    '_interpolateSnappedGps — dist from the nearer row when one end has none',
  );
  assertEq(
    sg[2].wayId,
    null,
    '_interpolateSnappedGps — row nearer the unmatched row has no way',
  );
  assertEq(sg[2].dist, Infinity, '_interpolateSnappedGps — and no distance');
});

// _interpolateSnappedGps — an in-between row grazing a building wall is
//     pushed out onto the pavement when evalPoints with nearby buildings are given.
test('_interpolateSnappedGps: a row grazing a building is pushed out to the pavement', () => {
  const m = (x) => x / 111320;
  const bldg = {
    type: 'way',
    id: 9001,
    nodes: [1, 2, 3, 4, 1],
    tags: { building: 'yes' },
    coordinates: [
      { lat: m(4), lon: m(10) },
      { lat: m(4), lon: m(90) },
      { lat: m(24), lon: m(90) },
      { lat: m(24), lon: m(10) },
      { lat: m(4), lon: m(10) },
    ],
  };
  const raw = [
    { lat: m(8), lon: m(20) }, // matched endpoint (shift -8 m, alpha 0.6 -> lat 3.2 m, outside)
    { lat: m(9.5), lon: m(50) }, // in-between row (shift -8 m, alpha 0.6 -> lat 4.7 m, 0.7 m inside wall)
    { lat: m(8), lon: m(80) }, // matched endpoint outside
  ];
  const sg = [
    {
      lat: m(3.2),
      lon: m(20),
      roadLat: 0,
      roadLon: m(20),
      alpha: 0.6,
      wayId: 1,
      dist: 8,
    },
    { lat: NaN, lon: NaN },
    {
      lat: m(3.2),
      lon: m(80),
      roadLat: 0,
      roadLon: m(80),
      alpha: 0.6,
      wayId: 1,
      dist: 8,
    },
  ];
  const evalPoints = [
    { idx: 0, nearby: [bldg] },
    { idx: 2, nearby: [bldg] },
  ];
  OSMEnricher._interpolateSnappedGps(sg, raw, null, evalPoints);
  assert(
    !MapMatcher._pointInBuilding(sg[1].lat, sg[1].lon, bldg),
    `_interpolateSnappedGps — in-between row grazing building is pushed onto pavement (lat=${(sg[1].lat * 111320).toFixed(2)}m)`,
  );
  assert(
    sg[1].alpha > 0.6 && sg[1].alpha < 0.9,
    `_interpolateSnappedGps — alpha raised just enough to clear wall onto pavement (got ${sg[1].alpha.toFixed(3)})`,
  );
});
