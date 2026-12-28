/**
 * A recording with no GPS: it is recognised as one, and the map panel closes
 * for it and opens again for a walk with positions.
 *
 * Run: node --test tests/app/test_no_gps_recording.js
 */
const assert = require('node:assert');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
global.window = global;
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
const { GSRUI } = require('../../src/ui/ui.mjs');

test('GSRAnalyzer.hasSpatialData correctly identifies tracks with and without GPS', () => {
  // A recording with GSR only (no GPS columns), like a bench test.
  const noGps = new GSRAnalyzer();
  const rows = ['timestamp,gsr_raw'];
  for (let i = 0; i < 50; i++)
    rows.push(`${(i / 10).toFixed(1)},${5 + i * 0.01}`);
  noGps.parseCSV(rows.join('\n'));
  assert.strictEqual(
    noGps.hasSpatialData,
    false,
    'a GSR-only recording has no spatial data',
  );

  const aDemo = new GSRAnalyzer();
  const demoCsv = fs.readFileSync(
    path.join(__dirname, '../../fixtures/default_processed.csv'),
    'utf8',
  );
  aDemo.parseCSV(demoCsv);
  assert.strictEqual(aDemo.hasSpatialData, true, 'demo track has spatial data');
});

test('GSRUI.syncMapPanelForSpatialData collapses map window for tracks with no spatial data and restores when auto-collapsed', () => {
  const classListSet = new Set();
  const dataset = {};
  const mockMapPanel = {
    classList: {
      contains: (cls) => classListSet.has(cls),
      add: (cls) => classListSet.add(cls),
      remove: (cls) => classListSet.delete(cls),
      toggle: (cls, force) => {
        if (force === undefined) force = !classListSet.has(cls);
        if (force) classListSet.add(cls);
        else classListSet.delete(cls);
        return classListSet.has(cls);
      },
    },
    dataset,
  };

  const origDocument = global.document;
  global.document = {
    getElementById: (id) => (id === 'mapPanel' ? mockMapPanel : null),
  };
  const { AppState } = require('../../src/core/app_state.mjs');
  const origManager = AppState.collectiveManager;

  try {
    const nonSpatialTrack = {
      analyzer: { hasSpatialData: false, raw: [{ val: 1, hasGps: false }] },
    };
    const spatialTrack = {
      analyzer: { hasSpatialData: true, raw: [{ val: 1, hasGps: true }] },
    };

    // 0. No walks loaded: nothing to judge, the map is left as it is.
    AppState.collectiveManager = { tracks: [] };
    GSRUI.syncMapPanelForSpatialData(nonSpatialTrack);
    assert.strictEqual(mockMapPanel.classList.contains('collapsed'), false);

    AppState.collectiveManager = { tracks: [nonSpatialTrack, spatialTrack] };

    // 1. Initially open -> non-spatial track collapses map window
    assert.strictEqual(mockMapPanel.classList.contains('collapsed'), false);
    GSRUI.syncMapPanelForSpatialData(nonSpatialTrack);
    assert.strictEqual(mockMapPanel.classList.contains('collapsed'), true);
    assert.strictEqual(mockMapPanel.dataset.autoCollapsedNoSpatial, 'true');

    // 2. Switching to spatial track restores auto-collapsed map window
    GSRUI.syncMapPanelForSpatialData(spatialTrack);
    assert.strictEqual(mockMapPanel.classList.contains('collapsed'), false);
    assert.strictEqual(mockMapPanel.dataset.autoCollapsedNoSpatial, undefined);

    // 3. User manually collapses map (no autoCollapsedNoSpatial flag)
    mockMapPanel.classList.add('collapsed');
    assert.strictEqual(mockMapPanel.dataset.autoCollapsedNoSpatial, undefined);

    // 4. Switching to spatial track preserves manual collapse
    GSRUI.syncMapPanelForSpatialData(spatialTrack);
    assert.strictEqual(mockMapPanel.classList.contains('collapsed'), true);

    // 5. Switching back to non-spatial track preserves manual collapse (does not mark auto-collapsed)
    GSRUI.syncMapPanelForSpatialData(nonSpatialTrack);
    assert.strictEqual(mockMapPanel.classList.contains('collapsed'), true);
    assert.strictEqual(mockMapPanel.dataset.autoCollapsedNoSpatial, undefined);
  } finally {
    global.document = origDocument;
    AppState.collectiveManager = origManager;
  }
});
