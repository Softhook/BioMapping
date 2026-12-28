/**
 * A small change redraws only what it changes: a peak or hotspot slider, an
 * excluded peak in the table, and the collective surface's contours and
 * opacity. On the real index.html, with a map that records its layers.
 *
 * Run: node --test tests/app/test_partial_redraws.js
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');

const FIXTURE_CSV = fs.readFileSync(
  path.join(__dirname, '../../fixtures/default_processed.csv'),
  'utf8',
);

function suppressRfFluidLifecycle(window) {
  window.RFFluidRenderer.prototype._initCanvas = () => {};
  window.RFFluidRenderer.prototype._bindEvents = () => {};
}

function installRecordingLeaflet(window) {
  suppressRfFluidLifecycle(window);
  let nextId = 1;
  const makeLayer = (kind) => ({
    _gsrId: nextId++,
    _isGroup: false,
    _gsrKind: kind || 'layer',
    _opacity: 1,
    addTo(m) {
      m.addLayer(this);
      return this;
    },
    remove() {
      return this;
    },
    bindPopup() {
      return this;
    },
    bindTooltip() {
      return this;
    },
    setZIndexOffset() {
      return this;
    },
    setOpacity(v) {
      this._opacity = v;
      return this;
    },
    setLatLng() {
      return this;
    },
    on() {
      return this;
    },
    openPopup() {
      return this;
    },
  });

  const makeGroup = () => ({
    _gsrId: nextId++,
    _isGroup: true,
    _children: new Map(),
    addLayer(child) {
      this._children.set(child._gsrId, child);
      return this;
    },
    removeLayer(child) {
      this._children.delete(child._gsrId);
      return this;
    },
    hasLayer(child) {
      return this._children.has(child._gsrId);
    },
    addTo(m) {
      m.addLayer(this);
      return this;
    },
    remove() {
      return this;
    },
    getLayers() {
      return [...this._children.values()];
    },
    eachLayer(fn) {
      this._children.forEach(fn);
    },
  });

  const layersOnMap = new Set();
  const panes = new Map();
  const map = {
    _container: window.document.getElementById('map'),
    getPane(name) {
      return panes.get(name) || null;
    },
    createPane(name) {
      const el = window.document.createElement('div');
      panes.set(name, el);
      return el;
    },
    addLayer(layer) {
      layersOnMap.add(layer);
      return this;
    },
    removeLayer(layer) {
      layersOnMap.delete(layer);
      return this;
    },
    hasLayer(layer) {
      return layersOnMap.has(layer);
    },
    latLngToLayerPoint() {
      return { x: 10, y: 20 };
    },
    fitBounds() {},
    setView() {
      return this;
    },
    getBounds() {
      return {
        contains: () => true,
        pad: () => ({
          getNorthWest: () => ({ lat: 0, lon: 0 }),
          getSouthEast: () => ({ lat: 0, lon: 0 }),
        }),
      };
    },
    getSize() {
      return { x: 800, y: 600 };
    },
    containerPointToLatLng: () => ({ lat: 0, lng: 0 }),
    getZoom: () => 15,
    getContainer() {
      return window.document.createElement('div');
    },
    invalidateSize() {},
    on() {},
    remove() {},
  };

  class FakeControl {
    constructor(options) {
      this.options = options || {};
    }
    _onAdd() {
      return window.document.createElement('div');
    }
    addTo(m) {
      m.addLayer(this);
      this._container = this._onAdd();
      return this;
    }
    getContainer() {
      return this._container;
    }
    getPosition() {
      return this.options.position;
    }
  }
  FakeControl.extend = (proto) => {
    class C extends FakeControl {}
    Object.keys(proto).forEach((k) => {
      C.prototype[k] = proto[k];
    });
    return C;
  };

  window.L = {
    map: () => map,
    layerGroup: makeGroup,
    polyline: (latlngs, opts) => {
      const l = makeLayer('path');
      l._latlngs = latlngs;
      l._options = opts;
      return l;
    },
    polygon: (latlngs, opts) => {
      const l = makeLayer('cluster');
      l._latlngs = latlngs;
      l._options = opts;
      return l;
    },
    marker: (latlng, opts) => {
      const l = makeLayer('marker');
      l._latlng = latlng;
      l._options = opts;
      return l;
    },
    tileLayer: () => makeLayer('tile'),
    imageOverlay: (url, bounds, opts) => {
      const l = makeLayer('surface');
      l._url = url;
      l._bounds = bounds;
      l._options = opts;
      return l;
    },
    featureGroup: (layers) => {
      const g = makeGroup();
      for (const l of layers || []) g.addLayer(l);
      g.getBounds = () => ({
        getNorthWest: () => ({ lat: 0, lon: 0 }),
        getSouthEast: () => ({ lat: 0, lon: 0 }),
      });
      return g;
    },
    CircleMarker: {
      extend: () =>
        function PeakDot(latlng, opts) {
          const l = makeLayer('marker');
          l._latlng = latlng;
          l._options = opts;
          return l;
        },
    },
    divIcon: (opts) => opts || {},
    icon: (opts) => opts || {},
    DomUtil: {
      create: (tag, className) => {
        const el = window.document.createElement(tag);
        if (className) el.className = className;
        return el;
      },
      setTransform() {},
    },
    Control: FakeControl,
  };
  return { map };
}

test('a peak or hotspot slider redraws the dots it changes and leaves the drawn path alone', async () => {
  const { window } = await bootApp();
  installRecordingLeaflet(window);
  window.setup();

  const TM = window.GSRTrackManager;
  TM._addParsedTrack(FIXTURE_CSV, 'p1', 'p1.csv');
  TM.switchActiveTrack('p1');
  const track = window.AppState.activeTrack;
  const pathLayersBefore = track.layerGroup
    .getLayers()
    .filter((l) => l._gsrKind === 'path');
  assert.ok(pathLayersBefore.length > 0, 'initial path layers exist');

  window.AppState.sliders.peakThreshold.value = '0.02';
  track.filterParams = window.GSRStorage.readGsrSliderValues();
  window.GSRUI.runAnalysis({ tableLater: true, peaksOnly: true });

  const pathLayersAfterPeaksOnly = track.layerGroup
    .getLayers()
    .filter((l) => l._gsrKind === 'path');
  assert.deepStrictEqual(
    pathLayersAfterPeaksOnly,
    pathLayersBefore,
    'peaksOnly on gsr coloring preserves path layer instances',
  );

  // Updating Hotspot Ratio leaves both path and regular peak markers intact,
  // while refreshing hotspot markers.
  const peakLayersBefore = track.layerGroup
    .getLayers()
    .filter((l) => l._gsrKind === 'peak');
  const hotspotLayersBefore = track.layerGroup
    .getLayers()
    .filter((l) => l._gsrKind === 'hotspot');
  window.AppState.sliders.hotspotPercentile.value = '20';
  track.filterParams = window.GSRStorage.readGsrSliderValues();
  window.GSRUI.updateHotspotRatio();

  assert.deepStrictEqual(
    track.layerGroup.getLayers().filter((l) => l._gsrKind === 'path'),
    pathLayersBefore,
    'updateHotspotRatio preserves path layers',
  );
  assert.deepStrictEqual(
    track.layerGroup.getLayers().filter((l) => l._gsrKind === 'peak'),
    peakLayersBefore,
    'updateHotspotRatio preserves peak dot layers',
  );
  assert.notDeepStrictEqual(
    track.layerGroup.getLayers().filter((l) => l._gsrKind === 'hotspot'),
    hotspotLayersBefore,
    'updateHotspotRatio rebuilds hotspot layers',
  );

  // Peak-dependent coloring metrics must still rebuild the path on peaksOnly.
  window.AppState.mapManager.activeColoringMetric = 'peakDensity';
  window.GSRUI.runAnalysis({ tableLater: true, peaksOnly: true });
  const pathLayersAfterDensity = track.layerGroup
    .getLayers()
    .filter((l) => l._gsrKind === 'path');
  assert.notDeepStrictEqual(
    pathLayersAfterDensity,
    pathLayersBefore,
    'peakDensity coloring rebuilds path when peaks change',
  );
});

test('the peaks table changes an excluded row in place, and waits while it is shut or a slider key is held', async (t) => {
  const { window } = await bootApp();
  window.Element.prototype.scrollIntoView = () => {};
  window.setup();
  const TM = window.GSRTrackManager;
  TM._addParsedTrack(FIXTURE_CSV, 'e1', 'e1.csv');
  TM.switchActiveTrack('e1');

  const doc = window.document;
  const siblingRow = doc.getElementById('peakRow-1');
  const siblingBox = siblingRow.querySelector('.peak-label-input');
  assert.ok(siblingRow && siblingBox, 'initial peak rows are rendered');

  const countBefore = Number(doc.getElementById('statPeakCount').innerText);
  window.GSRUI.togglePeakExclusion(0);
  const row0 = doc.getElementById('peakRow-0');
  assert.ok(row0.classList.contains('excluded-row'));
  assert.strictEqual(
    row0.querySelector('.btn-exclude').getAttribute('title'),
    'Include peak',
  );
  assert.ok(row0.querySelector('.btn-exclude i').classList.contains('fa-plus'));
  assert.strictEqual(
    doc.getElementById('peakRow-1'),
    siblingRow,
    'toggling exclusion keeps sibling rows untouched in the DOM',
  );
  assert.strictEqual(
    doc.getElementById('peakRow-1').querySelector('.peak-label-input'),
    siblingBox,
    'toggling exclusion keeps sibling label boxes untouched',
  );
  assert.strictEqual(
    Number(doc.getElementById('statPeakCount').innerText),
    countBefore - 1,
    'stat peak count updates alongside in-place exclusion toggle',
  );

  // When sorted by excluded, toggling reorders the row in place.
  window.GSRUI.sortPeaksTable('excluded');
  window.GSRUI.togglePeakExclusion(0); // include peak 0 again
  const rowIds = [...doc.querySelectorAll('#peaksTable tbody tr')].map(
    (r) => r.id,
  );
  assert.strictEqual(
    rowIds[0],
    'peakRow-0',
    're-included peak moves to front under excluded ascending sort',
  );

  // Collapsed #eventsPanel marks table dirty instead of rebuilding rows.
  const eventsPanel = doc.getElementById('eventsPanel');
  const collapseBtn = doc.getElementById('btnEventsCollapse');
  collapseBtn.click();
  assert.ok(eventsPanel.classList.contains('collapsed'));

  let updateTableCalls = 0;
  const origUpdatePeaksTable = window.GSRUI.updatePeaksTable;
  window.GSRUI.updatePeaksTable = function (...args) {
    updateTableCalls++;
    return origUpdatePeaksTable.apply(this, args);
  };
  window.GSRUI.runAnalysis();
  assert.strictEqual(
    updateTableCalls,
    0,
    'runAnalysis skips rebuilding peaks table while #eventsPanel is collapsed',
  );
  assert.strictEqual(window.GSRUI._peaksTableDirty, true);

  // Expanding via collapse button or focusOnPeak(idx, 'map') syncs the dirty table.
  collapseBtn.click();
  assert.strictEqual(updateTableCalls, 1);
  assert.strictEqual(window.GSRUI._peaksTableDirty, false);

  collapseBtn.click();
  window.GSRUI.runAnalysis();
  assert.strictEqual(window.GSRUI._peaksTableDirty, true);
  window.GSRUI.focusOnPeak(0, 'map');
  assert.ok(!eventsPanel.classList.contains('collapsed'));
  assert.strictEqual(updateTableCalls, 2);
  assert.ok(doc.getElementById('peakRow-0').classList.contains('active-row'));

  // From here the test moves the clock and draws the frames itself: with real
  // waits, a slow computer reaches the table's 200 ms pause too early.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let frames = [];
  window.requestAnimationFrame = (callback) => frames.push(callback);
  const drawFrame = () => {
    const due = frames;
    frames = [];
    for (const callback of due) callback();
  };
  const peakSlider = doc.getElementById('peakThreshold');
  const key = (type, name) =>
    peakSlider.dispatchEvent(
      new window.KeyboardEvent(type, { key: name, bubbles: true }),
    );
  const step = () => {
    peakSlider.value = String(parseFloat(peakSlider.value) + 0.01);
    peakSlider.dispatchEvent(new window.Event('input', { bubbles: true }));
    drawFrame(); // the analysis, which leaves the table waiting
    peakSlider.dispatchEvent(new window.Event('change', { bubbles: true }));
    drawFrame(); // the table, if the slider was let go
  };

  // Holding ArrowRight on a GSR slider defers full table rebuild until keyup.
  updateTableCalls = 0;
  key('keydown', 'ArrowRight');
  for (let i = 0; i < 3; i++) {
    step();
    t.mock.timers.tick(199);
  }
  assert.strictEqual(
    updateTableCalls,
    0,
    'change fired during held arrow key does not immediately rebuild table',
  );
  key('keyup', 'ArrowRight');
  drawFrame();
  assert.strictEqual(
    updateTableCalls,
    1,
    'releasing the held arrow key flushes the table rebuild',
  );
  t.mock.timers.tick(1000);
  assert.strictEqual(updateTableCalls, 1, 'and it is not rebuilt again later');

  // A pause with the key still down: the table catches up after 200 ms.
  key('keydown', 'ArrowRight');
  step();
  t.mock.timers.tick(199);
  assert.strictEqual(updateTableCalls, 1, 'still waiting');
  t.mock.timers.tick(1);
  assert.strictEqual(updateTableCalls, 2, 'rebuilt once the steps pause');
  key('keyup', 'ArrowRight');
  drawFrame();
  assert.strictEqual(updateTableCalls, 2, 'nothing left to flush');

  // Non-stepping modifier keydown without keyup must not block subsequent mouse change flush.
  key('keydown', 'Meta');
  step();
  assert.strictEqual(
    updateTableCalls,
    3,
    'non-stepping Meta keydown does not block change flush',
  );
});

test('the collective surface can change its contours or opacity without redrawing every walk', async () => {
  const { window } = await bootApp();
  installRecordingLeaflet(window);

  // Capture ImageData written by renderContours() into a real-shaped stub.
  let lastPutImageData = null;
  window.HTMLCanvasElement.prototype.getContext = () => ({
    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(imgData) {
      lastPutImageData = imgData;
    },
    fillStyle: '',
    fillRect() {},
  });
  window.HTMLCanvasElement.prototype.toDataURL = () =>
    'data:image/png;base64,AA==';

  window.setup();

  const TM = window.GSRTrackManager;
  TM._addParsedTrack(FIXTURE_CSV, 'c1', 'c1.csv');
  TM._addParsedTrack(FIXTURE_CSV, 'c2', 'c2.csv');
  window.document.getElementById('btnCollectiveView').click();
  window.GSRUI.runAnalysis();
  window.GSRUI.cancelCollectiveMapUpdate();

  const mm = window.AppState.mapManager;
  mm.renderCollectiveData(window.AppState.collectiveManager, {
    gridResolution: 12,
    contourLevels: 4,
    surfaceOpacity: 0.4,
    topographySource: 'gsr',
    showShadedSurface: true,
    normalizeZScore: false,
  });

  const t1 = window.AppState.collectiveManager.getTrack('c1');
  const pathLayersBefore = t1.layerGroup
    .getLayers()
    .filter((l) => l._gsrKind === 'collectivePath');
  const peakLayersBefore = t1.layerGroup
    .getLayers()
    .filter((l) => l._gsrKind === 'collectivePeak');
  assert.ok(pathLayersBefore.length > 0 && peakLayersBefore.length > 0);
  assert.ok(
    lastPutImageData?.data.some((v, idx) => idx % 4 === 3 && v === 255),
  );

  const overlayBefore = mm.surfaceOverlay;
  lastPutImageData = null;
  mm.setSurfaceOpacity(0.75);
  assert.strictEqual(mm.surfaceOverlay, overlayBefore);
  assert.strictEqual(mm.surfaceOverlay._opacity, 0.75);
  assert.strictEqual(
    lastPutImageData,
    null,
    'setSurfaceOpacity does not redraw surface',
  );

  // Contour refresh updates contours and image overlay without touching per-track layers.
  mm.refreshCollectiveContours(window.AppState.collectiveManager, {
    gridResolution: 12,
    contourLevels: 6,
    surfaceOpacity: 0.75,
    topographySource: 'gsr',
    showShadedSurface: true,
    normalizeZScore: false,
  });
  assert.notStrictEqual(mm.surfaceOverlay, overlayBefore);
  assert.ok(
    lastPutImageData,
    'refreshCollectiveContours painted via putImageData',
  );
  assert.deepStrictEqual(
    t1.layerGroup.getLayers().filter((l) => l._gsrKind === 'collectivePath'),
    pathLayersBefore,
    'refreshCollectiveContours preserves collectivePath layers',
  );
  assert.deepStrictEqual(
    t1.layerGroup.getLayers().filter((l) => l._gsrKind === 'collectivePeak'),
    peakLayersBefore,
    'refreshCollectiveContours preserves collectivePeak layers',
  );

  // If Single View layers replaced collective layers (or active track set changed),
  // refreshCollectiveContours falls back to a full renderCollectiveData().
  mm.renderData(t1.analyzer, t1.gpsFilterParams);
  assert.strictEqual(mm._lastCollectiveSignature, null);
  let fallbackCalled = 0;
  const origRenderCollective = mm.renderCollectiveData;
  mm.renderCollectiveData = function (...args) {
    fallbackCalled++;
    return origRenderCollective.apply(this, args);
  };
  mm.refreshCollectiveContours(window.AppState.collectiveManager, {
    gridResolution: 12,
    contourLevels: 6,
    surfaceOpacity: 0.75,
    topographySource: 'gsr',
    showShadedSurface: true,
    normalizeZScore: false,
  });
  assert.strictEqual(
    fallbackCalled,
    1,
    'refreshCollectiveContours falls back when collective layers are not current',
  );
});

test('moving the hotspot slider changes how many hotspots there are', async () => {
  const { window } = await bootApp();
  installRecordingLeaflet(window);
  window.setup();
  const TM = window.GSRTrackManager;
  TM._addParsedTrack(FIXTURE_CSV, 'h1', 'h1.csv');
  TM.switchActiveTrack('h1');
  const { analyzer, activeTrack } = window.AppState;
  const hotspotsAt = (percent) => {
    window.AppState.sliders.hotspotPercentile.value = String(percent);
    activeTrack.filterParams = window.GSRStorage.readGsrSliderValues();
    window.GSRUI.updateHotspotRatio();
    return analyzer.memorableEvents.length;
  };
  const few = hotspotsAt(2);
  const many = hotspotsAt(20);
  assert.ok(few >= 1 && many > few, `${few} at 2%, ${many} at 20%`);
});
