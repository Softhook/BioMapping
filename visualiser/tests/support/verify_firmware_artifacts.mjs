/**
 * Pure Node ESM verifier (zero npm dependencies) that feeds REAL compiled
 * firmware outputs from firmware/build/contract/ into the visualiser's real
 * GSRLiveBinaryParser and GSRCSVParser.
 *
 * Run: node visualiser/tests/support/verify_firmware_artifacts.mjs firmware/build
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GSRLiveBinaryParser } from '../../src/live/live_binary_parser.mjs';
import { GSRCSVParser } from '../../src/signal/csv_parser.mjs';

const buildDir = path.resolve(process.argv[2] || 'build');
const contractDir = path.join(buildDir, 'contract');

function approx(actual, expected, eps, label) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label}: expected ~${expected}, got ${actual}`,
  );
}

// 1. BLE 49-byte wire packets from compiled bt_stream_pack_packet()
{
  const validBytes = new Uint8Array(
    fs.readFileSync(path.join(contractDir, 'ble_valid.bin')),
  );
  assert.strictEqual(validBytes.length, 49, 'ble_valid.bin must be 49 bytes');
  const parsedValid = [];
  new GSRLiveBinaryParser((p) => parsedValid.push(p)).append(validBytes);
  assert.strictEqual(parsedValid.length, 1);
  const v = parsedValid[0];
  assert.strictEqual(v.valid, true);
  approx(v.timestamp, 12.345, 1e-6, 'valid.timestamp');
  approx(v.lat, 51.5074, 1e-7, 'valid.lat');
  approx(v.lon, -0.1278, 1e-7, 'valid.lon');
  approx(v.gsrRaw, 4321.5, 1e-3, 'valid.gsrRaw');
  approx(v.hdop, 1.2, 1e-4, 'valid.hdop');
  approx(v.pdop, 1.8, 1e-4, 'valid.pdop');
  approx(v.speedKts, 2.75, 1e-4, 'valid.speedKts');
  approx(v.courseDeg, 183.5, 1e-4, 'valid.courseDeg');
  approx(v.hacc, 2.4, 1e-4, 'valid.hacc');
  assert.strictEqual(v.sats, 9);
  assert.strictEqual(v.fixType, 3);

  const invalidBytes = new Uint8Array(
    fs.readFileSync(path.join(contractDir, 'ble_invalid.bin')),
  );
  assert.strictEqual(
    invalidBytes.length,
    49,
    'ble_invalid.bin must be 49 bytes',
  );
  const rawView = new DataView(
    invalidBytes.buffer,
    invalidBytes.byteOffset,
    invalidBytes.byteLength,
  );
  assert.strictEqual(
    rawView.getFloat64(6, true),
    0,
    'invalid packet wire lat must be zeroed',
  );
  assert.strictEqual(
    rawView.getFloat64(14, true),
    0,
    'invalid packet wire lon must be zeroed',
  );

  const parsedInvalid = [];
  new GSRLiveBinaryParser((p) => parsedInvalid.push(p)).append(invalidBytes);
  assert.strictEqual(parsedInvalid.length, 1);
  const inv = parsedInvalid[0];
  assert.strictEqual(inv.valid, false);
  approx(inv.timestamp, 12.645, 1e-6, 'invalid.timestamp');
  assert.ok(Number.isNaN(inv.lat), 'invalid.lat decoded as NaN');
  assert.ok(Number.isNaN(inv.lon), 'invalid.lon decoded as NaN');
  assert.ok(Number.isNaN(inv.speedKts), 'invalid.speedKts preserved as NaN');
  assert.ok(Number.isNaN(inv.courseDeg), 'invalid.courseDeg preserved as NaN');
  approx(inv.hacc, 99.9, 1e-4, 'invalid.hacc');
  approx(inv.gsrRaw, 1500.0, 1e-3, 'invalid.gsrRaw');
}

// 2. Real sd_logger CSV files with CRC-32 # End trailers
{
  const gps = GSRCSVParser.parse(
    fs.readFileSync(path.join(contractDir, 'gps_gsr.csv'), 'utf8'),
  );
  assert.strictEqual(gps.integrity.status, 'verified', gps.integrity.detail);
  assert.strictEqual(gps.raw.length, 3);
  approx(gps.raw[0].lat, 51.5074, 1e-6, 'gps_gsr[0].lat');
  approx(gps.raw[0].lon, -0.1278, 1e-6, 'gps_gsr[0].lon');
  approx(gps.raw[0].val, 4.2, 1e-4, 'gps_gsr[0].val (µS)');
  assert.strictEqual(gps.raw[0]._isGpsFix, true);
  assert.strictEqual(
    gps.raw[1]._isGpsFix,
    false,
    'gps_gsr[1] empty GPS cells marked non-fix',
  );
  approx(gps.raw[1].lat, 51.50745, 1e-6, 'gps_gsr[1].lat interpolated');
  approx(gps.raw[1].lon, -0.12775, 1e-6, 'gps_gsr[1].lon interpolated');
  assert.ok(Number.isNaN(gps.raw[1].hacc), 'gps_gsr[1].hacc empty -> NaN');
  assert.strictEqual(gps.raw[2]._isGpsFix, true);
  approx(gps.raw[1].val, 4.21, 1e-4, 'gps_gsr[1].val');
  approx(gps.raw[2].val, 4.22, 1e-4, 'gps_gsr[2].val');
}

{
  const rf = GSRCSVParser.parse(
    fs.readFileSync(path.join(contractDir, 'gps_gsr_rf.csv'), 'utf8'),
  );
  assert.strictEqual(rf.integrity.status, 'verified', rf.integrity.detail);
  assert.strictEqual(rf.raw.length, 2);
  approx(rf.raw[0].rssi_815, -85.5, 1e-3, 'rf[0].rssi_815');
  approx(rf.raw[0].rssi_868, -72.0, 1e-3, 'rf[0].rssi_868');
  approx(rf.raw[0].rssi_915, -90.5, 1e-3, 'rf[0].rssi_915');
  approx(rf.raw[1].val, 5.05, 1e-4, 'rf[1].val');
}

{
  const gsrOnly = GSRCSVParser.parse(
    fs.readFileSync(path.join(contractDir, 'gsr_only.csv'), 'utf8'),
  );
  assert.strictEqual(
    gsrOnly.integrity.status,
    'verified',
    gsrOnly.integrity.detail,
  );
  assert.strictEqual(gsrOnly.raw.length, 2);
  approx(gsrOnly.raw[0].val, 3.1, 1e-4, 'gsr_only[0].val');
  approx(gsrOnly.raw[1].val, 3.15, 1e-4, 'gsr_only[1].val');
}

{
  const motion = GSRCSVParser.parse(
    fs.readFileSync(path.join(contractDir, 'cardputer_motion.csv'), 'utf8'),
  );
  assert.strictEqual(
    motion.integrity.status,
    'verified',
    motion.integrity.detail,
  );
  assert.strictEqual(motion.raw.length, 2);
  approx(motion.raw[0].ax_mg, -12, 1e-3, 'motion[0].ax_mg');
  approx(motion.raw[0].ay_mg, 34, 1e-3, 'motion[0].ay_mg');
  approx(motion.raw[0].az_mg, -1027, 1e-3, 'motion[0].az_mg');
  approx(motion.raw[0].gx_dps, 0.25, 1e-3, 'motion[0].gx_dps');
  approx(motion.raw[0].gy_dps, -1.5, 1e-3, 'motion[0].gy_dps');
  approx(motion.raw[0].gz_dps, 12.75, 1e-3, 'motion[0].gz_dps');
  assert.ok(
    motion.raw[1].ax_mg === null || Number.isNaN(motion.raw[1].ax_mg),
    'motion[1].ax_mg empty cell',
  );
}

// 3. Cardputer Resistor Test CSV emitted by test_resistor_test must be rejected cleanly
const resistorCsv = path.join(buildDir, 'gsr_test_scary-cozy_0001.csv');
assert.ok(fs.existsSync(resistorCsv), `missing ${resistorCsv}`);
assert.throws(
  () => GSRCSVParser.parse(fs.readFileSync(resistorCsv, 'utf8')),
  /resistor test/i,
  'Resistor Test CSV must be rejected by GSRCSVParser',
);

console.log(
  '  JS contract verification (BLE + 4 CSV modes + resistor refusal): ok',
);
