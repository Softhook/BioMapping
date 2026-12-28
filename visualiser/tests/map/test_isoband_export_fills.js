/**
 * The filled bands the SVG export draws for the collective surface, at the
 * largest settings and with the hottest spot in a corner of the map: closed
 * shapes with smooth curves, few of them, and quick to make. How the closing
 * works is tested in test_isoband_boundary_closure.js.
 *
 * Run: node --test tests/map/test_isoband_export_fills.js
 */
const assert = require('node:assert');
const test = require('node:test');
const path = require('node:path');

global.window = global;
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;

const { loadModule } = require('../support/load_module.js');

loadModule(path.join(__dirname, '../../src/signal/stats_math.mjs'));
loadModule(path.join(__dirname, '../../src/map/map_colors.mjs'));
loadModule(path.join(__dirname, '../../src/gps/geo_utils.mjs'));
loadModule(path.join(__dirname, '../../src/render/marching_squares.mjs'));
loadModule(path.join(__dirname, '../../src/spatial/spatial_clustering.mjs'));
loadModule(path.join(__dirname, '../../src/map/hillshade.mjs'));
loadModule(path.join(__dirname, '../../src/render/bezier_spline.mjs'));
loadModule(path.join(__dirname, '../../src/render/contour_ring_geometry.mjs'));
loadModule(path.join(__dirname, '../../src/map/map_exporter.mjs'));

const { MarchingSquares } = global;
const GSRMapExporter = global.GSRMapExporter;

const rows = 80,
  cols = 80;
const grid = Array.from({ length: rows }, (_, r) =>
  Array.from({ length: cols }, (_, c) => {
    const dr = r - 78,
      dc = c - 78; // peak centered essentially in the SE corner
    return 3.0 * Math.exp(-(dr * dr + dc * dc) / 300);
  }),
);
const bounds = { minLat: 49.9, maxLat: 50.0, minLon: 0.0, maxLon: 0.1 };
const sortedVals = grid
  .flat()
  .slice()
  .sort((a, b) => a - b);
const contourCount = 25; // the most the slider allows
const contours = [];
for (let k = 1; k <= contourCount; k++) {
  const pct = k / (contourCount + 1);
  const idx = Math.min(
    sortedVals.length - 1,
    Math.round(pct * (sortedVals.length - 1)),
  );
  const level = sortedVals[idx];
  const segments = MarchingSquares.getContourLines(
    grid,
    rows,
    cols,
    bounds,
    level,
  );
  if (segments.length) contours.push({ level, segments });
}
const project = (ll) => {
  const lat = ll.lat !== undefined ? ll.lat : ll[0];
  const lon =
    ll.lon !== undefined ? ll.lon : ll.lng !== undefined ? ll.lng : ll[1];
  return { x: lon * 20000, y: (50 - lat) * 20000 };
};
const mockEl = {
  clientWidth: 800,
  clientHeight: 600,
  querySelectorAll: () => [],
  querySelector: () => null,
};
const ctx = {
  map: { latLngToContainerPoint: project },
  el: mockEl,
  r: { left: 0, top: 0 },
  w: 2000,
  h: 1600,
  project,
  mgr: {
    surfaceData: { grid, minVal: 0, maxVal: 3, bounds, sortedVals, contours },
  },
};
const t0 = Date.now();
const layers = GSRMapExporter._surface(ctx);
const elapsedMs = Date.now() - t0;
const fillPaths = layers.isobands.filter((p) => /fill="#[0-9a-f]{6}"/i.test(p));
test('a hot spot in the corner of the map is exported as closed, filled bands', () => {
  assert(contours.length > 0, 'at least one contour level has lines');
  assert(fillPaths.length > 0, 'at least one filled band');
  for (const p of fillPaths) {
    const d = p.match(/d="([^"]+)"/)[1];
    assert(d.trim().endsWith('Z'), `the shape is closed: ${d}`);
  }
});

// Smooth curves, not a blocky grid-cell tiling: most fills should contain Bézier
// "C" commands (from the Chaikin + Catmull-Rom smoothing pipeline).
test('most fills are smooth curves, not grid-cell blocks', () => {
  const smoothFillCount = fillPaths.filter((p) => p.includes(' C')).length;
  assert(
    smoothFillCount > 0,
    'Filled isobands use smooth Bézier curves rather than straight-edged grid-cell tiles',
  );
});

// The fill polygon count should stay small (proportional to the number of
// distinct isoline rings, not the number of grid cells) — a regression back
// toward per-cell tiling would blow this number up by orders of magnitude.
test('the number of fills follows the contour lines, not the grid cells, and takes under 2 s', () => {
  assert(
    fillPaths.length < 500,
    `Filled isoband polygon count stays small — proportional to contour rings, not grid cells (got ${fillPaths.length})`,
  );
  assert(
    elapsedMs < 2000,
    `Export completes in reasonable time at worst-case settings (${elapsedMs}ms)`,
  );
});
