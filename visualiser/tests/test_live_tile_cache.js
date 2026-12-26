/**
 * Behavioral tests for offline tile caching (src/live/live_tile_cache.mjs):
 *   - cache hit serves cached blob without calling fetch();
 *   - network miss fetches tile, stores a readable cloned Response in Cache
 *     Storage (using Node's real WHATWG Response so bodyUsed is enforced), and
 *     renders the tile from a Blob URL;
 *   - evicting a rendered tile revokes its Blob URL;
 *   - cache.put() rejecting with QuotaExceededError or throwing synchronously
 *     does not cause an unhandled rejection and still renders the tile;
 *   - tile eviction (_removeTile) while fetch/blob is pending prevents
 *     URL.createObjectURL from leaking a Blob URL.
 *
 * Run: node --test tests/test_live_tile_cache.js
 */

const assert = require('node:assert');
const test = require('node:test');

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

function saveGlobal(name) {
  return {
    name,
    hadOwn: Object.hasOwn(global, name),
    value: global[name],
  };
}

function restoreGlobal(saved) {
  if (saved.hadOwn) global[saved.name] = saved.value;
  else delete global[saved.name];
}

function setupTileLayerEnv({ cacheMatch, cachePut, fetchImpl, createObjUrl }) {
  const createdUrls = [];
  const revokedUrls = [];
  const savedGlobals = ['L', 'document', 'caches', 'fetch'].map(saveGlobal);

  function FakeTileLayer() {
    this._tiles = {};
    this.options = {};
  }
  FakeTileLayer.prototype.getTileUrl = (c) =>
    `https://b.basemaps.cartocdn.com/light_all/${c.z}/${c.x}/${c.y}.png?key=secret`;
  FakeTileLayer.extend = (proto) => {
    function Sub(url, opts) {
      FakeTileLayer.call(this);
      this.url = url;
      this.options = opts || {};
    }
    Sub.prototype = Object.create(FakeTileLayer.prototype);
    Object.assign(Sub.prototype, proto);
    return Sub;
  };
  FakeTileLayer.prototype._tileOnLoad = () => {};
  FakeTileLayer.prototype._tileOnError = () => {};
  FakeTileLayer.prototype._removeTile = function (id) {
    delete this._tiles[id];
  };

  global.L = {
    TileLayer: FakeTileLayer,
    tileLayer: {},
    DomEvent: { on() {} },
    Util: {
      bind(fn, ctx, ...args) {
        return (...rest) => fn.call(ctx, ...args, ...rest);
      },
    },
  };

  global.document = {
    createElement() {
      return {
        src: '',
        alt: '',
        setAttribute() {},
      };
    },
  };
  global.caches = {
    open: async () => ({
      match: cacheMatch,
      put: cachePut,
    }),
  };
  global.fetch = fetchImpl;
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => {
    const u = createObjUrl
      ? createObjUrl(blob)
      : `blob:mock-${createdUrls.length}`;
    createdUrls.push(u);
    return u;
  };
  URL.revokeObjectURL = (u) => {
    revokedUrls.push(u);
  };

  return {
    createdUrls,
    revokedUrls,
    restore() {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      for (const s of savedGlobals) restoreGlobal(s);
    },
  };
}

let importCounter = 0;
async function loadFreshTileCache() {
  return import(`../src/live/live_tile_cache.mjs?t=${++importCounter}`);
}

test('cache hit serves blob URL without calling fetch()', async () => {
  let fetchCalls = 0;
  let matchedKey = null;
  const env = setupTileLayerEnv({
    cacheMatch: async (key) => {
      matchedKey = key;
      return new Response(new Uint8Array([42]), { status: 200 });
    },
    cachePut: async () => {},
    fetchImpl: async () => {
      fetchCalls++;
      throw new Error('should not fetch on cache hit');
    },
  });
  try {
    await loadFreshTileCache();
    const layer = global.L.tileLayer.cache(
      'https://{s}.basemaps.cartocdn.com/{z}/{x}/{y}.png',
    );
    const tile = layer.createTile({ x: 1, y: 2, z: 3 }, () => {});
    await flush();
    assert.strictEqual(
      matchedKey,
      'https://a.basemaps.cartocdn.com/light_all/3/1/2.png',
    );
    assert.strictEqual(fetchCalls, 0);
    assert.strictEqual(tile.src, 'blob:mock-0');
    assert.strictEqual(env.createdUrls.length, 1);
  } finally {
    env.restore();
  }
});

test('cache miss stores a readable cloned Response under the normalized URL and revokes Blob URL on eviction', async () => {
  const expectedBytes = new Uint8Array([1, 2, 3, 4]);
  let storedKey = null;
  let storedBytes = null;
  let putError = null;
  const env = setupTileLayerEnv({
    cacheMatch: async () => undefined,
    cachePut: async (key, resp) => {
      storedKey = key;
      try {
        storedBytes = new Uint8Array(await resp.arrayBuffer());
      } catch (err) {
        putError = err;
      }
    },
    fetchImpl: async () => new Response(expectedBytes, { status: 200 }),
  });
  try {
    await loadFreshTileCache();
    const layer = global.L.tileLayer.cache(
      'https://{s}.basemaps.cartocdn.com/{z}/{x}/{y}.png',
    );
    const tile = layer.createTile({ x: 3, y: 4, z: 5 }, () => {});
    await flush();

    assert.strictEqual(putError, null, `cache.put received unusable response`);
    assert.strictEqual(
      storedKey,
      'https://a.basemaps.cartocdn.com/light_all/5/3/4.png',
    );
    assert.deepStrictEqual(storedBytes, expectedBytes);
    assert.strictEqual(tile.src, 'blob:mock-0');

    // Evicting the rendered tile must revoke the Blob URL it created.
    layer._tiles['3:4:5'] = { el: tile };
    layer._removeTile('3:4:5');
    assert.deepStrictEqual(env.revokedUrls, ['blob:mock-0']);
  } finally {
    env.restore();
  }
});

test('cache.put QuotaExceededError does not cause unhandled rejection and tile still loads', async () => {
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  let putCalled = 0;
  const env = setupTileLayerEnv({
    cacheMatch: async () => undefined,
    cachePut: async () => {
      putCalled++;
      throw new Error('QuotaExceededError');
    },
    fetchImpl: async () =>
      new Response(new Uint8Array([10, 20]), { status: 200 }),
  });
  try {
    await loadFreshTileCache();
    const layer = global.L.tileLayer.cache(
      'https://{s}.basemaps.cartocdn.com/{z}/{x}/{y}.png',
    );
    const tile = layer.createTile({ x: 4, y: 5, z: 6 }, () => {});
    await flush();
    assert.strictEqual(putCalled, 1);
    assert.strictEqual(tile.src, 'blob:mock-0');
    assert.strictEqual(unhandled.length, 0, 'no unhandled promise rejection');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    env.restore();
  }
});

test('evicting tile while fetch/blob is pending does not leak a Blob URL', async () => {
  let resolveFetch;
  const env = setupTileLayerEnv({
    cacheMatch: async () => undefined,
    cachePut: async () => {},
    fetchImpl: () =>
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
  });
  try {
    await loadFreshTileCache();
    const layer = global.L.tileLayer.cache(
      'https://{s}.basemaps.cartocdn.com/{z}/{x}/{y}.png',
    );
    const tile = layer.createTile({ x: 7, y: 8, z: 9 }, () => {});
    await flush();

    layer._tiles['7:8:9'] = { el: tile };
    layer._removeTile('7:8:9');

    resolveFetch(new Response(new Uint8Array([99]), { status: 200 }));
    await flush();

    assert.strictEqual(
      env.createdUrls.length,
      0,
      'URL.createObjectURL must not be called for an evicted tile',
    );
  } finally {
    env.restore();
  }
});

test('synchronous throw from cache.put does not fall back to raw url', async () => {
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  let putCalls = 0;
  const env = setupTileLayerEnv({
    cacheMatch: async () => undefined,
    cachePut: () => {
      putCalls++;
      throw new Error('sync SecurityError');
    },
    fetchImpl: async () =>
      new Response(new Uint8Array([12, 13]), { status: 200 }),
  });
  try {
    await loadFreshTileCache();
    const layer = global.L.tileLayer.cache(
      'https://{s}.basemaps.cartocdn.com/{z}/{x}/{y}.png',
    );
    const tile = layer.createTile({ x: 2, y: 3, z: 4 }, () => {});
    await flush();
    assert.strictEqual(putCalls, 1);
    assert.strictEqual(tile.src, 'blob:mock-0');
    assert.strictEqual(unhandled.length, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    env.restore();
  }
});

test('restoring environment leaves global.fetch intact', () => {
  assert.strictEqual(typeof global.fetch, 'function');
});
