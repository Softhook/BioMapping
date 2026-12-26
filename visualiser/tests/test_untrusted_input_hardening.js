/**
 * Untrusted input: data from an imported CSV / project zip and browsers that
 * block site storage. Boots the real app (tests/support/boot_app.js).
 */
const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('./support/boot_app.js');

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

test('collective project: importProject rejects unsafe or invalid entry.color values and accepts valid hex/rgb/named colors', async () => {
  const { window } = await bootApp();
  window.setup();
  const JSZip = require('jszip');
  const savedZip = window.JSZip;
  window.JSZip = JSZip;
  const evilColor = 'red;background-image:url(https://evil.example)';
  try {
    const zip = new JSZip();
    zip.file(
      'manifest.json',
      JSON.stringify({
        version: 2,
        tracks: [
          {
            file: 'evil.csv',
            name: 'Evil',
            color: evilColor,
            enabled: true,
          },
          {
            file: 'badhex.csv',
            name: 'BadHex',
            color: '#12345',
            enabled: true,
          },
          {
            file: 'notacolor.csv',
            name: 'NotAColor',
            color: 'notacolor',
            enabled: true,
          },
          {
            file: 'badrgb.csv',
            name: 'BadRgb',
            color: 'rgb(,,,,,,)',
            enabled: true,
          },
          {
            file: 'mixedrgb.csv',
            name: 'MixedRgb',
            color: 'rgb(10, 20 30)',
            enabled: true,
          },
          {
            file: 'degrgb.csv',
            name: 'DegRgb',
            color: 'rgb(10deg, 20, 30)',
            enabled: true,
          },
          {
            file: 'commaalphargb.csv',
            name: 'CommaAlphaRgb',
            color: 'rgb(10 20 30, 0.5)',
            enabled: true,
          },
          {
            file: 'badhsl.csv',
            name: 'BadHsl',
            color: 'hsl(120deg, 50, 50)',
            enabled: true,
          },
          {
            file: 'good.csv',
            name: 'Good',
            color: '#005bc4',
            enabled: true,
          },
          {
            file: 'goodrgb.csv',
            name: 'GoodRgb',
            color: 'rgb(10, 20, 30)',
            enabled: true,
          },
          {
            file: 'goodhsl.csv',
            name: 'GoodHsl',
            color: 'hsl(120deg, 50%, 50%)',
            enabled: true,
          },
          {
            file: 'goodname.csv',
            name: 'GoodName',
            color: 'steelblue',
            enabled: true,
          },
        ],
      }),
    );
    const csv = 'timestamp,gsr_uS\n0.0,1.0\n0.1,1.1\n0.2,1.2\n';
    for (const f of [
      'evil.csv',
      'badhex.csv',
      'notacolor.csv',
      'badrgb.csv',
      'mixedrgb.csv',
      'degrgb.csv',
      'commaalphargb.csv',
      'badhsl.csv',
      'good.csv',
      'goodrgb.csv',
      'goodhsl.csv',
      'goodname.csv',
    ]) {
      zip.file(f, csv);
    }
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    await window.GSRCollectiveProject.importProject(bytes);

    const byName = new Map(
      window.AppState.collectiveManager.tracks.map((t) => [t.name, t]),
    );
    for (const [name, bad] of [
      ['Evil', evilColor],
      ['BadHex', '#12345'],
      ['NotAColor', 'notacolor'],
      ['BadRgb', 'rgb(,,,,,,)'],
      ['MixedRgb', 'rgb(10, 20 30)'],
      ['DegRgb', 'rgb(10deg, 20, 30)'],
      ['CommaAlphaRgb', 'rgb(10 20 30, 0.5)'],
      ['BadHsl', 'hsl(120deg, 50, 50)'],
    ]) {
      assert.ok(byName.has(name), `track ${name} loaded`);
      assert.notStrictEqual(byName.get(name).color, bad);
      assert.ok(
        window.AppState.trackColors.includes(byName.get(name).color),
        `${name} track should fall back to safe palette color, got ${byName.get(name).color}`,
      );
    }
    assert.strictEqual(byName.get('Good').color, '#005bc4');
    assert.strictEqual(byName.get('GoodRgb').color, 'rgb(10, 20, 30)');
    assert.strictEqual(byName.get('GoodHsl').color, 'hsl(120deg, 50%, 50%)');
    assert.strictEqual(byName.get('GoodName').color, 'steelblue');
  } finally {
    window.JSZip = savedZip;
  }
});

test('sanitizeTrackColor rejects ReDoS-shaped inputs and embedded newlines quickly', async () => {
  const { window } = await bootApp();
  const sanitize = (c) => window.GSRCollectiveProject._sanitizeTrackColor(c);
  const crafted = [
    `rgb(${'1'.repeat(60)},${'1'.repeat(60)},${'1'.repeat(60)},${'1'.repeat(60)}x)`,
    `rgb(${'1'.repeat(10000)}x)`,
    'rgb(10,\n20,30)',
    'rgb(10,\r20,30)',
  ];
  const t0 = Date.now();
  for (const input of crafted) {
    assert.strictEqual(sanitize(input), null);
  }
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 50, `sanitizeTrackColor took ${elapsedMs}ms`);
});
