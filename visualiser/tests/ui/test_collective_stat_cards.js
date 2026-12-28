/**
 * The stat cards in Collective view: totals over the walks that are switched
 * on, and nothing left over from the walk that was open before.
 *
 * Run: node --test tests/ui/test_collective_stat_cards.js
 */
const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');
const { readDemoWalk } = require('../support/local_track.js');

test('Collective view adds the walks up and clears the cards that belong to one walk', async () => {
  const { window, document } = await bootApp();
  window.setup();
  const { AppState, GSRTrackManager: TM } = window;
  for (const id of ['a', 'b']) TM._addParsedTrack(readDemoWalk(), id, id);
  TM.switchActiveTrack('a');
  const F = AppState.statFields;
  const peaksOfOne = Number(F.peakCount.innerText);
  const skinOfOne = F.meanSCL.innerText;
  assert.ok(peaksOfOne > 0);
  F.pulse.innerText = '72 bpm';

  document.getElementById('btnCollectiveView').click();
  assert.strictEqual(Number(F.peakCount.innerText), 2 * peaksOfOne);
  assert.strictEqual(F.meanSCL.innerText, skinOfOne, 'the same walk twice');
  assert.strictEqual(F.date.innerText, '--');
  assert.notStrictEqual(F.pulse.innerText, '72 bpm', 'one walk only');
});
