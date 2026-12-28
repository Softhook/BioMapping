/**
 * The Map Display panel's Colours and Colour Spread choices: how readings are
 * shared out over the colours (src/map/color_spreads.mjs), the gradients
 * (src/map/gradients.mjs), and that each choice recolours the Single path, the
 * Collective surface and the colour key.
 *
 * Run: node --test tests/map/test_color_spreads.js
 */

const assert = require('node:assert');
const test = require('node:test');
const {
  ColorSpreads,
  DEFAULT_SPREAD,
  SPREADS,
} = require('../../src/map/color_spreads.mjs');
const {
  DEFAULT_GRADIENT,
  GRADIENTS,
  Gradients,
} = require('../../src/map/gradients.mjs');
const { MapColors } = require('../../src/map/map_colors.mjs');
const {
  bootWithFixture,
  showSingle,
} = require('../support/map_render_record.js');

// Like phasic: 950 readings between 0 and 1, then 50 climbing to 10.
const SPIKY = [
  ...Array.from({ length: 950 }, (_, i) => i / 950),
  ...Array.from({ length: 50 }, (_, i) => 1 + (9 * (i + 1)) / 50),
];
const build = (choice, values = SPIKY) => ColorSpreads.scaleFor(choice, values);
/** Share of the readings in the first quarter of the colours (green). */
const greenShare = (ratio) =>
  SPIKY.filter((v) => ratio(v) < 0.25).length / SPIKY.length;
const near = (a, b, tol, msg) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} is not near ${b}`);

test('every scale runs from 0 to 1 and never goes backwards', () => {
  for (const choice of ['trimmed', 'balanced', 'ranked', 'usual']) {
    const { ratio, low, high } = build(choice);
    near(ratio(low), 0, 0.001, `${choice} starts at the first colour`);
    near(ratio(high), 1, 0.001, `${choice} ends at the last colour`);
    let prev = -1;
    for (let v = -1; v <= 11; v += 0.01) {
      const r = ratio(v);
      assert.ok(r >= prev && r >= 0 && r <= 1, `${choice} at ${v}: ${r}`);
      prev = r;
    }
  }
});

test('ranked gives every colour the same share of the walk', () => {
  const { ratio } = build('ranked');
  const counts = new Array(10).fill(0);
  for (const v of SPIKY) counts[Math.min(9, Math.floor(ratio(v) * 10))]++;
  for (const c of counts) near(c, 100, 1, 'readings per tenth of the colours');
});

test('ranked puts equal readings on one colour, half way through their share', () => {
  const { ratio } = build('ranked', [0, 0, 0, 0, 5, 6, 7, 8]);
  assert.strictEqual(ratio(0), 0.25);
});

test('balanced shows more of a spiky walk than an even scale, but stretches no difference beyond the limit', () => {
  const { ratio } = build('balanced');
  // The crowded first tenth of the range: 0.1 of the colours when even.
  near(ratio(1), 0.3, 0.02, 'three times the colours, the limit');
  for (let v = 0; v < 10; v += 0.05) {
    const stretch = (ratio(v + 0.05) - ratio(v)) / (0.05 / 10);
    assert.ok(stretch <= 3.05, `stretch at ${v} is ${stretch}`);
  }
  assert.ok(greenShare((v) => v / 10) > 0.95);
  assert.ok(greenShare(ratio) < 0.8);
  // The spikes keep their order: the tallest is the only full red.
  assert.ok(ratio(9) < 0.97 && ratio(5) < ratio(9));
});

test('balanced leaves evenly spread readings as they are', () => {
  const even = Array.from({ length: 2561 }, (_, i) => i / 2560);
  const { ratio } = build('balanced', even);
  for (const v of [0.1, 0.35, 0.5, 0.9]) near(ratio(v), v, 0.01, 'unchanged');
});

test('trimmed ignores the most extreme 2% at each end', () => {
  const s = build('trimmed');
  near(s.low, 0.02, 0.005, 'low end');
  assert.ok(s.high > 6 && s.high < 7, `high end ${s.high}`);
  assert.ok(s.cutLow && s.cutHigh);
  assert.strictEqual(s.ratio(10), 1);
  assert.strictEqual(s.ratio(0), 0);
  near(s.ratio(s.mid), 0.5, 1e-6, 'middle');
});

test('usual puts the middle reading on the middle colour, with a half for each side', () => {
  const s = build('usual');
  near(s.mid, 0.526, 0.002, 'the middle reading');
  near(s.ratio(s.mid), 0.5, 1e-6, 'on the middle colour');
  // Half of the walk on each side; the end 5% share the deepest colours.
  const share = (test) => SPIKY.filter((v) => test(s.ratio(v))).length / 1000;
  near(
    share((r) => r > 0.5),
    0.5,
    0.002,
    'above usual',
  );
  near(
    share((r) => r === 1),
    0.05,
    0.002,
    'deepest red',
  );
  near(
    share((r) => r === 0),
    0.05,
    0.002,
    'deepest blue',
  );
  assert.ok(s.cutLow && s.cutHigh);
});

test('usual still colours the spikes of a walk that is otherwise flat', () => {
  const flat = [...new Array(990).fill(1), ...new Array(10).fill(3)];
  const s = build('usual', flat);
  assert.strictEqual(s.ratio(1), 0.5);
  assert.strictEqual(s.ratio(2), 0.75);
  assert.strictEqual(s.ratio(3), 1);
  assert.strictEqual(s.high, 3);
});

test('gaps are left out, and there is no scale where there is nothing to spread', () => {
  const gappy = SPIKY.flatMap((v) => [v, null, undefined, NaN]);
  for (const choice of ['trimmed', 'balanced', 'ranked', 'usual']) {
    assert.strictEqual(
      build(choice, gappy).ratio(0.5),
      build(choice).ratio(0.5),
    );
    assert.strictEqual(build(choice, []), null, `${choice}: no readings`);
    assert.strictEqual(build(choice, [null, NaN]), null, `${choice}: all gaps`);
    assert.strictEqual(build(choice, [4, 4, 4]), null, `${choice}: all alike`);
  }
  // Even is equal steps from the lowest to the highest.
  assert.strictEqual(build('even'), null);
  const steps = ColorSpreads.ratioOf(null, 10, 50);
  assert.deepStrictEqual([10, 30, 50].map(steps), [0, 0.5, 1]);
  // Nothing to spread at all: the middle colour, not a division by zero.
  assert.strictEqual(ColorSpreads.ratioOf(null, 10, 10)(10), 0.5);
});

test('trimmed copes with a walk that is flat but for a few spikes', () => {
  const flat = [...new Array(990).fill(0), ...new Array(10).fill(3)];
  assert.strictEqual(build('trimmed', flat), null);
});

// ── Gradients ───────────────────────────────────────────────────────────────

test('a gradient runs through its colours in even steps, and stops at its ends', () => {
  assert.strictEqual(Gradients.hex('greenRed', 0), '#00ff00');
  assert.strictEqual(Gradients.hex('greenRed', 0.5), '#ffff00');
  assert.strictEqual(Gradients.hex('greenRed', 0.75), '#ff8000');
  assert.strictEqual(Gradients.hex('greenRed', 1), '#ff0000');
  assert.strictEqual(Gradients.hex('greenRed', -3), '#00ff00');
  assert.strictEqual(Gradients.hex('greenRed', 3), '#ff0000');
  assert.strictEqual(Gradients.hex('greenRed', NaN), '#00ff00');
  assert.strictEqual(
    Gradients.css('blueRed'),
    'linear-gradient(90deg, #2166ac, #3d93db, #93c8f3, #d8d1c8, #f0a893, #df5e55, #c81428)',
  );
});

// How a colour looks: [lightness, green-red, blue-yellow] in OKLab, times 100,
// where equal distances look about equally different (Ottosson 2020). With a
// `see` matrix, as a colour-blind person sees it.
const mul = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
function look(rgb, see) {
  let c = rgb.map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  if (see) c = mul(see, c).map((v) => Math.min(1, Math.max(0, v)));
  const lms = mul(
    [
      [0.4122214708, 0.5363325363, 0.0514459929],
      [0.2119034982, 0.6806995451, 0.1073969566],
      [0.0883024619, 0.2817188376, 0.6299787005],
    ],
    c,
  ).map(Math.cbrt);
  return mul(
    [
      [21.04542553, 79.3617785, -0.40720468],
      [197.79984951, -242.8592205, 45.05937099],
      [2.59040371, 78.27717662, -80.8675766],
    ],
    lms,
  );
}
// The two kinds of red-green colour blindness (Machado et al. 2009).
const COLOUR_BLIND = {
  protan: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deutan: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
};
const apart = (a, b) => Math.hypot(...a.map((v, k) => v - b[k]));

test('gradients work for red-green colour-blind people and keep clear of the "no reading" grey', () => {
  const NO_READING = look([0x9c, 0xa3, 0xaf]);
  const smallest = (id) => {
    const colours = Array.from({ length: 31 }, (_, i) =>
      Gradients.rgb(id, i / 30),
    );
    const fromGrey = colours.map((c) => apart(look(c), NO_READING));
    const quarterApart = Object.values(COLOUR_BLIND).flatMap((see) => {
      const seen = colours.map((c) => look(c, see));
      return seen.flatMap((a, i) => seen.slice(i + 8).map((b) => apart(a, b)));
    });
    return {
      grey: Math.min(...fromGrey),
      blind: Math.min(...quarterApart),
    };
  };
  // Green to red falls short for colour-blind people: kept because people know it.
  for (const id of Object.keys(GRADIENTS).filter((g) => g !== 'greenRed')) {
    const { grey, blind } = smallest(id);
    assert.ok(grey > 7, `${id} comes within ${grey} of the grey`);
    assert.ok(
      blind > 7,
      `${id}: two readings a quarter of the scale apart look ${blind} apart`,
    );
  }
  // The measure does catch a bad one.
  assert.ok(smallest('greenRed').blind < 3);
});

test('relief shading darkens and lightens a gradient as HSL lightness does', () => {
  for (let ratio = 0; ratio <= 1; ratio += 0.05) {
    for (const light of [20, 35, 50, 55, 80]) {
      const hsl = MapColors.hslToRgb((1 - ratio) * 120, 100, light);
      Gradients.rgb('greenRed', ratio, light).forEach((c, k) => {
        near(c, hsl[k], 1, `${ratio} at lightness ${light}`);
      });
    }
  }
});

// ── In the app ──────────────────────────────────────────────────────────────

/** The demo walk open in Single view, with the app's real controls. */
async function openWalk(metric, opts) {
  const { window, mapManager, analyzer, track } = await bootWithFixture(opts);
  showSingle(window, analyzer, track);
  mapManager.renderData(analyzer, track.gpsFilterParams);
  const doc = window.document;
  const $ = (id) => doc.getElementById(id);
  const changed = (el) =>
    el.dispatchEvent(new window.Event('change', { bubbles: true }));
  const colourBy = (value) => {
    $('mapColoringMetric').value = value;
    changed($('mapColoringMetric'));
  };
  const radios = (name) => [
    ...doc.querySelectorAll(`#mapDisplayCard input[name="${name}"]`),
  ];
  const ids = (name) => radios(name).map((r) => r.value);
  const picked = (name) => radios(name).find((r) => r.checked)?.value;
  const pick = (name, value) => {
    const radio = radios(name).find((r) => r.value === value);
    radio.checked = true;
    changed(radio);
  };
  const pathColours = () => {
    const pieces = mapManager.getRenderLayers().paths;
    assert.ok(
      pieces.length > 10,
      `the path is drawn (${pieces.length} pieces)`,
    );
    return pieces.map((l) => [l._options.color, l._latlngs.length]);
  };
  const keyEl = () => {
    const el = doc.createElement('div');
    el.innerHTML = mapManager.buildLegendHtml();
    return el;
  };
  const key = () =>
    [...keyEl().querySelectorAll('.legend-labels span')].map(
      (s) => s.textContent,
    );
  const keyBar = () =>
    keyEl()
      .querySelector('.legend-gradient')
      .getAttribute('style')
      .replace(/\s+/g, '');

  // The Collective surface is painted cell by cell: keep each cell's colour.
  let cells = [];
  const getContext = window.HTMLCanvasElement.prototype.getContext;
  window.HTMLCanvasElement.prototype.getContext = function (...args) {
    const ctx = getContext.apply(this, args);
    ctx.fillRect = () => cells.push(ctx.fillStyle);
    return ctx;
  };
  const surface = () => {
    cells = [];
    mapManager.renderContours(window.AppState.collectiveManager, {
      topographySource: 'phasic',
      hillshadeStrength: 0,
    });
    assert.ok(cells.length > 100, `the surface is drawn (${cells.length})`);
    assert.ok(mapManager.contourLayers.length > 3, 'so are the contour lines');
    return {
      cells,
      lines: mapManager.contourLayers.map((l) => l._options.color),
    };
  };
  colourBy(metric);
  return {
    $,
    colourBy,
    ids,
    radios,
    picked,
    pick,
    pathColours,
    key,
    keyBar,
    surface,
    mapManager,
    AppState: window.AppState,
  };
}

test('Map Display lists every choice and starts on the defaults', async () => {
  const { ids, radios, picked } = await openWalk('phasic');
  assert.deepStrictEqual(ids('gradient'), Object.keys(GRADIENTS));
  assert.deepStrictEqual(ids('spread'), Object.keys(SPREADS));
  for (const r of radios('spread')) {
    const help = r.closest('label').nextElementSibling;
    assert.strictEqual(help.textContent, SPREADS[r.value].help);
    assert.ok(help.textContent.length > 40, `${r.value} has an explanation`);
  }
  for (const r of radios('gradient')) {
    const row = r.closest('label');
    assert.strictEqual(row.textContent, GRADIENTS[r.value].label);
    assert.ok(row.querySelector('.gradient-bar'), 'shows its colours');
  }
  assert.strictEqual(picked('gradient'), DEFAULT_GRADIENT);
  assert.strictEqual(picked('spread'), DEFAULT_SPREAD);
});

test('picking a spread recolours the path and changes the key', async () => {
  const { ids, pick, pathColours, key } = await openWalk('phasic');
  const pictures = new Set();
  const keys = {};
  for (const spread of ids('spread')) {
    pick('spread', spread);
    pictures.add(JSON.stringify(pathColours()));
    keys[spread] = key();
  }
  assert.strictEqual(pictures.size, ids('spread').length, 'all different');

  assert.deepStrictEqual(keys.even, ['0.0', '4.8 μS']);
  // The other keys also give the middle colour's reading.
  assert.strictEqual(keys.balanced.length, 3);
  assert.strictEqual(keys.balanced[0], '0.00');
  assert.match(keys.balanced[2], /^4\.7\d μS$/);
  const middle = Number(keys.balanced[1]);
  assert.ok(middle > 0.2 && middle < 2.3, `middle colour at ${middle}`);
  assert.ok(Number(keys.ranked[1]) < middle, 'ranked gets there sooner');
  assert.match(
    keys.trimmed[2],
    /^\d\.\d\d\+ μS$/,
    'readings above the top end',
  );
  assert.match(keys.usual[2], /^\d\.\d\d\+ μS$/);
  assert.strictEqual(
    keys.usual[1],
    keys.ranked[1],
    'usual = the middle reading',
  );
});

test('the gradient and the spread are independent: every pair can be used', async () => {
  const { ids, pick, picked, pathColours, key, keyBar, $ } =
    await openWalk('phasic');
  // The grey of a stretch with no reading stays as it is.
  const readings = (pieces) => pieces.filter((p) => p[0] !== '#9ca3af');
  for (const spread of ids('spread')) {
    pick('gradient', 'greenRed');
    pick('spread', spread);
    assert.strictEqual(picked('gradient'), 'greenRed', `${spread} leaves it`);
    assert.strictEqual($('gradientChoices').disabled, false);
    const green = pathColours();
    const greenKey = key();
    assert.ok(readings(green).every((p) => p[0].startsWith('hsl(')));
    assert.match(keyBar(), /hsl\(120/);

    pick('gradient', 'blueRed');
    assert.strictEqual(picked('spread'), spread, 'and the other way round');
    const blue = pathColours();
    assert.ok(readings(blue).every((p) => /^#[0-9a-f]{6}$/.test(p[0])));
    assert.match(
      keyBar(),
      /#2166ac,#3d93db,#93c8f3,#d8d1c8,#f0a893,#df5e55,#c81428/,
    );
    // The same pieces of path and the same numbers, only in new colours.
    const lengths = (pieces) => pieces.map((p) => p[1]);
    assert.deepStrictEqual(lengths(blue), lengths(green));
    assert.deepStrictEqual(key(), greenKey);
  }
});

test('Collective view follows both choices: surface, contour lines and key', async () => {
  const { ids, pick, picked, surface, key, keyBar, AppState } =
    await openWalk('phasic');
  AppState.viewMode = 'collective';
  const pictures = new Set();
  for (const spread of ids('spread')) {
    pick('gradient', 'greenRed');
    pick('spread', spread);
    const green = surface();
    const greenKey = key();
    assert.strictEqual(greenKey.length, spread === 'even' ? 2 : 3);
    assert.match(keyBar(), /#00ff00,#ffff00,#ff0000/);

    pick('gradient', 'blueRed');
    const blue = surface();
    assert.deepStrictEqual(key(), greenKey);
    assert.match(
      keyBar(),
      /#2166ac,#3d93db,#93c8f3,#d8d1c8,#f0a893,#df5e55,#c81428/,
    );
    // Every cell and contour line has changed colour, and none is missing.
    const shared = (a, b) => [...new Set(a)].filter((c) => new Set(b).has(c));
    for (const part of ['cells', 'lines']) {
      assert.strictEqual(blue[part].length, green[part].length);
      assert.deepStrictEqual(shared(blue[part], green[part]), [], part);
    }
    assert.ok(new Set(blue.cells).size > 20, 'a range of colours');
    pictures.add(JSON.stringify(blue.cells));
    pictures.add(JSON.stringify(blue.lines));
  }
  assert.strictEqual(pictures.size, 2 * ids('spread').length, 'all different');
  // The choices carry over to Single view.
  AppState.viewMode = 'single';
  assert.strictEqual(picked('gradient'), 'blueRed');
});

test('the SVG export paints the Collective surface in the same colours as the map', async () => {
  const { ids, pick, surface, mapManager, AppState } = await openWalk('phasic');
  const { GSRMapExporter } = await import('../../src/map/map_exporter.mjs');
  const ctx = {
    mgr: mapManager,
    project: (p) => ({ x: p.lng ?? p.lon ?? p[1], y: p.lat ?? p[0] }),
  };
  const fills = (parts) =>
    new Set(parts.map((p) => p.match(/fill="(#[0-9a-f]{6})"/)[1]));
  AppState.viewMode = 'collective';
  const bandPictures = new Set();
  for (const gradient of ids('gradient')) {
    pick('gradient', gradient);
    for (const spread of ids('spread')) {
      pick('spread', spread);
      const onMap = new Set(
        surface().cells.map(
          (c) =>
            `#${c
              .match(/\d+/g)
              .map((n) => Number(n).toString(16).padStart(2, '0'))
              .join('')}`,
        ),
      );
      const data = mapManager.surfaceData;
      const cells = fills(GSRMapExporter._buildVectorMesh(ctx, data));
      assert.ok(cells.size > 20, 'a range of colours');
      const strays = [...cells].filter((c) => !onMap.has(c));
      assert.deepStrictEqual(strays, [], `${gradient}, ${spread}`);
      const bands = fills(GSRMapExporter._buildVectorIsobands(ctx, data));
      bandPictures.add([...bands].join());
    }
  }
  assert.strictEqual(
    bandPictures.size,
    ids('gradient').length * ids('spread').length,
    'the filled bands follow both choices too',
  );
});

test('the choices are greyed out, with a note, for colourings with fixed colours', async () => {
  const { $, colourBy, pick, pathColours, key, mapManager, AppState } =
    await openWalk('phasic');
  const greyed = () => [
    $('spreadChoices').disabled,
    $('gradientChoices').disabled,
    !$('mapColoursNote').hidden,
  ];
  assert.deepStrictEqual(greyed(), [false, false, false]);
  colourBy('hdopQuality');
  assert.deepStrictEqual(greyed(), [true, true, true]);
  assert.strictEqual(key().length, 2);
  const before = pathColours();
  pick('spread', 'ranked');
  pick('gradient', 'blueRed');
  assert.deepStrictEqual(pathColours(), before);
  // The Collective surface has its own menu, so they apply there all the same.
  AppState.viewMode = 'collective';
  AppState.emit('map:rendered');
  assert.deepStrictEqual(greyed(), [false, false, false]);
  AppState.viewMode = 'single';
  colourBy('tonic');
  assert.deepStrictEqual(greyed(), [false, false, false]);
  assert.strictEqual(mapManager.spread, 'ranked');
});

test('every colouring the choices apply to is a continuous one that takes a gradient', async () => {
  const { $ } = await openWalk('phasic');
  const metrics = [...$('mapColoringMetric').options].map((o) => o.value);
  const lut = (m, g) => MapColors.getColorLut(m, 0, 1, g);
  for (const m of MapColors.CHOICE_METRICS) {
    assert.ok(metrics.includes(m), `${m} is in the colouring menu`);
    assert.ok(
      !MapColors.isDiscreteMetric(m),
      `${m} is not a set of categories`,
    );
    assert.strictEqual(new Set(lut(m, 'blueRed')).size, 30, m);
    assert.notDeepStrictEqual(lut(m, 'blueRed'), lut(m));
  }
  for (const m of metrics.filter((m) => !MapColors.CHOICE_METRICS.has(m))) {
    assert.deepStrictEqual(lut(m, 'blueRed'), lut(m), `${m} keeps its own`);
  }
});

test('a new entry in either list needs nothing else: panel, maps and key pick it up', async () => {
  // The app's own copies of the lists: a booted app loads its files afresh.
  const beforeSetup = async () => {
    const lists = {
      ...(await import('../../src/map/gradients.mjs')),
      ...(await import('../../src/map/color_spreads.mjs')),
    };
    lists.GRADIENTS.test = {
      label: 'Test colours',
      stops: [
        [0, 0, 0],
        [0, 0, 255],
        [0, 255, 255],
        [255, 255, 255],
      ],
    };
    lists.SPREADS.test = {
      label: 'Test spread',
      help: 'Only two colours: the lower half of the range and the upper half.',
      build: (sorted) => {
        const half = (sorted[0] + sorted[sorted.length - 1]) / 2;
        return { ratio: (v) => (v < half ? 0 : 1) };
      },
    };
  };
  const { ids, pick, pathColours, surface, keyBar, key, AppState } =
    await openWalk('phasic', { beforeSetup });
  assert.ok(ids('gradient').includes('test'));
  assert.ok(ids('spread').includes('test'));
  pick('gradient', 'test');
  pick('spread', 'test');
  // First and last of the path's thirty colours, plus "no reading" grey.
  const used = new Set(pathColours().map((p) => p[0]));
  used.delete('#9ca3af');
  assert.deepStrictEqual([...used].sort(), ['#00000d', '#f2ffff']);
  assert.match(keyBar(), /#000000,#0000ff,#00ffff,#ffffff/);
  assert.strictEqual(key().length, 3);
  AppState.viewMode = 'collective';
  assert.deepStrictEqual([...new Set(surface().cells)].sort(), [
    'rgb(0, 0, 0)',
    'rgb(255, 255, 255)',
  ]);
});

test('legend decimal precision follows the visible trimmed scale, not an untrimmed spike', async () => {
  const { key, mapManager } = await openWalk('phasic');
  const values = [
    ...Array.from({ length: 99 }, (_, i) => 0.1 + (4.4 * i) / 98),
    200,
  ];
  mapManager._legendMinVal = 0.1;
  mapManager._legendMaxVal = 200;
  mapManager._legendScale = ColorSpreads.scaleFor('trimmed', values);
  const labels = key();
  assert.strictEqual(labels.length, 3);
  for (const label of labels) {
    assert.match(
      label,
      /^[≤]?\d+\.\d{2}\+?( μS)?$/,
      `expected 2 decimals instead of integer collapse: ${label}`,
    );
  }
});

test('hdopQuality draws lost-fix sentinels grey and keeps them out of the scale and overlap mean', async () => {
  const { GSR_CONST } = require('../../src/core/constants.mjs');
  const { GSRMapPath } = await import('../../src/map/manager/path.mjs');
  const prevGsrConst = global.GSR_CONST;
  const prevL = global.L;
  global.GSR_CONST = GSR_CONST;
  const drawn = [];
  global.L = {
    polyline: (latlngs, options) => ({ latlngs, options }),
  };
  try {
    const mm = Object.create(GSRMapPath.prototype);
    mm.activeColoringMetric = 'hdopQuality';
    mm.spread = 'balanced';
    mm.map = null;
    mm._overlapRadiusMetres = () => 20;
    mm._attachTrackLayer = (_track, layer) => drawn.push(layer);
    mm.updateLegend = () => {};

    // First visit has a lost-fix sentinel (99.9 / 100) right at the same spot
    // revisited 60 s later with a good fix (1.2).
    const drawPoints = [
      { lat: 51.5, lon: -0.1, time: 0, origIdx: 0, hdop: 1.0 },
      { lat: 51.50002, lon: -0.1, time: 1, origIdx: 1, hdop: 99.9 },
      { lat: 51.50004, lon: -0.1, time: 2, origIdx: 2, hdop: 100 },
      { lat: 51.50006, lon: -0.1, time: 3, origIdx: 3, hdop: 4.0 },
      { lat: 51.50002, lon: -0.1, time: 65, origIdx: 4, hdop: 1.2 },
      { lat: 51.5, lon: -0.1, time: 66, origIdx: 5, hdop: 1.0 },
    ];
    mm._renderPathSegments(drawPoints, 5, { raw: [] }, null);

    assert.strictEqual(mm._legendMinVal, 1.0);
    assert.strictEqual(mm._legendMaxVal, 4.0);

    const grey = drawn.filter((l) => l.options.color === '#9ca3af');
    assert.ok(grey.length >= 1, 'lost-fix stretch is drawn grey');

    // The revisit over (51.50002, -0.1) has hdop 1.2 (and 99.9 excluded), so it
    // must stay green, not be pulled red by averaging 99.9.
    const revisit = drawn.find(
      (l) =>
        l.latlngs.some((ll) => ll[0] === 51.50002) &&
        l.options.color !== '#9ca3af' &&
        l.latlngs.some((ll) => ll[0] === 51.5 && ll !== l.latlngs[0]),
    );
    const revisitSeg =
      revisit ||
      drawn.find(
        (l) =>
          l.options.color !== '#9ca3af' &&
          l.latlngs[l.latlngs.length - 1][0] === 51.5 &&
          l.latlngs.length >= 2,
      );
    assert.ok(revisitSeg, 'found valid revisit segment');
    const hueMatch = revisitSeg.options.color.match(/^hsl\(([\d.]+)/);
    assert.ok(hueMatch, `expected HSL colour, got ${revisitSeg.options.color}`);
    assert.ok(
      Number(hueMatch[1]) > 80,
      `revisit should remain green, got ${revisitSeg.options.color}`,
    );
  } finally {
    global.L = prevL;
    global.GSR_CONST = prevGsrConst;
  }
});
