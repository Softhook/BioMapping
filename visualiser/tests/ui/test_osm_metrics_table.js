/**
 * Unit tests for GSR_CONST.OSM_METRICS (constants.mjs) — the single source of
 * truth for the 8 OSM enrichment fields' key<->field<->label mapping, used
 * by the map legend / _getMetricKey and the correlation dashboard /
 * regression-scatter axis labels (previously 4 separately hardcoded lists).
 *
 * Run: node --test tests/ui/test_osm_metrics_table.js  (or `npm test` for the whole suite)
 */

const assert = require('node:assert');
const test = require('node:test');

// constants.mjs is a real ES module now — require() it directly (Node
// natively supports require()-ing an ES module with no top-level await),
// which also avoids the prototype-identity issues a separate vm realm
// would cause every assert.deepStrictEqual below.
const { GSR_CONST } = require('../../src/core/constants.mjs');
const { OSMEnricher } = require('../../src/osm/osm_enrichment.mjs');

test('OSM_METRICS has exactly 10 entries, matching the 10 osm_* fields written by osm_enrichment.mjs', () => {
  assert.strictEqual(GSR_CONST.OSM_METRICS.length, 10);
});

test('OSM_METRICS kinds: roadClass is categorical, inPark is binary, the other 8 are continuous', () => {
  const categorical = GSR_CONST.OSM_METRICS.filter(
    (m) => m.kind === 'categorical',
  );
  const binary = GSR_CONST.OSM_METRICS.filter((m) => m.kind === 'binary');
  const continuous = GSR_CONST.OSM_METRICS.filter(
    (m) => m.kind === 'continuous',
  );
  assert.deepStrictEqual(
    categorical.map((m) => m.key),
    ['roadClass'],
    'only roadClass is multi-level categorical (excluded from the correlation UI)',
  );
  assert.deepStrictEqual(
    binary.map((m) => m.key),
    ['inPark'],
    'inPark is a 0/1 field — point-biserial-correlatable, so it IS in the correlation/scatter UI',
  );
  assert.strictEqual(continuous.length, 8, 'the other 8 fields are continuous');
  // The correlation/scatter feature lists filter on continuous || binary.
  assert.strictEqual(continuous.length + binary.length, 9);
});

test('OSM_METRICS.field names are exactly the osm_* columns osm_enrichment.mjs writes (enrichTrack)', () => {
  // Run real enrichTrack() on a minimal synthetic walk and OSM dataset so
  // any field renamed/added/dropped in osm_enrichment.mjs is caught directly.
  const analyzer = {
    raw: [
      {
        time: 0,
        timestamp: 0,
        lat: 51.5,
        lon: -0.1,
        hasGps: true,
        hdop: 1.0,
        fixType: 3,
        val: 1.0,
      },
      {
        time: 1,
        timestamp: 1,
        lat: 51.5001,
        lon: -0.1,
        hasGps: true,
        hdop: 1.0,
        fixType: 3,
        val: 1.1,
      },
    ],
    sampleRate: 1,
    hasGpsData: true,
  };
  const osmJson = {
    elements: [
      { type: 'node', id: 1, lat: 51.5, lon: -0.1 },
      { type: 'node', id: 2, lat: 51.501, lon: -0.1 },
      {
        type: 'way',
        id: 10,
        nodes: [1, 2],
        tags: { highway: 'residential' },
      },
    ],
  };
  OSMEnricher.enrichTrack(analyzer, osmJson, 50, { enabled: false });
  const written = Object.keys(analyzer.raw[0])
    .filter((k) => k.startsWith('osm_'))
    .sort();
  assert.deepStrictEqual(
    GSR_CONST.OSM_METRICS.map((m) => m.field).sort(),
    written,
  );
});

test('every entry has a non-empty key, field, label, and a valid kind', () => {
  for (const m of GSR_CONST.OSM_METRICS) {
    assert.ok(
      m.key && typeof m.key === 'string',
      `entry missing a string key: ${JSON.stringify(m)}`,
    );
    assert.ok(
      m.field && typeof m.field === 'string',
      `entry ${m.key} missing a string field`,
    );
    assert.ok(
      m.field.startsWith('osm_'),
      `entry ${m.key}'s field "${m.field}" should start with osm_`,
    );
    assert.ok(
      m.label && typeof m.label === 'string',
      `entry ${m.key} missing a string label`,
    );
    assert.ok(
      ['categorical', 'binary', 'continuous'].includes(m.kind),
      `entry ${m.key} has an unrecognised kind: ${m.kind}`,
    );
  }
});

test('only the distance metrics carry a unit (all "m") — the fields the scatter axis labels append "(m)" to', () => {
  const withUnit = GSR_CONST.OSM_METRICS.filter((m) => m.unit);
  assert.deepStrictEqual(withUnit.map((m) => m.key).sort(), [
    'distGreen',
    'distMajorRoad',
    'distWater',
  ]);
  for (const m of withUnit) assert.strictEqual(m.unit, 'm');
});

test('keys are unique', () => {
  const keys = GSR_CONST.OSM_METRICS.map((m) => m.key);
  assert.strictEqual(new Set(keys).size, keys.length);
});

test('fields are unique', () => {
  const fields = GSR_CONST.OSM_METRICS.map((m) => m.field);
  assert.strictEqual(new Set(fields).size, fields.length);
});
