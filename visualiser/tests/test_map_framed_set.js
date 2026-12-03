/**
 * The map notes which walks its current framing shows, so Collective only
 * re-frames when its set of walks differs. A framing of one walk only shows
 * that walk: it is noted as the framed set only when it is the whole set.
 * With several walks loaded before the first framing (a multi-file load
 * opens only the last walk), nothing is noted, so Collective fits them all.
 *
 * Run: node --test tests/test_map_framed_set.js
 */

const assert = require('node:assert');
const test = require('node:test');
const { GSRMapViewport } = require('../src/map/manager/viewport.mjs');

const library = (...ids) => ({
  getActiveTracks: () => ids.map((id) => ({ id })),
});

test('one walk loaded: framing it notes it, so Collective does not jump', () => {
  const mm = new GSRMapViewport();
  mm._lastFitBoundsTrackSet = null;
  mm._noteFramedWalk('a', library('a'));
  assert.strictEqual(mm._lastFitBoundsTrackSet, 'a');
});

test('several walks loaded: framing one notes nothing, so Collective fits all', () => {
  const mm = new GSRMapViewport();
  mm._lastFitBoundsTrackSet = null;
  mm._noteFramedWalk('b', library('a', 'b'));
  assert.strictEqual(mm._lastFitBoundsTrackSet, null);
  mm._noteFramedWalk('a', library('a', 'b')); // switching walks
  assert.strictEqual(mm._lastFitBoundsTrackSet, null);
});

test('only the first framing is noted', () => {
  const mm = new GSRMapViewport();
  mm._lastFitBoundsTrackSet = 'a';
  mm._noteFramedWalk('b', library('b'));
  assert.strictEqual(mm._lastFitBoundsTrackSet, 'a');
});
