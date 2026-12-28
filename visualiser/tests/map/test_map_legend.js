/**
 * Unit tests for map legend rendering (updateLegend, map/manager/legend.mjs) in single and collective modes.
 *
 * Run: node --test tests/map/test_map_legend.js
 */

const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');

test('Map Legend: single mode - default gsr metric', async () => {
  const { window, document } = await bootApp();
  window.setup();

  const legendDiv = document.createElement('div');
  window.AppState.mapManager._legendControl = {
    getContainer: () => legendDiv,
  };

  // Set viewMode to single
  window.AppState.viewMode = 'single';
  window.AppState.mapManager.activeColoringMetric = 'gsr';
  window.AppState.mapManager._legendMinVal = 1.2;
  window.AppState.mapManager._legendMaxVal = 4.8;

  window.AppState.mapManager.updateLegend();

  const html = legendDiv.innerHTML;
  assert.ok(html.includes('GSR Signal'), 'Should contain GSR Signal title');
  // The unit is shown once, after the max value only.
  assert.ok(html.includes('<span>1.2</span>'), 'Min value has no unit');
  assert.ok(html.includes('<span>4.8 μS</span>'), 'Max value carries unit');
  assert.ok(html.includes('hsl(120,90%,50%)'), 'Should use correct HSL green');
});

test('Map Legend: single mode - units per metric, max end only', async () => {
  const { window, document } = await bootApp();
  window.setup();

  const legendDiv = document.createElement('div');
  window.AppState.mapManager._legendControl = {
    getContainer: () => legendDiv,
  };
  window.AppState.viewMode = 'single';
  window.AppState.mapManager._legendMinVal = 0;
  window.AppState.mapManager._legendMaxVal = 2;

  const expected = {
    peakDensity: '2.0 /min',
    arousalIndex: '2.0 z',
    phasicAUC: '2.0 μS·s',
    distWater: '2.0 m',
    greenPct: '2.0%',
    ndvi: '2.0<', // NDVI is unitless
    em_fog: '2.0<',
  };
  for (const [metric, maxLabel] of Object.entries(expected)) {
    window.AppState.mapManager.activeColoringMetric = metric;
    window.AppState.mapManager.updateLegend();
    const html = legendDiv.innerHTML;
    assert.ok(html.includes(`<span>${maxLabel}`), `${metric}: ${maxLabel}`);
    assert.ok(html.includes('<span>0.0</span>'), `${metric}: min unitless`);
  }
});

test('Map Legend: single mode - em_fog metric', async () => {
  const { window, document } = await bootApp();
  window.setup();

  const legendDiv = document.createElement('div');
  window.AppState.mapManager._legendControl = {
    getContainer: () => legendDiv,
  };

  window.AppState.viewMode = 'single';
  window.AppState.mapManager.activeColoringMetric = 'em_fog';
  window.AppState.mapManager._legendMinVal = 10;
  window.AppState.mapManager._legendMaxVal = 90;

  window.AppState.mapManager.updateLegend();

  const html = legendDiv.innerHTML;
  assert.ok(
    html.includes('EM Fog Index (0-100)'),
    'Should contain EM Fog Index title',
  );
  assert.ok(html.includes('10'), 'Should display min value');
  assert.ok(html.includes('90'), 'Should display max value');
  assert.ok(html.includes('hsl(220,90%,55%)'), 'Should use EM Fog start color');
  assert.ok(html.includes('hsl(300,90%,55%)'), 'Should use EM Fog end color');
});

test('Map Legend: single mode - OSM distance/canopy metrics use their own gradients', async () => {
  const { window, document } = await bootApp();
  window.setup();

  const legendDiv = document.createElement('div');
  window.AppState.mapManager._legendControl = {
    getContainer: () => legendDiv,
  };

  window.AppState.viewMode = 'single';
  window.AppState.mapManager._legendMinVal = 0;
  window.AppState.mapManager._legendMaxVal = 100;

  const cases = [
    ['distGreen', 'hsl(130,70%,45%)', 'hsl(35,30%,45%)'],
    ['canopyPct', 'hsl(95,25%,55%)', 'hsl(135,80%,33%)'],
    ['distWater', 'hsl(200,80%,45%)', 'hsl(30,80%,45%)'],
  ];
  for (const [metric, start, end] of cases) {
    window.AppState.mapManager.activeColoringMetric = metric;
    window.AppState.mapManager.updateLegend();
    const html = legendDiv.innerHTML;
    assert.ok(
      html.includes(start),
      `${metric} legend should use its start colour ${start}`,
    );
    assert.ok(
      html.includes(end),
      `${metric} legend should use its end colour ${end}`,
    );
  }
});

test('Map Legend: collective mode - Phasic AUC topography', async () => {
  const { window, document } = await bootApp();
  window.setup();

  const legendDiv = document.createElement('div');
  window.AppState.mapManager._legendControl = {
    getContainer: () => legendDiv,
  };

  window.AppState.viewMode = 'collective';
  window.AppState.mapManager._collectiveTopographySource = 'auc';
  window.AppState.mapManager._legendMinVal = 0.5;
  window.AppState.mapManager._legendMaxVal = 2.5;

  window.AppState.mapManager.updateLegend();

  const html = legendDiv.innerHTML;
  assert.ok(
    html.includes('Phasic AUC (ISCR)'),
    'Should contain Phasic AUC title',
  );
  // Both ends share one precision (from the larger end), so 0.5 not 0.500;
  // the unit is shown once, after the max value only.
  assert.ok(html.includes('<span>0.5</span>'), 'Min value has no unit');
  assert.ok(html.includes('<span>2.5 μS·s</span>'), 'Max value carries unit');
});

test('Map Legend: with Normalise Tracks on, no surface is labelled in μS or per minute', () => {
  const { GSR_CONST } = require('../../src/core/constants.mjs');
  const { topographyUnit } = require('../../src/map/manager/legend.mjs');
  for (const [source, { unit }] of Object.entries(
    GSR_CONST.TOPOGRAPHY_SOURCES,
  )) {
    assert.strictEqual(topographyUnit(source, false), unit, source);
    // Peak Arousal Hotspots has no unit either way.
    assert.strictEqual(topographyUnit(source, true), unit && 'z', source);
  }
});

test('Map Legend: the Collective key follows the Normalise Tracks setting of the drawn surface', async () => {
  const { window, document } = await bootApp();
  window.setup();
  const mm = window.AppState.mapManager;
  const legendDiv = document.createElement('div');
  mm._legendControl = { getContainer: () => legendDiv };
  window.AppState.viewMode = 'collective';
  const manager = {
    generateContourSurface: () => ({
      contours: [],
      grid: [[0]],
      minVal: -0.5,
      maxVal: 0.7,
      bounds: { minLat: 51.5, maxLat: 51.51, minLon: -0.1, maxLon: -0.09 },
      sortedVals: [],
    }),
  };
  const keyFor = (params) => {
    mm.renderContours(manager, params);
    mm.updateLegend();
    return [...legendDiv.querySelectorAll('.legend-labels span')].map(
      (s) => s.textContent,
    );
  };
  const topographySource = 'peak_density';
  assert.deepStrictEqual(keyFor({ topographySource, normalizeZScore: true }), [
    '-0.500',
    '0.700 z',
  ]);
  assert.deepStrictEqual(keyFor({ topographySource, normalizeZScore: false }), [
    '-0.500',
    '0.700 /min',
  ]);
  // Left out, the surface is normalised, so the key must say so.
  assert.deepStrictEqual(keyFor({ topographySource }), ['-0.500', '0.700 z']);
});

test('Collective contour lines give their level in the same unit as the key', async () => {
  const { window } = await bootApp();
  window.setup();
  const mm = window.AppState.mapManager;
  const [a, b, c] = [51.5, 51.501, 51.502].map((lat) => ({ lat, lon: -0.1 }));
  const segments = [
    [a, b],
    [b, c],
  ];
  const manager = {
    generateContourSurface: () => ({
      contours: [{ level: 0.25, segments }],
      grid: [], // no shading: the test page can't paint
      minVal: -0.5,
      maxVal: 0.7,
      bounds: { minLat: 51.5, maxLat: 51.51, minLon: -0.1, maxLon: -0.09 },
      sortedVals: [],
    }),
  };
  const realPolyline = L.polyline;
  const labels = [];
  L.polyline = () => ({ bindTooltip: (t) => labels.push(t), addTo() {} });
  try {
    for (const normalizeZScore of [true, false])
      mm.renderContours(manager, {
        topographySource: 'peak_density',
        normalizeZScore,
      });
  } finally {
    L.polyline = realPolyline;
  }
  assert.deepStrictEqual(labels, ['Level: 0.250 z', 'Level: 0.250 /min']);
});

test('GSRUI.drawRegressionScatterPlot: data source resolution matches viewMode', async () => {
  const { window } = await bootApp();
  window.setup();

  const fakeCanvas = window.document.createElement('canvas');
  fakeCanvas.width = 100;
  fakeCanvas.height = 100;
  // Mock clientWidth/clientHeight so the resize check passes
  Object.defineProperties(fakeCanvas, {
    clientWidth: { value: 100 },
    clientHeight: { value: 100 },
  });
  window.document.getElementById('regressionCanvas').replaceWith(fakeCanvas);
  fakeCanvas.id = 'regressionCanvas';

  // Stub drawRegressionScatter to verify the parameters it was called with
  let lastX = null,
    _lastY = null;
  window.GSRUI.drawRegressionScatter = (_canvas, xVals, yVals) => {
    lastX = xVals;
    _lastY = yVals;
  };

  // Mock cached stats on single track and collective manager
  window.AppState.analyzer._cachedEnvStats = {
    allData: [
      { osm_green_pct_50m: 10, phasic: 1.5, tonic: 1.0 },
      { osm_green_pct_50m: 20, phasic: 2.0, tonic: 1.2 },
    ],
  };
  window.AppState.collectiveManager._cachedEnvStats = {
    allData: [
      { osm_green_pct_50m: 40, phasic: 5.5, tonic: 3.0 },
      { osm_green_pct_50m: 50, phasic: 6.0, tonic: 3.2 },
      { osm_green_pct_50m: 60, phasic: 6.5, tonic: 3.4 },
    ],
  };

  // 1. Single Mode
  window.AppState.viewMode = 'single';
  window.GSRUI.drawRegressionScatterPlot();

  assert.strictEqual(lastX.length, 2, 'Should resolve to single-track cache');
  assert.strictEqual(lastX[0], 10);
  assert.strictEqual(lastX[1], 20);

  // 2. Collective Mode
  window.AppState.viewMode = 'collective';
  window.GSRUI.drawRegressionScatterPlot();

  assert.strictEqual(
    lastX.length,
    3,
    'Should resolve to collective-track cache',
  );
  assert.strictEqual(lastX[0], 40);
  assert.strictEqual(lastX[1], 50);
  assert.strictEqual(lastX[2], 60);
});

test('GSRUI._percentileSorted: robust axis-clip bounds used by the regression scatter', async () => {
  const { window } = await bootApp();
  const PS = window.GSRUI._percentileSorted;

  assert.strictEqual(PS([], 0.5), 0, 'empty array → 0');
  assert.strictEqual(PS([7], 0.5), 7, 'singleton → the value');

  const asc = Array.from({ length: 101 }, (_, i) => i); // 0..100
  assert.strictEqual(PS(asc, 0), 0, '0th percentile is the min');
  assert.strictEqual(PS(asc, 1), 100, '100th percentile is the max');
  assert.strictEqual(PS(asc, 0.5), 50, 'median of 0..100 is 50');
  assert.strictEqual(PS(asc, 0.02), 2, '2nd percentile clips low outliers');
  assert.strictEqual(PS(asc, 0.98), 98, '98th percentile clips high outliers');

  assert.strictEqual(
    PS([10, 20, 30, 40], 0.5),
    25,
    'sorted median by interpolation',
  );
});

test('GSRUI.drawRegressionScatter: continuous X plots points + trend + badge, binary X draws per-group boxes, empty data plots nothing (fake 2D context)', async () => {
  const { window } = await bootApp();
  // jsdom has no real canvas 2D context — record calls on a permissive stub so
  // the drawing logic (percentile clip, density loop, binary box-and-whisker
  // branch, badge) is exercised end to end.
  const calls = [];
  const ctx = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === 'measureText') return () => ({ width: 20 });
        if (prop === 'canvas') return { width: 300, height: 200 };
        return (...args) => {
          calls.push([prop, ...args]);
        };
      },
      set: () => true,
    },
  );
  const canvas = { width: 300, height: 200, getContext: () => ctx };

  const opsFor = (fn) => {
    calls.length = 0;
    fn();
    return calls.map((c) => c[0]);
  };

  const xCont = Array.from(
    { length: 500 },
    (_, i) => (i % 97) + (i > 480 ? 5000 : 0),
  ); // + a few spikes
  const yCont = Array.from(
    { length: 500 },
    (_, i) => Math.sin(i / 11) + (i % 5) * 0.2,
  );
  const contOps = opsFor(() =>
    window.GSRUI.drawRegressionScatter(
      canvas,
      xCont,
      yCont,
      0.01,
      1,
      0.04,
      'X',
      'Y',
      false,
    ),
  );
  assert.ok(
    contOps.includes('arc'),
    'continuous path plots point markers (ctx.arc)',
  );
  assert.ok(
    contOps.includes('fillText'),
    'continuous path draws axis labels / R² badge (ctx.fillText)',
  );
  assert.ok(
    contOps.includes('stroke') || contOps.includes('lineTo'),
    'continuous path draws the OLS trend line',
  );

  const xBin = Array.from({ length: 400 }, (_, i) => (i % 3 === 0 ? 1 : 0));
  const yBin = Array.from({ length: 400 }, (_, i) =>
    i % 3 === 0 ? 2 + (i % 7) * 0.1 : 1 + (i % 7) * 0.1,
  );
  const binOps = opsFor(() =>
    window.GSRUI.drawRegressionScatter(
      canvas,
      xBin,
      yBin,
      0.9,
      1,
      0.2,
      'In Park',
      'Phasic',
      true,
    ),
  );
  assert.ok(
    binOps.filter((o) => o === 'rect' || o === 'fillRect' || o === 'strokeRect')
      .length >= 2,
    'binary path draws a box-and-whisker box per group (>= 2 rect ops)',
  );
  assert.ok(
    binOps.includes('fillText'),
    'binary path still draws the point-biserial r badge',
  );

  const emptyOps = opsFor(() =>
    window.GSRUI.drawRegressionScatter(
      canvas,
      [],
      [],
      0,
      0,
      0,
      'X',
      'Y',
      false,
    ),
  );
  assert.ok(
    !emptyOps.includes('arc'),
    'empty data path plots no point markers',
  );
});

test('Map Legend: a key with a middle number spreads its three labels out', async () => {
  const { window, document } = await bootApp();
  window.setup();
  const legendDiv = document.createElement('div');
  const { mapManager } = window.AppState;
  mapManager._legendControl = { getContainer: () => legendDiv };
  mapManager.updateLegend();
  const labels = legendDiv.querySelector('.legend-labels');
  assert.strictEqual(
    labels.classList.contains('with-middle'),
    labels.children.length === 3,
  );

  const walk = require('../support/local_track.js').readDemoWalk();
  window.GSRTrackManager._addParsedTrack(walk, 'w', 'w.csv');
  window.GSRTrackManager.switchActiveTrack('w');
  mapManager.updateLegend();
  const withWalk = legendDiv.querySelector('.legend-labels');
  assert.strictEqual(withWalk.children.length, 3, 'low, middle and high');
  assert.ok(withWalk.classList.contains('with-middle'));
});
