/**
 * The radio (RF) glow on the map (src/render/rf_fluid_renderer.mjs): how a ray
 * meets a segment, which walks and bands draw nothing, and the EM fog of each
 * node.
 *
 * Run: node --test tests/render/test_rf_fluid.js
 */

const assert = require('node:assert');
const test = require('node:test');

global.window = global;
const { GSR_CONST } = require('../../src/core/constants.mjs');
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
const { RFFluidRenderer } = require('../../src/render/rf_fluid_renderer.mjs');

const fullCsvText = [
  'Time (s),Raw Conductance (uS),Latitude,Longitude,rssi_815,rssi_868,rssi_915,em_fog',
  '0.00,5.12,56.3394,-2.7894,-91.5,-91.5,-91.5,10.0',
  '0.10,5.15,56.3395,-2.7895,-70.0,-82.0,-88.0,22.5',
].join('\n');
const analyzerFull = new GSRAnalyzer();
analyzerFull.parseCSV(fullCsvText);

const mockMap = {
  getPanes: () => ({ overlayPane: { appendChild: () => {} } }),
  getSize: () => ({ x: 800, y: 600 }),
  getBounds: () => ({ pad: () => ({ contains: () => true }) }),
  containerPointToLayerPoint: (pt) => ({ x: pt[0], y: pt[1] }),
  latLngToContainerPoint: (ll) => ({ x: ll[0] * 10, y: ll[1] * 10 }),
  on: () => {},
};
const renderer = new RFFluidRenderer(mockMap);

test('a ray finds the segment it crosses, and nothing when it misses', () => {
  // Test ray from (0, 0) in +X direction hitting vertical segment at x = 50 from y = -20 to y = 20
  const origin = { lat: 0, lon: 0 };
  const dirGeo = { dLat: 0, dLon: 1 };
  const segP1 = { lat: -20, lon: 50 };
  const segP2 = { lat: 20, lon: 50 };
  const t = renderer._raySegmentIntersectionGeo(origin, dirGeo, segP1, segP2);
  assert.strictEqual(
    t,
    50,
    'Ray should intersect vertical segment at distance fraction 50',
  );
  // Test ray missing segment
  const missDir = { dLat: 1, dLon: 0 };
  // Direction +Y
  const tMiss = renderer._raySegmentIntersectionGeo(
    origin,
    missDir,
    segP1,
    segP2,
  );
  assert.strictEqual(
    tMiss,
    null,
    'Ray in +Y should not intersect segment at lon = 50',
  );
});

test('a walk without radio readings gives nodes marked as having none', () => {
  const nonRfAnalyzer = new GSRAnalyzer();
  nonRfAnalyzer.parseCSV(
    [
      'Time (s),Raw Conductance (uS),Latitude,Longitude',
      '0.00,5.12,56.3394,-2.7894',
      // ~127m from the first point (0.001deg step, not 0.0001) — comfortably past
      // _precalculateSpatialFans's spatial-downsampling threshold (scaled to
      // radiusMeters, ~14m at the default 35m radius) so this fixture still
      // produces two distinct cached nodes regardless of that threshold's exact
      // value; this section is testing the non-RF guard, not thinning.
      '0.10,5.15,56.3405,-2.7905',
    ].join('\n'),
  );
  assert.strictEqual(
    nonRfAnalyzer.hasRfData,
    false,
    'hasRfData should be false for non-RF track',
  );
  renderer.setData(nonRfAnalyzer.raw, null);
  assert.strictEqual(renderer.cachedNodes.length, 2, 'Should cache 2 nodes');
  assert.strictEqual(
    renderer.cachedNodes[0].hasRf,
    false,
    'Node 0 hasRf should be false',
  );
  assert.strictEqual(
    renderer.cachedNodes[1].hasRf,
    false,
    'Node 1 hasRf should be false',
  );
});

test('a band that never rises above the noise floor draws nothing', () => {
  const rfAnalyzerSample = new GSRAnalyzer();
  rfAnalyzerSample.parseCSV(
    [
      'timestamp,lat,lon,hdop,fix_type,em_fog,rssi_815,rssi_868,rssi_915',
      // ~127m between consecutive points (0.001deg step) — see the comment on
      // the non-RF guard fixture above; _calculateRssiStats reads this.cachedNodes
      // (post spatial-downsampling), so a tightly-spaced fixture would silently
      // thin away the very peak values these assertions check for.
      '0.00,56.3394,-2.7894,2.5,3,10.0,-91.5,-92.0,-90.0', // Ambient noise floor (no 915 MHz signal)
      '0.10,56.3405,-2.7905,2.5,3,10.0,-72.0,-92.0,-89.5', // Active 815 MHz LTE spike, 915 remains quiet
      '0.20,56.3416,-2.7916,2.5,3,10.0,-91.5,-72.0,-91.0', // Active 868 MHz Grid spike, 915 remains quiet
    ].join('\n'),
  );
  renderer.setData(rfAnalyzerSample.raw, null);
  assert.ok(renderer.rssiStats, 'rssiStats should be computed');
  assert.strictEqual(
    renderer.rssiStats[815].peak,
    -72.0,
    '815 peak RSSI match',
  );
  assert.strictEqual(
    renderer.rssiStats[815].hasActiveSignal,
    true,
    '815 should have active signal',
  );
  // 915 MHz peak was -89.5 dBm (<= -85 dBm hard noise floor) -> hasActiveSignal should be false
  assert.strictEqual(
    renderer.rssiStats[915].hasActiveSignal,
    false,
    '915 should have NO active signal',
  );
  assert.strictEqual(
    renderer._normDbm(-89.5, 915),
    0.0,
    'Quiet 915 band should return 0.0 everywhere',
  );
  // Verify noise floor point for active band returns 0.0 (no fluid drawn)
  const norm815Floor = renderer._normDbm(-91.5, 815);
  assert.strictEqual(
    norm815Floor,
    0.0,
    'Noise floor signal should return 0.0 norm',
  );
  // Verify elevated peak signal returns > 0.9 (vibrant fluid fan)
  const norm815Peak = renderer._normDbm(-72.0, 815);
  assert.ok(norm815Peak > 0.9, 'Peak signal should return > 0.9 norm');
});

test('EM fog is worked out from the bands when the file has no EM fog column', () => {
  const missingFogCsv = [
    'timestamp,lat,lon,rssi_815,rssi_868,rssi_915',
    '0.00,56.3394,-2.7894,-90.0,-88.0,-91.5',
    '0.10,56.3395,-2.7895,-85.0,-78.0,-80.0',
  ].join('\n');
  const dynamicFogAnalyzer = new GSRAnalyzer();
  dynamicFogAnalyzer.parseCSV(missingFogCsv);
  assert.strictEqual(dynamicFogAnalyzer.raw.length, 2, 'Should parse 2 rows');
  assert.ok(
    !isNaN(dynamicFogAnalyzer.raw[0].em_fog),
    'Row 0 em_fog should be dynamically calculated',
  );
  assert.ok(
    dynamicFogAnalyzer.raw[0].em_fog > 0,
    'Row 0 em_fog should be positive',
  );
  assert.ok(
    dynamicFogAnalyzer.raw[1].em_fog > dynamicFogAnalyzer.raw[0].em_fog,
    'Row 1 em_fog should be higher than Row 0',
  );
  dynamicFogAnalyzer.analyze(GSR_CONST.GSR_DEFAULT);
  assert.ok(
    Array.isArray(dynamicFogAnalyzer.em_fog),
    'analyzer.em_fog array should exist',
  );
  assert.strictEqual(
    dynamicFogAnalyzer.em_fog.length,
    2,
    'analyzer.em_fog length should match raw length',
  );
  assert.ok(
    dynamicFogAnalyzer._globalRange.em_fog,
    '_globalRange.em_fog should be cached',
  );
  renderer.setData(dynamicFogAnalyzer.raw, null);
  assert.strictEqual(
    renderer.cachedNodes[0].hasFog,
    true,
    'Cached node 0 should have fog flag',
  );
  assert.ok(renderer.cachedNodes[0].fog > 0, 'Cached node 0 fog should be > 0');
});

test('a recorded EM fog of 0 stays 0', () => {
  const zeroFogPoint = {
    lat: 56.3394,
    lon: -2.7894,
    em_fog: 0,
    rssi_815: -85.0,
    rssi_868: -78.0,
    rssi_915: -80.0,
  };
  renderer.setData([zeroFogPoint], null);
  assert.strictEqual(
    renderer.cachedNodes[0].fog,
    0,
    'Explicit em_fog=0 should stay 0, not be recomputed from RSSI',
  );
});
