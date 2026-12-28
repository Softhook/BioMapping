/**
 * GSRUI.enrichTrack() orchestration (ui_enrichment.mjs) — the collective "Retrieve
 * Spatial Data" flow. The pure per-position spatial maths lives in
 * OSMEnricher.enrichTrack and is covered by test_osm_enrichment.js; here we
 * only check the loop that drives it across every active track:
 *
 *   1. one track failing (bad geometry / Overpass error / oversized bbox)
 *      must NOT abort enrichment of the others, and
 *   2. a geographically spread-out collection (union bbox over the area cap)
 *      still enriches every track, fetching OSM data per track.
 *
 * OsmCache, OSMEnricher and the DOM are stubbed (by monkey-patching the real
 * modules' own singleton objects, since ui_enrichment.mjs holds real static
 * imports of them post-ES-module-migration — see the comment by their
 * requires below) — no IndexedDB, no network.
 *
 * Run: node --test tests/osm/test_osm_enrich_orchestration.js
 */

const assert = require('node:assert');
const test = require('node:test');
const path = require('node:path');

global.window = global;
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
global.alert = () => {};

const { loadModule } = require('../support/load_module.js');
loadModule(path.join(__dirname, '../../src/gps/geo_utils.mjs'));
loadModule(path.join(__dirname, '../../src/signal/stats_math.mjs'));
loadModule(path.join(__dirname, '../../src/map/map_colors.mjs'));

const { GSRUI } = require('../../src/ui/ui.mjs');

// ui_enrichment.mjs holds real static imports of AppState, OsmCache and
// OSMEnricher (not bare global lookups) — replacing global.AppState/
// OsmCache/OSMEnricher wholesale is inert against it. Monkey-patch the
// real singletons' methods/fields in place instead (same pattern as
// layer 2's GSR_CONST fix); each test below reinstalls its own fakes
// before running, so no restore is needed between tests in this file.
const { AppState: RealAppState } = require('../../src/core/app_state.mjs');
const { OsmCache: RealOsmCache } = require('../../src/osm/osm_cache.mjs');
const {
  OSMEnricher: RealOSMEnricher,
} = require('../../src/osm/osm_enrichment.mjs');

// ── Mutable DOM stub (enrichTrack reads/writes several elements). ──
function makeEl(props = {}) {
  return Object.assign(
    {
      style: {},
      innerText: '',
      innerHTML: '',
      setAttribute() {},
      removeAttribute() {},
    },
    props,
  );
}
function installDom(overrides = {}) {
  const els = {
    btnEnrichTrack: makeEl(),
    osmStatusContainer: makeEl(),
    osmStatusMessage: makeEl(),
    osmProgressBar: makeEl(),
    gpsSnapRadius: makeEl({ value: '25' }),
    gpsSnapToRoads: makeEl({ checked: false }),
    ...overrides,
  };
  global.document = {
    getElementById: (id) => els[id] || null,
    querySelector: () => null,
  };
  return els;
}

// ── Stub OsmCache + OSMEnricher. calls[] records which analyzers were
//    handed to OSMEnricher.enrichTrack. `failFor` names analyzers that
//    should throw (simulating bad geometry / an Overpass error). ──
function installOsmStubs({ failFor = new Set(), bboxAreaKm2 = 1.0 } = {}) {
  const calls = [];
  Object.assign(RealOsmCache, {
    async getForBBox() {
      return { elements: [] };
    }, // always a cache hit
    async planFetch(bbox) {
      return { fetchBBox: bbox, mergeIds: [] };
    },
    async store() {},
  });
  Object.assign(RealOSMEnricher, {
    _isValidCoord: (lat, lon) =>
      lat != null && lon != null && !isNaN(lat) && !isNaN(lon),
    calculateBBox: () => ({ minLat: 0, minLon: 0, maxLat: 0.01, maxLon: 0.01 }),
    calculateBBoxAreaKm2: () => bboxAreaKm2,
    async fetchOSMData() {
      return { elements: [] };
    },
    enrichTrack(analyzer) {
      calls.push(analyzer.__name);
      if (failFor.has(analyzer.__name))
        throw new Error('simulated enrichment failure');
      analyzer.isEnriched = true;
      analyzer._dataVersion = (analyzer._dataVersion || 0) + 1;
    },
  });
  return calls;
}

function fakeTrack(name) {
  return {
    id: name,
    name,
    analyzer: {
      __name: name,
      isEnriched: false,
      raw: [{ lat: 51.5 + Math.random() * 0.01, lon: -0.1 }],
    },
  };
}

test('enrichTrack (collective): one failing track does not stop the others', async () => {
  installDom();
  const calls = installOsmStubs({ failFor: new Set(['B']) });
  const tracks = ['A', 'B', 'C', 'D'].map(fakeTrack);
  Object.assign(RealAppState, {
    viewMode: 'collective',
    collectiveManager: { getActiveTracks: () => tracks },
  });
  GSRUI.refreshOsmControls = () => {};
  GSRUI.rerenderMap = () => {};

  await GSRUI.enrichTrack(true);

  assert.deepStrictEqual(
    calls,
    ['A', 'B', 'C', 'D'],
    'every track was attempted, in order',
  );
  assert.deepStrictEqual(
    tracks.map((t) => t.analyzer.isEnriched),
    [true, false, true, true],
    'A, C, D enriched; only the failing B did not',
  );
});

test('enrichTrack (collective): a shared fetch that times out falls back to per-track fetches instead of aborting everything', async () => {
  installDom();
  // Union area is 8 km² (under the 12 cap) -> singleFetch is attempted, but
  // the shared OSMEnricher.fetchOSMData call throws (simulating the 504 a
  // dense combined-area query can hit even under the area cap). Every
  // track's own bbox is small and should still be fetched individually.
  let fetchCalls = 0;
  const calls = [];
  Object.assign(RealOsmCache, {
    async getForBBox() {
      return null;
    }, // cache miss on both the shared and per-track paths
    async planFetch(bbox) {
      return { fetchBBox: bbox, mergeIds: [] };
    },
    async store() {},
  });
  Object.assign(RealOSMEnricher, {
    _isValidCoord: (lat, _lon) => lat != null && !isNaN(lat),
    calculateBBox: () => ({ minLat: 0, minLon: 0, maxLat: 0.01, maxLon: 0.01 }),
    calculateBBoxAreaKm2: () => 8.0,
    async fetchOSMData() {
      fetchCalls++;
      if (fetchCalls === 1)
        throw new Error('Overpass API timed out after 4 attempts.');
      return { elements: [] };
    },
    enrichTrack(analyzer) {
      calls.push(analyzer.__name);
      analyzer.isEnriched = true;
    },
  });
  const tracks = ['X', 'Y', 'Z'].map(fakeTrack);
  Object.assign(RealAppState, {
    viewMode: 'collective',
    collectiveManager: { getActiveTracks: () => tracks },
  });
  GSRUI.refreshOsmControls = () => {};
  GSRUI.rerenderMap = () => {};

  await GSRUI.enrichTrack(true);

  assert.strictEqual(
    fetchCalls,
    4,
    '1 failed shared fetch + 3 successful per-track fetches',
  );
  assert.deepStrictEqual(
    calls,
    ['X', 'Y', 'Z'],
    'every track still enriched via the per-track fallback',
  );
  assert.ok(
    tracks.every((t) => t.analyzer.isEnriched),
    'the shared-fetch failure did not abort the whole batch',
  );
});

test('enrichTrack (collective): a spread-out collection (union over the area cap) still enriches every track', async () => {
  installDom();
  // Union bbox reports 40 km² (> 12 cap) so the single-fetch path is skipped;
  // each individual track still reports 1 km², under the cap.
  let call = 0;
  const calls = [];
  Object.assign(RealOsmCache, {
    async getForBBox() {
      return null;
    }, // force the per-track fetch path
    async planFetch(bbox) {
      return { fetchBBox: bbox, mergeIds: [] };
    },
    async store() {},
  });
  Object.assign(RealOSMEnricher, {
    _isValidCoord: (lat, _lon) => lat != null && !isNaN(lat),
    calculateBBox: () => ({ minLat: 0, minLon: 0, maxLat: 0.01, maxLon: 0.01 }),
    // first call = the union bbox (huge); the rest = per-track (small)
    calculateBBoxAreaKm2: () => (call++ === 0 ? 40.0 : 1.0),
    async fetchOSMData() {
      return { elements: [] };
    },
    enrichTrack(analyzer) {
      calls.push(analyzer.__name);
      analyzer.isEnriched = true;
    },
  });
  const tracks = ['P', 'Q', 'R'].map(fakeTrack);
  Object.assign(RealAppState, {
    viewMode: 'collective',
    collectiveManager: { getActiveTracks: () => tracks },
  });
  GSRUI.refreshOsmControls = () => {};
  GSRUI.rerenderMap = () => {};

  await GSRUI.enrichTrack(true);

  assert.deepStrictEqual(
    calls,
    ['P', 'Q', 'R'],
    'all three enriched despite the oversized union bbox',
  );
  assert.ok(tracks.every((t) => t.analyzer.isEnriched));
});

test('enrichTrack: a setting changed mid-run triggers one re-run with the new setting', async () => {
  const els = installDom();
  const calls = installOsmStubs();
  const snapSeen = [];
  const plainEnrich = RealOSMEnricher.enrichTrack;
  RealOSMEnricher.enrichTrack = (analyzer, _json, _radius, snapParams) => {
    snapSeen.push(snapParams.enabled);
    plainEnrich(analyzer);
  };
  // Hold the first run at its cache lookup so the second call lands mid-run.
  let release;
  const held = new Promise((r) => {
    release = r;
  });
  let lookups = 0;
  RealOsmCache.getForBBox = async () => {
    if (lookups++ === 0) await held;
    return { elements: [] };
  };
  const tracks = [fakeTrack('A')];
  Object.assign(RealAppState, {
    viewMode: 'collective',
    collectiveManager: { getActiveTracks: () => tracks },
  });
  GSRUI.refreshOsmControls = () => {};
  GSRUI.rerenderMap = () => {};

  const first = GSRUI.enrichTrack(true);
  els.gpsSnapToRoads.checked = true; // user ticks "Snap to Roads" mid-run
  await GSRUI.enrichTrack(false); // returns at once: a run is in progress
  assert.deepStrictEqual(calls, [], 'no second run started alongside');

  release();
  await first;
  for (let i = 0; i < 20 && calls.length < 2; i++) {
    await new Promise((r) => setImmediate(r));
  }

  assert.deepStrictEqual(calls, ['A', 'A'], 'exactly one re-run');
  assert.deepStrictEqual(
    snapSeen,
    [false, true],
    're-run used the new setting',
  );
  assert.strictEqual(GSRUI._enrichRerunQueued, false);
  assert.strictEqual(GSRUI._enriching, false);
});

test('enrichTrack: in-memory OSM JSON is reused only while it covers the current radius', async () => {
  installDom();
  const calls = installOsmStubs();
  // bbox grows with the buffer, like the real calculateBBox
  RealOSMEnricher.calculateBBox = (_raw, bufferM) => ({
    minLat: 0,
    minLon: 0,
    maxLat: bufferM / 1e4,
    maxLon: bufferM / 1e4,
  });
  let lookups = 0;
  const wider = { elements: ['wider'] };
  RealOsmCache.getForBBox = async () => {
    lookups++;
    return wider;
  };
  const narrow = { elements: ['narrow'] };
  const track = fakeTrack('A');
  // Old coverage predates the 150 m distance cap.
  track.analyzer.osmJson = narrow;
  track.analyzer.osmJsonBBox = RealOSMEnricher.calculateBBox(null, 100);
  const tracks = [track];
  const prevSliders = RealAppState.sliders;
  const sliders = {
    gpsSnapRadius: makeEl({ value: '25' }),
  };
  Object.assign(RealAppState, {
    viewMode: 'collective',
    sliders,
    collectiveManager: { getActiveTracks: () => tracks },
  });
  GSRUI.refreshOsmControls = () => {};
  GSRUI.rerenderMap = () => {};

  // Old coverage is too narrow and must be fetched again.
  await GSRUI.enrichTrack(false);
  assert.strictEqual(lookups, 1);
  assert.strictEqual(track.analyzer.osmJson, wider);

  // Raising the snap radius widens the required coverage again.
  sliders.gpsSnapRadius.value = '60';
  await GSRUI.enrichTrack(false);
  assert.strictEqual(lookups, 2, 'went back to the cache for wider coverage');
  assert.strictEqual(track.analyzer.osmJson, wider);
  assert.deepStrictEqual(
    track.analyzer.osmJsonBBox,
    RealOSMEnricher.calculateBBox(null, 260),
  );
  assert.deepStrictEqual(calls, ['A', 'A']);
  RealAppState.sliders = prevSliders;
});

test('enrichTrack: an unexpected error leaves a full red bar with the reason', async () => {
  const els = installDom();
  installOsmStubs();
  const { GSRNotices } = require('../../src/core/notices.mjs');
  const { report } = GSRNotices;
  const { rerenderMap } = GSRUI;
  GSRNotices.report = () => {};
  Object.assign(RealAppState, {
    viewMode: 'collective',
    collectiveManager: { getActiveTracks: () => [fakeTrack('A')] },
  });
  GSRUI.refreshOsmControls = () => {};
  GSRUI.rerenderMap = () => {
    throw new Error('simulated redraw failure');
  };
  try {
    await GSRUI.enrichTrack();
  } finally {
    GSRNotices.report = report;
    GSRUI.rerenderMap = rerenderMap;
  }
  assert.strictEqual(els.osmProgressBar.style.width, '100%');
  assert.strictEqual(els.osmProgressBar.style.backgroundColor, 'var(--danger)');
  assert.match(els.osmStatusMessage.innerText, /simulated redraw failure/);
});

test('enrichTrack: the bar ends red when every walk failed, and green when some worked', async () => {
  const barAfter = async (names, failFor) => {
    const els = installDom();
    installOsmStubs({ failFor: new Set(failFor) });
    const tracks = names.map(fakeTrack);
    Object.assign(RealAppState, {
      viewMode: 'collective',
      collectiveManager: { getActiveTracks: () => tracks },
    });
    GSRUI.refreshOsmControls = () => {};
    GSRUI.rerenderMap = () => {};
    await GSRUI.enrichTrack(true);
    return [
      els.osmProgressBar.style.backgroundColor,
      els.osmStatusMessage.innerText,
    ];
  };
  const [allFailed, why] = await barAfter(['A', 'B'], ['A', 'B']);
  assert.strictEqual(allFailed, 'var(--danger)');
  assert.match(why, /0\/2 walks · 2 failed/);
  const [someFailed] = await barAfter(['A', 'B'], ['B']);
  assert.notStrictEqual(someFailed, 'var(--danger)');
  const [noneFailed] = await barAfter(['A', 'B'], []);
  assert.notStrictEqual(noneFailed, 'var(--danger)');
});

test('the bar of a new retrieval is not hidden by the timer of the last one', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { style } = installDom().osmStatusContainer;
  GSRUI.setSpatialProgress(true, 'Done', 100);
  GSRUI.scheduleSpatialProgressHide(3000);
  t.mock.timers.tick(2000);
  GSRUI.setSpatialProgress(true, 'Starting again', 5);
  t.mock.timers.tick(5000);
  assert.strictEqual(style.display, 'block', 'still working');

  GSRUI.scheduleSpatialProgressHide(3000);
  t.mock.timers.tick(3000);
  assert.strictEqual(style.display, 'none', 'its own timer hides it');
});

test('sampleNdviTrack: when every walk fails the bar is red and gives the reason', async () => {
  const { NDVISampler } = require('../../src/osm/ndvi_sampler.mjs');
  const real = NDVISampler.sampleTracks;
  const barAfter = async (result) => {
    const els = installDom();
    Object.assign(RealAppState, {
      viewMode: 'collective',
      collectiveManager: { getActiveTracks: () => ['A', 'B'].map(fakeTrack) },
    });
    GSRUI.refreshOsmControls = () => {};
    GSRUI.rerenderMap = () => {};
    NDVISampler.sampleTracks = async () => ({ totalCount: 2, ...result });
    await GSRUI.sampleNdviTrack(true);
    return [
      els.osmProgressBar.style.backgroundColor,
      els.osmStatusMessage.innerText,
    ];
  };
  const failedTracks = [{ error: 'The satellite service refused the key' }];
  try {
    const [red, why] = await barAfter({
      enrichedCount: 0,
      failedCount: 2,
      failedTracks,
    });
    assert.strictEqual(red, 'var(--danger)');
    assert.match(why, /0\/2 walks · 2 failed · The satellite service refused/);
    const [notRed] = await barAfter({
      enrichedCount: 1,
      failedCount: 1,
      failedTracks,
    });
    assert.notStrictEqual(notRed, 'var(--danger)');
  } finally {
    NDVISampler.sampleTracks = real;
  }
});

test('enrichTrack: walks remember the whole area that was fetched, not just their own', async () => {
  installDom();
  installOsmStubs();
  const fetched = { minLat: -1, minLon: -1, maxLat: 1, maxLon: 1 };
  RealOsmCache.getForBBox = async () => null;
  RealOsmCache.planFetch = async () => ({ fetchBBox: fetched, mergeIds: [] });
  const tracks = ['A', 'B'].map(fakeTrack);
  Object.assign(RealAppState, {
    viewMode: 'collective',
    collectiveManager: { getActiveTracks: () => tracks },
  });
  GSRUI.refreshOsmControls = () => {};
  GSRUI.rerenderMap = () => {};
  await GSRUI.enrichTrack(true);
  // A later, wider look around the walk is answered from this without asking
  // the service again.
  for (const t of tracks)
    assert.deepStrictEqual(t.analyzer.osmJsonBBox, fetched);
});
