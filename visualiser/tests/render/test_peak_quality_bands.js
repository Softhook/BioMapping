/**
 * The colour and word shown for a peak's quality score: High from 0.7, Med
 * from 0.4, Low below that.
 *
 * Run: node --test tests/render/test_peak_quality_bands.js
 */

const assert = require('node:assert');
const test = require('node:test');
const {
  getQualityColor,
  getQualityLabel,
} = require('../../src/render/renderer.mjs');

const GREEN = '#008f3c';
const AMBER = '#e59e00';
const RED = '#d10024';

test('a quality score gives its word, percentage and colour, exactly at the band edges', () => {
  for (const [score, pct, label, color] of [
    [1, 100, 'High', GREEN],
    [0.7, 70, 'High', GREEN],
    [0.69, 69, 'Med', AMBER],
    [0.4, 40, 'Med', AMBER],
    [0.39, 39, 'Low', RED],
    [0, 0, 'Low', RED],
  ]) {
    assert.deepStrictEqual(getQualityLabel(score), { pct, label }, `${score}`);
    assert.strictEqual(getQualityColor(score), color, `${score}`);
  }
});

test('a see-through ending is added to the colour when asked for', () => {
  assert.strictEqual(getQualityColor(0.9, '20'), `${GREEN}20`);
});
