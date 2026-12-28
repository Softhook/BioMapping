/**
 * "Cache Map": keeping map pictures for a walk without internet, without
 * downloading any of them twice.
 *
 * Run: node --test tests/live/test_live_cache_map.js
 */

const assert = require('node:assert');
const test = require('node:test');
const { bootLive } = require('../support/boot_live.js');
const { run, settle } = require('../support/live_helpers.js');

// cacheCurrentMapArea() — must skip tiles it already has (the actual bug:
// every click used to re-download the whole view from the network again).

// Runs cacheCurrentMapArea(), clicking the dialog's `answer` button if the
// "Cache this map area?" question comes up (views over 300 tiles ask first).
async function cacheArea(window, context, answer = 'Download') {
  let finished = false;
  const done = run(context, 'cacheCurrentMapArea()').then(() => {
    finished = true;
  });
  const find = () =>
    [...window.document.querySelectorAll('button')].find(
      (b) => b.textContent === answer,
    );
  await settle(() => finished || !!find());
  if (!finished) find()?.click();
  await done;
}

// normalizeTileCacheUrl() — subdomain folding so all four CDN subdomains
// (a/b/c/d.basemaps.cartocdn.com) share one cache entry.

test('normalizeTileCacheUrl: folds every tile subdomain to "a"', async () => {
  const { context } = await bootLive();
  const norm = (u) =>
    run(context, `normalizeTileCacheUrl(${JSON.stringify(u)})`);
  assert.strictEqual(
    norm('https://b.basemaps.cartocdn.com/light_all/15/1000/2000.png'),
    'https://a.basemaps.cartocdn.com/light_all/15/1000/2000.png',
  );
  assert.strictEqual(
    norm('https://d.basemaps.cartocdn.com/light_all/3/4/5.png'),
    'https://a.basemaps.cartocdn.com/light_all/3/4/5.png',
  );
});

test('normalizeTileCacheUrl: an already-"a" URL round-trips unchanged, and an unrelated URL is left alone', async () => {
  const { context } = await bootLive();
  const norm = (u) =>
    run(context, `normalizeTileCacheUrl(${JSON.stringify(u)})`);
  assert.strictEqual(
    norm('https://a.basemaps.cartocdn.com/light_all/1/2/3.png'),
    'https://a.basemaps.cartocdn.com/light_all/1/2/3.png',
  );
  assert.strictEqual(
    norm('https://example.com/tile.png'),
    'https://example.com/tile.png',
  );
});

test('normalizeTileCacheUrl: strips the CARTO ?key=… query so a key change does not orphan the tile cache', async () => {
  const { context } = await bootLive();
  const norm = (u) =>
    run(context, `normalizeTileCacheUrl(${JSON.stringify(u)})`);
  assert.strictEqual(
    norm(
      'https://c.basemaps.cartocdn.com/light_all/15/1000/2000.png?key=abc123',
    ),
    'https://a.basemaps.cartocdn.com/light_all/15/1000/2000.png',
  );
  assert.strictEqual(
    norm(
      'https://a.basemaps.cartocdn.com/light_all/15/1000/2000@2x.png?key=xyz',
    ),
    'https://a.basemaps.cartocdn.com/light_all/15/1000/2000@2x.png',
  );
});

test('cacheCurrentMapArea: cancelling the "Cache this map area?" question downloads nothing', async () => {
  const { window, context } = await bootLive();
  run(context, 'goToLatLon(51.5074, -0.1278, 15)');

  let fetchCalls = 0;
  window.fetch = async () => {
    fetchCalls++;
    return new window.Response('tile-bytes', { status: 200 });
  };

  await cacheArea(window, context, 'Cancel');

  assert.strictEqual(fetchCalls, 0, 'Cancel must not download any tiles');
  assert.strictEqual(
    window.document.getElementById('cacheMapBtn').disabled,
    false,
    'button re-enabled after Cancel',
  );
});

test('cacheCurrentMapArea: downloads tiles for a never-before-cached view', async () => {
  const { window, context } = await bootLive();
  run(context, 'goToLatLon(51.5074, -0.1278, 15)');

  let fetchCalls = 0;
  window.fetch = async () => {
    fetchCalls++;
    return new window.Response('tile-bytes', { status: 200 });
  };

  await cacheArea(window, context);

  assert.ok(fetchCalls > 0, 'a first-time cache pass should hit the network');
});

test('cacheCurrentMapArea: regression — re-caching the identical view makes zero network requests, using Cache Storage instead', async () => {
  const { window, context } = await bootLive();
  run(context, 'goToLatLon(51.5074, -0.1278, 15)');

  let fetchCalls = 0;
  window.fetch = async () => {
    fetchCalls++;
    return new window.Response('tile-bytes', { status: 200 });
  };

  await cacheArea(window, context); // populates the cache
  fetchCalls = 0;
  await cacheArea(window, context); // same view again

  assert.strictEqual(
    fetchCalls,
    0,
    'every tile in this view should already be in Cache Storage',
  );
});

test('cacheCurrentMapArea: a genuinely new area still hits the network even after a previous area was fully cached', async () => {
  const { window, context } = await bootLive();
  window.fetch = async () => new window.Response('tile-bytes', { status: 200 });

  run(context, 'goToLatLon(51.5074, -0.1278, 15)'); // London
  await cacheArea(window, context);

  run(context, 'goToLatLon(-33.8688, 151.2093, 15)'); // Sydney — far enough to be disjoint tiles
  let fetchCalls = 0;
  window.fetch = async () => {
    fetchCalls++;
    return new window.Response('tile-bytes', { status: 200 });
  };
  await cacheArea(window, context);

  assert.ok(
    fetchCalls > 0,
    'a disjoint area should not be considered already-cached',
  );
});

test('cacheCurrentMapArea: regression — every zoom level in the pre-fetch range gets a URL whose z actually matches its x/y (not stamped with the current on-screen zoom)', async () => {
  // Real Leaflet's TileLayer.getTileUrl(coords) ignores coords.z and
  // substitutes the layer's own current on-screen zoom instead — invisible
  // during normal panning (Leaflet only ever requests tiles at the zoom
  // it's displaying), but cacheCurrentMapArea() deliberately requests
  // zoom levels ABOVE the current one to pre-fetch detail for offline
  // zooming-in. Going through getTileUrl() there mismatches z against x/y,
  // producing out-of-range tile requests the CDN 400s — which a browser
  // reports as a CORS failure, since error responses carry no CORS
  // headers, masking the real cause. This asserts every requested URL's
  // {z} matches the zoom loop iteration that produced its x/y.
  const { window, context } = await bootLive();
  run(context, 'goToLatLon(51.5074, -0.1278, 15)');

  const requestedUrls = [];
  window.fetch = async (url) => {
    requestedUrls.push(url);
    return new window.Response('tile-bytes', { status: 200 });
  };

  await cacheArea(window, context);

  assert.ok(requestedUrls.length > 0);
  const zoomsRequested = new Set(
    requestedUrls.map((u) => u.match(/light_all\/(\d+)\//)[1]),
  );
  // currentZoom(15) through min(currentZoom+3, 18) == 15,16,17,18 — the bug
  // collapsed every URL's z to whatever the map's "current" zoom was
  // (15), so this would be { '15' } instead of all four levels.
  assert.deepStrictEqual([...zoomsRequested].sort(), ['15', '16', '17', '18']);
});

test('cacheCurrentMapArea: hiding/re-showing the map mid-download keeps Cache Map disabled until done', async () => {
  const { window, context } = await bootLive();
  run(context, 'goToLatLon(51.5074, -0.1278, 15)');
  const doc = window.document;
  const cacheBtn = doc.getElementById('cacheMapBtn');
  assert.strictEqual(cacheBtn.disabled, false);

  let releaseFetch;
  const gate = new Promise((r) => {
    releaseFetch = r;
  });
  window.fetch = async () => {
    await gate;
    return new window.Response('tile-bytes', { status: 200 });
  };

  let done = false;
  const work = run(context, 'cacheCurrentMapArea()').then(() => {
    done = true;
  });
  const findDownload = () =>
    [...doc.querySelectorAll('button')].find(
      (b) => b.textContent === 'Download',
    );
  await settle(() => done || !!findDownload());
  findDownload()?.click();
  await settle(() => cacheBtn.disabled === true);

  // Hide and re-show while tiles are still downloading.
  doc.getElementById('toggleMapBtn').click();
  assert.strictEqual(cacheBtn.disabled, true, 'disabled while hidden');
  doc.getElementById('toggleMapBtn').click();
  assert.strictEqual(
    cacheBtn.disabled,
    true,
    'stays disabled on re-show while download is still in flight',
  );

  // Hide again before the download finishes, then let it complete.
  doc.getElementById('toggleMapBtn').click();
  releaseFetch();
  await work;
  await new Promise((r) => setTimeout(r, 2050));
  assert.strictEqual(
    cacheBtn.disabled,
    true,
    'stays disabled after download finishes while map is hidden',
  );
});
