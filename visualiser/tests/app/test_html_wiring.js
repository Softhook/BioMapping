/**
 * Guards the wiring between the two HTML entry points and the files they pull
 * off disk — the seam a directory reorg is most likely to break silently,
 * because a wrong <script src>/import or fetch() path throws only in a real
 * browser, never in the unit suite.
 *
 * 1. index.html loads src/app_entry.mjs and live.html loads src/live_entry.mjs
 *    (the exact entry modules tests/support/boot_app.js and boot_live.js boot).
 * 2. every local href/src in either HTML file (plus every import in both
 *    entry modules) resolves to a real file.
 * 3. the demo CSV that track_loading.mjs fetch()es at runtime actually exists where
 *    the fetch path points.
 *
 * CDN resources (https://…) are ignored throughout. config.js is a committed
 * runtime-config pre-load, not an app module, so it's excluded from the order
 * check; it also injects the gitignored config.local.js, but only on a local
 * origin so the hosted site never 404s on it.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { GSRBasemap } = require('../../src/map/basemap.mjs');

const APP_DIR = path.join(__dirname, '..', '..');
const readApp = (rel) => fs.readFileSync(path.join(APP_DIR, rel), 'utf8');

// runtime-config pre-loads, not app modules — excluded from the order check
const _NON_MODULE = new Set(['config.js', 'config.local.js']);

// a URL that names a file this repo ships (not a CDN, in-page anchor, or scheme link)
const isLocal = (url) =>
  url !== '' &&
  !/^(https?:)?\/\//.test(url) &&
  !/^(data:|mailto:|tel:|javascript:|#)/.test(url);

/** every `<script src="…">` / `<link href="…">` / `<img src="…">` URL in a file */
function localRefs(html) {
  return [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter(isLocal);
}

/**
 * Every relative `import` specifier in an entry module (bare or named),
 * resolved to a path relative to `visualiser/`.
 */
function entryImports(entryRelPath) {
  const src = readApp(entryRelPath);
  const entryDir = path.posix.dirname(entryRelPath.replace(/\\/g, '/')); // 'src'
  const seen = new Set();
  const order = [];
  for (const m of src.matchAll(
    /^import\s+(?:[^'"]*?\s+from\s+)?'(\.[^']+)';$/gm,
  )) {
    const resolved = path.posix.normalize(`${entryDir}/${m[1]}`);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      order.push(resolved);
    }
  }
  return order;
}

test('index.html loads src/app_entry.mjs and live.html loads src/live_entry.mjs', () => {
  assert.ok(
    localRefs(readApp('index.html')).includes('src/app_entry.mjs'),
    'index.html loads src/app_entry.mjs',
  );
  assert.ok(
    localRefs(readApp('live.html')).includes('src/live_entry.mjs'),
    'live.html loads src/live_entry.mjs',
  );
});

const existsOnDisk = (rel) => fs.existsSync(path.join(APP_DIR, rel));

for (const page of ['index.html', 'live.html']) {
  test(`${page}: every local href/src resolves to a file on disk`, () => {
    const missing = localRefs(readApp(page)).filter(
      (rel) => !existsOnDisk(rel),
    );
    assert.deepStrictEqual(missing, [], `${page} points at missing file(s)`);
  });
}

for (const entry of ['src/app_entry.mjs', 'src/live_entry.mjs']) {
  test(`${entry}: every imported file resolves to a file on disk`, () => {
    const missing = entryImports(entry).filter((rel) => !existsOnDisk(rel));
    assert.deepStrictEqual(missing, [], `${entry} imports missing file(s)`);
  });
}

test('committed config.js defines BIOMAP_CONFIG and both pages load it before any app/inline code', () => {
  assert.ok(
    fs.existsSync(path.join(APP_DIR, 'config.js')),
    'config.js is committed, not gitignored',
  );
  assert.match(readApp('config.js'), /window\.BIOMAP_CONFIG\s*=/);
  for (const page of ['index.html', 'live.html']) {
    const html = readApp(page);
    const cfg = html.indexOf('src="config.js"');
    assert.ok(cfg !== -1, `${page} loads config.js`);
    // must precede the first local app module and any inline <script> block
    const firstModule = html.indexOf('src="src/');
    const firstInline = html.search(/<script>(?!<\/)/);
    assert.ok(
      firstModule === -1 || cfg < firstModule,
      `${page}: config.js before first src/ module`,
    );
    assert.ok(
      firstInline === -1 || cfg < firstInline,
      `${page}: config.js before first inline <script>`,
    );
    // config.local.js must NOT be a plain tag (would 404 on the hosted site)
    assert.ok(
      !html.includes('src="config.local.js"'),
      `${page}: no unconditional config.local.js tag`,
    );
  }
});

/** What config.js does on a page at `url`: the settings, and what it writes. */
function runConfig(url, readyState) {
  const { protocol, hostname } = new URL(url);
  const written = [];
  const page = {
    window: {},
    location: { protocol, hostname },
    document: { readyState, write: (html) => written.push(html) },
  };
  vm.runInNewContext(readApp('config.js'), page);
  return { config: page.window.BIOMAP_CONFIG, written };
}

test('config.js adds config.local.js on this computer only, and only while the page loads', () => {
  const local = ['<script src="config.local.js"></script>'];
  for (const url of [
    'file:///Users/someone/visualiser/index.html',
    'http://localhost:8000/',
    'http://127.0.0.1:8000/',
    'http://[::1]:8000/',
  ]) {
    assert.deepStrictEqual(runConfig(url, 'loading').written, local, url);
    // Written later, it would wipe the page.
    assert.deepStrictEqual(runConfig(url, 'complete').written, [], url);
  }
  for (const url of [
    'https://softhook.github.io/BioMapping/',
    'https://localhost.example.com/',
  ]) {
    const { config, written } = runConfig(url, 'loading');
    assert.deepStrictEqual(written, [], url);
    assert.strictEqual(typeof config.cartoApiKey, 'string');
  }
});

test('the map tile address carries the key from the settings, else the one saved in the browser', () => {
  const saved = { window: global.window, localStorage: global.localStorage };
  const urlWith = (config, storage) => {
    global.window = { BIOMAP_CONFIG: config };
    Object.defineProperty(global, 'localStorage', {
      configurable: true,
      get: storage,
    });
    return GSRBasemap.cartoTileUrl('dark_all');
  };
  const plain = 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png';
  const browserHas = (key) => () => ({
    getItem: (name) => (name === 'bioMappingCartoApiKey' ? key : null),
  });
  try {
    assert.strictEqual(
      urlWith({ cartoApiKey: 'a b&c' }, browserHas('saved')),
      `${plain}?key=a%20b%26c`,
    );
    assert.strictEqual(
      urlWith({ cartoApiKey: '' }, browserHas('saved')),
      `${plain}?key=saved`,
    );
    assert.strictEqual(
      urlWith(undefined, browserHas('saved')),
      `${plain}?key=saved`,
    );
    assert.strictEqual(urlWith(undefined, browserHas(null)), plain);
    // Some browsers throw on any use of localStorage from a file.
    const blocked = () => {
      throw new Error('SecurityError');
    };
    assert.strictEqual(urlWith(undefined, blocked), plain);
  } finally {
    global.window = saved.window;
    Object.defineProperty(global, 'localStorage', {
      configurable: true,
      writable: true,
      value: saved.localStorage,
    });
  }
});

test('the 2D map, the live map and the 3D map all take their tiles from basemap.mjs', () => {
  for (const rel of [
    'src/map/map_base.mjs',
    'src/live/live_map.mjs',
    'src/map/globe3d/globe3d_base.mjs',
  ]) {
    const src = readApp(rel);
    assert.match(src, /GSRBasemap\.cartoTileUrl/, rel);
    assert.doesNotMatch(src, /cartocdn\.com/, `${rel}: its own address`);
  }
});

test('the demo CSV track_loading.mjs fetch()es exists at that path', () => {
  const src = readApp('src/ui/track_loading.mjs');
  const fetched = [...src.matchAll(/fetch\(['"]([^'"]+)['"]\)/g)]
    .map((m) => m[1])
    .filter(isLocal);
  assert.ok(
    fetched.length > 0,
    'track_loading.mjs makes no local fetch() — test is stale',
  );
  for (const rel of fetched) {
    assert.ok(
      fs.existsSync(path.join(APP_DIR, rel)),
      `track_loading.mjs fetch('${rel}') has no file at visualiser/${rel}`,
    );
  }
});
