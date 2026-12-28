/**
 * Streets drawn in Street view count as unsaved work: closing the page or
 * opening another project asks first, until the project has been saved.
 */
const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');
const { StreetStrip } = require('../../src/spatial/street_strip.mjs');

const SAVED = {
  streets: [
    {
      name: 'High Street',
      mode: 'straight',
      points: [
        [51.5, -0.1],
        [51.5, -0.095],
      ],
    },
    {
      name: 'Low Street',
      mode: 'straight',
      points: [
        [51.51, -0.1],
        [51.51, -0.095],
      ],
    },
  ],
  activeIndex: 0,
};

async function bootWithStreets() {
  const { window, document } = await bootApp();
  window.setup();
  const street = window.GSRStreetView;
  street._bindOnce();
  street.importStreets(SAVED);
  const leaveAsks = () => {
    const e = new window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };
  return { window, document, street, leaveAsks };
}

test('streets from a project count as saved until one is changed', async () => {
  const { window, document, street, leaveAsks } = await bootWithStreets();
  assert.strictEqual(leaveAsks(), false);

  const changes = {
    rename: () => {
      const box = /** @type {HTMLInputElement} */ (
        document.getElementById('streetNameInput')
      );
      box.value = 'Long Lane';
      box.dispatchEvent(new window.Event('input', { bubbles: true }));
    },
    'swap ends': () => document.getElementById('btnStreetSwap').click(),
    delete: () => {
      document.getElementById('btnStreetDelete').click();
      document.getElementById('btnStreetDelete').click();
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    street.importStreets(SAVED);
    assert.strictEqual(leaveAsks(), false, `before ${name}`);
    change();
    assert.strictEqual(leaveAsks(), true, `after ${name}`);
  }

  // With every street deleted there is nothing left to lose.
  document.getElementById('btnStreetDelete').click();
  document.getElementById('btnStreetDelete').click();
  assert.strictEqual(street.streets.length, 0);
  assert.strictEqual(leaveAsks(), false);
});

test('drawing a street, moving a point and changing how it follows the road are unsaved work too', async () => {
  const { document, street, leaveAsks } = await bootWithStreets();
  const real = { _frame: street._frame, _layers: street._layers };
  street._frame = StreetStrip.frame({ lat: 51.5, lon: -0.1 });
  const realMarker = L.marker;
  const drag = {};
  L.marker = () => {
    const m = {
      addTo: () => m,
      on: (event, run) => {
        drag[event] = run;
        return m;
      },
      getLatLng: () => ({ lat: 51.502, lng: -0.1 }),
    };
    return m;
  };
  const changes = {
    draw: () => {
      street._drawMode = 'straight';
      street._drawing = {
        points: [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
        ],
      };
      street._finishDraw();
      assert.strictEqual(street.streets.length, 3);
    },
    'move a point': () => {
      const s = street.streets[0];
      street._layers = { hl: { clearLayers() {} } };
      street._addHandle({}, s, s.points[0], 0);
      drag.dragend();
      street._layers = real._layers;
      assert.strictEqual(s.points[0].lat, 51.502);
    },
    'follow the road': () => {
      document.getElementById('streetModeRoad').click();
      assert.strictEqual(street._active().mode, 'road');
    },
  };
  try {
    for (const [name, change] of Object.entries(changes)) {
      street.importStreets(SAVED);
      street._syncModeButtons('straight');
      assert.strictEqual(leaveAsks(), false, `before ${name}`);
      change();
      assert.strictEqual(leaveAsks(), true, `after ${name}`);
    }
  } finally {
    Object.assign(street, real);
    L.marker = realMarker;
  }
});

test('opening a project says when streets would be lost, even with no walks loaded', async () => {
  const { window, street } = await bootWithStreets();
  const { GSRNotices, AppState, GSRCollectiveProject } = window;
  const realDialog = GSRNotices.dialog;
  const realZip = globalThis.JSZip;
  const asked = [];
  GSRNotices.dialog = async (d) => {
    asked.push(d.message);
    return null;
  };
  globalThis.JSZip = { loadAsync: async () => ({ file: () => null }) };
  try {
    AppState.collectiveManager.tracks = [];
    street._unsaved = true;
    await GSRCollectiveProject.importProject({ name: 'p.zip' });
    AppState.collectiveManager.tracks = [{ id: 'a', hasUnsavedLabels: true }];
    await GSRCollectiveProject.importProject({ name: 'p.zip' });
    street.markStreetsSaved();
    await GSRCollectiveProject.importProject({ name: 'p.zip' });
    AppState.collectiveManager.tracks = [{ id: 'a' }];
    await GSRCollectiveProject.importProject({ name: 'p.zip' });
  } finally {
    AppState.collectiveManager.tracks = [];
    GSRNotices.dialog = realDialog;
    globalThis.JSZip = realZip;
  }
  const lost = asked.map((m) => m.match(/tracks\. (.*lost\.)/)?.[1] ?? '');
  assert.deepStrictEqual(lost, [
    'Streets that you have not saved will be lost.',
    'Streets, labels, photos or voice notes that you have not saved will be lost.',
    'Labels, photos or voice notes that you have not saved will be lost.',
    '',
  ]);
  assert.strictEqual(street.streets.length, 2, 'Cancel keeps the streets');
});

test('saving the project settles the streets; a save box that was cancelled does not', async () => {
  const { window, street, leaveAsks } = await bootWithStreets();
  const { AppState, GSRFileSaver, GSRCollectiveProject } = window;
  const realSave = GSRFileSaver.saveFile;
  const realZip = globalThis.JSZip;
  globalThis.JSZip = require('jszip');
  AppState.collectiveManager.tracks = [
    {
      id: 'a',
      name: 'walk',
      analyzer: { filtered: [1], raw: [], exportToCSV: () => 'timestamp\n' },
      mediaItems: [],
    },
  ];
  try {
    street._unsaved = true;
    GSRFileSaver.saveFile = async () => false;
    assert.strictEqual(await GSRCollectiveProject.exportProject(), false);
    assert.strictEqual(street.hasUnsavedStreets(), true);

    GSRFileSaver.saveFile = async () => true;
    assert.strictEqual(await GSRCollectiveProject.exportProject(), true);
    assert.strictEqual(street.hasUnsavedStreets(), false);
    AppState.collectiveManager.tracks = [];
    assert.strictEqual(leaveAsks(), false);
  } finally {
    AppState.collectiveManager.tracks = [];
    GSRFileSaver.saveFile = realSave;
    globalThis.JSZip = realZip;
  }
});
