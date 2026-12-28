/**
 * The map notes which walks its current framing shows, so Collective only
 * re-frames when its set of walks differs. A framing of one walk only shows
 * that walk: it is noted as the framed set only when it is the whole set.
 * With several walks loaded before the first framing (a multi-file load
 * opens only the last walk), nothing is noted, so Collective fits them all.
 *
 * Run: node --test tests/map/test_map_framed_set.js
 */

const assert = require('node:assert');
const test = require('node:test');
const { GSRMapViewport } = require('../../src/map/manager/viewport.mjs');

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

// ── Collective → Single: the map panel gets shorter ──────────────────────────

/**
 * A flat pretend map: 1 px is 1 degree at zoom 0, `top` is the latitude at the
 * top edge. The walk is one point per degree of latitude from 100 down to 1.
 */
function pretendMap({ top, zoom = 0, height }) {
  const map = {
    top,
    zoom,
    height,
    getZoom: () => map.zoom,
    getSize: () => ({ x: 100, y: map.height }),
    containerPointToLatLng: () => ({ lat: map.top, lng: 0 }),
    latLngToContainerPoint: (at) => ({
      x: 0,
      y: (map.top - at.lat) * 2 ** map.zoom,
    }),
    getBounds: () => ({
      contains: ([lat]) =>
        lat <= map.top && lat >= map.top - map.height / 2 ** map.zoom,
    }),
  };
  return map;
}

function openSingle(shown, { returning = false, heightThen = 50 } = {}) {
  const mm = new GSRMapViewport();
  const walk = { id: 'a', analyzer: { raw: [{}] } };
  const drawPoints = Array.from({ length: 100 }, (_, i) => ({
    lat: 100 - i,
    lon: 0,
  }));
  mm._getOrBuildDrawPoints = () => ({ drawPoints });
  mm._lastFitBoundsTrackId = 'a';
  mm.map = pretendMap({ ...shown, height: 100 });
  if (returning) {
    mm.map.height = 50;
    mm.noteViewLeft('single', walk);
    mm.map.height = 100;
  }
  mm.noteViewLeft('collective', walk);
  mm.map.height = heightThen;
  mm.frameWalkIfCutOff(walk);
  return mm._lastFitBoundsTrackId === null ? 'framed again' : 'left alone';
}

test('a walk that was all in view and is now cut off is framed again', () => {
  assert.strictEqual(openSingle({ top: 100 }), 'framed again');
});

test('a walk that is still all in view is left alone', () => {
  assert.strictEqual(
    openSingle({ top: 100 }, { heightThen: 100 }),
    'left alone',
  );
  assert.strictEqual(openSingle({ top: 100, zoom: -1 }), 'left alone');
});

test('someone zoomed in on part of the walk keeps that', () => {
  assert.strictEqual(openSingle({ top: 60, zoom: 2 }), 'left alone');
});

test('a walk that is nowhere in view is framed again', () => {
  assert.strictEqual(openSingle({ top: 500 }), 'framed again');
});

test('Single view comes back as it was left when the map has not moved since', () => {
  assert.strictEqual(
    openSingle({ top: 100 }, { returning: true }),
    'left alone',
  );
});

test('a hidden map changes nothing', () => {
  assert.strictEqual(openSingle({ top: 100 }, { heightThen: 0 }), 'left alone');
});
