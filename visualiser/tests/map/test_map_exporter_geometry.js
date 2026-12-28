/**
 * Gap-fill unit tests for map_exporter.mjs (GSRMapExporter) — the pure
 * SVG-string/color helper methods NOT already exercised by the existing
 * isoband/SVG-export test files (test_isoband_boundary_closure.js,
 * test_isoband_map_edge.js, test_masked_grid_isobands.js,
 * test_svg_vector_surface.js, test_rf_svg_export.js, test_osm_hard_shapes.js,
 * test_isoband_svg_renders.js already cover: _surface, _pathD, _pathBBox,
 * _expandCanvasForIsobands, _pathEl, _render, _rfFluid, _getProjection).
 *
 * The pure ring/boundary geometry that used to live here (_toLoop,
 * _buildRectangleLoop, _traceMaskBoundary, _smoothLoopPoints,
 * _recomputeSmoothNormals, _tangentExtrapolate) moved to
 * contour_ring_geometry.mjs (ContourRingGeometry) — see
 * test_contour_ring_geometry.js. _clipCellIsoband (and its tests) were
 * removed entirely: dead code from a superseded per-cell isoband-clipping
 * approach, with zero call sites anywhere once the ring+closure approach in
 * _buildVectorIsobands became the real implementation.
 *
 * This file covers what's left on GSRMapExporter: _surfaceColour,
 * _esc, _img.
 *
 * NOT covered here (left for a Tier-D-style DOM/async pass, if/when that's
 * done): exportToSvg, _validate, _gather, _tiles, _inlineImg, _saveExport,
 * _vectors, _markers, _dotSvg, _labelSvg — these orchestrate a live Leaflet
 * map, DOM tile images, and file-save I/O rather than doing pure computation.
 *
 * Run: node --test tests/map/test_map_exporter_geometry.js
 */

const assert = require('node:assert');
const test = require('node:test');

const { GSRMapExporter } = require('../../src/map/map_exporter.mjs');

// ── _surfaceColour ──────────────────────────────────────────────────────
test("_surfaceColour: the Collective surface is exported in the map's own gradient", () => {
  const colour = (gradient, ratio) =>
    GSRMapExporter._surfaceColour({ mgr: { gradient } }, ratio);
  assert.strictEqual(colour('greenRed', 0), '#00ff00');
  assert.strictEqual(colour('greenRed', 1), '#ff0000');
  assert.strictEqual(colour('blueRed', 0), '#2166ac');
  assert.strictEqual(colour('blueRed', 1), '#c81428');
});

// ── _esc / _img ──────────────────────────────────────────────────────────
test('_esc: escapes the 4 XML-significant characters', () => {
  assert.strictEqual(
    GSRMapExporter._esc(`<a href="x">&'y'</a>`),
    '&lt;a href=&quot;x&quot;&gt;&amp;&#39;y&#39;&lt;/a&gt;',
  );
});

test('_esc: null/undefined become an empty string, not the literal "null"/"undefined"', () => {
  assert.strictEqual(GSRMapExporter._esc(null), '');
  assert.strictEqual(GSRMapExporter._esc(undefined), '');
});

test('_esc: non-string values are stringified first', () => {
  assert.strictEqual(GSRMapExporter._esc(42), '42');
});

test('_img: builds an <image> tag with both href and xlink:href escaped identically', () => {
  const svg = GSRMapExporter._img(1, 2, 3, 4, 'http://x.test/a&b.png');
  assert.ok(svg.includes('href="http://x.test/a&amp;b.png"'));
  assert.ok(svg.includes('xlink:href="http://x.test/a&amp;b.png"'));
  assert.ok(svg.includes('x="1" y="2" width="3" height="4"'));
});

// ── _buildVectorMesh ────────────────────────────────────────────────────
test('_buildVectorMesh: a second export follows a changed hillshade strength', () => {
  const surfaceData = {
    grid: [
      [0, 1, 4],
      [1, 3, 6],
      [2, 5, 8],
    ],
    minVal: 0,
    maxVal: 8,
    bounds: { minLat: 51, maxLat: 51.01, minLon: 0, maxLon: 0.01 },
    sortedVals: [0, 1, 1, 2, 3, 4, 5, 6, 8],
  };
  const meshAt = (_hillshadeStrength, data) =>
    GSRMapExporter._buildVectorMesh(
      {
        mgr: { _hillshadeStrength },
        project: ([lat, lon]) => ({ x: lon * 1000, y: lat * 1000 }),
      },
      data,
    );

  const flat = meshAt(0, surfaceData);
  const shaded = meshAt(1, surfaceData);
  assert.strictEqual(flat.length, 9);
  assert.notDeepStrictEqual(shaded, flat);
  assert.deepStrictEqual(shaded, meshAt(1, { ...surfaceData }));
  assert.deepStrictEqual(meshAt(0, surfaceData), flat);
});

test('GSRMapExporter._parseLatLng: parses array and object coordinates', () => {
  // Array format
  const arrayFormat = [51.5, -0.1];
  const parsed1 = GSRMapExporter._parseLatLng(arrayFormat);
  assert.strictEqual(parsed1.lat, 51.5);
  assert.strictEqual(parsed1.lon, -0.1);

  // Object format with lat/lon
  const objectFormat1 = { lat: 51.5, lon: -0.1 };
  const parsed2 = GSRMapExporter._parseLatLng(objectFormat1);
  assert.strictEqual(parsed2.lat, 51.5);
  assert.strictEqual(parsed2.lon, -0.1);

  // Object format with lat/lng
  const objectFormat2 = { lat: 51.5, lng: -0.1 };
  const parsed3 = GSRMapExporter._parseLatLng(objectFormat2);
  assert.strictEqual(parsed3.lat, 51.5);
  assert.strictEqual(parsed3.lon, -0.1);

  // Fallbacks
  const emptyParsed = GSRMapExporter._parseLatLng(null);
  assert.strictEqual(emptyParsed.lat, 0);
  assert.strictEqual(emptyParsed.lon, 0);
});
