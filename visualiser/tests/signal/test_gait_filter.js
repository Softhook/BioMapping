/**
 * The gait filter: a Linkwitz-Riley low-pass at 1 Hz that takes out footsteps
 * and keeps skin responses (GsrFilter.applyZeroPhaseLinkwitzRiley).
 *
 * Run: node --test tests/signal/test_gait_filter.js
 */
const assert = require('node:assert');
const test = require('node:test');
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
const { GsrFilter } = require('../../src/signal/gsr_filter.mjs');
const { skinResponse } = require('../support/skin_response.js');

test('the gait filter on a file sampled below 2 Hz passes the signal through, not NaN', () => {
  // A 1 Hz low-pass at 1.5 Hz is above Nyquist: the biquad went unstable.
  const x = Array.from({ length: 400 }, (_, i) => 5 + Math.sin(i / 20));
  const y = GsrFilter.applyZeroPhaseLinkwitzRiley(x, 1.0, 1.5);
  assert.deepStrictEqual(y, x);
  // Below Nyquist it still filters.
  const z = GsrFilter.applyZeroPhaseLinkwitzRiley(x, 1.0, 10);
  assert.ok(z.every(Number.isFinite));
});

const SR = 10;
const rms = (arr) => Math.sqrt(arr.reduce((s, v) => s + v * v, 0) / arr.length);
const lr4 = (x) => GsrFilter.applyZeroPhaseLinkwitzRiley(x, 1.0, SR);

/** How much of a steady wobble at `hz` is left, away from the two ends. */
function shareLeft(hz) {
  const x = Array.from({ length: 1000 }, (_, i) =>
    Math.sin((2 * Math.PI * hz * i) / SR),
  );
  return rms(lr4(x).slice(100, 900)) / rms(x.slice(100, 900));
}

test('the gait filter leaves a steady level exactly as it was', () => {
  const y = lr4(new Array(1000).fill(2.5));
  assert.strictEqual(y.length, 1000);
  assert.ok(y.every((v) => Math.abs(v - 2.5) < 1e-6));
});

test('the gait filter keeps slow skin changes and takes out footsteps', () => {
  assert.ok(
    shareLeft(0.2) > 0.95,
    `0.2 Hz, a skin response: ${shareLeft(0.2)}`,
  );
  assert.ok(shareLeft(1.8) < 0.05, `1.8 Hz, footsteps: ${shareLeft(1.8)}`);
  assert.ok(shareLeft(3.0) < 0.01, `3 Hz: ${shareLeft(3.0)}`);
});

test('the gait filter does not move a peak in time', () => {
  const y = lr4(
    Array.from({ length: 201 }, (_, i) =>
      Math.exp(-0.5 * ((i - 100) / 10) ** 2),
    ),
  );
  assert.strictEqual(y.indexOf(Math.max(...y)), 100);
});

test('the gait filter overshoots a sudden step by under 5%, less than Butterworth', () => {
  const step = Array.from({ length: 200 }, (_, i) => (i >= 50 ? 1 : 0));
  const top = Math.max(...lr4(step));
  const butter = Math.max(
    ...GsrFilter.applyZeroPhaseButterworth(step, 1.0, 4, SR),
  );
  assert.ok(top <= 1.05, `${top}`);
  assert.ok(top < butter, `${top} against ${butter}`);
});

test('the gait filter keeps over 95% of a fast skin response, more than a box average', () => {
  const response = skinResponse(0.5, 1.5, 0.2, 20, SR);
  const kept = (y) => Math.max(...y) / Math.max(...response);
  // A box window of `sec` seconds run twice spans 2W-1 samples.
  const box = (sec) =>
    GsrFilter.applyZeroPhaseMovingAverage(
      response,
      2 * Math.round(sec * SR) - 1,
    );
  const ours = kept(lr4(response));
  assert.ok(ours > 0.95, `${ours}`);
  assert.ok(ours > kept(box(0.5)), 'more than a 0.5 s box');
  assert.ok(kept(box(1.1)) < 0.8, 'a 1.1 s box flattens it');
});
