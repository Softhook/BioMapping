/**
 * Switching walks draws the graph once, inside runAnalysis(). When the new
 * walk's analysis fails, that draw must still happen, or the graph keeps
 * showing the walk before; and a draw that fails too must not stop the rest
 * of the switch. On the real index.html, with the fixture walk.
 *
 * Run: node --test tests/test_walk_switch_draw.js  (or `npm test`)
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { bootApp } = require('./support/boot_app.js');

const CSV = fs.readFileSync(
  path.join(__dirname, '../fixtures/default_processed.csv'),
  'utf8',
);

/**
 * Boot the app with two copies of the fixture walk, open walk a, and make
 * walk b's analysis fail. Logged errors are kept in `errors` instead of
 * printed.
 */
async function boot(t) {
  const { window } = await bootApp();
  window.setup();
  const TM = window.GSRTrackManager;
  TM._addParsedTrack(CSV, 'a', 'a.csv');
  TM._addParsedTrack(CSV, 'b', 'b.csv');
  TM.switchActiveTrack('a');
  const b = window.AppState.collectiveManager.getTrack('b');
  b.analyzer.analyze = () => {
    throw new Error('analysis failed');
  };
  const errors = [];
  const realError = console.error;
  console.error = (first) => errors.push(String(first));
  t.after(() => {
    console.error = realError;
  });
  return { window, TM, b, errors };
}

test('a walk whose analysis fails still has its graph drawn on opening', async (t) => {
  const { window, TM, b, errors } = await boot(t);
  let drawsOfB = 0;
  window.redraw = () => {
    if (window.AppState.analyzer === b.analyzer) drawsOfB++;
  };
  TM.switchActiveTrack('b');
  assert.ok(
    errors.includes('Analysis error:'),
    'the analysis did fail (the test went down the error path)',
  );
  assert.ok(drawsOfB >= 1, 'the graph is drawn with walk b open');
});

test('a draw that also fails does not stop the rest of the switch', async (t) => {
  const { window, TM, errors } = await boot(t);
  window.redraw = () => {
    throw new Error('draw failed');
  };
  const exportBtn = window.document.getElementById('exportCsvBtn');
  exportBtn.setAttribute('disabled', '');
  assert.doesNotThrow(() => TM.switchActiveTrack('b'));
  assert.ok(errors.includes('Draw error:'), 'the failed draw is logged');
  assert.strictEqual(window.AppState.activeTrackId, 'b');
  assert.ok(
    !exportBtn.hasAttribute('disabled'),
    'the steps after the analysis still ran',
  );
});
