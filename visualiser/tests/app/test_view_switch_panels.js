/**
 * The main panels across a change of view (GSREvents.showView), on the real
 * index.html: a panel left full screen closes, the map is opened or shut for
 * the new view's walks, the open walk is framed again if the smaller Single map
 * cuts it off, and Esc while drawing a street, or on a message box or the
 * street-level picture window, leaves a full-screen map as it is.
 *
 * Run: node --test tests/app/test_view_switch_panels.js  (or `npm test` for all)
 */

const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');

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

test('Esc on a message box shuts only the box; the next Esc leaves full screen', async () => {
  const { window, document, $, click, fullScreenPanel } = await boot();
  click($('btnMapFullscreen'));
  const answer = window.GSRNotices.dialog({
    title: 'Go on?',
    buttons: [{ label: 'Yes', value: 'yes' }],
  });
  const esc = () =>
    document.activeElement.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
  esc();
  assert.strictEqual(await answer, null, 'shut without an answer');
  assert.strictEqual(document.querySelector('.notice-dialog-overlay'), null);
  assert.strictEqual(fullScreenPanel(), 'mapPanel', 'still full screen');

  esc();
  assert.strictEqual(fullScreenPanel(), null, 'the next Esc leaves it');
});

function gpsCsv(seconds = 20) {
  const lines = [
    '# RecordingStartTime:1797245700',
    'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m',
  ];
  for (let t = 0; t <= seconds; t++) {
    lines.push(
      `${t.toFixed(2)},${(51.5 + t * 0.00002).toFixed(7)},-0.1000000,1.0,1.5,8,3,1.5,0.0,2.5,3.0`,
    );
  }
  return lines.join('\n');
}

function gsrOnlyCsv(seconds = 20) {
  const lines = [
    '# RecordingStartTime:1797245700',
    '# Mode:GSR Only',
    'timestamp,gsr_raw',
  ];
  for (let t = 0; t <= seconds; t++) {
    lines.push(`${t.toFixed(2)},${(2.5 + Math.sin(t / 3) * 0.5).toFixed(2)}`);
  }
  return lines.join('\n');
}

test('manual #mapPanel collapse survives GPS -> GSR-only -> GPS switch', async () => {
  const { window, $, click } = await boot();
  const tm = window.GSRTrackManager;
  const gps = tm._addTrackFromCsv(gpsCsv(), 'gps_1', 'gps.csv');
  const gsrOnly = tm._addTrackFromCsv(gsrOnlyCsv(), 'gsr_1', 'gsr.csv');

  tm.switchActiveTrack(gps.id);
  assert.strictEqual($('mapPanel').classList.contains('collapsed'), false);

  // Manually collapse the map panel.
  click($('btnMapCollapse'));
  assert.strictEqual($('mapPanel').classList.contains('collapsed'), true);

  tm.switchActiveTrack(gsrOnly.id);
  assert.strictEqual($('mapPanel').classList.contains('collapsed'), true);

  // Switching back to GPS must respect the user's manual collapse.
  tm.switchActiveTrack(gps.id);
  assert.strictEqual(
    $('mapPanel').classList.contains('collapsed'),
    true,
    'manual collapse must not be overridden by GSR-only detour',
  );
});

test('deleting last GSR-only track uncollapses #mapPanel; deleting last GPS track in Collective collapses it', async () => {
  const { window, $ } = await boot();
  const tm = window.GSRTrackManager;
  const gsrOnly = tm._addTrackFromCsv(gsrOnlyCsv(), 'gsr_1', 'gsr.csv');
  tm.switchActiveTrack(gsrOnly.id);
  assert.strictEqual($('mapPanel').classList.contains('collapsed'), true);

  tm.deleteTrack(gsrOnly.id);
  assert.strictEqual(
    $('mapPanel').classList.contains('collapsed'),
    false,
    'empty state must not leave map stuck collapsed',
  );

  // Collective mode with one GPS + one GSR-only track.
  const gps = tm._addTrackFromCsv(gpsCsv(), 'gps_1', 'gps.csv');
  const gsr2 = tm._addTrackFromCsv(gsrOnlyCsv(), 'gsr_2', 'gsr2.csv');
  tm.switchActiveTrack(gsr2.id);
  window.GSREvents.showView('collective');
  assert.strictEqual($('mapPanel').classList.contains('collapsed'), false);

  tm.deleteTrack(gps.id);
  assert.strictEqual(
    $('mapPanel').classList.contains('collapsed'),
    true,
    'deleting the last GPS walk in Collective collapses the map',
  );
});

test('GSR-only track exits fullscreen #mapPanel and hidden #environmentalPanel exits fullscreen', async () => {
  const { window, $, click, fullScreenPanel } = await boot();
  const tm = window.GSRTrackManager;
  const gps = tm._addTrackFromCsv(gpsCsv(), 'gps_1', 'gps.csv');
  tm.switchActiveTrack(gps.id);

  click($('btnMapFullscreen'));
  assert.strictEqual(fullScreenPanel(), 'mapPanel');

  const gsrOnly = tm._addTrackFromCsv(gsrOnlyCsv(), 'gsr_1', 'gsr.csv');
  tm.switchActiveTrack(gsrOnly.id);
  assert.strictEqual(fullScreenPanel(), null, 'exited map fullscreen');
  assert.strictEqual($('mapPanel').classList.contains('collapsed'), true);

  // #environmentalPanel fullscreen exits when refreshOsmControls hides it.
  $('environmentalPanel').hidden = false;
  click($('btnEnvFullscreen'));
  assert.strictEqual(fullScreenPanel(), 'environmentalPanel');
  window.GSRUI.refreshOsmControls();
  assert.strictEqual(fullScreenPanel(), null, 'exited env fullscreen');
  assert.strictEqual($('environmentalPanel').hidden, true);
});

test('map PNG/SVG exports warn on GSR-only walks, collapsed map, or 3D SVG', async () => {
  const { window, $, click } = await boot();
  const tm = window.GSRTrackManager;
  const warnings = [];
  const origWarn = window.GSRNotices.warn;
  window.GSRNotices.warn = (msg) => warnings.push(msg);
  try {
    const gsrOnly = tm._addTrackFromCsv(gsrOnlyCsv(), 'gsr_1', 'gsr.csv');
    tm.switchActiveTrack(gsrOnly.id);

    await window.GSRUI.saveMapImage();
    click($('exportSvgBtn'));
    assert.ok(warnings.some((w) => /GPS data/i.test(w)));

    warnings.length = 0;
    const gps = tm._addTrackFromCsv(gpsCsv(), 'gps_1', 'gps.csv');
    tm.switchActiveTrack(gps.id);
    $('mapPanel').classList.add('collapsed');
    await window.GSRUI.saveMapImage();
    click($('exportSvgBtn'));
    assert.strictEqual(warnings.length, 2, 'both exports warn while collapsed');

    $('mapPanel').classList.remove('collapsed');
    window.AppState.surfaceView = 'globe';
    warnings.length = 0;
    click($('exportSvgBtn'));
    assert.ok(warnings.some((w) => /2D Map/i.test(w)));
  } finally {
    window.GSRNotices.warn = origWarn;
  }
});

test('focusOnPeak opens #gsrPanel from table, exits #eventsPanel fullscreen, and opens #eventsPanel from graph on GSR-only', async () => {
  const { window, $, click, fullScreenPanel } = await boot();
  const tm = window.GSRTrackManager;
  const gsrOnly = tm._addTrackFromCsv(gsrOnlyCsv(40), 'gsr_1', 'gsr.csv');
  tm.switchActiveTrack(gsrOnly.id);
  window.AppState.analyzer.peaks = [
    { index: 10, onsetIndex: 5, time: 10, onsetTime: 5, amplitude: 0.5 },
  ];

  // Table click while #eventsPanel is fullscreen and #gsrPanel is collapsed.
  $('gsrPanel').classList.add('collapsed');
  click($('btnEventsFullscreen'));
  assert.strictEqual(fullScreenPanel(), 'eventsPanel');
  window.GSRUI.focusOnPeak(0, 'table');
  assert.strictEqual(fullScreenPanel(), null, 'exited events fullscreen');
  assert.strictEqual($('gsrPanel').classList.contains('collapsed'), false);

  // Graph click on GSR-only walk expands #eventsPanel.
  $('eventsPanel').classList.add('collapsed');
  window.GSRUI.focusOnPeak(0, 'graph');
  assert.strictEqual($('eventsPanel').classList.contains('collapsed'), false);
});

test('OSM button warns visibly on GSR-only walk; Track Quality says Not recorded for GSR Only', async () => {
  const { window } = await boot();
  const tm = window.GSRTrackManager;
  const warnings = [];
  const origWarn = window.GSRNotices.warn;
  window.GSRNotices.warn = (msg) => warnings.push(msg);
  try {
    const gsrOnly = tm._addTrackFromCsv(gsrOnlyCsv(), 'gsr_1', 'gsr.csv');
    tm.switchActiveTrack(gsrOnly.id);

    await window.GSRUI.setOsmOverlay(true);
    assert.ok(warnings.some((w) => /No GPS fixes/i.test(w)));

    const summary = window.GSRTrackQualityPopup.computeSummary(gsrOnly);
    assert.strictEqual(summary.gps.notRecorded, true);
    const html = window.GSRTrackQualityPopup.renderCardHtml(summary);
    assert.ok(html.includes('Not recorded'));
  } finally {
    window.GSRNotices.warn = origWarn;
  }
});

test('Cmd+F / Ctrl+F and select/contentEditable focus do not trigger fullscreen', async () => {
  const { window, $, fullScreenPanel } = await boot();
  window.document.dispatchEvent(
    new window.KeyboardEvent('keydown', {
      key: 'f',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  window.document.dispatchEvent(
    new window.KeyboardEvent('keydown', {
      key: 'f',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  const select = window.document.createElement('select');
  $('appHeader')?.appendChild?.(select);
  select.dispatchEvent(
    new window.KeyboardEvent('keydown', {
      key: 'f',
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.strictEqual(fullScreenPanel(), null);
  assert.strictEqual(window.GSRLayoutManager.isDisplayMode, false);
});

test('handleLiveLabelInput does not overwrite a map popup belonging to another peak', async () => {
  const { window } = await boot();
  window.AppState.analyzer.peaks = [{ time: 1 }, { time: 2 }];
  const popup = window.document.createElement('textarea');
  popup.className = 'peak-popup-label-input';
  popup.dataset.peakIdx = '0';
  popup.value = 'Keep me';
  window.document.body.appendChild(popup);
  const origRedraw = window.redraw;
  window.redraw = () => {};
  try {
    window.GSRUI.handleLiveLabelInput(1, 'Other peak');
    assert.strictEqual(popup.value, 'Keep me');
    window.GSRUI.handleLiveLabelInput(0, 'Same peak');
    assert.strictEqual(popup.value, 'Same peak');
  } finally {
    window.redraw = origRedraw;
    popup.remove();
  }
});

test('leaving Collective view cancels any pending collective map redraw and blocks stale calls', async () => {
  const { window, $, click } = await boot();
  click($('btnCollectiveView'));
  let calls = 0;
  const orig = window.AppState.mapManager.renderCollectiveData;
  window.AppState.mapManager.renderCollectiveData = () => {
    calls++;
  };
  try {
    window.GSRUI.updateCollectiveMap();
    click($('btnSingleView'));
    window.GSRUI._updateCollectiveMapNow();
    await new Promise((r) => setTimeout(r, 160));
    assert.strictEqual(calls, 0);
  } finally {
    window.AppState.mapManager.renderCollectiveData = orig;
  }
});

test('setResponseDelay clamps viewDuration when the delay decreases', async () => {
  const { window } = await boot();
  const AS = window.AppState;
  AS.totalDuration = 100;
  AS.setResponseDelay(8);
  AS.viewDuration = 105; // shorter than 108, so wasWhole === false
  AS.viewStartTime = 0;
  AS.setResponseDelay(0);
  assert.strictEqual(AS.viewDuration, 100);
});

test('New street opens a shut map at once, before the roads have loaded', async () => {
  const { window, $, click } = await boot();
  const street = window.GSRStreetView;
  const real = {
    _walks: street._walks,
    _layers: street._layers,
    _drawMode: street._drawMode,
    _waitForRoads: street._waitForRoads,
  };
  let roadsLoaded;
  street._walks = [{}];
  street._layers = {};
  street._drawMode = 'road';
  street._waitForRoads = () => new Promise((done) => (roadsLoaded = done));
  window.AppState.viewMode = 'street';
  try {
    const shut = () => $('mapPanel').classList.contains('collapsed');
    if (!shut()) click($('btnMapCollapse'));
    assert.ok(shut());
    const started = street._startDraw();
    assert.ok(!shut(), 'the map is open while the roads load');

    window.AppState.viewMode = 'single'; // gone elsewhere meanwhile
    roadsLoaded(true);
    await started;
    assert.ok(!street._drawing);
  } finally {
    Object.assign(street, real);
  }
});

test('Esc on the street-level picture window shuts only the window', async () => {
  const { window, $, click, fullScreenPanel } = await boot();
  click($('btnMapFullscreen'));
  window.GSRUI.openStreetView(51.5, -0.1, 'Here', 0);
  assert.notStrictEqual($('streetviewModal').style.display, 'none');
  const esc = () =>
    window.document.activeElement.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
  esc();
  assert.strictEqual($('streetviewModal').style.display, 'none');
  assert.strictEqual(fullScreenPanel(), 'mapPanel', 'still full screen');

  esc();
  assert.strictEqual(fullScreenPanel(), null, 'the next Esc leaves it');
});

test('the NDVI map colours are offered for a walk with NDVI readings, not for any walk with roads', async () => {
  const { window, $ } = await boot();
  const offered = (value) =>
    !$('mapColoringMetric').querySelector(`option[value="${value}"]`).disabled;
  const walk = (row) => {
    window.AppState.analyzer = {
      isEnriched: true,
      raw: [row],
      osmGeoms: null,
    };
    window.GSRUI.refreshOsmControls();
  };
  const ui = window.GSRUI;
  const real = ui.updateEnvironmentalDashboard;
  ui.updateEnvironmentalDashboard = () => {};
  try {
    walk({ ndvi: 0.4, ndvi_50m: 0.4 });
    assert.ok(offered('ndvi') && offered('ndvi_50m'));

    $('mapColoringMetric').value = 'ndvi';
    walk({ osm_road_class: 'residential', ndvi: null, ndvi_50m: null });
    assert.ok(offered('roadClass'));
    assert.ok(!offered('ndvi') && !offered('ndvi_50m'));
    assert.strictEqual(
      $('mapColoringMetric').value,
      'gsr',
      'a colour with nothing to show goes back to the skin signal',
    );
  } finally {
    ui.updateEnvironmentalDashboard = real;
  }
});

test('Rise Speed legend renders 5 discrete swatches instead of a gradient bar', async () => {
  const { window, document } = await boot();
  const mm = window.AppState.mapManager;
  mm.activeColoringMetric = 'responseDynamics';
  const html = mm.buildLegendHtml();
  const wrap = document.createElement('div');
  wrap.innerHTML = html;
  assert.strictEqual(
    wrap.querySelector('.legend-gradient'),
    null,
    'no smooth gradient for discrete Rise Speed bands',
  );
  const rows = [...wrap.querySelectorAll('.legend-swatch-row')].map((el) =>
    el.textContent.trim(),
  );
  assert.deepStrictEqual(rows, window.ResponseDynamics.SPEED_LABELS);
});

test('Peak Detector controls are radio buttons that keep dependent controls in sync', async () => {
  const { window, $ } = await boot();
  const ids = [
    'useFullScanDetector',
    'usePeakProminence',
    'useDeconvolution',
    'useSparsEDA',
    'useCvxEDA',
  ];
  for (const id of ids) {
    const el = $(id);
    assert.strictEqual(el.type, 'radio', `${id} is a radio button`);
    assert.strictEqual(el.name, 'peakDetector', `${id} shares group name`);
  }

  const pick = (id) => {
    const el = $(id);
    el.checked = true;
    el.dispatchEvent(new window.Event('change', { bubbles: true }));
  };

  pick('useCvxEDA');
  assert.strictEqual($('tonicMethod').disabled, true);
  assert.strictEqual($('tonicWindow').disabled, true);
  assert.ok($('tonicMethodGroup').classList.contains('ctrl-inert'));

  pick('usePeakProminence');
  assert.strictEqual($('tonicMethod').disabled, false);
  assert.strictEqual($('shapeMinSnr').disabled, true);
  assert.ok(
    $('shapeMinSnr').closest('.slider-group').classList.contains('ctrl-inert'),
  );

  pick('useFullScanDetector');
  assert.strictEqual($('shapeMinSnr').disabled, false);
  assert.strictEqual($('tonicMethod').disabled, false);
  assert.strictEqual($('useFullScanDetector').checked, true);
});

test('Surface Opacity and Min Walks per Place show when they are off, and Peak Preservation is hidden when it does nothing', async () => {
  const { window, $, click } = await boot();
  click($('btnCollectiveView'));

  // Surface Opacity: toggled off -> inert and disabled; back on -> enabled.
  assert.strictEqual($('surfaceOpacity').disabled, false);
  click($('btnToggleMapSurface'));
  assert.ok($('surfaceOpacityGroup').classList.contains('ctrl-inert'));
  assert.strictEqual($('surfaceOpacity').disabled, true);
  click($('btnToggleMapSurface'));
  assert.ok(!$('surfaceOpacityGroup').classList.contains('ctrl-inert'));
  assert.strictEqual($('surfaceOpacity').disabled, false);

  // Min Walks per Place: off at 1, active at 2.
  const minWalks = $('minPlaceWalks');
  const minWalksGroup = $('minPlaceWalksGroup');
  minWalks.value = '1';
  minWalks.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.ok(minWalksGroup.classList.contains('filter-off'));
  minWalks.value = '2';
  minWalks.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.ok(!minWalksGroup.classList.contains('filter-off'));

  // Peak Preservation does nothing for 'peaks', so it is not on screen then.
  const topo = $('topoSource');
  topo.value = 'peaks';
  topo.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.strictEqual($('peakPreservationGroup').style.display, 'none');

  topo.value = 'phasic';
  topo.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.strictEqual($('peakPreservationGroup').style.display, '');
});

test('Arousal Places sidebar group and map Places button are shown only in Collective view', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const css = fs.readFileSync(path.join(__dirname, '../../styles.css'), 'utf8');
  assert.match(
    css,
    /\.main-layout:not\(\.collective-mode\)\s+#arousalPlacesGroup\b[^{]*\{[^}]*\bdisplay:\s*none\b/,
    'styles.css hides #arousalPlacesGroup outside collective mode with display: none',
  );
  assert.match(
    css,
    /#mapPanel:not\(\[data-view="collective"\]\)\s+#btnToggleMapClusters\b[^{]*\{[^}]*\bdisplay:\s*none\b/,
    'styles.css hides #btnToggleMapClusters outside collective mode with display: none',
  );

  const { $, click } = await boot();
  const layout = $('mapPanel').closest('.main-layout');
  assert.ok(!layout.classList.contains('collective-mode'));
  assert.strictEqual($('mapPanel').dataset.view, 'single');

  click($('btnCollectiveView'));
  assert.ok(layout.classList.contains('collective-mode'));
  assert.strictEqual($('mapPanel').dataset.view, 'collective');

  click($('btnStreetView'));
  assert.ok(!layout.classList.contains('collective-mode'));
  assert.strictEqual($('mapPanel').dataset.view, 'street');

  click($('btnLiveView'));
  assert.ok(!layout.classList.contains('collective-mode'));
  assert.strictEqual($('mapPanel').dataset.view, 'live');
});

test('Street View modal hides Mapillary link on Google tab and loads embed on key save', async () => {
  const { window, $ } = await boot();
  const prevStorageDesc = Object.getOwnPropertyDescriptor(
    global,
    'localStorage',
  );
  const store = new Map();
  Object.defineProperty(global, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  });
  try {
    window.GSRUI.openStreetView(51.5, -0.1, 'Test Spot', 90);
    assert.strictEqual($('svMapillaryExtLink').style.display, 'none');
    assert.strictEqual($('svGoogleIframeContainer').style.display, 'none');

    window.GSRUI.switchStreetViewTab('mapillary');
    assert.strictEqual($('svMapillaryExtLink').style.display, '');

    $('svApiKeyInput').value = 'fake-test-key';
    window.GSRUI.saveGoogleMapsKey();
    assert.strictEqual($('svTabGoogle').classList.contains('active'), true);
    assert.strictEqual($('svMapillaryExtLink').style.display, 'none');
    assert.strictEqual($('svGoogleIframeContainer').style.display, '');
    assert.strictEqual($('svGoogleFallback').style.display, 'none');
    window.GSRUI.closeStreetViewModal();
  } finally {
    if (prevStorageDesc) {
      Object.defineProperty(global, 'localStorage', prevStorageDesc);
    } else {
      delete global.localStorage;
    }
  }
});

test('Unsaved Labels dialog names the export button for what it actually exports', async () => {
  const { window, document } = await boot();

  const allPromise = window.GSRUI.showUnsavedLabelsModal(
    'All',
    'ALL',
    () => {},
  );
  let primary = document.querySelector(
    '.notice-dialog-actions .btn-primary',
  ).textContent;
  assert.strictEqual(primary, 'Export Project (.zip)');
  document.querySelector('.notice-dialog-actions button:last-child').click();
  await allPromise;

  const onePromise = window.GSRUI.showUnsavedLabelsModal(
    'Walk 1',
    't1',
    () => {},
  );
  primary = document.querySelector(
    '.notice-dialog-actions .btn-primary',
  ).textContent;
  assert.strictEqual(primary, 'Export CSV');
  document.querySelector('.notice-dialog-actions button:last-child').click();
  await onePromise;
});

test('Copy This Walk Settings to All asks for confirmation before overwriting other walks', async () => {
  const { window, document, $, click } = await boot();
  const tm = window.GSRTrackManager;
  const t1 = tm._addTrackFromCsv(gsrOnlyCsv(), 'w1', 'walk1.csv');
  const t2 = tm._addTrackFromCsv(gsrOnlyCsv(), 'w2', 'walk2.csv');
  tm.switchActiveTrack(t1.id);
  t1.filterParams.peakThreshold = 0.25;
  t2.filterParams.peakThreshold = 0.05;

  // Cancel: second walk must remain unchanged.
  click($('btnApplyActiveToAll'));
  const cancelBtn = [
    ...document.querySelectorAll('.notice-dialog-actions button'),
  ].find((b) => b.textContent === 'Cancel');
  assert.ok(cancelBtn, 'confirmation dialog appears with Cancel');
  cancelBtn.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(t2.filterParams.peakThreshold, 0.05);

  // Confirm: settings are copied to the second walk (BusyOverlay yields to paint).
  click($('btnApplyActiveToAll'));
  const confirmBtn = document.querySelector(
    '.notice-dialog-actions .btn-primary',
  );
  assert.strictEqual(confirmBtn.textContent, 'Copy Settings');
  confirmBtn.click();
  await new Promise((r) => setTimeout(r, 150));
  assert.strictEqual(t2.filterParams.peakThreshold, 0.25);
});

test('writeGsrSlidersToDom preserves detector precedence on real radio buttons', async () => {
  const { window, $ } = await boot();
  const { writeGsrSlidersToDom } = require('../../src/ui/storage.mjs');
  const S = window.AppState.sliders;
  writeGsrSlidersToDom(
    {
      usePeakProminence: true,
      useDeconvolution: true,
      useCvxEDA: true,
    },
    S,
  );
  assert.strictEqual($('usePeakProminence').checked, true);
  assert.strictEqual($('useCvxEDA').checked, false);
  assert.strictEqual($('useDeconvolution').checked, false);
  assert.strictEqual($('useFullScanDetector').checked, false);

  // Partial preset naming a lower-priority detector overrides the current radio.
  writeGsrSlidersToDom({ useCvxEDA: true }, S);
  assert.strictEqual($('useCvxEDA').checked, true);
  assert.strictEqual($('usePeakProminence').checked, false);

  // Preset with no detector keys leaves the current detector untouched.
  writeGsrSlidersToDom({ peakThreshold: 0.1 }, S);
  assert.strictEqual($('useCvxEDA').checked, true);

  writeGsrSlidersToDom(
    {
      usePeakProminence: false,
      useCvxEDA: false,
      useSparsEDA: false,
      useDeconvolution: false,
    },
    S,
  );
  assert.strictEqual($('useFullScanDetector').checked, true);
});

test('rfFluidMode stays hidden until active view has RF data and RF overlay is turned on', async () => {
  const { window, $ } = await boot();
  const mm = window.AppState.mapManager;
  const mode = $('rfFluidMode');

  assert.strictEqual(mode.hidden, true, 'hidden by default');

  mm.showRFFluid = false;
  mm._updateRfFluidButtonState(false);
  assert.strictEqual(mode.hidden, true, 'hidden with no RF data');

  mm._updateRfFluidButtonState(true);
  assert.strictEqual(mode.hidden, true, 'hidden while RF overlay is off');

  mm.toggleRFFluid(true);
  assert.strictEqual(mode.hidden, false, 'shown when RF has data and is on');

  mm.clearAll();
  assert.strictEqual(mode.hidden, true, 'hidden after clearing the last walk');

  mm._updateRfFluidButtonState(true);
  assert.strictEqual(mode.hidden, false, 'shown again when RF walk returns');

  mm.toggleRFFluid(false);
  assert.strictEqual(mode.hidden, true, 'hidden again when RF is toggled off');
});

test('Street View: Change key brings the key box back, so a wrong key can be put right', async () => {
  const { window, $, click } = await boot();
  const shown = (id) => $(id).style.display !== 'none';
  try {
    window.GSRUI._svApiKey = null;
    window.GSRUI.openStreetView(51.5, -0.1, 'Wrong Key Spot', 0);
    assert.ok(!shown('svChangeKeyBtn'), 'nothing to change before a key');

    $('svApiKeyInput').value = 'wrong-key';
    click($('svApiKeySaveBtn'));
    assert.ok(shown('svChangeKeyBtn'));
    assert.ok(!shown('svGoogleFallback'));

    click($('svTabMapillary'));
    assert.ok(!shown('svChangeKeyBtn'), 'not on the Mapillary tab');
    click($('svTabGoogle'));

    click($('svChangeKeyBtn'));
    assert.ok(shown('svGoogleFallback'), 'the key box is back');
    assert.ok(!shown('svGoogleIframeContainer'));
    assert.ok(!shown('svChangeKeyBtn'));
    assert.strictEqual($('svApiKeyInput').value, 'wrong-key');

    $('svApiKeyInput').value = 'right-key';
    click($('svApiKeySaveBtn'));
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(shown('svGoogleIframeContainer'));
    assert.match($('svGoogleIframe').src, /key=right-key&/);
    window.GSRUI.closeStreetViewModal();
  } finally {
    window.GSRUI._svApiKey = null;
  }
});

test('saveGoogleMapsKey still embeds Street View in-session when localStorage throws', async () => {
  const { window, $ } = await boot();
  const prevStorageDesc = Object.getOwnPropertyDescriptor(
    global,
    'localStorage',
  );
  Object.defineProperty(global, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('storage blocked');
    },
  });
  try {
    window.GSRUI._svApiKey = null;
    window.GSRUI.openStreetView(51.5, -0.1, 'Blocked Storage Spot', 45);
    assert.strictEqual($('svGoogleIframeContainer').style.display, 'none');

    $('svApiKeyInput').value = 'session-only-key';
    window.GSRUI.saveGoogleMapsKey();
    assert.strictEqual($('svGoogleIframeContainer').style.display, '');
    assert.strictEqual($('svGoogleFallback').style.display, 'none');
    window.GSRUI.closeStreetViewModal();
  } finally {
    window.GSRUI._svApiKey = null;
    if (prevStorageDesc) {
      Object.defineProperty(global, 'localStorage', prevStorageDesc);
    } else {
      delete global.localStorage;
    }
  }
});

test('the Motion and Pulse & Steps views hide the Hotspots button but keep Peaks, which marks the overview strip', async () => {
  const { window, $ } = await boot();
  const sel = $('graphView');
  const shown = (id) => $(id).style.display !== 'none';

  for (const [view, hotspots] of [
    ['motion', false],
    ['heartRate', false],
    ['phasic', true],
    ['signal', true],
  ]) {
    sel.querySelector(`option[value="${view}"]`).disabled = false;
    sel.value = view;
    window.GSREvents.applyGraphView();
    assert.strictEqual(shown('btnToggleHotspots'), hotspots, view);
    assert.strictEqual(shown('btnTogglePeaks'), true, view);
  }
});

test('mapColoringMetric groups all 24 options into 5 optgroups without breaking OSM/NDVI toggles', async () => {
  const { $ } = await boot();
  const sel = $('mapColoringMetric');
  const groups = [...sel.querySelectorAll('optgroup')];
  assert.strictEqual(groups.length, 5);
  assert.deepStrictEqual(
    groups.map((g) => g.label),
    [
      'Skin Conductance',
      'Derived Indices',
      'Signal & Motion',
      'OpenStreetMap',
      'Satellite NDVI',
    ],
  );
  assert.strictEqual(sel.querySelectorAll('option').length, 24);
  assert.strictEqual(sel.querySelectorAll('.osm-option').length, 10);
  assert.strictEqual(sel.querySelectorAll('.ndvi-option').length, 2);
});

test('btnToggleJunctionDebug disables without enriched OSM ways and auto-turns off JunctionDebug', async () => {
  const { window, $ } = await boot();
  const btn = $('btnToggleJunctionDebug');
  assert.strictEqual(btn.disabled, true, 'starts disabled');

  window.GSRUI.updateEnvironmentalDashboard = () => {};
  const baseAnalyzer = {
    raw: [{ time: 0, val: 1, lat: 51.5, lon: -0.1 }],
    isEnriched: false,
    osmGeoms: null,
  };
  window.AppState.viewMode = 'single';
  window.AppState.analyzer = baseAnalyzer;
  window.GSRUI.refreshOsmControls();
  assert.strictEqual(btn.disabled, true, 'stays disabled without enrichment');
  assert.match(btn.title, /retrieve Spatial Data first/);

  window.AppState.analyzer = {
    ...baseAnalyzer,
    isEnriched: true,
    osmGeoms: null,
  };
  window.GSRUI.refreshOsmControls();
  assert.strictEqual(
    btn.disabled,
    true,
    'stays disabled without osmGeoms.ways',
  );
  assert.match(btn.title, /shapes/i);

  window.AppState.analyzer = {
    ...baseAnalyzer,
    isEnriched: true,
    osmGeoms: { ways: [] },
  };
  window.GSRUI.refreshOsmControls();
  assert.strictEqual(btn.disabled, false, 'enables when enriched with ways');

  btn.classList.add('active');
  window.JunctionDebug._on = true;

  window.AppState.analyzer = baseAnalyzer;
  window.GSRUI.refreshOsmControls();
  assert.strictEqual(btn.disabled, true);
  assert.strictEqual(btn.classList.contains('active'), false);
  assert.strictEqual(window.JunctionDebug.isOn(), false);
});

test('the Junctions button wakes up when the shapes arrive by the Junction Turns tab, not only by the OSM button', async () => {
  const { window, $ } = await boot();
  const btn = $('btnToggleJunctionDebug');
  window.GSRUI.updateEnvironmentalDashboard = () => {};
  window.AppState.viewMode = 'single';
  const analyzer = {
    raw: [{ time: 0, val: 1, lat: 51.5, lon: -0.1 }],
    isEnriched: true,
    osmGeoms: null,
  };
  window.AppState.analyzer = analyzer;
  window.GSRUI.refreshOsmControls();
  assert.strictEqual(btn.disabled, true);

  // Street data already in memory, so nothing is asked of the network.
  window.OSMEnricher.setAnalyzerOsmJson(
    analyzer,
    { elements: [] },
    { minLat: 51, maxLat: 52, minLon: -1, maxLon: 1 },
  );
  window.GSRUI.getSpatialTracks = () => ({
    validTracks: [{ id: 1, analyzer }],
  });
  await window.GSRUI.ensureOsmGeoms();
  assert.strictEqual(btn.disabled, false);
});

test('focusOnPeak from graph falls back to focusOnPeakLocation when map Peaks marker is hidden', async () => {
  const { window } = await boot();
  window.AppState.viewMode = 'single';
  window.AppState.surfaceView = 'map';
  window.AppState.analyzer = {
    raw: [{ time: 0, val: 1, lat: 51.5, lon: -0.1 }],
    peaks: [{ index: 0, time: 10, onsetTime: 8, amplitude: 0.5 }],
    responseDelay: 0,
    placeOf: () => ({ lat: 51.5, lon: -0.1 }),
  };
  window.AppState.timeAxisSpan = 60;
  window.AppState.clampViewStart = (t) => t;
  window.GSRUI.hasActiveSpatialData = () => true;

  let popped = 0;
  let focused = null;
  const fakeMarker = {
    openPopup() {
      popped++;
    },
  };
  const mm = window.AppState.mapManager;
  mm.getPeakMarkerByIndex = () => fakeMarker;
  mm.focusOnPeakLocation = (idx) => {
    focused = idx;
  };

  let onMap = false;
  mm.map.hasLayer = () => onMap;
  window.GSRUI.focusOnPeak(0, 'graph');
  await new Promise((r) => setTimeout(r, 120));
  assert.strictEqual(focused, 0, 'panned to peak location when marker hidden');
  assert.strictEqual(popped, 0, 'did not call openPopup on hidden marker');

  focused = null;
  onMap = true;
  window.GSRUI.focusOnPeak(0, 'graph');
  await new Promise((r) => setTimeout(r, 120));
  assert.strictEqual(popped, 1, 'opened popup when marker visible');
  assert.strictEqual(focused, null);
});

test('collapsible sidebar headers toggle card, sync aria-expanded/title, and skip inner buttons', async () => {
  const { $ } = await boot();
  const card = $('gsrFilteringCard');
  const btn = $('btnGsrFilteringCollapse');
  const h2 = card.querySelector('h2');

  assert.strictEqual(card.classList.contains('collapsed'), true);
  assert.strictEqual(btn.getAttribute('aria-expanded'), 'false');
  assert.strictEqual(btn.title, 'Expand');

  h2.click();
  assert.strictEqual(card.classList.contains('collapsed'), false);
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(btn.getAttribute('aria-expanded'), 'true');
  assert.strictEqual(btn.title, 'Collapse');

  // Programmatic class change keeps aria-expanded and title in sync.
  card.classList.add('collapsed');
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(btn.getAttribute('aria-expanded'), 'false');
  assert.strictEqual(btn.title, 'Expand');

  // Clicking another button inside #mediaCard h2 must not collapse the card.
  const mediaCard = $('mediaCard');
  const mediaBtn = $('btnMediaCollapse');
  const eyeBtn = $('btnMediaToggleVisible');
  mediaCard.classList.remove('collapsed');
  await new Promise((r) => setTimeout(r, 0));
  eyeBtn.click();
  assert.strictEqual(mediaCard.classList.contains('collapsed'), false);
  assert.strictEqual(mediaBtn.getAttribute('aria-expanded'), 'true');
});

test('browseFilesBtn is a keyboard-focusable button wired into dropZone', async () => {
  const { window, $ } = await boot();
  const btn = $('browseFilesBtn');
  assert.ok(btn, '#browseFilesBtn exists');
  assert.strictEqual(btn.tagName, 'BUTTON');
  assert.strictEqual(btn.type, 'button');
  assert.ok($('dropZone').contains(btn));
  assert.strictEqual(
    window.document.querySelector('label[for="fileInput"]'),
    null,
  );

  let clicked = false;
  const origShow = window.showOpenFilePicker;
  const origClick = $('fileInput').click;
  try {
    delete window.showOpenFilePicker;
    $('fileInput').click = () => {
      clicked = true;
    };
    btn.click();
    assert.strictEqual(clicked, true);
  } finally {
    window.showOpenFilePicker = origShow;
    $('fileInput').click = origClick;
  }
});
