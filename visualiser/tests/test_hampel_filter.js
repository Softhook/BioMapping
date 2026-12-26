const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

global.window = global;
global.GSR_CONST = require('../src/core/constants.mjs').GSR_CONST;

const { loadModule } = require('./support/load_module.js');

loadModule(path.join(__dirname, '../src/signal/gsr_filter.mjs'));
const { GsrFilter } = global;

test('applyHampelFilter: edge cases (empty array, null, window <= 1)', () => {
  assert.deepStrictEqual(GsrFilter.applyHampelFilter([], 5), []);
  const arr = [1.0, 2.0, 3.0];
  assert.deepStrictEqual(GsrFilter.applyHampelFilter(arr, 1), [1.0, 2.0, 3.0]);
  assert.deepStrictEqual(GsrFilter.applyHampelFilter(arr, 0), [1.0, 2.0, 3.0]);
  assert.deepStrictEqual(
    GsrFilter.applyHampelFilter(arr, NaN),
    [1.0, 2.0, 3.0],
  );
});

test('applyHampelFilter: eliminates isolated spike outliers on flat baseline', () => {
  // 15 points flat at 5.0, with an extreme positive spike at index 7 and negative at index 11
  const raw = [
    5.0, 5.0, 5.0, 5.0, 5.0, 5.0, 5.0, 15.0, 5.0, 5.0, 5.0, -5.0, 5.0, 5.0, 5.0,
  ];
  const cleaned = GsrFilter.applyHampelFilter(raw, 5);

  assert.strictEqual(cleaned.length, raw.length);
  assert.strictEqual(
    cleaned[7],
    5.0,
    'positive spike replaced with local median',
  );
  assert.strictEqual(
    cleaned[11],
    5.0,
    'negative spike replaced with local median',
  );
  assert.strictEqual(cleaned[0], 5.0);
  assert.strictEqual(cleaned[6], 5.0);
  assert.strictEqual(cleaned[8], 5.0);
});

test('applyHampelFilter: preserves true SCR peak apex without blunting (unlike median)', () => {
  // Simulate a realistic SCR: baseline 5.0, rises smoothly to 7.0 at apex (index 5), falls back
  const scr = [5.0, 5.2, 5.6, 6.2, 6.8, 7.0, 6.7, 6.3, 5.8, 5.4, 5.1];

  // Standard median blunts the apex
  const medianFiltered = GsrFilter.applyMedianFilter(scr, 5);
  const medianMax = Math.max(...medianFiltered);
  assert.ok(
    medianMax < 7.0,
    `Median filter blunted peak apex from 7.0 down to ${medianMax}`,
  );

  // Hampel filter preserves the peak apex exactly because all points follow physiological rise
  const hampelFiltered = GsrFilter.applyHampelFilter(scr, 5);
  const hampelMax = Math.max(...hampelFiltered);
  assert.strictEqual(
    hampelMax,
    7.0,
    'Hampel filter preserved true SCR peak apex at 7.0',
  );
  assert.deepStrictEqual(
    hampelFiltered,
    scr,
    'All points on smooth SCR curve remain untouched by Hampel',
  );
});

test('applyHampelFilter: removes spike sitting on an SCR peak while keeping peak', () => {
  // SCR curve with a 1-sample noise glitch on top of the crest (index 5 jumps from 7.0 to 14.0)
  const scrWithGlitch = [
    5.0, 5.2, 5.6, 6.2, 6.8, 14.0, 6.7, 6.3, 5.8, 5.4, 5.1,
  ];
  const cleaned = GsrFilter.applyHampelFilter(scrWithGlitch, 5);

  assert.ok(
    cleaned[5] < 10.0,
    `Glitch of 14.0 replaced with local median (${cleaned[5]})`,
  );
  assert.ok(cleaned[5] >= 6.7, `Local median preserves peak height (~6.8)`);
});

test('NaN sample does not permanently corrupt sorted window in Hampel, median, or percentile filters', () => {
  const arr = [5, 5, 5, 5, NaN, 5, 5, 5, 5, 5, 5, 5, 5, 5];
  for (const [name, out] of [
    ['hampel', GsrFilter.applyHampelFilter(arr, 5)],
    ['median', GsrFilter.applyMedianFilter(arr, 5)],
    ['percentile', GsrFilter.applyPercentileFilter(arr, 5, 0.5)],
  ]) {
    assert.strictEqual(out.length, arr.length, name);
    for (let i = 0; i < arr.length; i++) {
      assert.strictEqual(
        out[i],
        5,
        `${name}: index ${i} should be finite 5 (no NaN leaked or retained), got ${out[i]}`,
      );
    }
  }
});

test('applyPercentileFilter: percentile 1.0 returns finite window max, never undefined', () => {
  const arr = [1, 3, 2, 5, 4, 6, 2];
  const out = GsrFilter.applyPercentileFilter(arr, 5, 1.0);
  assert.strictEqual(out.length, arr.length);
  for (let i = 0; i < out.length; i++) {
    assert.ok(
      Number.isFinite(out[i]),
      `percentile=1.0 index ${i} should be finite, got ${out[i]}`,
    );
  }
  assert.strictEqual(out[3], 6);
});

test('Float64Array inputs work in createSortedWindow, Hampel, median, and percentile filters', () => {
  const f64 = new Float64Array([5, 5, 20, 5, 5, NaN, 5, 5]);
  const sw = GsrFilter.createSortedWindow(f64.slice(0, 4));
  sw.insert(3);
  sw.remove(20);
  assert.ok(Array.isArray(sw.window));
  assert.deepStrictEqual(sw.window, [3, 5, 5, 5]);

  const h = GsrFilter.applyHampelFilter(f64, 5);
  const m = GsrFilter.applyMedianFilter(f64, 5);
  const p = GsrFilter.applyPercentileFilter(f64, 5, 0.5);
  assert.strictEqual(h[2], 5, 'glitch in Float64Array replaced by median');
  assert.strictEqual(h[5], 5, 'NaN in Float64Array replaced by median');
  assert.strictEqual(m[5], 5);
  assert.strictEqual(p[5], 5);
});

test('applyPercentileFilter validates non-finite percentile, clamps negative, and skips Infinity', () => {
  assert.throws(
    () => GsrFilter.applyPercentileFilter([1, 2, 3], 3, NaN),
    RangeError,
  );
  const neg = GsrFilter.applyPercentileFilter([4, 1, 3, 2, 5], 5, -0.5);
  assert.strictEqual(neg[2], 1, 'negative percentile clamps to window min');

  const withInf = [5, Infinity, 5, 5, -Infinity, 5];
  const medInf = GsrFilter.applyMedianFilter(withInf, 5);
  for (let i = 0; i < medInf.length; i++) {
    assert.strictEqual(medInf[i], 5, `Infinity ignored at index ${i}`);
  }

  const allNaN = [NaN, NaN, NaN, NaN];
  const outAllNaN = GsrFilter.applyHampelFilter(allNaN, 3);
  assert.strictEqual(outAllNaN.length, 4);
  assert.ok(outAllNaN.every((v) => Number.isNaN(v)));
});
