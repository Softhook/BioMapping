/**
 * The main panels across a change of view (GSREvents.showView), on the real
 * index.html: a panel left full screen closes, the map is opened or shut for
 * the new view's walks, the open walk is framed again if the smaller Single map
 * cuts it off, and Esc while drawing a street leaves a full-screen map as it is.
 *
 * Run: node --test tests/test_view_switch_panels.js  (or `npm test` for all)
 */

const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('./support/boot_app.js');

async function boot() {
  const { window } = await bootApp();
  window.setup();
  const document = window.document;
  return {
    window,
    document,
    $: (id) => document.getElementById(id),
    click: (el) =>
      el.dispatchEvent(new window.Event('click', { bubbles: true })),
    fullScreenPanel: () =>
      document.querySelector('.panel-fullscreen-overlay > section')?.id ?? null,
  };
}

test('changing view closes a panel left full screen and puts it back in the column', async () => {
  const { document, $, click, fullScreenPanel } = await boot();
  const panel = $('mapPanel');
  const next = panel.nextElementSibling;
  click($('btnMapFullscreen'));
  assert.strictEqual(fullScreenPanel(), 'mapPanel');

  click($('btnCollectiveView'));
  assert.strictEqual(fullScreenPanel(), null, 'no panel full screen');
  assert.strictEqual(
    document.querySelector('.panel-fullscreen-overlay'),
    null,
    'the overlay is gone',
  );
  assert.strictEqual(panel.nextElementSibling, next, 'back in its place');
  assert.ok(
    !$('btnMapFullscreen').classList.contains('is-fullscreen'),
    'its button shows full screen as off',
  );
});

test('the map is opened or shut for every view but Live, before the view draws', async () => {
  const { window, $, click } = await boot();
  const calls = [];
  const ui = window.GSRUI; // Controllers.ui
  const real = ui.syncMapPanelForSpatialData;
  ui.syncMapPanelForSpatialData = () => {
    // The view's classes are already on (the map header follows them).
    calls.push(`${window.AppState.viewMode}:${$('mapPanel').dataset.view}`);
  };
  try {
    click($('btnCollectiveView'));
    click($('btnLiveView'));
    click($('btnSingleView'));
  } finally {
    ui.syncMapPanelForSpatialData = real;
  }
  assert.deepStrictEqual(calls.slice(0, 1), ['collective:collective']);
  assert.ok(
    !calls.some((c) => c.startsWith('live')),
    'not on entering Live (no map there)',
  );
  assert.ok(calls.includes('single:single'), 'on entering Single');
});

test('opening Single asks for the walk to be framed: what was shown is noted before the map is measured again', async () => {
  const { window, $, click } = await boot();
  const mm = window.AppState.mapManager;
  const calls = [];
  mm.noteViewLeft = (view) => calls.push(`left ${view}`);
  mm.frameWalkIfCutOff = () => calls.push('frame if cut off');
  mm.map.invalidateSize = () => calls.push('measured');

  click($('btnCollectiveView'));
  click($('btnSingleView'));
  assert.deepStrictEqual(calls, [
    'left single',
    'measured',
    'left collective',
    'measured',
    'frame if cut off',
  ]);

  // Live hides the map: there is nothing to note on the way back.
  click($('btnLiveView'));
  calls.length = 0;
  click($('btnSingleView'));
  assert.deepStrictEqual(calls, ['measured']);
});

test('Esc while drawing a street stops the drawing and leaves the map full screen; the next Esc leaves full screen', async () => {
  const { window, document, $, click, fullScreenPanel } = await boot();
  const street = window.GSRStreetView;
  click($('btnMapFullscreen'));
  assert.strictEqual(fullScreenPanel(), 'mapPanel');

  // Drawing in Street view (set directly: entering Street needs walks).
  street._bindOnce();
  window.AppState.viewMode = 'street';
  street._drawing = true;
  let cancelled = 0;
  const realCancel = street._cancelDraw;
  street._cancelDraw = () => {
    cancelled++;
    street._drawing = false;
  };
  const esc = () =>
    $('map').dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
  try {
    esc();
    assert.strictEqual(cancelled, 1, 'the drawing stopped');
    assert.strictEqual(fullScreenPanel(), 'mapPanel', 'still full screen');

    esc();
    assert.strictEqual(cancelled, 1);
    assert.strictEqual(fullScreenPanel(), null, 'the next Esc leaves it');
    assert.ok(document.querySelector('.main-content').contains($('mapPanel')));
  } finally {
    street._cancelDraw = realCancel;
    street._drawing = false;
  }
});
