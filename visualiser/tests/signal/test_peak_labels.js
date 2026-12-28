/**
 * Labels typed on peaks: each stays on its own peak when settings change, a
 * cleared one stays cleared, and none is copied to a neighbour.
 *
 * Run: node --test tests/signal/test_peak_labels.js
 */
const assert = require('node:assert');
const test = require('node:test');
const { GSR_CONST } = require('../../src/core/constants.mjs');
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
const { GSRCSVParser } = require('../../src/signal/csv_parser.mjs');
const { readDemoWalk } = require('../support/local_track.js');
const D = GSR_CONST.GSR_DEFAULT;
/** A 10 Hz walk (µS) with one skin response starting at each of `onsets`. */
function gsrCsv(onsets, { seconds = 120, amp = 0.4 } = {}) {
  const lines = ['Time (s),Raw Conductance (uS)'];
  for (let i = 0; i < seconds * 10; i++) {
    const t = i / 10;
    let v = 5 + 0.002 * Math.sin(t / 7);
    for (const t0 of onsets) {
      if (t > t0)
        v += amp * (Math.exp(-(t - t0) / 2) - Math.exp(-(t - t0) / 0.75));
    }
    lines.push(`${t.toFixed(1)},${v.toFixed(5)}`);
  }
  return `${lines.join('\n')}\n`;
}
function analysed(csv, params = D) {
  const a = new GSRAnalyzer();
  const warn = console.warn;
  console.warn = () => {};
  try {
    a.parseCSV(csv);
  } finally {
    console.warn = warn;
  }
  a.analyze(params);
  return a;
}
const labelsShown = (a) => a.peaks.filter((p) => p.label).map((p) => p.label);
const parseQuiet = (csv) => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return GSRCSVParser.parse(csv);
  } finally {
    console.warn = warn;
  }
};

test('a label stays one label when settings change and the peak shifts', () => {
  const a = analysed(gsrCsv([20, 50, 80]));
  assert.strictEqual(a.peaks.length, 3);
  a.relabelPeak(a.peaks[1], 'dog');
  const startTime = a.peaks[1].time;

  // Each of these moves the peak's apex by a sample or two.
  const steps = [
    { useGaitFilter: false },
    { lpfWindow: 2 },
    { tonicWindow: 20 },
    {},
  ];
  let moved = false;
  for (const s of steps) {
    a.analyze({ ...D, ...s });
    const pk = a.peaks.find((p) => p.label === 'dog');
    if (pk && pk.time !== startTime) moved = true;
    assert.deepStrictEqual(labelsShown(a), ['dog']);
    assert.strictEqual(a._userPeakLabels.size, 1, JSON.stringify(s));
    assert.deepStrictEqual(a.hiddenPeakLabels(), []);
  }
  assert.ok(moved, 'the scenario must move the peak, or it tests nothing');
});

test('a label is not copied onto a neighbouring peak within a second of it', () => {
  // Two responses 0.9 s apart, resolved by the deconvolution detector.
  const p = { ...D, useDeconvolution: true, shapeMinSnr: 0 };
  const a = analysed(gsrCsv([30, 60], { amp: 0.5 }), p);
  // Stand in a second peak 0.8 s after the first, as a busy stretch gives.
  const first = a.peaks[0];
  a.relabelPeak(first, 'dog');
  const near = { ...first, index: first.index + 8, time: first.time + 0.8 };
  near.label = '';
  a.peaks.splice(1, 0, near);
  const { PeakShape } = require('../../src/signal/peak_shape.mjs');
  const { oldLabels } = a._preserveLabelsAndExclusions();
  const rebuilt = PeakShape.buildPeakObject(
    near.index,
    near.value,
    a.phasic.map((d) => d.val),
    a.phasic.map((d) => d.time),
    { amplitude: 0.1, onsetIdx: near.index - 5, recoveryIdx: -1 },
    oldLabels,
    new Set(),
  );
  assert.strictEqual(rebuilt.label, '', 'the neighbour must not inherit it');
});

test('a label cleared after loading a saved file stays cleared', () => {
  const a = analysed(gsrCsv([20, 50, 80]));
  a.relabelPeak(a.peaks[1], 'dog');
  const b = analysed(a.exportToCSV(D, GSR_CONST.GPS_DEFAULT));
  assert.deepStrictEqual(labelsShown(b), ['dog']);

  b.relabelPeak(
    b.peaks.find((p) => p.label === 'dog'),
    '',
  );
  b.analyze({ ...D, peakThreshold: D.peakThreshold + 0.001 });
  b.analyze(D);
  assert.deepStrictEqual(labelsShown(b), []);
  assert.strictEqual(b._userPeakLabels.size, 0);
});

test('a label read from a file stays on its own row when rows are re-sorted', () => {
  // The labelled row (t = 0.5) is written last in the file; sorting moves it.
  const head =
    'Time (s),Raw Conductance (uS),IsPeak,PeakAmplitude,PeakLabel,PeakExcluded';
  const rows = [];
  for (let i = 0; i < 20; i++) {
    if (i === 5) continue;
    rows.push(`${(i / 10).toFixed(3)},5.0000,0,,"",`);
  }
  rows.push('0.500,5.0000,1,0.1000,"dog",0');
  const r = parseQuiet(`${head}\n${rows.join('\n')}\n`);
  assert.deepStrictEqual([...r.importedPeakLabels.entries()], [[0.5, 'dog']]);
});

test('GSRAnalyzer _assignLabelsToPeaks: assigns nearest label within 1.0s window', () => {
  const a = new GSRAnalyzer();
  a.setPeakLabel(10.0, 'A');
  a.setPeakLabel(20.0, 'B');

  const peaks = [
    { time: 10.0 },
    { time: 10.4 },
    { time: 20.0 },
    { time: 50.0 },
  ];
  a._assignLabelsToPeaks(peaks);

  assert.strictEqual(peaks[0].label, 'A'); // exact match
  assert.strictEqual(peaks[2].label, 'B'); // exact match
  // 10.4 is within 1.0s of 'A', but 'A' is already used 1-to-1; too far from 'B'
  assert.strictEqual(peaks[1].label, undefined);
  assert.strictEqual(peaks[3].label, undefined); // 50.0 too far from any label
});

test('GSRAnalyzer _assignLabelsToPeaks: greedy 1-to-1, closest peak wins the label', () => {
  const a = new GSRAnalyzer();
  a.setPeakLabel(10.0, 'A');

  const peaks = [{ time: 10.2 }, { time: 10.0 }];
  a._assignLabelsToPeaks(peaks);

  // The exact-match peak (index 1) grabs the label; the farther one (10.2) gets nothing
  assert.strictEqual(peaks[1].label, 'A');
  assert.strictEqual(peaks[0].label, undefined);
});

test('GSRAnalyzer _assignLabelsToPeaks: no-ops and boundary cases', () => {
  const a = new GSRAnalyzer();

  // No labels stored -> no-op
  const peaks = [{ time: 10.0 }];
  a._assignLabelsToPeaks(peaks);
  assert.strictEqual(peaks[0].label, undefined);

  // null / empty peaks -> no throw
  a.setPeakLabel(5, 'X');
  a._assignLabelsToPeaks(null);
  a._assignLabelsToPeaks([]);

  // Empty-string labels are skipped (candidate requires a truthy label)
  const b = new GSRAnalyzer();
  b._userPeakLabels = new Map([[10.0, '']]);
  const peaks2 = [{ time: 10.0 }];
  b._assignLabelsToPeaks(peaks2);
  assert.strictEqual(peaks2[0].label, undefined);

  // A peak exactly at the 1.0s tolerance boundary still matches
  const c = new GSRAnalyzer();
  c.setPeakLabel(10.0, 'A');
  const peaks3 = [{ time: 11.0 }, { time: 11.1 }];
  c._assignLabelsToPeaks(peaks3);
  assert.strictEqual(peaks3[0].label, 'A');
  assert.strictEqual(peaks3[1].label, undefined);
});

test('a label comes back when its peak does, after settings that hide it', () => {
  const low = { ...D, peakThreshold: 0.01 };
  const a = analysed(readDemoWalk(), low);
  assert.ok(a.peaks.length > 0, 'the demo walk has peaks');
  const time = a.peaks[0].time;
  const labelThere = () =>
    a.peaks.find((p) => Math.abs(p.time - time) <= 0.5)?.label;
  a.relabelPeak(a.peaks[0], 'dog');

  a.analyze({ ...low, minPeakQuality: 0.05 });
  assert.strictEqual(labelThere(), 'dog', 'kept through a small change');

  a.analyze({ ...low, peakThreshold: 999 });
  assert.deepStrictEqual(labelsShown(a), [], 'its peak is hidden');
  a.analyze(low);
  assert.strictEqual(labelThere(), 'dog', 'back with its peak');

  a.relabelPeak(
    a.peaks.find((p) => p.label === 'dog'),
    '',
  );
  a.analyze({ ...low, minPeakQuality: 0.05 });
  assert.strictEqual(labelThere(), '', 'cleared');
});
