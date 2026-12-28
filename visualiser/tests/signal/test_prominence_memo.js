/**
 * GSRAnalyzer._topographicProminence() keeps its last answer and reuses it
 * while the values are exactly the same (a peak-slider move leaves the phasic
 * signal alone). These checks pin that reusing it never changes a result:
 *   - re-analysing with changed peak settings gives exactly what a fresh
 *     analyser gives, and so does a change that alters the phasic signal
 *   - the answer handed back is a copy: writing into it changes nothing
 *   - one changed value (or a -0 for a 0) means a fresh sweep
 *
 * Run: node --test tests/signal/test_prominence_memo.js
 */

const test = require('node:test');
const assert = require('node:assert');
const { readDemoWalk } = require('../support/local_track.js');
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
const { PeakDetectors } = require('../../src/signal/peak_detectors.mjs');
const { GSR_CONST } = require('../../src/core/constants.mjs');

const D = GSR_CONST.GSR_DEFAULT;
const csv = readDemoWalk();

/** Everything a person sees of the peaks. */
const peakSummary = (a) =>
  JSON.stringify(
    a.peaks.map((p) => [p.time, p.amplitude, p.prominence, p.qualityScore]),
  );

function freshPeaks(params) {
  const a = new GSRAnalyzer();
  a.parseCSV(csv);
  a.analyze(params);
  return peakSummary(a);
}

test('re-analysing with the memo gives exactly what a fresh analyser gives', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(csv);
  const steps = [
    { ...D },
    { ...D, peakThreshold: D.peakThreshold * 1.5 },
    { ...D, peakThreshold: D.peakThreshold * 0.7, minPeakQuality: 0.3 },
    { ...D, lpfWindow: D.lpfWindow + 1 }, // phasic signal changes
    { ...D, usePeakProminence: true },
    { ...D },
  ];
  for (const params of steps) {
    a.analyze(params);
    assert.strictEqual(peakSummary(a), freshPeaks(params));
  }
});

test('the answer is a copy, and changed values get a fresh sweep', () => {
  const a = new GSRAnalyzer();
  const vals = [0, 1, 3, 1, 2, 5, 2, 0, 4, 1, 0];
  const want = Array.from(PeakDetectors.topographicProminence(vals));

  const first = a._topographicProminence(vals);
  assert.deepStrictEqual(Array.from(first), want);
  first[2] = 999; // a caller writing into its answer
  const reused = a._topographicProminence(vals);
  assert.deepStrictEqual(Array.from(reused), want);
  reused[2] = 999; // ...and into a reused one
  assert.deepStrictEqual(Array.from(a._topographicProminence(vals)), want);

  const changed = vals.slice();
  changed[5] = 4;
  assert.deepStrictEqual(
    Array.from(a._topographicProminence(changed)),
    Array.from(PeakDetectors.topographicProminence(changed)),
  );

  // -0 is not the same value as 0 for the memo.
  const minusZero = vals.slice();
  minusZero[0] = -0;
  let sweeps = 0;
  const real = PeakDetectors.topographicProminence;
  PeakDetectors.topographicProminence = (v) => {
    sweeps++;
    return real(v);
  };
  try {
    a._topographicProminence(vals);
    a._topographicProminence(minusZero);
    a._topographicProminence(minusZero);
  } finally {
    PeakDetectors.topographicProminence = real;
  }
  assert.strictEqual(sweeps, 2, 'vals, then -0 version once (second reused)');
});

test('a flat two-sample apex keeps its prominence and is detected', () => {
  const v = [0, 0.1, 0.2, 0.3, 0.2, 0.1, 0, 0.1, 0.25, 0.25, 0.1, 0, 0.05, 0];
  const prom = PeakDetectors.topographicProminence(v);
  assert.ok(Math.abs(prom[8] - 0.25) < 1e-12);
  assert.ok(PeakDetectors.prominenceNMS(v, prom, 0.045, 1, 80).includes(8));
});
