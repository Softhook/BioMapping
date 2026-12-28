/**
 * The scale up the side of the graph: every line that is switched on fits, the
 * highest one does not touch the top, and Motion is the same up and down.
 *
 * Run: node --test tests/render/test_graph_scale.js
 */
const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');
const { readDemoWalk } = require('../support/local_track.js');

/** The app with a walk open, and the scale of the graph as last drawn. */
async function openWalk() {
  const { window } = await bootApp();
  globalThis.width = window.width = 1000;
  globalThis.height = window.height = 400;
  window.setup();
  window.GSRTrackManager._addParsedTrack(readDemoWalk(), 'w', 'w.csv');
  window.GSRTrackManager.switchActiveTrack('w');
  const { AppState, GSRRenderer } = window;
  let scale = null;
  GSRRenderer.handleScrubber = (_from, _to, yMin, yMax) => {
    scale = { yMin, yMax };
  };
  return {
    AppState,
    GSRRenderer,
    /** Draw, with nothing on screen to glide from. */
    draw(view, lines = []) {
      AppState.graphView = view;
      for (const name of ['Raw', 'Filtered', 'Tonic', 'Phasic'])
        AppState[`show${name}`] = lines.includes(name);
      AppState.analyzer._dataVersion++;
      window.draw();
      return scale;
    },
  };
}

const extremes = (series) => {
  const vals = series.map((p) => p.val).filter(Number.isFinite);
  return [Math.min(...vals), Math.max(...vals)];
};

test('Signal view: the scale is made for the lines that are switched on', async () => {
  const { AppState, draw } = await openWalk();
  for (const line of ['Raw', 'Filtered', 'Tonic', 'Phasic']) {
    const [low, high] = extremes(AppState.analyzer[line.toLowerCase()]);
    const { yMin, yMax } = draw('signal', [line]);
    const room = (high - low) * 0.1;
    assert.ok(Math.abs(yMax - (high + room)) < 1e-6, `${line} top ${yMax}`);
    assert.ok(
      Math.abs(yMin - Math.max(0, low - room)) < 1e-6,
      `${line} bottom ${yMin}`,
    );
  }
});

test('one-line views leave room above the highest reading', async () => {
  const { AppState, draw } = await openWalk();
  const [, high] = extremes(AppState.analyzer.phasic);
  const { yMin, yMax } = draw('phasic');
  assert.strictEqual(yMin, 0);
  assert.ok(Math.abs(yMax - high * 1.15) < 1e-6, `${yMax} for ${high}`);
});

test('Motion: the same scale up and down, and never so close that rest looks like walking', async () => {
  const { AppState, GSRRenderer } = await openWalk();
  const scaleOf = (vals) => {
    const real = AppState.analyzer;
    AppState.analyzer = { motion: vals.map((val) => ({ val })) };
    try {
      return GSRRenderer.heartRange(
        { idxStart: 0, idxEnd: vals.length - 1 },
        'motion',
      );
    } finally {
      AppState.analyzer = real;
    }
  };
  const hard = scaleOf([100, -400, NaN, 50]);
  assert.ok(Math.abs(hard.yMax - 460) < 1e-9);
  assert.strictEqual(hard.yMin, -hard.yMax);
  const still = scaleOf([3, -5]);
  assert.ok(Math.abs(still.yMax - 230) < 1e-9);
  assert.strictEqual(still.yMin, -still.yMax);
});
