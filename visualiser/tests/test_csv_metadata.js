/**
 * GSRCSVParser._parseMetadataLines — the leading "#" lines of a CSV
 * (docs/csv_schema.md): recording start, saved filter settings, enrichment
 * radius, integrity marker, band floors and the device lines.
 *
 * Run: node --test tests/test_csv_metadata.js
 */

const test = require('node:test');
const assert = require('node:assert');

global.window = global;
const { GSR_CONST } = require('../src/core/constants.mjs');
const { GSRCSVParser } = require('../src/signal/csv_parser.mjs');

const meta = (header) =>
  GSRCSVParser._parseMetadataLines(
    `${header}timestamp,gsr_raw\n0.0,100\n`.split('\n'),
  );

test('a file with no "#" lines starts its data at line 0', () => {
  const m = meta('');
  assert.strictEqual(m.dataStartLine, 0);
  assert.strictEqual(m.recordingStartTime, 0);
  assert.strictEqual(m.importedFilterParams, null);
  assert.strictEqual(m.importedGpsFilterParams, null);
  assert.strictEqual(m.bandFloors, null);
  assert.strictEqual(m.hasIntegrityMarker, false);
  assert.deepStrictEqual(m.deviceHeaderLines, []);
});

test('reads every known line type from a device header', () => {
  const m = meta(
    '# Integrity: crc32 v1\n' +
      '# RecordingStartTime:1789208751\n' +
      '# DeviceName:Walflow\n' +
      '# GSR Calibration: gain:1.0048,offset:104.6042\n' +
      '# Band Floors (dBm): 815:-91.5,868:-90,915:-89.5\n',
  );
  assert.strictEqual(m.dataStartLine, 5);
  assert.strictEqual(m.recordingStartTime, 1789208751);
  assert.strictEqual(m.hasIntegrityMarker, true);
  assert.deepStrictEqual(m.bandFloors, { 815: -91.5, 868: -90, 915: -89.5 });
  // Device lines are kept verbatim (band floors included) for the export;
  // the lines parse() consumes itself are not.
  assert.deepStrictEqual(m.deviceHeaderLines, [
    '# DeviceName:Walflow',
    '# GSR Calibration: gain:1.0048,offset:104.6042',
    '# Band Floors (dBm): 815:-91.5,868:-90,915:-89.5',
  ]);
});

test('saved filter settings are filled out with the current defaults', () => {
  const m = meta(
    '# FilterParams: {"lpfWindow":3}\n' + '# GpsFilterParams: {}\n',
  );
  assert.strictEqual(m.importedFilterParams.lpfWindow, 3);
  assert.strictEqual(
    m.importedFilterParams.tonicMethod,
    GSR_CONST.GSR_DEFAULT.tonicMethod,
  );
  assert.deepStrictEqual(m.importedGpsFilterParams, {
    ...GSR_CONST.GPS_DEFAULT,
  });
});

test('a retired baseline method falls back to the default', () => {
  const m = meta('# FilterParams: {"tonicMethod":"dwt"}\n');
  assert.strictEqual(
    m.importedFilterParams.tonicMethod,
    GSR_CONST.GSR_DEFAULT.tonicMethod,
  );
});

test('legacy Places keys in GpsFilterParams are dropped on import', () => {
  const m = meta(
    '# GpsFilterParams: {"maxSpeed":4.5,"placeMergeDistance":80,"maxArousalPlaces":5,"minPlaceWalks":3}\n',
  );
  assert.strictEqual(m.importedGpsFilterParams.maxSpeed, 4.5);
  assert.ok(!('placeMergeDistance' in m.importedGpsFilterParams));
  assert.ok(!('maxArousalPlaces' in m.importedGpsFilterParams));
  assert.ok(!('minPlaceWalks' in m.importedGpsFilterParams));
});

test('unreadable values are ignored, not fatal', () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const m = meta(
      '# RecordingStartTime:soon\n' + '# FilterParams: {not json\n',
    );
    assert.strictEqual(m.dataStartLine, 2);
    assert.strictEqual(m.recordingStartTime, 0);
    assert.strictEqual(m.importedFilterParams, null);
  } finally {
    console.warn = warn;
  }
});

test('the "# End" trailer line is not kept as a device line', () => {
  const m = meta('# End rows:1 bytes:10 crc32:00000000\n# DeviceName:X\n');
  assert.deepStrictEqual(m.deviceHeaderLines, ['# DeviceName:X']);
});

test('parse() strips a leading UTF-8 BOM before reading metadata and headers', () => {
  const csv =
    '\uFEFF# RecordingStartTime:1789208751\n' +
    '# DeviceName:BomDevice\n' +
    'timestamp,gsr_raw\n' +
    '0.0,1500\n' +
    '0.1,1520\n';
  const parsed = GSRCSVParser.parse(csv);
  assert.strictEqual(parsed.recordingStartTime, 1789208751);
  assert.deepStrictEqual(parsed.deviceHeaderLines, ['# DeviceName:BomDevice']);
  assert.strictEqual(parsed.raw.length, 2);
});

test('parse() throws a clean error for a comment-only CSV without headers', () => {
  assert.throws(
    () => GSRCSVParser.parse('# comment 1\n# comment 2'),
    /no column header/i,
  );
});

test('parse() does not treat Latitude as GSR in a standalone GPS+RF CSV', () => {
  const csv =
    'timestamp,lat,lon,rssi_868\n' +
    '0.0,51.5074,-0.1278,-80\n' +
    '1.0,51.5075,-0.1277,-79\n';
  const parsed = GSRCSVParser.parse(csv);
  assert.strictEqual(parsed.hasGsrData, false);
  assert.strictEqual(parsed.hasGpsData, true);
  assert.strictEqual(parsed.hasRfData, true);
  assert.strictEqual(parsed.raw[0].lat, 51.5074);
  assert.strictEqual(parsed.raw[0].val, 1.0);
});
