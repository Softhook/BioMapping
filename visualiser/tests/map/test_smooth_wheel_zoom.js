/**
 * Tests for src/map/smooth_wheel_zoom.mjs — continuous wheel/trackpad zoom.
 *
 * Runs the real vendored Leaflet inside jsdom (no layout engine, so the map
 * container is given a fixed size) and drives animation frames by hand, so
 * each test can step through a zoom frame by frame.
 *
 * Run: node --test tests/map/test_smooth_wheel_zoom.js
 */

const assert = require('node:assert');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><div id="map"></div>', {
  runScripts: 'outside-only',
});
const { window } = dom;
window.eval(
  fs.readFileSync(
    path.join(__dirname, '..', '..', 'vendor', 'leaflet', 'leaflet.js'),
    'utf8',
  ),
);
global.L = window.L;
// jsdom has no CSS 3D transforms, and without them Leaflet forces whole zoom
// levels (_limitZoom ignores zoomSnap). Every browser the app runs in has them.
L.Browser.any3d = true;

// Hand-cranked animation frames: flushFrames() runs them at 60 Hz timestamps.
let frameQueue = [];
let frameId = 0;
let clock = 0;
global.requestAnimationFrame = (fn) => {
  frameQueue.push({ id: ++frameId, fn });
  return frameId;
};
global.cancelAnimationFrame = (id) => {
  frameQueue = frameQueue.filter((f) => f.id !== id);
};
global.performance = { now: () => clock };
function flushFrames(max = 1000) {
  let n = 0;
  while (frameQueue.length && n < max) {
    const due = frameQueue;
    frameQueue = [];
    clock += 1000 / 60;
    for (const f of due) f.fn(clock);
    n++;
  }
  return n;
}

const {
  enableSmoothWheelZoom,
  exactLayerPoint,
  isUserMovingMap,
  isWheelZooming,
  isZoomSettling,
  ZOOMING_CLASS,
} = require('../../src/map/smooth_wheel_zoom.mjs');

function makeMap() {
  frameQueue = []; // drop frames a failed earlier test left running
  const el = window.document.createElement('div');
  Object.defineProperty(el, 'clientWidth', { value: 1000, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: 600 });
  window.document.body.appendChild(el);
  const map = L.map(el, {
    scrollWheelZoom: false,
    zoomSnap: 0,
    fadeAnimation: false,
    zoomAnimation: false,
  }).setView([51.5, -0.12], 15);
  enableSmoothWheelZoom(map);
  const events = { zoomstart: 0, zoomend: 0 };
  map.on('zoomstart', () => events.zoomstart++);
  map.on('zoomend', () => events.zoomend++);
  return { map, el, events };
}

// jsdom has no layout, so getBoundingClientRect is all zeros and clientX/Y
// are container coordinates directly.
function wheel(el, deltaY, x = 700, y = 180) {
  el.dispatchEvent(
    new window.WheelEvent('wheel', {
      deltaY,
      clientX: x,
      clientY: y,
      bubbles: true,
      cancelable: true,
    }),
  );
}

const isWhole = (p) => Number.isInteger(p.x) && Number.isInteger(p.y);

test('scrolling glides the zoom over many frames and settles on the scrolled amount', () => {
  const { map, el, events } = makeMap();
  const zooms = [];
  map.on('zoom', () => zooms.push(map.getZoom()));

  // Three mouse-wheel notches up = 300 px = one zoom level in.
  wheel(el, -100);
  wheel(el, -100);
  wheel(el, -100);
  flushFrames();

  assert.ok(Math.abs(map.getZoom() - 16) < 0.002, `zoom ${map.getZoom()}`);
  assert.ok(zooms.length > 10, `glided over ${zooms.length} frames`);
  for (let i = 1; i < zooms.length; i++) {
    assert.ok(zooms[i] >= zooms[i - 1], 'zoom only moves one way');
  }
  assert.strictEqual(events.zoomstart, 1, 'one zoomstart for the gesture');
  assert.strictEqual(events.zoomend, 1, 'one zoomend, once it settles');
});

test('the map position under the cursor stays under the cursor', () => {
  const { map, el } = makeMap();
  const cursor = L.point(700, 180);
  const pinned = map.containerPointToLatLng(cursor);
  for (let i = 0; i < 10; i++) wheel(el, -40);
  flushFrames();
  const drift = map
    .project(pinned)
    .subtract(map.getPixelOrigin())
    .add(L.DomUtil.getPosition(map._mapPane))
    .distanceTo(cursor);
  assert.ok(drift <= 0.75, `drifted ${drift}px`);
});

test('mid-zoom positions are exact; at rest everything is back on whole pixels', () => {
  const { map, el } = makeMap();
  const marker = L.marker(map.containerPointToLatLng([420, 260]), {
    icon: L.divIcon({ iconSize: [10, 10] }),
  }).addTo(map);

  for (let i = 0; i < 5; i++) wheel(el, -40);
  flushFrames(6);
  assert.ok(isWheelZooming(map), 'still gliding');
  assert.ok(
    el.classList.contains(ZOOMING_CLASS),
    'container flagged so markers get their own layer',
  );
  const exact = map.project(marker.getLatLng()).subtract(map.getPixelOrigin());
  assert.deepStrictEqual(
    L.DomUtil.getPosition(marker._icon),
    exact,
    'marker sits at its exact (unrounded) spot mid-zoom',
  );

  flushFrames();
  assert.ok(!isWheelZooming(map));
  assert.ok(!el.classList.contains(ZOOMING_CLASS), 'flag cleared at rest');
  assert.ok(isWhole(L.DomUtil.getPosition(map._mapPane)), 'pane snapped');
  assert.ok(isWhole(L.DomUtil.getPosition(marker._icon)), 'marker snapped');
  assert.ok(
    isWhole(map.latLngToLayerPoint(marker.getLatLng())),
    "Leaflet's rounded latLngToLayerPoint is back",
  );
});

test('a pan arriving mid-zoom ends the zoom cleanly and wins', () => {
  const { map, el, events } = makeMap();
  for (let i = 0; i < 5; i++) wheel(el, -40);
  flushFrames(5);
  assert.ok(isWheelZooming(map));

  const zoomBefore = map.getZoom();
  const target = L.latLng(51.505, -0.1);
  map.panTo(target, { animate: false });

  assert.ok(!isWheelZooming(map), 'zoom ended');
  // (A non-animated pan resets the view and fires a zoomend of its own too.)
  assert.ok(events.zoomend >= 1, 'zoomend fired for the ended zoom');
  assert.strictEqual(frameQueue.length, 0, 'no zoom frames left running');
  assert.strictEqual(map.getZoom(), zoomBefore, 'free zoom level kept');
  assert.ok(map.getCenter().distanceTo(target) < 3, 'pan reached target');
});

// Container point of `latlng` as drawn on screen (pane offset included).
function screenPoint(map, latlng) {
  return map
    .project(latlng)
    .subtract(map.getPixelOrigin())
    .add(L.DomUtil.getPosition(map._mapPane));
}

test('a panBy mid-zoom (keyboard, popup auto-pan) ends the zoom and is kept', () => {
  const { map, el } = makeMap();
  for (let i = 0; i < 5; i++) wheel(el, -40);
  flushFrames(5);
  const middle = map.containerPointToLatLng([500, 300]);

  map.panBy([100, 0], { animate: false });

  assert.ok(!isWheelZooming(map), 'zoom ended');
  assert.strictEqual(frameQueue.length, 0, 'no zoom frames left running');
  const drift = screenPoint(map, middle).distanceTo(L.point(400, 300));
  assert.ok(drift <= 0.75, `pan kept, off by ${drift}px`);
});

test('a resize mid-zoom ends the zoom and keeps the map centred', () => {
  const { map, el } = makeMap();
  for (let i = 0; i < 5; i++) wheel(el, -40);
  flushFrames(5);
  const middle = map.containerPointToLatLng([500, 300]);

  Object.defineProperty(el, 'clientWidth', { value: 800 });
  map.invalidateSize(); // moves the pane via _rawPanBy

  assert.ok(!isWheelZooming(map), 'zoom ended');
  assert.strictEqual(frameQueue.length, 0, 'no zoom frames left running');
  const drift = screenPoint(map, middle).distanceTo(L.point(400, 300));
  assert.ok(drift <= 0.75, `centre kept, off by ${drift}px`);
});

test('pressing on the map mid-zoom ends the zoom before a drag can start', () => {
  const { map, el } = makeMap();
  for (let i = 0; i < 5; i++) wheel(el, -40);
  flushFrames(5);

  el.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));

  assert.ok(!isWheelZooming(map), 'zoom ended');
  assert.strictEqual(frameQueue.length, 0, 'no zoom frames left running');
  assert.ok(isWhole(L.DomUtil.getPosition(map._mapPane)), 'pane snapped');
});

test("wheel is ignored while Leaflet's own zoom animation runs", () => {
  const { map, el } = makeMap();
  map._animatingZoom = true;
  wheel(el, -100);
  map._animatingZoom = false;
  assert.ok(!isWheelZooming(map));
  assert.strictEqual(frameQueue.length, 0);
});

test('removing the map mid-zoom stops it and unhooks everything', () => {
  const { map, el } = makeMap();
  for (let i = 0; i < 5; i++) wheel(el, -40);
  flushFrames(5);

  map.remove();

  assert.ok(!isWheelZooming(map), 'zoom ended');
  assert.strictEqual(frameQueue.length, 0, 'no zoom frames left running');
  for (const name of ['_stop', 'panBy', '_rawPanBy']) {
    assert.ok(!Object.hasOwn(map, name), `Leaflet's own ${name} is back`);
  }
  assert.doesNotThrow(() => wheel(el, -100), 'wheel on the old container');
  assert.strictEqual(frameQueue.length, 0, 'and it starts nothing');
});

test('zoom is clamped to the map limits', () => {
  const { map, el } = makeMap();
  map.setMaxZoom(15.5);
  for (let i = 0; i < 20; i++) wheel(el, -100);
  flushFrames();
  assert.ok(Math.abs(map.getZoom() - 15.5) < 0.002, `zoom ${map.getZoom()}`);
});

test('vector layers are stretched from where they were drawn, so the zoomend redraw does not jump', () => {
  const { map, el } = makeMap();
  const renderer = L.svg().addTo(map); // jsdom has no canvas; same transform maths
  // A fractional pixel position, where Leaflet's rounding would show.
  const latlng = map.containerPointToLatLng([430.37, 318.71]);
  const dot = L.circleMarker(latlng, { renderer, radius: 4 }).addTo(map);

  // Where the renderer is showing the dot as drawn: its drawn layer point,
  // through the container's translate + stretch, plus the pane offset.
  const drawnAt = () => {
    const [x, y, scale] =
      /translate3d\(([-\d.e]+)px, ?([-\d.e]+)px, ?0\) scale\(([-\d.e]+)\)/
        .exec(renderer._container.style.transform)
        .slice(1)
        .map(Number);
    return dot._point
      .subtract(renderer._bounds.min)
      .multiplyBy(scale)
      .add(L.point(x, y))
      .add(L.DomUtil.getPosition(map._mapPane));
  };

  for (let i = 0; i < 9; i++) wheel(el, -100, 400, 300); // three levels in
  let worst = 0;
  for (let n = 0; n < 200 && isWheelZooming(map); n++) {
    flushFrames(1);
    if (isWheelZooming(map)) {
      worst = Math.max(worst, drawnAt().distanceTo(screenPoint(map, latlng)));
    }
  }
  assert.ok(worst < 0.01, `stretched drawing off by up to ${worst}px`);
});

test("exactLayerPoint is unrounded on a smooth-zoom map and Leaflet's own elsewhere", () => {
  const { map } = makeMap();
  const latlng = map.containerPointToLatLng([430.37, 318.71]);
  const exact = exactLayerPoint(map, latlng);
  assert.ok(!isWhole(exact), 'fractional');
  assert.ok(exact.distanceTo(map.latLngToLayerPoint(latlng)) <= 0.71);

  const plain = window.document.createElement('div');
  Object.defineProperty(plain, 'clientWidth', { value: 1000 });
  Object.defineProperty(plain, 'clientHeight', { value: 600 });
  window.document.body.appendChild(plain);
  const other = L.map(plain, { zoomSnap: 0 }).setView([51.5, -0.12], 15);
  assert.ok(isWhole(exactLayerPoint(other, latlng)), 'rounded as Leaflet does');
});

test('isUserMovingMap: true while a finger is down, a wheel zoom glides or Leaflet animates a zoom', () => {
  const { map, el } = makeMap();
  const pointer = (type, target, pointerId) =>
    target.dispatchEvent(
      new window.PointerEvent(type, { pointerId, bubbles: true }),
    );
  assert.ok(!isUserMovingMap(map), 'idle');

  // Two fingers down (a pinch), lifted one at a time — the second off the map.
  pointer('pointerdown', el, 1);
  pointer('pointerdown', el, 2);
  assert.ok(isUserMovingMap(map), 'fingers down');
  pointer('pointerup', el, 1);
  assert.ok(isUserMovingMap(map), 'one finger still down');
  pointer('pointerup', window.document.body, 2);
  assert.ok(!isUserMovingMap(map), 'all lifted');

  pointer('pointerdown', el, 3);
  pointer('pointercancel', el, 3);
  assert.ok(!isUserMovingMap(map), 'a cancelled touch counts as lifted');

  map._animatingZoom = true;
  assert.ok(isUserMovingMap(map), "Leaflet's zoom animation (end of a pinch)");
  map._animatingZoom = false;

  wheel(el, -100);
  assert.ok(isUserMovingMap(map), 'wheel zoom gliding');
  flushFrames();
  assert.ok(!isUserMovingMap(map), 'settled');
});

test('polylines and polygons cache unit-Mercator coords, invalidate on edit, and skip off-screen rings', () => {
  const { map } = makeMap();
  const svg = L.svg().addTo(map);
  const pts = [
    [51.501, -0.122],
    [51.502, -0.118],
  ];
  const poly = L.polyline(pts, { renderer: svg }).addTo(map);
  const polygon = L.polygon(
    [
      [51.501, -0.122],
      [51.502, -0.122],
      [51.502, -0.118],
    ],
    { renderer: svg },
  ).addTo(map);

  // Exact layer points on a smooth-zoom map.
  const expected0 = exactLayerPoint(map, pts[0]);
  assert.ok(poly._rings.length === 1 && poly._rings[0][0] instanceof L.Point);
  assert.ok(poly._rings[0][0].distanceTo(expected0) < 1e-6);
  assert.ok(polygon._rings[0][0].distanceTo(expected0) < 1e-6);

  // Editing latlngs invalidates the cache.
  const edited = [
    [51.503, -0.121],
    [51.504, -0.117],
  ];
  poly.setLatLngs(edited);
  assert.ok(
    poly._rings[0][0].distanceTo(exactLayerPoint(map, edited[0])) < 1e-6,
  );
  poly.addLatLng([51.505, -0.116]);
  assert.strictEqual(poly._rings[0].length, 3);

  // An off-screen polyline doesn't build its screen points until panned into view.
  const far = L.polyline(
    [
      [40.0, -74.0],
      [40.01, -74.01],
    ],
    { renderer: svg },
  ).addTo(map);
  assert.strictEqual(far._rings, null, 'off-screen rings deferred');
  assert.strictEqual(far._parts.length, 0, 'nothing clipped off-screen');

  map.setView([40.005, -74.005], 15, { animate: false });
  assert.ok(Array.isArray(far._rings), 'built once panned into view');
  assert.ok(far._parts.length > 0, 'clipped once in view');

  // Non-smooth map keeps Leaflet whole-pixel rounding.
  const plainEl = window.document.createElement('div');
  Object.defineProperty(plainEl, 'clientWidth', { value: 1000 });
  Object.defineProperty(plainEl, 'clientHeight', { value: 600 });
  window.document.body.appendChild(plainEl);
  const plain = L.map(plainEl, {
    zoomSnap: 0,
    fadeAnimation: false,
    zoomAnimation: false,
  }).setView([51.5, -0.12], 15);
  const plainSvg = L.svg().addTo(plain);
  const plainPoly = L.polyline(
    [
      [51.50123, -0.12345],
      [51.50234, -0.11987],
    ],
    {
      renderer: plainSvg,
    },
  ).addTo(plain);
  assert.ok(isWhole(plainPoly._rings[0][0]), 'rounded on non-smooth map');
});

test('canvas renderer redraws mid-zoom past threshold without reallocating, unless animatingZoom', () => {
  const origGetContext = window.HTMLCanvasElement.prototype.getContext;
  const noop = () => {};
  let setTransformCalls = 0;
  window.HTMLCanvasElement.prototype.getContext = () => ({
    save: noop,
    restore: noop,
    scale: noop,
    translate: noop,
    setTransform: () => {
      setTransformCalls++;
    },
    clearRect: noop,
    beginPath: noop,
    rect: noop,
    clip: noop,
    moveTo: noop,
    lineTo: noop,
    closePath: noop,
    stroke: noop,
    fill: noop,
    arc: noop,
    setLineDash: noop,
  });

  try {
    const { map, el } = makeMap();
    const canvas = L.canvas().addTo(map);
    L.polyline(
      [
        [51.5, -0.12],
        [51.502, -0.118],
      ],
      { renderer: canvas },
    ).addTo(map);
    const initialW = canvas._container.width;
    const initialH = canvas._container.height;
    let widthAssigns = 0;
    let wVal = initialW;
    Object.defineProperty(canvas._container, 'width', {
      get: () => wVal,
      set: (v) => {
        widthAssigns++;
        wVal = v;
      },
      configurable: true,
    });

    const zoom0 = map.getZoom();
    // Zoom > 0.35 levels in so mid-zoom redraw fires while still gliding.
    for (let i = 0; i < 6; i++) wheel(el, -100, 500, 300);
    let sawMidZoomRedraw = false;
    for (let i = 0; i < 40 && isWheelZooming(map); i++) {
      clock += 60;
      flushFrames(1);
      if (isWheelZooming(map) && canvas._zoom > zoom0) {
        sawMidZoomRedraw = true;
        break;
      }
    }
    assert.ok(sawMidZoomRedraw, 'canvas redrawn mid-zoom');
    assert.ok(setTransformCalls > 0, 'used setTransform instead of resize');
    assert.strictEqual(widthAssigns, 0, 'canvas backing store not reallocated');
    assert.strictEqual(canvas._container.height, initialH);
    const topLeft = () => L.DomUtil.getPosition(canvas._container);
    assert.deepStrictEqual(topLeft(), canvas._bounds.min, 'over its own part');

    // Must not mid-zoom redraw while Leaflet owns _animatingZoom.
    flushFrames();
    const settledZoom = canvas._zoom;
    map._animatingZoom = true;
    map._zoom = settledZoom + 1;
    canvas._onZoom();
    assert.strictEqual(
      canvas._zoom,
      settledZoom,
      'skipped when _animatingZoom',
    );
    map._animatingZoom = false;

    // A bigger map needs a bigger drawing.
    Object.defineProperty(el, 'clientWidth', { value: 1600 });
    map.invalidateSize();
    const size = canvas._bounds.getSize();
    assert.ok(size.x > 1600);
    assert.strictEqual(canvas._container.style.width, `${size.x}px`);
    assert.strictEqual(widthAssigns, 1);
    assert.deepStrictEqual(topLeft(), canvas._bounds.min);
  } finally {
    window.HTMLCanvasElement.prototype.getContext = origGetContext;
  }
});

test('interrupting flyTo mid-flight re-projects canvas layers instead of offsetting them', () => {
  const origGetContext = window.HTMLCanvasElement.prototype.getContext;
  const origDateNow = window.Date.now;
  let fakeNow = 50000;
  window.Date.now = () => fakeNow;
  window.HTMLCanvasElement.prototype.getContext = () => ({
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    arc() {},
    closePath() {},
    rect() {},
    clip() {},
    clearRect() {},
    setTransform() {},
    scale() {},
    translate() {},
    setLineDash() {},
  });

  try {
    const { map } = makeMap();
    const canvas = L.canvas().addTo(map);
    const pt = L.latLng(51.5565, -0.073);
    const poly = L.polyline([pt, L.latLng(51.5568, -0.0715)], {
      renderer: canvas,
    }).addTo(map);
    const dot = L.circleMarker(pt, { renderer: canvas }).addTo(map);

    map.setView([51.553, -0.075], 15.5, { animate: false });
    map.flyToBounds(
      [
        [51.5561, -0.0749],
        [51.5569, -0.071],
      ],
      { animate: true, duration: 0.45, maxZoom: 17 },
    );

    // Step a few frames into the flight so zoom and pixelOrigin have moved,
    // then interrupt flyTo via panTo (which calls _stop() without zoomend).
    for (let i = 0; i < 3; i++) {
      fakeNow += 16;
      flushFrames(1);
    }
    map.panTo(pt, { animate: false });

    const expected = exactLayerPoint(map, pt);
    const drawnPoly = poly._rings[0][0];
    assert.ok(
      Math.abs(drawnPoly.x - expected.x) < 1e-6 &&
        Math.abs(drawnPoly.y - expected.y) < 1e-6,
      `polyline drifted by (${drawnPoly.x - expected.x}, ${drawnPoly.y - expected.y}) px`,
    );
    assert.ok(
      Math.abs(dot._point.x - expected.x) < 1e-6 &&
        Math.abs(dot._point.y - expected.y) < 1e-6,
      `circleMarker drifted by (${dot._point.x - expected.x}, ${dot._point.y - expected.y}) px`,
    );

    // A normal pan at the same zoom & pixelOrigin should not re-project.
    let projectCalls = 0;
    const origProject = poly._project;
    poly._project = function () {
      projectCalls++;
      return origProject.call(this);
    };
    map.panBy([40, -20], { animate: false });
    assert.strictEqual(projectCalls, 0, 'normal pan skips redundant _project');
  } finally {
    window.HTMLCanvasElement.prototype.getContext = origGetContext;
    window.Date.now = origDateNow;
  }
});

test('a zoom says when it is about to stop, up to and with its zoomend', () => {
  const { map, el } = makeMap();
  const seen = [];
  map.on('zoom', () =>
    seen.push([map.getZoom(), isZoomSettling(map) ? 'settling' : 'busy']),
  );
  let atEnd = null;
  map.on('zoomend', () => {
    atEnd = isZoomSettling(map);
  });
  for (let i = 0; i < 3; i++) wheel(el, -100);
  flushFrames();

  const firstSettling = seen.findIndex(([, how]) => how === 'settling');
  assert.ok(firstSettling > 3, 'busy to begin with');
  assert.ok(
    seen.slice(firstSettling).every(([, how]) => how === 'settling'),
    'and settling from then on',
  );
  const left = map.getZoom() - seen[firstSettling][0];
  assert.ok(left > 0 && left < 0.1, `with ${left} left to go`);
  assert.strictEqual(atEnd, true);
  assert.ok(!isZoomSettling(map), 'over');

  map.setZoom(14, { animate: false });
  assert.strictEqual(atEnd, false, 'a jump does not settle');
});

test('a slow steady scroll does not count as settling all the way', () => {
  const { map, el } = makeMap();
  let last = map.getZoom();
  let furthest = 0;
  map.on('zoom', () => {
    if (!isZoomSettling(map)) last = map.getZoom();
    furthest = Math.max(furthest, map.getZoom() - last);
  });
  for (let i = 0; i < 200; i++) {
    wheel(el, -2); // never more than a hair left to go
    flushFrames(1);
  }
  flushFrames();
  assert.ok(map.getZoom() > 16, `came a long way: ${map.getZoom()}`);
  assert.ok(furthest < 0.18, `at most ${furthest} without a busy frame`);
});

test('enableSmoothWheelZoom is idempotent and clears stuck pointers on window blur', () => {
  const { map, el } = makeMap();
  const {
    enableSmoothWheelZoom,
    isUserMovingMap,
  } = require('../../src/map/smooth_wheel_zoom.mjs');
  enableSmoothWheelZoom(map); // second install is a no-op

  const pd = new window.Event('pointerdown', { bubbles: true });
  pd.pointerId = 7;
  el.dispatchEvent(pd);
  assert.strictEqual(isUserMovingMap(map), true);

  window.dispatchEvent(new window.Event('blur'));
  assert.strictEqual(isUserMovingMap(map), false);
});

test('wheel events inside a scrollable .leaflet-popup are not hijacked by zoom', () => {
  const { map, el } = makeMap();
  const popup = window.document.createElement('div');
  popup.className = 'leaflet-popup';
  popup.style.overflowY = 'auto';
  Object.defineProperty(popup, 'scrollHeight', { value: 300 });
  Object.defineProperty(popup, 'clientHeight', { value: 100 });
  el.appendChild(popup);
  const evt = new window.WheelEvent('wheel', {
    deltaY: -100,
    bubbles: true,
    cancelable: true,
  });
  popup.dispatchEvent(evt);
  assert.strictEqual(evt.defaultPrevented, false);
  assert.strictEqual(isWheelZooming(map), false);

  popup.style.overflowY = 'visible';
  const zoomEvt = new window.WheelEvent('wheel', {
    deltaY: -100,
    bubbles: true,
    cancelable: true,
  });
  popup.dispatchEvent(zoomEvt);
  assert.strictEqual(zoomEvt.defaultPrevented, true);
  assert.strictEqual(isWheelZooming(map), true);
});
