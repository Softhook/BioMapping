/**
 * Radio (RF) columns in a recording's CSV: with and without a skin column,
 * saved and reopened, and the recorded band floors.
 *
 * Run: node --test tests/signal/test_rf_csv.js
 */
const assert = require('node:assert');
const test = require('node:test');
global.window = global;
const { GSR_CONST } = require('../../src/core/constants.mjs');
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
const fullCsvText = [
  'Time (s),Raw Conductance (uS),Latitude,Longitude,rssi_815,rssi_868,rssi_915,em_fog',
  '0.00,5.12,56.3394,-2.7894,-91.5,-91.5,-91.5,10.0',
  '0.10,5.15,56.3395,-2.7895,-70.0,-82.0,-88.0,22.5',
].join('\n');
const analyzerFull = new GSRAnalyzer();
analyzerFull.parseCSV(fullCsvText);

test('a recording with GPS and radio but no skin column is read', () => {
  const rfCsvText = [
    '# Calibrated: YES (CRC: 0xF1BE66C2)',
    'timestamp,lat,lon,hdop,fix_type,em_fog,rssi_815,rssi_868,rssi_915',
    '0.00,56.3394928,-2.7894708,3.2,3,16.6,-91.5,-92.0,-91.5',
    '0.10,56.3394927,-2.7894710,3.2,3,18.2,-75.0,-80.5,-85.0',
    '0.20,56.3394927,-2.7894710,3.2,3,25.4,-60.0,-72.0,-78.0',
  ].join('\n');
  const analyzerRF = new GSRAnalyzer();
  analyzerRF.parseCSV(rfCsvText);
  assert.strictEqual(
    analyzerRF.raw.length,
    3,
    'Should parse 3 rows of standalone GPS+RF data',
  );
  assert.strictEqual(analyzerRF.raw[0].rssi_815, -91.5, 'Row 0 rssi_815 match');
  assert.strictEqual(analyzerRF.raw[1].rssi_868, -80.5, 'Row 1 rssi_868 match');
  assert.strictEqual(analyzerRF.raw[2].rssi_915, -78.0, 'Row 2 rssi_915 match');
  assert.strictEqual(analyzerRF.hasRfData, true, 'hasRfData should be true');
});

test('a recording with skin, GPS and radio columns is read', () => {
  assert.strictEqual(
    analyzerFull.raw.length,
    2,
    'Should parse 2 rows of full GSR+GPS+RF data',
  );
  assert.strictEqual(
    analyzerFull.raw[0].val,
    5.12,
    'Row 0 GSR conductance match',
  );
  assert.strictEqual(
    analyzerFull.raw[1].rssi_815,
    -70.0,
    'Row 1 rssi_815 match',
  );
  assert.strictEqual(
    analyzerFull.hasRfData,
    true,
    'hasRfData should be true for full CSV',
  );
});

test('the radio columns come back the same after saving and reopening', () => {
  analyzerFull.analyze(GSR_CONST.GSR_DEFAULT);
  const exportedCsv = analyzerFull.exportToCSV();
  assert.ok(
    exportedCsv.includes('rssi_815'),
    'Exported CSV header must contain rssi_815',
  );
  assert.ok(
    exportedCsv.includes('rssi_868'),
    'Exported CSV header must contain rssi_868',
  );
  assert.ok(
    exportedCsv.includes('rssi_915'),
    'Exported CSV header must contain rssi_915',
  );
  assert.ok(
    exportedCsv.includes('em_fog'),
    'Exported CSV header must contain em_fog',
  );
  assert.ok(
    exportedCsv.includes('-70.0'),
    'Exported CSV data must contain rssi_815 value -70.0',
  );
  const analyzerReimported = new GSRAnalyzer();
  analyzerReimported.parseCSV(exportedCsv);
  assert.strictEqual(
    analyzerReimported.raw.length,
    2,
    'Should re-import 2 rows',
  );
  assert.strictEqual(
    analyzerReimported.hasRfData,
    true,
    'hasRfData should be true on re-imported CSV',
  );
  assert.strictEqual(
    analyzerReimported.raw[0].rssi_815,
    -91.5,
    'Row 0 rssi_815 preserved on re-import',
  );
  assert.strictEqual(
    analyzerReimported.raw[1].rssi_815,
    -70.0,
    'Row 1 rssi_815 preserved on re-import',
  );
  assert.strictEqual(
    analyzerReimported.raw[1].rssi_868,
    -82.0,
    'Row 1 rssi_868 preserved on re-import',
  );
  assert.strictEqual(
    analyzerReimported.raw[1].rssi_915,
    -88.0,
    'Row 1 rssi_915 preserved on re-import',
  );
  assert.strictEqual(
    analyzerReimported.raw[1].em_fog,
    analyzerFull.raw[1].em_fog,
    'Row 1 em_fog preserved on re-import (rebuilt from the bands)',
  );
});

test('the recorded band floors are read from the header and used for EM fog', () => {
  const calibratedHeaderCsv = [
    '# RecordingStartTime:1754135280',
    '# Band Floors (dBm): 815:-91.5,868:-91.5,915:-91.5',
    'timestamp,lat,lon,rssi_815,rssi_868,rssi_915',
    '0.00,56.3394,-2.7894,-91.5,-91.5,-91.5',
    '0.10,56.3395,-2.7895,-80.0,-75.0,-70.0',
  ].join('\n');
  const calibratedAnalyzer = new GSRAnalyzer();
  calibratedAnalyzer.parseCSV(calibratedHeaderCsv);
  assert.ok(
    calibratedAnalyzer.bandFloors,
    'bandFloors object should be parsed from header',
  );
  assert.strictEqual(
    calibratedAnalyzer.bandFloors['815'],
    -91.5,
    '815 MHz noise floor should be -91.5',
  );
  assert.strictEqual(
    calibratedAnalyzer.bandFloors['868'],
    -91.5,
    '868 MHz noise floor should be -91.5',
  );
  assert.strictEqual(
    calibratedAnalyzer.bandFloors['915'],
    -91.5,
    '915 MHz noise floor should be -91.5',
  );
  // Row 0 is exactly at noise floor (-91.5), so normalized power is 0
  const row0Fog = GSRAnalyzer.calcEmFog(
    calibratedAnalyzer.raw[0],
    calibratedAnalyzer.bandFloors,
  );
  assert.strictEqual(row0Fog, 0, 'Fog at exact noise floor should be 0');
  // …and the parser applies them to the stored per-row EM fog, not just the
  // helper when floors are passed in by hand.
  assert.strictEqual(
    calibratedAnalyzer.raw[0].em_fog,
    0,
    'Parsed em_fog at the recorded noise floor should be 0',
  );
  assert.strictEqual(
    calibratedAnalyzer.raw[1].em_fog,
    GSRAnalyzer.calcEmFog(
      calibratedAnalyzer.raw[1],
      calibratedAnalyzer.bandFloors,
    ),
    'Parsed em_fog should use the recorded band floors',
  );
});
