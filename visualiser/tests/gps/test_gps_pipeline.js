/**
 * The GPS steps between the raw fixes and the drawn line
 * (src/gps/gps_pipeline.mjs): the quality gates, the pull towards a matched
 * road, which gaps are joined, and filling in positions between fixes.
 * Simplifying the line (RDP) is in test_gps_noise_rdp.js.
 *
 * Run: node --test tests/gps/test_gps_pipeline.js
 */
const test = require('node:test');
const { assert, assertEq, assertClose } = require('../support/asserts.js');

global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
const { GeoUtils } = require('../../src/gps/geo_utils.mjs');
const { GpsPipeline } = require('../../src/gps/gps_pipeline.mjs');

const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');

test('applyHdopGate: drops a fix with a high HDOP, keeps one with none recorded', () => {
  const pts = [
    { lat: 0, lon: 0, time: 1, hdop: 1.5 },
    { lat: 1, lon: 1, time: 2, hdop: 3.5 },
    { lat: 2, lon: 2, time: 3, hdop: NaN },
  ];
  const result = GpsPipeline.applyHdopGate(pts, 2.0);
  assertEq(result.length, 2, 'HDOP gate keeps hdop≤2 and NaN');
  assertEq(result[0].hdop, 1.5, 'HDOP gate keeps low-hdop point');
});

test('applyFixTypeGate: drops only fix_type 1', () => {
  const pts = [
    { lat: 0, lon: 0, time: 1, fixType: 2 },
    { lat: 1, lon: 1, time: 2, fixType: 1 },
    { lat: 2, lon: 2, time: 3, fixType: null },
    { lat: 3, lon: 3, time: 4, fixType: 0 },
  ];
  const result = GpsPipeline.applyFixTypeGate(pts, 2);
  assertEq(result.length, 3, 'FixType gate keeps type≥2, null, and 0');
});

test('applyRDP: zero tolerance changes nothing', () => {
  const pts = [
    { lat: 0, lon: 0 },
    { lat: 1, lon: 1 },
    { lat: 2, lon: 2 },
  ];
  const result = GpsPipeline.applyRDP(pts, 0);
  assertEq(result, pts, 'RDP zero tolerance → passthrough');
});

test('applySnapCorrection: pulls a snapped point towards the road, leaves others', () => {
  const gpsPoints = [
    { lat: 50, lon: 10, origIdx: 0 },
    { lat: 51, lon: 11, origIdx: 1 },
  ];
  const snappedGps = {
    0: { alpha: 0.8, roadLat: 50.001, roadLon: 10.001 },
  };
  const result = GpsPipeline.applySnapCorrection(gpsPoints, snappedGps);
  assertEq(result.length, 2, 'SnapCorrection returns same count');
  // Point 0 should be blended toward road
  assert(result[0].lat !== 50, 'SnapCorrection blends snapped point lat');
  // Point 1 should be unchanged (no snap data)
  assertEq(result[1].lat, 51, 'SnapCorrection passes through unsnapped point');
});

test('applySnapCorrection: no snap data changes nothing', () => {
  const pts = [{ lat: 50, lon: 10, origIdx: 0 }];
  // Production code always checks analyzer.snappedGps before calling;
  // passing null directly would dereference null.  Test with empty object.
  const result = GpsPipeline.applySnapCorrection(pts, {});
  assertEq(result[0].lat, 50, 'SnapCorrection no-ops with empty snap data');
});

// isPlausibleGap — shared gap criterion used by both
// reconstructFilteredGps (interpolate vs blank) and the map renderer's
// path-segment breaking (manager/path.mjs's _renderPathSegments) Walking pace,
// well under maxSpeed → plausible
test('isPlausibleGap: a slow, short gap', () => {
  assert(
    GpsPipeline.isPlausibleGap(10, 8, 3.0),
    'isPlausibleGap: slow, short gap is plausible',
  );
});

// Implied speed (100m/1s = 100 m/s) far exceeds maxSpeed → not plausible,
// even though the gap itself is short in time — this is exactly the
// biomap_029/maxSpeed=1 bug: a huge jump in a fraction of a second used
// to sail through a time-only gate.
test('isPlausibleGap: too fast is refused however short the gap', () => {
  assert(
    !GpsPipeline.isPlausibleGap(100, 1, 3.0),
    'isPlausibleGap: implausible implied speed rejected regardless of how short the time gap is',
  );
});

test('isPlausibleGap: too fast is refused under the distance limit too', () => {
  assert(
    !GpsPipeline.isPlausibleGap(95, 10, 3.0),
    'isPlausibleGap: under the distance ceiling but implied speed still too high',
  );
});

test('isPlausibleGap: over 100 m is refused even at walking pace', () => {
  assert(
    !GpsPipeline.isPlausibleGap(150, 100, 3.0),
    'isPlausibleGap: distance ceiling rejects a long real detour disguised as a low average speed',
  );
});

test('isPlausibleGap: distance in no time is refused', () => {
  assert(
    !GpsPipeline.isPlausibleGap(5, 0, 3.0),
    'isPlausibleGap: zero dt with real distance is never plausible',
  );
});

// isImpossibleJump — lenient render-break rule: only jumps no real
// track (or snap/multipath error) could produce; noisy real data stays joined.
// 500 m in 1 s: impossible
test('isImpossibleJump: 500 m in a second, or distance in no time', () => {
  assert(GpsPipeline.isImpossibleJump(500, 1), 'impossible jump breaks');
  assert(
    GpsPipeline.isImpossibleJump(60, 0),
    'zero dt with real distance breaks',
  );
});

test('isImpossibleJump: a 30 m wobble is kept', () => {
  assert(!GpsPipeline.isImpossibleJump(30, 1), 'tens-of-metres wobble is kept');
});

test('isImpossibleJump: a fast but possible gap is kept', () => {
  assert(
    !GpsPipeline.isImpossibleJump(120, 10),
    'fast-but-possible gap is kept',
  );
});

test('isImpossibleJump: standing still is kept', () => {
  assert(!GpsPipeline.isImpossibleJump(0, 1), 'no movement is kept');
});

test('the curve between two fixes: speed, limit and end points', () => {
  const scale = GeoUtils.getGeodesicScale(51.5);

  // _velocityDegPerSec: missing velocity -> null (triggers the linear fallback)
  assert(
    GpsPipeline._velocityDegPerSec(undefined, 1, scale) === null,
    '_velocityDegPerSec: no east velocity -> null',
  );
  assert(
    GpsPipeline._velocityDegPerSec(1, NaN, scale) === null,
    '_velocityDegPerSec: no north velocity -> null',
  );
  // Due north -> pure latitude component; due east -> pure longitude
  {
    const v = GpsPipeline._velocityDegPerSec(0, 1, scale);
    assertClose(
      v.vLat,
      1 / scale.degToMeterLat,
      1e-15,
      '_velocityDegPerSec: north velocity -> lat',
    );
    assertEq(v.vLon, 0, '_velocityDegPerSec: north velocity -> no lon');
  }
  {
    const v = GpsPipeline._velocityDegPerSec(1, 0, scale);
    assertEq(v.vLat, 0, '_velocityDegPerSec: east velocity -> no lat');
    assertClose(
      v.vLon,
      1 / scale.degToMeterLon,
      1e-15,
      '_velocityDegPerSec: east velocity -> lon',
    );
  }

  // _clampHermiteTangent: small tangent (under the limit) passes through unchanged
  {
    const v = { vLat: 0.0001, vLon: 0 };
    const clamped = GpsPipeline._clampHermiteTangent(v, 1.0, 1.0); // chordMagDeg=1, dtTotal=1 -> limit=1 (K=1.0)
    assertEq(
      clamped.vLat,
      v.vLat,
      '_clampHermiteTangent: under-limit tangent unchanged (lat)',
    );
    assertEq(
      clamped.vLon,
      v.vLon,
      '_clampHermiteTangent: under-limit tangent unchanged (lon)',
    );
  }
  // Oversized tangent gets scaled down to exactly the limit magnitude
  {
    const v = { vLat: 10, vLon: 0 };
    const chordMagDeg = 0.001;
    const clamped = GpsPipeline._clampHermiteTangent(v, chordMagDeg, 1.0);
    assertClose(
      Math.hypot(clamped.vLat, clamped.vLon),
      chordMagDeg, // K=1.0
      1e-9,
      '_clampHermiteTangent: oversized tangent scaled down to the K*chord limit',
    );
  }
  // Zero-magnitude tangent (stationary anchor) passes through as-is, no divide-by-zero
  {
    const clamped = GpsPipeline._clampHermiteTangent(
      { vLat: 0, vLon: 0 },
      1.0,
      1.0,
    );
    assertEq(
      clamped.vLat,
      0,
      '_clampHermiteTangent: zero tangent stays zero (lat)',
    );
    assertEq(
      clamped.vLon,
      0,
      '_clampHermiteTangent: zero tangent stays zero (lon)',
    );
  }

  // _hermitePoint: boundary conditions — t=0 reproduces cA exactly, t=1 reproduces cB exactly,
  // regardless of the tangents (standard Hermite spline property).
  {
    const cA = { lat: 51.5, lon: -0.1 };
    const cB = { lat: 51.501, lon: -0.099 };
    const m0 = { vLat: 0.0005, vLon: 0.0002 };
    const m1 = { vLat: -0.0003, vLon: 0.0004 };
    const p0 = GpsPipeline._hermitePoint(cA, cB, m0, m1, 10, 0);
    assertClose(p0.lat, cA.lat, 1e-12, '_hermitePoint: t=0 reproduces cA.lat');
    assertClose(p0.lon, cA.lon, 1e-12, '_hermitePoint: t=0 reproduces cA.lon');
    const p1 = GpsPipeline._hermitePoint(cA, cB, m0, m1, 10, 1);
    assertClose(p1.lat, cB.lat, 1e-12, '_hermitePoint: t=1 reproduces cB.lat');
    assertClose(p1.lon, cB.lon, 1e-12, '_hermitePoint: t=1 reproduces cB.lon');
  }
});

test('reconstructFilteredGps: fills in between two fixes', () => {
  const mockAnalyzer = { filteredGps: null };
  const data = [
    { time: 0 },
    { time: 1 },
    { time: 2 },
    { time: 3 },
    { time: 4 },
  ];
  // ~8m diagonal over 4s (~2 m/s) — within the default 3.0 m/s plausibility
  // gate, unlike a 0.004° (~445m) jump which would now correctly be
  // rejected as an implausible ~111 m/s implied speed (see the speed-aware
  // gap rule in reconstructFilteredGps).
  const gpsPoints = [
    { lat: 0, lon: 0, origIdx: 0 },
    { lat: 0.00005, lon: 0.00005, origIdx: 4 },
  ];
  GpsPipeline.reconstructFilteredGps(mockAnalyzer, data, gpsPoints);
  const fg = mockAnalyzer.filteredGps;
  assertEq(fg.length, 5, 'reconstructFilteredGps fills full array');
  assertEq(fg[0].lat, 0, 'reconstructFilteredGps first anchor');
  assertEq(fg[4].lat, 0.00005, 'reconstructFilteredGps last anchor');
  // Middle points should be interpolated
  assert(
    fg[2].lat > 0 && fg[2].lat < 0.00005,
    'reconstructFilteredGps interpolates middle',
  );
});

test('reconstructFilteredGps: rows before the first fix get no position', () => {
  const mockAnalyzer = { filteredGps: null };
  const data = [{ time: 0 }, { time: 1 }, { time: 2 }, { time: 3 }];
  const gpsPoints = [
    { lat: 51.5, lon: -0.1, origIdx: 2 },
    { lat: 51.50001, lon: -0.1, origIdx: 3 },
  ];
  GpsPipeline.reconstructFilteredGps(mockAnalyzer, data, gpsPoints);
  const fg = mockAnalyzer.filteredGps;
  assert(
    Number.isNaN(fg[0].lat) && Number.isNaN(fg[1].lon),
    'reconstructFilteredGps leaves rows before the first fix without a position',
  );
  assertEq(fg[2].lat, 51.5, 'reconstructFilteredGps first fix kept');
});

test('reconstructFilteredGps: rows after the last fix get no position', () => {
  const mockAnalyzer = { filteredGps: null };
  const data = [{ time: 0 }, { time: 1 }, { time: 2 }, { time: 3 }];
  const gpsPoints = [
    { lat: 51.5, lon: -0.1, origIdx: 0 },
    { lat: 51.50001, lon: -0.1, origIdx: 1 },
  ];
  GpsPipeline.reconstructFilteredGps(mockAnalyzer, data, gpsPoints);
  const fg = mockAnalyzer.filteredGps;
  assertEq(fg[1].lat, 51.50001, 'reconstructFilteredGps last fix kept');
  assert(
    Number.isNaN(fg[2].lat) && Number.isNaN(fg[3].lon),
    'reconstructFilteredGps leaves rows after the last fix without a position',
  );
});

test('reconstructFilteredGps: a very large gap is left empty', () => {
  const mockAnalyzer = { filteredGps: null };
  const data = [{ time: 0 }, { time: 10 }, { time: 50 }, { time: 60 }];
  const gpsPoints = [
    { lat: 0, lon: 0, origIdx: 0 },
    { lat: 10, lon: 10, origIdx: 3 },
  ];
  GpsPipeline.reconstructFilteredGps(mockAnalyzer, data, gpsPoints);
  const fg = mockAnalyzer.filteredGps;
  // ~1,570km over 60s is wildly implausible at any maxSpeed → NaN
  assert(isNaN(fg[1].lat), 'reconstructFilteredGps NaN on large gap');
});

test('reconstructFilteredGps: bends towards the measured heading at a corner', () => {
  const mockAnalyzer = { filteredGps: null };
  const data = [];
  for (let i = 0; i <= 10; i++) data.push({ time: i });
  // Anchor A heading due east; anchor B arrives heading due north — a real
  // corner. The velocities are the filter's (velE/velN on the gpsPoints).
  const gpsPoints = [
    { lat: 51.5, lon: -0.1, origIdx: 0, velE: 1.5, velN: 0 },
    { lat: 51.5005, lon: -0.0997, origIdx: 10, velE: 0, velN: 1.5 },
  ];
  GpsPipeline.reconstructFilteredGps(mockAnalyzer, data, gpsPoints, 10.0);
  const fg = mockAnalyzer.filteredGps;
  const mid = fg[5];
  const lerpMidLat = (gpsPoints[0].lat + gpsPoints[1].lat) / 2;
  const lerpMidLon = (gpsPoints[0].lon + gpsPoints[1].lon) / 2;
  assert(
    Math.abs(mid.lat - lerpMidLat) > 1e-7 ||
      Math.abs(mid.lon - lerpMidLon) > 1e-7,
    'reconstructFilteredGps: Hermite midpoint at a corner differs from the plain straight-chord midpoint',
  );
  // Endpoints are exact regardless of the curve in between (Hermite boundary property)
  assertEq(
    fg[0].lat,
    gpsPoints[0].lat,
    'reconstructFilteredGps: Hermite still reproduces anchor A exactly',
  );
  assertEq(
    fg[10].lat,
    gpsPoints[1].lat,
    'reconstructFilteredGps: Hermite still reproduces anchor B exactly',
  );
});

test('reconstructFilteredGps: a straight line when the fixes carry no speed', () => {
  const mockAnalyzer = { filteredGps: null };
  const data = [];
  for (let i = 0; i <= 10; i++) data.push({ time: i });
  const gpsPoints = [
    { lat: 51.5, lon: -0.1, origIdx: 0 },
    { lat: 51.5005, lon: -0.0997, origIdx: 10 },
  ];
  GpsPipeline.reconstructFilteredGps(mockAnalyzer, data, gpsPoints, 10.0);
  const fg = mockAnalyzer.filteredGps;
  const mid = fg[5];
  const lerpMidLat = (gpsPoints[0].lat + gpsPoints[1].lat) / 2;
  const lerpMidLon = (gpsPoints[0].lon + gpsPoints[1].lon) / 2;
  assertClose(
    mid.lat,
    lerpMidLat,
    1e-12,
    'reconstructFilteredGps: no velocity -> exact plain lerp (lat)',
  );
  assertClose(
    mid.lon,
    lerpMidLon,
    1e-12,
    'reconstructFilteredGps: no velocity -> exact plain lerp (lon)',
  );
});

// reconstructFilteredGps — falls back to plain lerp when the endpoint
// tangents are much slower than the chord's own average velocity (e.g. real
// fixes dropped mid-segment by the HDOP/fix-type gate, so the anchors sit
// further apart than either one's own instantaneous speed implies). A naive
// Hermite curve there has to speed up mid-segment to still land on cB,
// which can exceed maxSpeed locally even though the chord average doesn't
// (found via tracks/biomap_029.csv producing extra broken 2D path segments
// that the 3D globe — which doesn't apply this same local-speed check — did
// not show).
test('reconstructFilteredGps: a straight line when the end speeds are far below the average', () => {
  const mockAnalyzer = { filteredGps: null };
  const data = [];
  for (let i = 0; i <= 8; i++) data.push({ time: i * 0.1 });
  const cA = { lat: 51.5, lon: -0.1, velE: 0, velN: 0 };
  const cB = { lat: 51.5 + 2.16 / 111320, lon: -0.1, velE: 0, velN: 0 }; // ~2.16 m north over 0.8s -> avg 2.7 m/s
  const gpsPoints = [
    { ...cA, origIdx: 0 },
    { ...cB, origIdx: 8 },
  ];
  GpsPipeline.reconstructFilteredGps(mockAnalyzer, data, gpsPoints, 3.0);
  const fg = mockAnalyzer.filteredGps;

  for (let i = 0; i <= 8; i++) {
    const ratio = i / 8;
    assertClose(
      fg[i].lat,
      cA.lat + ratio * (cB.lat - cA.lat),
      1e-12,
      `reconstructFilteredGps: slow-tangent/fast-chord segment falls back to plain lerp at i=${i}`,
    );
  }
});

// gapSpeedMultiplier / reconstructFilteredGps — a gap whose implied
// speed exceeds maxSpeed is still blanked to NaN by default (raw GPS jitter
// isn't trustworthy), but is connected once both anchors were confidently
// road-snapped (a matched-road jump is more trustworthy than the same jump
// in raw GPS) — found via tracks/biomap_026.csv producing extra broken 2D
// segments at large Snap Radius values, worst at HMM-matcher junction
// candidate flips.
test('reconstructFilteredGps: a gap too fast to walk is joined, an impossible one is not', () => {
  assertEq(
    GpsPipeline.gapSpeedMultiplier(null, 0, 1),
    1,
    'gapSpeedMultiplier: no snappedGps -> multiplier 1',
  );
  assertEq(
    GpsPipeline.gapSpeedMultiplier({ 0: { alpha: 0.9 } }, 0, 1),
    1,
    'gapSpeedMultiplier: only one side snapped -> multiplier 1',
  );
  assert(
    GpsPipeline.gapSpeedMultiplier(
      { 0: { alpha: 0.9 }, 1: { alpha: 0.5 } },
      0,
      1,
    ) > 1,
    'gapSpeedMultiplier: both sides confidently snapped -> multiplier > 1',
  );
  assertEq(
    GpsPipeline.gapSpeedMultiplier(
      { 0: { alpha: 0 }, 1: { alpha: 0.5 } },
      0,
      1,
    ),
    1,
    'gapSpeedMultiplier: alpha=0 on one side (no actual pull) -> multiplier 1',
  );

  const data = [];
  for (let i = 0; i <= 5; i++) data.push({ time: i * 0.1 });
  const cA = { lat: 51.556, lon: -0.071 };
  const cB = { lat: 51.556 + 5 / 111320, lon: -0.071 }; // ~5m over 0.5s -> 10 m/s, fails maxSpeed=3.0
  const gpsPoints = [
    { ...cA, origIdx: 0 },
    { ...cB, origIdx: 5 },
  ];

  // 10 m/s over 5 m is noise-level, not impossible: connected with or without snap
  const unsnapped = { filteredGps: null, snappedGps: null };
  GpsPipeline.reconstructFilteredGps(unsnapped, data, gpsPoints, 3.0);
  assert(
    !isNaN(unsnapped.filteredGps[2].lat),
    'reconstructFilteredGps: fast-but-not-impossible gap stays connected',
  );

  // A genuinely impossible jump (~500 m in 0.5 s) is still blanked
  const farB = { lat: 51.556 + 500 / 111320, lon: -0.071 };
  const impossible = { filteredGps: null, snappedGps: null };
  GpsPipeline.reconstructFilteredGps(
    impossible,
    data,
    [
      { ...cA, origIdx: 0 },
      { ...farB, origIdx: 5 },
    ],
    3.0,
  );
  assert(
    isNaN(impossible.filteredGps[2].lat),
    'reconstructFilteredGps: impossible jump is blanked (NaN)',
  );
});

test('reconstructFilteredGpsCached: the same data is worked out once', () => {
  const mockAnalyzer = { filteredGps: null, _filteredGpsCacheKey: null };
  const data = [{ time: 0 }, { time: 1 }, { time: 2 }];
  const gpsPoints = [
    { lat: 0, lon: 0, origIdx: 0 },
    { lat: 0.002, lon: 0.002, origIdx: 2 },
  ];
  GpsPipeline.reconstructFilteredGpsCached(mockAnalyzer, data, gpsPoints);
  const key1 = mockAnalyzer._filteredGpsCacheKey;
  assert(key1 && key1 !== 'empty', 'reconstructFilteredGpsCached sets key');

  // Second call with same data → cache hit
  mockAnalyzer.filteredGps = null; // clear to detect if overwritten
  GpsPipeline.reconstructFilteredGpsCached(mockAnalyzer, data, gpsPoints);
  assertEq(
    mockAnalyzer.filteredGps,
    null,
    'reconstructFilteredGpsCached hits cache (no recompute)',
  );
});

test('reconstructFilteredGpsCached: different positions are worked out again', () => {
  const mockAnalyzer = { filteredGps: null, _filteredGpsCacheKey: null };
  const data = [{ time: 0 }, { time: 1 }, { time: 2 }];
  const gpsPoints1 = [
    { lat: 50, lon: 10, origIdx: 0 },
    { lat: 50.002, lon: 10.002, origIdx: 2 },
  ];
  GpsPipeline.reconstructFilteredGpsCached(mockAnalyzer, data, gpsPoints1);
  const key1 = mockAnalyzer._filteredGpsCacheKey;

  // Different coordinates → cache miss, recompute
  const gpsPoints2 = [
    { lat: 51, lon: 11, origIdx: 0 },
    { lat: 51.002, lon: 11.002, origIdx: 2 },
  ];
  mockAnalyzer.filteredGps = null;
  GpsPipeline.reconstructFilteredGpsCached(mockAnalyzer, data, gpsPoints2);
  assert(
    mockAnalyzer.filteredGps !== null,
    'reconstructFilteredGpsCached recomputes on different coords',
  );
  assert(
    mockAnalyzer._filteredGpsCacheKey !== key1,
    'reconstructFilteredGpsCached key changes on different coords',
  );
});

test('downsampleForDisplay: off keeps every point', () => {
  const pts = [
    { lat: 0, lon: 0 },
    { lat: 1, lon: 1 },
    { lat: 2, lon: 2 },
  ];
  const result = GpsPipeline.downsampleForDisplay(pts, 10, false);
  assertEq(result.length, 3, 'downsample off → full array');
});

test('downsampleForDisplay: on keeps about one point a second', () => {
  const pts = [];
  for (let i = 0; i < 100; i++) pts.push({ lat: i, lon: i });
  const result = GpsPipeline.downsampleForDisplay(pts, 10, true);
  assert(
    result.length <= 12,
    `downsample 10 Hz → ≤12 points (got ${result.length})`,
  );
});

test('applyHdopGate: no points', () => {
  assertEq(
    GpsPipeline.applyHdopGate([], 2.0).length,
    0,
    'HDOP gate empty → empty',
  );
});

test('applyFixTypeGate: no points', () => {
  assertEq(
    GpsPipeline.applyFixTypeGate([], 2).length,
    0,
    'FixType gate empty → empty',
  );
});

test('applyFixTypeGate: a minimum below 2 lets everything through', () => {
  const pts = [{ fixType: 1 }, { fixType: 0 }];
  const r = GpsPipeline.applyFixTypeGate(pts, 1);
  assertEq(r, pts, 'FixType gate minFixType<2 → passthrough');
});

test('when every fix fails the HDOP gate the old smoothed path is not kept', () => {
  const lines = ['timestamp,lat,lon,hdop,pdop,sats,fix_type,gsr_raw'];
  for (let i = 0; i < 300; i++) {
    lines.push(
      `${(i / 10).toFixed(2)},${(51.5 + i * 1e-5).toFixed(7)},-0.0700000,1.5,2.0,12,3,5000.0`,
    );
  }
  const a = new GSRAnalyzer();
  const warn = console.warn;
  console.warn = () => {};
  try {
    a.parseCSV(`${lines.join('\n')}\n`);
  } finally {
    console.warn = warn;
  }
  const placed = () => a.filteredGps.filter((p) => !isNaN(p.lat)).length;

  GpsPipeline.ensureFilteredGps(a, { maxHdop: 3, maxSpeed: 3 });
  assert.strictEqual(placed(), 300);
  const fixes = GpsPipeline.ensureFilteredGps(a, { maxHdop: 0.8, maxSpeed: 3 });
  assert.strictEqual(fixes.length, 0);
  assert.strictEqual(placed(), 0);
  // And it comes back when the gate is opened again.
  GpsPipeline.ensureFilteredGps(a, { maxHdop: 3, maxSpeed: 3 });
  assert.strictEqual(placed(), 300);
});

test('fill-in between fixes follows time when rows are unevenly spaced', () => {
  // Fixes at t = 0 and t = 1; the rows between sit at 0.1, 0.2 and 0.9 s.
  const data = [0, 0.1, 0.2, 0.9, 1].map((time) => ({ time }));
  const analyzer = {};
  GpsPipeline.reconstructFilteredGps(
    analyzer,
    data,
    [
      { origIdx: 0, lat: 51.5, lon: 0 },
      { origIdx: 4, lat: 51.5001, lon: 0 },
    ],
    3,
  );
  const frac = (i) => (analyzer.filteredGps[i].lat - 51.5) / 0.0001;
  assert.ok(Math.abs(frac(1) - 0.1) < 1e-6, `row 1 at ${frac(1)}`);
  assert.ok(Math.abs(frac(3) - 0.9) < 1e-6, `row 3 at ${frac(3)}`);
});
