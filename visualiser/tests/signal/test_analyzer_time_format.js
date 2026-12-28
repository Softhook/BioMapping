/**
 * How times are shown: from the start of the recording, or as a date and
 * time when the recording knows when it began.
 *
 * Run: node --test tests/signal/test_analyzer_time_format.js
 */
const assert = require('node:assert');
const test = require('node:test');
global.window = global;
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');

test('GSRAnalyzer formatting: relative fallback when recordingStartTime is 0', () => {
  const a = new GSRAnalyzer();
  a.recordingStartTime = 0;

  // formatClockTime: hours/minutes/seconds
  assert.strictEqual(a.formatClockTime(45), '0:45');
  assert.strictEqual(a.formatClockTime(3665), '1:01:05');

  // formatTimeOnly: falls back to formatClockTime
  assert.strictEqual(a.formatTimeOnly(45), '0:45');
  assert.strictEqual(a.formatTimeOnly(3665), '1:01:05');

  // formatDateUK: falls back to formatClockTime
  assert.strictEqual(a.formatDateUK(45), '0:45');
});

test('GSRAnalyzer formatting: absolute dates when recordingStartTime is real', () => {
  const a = new GSRAnalyzer();
  // 1798725600: Tuesday, December 30, 2026 14:00:00 UTC
  a.recordingStartTime = 1798725600;

  // formatClockTime at t = 0
  assert.strictEqual(a.formatClockTime(0), '14:00:00');
  // formatClockTime at t = 75 (14:01:15)
  assert.strictEqual(a.formatClockTime(75), '14:01:15');

  // formatTimeOnly at t = 75
  assert.strictEqual(a.formatTimeOnly(75), '14:01:15');

  // formatDateUK suffixes
  a.recordingStartTime = 1798725600; // Dec 31 (31st)
  assert.strictEqual(a.formatDateUK(0), '31st Dec 2026');

  // test st suffix: Jan 1st 2027 (1798808400 is Jan 1st 13:00 UTC)
  a.recordingStartTime = 1798808400 + 3600; // Jan 1st 14:00 UTC
  assert.strictEqual(a.formatDateUK(0), '1st Jan 2027');

  // test nd suffix: Jan 2nd
  a.recordingStartTime = 1798808400 + 86400 + 3600;
  assert.strictEqual(a.formatDateUK(0), '2nd Jan 2027');

  // test rd suffix: Jan 3rd
  a.recordingStartTime = 1798808400 + 2 * 86400 + 3600;
  assert.strictEqual(a.formatDateUK(0), '3rd Jan 2027');

  // test th suffix: Jan 4th
  a.recordingStartTime = 1798808400 + 3 * 86400 + 3600;
  assert.strictEqual(a.formatDateUK(0), '4th Jan 2027');

  // test th suffix for teens: Jan 11th 2027
  a.recordingStartTime = 1798808400 + 10 * 86400 + 3600;
  assert.strictEqual(a.formatDateUK(0), '11th Jan 2027');
});
