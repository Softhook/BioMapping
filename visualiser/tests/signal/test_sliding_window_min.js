/**
 * The sliding-window minimum behind the tonic baseline
 * (GsrFilter._slidingWindowMin), checked against the slow, obvious way.
 *
 * Run: node --test tests/signal/test_sliding_window_min.js
 */
const assert = require('node:assert');
const test = require('node:test');
const path = require('node:path');
global.window = global;
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
const { loadModule } = require('../support/load_module.js');
loadModule(path.join(__dirname, '../../src/signal/gsr_filter.mjs'));
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
// ── Sliding-window minimum correctness ───────────────────────────────────────
// Compare the real GsrFilter._slidingWindowMin() against a brute-force oracle
// across boundary and general inputs, plus confirm analyze() stays non-negative.
function bruteForceWindowMin(arr, halfWindow) {
  const n = arr.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = Math.max(0, i - halfWindow);
    const e = Math.min(n - 1, i + halfWindow);
    let mn = Infinity;
    for (let j = s; j <= e; j++) if (arr[j] < mn) mn = arr[j];
    out[i] = mn;
  }
  return out;
}
// ── Sliding-window floor via analyze() ───────────────────────────────────────
// The demo walk shipped with the app: in git, so these run everywhere.
const { readDemoWalk: demoWalkCsv } = require('../support/local_track.js');

test('§A sliding-window min: GsrFilter._slidingWindowMin matches brute-force on a 200-sample synthetic signal', () => {
  const n = 200,
    halfW = 20;
  const arr = [];
  for (let i = 0; i < n; i++) arr.push(Math.sin(i * 0.3) * 5 - i * 0.01);
  const brute = bruteForceWindowMin(arr, halfW);
  const deque = GsrFilter._slidingWindowMin(arr, halfW);
  for (let i = 0; i < n; i++) {
    assert.ok(
      Math.abs(deque[i] - brute[i]) < 1e-12,
      `index ${i}: deque=${deque[i]} brute=${brute[i]}`,
    );
  }
});

test('§A sliding-window min: single-element array (window >> length)', () => {
  assert.deepStrictEqual(
    GsrFilter._slidingWindowMin([42], 100),
    bruteForceWindowMin([42], 100),
  );
});

test('§A sliding-window min: halfWindow=1 (3-sample window)', () => {
  const arr = [3, 1, 4, 1, 5, 9, 2, 6];
  assert.deepStrictEqual(
    GsrFilter._slidingWindowMin(arr, 1),
    bruteForceWindowMin(arr, 1),
  );
});

test('§A sliding-window min: all-equal values and monotone ramps', () => {
  const eq = new Array(50).fill(7.5);
  assert.deepStrictEqual(
    GsrFilter._slidingWindowMin(eq, 15),
    bruteForceWindowMin(eq, 15),
  );
  const inc = Array.from({ length: 40 }, (_, i) => i * 0.5);
  const dec = Array.from({ length: 40 }, (_, i) => 20 - i * 0.5);
  assert.deepStrictEqual(
    GsrFilter._slidingWindowMin(inc, 5),
    bruteForceWindowMin(inc, 5),
  );
  assert.deepStrictEqual(
    GsrFilter._slidingWindowMin(dec, 5),
    bruteForceWindowMin(dec, 5),
  );
});

test('§A sliding-window min: analyze() on a drifting synthetic signal stays non-negative and tracks local peaks', () => {
  const sr = 10;
  const rows = ['timestamp,gsr_uS'];
  for (let i = 0; i < 600; i++) {
    const t = i / sr;
    const drift = 2.0 + 0.015 * t;
    const bump =
      Math.abs(t - 20) < 4
        ? 0.8 * Math.exp(-((t - 20) * (t - 20)) / 1.5)
        : Math.abs(t - 40) < 4
          ? 1.2 * Math.exp(-((t - 40) * (t - 40)) / 1.5)
          : 0;
    rows.push(`${t.toFixed(1)},${(drift + bump).toFixed(4)}`);
  }
  const a = new GSRAnalyzer();
  a.parseCSV(rows.join('\n'));
  a.analyze(
    Object.assign(JSON.parse(JSON.stringify(GSR_CONST.GSR_DEFAULT)), {
      useDeconvolution: false,
      usePeakProminence: false,
    }),
    0,
  );
  assert.strictEqual(a.phasic.length, a.raw.length);
  for (let i = 0; i < a.phasic.length; i++) {
    assert.ok(
      a.phasic[i].val >= -1e-9,
      `phasic[${i}]=${a.phasic[i].val} should be >= 0`,
    );
  }
  const peakAt40 = a.phasic[400].val;
  const baselineAt10 = a.phasic[100].val;
  assert.ok(
    peakAt40 > baselineAt10 + 0.5,
    `expected peak at 40s (${peakAt40}) well above baseline at 10s (${baselineAt10})`,
  );
});

test('§A sliding-window min: analyze() phasic is non-negative after deque fix', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(demoWalkCsv());
  a.analyze(JSON.parse(JSON.stringify(GSR_CONST.GSR_DEFAULT)), 0);
  assert.strictEqual(a.phasic.length, a.raw.length);
  for (let i = 0; i < a.phasic.length; i++) {
    assert.ok(
      a.phasic[i].val >= -1e-9,
      `phasic[${i}]=${a.phasic[i].val} should be >= 0`,
    );
  }
});
