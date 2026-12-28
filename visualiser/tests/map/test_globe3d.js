/**
 * Unit tests for src/map/globe3d.mjs (the embedded 3D globe engine).
 *
 * GSRGlobeManager is a construct / render / destroy lifecycle that makes no
 * assumption it owns the page — index.html's 3D-surface panel is the only host
 * (see src/map/globe3d_view.mjs). These lock in:
 *   - the module-level helpers (seriesValue, SERIES_FIELD, BASEMAP_PROVIDERS),
 *   - `keyboardFlight: false` really suppresses the window key listeners,
 *   - destroy() removes every listener the constructor added and tears the viewer down,
 *   - renderData needs host-supplied drawPoints (this class never runs the GPS chain),
 *   - the wall colours from a bounded LUT and batches its geodesy,
 *   - WebGL context-loss recovery.
 *
 * Cesium is replaced by a small auto-stub; no real WebGL viewer is created.
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const APP_DIR = path.join(__dirname, '..', '..');
const GLOBE3D = path.join(APP_DIR, 'src', 'map', 'globe3d.mjs');

// ── A minimal Cesium stand-in ───────────────────────────────────────────────
// Any property access yields a callable/constructable stub; chained calls
// (Color.fromCssColorString(x).withAlpha(y)) just keep returning stubs.
function autoStub() {
  const fn = function () {
    return autoStub();
  };
  return new Proxy(fn, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'isDestroyed') return () => false;
      return autoStub();
    },
    apply() {
      return autoStub();
    },
    construct() {
      return autoStub();
    },
  });
}

/** Fresh window/document spies + Cesium stub for one manager instance. */
function freshEnv() {
  const listeners = [];
  const rafQueue = [];
  global.window = {
    addEventListener: (type, fn) => listeners.push({ type, fn }),
    removeEventListener: (type, fn) => {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i !== -1) listeners.splice(i, 1);
    },
    // deterministic rAF — the test drives frames via flushRaf()
    requestAnimationFrame: (fn) => {
      rafQueue.push(fn);
      return rafQueue.length;
    },
    cancelAnimationFrame: (id) => {
      if (id) rafQueue[id - 1] = null;
    },
  };
  global.window.__flushRaf = () => {
    const q = rafQueue.splice(0);
    q.forEach((fn) => {
      fn?.();
    });
  };
  global.document = {
    activeElement: null,
    createElement: () => autoStub(),
    body: { appendChild() {}, removeChild() {} },
  };

  const scene = autoStub();
  scene.globe = autoStub();
  const viewer = {
    destroyed: false,
    isDestroyed() {
      return this.destroyed;
    },
    destroy() {
      this.destroyed = true;
    },
    scene,
    camera: autoStub(),
    clock: { onTick: { addEventListener: () => () => {} } },
    entities: {
      add: () => ({}),
      remove: () => {},
      suspendEvents() {},
      resumeEvents() {},
    },
    imageryLayers: { removeAll() {}, addImageryProvider() {} },
  };
  const Cesium = autoStub();
  Cesium.Math = {
    toRadians: (deg) => (deg * Math.PI) / 180,
    toDegrees: (rad) => (rad * 180) / Math.PI,
  };
  Cesium.Viewer = function () {
    return viewer;
  };
  Cesium.Ion = { defaultAccessToken: '' };
  global.Cesium = Cesium;

  return { listeners, viewer };
}

function loadFresh() {
  return require(GLOBE3D);
}

test('seriesValue unwraps {val} objects, passes numbers, zeroes the rest', () => {
  freshEnv();
  const { seriesValue } = loadFresh();
  assert.strictEqual(seriesValue({ time: 1, val: 3.5 }), 3.5);
  assert.strictEqual(seriesValue(7), 7);
  assert.strictEqual(seriesValue(null), 0);
  assert.strictEqual(seriesValue(undefined), 0);
  assert.strictEqual(seriesValue({}), 0);
});

test('_getMetricSeries: derived field, then raw-GSR fallback', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c');
  const analyzer = withJoin({
    phasic: [{ val: 1 }, { val: 2 }, { val: 3 }],
    raw: [{ gsr: 10 }, { gsr: 20 }],
  });
  assert.deepStrictEqual(mgr._getMetricSeries(analyzer, 'phasic'), [1, 2, 3]);
  assert.deepStrictEqual(mgr._getMetricSeries(analyzer, 'gsr'), [10, 20]);
  assert.deepStrictEqual(mgr._getMetricSeries({ raw: [] }, 'phasic'), []);
  mgr.destroy();
});

test('keyboardFlight: false adds no window key listeners; true (default) does', () => {
  {
    const { listeners } = freshEnv();
    const { GSRGlobeManager } = loadFresh();
    const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
    assert.deepStrictEqual(
      listeners.filter((l) => l.type.startsWith('key')),
      [],
    );
    mgr.destroy();
  }
  {
    const { listeners } = freshEnv();
    const { GSRGlobeManager } = loadFresh();
    const mgr = new GSRGlobeManager('c');
    const keys = listeners.filter(
      (l) => l.type === 'keydown' || l.type === 'keyup',
    );
    assert.strictEqual(keys.length, 2, 'keydown + keyup bound by default');
    mgr.destroy();
  }
});

test('destroy() removes the window listeners and tears the viewer down', () => {
  const { listeners, viewer } = freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c');
  assert.ok(listeners.some((l) => l.type === 'keydown'));

  mgr.destroy();
  assert.deepStrictEqual(
    listeners.filter((l) => l.type.startsWith('key')),
    [],
  );
  assert.strictEqual(viewer.destroyed, true);
  assert.strictEqual(mgr.viewer, null);
  mgr.destroy(); // idempotent
});

test('requestRenderMode: default off (continuous); opt-in on for an embedded host', () => {
  freshEnv();
  let seen = null;
  const origViewer = global.Cesium.Viewer;
  global.Cesium.Viewer = function (id, o) {
    seen = o;
    return origViewer(id, o);
  };
  const { GSRGlobeManager } = loadFresh();

  const a = new GSRGlobeManager('c', { keyboardFlight: false });
  assert.strictEqual(
    seen.requestRenderMode,
    false,
    'standalone default: continuous render',
  );
  a.destroy();

  seen = null;
  const b = new GSRGlobeManager('c', {
    keyboardFlight: false,
    requestRenderMode: true,
  });
  assert.strictEqual(
    seen.requestRenderMode,
    true,
    'embedded host: render on demand',
  );
  assert.strictEqual(seen.maximumRenderTimeChange, Infinity);
  b.destroy();
});

test('render-on-demand host: _wakeRenderLoop bursts continuous, then retires to on-demand', async () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', {
    keyboardFlight: false,
    requestRenderMode: true,
    idleRenderMs: 20,
  });
  const scene = mgr.viewer.scene;
  scene.requestRenderMode = true;

  mgr._wakeRenderLoop();
  assert.strictEqual(
    scene.requestRenderMode,
    false,
    'interaction drops the scene to continuous rendering',
  );

  await new Promise((r) => setTimeout(r, 45));
  assert.strictEqual(
    scene.requestRenderMode,
    true,
    'idle timer hands the scene back to render-on-demand',
  );
  assert.strictEqual(mgr._idleRenderTimer, null);
  mgr.destroy();
});

test('_wakeRenderLoop is inert for a continuous host and while an orbit / replay holds the loop', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();

  const cont = new GSRGlobeManager('c', { keyboardFlight: false }); // requestRenderMode off
  cont.viewer.scene.requestRenderMode = true;
  cont._wakeRenderLoop();
  assert.strictEqual(
    cont.viewer.scene.requestRenderMode,
    true,
    'continuous host: bridge never touches requestRenderMode',
  );
  cont.destroy();

  const emb = new GSRGlobeManager('c', {
    keyboardFlight: false,
    requestRenderMode: true,
  });
  emb._renderHeld = true; // as _holdContinuousRender() leaves it
  emb.viewer.scene.requestRenderMode = true;
  emb._wakeRenderLoop();
  assert.strictEqual(
    emb.viewer.scene.requestRenderMode,
    true,
    'no burst while the render loop is held',
  );
  emb.destroy();
});

test('destroy() cancels a pending idle-retire timer', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', {
    keyboardFlight: false,
    requestRenderMode: true,
  });
  mgr._wakeRenderLoop();
  assert.notStrictEqual(
    mgr._idleRenderTimer,
    null,
    'timer armed by the interaction',
  );
  mgr.destroy();
  assert.strictEqual(mgr._idleRenderTimer, null, 'timer cleared on teardown');
});

// ── HiDPI render resolution ─────────────────────────────────────────────────

test('viewer renders at devicePixelRatio x a constant resolutionScale (1.0 on 1x, 1.2 on HiDPI)', () => {
  // 1x LCD display: 1.0 avoids fractional browser downsampling of WebGL text.
  {
    const { viewer } = freshEnv();
    global.window.devicePixelRatio = 1;
    const { GSRGlobeManager } = loadFresh();
    const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

    assert.strictEqual(
      viewer.useBrowserRecommendedResolution,
      false,
      'honours devicePixelRatio',
    );
    assert.strictEqual(
      viewer.resolutionScale,
      1.0,
      '1:1 pixel alignment on 1x',
    );
    assert.strictEqual(mgr._orbitResolutionScale, 1.0, '1:1 orbit scale on 1x');
    mgr.destroy();
  }

  // HiDPI / Retina display: keeps 1.2 default supersampling and 0.85 orbit scale.
  {
    const { viewer } = freshEnv();
    global.window.devicePixelRatio = 2;
    const { GSRGlobeManager } = loadFresh();
    const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

    assert.strictEqual(
      viewer.useBrowserRecommendedResolution,
      false,
      'honours devicePixelRatio',
    );
    assert.strictEqual(
      viewer.resolutionScale,
      1.2,
      'default supersample factor on HiDPI',
    );
    assert.strictEqual(mgr._orbitResolutionScale, 0.85, 'orbit scale on HiDPI');
    mgr.destroy();
  }
});

test('globe.tileCacheSize defaults to 500 with preloadSiblings enabled, and accepts custom option', () => {
  {
    const { viewer } = freshEnv();
    const { GSRGlobeManager } = loadFresh();
    const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

    assert.strictEqual(mgr.tileCacheSize, 500, 'default tileCacheSize is 500');
    assert.strictEqual(
      viewer.scene.globe.tileCacheSize,
      500,
      'assigned to Cesium globe',
    );
    assert.strictEqual(
      viewer.scene.globe.preloadSiblings,
      true,
      'preloadSiblings is enabled',
    );
    mgr.destroy();
  }
  {
    const { viewer } = freshEnv();
    const { GSRGlobeManager } = loadFresh();
    const mgr = new GSRGlobeManager('c', {
      keyboardFlight: false,
      tileCacheSize: 350,
    });

    assert.strictEqual(mgr.tileCacheSize, 350, 'custom tileCacheSize honored');
    assert.strictEqual(
      viewer.scene.globe.tileCacheSize,
      350,
      'custom value assigned to Cesium globe',
    );
    mgr.destroy();
  }
});

test('resolutionScale option overrides the default', () => {
  const { viewer } = freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', {
    keyboardFlight: false,
    resolutionScale: 1,
  });

  assert.strictEqual(viewer.resolutionScale, 1);
  mgr.destroy();
});

test('360° orbit lowers render resolution for its duration, restores the normal scale on stop', () => {
  const { viewer } = freshEnv();
  // startOrbit does a little geodesy — shim just the bits the auto-stub can't
  // coerce to a number, leave the rest as stubs.
  viewer.camera = { heading: 0, lookAt() {}, lookAtTransform() {} };
  global.Cesium.Cartesian3 = { distance: () => 1000 };
  global.Cesium.Math = { toRadians: (d) => (d * Math.PI) / 180 };
  global.Cesium.HeadingPitchRange = function () {};

  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', {
    keyboardFlight: false,
    resolutionScale: 1.2,
    orbitResolutionScale: 0.8,
  });
  mgr.currentDrawPoints = [
    { lon: 0, lat: 0, time: 0, origIdx: 0 },
    { lon: 0.01, lat: 0.01, time: 1, origIdx: 1 },
  ];
  global.Cesium.Matrix4 = { IDENTITY: 'free' };
  let camera = 'held on the walk';
  viewer.camera.lookAtTransform = (m) => {
    camera = m;
  };
  assert.strictEqual(viewer.resolutionScale, 1.2);

  mgr.startOrbit();
  assert.strictEqual(mgr._isOrbiting, true);
  assert.strictEqual(
    viewer.resolutionScale,
    0.8,
    'orbit runs at the lower scale',
  );

  mgr.stopOrbit();
  assert.strictEqual(mgr._isOrbiting, false);
  assert.strictEqual(
    viewer.resolutionScale,
    1.2,
    'normal scale restored on stop',
  );
  assert.strictEqual(camera, 'free', 'the camera can be moved by hand again');
  mgr.destroy();
});

test('setAutoCameraSpeed scales the 360° orbit rotation rate per tick', () => {
  const { viewer } = freshEnv();
  viewer.camera = { heading: 0, lookAt() {}, lookAtTransform() {} };
  global.Cesium.Cartesian3 = { distance: () => 1000 };
  global.Cesium.Math = { toRadians: (d) => (d * Math.PI) / 180 };
  // Spy on HeadingPitchRange to read each tick's resulting heading — orbitStep
  // holds `heading` as a local closure variable, so this is the only way to
  // observe the per-tick increment from outside.
  const hprCalls = [];
  global.Cesium.HeadingPitchRange = function (heading) {
    hprCalls.push(heading);
  };

  let tick = null;
  viewer.clock = {
    onTick: {
      addEventListener: (cb) => {
        tick = cb;
        return () => {};
      },
    },
  };

  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.currentDrawPoints = [
    { lon: 0, lat: 0, time: 0, origIdx: 0 },
    { lon: 0.01, lat: 0.01, time: 1, origIdx: 1 },
  ];

  mgr.startOrbit();
  assert.strictEqual(typeof tick, 'function', 'orbit tick captured');

  tick();
  tick();
  assert.strictEqual(hprCalls.length, 2);
  const defaultStep = hprCalls[1] - hprCalls[0];
  assert.ok(
    Math.abs(defaultStep - 0.003) < 1e-9,
    `default per-tick heading step is 0.003 rad (got ${defaultStep})`,
  );

  mgr.setAutoCameraSpeed(2.0); // Up-arrow shortcut's effect, live mid-orbit
  tick();
  const fastStep = hprCalls[2] - hprCalls[1];
  assert.ok(
    Math.abs(fastStep - 0.006) < 1e-9,
    `2x speed doubles the per-tick heading step (got ${fastStep})`,
  );

  mgr.stopOrbit();
  mgr.destroy();
});

test('renderData needs host-supplied drawPoints — it never runs a GPS chain', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c');

  let wallCalls = 0;
  mgr._render3DWallAndPath = () => {
    wallCalls++;
  };
  mgr.flyToTrack = () => {};

  // no drawPoints -> warn + bail, nothing drawn
  let warned = 0;
  mgr._notifyWarn = () => {
    warned++;
  };
  mgr.renderData({ raw: [{}, {}], peaks: [] }, {}, {});
  assert.strictEqual(wallCalls, 0, 'nothing rendered without host drawPoints');
  assert.strictEqual(warned, 1);

  // host drawPoints -> used verbatim
  const drawPoints = [
    { lat: 51.5, lon: -0.1, time: 0, origIdx: 0 },
    { lat: 51.6, lon: -0.2, time: 1, origIdx: 1 },
  ];
  mgr.renderData({ raw: [{}, {}], peaks: [] }, {}, { drawPoints });
  assert.strictEqual(wallCalls, 1);
  assert.strictEqual(mgr.currentDrawPoints, drawPoints);
  mgr.destroy();
});

test('renderData({ isPreview: true }) suppresses the fly-to', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c');
  mgr._render3DWallAndPath = () => {};
  let flew = 0;
  mgr.flyToTrack = () => {
    flew++;
  };
  const drawPoints = [
    { lat: 0, lon: 0, time: 0, origIdx: 0 },
    { lat: 1, lon: 1, time: 1, origIdx: 1 },
  ];
  mgr.renderData(
    { raw: [{}, {}], peaks: [] },
    {},
    { drawPoints, isPreview: true },
  );
  assert.strictEqual(flew, 0, 'isPreview suppressed the fly-to');
  mgr.renderData({ raw: [{}, {}], peaks: [] }, {}, { drawPoints });
  assert.strictEqual(flew, 1, 'a normal render flies to the track');
  mgr.destroy();
});

// ── Embedded-host contract (index.html is the host) ───────────────────────
// 2D is the source of truth: colour metric + range come from the host, height
// is a separate arousal series so a non-magnitude colour metric still extrudes.

const { MapColors: REAL_MAP_COLORS } = require('../../src/map/map_colors.mjs');
const { withJoin } = require('../support/join_for_stand_in.js');

/**
 * Install Cesium/MapColors capture around the REAL _render3DWallAndPath.
 * Returns:
 *   seg       — one entry per WallGeometry instance built
 *               { maxHeights, minHeights, nPos, color }
 *   cssParses — every string passed to Cesium.Color.fromCssColorString (the
 *               wall's colour LUT — should be ≤ 30, and 0 on a same-range redraw)
 * The real MapColors is used so getColorLut() works.
 */
function installWallCapture() {
  const seg = [];
  const cssParses = [];
  global.Cesium.WallGeometry = function (opts) {
    this._opts = opts;
    return this;
  };
  global.Cesium.GeometryInstance = function (opts) {
    const g = opts.geometry._opts;
    seg.push({
      maxHeights: g.maximumHeights,
      minHeights: g.minimumHeights,
      nPos: g.positions.length,
      color: opts.attributes.color,
    });
    return opts;
  };
  global.Cesium.ColorGeometryInstanceAttribute = { fromColor: (c) => c };
  global.Cesium.Color = {
    fromCssColorString: (s) => {
      cssParses.push(s);
      return { _css: s, withAlpha: () => ({ _css: s }) };
    },
    WHITE: { withAlpha: () => ({}) },
  };
  global.MapColors = REAL_MAP_COLORS;
  return { seg, cssParses };
}

test('SERIES_FIELD carries em_fog (2D chief can colour by it)', () => {
  freshEnv();
  const { SERIES_FIELD } = loadFresh();
  assert.strictEqual(SERIES_FIELD.em_fog, 'em_fog');
});

test('renderData({ colorMetric, colorRange }) drives colour from the host, not a local scan', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.flyToTrack = () => {};

  const analyzer = withJoin({
    raw: [{}, {}],
    peaks: [],
    em_fog: [{ val: 10 }, { val: 90 }],
    phasic: [{ val: 0.2 }, { val: 0.8 }],
  });
  const drawPoints = [
    { lat: 0, lon: 0, time: 0, origIdx: 0 },
    { lat: 0.001, lon: 0.001, time: 1, origIdx: 1 },
  ];

  const { seg, cssParses } = installWallCapture();
  mgr.renderData(
    analyzer,
    {},
    { drawPoints, colorMetric: 'em_fog', colorRange: { min: 0, max: 100 } },
  );

  assert.strictEqual(mgr.activeColoringMetric, 'em_fog', 'host metric adopted');
  assert.deepStrictEqual(mgr.externalColorRange, { min: 0, max: 100 });
  assert.ok(seg.length > 0, 'a wall segment was built');
  // colour LUT keyed by the HOST range (0..100), not the drawn points (10..90)
  assert.strictEqual(
    mgr._trackWall._cesiumColorLutKey,
    'em_fog|0.0000|100.0000|undefined',
  );
  assert.ok(
    cssParses.length > 0 && cssParses.length <= 30,
    `bounded colour LUT (${cssParses.length})`,
  );
  mgr.destroy();
});

test("the wall is coloured on the host's colour scale, and setColoringMetric swaps it", () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.flyToTrack = () => {};
  const analyzer = withJoin({
    raw: [{}, {}],
    peaks: [],
    phasic: [{ val: 1 }, { val: 1 }],
  });
  const drawPoints = [
    { lat: 0, lon: 0, time: 0, origIdx: 0 },
    { lat: 0.001, lon: 0.001, time: 1, origIdx: 1 },
  ];
  const bucketsAsked = [];
  const wall = mgr._trackWall;
  const decimate = wall.decimate.bind(wall);
  wall.decimate = (pts, series, heightAt, bucketOf, minVal) => {
    bucketsAsked.push(bucketOf(1));
    return decimate(pts, series, heightAt, bucketOf, minVal);
  };
  const range = (scale) => ({ min: 0, max: 10, scale });

  mgr.renderData(
    analyzer,
    {},
    { drawPoints, colorMetric: 'phasic', colorRange: range(null) },
  );
  mgr.setColoringMetric('phasic', range({ ratio: () => 0.5 }));
  mgr.setColoringMetric('phasic', range({ ratio: () => 1 }));
  // 1 on an even 0-10 scale is colour 3 of 30; then half way; then the last.
  assert.deepStrictEqual(bucketsAsked, [3, 15, 29]);

  const { cssParses } = installWallCapture();
  mgr.setColoringMetric('phasic', { ...range(null), gradient: 'blueRed' });
  assert.deepStrictEqual(
    cssParses,
    REAL_MAP_COLORS.getColorLut('phasic', 0, 10, 'blueRed'),
    'the wall takes the gradient too',
  );
  mgr.destroy();
});

test('_getMetricSeries resolves OSM/Satellite/hdop metrics to their raw field, not GSR', () => {
  freshEnv();
  global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const analyzer = withJoin({
    raw: [
      { gsr: 99, osm_green_pct_50m: 10, hdop: 1.2, ndvi: 0.4 },
      { gsr: 99, osm_green_pct_50m: 90, hdop: 3.4, ndvi: 0.8 },
    ],
  });

  assert.deepStrictEqual(mgr._getMetricSeries(analyzer, 'greenPct'), [10, 90]);
  assert.deepStrictEqual(
    mgr._getMetricSeries(analyzer, 'hdopQuality'),
    [1.2, 3.4],
  );
  assert.deepStrictEqual(mgr._getMetricSeries(analyzer, 'ndvi'), [0.4, 0.8]);
  assert.deepStrictEqual(mgr._getMetricSeries(analyzer, 'gsr'), [99, 99]);
  // Absent / NaN enrichment columns -> null ("no data"), so the wall renderer's
  // `?? minVal` fallback and its min/max scan both treat them consistently.
  assert.deepStrictEqual(mgr._getMetricSeries(analyzer, 'distWater'), [
    null,
    null,
  ]);

  mgr.destroy();
  delete global.GSR_CONST;
});

test('renderData colours the wall by an OSM environmental metric, not raw GSR', () => {
  freshEnv();
  global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.flyToTrack = () => {};

  // gsr is constant (99) while greenPct spans 10..90 — if the wall fell back to
  // raw GSR it would land in the top bucket instead of the middle.
  const analyzer = withJoin({
    raw: [
      { gsr: 99, osm_green_pct_50m: 10 },
      { gsr: 99, osm_green_pct_50m: 90 },
    ],
    peaks: [],
    phasic: [{ val: 1 }, { val: 5 }],
  });
  const drawPoints = [
    { lat: 0, lon: 0, time: 0, origIdx: 0 },
    { lat: 0.001, lon: 0.001, time: 1, origIdx: 1 },
  ];

  const { seg, cssParses } = installWallCapture();
  mgr.renderData(
    analyzer,
    {},
    { drawPoints, colorMetric: 'greenPct', colorRange: { min: 0, max: 100 } },
  );

  assert.strictEqual(
    mgr._trackWall._cesiumColorLutKey,
    'greenPct|0.0000|100.0000|undefined',
    'LUT keyed to greenPct + host range',
  );
  assert.ok(
    cssParses.length > 0 && cssParses.length <= 30,
    `bounded colour LUT (${cssParses.length})`,
  );
  assert.strictEqual(seg.length, 1, 'one wall segment for the two points');

  // greenPct 10..90 averages to 50 → bucket 15 of 30; raw-GSR fallback would
  // average 99 → bucket 29. Assert the wall picked the greenPct bucket.
  const greenPctLut = REAL_MAP_COLORS.getColorLut('greenPct', 0, 100);
  assert.strictEqual(
    seg[0].color._css,
    greenPctLut[15],
    'wall colour is the greenPct bucket for the 10..90 data, not the GSR fallback',
  );

  mgr.destroy();
  delete global.GSR_CONST;
});

test('renderData colours the wall by inPark categories (binary OSM metric)', () => {
  freshEnv();
  global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.flyToTrack = () => {};

  const analyzer = withJoin({
    raw: [{ osm_in_park: 0 }, { osm_in_park: 1 }],
    peaks: [],
    phasic: [{ val: 1 }, { val: 5 }],
  });
  const drawPoints = [
    { lat: 0, lon: 0, time: 0, origIdx: 0 },
    { lat: 0.001, lon: 0.001, time: 1, origIdx: 1 },
  ];

  const { seg } = installWallCapture();
  mgr.renderData(
    analyzer,
    {},
    { drawPoints, colorMetric: 'inPark', colorRange: { min: 0, max: 1 } },
  );

  assert.strictEqual(seg.length, 1);
  // inPark 0 → grey, 1 → green; the segment's leading category (0) wins.
  assert.strictEqual(
    seg[0].color._css,
    '#666666',
    'inPark=0 segment renders grey, not a GSR colour',
  );

  mgr.destroy();
  delete global.GSR_CONST;
});

/** The wall built for one point a second, as [colour, points, tallest] pieces. */
function wallPieces(metric, analyzer, opts = {}) {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false, ...opts });
  mgr.flyToTrack = () => {};
  const { seg } = installWallCapture();
  mgr.renderData(
    withJoin({ peaks: [], ...analyzer }),
    {},
    {
      drawPoints: analyzer.raw.map((_, i) => ({
        lat: 0,
        lon: i * 1e-5,
        time: i,
        origIdx: i,
      })),
      colorMetric: metric,
      colorRange: { min: 0, max: 10 },
    },
  );
  mgr.destroy();
  return seg.map((s) => [s.color._css, s.nPos, Math.max(...s.maxHeights)]);
}
const GREY = REAL_MAP_COLORS.NO_READING;

test('the wall is grey and flat where the cuffs were off, and only there', () => {
  // Off for readings 3 to 6, which hold a spike that never happened.
  const vals = [1, 1, 1, 9, 9, 9, 9, 1, 1, 1];
  const analyzer = () => ({
    raw: vals.map((_, i) => ({ time: i })),
    phasic: vals.map((val) => ({ val })),
    gsrConnectedMask: Uint8Array.from([1, 1, 1, 0, 0, 0, 0, 1, 1, 1]),
  });
  const first = REAL_MAP_COLORS.getColorLut('phasic', 0, 10)[3];
  assert.deepStrictEqual(wallPieces('phasic', analyzer()), [
    [first, 3, 10], // 2 m base + 1 µS at 8 m each
    [GREY, 5, 10], // starts on the last real reading, flat from the next
    [first, 4, 10],
  ]);
  // Another colouring keeps its own colours there; the height is still a body
  // reading, so it is flat.
  const env = analyzer();
  env.raw = env.raw.map((d) => ({ ...d, hdop: 1 }));
  const [piece, ...rest] = wallPieces('hdopQuality', env);
  assert.deepStrictEqual(rest, []);
  assert.notStrictEqual(piece[0], GREY);
  assert.strictEqual(piece[2], 10, 'the 9 µS spike is not drawn');
});

test('the wall is grey where the GPS or motion sensor sent nothing, and keeps its height', () => {
  const raw = [1, 1, 99.9, 100, 1, 1].map((hdop, i) => ({ time: i, hdop }));
  const phasic = raw.map(() => ({ val: 2 }));
  const colours = (pieces) => pieces.map((p) => p[0] === GREY);
  const gps = wallPieces('hdopQuality', { raw, phasic });
  assert.deepStrictEqual(colours(gps), [false, true, false]);
  assert.strictEqual(gps[1][2], 18);

  const noHdop = raw.map(({ time }) => ({ time, hdop: NaN }));
  assert.deepStrictEqual(
    colours(wallPieces('hdopQuality', { raw: noHdop, phasic })),
    [true],
    'a walk without the column is all grey, not all "best"',
  );
  const motionEffort = [5, 5, NaN, NaN, 5, 5].map((val) => ({ val }));
  assert.deepStrictEqual(
    colours(wallPieces('motionEffort', { raw, phasic, motionEffort })),
    [false, true, false],
  );
});

test('Rise Speed: resting stretches are left out of the wall, cuffs-off ones are grey', () => {
  const raw = Array.from({ length: 6 }, (_, i) => ({ time: i }));
  const pieces = wallPieces('responseDynamics', {
    raw,
    phasic: raw.map(() => ({ val: 1 })),
    responseDynamics: raw.map(() => ({ val: 0 })),
    gsrConnectedMask: Uint8Array.from([1, 1, 0, 0, 1, 1]),
  });
  assert.deepStrictEqual(
    pieces.map((p) => p.slice(0, 2)),
    [[GREY, 3]],
  );
});

test('thinning a long wall keeps its grey stretches', () => {
  const n = 1000;
  const off = (i) => i >= 400 && i < 440;
  const raw = Array.from({ length: n }, (_, i) => ({ time: i }));
  const pieces = wallPieces(
    'phasic',
    {
      raw,
      phasic: raw.map(() => ({ val: 0 })),
      gsrConnectedMask: Uint8Array.from(raw, (_, i) => (off(i) ? 0 : 1)),
    },
    { wallMaxSegments: 200 },
  );
  assert.deepStrictEqual(
    pieces.map((p) => p[0] === GREY),
    [false, true, false],
  );
});

test('the wall colour LUT is bounded (≤30) and reused across a same-range redraw', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.flyToTrack = () => {};

  // 400 points sweeping the whole phasic range — a per-segment colour build
  // would parse ~400 CSS strings; the LUT parses ≤ 30.
  const n = 400;
  const phasic = [];
  const drawPoints = [];
  for (let i = 0; i < n; i++) {
    phasic.push({ val: Math.sin(i / 25) });
    drawPoints.push({ lat: i * 1e-4, lon: i * 1e-4, time: i, origIdx: i });
  }
  const analyzer = withJoin({ raw: new Array(n).fill({}), peaks: [], phasic });

  const { seg, cssParses } = installWallCapture();
  mgr.renderData(analyzer, {}, { drawPoints, colorMetric: 'phasic' });
  assert.ok(
    cssParses.length <= 30,
    `LUT bounded: ${cssParses.length} parses for ${n - 1} segments`,
  );
  assert.ok(
    seg.length < n / 2,
    `same-bucket runs merged: ${seg.length} instances for ${n - 1} segments`,
  );
  const afterFirst = cssParses.length;

  // a redraw at the same metric+range must not re-parse anything
  mgr._render3DWallAndPath(analyzer, drawPoints);
  assert.strictEqual(
    cssParses.length,
    afterFirst,
    'colour LUT reused, no re-parse on redraw',
  );
  mgr.destroy();
});

test('_decimateForWall thins a big track, keeps endpoints / peaks / gap edges, no synthetic gaps', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', {
    keyboardFlight: false,
    wallMaxSegments: 1000,
  });

  const n = 8000;
  const colorSeries = new Array(n);
  const drawPoints = [];
  for (let i = 0; i < n; i++) {
    // mostly a straight, flat, single-colour run (should thin hard)…
    let t = i * 0.1;
    if (i >= 4000 && i < 4200) t += 40; // …with a 40 s GPS drop-out at i≈4000
    colorSeries[i] = i > 6000 ? Math.sin(i / 3) : 0.5; // busy tail — keep density
    drawPoints.push({
      lat: 51.5 + i * 1e-6,
      lon: -0.1 + i * 2e-6,
      time: t,
      origIdx: i,
      isRfPeak: i === 1234 || i === 7777,
    });
  }
  const heightAt = () => 2;
  const bucketOf = (v) =>
    Math.max(0, Math.min(29, Math.floor(((v - -1) / 2) * 30)));

  const out = mgr._decimateForWall(
    drawPoints,
    colorSeries,
    heightAt,
    bucketOf,
    -1,
  );

  assert.ok(out.length < n / 4, `thinned hard: ${out.length} of ${n}`);
  assert.ok(out.length <= 1000 * 3, `stays near the budget: ${out.length}`);
  assert.strictEqual(out[0], drawPoints[0], 'first point kept');
  assert.strictEqual(out[out.length - 1], drawPoints[n - 1], 'last point kept');
  assert.ok(
    out.includes(drawPoints[1234]) && out.includes(drawPoints[7777]),
    'RF peaks kept',
  );

  // no pair of kept points is > 15 s apart unless it straddles the real drop-out
  let straddle = 0;
  for (let i = 1; i < out.length; i++) {
    const dt = out[i].time - out[i - 1].time;
    if (dt > 15) {
      straddle++;
      assert.ok(
        out[i - 1].origIdx < 4200 && out[i].origIdx >= 4000,
        `gap only at the real drop-out (${out[i - 1].origIdx}→${out[i].origIdx})`,
      );
    }
  }
  assert.strictEqual(straddle, 1, 'exactly one >15 s hop — the real drop-out');

  // the busy tail keeps far more density than the flat body
  const inRange = (lo, hi) =>
    out.filter((p) => p.origIdx >= lo && p.origIdx < hi).length;
  assert.ok(
    inRange(6000, 8000) > inRange(1000, 3000),
    'busy tail kept denser than the flat body',
  );

  // below budget: identity (no-op)
  const small = drawPoints.slice(0, 500);
  assert.strictEqual(
    mgr._decimateForWall(small, colorSeries, heightAt, bucketOf, -1),
    small,
  );
  mgr.destroy();
});

test('wall height uses the arousal heightMetric even when colour is a non-magnitude metric', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', {
    keyboardFlight: false,
    heightMetric: 'phasic',
  });

  const analyzer = withJoin({
    raw: [{}, {}],
    em_fog: [{ val: 0 }, { val: 0 }], // colour series — flat
    phasic: [{ val: 1 }, { val: 5 }], // height series — varies
  });
  const drawPoints = [
    { lat: 0, lon: 0, time: 0, origIdx: 0 },
    { lat: 0.001, lon: 0.001, time: 1, origIdx: 1 },
  ];
  mgr.activeColoringMetric = 'em_fog';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;
  mgr.flyToTrack = () => {};

  const { seg } = installWallCapture();
  mgr.renderData(analyzer, {}, { drawPoints, colorMetric: 'em_fog' });
  assert.strictEqual(seg.length, 1);
  // h = baseHeight + phasic * extrusionScale  ->  [2 + 1*10, 2 + 5*10]
  assert.deepStrictEqual(seg[0].maxHeights, [12, 52]);
  mgr.destroy();
});

test('wall height follows EDASymp itself (smooth spectral series, not the spiky phasic fallback)', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', {
    keyboardFlight: false,
    heightMetric: 'phasic',
  });

  const analyzer = withJoin({
    raw: [{}, {}],
    edasymp: [{ val: 0.02 }, { val: 0.08 }], // colour AND height series
    phasic: [{ val: 1 }, { val: 5 }], // would make a jagged wall if used
  });
  const drawPoints = [
    { lat: 0, lon: 0, time: 0, origIdx: 0 },
    { lat: 0.001, lon: 0.001, time: 1, origIdx: 1 },
  ];
  mgr.activeColoringMetric = 'edasymp';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;
  mgr.flyToTrack = () => {};

  const { seg } = installWallCapture();
  mgr.renderData(analyzer, {}, { drawPoints, colorMetric: 'edasymp' });
  assert.strictEqual(seg.length, 1);
  // h = baseHeight + edasymp * extrusionScale  ->  [2 + 0.02*10, 2 + 0.08*10]
  // NOT the phasic fallback ([12, 52]) — EDASymp must not look like SCR spikes.
  assert.deepStrictEqual(seg[0].maxHeights, [2.2, 2.8]);
  mgr.destroy();
});

// ── Peak click (3D counterpart of a 2D peak-marker click) ─────────────────

test('a LEFT_CLICK on a peak marker reports its analyzer.peaks index to onPeakClick', () => {
  freshEnv();

  // Capture the canvas handler's actions so the test can fire a click.
  let handler = null;
  global.Cesium.ScreenSpaceEventHandler = function () {
    handler = {
      actions: {},
      destroyed: false,
      setInputAction(fn, type) {
        this.actions[type] = fn;
      },
      removeInputAction(type) {
        delete this.actions[type];
      },
      isDestroyed() {
        return this.destroyed;
      },
      destroy() {
        this.destroyed = true;
      },
    };
    return handler;
  };
  global.Cesium.ScreenSpaceEventType = {
    LEFT_CLICK: 'LEFT_CLICK',
    LEFT_DOUBLE_CLICK: 'LEFT_DOUBLE_CLICK',
  };

  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  // scene.pick returns whatever we stashed for the next click
  let pickResult = null;
  mgr.viewer.scene.pick = () => pickResult;

  const got = [];
  mgr.onPeakClick((idx, pos) => got.push([idx, pos]));

  const click = handler.actions.LEFT_CLICK;
  assert.strictEqual(typeof click, 'function', 'LEFT_CLICK handler is bound');

  pickResult = { id: { _biomapPeakIndex: 4 } };
  click({ position: { x: 120, y: 55 } });
  pickResult = { id: {} }; // a non-peak entity
  click({ position: { x: 0, y: 0 } });
  pickResult = undefined; // empty space
  click({ position: { x: 0, y: 0 } });

  assert.deepStrictEqual(
    got,
    [[4, { x: 120, y: 55 }]],
    'only the peak click reported — analyzer.peaks index + canvas position',
  );

  mgr.destroy();
  assert.strictEqual(
    handler.destroyed,
    true,
    'canvas handler torn down with the manager',
  );
});

// ── Panel-header layer parity with the 2D map (hotspots / labels) ──────────

/** A 2-point analysed track with peaks/hotspots at known coords. */
function parityTrack() {
  const peaks = [
    { index: 0, label: 'Church', qualityScore: 0.9, amplitude: 1 },
    { index: 1, label: '', qualityScore: 0.9, amplitude: 2 },
  ];
  const analyzer = withJoin({
    raw: [{}, {}],
    phasic: [{ val: 0.2 }, { val: 0.8 }],
    peaks,
    memorableEvents: [peaks[1]], // a hotspot IS a peak (same object, as in analyzer.mjs)
    getCoordinates: (i) => ({ lat: i * 0.001, lon: i * 0.001 }),
  });
  const drawPoints = [
    { lat: 0, lon: 0, time: 0, origIdx: 0 },
    { lat: 0.001, lon: 0.001, time: 1, origIdx: 1 },
  ];
  return { analyzer, drawPoints };
}

test('renderData draws memorable-event hotspots; toggleHotspots(false) clears them', () => {
  freshEnv();
  installWallCapture();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.flyToTrack = () => {};
  const { analyzer, drawPoints } = parityTrack();

  mgr.renderData(analyzer, {}, { drawPoints, isPreview: true });
  assert.ok(mgr.hotspotEntities.length > 0, 'a hotspot star was built');
  assert.strictEqual(
    mgr.hotspotEntities[0]._biomapPeakIndex,
    1,
    'tagged with the analyzer.peaks index',
  );

  mgr.toggleHotspots(false);
  assert.strictEqual(mgr.hotspotEntities.length, 0, 'hotspots cleared');

  mgr.toggleHotspots(true);
  assert.ok(
    mgr.hotspotEntities.length > 0,
    'hotspots redrawn from the cached track',
  );
  mgr.destroy();
});

test('renderData applies the Track Width slider (gpsParams.trackWeight) to the 3D ground path', () => {
  freshEnv();
  installWallCapture();
  const { GSRGlobeManager } = loadFresh();
  // Ground path is opt-in (off by default — the 3D view is the extruded wall).
  const mgr = new GSRGlobeManager('c', {
    keyboardFlight: false,
    showGroundPath: true,
  });
  mgr.flyToTrack = () => {};
  const added = [];
  mgr.viewer.entities.add = (o) => {
    added.push(o);
    return {};
  };
  const { analyzer, drawPoints } = parityTrack();

  mgr.renderData(
    analyzer,
    { trackWeight: 12 },
    { drawPoints, isPreview: true },
  );
  const ground = added.find((o) => o && o.name === 'Biomap Ground Path');
  assert.ok(ground, 'ground path entity built');
  assert.strictEqual(
    ground.polyline.width,
    12,
    'ground path width tracks the slider',
  );
  assert.strictEqual(mgr.trackWidth, 12);
  mgr.destroy();
});

test('renderData places peak/hotspot markers through the Response delay', () => {
  freshEnv();
  installWallCapture();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.flyToTrack = () => {};

  const peaks = [
    { index: 10, time: 10, qualityScore: 0.9, amplitude: 1, label: '' },
  ];
  const seen = [];
  const analyzer = withJoin(
    {
      raw: Array.from({ length: 11 }, (_, i) => ({ time: i })),
      phasic: new Array(11).fill({ val: 0.5 }),
      peaks,
      memorableEvents: [peaks[0]], // a hotspot IS a peak
      getCoordinates: (i) => {
        seen.push(i);
        return { lat: i * 0.001, lon: i * 0.001 };
      },
    },
    3,
  );
  const drawPoints = [
    { lat: 0, lon: 0, time: 0, origIdx: 0 },
    { lat: 0.01, lon: 0.01, time: 10, origIdx: 10 },
  ];

  mgr.renderData(analyzer, {}, { drawPoints, isPreview: true });
  // peak sample at t=10 → marker planted where the walker was 3 s earlier
  // (row 7), for the peak spire AND the hotspot star.
  assert.ok(seen.includes(7), 'marker position resolved 3 s back');
  mgr.destroy();
});

test('toggleLabels(true) with peaks off keeps only the labelled peaks on screen', () => {
  freshEnv();
  installWallCapture();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.flyToTrack = () => {};
  const { analyzer, drawPoints } = parityTrack();

  mgr.renderData(analyzer, {}, { drawPoints, isPreview: true });
  const bothOn = mgr.peakEntities.length; // one circle entity per peak = 2

  mgr.togglePeaks(false);
  // labels still on → the one labelled peak survives (its circle = 1)
  assert.ok(
    mgr.peakEntities.length > 0 && mgr.peakEntities.length < bothOn,
    `only labelled peak kept: ${mgr.peakEntities.length} of ${bothOn}`,
  );

  mgr.toggleLabels(false);
  assert.strictEqual(
    mgr.peakEntities.length,
    0,
    'peaks off + labels off → nothing',
  );
  mgr.destroy();
});

test('peak labels use 15px / 2px outline on 1x displays and 14px / 3px outline on HiDPI', () => {
  for (const { dpr, fontPrefix, outlineWidth } of [
    { dpr: 1, fontPrefix: '600 15px ', outlineWidth: 2 },
    { dpr: 2, fontPrefix: '600 14px ', outlineWidth: 3 },
  ]) {
    const { viewer } = freshEnv();
    global.window.devicePixelRatio = dpr;
    installWallCapture();
    const addedLabels = [];
    const origEntitiesAdd = viewer.entities.add.bind(viewer.entities);
    viewer.entities.add = (obj) => {
      if (obj?.label) addedLabels.push(obj.label);
      return origEntitiesAdd(obj);
    };
    const { GSRGlobeManager } = loadFresh();
    const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
    mgr.flyToTrack = () => {};
    mgr._ensureMarkerCollections();
    if (mgr._peakLabels) {
      mgr._peakLabels.add = (obj) => {
        addedLabels.push(obj);
        return obj;
      };
    }
    const { analyzer, drawPoints } = parityTrack();

    mgr.renderData(analyzer, {}, { drawPoints, isPreview: true });
    assert.ok(addedLabels.length > 0, `expected peak label at dpr=${dpr}`);
    assert.ok(
      addedLabels[0].font.startsWith(fontPrefix),
      `expected ${fontPrefix} at dpr=${dpr}, got ${addedLabels[0].font}`,
    );
    assert.strictEqual(
      addedLabels[0].outlineWidth,
      outlineWidth,
      `expected outlineWidth ${outlineWidth} at dpr=${dpr}`,
    );
    mgr.destroy();
  }
});

test('focusOnPeakLocation hides the peak circle, not the latency-connector line', () => {
  freshEnv();
  installWallCapture();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.flyToTrack = () => {};
  mgr.flyToPeak = () => {};

  // A Response delay > 0 → _renderPeakSpires builds BOTH a rose connector
  // entity and the circle, each tagged with _biomapPeakIndex 0.
  const peaks = [
    { index: 10, time: 10, qualityScore: 0.9, amplitude: 1, label: 'Bridge' },
  ];
  const analyzer = withJoin(
    {
      raw: Array.from({ length: 11 }, (_, i) => ({ time: i })),
      phasic: new Array(11).fill({ val: 0.5 }),
      peaks,
      memorableEvents: [],
      getCoordinates: (i) => ({ lat: i * 0.001, lon: i * 0.001 }),
    },
    3,
  );
  const drawPoints = [
    { lat: 0, lon: 0, time: 0, origIdx: 0 },
    { lat: 0.01, lon: 0.01, time: 10, origIdx: 10 },
  ];

  mgr.renderData(analyzer, {}, { drawPoints, isPreview: true });
  assert.ok(
    mgr.peakEntities.length >= 2,
    'connector entity + circle primitive both present',
  );

  mgr.focusOnPeakLocation(0, analyzer);
  assert.ok(
    mgr._focusHiddenPeakPoint,
    'a peak circle was hidden for the locator dot',
  );
  assert.strictEqual(
    mgr._focusHiddenPeakPoint._isPeakPointPrimitive,
    true,
    'the hidden element is the circle primitive, not the rose latency line',
  );
  mgr.destroy();
});

// ── Scrub-hover (3D track -> host) + follow-cam ─────────────────────────────

/** freshEnv() + a ScreenSpaceEventHandler spy + real-ish Cesium geo maths. */
function scrubEnv() {
  const base = freshEnv();
  global.Cesium.ScreenSpaceEventHandler = function () {
    return {
      actions: {},
      destroyed: false,
      setInputAction(fn, type) {
        this.actions[type] = fn;
      },
      removeInputAction(type) {
        delete this.actions[type];
      },
      isDestroyed() {
        return this.destroyed;
      },
      destroy() {
        this.destroyed = true;
      },
    };
  };
  global.Cesium.ScreenSpaceEventType = {
    LEFT_CLICK: 'LEFT_CLICK',
    LEFT_DOUBLE_CLICK: 'LEFT_DOUBLE_CLICK',
    MOUSE_MOVE: 'MOUSE_MOVE',
  };
  global.Cesium.Math = {
    toDegrees: (r) => (r * 180) / Math.PI,
    toRadians: (d) => (d * Math.PI) / 180,
  };
  global.Cesium.Cartographic = {
    fromCartesian: (c) => ({
      latitude: ((c.lat || 0) * Math.PI) / 180,
      longitude: ((c.lon || 0) * Math.PI) / 180,
    }),
    fromDegrees: (lon, lat) => ({
      latitude: ((lat || 0) * Math.PI) / 180,
      longitude: ((lon || 0) * Math.PI) / 180,
    }),
    toCartesian: () => ({ x: 0, y: 0, z: 0 }),
  };
  global.Cesium.Rectangle = {
    fromCartographicArray: () => ({}),
    center: () => ({}),
    northwest: () => ({}),
  };
  global.Cesium.Cartesian3 = {
    fromDegrees: (lon, lat) => ({ lon, lat }),
    distance: () => 500,
  };
  global.Cesium.Matrix4 = { IDENTITY: 'IDENTITY' };
  global.Cesium.HeadingPitchRange = function (h, p, r) {
    return { h, p, r };
  };
  global.Cesium.BoundingSphere = { fromPoints: () => ({ radius: 500 }) };
  // A real canvas spy on the (otherwise auto-stubbed) scene so the mouseleave
  // listener add/remove can be asserted.
  const canvasListeners = [];
  base.viewer.scene.canvas = {
    addEventListener: (t, fn) => canvasListeners.push({ t, fn }),
    removeEventListener: (t, fn) => {
      const i = canvasListeners.findIndex((l) => l.t === t && l.fn === fn);
      if (i !== -1) canvasListeners.splice(i, 1);
    },
  };
  // Nothing reads viewer.camera at construction, so a plain spy is safe.
  global.Cesium.Cartesian2 = function (x, y) {
    return { x, y };
  };
  base.viewer.camera = {
    pickEllipsoid: () => ({ lon: 0, lat: 0 }), // overridden per test
    getPickRay: () => ({}),
    frustum: { fovy: 0.6 },
    positionCartographic: { height: 1000 },
    positionWC: {},
    heading: 0,
    pitch: -0.6,
    lookAt() {
      this._lookAt = true;
    },
    lookAtTransform(m) {
      this._transform = m;
    },
    flyTo() {},
    flyToBoundingSphere() {},
  };
  return { ...base, canvasListeners };
}

test('onScrubHover registers/clears the callback', () => {
  scrubEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const cb = () => {};
  mgr.onScrubHover(cb);
  assert.strictEqual(mgr._scrubHoverCb, cb);
  mgr.onScrubHover('not a function');
  assert.strictEqual(mgr._scrubHoverCb, null);
  mgr.destroy();
});

test('MOUSE_MOVE over the track reports the nearest drawPoint origIdx; a far pointer reports null', () => {
  scrubEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const handler = mgr._cameraControls._screenSpaceHandler;

  mgr.currentDrawPoints = [
    { origIdx: 10, lat: 51.5, lon: -0.1 },
    { origIdx: 11, lat: 51.501, lon: -0.1 },
    { origIdx: 12, lat: 51.502, lon: -0.1 },
  ];

  const got = [];
  mgr.onScrubHover((idx, ll) => got.push([idx, ll]));
  const move = handler.actions.MOUSE_MOVE;
  assert.strictEqual(typeof move, 'function', 'MOUSE_MOVE handler bound');

  // pointer essentially on the middle point -> its origIdx (pick runs on the frame)
  mgr.viewer.camera.pickEllipsoid = () => ({ lon: -0.1, lat: 51.501 });
  move({ endPosition: { x: 1, y: 1 } });
  window.__flushRaf();

  // pointer ~1km away from any point -> null
  mgr.viewer.camera.pickEllipsoid = () => ({ lon: -0.1, lat: 51.51 });
  move({ endPosition: { x: 2, y: 2 } });
  window.__flushRaf();

  assert.strictEqual(got.length, 2);
  assert.strictEqual(got[0][0], 11);
  assert.deepStrictEqual(got[0][1], { lat: 51.501, lon: -0.1 });
  assert.strictEqual(got[1][0], null);
  mgr.destroy();
});

test('MOUSE_MOVE picks are coalesced to one per animation frame (last position wins)', () => {
  scrubEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const move = mgr._cameraControls._screenSpaceHandler.actions.MOUSE_MOVE;

  mgr.currentDrawPoints = [
    { origIdx: 10, lat: 51.5, lon: -0.1 },
    { origIdx: 11, lat: 51.501, lon: -0.1 },
    { origIdx: 12, lat: 51.502, lon: -0.1 },
  ];

  let picks = 0;
  const realPick = mgr._pickTrackPoint.bind(mgr);
  mgr._pickTrackPoint = (p) => {
    picks++;
    return realPick(p);
  };

  const got = [];
  mgr.onScrubHover((idx) => got.push(idx));

  // three moves in one frame — only the last should be picked
  mgr.viewer.camera.pickEllipsoid = () => ({ lon: -0.1, lat: 51.5 });
  move({ endPosition: { x: 1, y: 1 } });
  mgr.viewer.camera.pickEllipsoid = () => ({ lon: -0.1, lat: 51.501 });
  move({ endPosition: { x: 2, y: 2 } });
  mgr.viewer.camera.pickEllipsoid = () => ({ lon: -0.1, lat: 51.502 });
  move({ endPosition: { x: 3, y: 3 } });
  assert.strictEqual(picks, 0, 'nothing picked synchronously');

  window.__flushRaf();
  assert.strictEqual(picks, 1, 'one pick for the whole frame');
  assert.deepStrictEqual(got, [12], 'the last pointer position won');

  mgr.destroy();
  window.__flushRaf(); // any queued frame after teardown is a harmless no-op
});

test('the view asks whether a peak is under the pointer only once it rests, and not while the view moves', (t) => {
  const { viewer, canvasListeners } = scrubEnv();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const style = { cursor: '' };
  viewer.scene.canvas.style = style;
  let asked = 0;
  let under = { id: { _biomapPeakIndex: 4 } };
  viewer.scene.pick = () => {
    asked++;
    return under;
  };
  const move = (x) => {
    const { actions } = mgr._cameraControls._screenSpaceHandler;
    actions.MOUSE_MOVE({ endPosition: { x, y: 0 } });
    window.__flushRaf();
  };
  const rest = () => t.mock.timers.tick(100);
  const canvasEvent = (type) => canvasListeners.find((l) => l.t === type).fn();

  for (let x = 0; x <= 50; x += 10) {
    move(x);
    t.mock.timers.tick(16);
  }
  assert.strictEqual(asked, 0, 'not while the pointer moves');
  rest();
  assert.strictEqual(asked, 1);
  assert.strictEqual(style.cursor, 'pointer', 'a hand on the peak');
  move(54);
  assert.strictEqual(style.cursor, 'pointer', 'a small slip keeps the hand');
  move(70);
  assert.strictEqual(style.cursor, 'grab', 'off the peak');
  under = undefined;
  rest();
  assert.strictEqual(asked, 2);
  assert.strictEqual(style.cursor, 'grab', 'no peak here');
  mgr.currentDrawPoints = [{ origIdx: 10, lat: 0, lon: 0 }];
  move(75);
  assert.strictEqual(style.cursor, 'crosshair', 'a cross on the track');
  mgr.currentDrawPoints = [];

  mgr._isOrbiting = true;
  move(80);
  rest();
  mgr._isOrbiting = false;
  mgr._isTouring = true;
  move(90);
  rest();
  assert.strictEqual(asked, 2, 'not in an orbit or a running tour');
  mgr._isPaused = true;
  move(100);
  rest();
  assert.strictEqual(asked, 3, 'but in a paused one');
  mgr._isTouring = false;
  mgr._isPaused = false;

  canvasEvent('pointerdown');
  move(110);
  rest();
  assert.strictEqual(style.cursor, 'grabbing');
  canvasEvent('pointerup');
  move(120);
  canvasEvent('mouseleave');
  rest();
  move(130);
  mgr.destroy();
  rest();
  assert.strictEqual(asked, 3, 'nor in a drag, or once the pointer has left');
});

test('followScrub locks onto the point; releaseFollowScrub clears the transform; guards hold', () => {
  scrubEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  mgr.followScrub(51.5, -0.1);
  assert.strictEqual(mgr._followingScrub, true);
  assert.strictEqual(mgr.viewer.camera._lookAt, true);

  mgr.releaseFollowScrub();
  assert.strictEqual(mgr._followingScrub, false);
  assert.strictEqual(mgr.viewer.camera._transform, 'IDENTITY');

  // no-op while orbiting
  mgr._isOrbiting = true;
  mgr.viewer.camera._lookAt = false;
  mgr.followScrub(51.5, -0.1);
  assert.strictEqual(mgr._followingScrub, false, 'orbit owns the camera');
  assert.strictEqual(mgr.viewer.camera._lookAt, false);
  mgr._isOrbiting = false;

  // no-op during a hotspot tour (running or paused) — the tour owns the camera
  mgr._isTouring = true;
  mgr._tourMode = 'hotspot';
  mgr.followScrub(51.5, -0.1);
  assert.strictEqual(
    mgr._followingScrub,
    false,
    'hotspot tour owns the camera',
  );
  assert.strictEqual(mgr.viewer.camera._lookAt, false);
  mgr._isTouring = false;
  mgr._tourMode = null;

  // no-op on NaN
  mgr.followScrub(NaN, NaN);
  assert.strictEqual(mgr._followingScrub, false);
  mgr.destroy();
});

test('followScrub backs the camera off only as far as needed to fit the wall at the cursor', () => {
  scrubEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const pitch = -0.26; // ~15° down: a low, close view clips a tall wall's top
  const half = 0.6 * 0.4; // the margin-limited half view angle (fovy 0.6)
  const offAngle = (r, v) =>
    Math.abs(Math.atan2(v + r * Math.sin(pitch), r * Math.cos(pitch)) - pitch);

  // A short wall already fits: the user's distance is kept.
  assert.strictEqual(mgr._scrubFitRange(300, pitch, 5), 300);

  // A tall wall close up doesn't: the range grows until both ends fit, and
  // not much past that (one 10% step).
  const r = mgr._scrubFitRange(150, pitch, 45);
  assert.ok(r > 150);
  assert.ok(offAngle(r, 45) <= half && offAngle(r, -45) <= half);
  assert.ok(offAngle(r / 1.1, 45) > half || offAngle(r / 1.1, -45) > half);
  mgr.destroy();
});

test('destroy() removes the mouseleave listener, releases follow-cam, nulls the scrub callback', () => {
  const { canvasListeners } = scrubEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.onScrubHover(() => {});
  mgr.followScrub(51.5, -0.1);
  assert.ok(
    canvasListeners.some((l) => l.t === 'mouseleave'),
    'mouseleave bound in setup',
  );

  mgr.destroy();
  assert.ok(
    !canvasListeners.some((l) => l.t === 'mouseleave'),
    'mouseleave removed',
  );
  assert.strictEqual(mgr._scrubHoverCb, null);
  assert.strictEqual(mgr._cameraControls._scrubHoverLeaveHandler, null);
});

// ── WebGL context loss / restore ──────────────────────────────────────────

test('WebGL context loss is prevented-default; restore rebuilds the scene; destroy() unbinds', () => {
  const { canvasListeners } = scrubEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const lost = canvasListeners.find((l) => l.t === 'webglcontextlost');
  const restored = canvasListeners.find((l) => l.t === 'webglcontextrestored');
  assert.ok(lost && restored, 'both context listeners bound on the canvas');

  let prevented = false;
  lost.fn({
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.ok(
    prevented,
    'lost handler calls preventDefault so the browser can restore',
  );

  let refreshed = 0;
  let basemapSet = null;
  mgr._refreshTrack = () => {
    refreshed++;
  };
  mgr.setBasemap = (t) => {
    basemapSet = t;
  };
  mgr._currentBasemap = 'osm';
  restored.fn();
  assert.strictEqual(refreshed, 1, 'restore rebuilds the wall/peaks');
  assert.strictEqual(basemapSet, 'osm', 'restore re-adds the imagery layer');

  mgr.destroy();
  assert.ok(
    !canvasListeners.some((l) => l.t === 'webglcontextlost'),
    'lost listener removed',
  );
  assert.ok(
    !canvasListeners.some((l) => l.t === 'webglcontextrestored'),
    'restored listener removed',
  );
  assert.strictEqual(mgr._cameraControls._onContextLost, null);
});

test('_refreshTrack clears and rebuilds the RF volumetric layer when active', () => {
  freshEnv();
  installWallCapture();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.flyToTrack = () => {};
  const { analyzer, drawPoints } = parityTrack();

  let rfRendered = 0;
  let rfCleared = 0;
  mgr.render3DRfExpanse = () => {
    rfRendered++;
  };
  mgr.clearRfEntities = () => {
    rfCleared++;
  };

  mgr.currentAnalyzer = analyzer;
  mgr.currentDrawPoints = drawPoints;
  mgr.showRfVolumetric = true;

  mgr._refreshTrack();
  assert.strictEqual(rfCleared, 1, 'clearRfEntities called during refresh');
  assert.strictEqual(rfRendered, 1, 'render3DRfExpanse rebuilt during refresh');

  mgr.showRfVolumetric = false;
  mgr._refreshTrack();
  assert.strictEqual(rfCleared, 2);
  assert.strictEqual(
    rfRendered,
    1,
    'not rendered when showRfVolumetric is false',
  );
  mgr.destroy();
});

test('clearing what was drawn does not throw once the viewer is gone', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.wallPrimitive = {};
  mgr.rfPrimitive = {};
  mgr.trackEntities = [{}];
  mgr.peakEntities = [{}];
  mgr.hotspotEntities = [{}];
  mgr.viewer = null;
  assert.doesNotThrow(() => mgr.clearTrackEntities());
  assert.doesNotThrow(() => mgr.clearPeakEntities());
  assert.doesNotThrow(() => mgr.clearRfEntities());
  assert.doesNotThrow(() => mgr.clearHotspotEntities());
});

test('flyToTrack releases follow-cam scrub before flying', () => {
  const _env = scrubEnv();
  global.Cesium.BoundingSphere = { fromPoints: () => ({ radius: 500 }) };
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  let released = 0;
  let flew = 0;
  mgr.releaseFollowScrub = () => {
    released++;
  };
  mgr.viewer.camera.flyToBoundingSphere = () => {
    flew++;
  };
  mgr.currentDrawPoints = [
    { lat: 51.5, lon: -0.1 },
    { lat: 51.6, lon: -0.2 },
  ];

  mgr.flyToTrack();
  assert.strictEqual(released, 1, 'releaseFollowScrub called before flying');
  assert.strictEqual(flew, 1, 'flyToBoundingSphere called');
  mgr.destroy();
});

test('double-click fly incorporates terrain elevation', () => {
  const base = freshEnv();
  let handler = null;
  global.Cesium.ScreenSpaceEventHandler = function () {
    handler = {
      actions: {},
      setInputAction(fn, type) {
        this.actions[type] = fn;
      },
      removeInputAction(type) {
        delete this.actions[type];
      },
      isDestroyed() {
        return false;
      },
      destroy() {},
    };
    return handler;
  };
  global.Cesium.ScreenSpaceEventType = {
    LEFT_DOUBLE_CLICK: 'LEFT_DOUBLE_CLICK',
  };
  global.Cesium.Cartographic = {
    fromCartesian: () => ({ longitude: 0.1, latitude: 0.2, height: 250 }),
  };
  global.Cesium.Cartesian3 = {
    fromRadians: (lon, lat, h) => ({ lon, lat, h }),
  };

  let flyDestination = null;
  base.viewer.camera = {
    getPickRay: () => ({}),
    positionCartographic: { height: 1000 },
    flyTo: (opts) => {
      flyDestination = opts.destination;
    },
  };
  base.viewer.scene.globe.pick = () => ({ x: 1, y: 2, z: 3 });

  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', {
    keyboardFlight: false,
    doubleClickFly: true,
  });

  const dblClick = handler.actions.LEFT_DOUBLE_CLICK;
  assert.strictEqual(
    typeof dblClick,
    'function',
    'LEFT_DOUBLE_CLICK handler bound',
  );

  dblClick({ position: { x: 10, y: 10 } });
  // curHeight * 0.45 = 450, terrainHeight + 150 = 250 + 150 = 400 => max is 450
  assert.strictEqual(flyDestination.h, 450);

  // If camera was low (e.g. 200m) with 250m terrain: terrainHeight + 150 = 400 > 200*0.45 (90) => 400
  base.viewer.camera.positionCartographic.height = 200;
  dblClick({ position: { x: 10, y: 10 } });
  assert.strictEqual(
    flyDestination.h,
    400,
    'targetHeight clamped to terrainHeight + 150m',
  );

  mgr.destroy();
});

// ── Hotspot tour ───────────────────────────────────────────────────

test('tour mode: _computeTourWaypoints extracts sequential waypoints with bearings and GSR heights', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const n = 50;
  const drawPoints = [];
  const phasic = [];
  for (let i = 0; i < n; i++) {
    drawPoints.push({
      lat: 51.5 + i * 0.001,
      lon: -0.1 + i * 0.001,
      time: i * 2,
      origIdx: i,
    });
    phasic.push({ val: i % 5 === 0 ? 3.0 : 0.5 });
  }

  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = withJoin({
    raw: new Array(n).fill({}),
    phasic,
    peaks: [{ index: 10 }, { index: 30 }],
  });
  mgr.currentPeaks = mgr.currentAnalyzer.peaks;
  mgr.heightMetric = 'phasic';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;

  const waypoints = mgr._computeTourWaypoints();
  assert.ok(
    waypoints.length >= 10 && waypoints.length <= 30,
    `waypoint count in expected range (${waypoints.length})`,
  );
  assert.strictEqual(
    waypoints[0].drawPointIndex,
    0,
    'first waypoint is track start',
  );
  assert.strictEqual(
    waypoints[waypoints.length - 1].drawPointIndex,
    n - 1,
    'last waypoint is track end',
  );

  // Check bearing calculation (roughly ~45° northeast)
  assert.ok(
    waypoints[0].bearingDeg >= 30 && waypoints[0].bearingDeg <= 60,
    `bearing is forward (${waypoints[0].bearingDeg})`,
  );

  // Check peak detection, GSR height scaling, and effectiveHeight headroom
  const peakWp = waypoints.find((w) => w.origIdx === 10);
  assert.ok(peakWp, 'peak at index 10 was included as a waypoint');
  assert.strictEqual(peakWp.isPeak, true);
  // baseHeight 2 + val 3.0 * scale 10 = 32
  assert.strictEqual(peakWp.gsrHeight, 32);
  assert.ok(
    peakWp.effectiveHeight >= 32 + 15,
    'effectiveHeight includes annotation headroom for peaks',
  );

  mgr.destroy();
});

test('startHotspotTour / stopTour / toggleHotspotTour lifecycle and camera flight', () => {
  const _env = scrubEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const n = 20;
  mgr.currentDrawPoints = Array.from({ length: n }, (_, i) => ({
    lat: 51.5 + i * 0.0005,
    lon: -0.1,
    time: i,
    origIdx: i,
  }));
  mgr.currentAnalyzer = withJoin({
    raw: new Array(n).fill({}),
    phasic: new Array(n).fill({ val: 1 }),
  });
  mgr.currentPeaks = [];

  const flights = [];
  mgr.viewer.camera.flyTo = (opts) => {
    flights.push(opts);
  };

  const progress = [];
  mgr.onHotspotTourStep((stepIdx, totalSteps, wp) => {
    progress.push([stepIdx, totalSteps, wp]);
  });

  const scrubSet = [];
  mgr.setScrubPosition = (lat, lon, height) => {
    scrubSet.push([lat, lon, height]);
  };

  assert.strictEqual(mgr._isTouring, false);
  const active = mgr.toggleHotspotTour();
  assert.strictEqual(active, true);
  assert.strictEqual(mgr._isTouring, true);

  assert.strictEqual(flights.length, 1, 'camera flight initiated for step 0');
  assert.strictEqual(progress.length, 1, 'tour step progress emitted');
  assert.strictEqual(progress[0][0], 0, 'step 0 reported');
  assert.ok(scrubSet.length >= 1, 'scrub position set to waypoint coordinates');
  assert.ok(
    typeof scrubSet[0][2] === 'number',
    'scrub position includes track height',
  );

  // Trigger flight completion -> schedules next step timer
  flights[0].complete();
  assert.ok(
    mgr._tourStepTimeout !== null,
    'pause timer armed after flight completion',
  );

  // Stop tour clears state and notifies progress listener with null
  mgr.stopTour();
  assert.strictEqual(mgr._isTouring, false);
  assert.strictEqual(mgr._tourStepTimeout, null);
  assert.strictEqual(progress.at(-1)[2], null, 'stop reported to listener');

  mgr.destroy();
});

/**
 * Shared fixture for hotspot-tour tests: a straight, north-headed n-point
 * track (lat climbs, lon fixed) with a flat phasic series, plus a given set
 * of curated peaks. `memorableEvents` defaults to `peaks` in array order;
 * pass a different order to prove the tour re-sorts chronologically.
 */
function hotspotTourFixture(n, peaks, memorableEvents) {
  const drawPoints = [];
  const phasic = [];
  for (let i = 0; i < n; i++) {
    drawPoints.push({ lat: 51.5 + i * 0.0005, lon: -0.1, time: i, origIdx: i });
    phasic.push({ val: 0.5 });
  }
  const analyzer = withJoin({
    raw: new Array(n).fill({}),
    phasic,
    peaks,
    memorableEvents: memorableEvents || peaks,
    getCoordinates: (i) => ({ lat: 51.5 + i * 0.0005, lon: -0.1 }),
  });
  return { drawPoints, phasic, analyzer };
}

test('hotspot tour at a 2 s Response delay: each stop is a place on the route whose reading is the hotspot peak', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const peak = { index: 20, time: 20, onsetTime: 17, amplitude: 1.0 };
  const { drawPoints, analyzer } = hotspotTourFixture(30, [peak]);
  // One row a second, so 2 s is two rows back along the route.
  analyzer.raw = Array.from({ length: 30 }, (_, i) => ({ time: i }));
  analyzer.setResponseDelay(2);

  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;

  const [wp] = mgr._computeHotspotTourWaypoints();
  assert.strictEqual(
    wp.origIdx,
    18,
    'the stop is the place the peak is drawn at',
  );
  // The graph cursor (GSRGlobe3DView._emitTourCursor) shows readingAt(origIdx):
  // that must be the hotspot peak itself, not a reading 2 s after it.
  assert.strictEqual(analyzer.readingAt(wp.origIdx), peak.index);

  mgr.destroy();
});

/** Angular distance between two headings (radians), shortest way round. */
const circularDist = (a, b) => {
  const twoPi = Math.PI * 2;
  let d = (a - b) % twoPi;
  if (d > Math.PI) d -= twoPi;
  else if (d < -Math.PI) d += twoPi;
  return Math.abs(d);
};

test('_computeHotspotTourWaypoints visits analyzer.memorableEvents in walk order, not array/rank order, with graph windows', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const peakEarly = { index: 5, time: 5, onsetTime: 2, amplitude: 1.0 };
  const peakLate = { index: 20, time: 40, onsetTime: 36, amplitude: 2.0 };
  // Deliberately reversed / not time-sorted, to prove the tour re-sorts.
  const { drawPoints, analyzer } = hotspotTourFixture(
    30,
    [peakEarly, peakLate],
    [peakLate, peakEarly],
  );

  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;
  mgr.heightMetric = 'phasic';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;

  const waypoints = mgr._computeHotspotTourWaypoints();
  assert.strictEqual(waypoints.length, 2, 'one waypoint per hotspot');
  assert.strictEqual(
    waypoints[0].origIdx,
    5,
    'earliest hotspot (time=5) visited first',
  );
  assert.strictEqual(
    waypoints[1].origIdx,
    20,
    'later hotspot (time=40) visited second',
  );

  assert.strictEqual(waypoints[0].lat, 51.5025);
  assert.strictEqual(waypoints[0].lon, -0.1);
  // baseHeight 2 + phasic 0.5 * extrusionScale 10 = 7
  assert.strictEqual(waypoints[0].gsrHeight, 7);
  assert.strictEqual(waypoints[0].effectiveHeight, 21); // 7 + 14 headroom
  assert.strictEqual(waypoints[0].isPeak, true);

  // Graph window: onset 2 -> start = max(0, 2-6) = 0; duration = max(16, min(34, 5-2+16)) = 19
  assert.strictEqual(waypoints[0].graphWinStart, 0);
  assert.strictEqual(waypoints[0].graphWinDuration, 19);
  // Graph window: onset 36 -> start = 30; duration = max(16, min(34, 40-36+16)) = 20
  assert.strictEqual(waypoints[1].graphWinStart, 30);
  assert.strictEqual(waypoints[1].graphWinDuration, 20);

  // _computeTourWaypoints prefers the hotspot list over generic track sampling.
  const tourWaypoints = mgr._computeTourWaypoints();
  assert.deepStrictEqual(
    tourWaypoints.map((w) => w.origIdx),
    [5, 20],
    '_computeTourWaypoints delegates to the hotspot builder when hotspots exist',
  );

  mgr.destroy();
});

test('_shortestHeadingTo re-expresses an angle as the numerically closest representation to a reference, never the long way round', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const deg = (d) => (d * Math.PI) / 180;

  // 350° target, reference near 0° -> should land near -10°, not +350°.
  assert.ok(
    Math.abs(mgr._shortestHeadingTo(deg(350), deg(0)) - deg(-10)) < 1e-9,
  );
  // 10° target, reference near 350° (i.e. -10°) -> should land near 370°.
  assert.ok(
    Math.abs(mgr._shortestHeadingTo(deg(10), deg(-10)) - deg(10)) < 1e-9,
  );
  // Reference not a finite number -> returned unchanged.
  assert.strictEqual(mgr._shortestHeadingTo(deg(200), undefined), deg(200));
  assert.strictEqual(mgr._shortestHeadingTo(deg(200), NaN), deg(200));

  mgr.destroy();
});

test('hotspot tour camera: side-on angled framing never flips the long way around between consecutive hotspots', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const peakEarly = { index: 5, time: 5, onsetTime: 2, amplitude: 1.0 };
  const peakLate = { index: 20, time: 40, onsetTime: 36, amplitude: 2.0 };
  const { drawPoints, analyzer } = hotspotTourFixture(30, [
    peakEarly,
    peakLate,
  ]);

  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;
  mgr.heightMetric = 'phasic';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;

  const flights = [];
  mgr.viewer.camera.flyTo = (opts) => flights.push(opts);
  const progress = [];
  mgr.onHotspotTourStep((stepIdx, totalSteps, wp, flightDuration) => {
    progress.push({ stepIdx, totalSteps, wp, flightDuration });
  });

  mgr.startHotspotTour();
  assert.strictEqual(flights.length, 1);
  assert.ok(
    Math.abs(flights[0].orientation.pitch - (-30 * Math.PI) / 180) < 1e-9,
    'pitch is -30°',
  );
  assert.strictEqual(
    flights[0].duration,
    2.6,
    'first leg uses the opening flight duration',
  );
  assert.strictEqual(
    progress[0].flightDuration,
    2.6,
    'callback receives the flight duration',
  );

  // Manually advance to step 1 without waiting on the real dwell timer,
  // mirroring how _executeTourStep is driven internally.
  mgr._executeTourStep(1);
  assert.strictEqual(flights.length, 2);

  // Both hotspots sit on the same straight, northbound leg of the track (the
  // forward bearing barely changes between them), so there is no reason for
  // the camera to swing to the opposite side — it should keep filming from
  // (near) the same side rather than spinning ~244° "around the back" the
  // way a blind step-parity alternation would.
  const delta = circularDist(
    flights[1].orientation.heading,
    flights[0].orientation.heading,
  );
  assert.ok(
    delta < (30 * Math.PI) / 180,
    `consecutive stops keep a continuous heading, not a flip (delta ${(delta * 180) / Math.PI}°)`,
  );

  // Hop from idx5 (51.5025N) to idx20 (51.51N) is ~835m -> duration scales up
  // from the 2.2s floor.
  assert.ok(
    flights[1].duration > 2.2 && flights[1].duration <= 6.5,
    `leg duration scales with hop distance (got ${flights[1].duration})`,
  );

  mgr.stopTour();
  mgr.destroy();
});

test("hotspot tour camera picks whichever side keeps the shortest turn from the camera's current heading", () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const peak = { index: 5, time: 5, onsetTime: 2, amplitude: 1.0 };
  const { drawPoints, analyzer } = hotspotTourFixture(10, [peak]);

  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;
  mgr.heightMetric = 'phasic';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;

  const flights = [];
  mgr.viewer.camera.flyTo = (opts) => flights.push(opts);
  mgr.onHotspotTourStep(() => {});

  // Forward bearing is ~0°, so the two candidate side-on shots sit at
  // roughly 302° (+122° side) and 58° (-122° side). Priming the camera at
  // 300° should make the tour pick the +122° side, since it's the near-zero
  // turn from where the camera already is.
  mgr.viewer.camera.heading = (300 * Math.PI) / 180;
  mgr.startHotspotTour();
  assert.strictEqual(flights.length, 1);
  const expectedNear = ((122 + 180) * Math.PI) / 180; // ~302°
  const expectedFar = ((-122 + 180) * Math.PI) / 180; // ~58°
  assert.ok(
    circularDist(flights[0].orientation.heading, expectedNear) <
      circularDist(flights[0].orientation.heading, expectedFar),
    `picked the side closest to the primed camera heading (got ${flights[0].orientation.heading})`,
  );

  mgr.stopTour();
  mgr.destroy();
});

test('camera heading for a tour step depends only on the live camera heading, never on drifted state carried from earlier steps', () => {
  // Cesium's flyTo interpolator only ever corrects its live heading by a SINGLE
  // +/-2*PI shift to land within one turn of whatever heading it's given — it
  // does not correct for a target that's already several turns away from
  // reality. A heading remembered from step to step could drift multiple full
  // turns away from where the camera really is, and flyTo would then spin the
  // camera through several full rotations to get there. So a step's chosen
  // heading must be fully determined by its own waypoint and whatever the
  // camera's live heading happens to be, never by whether (or how) earlier
  // steps were played.
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const peakEarly = { index: 5, time: 5, onsetTime: 2, amplitude: 1.0 };
  const peakLate = { index: 20, time: 40, onsetTime: 36, amplitude: 2.0 };
  const { drawPoints, analyzer } = hotspotTourFixture(30, [
    peakEarly,
    peakLate,
  ]);

  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;
  mgr.heightMetric = 'phasic';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;
  mgr._tourWaypoints = mgr._computeTourWaypoints();
  mgr._isTouring = true;
  mgr.onHotspotTourStep(() => {});

  const primedHeading = (17 * Math.PI) / 180;

  // Jump straight to step 1 without step 0 ever having run.
  const flightsDirect = [];
  mgr.viewer.camera.flyTo = (opts) => flightsDirect.push(opts);
  mgr.viewer.camera.heading = primedHeading;
  mgr._executeTourStep(1);

  // Play step 0 first (the stub camera never actually moves, so any heading
  // carried over from step 0 would show), then re-prime the same live heading
  // before step 1 and confirm it lands on the identical heading either way.
  const flightsPlayed = [];
  mgr.viewer.camera.flyTo = (opts) => flightsPlayed.push(opts);
  mgr.viewer.camera.heading = primedHeading;
  mgr._executeTourStep(0);
  mgr.viewer.camera.heading = primedHeading;
  mgr._executeTourStep(1);

  assert.strictEqual(flightsDirect.length, 1);
  assert.strictEqual(flightsPlayed.length, 2);
  assert.strictEqual(
    flightsDirect[0].orientation.heading,
    flightsPlayed[1].orientation.heading,
    'step 1 is fully determined by wp + live camera heading, independent of step 0 having run',
  );

  mgr.destroy();
});

test('pauseTour freezes the tour during its dwell pause; resumeTour re-flies the same waypoint', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const peakEarly = { index: 5, time: 5, onsetTime: 2, amplitude: 1.0 };
  const peakLate = { index: 20, time: 40, onsetTime: 36, amplitude: 2.0 };
  const { drawPoints, analyzer } = hotspotTourFixture(30, [
    peakEarly,
    peakLate,
  ]);
  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;
  mgr.heightMetric = 'phasic';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;

  const flights = [];
  mgr.viewer.camera.flyTo = (opts) => flights.push(opts);
  mgr.onHotspotTourStep(() => {});

  mgr.startHotspotTour();
  assert.strictEqual(flights.length, 1);
  flights[0].complete(); // flight lands, dwell timer armed
  assert.ok(mgr._tourStepTimeout !== null);

  mgr.pauseTour();
  assert.strictEqual(
    mgr._isTouring,
    true,
    'pause keeps the tour session alive',
  );
  assert.strictEqual(mgr._isPaused, true);
  assert.strictEqual(mgr._tourStepTimeout, null, 'dwell timer cleared');
  assert.strictEqual(flights.length, 1, 'no new flight issued just by pausing');

  // Pausing again while already paused is a no-op.
  mgr.pauseTour();
  assert.strictEqual(mgr._isPaused, true);

  mgr.resumeTour();
  assert.strictEqual(mgr._isPaused, false);
  assert.strictEqual(mgr._isTouring, true);
  assert.strictEqual(flights.length, 2, 'resume re-flies the same waypoint');
  assert.strictEqual(
    mgr._tourStepIndex,
    0,
    'still the same waypoint, not advanced',
  );

  // Resuming again while not paused is a no-op.
  mgr.resumeTour();
  assert.strictEqual(flights.length, 2);

  mgr.stopTour();
  mgr.destroy();
});

test('toggleTourPause cancels an in-flight camera move without stopping the tour; a genuinely external cancel still stops it', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const peak = { index: 5, time: 5, onsetTime: 2, amplitude: 1.0 };
  const { drawPoints, analyzer } = hotspotTourFixture(10, [peak]);
  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;
  mgr.heightMetric = 'phasic';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;

  const flights = [];
  // Mirror real Cesium: camera.cancelFlight() synchronously invokes the
  // pending flight's own `cancel` callback.
  mgr.viewer.camera.flyTo = (opts) => flights.push(opts);
  mgr.viewer.camera.cancelFlight = () => {
    const last = flights[flights.length - 1];
    if (last?.cancel) last.cancel();
  };
  mgr.onHotspotTourStep(() => {});

  mgr.startHotspotTour();
  assert.strictEqual(flights.length, 1);

  // Deliberate pause mid-flight: cancels the flight, but the tour survives.
  mgr.toggleTourPause();
  assert.strictEqual(mgr._isPaused, true);
  assert.strictEqual(
    mgr._isTouring,
    true,
    'a deliberate pause does not stop the tour',
  );

  mgr.toggleTourPause(); // resume
  assert.strictEqual(mgr._isPaused, false);
  assert.strictEqual(flights.length, 2, 'resume re-issued a flight');

  // A genuinely external interruption (not routed through pause/jump) still
  // stops the tour exactly as it did before pause/jump existed.
  flights[1].cancel();
  assert.strictEqual(
    mgr._isTouring,
    false,
    'an external cancel still stops the tour',
  );

  mgr.destroy();
});

test('stopping the hotspot tour cancels its flight, so a restarted tour is not stopped by the stale one', () => {
  const _env = scrubEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const peaks = [
    { index: 5, time: 5, onsetTime: 2, amplitude: 1.0 },
    { index: 20, time: 20, onsetTime: 17, amplitude: 1.0 },
  ];
  const { drawPoints, analyzer } = hotspotTourFixture(30, peaks);
  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = peaks;

  // Mirror real Cesium: one flight at a time; flyTo first cancels the current
  // flight, and cancelling runs that flight's own `cancel` callback.
  let current = null;
  let cancels = 0;
  mgr.viewer.camera.cancelFlight = () => {
    const f = current;
    current = null;
    if (f) {
      cancels++;
      f.cancel?.();
    }
  };
  mgr.viewer.camera.flyTo = (opts) => {
    mgr.viewer.camera.cancelFlight();
    current = opts;
  };

  mgr.startHotspotTour();
  mgr.stopTour(); // mid-flight
  assert.strictEqual(current, null, 'stop cancelled the in-flight move');
  assert.strictEqual(cancels, 1);

  mgr.startHotspotTour();
  assert.strictEqual(mgr._isTouring, true, 'restarted tour keeps running');

  // A genuinely external cancel (the user grabs the camera) still stops it,
  // and exactly once — no re-entrant second cancel.
  mgr.viewer.camera.cancelFlight();
  assert.strictEqual(mgr._isTouring, false);
  assert.strictEqual(cancels, 2);
  mgr.destroy();
});

test('tourNext/tourPrevious jump directly between tour waypoints, clamp at the ends, and implicitly un-pause', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  const peaks = [
    { index: 5, time: 5, onsetTime: 2, amplitude: 1.0 },
    { index: 15, time: 15, onsetTime: 12, amplitude: 1.0 },
    { index: 25, time: 25, onsetTime: 22, amplitude: 1.0 },
  ];
  const { drawPoints, analyzer } = hotspotTourFixture(30, peaks);
  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;
  mgr.heightMetric = 'phasic';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;

  const flights = [];
  mgr.viewer.camera.flyTo = (opts) => flights.push(opts);
  mgr.viewer.camera.cancelFlight = () => {
    const last = flights[flights.length - 1];
    if (last?.cancel) last.cancel();
  };
  mgr.onHotspotTourStep(() => {});

  // Not touring yet -> no-op.
  mgr.tourNext();
  assert.strictEqual(flights.length, 0);

  mgr.startHotspotTour();
  assert.strictEqual(mgr._tourStepIndex, 0);
  assert.strictEqual(flights.length, 1);

  mgr.tourNext();
  assert.strictEqual(mgr._tourStepIndex, 1);
  assert.strictEqual(flights.length, 2);
  assert.strictEqual(mgr._isTouring, true, 'jumping does not stop the tour');

  mgr.tourNext();
  assert.strictEqual(mgr._tourStepIndex, 2);
  assert.strictEqual(flights.length, 3);

  // Already at the last waypoint -> clamped, no new flight.
  mgr.tourNext();
  assert.strictEqual(mgr._tourStepIndex, 2);
  assert.strictEqual(flights.length, 3);

  mgr.tourPrevious();
  assert.strictEqual(mgr._tourStepIndex, 1);
  assert.strictEqual(flights.length, 4);

  // Pause, then jump — a manual jump should implicitly resume.
  mgr.pauseTour();
  assert.strictEqual(mgr._isPaused, true);
  mgr.tourPrevious();
  assert.strictEqual(
    mgr._isPaused,
    false,
    'a manual jump implicitly un-pauses',
  );
  assert.strictEqual(mgr._tourStepIndex, 0);

  // Already at the first waypoint -> clamped.
  mgr.tourPrevious();
  assert.strictEqual(mgr._tourStepIndex, 0);

  mgr.stopTour();
  mgr.destroy();
});

test('setAutoCameraSpeed clamps to [0.25x, 4x] and scales tour flight duration inversely', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  assert.strictEqual(mgr._autoCameraSpeed, 1.0, 'default speed is 1x');
  assert.strictEqual(mgr.setAutoCameraSpeed(1.25), 1.25);
  assert.strictEqual(mgr.setAutoCameraSpeed(1.25), 1.56); // 1.25*1.25=1.5625 -> 2dp

  mgr._autoCameraSpeed = 10; // force past the ceiling to prove it clamps down
  assert.strictEqual(
    mgr.setAutoCameraSpeed(1),
    4.0,
    'clamps to the 4x ceiling',
  );
  mgr._autoCameraSpeed = 0.01;
  assert.strictEqual(
    mgr.setAutoCameraSpeed(1),
    0.25,
    'clamps to the 0.25x floor',
  );
  mgr.destroy();

  // Flight duration scales inversely with speed — compared as a ratio
  // against a matching default-speed run, rather than a hardcoded absolute
  // value, so this doesn't hinge on one fixture's incidental turn-floor
  // geometry (see _chooseTourShot's turn-duration floor).
  const runAt = (speed) => {
    freshEnv();
    const { GSRGlobeManager: GM } = loadFresh();
    const m = new GM('c', { keyboardFlight: false });
    const peak = { index: 5, time: 5, onsetTime: 2, amplitude: 1.0 };
    const { drawPoints, analyzer } = hotspotTourFixture(10, [peak]);
    m.currentDrawPoints = drawPoints;
    m.currentAnalyzer = analyzer;
    m.currentPeaks = analyzer.peaks;
    m.heightMetric = 'phasic';
    m.extrusionScale = 10;
    m.baseHeight = 2;
    m._autoCameraSpeed = speed;
    const flights = [];
    m.viewer.camera.flyTo = (opts) => flights.push(opts);
    m.onHotspotTourStep(() => {});
    m.startHotspotTour();
    m.stopTour();
    m.destroy();
    return flights[0].duration;
  };

  const normal = runAt(1.0);
  const fast = runAt(2.0);
  assert.ok(
    Math.abs(fast - normal / 2) < 1e-9,
    `2x speed halves the flight duration (normal=${normal}, fast=${fast})`,
  );

  const slow = runAt(0.5);
  assert.ok(
    Math.abs(slow - normal / 0.5) < 1e-9,
    `0.5x speed doubles the flight duration (normal=${normal}, slow=${slow})`,
  );
});

test('a hotspot flight glides straight and gently, and never turns faster than 65 degrees a second', () => {
  freshEnv();
  global.Cesium.EasingFunction = { SINUSOIDAL_IN_OUT: 'gentle' };
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const peak = { index: 5, time: 5, onsetTime: 2, amplitude: 1.0 };
  const { drawPoints, analyzer } = hotspotTourFixture(10, [peak]);
  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;
  mgr.heightMetric = 'phasic';
  // Facing south on a walk going north: 122 degrees to turn, either way.
  mgr.viewer.camera.heading = Math.PI;
  let flight;
  mgr.viewer.camera.flyTo = (options) => {
    flight = options;
  };
  mgr.startHotspotTour();
  assert.strictEqual(flight.easingFunction, 'gentle');
  assert.strictEqual(flight.maximumHeight, 0, 'no leap into the air');
  // Half way, a gentle flight turns pi/2 times faster than on average.
  const fastest = (122 / flight.duration) * (Math.PI / 2);
  assert.ok(Math.abs(fastest - 65) < 0.01, `${fastest} degrees a second`);
  mgr.stopTour();
  mgr.destroy();
});

/** Shared fixture for the obstruction-vs-turn side-selection tests below. */
function obstructionFixture() {
  const peak = { index: 5, time: 5, onsetTime: 2, amplitude: 1.0 };
  const { drawPoints, phasic, analyzer } = hotspotTourFixture(30, [peak]);
  return { n: 30, drawPoints, phasic, analyzer };
}

/**
 * Given a computed hotspot waypoint, plant `count` tall obstacle points from
 * "another leg of the track" directly along the +122° side's sightline
 * (same geometry _executeTourStep itself uses), each with a wall height
 * comfortably taller than the sightline at any point along it, so every one
 * registers as a real obstruction once _sightlineObstructionCount is height-
 * aware. Obstacle draw-points are appended far away by array INDEX (past the
 * ±8-sample exclusion window), so they read as unrelated track geometry, not
 * the hotspot's own local approach/departure; their phasic entries land at
 * fresh indices too, and `analyzer.phasic` is REPLACED (new array reference)
 * rather than mutated in place, so the manager's per-metric series cache
 * (keyed on array identity) doesn't serve a stale pre-obstacle snapshot.
 */
function plantObstaclesOnPlusSide(mgr, wp, drawPoints, phasic, count) {
  const wallHeight = 2 + 0.5 * 10; // baseHeight + phasic * extrusionScale
  const effH = Math.max(wallHeight + 14, 20);
  const backDistMeters = Math.max(90, effH * 2.2 + 70);
  const latRad = (wp.lat * Math.PI) / 180;
  const offsetPlusRad = ((wp.bearingDeg + 122) * Math.PI) / 180;
  const camLatPlus =
    wp.lat + (backDistMeters * Math.cos(offsetPlusRad)) / 111320.0;
  const camLonPlus =
    wp.lon +
    (backDistMeters * Math.sin(offsetPlusRad)) /
      (111320.0 * Math.max(0.1, Math.cos(latRad)));

  const ts = Array.from({ length: count }, (_, k) => 0.2 + k * 0.1);
  const obstacles = ts.map((t, k) => ({
    lat: camLatPlus + (wp.lat - camLatPlus) * t,
    lon: camLonPlus + (wp.lon - camLonPlus) * t,
    time: 500 + k,
    origIdx: drawPoints.length + k,
  }));
  mgr.currentDrawPoints = drawPoints.concat(obstacles);
  // A tall wall (val 10 -> height 2 + 10*10 = 102) clears the sightline
  // altitude everywhere along it (max ~77m, right by the camera).
  mgr.currentAnalyzer.phasic = phasic.concat(
    obstacles.map(() => ({ val: 10.0 })),
  );
}

test('_sightlineObstructionCount only counts an obstruction whose own wall height actually reaches the sightline', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  // Camera 100m due north of the target; a candidate obstruction sits
  // exactly halfway along that line, so the sightline there is at half the
  // camera's altitude above ground.
  const camLat = 51.5 + 100 / 111320;
  const camLon = -0.1;
  const camAlt = 40;
  const targetLat = 51.5;
  const targetLon = -0.1;
  const pts = [{ lat: (camLat + targetLat) / 2, lon: -0.1, origIdx: 0 }];
  const targetDrawIdx = 999; // far away by array index -> never excluded

  const lowCount = mgr._sightlineObstructionCount(
    pts,
    targetDrawIdx,
    camLat,
    camLon,
    camAlt,
    targetLat,
    targetLon,
    () => 2, // wall height 2 m, well under the ~20m sightline here
  );
  const tallCount = mgr._sightlineObstructionCount(
    pts,
    targetDrawIdx,
    camLat,
    camLon,
    camAlt,
    targetLat,
    targetLon,
    () => 52, // wall height 52 m, well above the ~20m sightline here
  );
  assert.strictEqual(
    lowCount,
    0,
    'a low wall well under the sightline does not obstruct',
  );
  assert.strictEqual(
    tallCount,
    1,
    'a tall wall poking above the sightline does obstruct',
  );

  mgr.destroy();
});

test('hotspot tour camera avoids a side that is severely obstructed, even against a favourable turn', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const { drawPoints, phasic, analyzer } = obstructionFixture();

  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;
  mgr.heightMetric = 'phasic';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;

  const [wp] = mgr._computeHotspotTourWaypoints();
  // 6 tall obstacle points cost 6*0.5 = 3.0 rad — enough to beat even the
  // ~2.02 rad (116°) turn cost of abandoning a heading primed onto this side.
  plantObstaclesOnPlusSide(mgr, wp, drawPoints, phasic, 6);

  const flights = [];
  mgr.viewer.camera.flyTo = (opts) => flights.push(opts);
  mgr.onHotspotTourStep(() => {});

  // Prime the camera heading to strongly favour the OBSTRUCTED (+122°) side
  // via turn-continuity alone — proving severe obstruction still overrides it.
  mgr.viewer.camera.heading = ((wp.bearingDeg + 122 + 180) * Math.PI) / 180;

  mgr.startHotspotTour();
  assert.strictEqual(flights.length, 1);

  const expectedClearHeading = ((wp.bearingDeg - 122 + 180) * Math.PI) / 180;
  const expectedObstructedHeading =
    ((wp.bearingDeg + 122 + 180) * Math.PI) / 180;
  assert.ok(
    circularDist(flights[0].orientation.heading, expectedClearHeading) <
      circularDist(flights[0].orientation.heading, expectedObstructedHeading),
    `picked the unobstructed side despite the primed heading favouring the blocked one (got ${flights[0].orientation.heading})`,
  );

  mgr.stopTour();
  mgr.destroy();
});

test('hotspot tour camera keeps a strongly favoured turn despite a couple of borderline obstruction points', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const { drawPoints, phasic, analyzer } = obstructionFixture();

  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;
  mgr.heightMetric = 'phasic';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;

  const [wp] = mgr._computeHotspotTourWaypoints();
  // Only 2 tall obstacle points cost 2*0.5 = 1.0 rad — turning is favoured
  // to dominate, so this should NOT be enough to justify a ~2.02 rad (116°)
  // turn away from a heading the camera already had.
  plantObstaclesOnPlusSide(mgr, wp, drawPoints, phasic, 2);

  const flights = [];
  mgr.viewer.camera.flyTo = (opts) => flights.push(opts);
  mgr.onHotspotTourStep(() => {});

  mgr.viewer.camera.heading = ((wp.bearingDeg + 122 + 180) * Math.PI) / 180;

  mgr.startHotspotTour();
  assert.strictEqual(flights.length, 1);

  const expectedClearHeading = ((wp.bearingDeg - 122 + 180) * Math.PI) / 180;
  const expectedObstructedHeading =
    ((wp.bearingDeg + 122 + 180) * Math.PI) / 180;
  assert.ok(
    circularDist(flights[0].orientation.heading, expectedObstructedHeading) <
      circularDist(flights[0].orientation.heading, expectedClearHeading),
    `kept the favoured heading rather than spinning around for a couple of borderline points (got ${flights[0].orientation.heading})`,
  );

  mgr.stopTour();
  mgr.destroy();
});

// ── Replay tour ────────────────────────────────────────────────────────────

/**
 * scrubEnv + the wall capture, plus just enough Cesium for the replay tour:
 * a Primitive that is `ready` and hands back a per-instance attribute object
 * (so `show` flips can be read back), CallbackProperty/ColorMaterialProperty
 * stand-ins, and a clock.onTick that records its listener. Returns
 * `{ seg, prims, entities, tick }` — `tick.fn` is the registered tick listener
 * (or null once removed); `prims` every wall Primitive built.
 */
function replayEnv() {
  const env = scrubEnv();
  const { seg } = installWallCapture();
  const c3Statics = global.Cesium.Cartesian3;
  global.Cesium.Cartesian3 = function (x, y, z) {
    Object.assign(this, { x, y, z });
  };
  Object.assign(global.Cesium.Cartesian3, c3Statics);
  global.Cesium.Cartesian3.fromDegreesArray = (flat) => {
    const out = [];
    for (let i = 0; i < flat.length; i += 2)
      out.push({ lon: flat[i], lat: flat[i + 1] });
    return out;
  };
  const colour = (_css, alpha = 1) => ({
    _css,
    alpha,
    withAlpha: (a) => colour(_css, a),
  });
  global.Cesium.Color.fromCssColorString = (css) => colour(css);
  global.Cesium.Color.TRANSPARENT = colour('transparent', 0);
  global.Cesium.ColorGeometryInstanceAttribute.toValue = (c) => c;
  global.Cesium.ShowGeometryInstanceAttribute = function (v) {
    this.value = [v ? 1 : 0];
  };
  global.Cesium.ShowGeometryInstanceAttribute.toValue = (v) => [v ? 1 : 0];
  const prims = [];
  global.Cesium.Primitive = function (opts) {
    const attrs = new Map();
    for (const inst of opts.geometryInstances) {
      attrs.set(inst.id, {
        show: inst.attributes.show?.value ?? [1],
        color: inst.attributes.color,
      });
    }
    const prim = {
      ready: true,
      instances: opts.geometryInstances,
      getGeometryInstanceAttributes: (id) => attrs.get(id),
      shownIds: () => [...attrs].filter(([, a]) => a.show[0] === 1).length,
    };
    prims.push(prim);
    return prim;
  };
  global.Cesium.CallbackProperty = function (fn) {
    this.getValue = fn;
  };
  global.Cesium.ColorMaterialProperty = function (c) {
    this.color = c;
  };
  const entities = [];
  env.viewer.entities.add = (e) => {
    entities.push(e);
    return e;
  };
  env.viewer.entities.remove = (e) => {
    const i = entities.indexOf(e);
    if (i !== -1) entities.splice(i, 1);
  };
  const tick = { fn: null };
  env.viewer.clock.onTick.addEventListener = (fn) => {
    tick.fn = fn;
    return () => {
      tick.fn = null;
    };
  };
  return { ...env, seg, prims, entities, tick };
}

/**
 * A straight north-going walk: `n` points 1 s apart, ~55 m per step, flat
 * phasic unless `phasic` given. Heights/colours vary nowhere, so the normal
 * (non-replay) wall merges into a single instance.
 */
function replayTrack(mgr, n, extra = {}) {
  mgr.currentDrawPoints = Array.from({ length: n }, (_, i) => ({
    lat: 51.5 + i * 0.0005,
    lon: -0.1,
    time: extra.times ? extra.times[i] : i,
    origIdx: i,
  }));
  mgr.currentAnalyzer = withJoin({
    raw: new Array(n).fill({}),
    phasic: new Array(n).fill({ val: 1 }),
    peaks: extra.peaks || [],
    memorableEvents: extra.memorableEvents || [],
    getCoordinates: (i) => ({ lat: 51.5 + i * 0.0005, lon: -0.1 }),
  });
  mgr.currentPeaks = mgr.currentAnalyzer.peaks;
  mgr.activeColoringMetric = 'phasic';
  mgr.flyToTrack = () => {};
}

test('startTour rebuilds the wall as one hidden instance per segment, with timings, and no ground path', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', {
    keyboardFlight: false,
    showGroundPath: true,
  });
  replayTrack(mgr, 10);

  mgr.startReplayTour();
  assert.strictEqual(mgr._isTouring, true);
  const prim = env.prims.at(-1);
  assert.strictEqual(prim.instances.length, 9, 'one instance per segment');
  assert.strictEqual(prim.shownIds(), 0, 'nothing drawn at the start');
  assert.strictEqual(mgr._replaySegs.length, 9);
  assert.deepStrictEqual(
    mgr._replaySegs.map((s) => [s.t0, s.t1]),
    Array.from({ length: 9 }, (_, i) => [i, i + 1]),
  );
  assert.ok(
    !env.entities.some((e) => e.name === 'Biomap Ground Path'),
    'ground path left out during the replay',
  );
  assert.ok(
    env.entities.some((e) => e.name === 'Biomap Replay Head'),
    'growing head wall added',
  );
  assert.ok(env.tick.fn, 'tick listener registered');
  mgr.stopTour();
  mgr.destroy();
});

test('_replayTick advances the clock at 20x real time, reveals passed segments and grows the head', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 60);
  const progress = [];
  mgr.onReplayTourProgress((p) => progress.push(p));

  mgr.startReplayTour();
  const prim = env.prims.at(-1);
  mgr._replayTick(1000); // first tick only sets the time base
  assert.strictEqual(mgr._replay.time, 0);
  mgr._replayTick(1100); // 0.1 s real -> 2 s walk
  assert.ok(Math.abs(mgr._replay.time - 2) < 1e-9, `${mgr._replay.time}`);
  mgr._replayTick(1225); // +0.125 s -> 4.5 s walk
  assert.ok(Math.abs(mgr._replay.time - 4.5) < 1e-9);
  assert.strictEqual(prim.shownIds(), 4, 'segments ending at 1..4 s shown');
  assert.strictEqual(mgr._replay.headSeg, mgr._replaySegs[4]);
  assert.ok(
    Math.abs(mgr._replay.tip.lat - (51.5 + 4.5 * 0.0005)) < 1e-12,
    'the tip is half way along it',
  );

  const head = progress.at(-1);
  assert.strictEqual(head.origIdx, 4);
  assert.ok(Math.abs(head.lat - (51.5 + 4.5 * 0.0005)) < 1e-12);

  // The head wall spans segment start -> clock position.
  const headEnt = env.entities.find((e) => e.name === 'Biomap Replay Head');
  const pos = headEnt.wall.positions.getValue();
  assert.strictEqual(pos.length, 2);
  assert.ok(Math.abs(pos[1].lat - (51.5 + 4.5 * 0.0005)) < 1e-12);

  // Paused: the clock holds.
  mgr.toggleTourPause();
  mgr._replayTick(2000);
  assert.ok(Math.abs(mgr._replay.time - 4.5) < 1e-9, 'paused clock holds');
  mgr.toggleTourPause();
  // Speed dial doubles the rate.
  mgr._autoCameraSpeed = 2;
  mgr._replayTick(2100);
  assert.ok(Math.abs(mgr._replay.time - 8.5) < 1e-9, `${mgr._replay.time}`);
  mgr.destroy();
});

test('the replay clock waits for the wall to finish compiling, and skips >15 s gaps', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  // 0..9 s, then a 100 s pause, then 110..119 s.
  const times = Array.from({ length: 20 }, (_, i) => (i < 10 ? i : 100 + i));
  replayTrack(mgr, 20, { times });

  mgr.startReplayTour();
  env.prims.at(-1).ready = false;
  mgr._replayTick(0);
  mgr._replayTick(200);
  assert.strictEqual(mgr._replay.time, 0, 'no progress while compiling');
  env.prims.at(-1).ready = true;
  mgr._replayTick(425); // +0.225 s -> 4.5 s
  mgr._replayTick(600); // -> 8 s
  assert.ok(Math.abs(mgr._replay.time - 8) < 1e-9);
  mgr._replayTick(700); // -> 10 s, inside the gap -> skipped to 110 s
  assert.strictEqual(mgr._replay.time, 110);
  mgr.destroy();
});

test('a paused replay puts the dot back on the wall tip after the pointer has moved or hidden it', () => {
  replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 60);
  mgr.startReplayTour();
  mgr._replay.time = 20.5;
  mgr._replayTick(0);
  const dot = () => [
    mgr.scrubEntity.show,
    mgr.scrubEntity.position.lat,
    mgr.scrubEntity.position.lon,
  ];
  const onTip = dot();
  assert.ok(Math.abs(onTip[1] - (51.5 + 20.5 * 0.0005)) < 1e-9);
  mgr.pauseTour();
  for (const elsewhere of [NaN, 51.7]) {
    mgr.setScrubPosition(elsewhere, -0.1);
    assert.notDeepStrictEqual(dot(), onTip);
    mgr._replayTick(16);
    assert.deepStrictEqual(dot(), onTip);
  }
  mgr.destroy();
});

test('peak markers and hotspot stars appear only once the replay reaches the place they are drawn at', () => {
  replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const peaks = [
    { index: 5, time: 5 },
    { index: 30, time: 30 },
  ];
  replayTrack(mgr, 60, { peaks });
  // Response delay 2 s: the markers sit where the walker was at 3 s and 28 s.
  mgr.currentAnalyzer.setResponseDelay(2);
  mgr.startReplayTour();
  // Stand-ins for the rendered markers (peaks.mjs tags each with its index).
  const circle5 = { _biomapPeakIndex: 0, show: true };
  const circle30 = { _biomapPeakIndex: 1, show: true };
  const star30 = { _biomapPeakIndex: 1, show: true };
  const label5 = { id: { _biomapPeakIndex: 0 }, show: true };
  mgr.peakEntities = [circle5, circle30];
  mgr.hotspotEntities = [star30];
  mgr._peakLabels = { length: 1, get: () => label5 };

  mgr._replay.time = 2.9;
  mgr._applyReplayReveal();
  assert.deepStrictEqual(
    [circle5.show, label5.show, circle30.show, star30.show],
    [false, false, false, false],
    'the place of the peak at 5 s (3 s, with a 2 s delay) not reached at 2.9 s',
  );
  mgr._replay.time = 3;
  mgr._applyReplayReveal();
  assert.deepStrictEqual(
    [circle5.show, label5.show, circle30.show, star30.show],
    [true, true, false, false],
  );
  mgr._replay.time = 28;
  mgr._applyReplayReveal();
  assert.deepStrictEqual([circle30.show, star30.show], [true, true]);
  mgr.destroy();
});

test('the replay fades the track by age, and its markers with it; a jump back brings them back', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  assert.strictEqual(mgr.trailSeconds, 300, 'gone after 5 minutes');
  mgr.trailSeconds = 100;
  const peaks = [
    { index: 100, time: 100 },
    { index: 290, time: 290 },
  ];
  replayTrack(mgr, 400, { peaks });
  mgr.startReplayTour();
  const red = () => global.Cesium.Color.fromCssColorString('#d10024');
  const circle = { _biomapPeakIndex: 0, color: red(), outlineColor: red() };
  const star = { _biomapPeakIndex: 1, fillColor: red(), outlineColor: red() };
  mgr.peakEntities = [circle];
  mgr.hotspotEntities = [star];

  const prim = env.prims.at(-1);
  // Opacity of the piece of track that ended at walk time t: 1 = as normal,
  // 0 = not drawn at all.
  const opacity = (t) => {
    const seg = mgr._replaySegs[t - 1];
    const { show, color } = prim.getGeometryInstanceAttributes(seg.id);
    return show[0] ? Number((color.alpha / seg.color.alpha).toFixed(3)) : 0;
  };
  const at = (time) => {
    mgr._replay.time = time;
    mgr._applyReplayReveal();
  };

  // Whole for the first 40 s, then thinner and thinner until gone at 100 s.
  at(300);
  assert.deepStrictEqual(
    [301, 300, 260, 230, 200, 1].map(opacity),
    [0, 1, 1, 0.5, 0, 0],
  );
  assert.deepStrictEqual([circle.show, star.show], [false, true]);
  assert.strictEqual(star.fillColor.alpha, 1);

  at(170);
  assert.deepStrictEqual(
    [171, 170, 130, 100, 70].map(opacity),
    [0, 1, 1, 0.5, 0],
  );
  assert.deepStrictEqual([circle.show, star.show], [true, false]);
  const circleOpacity = () => [circle.color.alpha, circle.outlineColor.alpha];
  assert.deepStrictEqual(circleOpacity(), [0.5, 0.5]);

  // A longer fade, then none at all, chosen while the replay runs.
  mgr.trailSeconds = 200;
  at(170);
  assert.deepStrictEqual([90, 50, 20].map(opacity), [1, 0.672, 0.422]);
  mgr.trailSeconds = Infinity;
  at(390);
  assert.deepStrictEqual([390, 100, 1].map(opacity), [1, 1, 1]);
  assert.deepStrictEqual([circle.show, star.show], [true, true]);
  assert.deepStrictEqual(circleOpacity(), [1, 1]);
  mgr.destroy();
});

test('tourNext/tourPrevious seek between hotspots (a few seconds early), hiding segments on a seek back', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const peaks = [
    { index: 20, time: 20 },
    { index: 40, time: 40 },
    { index: 45, time: 45, excluded: true },
  ];
  replayTrack(mgr, 60, {
    peaks,
    memorableEvents: [peaks[1], peaks[0], peaks[2]],
  });
  mgr.startReplayTour();
  const prim = env.prims.at(-1);

  mgr.tourNext();
  assert.strictEqual(
    mgr._replay.time,
    16,
    'first hotspot (20 s) less 4 s lead',
  );
  mgr.tourNext();
  assert.strictEqual(mgr._replay.time, 36);
  assert.strictEqual(prim.shownIds(), 36);
  mgr.tourNext();
  assert.strictEqual(
    mgr._replay.time,
    36,
    'excluded hotspot skipped; no-op past the last',
  );

  mgr.pauseTour();
  mgr.tourPrevious();
  assert.strictEqual(mgr._replay.time, 16);
  assert.strictEqual(mgr._isPaused, false, 'a jump un-pauses');
  assert.strictEqual(prim.shownIds(), 16, 'segments after 16 s hidden again');
  mgr.tourPrevious();
  assert.strictEqual(mgr._replay.time, 0, 'before the first hotspot -> start');
  assert.strictEqual(prim.shownIds(), 0);
  mgr.destroy();
});

test('chase camera aim height lags the wall height, so the camera does not bob with the GSR', () => {
  const env = replayEnv();
  global.Cesium.Cartesian3.fromDegrees = (lon, lat, h) => ({ lon, lat, h });
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 200);
  // Flat wall, then a sharp step up at 5 s.
  mgr.currentAnalyzer.phasic = Array.from({ length: 200 }, (_, i) => ({
    val: i < 5 ? 0 : 10,
  }));
  mgr.baseHeight = 2;
  mgr.extrusionScale = 8;
  const aims = [];
  env.viewer.camera.lookAt = (target) => aims.push(target.h);

  mgr.startReplayTour();
  mgr._replayTick(0);
  assert.strictEqual(aims[0], 1, 'first frame aims at mid-wall (2 m / 2)');
  let now = 0;
  const tick = () => {
    now += 50;
    mgr._replayTick(now);
  };
  while (mgr._replay.time < 6) tick();
  const stepAim = (2 + 10 * 8) / 2; // 41 m
  const afterStep = aims.at(-1);
  assert.ok(
    afterStep > 1 && afterStep < 10,
    `just past the step the aim has only started to rise (${afterStep})`,
  );
  // ~3 s of real time later it has mostly caught up.
  for (let k = 0; k < 60; k++) tick();
  assert.ok(
    aims.at(-1) > stepAim * 0.85 && aims.at(-1) <= stepAim,
    `caught up smoothly (${aims.at(-1)})`,
  );
  // Monotonic: no overshoot or bounce on the way up.
  for (let k = 1; k < aims.length; k++) assert.ok(aims[k] >= aims[k - 1]);
  mgr.destroy();
});

test('chase camera aims at the route averaged around the head, so uneven GPS spacing does not jerk it forwards and backwards', () => {
  const env = replayEnv();
  global.Cesium.Cartesian3.fromDegrees = (lon, lat, h) => ({ lon, lat, h });
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 200);
  // Points 1 s apart but alternately 0.3 and 1.7 steps apart on the ground:
  // the raw head alternates slow/fast every walk second.
  mgr.currentDrawPoints.forEach((p, i) => {
    p.lat = 51.5 + (i + (i % 2 ? 0.7 : 0)) * 0.0005;
  });
  const aims = [];
  const heads = [];
  env.viewer.camera.lookAt = (target) => aims.push(target.lat);
  mgr.onReplayTourProgress((p) => p && heads.push(p.lat));

  mgr.startReplayTour();
  let now = 0;
  // 25 ms frames at 20x = 0.5 walk s per frame, well away from the ends.
  for (let k = 0; k < 200; k++) {
    now += 25;
    mgr._replayTick(now);
  }
  const spread = (xs) => {
    const steps = xs.slice(40).map((x, i, a) => (i ? x - a[i - 1] : null));
    steps.shift();
    const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
    return Math.max(...steps.map((d) => Math.abs(d - mean))) / mean;
  };
  assert.ok(spread(heads) > 0.5, `raw head is jerky (${spread(heads)})`);
  assert.ok(spread(aims) < 0.05, `camera aim is smooth (${spread(aims)})`);
  mgr.destroy();
});

test('chase camera looks along the walk from one side and keeps the user zoom', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 60); // due north
  const looks = [];
  env.viewer.camera.lookAt = (_target, hpr) => looks.push(hpr);
  env.viewer.camera.heading = Math.PI / 2; // user was looking east

  mgr.startReplayTour();
  mgr._replayTick(0);
  // Due north, looking 58° left of travel -> heading -58° (≡ 302°).
  const want = (-58 * Math.PI) / 180;
  const d = Math.abs(
    ((looks[0].h - want + 3 * Math.PI) % (2 * Math.PI)) - Math.PI,
  );
  assert.ok(d < 1e-6, `first frame snaps to the chase heading (${looks[0].h})`);
  assert.strictEqual(looks[0].r, 260, 'default chase range');
  mgr._replayTick(100);
  // scrubEnv's Cartesian3.distance stub reports 500 m — read back as the
  // user's zoom.
  assert.strictEqual(looks[1].r, 500);
  mgr.destroy();
});

/** Run the replay in 25 ms frames, collecting each look-at's angles. */
function recordChase(env, mgr, frames) {
  const looks = [];
  env.viewer.camera.lookAt = (_target, hpr) => looks.push(hpr);
  mgr.startReplayTour();
  for (let k = 0; k < frames && mgr._replay; k++) mgr._replayTick(k * 25);
  return looks;
}
const degrees = (rad) => (rad * 180) / Math.PI;

test('chase camera holds still while the walker stands still and the GPS wanders', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 300);
  // North at 1.4 m/s, a stop from 100 s to 200 s, then north again. During the
  // stop the GPS wanders round the walker, up to 6 m off.
  mgr.currentDrawPoints.forEach((p, i) => {
    const stopped = i >= 100 && i < 200;
    const north = 1.4 * (i < 100 ? i : Math.max(100, i - 100));
    p.lat = 51.5 + (north + (stopped ? 6 * Math.cos(i * 0.4) : 0)) / 111320;
    p.lon = -0.1 + (stopped ? 6 * Math.sin(i * 0.4) : 0) / 69300;
  });
  const headings = recordChase(env, mgr, 590).map((l) => degrees(l.h));
  assert.ok(headings.length > 580);
  const swing = Math.max(...headings) - Math.min(...headings);
  assert.ok(
    swing < 10,
    `camera turned ${swing.toFixed(1)}° on a straight walk`,
  );
  mgr.destroy();
});

test('chase camera makes one smooth turn when the walk doubles back on itself', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 300);
  // North for 150 s, then back down the same street.
  mgr.currentDrawPoints.forEach((p, i) => {
    p.lat = 51.5 + (1.4 * (i < 150 ? i : 300 - i)) / 111320;
    p.lon = -0.1 + (0.5 * Math.sin(i)) / 69300;
  });
  const headings = recordChase(env, mgr, 590).map((l) => degrees(l.h));
  const steps = headings.slice(1).map((h, i) => h - headings[i]);
  const total = headings.at(-1) - headings[0];
  assert.ok(Math.abs(Math.abs(total) - 180) < 10, `turned ${total}° in all`);
  // One way only, bar the small wiggle in the line.
  const travelled = steps.reduce((sum, d) => sum + Math.abs(d), 0);
  assert.ok(travelled < 200, `${travelled}° of turning for a half turn`);
  // It gathers speed and slows down rather than starting with a jolt.
  const jolt = Math.max(
    ...steps.slice(1).map((d, i) => Math.abs(d - steps[i])),
  );
  assert.ok(jolt < 0.2, `turning speed jumped by ${jolt}° a frame`);
  mgr.destroy();
});

test('chase camera keeps its tilt for the whole replay, and takes on a tilt or drag by the user', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 400);
  const camera = env.viewer.camera;
  const looks = [];
  // Like Cesium: the angles read back are a hair off the ones asked for.
  camera.lookAt = (_target, hpr) => {
    looks.push(hpr);
    camera.heading = hpr.h + 0.00004;
    camera.pitch = hpr.p - 0.00004;
  };
  mgr.startReplayTour();
  let now = 0;
  const run = (frames) => {
    for (let k = 0; k < frames; k++) {
      now += 25;
      mgr._replayTick(now);
    }
  };
  run(600);
  assert.ok(Math.abs(degrees(looks.at(-1).p) + 28) < 1e-6, 'tilt unchanged');

  camera.pitch -= 0.3;
  camera.heading += 0.5;
  const before = looks.at(-1);
  run(1);
  assert.ok(Math.abs(looks.at(-1).p - (before.p - 0.3)) < 1e-9, 'tilt sticks');
  assert.ok(looks.at(-1).h - before.h > 0.45, 'drag shows straight away');
  run(100);
  assert.ok(Math.abs(looks.at(-1).p - (before.p - 0.3)) < 1e-9);
  assert.ok(looks.at(-1).h - before.h < 0.2, 'drag is steered back');
  mgr.destroy();
});

test('starting the replay stops a flight that is still landing', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 60);
  let flying = true;
  env.viewer.camera.cancelFlight = () => {
    flying = false;
  };
  mgr.startReplayTour();
  assert.strictEqual(flying, false);
  assert.strictEqual(mgr._tourMode, 'replay');
  mgr.destroy();
});

test("the wall's growing tip is never without a shape, so Cesium keeps its shader programs", () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  // A gap in the recording at 10 s, so for a while there is no piece to grow.
  const times = Array.from({ length: 60 }, (_, i) => (i < 10 ? i : i + 60));
  replayTrack(mgr, 60, { times });
  mgr.startReplayTour();
  const { wall } = env.entities.find((e) => e.name === 'Biomap Replay Head');
  const look = (time) => {
    mgr._replay.time = time;
    mgr._applyReplayReveal();
    return {
      shape: wall.positions.getValue(),
      heights: wall.maximumHeights.getValue(),
      alpha: wall.material.color.getValue().alpha,
    };
  };
  // Just begun, a hair into a new piece, and in the gap: there, but unseen.
  for (const time of [0, 4.0001, 40]) {
    const { shape, heights, alpha } = look(time);
    assert.strictEqual(shape.length, 2, `a shape at ${time} s`);
    assert.notDeepStrictEqual(shape[0], shape[1]);
    assert.ok(heights.every((h) => h > 0));
    assert.strictEqual(alpha, 0, `not seen at ${time} s`);
  }
  // 5 cm into a new piece the dot has moved on, so the wall must be there too.
  assert.ok(look(4.001).alpha > 0, 'seen once there is a tip to draw');
  mgr.destroy();
});

test('the near wall hides the far one, but a fading wall in a replay hides nothing', () => {
  const env = replayEnv();
  let viewerOptions;
  global.Cesium.Viewer = function (_id, options) {
    viewerOptions = options;
    return env.viewer;
  };
  global.Cesium.BlendingState = { ALPHA_BLEND: 'see-through' };
  const looks = [];
  global.Cesium.PerInstanceColorAppearance = function (look) {
    looks.push(look);
  };
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  assert.strictEqual(
    viewerOptions.orderIndependentTranslucency,
    false,
    "without Cesium's own blending, which is too slow in full screen",
  );
  replayTrack(mgr, 10);
  mgr._refreshTrack();
  assert.strictEqual(looks.at(-1).translucent, false);
  assert.strictEqual(looks.at(-1).renderState.blending, 'see-through');
  mgr.startReplayTour();
  assert.strictEqual(looks.at(-1).translucent, true);
  mgr.stopTour();
  assert.strictEqual(looks.at(-1).translucent, false);
  mgr.destroy();
});

test("the walker moves by the pictures' own times, not by when the code runs", () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 60);
  mgr.startReplayTour();
  global.document.timeline = { currentTime: 5000 };
  env.tick.fn();
  global.document.timeline.currentTime = 5100;
  env.tick.fn();
  // 0.1 s between the pictures is 2 s of walk at 20x.
  assert.ok(Math.abs(mgr._replay.time - 2) < 1e-9, `${mgr._replay.time}`);
  mgr.destroy();
});

test('the dot and the wall tip are placed in the same frame as the camera', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 60);
  mgr.startReplayTour();
  const order = [];
  env.viewer.camera.lookAt = () => order.push('camera');
  mgr.setScrubPosition = () => order.push('dot');
  env.viewer.dataSourceDisplay = { update: () => order.push('placed') };
  mgr._replayTick(0);
  assert.deepStrictEqual(order, ['camera', 'dot', 'placed']);
  mgr.destroy();
});

test('reaching the end stops the replay and restores the normal merged wall', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 10);
  const progress = [];
  mgr.onReplayTourProgress((p) => progress.push(p));
  let flewOut = false;
  mgr.flyToTrack = (stop) => {
    flewOut = stop === false;
  };

  mgr.startReplayTour();
  mgr._replayTick(0);
  mgr._replayTick(250); // 5 s
  mgr._replayTick(500); // 10 s >= end (9 s)
  assert.strictEqual(mgr._isTouring, false);
  assert.strictEqual(mgr._replay, null);
  assert.strictEqual(env.tick.fn, null, 'tick listener removed');
  assert.strictEqual(progress.at(-1), null, 'stop reported');
  assert.ok(flewOut, 'flies back out to the whole-track view');
  assert.strictEqual(env.prims.at(-1).instances.length, 1, 'merged wall back');
  assert.ok(
    !env.entities.some((e) => e.name === 'Biomap Replay Head'),
    'head wall removed',
  );
  assert.strictEqual(env.viewer.camera._transform, 'IDENTITY');
  mgr.destroy();
});

test('setScrubPosition auto-resolves height from drawn track when not explicitly provided', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  mgr.currentDrawPoints = [
    { lat: 51.5, lon: -0.1, time: 0, origIdx: 0 },
    { lat: 51.51, lon: -0.11, time: 1, origIdx: 1 },
  ];
  mgr.currentAnalyzer = withJoin({
    raw: [{}, {}],
    phasic: [{ val: 5 }, { val: 10 }],
  });
  mgr.extrusionScale = 5;
  mgr.baseHeight = 2;

  // With explicit height
  mgr.setScrubPosition(51.5, -0.1, 40);
  assert.strictEqual(mgr.scrubEntity.show, true);

  // Without explicit height (auto-resolved from nearest draw point origIdx 1: baseHeight 2 + 10 * 5 = 52)
  mgr.setScrubPosition(51.51, -0.11);
  assert.strictEqual(mgr.scrubEntity.show, true);

  mgr.destroy();
});

test('the two tours replace each other, and the shared controls follow whichever is running', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 60);
  const flights = [];
  env.viewer.camera.flyTo = (opts) => flights.push(opts);
  const hotspotStops = [];
  mgr.onHotspotTourStep((_i, _n, wp) => {
    if (!wp) hotspotStops.push(true);
  });

  assert.strictEqual(mgr.toggleHotspotTour(), true);
  assert.strictEqual(mgr._tourMode, 'hotspot');
  assert.strictEqual(mgr._replay, null, 'hotspot tour keeps the full wall');
  mgr.tourNext();
  assert.strictEqual(mgr._tourStepIndex, 1, 'arrows hop hotspot waypoints');

  // Replay button while the hotspot tour runs: switches over.
  assert.strictEqual(mgr.toggleReplayTour(), true);
  assert.strictEqual(mgr._tourMode, 'replay');
  assert.strictEqual(hotspotStops.length, 1, 'hotspot tour stopped');
  assert.strictEqual(mgr._tourStepTimeout, null);
  assert.ok(mgr._replay, 'replay running');

  // And back: the replay is torn down (full wall rebuilt) first.
  assert.strictEqual(mgr.toggleHotspotTour(), true);
  assert.strictEqual(mgr._tourMode, 'hotspot');
  assert.strictEqual(mgr._replay, null);
  assert.strictEqual(env.tick.fn, null, 'replay tick removed');
  assert.strictEqual(env.prims.at(-1).instances.length, 1, 'merged wall back');

  // Toggling the running tour's own button stops it.
  assert.strictEqual(mgr.toggleHotspotTour(), false);
  assert.strictEqual(mgr._tourMode, null);
  mgr.destroy();
});

test('orbit and replay tour hold continuous rendering while they run, then hand back to render-on-demand', () => {
  const env = replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', {
    keyboardFlight: false,
    requestRenderMode: true,
  });
  replayTrack(mgr, 10);
  const scene = env.viewer.scene;

  for (const [start, stop] of [
    ['startReplayTour', 'stopTour'],
    ['startOrbit', 'stopOrbit'],
  ]) {
    scene.requestRenderMode = true;
    mgr[start]();
    assert.strictEqual(scene.requestRenderMode, false, `${start}: continuous`);
    assert.strictEqual(mgr._renderHeld, true);
    mgr._wakeRenderLoop();
    assert.strictEqual(mgr._idleRenderTimer, null, `${start}: no idle-retire`);
    mgr[stop]();
    assert.strictEqual(scene.requestRenderMode, true, `${stop}: on-demand`);
    assert.strictEqual(mgr._renderHeld, false);
  }
  mgr.destroy();
});

test('startOrbit, setViewPerspective, and destroy cancel an active tour', () => {
  replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 3);

  mgr.startReplayTour();
  assert.strictEqual(mgr._isTouring, true);

  // setViewPerspective stops tour
  mgr.setViewPerspective('top');
  assert.strictEqual(mgr._isTouring, false);

  mgr.startReplayTour();
  assert.strictEqual(mgr._isTouring, true);

  // startOrbit stops tour
  mgr.startOrbit();
  assert.strictEqual(mgr._isTouring, false);
  mgr.stopOrbit();

  mgr.startReplayTour();
  assert.strictEqual(mgr._isTouring, true);

  // destroy stops tour
  mgr.destroy();
  assert.strictEqual(mgr._isTouring, false);
});

test('renderData with empty or null analyzer clears all entities and resets state', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  let cleared = 0;
  mgr.clearAll = () => {
    cleared++;
  };

  mgr.currentDrawPoints = [{ lat: 51.5, lon: -0.1 }];
  mgr.currentPeaks = [{ index: 0 }];

  // Call with empty analyzer
  mgr.renderData({ raw: [] }, {});
  assert.strictEqual(cleared, 1, 'clearAll called on empty analyzer');
  assert.strictEqual(mgr.currentDrawPoints.length, 0);
  assert.strictEqual(mgr.currentPeaks.length, 0);

  // Call with null analyzer
  mgr.renderData(null, {});
  assert.strictEqual(cleared, 2, 'clearAll called on null analyzer');

  mgr.destroy();
});

test('camera pitch clamping constrains pitch within [-89.9°, -10.0°] and cleans up on destroy', () => {
  const { viewer } = freshEnv();
  const { GSRGlobeManager } = loadFresh();

  let setViewArgs = null;
  viewer.camera.setView = (args) => {
    setViewArgs = args;
  };
  viewer.camera.heading = 1.23;

  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });

  // 1. Pitch level with ground (0.0 rad / 0°) -> clamped to -10.0°
  viewer.camera.pitch = 0.0;
  mgr._enforceCameraPitchBounds();
  assert.ok(setViewArgs, 'setView called when pitch is level with ground');
  const expectedMaxPitch = Cesium.Math.toRadians(-10.0);
  assert.ok(
    Math.abs(setViewArgs.orientation.pitch - expectedMaxPitch) < 1e-6,
    'clamped to -10° max pitch',
  );
  assert.strictEqual(setViewArgs.orientation.heading, 1.23);
  assert.strictEqual(setViewArgs.orientation.roll, 0.0);

  // 2. Pitch pointing upward (+0.2 rad / sky) -> clamped to -10.0°
  setViewArgs = null;
  viewer.camera.pitch = 0.2;
  mgr._enforceCameraPitchBounds();
  assert.ok(setViewArgs, 'setView called when pitch is looking at sky');
  assert.ok(Math.abs(setViewArgs.orientation.pitch - expectedMaxPitch) < 1e-6);

  // 3. Pitch beyond straight down (-1.5708 rad / -90°) -> clamped to -89.9°
  setViewArgs = null;
  viewer.camera.pitch = -1.57079632679;
  mgr._enforceCameraPitchBounds();
  assert.ok(setViewArgs, 'setView called when pitch is straight down');
  const expectedMinPitch = Cesium.Math.toRadians(-89.9);
  assert.ok(Math.abs(setViewArgs.orientation.pitch - expectedMinPitch) < 1e-6);

  // 4. In-bounds pitch (-0.785 rad / -45°) -> no setView call
  setViewArgs = null;
  viewer.camera.pitch = Cesium.Math.toRadians(-45.0);
  mgr._enforceCameraPitchBounds();
  assert.strictEqual(
    setViewArgs,
    null,
    'no setView needed when pitch is within safe bounds',
  );

  // 5. destroy unregisters preRender pitch clamp listener
  let pitchClampRemoved = false;
  mgr._cameraControls._pitchClampRemover = () => {
    pitchClampRemoved = true;
  };
  mgr.destroy();
  assert.strictEqual(
    pitchClampRemoved,
    true,
    'pitch clamp listener cleaned up on destroy',
  );
  assert.strictEqual(mgr._cameraControls._pitchClampRemover, null);
});

// ── Voice notes during a tour (manager.tourVoice) ───────────────────────────

/** A stand-in for the voice note media/globe3d_media.mjs puts on the manager. */
function fakeVoice(mgr, walkTime) {
  const calls = [];
  const voice = {
    calls,
    at: walkTime,
    done: null,
    walkTime: () => voice.at,
    pause: () => calls.push('pause'),
    resume: () => calls.push('resume'),
    stop: () => {
      calls.push('stop');
      mgr.tourVoice = null;
    },
    whenDone: (cb) => {
      voice.done = cb;
    },
  };
  mgr.tourVoice = voice;
  return voice;
}

test('the replay clock follows a voice note, and pause, resume, jump and stop reach it', () => {
  replayEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  replayTrack(mgr, 60);
  const pauses = [];
  mgr.onTourPauseChange((paused) => pauses.push(paused));

  mgr.startReplayTour();
  mgr._replayTick(1000);
  mgr._replayTick(1250); // 5 s into the walk
  let voice = fakeVoice(mgr, 3);
  mgr._replayTick(1300);
  assert.strictEqual(mgr._replay.time, 3, 'goes back to where the note starts');
  voice.at = 4.2;
  mgr._replayTick(1550);
  assert.strictEqual(mgr._replay.time, 4.2, 'then goes at its pace');
  mgr.setAutoCameraSpeed(4);
  assert.strictEqual(mgr._replaySpeed(), 1, 'heard at real speed');
  mgr.setAutoCameraSpeed(1);
  voice.at = null; // over, but not cleared away yet
  mgr._replayTick(1650);
  assert.ok(mgr._replay.time > 4.2, 'a finished note never holds the clock');

  mgr.toggleTourPause();
  mgr.toggleTourPause();
  assert.deepStrictEqual(voice.calls, ['pause', 'resume']);
  assert.deepStrictEqual(pauses, [true, false]);

  mgr.pauseTour();
  mgr.tourPrevious(); // sets a paused tour going again
  assert.deepStrictEqual(voice.calls.slice(2), ['pause', 'stop']);
  assert.deepStrictEqual(pauses, [true, false, true, false]);

  voice = fakeVoice(mgr, 3);
  mgr.stopTour();
  assert.deepStrictEqual(voice.calls, ['stop']);
  mgr.destroy();
});

test('a hotspot tour waits for the voice note at a stop, and only that stop', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const peaks = [2, 5, 8].map((time) => ({
    index: time,
    time,
    onsetTime: time - 1,
    amplitude: 1.0,
  }));
  const { drawPoints, analyzer } = hotspotTourFixture(10, peaks);
  mgr.currentDrawPoints = drawPoints;
  mgr.currentAnalyzer = analyzer;
  mgr.currentPeaks = analyzer.peaks;
  mgr.heightMetric = 'phasic';
  mgr.extrusionScale = 10;
  mgr.baseHeight = 2;
  let flight = null;
  mgr.viewer.camera.flyTo = (opts) => {
    flight = opts;
  };

  mgr.startHotspotTour();
  const voice = fakeVoice(mgr, 2);
  flight.complete();
  t.mock.timers.tick(10000);
  assert.strictEqual(mgr._tourStepIndex, 0, 'still there while it plays');

  mgr.tourVoice = null;
  voice.done();
  assert.strictEqual(mgr._tourStepIndex, 1, 'moves on when it is over');
  voice.done();
  assert.strictEqual(mgr._tourStepIndex, 1, 'a late call moves nothing');

  mgr.stopTour();
  mgr.destroy();
});

test('Group B regressions: clear on <2 points, building style guard, replay toggle reveal, negative clockTime', async () => {
  const { AnalyzerTimeFormat } = await import(
    '../../src/signal/analyzer_time_format.mjs'
  );
  assert.strictEqual(AnalyzerTimeFormat.clockTime(0, -2), '−0:02');
  assert.strictEqual(AnalyzerTimeFormat.clockTime(0, -65), '−1:05');

  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('g', { keyboardFlight: false });
  let cleared = 0;
  mgr.clearAll = () => {
    cleared++;
  };
  mgr.currentPeaks = [{ index: 0 }];
  mgr.renderData({ peaks: [{ index: 0 }] }, {}, { drawPoints: [] });
  assert.strictEqual(cleared, 1);
  assert.deepStrictEqual(mgr.currentPeaks, []);

  // Building style change while buildings are off does not draw buildings.
  let built = 0;
  mgr.show3DBuildings = false;
  mgr.cachedOsmJson = { elements: [] };
  mgr.renderOsm3DBuildings = () => {
    built++;
  };
  mgr.apply3DBuildingStyle('realistic');
  assert.strictEqual(built, 0);

  // Toggles re-apply replay reveal during replay.
  let reveals = 0;
  mgr._replay = { time: 5 };
  mgr._applyReplayReveal = () => {
    reveals++;
  };
  mgr.currentAnalyzer = { raw: [] };
  mgr.currentPeaks = [];
  mgr._renderPeakSpires = () => {};
  mgr._renderHotspots = () => {};
  mgr.clearPeakEntities = () => {};
  mgr.clearHotspotEntities = () => {};
  mgr.togglePeaks(true);
  mgr.toggleHotspots(true);
  assert.strictEqual(reveals, 2);
});

test('Wave 2: setViewPerspective and renderData clear stop orbit and tour cleanly', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr.viewer = {
    camera: {
      heading: 0,
      position: {},
      flyTo: () => {},
      flyToBoundingSphere: () => {},
    },
    scene: { requestRender: () => {} },
    entities: { removeAll: () => {} },
  };
  let stops = 0;
  let orbits = 0;
  mgr.stopTour = () => {
    stops++;
  };
  mgr.stopOrbit = () => {
    orbits++;
  };
  mgr.clearAll = () => {};

  mgr.setViewPerspective('3d');
  assert.strictEqual(stops, 1);
  assert.strictEqual(orbits, 1);

  mgr.renderData({ peaks: [] }, {}, { drawPoints: [] });
  assert.strictEqual(stops, 2);
  assert.strictEqual(orbits, 2);
});

test('stopOrbit: does not throw when viewer is null while orbiting', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr._isOrbiting = true;
  mgr.viewer = null;
  assert.doesNotThrow(() => mgr.stopOrbit());
  assert.strictEqual(mgr._isOrbiting, false);
});

test('a walk with too few places clears the markers of the walk before it', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  mgr._notifyWarn = () => {};
  mgr.clearAll = () => {};
  mgr.currentPeaks = [{ index: 0 }];
  const raw = [{ time: 0, val: 1 }];
  mgr.renderData(
    withJoin({ raw, peaks: [{ index: 0 }] }),
    {},
    {
      drawPoints: [{ lat: 51.5, lon: -0.1, time: 0, origIdx: 0 }],
    },
  );
  assert.deepStrictEqual(mgr.currentPeaks, []);
  mgr.destroy();
});

test('the last place on a walk faces the way the walk was going', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const east = Array.from({ length: 10 }, (_, i) => ({
    lat: 51.5,
    lon: -0.1 + i * 0.001,
  }));
  for (const idx of [0, 5, 9]) {
    const bearing = mgr._trackBearingAt(east, idx, 3);
    assert.ok(Math.abs(bearing - 90) < 0.1, `${bearing}° at place ${idx}`);
  }
  assert.strictEqual(mgr._trackBearingAt(east.slice(0, 1), 0, 3), 0);
  mgr.destroy();
});

test('changing the background map in 3D tells the page which one is shown', () => {
  freshEnv();
  const { GSRGlobeManager } = loadFresh();
  const mgr = new GSRGlobeManager('c', { keyboardFlight: false });
  const told = [];
  mgr.onBasemapChange = (type) => told.push(type);
  mgr.setBasemap('satellite');
  assert.deepStrictEqual(told, ['satellite']);

  mgr._notifyWarn = () => {};
  mgr._createImageryProvider = () => {
    throw new Error('no such map');
  };
  mgr.setBasemap('street');
  assert.deepStrictEqual(told, ['satellite'], 'not when it could not change');
  mgr.destroy();
});
