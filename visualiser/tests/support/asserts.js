/**
 * Short checks for tests that compare many values in a row. The first two fail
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

/**
 * For a test that logs each check and counts them itself: fails if any
 * failed, or if there were none.
 */
function assertTally(passed, failed) {
  assert.ok(passed + failed > 0, 'no check was made');
  assert.strictEqual(failed, 0, `${failed} check(s) failed: see the log above`);
}

module.exports = { assert, assertEq, assertClose, assertTally };
