/**
 * The live map: when it is shown, where it goes, and how the walk is drawn on
 * it (which fixes count, gaps, colours).
 *
 * Run: node --test tests/live/test_live_map.js
 */

const assert = require('node:assert');
const test = require('node:test');
const { bootLive } = require('../support/boot_live.js');
const {
  buildPacket,
  makeFakeBle,
  run,
  runJSON,
  stopLoopAfter,
} = require('../support/live_helpers.js');

// updateLiveMap() — GPS quality gating. LIVE_MAX_HDOP is the saved-walk
// default (GSR_CONST.GPS_DEFAULT.maxHdop, 3.0); the firmware applies no HDOP
// gate, so this filters purely at display time. fixType 1 (no fix) is
// rejected; a gap breaks the drawn trail without stopping tracking.

const FIX = (over = {}) =>
  JSON.stringify({
    valid: true,
    lat: 51.5074,
    lon: -0.1278,
    gsrRaw: 1000,
    hdop: 1.0,
    pdop: 1.5,
    fixType: 3,
    sats: 9,
    gap: false,
    ...over,
  });

const segLatLngs = (context) =>
  runJSON(
    context,
    'liveMap._layers.filter(l => l.latlngs).map(l => l.latlngs)',
  );

// Map visibility toggle — manual, not GPS-driven (see live.html's showMap/
// hideMap/setMapVisible comments for why).

test('toggleMapBtn: shows the map panel, initializes liveMap, and enables Cache Map — all with no BLE connection', async () => {
  const { window, context } = await bootLive();
  assert.ok(window.document.getElementById('app').classList.contains('no-map'));
  assert.strictEqual(
    window.document.getElementById('cacheMapBtn').disabled,
    true,
  );

  window.document.getElementById('toggleMapBtn').click();

  assert.ok(
    !window.document.getElementById('app').classList.contains('no-map'),
  );
  assert.strictEqual(
    window.document.getElementById('cacheMapBtn').disabled,
    false,
  );
  assert.strictEqual(
    window.document.getElementById('toggleMapBtn').textContent,
    'Hide Map',
  );
  assert.ok(
    run(context, 'liveMap') !== null,
    'liveMap should be constructed once shown',
  );
});

test('toggleMapBtn: hides the map again on a second click, without destroying the underlying liveMap instance', async () => {
  const { window, context } = await bootLive();
  window.document.getElementById('toggleMapBtn').click();
  window.document.getElementById('toggleMapBtn').click();

  assert.ok(window.document.getElementById('app').classList.contains('no-map'));
  assert.strictEqual(
    window.document.getElementById('toggleMapBtn').textContent,
    'Show Map',
  );
  assert.ok(
    run(context, 'liveMap') !== null,
    'hiding is a CSS toggle, not a teardown',
  );
});

// Mobile map-first default (isCompactLiveLayout()) — the map is shown
// immediately on a compact/coarse-pointer device, instead of the desktop
// default of starting on the fullscreen graph and requiring a manual
// "Show Map" tap.

test('mount(): desktop (the default matchMedia stub) keeps the graph-first default — map stays hidden until toggled', async () => {
  const { window, context } = await bootLive();
  assert.ok(
    window.document.getElementById('app').classList.contains('no-map'),
    'graph fullscreen by default',
  );
  assert.strictEqual(
    run(context, 'liveMap'),
    null,
    'map not constructed until shown',
  );
});

test('mount(): a compact/coarse-pointer boot defaults to the map shown, not the graph', async () => {
  const { window, context } = await bootLive({ compact: true });
  assert.ok(
    !window.document.getElementById('app').classList.contains('no-map'),
    'map visible by default on mobile',
  );
  assert.ok(
    run(context, 'liveMap') !== null,
    'the map is constructed immediately, not lazily on a user tap',
  );
  assert.strictEqual(
    window.document.getElementById('toggleMapBtn').textContent,
    'Hide Map',
  );
});

test('mount(): Phasic is drawn under the signal on desktop, but stays off on the compact (mobile) layout', async () => {
  await bootLive();
  assert.strictEqual(
    run(null, 'liveGsrView.showPhasic'),
    true,
    'desktop draws phasic under the signal',
  );
  await bootLive({ compact: true });
  assert.strictEqual(
    run(null, 'liveGsrView.showPhasic'),
    false,
    'mobile graph is too small for the phasic overlay',
  );
});

// window resize -> liveMap.invalidateSize(). Pre-existing gap: a bare
// window resize never told Leaflet to re-measure (only activate()/
// onDisplayModeChange() did), so the map could render at a stale size after
// a phone rotation or a desktop resize crossing the mobile breakpoint.

test("a window resize invalidates the live map's size (not just activate()/onDisplayModeChange())", async () => {
  const { window, context } = await bootLive();
  run(context, 'showMap()');
  const before = run(context, 'liveMap.calls.invalidateSize');

  window.dispatchEvent(new window.Event('resize'));

  assert.strictEqual(run(context, 'liveMap.calls.invalidateSize'), before + 1);
});

test('an orientationchange event invalidates the live map size immediately and on delayed passes', async () => {
  const { window, context } = await bootLive();
  run(context, 'showMap()');
  const before = run(context, 'liveMap.calls.invalidateSize');

  window.dispatchEvent(new window.Event('orientationchange'));
  assert.ok(
    run(context, 'liveMap.calls.invalidateSize') >= before + 1,
    'synchronous invalidation on orientationchange',
  );

  await new Promise((r) => setTimeout(r, 350));
  assert.ok(
    run(context, 'liveMap.calls.invalidateSize') >= before + 3,
    'delayed invalidation passes run after WebKit orientation transition',
  );
});

test('a screen.orientation change event invalidates the live map size', async () => {
  const { window, context } = await bootLive();
  run(context, 'showMap()');
  const before = run(context, 'liveMap.calls.invalidateSize');

  window.screen.orientation.dispatchEvent(new window.Event('change'));
  assert.ok(
    run(context, 'liveMap.calls.invalidateSize') >= before + 1,
    'invalidation on screen.orientation change',
  );
});

// goToLatLon() / the manual location picker — this is what makes pre-trip
// caching possible without any GPS fix at all (device or browser).

test('goToLatLon: rejects out-of-range/non-numeric input without showing or moving the map', async () => {
  const { window, context } = await bootLive();
  let alerted = null;
  window.GSRNotices.warn = (msg) => {
    alerted = msg;
  };

  run(context, 'goToLatLon(NaN, 10, 15)');
  assert.ok(
    alerted,
    'NaN latitude should warn instead of silently doing nothing',
  );
  assert.ok(window.document.getElementById('app').classList.contains('no-map'));

  alerted = null;
  run(context, 'goToLatLon(999, 10, 15)'); // out of [-90, 90]
  assert.ok(alerted);
  assert.ok(window.document.getElementById('app').classList.contains('no-map'));
});

test('goToLatLon: valid coordinates show the map (if hidden) and pan/zoom it there', async () => {
  const { window, context } = await bootLive();
  assert.ok(window.document.getElementById('app').classList.contains('no-map'));

  run(context, 'goToLatLon(48.8566, 2.3522, 15)');

  assert.ok(
    !window.document.getElementById('app').classList.contains('no-map'),
  );
  const center = run(context, 'liveMap.getCenter()');
  assert.strictEqual(center.lat, 48.8566);
  assert.strictEqual(center.lng, 2.3522);
  assert.strictEqual(run(context, 'liveMap.getZoom()'), 15);
});

test('goToLatLon: reused on an already-visible map just re-pans it, without re-initializing liveMap', async () => {
  const { window, context } = await bootLive();
  window.document.getElementById('toggleMapBtn').click();
  const firstMap = run(context, 'liveMap');

  run(context, 'goToLatLon(10, 20, 12)');

  assert.strictEqual(
    run(context, 'liveMap'),
    firstMap,
    'goToLatLon should not create a second map instance',
  );
  assert.strictEqual(run(context, 'liveMap.getZoom()'), 12);
});

// Live-tracking zoom level and delayed phasic recoloring of the track.

test('updateLiveMap: the first GPS fix zooms to LIVE_ZOOM (18), replacing the old fixed 17', async () => {
  const { context } = await bootLive();
  run(context, 'showMap()');
  run(
    context,
    'updateLiveMap({ valid: true, lat: 51.5, lon: -0.12, gsrRaw: 1000, hdop: 1.0, fixType: 3, sats: 8, gap: false })',
  );

  assert.strictEqual(run(context, 'LIVE_ZOOM'), 18);
  assert.strictEqual(run(context, 'liveMap.getZoom()'), 18);
});

test('flushSettledSegments: holds a segment back until its packet is BOTH metric-annotated AND old enough, then draws it once with the settled colour', async () => {
  const { context } = await bootLive();
  // The active metric defaults to 'signal' (raw, no settling needed at all)
  // — switch to 'phasic' so flushSettledSegments() actually queues/settles.
  run(context, "liveGsrView.graphView = 'phasic';");
  run(context, 'showMap();');
  run(
    context,
    `
    LiveState.packets = [{ timestamp: 0 }];
    const __pktA = { timestamp: 0 }; // no .phasic yet
    pendingSegments.push({ prevLatLng: [0, 0], latlng: [1, 1], pkt: __pktA });
  `,
  );

  // Recent (delta < LIVE_SETTLE_TAIL_S) and no phasic yet — held back.
  run(
    context,
    'LiveState.packets = [{ timestamp: 0 }, { timestamp: 3 }]; flushSettledSegments();',
  );
  assert.strictEqual(run(context, 'pendingSegments.length'), 1);
  assert.strictEqual(
    run(context, 'liveMap._layers.filter(l => l.latlngs).length'),
    0,
    'nothing drawn yet',
  );

  // Old enough (delta 20 >= 8), still no phasic — held back (the
  // availability check isn't skipped once time alone would allow it through).
  run(
    context,
    'LiveState.packets = [{ timestamp: 0 }, { timestamp: 20 }]; flushSettledSegments();',
  );
  assert.strictEqual(run(context, 'pendingSegments.length'), 1);
  assert.strictEqual(
    run(context, 'liveMap._layers.filter(l => l.latlngs).length'),
    0,
  );

  // Phasic available but too recent (delta 3 < 8) — still held back.
  run(
    context,
    '__pktA.phasic = 42; LiveState.packets = [{ timestamp: 0 }, { timestamp: 3 }]; flushSettledSegments();',
  );
  assert.strictEqual(run(context, 'pendingSegments.length'), 1);

  // Phasic available AND old enough — drawn exactly once, queue drained.
  run(
    context,
    'LiveState.packets = [{ timestamp: 0 }, { timestamp: 20 }]; flushSettledSegments();',
  );
  assert.strictEqual(run(context, 'pendingSegments.length'), 0);
  assert.strictEqual(run(context, 'phasicMax'), 42);
  const segs = runJSON(
    context,
    'liveMap._layers.filter(l => l.latlngs).map(l => l.latlngs)',
  );
  assert.deepStrictEqual(segs, [
    [
      [0, 0],
      [1, 1],
    ],
  ]);
  // getColorForValue(42, 0, 42): ratio 1.0 -> hue 0 -> red end of the scale.
  assert.strictEqual(
    run(context, 'liveMap._layers.find(l => l.latlngs).options.color'),
    'hsl(0, 90%, 50%)',
  );
});

test("resetSession: clears pendingSegments, allTrackSegments and phasicMax, so a stale entry from a prior session (whose pkt.phasic will never be set again) can never wedge the next session's flush queue", async () => {
  const { context } = await bootLive();
  run(
    context,
    `
    pendingSegments.push({ prevLatLng: [0, 0], latlng: [1, 1], pkt: { timestamp: 0 } });
    allTrackSegments.push({ pkt: { timestamp: 0 }, line: L.polyline([[0, 0], [0, 0]], {}) });
    phasicMax = 99;
  `,
  );

  run(context, 'resetSession()');

  assert.strictEqual(run(context, 'pendingSegments.length'), 0);
  assert.strictEqual(run(context, 'allTrackSegments.length'), 0);
  assert.strictEqual(run(context, 'phasicMax'), 0);
});

test('resetSession: removes all track polyline layers and liveMarker from liveMap', async () => {
  const { context } = await bootLive();
  run(context, 'showMap()');
  run(
    context,
    `
    updateLiveMap({ valid: true, lat: 51.0, lon: 0.0, gsrRaw: 1000, hdop: 1.0, fixType: 3, sats: 8, gap: false });
    updateLiveMap({ valid: true, lat: 51.1, lon: 0.1, gsrRaw: 1200, hdop: 1.0, fixType: 3, sats: 8, gap: false });
  `,
  );
  // 1 TileLayer + 1 segment Polyline + 1 CircleMarker = 3 layers on liveMap
  assert.strictEqual(run(context, 'liveMap._layers.length'), 3);
  assert.ok(run(context, 'liveMarker !== null'));

  run(context, 'resetSession()');

  // Only the base TileLayer remains; polyline and marker were removed cleanly
  assert.strictEqual(run(context, 'liveMap._layers.length'), 1);
  assert.strictEqual(run(context, 'liveMarker'), null);
});

test('end-to-end: a walking session draws only settled trail segments; the recent tail stays pending until it settles', async () => {
  const { context } = await bootLive();
  // The active metric defaults to 'signal' — switch to 'phasic' so this
  // exercises the deferred-draw path the test is about.
  run(context, "liveGsrView.graphView = 'phasic';");
  // 50 packets at the real STREAM_INTERVAL_S cadence (0.3s), stepping GSR up
  // partway through so decomposeTonicPhasic has a real, non-trivial phasic
  // response to compute — not just feeding a flat, uninformative signal.
  run(
    context,
    `
    showMap();
    for (let i = 0; i < 50; i++) {
      LiveState.addPacket({
        valid: true,
        lat: 51.5074 + i * 0.00002,
        lon: -0.1278 + i * 0.00002,
        gsrRaw: i < 10 ? 1000 : 1400,
        hdop: 1.0, pdop: 1.5, speedKts: 2, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3,
        timestamp: i * 0.3,
      });
      drawGraph(); // stands in for the real animation loop's per-frame call
    }
  `,
  );

  const result = JSON.parse(
    run(
      context,
      `
    JSON.stringify({
      drawnSegments: liveMap._layers.filter(l => l.latlngs).length,
      pendingCount: pendingSegments.length,
      allFinalColoured: liveMap._layers.filter(l => l.latlngs).every(l => typeof l.options.color === 'string'),
      oldestPendingAge: pendingSegments.length > 0
        ? LiveState.packets[LiveState.packets.length - 1].timestamp - pendingSegments[0].pkt.timestamp
        : null,
    })
  `,
    ),
  );

  assert.strictEqual(
    result.drawnSegments + result.pendingCount,
    49,
    '50 packets -> 49 segment slots, split between drawn and still-pending',
  );
  assert.ok(result.drawnSegments > 0, 'settled segments are drawn');
  assert.ok(
    result.pendingCount > 0,
    'the most recent segments are still held back',
  );
  assert.ok(
    result.allFinalColoured,
    'every drawn segment was drawn once with its final colour (never repainted)',
  );
  assert.ok(
    result.oldestPendingAge < 8,
    `the oldest still-pending segment should be within LIVE_SETTLE_TAIL_S, got ${result.oldestPendingAge}`,
  );
});

test('updateLiveMap: mobile live layout draws map trace twice as thick (weight 6)', async (t) => {
  const { window, context } = await bootLive({ compact: true });
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;

  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  ble.fireNotification(
    buildPacket({
      timestampMs: 300,
      lat: 51.5074,
      lon: -0.1278,
      gsrRaw: 1000,
      sats: 8,
      fixType: 3,
    }),
  );
  ble.fireNotification(
    buildPacket({
      timestampMs: 600,
      lat: 51.5076,
      lon: -0.1276,
      gsrRaw: 1200,
      sats: 9,
      fixType: 3,
    }),
  );

  const polyline = run(context, 'liveMap._layers.find(l => l.latlngs)');
  assert.ok(polyline, 'polyline created');
  assert.strictEqual(
    polyline.options.weight,
    6,
    'mobile trace is drawn twice as thick (weight 6)',
  );
  run(context, "LiveState.setStatus('disconnected')");
});

test('attemptConnect: an invalid (no-fix) notification still counts as a packet and updates stats, but draws nothing on the map', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;

  run(context, 'showMap()');
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  ble.fireNotification(
    buildPacket({
      timestampMs: 300,
      gsrRaw: 800,
      sats: 0,
      fixType: 1,
      valid: 0,
    }),
  );

  assert.strictEqual(run(context, 'LiveState.packets.length'), 1);
  assert.strictEqual(
    window.document.getElementById('statGps').textContent,
    'GPS: No fix',
  );
  assert.strictEqual(
    run(
      context,
      'liveMap._layers.filter(l => (l.options && l.options.radius) || l.latlngs).length',
    ),
    0,
    'a no-fix sample must not place a marker or a segment',
  );

  run(context, "LiveState.setStatus('disconnected')");
});

test('updateLiveMap: LIVE_MAX_HDOP is the saved-walk default, so a fix at HDOP 2.5 is drawn', async () => {
  const { context } = await bootLive();
  run(context, 'showMap()');
  run(context, `updateLiveMap(${FIX({ lat: 51.0, lon: 0.0 })})`);
  run(context, `updateLiveMap(${FIX({ lat: 51.5, lon: 0.5, hdop: 2.5 })})`);
  assert.strictEqual(segLatLngs(context).length, 1);
});

test('updateLiveMap: a fix worse than LIVE_MAX_HDOP (3.0) is dropped — no segment, and it does not advance the trail anchor', async () => {
  const { context } = await bootLive();
  run(context, 'showMap()');

  run(context, `updateLiveMap(${FIX({ lat: 51.0, lon: 0.0 })})`); // 1st good fix: view + marker, no segment
  run(context, `updateLiveMap(${FIX({ lat: 52.0, lon: 1.0, hdop: 5.0 })})`); // rejected

  assert.strictEqual(
    segLatLngs(context).length,
    0,
    'the high-HDOP fix drew nothing',
  );
  assert.deepStrictEqual(
    runJSON(context, 'liveLastLatLng'),
    [51.0, 0.0],
    'trail anchor unmoved by the rejected fix',
  );

  run(context, `updateLiveMap(${FIX({ lat: 51.5, lon: 0.5 })})`); // next good fix
  const segs = segLatLngs(context);
  assert.strictEqual(segs.length, 1);
  assert.deepStrictEqual(
    segs[0],
    [
      [51.0, 0.0],
      [51.5, 0.5],
    ],
    'segment bridges the two GOOD fixes, skipping the rejected one',
  );
});

test('updateLiveMap: fixType gating — 1 (no fix) is rejected, 0 (unknown) and >=2 are accepted', async () => {
  const { context } = await bootLive();
  run(context, 'showMap()');

  run(context, `updateLiveMap(${FIX({ lat: 51.0, lon: 0.0, fixType: 3 })})`); // anchor
  run(context, `updateLiveMap(${FIX({ lat: 51.1, lon: 0.1, fixType: 1 })})`); // rejected
  assert.strictEqual(segLatLngs(context).length, 0);
  assert.deepStrictEqual(runJSON(context, 'liveLastLatLng'), [51.0, 0.0]);

  run(context, `updateLiveMap(${FIX({ lat: 51.2, lon: 0.2, fixType: 0 })})`); // accepted (unknown)
  run(context, `updateLiveMap(${FIX({ lat: 51.3, lon: 0.3, fixType: 2 })})`); // accepted (2D)
  assert.deepStrictEqual(segLatLngs(context), [
    [
      [51.0, 0.0],
      [51.2, 0.2],
    ],
    [
      [51.2, 0.2],
      [51.3, 0.3],
    ],
  ]);
});

test('updateLiveMap: a gap fix breaks the trail — the next segment resumes from the gap point, never bridged across it', async () => {
  const { context } = await bootLive();
  // In tonic/phasic mode segments are queued (not drawn) until settled, so
  // this asserts the QUEUE geometry — where the gap is actually broken.
  run(context, "liveGsrView.graphView = 'phasic';");
  run(context, 'showMap()');

  run(context, `updateLiveMap(${FIX({ lat: 51.0, lon: 0.0 })})`); // anchor
  run(context, `updateLiveMap(${FIX({ lat: 51.1, lon: 0.1 })})`); // queued segment 1
  run(context, `updateLiveMap(${FIX({ lat: 51.2, lon: 0.2, gap: true })})`); // gap: nothing queued

  assert.strictEqual(
    run(context, 'pendingSegments.length'),
    1,
    'only the good segment is queued — the gap queues nothing',
  );
  assert.deepStrictEqual(
    runJSON(context, 'liveLastLatLng'),
    [51.2, 0.2],
    'anchor moves to the gap point',
  );
  assert.strictEqual(
    segLatLngs(context).length,
    0,
    'nothing is drawn until the metric settles',
  );

  run(context, `updateLiveMap(${FIX({ lat: 51.3, lon: 0.3 })})`); // resumes: queued from the gap point
  assert.deepStrictEqual(
    runJSON(context, 'pendingSegments.map(e => [e.prevLatLng, e.latlng])'),
    [
      [
        [51.0, 0.0],
        [51.1, 0.1],
      ],
      [
        [51.2, 0.2],
        [51.3, 0.3],
      ],
    ],
    'segment 2 starts at the gap point — the gap is never bridged',
  );
});

test('updateLiveMap: an invalid / NaN-position sample is a no-op — no marker, no segment, anchor untouched', async () => {
  const { context } = await bootLive();
  run(context, 'showMap()');
  run(context, `updateLiveMap(${FIX({ lat: 51.0, lon: 0.0 })})`); // anchor
  const before = runJSON(context, 'liveLastLatLng');

  run(context, `updateLiveMap(${FIX({ valid: false, lat: 51.9, lon: 0.9 })})`);
  // NaN can't survive JSON.stringify (-> null), so spell this call out so a
  // real NaN reaches updateLiveMap()'s isNaN() guard.
  run(
    context,
    'updateLiveMap({ valid: true, lat: NaN, lon: NaN, gsrRaw: 1000, hdop: 1.0, pdop: 1.5, fixType: 3, sats: 9, gap: false })',
  );

  assert.strictEqual(segLatLngs(context).length, 0);
  assert.deepStrictEqual(runJSON(context, 'liveLastLatLng'), before);
});

test('setMapVisible: keeps mapVisible, the button label, and the #app.no-map class in sync across repeated calls', async () => {
  const { window, context } = await bootLive();
  const app = window.document.getElementById('app');
  const btn = window.document.getElementById('toggleMapBtn');

  run(context, 'setMapVisible(true)');
  assert.strictEqual(run(context, 'mapVisible'), true);
  assert.ok(!app.classList.contains('no-map'));
  assert.strictEqual(btn.textContent, 'Hide Map');
  assert.ok(btn.classList.contains('active'));

  run(context, 'setMapVisible(true)'); // idempotent
  assert.strictEqual(run(context, 'mapVisible'), true);
  assert.ok(!app.classList.contains('no-map'));

  run(context, 'setMapVisible(false)');
  assert.strictEqual(run(context, 'mapVisible'), false);
  assert.ok(app.classList.contains('no-map'));
  assert.strictEqual(btn.textContent, 'Show Map');
  assert.ok(!btn.classList.contains('active'));
});

test('My Location: a successful geolocation fix pans the map there', async () => {
  const { window, context } = await bootLive();
  // boot_live.js stubs getCurrentPosition to succeed at 51.5074 / -0.1278.
  window.document.getElementById('myLocationBtn').click();

  assert.ok(
    !window.document.getElementById('app').classList.contains('no-map'),
    'the map is shown',
  );
  const center = run(context, 'liveMap.getCenter()');
  assert.strictEqual(center.lat, 51.5074);
  assert.strictEqual(center.lng, -0.1278);
});

test('My Location: centers on live walker position when BLE GPS packets exist', async () => {
  const { window, context } = await bootLive();
  run(
    context,
    'LiveState.addPacket({ timestamp: 1.0, gsrRaw: 10, lat: 37.7749, lon: -122.4194, valid: true, fixType: 3, hdop: 1.0 })',
  );

  window.document.getElementById('myLocationBtn').click();
  const center = run(context, 'liveMap.getCenter()');
  assert.strictEqual(center.lat, 37.7749);
  assert.strictEqual(center.lng, -122.4194);
});

test('My Location: a browser with no geolocation warns instead of throwing', async () => {
  const { window } = await bootLive();
  let alerted = null;
  window.GSRNotices.warn = (m) => {
    alerted = m;
  };
  window.navigator.geolocation = undefined;

  assert.doesNotThrow(() =>
    window.document.getElementById('myLocationBtn').click(),
  );
  assert.match(alerted || '', /[Gg]eolocation/);
});

test('on load the toolbar renders its initial state — map hidden, GSR layer toggles at their defaults, not connected', async () => {
  const { window, context } = await bootLive();
  assert.strictEqual(
    window.document.getElementById('toggleMapBtn').textContent,
    'Show Map',
  );
  assert.strictEqual(
    window.document.getElementById('statusBadge').textContent,
    'Not connected',
  );
  // Filtered/Tonic/Peaks/Hotspots start active; Raw is gone from the live
  // view entirely. On desktop Phasic also starts active (drawn underneath the
  // signal, as in the main visualiser); the view dropdown starts on 'signal'.
  for (const id of [
    'liveBtnToggleFiltered',
    'liveBtnToggleTonic',
    'liveBtnTogglePeaks',
    'liveBtnToggleHotspots',
  ]) {
    assert.ok(
      window.document.getElementById(id).classList.contains('active'),
      `${id} starts active`,
    );
  }
  assert.strictEqual(
    window.document.getElementById('liveBtnToggleRaw'),
    null,
    'Raw toggle removed',
  );
  assert.ok(
    window.document
      .getElementById('liveBtnTogglePhasic')
      .classList.contains('active'),
    'Phasic starts active on desktop',
  );
  assert.strictEqual(
    window.document.getElementById('liveGraphView').value,
    'signal',
  );
  assert.strictEqual(run(context, 'liveGsrView.graphView'), 'signal');
});

// Recolour backlog cap (PENDING_SEGMENTS_MAX). drawGraph() drains
// pendingSegments, but it is paused while the Live view is off-screen
// in-app — updateLiveMap() must not let the queue (and the Leaflet
// polylines it pins) grow without bound in the meantime.

test('pendingSegments is capped even when drawGraph() never runs to drain it', async () => {
  const { context } = await bootLive();
  // 'signal' (the default) never queues anything at all — switch to a
  // metric that does, so there's a queue to cap in the first place.
  run(context, "liveGsrView.graphView = 'phasic';");
  run(context, 'showMap()');
  // Feed far more consecutive fixes than the cap, never calling drawGraph().
  run(
    context,
    `
    for (let i = 0; i < 3000; i++) {
      updateLiveMap({ valid: true, lat: 51.5 + i * 1e-5, lon: -0.12 + i * 1e-5,
        gsrRaw: 1000 + (i % 50), hdop: 1.0, pdop: 1.5, fixType: 3, sats: 9, gap: false });
    }
  `,
  );
  const queued = run(context, 'pendingSegments.length');
  const cap = run(context, 'PENDING_SEGMENTS_MAX');
  assert.ok(queued <= cap, `queue (${queued}) stays within the cap (${cap})`);
});

test('showMap centers at LIVE_ZOOM when GPS fixes arrived while the map was hidden', async () => {
  const { context } = await bootLive();
  run(context, `updateLiveMap(${FIX({ lat: 51.51, lon: -0.13 })})`);
  assert.strictEqual(run(context, 'liveMap'), null, 'map still hidden');

  run(context, 'showMap()');
  const view = runJSON(context, 'liveMap.calls.setView.at(-1)');
  assert.deepStrictEqual(view.latlng, [51.51, -0.13]);
  assert.strictEqual(view.zoom, run(context, 'LIVE_ZOOM'));
});

test('skipConnectBtn opens the map on desktop, and hiding the map disables Cache Map', async () => {
  const { window } = await bootLive();
  const doc = window.document;
  assert.ok(doc.getElementById('app').classList.contains('no-map'));
  assert.strictEqual(doc.getElementById('cacheMapBtn').disabled, true);

  doc.getElementById('skipConnectBtn').click();
  assert.ok(
    doc.getElementById('connectOverlay').classList.contains('hidden'),
    'overlay dismissed',
  );
  assert.ok(
    !doc.getElementById('app').classList.contains('no-map'),
    'map shown on Prepare Map Offline click',
  );
  assert.strictEqual(
    doc.getElementById('cacheMapBtn').disabled,
    false,
    'Cache Map enabled while map is visible',
  );

  doc.getElementById('toggleMapBtn').click();
  assert.ok(doc.getElementById('app').classList.contains('no-map'));
  assert.strictEqual(
    doc.getElementById('cacheMapBtn').disabled,
    true,
    'Cache Map disabled when map is hidden',
  );
});
