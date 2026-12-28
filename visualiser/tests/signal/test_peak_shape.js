/**
 * One peak's shape (src/signal/peak_shape.mjs): where it starts and recovers,
 * its rise and decay, the local noise, and the quality and salience scores.
 *
 * Run: node --test tests/signal/test_peak_shape.js
 */
const assert = require('node:assert');
const test = require('node:test');
// ── Shared helpers ────────────────────────────────────────────────────────────
const closeTo = (actual, expected, tol, msg) => {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg || ''} — got ${actual}, expected within ±${tol} of ${expected}`,
  );
};

const { PeakShape } = require('../../src/signal/peak_shape.mjs');
// The parser completes embedded settings from the real shipped defaults.
const { GSR_CONST: REAL_CONST } = require('../../src/core/constants.mjs');
// ── PeakShape.computeNoiseFloor: lag-1 difference (von Neumann) estimator ───
const lag1Floor = (vals, lo, hi) => {
  // vals is the full filtered value array; window is j ∈ [lo..hi], diffs use j-1.
  const d = [];
  for (let j = Math.max(1, lo); j <= hi; j++) d.push(vals[j] - vals[j - 1]);
  if (d.length < 2) return 1e-6;
  const m = d.reduce((s, v) => s + v, 0) / d.length;
  const variance = d.reduce((s, v) => s + (v - m) ** 2, 0) / d.length;
  return Math.max(1e-6, Math.sqrt(variance) / Math.SQRT2);
};

test('GSRAnalyzer peak detection helpers work correctly', () => {
  const { PeakShape } = require('../../src/signal/peak_shape.mjs');
  const filtered = Array.from({ length: 20 }, (_, _i) => ({ val: 0.1 }));

  const vals = [0.1, 0.1, 0.2, 0.5, 0.8, 0.4, 0.2, 0.1, 0.1];
  const times = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];

  const onsetIdx = PeakShape.findOnsetIndex(vals, 4, 10);
  assert.strictEqual(onsetIdx, 0, 'onset index is at index 0 (value 0.1)');

  const amplitude = vals[4] - vals[onsetIdx];
  closeTo(amplitude, 0.7, 1e-6);

  const recoveryIdx = PeakShape.findRecoveryIndex(vals, 4, onsetIdx, amplitude);
  assert.strictEqual(
    recoveryIdx,
    5,
    'recovery index is at index 5 (value 0.4)',
  );

  const noiseHalfWin = 10;
  const metrics = PeakShape.calculateShapeMetrics(
    vals,
    times,
    4,
    onsetIdx,
    recoveryIdx,
    noiseHalfWin,
    filtered,
  );
  closeTo(metrics.amplitude, 0.7, 1e-6);
  closeTo(metrics.riseTime, 0.4, 1e-6);
  closeTo(metrics.halfRecoveryTime, 0.1, 1e-6);
  closeTo(metrics.onsetSlope, 0.7 / 0.4, 1e-6);
  closeTo(metrics.decaySlope, (0.8 - 0.4) / 1e-1, 1e-6);
});

test('PeakShape.computePeakQuality: ideal peak scores 1, poor peak scores low', () => {
  const near = (actual, expected, msg) => {
    assert.ok(
      Math.abs(actual - expected) < 1e-9,
      `${msg} — got ${actual}, expected ${expected}`,
    );
  };

  // All shape metrics ideal -> every weight contributes fully -> 1.0
  const ideal = {
    amplitude: 0.5,
    halfRecoveryTime: 2.0,
    riseTime: 1.0,
    skewnessRatio: 0.5,
    onsetSlope: 0.5,
    snr: 5.0,
    decaySlope: 0.05,
  };
  near(PeakShape.computePeakQuality(ideal), 1.0, 'ideal peak');

  // Everything outside the credited ranges -> only amplitude contributes (0.02)
  const poor = {
    amplitude: 0.05,
    riseTime: 10,
    halfRecoveryTime: 20,
    skewnessRatio: 5,
    onsetSlope: 10,
    snr: 1.0,
    decaySlope: 0,
  };
  near(PeakShape.computePeakQuality(poor), 0.02, 'poor peak');

  // Half-credit branches: 0.5 amplitude, edge-of-ideal recovery/rise, etc.
  const partial = {
    amplitude: 0.25,
    riseTime: 4.0,
    halfRecoveryTime: 6.0,
    skewnessRatio: 1.5,
    onsetSlope: 2.0,
    snr: 2.5,
    decaySlope: 0.002,
  };
  // 0.10 + 0.075 + 0.075 + 0.09 + 0.05 + 0.105 + 0.10 = 0.595 (all weights applicable)
  near(PeakShape.computePeakQuality(partial), 0.595, 'partial peak');

  // A clustered / end-of-recording peak: no measurable recovery
  // (halfRecoveryTime <= 0). Recovery time, skewness and decay slope are
  // left OUT of the denominator, not scored zero — an otherwise-ideal peak
  // still scores 1.0 rather than being docked 0.40 for a hidden recovery.
  const idealNoRecovery = {
    amplitude: 0.5,
    halfRecoveryTime: -1,
    riseTime: 1.0,
    skewnessRatio: 0,
    onsetSlope: 0.5,
    snr: 5.0,
    decaySlope: 0,
  };
  near(
    PeakShape.computePeakQuality(idealNoRecovery),
    1.0,
    'ideal peak with hidden recovery still scores 1.0',
  );

  // Same idea, mixed credit: amp 0.10/0.20 full-ish, rise half, onset half,
  // snr 0.7. applicable = 0.20+0.15+0.10+0.15 = 0.60.
  // score = 0.5*0.20 + 0.5*0.15 + 0.5*0.10 + 0.7*0.15 = 0.1+0.075+0.05+0.105 = 0.33
  const partialNoRecovery = {
    amplitude: 0.25,
    halfRecoveryTime: -1,
    riseTime: 4.0,
    skewnessRatio: 0,
    onsetSlope: 2.0,
    snr: 2.5,
    decaySlope: 0,
  };
  near(
    PeakShape.computePeakQuality(partialNoRecovery),
    0.33 / 0.6,
    'partial peak with hidden recovery is scored on applicable weight only',
  );
});

test('PeakShape.computeSalienceScore: fast, high-amplitude, high-SNR peaks win', () => {
  const near = (actual, expected, msg) => {
    assert.ok(
      Math.abs(actual - expected) < 1e-9,
      `${msg} — got ${actual}, expected ${expected}`,
    );
  };

  // All maxed -> 1.0
  near(
    PeakShape.computeSalienceScore({
      amplitude: 0.5,
      onsetSlope: 0.5,
      snr: 3.0,
    }),
    1.0,
    'salient',
  );
  // All zero -> 0.0
  near(
    PeakShape.computeSalienceScore({ amplitude: 0, onsetSlope: 0, snr: 0 }),
    0.0,
    'faint',
  );
  // onsetSlope missing -> falls back to amplitude/riseTime
  near(
    PeakShape.computeSalienceScore({ amplitude: 0.5, riseTime: 1.0, snr: 3.0 }),
    1.0,
    'slope fallback',
  );
  // snr missing -> default 0.5 score (0.50 + 0.30 + 0.5*0.20 = 0.90)
  near(
    PeakShape.computeSalienceScore({ amplitude: 0.5, onsetSlope: 0.5 }),
    0.9,
    'no snr default',
  );
});

test('PeakShape.computeNoiseFloor: lag-1 difference stdev over the exact ±halfWindow slice', () => {
  const raw = [10, 10, 10, 1, 4, 2, 5, 3, 10, 10];
  const filtered = raw.map((val, i) => ({ time: i, val }));
  const expected = lag1Floor(raw, 3, 7);
  const actual = PeakShape.computeNoiseFloor(filtered, 5, 2);
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `expected ${expected}, got ${actual}`,
  );
});

test('PeakShape.computeNoiseFloor: a linear ramp (pure tonic slope) reads as ~zero noise', () => {
  const filtered = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((val, i) => ({
    time: i,
    val,
  }));
  assert.strictEqual(PeakShape.computeNoiseFloor(filtered, 5, 2), 1e-6);
});

test('PeakShape.computeNoiseFloor: clamps the window at the start of the array (idx=0)', () => {
  const raw = [4, 1, 3, 9, 2];
  const filtered = raw.map((val, i) => ({ time: i, val }));
  const expected = lag1Floor(raw, 0, 2);
  const actual = PeakShape.computeNoiseFloor(filtered, 0, 2);
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `expected ${expected}, got ${actual}`,
  );
});

test('PeakShape.computeNoiseFloor: clamps the window at the end of the array (idx=length-1)', () => {
  const raw = [4, 1, 3, 9, 2];
  const filtered = raw.map((val, i) => ({ time: i, val }));
  const expected = lag1Floor(raw, 2, 4);
  const actual = PeakShape.computeNoiseFloor(filtered, 4, 2);
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `expected ${expected}, got ${actual}`,
  );
});

test('PeakShape.computeNoiseFloor: constant window is floored at 1e-6, never 0', () => {
  const filtered = [5, 5, 5, 5, 5].map((val, i) => ({ time: i, val }));
  assert.strictEqual(PeakShape.computeNoiseFloor(filtered, 2, 2), 1e-6);
});

test('PEAK_SHAPE.MIN_SNR fallback matches the shipped Min SNR default', () => {
  assert.strictEqual(
    REAL_CONST.PEAK_SHAPE.MIN_SNR,
    REAL_CONST.GSR_DEFAULT.shapeMinSnr,
  );
});

test('a peak from deconvolution is scored on its height and how far it stands above the noise', () => {
  const { amplitude, snr } = REAL_CONST.PEAK_SHAPE.QUALITY_WEIGHTS;
  const score = (height, noiseRatio) =>
    PeakShape.computeDeconPeakQuality({ amplitude: height, snr: noiseRatio });
  const expected = (heightScore, noiseScore) =>
    (heightScore * amplitude + noiseScore * snr) / (amplitude + snr);
  for (const [noiseRatio, noiseScore] of [
    [1.4, 0],
    [1.5, 0.4],
    [2, 0.7],
    [2.9, 0.7],
    [3, 1],
  ]) {
    closeTo(
      score(0.25, noiseRatio),
      expected(0.5, noiseScore),
      1e-12,
      `signal ${noiseRatio} times the noise`,
    );
  }
  closeTo(score(2, 9), 1, 1e-12, 'never above 1');
});
