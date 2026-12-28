/**
 * Unit tests for the extracted 3D-globe helper modules under src/map/globe3d/:
 *   - exporters.mjs   (CZML / KML builders, pure — no viewer)
 *   - rf_expanse.mjs  (volumetric RF slug primitive)
 *   - buildings.mjs   (OSM footprint extrusion primitive)
 *
 * exporters run with no Cesium; rf/buildings use a tiny geometry-counting stub.
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

// ES-module migration: a converted file's .js sibling is deleted when its
// .mjs is written (convert_file.js --write) — same .js/.mjs resolution
// rule as tests/support/load_module.js.
const G3D = (f) =>
  require(path.join(__dirname, '..', '..', 'src', 'map', 'globe3d', f));
const { GSRGlobe3DExport } = G3D('exporters.mjs');

// ── tiny Cesium stub for the geometry modules ─────────────────────────────
function stubCesium() {
  const counts = {
    GeometryInstance: 0,
    EllipsoidGeometry: 0,
    PolygonGeometry: 0,
    WallGeometry: 0,
    PolygonOutlineGeometry: 0,
    Primitive: 0,
    PrimitiveCollection: 0,
  };
  global.Cesium = {
    Cartesian3: Object.assign(
      function (x, y, z) {
        return { x, y, z };
      },
      {
        fromDegrees: (lon, lat, h) => ({ lon, lat, h: h || 0 }),
        fromDegreesArray: (a) => a.slice(),
      },
    ),
    Color: Object.assign(
      function (r, g, b, a) {
        return { r, g, b, a };
      },
      {
        fromCssColorString: (s) => ({
          _css: s,
          withAlpha(a) {
            return { _css: s, a };
          },
        }),
      },
    ),
    ColorGeometryInstanceAttribute: { fromColor: (c) => c },
    EllipsoidGeometry: function (o) {
      counts.EllipsoidGeometry++;
      this._o = o;
    },
    PolygonGeometry: function (o) {
      counts.PolygonGeometry++;
      this._o = o;
    },
    WallGeometry: function (o) {
      counts.WallGeometry++;
      this._o = o;
    },
    PolygonOutlineGeometry: function (o) {
      counts.PolygonOutlineGeometry++;
      this._o = o;
    },
    PolygonHierarchy: function (p) {
      this.positions = p;
    },
    GeometryInstance: function (o) {
      counts.GeometryInstance++;
      Object.assign(this, o);
    },
    Primitive: function (o) {
      counts.Primitive++;
      this._o = o;
      this.geometryInstances = o.geometryInstances;
    },
    PrimitiveCollection: function () {
      counts.PrimitiveCollection++;
      this._prims = [];
      this.add = (p) => {
        this._prims.push(p);
        return p;
      };
      this.destroy = () => {};
      this.isDestroyed = () => false;
    },
    PerInstanceColorAppearance: function (o) {
      this._o = o;
    },
    Transforms: { eastNorthUpToFixedFrame: () => ({}) },
  };
  global.Cesium.PerInstanceColorAppearance.VERTEX_FORMAT = {};
  return counts;
}
function clearCesium() {
  delete global.Cesium;
}

// A 4-point track; phasic drives the extruded height.
const analyzer = {
  raw: [{ gsr: 1 }, { gsr: 2 }, { gsr: 3 }, { gsr: 4 }],
  phasic: [{ val: 0 }, { val: 1 }, { val: 2 }, { val: 3 }],
  em_fog: [{ val: 10 }, { val: 20 }, { val: 30 }, { val: 40 }],
};
const drawPoints = [
  { lat: 51.5, lon: -0.1, origIdx: 0 },
  { lat: 51.501, lon: -0.101, origIdx: 1 },
  { lat: 51.502, lon: -0.102, origIdx: 2 },
  { lat: 51.503, lon: -0.103, origIdx: 3 },
];

test('buildCzml: one extruded wall entity, heights = base + max(0,val)*scale', () => {
  const czml = GSRGlobe3DExport.buildCzml(analyzer, drawPoints, {
    metric: 'phasic',
    baseHeight: 2,
    extrusionScale: 10,
  });
  const doc = JSON.parse(czml);
  assert.strictEqual(doc[0].id, 'document');
  const wall = doc[1].wall;
  // 4 points × [lon,lat,0]
  assert.deepStrictEqual(
    wall.positions.cartographicDegrees,
    [-0.1, 51.5, 0, -0.101, 51.501, 0, -0.102, 51.502, 0, -0.103, 51.503, 0],
  );
  assert.deepStrictEqual(wall.minimumHeights, [0, 0, 0, 0]);
  // phasic 0,1,2,3 -> 2 + val*10
  assert.deepStrictEqual(wall.maximumHeights, [2, 12, 22, 32]);
});

test('buildKml: extruded LineString, "lon,lat,height" lines, Google-Earth flags', () => {
  const kml = GSRGlobe3DExport.buildKml(analyzer, drawPoints, {
    metric: 'phasic',
    baseHeight: 0,
    extrusionScale: 5,
  });
  assert.match(kml, /<extrude>1<\/extrude>/);
  assert.match(kml, /<altitudeMode>relativeToGround<\/altitudeMode>/);
  // phasic 2 -> height 10.0
  assert.match(kml, /-0\.102,51\.502,10\.0/);
  assert.ok(kml.trim().endsWith('</kml>'));
});

test('resolveSeries: derived field, then raw-GSR fallback for an unknown metric', () => {
  assert.deepStrictEqual(
    GSRGlobe3DExport.resolveSeries(analyzer, 'em_fog'),
    [10, 20, 30, 40],
  );
  assert.deepStrictEqual(
    GSRGlobe3DExport.resolveSeries(analyzer, 'roadClass'),
    [1, 2, 3, 4],
  );
});

test('exported wall is flat where the cuffs were off, as on screen', () => {
  // The readings of rows 1 and 2 were taken with the cuffs off.
  const cuffsOff = {
    ...analyzer,
    phasic: [{ val: 1 }, { val: 9 }, { val: 9 }, { val: 1 }],
    gsrConnectedMask: Uint8Array.from([1, 0, 0, 1]),
  };
  const heights = (metric, a = cuffsOff) => {
    const opts = { metric, baseHeight: 2, extrusionScale: 10 };
    const wall = JSON.parse(GSRGlobe3DExport.buildCzml(a, drawPoints, opts))[1]
      .wall;
    const kml = GSRGlobe3DExport.buildKml(a, drawPoints, opts);
    const fromKml = [...kml.matchAll(/^-0\.\d+,51\.\d+,([\d.]+)$/gm)];
    assert.deepStrictEqual(
      fromKml.map((m) => Number(m[1])),
      wall.maximumHeights,
    );
    return wall.maximumHeights;
  };
  assert.deepStrictEqual(heights('phasic'), [12, 2, 2, 12]);
  assert.deepStrictEqual(heights('gsr'), [12, 2, 2, 42]);
  // Not a skin reading, so the cuffs make no difference.
  assert.deepStrictEqual(heights('em_fog'), [102, 202, 302, 402]);
  // A place shows the reading that came later: the gap moves back with it.
  const delayed = {
    ...cuffsOff,
    raw: cuffsOff.raw.map((d, time) => ({ ...d, time })),
    responseDelay: 1,
    readingAt: (i) => (i + 1 < 4 ? i + 1 : -1),
  };
  assert.deepStrictEqual(heights('phasic', delayed), [2, 2, 12, 2]);
});

test('motionEffort is not shifted by electrodermal ResponseDelay in 3D export or 3D globe, and empty motionEffort does not fall back to raw GSR', () => {
  const { GSRGlobeBase } = G3D('globe3d_base.mjs');
  const delayedAnalyzer = {
    responseDelay: 2,
    sampleRate: 1,
    raw: [
      { time: 0, gsr: 1 },
      { time: 1, gsr: 2 },
      { time: 2, gsr: 3 },
      { time: 3, gsr: 4 },
    ],
    phasic: [
      { time: 0, val: 10 },
      { time: 1, val: 20 },
      { time: 2, val: 30 },
      { time: 3, val: 40 },
    ],
    motionEffort: [
      { time: 0, val: 5 },
      { time: 1, val: 15 },
      { time: 2, val: 25 },
      { time: 3, val: 35 },
    ],
    readingAt(i) {
      return i + 2 < 4 ? i + 2 : -1;
    },
  };

  // Phasic shifts by responseDelay; motionEffort stays unshifted.
  assert.deepStrictEqual(
    GSRGlobe3DExport.resolveSeries(delayedAnalyzer, 'phasic'),
    [30, 40, null, null],
  );
  assert.deepStrictEqual(
    GSRGlobe3DExport.resolveSeries(delayedAnalyzer, 'motionEffort'),
    [5, 15, 25, 35],
  );

  const stubGlobe = Object.create(GSRGlobeBase.prototype);
  assert.deepStrictEqual(
    stubGlobe._getMetricSeries(delayedAnalyzer, 'motionEffort'),
    [5, 15, 25, 35],
  );

  // Non-motion track: empty motionEffort must return nulls, not raw GSR [1,2,3,4].
  const noMotionAnalyzer = {
    ...delayedAnalyzer,
    motionEffort: [],
  };
  assert.deepStrictEqual(
    GSRGlobe3DExport.resolveSeries(noMotionAnalyzer, 'motionEffort'),
    [null, null, null, null],
  );
  stubGlobe._invalidateMetricSeriesCache();
  assert.deepStrictEqual(
    stubGlobe._getMetricSeries(noMotionAnalyzer, 'motionEffort'),
    [null, null, null, null],
  );
});

test('defaults are applied when opts omit baseHeight / extrusionScale / metric', () => {
  const doc = JSON.parse(GSRGlobe3DExport.buildCzml(analyzer, drawPoints, {}));
  const h = doc[1].wall.maximumHeights;
  // default metric 'phasic' (0,1,2,3), base 2.0, scale 8.0
  assert.deepStrictEqual(h, [2, 10, 18, 26]);
});

// ── rf_expanse.mjs ─────────────────────────────────────────────────────────

test('GSRGlobe3DRf.buildPrimitive: one Primitive, slug count capped at MAX_SLUGS', () => {
  const counts = stubCesium();
  const { GSRGlobe3DRf } = G3D('rf_expanse.mjs');

  // ~6.6 km synthetic track (600 pts × ~11 m) — far more than MAX_SLUGS
  // slots at the 6 m pitch, so the spacing must widen to fit the cap.
  const n = 600;
  const raw = [];
  const drawPoints = [];
  for (let i = 0; i < n; i++) {
    raw.push({ rssi_815: -70 - (i % 20), rssi_868: -75, rssi_915: -60 });
    drawPoints.push({ lat: 51.5 + i * 1e-4, lon: -0.1, origIdx: i });
  }
  const prim = GSRGlobe3DRf.buildPrimitive({ raw }, drawPoints, {
    mode: 'triband',
    height: 25,
    opacity: 0.4,
  });
  assert.ok(prim, 'a primitive was built');
  assert.strictEqual(counts.Primitive, 1);
  assert.ok(
    counts.EllipsoidGeometry <= GSRGlobe3DRf.MAX_SLUGS &&
      counts.EllipsoidGeometry > GSRGlobe3DRf.MAX_SLUGS / 2,
    `${counts.EllipsoidGeometry} slugs (cap ${GSRGlobe3DRf.MAX_SLUGS})`,
  );
  assert.strictEqual(counts.GeometryInstance, counts.EllipsoidGeometry);
  clearCesium();
});

test('GSRGlobe3DRf.buildPrimitive: slug pitch tracks distance, not sample count', () => {
  stubCesium();
  const { GSRGlobe3DRf } = G3D('rf_expanse.mjs');

  // A ~216 m leg described by only 40 points, then 400 near-duplicate
  // points crammed into ~0 m at the end (a "pause"). Index-based sampling
  // would put ~90% of slugs in the pause; arc-length sampling must not.
  const raw = [];
  const drawPoints = [];
  for (let i = 0; i < 40; i++) {
    raw.push({ rssi_815: -75 + i * 0.5 }); // ramps -75 -> -55.5
    drawPoints.push({
      lat: 51.5 + i * 5e-5,
      lon: -0.1,
      origIdx: raw.length - 1,
    });
  }
  const lastLat = 51.5 + 39 * 5e-5;
  for (let i = 0; i < 400; i++) {
    raw.push({ rssi_815: -55.5 });
    drawPoints.push({
      lat: lastLat + i * 5e-8,
      lon: -0.1,
      origIdx: raw.length - 1,
    });
  }

  const prim = GSRGlobe3DRf.buildPrimitive({ raw }, drawPoints, {
    mode: '815',
  });
  assert.ok(prim, 'a primitive was built');
  // ~216 m / 6 m ≈ 37 slots, minus a few noise-floor ones at the cold end
  // of the ramp — tens of evenly-spaced slugs, nothing like the 440 points.
  const slugs = prim.geometryInstances.length;
  assert.ok(
    slugs > 15 && slugs < 70,
    `${slugs} evenly-spaced slugs (not ~440)`,
  );
  clearCesium();
});

test('GSRGlobe3DRf.buildPrimitive: null when there is nothing to draw', () => {
  stubCesium();
  const { GSRGlobe3DRf } = G3D('rf_expanse.mjs');
  assert.strictEqual(GSRGlobe3DRf.buildPrimitive(null, [], {}), null);
  assert.strictEqual(
    GSRGlobe3DRf.buildPrimitive(
      { raw: [] },
      [{ lat: 1, lon: 2, origIdx: 0 }],
      {},
    ),
    null,
  );
  assert.strictEqual(GSRGlobe3DRf.buildPrimitive({ raw: [{}] }, [], {}), null);
  clearCesium();
});

test('GSRGlobe3DRf.buildPrimitive: a dead band is squelched, matching the 2D overlay', () => {
  stubCesium();
  const { GSRGlobe3DRf } = G3D('rf_expanse.mjs');

  // 815 MHz has a real spike; 915 MHz sits in the noise floor the whole
  // track (-93..-91.5, peak never clears -90). The 2D overlay renders
  // nothing for 915 here — the 3D expanse must not either.
  const n = 300;
  const raw = [];
  const drawPoints = [];
  for (let i = 0; i < n; i++) {
    raw.push({
      rssi_815: i > 120 && i < 180 ? -55 : -91.5,
      rssi_868: -91.5,
      rssi_915: -92 + (i % 3) * 0.5, // -92 / -91.5 / -91 jitter, all sub-floor
    });
    drawPoints.push({ lat: 51.5 + i * 1e-4, lon: -0.1, origIdx: i });
  }

  // Single-band 915 mode: nothing to draw at all.
  assert.strictEqual(
    GSRGlobe3DRf.buildPrimitive({ raw }, drawPoints, { mode: '915' }),
    null,
    '915-only over a noise-floor band builds no primitive',
  );

  // Tri-band: 815 slugs are drawn, but no slug carries any blue.
  clearCesium();
  const c2 = stubCesium();
  const prim = GSRGlobe3DRf.buildPrimitive({ raw }, drawPoints, {
    mode: 'triband',
  });
  assert.ok(prim && c2.EllipsoidGeometry > 0, '815 spike still produces slugs');
  const maxBlue = Math.max(
    ...prim.geometryInstances.map((gi) => gi.attributes.color.b),
  );
  assert.strictEqual(
    maxBlue,
    0,
    'dead 915 band contributes zero blue in tri-band',
  );
  clearCesium();
});

test('GSRGlobe3DRf.buildPrimitive: no hardware RF -> synthesises an ambient field', () => {
  const counts = stubCesium();
  const { GSRGlobe3DRf } = G3D('rf_expanse.mjs');
  const raw = Array.from({ length: 200 }, () => ({})); // no rssi_* fields
  const drawPoints = raw.map((_, i) => ({
    lat: 51 + i * 1e-4,
    lon: -0.1,
    origIdx: i,
  }));
  const prim = GSRGlobe3DRf.buildPrimitive({ raw }, drawPoints, {
    mode: 'fog',
  });
  assert.ok(
    prim && counts.EllipsoidGeometry > 0,
    'ambient slugs drawn even with no measured RF',
  );
  clearCesium();
});

// ── buildings.mjs ──────────────────────────────────────────────────────────

const OSM_FIXTURE = {
  elements: [
    { type: 'node', id: 1, lat: 51.5, lon: -0.1 },
    { type: 'node', id: 2, lat: 51.5, lon: -0.099 },
    { type: 'node', id: 3, lat: 51.501, lon: -0.099 },
    { type: 'node', id: 4, lat: 51.501, lon: -0.1 },
    {
      type: 'way',
      id: 10,
      nodes: [1, 2, 3, 4, 1],
      tags: { building: 'yes', 'building:levels': '4' },
    },
    { type: 'way', id: 11, nodes: [1, 2, 3], tags: { building: 'office' } },
    { type: 'way', id: 12, nodes: [1, 2], tags: { building: 'yes' } }, // < 3 pts -> skipped
    { type: 'way', id: 13, nodes: [1, 2, 3, 4], tags: { highway: 'primary' } }, // not a building
  ],
};

test('GSRGlobe3DBuildings.buildPrimitive: one batched Primitive of the valid footprints only', () => {
  const counts = stubCesium();
  const { GSRGlobe3DBuildings } = G3D('buildings.mjs');
  const prim = GSRGlobe3DBuildings.buildPrimitive(OSM_FIXTURE, 'glass');
  assert.ok(prim);
  assert.strictEqual(counts.Primitive, 1);
  assert.strictEqual(
    counts.GeometryInstance,
    2,
    'only the two ≥3-node building ways',
  );
  assert.strictEqual(
    prim._o.appearance._o.translucent,
    true,
    'glass is translucent',
  );
  clearCesium();
});

test('GSRGlobe3DBuildings.buildPrimitive: a closed way loses its repeated closing corner', () => {
  stubCesium();
  const footprints = [];
  const Polygon = Cesium.PolygonGeometry;
  Cesium.PolygonGeometry = function (o) {
    Polygon.call(this, o);
    footprints.push(o.polygonHierarchy);
  };
  const { GSRGlobe3DBuildings } = G3D('buildings.mjs');
  GSRGlobe3DBuildings.buildPrimitive(OSM_FIXTURE, 'glass');
  const lengths = footprints.map((h) => h.positions.length);
  // Way 10 is nodes 1-2-3-4-1: four corners (8 numbers), not five.
  // Way 11 is the open 1-2-3: all three corners kept (6 numbers).
  assert.deepStrictEqual(lengths, [8, 6]);
  clearCesium();
});

test('GSRGlobe3DBuildings.heightFor: explicit height > levels*3.5 > per-type > default', () => {
  stubCesium();
  const { GSRGlobe3DBuildings } = G3D('buildings.mjs');
  assert.strictEqual(GSRGlobe3DBuildings.heightFor({ height: '25' }), 25);
  assert.strictEqual(
    GSRGlobe3DBuildings.heightFor({ 'building:levels': '4' }),
    14,
  );
  assert.strictEqual(GSRGlobe3DBuildings.heightFor({ building: 'office' }), 16);
  assert.strictEqual(GSRGlobe3DBuildings.heightFor({ building: 'shed' }), 4);
  assert.strictEqual(GSRGlobe3DBuildings.heightFor({ building: 'yes' }), 9);
  clearCesium();
});

test('GSRGlobe3DBuildings.buildPrimitive: null for empty / non-building input', () => {
  stubCesium();
  const { GSRGlobe3DBuildings } = G3D('buildings.mjs');
  assert.strictEqual(GSRGlobe3DBuildings.buildPrimitive(null, 'glass'), null);
  assert.strictEqual(
    GSRGlobe3DBuildings.buildPrimitive({ elements: [] }, 'glass'),
    null,
  );
  clearCesium();
});

test('GSRGlobe3DBuildings.buildPrimitive: realistic style creates solid extruded facade body, roof caps, and outlines in a PrimitiveCollection', () => {
  const counts = stubCesium();
  const { GSRGlobe3DBuildings } = G3D('buildings.mjs');
  const primColl = GSRGlobe3DBuildings.buildPrimitive(OSM_FIXTURE, 'realistic');
  assert.ok(primColl);
  assert.strictEqual(
    counts.PrimitiveCollection,
    1,
    'surface + outline primitives grouped in PrimitiveCollection',
  );
  assert.strictEqual(
    counts.Primitive,
    2,
    'one surface primitive and one outline primitive',
  );
  assert.strictEqual(
    counts.PolygonGeometry,
    4,
    'solid extruded bodies + roof caps for both buildings',
  );
  assert.strictEqual(
    counts.PolygonOutlineGeometry,
    2,
    'roof outlines created for both buildings',
  );
  clearCesium();
});

test('GSRGlobe3DBuildings.buildPrimitive: realistic style skips a throwing PolygonGeometry and keeps valid buildings', () => {
  const counts = stubCesium();
  const OrigPolygonGeometry = global.Cesium.PolygonGeometry;
  let calls = 0;
  global.Cesium.PolygonGeometry = function (opts) {
    calls++;
    if (calls === 1) throw new Error('degenerate footprint');
    return new OrigPolygonGeometry(opts);
  };
  try {
    const { GSRGlobe3DBuildings } = G3D('buildings.mjs');
    const primColl = GSRGlobe3DBuildings.buildPrimitive(
      OSM_FIXTURE,
      'realistic',
    );
    assert.ok(primColl);
    assert.strictEqual(
      counts.PolygonGeometry,
      3,
      'the 3 remaining body/roof geometries should still be built',
    );
    assert.strictEqual(counts.PolygonOutlineGeometry, 2);
  } finally {
    global.Cesium.PolygonGeometry = OrigPolygonGeometry;
    clearCesium();
  }
});

test('GSRGlobe3DBuildings.wallColorFor and roofColorFor assign distinct architectural palettes by tag', () => {
  stubCesium();
  const { GSRGlobe3DBuildings } = G3D('buildings.mjs');
  const resRoof = GSRGlobe3DBuildings.roofColorFor({ building: 'residential' });
  const offRoof = GSRGlobe3DBuildings.roofColorFor({ building: 'office' });
  const customRoof = GSRGlobe3DBuildings.roofColorFor({
    'roof:colour': '#ff0000',
  });
  assert.strictEqual(resRoof._css, '#a35242', 'residential terracotta cap');
  assert.strictEqual(
    offRoof._css,
    '#373d47',
    'commercial/office slate charcoal cap',
  );
  assert.strictEqual(
    customRoof._css,
    '#ff0000',
    'explicit roof:colour tag respected',
  );

  const resWall = GSRGlobe3DBuildings.wallColorFor({ building: 'house' });
  const offWall = GSRGlobe3DBuildings.wallColorFor({ building: 'commercial' });
  const customWall = GSRGlobe3DBuildings.wallColorFor({
    'building:colour': '#00ff00',
  });
  assert.strictEqual(resWall._css, '#dfd6c8', 'residential warm wall');
  assert.strictEqual(offWall._css, '#d6dbe0', 'commercial limestone wall');
  const wallOf = (building) =>
    GSRGlobe3DBuildings.wallColorFor({ building })._css;
  assert.strictEqual(wallOf('warehouse'), '#d0c9bd', 'industrial wall');
  assert.strictEqual(wallOf('yes'), '#ded7cb', 'any other wall');
  assert.strictEqual(
    customWall._css,
    '#00ff00',
    'explicit building:colour tag respected',
  );
  clearCesium();
});

test('GSRGlobe3DBuildings.tileStyleExpression covers every style', () => {
  stubCesium();
  const { GSRGlobe3DBuildings } = G3D('buildings.mjs');
  for (const s of ['glass', 'dark', 'monochrome', 'realistic']) {
    const expr = GSRGlobe3DBuildings.tileStyleExpression(s);
    assert.ok(
      expr.includes('color('),
      `style ${s} should produce a valid Cesium color expression`,
    );
  }
  clearCesium();
});
