/**
 * Switching walks draws the graph once, inside runAnalysis(). When the new
 * walk's analysis fails, that draw must still happen, and the map, stat cards
 * and peaks table must change too, or the page keeps showing the walk before;
 * and a draw that fails as well must not stop the rest of the switch. On the real index.html, with the fixture walk.
 *
 * Run: node --test tests/app/test_walk_switch_draw.js  (or `npm test`)
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');

const CSV = fs.readFileSync(
  path.join(__dirname, '../../fixtures/default_processed.csv'),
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

test('a walk whose analysis fails still replaces the last walk on the map, stat cards and peaks table', async (t) => {
  const { window } = await bootApp();
  window.setup();
  const TM = window.GSRTrackManager;
  TM._addParsedTrack(CSV, 'walk-a', 'walk-a.csv');
  TM._addParsedTrack(CSV, 'walk-b', 'walk-b.csv');

  TM.switchActiveTrack('walk-a');
  const trackA = window.AppState.collectiveManager.getTrack('walk-a');
  const trackB = window.AppState.collectiveManager.getTrack('walk-b');
  const peaksA = trackA.analyzer.peaks.length;
  assert.ok(peaksA > 0, 'walk A has detected peaks');
  assert.strictEqual(
    window.document.querySelectorAll('#peaksTable tbody tr').length,
    peaksA,
    'walk A rows are immediately populated after switchActiveTrack',
  );

  // Force walk B to fail mid-analysis with empty peaks after already having
  // distinct raw duration so we can verify no walk A UI remains.
  trackB.analyzer.peaks = [];
  let mapRenderedForB = false;
  const origRenderData = window.AppState.mapManager.renderData;
  window.AppState.mapManager.renderData = function (analyzer, ...rest) {
    if (analyzer === trackB.analyzer) mapRenderedForB = true;
    return origRenderData.call(this, analyzer, ...rest);
  };
  trackB.analyzer.analyze = () => {
    throw new Error('forced analysis failure');
  };

  const realError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = realError;
  });

  TM.switchActiveTrack('walk-b');

  assert.ok(mapRenderedForB, 'map was updated for walk B despite failure');
  assert.strictEqual(
    String(window.document.getElementById('statPeakCount').innerText),
    '0',
    'stats card reflects walk B instead of stale walk A peak count',
  );
  const rows = window.document.querySelectorAll('#peaksTable tbody tr');
  assert.strictEqual(rows.length, 1);
  assert.ok(
    rows[0].classList.contains('empty-row'),
    'peaks table shows empty state for walk B rather than walk A rows',
  );
});
