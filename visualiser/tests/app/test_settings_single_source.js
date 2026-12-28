/**
 * Settings live in one place each: a walk's in track.filterParams /
 * track.gpsFilterParams, Collective view's Places settings in
 * AppState.collectivePlaces. The sliders only show them. Moving a slider
 * saves it straight away; analysis and the map read the saved settings,
 * never the sliders. On the real index.html, with the fixture walk.
 *
 * Run: node --test tests/app/test_settings_single_source.js  (or `npm test`)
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

/** Boot the app with two copies of the fixture walk; the first is open. */
async function boot() {
  const { window } = await bootApp();
  window.setup();
  const TM = window.GSRTrackManager;
  TM._addParsedTrack(CSV, 'a', 'a.csv');
  TM._addParsedTrack(CSV, 'b', 'b.csv');
  TM.switchActiveTrack('a');
  const AS = window.AppState;
  return {
    window,
    AS,
    walk: (id) => AS.collectiveManager.getTrack(id),
    /** Move a slider as a person does: a new value, then 'input'. */
    move(id, value) {
      const el = window.document.getElementById(id);
      el.value = String(value);
      el.dispatchEvent(new window.Event('input', { bubbles: true }));
    },
  };
}

test('moving a slider saves it into the open walk at once, not a frame later', async () => {
  const { AS, walk, move } = await boot();
  // Identity checks with assert.ok: a failing strictEqual would print the
  // whole walk, whose stand-in map layers never finish printing.
  assert.ok(AS.activeTrack === walk('a'), 'walk a is the open walk');
  move('peakThreshold', 0.03);
  move('gpsTrackWeight', 9);
  assert.strictEqual(walk('a').filterParams.peakThreshold, 0.03);
  assert.strictEqual(walk('a').gpsFilterParams.trackWeight, 9);
  assert.notStrictEqual(
    walk('b').filterParams.peakThreshold,
    0.03,
    'the other walk keeps its own',
  );
});

test('Single view analyses the open walk with its saved settings, not what a slider shows', async () => {
  const { window, AS, walk } = await boot();
  // A slider changed without the person moving it (no 'input'): not a
  // setting, so it must not reach the analysis.
  window.document.getElementById('peakThreshold').value = '0.2';
  window.GSRUI.runAnalysis();
  assert.ok(
    AS.analyzer._hotspotParams === walk('a').filterParams,
    'analysed with the walk’s own settings object',
  );
  assert.notStrictEqual(walk('a').filterParams.peakThreshold, 0.2);
});

test('Places sliders save into Collective’s settings only, and Single view neither reads nor renders Places', async () => {
  const { window, AS, walk, move } = await boot();
  const walkGps = structuredClone(walk('a').gpsFilterParams);
  window.GSREvents.showView('collective');
  move('placeMergeDistance', 85);
  assert.strictEqual(AS.collectivePlaces.placeMergeDistance, 85);
  assert.deepStrictEqual(
    walk('a').gpsFilterParams,
    walkGps,
    'the open walk’s settings are untouched',
  );

  const mm = AS.mapManager;
  assert.strictEqual(
    mm._arousalPlaceParams({ activeTrackCount: 2 }).mergeM,
    85,
    'the Collective map uses Collective’s setting',
  );

  // Single view renders no Places and does not overwrite Collective's setting.
  window.GSREvents.showView('single');
  assert.strictEqual(mm.clusterLayers.length, 0);
  assert.strictEqual(AS.collectivePlaces.placeMergeDistance, 85);
  assert.strictEqual(
    Number(window.document.getElementById('placeMergeDistance').value),
    85,
    'Single view leaves Collective’s Places slider value alone',
  );

  // Back in Collective view the slider still shows 85.
  window.GSREvents.showView('collective');
  assert.strictEqual(
    Number(window.document.getElementById('placeMergeDistance').value),
    85,
  );
});

test('a project opened in Single view shows its saved Places settings once Collective view opens', async () => {
  const { window, AS } = await boot();
  const saved = {
    placeMergeDistance: 90,
    maxArousalPlaces: 7,
    minPlaceWalks: 3,
  };
  window.GSRCollectiveProject._restoreProjectState(
    { settings: { sliders: saved, contour: {} } },
    'a',
  );
  assert.deepStrictEqual({ ...AS.collectivePlaces }, saved);

  window.GSREvents.showView('collective');
  const $ = (id) => window.document.getElementById(id);
  for (const [id, value] of Object.entries(saved)) {
    assert.strictEqual(Number($(id).value), value, `#${id} shows it`);
  }
  assert.strictEqual($('valPlaceMergeDistance').innerText, '90 m');
  assert.strictEqual($('valMinPlaceWalks').innerText, '3 walks');
});
