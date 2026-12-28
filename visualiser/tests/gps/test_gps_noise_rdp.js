/**
 * Unit tests for:
 *  - GpsCvKalman.measurementVarianceM2 (hacc_m first, else DOP²-scaled base variance)
 *  - GpsPipeline.applyRDP (geometric simplification + forceIndexSet vertex preservation)
 *  - GpsPipeline.withDroppedPositions (every position back, on the simplified line)
 *
 * Run: node --test tests/gps/test_gps_noise_rdp.js
 */

const assert = require('node:assert');
const test = require('node:test');

// Ensure GeoUtils is available globally and required
const { GeoUtils } = require('../../src/gps/geo_utils.mjs');
global.GeoUtils = GeoUtils;

const { GpsCvKalman } = require('../../src/gps/gps_cv_kalman.mjs');
const { GpsPipeline } = require('../../src/gps/gps_pipeline.mjs');

// ── measurementVarianceM2 ───────────────────────────────────────────────────

test('measurementVarianceM2: uses hacc_m² when present, else DOP_BASE_VARIANCE_M2 × DOP² (pdop before hdop, clamped)', () => {
  const R = GpsCvKalman.DOP_BASE_VARIANCE_M2;
  assert.strictEqual(
    GpsCvKalman.measurementVarianceM2({ hacc: 4, hdop: 3 }),
    16,
  );
  // 99.9 is the "no $PUBX,00 yet" sentinel — not a real accuracy.
  assert.strictEqual(
    GpsCvKalman.measurementVarianceM2({ hacc: 99.9, hdop: 2 }),
    R * 4,
  );
  assert.strictEqual(
    GpsCvKalman.measurementVarianceM2({ hacc: NaN, pdop: 1.5, hdop: 3 }),
    R * 2.25,
  );
  assert.strictEqual(
    GpsCvKalman.measurementVarianceM2({ hdop: 0.2 }),
    R * 0.25,
  );
  assert.strictEqual(GpsCvKalman.measurementVarianceM2({ hdop: 30 }), R * 100);
  assert.strictEqual(GpsCvKalman.measurementVarianceM2({}), R);
});

// ── applyRDP ────────────────────────────────────────────────────────────────

test('applyRDP: simplifies collinear intermediate points while keeping endpoints and sharp corners', () => {
  const points = [
    { lat: 51.5, lon: -0.1, origIdx: 0 },
    { lat: 51.5001, lon: -0.1, origIdx: 1 }, // On line 0->3
    { lat: 51.5002, lon: -0.1, origIdx: 2 }, // On line 0->3
    { lat: 51.5003, lon: -0.1, origIdx: 3 }, // 90° corner
    { lat: 51.5003, lon: -0.105, origIdx: 4 }, // Endpoint (~350m West)
  ];

  const simplified = GpsPipeline.applyRDP(points, 5.0); // tolerance = 5m
  // Points 1 and 2 lie on straight line between 0 and 3 -> dropped
  // Points 0, 3, 4 -> kept
  assert.strictEqual(simplified.length, 3);
  assert.strictEqual(simplified[0].origIdx, 0);
  assert.strictEqual(simplified[1].origIdx, 3);
  assert.strictEqual(simplified[2].origIdx, 4);
});

test('applyRDP: respects forceIndexSet and never drops forced vertices regardless of tolerance', () => {
  const points = [
    { lat: 51.5, lon: -0.1, origIdx: 0 },
    { lat: 51.5001, lon: -0.1, origIdx: 1 }, // On straight line, BUT forced!
    { lat: 51.5002, lon: -0.1, origIdx: 2 }, // On straight line, not forced
    { lat: 51.5005, lon: -0.1, origIdx: 3 }, // Endpoint
  ];

  const forceSet = new Set([1]); // Force origIdx=1
  const simplified = GpsPipeline.applyRDP(points, 50.0, forceSet); // high tolerance (50m)

  assert.strictEqual(simplified.length, 3);
  assert.strictEqual(simplified[0].origIdx, 0);
  assert.strictEqual(
    simplified[1].origIdx,
    1,
    'Forced vertex 1 must be preserved',
  );
  assert.strictEqual(simplified[2].origIdx, 3);
});

// ── withDroppedPositions ────────────────────────────────────────────────────

test('withDroppedPositions: every position of the walk comes back, on the simplified line and near where it was', () => {
  // North for 100 s, weaving 1 m either side, stopping from 40 s to 60 s, then
  // east for 100 s. No position from 150 s to 170 s.
  const walk = Array.from({ length: 201 }, (_, i) => {
    const north = Math.min(i, 40) + Math.max(0, Math.min(i, 100) - 60);
    return {
      time: i,
      lat: 51.5 + (1.4 * north) / 111320,
      lon: -0.1 + (Math.sin(i) + 1.4 * Math.max(0, i - 100)) / 69300,
      origIdx: i,
    };
  });
  const lost = (p) => p.time > 150 && p.time < 170;
  const analyzer = {
    raw: walk.map(({ time }) => ({ time })),
    filteredGps: walk.map((p) =>
      lost(p) ? { lat: NaN, lon: NaN } : { lat: p.lat, lon: p.lon },
    ),
  };
  const known = walk.filter((p) => !lost(p));
  const drawn = GpsPipeline.applyRDP(known, 3);
  assert.ok(drawn.length < 6, `simplified to ${drawn.length} points`);

  const all = GpsPipeline.withDroppedPositions(drawn, analyzer);
  assert.deepStrictEqual(
    all.map((p) => [p.origIdx, p.time]),
    known.map((p) => [p.origIdx, p.time]),
  );
  for (const p of drawn) assert.ok(all.includes(p), 'drawn points unchanged');
  let leg = 0;
  for (const p of all) {
    while (drawn[leg + 1].origIdx < p.origIdx) leg++;
    const [a, b] = [drawn[leg], drawn[leg + 1]];
    const offLine = GeoUtils.distanceToSegmentMeters(
      p.lat,
      p.lon,
      a.lat,
      a.lon,
      b.lat,
      b.lon,
    );
    assert.ok(offLine < 0.01, `row ${p.origIdx} is ${offLine} m off the line`);
    const { lat, lon } = walk[p.origIdx];
    const moved = GeoUtils.haversineMeters(p.lat, p.lon, lat, lon);
    assert.ok(moved < 3.01, `row ${p.origIdx} moved ${moved} m`);
  }

  assert.strictEqual(
    GpsPipeline.withDroppedPositions(drawn, analyzer),
    all,
    'worked out once for each drawn route',
  );
  assert.strictEqual(
    GpsPipeline.withDroppedPositions(known, analyzer),
    known,
    'a route that is not simplified is handed back as it is',
  );
});
