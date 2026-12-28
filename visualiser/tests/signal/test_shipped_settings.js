/**
 * The analyser with the settings the app ships with: on walk 024, how many
 * peaks it finds and how much footstep ripple the gait filter rejects; on a
 * made-up walk with two known responses, that cvxEDA finds them.
 *
 * The walk 024 figures are what the code gives today, kept exact so that any
 * change to detection shows up here. Update them only for a change you meant.
 *
 * Run: node --test tests/signal/test_shipped_settings.js
 */

const assert = require('node:assert');
const test = require('node:test');
const {
  readLocalTrack,
  skipUnlessTrack,
} = require('../support/local_track.js');
const { skinResponse } = require('../support/skin_response.js');
const { GSR_CONST } = require('../../src/core/constants.mjs');
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');

const D = GSR_CONST.GSR_DEFAULT;

function analysed(csv, patch = {}) {
  const a = new GSRAnalyzer();
  a.parseCSV(csv);
  a.analyze({ ...D, ...patch }, 0);
  return a;
}
const sumAmp = (a) => a.peaks.reduce((s, p) => s + p.amplitude, 0);

test('walk 024: the gait filter rejects the footstep ripple and keeps the responses', {
  skip: skipUnlessTrack('biomap_024.csv'),
}, () => {
  const csv = readLocalTrack('biomap_024.csv');
  const shipped = analysed(csv);
  assert.strictEqual(shipped.filtered.length, shipped.raw.length);
  assert.strictEqual(shipped.peaks.length, 211);
  assert.strictEqual(
    analysed(csv, { useGaitFilter: false, lpfWindow: 0 }).peaks.length,
    337,
    'without the filter, 126 more: footsteps',
  );

  const quality =
    shipped.peaks.reduce((s, p) => s + p.qualityScore, 0) /
    shipped.peaks.length;
  assert.ok(quality >= 0.76, `mean peak quality ${quality}`);
  assert.ok(sumAmp(shipped) >= 24, `summed height ${sumAmp(shipped)}`);
  const biggest = Math.max(...shipped.peaks.map((p) => p.amplitude));
  assert.ok(Math.abs(biggest - 4.56) <= 0.1, `biggest ${biggest}`);

  // A 21-sample box average, the filter this one was chosen over.
  const box = analysed(csv, {
    useGaitFilter: false,
    lpfWindow: 2.1,
    lpfMethod: 'box',
  });
  assert.ok(sumAmp(box) < 0.75 * sumAmp(shipped), 'a box loses over 25%');

  const auc = shipped.computePhasicAUC(30);
  assert.strictEqual(auc.length, shipped.phasic.length);
  assert.ok(auc.every((d) => Number.isFinite(d.val) && d.val >= 0));
});

test('cvxEDA finds the two responses in a made-up walk with footstep ripple', () => {
  const sr = 10;
  const n = 60 * sr;
  const signal = Array.from(
    { length: n },
    (_, i) => 2 + 0.05 * Math.sin((2 * Math.PI * 1.8 * i) / sr),
  );
  const add = (amp, at) =>
    skinResponse(amp, 2.0, 0.75, 20, sr).forEach((v, i) => {
      if (i + at < n) signal[i + at] += v;
    });
  // Each response starts 5 s into the piece that is added.
  add(0.4, 100);
  add(0.6, 350);
  const a = analysed(
    [
      'Time,GSR,Latitude,Longitude,Speed',
      ...signal.map(
        (v, i) => `${(i / sr).toFixed(2)},${v.toFixed(4)},51.5074,-0.1278,1.3`,
      ),
    ].join('\n'),
    { useCvxEDA: true },
  );
  assert.strictEqual(a.phasic.length, n);
  assert.strictEqual(a.tonic.length, n);
  for (const start of [15, 40]) {
    assert.ok(
      a.peaks.some((p) => p.time > start && p.time < start + 4),
      `a peak in the 4 s after ${start} s: ${a.peaks.map((p) => p.time)}`,
    );
  }
  const still = a.phasicDriver.filter((d) => Math.abs(d.val) < 1e-4).length;
  assert.ok(still / n > 0.85, `the driver is mostly zero: ${still / n}`);
});
