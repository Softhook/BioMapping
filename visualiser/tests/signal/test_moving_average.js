/**
 * The zero-phase moving average (GsrFilter.applyZeroPhaseMovingAverage).
 *
 * Run: node --test tests/signal/test_moving_average.js
 */
const assert = require('node:assert');
const test = require('node:test');
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
const { GsrFilter } = require('../../src/signal/gsr_filter.mjs');

test('applyZeroPhaseMovingAverage: a W-sample window spans exactly W samples (triangle)', () => {
  const x = new Array(41).fill(0);
  x[20] = 1;
  const y = GsrFilter.applyZeroPhaseMovingAverage(x, 5);
  const support = y
    .map((v, i) => [i, v])
    .filter(([, v]) => v > 1e-12)
    .map(([i]) => i);
  assert.deepStrictEqual(support, [18, 19, 20, 21, 22]); // old code: 16..24
  const expect = [1, 2, 3, 2, 1].map((w) => w / 9);
  support.forEach((i, k) => {
    assert.ok(Math.abs(y[i] - expect[k]) < 1e-12, `weight ${k}`);
  });
});

test('applyZeroPhaseMovingAverage(2W−1) reproduces the old W-box-twice filter exactly (decomposition unchanged)', () => {
  // The previous implementation, verbatim in behaviour: a centred box of
  // width W with fractional end weights, run forward then on the reversal.
  const legacy = (arr, windowSize) => {
    const n = arr.length;
    const pass = (data) => {
      const res = new Array(n);
      const r = (windowSize - 1) / 2;
      const m = Math.floor(r);
      const f = r - m;
      let sum = 0;
      let count = 0;
      for (let i = 0; i < n; i++) {
        sum = 0;
        count = 0;
        for (let j = i - m - 1; j <= i + m + 1; j++) {
          if (j < 0 || j >= n) continue;
          const w = j === i - m - 1 || j === i + m + 1 ? f : 1;
          sum += w * data[j];
          count += w;
        }
        res[i] = count > 0 ? sum / count : data[i];
      }
      return res;
    };
    return pass(pass(arr).reverse()).reverse();
  };
  const x = Array.from(
    { length: 300 },
    (_, i) => Math.sin(i * 0.37) + i * 0.01,
  );
  const W = 40; // decomposeTonicPhasic's Math.round(4 s × 10 Hz)
  const a = legacy(x, W);
  const b = GsrFilter.applyZeroPhaseMovingAverage(x, 2 * W - 1);
  const maxDiff = Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  assert.ok(maxDiff < 1e-9, `max diff ${maxDiff}`);
});

test('applyZeroPhaseMovingAverage: windows of 4 and 5 samples give different curves', () => {
  const data = [10, 12, 15, 12, 10, 8, 9, 12, 14, 11, 10];
  const out4 = GsrFilter.applyZeroPhaseMovingAverage(data, 4);
  const out5 = GsrFilter.applyZeroPhaseMovingAverage(data, 5);
  assert.strictEqual(out4.length, data.length);
  assert.strictEqual(out5.length, data.length);
  assert.ok(
    out4.some((v, i) => Math.abs(v - out5[i]) > 1e-5),
    'a window between two odd sizes is not rounded to one of them',
  );
});
