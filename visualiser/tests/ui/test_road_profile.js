/**
 * The environmental dashboard's road profile (src/ui/ui_road_profile.mjs).
 *
 * Run: node --test tests/ui/test_road_profile.js
 */
const assert = require('node:assert');
const test = require('node:test');
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;

test('road profile: a zero-arousal road class gives a μS gap, not "Infinity%"', async () => {
  const { bootApp } = require('../support/boot_app.js');
  const { window, document } = await bootApp();
  window.setup();
  const row = {
    name: 'primary',
    timeSpent: 60,
    effSamples: 10,
    meanPhasic: 0.045,
    stdPhasic: 0.01,
    ciPhasic: 0.01,
    meanTonic: 5,
    ciTonic: 0.1,
    peakRate: 2,
  };
  const quiet = { ...row, name: 'path', meanPhasic: 0 };
  window.GSRUI.renderRoadProfile([row, quiet], null);
  const text = document.getElementById('roadInterpretationText').textContent;
  assert.ok(!text.includes('Infinity'), text);
  assert.ok(text.includes('0.045 μS higher'), text);
});

const typical = {
  timeSpent: 600,
  effSamples: 40,
  meanPhasic: 0.04,
  stdPhasic: 0.01,
  ciPhasic: 0.004,
  meanTonic: 5,
  ciTonic: 0.1,
  peakRate: 2,
};

async function drawProfile(rows) {
  const { bootApp } = require('../support/boot_app.js');
  const { window, document } = await bootApp();
  window.setup();
  window.GSRUI.renderRoadProfile(rows, null);
  return {
    text: document.getElementById('roadInterpretationText').textContent,
    bars: [...document.querySelectorAll('.road-bar-row')].map((row) => ({
      name: row.querySelector('.road-bar-label').textContent,
      width: row.querySelector('.road-bar-fill').style.width,
      faded: row.classList.contains('is-limited'),
    })),
  };
}

test('road profile: the busiest road fills its bar and the others are in proportion', async () => {
  const { bars } = await drawProfile([
    { ...typical, name: 'Busy roads' },
    { ...typical, name: 'Quiet streets', meanPhasic: 0.01, ciPhasic: 0.001 },
    { ...typical, name: 'Paths', meanPhasic: -0.02 },
  ]);
  assert.deepStrictEqual(
    bars.map((b) => [b.name, b.width]),
    [
      ['Busy roads', '100%'],
      ['Quiet streets', '25%'],
      ['Paths', '0%'],
    ],
  );
});

test('road profile: a road walked for only seconds is faded and named as a rough figure', async () => {
  const note = /Limited time or high spread on (.*?) —/;
  const plenty = await drawProfile([
    { ...typical, name: 'Busy roads' },
    { ...typical, name: 'Paths' },
  ]);
  assert.doesNotMatch(plenty.text, note);
  assert.ok(plenty.bars.every((b) => !b.faded));

  const brief = await drawProfile([
    { ...typical, name: 'Busy roads' },
    { ...typical, name: 'Paths', timeSpent: 8 },
  ]);
  assert.match(brief.text.match(note)?.[1] ?? '', /^Paths/);
  assert.deepStrictEqual(
    brief.bars.filter((b) => b.faded).map((b) => b.name),
    ['Paths'],
  );
});
