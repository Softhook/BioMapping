const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

function makeProjector(scale = 1e5) {
  return (lat, lon) => ({ x: lon * scale, y: -lat * scale });
}

function boxesOverlap(a, b, pad = 0) {
  const ha = a.size / 2 + pad;
  const hb = b.size / 2 + pad;
  return Math.abs(a.cx - b.cx) < ha + hb && Math.abs(a.cy - b.cy) < ha + hb;
}

describe('collective_media_layout (Place-Anchored Halos + 360° Corridor Standoffs)', () => {
  it('places items inside an Arousal Place into a non-overlapping halo around the place', async () => {
    const { computeCollectiveMediaLayout } = await import(
      '../../src/media/collective_media_layout.mjs'
    );
    const proj = makeProjector(1e5);
    const placeLat = 51.5;
    const placeLon = -0.1;
    const pCenter = proj(placeLat, placeLon);

    const places = [
      {
        label: 'P1',
        lat: placeLat,
        lon: placeLon,
        x: pCenter.x,
        y: pCenter.y,
        radiusPx: 30,
        footprintRadiusM: 40,
      },
    ];

    // 6 items clustered within ~15 m of P1
    const offsets = [
      [0.00008, 0.00004],
      [-0.00006, 0.00009],
      [0.00005, -0.00008],
      [-0.00009, -0.00003],
      [0.00002, 0.00001],
      [-0.00002, -0.00006],
    ];
    const entries = offsets.map(([dLat, dLon], i) => {
      const lat = placeLat + dLat;
      const lon = placeLon + dLon;
      const pt = proj(lat, lon);
      return {
        key: `t${i % 2}:m${i}`,
        type: i === 2 ? 'audio' : 'photo',
        lat,
        lon,
        x: pt.x,
        y: pt.y,
      };
    });

    const layouts = computeCollectiveMediaLayout(entries, places, { zoom: 16 });
    assert.equal(layouts.size, 6);

    const boxes = [];
    for (const e of entries) {
      const l = layouts.get(e.key);
      assert.equal(l.mode, 'halo');
      assert.equal(l.placeLabel, 'P1');
      const cx = e.x + l.dx;
      const cy = e.y + l.dy;
      const distFromPlace = Math.hypot(cx - pCenter.x, cy - pCenter.y);
      assert.ok(
        distFromPlace > places[0].radiusPx,
        `expected halo pin outside place radius (${distFromPlace} > ${places[0].radiusPx})`,
      );
      boxes.push({ cx, cy, size: l.size });
    }

    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        assert.equal(
          boxesOverlap(boxes[i], boxes[j]),
          false,
          `halo pins ${i} and ${j} should not overlap`,
        );
      }
    }
  });

  it('places corridor items outside Arousal Places with 360° collision-free standoffs', async () => {
    const { computeCollectiveMediaLayout } = await import(
      '../../src/media/collective_media_layout.mjs'
    );
    const proj = makeProjector(1e5);
    const placeCenter = proj(51.5, -0.1);
    const places = [
      {
        label: 'P1',
        lat: 51.5,
        lon: -0.1,
        x: placeCenter.x,
        y: placeCenter.y,
        radiusPx: 28,
        footprintRadiusM: 30,
      },
    ];

    // 2 items inside P1, 3 corridor items ~120 m away (close to each other)
    const raw = [
      { key: 't1:p1', type: 'photo', lat: 51.50002, lon: -0.10001 },
      { key: 't2:p2', type: 'audio', lat: 51.49998, lon: -0.09998 },
      { key: 't1:c1', type: 'photo', lat: 51.5012, lon: -0.1 },
      { key: 't2:c2', type: 'photo', lat: 51.50121, lon: -0.10001 },
      { key: 't3:c3', type: 'audio', lat: 51.50119, lon: -0.09999 },
    ];
    const entries = raw.map((r) => ({ ...r, ...proj(r.lat, r.lon) }));

    const layouts = computeCollectiveMediaLayout(entries, places, { zoom: 16 });
    assert.equal(layouts.get('t1:p1').mode, 'halo');
    assert.equal(layouts.get('t2:p2').mode, 'halo');
    assert.equal(layouts.get('t1:c1').mode, 'corridor');
    assert.equal(layouts.get('t1:c1').placeLabel, null);
    assert.equal(layouts.get('t2:c2').mode, 'corridor');
    assert.equal(layouts.get('t3:c3').mode, 'corridor');

    const boxes = entries.map((e) => {
      const l = layouts.get(e.key);
      return { cx: e.x + l.dx, cy: e.y + l.dy, size: l.size };
    });
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        assert.equal(
          boxesOverlap(boxes[i], boxes[j]),
          false,
          `pins ${i} and ${j} should not overlap`,
        );
      }
    }
  });

  it('releases place halos toward exact walk points on deep zoom', async () => {
    const { computeCollectiveMediaLayout } = await import(
      '../../src/media/collective_media_layout.mjs'
    );
    const proj = makeProjector(4e5);
    const placeCenter = proj(51.5, -0.1);
    const places = [
      {
        label: 'P1',
        lat: 51.5,
        lon: -0.1,
        x: placeCenter.x,
        y: placeCenter.y,
        radiusPx: 60,
        footprintRadiusM: 40,
      },
    ];
    const entries = [
      { key: 't1:m1', type: 'photo', lat: 51.50003, lon: -0.10002 },
      { key: 't2:m2', type: 'photo', lat: 51.49997, lon: -0.09998 },
    ].map((r) => ({ ...r, ...proj(r.lat, r.lon) }));

    const overview = computeCollectiveMediaLayout(entries, places, {
      zoom: 16,
    });
    const deep = computeCollectiveMediaLayout(entries, places, { zoom: 20 });
    assert.equal(overview.get('t1:m1').mode, 'halo');
    assert.equal(deep.get('t1:m1').mode, 'released');
  });

  it('prevents halos of two close Arousal Places from colliding with each other', async () => {
    const { computeCollectiveMediaLayout } = await import(
      '../../src/media/collective_media_layout.mjs'
    );
    const proj = makeProjector(1e5);
    // P1 and P2 only ~45 px apart on screen
    const p1c = proj(51.5, -0.1);
    const p2c = proj(51.5, -0.09955);
    const places = [
      {
        label: 'P1',
        lat: 51.5,
        lon: -0.1,
        x: p1c.x,
        y: p1c.y,
        radiusPx: 20,
        footprintRadiusM: 30,
      },
      {
        label: 'P2',
        lat: 51.5,
        lon: -0.09955,
        x: p2c.x,
        y: p2c.y,
        radiusPx: 20,
        footprintRadiusM: 30,
      },
    ];

    const raw = [
      { key: 't1:a1', type: 'photo', lat: 51.50002, lon: -0.10002 },
      { key: 't2:a2', type: 'photo', lat: 51.49998, lon: -0.09998 },
      { key: 't3:a3', type: 'photo', lat: 51.50001, lon: -0.09995 },
      { key: 't1:b1', type: 'photo', lat: 51.50002, lon: -0.09958 },
      { key: 't2:b2', type: 'photo', lat: 51.49998, lon: -0.09952 },
      { key: 't3:b3', type: 'photo', lat: 51.50001, lon: -0.09955 },
    ];
    const entries = raw.map((r) => ({ ...r, ...proj(r.lat, r.lon) }));

    const layouts = computeCollectiveMediaLayout(entries, places, { zoom: 16 });
    const boxes = entries.map((e) => {
      const l = layouts.get(e.key);
      return { key: e.key, cx: e.x + l.dx, cy: e.y + l.dy, size: l.size };
    });
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        assert.equal(
          boxesOverlap(boxes[i], boxes[j]),
          false,
          `neighbouring halo pins ${boxes[i].key} and ${boxes[j].key} should not overlap`,
        );
      }
    }
  });

  it('anchors legs onto the exact drawn polygon boundary on elongated places', async () => {
    const { boundaryDistAtAngle, computeCollectiveMediaLayout } = await import(
      '../../src/media/collective_media_layout.mjs'
    );
    // Elongated place: 160 px wide (half-width 80), 40 px tall (half-height 20)
    const cx = 500;
    const cy = 500;
    const rectRing = [
      { x: cx - 80, y: cy - 20 },
      { x: cx + 80, y: cy - 20 },
      { x: cx + 80, y: cy + 20 },
      { x: cx - 80, y: cy + 20 },
    ];
    const elongatedPlace = {
      label: 'P1',
      lat: 51.5,
      lon: -0.1,
      x: cx,
      y: cy,
      radiusPx: Math.hypot(80, 20),
      ringsPx: [rectRing],
      footprintRadiusM: 40,
    };

    assert.ok(Math.abs(boundaryDistAtAngle(elongatedPlace, 0) - 80) < 0.5);
    assert.ok(
      Math.abs(boundaryDistAtAngle(elongatedPlace, -Math.PI / 2) - 20) < 0.5,
    );

    // One item due north of the centre: its leg endpoint must land at y = cy - 20 (NOT cy - 82)
    const northEntry = {
      key: 't1:n1',
      type: 'photo',
      lat: 51.50005,
      lon: -0.1,
      x: cx,
      y: cy - 10,
    };
    const layouts = computeCollectiveMediaLayout(
      [northEntry],
      [elongatedPlace],
      { zoom: 17 },
    );
    const l = layouts.get('t1:n1');
    const pinY = northEntry.y + l.dy;
    const legEndY = pinY + l.stemDy;
    assert.ok(
      Math.abs(legEndY - (cy - 20)) <= 1.5,
      `expected north leg anchor on polygon edge y=${cy - 20}, got ${legEndY}`,
    );
  });
});

describe('matchTrackForMedia (multi-walk clock matching)', () => {
  it('assigns each media timestamp to the walk whose window contains it', async () => {
    const { matchTrackForMedia } = await import(
      '../../src/media/track_media.mjs'
    );
    const makeWalk = (id, startEpoch, durSec) => ({
      id,
      mediaOffsetSec: 0,
      analyzer: {
        recordingStartTime: startEpoch,
        raw: [{ time: 0 }, { time: durSec }],
      },
    });
    const w1 = makeWalk('w1', 1700000000, 600);
    const w2 = makeWalk('w2', 1700003600, 600);
    assert.equal(matchTrackForMedia([w1, w2], [1700000120]), w1);
    assert.equal(matchTrackForMedia([w1, w2], [1700003800]), w2);
    assert.equal(matchTrackForMedia([w1, w2], [1700099999]), null);
    // Two possible readings an hour apart: the better one decides, even when
    // the doubtful one falls on a walk that comes earlier in the list.
    assert.equal(matchTrackForMedia([w1, w2], [1700003800, 1700000200]), w2);
    assert.equal(matchTrackForMedia([w1, w2], [1700000200, 1700003800]), w1);
    assert.equal(matchTrackForMedia([w1, w2], [1700099999, 1700003800]), w2);
  });
});

describe('syncCollectiveMediaOnMap (Leaflet integration)', () => {
  it('renders pins from multiple tracks, re-layouts on zoomend, and tears down cleanly', async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const prevDoc = globalThis.document;
    const prevL = globalThis.L;
    globalThis.document = dom.window.document;

    const layersOnMap = new Set();
    const listeners = new Map();
    let zoom = 16;
    let mapHeight = 700;
    let origin = { x: 0, y: 0 };

    const fakeMap = {
      getPixelOrigin: () => origin,
      addLayer(l) {
        layersOnMap.add(l);
      },
      removeLayer(l) {
        layersOnMap.delete(l);
      },
      on(ev, fn) {
        listeners.set(ev, fn);
      },
      off(ev, fn) {
        if (listeners.get(ev) === fn) listeners.delete(ev);
      },
      getZoom: () => zoom,
      getSize: () => ({ x: 800, y: mapHeight }),
      latLngToLayerPoint: ([lat, lon]) => ({
        x: lon * 1e5 * (zoom / 16) - origin.x,
        y: -lat * 1e5 * (zoom / 16) - origin.y,
      }),
    };

    const createdMarkers = [];
    globalThis.L = {
      layerGroup() {
        const children = new Set();
        return {
          children,
          addTo(m) {
            m.addLayer(this);
            return this;
          },
          addLayer(c) {
            children.add(c);
          },
          removeLayer(c) {
            children.delete(c);
          },
        };
      },
      divIcon(opts) {
        return opts;
      },
      marker(latlng, opts) {
        const m = {
          latlng,
          opts,
          icon: opts.icon,
          popupFn: null,
          addTo(g) {
            g.addLayer(this);
            return this;
          },
          bindPopup(fn) {
            this.popupFn = fn;
            return this;
          },
          on() {
            return this;
          },
          setLatLng(ll) {
            this.latlng = ll;
          },
          setIcon(ic) {
            this.icon = ic;
          },
          closePopup() {},
        };
        createdMarkers.push(m);
        return m;
      },
    };

    try {
      const { syncCollectiveMediaOnMap } = await import(
        '../../src/media/collective_media_layer.mjs'
      );
      const { syncMediaOnMap } = await import(
        '../../src/media/media_map_layer.mjs'
      );
      const { drawnOn } = await import('../../src/media/media_map_common.mjs');
      const { Controllers } = await import('../../src/core/controllers.mjs');

      let openedWalk = null;
      const prevMediaUi = Controllers.mediaUi;
      Controllers.mediaUi = {
        openWalkForItem(trackId, itemId) {
          openedWalk = { trackId, itemId };
        },
        openViewer() {},
      };

      const makeTrack = (id, name, color, lat, lon) => ({
        id,
        name,
        color,
        mediaHidden: false,
        analyzer: {
          findClosestIndex: () => 0,
          readingAt: () => 0,
          raw: [{ time: 10, val: 4.2 }],
          formatClockTime: () => '10:00:10',
        },
        mediaItems: [
          {
            id: `m_${id}`,
            type: 'photo',
            name: `${id}.jpg`,
            matched: true,
            time: 10,
            lat,
            lon,
            thumbUrl: 'blob:thumb',
            objectUrl: 'blob:full',
            itemOffsetSec: 0,
            manualTime: null,
            durationSec: 0,
          },
        ],
      });

      const t1 = makeTrack('t1', 'Morning Walk', '#0ea5e9', 51.50002, -0.1);
      const t2 = makeTrack('t2', 'Evening Walk', '#f97316', 51.49998, -0.10001);
      // Even if a walk had media hidden in Single view, Collective view shows it.
      t2.mediaHidden = true;

      const { GSRMapArousalPlaces } = await import(
        '../../src/map/manager/arousal_places.mjs'
      );
      const { getCollectivePlaceGeoms, _arousalPlaceParams } =
        GSRMapArousalPlaces.prototype; // the map's own, not a copy
      const mapManager = {
        map: fakeMap,
        getCollectivePlaceGeoms,
        _arousalPlaceParams,
        showClusters: true,
        _lastArousalInput: { view: { activeTrackCount: 2 } },
        _renderedPlaceGeoms: [{ label: 'P1', lat: 51.5, lon: -0.1, rings: [] }],
      };

      // It says whether the pins take up different room, so the text around
      // them is placed again only when it has to be.
      const sync = (visible) =>
        syncCollectiveMediaOnMap(mapManager, [t1, t2], { visible });
      assert.equal(sync(false), false, 'no pins, as before');
      assert.equal(sync(true), true, 'pins appeared');
      assert.equal(sync(true), false, 'the same pins again');
      assert.equal(sync(false), true, 'pins went');
      createdMarkers.length = 0;
      sync(true);
      assert.equal(createdMarkers.length, 2);
      assert.equal(createdMarkers[0].opts.draggable, false);
      assert.ok(listeners.has('zoomend'));
      // Halo pins include the hover GPS trace span
      assert.ok(createdMarkers[0].icon.html.includes('media-pin-trace'));

      // Popup shows walk name, P1 badge, and Open walk button
      const popupEl = createdMarkers[0].popupFn();
      assert.ok(popupEl.textContent.includes('Morning Walk'));
      assert.ok(popupEl.textContent.includes('P1'));
      const openBtn = popupEl.querySelector('.media-popup-btn');
      openBtn.click();
      assert.deepEqual(openedWalk, { trackId: 't1', itemId: 'm_t1' });

      // The popup is as wide as its photo, and lower where the map is low.
      const shapeOf = (aspect, height = 700) => {
        t1.mediaItems[0].aspect = aspect;
        mapHeight = height;
        const { style } = createdMarkers[0].popupFn();
        return [style.width, style.getPropertyValue('--photo-height')];
      };
      assert.deepEqual(shapeOf(0), ['', ''], 'not known yet');
      assert.deepEqual(shapeOf(3 / 4), ['195px', '260px'], 'upright');
      assert.deepEqual(shapeOf(4 / 3), ['260px', '195px'], 'on its side');
      assert.deepEqual(shapeOf(3 / 4, 380), ['150px', '200px'], 'low map');
      assert.deepEqual(shapeOf(1 / 5), ['146px', '260px'], 'very narrow');

      // Toggling Places off updates popup placeLabel dynamically (no stale P1)
      mapManager.showClusters = false;
      syncCollectiveMediaOnMap(mapManager, [t1, t2], { visible: true });
      const popupNoPlace = createdMarkers[0].popupFn();
      assert.equal(popupNoPlace.textContent.includes('P1'), false);

      // Once the map is cleared (no last input), no place is named
      mapManager.showClusters = true;
      mapManager._lastArousalInput = null;
      syncCollectiveMediaOnMap(mapManager, [t1, t2], { visible: true });
      assert.equal(
        createdMarkers[0].popupFn().textContent.includes('P1'),
        false,
      );

      // Restore collective places for zoom check
      mapManager._lastArousalInput = { view: { activeTrackCount: 2 } };
      syncCollectiveMediaOnMap(mapManager, [t1, t2], { visible: true });

      // Zooming updates icon sizing
      const sizeBefore = createdMarkers[0].icon.iconSize[0];
      zoom = 19;
      listeners.get('zoomend')();
      const sizeAfter = createdMarkers[0].icon.iconSize[0];
      assert.ok(sizeAfter > sizeBefore);

      // Boxes saved for label placement are dropped when Leaflet re-centres
      // at the same zoom (the pixel origin moves), not reused out of place.
      const { getCollectiveMediaObstacleBoxes, resyncCollectiveMedia } =
        await import('../../src/media/collective_media_layer.mjs');
      const boxesBefore = getCollectiveMediaObstacleBoxes(mapManager, [t1, t2]);
      origin = { x: 500, y: 300 };
      const boxesMoved = getCollectiveMediaObstacleBoxes(mapManager, [t1, t2]);
      assert.equal(boxesMoved.length, boxesBefore.length);
      const dLeft = boxesBefore[0].left - boxesMoved[0].left;
      assert.ok(
        Math.abs(dLeft - 500) < 1e-6,
        `boxes should follow the new origin, moved by ${dLeft}`,
      );
      // Re-laying the pins on demand also refreshes the saved boxes.
      resyncCollectiveMedia(mapManager, [t1, t2]);
      assert.equal(
        getCollectiveMediaObstacleBoxes(mapManager, [t1, t2])[0].left,
        boxesMoved[0].left,
      );
      origin = { x: 0, y: 0 };

      // A photo that cannot be laid out stops neither the labels nor the zoom.
      const { refreshCollectiveMediaOnZoom } = await import(
        '../../src/media/collective_media_layer.mjs'
      );
      const { GSRNotices } = await import('../../src/core/notices.mjs');
      const real = { warn: GSRNotices.warn, error: console.error };
      const faults = [];
      GSRNotices.warn = () => {};
      console.error = (...args) => faults.push(args);
      const broken = {
        ...t1,
        get mediaItems() {
          throw new Error('broken on purpose');
        },
      };
      try {
        resyncCollectiveMedia(mapManager, [broken]);
        drawnOn.get(mapManager).tracks = [broken];
        zoom = 17;
        refreshCollectiveMediaOnZoom(mapManager);
      } finally {
        GSRNotices.warn = real.warn;
        console.error = real.error;
      }
      assert.equal(faults.length, 2, 'both faults were caught and logged');

      // Hiding tears down layer and zoomend listener
      syncCollectiveMediaOnMap(mapManager, [t1, t2], { visible: false });
      assert.equal(layersOnMap.size, 0);
      assert.equal(listeners.has('zoomend'), false);

      // Switching from collective to single view also cleans up zoomend
      syncCollectiveMediaOnMap(mapManager, [t1, t2], { visible: true });
      assert.ok(listeners.has('zoomend'));
      syncMediaOnMap(mapManager, t1);
      assert.equal(listeners.has('zoomend'), false);

      Controllers.mediaUi = prevMediaUi;
    } finally {
      globalThis.document = prevDoc;
      globalThis.L = prevL;
    }
  });
});

describe('collective_media_layout: keeps pins on their own side, and off other places', () => {
  it('spreadAngles only moves neighbours apart as far as needed, and leaves clear ones alone', async () => {
    const { spreadAngles } = await import(
      '../../src/media/collective_media_layout.mjs'
    );
    assert.deepEqual(spreadAngles([0, 1, 2], 0.5), [0, 1, 2]);
    const out = spreadAngles([0, 0.1, 0.2], 0.5);
    for (let i = 0; i < 2; i++) assert.ok(out[i + 1] - out[i] >= 0.5 - 1e-3);
    // Squeezed together, they spread around the middle of where they were.
    assert.ok(Math.abs((out[0] + out[2]) / 2 - 0.1) < 1e-6);
  });

  it('halo pins stay near the side of the place where they were recorded', async () => {
    const { computeCollectiveMediaLayout } = await import(
      '../../src/media/collective_media_layout.mjs'
    );
    const place = {
      label: 'P',
      lat: 51.5,
      lon: -0.1,
      x: 0,
      y: 0,
      radiusPx: 30,
      footprintRadiusM: 40,
    };
    const entries = [0, 1, 2].map((i) => {
      const a = i * 0.1;
      const x = Math.cos(a) * 20;
      const y = Math.sin(a) * 20;
      return {
        key: `k${i}`,
        type: 'photo',
        lat: 51.5 + y * 1e-6,
        lon: -0.1 + x * 1e-6,
        x,
        y,
      };
    });
    const out = computeCollectiveMediaLayout(entries, [place], { zoom: 16 });
    for (const e of entries) {
      const l = out.get(e.key);
      const ang = Math.atan2(e.y + l.dy, e.x + l.dx);
      assert.ok(Math.abs(ang) < 1.3, `pin at ${ang} rad should face the right`);
    }
  });

  it('a pin outside every place is not put on top of another place', async () => {
    const { computeCollectiveMediaLayout } = await import(
      '../../src/media/collective_media_layout.mjs'
    );
    const place = {
      label: 'P',
      lat: 52,
      lon: 0,
      x: 100,
      y: 0,
      radiusPx: 40,
      footprintRadiusM: 5,
    };
    // Far from the place on the map, but its pin could drift towards it.
    const entry = { key: 'c', type: 'photo', lat: 51, lon: 0, x: 60, y: 0 };
    const out = computeCollectiveMediaLayout([entry], [place], { zoom: 16 });
    const l = out.get('c');
    assert.equal(l.mode, 'corridor');
    const d = Math.hypot(entry.x + l.dx - place.x, entry.y + l.dy - place.y);
    assert.ok(d >= place.radiusPx + l.size / 2, `pin is ${d}px from the place`);
  });
});

describe('collective_media_layout: pins keep their spots (`previous`)', () => {
  /** Six photos in a row, no places, with one layout following the other. */
  async function makeRow() {
    const { computeCollectiveMediaLayout } = await import(
      '../../src/media/collective_media_layout.mjs'
    );
    const entries = Array.from({ length: 6 }, (_, i) => ({
      key: `p${i}`,
      type: 'photo',
      lat: 51.5,
      lon: i * 0.01,
      x: i * 150,
      y: 0,
    }));
    const layOut = (previous, opts) =>
      computeCollectiveMediaLayout(entries, [], {
        zoom: 16,
        previous,
        ...opts,
      });
    const moved = (a, b) =>
      entries
        .filter(({ key }) => {
          const [p, q] = [a.get(key), b.get(key)];
          return p.dx !== q.dx || p.dy !== q.dy;
        })
        .map(({ key }) => key);
    const overlaps = (layout) => {
      const at = entries.map((e) => {
        const l = layout.get(e.key);
        return { x: e.x + l.dx, y: e.y + l.dy, size: l.size };
      });
      return at.flatMap((a, i) =>
        at
          .slice(0, i)
          .filter(
            (b) =>
              Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <
              (a.size + b.size) / 2 - 1,
          ),
      ).length;
    };
    return { entries, layOut, moved, overlaps };
  }

  it('when two come to touch, one moves and all the others stay', async () => {
    const { entries, layOut, moved, overlaps } = await makeRow();
    const first = layOut();
    assert.deepEqual(moved(first, layOut(first)), []);

    entries[2].x = entries[1].x + 12;
    const next = layOut(first);
    assert.deepEqual(moved(first, next), ['p2']);
    assert.equal(overlaps(next), 0);
    assert.deepEqual(moved(next, layOut(next)), [], 'and that is all');
  });

  it('can be told to leave even those that touch', async () => {
    const { entries, layOut, moved } = await makeRow();
    const first = layOut();
    entries[2].x = entries[1].x + 12;
    assert.deepEqual(moved(first, layOut(first, { hold: true })), []);
  });

  it('one sent far out comes back when there is room', async () => {
    const { layOut, moved } = await makeRow();
    const first = layOut();
    const far = new Map(first);
    far.set('p3', {
      ...first.get('p3'),
      slot: { ang: Math.PI / 2, ring: 5 },
    });
    const next = layOut(far);
    assert.ok(next.get('p3').slot.ring <= 1);
    assert.deepEqual(
      moved(first, next).filter((key) => key !== 'p3'),
      [],
    );
  });
});

describe('collective media: label obstacles include the line from a pin to its place', () => {
  it('adds thin boxes along the stem, and the labels avoid them', async () => {
    const { getCollectiveMediaObstacleBoxes } = await import(
      '../../src/media/collective_media_layer.mjs'
    );
    const map = {
      getZoom: () => 16,
      latLngToLayerPoint: ([lat, lon]) => ({ x: lon * 1e5, y: -lat * 1e5 }),
    };
    const track = {
      id: 't',
      mediaHidden: false,
      mediaItems: [
        {
          id: 'm',
          type: 'photo',
          matched: true,
          lat: 51.5,
          lon: -0.1,
        },
      ],
    };
    const boxes = getCollectiveMediaObstacleBoxes(
      { map, showMedia: true, getCollectivePlaceGeoms: () => [] },
      [track],
      { pad: 8 },
    );
    // One box for the pin, then a run of small ones along its stem.
    assert.ok(boxes.length > 2, `expected stem boxes, got ${boxes.length}`);
    const pin = boxes[0];
    const stemBox = boxes[boxes.length - 1];
    assert.ok(stemBox.right - stemBox.left < pin.right - pin.left);
  });
});
