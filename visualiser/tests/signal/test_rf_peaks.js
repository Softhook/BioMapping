/**
 * Sudden radio spikes on any band (src/signal/rf_peaks.mjs).
 *
 * Run: node --test tests/signal/test_rf_peaks.js
 */
const assert = require('node:assert');
const test = require('node:test');
global.window = global;
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
const { detectRfPeakIndices } = require('../../src/signal/rf_peaks.mjs');

test('detectRfPeakIndices: momentary spike on any band', () => {
  // Middle sample is 5 dB above both neighbours -> spike
  const spike = detectRfPeakIndices([
    { rssi_868: -100 },
    { rssi_868: -95 },
    { rssi_868: -100 },
  ]);
  assert.deepStrictEqual([...spike], [1]);

  // Gradual/no prominent peak -> empty set
  const noSpike = detectRfPeakIndices([
    { rssi_868: -100 },
    { rssi_868: -101 },
    { rssi_868: -100 },
  ]);
  assert.strictEqual(noSpike.size, 0);

  // Spike on the first row (no previous neighbour) is still detected
  const boundary = detectRfPeakIndices([
    { rssi_868: -95 },
    { rssi_868: -100 },
    { rssi_868: -100 },
  ]);
  assert.deepStrictEqual([...boundary], [0]);

  // Spike on a different band is found too
  const otherBand = detectRfPeakIndices([
    { rssi_915: -90 },
    { rssi_915: -85 },
    { rssi_915: -90 },
  ]);
  assert.deepStrictEqual([...otherBand], [1]);
});
