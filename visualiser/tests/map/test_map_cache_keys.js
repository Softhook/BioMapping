/**
 * The map keeps two saved results so a slider drag doesn't redo slow work:
 *   - the drawn GPS path (_getOrBuildDrawPoints, map/manager/process.mjs),
 *     reused while its key (the GPS settings + analyzer._pathKey) is unchanged;
 *   - the Arousal Places (_renderArousalPlacesFor,
 *     map/manager/arousal_places.mjs), reused while a fingerprint of their
 *     inputs is unchanged.
 * If a key leaves out something the result depends on, changing that thing
 * leaves the old path or places on the map, with no error anywhere. So each
 * test here changes one input after a first draw, then checks the map's
 * answer is the same as a fresh map's answer for the new state. It also
 * checks the change really does change the answer, so no test can pass by
 * changing nothing.
 *
 * Runs on the demo walk (in git, so everywhere).
 *
 * Run: node --test tests/map/test_map_cache_keys.js
 */

const assert = require('node:assert');
const test = require('node:test');
const { readDemoWalk } = require('../support/local_track.js');

global.window = global;
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
const { GpsPipeline } = require('../../src/gps/gps_pipeline.mjs');
const { GSRMapProcess } = require('../../src/map/manager/process.mjs');
const {
  GSRMapArousalPlaces,
} = require('../../src/map/manager/arousal_places.mjs');
const { AppState } = require('../../src/core/app_state.mjs');
const { OSMEnricher } = require('../../src/osm/osm_enrichment.mjs');

const GPS = GSR_CONST.GPS_DEFAULT;
const GSR = GSR_CONST.GSR_DEFAULT;
const DEMO = readDemoWalk();

/** A loaded, analysed demo walk. */
function demoWalk(gsr = GSR) {
  const a = new GSRAnalyzer();
  a.parseCSV(DEMO);
  a.analyze(JSON.parse(JSON.stringify(gsr)), 0);
  return a;
}

/** A road-snap result: every positioned row pulled `dLat` north, weight `alpha`. */
function snapAll(a, dLat, alpha) {
  return a.raw.map((r) =>
    Number.isFinite(r.lat) && Number.isFinite(r.lon) && r.hasGps
      ? {
          lat: r.lat + alpha * dLat,
          lon: r.lon,
          roadLat: r.lat + dLat,
          roadLon: r.lon,
          alpha,
        }
      : { lat: NaN, lon: NaN },
  );
}

/**
 * Draw with `setup` applied, apply `change`, draw again on the SAME map, and
 * compare with a fresh map that only ever saw the end state.
 * Each step gets (analyzer, gpsParams) and returns new gpsParams or nothing.
 * `summary` turns a result into a JSON string.
 */
function checkNotStale({ setup = () => {}, change, render, summary }) {
  const run = (steps) => {
    const a = demoWalk();
    let p = { ...GPS };
    for (const step of steps) p = step(a, p) || p;
    return { a, p };
  };

  // The same map, before and after the change.
  const s = run([setup]);
  const ctx = {};
  const before = summary(render(ctx, s.a, s.p));
  const p2 = change(s.a, s.p) || s.p;
  const after = summary(render(ctx, s.a, p2));

  // A fresh map that only sees the end state.
  const f = run([setup, change]);
  const fresh = summary(render({}, f.a, f.p));

  assert.notStrictEqual(
    fresh,
    before,
    'the change alters the answer (else this test checks nothing)',
  );
  if (after !== fresh) {
    const a = JSON.parse(after);
    const f = JSON.parse(fresh);
    const i = f.findIndex((x, k) => JSON.stringify(x) !== JSON.stringify(a[k]));
    assert.fail(
      `the map still shows the old answer: ${a.length} vs ${f.length} items, ` +
        `first difference at item ${i}: ${JSON.stringify(a[i])} vs ${JSON.stringify(f[i])}`,
    );
  }
}

// ── The drawn GPS path ───────────────────────────────────────────────────

/** One map (kept in ctx across calls), drawing walk `a` with GPS settings `p`. */
function drawPath(ctx, a, p) {
  if (!ctx.mm) {
    ctx.mm = Object.create(GSRMapProcess.prototype);
    ctx.mm._gpsCache = new Map();
  }
  return ctx.mm._getOrBuildDrawPoints('walk', a, p);
}
const pathSummary = (r) =>
  JSON.stringify(r.drawPoints.map((d) => [d.lat, d.lon, d.origIdx]));
const checkPath = (cfg) =>
  checkNotStale({ ...cfg, render: drawPath, summary: pathSummary });

test('drawn path: changing Max HDOP redraws it', () => {
  checkPath({ change: (_a, p) => ({ ...p, maxHdop: 1.2 }) });
});

test('drawn path: changing Max Speed redraws it', () => {
  checkPath({ change: (_a, p) => ({ ...p, maxSpeed: 1.0 }) });
});

test('drawn path: changing the line simplification (RDP) redraws it', () => {
  checkPath({ change: (_a, p) => ({ ...p, rdpTolerance: 5 }) });
});

test('drawn path: turning Downsample on redraws it', () => {
  checkPath({ change: (_a, p) => ({ ...p, downsample: true }) });
});

test('drawn path: snapping to roads redraws it', () => {
  checkPath({
    change: (a) => {
      a.snappedGps = snapAll(a, 0.0001, 0.8);
    },
  });
});

test('drawn path: re-snapping onto a different road with the same snap weights redraws it', () => {
  // E.g. a second snap run, with new OSM data, picks the road on the other
  // side: every row moves, but each row's pull (alpha) is the same.
  checkPath({
    setup: (a) => {
      a.snappedGps = snapAll(a, 0.0001, 0.8);
    },
    change: (a) => {
      a.snappedGps = snapAll(a, -0.0001, 0.8);
    },
  });
});

test('drawn path: turning road snapping off redraws it', () => {
  checkPath({
    setup: (a) => {
      a.snappedGps = snapAll(a, 0.0001, 0.8);
    },
    change: (a) => {
      a.snappedGps = null;
    },
  });
});

// ── Arousal Places ───────────────────────────────────────────────────────

/** The active peaks, as manager/peaks.mjs hands them to the places layer. */
function activePeaks(a, trackId) {
  const out = [];
  for (const peak of a.peaks) {
    if (peak.excluded) continue;
    const c = a.placeOf(peak.index);
    if (!c) continue;
    out.push({
      lat: c.lat,
      lon: c.lon,
      amplitude: peak.amplitude,
      trackId,
      time: peak.time - (a.responseDelay || 0),
    });
  }
  return out;
}

/** One map (kept in ctx), working out the Arousal Places for walk `a`. */
function places(ctx, a, p) {
  if (!ctx.mm) {
    ctx.mm = Object.create(GSRMapArousalPlaces.prototype);
    ctx.mm._renderArousalPlaces = (pl) => {
      ctx.drawn = pl;
    };
  }
  // The map draws the path first, so the walk's path follows these settings.
  GpsPipeline.ensureFilteredGps(a, p);
  // A change made after a pause, not one frame of a slider drag (a drag
  // reuses the last places on purpose and catches up when it stops).
  ctx.mm._arousalLastRenderTs = 0;
  ctx.drawn = null;
  ctx.mm._renderArousalPlacesFor(
    activePeaks(a, 'walk'),
    [ctx.mm._placesTrack('walk', a)],
    { activeTrackCount: 1 },
  );
  return ctx.drawn || [];
}
const placesSummary = (pl) =>
  JSON.stringify(
    pl.map((x) => ({
      lat: x.lat,
      lon: x.lon,
      members: x.memberCount,
      rate: x.rate,
      dwell: x.dwellSeconds,
      osm: x.osm,
    })),
  );
const checkPlaces = (cfg) =>
  checkNotStale({ ...cfg, render: places, summary: placesSummary });

test.before(() => {
  AppState.sliders = {}; // place sliders at their defaults
});

test('Arousal Places: changing a GSR setting (new peaks and phasic) re-works them out', () => {
  checkPlaces({
    change: (a) => {
      a.analyze({ ...JSON.parse(JSON.stringify(GSR)), peakThreshold: 0.2 }, 0);
    },
  });
});

test('Arousal Places: changing a GPS setting re-works them out', () => {
  checkPlaces({ change: (_a, p) => ({ ...p, maxSpeed: 1.0 }) });
});

test('Arousal Places: changing the Response delay re-works them out', () => {
  checkPlaces({
    change: (a) => {
      a.setResponseDelay(4);
    },
  });
});

test('Arousal Places: the phasic signal changing while the peaks stay put re-works them out', () => {
  // Each place's score is the phasic energy while there, so a change that
  // leaves every peak where it was still changes the scores. (analyze()
  // refills phasic in place, so the check must read the values.)
  checkPlaces({
    change: (a) => {
      for (const d of a.phasic) d.val *= 2;
    },
  });
});

/**
 * A small made-up OSM map around the walk: one road along its middle and a
 * park centred on it, `parkSize` (0-1) of the walk's width across.
 */
function osmAround(a, parkSize) {
  const fixes = a.raw.filter(
    (r) => r.hasGps && Number.isFinite(r.lat) && Number.isFinite(r.lon),
  );
  const lats = fixes.map((r) => r.lat);
  const lons = fixes.map((r) => r.lon);
  const [lat0, lat1] = [Math.min(...lats), Math.max(...lats)];
  const [lon0, lon1] = [Math.min(...lons), Math.max(...lons)];
  const midLat = (lat0 + lat1) / 2;
  const midLon = (lon0 + lon1) / 2;
  const hLat = ((lat1 - lat0) / 2) * parkSize;
  const hLon = ((lon1 - lon0) / 2) * parkSize;
  const node = (id, lat, lon) => ({ type: 'node', id, lat, lon });
  return {
    elements: [
      node(1, midLat, lon0 - 0.001),
      node(2, midLat, lon1 + 0.001),
      { type: 'way', id: 10, nodes: [1, 2], tags: { highway: 'residential' } },
      node(3, midLat - hLat, midLon - hLon),
      node(4, midLat - hLat, midLon + hLon),
      node(5, midLat + hLat, midLon + hLon),
      node(6, midLat + hLat, midLon - hLon),
      {
        type: 'way',
        id: 11,
        nodes: [3, 4, 5, 6, 3],
        tags: { leisure: 'park' },
      },
    ],
  };
}
const enrich = (a, parkSize) =>
  OSMEnricher.enrichTrack(a, osmAround(a, parkSize), 50);

test('Arousal Places: adding OSM data re-works them out (each place shows its road and green space)', () => {
  checkPlaces({ change: (a) => enrich(a, 0.3) });
});

test('Arousal Places: enriching again with new green-space data (same roads) re-works them out', () => {
  // E.g. fresher OSM data with a bigger park: the roads are unchanged, the
  // green-space numbers in each place's details are not.
  checkPlaces({
    setup: (a) => enrich(a, 0.3),
    change: (a) => enrich(a, 0.9),
  });
});
