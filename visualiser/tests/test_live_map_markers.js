/**
 * Live view follow-map peak / hotspot markers.
 *
 * The live map draws stress-peak dots and memorable-event hotspot stars with
 * the SAME shared icons the main visualiser's 2D map uses
 * (GSRMapMarkers in src/map/map_markers.mjs), reconciled incrementally as the
 * live analyser's trailing window slides. These tests pin that contract:
 *
 *   1. peaks -> small peak-dot markers, hotspots -> hotspot-star markers,
 *      both actually on the Leaflet map;
 *   2. re-rendering is idempotent (no duplicate markers, no flicker);
 *   3. the showPeaks / showHotspots toggles add/remove their own layer only;
 *   4. resetSession clears every marker.
 *
 * Uses tests/support/boot_live.js's Leaflet mock (extended with L.marker /
 * L.divIcon so the real GSRMapMarkers icon builders run against it).
 */

const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { bootLive } = require('./support/boot_live.js');

const run = (expr) => vm.runInThisContext(expr);

// A flat baseline then one sharp SCR (rise at ~t6s, slow decay) — one
// detected peak, and HOTSPOT_PERCENTILE's "at least 1" makes it memorable.
function feedScr() {
  run(`
    for (let i = 0; i < 140; i++) {
      const t = i * 0.3;
      let us = 5;
      const d = t - 6;
      if (d > 0) us += 1.2 * Math.exp(-d / 4) * (1 - Math.exp(-d / 0.6));
      LiveState.addPacket({ valid: true, lat: 51.5 + i * 1e-5, lon: -0.12 + i * 1e-5,
        gsrRaw: us * 1000, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: t });
    }
  `);
}

test('the live map draws peak dots and hotspot stars from the shared GSRMapMarkers definitions', async () => {
  await bootLive();
  run('showMap()');
  feedScr();

  assert.ok(run('liveAnalyzer.peaks.length') > 0, 'the SCR produced a peak');
  assert.ok(
    run('liveAnalyzer.memorableEvents.length') > 0,
    'the SCR was curated as a hotspot',
  );
  assert.ok(run('liveMapPeakMarkers.size') > 0, 'peak markers rendered');
  assert.ok(run('liveMapHotspotMarkers.size') > 0, 'hotspot markers rendered');

  assert.ok(
    run(
      'const d = liveMapPeakMarkers.values().next().value; d instanceof L.CircleMarker && d.options.onTop === true',
    ),
    'peak markers are the shared canvas peak dot',
  );
  const hotspotIcon = run(
    'liveMapHotspotMarkers.values().next().value.options.icon.options.html',
  );
  assert.match(
    hotspotIcon,
    /hotspot-star/,
    'hotspot markers use the shared hotspot-star icon',
  );

  // Every marker is actually on the Leaflet map.
  const onMap = run(
    `liveMap._layers.filter(l => l.options && (l.options.icon || l.options.onTop)).length`,
  );
  assert.strictEqual(
    onMap,
    run('liveMapPeakMarkers.size + liveMapHotspotMarkers.size'),
    'each rendered marker is a layer on the map',
  );
});

test('live map markers are reconciled incrementally — repeated renders add no duplicates', async () => {
  await bootLive();
  run('showMap()');
  feedScr();

  const before = run('liveMapPeakMarkers.size + liveMapHotspotMarkers.size');
  assert.ok(before > 0);
  run(
    'renderLiveMapMarkers(); renderLiveMapMarkers(); renderLiveMapMarkers();',
  );
  assert.strictEqual(
    run('liveMapPeakMarkers.size + liveMapHotspotMarkers.size'),
    before,
    'no duplicate markers across renders',
  );
});

test('toggling showPeaks off removes only the peak markers; hotspots stay', async () => {
  await bootLive();
  run('showMap()');
  feedScr();
  assert.ok(run('liveMapPeakMarkers.size') > 0);

  run('liveGsrView.showPeaks = false; renderLiveMapMarkers();');
  assert.strictEqual(run('liveMapPeakMarkers.size'), 0, 'peak markers removed');
  assert.ok(run('liveMapHotspotMarkers.size') > 0, 'hotspot markers stay');

  run('liveGsrView.showHotspots = false; renderLiveMapMarkers();');
  assert.strictEqual(
    run('liveMapHotspotMarkers.size'),
    0,
    'hotspot markers removed too',
  );
});

test('resetSession clears every live map marker', async () => {
  await bootLive();
  run('showMap()');
  feedScr();
  assert.ok(run('liveMapPeakMarkers.size + liveMapHotspotMarkers.size') > 0);

  run('resetSession()');
  assert.strictEqual(run('liveMapPeakMarkers.size'), 0);
  assert.strictEqual(run('liveMapHotspotMarkers.size'), 0);
});

test('a single NaN gsrRaw packet does not poison live map segment colors for later packets', async () => {
  await bootLive();
  run('showMap()');
  run(`
    liveGsrView.graphView = 'signal';
    updateLiveMap({ valid: true, lat: 51.5, lon: -0.12, gsrRaw: 1000, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 0 });
    updateLiveMap({ valid: true, lat: 51.5001, lon: -0.12, gsrRaw: NaN, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 1 });
    updateLiveMap({ valid: true, lat: 51.5002, lon: -0.12, gsrRaw: 3000, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 2 });
    updateLiveMap({ valid: true, lat: 51.5003, lon: -0.12, gsrRaw: 2000, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 3 });
  `);
  const colors = run(
    'liveMap._layers.filter(l => l.constructor?.name === "Polyline").map(l => l.options.color)',
  );
  assert.strictEqual(
    colors.length,
    2,
    'two valid segments drawn (3000 and 2000)',
  );
  for (const c of colors) {
    assert.ok(
      !c.includes('NaN'),
      `segment color must not contain NaN, got ${c}`,
    );
  }
  assert.notStrictEqual(
    colors[0],
    colors[1],
    'mid-range 2000 segment must differ from max 3000 segment (scale stayed calibrated)',
  );
  // Recolouring all segments after a NaN packet also keeps every color valid.
  run('recolorAllTrackSegments()');
  const recolored = run(
    'liveMap._layers.filter(l => l.constructor?.name === "Polyline").map(l => l.options.color)',
  );
  for (const c of recolored) {
    assert.ok(
      !c.includes('NaN'),
      `recolored segment must not contain NaN, got ${c}`,
    );
  }
});

test('flushSettledSegments and recolorAllTrackSegments skip NaN tonic/phasic/signal values without poisoning colors', async () => {
  await bootLive();
  run('showMap()');
  run(`
    liveGsrView.graphView = 'tonic';
    // Feed baseline then a NaN packet, plus later packets so the NaN one settles.
    updateLiveMap({ valid: true, lat: 51.5, lon: -0.12, gsrRaw: 1000, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 0 });
    const p1 = { valid: true, lat: 51.5001, lon: -0.12, gsrRaw: 2000, tonic: 2.0, phasic: 0.1, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 1 };
    const pNaN = { valid: true, lat: 51.5002, lon: -0.12, gsrRaw: NaN, tonic: NaN, phasic: NaN, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 2 };
    const p2 = { valid: true, lat: 51.5003, lon: -0.12, gsrRaw: 3000, tonic: 3.0, phasic: 0.5, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 3 };
    const pLater = { valid: true, lat: 51.5004, lon: -0.12, gsrRaw: 3100, tonic: 3.1, phasic: 0.2, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 40 };
    LiveState.packets.push(p1, pNaN, p2, pLater);
    updateLiveMap(p1);
    updateLiveMap(pNaN);
    updateLiveMap(p2);
    updateLiveMap(pLater);
    flushSettledSegments();
  `);
  const tonicColors = run(
    'liveMap._layers.filter(l => l.constructor?.name === "Polyline").map(l => l.options.color)',
  );
  assert.strictEqual(
    tonicColors.length,
    2,
    'NaN tonic segment dropped during flushSettledSegments; 2 settled valid segments drawn (pLater is still settling)',
  );
  for (const c of tonicColors) {
    assert.ok(!c.includes('NaN'), `tonic color must not contain NaN: ${c}`);
  }
  run('recolorAllTrackSegments()');
  run("liveGsrView.graphView = 'phasic'; recolorAllTrackSegments();");
  run("liveGsrView.graphView = 'signal'; recolorAllTrackSegments();");
  const afterRecolor = run(
    'liveMap._layers.filter(l => l.constructor?.name === "Polyline").map(l => l.options.color)',
  );
  for (const c of afterRecolor) {
    assert.ok(!c.includes('NaN'), `recolored color must not contain NaN: ${c}`);
  }
});

test('updateLiveMap ignores null and Infinity coordinates', async () => {
  await bootLive();
  run('showMap()');
  const setViewBefore = run('liveMap.calls.setView.length');
  run(`
    updateLiveMap({ valid: true, lat: null, lon: -0.12, gsrRaw: 1000, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 0 });
    updateLiveMap({ valid: true, lat: Infinity, lon: -0.12, gsrRaw: 1000, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 1 });
    updateLiveMap({ valid: true, lat: 51.5, lon: -Infinity, gsrRaw: 1000, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: 2 });
  `);
  assert.strictEqual(run('liveMap.calls.setView.length'), setViewBefore);
  assert.strictEqual(
    run(
      'liveMap._layers.filter(l => l.constructor?.name === "Polyline").length',
    ),
    0,
  );
});
