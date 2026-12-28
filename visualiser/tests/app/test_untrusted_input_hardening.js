/**
 * Untrusted input: data from an imported CSV / project zip and browsers that
 * block site storage. Boots the real app (tests/support/boot_app.js).
 */
const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');

const EVIL = '<img src=x onerror="alert(1)">';

test('road profile: a road class from an imported CSV is shown as text, not HTML', async () => {
  const { window, document } = await bootApp();
  window.setup();
  const row = {
    name: EVIL,
    timeSpent: 60,
    effSamples: 10,
    meanPhasic: 0.2,
    stdPhasic: 0.3,
    ciPhasic: 0.2,
    meanTonic: 5,
    ciTonic: 0.1,
    peakRate: 2,
  };
  const other = { ...row, name: 'residential', meanPhasic: 0.1 };
  window.GSRUI.renderRoadProfile([row, other], null);

  const scope = [
    document.querySelector('#roadArousalTable tbody'),
    document.getElementById('roadBarChartContainer'),
    document.getElementById('roadInterpretationText'),
  ];
  for (const el of scope) {
    assert.strictEqual(el.querySelector('img'), null, el.innerHTML);
  }
  assert.ok(scope[0].textContent.includes(EVIL));
});

test('loadActiveTrackParams: a "__proto__" key in imported params does not pollute Object.prototype', async () => {
  const { window } = await bootApp();
  window.setup();
  const params = JSON.parse('{"__proto__": 1, "constructor": 2}');
  window.GSRTrackManager.loadActiveTrackParams({ filterParams: params });
  assert.strictEqual({}.value, undefined);
  assert.strictEqual(Object.value, undefined);
});

test('app boots when the browser blocks localStorage', async () => {
  const { window } = await bootApp();
  const blocked = {
    get() {
      throw new window.DOMException(
        'The operation is insecure.',
        'SecurityError',
      );
    },
    configurable: true,
  };
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(window, 'localStorage', blocked);
  Object.defineProperty(globalThis, 'localStorage', blocked);
  try {
    assert.doesNotThrow(() => window.setup());
    assert.doesNotThrow(() => window.GSRUI.openStreetView(51.5, -0.1, 'x', 0));
  } finally {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
    else delete globalThis.localStorage;
  }
});

test('importing a project keeps saved walk colours and replaces anything else', async () => {
  const { window } = await bootApp();
  window.setup();
  const colors = {
    'good.csv': '#005bc4',
    'evil.csv': 'red;background-image:url(https://evil.example)',
    'short.csv': '#12345',
    'none.csv': undefined,
  };
  const zip = new window.JSZip();
  zip.file(
    'manifest.json',
    JSON.stringify({
      version: 2,
      tracks: Object.entries(colors).map(([file, color]) => ({
        file,
        name: file,
        color,
        enabled: true,
      })),
    }),
  );
  for (const file of Object.keys(colors))
    zip.file(file, 'timestamp,gsr_uS\n0.0,1.0\n0.1,1.1\n0.2,1.2\n');
  await window.GSRCollectiveProject.importProject(
    await zip.generateAsync({ type: 'uint8array' }),
  );

  const { tracks } = window.AppState.collectiveManager;
  const colorOf = (name) => tracks.find((t) => t.name === name).color;
  assert.strictEqual(tracks.length, 4);
  assert.strictEqual(colorOf('good.csv'), '#005bc4');
  for (const name of ['evil.csv', 'short.csv', 'none.csv'])
    assert.ok(window.AppState.trackColors.includes(colorOf(name)), name);
});
