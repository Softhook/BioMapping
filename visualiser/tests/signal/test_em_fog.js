/**
 * EM fog, the single 0-100 radio level worked out from the three bands
 * (GSRAnalyzer.calcEmFog): the scale, missing bands and recorded floors.
 *
 * Run: node --test tests/signal/test_em_fog.js
 */
const assert = require('node:assert');
const test = require('node:test');
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
// ── Shared helpers ────────────────────────────────────────────────────────────
const closeTo = (actual, expected, tol, msg) => {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg || ''} — got ${actual}, expected within ±${tol} of ${expected}`,
  );
};

test('calcEmFog: all bands missing → NaN', () => {
  assert.ok(Number.isNaN(GSRAnalyzer.calcEmFog({})));
});

test('calcEmFog: all bands at floor (−100 dBm default) → 0', () => {
  const row = {
    rssi_815: -100,
    rssi_868: -100,
    rssi_915: -100,
  };
  closeTo(GSRAnalyzer.calcEmFog(row), 0, 0.01, 'all-at-floor → 0');
});

test('calcEmFog: all bands at ceiling (−30 dBm) → 100', () => {
  const row = {
    rssi_815: -30,
    rssi_868: -30,
    rssi_915: -30,
  };
  closeTo(GSRAnalyzer.calcEmFog(row), 100, 0.01, 'all-at-ceiling → 100');
});

test('calcEmFog: single band at ceiling → 100', () => {
  closeTo(
    GSRAnalyzer.calcEmFog({ rssi_868: -30 }),
    100,
    0.01,
    'single ceiling → 100',
  );
});

test('calcEmFog: single band at floor → 0', () => {
  closeTo(
    GSRAnalyzer.calcEmFog({ rssi_868: -100 }),
    0,
    0.01,
    'single floor → 0',
  );
});

test('calcEmFog: midpoint (−65 dBm, floor −100) → 50', () => {
  // norm = (-65−(-100)) / (-30−(-100)) = 35/70 = 0.5 → sqrt(0.25)*100 = 50
  closeTo(GSRAnalyzer.calcEmFog({ rssi_868: -65 }), 50, 0.5, 'midpoint → 50');
});

test('calcEmFog: value above ceiling is clamped to 100', () => {
  closeTo(
    GSRAnalyzer.calcEmFog({ rssi_868: 0 }),
    100,
    0.01,
    'above ceiling clamped',
  );
});

test('calcEmFog: custom bandFloors shift the scale', () => {
  // floor=−80: norm at −55 = (−55−(−80))/(−30−(−80)) = 25/50 = 0.5 → 50
  closeTo(
    GSRAnalyzer.calcEmFog({ rssi_868: -55 }, { 868: -80 }),
    50,
    0.5,
    'custom floor',
  );
});

test('calcEmFog: NaN band values are skipped, valid ones still counted', () => {
  closeTo(
    GSRAnalyzer.calcEmFog({ rssi_815: NaN, rssi_868: -30 }),
    100,
    0.01,
    'NaN bands skipped',
  );
});

test('calcEmFog: two bands (norm=0 and norm=1) → RMS = 70.71', () => {
  // sqrt((0²+1²)/2)*100 = 70.71
  closeTo(
    GSRAnalyzer.calcEmFog({ rssi_815: -100, rssi_868: -30 }),
    70.71,
    0.5,
    'RMS of 0 and 1',
  );
});
