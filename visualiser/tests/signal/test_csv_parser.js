/**
 * Reading a recording's CSV (src/signal/csv_parser.mjs): columns and their
 * other names, units, quoting, files that are not recordings, and the
 * settings saved in an export.
 *
 * Run: node --test tests/signal/test_csv_parser.js
 */
const assert = require('node:assert');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
global.window = global;
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
const { GSRCSVParser } = require('../../src/signal/csv_parser.mjs');
// The parser completes embedded settings from the real shipped defaults.
const { GSR_CONST: REAL_CONST } = require('../../src/core/constants.mjs');

const csvOf = (header, vals) =>
  `timestamp,${header}\n${vals.map((v, i) => `${(i / 10).toFixed(1)},${v}`).join('\n')}`;

test('GSRAnalyzer parseCSV: basic parsing and column mapping', () => {
  // gsr_raw is the firmware column, in nS by schema → read back as µS.
  const csv = `time,lat,lon,gsr_raw,hdop,sats
1000.0,51.5074,-0.1278,2500,1.2,8
1000.1,51.5075,-0.1279,2600,1.3,9`;

  const a = new GSRAnalyzer();
  a.parseCSV(csv);

  assert.strictEqual(a.raw.length, 2);
  assert.strictEqual(a.recordingStartTime, 1000.0);
  assert.ok(Math.abs(a.raw[0].time - 0.0) < 1e-5);
  assert.ok(Math.abs(a.raw[1].time - 0.1) < 1e-5);
  assert.strictEqual(a.raw[0].val, 2.5);
  assert.strictEqual(a.raw[0].lat, 51.5074);
  assert.strictEqual(a.raw[0].lon, -0.1278);
  assert.strictEqual(a.raw[0].hdop, 1.2);
  assert.strictEqual(a.raw[0].sats, 8);
  // sampleRate is derived from a mean of float time diffs, so compare with a
  // tolerance rather than exact equality (1/0.1 !== 10 in IEEE-754).
  assert.ok(
    Math.abs(a.sampleRate - 10) < 1e-5,
    `expected sampleRate ~10, got ${a.sampleRate}`,
  );
});

test('GSRAnalyzer parseCSV: metadata comments parsed correctly', () => {
  const csv = `# RecordingStartTime:1798725600
# FilterParams:{"peakThreshold":0.03}
# GpsFilterParams:{"maxHdop":2.5}
# Band Floors (dBm): rssi_868:-105, rssi_915:-98
time,gsr,osm_road_class
0.0,1.5,"residential"
0.1,1.6,"residential"`;

  const a = new GSRAnalyzer();
  a.parseCSV(csv);

  assert.strictEqual(a.recordingStartTime, 1798725600);
  assert.deepStrictEqual(a.importedFilterParams, {
    ...REAL_CONST.GSR_DEFAULT,
    peakThreshold: 0.03,
  });
  assert.deepStrictEqual(a.importedGpsFilterParams, {
    ...REAL_CONST.GPS_DEFAULT,
    maxHdop: 2.5,
  });
  assert.deepStrictEqual(a.bandFloors, { rssi_868: -105, rssi_915: -98 });
});

test('GSRAnalyzer parseCSV: quote escaping and comma-handling', () => {
  const csv = `time,gsr,osm_road_class
0.0,1.2,"residential"
0.1,1.3,"primary, trunk"
0.2,1.4,"escaped ""quotes"" here"`;

  const a = new GSRAnalyzer();
  a.parseCSV(csv);

  assert.strictEqual(a.raw[0].osm_road_class, 'residential');
  assert.strictEqual(a.raw[1].osm_road_class, 'primary, trunk');
  assert.strictEqual(a.raw[2].osm_road_class, 'escaped "quotes" here');
});

test('GSRAnalyzer parseCSV: resistance conversion (Ohms -> uS)', () => {
  const csv = `time,ohms
0.0,500000
0.1,1000000`; // 500k Ohm = 2 uS, 1M Ohm = 1 uS

  const a = new GSRAnalyzer();
  a.parseCSV(csv);

  assert.strictEqual(a.isResistance, true);
  assert.strictEqual(a.raw[0].val, 2.0);
  assert.strictEqual(a.raw[1].val, 1.0);
});

test('GSRAnalyzer parseCSV: nanoSiemens conversion to microSiemens', () => {
  const csv = `time,conductance_ns
0.0,1200
0.1,1500`; // 1200 nS = 1.2 uS

  const a = new GSRAnalyzer();
  a.parseCSV(csv);

  assert.strictEqual(a.isResistance, false);
  assert.strictEqual(a.raw[0].val, 1.2);
  assert.strictEqual(a.raw[1].val, 1.5);
});

test('GSRAnalyzer parseCSV: duplicate timestamps reconstructed', () => {
  const csv = `time,gsr
10.0,1.1
10.0,1.2
10.0,1.3
10.0,1.4`;

  const a = new GSRAnalyzer();
  a.parseCSV(csv);

  // Time diffs should be reconstructed with 0.1s increments (since totalTimeDiff is 0)
  assert.ok(Math.abs(a.raw[0].time - 0.0) < 1e-5);
  assert.ok(Math.abs(a.raw[1].time - 0.1) < 1e-5);
  assert.ok(Math.abs(a.raw[2].time - 0.2) < 1e-5);
  assert.ok(Math.abs(a.raw[3].time - 0.3) < 1e-5);
});

test('GSRAnalyzer parseCSV: validation warnings and error checks', () => {
  // Empty check
  const emptyCsv = '';
  const aEmpty = new GSRAnalyzer();
  assert.throws(() => aEmpty.parseCSV(emptyCsv), /CSV file is empty/);

  // Timestamp reversals
  const badCsv = `time,gsr,lat,lon
10.0,1.0,0.0,0.0
9.0,1.1,51.5,-0.1`;
  const aBad = new GSRAnalyzer();
  aBad.parseCSV(badCsv);
  assert.ok(aBad._csvWarnings.some((w) => w.includes('non-monotonic')));
  assert.ok(aBad._csvWarnings.some((w) => w.includes('startup sentinel')));
});

test('GSRAnalyzer parseCSV: canonical column synonyms (sec/latitude/longitude/nsats/fix/speed/course)', () => {
  // Headers deliberately ordered so the parser's timestamp/gsr fallbacks (col 0
  // / col 1) can NOT mask a broken synonym mapping:
  //  - 'sec' sits at index 1, NOT the fallback column (0). If the TIME keyword
  //    match breaks, timestamp resolves to col 0 (the 'lat' column) whose
  //    0.0001 spacing differs from the intended 0.1s -> the time assertions fail.
  //  - 'gsr' sits at index 2, NOT the fallback column (1). If the GSR keyword
  //    match breaks, gsr_raw resolves to col 1 (the 'sec' column) -> val=0 fails.
  const csv = `lat,sec,gsr,longitude,hdop,pdop,nsats,speed_kts,course_deg,fix
51.5074,0,2.5,-0.1278,1.2,1.5,8,3.2,270,3
51.5075,0.1,2.6,-0.1279,1.3,1.6,9,3.4,271,3`;

  const a = new GSRAnalyzer();
  a.parseCSV(csv);

  assert.strictEqual(a.raw.length, 2);
  // 'sec' is a TIME_KEYWORDS synonym
  assert.ok(Math.abs(a.raw[0].time - 0.0) < 1e-5);
  assert.ok(Math.abs(a.raw[1].time - 0.1) < 1e-5);
  // 'gsr' is a GSR_KEYWORDS synonym
  assert.strictEqual(a.raw[0].val, 2.5);
  // 'latitude'/'longitude' map to lat/lon
  assert.strictEqual(a.raw[0].lat, 51.5074);
  assert.strictEqual(a.raw[0].lon, -0.1278);
  // hdop / pdop
  assert.strictEqual(a.raw[0].hdop, 1.2);
  assert.strictEqual(a.raw[0].pdop, 1.5);
  // 'nsats' -> sats
  assert.strictEqual(a.raw[0].sats, 8);
  // speed_kts / course_deg
  assert.strictEqual(a.raw[0].speedKts, 3.2);
  assert.strictEqual(a.raw[0].course, 270);
  // Older firmware's 'fix' is GGA fix quality, not fix_type (1 = GPS fix
  // there, "no fix" in fix_type) — it must not be read as one.
  assert.strictEqual(a.raw[0].fixType, 0);
});

test('GSRAnalyzer parseCSV: longitude lng synonym and explicit is_gps_fix column', () => {
  const csv = `time,gsr,lat,lng,is_gps_fix
0.0,1.0,51.5,-0.1,1
0.1,1.1,51.6,-0.2,0`;

  const a = new GSRAnalyzer();
  a.parseCSV(csv);

  assert.strictEqual(a.raw[0].lat, 51.5);
  // 'lng' is a recognized longitude synonym
  assert.strictEqual(a.raw[0].lon, -0.1);
  // explicit is_gps_fix column overrides the lat/lon-presence heuristic
  assert.strictEqual(a.raw[0]._isGpsFix, true);
  assert.strictEqual(a.raw[1]._isGpsFix, false);
});

test('GSRAnalyzer parseCSV: header-only CSV throws no-valid-data error', () => {
  const a = new GSRAnalyzer();
  assert.throws(() => a.parseCSV('time,gsr\n'), /No valid numeric data/);
});

test('GSRAnalyzer parseCSV: a Resistor Test file is refused, not read as a recording', () => {
  const root = path.join(__dirname, '..', '..', '..');
  // One file of each version, as the Cardputer saved them (v1 and v2).
  for (const n of ['0002', '0004']) {
    const csv = fs.readFileSync(
      path.join(root, `docs/gsr_sweeps/gsr_test_affix-kitty_${n}.csv`),
      'utf8',
    );
    assert.throws(
      () => new GSRAnalyzer().parseCSV(csv),
      /This is a Resistor Test file, not a recording/,
    );
  }
  // The first line the firmware writes today.
  assert.match(
    fs.readFileSync(
      path.join(root, 'firmware/cardputer/src/resistor_test.c'),
      'utf8',
    ),
    /"# GSR Resistor Test:v/,
  );
});

test('GSRAnalyzer parseCSV: a Battery Log file is refused, not read as a recording', () => {
  const csv = `# Battery test log
# Firmware:Cardputer 1.1.0 (Battery Log)
cycle,ms,why,batt_mv,dip_mv,spread_mv,slope_mv_min,top_mv,usb_link,screen,used,verdict
1,577,start,4146.9,8.98,2.1,,,0,1,1,checking
2,2101,fast,4147.2,9.10,1.8,,,0,1,1,battery
`;
  assert.throws(
    () => new GSRAnalyzer().parseCSV(csv),
    /This is a Battery Log file, not a recording/,
  );
  // The first line the firmware writes today.
  assert.match(
    fs.readFileSync(
      path.join(
        __dirname,
        '../../../firmware/cardputer/src/battery_log_cardputer.cpp',
      ),
      'utf8',
    ),
    /"# Battery test log\\n"/,
  );
});

test('GSRCSVParser.parse: returns the documented result fields', () => {
  const csv = `# RecordingStartTime:1798725600
# FilterParams:{"peakThreshold":0.03}
# GpsFilterParams:{"maxHdop":2.5}
time,gsr,osm_road_class
0.0,1.5,"residential"
0.1,1.6,"residential"`;

  const res = GSRCSVParser.parse(csv);

  assert.ok(Array.isArray(res.raw));
  assert.strictEqual(res.raw.length, 2);
  assert.strictEqual(res.isResistance, false);
  assert.strictEqual(res.recordingStartTime, 1798725600);
  assert.deepStrictEqual(res.importedFilterParams, {
    ...REAL_CONST.GSR_DEFAULT,
    peakThreshold: 0.03,
  });
  assert.deepStrictEqual(res.importedGpsFilterParams, {
    ...REAL_CONST.GPS_DEFAULT,
    maxHdop: 2.5,
  });
  // Enriched flag (OSM column present)
  assert.strictEqual(res.isEnriched, true);
  assert.strictEqual(res.hasRfData, false);
  assert.ok(res.rfPeakIndices instanceof Set);
  assert.strictEqual(res.warnings, null);
  assert.ok(res.importedPeakLabels instanceof Map);
  assert.ok(res.importedPeakExcluded instanceof Map);
  assert.ok(
    Math.abs(res.sampleRate - 10) < 1e-5,
    `expected sampleRate ~10, got ${res.sampleRate}`,
  );
});

test('OSM enrichment columns survive a CSV export -> re-import round-trip (incl. osm_dist_green and its 999 sentinel)', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(
    [
      'Time (s),Raw Conductance (uS),Latitude,Longitude',
      '0.00,5.10,51.5000,-0.1000',
      '0.10,5.12,51.5001,-0.1000',
      '0.20,5.11,51.5002,-0.1000',
    ].join('\n'),
  );
  a.analyze(GSR_CONST.GSR_DEFAULT);
  a.isEnriched = true;
  // Row 0: standing in green. Row 1: green nearby. Row 2: no green in range.
  Object.assign(a.raw[0], {
    osm_road_class: 'residential',
    osm_dist_major_road: 12.5,
    osm_in_park: 1,
    osm_green_pct_50m: 100,
    osm_dist_green: 0,
    osm_canopy_pct_50m: 88,
    osm_building_density_50m: 3,
    osm_dist_water: 40,
    osm_tree_density_50m: 2,
    osm_amenity_count_50m: 1,
  });
  a.raw[1].osm_road_class = 'primary';
  a.raw[1].osm_dist_green = 27.3;
  a.raw[1].osm_canopy_pct_50m = 0;
  a.raw[2].osm_road_class = 'primary';
  a.raw[2].osm_dist_green = 999;
  a.raw[2].osm_canopy_pct_50m = 24;

  const csv = a.exportToCSV();
  assert.ok(
    csv.includes('osm_dist_green'),
    'exported header carries osm_dist_green',
  );
  assert.ok(
    csv.includes('osm_canopy_pct_50m'),
    'exported header carries osm_canopy_pct_50m',
  );

  const b = new GSRAnalyzer();
  b.parseCSV(csv);
  assert.strictEqual(
    b.isEnriched,
    true,
    're-imported CSV is recognised as enriched',
  );
  assert.strictEqual(
    b.raw[0].osm_dist_green,
    0,
    'dist_green 0 (standing in green) round-trips',
  );
  assert.ok(
    Math.abs(b.raw[1].osm_dist_green - 27.3) < 0.01,
    'dist_green 27.3 round-trips to 2 dp',
  );
  assert.strictEqual(
    b.raw[2].osm_dist_green,
    999,
    'dist_green 999 "no green in range" sentinel round-trips',
  );
  assert.ok(
    Math.abs(b.raw[0].osm_canopy_pct_50m - 88) < 0.05,
    'canopy_pct round-trips',
  );
  assert.strictEqual(
    b.raw[1].osm_canopy_pct_50m,
    0,
    'canopy_pct 0 round-trips (not lost as an empty cell)',
  );
  // A sibling column still works alongside the new ones.
  assert.ok(
    Math.abs(b.raw[0].osm_dist_water - 40) < 0.01,
    'osm_dist_water still round-trips',
  );
});

test('GSRCSVParser._csvEscape: RFC4180 double-quote escaping', () => {
  assert.strictEqual(GSRCSVParser._csvEscape(null), '');
  assert.strictEqual(GSRCSVParser._csvEscape(undefined), '');
  assert.strictEqual(GSRCSVParser._csvEscape('plain'), '"plain"');
  assert.strictEqual(
    GSRCSVParser._csvEscape('has "quotes"'),
    '"has ""quotes"""',
  );
  assert.strictEqual(GSRCSVParser._csvEscape(123), '"123"');
});

test('GSRCSVParser.parse: embedded FilterParams from an older export are completed from GSR_DEFAULT', () => {
  // Exported before shapeMinSnr/repairGsrDisconnects existed, with the
  // retired 'dwt' baseline and a NaN that JSON serialised as null.
  const csv = `# FilterParams:{"peakThreshold":0.08,"tonicMethod":"dwt","dwtLevel":6,"minPeakQuality":null}
# GpsFilterParams:{"maxSpeed":6}
time,gsr
0.0,1.5
0.1,1.6`;
  const res = GSRCSVParser.parse(csv);
  const fp = res.importedFilterParams;
  assert.strictEqual(fp.peakThreshold, 0.08, 'embedded value kept');
  assert.strictEqual(fp.shapeMinSnr, REAL_CONST.GSR_DEFAULT.shapeMinSnr);
  assert.strictEqual(fp.repairGsrDisconnects, false);
  assert.strictEqual(fp.tonicMethod, REAL_CONST.GSR_DEFAULT.tonicMethod);
  assert.strictEqual(fp.minPeakQuality, REAL_CONST.GSR_DEFAULT.minPeakQuality);
  assert.strictEqual(fp.dwtLevel, 6, 'unknown keys are kept, not dropped');
  for (const k of Object.keys(REAL_CONST.GSR_DEFAULT)) {
    assert.ok(Object.hasOwn(fp, k), `missing key ${k}`);
  }
  assert.strictEqual(res.importedGpsFilterParams.maxSpeed, 6);
  assert.strictEqual(
    res.importedGpsFilterParams.peakLatency,
    REAL_CONST.GPS_DEFAULT.peakLatency,
  );
});

test('GSRCSVParser.parse: a non-object FilterParams payload is ignored', () => {
  const csv = `# FilterParams:[1,2]
# GpsFilterParams:42
time,gsr
0.0,1.5
0.1,1.6`;
  const res = GSRCSVParser.parse(csv);
  assert.strictEqual(res.importedFilterParams, null);
  assert.strictEqual(res.importedGpsFilterParams, null);
});

test('gsr_raw is nS by schema even when the recording is mostly disconnected', () => {
  // Mean ~20 nS: guessing the unit from the size of the numbers would leave
  // this 1000x too large.
  const vals = Array.from({ length: 50 }, (_, i) => (i === 25 ? 800 : 16.9));
  const raw = GSRCSVParser.parse(csvOf('gsr_raw', vals)).raw;
  assert.ok(Math.abs(raw[0].val - 0.0169) < 1e-9, `got ${raw[0].val}`);
  assert.ok(Math.abs(raw[25].val - 0.8) < 1e-9);
});

test('an explicit (uS) header is never rescaled, whatever its magnitude', () => {
  const vals = Array.from({ length: 20 }, () => 150); // > MICROSIEMENS_MIN_AVG
  const raw = GSRCSVParser.parse(csvOf('Raw Conductance (uS)', vals)).raw;
  assert.strictEqual(raw[0].val, 150);
});

test('a file with motion but no skin column does not read a motion column as skin', () => {
  // The second column is where a skin reading with an unknown name would be.
  const motion = GSRCSVParser.parse(
    csvOf('ax_mg,lat,lon', ['980,51.5,-0.1', '500,51.5,-0.1']),
  );
  assert.strictEqual(motion.raw[0].val, motion.raw[1].val, 'no reading taken');
  const unknown = GSRCSVParser.parse(csvOf('my_sensor', [9.8, 9.9]));
  assert.ok(unknown.raw.every((r) => r.val > 0));
});
