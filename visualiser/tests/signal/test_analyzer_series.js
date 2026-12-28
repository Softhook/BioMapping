/**
 * The analyser's lookups and its curves along a walk: peak density, phasic
 * area, arousal index and tri-index.
 *
 * Run: node --test tests/signal/test_analyzer_series.js
 */
const assert = require('node:assert');
const test = require('node:test');
global.window = global;
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
// ── Sliding-window floor via analyze() ───────────────────────────────────────
// The demo walk shipped with the app: in git, so these run everywhere.
const { readDemoWalk: demoWalkCsv } = require('../support/local_track.js');

const { AnalyzerStats } = require('../../src/signal/analyzer_stats.mjs');

test('GSRAnalyzer findClosestIndex: binary search over raw timestamps', () => {
  const a = new GSRAnalyzer();

  // Empty raw -> -1
  assert.strictEqual(a.findClosestIndex(15), -1);

  a.raw = [{ time: 0 }, { time: 10 }, { time: 20 }, { time: 30 }];
  // Before first / after last clamp to the endpoints
  assert.strictEqual(a.findClosestIndex(-5), 0);
  assert.strictEqual(a.findClosestIndex(40), 3);
  // Exact match returns that index
  assert.strictEqual(a.findClosestIndex(10), 1);
  assert.strictEqual(a.findClosestIndex(30), 3);
  // Between two points returns the nearer index
  assert.strictEqual(a.findClosestIndex(14), 1); // nearer to 10
  assert.strictEqual(a.findClosestIndex(16), 2); // nearer to 20
});

test('GSRAnalyzer _dataVersion: bumped by every mutation path a self-validating cache must key on', () => {
  // Callers that cache derived data off an analyzer (e.g. GSRUI's environmental
  // dashboard) key their cache on _dataVersion instead of relying on being told
  // to invalidate. This only works if every mutation path actually bumps it —
  // that's what's under test here, not the counter mechanics themselves.
  const a = new GSRAnalyzer();
  assert.strictEqual(a._dataVersion, 0);

  a.setPeakLabel(10.0, 'A');
  assert.strictEqual(a._dataVersion, 1, 'setPeakLabel bumps _dataVersion');

  a.peaks = [{ time: 10, excluded: false }];
  a.setPeakExcluded(0, true);
  assert.strictEqual(
    a.peaks[0].excluded,
    true,
    'setPeakExcluded flips the flag',
  );
  assert.strictEqual(a._dataVersion, 2, 'setPeakExcluded bumps _dataVersion');

  // Out-of-range index is a no-op, including for the version counter.
  a.setPeakExcluded(5, true);
  assert.strictEqual(
    a._dataVersion,
    2,
    'setPeakExcluded on an invalid index does not bump _dataVersion',
  );

  a.raw = [
    { time: 0, val: 1 },
    { time: 1, val: 2 },
  ];
  a.analyze(GSR_CONST.GSR_DEFAULT, 0);
  assert.strictEqual(a._dataVersion, 3, 'analyze() bumps _dataVersion');
});

test('GSRAnalyzer computeTemporalPeakDensity: Gaussian KDE scaled by spotlight window, peaks/min', () => {
  const a = new GSRAnalyzer();
  assert.deepStrictEqual(a.computeTemporalPeakDensity(60), []); // empty phasic

  a.phasic = [{ time: 0 }, { time: 30 }, { time: 100 }];
  a.peaks = [
    { time: 28, excluded: false },
    { time: 32, excluded: false },
  ];

  const d = a.computeTemporalPeakDensity(60);
  assert.strictEqual(d.length, 3);
  assert.strictEqual(d[0].time, 0);
  // All density values are non-negative and continuous floats
  assert.ok(d.every((pt) => pt.val >= 0));
  // t=30 is centrally situated near the burst at 28s and 32s -> high continuous density
  assert.ok(
    d[1].val > d[0].val && d[1].val > d[2].val,
    'density peaks at t=30 near the event cluster',
  );

  // Excluded peaks are ignored by the count
  const valBefore = d[1].val;
  a.peaks.push({ time: 30, excluded: true });
  const d2 = a.computeTemporalPeakDensity(60);
  assert.ok(
    Math.abs(d2[1].val - valBefore) < 1e-9,
    'excluded peak does not affect density',
  );

  // Active peak at t=30 increases the continuous density at t=30
  a.peaks.push({ time: 30, excluded: false });
  const d3 = a.computeTemporalPeakDensity(60);
  assert.ok(d3[1].val > valBefore, 'active peak at t=30 increases density');
});

test('§B computeCombinedArousalIndex: precomputedAUC gives identical values to fresh-computed path', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(demoWalkCsv());
  a.analyze(JSON.parse(JSON.stringify(GSR_CONST.GSR_DEFAULT)), 0);

  const fresh = a.computeCombinedArousalIndex(0.3, 0.7, null); // fresh AUC
  const reused = a.computeCombinedArousalIndex(0.3, 0.7, a.phasicAUC); // reused

  assert.strictEqual(fresh.length, reused.length, 'length mismatch');
  for (let i = 0; i < fresh.length; i++) {
    assert.ok(
      Math.abs(fresh[i].val - reused[i].val) < 1e-9,
      `index ${i}: fresh=${fresh[i].val} reused=${reused[i].val}`,
    );
    assert.strictEqual(fresh[i].time, reused[i].time);
  }
});

test('§B computeCombinedArousalIndex: standalone call (no precomputedAUC) still works', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(demoWalkCsv());
  a.analyze(JSON.parse(JSON.stringify(GSR_CONST.GSR_DEFAULT)), 0);
  const result = a.computeCombinedArousalIndex(); // no args — must not throw
  assert.strictEqual(result.length, a.phasic.length);
  assert.ok(isFinite(result[0].val));
});

test('GSRAnalyzer computeTriIndex: precomputed arrays match fresh standalone computation', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(demoWalkCsv());
  a.analyze(JSON.parse(JSON.stringify(GSR_CONST.GSR_DEFAULT)), 0);

  const fresh = a.computeTriIndex(0.1, 0.45, 0.45, null, null);
  const reused = a.computeTriIndex(0.1, 0.45, 0.45, a.phasicAUC, a.peakDensity);

  assert.strictEqual(fresh.length, reused.length, 'length mismatch');
  for (let i = 0; i < fresh.length; i++) {
    assert.ok(
      Math.abs(fresh[i].val - reused[i].val) < 1e-9,
      `index ${i}: fresh=${fresh[i].val} reused=${reused[i].val}`,
    );
    assert.strictEqual(fresh[i].time, reused[i].time);
  }
});

test('GSRAnalyzer computeTriIndex: empty input returns empty array and default args work', () => {
  const a = new GSRAnalyzer();
  assert.deepStrictEqual(a.computeTriIndex(), []);
});

test('peak density and AUC are not biased low at the recording edges', () => {
  const ph = [];
  for (let i = 0; i <= 3000; i++) ph.push({ time: i / 10, val: 0.1 });
  const peaks = [];
  for (let t = 2; t <= 300; t += 4) peaks.push({ time: t });
  const d = AnalyzerStats.computeTemporalPeakDensity(ph, peaks, 60);
  for (const i of [0, 150, 1500, 3000]) {
    assert.ok(Math.abs(d[i].val - 15) < 0.1, `density[${i}] = ${d[i].val}`);
  }
  const auc = AnalyzerStats.computePhasicAUC(ph, 10, false, null, 30).series;
  for (const i of [0, 1500, 3000]) {
    assert.ok(Math.abs(auc[i].val - 3.0) < 0.05, `auc[${i}] = ${auc[i].val}`);
  }
});
