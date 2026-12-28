/**
 * GSRMapManager.drawOsmShapes() — the "OSM Layers" polygon overlay
 * (manager/osm.mjs). It groups fetched OSM ways/relations into three
 * multi-ring L.polygon layers: park (green), water (blue), building.
 *
 * The point of these tests: the overlay's park/water classification is
 * shared with the enrichment metrics (OSMEnricher.isGreenSpace /
 * isWaterSpace), so a polygon drawn green MUST also be the polygon that
 * counts toward green_pct / in_park, and one drawn blue toward dist_water —
 * they can't drift apart the way the old hand-inlined tag list did.
 *
 * Run: node --test tests/map/test_osm_overlay.js  (or `npm test` for the whole suite)
 */

const test = require('node:test');
const { readDemoWalk } = require('../support/local_track.js');
const assert = require('node:assert');
const { bootApp } = require('../support/boot_app.js');

const STYLE_FILL = { park: '#52b788', water: '#90e0ef', building: '#9a8c98' };

async function capturePolys(fn) {
  const { window } = await bootApp();
  window.setup();
  const mgr = window.AppState.mapManager;
  mgr.map = mgr.map || {};
  const calls = [];
  const polylines = [];
  window.L.polygon = (rings, style) => {
    calls.push({ rings, style });
    return {
      addTo() {
        return this;
      },
    };
  };
  window.L.polyline = (lines, style) => {
    polylines.push({ lines, style });
    return {
      addTo() {
        return this;
      },
    };
  };
  fn(mgr, window);
  // { park: <ringCount>, water: <ringCount>, building: <ringCount> }
  const byCat = { park: 0, water: 0, building: 0 };
  for (const c of calls) {
    const cat = Object.keys(STYLE_FILL).find(
      (k) => STYLE_FILL[k] === c.style?.fillColor,
    );
    if (cat) byCat[cat] += c.rings.length;
  }
  // Not enumerable, so the existing deepStrictEqual checks stay as they are.
  Object.defineProperty(byCat, 'lines', { value: polylines });
  return byCat;
}

const way = (id, tags) => ({
  type: 'way',
  id,
  tags,
  coordinates: [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 1 },
    { lat: 1, lon: 1 },
    { lat: 0, lon: 0 },
  ],
});

test('drawOsmShapes: a wetland is drawn as park (green) — it is green space, matching in_park / green_pct', async () => {
  const byCat = await capturePolys((mgr) =>
    mgr.drawOsmShapes({
      ways: [way('w', { natural: 'wetland' })],
      relations: [],
    }),
  );
  assert.strictEqual(
    byCat.park,
    1,
    'wetland ring drawn in the green/park layer',
  );
  assert.strictEqual(
    byCat.water,
    0,
    'wetland is not ALSO drawn blue (overlay paints one colour; green wins)',
  );
});

test('drawOsmShapes: a playground is drawn as NOTHING — it is not green space', async () => {
  const byCat = await capturePolys((mgr) =>
    mgr.drawOsmShapes({
      ways: [way('p', { leisure: 'playground' })],
      relations: [],
    }),
  );
  assert.strictEqual(
    byCat.park + byCat.water + byCat.building,
    0,
    'leisure=playground produces no overlay polygon at all',
  );
});

test('drawOsmShapes: park / lake / building each land in their own layer', async () => {
  const byCat = await capturePolys((mgr) =>
    mgr.drawOsmShapes({
      ways: [
        way('pk', { leisure: 'park' }),
        way('lk', { natural: 'water' }),
        way('bl', { building: 'yes' }),
        way('pg', { leisure: 'playground' }), // excluded
      ],
      relations: [],
    }),
  );
  assert.deepStrictEqual(byCat, { park: 1, water: 1, building: 1 });
});

test('drawOsmShapes: an open waterway is drawn as a line, never as a filled shape', async () => {
  const openWay = (id, tags) => ({
    type: 'way',
    id,
    tags,
    nodes: [1, 2, 3],
    coordinates: [
      { lat: 0, lon: 0 },
      { lat: 0, lon: 1 },
      { lat: 1, lon: 1 },
    ],
  });
  const byCat = await capturePolys((mgr) =>
    mgr.drawOsmShapes({
      ways: [
        openWay('st', { waterway: 'stream' }),
        openWay('pk', { leisure: 'park' }), // incomplete outline: left out
      ],
      relations: [],
    }),
  );
  assert.deepStrictEqual(byCat, { park: 0, water: 0, building: 0 });
  assert.strictEqual(byCat.lines.length, 1, 'one line layer');
  assert.strictEqual(byCat.lines[0].lines.length, 1, 'only the stream');
  assert.strictEqual(byCat.lines[0].lines[0].length, 3);
  assert.strictEqual(byCat.lines[0].style.fillColor, undefined);
});

test('a map colour that needs road data falls back to GSR when the walk has none', async () => {
  const { bootApp } = require('../support/boot_app.js');
  const { window, document } = await bootApp();
  window.setup();
  const { AppState, GSRTrackManager: TM, GSRUI } = window;
  TM._addParsedTrack(readDemoWalk(), 'plain', 'plain.csv');
  TM.switchActiveTrack('plain');
  assert.ok(!AppState.analyzer.isEnriched);
  const select = document.getElementById('mapColoringMetric');
  const choose = (metric) => {
    for (const o of select.options) o.disabled = false;
    select.value = metric;
    AppState.mapManager.activeColoringMetric = metric;
    GSRUI.refreshOsmControls();
    return [select.value, AppState.mapManager.activeColoringMetric];
  };
  assert.deepStrictEqual(choose('roadClass'), ['gsr', 'gsr']);
  assert.deepStrictEqual(choose('phasic'), ['phasic', 'phasic'], 'kept');
});

test('the Labels and Hotspots buttons hide what they name, and labels make room for the stars', async () => {
  const { bootApp } = require('../support/boot_app.js');
  const { window, document } = await bootApp();
  window.setup();
  const { mapManager } = window.AppState;
  const map = document.getElementById(mapManager.containerId);
  const hidden = (what) => map.classList.contains(`hide-map-${what}`);
  let laidOut = 0;
  mapManager.relayoutPeakLabels = () => laidOut++;
  for (const show of [false, true]) {
    mapManager.toggleLabels(show);
    assert.strictEqual(hidden('labels'), !show);
    mapManager.togglePeaks(show);
    assert.strictEqual(hidden('peaks'), !show);
    const before = laidOut;
    mapManager.toggleHotspots(show);
    assert.strictEqual(hidden('hotspots'), !show);
    assert.strictEqual(laidOut, before + 1);
  }
});
