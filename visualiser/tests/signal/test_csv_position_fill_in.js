/**
 * Giving every row of a recording a position (GSRCSVParser._interpolateGPS):
 * straight lines between fixes, and none before the first or after the last.
 *
 * Run: node --test tests/signal/test_csv_position_fill_in.js
 */
const assert = require('node:assert');
const test = require('node:test');
const { GSRCSVParser } = require('../../src/signal/csv_parser.mjs');
// ── Shared helpers ────────────────────────────────────────────────────────────
const closeTo = (actual, expected, tol, msg) => {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg || ''} — got ${actual}, expected within ±${tol} of ${expected}`,
  );
};
function makeRows(pts) {
  return pts.map((p) => ({
    lat: p.lat,
    lon: p.lon,
    time: p.time,
    sats: 0,
    hdop: NaN,
    pdop: NaN,
    fixType: 0,
    speedKts: NaN,
    course: NaN,
    hasGps: false,
  }));
}

test('_interpolateGPS: empty array → no-op', () => {
  const rows = [];
  GSRCSVParser._interpolateGPS(rows);
  assert.strictEqual(rows.length, 0);
});

test('_interpolateGPS: all NaN rows → hasGps remains false', () => {
  const rows = makeRows([
    { lat: NaN, lon: NaN, time: 0 },
    { lat: NaN, lon: NaN, time: 1 },
  ]);
  GSRCSVParser._interpolateGPS(rows);
  assert.ok(rows.every((r) => r.hasGps === false));
});

test('_interpolateGPS: rows before the first fix get no position (not pinned to the first fix)', () => {
  const rows = makeRows([
    { lat: NaN, lon: NaN, time: 0 },
    { lat: NaN, lon: NaN, time: 1 },
    { lat: 51.5, lon: -0.1, time: 2 },
    { lat: 51.6, lon: -0.2, time: 3 },
  ]);
  GSRCSVParser._interpolateGPS(rows);
  for (const i of [0, 1]) {
    assert.ok(Number.isNaN(rows[i].lat), `row ${i} lat stays NaN`);
    assert.ok(Number.isNaN(rows[i].lon), `row ${i} lon stays NaN`);
    assert.strictEqual(rows[i].hasGps, false);
  }
  assert.strictEqual(rows[2].lat, 51.5, 'first fix itself untouched');
});

test('_interpolateGPS: rows after the last fix get no position (not held at the last fix)', () => {
  const rows = makeRows([
    { lat: 51.5, lon: -0.1, time: 0 },
    { lat: 51.6, lon: -0.2, time: 1 },
    { lat: NaN, lon: NaN, time: 2 },
    { lat: NaN, lon: NaN, time: 3 },
  ]);
  GSRCSVParser._interpolateGPS(rows);
  for (const i of [2, 3]) {
    assert.ok(Number.isNaN(rows[i].lat), `row ${i} lat stays NaN`);
    assert.ok(Number.isNaN(rows[i].lon), `row ${i} lon stays NaN`);
    assert.strictEqual(rows[i].hasGps, false);
  }
  assert.strictEqual(rows[1].lat, 51.6, 'last fix itself untouched');
});

test('_interpolateGPS: gap between two fixes is linearly interpolated', () => {
  // Use clearly non-zero anchor coords so neither is treated as a sentinel
  const rows = makeRows([
    { lat: 10, lon: 10, time: 0 },
    { lat: NaN, lon: NaN, time: 1 },
    { lat: NaN, lon: NaN, time: 2 },
    { lat: 13, lon: 13, time: 3 },
  ]);
  GSRCSVParser._interpolateGPS(rows);
  // ratio at t=1: 1/3 → lat=10 + 1/3*3 = 11
  closeTo(rows[1].lat, 11.0, 1e-10, 'gap t=1 lat');
  closeTo(rows[1].lon, 11.0, 1e-10, 'gap t=1 lon');
  // ratio at t=2: 2/3 → lat=12
  closeTo(rows[2].lat, 12.0, 1e-10, 'gap t=2 lat');
  closeTo(rows[2].lon, 12.0, 1e-10, 'gap t=2 lon');
  assert.ok(rows[1].hasGps === true);
  assert.ok(rows[2].hasGps === true);
});

test('_interpolateGPS: real fix rows get hasGps = true', () => {
  const rows = makeRows([
    { lat: 51.0, lon: 0, time: 0 },
    { lat: 52.0, lon: 0, time: 1 },
  ]);
  GSRCSVParser._interpolateGPS(rows);
  assert.ok(rows[0].hasGps === true);
  assert.ok(rows[1].hasGps === true);
});

test('_interpolateGPS: sentinel (0,0) treated as no-fix', () => {
  // Coordinates (0,0) satisfy abs < 0.0001 — treated as a sentinel, not a real fix
  const rows = makeRows([
    { lat: 0, lon: 0, time: 0 },
    { lat: 51.0, lon: -0.1, time: 1 },
  ]);
  GSRCSVParser._interpolateGPS(rows);
  assert.ok(Number.isNaN(rows[0].lat), 'sentinel row cleared, not a position');
  assert.strictEqual(rows[0].hasGps, false);
});
