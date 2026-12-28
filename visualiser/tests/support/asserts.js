/**
 * Two short checks for tests that compare many values in a row. Each fails
 * with what was expected, what came back and which check it was.
 */
const assert = require('node:assert');

function assertEq(actual, expected, msg) {
  assert.ok(
    actual === expected,
    `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
}

function assertClose(actual, expected, tolerance, msg) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${msg}: expected ${expected} ± ${tolerance}, got ${actual}`,
  );
}

module.exports = { assert, assertEq, assertClose };
