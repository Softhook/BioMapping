/**
 * Boots the real index.html app (jsdom, Cesium absent) and checks the 2D↔3D
 * surface switcher: Leaflet and Cesium are swapped inside the one #mapPanel —
 * the switcher toggles which render container shows (#map ⇄ #globe3dContainer)
 * and reveals the 3D-only settings sub-section (#mapDisplay3DGroup), without
 * throwing when Cesium can't load. The single map-panel header's controls
 * dispatch to whichever engine is mounted (GSRGlobe3DView.applyToggle / etc.).
 *
 * See tests/support/boot_app.js for the harness; src/map/globe3d_view.mjs and
 * src/ui/events_surface_switcher.mjs (bindSurfaceSwitcher) for the code under test.
 */

const assert = require('node:assert');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { bootApp } = require('../support/boot_app.js');

const APP_DIR = path.join(__dirname, '..', '..');

// ── Vendored CesiumJS (no runtime CDN — BioMapping runs offline) ────────────

// An in-memory osmJson's recorded coverage — comfortably wider than the
// buffered bbox around the (51, -0.1) fixture point, so it is reused.
const COVERING_BBOX = { minLat: 50, minLon: -1, maxLat: 52, maxLon: 1 };

test('CesiumJS is vendored locally and globe3d_view loads it from disk, not a CDN', async () => {
  for (const rel of [
    'vendor/cesium/Cesium.js',
    'vendor/cesium/Widgets/widgets.css',
  ]) {
    assert.ok(
      fs.existsSync(path.join(APP_DIR, rel)),
      `missing vendored file: ${rel}`,
    );
  }
  const viewSrc = fs.readFileSync(
    path.join(APP_DIR, 'src/map/globe3d_view.mjs'),
    'utf8',
  );
  const baseMatch = viewSrc.match(/const CESIUM_BASE\s*=\s*'([^']+)'/);
  assert.ok(baseMatch, 'CESIUM_BASE constant not found');
  assert.ok(
    !/^https?:/.test(baseMatch[1]),
    `CESIUM_BASE must be a local path, got ${baseMatch[1]}`,
  );
  assert.ok(
    !/cdn\.jsdelivr|cesium\.com|unpkg/.test(viewSrc),
    'globe3d_view still references a Cesium CDN',
  );
});

/**
 * A stand-in for Cesium where every property is another stand-in, except the
 * left-click handler: that one is kept, and `click(picked, position)` calls it
 * as if `picked` was the thing under the mouse.
 */
function clickableCesium() {
  const blank = () =>
    new Proxy(function () {}, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === Symbol.toPrimitive) return () => 0;
        if (prop === 'then') return undefined;
        return blank();
      },
      apply: () => blank(),
      construct: () => blank(),
    });
  let picked;
  let onLeftClick = null;
  const viewer = blank();
  viewer.scene = blank();
  viewer.scene.pick = () => picked;

  const Cesium = blank();
  Cesium.Viewer = function () {
    return viewer;
  };
  Cesium.ScreenSpaceEventType = {
    LEFT_CLICK: 'left',
    LEFT_DOUBLE_CLICK: 'double',
    MOUSE_MOVE: 'move',
  };
  Cesium.ScreenSpaceEventHandler = function () {
    return {
      setInputAction(fn, type) {
        if (type === 'left') onLeftClick = fn;
      },
      removeInputAction() {},
      destroy() {},
    };
  };
  const click = (what, position) => {
    picked = what;
    onLeftClick({ position });
  };
  return { Cesium, click };
}

const vis = (window, id) => {
  const el = window.document.getElementById(id);
  return el && el.style.display !== 'none';
};

// ── 3D track export lives in the main Export Options panel ─────────────────

/** Twenty seconds of walking north, with GPS and skin readings. */
const SHORT_WALK_CSV = [
  '# RecordingStartTime:1797245700',
  'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m',
  ...Array.from(
    { length: 21 },
    (_, t) =>
      `${t}.00,${(51.5 + t * 0.00002).toFixed(7)},-0.1000000,1.0,1.5,8,3,1.5,0.0,2.5,3.0`,
  ),
].join('\n');

test('the CZML and KML buttons are in the Export Options card and wait for a walk', async () => {
  const { window } = await bootApp();
  window.setup();
  const card = window.document.getElementById('exportCard');
  const buttons = ['exportCzmlBtn', 'exportKmlBtn'].map((id) =>
    card.querySelector(`#${id}`),
  );
  assert.ok(buttons[0] && buttons[1], 'both are in the card');
  assert.ok(
    buttons.every((b) => b.disabled),
    'nothing to export yet',
  );

  const TM = window.GSRTrackManager;
  const track = TM._addTrackFromCsv(SHORT_WALK_CSV, 'w1', 'walk.csv');
  TM.switchActiveTrack(track.id);
  assert.ok(
    buttons.every((b) => !b.disabled),
    'ready once a walk is open',
  );
});

test('export3DTrack: downloads only for a single track with drawPoints', async () => {
  const { window } = await bootApp();
  window.setup();
  const AppState = window.AppState;

  let downloaded = null;
  window.GSRFileSaver.saveFile = (text, name) => {
    downloaded = { text, name };
    return Promise.resolve(true);
  };

  // no track → no download
  AppState.analyzer = null;
  AppState.mapManager._lastDrawPoints = null;
  window.GSREvents.export3DTrack('czml');
  assert.strictEqual(downloaded, null, 'nothing to export without a track');

  // single track with drawPoints → CZML download with the wall geometry
  AppState.viewMode = 'single';
  AppState.analyzer = {
    raw: [{ gsr: 1 }, { gsr: 2 }],
    phasic: [{ val: 1 }, { val: 2 }],
  };
  AppState.mapManager._lastDrawPoints = [
    { lat: 51.5, lon: -0.1, origIdx: 0 },
    { lat: 51.6, lon: -0.2, origIdx: 1 },
  ];
  AppState.mapManager.activeColoringMetric = 'phasic';
  window.GSREvents.export3DTrack('czml');
  assert.ok(
    downloaded && /\.czml$/.test(downloaded.name),
    'czml file downloaded',
  );
  assert.match(downloaded.text, /"cartographicDegrees"/);

  // collective scope → no download (merged drawPoints don't map to AppState.analyzer)
  downloaded = null;
  AppState.viewMode = 'collective';
  window.GSREvents.export3DTrack('kml');
  assert.strictEqual(downloaded, null, 'collective scope is not exported');
});

test('surface switcher swaps the render container inside #mapPanel and reveals the 3D settings', async () => {
  const { window } = await bootApp();
  window.setup();

  const btnGlobe = window.document.getElementById('btnGlobeSurface');
  const btnMap = window.document.getElementById('btnMapSurface');
  assert.ok(btnGlobe && btnMap, 'both surface tabs exist');

  // one map panel, one header — 3D has neither of its own
  assert.strictEqual(
    window.document.getElementById('globe3dPanel'),
    null,
    'no separate globe panel',
  );
  assert.strictEqual(
    window.document.getElementById('globe3dSettingsCard'),
    null,
    'no separate 3D settings card',
  );
  for (const gone of [
    'btnGlobe3dFullscreen',
    'btnGlobe3dZoomIn',
    'btnGlobe3dRf',
    'btnGlobe3dPeaks',
    'globe3dColoringMetric',
    'globe3dRfMode',
    // covered by the map header, so not repeated in the 3D sub-section
    'g3dHeightMetric',
    'g3dChkRf',
    'g3dRfMode',
    'g3dChkBuildings',
    'g3dBtnFit',
  ]) {
    assert.strictEqual(
      window.document.getElementById(gone),
      null,
      `no redundant control #${gone}`,
    );
  }
  // the Cesium container lives inside #mapPanel next to #map
  const globeC = window.document.getElementById('globe3dContainer');
  assert.strictEqual(
    globeC.closest('#mapPanel')?.id,
    'mapPanel',
    '#globe3dContainer is a #mapPanel child',
  );

  // starts on the 2D map
  assert.strictEqual(window.AppState.surfaceView, 'map');
  assert.ok(vis(window, 'map') && !vis(window, 'globe3dContainer'));
  assert.ok(!vis(window, 'mapDisplay3DGroup'), '3D settings hidden in 2D');
  assert.ok(!vis(window, 'g3dBtnOrbit'), '3D camera controls hidden in 2D');

  // → 3D globe
  assert.doesNotThrow(() => btnGlobe.click());
  assert.strictEqual(window.AppState.surfaceView, 'globe');
  assert.ok(!vis(window, 'map'), '#map hidden in 3D');
  assert.ok(vis(window, 'globe3dContainer'), '#globe3dContainer shown in 3D');
  assert.ok(vis(window, 'mapDisplay3DGroup'), '3D settings sub-section shown');
  assert.ok(vis(window, 'g3dBtnOrbit'), '3D camera controls shown in 3D');
  assert.ok(
    vis(window, 'mapDisplayCard'),
    'the one Map Display card stays visible',
  );
  assert.ok(
    btnGlobe.classList.contains('active') &&
      !btnMap.classList.contains('active'),
  );

  // → back to 2D
  assert.doesNotThrow(() => btnMap.click());
  assert.strictEqual(window.AppState.surfaceView, 'map');
  assert.ok(vis(window, 'map') && !vis(window, 'globe3dContainer'));
  assert.ok(!vis(window, 'mapDisplay3DGroup'));
  assert.ok(!vis(window, 'g3dBtnOrbit'));
});

test('shared header toggles dispatch to the globe manager while 3D is the mounted surface', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;

  // stub a manager and mark the 3D surface active (no real Cesium in jsdom)
  const calls = [];
  V.manager = {
    togglePeaks: (on) => calls.push(['peaks', on]),
    toggleHotspots: (on) => calls.push(['hotspots', on]),
    toggleLabels: (on) => calls.push(['labels', on]),
    toggleClusters: (on) => calls.push(['clusters', on]),
    toggle3DRf: (on) => calls.push(['rf', on]),
  };
  V.isActive = true;
  window.AppState.surfaceView = 'globe';

  const rfBtn = window.document.getElementById('btnToggleRFFluid');
  rfBtn.removeAttribute('disabled');

  for (const [btnId, name] of [
    ['btnToggleMapPeaks', 'peaks'],
    ['btnToggleMapHotspots', 'hotspots'],
    ['btnToggleMapLabels', 'labels'],
    ['btnToggleRFFluid', 'rf'],
  ]) {
    const btn = window.document.getElementById(btnId);
    const want = !btn.classList.contains('active');
    assert.doesNotThrow(() => btn.click());
    assert.deepStrictEqual(
      calls.at(-1),
      [name, want],
      `#${btnId} click reached the globe manager`,
    );
  }

  // Places is Collective-only, so clicking it never touches the 3D globe.
  const callsBeforePlaces = calls.length;
  window.document.getElementById('btnToggleMapClusters').click();
  assert.strictEqual(
    calls.length,
    callsBeforePlaces,
    '#btnToggleMapClusters does not forward to the 3D globe',
  );

  V.manager = null;
  V.isActive = false;
});

test('the map header OSM button toggles 3D buildings (shared OSM data) while the globe is mounted', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const doc = window.document;

  // an analysed track already carrying OSM json → _resolveOsmJson reuses it,
  // no network, and feeds it to the manager as cachedOsmJson.
  const osmJson = { elements: [] };
  window.AppState.analyzer = {
    raw: [{ lat: 51, lon: -0.1 }],
    osmJson,
    osmJsonBBox: COVERING_BBOX,
    osmGeoms: { ways: [], relations: [] },
  };

  const calls = [];
  V.manager = {
    show3DBuildings: false,
    cachedOsmJson: null,
    // mirrors the real GSRGlobeManager: the flag flips synchronously (globe3d.mjs)
    toggle3DBuildings: function (on, style) {
      this.show3DBuildings = on;
      calls.push([on, style]);
      return Promise.resolve();
    },
  };
  V.isActive = true;
  window.AppState.surfaceView = 'globe';

  const osm = doc.getElementById('btnToggleOsmShapes');
  osm.style.display = 'inline-block';

  osm.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual(
    calls.at(-1),
    [true, 'monochrome'],
    'buildings on, default white style',
  );
  assert.strictEqual(
    V.manager.cachedOsmJson,
    osmJson,
    'globe got the SAME OSM json as the 2D enrichment',
  );

  osm.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(
    calls.at(-1)[0],
    false,
    'second click turns buildings off',
  );

  V.manager = null;
  V.isActive = false;
});

test('applyBuildings clears status messages (e.g. "Parsing geographical payload...") once completed or deactivated', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const doc = window.document;

  const statusEl = doc.getElementById('globe3dStatus');
  assert.ok(statusEl, 'status element exists');

  V.manager = {
    show3DBuildings: false,
    cachedOsmJson: null,
    toggle3DBuildings: (on, _style, onStatus) => {
      if (on && onStatus) onStatus('Parsing geographical payload...');
      return Promise.resolve();
    },
  };
  V.isActive = true;
  window.AppState.surfaceView = 'globe';

  // Toggle on: status may be set during fetch/parse, but must be cleared when done
  V.applyBuildings(true);
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(
    statusEl.style.display,
    'none',
    'status element hidden after applyBuildings(true) resolves',
  );
  assert.strictEqual(
    statusEl.textContent,
    '',
    'status text cleared after applyBuildings(true) resolves',
  );

  // If a status message was set before deactivation, deactivating clears it
  V._setStatus('Parsing geographical payload...');
  assert.strictEqual(statusEl.style.display, 'block');
  V.deactivate();
  assert.strictEqual(
    statusEl.style.display,
    'none',
    'status element hidden after deactivate()',
  );
  assert.strictEqual(
    statusEl.textContent,
    '',
    'status text cleared after deactivate()',
  );

  V.manager = null;
  V.isActive = false;
});

test('_resolveOsmJson reuses analyzer.osmJson and reconstructs osmGeoms for the 2D OSM button', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;

  // no geoms yet, but raw json present (e.g. a stale cache load)
  const osmJson = { elements: [{ type: 'node', id: 1, lat: 51, lon: -0.1 }] };
  window.AppState.analyzer = {
    raw: [{ lat: 51, lon: -0.1 }],
    osmJson,
    osmJsonBBox: COVERING_BBOX,
  };

  const got = await V._resolveOsmJson();
  assert.strictEqual(
    got,
    osmJson,
    'returns the in-memory json without fetching',
  );
  assert.ok(
    window.AppState.analyzer.osmGeoms,
    'osmGeoms reconstructed so the 2D OSM shapes button can show',
  );
});

test('_resolveOsmJson requests the SAME bbox buffer as the 2D enrichment (cache hit both ways)', async () => {
  const { window } = await bootApp();
  window.setup();
  const doc = window.document;
  doc.getElementById('gpsSnapRadius').value = '60';
  assert.strictEqual(
    window.GSRGlobe3DView._osmBboxBufferM(),
    window.GSRStorage.enrichmentBufferM(),
  );
  assert.strictEqual(window.GSRGlobe3DView._osmBboxBufferM(), 260);
});

test('the OSM/buildings toggle state persists across a 2D↔3D surface switch', async () => {
  const { window } = await bootApp();
  window.setup();
  const doc = window.document;
  const _V = window.GSRGlobe3DView;

  // track already carries OSM geometry, so the 2D button is available
  window.AppState.analyzer = {
    raw: [{ lat: 51, lon: -0.1 }],
    isEnriched: false,
    osmJson: { elements: [] },
    osmGeoms: { ways: [], relations: [] },
  };
  window.AppState.viewMode = 'single';

  const osm = doc.getElementById('btnToggleOsmShapes');
  window.GSRUI.refreshOsmControls();
  assert.notStrictEqual(
    osm.style.display,
    'none',
    'button shown for a track with osmGeoms even without full enrichment',
  );

  // turn the OSM layer on in 2D (through the one control point), then go to the globe
  osm.click();
  assert.strictEqual(
    window.GSRUI._osmOverlayOn,
    true,
    'intent recorded centrally',
  );
  assert.ok(osm.classList.contains('active'));
  doc.getElementById('btnGlobeSurface').click();
  assert.strictEqual(window.AppState.surfaceView, 'globe');
  assert.ok(
    osm.classList.contains('active'),
    'toggle stays on when switching to the globe',
  );

  // …and back to the map
  doc.getElementById('btnMapSurface').click();
  assert.strictEqual(window.AppState.surfaceView, 'map');
  assert.ok(
    osm.classList.contains('active'),
    'toggle still on after returning to the 2D map',
  );
  assert.notStrictEqual(osm.style.display, 'none', 'button still visible');
});

test('switching surface in full screen keeps one overlay, and leaving clears it', async () => {
  const { window } = await bootApp();
  window.setup();
  const doc = window.document;
  const overlays = () => doc.querySelectorAll('.panel-fullscreen-overlay');
  const home = doc.getElementById('mapPanel').parentNode;

  doc.getElementById('btnMapFullscreen').click(); // enter on the 2D map
  for (const id of ['btnGlobeSurface', 'btnMapSurface']) {
    doc.getElementById(id).click();
    assert.strictEqual(overlays().length, 1, `one overlay after ${id}`);
    assert.ok(
      overlays()[0].contains(doc.getElementById('mapPanel')),
      `the map panel is still full screen after ${id}`,
    );
  }

  doc.getElementById('btnMapFullscreen').click(); // leave
  assert.strictEqual(overlays().length, 0, 'no overlay left');
  assert.strictEqual(doc.getElementById('mapPanel').parentNode, home);
});

test('#mapPanel fullscreen while 3D is active re-measures the globe', async () => {
  const { window } = await bootApp();
  window.setup();
  const doc = window.document;

  let resized = 0;
  const orig = window.GSRGlobe3DView.onResize;
  window.GSRGlobe3DView.onResize = () => {
    resized++;
  };

  doc.getElementById('btnGlobeSurface').click(); // → 3D globe
  const mapFsBtn = doc.getElementById('btnMapFullscreen');
  assert.doesNotThrow(() => mapFsBtn.click()); // enter panel fullscreen
  assert.strictEqual(
    doc.getElementById('mapPanel').parentNode.className,
    'panel-fullscreen-overlay',
  );
  assert.ok(resized >= 1, 'globe told to re-measure on entering fullscreen');
  assert.doesNotThrow(() => mapFsBtn.click()); // exit
  assert.strictEqual(
    doc.querySelector('.panel-fullscreen-overlay'),
    null,
    'no overlay left',
  );

  window.GSRGlobe3DView.onResize = orig;
});

test('the 3D globe legend renders the exact same markup as the 2D map legend', async () => {
  const { window } = await bootApp();
  window.setup();
  const doc = window.document;
  const mm = window.AppState.mapManager;

  window.AppState.viewMode = 'single';
  mm.activeColoringMetric = 'em_fog';
  mm._legendMinVal = 10;
  mm._legendMaxVal = 90;

  window.GSRGlobe3DView._updateLegend();

  const g3d = doc.getElementById('g3dLegend').innerHTML;
  assert.strictEqual(
    g3d,
    mm.buildLegendHtml(),
    '3D legend HTML is byte-for-byte the 2D legend',
  );
  assert.ok(g3d.includes('EM Fog Index (0-100)'), 'same title as the 2D map');
  assert.ok(g3d.includes('10') && g3d.includes('90'), 'same formatted range');
  assert.ok(
    doc.getElementById('g3dLegend').classList.contains('map-legend'),
    'uses the 2D legend card style',
  );
});

test('the 3D view shows no "Loading 3D engine" / imagery status', async () => {
  const src = fs.readFileSync(
    path.join(APP_DIR, 'src/map/globe3d_view.mjs'),
    'utf8',
  );
  assert.ok(!/Loading 3D engine/.test(src), 'no loading-3D-engine text');
  assert.ok(!/Loading map imagery/.test(src), 'no loading-imagery text');
  assert.ok(!/_watchImageryLoad/.test(src), 'no imagery-load watcher');
});

test('the map header RF band (#rfFluidMode) re-applies the 3D volumetric field', async () => {
  const { window } = await bootApp();
  window.setup();
  const doc = window.document;
  const calls = [];
  window.GSRGlobe3DView.manager = {
    showRfVolumetric: true,
    rfMode: 'triband',
    toggle3DRf: (on, mode) => calls.push([on, mode]),
  };
  window.GSRGlobe3DView.isActive = true;
  window.AppState.surfaceView = 'globe';

  const mode2d = doc.getElementById('rfFluidMode');
  mode2d.value = '868';
  assert.doesNotThrow(() => mode2d.dispatchEvent(new window.Event('change')));
  assert.deepStrictEqual(
    calls.at(-1),
    [true, '868'],
    'globe field re-applied with the header band',
  );

  window.GSRGlobe3DView.manager = null;
  window.GSRGlobe3DView.isActive = false;
});

test('_editPeakLabel mounts the map peak popup in the globe container and closes it', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;

  // one analysed peak + a stub MapPopups.buildPeakPopup that returns a real node
  window.AppState.analyzer = {
    peaks: [{ time: 42, label: '', index: 3 }],
    getCoordinates: () => ({ lat: 51.5, lon: -0.1 }),
  };
  let built = null;
  window.MapPopups.buildPeakPopup = (opts) => {
    built = opts;
    const el = window.document.createElement('div');
    el.className = 'map-popup-card';
    el.appendChild(window.document.createElement('textarea'));
    return el;
  };

  window.document.getElementById('btnGlobeSurface').click(); // 3D active, els.container cached

  assert.doesNotThrow(() => V._editPeakLabel(0, { x: 30, y: 20 }));
  assert.strictEqual(
    built.index,
    0,
    'MapPopups.buildPeakPopup got the analyzer.peaks index',
  );
  const pop = window.document.getElementById('globe3dPeakPopup');
  assert.ok(
    pop?.querySelector('.map-popup-card'),
    'popup mounted with the map card',
  );
  const closeBtn = pop.querySelector('.popup-close-btn');
  assert.ok(closeBtn, 'has the corner close button');
  assert.strictEqual(closeBtn.getAttribute('aria-label'), 'Close');
  closeBtn.click();
  assert.strictEqual(
    window.document.getElementById('globe3dPeakPopup'),
    null,
    'closed via corner close button',
  );

  // Also closes programmatically via _closePeakPopup().
  V._editPeakLabel(0, { x: 30, y: 20 });
  assert.ok(window.document.getElementById('globe3dPeakPopup'), 're-opened');
  V._closePeakPopup();
  assert.strictEqual(
    window.document.getElementById('globe3dPeakPopup'),
    null,
    'closed',
  );
});

test('_pushFromMap fits the globe to the track only when the active track changed', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;

  window.AppState.analyzer = { raw: [{}, {}] };
  window.AppState.viewMode = 'single';
  window.AppState.activeTrackId = 'track-a';
  window.AppState.mapManager._legendMinVal = 0;
  window.AppState.mapManager._legendMaxVal = 1;

  const flew = [];
  V.manager = { renderData: (_a, _p, o) => flew.push(!o.isPreview) };
  V._lastTrackId = null;

  V._pushFromMap(); // first sight of track-a → fit
  V._pushFromMap(); // same track, e.g. a slider drag → no fit
  window.AppState.activeTrackId = 'track-b';
  V._pushFromMap(); // picked another track in the list → fit
  V._pushFromMap({ fly: true }); // explicit request (surface opened) → fit

  assert.deepStrictEqual(flew, [true, false, true, true]);
  V.manager = null;
});

test('a second GSRGlobe3DView.init() does not connect the 3D buttons twice', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  // no manager until the 3D surface is actually opened + Cesium loads
  assert.strictEqual(V.manager, null);

  V.init();

  let northClicks = 0;
  V.manager = {
    resetNorth() {
      northClicks++;
    },
  };
  window.document.getElementById('g3dBtnNorth').click();
  assert.strictEqual(northClicks, 1, 'one click turns the view north once');
  V.manager = null;
});

// ── Scrub sync (graph <-> 3D globe) ────────────────────────────────────────

/** A spy stand-in for GSRGlobeManager, enough for the scrub paths. */
function spyManager() {
  return {
    calls: [],
    setScrubPosition(lat, lon) {
      this.calls.push(['set', lat, lon]);
    },
    followScrub(lat, lon) {
      this.calls.push(['follow', lat, lon]);
    },
    releaseFollowScrub() {
      this.calls.push(['release']);
    },
    stopTour() {
      this.calls.push(['stopTour']);
    },
    _wakeRenderLoop() {},
    _requestRender() {},
  };
}

test('_onScrub: graph source moves the cursor AND drives the follow-cam', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  V.isActive = true;
  V.manager = spyManager();
  V._lastScrubKey = null;

  V._onScrub({ lat: 51.5, lon: -0.1, index: 7, source: 'graph' });
  assert.deepStrictEqual(V.manager.calls, [
    ['set', 51.5, -0.1],
    ['follow', 51.5, -0.1],
  ]);
});

test('_onScrub: globe (self) source moves the cursor but never the camera', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  V.isActive = true;
  V.manager = spyManager();
  V._lastScrubKey = null;

  V._onScrub({ lat: 51.5, lon: -0.1, index: 7, source: 'globe' });
  assert.deepStrictEqual(V.manager.calls, [['set', 51.5, -0.1]]);
});

test('_onScrub: clear hides the cursor and releases the follow-cam', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  V.isActive = true;
  V.manager = spyManager();
  V._lastScrubKey = '51.500000,-0.100000'; // a cursor is currently showing

  V._onScrub({ clear: true, source: 'graph' });
  const kinds = V.manager.calls.map((c) => c[0]);
  assert.ok(kinds.includes('release'));
  assert.ok(V.manager.calls.some((c) => c[0] === 'set' && Number.isNaN(c[1])));
  assert.strictEqual(V._lastScrubKey, null);

  // a second clear with nothing showing is a no-op (no repaint churn)
  V.manager.calls.length = 0;
  V._onScrub({ clear: true, source: 'graph' });
  assert.deepStrictEqual(V.manager.calls, []);
});

test('_onScrub: inactive surface ignores scrubs; identical non-graph coords dedupe', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  V.manager = spyManager();

  V.isActive = false;
  V._onScrub({ lat: 1, lon: 2, source: 'graph' });
  assert.deepStrictEqual(
    V.manager.calls,
    [],
    'ignored while 2D map is showing',
  );

  V.isActive = true;
  V._lastScrubKey = null;
  V._onScrub({ lat: 1, lon: 2, source: 'globe' });
  V._onScrub({ lat: 1, lon: 2, source: 'globe' }); // same spot, self source -> deduped
  assert.strictEqual(V.manager.calls.filter((c) => c[0] === 'set').length, 1);
});

test('_tweenGraphToTourStep animates the GSR graph view window onto a hotspot waypoint over the flight duration', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;

  AppState.viewStartTime = 0;
  AppState.viewDuration = 100;

  const wp = { graphWinStart: 40, graphWinDuration: 12 };
  V._tweenGraphToTourStep(wp, 0.25); // 250ms flight
  assert.ok(V._graphTweenHandle != null, 'tween scheduled a frame');

  const seen = [];
  const watch = setInterval(() => seen.push(AppState.viewStartTime), 10);
  await new Promise((resolve) => setTimeout(resolve, 500));
  clearInterval(watch);

  assert.ok(
    seen.every((v, i) => v >= (seen[i - 1] ?? 0) && v <= 40.001),
    `it glides there without turning back or overshooting (${seen})`,
  );
  assert.ok(
    Math.abs(AppState.viewStartTime - 40) < 0.5,
    `view panned onto the hotspot window (got ${AppState.viewStartTime})`,
  );
  assert.ok(
    Math.abs(AppState.viewDuration - 12) < 0.5,
    `view zoomed onto the hotspot window (got ${AppState.viewDuration})`,
  );
  assert.strictEqual(
    V._graphTweenHandle,
    null,
    'tween cleared its handle on completion',
  );
});

test('_tweenGraphToTourStep keeps a hotspot window near the end of the walk inside the walk', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;
  V._graphVisible = () => true;
  AppState.totalDuration = 120;
  AppState.viewDuration = 100;
  AppState.viewStartTime = 0;

  // A stop 10 s from the end with a 30 s window would show 20 s past it.
  V._tweenGraphToTourStep({ graphWinStart: 110, graphWinDuration: 30 }, 0.25);
  await new Promise((resolve) => setTimeout(resolve, 500));

  assert.ok(
    Math.abs(AppState.viewDuration - 30) < 0.5,
    `window length kept (${AppState.viewDuration})`,
  );
  assert.ok(
    Math.abs(AppState.viewStartTime - 90) < 0.5,
    `window ends at the end of the walk (start ${AppState.viewStartTime})`,
  );
});

test('_cancelGraphTween stops an in-flight pan before it reaches the target', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;

  AppState.viewStartTime = 0;
  AppState.viewDuration = 100;

  V._tweenGraphToTourStep({ graphWinStart: 40, graphWinDuration: 12 }, 5); // slow 5s flight
  await new Promise((resolve) => setTimeout(resolve, 60));
  V._cancelGraphTween();
  const frozenStart = AppState.viewStartTime;
  assert.strictEqual(V._graphTweenHandle, null);
  assert.notStrictEqual(
    frozenStart,
    40,
    'cancelled well before reaching the target',
  );

  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.strictEqual(
    AppState.viewStartTime,
    frozenStart,
    'view window stayed put after cancel',
  );
});

test('_onReplayTourProgress moves the graph cursor to the replay head and scrolls the graph to keep it in view', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;
  V._graphVisible = () => true;
  // A walk with rows, so a route place can be paired with its reading (at a
  // Response delay of 0, place row i shows reading i).
  AppState.analyzer.raw = Array.from({ length: 1001 }, (_, i) => ({ time: i }));
  AppState.totalDuration = 1000;
  AppState.viewDuration = 100;
  AppState.viewStartTime = 0;

  const seen = [];
  AppState.on('scrub', (p) => seen.push(p));

  V._lastReplayTime = null;
  V._onReplayTourProgress({ time: 500, lat: 51.5, lon: -0.1, origIdx: 42 });
  assert.strictEqual(AppState.hoveredIndex, 42);
  assert.strictEqual(seen.at(-1).index, 42);
  assert.strictEqual(seen.at(-1).source, 'globe');
  assert.strictEqual(AppState.viewStartTime, 425, 'head 3/4 across the window');
  assert.strictEqual(AppState.viewDuration, 100, 'user zoom kept');

  // Every tick that moves the head moves the graph (no time throttle).
  V._onReplayTourProgress({ time: 510, lat: 51.5, lon: -0.1, origIdx: 43 });
  assert.strictEqual(AppState.hoveredIndex, 43);
  assert.strictEqual(AppState.viewStartTime, 435);

  // A paused replay re-sends the same head each frame; that's skipped.
  AppState.hoveredIndex = -1;
  V._onReplayTourProgress({ time: 510, lat: 51.5, lon: -0.1, origIdx: 43 });
  assert.strictEqual(AppState.hoveredIndex, -1);

  // Near the end, the window stops at the end of the walk.
  V._onReplayTourProgress({ time: 990, lat: 51.5, lon: -0.1, origIdx: 99 });
  assert.strictEqual(AppState.viewStartTime, 900);

  // The graph's playhead follows the replay clock and stays in view.
  assert.strictEqual(AppState.tourHeadTime, 990);
  assert.ok(
    AppState.tourHeadTime >= AppState.viewStartTime &&
      AppState.tourHeadTime <= AppState.viewStartTime + AppState.viewDuration,
  );

  assert.strictEqual(AppState.tourRunning, true);

  // Stopping the tour removes it.
  V._onReplayTourProgress(null);
  assert.strictEqual(AppState.tourHeadTime, null);
  assert.strictEqual(AppState.tourRunning, false);
});

test('a replay redraws the graph only when it would look different', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;
  AppState.analyzer.raw = Array.from({ length: 1001 }, (_, i) => ({ time: i }));
  AppState.totalDuration = 1000;
  // One screen pixel a second with the whole walk showing.
  AppState.myCanvas = { width: 1000, elt: {} };
  window.devicePixelRatio = 1;
  let visible = true;
  V._graphVisible = () => visible;
  let draws = 0;
  window.redraw = () => draws++;
  // Ten seconds of the walk, 0.1 s to a frame; returns how often it was drawn.
  let now = 100;
  const play = () => {
    draws = 0;
    for (let k = 0; k < 100; k++) {
      now += 0.1;
      V._onReplayTourProgress({ time: now, lat: 51.5, lon: -0.1, origIdx: 1 });
    }
    return draws;
  };

  AppState.viewDuration = AppState.timeAxisSpan;
  AppState.viewStartTime = 0;
  const whole = play();
  // Ten pixels in half-pixel steps, some of them a frame late by rounding.
  assert.ok(whole >= 16 && whole <= 21, `every half pixel (${whole} times)`);

  AppState.viewDuration = 100;
  assert.strictEqual(play(), 100, 'zoomed in, the graph scrolls every frame');

  // Behind a 3D view that fills the screen: not drawn, then drawn and scrolled
  // on return, even if the replay is paused by then.
  visible = false;
  assert.strictEqual(play(), 0);
  visible = true;
  V.onPanelFullscreenChange(false);
  assert.strictEqual(draws, 1);
  assert.ok(
    Math.abs(
      AppState.viewStartTime -
        AppState.clampViewStart(now - AppState.viewDuration * 0.75),
    ) < 1e-9,
  );

  V._onReplayTourProgress(null);
  draws = 0;
  V.onPanelFullscreenChange(false);
  assert.strictEqual(draws, 0, 'no replay, nothing to catch up on');
});

test('replay graph catches up when leaving fullscreen after starting hidden or expanding #gsrPanel', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;
  AppState.analyzer.raw = Array.from({ length: 1001 }, (_, i) => ({ time: i }));
  AppState.totalDuration = 1000;
  AppState.viewDuration = 100;
  AppState.viewStartTime = 0;
  AppState.myCanvas = { width: 1000, elt: {} };
  window.devicePixelRatio = 1;

  let draws = 0;
  window.redraw = () => draws++;
  const gsrPanel = window.document.getElementById('gsrPanel');
  const btnCollapse = window.document.getElementById('btnGsrCollapse');

  // Start hidden in fullscreen so _replayOnGraph is never populated.
  let visible = false;
  V._graphVisible = () => visible;
  V._onReplayTourProgress({ time: 300, lat: 51.5, lon: -0.1, origIdx: 300 });
  assert.strictEqual(V._replayOnGraph, null);
  assert.strictEqual(draws, 0);
  assert.strictEqual(AppState.viewStartTime, 0);

  // Exiting fullscreen catches up the graph and scrolls to the playhead.
  visible = true;
  V.onPanelFullscreenChange(false);
  assert.strictEqual(draws, 1);
  assert.strictEqual(AppState.viewStartTime, 225);

  // Collapsing and uncollapsing #gsrPanel catches up as well.
  V._graphVisible = () => !gsrPanel.classList.contains('collapsed');
  btnCollapse.click();
  draws = 0;
  V._onReplayTourProgress({ time: 500, lat: 51.5, lon: -0.1, origIdx: 500 });
  assert.strictEqual(draws, 0);
  assert.strictEqual(AppState.viewStartTime, 225);

  btnCollapse.click();
  assert.strictEqual(draws, 1);
  assert.strictEqual(AppState.viewStartTime, 425);
});

test('_onHotspotTourStep flags a running tour and sets the playhead, and clears both when the tour stops', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;
  V._graphVisible = () => false; // no graph pan tween needed here
  AppState.analyzer.raw = Array.from({ length: 101 }, (_, i) => ({ time: i }));

  AppState.timeAxisStart = 0;
  AppState.totalDuration = 100;
  AppState.viewDuration = 20;
  AppState.viewStartTime = 0;
  V._onHotspotTourStep(0, 3, { lat: 51.5, lon: -0.1, origIdx: 10 }, 2);
  assert.strictEqual(AppState.tourRunning, true);
  assert.strictEqual(AppState.tourHeadTime, 10, 'playhead at the stop');

  // A stop with no hotspot window off screen: the graph centres on it.
  V._graphVisible = () => true;
  V._onHotspotTourStep(1, 3, { lat: 51.5, lon: -0.1, origIdx: 60 }, 2);
  assert.strictEqual(AppState.tourHeadTime, 60);
  assert.strictEqual(AppState.viewStartTime, 50);

  V._onHotspotTourStep(null, 0, null);
  assert.strictEqual(AppState.tourRunning, false);
  assert.strictEqual(AppState.tourHeadTime, null);
});

test('_onScrubHover: takes cursor ownership, sets hoveredIndex, emits on the shared channel', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;
  V.isActive = true;
  AppState.viewMode = 'single';
  // A walk with rows, so the hovered place can be paired with its reading.
  AppState.analyzer.raw = Array.from({ length: 100 }, (_, i) => ({ time: i }));

  const seen = [];
  AppState.on('scrub', (p) => seen.push(p));

  V._onScrubHover(12, { lat: 51.5, lon: -0.1 });
  assert.strictEqual(AppState.scrubSource, 'globe');
  assert.strictEqual(AppState.hoveredIndex, 12);
  // (cross-realm object — compare fields, not deepStrictEqual which checks proto)
  assert.strictEqual(seen.at(-1).lat, 51.5);
  assert.strictEqual(seen.at(-1).lon, -0.1);
  assert.strictEqual(seen.at(-1).index, 12);
  assert.strictEqual(seen.at(-1).source, 'globe');

  V._onScrubHover(null);
  assert.strictEqual(AppState.scrubSource, null);
  assert.strictEqual(AppState.hoveredIndex, -1);
  assert.strictEqual(seen.at(-1).clear, true);
});

test('_onScrubHover: no-op outside single-track scope', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;
  V.isActive = true;
  AppState.viewMode = 'collective';
  AppState.scrubSource = null;

  V._onScrubHover(5, { lat: 1, lon: 2 });
  assert.strictEqual(
    AppState.scrubSource,
    null,
    'collective view has no graph to scrub',
  );
});

test('_onScrubHover: no-op while the panel is fullscreen (the graph is hidden)', async () => {
  const { window } = await bootApp();
  window.setup();
  const doc = window.document;
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;
  V.isActive = true;
  AppState.viewMode = 'single';
  AppState.scrubSource = null;

  // simulate the panel-fullscreen overlay wrapping the globe container
  const overlay = doc.createElement('div');
  overlay.className = 'panel-fullscreen-overlay';
  const mapPanel = doc.getElementById('mapPanel');
  mapPanel.parentNode.insertBefore(overlay, mapPanel);
  overlay.appendChild(mapPanel);

  assert.strictEqual(V._graphVisible(), false);
  V._onScrubHover(5, { lat: 1, lon: 2 });
  assert.strictEqual(
    AppState.scrubSource,
    null,
    'no scrub attempt while fullscreen',
  );

  // leaving fullscreen re-enables it
  mapPanel.parentNode.parentNode.insertBefore(mapPanel, overlay);
  overlay.remove();
  V._onScrubHover(5, { lat: 1, lon: 2 });
  assert.strictEqual(
    AppState.scrubSource,
    'globe',
    'reverse-hover scrub works again after exit',
  );
});

test('onPanelFullscreenChange(true) drops a globe-owned scrub and hands the graph back', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;

  const mgr = spyManager();
  V.manager = mgr;
  V.isActive = true;
  AppState.scrubSource = 'globe';
  AppState.hoveredIndex = 12;
  V._lastScrubKey = '51.000000,-0.100000';

  let scrubEvt = null;
  AppState.on('scrub', (p) => {
    scrubEvt = p;
  });

  V.onPanelFullscreenChange(true);

  assert.ok(
    mgr.calls.some((c) => c[0] === 'set' && Number.isNaN(c[1])),
    'globe scrub cursor cleared',
  );
  assert.ok(
    mgr.calls.some((c) => c[0] === 'release'),
    'follow-cam released',
  );
  assert.strictEqual(AppState.scrubSource, null, 'graph ownership handed back');
  assert.strictEqual(V._lastScrubKey, null);
  assert.ok(scrubEvt && scrubEvt.clear === true && scrubEvt.source === 'globe');

  // Entering fullscreen while a replay is running (even paused) keeps the replay dot.
  mgr.calls.length = 0;
  mgr._replay = {};
  V._lastScrubKey = 'replay';
  V.onPanelFullscreenChange(true);
  assert.ok(
    !mgr.calls.some((c) => c[0] === 'set' && Number.isNaN(c[1])),
    'replay dot is not cleared on fullscreen enter',
  );
  assert.strictEqual(V._lastScrubKey, 'replay');

  V.manager = null;
  V.isActive = false;
});

test('shared "scrub" event reaches BOTH the 2D map and the 3D globe', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;

  const mapCalls = [];
  AppState.mapManager.setScrubPosition = (lat, lon, panTo) =>
    mapCalls.push([lat, lon, panTo]);

  V.isActive = true;
  V.manager = spyManager();
  V._lastScrubKey = null;

  AppState.emit('scrub', { lat: 51.5, lon: -0.12, index: 3, source: 'graph' });

  assert.deepStrictEqual(
    mapCalls,
    [[51.5, -0.12, true]],
    '2D map dot moved, panTo on',
  );
  assert.ok(V.manager.calls.some((c) => c[0] === 'set' && c[1] === 51.5));
  assert.ok(V.manager.calls.some((c) => c[0] === 'follow'));
});

test('deactivate() clears the 3D cursor and hands ownership back to the graph', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const AppState = window.AppState;

  V.isActive = true;
  V.manager = spyManager();
  AppState.scrubSource = 'globe';
  AppState.hoveredIndex = 9;

  const seen = [];
  AppState.on('scrub', (p) => seen.push(p));

  V.deactivate();
  assert.strictEqual(AppState.scrubSource, null);
  assert.strictEqual(AppState.hoveredIndex, -1);
  assert.ok(V.manager.calls.some((c) => c[0] === 'release'));
  assert.ok(V.manager.calls.some((c) => c[0] === 'set' && Number.isNaN(c[1])));
  assert.ok(seen.some((p) => p.clear));
});

test('renderer.handleScrubber does not wipe a globe-owned hover (ownership token)', async () => {
  const { window } = await bootApp();
  window.setup();
  const AppState = window.AppState;

  // p5 globals the harness omits but handleScrubber's draw path needs
  window.circle = window.circle || (() => {});
  window.BOLD = 'bold';
  window.NORMAL = 'normal';
  window.width = 800;
  window.height = 400;

  const n = 20;
  const mk = (f) =>
    Array.from({ length: n }, (_, i) => ({ time: i, val: f(i) }));
  AppState.analyzer = {
    raw: Array.from({ length: n }, (_, i) => ({
      time: i,
      val: 1,
      hasGps: true,
      lat: 51 + i * 1e-4,
      lon: -0.1,
    })),
    filtered: mk(() => 1),
    tonic: mk(() => 1),
    phasic: mk(() => 1),
    peaks: [],
    sampleRate: 4,
    findClosestIndex: () => 0,
  };

  AppState.scrubSource = 'globe';
  AppState.hoveredIndex = 6;

  const emitted = [];
  const origEmit = AppState.emit.bind(AppState);
  AppState.emit = (ev, ...a) => {
    if (ev === 'scrub') emitted.push(a[0]);
    return origEmit(ev, ...a);
  };

  assert.doesNotThrow(() =>
    window.GSRRenderer.handleScrubber(0, 19, 0, 1, 110, 200),
  );

  assert.strictEqual(
    AppState.hoveredIndex,
    6,
    'globe-owned hover survived the per-frame pass',
  );
  assert.strictEqual(AppState.scrubSource, 'globe');
  assert.ok(!emitted.some((p) => p?.clear), 'no spurious clear emitted');

  AppState.emit = origEmit;
});

test('applyColorMetric forwards metric to manager and updates the 3D legend', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const doc = window.document;
  const mm = window.AppState.mapManager;

  window.AppState.viewMode = 'single';
  mm.activeColoringMetric = 'phasic';
  mm._legendMinVal = 0;
  mm._legendMaxVal = 5;
  const scale = { ratio: () => 0.5, low: 0, mid: 1, high: 5 };
  mm._legendScale = scale;
  mm.gradient = 'blueRed';

  let metricSet = null;
  let rangeSet = null;
  V.manager = {
    setColoringMetric: (m, range) => {
      metricSet = m;
      rangeSet = range;
    },
  };
  V.isActive = true;
  window.AppState.surfaceView = 'globe';

  V.applyColorMetric('phasic');
  assert.strictEqual(
    metricSet,
    'phasic',
    'setColoringMetric called on manager',
  );
  assert.deepStrictEqual([rangeSet.min, rangeSet.max], [0, 5]);
  assert.strictEqual(rangeSet.scale, scale, "the 2D map's colour scale");
  assert.strictEqual(rangeSet.gradient, 'blueRed', "the 2D map's gradient");
  const g3d = doc.getElementById('g3dLegend').innerHTML;
  assert.ok(g3d.includes('Phasic (SCR)'), 'legend updated with phasic title');

  V.manager = null;
  V.isActive = false;
});

test('a colour change leaves a waiting 3D update in place, so a slider change just before it is not lost', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  window.AppState.viewMode = 'single';

  let pushes = 0;
  const origPush = V._pushFromMap;
  V._pushFromMap = () => {
    pushes++;
  };
  V.manager = { setColoringMetric: () => {} };
  V.isActive = true;

  try {
    window.AppState.emit('map:rendered');
    V.applyColorMetric('phasic');
    await new Promise((r) => setTimeout(r, 320));
    assert.strictEqual(pushes, 1, 'the full update still reached the globe');
  } finally {
    clearTimeout(V._pushTimer);
    V._pushFromMap = origPush;
    V.manager = null;
    V.isActive = false;
  }
});

test('Replay Track Fade slider: 5 minutes to start with, no fading at the far right', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const slider = window.document.getElementById('g3dTrail');
  const shown = () => window.document.getElementById('g3dTrailVal').textContent;
  assert.ok(slider.closest('#mapDisplay3DGroup'), 'with the other 3D settings');
  // What a globe opened now would start with.
  assert.strictEqual(V._trailSeconds(), 300);
  assert.strictEqual(shown(), '5 min');

  V.manager = {};
  const slide = (value) => {
    slider.value = value;
    slider.dispatchEvent(new window.Event('input', { bubbles: true }));
    return [V.manager.trailSeconds, shown()];
  };
  assert.deepStrictEqual(slide('1.5'), [90, '1.5 min']);
  assert.deepStrictEqual(slide('10'), [600, '10 min']);
  assert.deepStrictEqual(slide(slider.max), [Infinity, 'No fading']);
  assert.deepStrictEqual(slide(slider.min), [60, '1 min']);
});

test('Tour button in 3D camera controls toggles manager tour and updates UI', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const doc = window.document;

  const btnTour = doc.getElementById('g3dBtnTour');
  assert.ok(btnTour, '#g3dBtnTour button exists in DOM');

  let tourToggled = 0;
  let isTouring = false;
  V.manager = {
    toggleReplayTour: () => {
      tourToggled++;
      isTouring = !isTouring;
      return isTouring;
    },
    stopTour: () => {
      isTouring = false;
    },
    setScrubPosition: () => {},
    releaseFollowScrub: () => {},
  };
  V.isActive = true;
  window.AppState.surfaceView = 'globe';

  // Click 1 -> start tour
  btnTour.click();
  assert.strictEqual(tourToggled, 1);
  assert.ok(btnTour.classList.contains('active'), 'button marked active');
  assert.match(btnTour.innerHTML, /fa-stop/, 'button icon updated to stop');
  assert.strictEqual(btnTour.title, 'Stop Replay Tour (Space to pause)');

  // Click 2 -> pause / stop tour
  btnTour.click();
  assert.strictEqual(tourToggled, 2);
  assert.strictEqual(
    btnTour.classList.contains('active'),
    false,
    'button active class removed',
  );
  assert.match(
    btnTour.innerHTML,
    /fa-route/,
    'button icon restored to route/tour',
  );
  assert.strictEqual(btnTour.title, 'Replay Tour', 'button title restored');

  // Activate tour again then deactivate view -> stops tour
  btnTour.click();
  assert.ok(btnTour.classList.contains('active'));
  V.deactivate();
  assert.strictEqual(
    btnTour.classList.contains('active'),
    false,
    'deactivate resets button state',
  );

  V.manager = null;
  V.isActive = false;
});

test('Hotspot Tour button sits next to the Tour button, replaces Top View, and only one tour button is ever active', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const doc = window.document;

  const btnTour = doc.getElementById('g3dBtnTour');
  const btnHotspot = doc.getElementById('g3dBtnHotspotTour');
  assert.ok(btnHotspot, '#g3dBtnHotspotTour exists');
  assert.strictEqual(
    btnTour.nextElementSibling,
    btnHotspot,
    'right after Tour',
  );
  assert.strictEqual(
    doc.getElementById('g3dBtnPerspTop'),
    null,
    'Top View gone',
  );

  // Stand-in manager: one running tour at a time, like the real one.
  const mgr = {
    _isTouring: false,
    _tourMode: null,
    toggleReplayTour() {
      const on = !(this._isTouring && this._tourMode === 'replay');
      this._isTouring = on;
      this._tourMode = on ? 'replay' : null;
      return on;
    },
    toggleHotspotTour() {
      const on = !(this._isTouring && this._tourMode === 'hotspot');
      this._isTouring = on;
      this._tourMode = on ? 'hotspot' : null;
      return on;
    },
    stopTour() {
      this._isTouring = false;
      this._tourMode = null;
    },
    setScrubPosition: () => {},
    releaseFollowScrub: () => {},
  };
  V.manager = mgr;
  V.isActive = true;
  window.AppState.surfaceView = 'globe';

  btnHotspot.click();
  assert.ok(btnHotspot.classList.contains('active'));
  assert.match(btnHotspot.innerHTML, /fa-stop/);
  assert.strictEqual(btnHotspot.title, 'Stop Hotspot Tour (Space to pause)');
  assert.ok(!btnTour.classList.contains('active'));

  // Switch straight to the replay: the hotspot button goes back to idle.
  btnTour.click();
  assert.ok(btnTour.classList.contains('active'));
  assert.ok(!btnHotspot.classList.contains('active'));
  assert.match(btnHotspot.innerHTML, /fa-star/);
  assert.strictEqual(btnHotspot.title, 'Hotspot Tour');

  btnHotspot.click();
  btnHotspot.click(); // stop
  assert.ok(!btnHotspot.classList.contains('active'));
  assert.ok(!btnTour.classList.contains('active'));

  V.manager = null;
  V.isActive = false;
});

// ── 3D globe keyboard shortcuts ─────────────────────────────────────────────

test('Space toggles tour pause/resume via keyboard, updating the tour button and cancelling the graph tween on pause', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const doc = window.document;
  const btnTour = doc.getElementById('g3dBtnTour');

  let toggleCalls = 0;
  V.manager = {
    _isTouring: true,
    _isPaused: false,
    _isOrbiting: false,
    toggleTourPause() {
      toggleCalls++;
      this._isPaused = !this._isPaused;
      V._onTourPauseChange(this._isPaused); // as the real manager reports it
    },
  };
  V.isActive = true;

  let tweenCancels = 0;
  const realCancel = V._cancelGraphTween;
  V._cancelGraphTween = () => {
    tweenCancels++;
  };

  const space = () =>
    doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ' }));

  space();
  assert.strictEqual(toggleCalls, 1);
  assert.strictEqual(V.manager._isPaused, true);
  assert.strictEqual(tweenCancels, 1, 'pausing cancels the graph tween');
  assert.match(btnTour.innerHTML, /fa-play/, 'paused shows a play/resume icon');
  assert.strictEqual(btnTour.title, 'Resume Replay Tour (Space)');

  space();
  assert.strictEqual(toggleCalls, 2);
  assert.strictEqual(V.manager._isPaused, false);
  assert.strictEqual(tweenCancels, 1, 'resuming does not re-cancel the tween');
  assert.match(btnTour.innerHTML, /fa-stop/, 'resumed shows the stop icon');
  assert.strictEqual(btnTour.title, 'Stop Replay Tour (Space to pause)');

  V._cancelGraphTween = realCancel;
  V.manager = null;
  V.isActive = false;
});

test('3D globe keyboard shortcuts: Space/arrows are no-ops with no tour running, while typing, or while the 2D map is showing', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const doc = window.document;

  let calls = 0;
  V.manager = {
    _isTouring: false,
    _isPaused: false,
    _isOrbiting: false,
    toggleTourPause: () => calls++,
    tourPrevious: () => calls++,
    tourNext: () => calls++,
    setAutoCameraSpeed: () => calls++,
  };

  const dispatch = (key, target) =>
    (target || doc).dispatchEvent(
      new window.KeyboardEvent('keydown', { key, bubbles: true }),
    );

  // Nothing running (not touring, not orbiting) — every key is a no-op.
  V.isActive = true;
  for (const key of [' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
    dispatch(key);
  }
  assert.strictEqual(calls, 0, 'no-op while idle (no tour/orbit running)');

  // A tour/orbit IS running, but the 2D map is showing (isActive false).
  V.manager._isTouring = true;
  V.isActive = false;
  dispatch(' ');
  dispatch('ArrowLeft');
  assert.strictEqual(
    calls,
    0,
    'no-op while the 3D globe is not the active surface',
  );

  // Running AND active, but focus is in a text field.
  V.isActive = true;
  const ta = doc.createElement('textarea');
  doc.body.appendChild(ta);
  dispatch(' ', ta);
  dispatch('ArrowRight', ta);
  assert.strictEqual(calls, 0, 'no-op while typing into a text field');
  ta.remove();

  // Sanity check the mock is actually wired: same keys now fire for real.
  dispatch(' ');
  assert.strictEqual(calls, 1);

  // A button or dropdown clicked during the tour keeps the focus: Space still
  // pauses the tour, and does not press the button again.
  for (const id of [
    'g3dBtnTour',
    'btnToggleMapHotspots',
    'mapColoringMetric',
  ]) {
    calls = 0;
    const press = new window.KeyboardEvent('keydown', {
      key: ' ',
      bubbles: true,
      cancelable: true,
    });
    doc.getElementById(id).dispatchEvent(press);
    assert.strictEqual(calls, 1, `Space pauses after a click on ${id}`);
    assert.ok(press.defaultPrevented, `and does not press ${id} again`);
  }

  // The browser's own shortcuts are left alone.
  calls = 0;
  doc.dispatchEvent(
    new window.KeyboardEvent('keydown', {
      key: ' ',
      ctrlKey: true,
      bubbles: true,
    }),
  );
  doc.dispatchEvent(
    new window.KeyboardEvent('keydown', {
      key: 'ArrowUp',
      metaKey: true,
      bubbles: true,
    }),
  );
  assert.strictEqual(calls, 0, 'Ctrl/Cmd with a key is not a tour shortcut');

  V.manager = null;
  V.isActive = false;
});

test('clicking a paused tour button resumes it instead of stopping it', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const doc = window.document;
  const btnTour = doc.getElementById('g3dBtnTour');

  let resumed = 0;
  let stopped = 0;
  V.manager = {
    _isTouring: true,
    _tourMode: 'replay',
    _isPaused: true,
    _isOrbiting: false,
    resumeTour() {
      resumed++;
      this._isPaused = false;
      V._onTourPauseChange(false);
    },
    toggleReplayTour() {
      stopped++;
      this._isTouring = false;
      return false;
    },
  };
  V.isActive = true;
  V._updateTourBtn(true, true, 'replay');
  assert.match(btnTour.innerHTML, /fa-play/);

  btnTour.click();
  assert.strictEqual(resumed, 1, 'clicking Resume carries on');
  assert.strictEqual(stopped, 0, 'does not stop/reset the paused tour');
  assert.match(btnTour.innerHTML, /fa-stop/, 'switches back to stop icon');
  assert.strictEqual(btnTour.title, 'Stop Replay Tour (Space to pause)');

  V._setStatus('');
  V.manager = null;
  V.isActive = false;
});

test('ArrowUp/ArrowDown shows the speed for a moment, and the legend is hidden without GPS', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const doc = window.document;
  const statusEl = doc.getElementById('globe3dStatus');
  const legendEl = doc.getElementById('g3dLegend');

  V.manager = {
    _isTouring: true,
    _isPaused: false,
    _isOrbiting: false,
    setAutoCameraSpeed: () => 1.5,
  };
  V.isActive = true;
  doc.dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
  );
  assert.strictEqual(statusEl.style.display, 'block');
  assert.strictEqual(statusEl.textContent, 'Speed: 1.5×');

  // Active non-flash status is not overwritten by _flashStatus.
  V._setStatus('Loading buildings...');
  V._flashStatus('Speed: 2×');
  assert.strictEqual(statusEl.textContent, 'Loading buildings...');
  V._setStatus('');

  // An orbit has a speed as well.
  V.manager._isTouring = false;
  V.manager._isOrbiting = true;
  doc.dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
  );
  assert.strictEqual(statusEl.textContent, 'Speed: 1.5×');
  V._setStatus('');

  // _updateLegend hides when no GPS and shows when GPS exists.
  const prevAnalyzer = window.AppState.analyzer;
  window.AppState.analyzer = {
    hasSpatialData: false,
    raw: [{ hasGps: false }],
  };
  V._updateLegend();
  assert.strictEqual(legendEl.style.display, 'none', 'hidden without GPS');

  window.AppState.analyzer = { hasSpatialData: true, raw: [{ hasGps: true }] };
  V._updateLegend();
  assert.strictEqual(legendEl.style.display, '', 'shown with GPS');

  window.AppState.analyzer = prevAnalyzer;
  V.manager = null;
  V.isActive = false;
});

test('ArrowLeft/ArrowRight jump between tour hotspots; ArrowUp/ArrowDown adjust speed for either a tour or an orbit', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const doc = window.document;

  const calls = [];
  V.manager = {
    _isTouring: true,
    _isPaused: false,
    _isOrbiting: false,
    tourPrevious: () => calls.push('prev'),
    tourNext: () => calls.push('next'),
    setAutoCameraSpeed: (factor) => calls.push(factor),
  };
  V.isActive = true;

  const dispatch = (key) =>
    doc.dispatchEvent(new window.KeyboardEvent('keydown', { key }));

  dispatch('ArrowRight');
  dispatch('ArrowLeft');
  assert.deepStrictEqual(calls, ['next', 'prev']);

  dispatch('ArrowUp');
  assert.strictEqual(calls.at(-1) > 1, true, 'ArrowUp speeds up (factor > 1)');

  dispatch('ArrowDown');
  assert.strictEqual(
    calls.at(-1) < 1,
    true,
    'ArrowDown slows down (factor < 1)',
  );

  // Up/Down also work for a running orbit even with no tour active.
  calls.length = 0;
  V.manager._isTouring = false;
  V.manager._isOrbiting = true;
  dispatch('ArrowUp');
  assert.strictEqual(calls.length, 1, 'ArrowUp also drives orbit speed');
  // Left/Right stay tour-only — orbiting alone does not enable hotspot jumps.
  dispatch('ArrowLeft');
  assert.strictEqual(calls.length, 1, 'ArrowLeft is a no-op for a plain orbit');

  V.manager = null;
  V.isActive = false;
});

test('collective mode switches active 3D globe surface back to 2D map and prevents 3D globe activation', async () => {
  const { window } = await bootApp();
  window.setup();
  const doc = window.document;

  const btnSingle = doc.getElementById('btnSingleView');
  const btnCollective = doc.getElementById('btnCollectiveView');
  const btnGlobe = doc.getElementById('btnGlobeSurface');
  const btnMap = doc.getElementById('btnMapSurface');

  // Activate 3D globe in single mode
  btnGlobe.click();
  assert.strictEqual(window.AppState.surfaceView, 'globe');
  assert.strictEqual(window.GSRGlobe3DView.isActive, true);

  // Switch to collective mode: should automatically revert surfaceView to 'map'
  btnCollective.click();
  assert.strictEqual(window.AppState.viewMode, 'collective');
  assert.strictEqual(window.AppState.surfaceView, 'map');
  assert.strictEqual(window.GSRGlobe3DView.isActive, false);

  // Attempting to activate 3D globe while in collective mode is blocked
  btnGlobe.click();
  assert.strictEqual(
    window.AppState.surfaceView,
    'map',
    'cannot switch to globe in collective mode',
  );
  assert.strictEqual(window.GSRGlobe3DView.isActive, false);

  if (window.GSREvents.setSurface) {
    window.GSREvents.setSurface('globe');
    assert.strictEqual(
      window.AppState.surfaceView,
      'map',
      'GSREvents.setSurface(globe) ignored in collective mode',
    );
  }

  // Returning to single mode restores normal 2D/3D switcher functionality
  btnSingle.click();
  assert.strictEqual(window.AppState.viewMode, 'single');
  btnGlobe.click();
  assert.strictEqual(
    window.AppState.surfaceView,
    'globe',
    'globe switchable again in single mode',
  );
  assert.strictEqual(window.GSRGlobe3DView.isActive, true);

  // Clean up
  btnMap.click();
});

test('GSRGlobe3DView._pushFromMap and activate() are no-ops in collective mode', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;

  window.AppState.viewMode = 'collective';
  window.AppState.analyzer = { raw: [{ gsr: 1 }, { gsr: 2 }], peaks: [] };

  let renderCalls = 0;
  V.manager = {
    renderData: () => {
      renderCalls++;
    },
  };

  V._pushFromMap();
  assert.strictEqual(
    renderCalls,
    0,
    '_pushFromMap should not render in collective mode',
  );

  await V.activate();
  assert.strictEqual(
    V.isActive,
    false,
    'activate() should not activate 3D view in collective mode',
  );

  V.manager = null;
});

test('the 3D wall and the 3D files have every reading of a simplified route', async () => {
  const { window } = await bootApp();
  window.setup();
  const { AppState, GSRGlobe3DView: V } = window;
  const walk = Array.from({ length: 5 }, (_, i) => ({
    lat: 51.5 + i * 0.001,
    lon: -0.1,
  }));
  AppState.viewMode = 'single';
  AppState.analyzer = {
    raw: walk.map((_, i) => ({ time: i })),
    filteredGps: walk,
    phasic: [1, 2, 9, 4, 5].map((val) => ({ val })),
    peaks: [],
  };
  // Simplified to its two ends.
  AppState.mapManager._lastDrawPoints = [0, 4].map((i) => ({
    ...walk[i],
    time: i,
    origIdx: i,
  }));
  AppState.mapManager.activeColoringMetric = 'phasic';

  let drawn = null;
  V.manager = {
    renderData: (_a, _p, o) => {
      drawn = o.drawPoints;
    },
  };
  V._pushFromMap();
  V.manager = null;
  assert.deepStrictEqual(
    drawn.map((p) => p.origIdx),
    [0, 1, 2, 3, 4],
  );

  let czml = null;
  window.GSRFileSaver.saveFile = (text) => {
    czml = JSON.parse(text);
    return Promise.resolve(true);
  };
  window.GSREvents.export3DTrack('czml');
  const heights = czml[1].wall.maximumHeights;
  assert.strictEqual(heights.length, 5);
  assert.strictEqual(heights.indexOf(Math.max(...heights)), 2, 'peak is there');
});

test('GSRGlobe3DView.focusOnPeak flies camera and opens 3D popup', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;

  window.AppState.analyzer = {
    raw: [{ lat: 51.5, lon: -0.1, hasGps: true }],
    peaks: [{ time: 42, label: 'Peak A', index: 0 }],
    getCoordinates: () => ({ lat: 51.5, lon: -0.1 }),
  };

  const flyCalls = [];
  V.manager = {
    flyToPeak: (idx, a) => flyCalls.push({ idx, a }),
  };
  V.isActive = true;

  let popupShown = null;
  V._editPeakLabel = (idx) => {
    popupShown = idx;
  };

  V.focusOnPeak(0);

  assert.strictEqual(flyCalls.length, 1);
  assert.strictEqual(flyCalls[0].idx, 0);
  assert.strictEqual(popupShown, 0);

  V.manager = null;
  V.isActive = false;
});

test('GSRUI.focusOnPeak from the SCR table routes to GSRGlobe3DView.focusOnPeakLocation (no popup) when 3D is active', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;

  window.AppState.analyzer = {
    raw: [{ lat: 51.5, lon: -0.1, hasGps: true }],
    peaks: [{ time: 42, onsetTime: 40, label: 'Peak A', index: 0 }],
    getCoordinates: () => ({ lat: 51.5, lon: -0.1 }),
  };
  window.AppState.surfaceView = 'globe';
  V.isActive = true;

  let locationFocused = null;
  let popupFocused = null;
  V.focusOnPeakLocation = (idx) => {
    locationFocused = idx;
  };
  V.focusOnPeak = (idx) => {
    popupFocused = idx;
  };

  window.GSRUI.focusOnPeak(0, 'table');
  assert.strictEqual(
    locationFocused,
    0,
    'table click jumps to the location on the 3D globe',
  );
  assert.strictEqual(
    popupFocused,
    null,
    'table click does not open the 3D popup',
  );

  V.isActive = false;
});

test('a click on a 3D peak selects that peak and opens its popup', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;

  // Open the 3D view for real, on a stand-in for Cesium that keeps the click
  // handler the globe gives it and lets the test choose what was clicked.
  const { Cesium, click } = clickableCesium();
  window.Cesium = Cesium;
  global.Cesium = Cesium;

  const popups = [];
  V._editPeakLabel = (idx, pos) => popups.push({ idx, pos });
  const focused = [];
  window.GSRUI.focusOnPeak = (idx, src) => focused.push({ idx, src });

  try {
    await V.activate();
    assert.ok(V.manager, 'the 3D view opened');

    click(undefined, { x: 5, y: 5 });
    assert.deepStrictEqual(focused, [], 'bare ground selects nothing');
    assert.deepStrictEqual(popups, [], 'bare ground opens nothing');

    click({ id: { _biomapPeakIndex: 3 } }, { x: 100, y: 150 });
    assert.deepStrictEqual(focused, [{ idx: 3, src: 'map' }]);
    assert.deepStrictEqual(popups, [{ idx: 3, pos: { x: 100, y: 150 } }]);
  } finally {
    V.isActive = false;
    V.manager = null;
    delete global.Cesium;
  }
});

test('the 3D globe attribution displays dynamic attribution based on basemap and buildings', async () => {
  const { window } = await bootApp();
  window.setup();
  const V = window.GSRGlobe3DView;
  const doc = window.document;

  const attrEl = doc.getElementById('g3dAttribution');
  assert.ok(attrEl, '#g3dAttribution element exists in DOM');
  assert.ok(
    attrEl.classList.contains('globe3d-attribution'),
    'has .globe3d-attribution class',
  );

  // Default basemap is satellite (Esri) - only legally required data providers
  assert.ok(
    attrEl.innerHTML.includes('Esri'),
    'initial satellite basemap credits Esri',
  );
  assert.ok(
    !attrEl.innerHTML.includes('Cesium'),
    'does not credit software engine Cesium',
  );

  // Switch to Sentinel
  const selBasemap = doc.getElementById('g3dBasemap');
  selBasemap.value = 'sentinel';
  selBasemap.dispatchEvent(new window.Event('change'));
  assert.ok(attrEl.innerHTML.includes('Sentinel-2'), 'credits Sentinel-2');
  assert.ok(attrEl.innerHTML.includes('EOX'), 'credits EOX');
  assert.ok(!attrEl.innerHTML.includes('Esri'), 'no longer credits Esri');

  // Switch to NASA (public domain — no attribution shown)
  selBasemap.value = 'nasa';
  selBasemap.dispatchEvent(new window.Event('change'));
  assert.strictEqual(
    attrEl.innerHTML,
    '',
    'NASA requires no attribution; html is empty',
  );
  assert.strictEqual(
    attrEl.style.display,
    'none',
    'attribution element is hidden when empty',
  );

  // Switch to CARTO Positron
  selBasemap.value = 'positron';
  selBasemap.dispatchEvent(new window.Event('change'));
  assert.ok(
    attrEl.innerHTML.includes('OpenStreetMap'),
    'credits OpenStreetMap',
  );
  assert.ok(attrEl.innerHTML.includes('CARTO'), 'credits CARTO');
  assert.strictEqual(
    attrEl.style.display,
    'block',
    'attribution element is shown',
  );

  // Toggling 3D buildings adds OSM attribution
  selBasemap.value = 'satellite';
  selBasemap.dispatchEvent(new window.Event('change'));
  assert.ok(
    !attrEl.innerHTML.includes('Buildings'),
    'no buildings credit when buildings are off',
  );

  V.manager = { show3DBuildings: true, _currentBasemap: 'satellite' };
  V._updateAttribution();
  assert.ok(
    attrEl.innerHTML.includes(
      'Buildings © <a href="https://www.openstreetmap.org/copyright"',
    ),
    'adds buildings OSM attribution',
  );

  // NASA with 3D buildings shows only buildings attribution
  V.manager = { show3DBuildings: true, _currentBasemap: 'nasa' };
  selBasemap.value = 'nasa';
  V._updateAttribution();
  assert.ok(
    attrEl.innerHTML.includes(
      'Buildings © <a href="https://www.openstreetmap.org/copyright"',
    ),
    'shows buildings credit on NASA',
  );
  assert.ok(
    !attrEl.innerHTML.startsWith(' | '),
    'no leading separator when basemap credit is empty',
  );
  assert.strictEqual(
    attrEl.style.display,
    'block',
    'attribution is visible when buildings are on',
  );

  V.manager.show3DBuildings = false;
  V._updateAttribution();
  assert.strictEqual(
    attrEl.innerHTML,
    '',
    'removes buildings credit and returns to empty for NASA',
  );
  assert.strictEqual(attrEl.style.display, 'none', 'hidden again');
});

test('OSM overlay: setOsmOverlay + syncOsmOverlay keep 2D⇄3D in lock-step both ways', async () => {
  const { window } = await bootApp();
  window.setup();
  const doc = window.document;
  const V = window.GSRGlobe3DView;
  const GSRUI = window.GSRUI;
  const AppState = window.AppState;
  const osm = doc.getElementById('btnToggleOsmShapes');

  AppState.analyzer = {
    raw: [{ lat: 51, lon: -0.1 }],
    isEnriched: false,
    osmJson: { elements: [] },
    osmGeoms: { ways: [], relations: [] },
  };
  AppState.viewMode = 'single';

  const drawn = [];
  const buildings = [];
  AppState.mapManager.drawOsmShapes = () => drawn.push('draw');
  AppState.mapManager.clearOsmShapes = () => drawn.push('clear');
  V.isActive = true;
  V.manager = { show3DBuildings: false };
  const realApply = V.applyBuildings;
  // Realistic stub: applyBuildings flips the manager flag syncOsmOverlay diffs against.
  V.applyBuildings = (on) => {
    buildings.push(on);
    V.manager.show3DBuildings = on;
    return Promise.resolve();
  };

  try {
    // switch on in 2D (geometry already cached -> no fetch)
    await GSRUI.setOsmOverlay(true);
    assert.strictEqual(GSRUI._osmOverlayOn, true);
    assert.ok(osm.classList.contains('active'));
    assert.strictEqual(drawn.at(-1), 'draw', '2D vector shapes drawn');

    // go to the globe — same intent, now rendered as buildings
    AppState.surfaceView = 'globe';
    GSRUI.syncOsmOverlay(); // what setSurface / activate() call
    assert.strictEqual(
      buildings.at(-1),
      true,
      'buildings shown to match the on intent',
    );

    // re-sync while nothing changed -> no redundant applyBuildings call
    GSRUI.syncOsmOverlay();
    assert.strictEqual(
      buildings.length,
      1,
      'idempotent: applyBuildings only called on a state change',
    );

    // switch OFF while on the globe
    await GSRUI.setOsmOverlay(false);
    assert.strictEqual(GSRUI._osmOverlayOn, false);
    assert.ok(!osm.classList.contains('active'));
    assert.strictEqual(buildings.at(-1), false, 'buildings hidden');

    // back to 2D — still off, stale shapes cleared, button still off
    AppState.surfaceView = 'map';
    GSRUI.syncOsmOverlay();
    assert.strictEqual(drawn.at(-1), 'clear');
    assert.ok(!osm.classList.contains('active'));

    // desync guard: ON in 2D → globe → OFF in 2D → back to globe must NOT
    // resurrect the warm manager's stale tileset
    await GSRUI.setOsmOverlay(true); // on (2D)
    AppState.surfaceView = 'globe';
    GSRUI.syncOsmOverlay(); // buildings on
    assert.strictEqual(buildings.at(-1), true);
    AppState.surfaceView = 'map';
    GSRUI.syncOsmOverlay();
    await GSRUI.setOsmOverlay(false); // off (2D) — globe not mounted
    assert.strictEqual(GSRUI._osmOverlayOn, false);
    AppState.surfaceView = 'globe';
    GSRUI.syncOsmOverlay(); // re-entering the globe
    assert.strictEqual(
      buildings.at(-1),
      false,
      'no stale buildings on re-entry',
    );

    // a 2D re-enrich replaces analyzer.osmJson while the globe is mounted →
    // syncOsmOverlay must rebuild the buildings even though on/shown both stay true
    await GSRUI.setOsmOverlay(true);
    AppState.surfaceView = 'globe';
    GSRUI.syncOsmOverlay();
    assert.strictEqual(buildings.at(-1), true);
    const sameJson = { elements: ['coverage'] };
    V.manager.cachedOsmJson = sameJson;
    AppState.analyzer.osmJson = sameJson;
    const before = buildings.length;
    GSRUI.syncOsmOverlay(); // json ref unchanged → no rebuild
    assert.strictEqual(buildings.length, before, 'unchanged json → no rebuild');
    AppState.analyzer.osmJson = { elements: ['new-coverage'] }; // a 2D re-enrich
    GSRUI.syncOsmOverlay(); // json ref changed → rebuild
    assert.strictEqual(
      buildings.length,
      before + 1,
      're-enrich → buildings rebuilt',
    );
  } finally {
    V.applyBuildings = realApply;
    V.manager = null;
    V.isActive = false;
  }
});

test('OSM overlay: a 2D turn-on with no cached geometry fetches once, then draws', async () => {
  const { window } = await bootApp();
  window.setup();
  const GSRUI = window.GSRUI;
  const AppState = window.AppState;

  AppState.analyzer = { raw: [{ lat: 51, lon: -0.1 }], isEnriched: false };
  AppState.viewMode = 'single';
  AppState.surfaceView = 'map';

  const drawn = [];
  AppState.mapManager.drawOsmShapes = () => drawn.push('draw');
  AppState.mapManager.clearOsmShapes = () => drawn.push('clear');

  let fetchCalls = 0;
  const realEnsure = GSRUI.ensureOsmGeoms;
  GSRUI.ensureOsmGeoms = async () => {
    fetchCalls++;
    AppState.analyzer.osmGeoms = { ways: [], relations: [] }; // what a real fetch leaves behind
    return { ok: true, fetched: 1, cached: 0, failed: 0, tooBig: 0 };
  };

  try {
    await GSRUI.setOsmOverlay(true);
    assert.strictEqual(fetchCalls, 1, 'fetched exactly once');
    assert.strictEqual(drawn.at(-1), 'draw', 'drawn after the fetch resolved');
    assert.ok(GSRUI._osmOverlayOn);

    // second turn-on (now cached) must not fetch again
    await GSRUI.setOsmOverlay(false);
    await GSRUI.setOsmOverlay(true);
    assert.strictEqual(fetchCalls, 1, 'no re-fetch once geometry is in memory');
  } finally {
    GSRUI.ensureOsmGeoms = realEnsure;
  }
});

test('OSM overlay: toggled back off mid-fetch is honoured (no forced-on)', async () => {
  const { window } = await bootApp();
  window.setup();
  const GSRUI = window.GSRUI;
  const AppState = window.AppState;

  AppState.analyzer = { raw: [{ lat: 51, lon: -0.1 }], isEnriched: false };
  AppState.viewMode = 'single';
  AppState.surfaceView = 'map';

  const drawn = [];
  AppState.mapManager.drawOsmShapes = () => drawn.push('draw');
  AppState.mapManager.clearOsmShapes = () => drawn.push('clear');

  let release;
  const realEnsure = GSRUI.ensureOsmGeoms;
  GSRUI.ensureOsmGeoms = () =>
    new Promise((r) => {
      release = () => {
        AppState.analyzer.osmGeoms = { ways: [], relations: [] };
        r({ ok: true, fetched: 1, cached: 0, failed: 0, tooBig: 0 });
      };
    });

  try {
    const p = GSRUI.setOsmOverlay(true); // starts the fetch, awaits release
    await Promise.resolve();
    assert.ok(GSRUI._osmFetching, 'fetch in flight');

    await GSRUI.setOsmOverlay(false); // user changes their mind
    assert.strictEqual(GSRUI._osmOverlayOn, false);
    assert.strictEqual(drawn.at(-1), 'clear');

    release(); // fetch now resolves
    await p;
    assert.strictEqual(
      GSRUI._osmOverlayOn,
      false,
      'stale fetch did not force the overlay back on',
    );
    assert.strictEqual(drawn.at(-1), 'clear', 'and did not draw');
  } finally {
    GSRUI.ensureOsmGeoms = realEnsure;
  }
});

test('the 2D / 3D switcher titles the map panel in every view, open or shut', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  // The real stylesheet: hiding the switcher is a CSS matter.
  const style = doc.createElement('style');
  style.textContent = fs.readFileSync(path.join(APP_DIR, 'styles.css'), 'utf8');
  doc.head.appendChild(style);
  window.setup();

  const $ = (id) => doc.getElementById(id);
  const shown = () =>
    window.getComputedStyle($('surfaceSwitcher')).display !== 'none';
  for (const [tab, has3D] of [
    ['btnCollectiveView', false],
    ['btnStreetView', false],
    ['btnSingleView', true],
  ]) {
    $(tab).click();
    for (const shut of [false, true]) {
      $('mapPanel').classList.toggle('collapsed', shut);
      assert.ok(shown(), `${tab}, ${shut ? 'shut' : 'open'}: switcher shown`);
    }
    assert.strictEqual($('btnGlobeSurface').disabled, !has3D, `${tab}: 3D tab`);
  }

  // The panel is shut now: picking 3D opens it on the globe.
  $('btnGlobeSurface').click();
  assert.strictEqual($('mapPanel').classList.contains('collapsed'), false);
  assert.strictEqual(window.AppState.surfaceView, 'globe');
  // On an open panel the tabs never shut it.
  $('btnMapSurface').click();
  assert.strictEqual($('mapPanel').classList.contains('collapsed'), false);
  assert.strictEqual(window.AppState.surfaceView, 'map');
});
