/**
 * Photos, voice notes and labels while the map zooms: pins around an Arousal
 * Place keep to its edge on every frame, everything keeps its spot unless
 * something touches it, and nothing is left to move once the zoom has stopped.
 *
 * Runs the real vendored Leaflet inside jsdom and drives animation frames by
 * hand (as test_smooth_wheel_zoom.js does).
 *
 * Run: node --test tests/map/test_map_zoom_pins.js
 */

const assert = require('node:assert');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const { window } = new JSDOM('<!doctype html><body></body>', {
  runScripts: 'outside-only',
  pretendToBeVisual: true, // or the page counts as hidden, and nothing glides
});
window.eval(
  fs.readFileSync(
    path.join(__dirname, '..', '..', 'vendor', 'leaflet', 'leaflet.js'),
    'utf8',
  ),
);
global.L = window.L;
global.document = window.document;
L.Browser.any3d = true; // jsdom has no CSS 3D; every browser we run in does

let frames = [];
let clock = 0;
global.requestAnimationFrame = (fn) => frames.push(fn);
global.cancelAnimationFrame = () => {};
global.performance = { now: () => clock };
/** Run one animation frame. False when nothing was waiting for one. */
function frame() {
  if (!frames.length) return false;
  const due = frames;
  frames = [];
  clock += 1000 / 60;
  for (const fn of due) fn(clock);
  return true;
}

const {
  enableSmoothWheelZoom,
  isZoomSettling,
} = require('../../src/map/smooth_wheel_zoom.mjs');
const { drawnOn } = require('../../src/media/media_map_common.mjs');
const {
  syncCollectiveMediaOnMap,
} = require('../../src/media/collective_media_layer.mjs');
const { GSRMapPeaks } = require('../../src/map/manager/peaks.mjs');
const {
  GSRMapArousalPlaces,
} = require('../../src/map/manager/arousal_places.mjs');

const PLACE = { lat: 51.5, lon: -0.12 };
const PLACE_R_M = 40;
/** A point `m` metres from the place's middle, at `deg` round from east. */
function around(m, deg) {
  const a = (deg * Math.PI) / 180;
  return {
    lat: PLACE.lat + (Math.sin(a) * m) / 111320,
    lon:
      PLACE.lon +
      (Math.cos(a) * m) / (111320 * Math.cos((PLACE.lat * Math.PI) / 180)),
  };
}

/** A Collective map at zoom 16 with one round Arousal Place and its photos. */
function makeMap(photos = [0, 100, 200, 290].map((deg) => around(20, deg))) {
  frames = [];
  const el = document.createElement('div');
  Object.defineProperty(el, 'clientWidth', { value: 1000 });
  Object.defineProperty(el, 'clientHeight', { value: 600 });
  document.body.append(el);
  const map = L.map(el, {
    scrollWheelZoom: false,
    zoomSnap: 0,
    fadeAnimation: false,
    zoomAnimation: false,
  }).setView([PLACE.lat, PLACE.lon], 16);
  enableSmoothWheelZoom(map);
  const ring = Array.from({ length: 48 }, (_, i) => around(PLACE_R_M, i * 7.5));
  const { getCollectivePlaceGeoms, _arousalPlaceParams } =
    GSRMapArousalPlaces.prototype; // the map's own, not a copy
  const manager = {
    map,
    getCollectivePlaceGeoms,
    _arousalPlaceParams,
    _lastArousalInput: { view: { activeTrackCount: 1 } },
    _renderedPlaceGeoms: [{ label: 'A', ...PLACE, rings: [ring] }],
  };
  const track = {
    id: 't',
    name: 'Walk',
    color: '#0ea5e9',
    mediaItems: photos.map((at, i) => ({
      id: `p${i}`,
      type: 'photo',
      name: `${i}.jpg`,
      matched: true,
      ...at,
    })),
  };
  syncCollectiveMediaOnMap(manager, [track]);
  const pins = [...(drawnOn.get(manager)?.pins.values() ?? [])];
  return { map, el, manager, track, pins };
}

/** How far a pin is drawn from its photo's spot on the walk, in pixels. */
function offsetOf(pin) {
  const el = pin.marker.getElement();
  const half = parseFloat(el.style.width) / 2;
  return {
    x: parseFloat(el.style.marginLeft) + half,
    y: parseFloat(el.style.marginTop) + half,
  };
}
const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Gap between a pin's rim and the edge of the place, in pixels, now. */
function gapToPlace(map, pin) {
  const exact = (at) => map.project([at.lat, at.lon]);
  const middle = exact(PLACE);
  const radius = apart(exact(around(PLACE_R_M, 0)), middle);
  const spot = exact(pin);
  const off = offsetOf(pin);
  const size = parseFloat(pin.marker.getElement().style.width);
  return (
    apart({ x: spot.x + off.x, y: spot.y + off.y }, middle) - radius - size / 2
  );
}

function wheel(el, deltaY) {
  el.dispatchEvent(
    new window.WheelEvent('wheel', {
      deltaY,
      clientX: 600,
      clientY: 250,
      bubbles: true,
      cancelable: true,
    }),
  );
}

test('photos around a place keep to its edge on every frame of a zoom, in and out', () => {
  const { map, el, pins } = makeMap();
  const start = pins.map(offsetOf);
  for (const deltaY of [-100, 100]) {
    // All at once, a hard flick. (Closer than 18.25, photos go back to their
    // own spots, inside the place.)
    for (let i = 0; i < 5; i++) wheel(el, deltaY);
    let seen = 0;
    while (frame()) {
      seen++;
      for (const pin of pins) {
        const gap = gapToPlace(map, pin);
        assert.ok(gap > 0 && gap < 20, `frame ${seen}: gap ${gap} px`);
      }
    }
    assert.ok(seen > 10, 'the zoom took many frames');
    if (deltaY < 0) {
      assert.ok(map.getZoom() > 16.5, `zoomed in, to ${map.getZoom()}`);
      const moved = Math.max(
        ...pins.map((pin, i) => apart(offsetOf(pin), start[i])),
      );
      assert.ok(moved > 20, 'the pins moved out with the edge');
    }
  }
});

test('nothing moves once more when the zoom settles', () => {
  // Many photos close together: plenty of near-ties in where each one goes.
  const { map, el, manager, track, pins } = makeMap(
    Array.from({ length: 14 }, (_, i) => around(10 + i * 9, i * 47)),
  );
  for (const deltaY of [-100, -60, 100]) {
    for (let i = 0; i < 5; i++) wheel(el, deltaY);
    while (frame());
    const settled = pins.map(offsetOf);
    syncCollectiveMediaOnMap(manager, [track]); // laid out afresh, at rest
    pins.forEach((pin, i) => {
      const d = apart(offsetOf(pin), settled[i]);
      assert.ok(d <= 1.5, `zoom ${map.getZoom()}: pin ${i} off by ${d} px`);
    });
  }
});

test('a pin that gets a new spot glides there, and stops exactly on it', () => {
  const { map, manager, pins } = makeMap();
  const [pin] = pins;
  const from = offsetOf(pin);
  // The place goes: the photo belongs next to its own spot now.
  manager._renderedPlaceGeoms = [];
  map.setZoom(16.1, { animate: false });
  assert.ok(apart(offsetOf(pin), from) < 3, 'not there yet');

  const to = { x: pin.layout.dx, y: pin.layout.dy };
  const way = apart(from, to);
  assert.ok(way > 10, `a real move (${way} px)`);
  let last = offsetOf(pin);
  let count = 0;
  while (frame()) {
    const now = offsetOf(pin);
    assert.ok(apart(now, last) < way * 0.4, 'no big step');
    last = now;
    assert.ok(++count < 100, 'it ends');
  }
  assert.deepStrictEqual(last, to);
});

test('the zoom buttons: pins set off while Leaflet stretches the picture, and are there when it ends', () => {
  const { map, pins } = makeMap();
  const before = pins.map(offsetOf);
  map.fire('zoomanim', { center: map.getCenter(), zoom: 17 });
  while (frame());
  const there = pins.map(offsetOf);
  assert.ok(there.some((at, i) => apart(at, before[i]) > 10));

  map.setZoom(17, { animate: false });
  while (frame());
  pins.forEach((pin, i) => {
    assert.ok(apart(offsetOf(pin), there[i]) <= 1.5, `pin ${i} moved again`);
  });
});

test('someone who asked for less motion sees pins go straight to their spots', () => {
  global.matchMedia = () => ({ matches: true });
  try {
    const { map, manager, pins } = makeMap();
    manager._renderedPlaceGeoms = [];
    map.setZoom(16.1, { animate: false });
    for (const pin of pins) {
      assert.deepStrictEqual(offsetOf(pin), {
        x: pin.layout.dx,
        y: pin.layout.dy,
      });
    }
  } finally {
    delete global.matchMedia;
  }
});

test('no pin sets off when the zoom is about to stop', () => {
  // A crowd of photos along a street, away from the place.
  const { map, el, pins } = makeMap(
    Array.from({ length: 16 }, (_, i) => around(90 + i * 6, 10 + (i % 3) * 4)),
  );
  const slots = () => pins.map((pin) => pin.layout.slot);
  let before = slots();
  let moves = 0;
  let late = 0;
  map.on('zoom zoomend', () => {
    const now = slots();
    const n = now.filter(
      (s, i) => s.ang !== before[i].ang || s.ring !== before[i].ring,
    ).length;
    moves += n;
    if (isZoomSettling(map)) late += n;
    before = now;
  });
  for (const deltaY of [100, 100, 60, -100, -60, -100, 100]) {
    for (let i = 0; i < 2; i++) wheel(el, deltaY);
    while (frame());
  }
  assert.ok(moves > 0, 'some had to move');
  assert.strictEqual(late, 0);
});

/** A map whose labelled peaks are placed as the app does it. */
function makeLabelledMap(peaks) {
  const { map, el } = makeMap([]);
  const manager = Object.assign(Object.create(GSRMapPeaks.prototype), {
    map,
    _lastLabelRelayout: { mode: 'single', track: null },
  });
  manager._labelledPeakEntries = peaks.map((at, key) => ({
    key,
    peak: { label: `Text number ${key}` },
    coords: at,
    spot: null,
    marker: L.circleMarker([at.lat, at.lon]).addTo(map),
    buildPopup: () => '',
  }));
  manager._attachTrackLayer = (_track, marker) => marker.addTo(map);
  manager.showLabels = true;
  manager.relayoutPeakLabels();
  map.on('zoom zoomend', () => manager._relayoutPeakLabelsOnZoom());
  const entries = manager._labelledPeakEntries;
  return { map, el, manager, entries, spots: () => entries.map((e) => e.spot) };
}

test('labels with room around them never move in a zoom', () => {
  const { map, el, spots } = makeLabelledMap(
    [0, 90, 180, 270].map((deg) => around(150, deg)),
  );
  const before = spots();
  assert.ok(before.every(Boolean), 'all shown');
  for (const deltaY of [-100, -60, 100, 40]) {
    for (let i = 0; i < 2; i++) wheel(el, deltaY);
    while (frame());
    spots().forEach((spot, i) => {
      assert.strictEqual(spot, before[i], `label ${i} at ${map.getZoom()}`);
    });
  }
});

test('crowded labels sort themselves out while the map moves, and stay put once it stops', () => {
  const { map, el, manager, entries, spots } = makeLabelledMap(
    Array.from({ length: 24 }, (_, i) => around(20 + i * 9, i * 67)),
  );
  let before = spots();
  let moves = 0;
  let late = 0;
  map.on('zoom zoomend', () => {
    const now = spots();
    const n = now.filter((spot, i) => spot !== before[i]).length;
    moves += n;
    if (isZoomSettling(map)) late += n;
    before = now;
  });
  for (const deltaY of [100, 100, -100, -100, -60, 100]) {
    for (let i = 0; i < 2; i++) wheel(el, deltaY);
    while (frame());
  }
  assert.ok(moves > 0, 'some had to move');
  assert.strictEqual(late, 0);

  // A jump has no frames to do it in: it is done at once.
  map.setZoom(14, { animate: false });
  const boxes = entries
    .filter((e) => e.spot)
    .map((e) => {
      const p = map.latLngToLayerPoint([e.coords.lat, e.coords.lon]);
      const { left, top, right, bottom } = e.spot.box;
      return [left + p.x, top + p.y, right + p.x, bottom + p.y];
    });
  boxes.forEach((a, i) => {
    for (const b of boxes.slice(0, i)) {
      assert.ok(
        a[0] >= b[2] || a[2] <= b[0] || a[1] >= b[3] || a[3] <= b[1],
        'no label on another',
      );
    }
  });
  const rest = spots();
  manager.relayoutPeakLabels();
  assert.deepStrictEqual(spots(), rest);
});

test('a label with a new spot fades in there: it does not slide', () => {
  const { map, entries, manager } = makeLabelledMap([around(0, 0)]);
  const [entry] = entries;
  const proto = window.Element.prototype;
  const played = [];
  proto.animate = function (steps) {
    played.push([this.className, steps]);
  };
  try {
    manager.relayoutPeakLabels();
    assert.deepStrictEqual(played, [], 'nothing for one that stays');
    // Something comes to lie on it.
    const p = map.latLngToLayerPoint([entry.coords.lat, entry.coords.lon]);
    const { left, top, right, bottom } = entry.spot.box;
    manager._lastLabelRelayout.track = {};
    manager._collectLabelObstacles = () => [
      {
        left: left + p.x,
        top: top + p.y,
        right: right + p.x,
        bottom: bottom + p.y,
      },
    ];
    manager.relayoutPeakLabels();
    assert.ok(played.length > 0);
    for (const [, steps] of played) {
      assert.deepStrictEqual(steps, [{ opacity: 0 }, {}]);
    }
  } finally {
    delete proto.animate;
  }
});
