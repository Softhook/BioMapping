/**
 * GSR graph wheel and press input (sketch_input.mjs mouseWheel / mousePressed) and
 * the 3D tours' hold on the graph cursor (globe3d_view.mjs _emitTourCursor,
 * renderer_interaction.mjs handleScrubber).
 *
 *  - A trackpad's stream of small wheel events zooms about as far as one
 *    mouse-wheel notch of the same travel, not once per event.
 *  - A sideways scroll moves the view along the walk; it never zooms.
 *  - Wheels and presses aimed at something covering the canvas (the map's
 *    full-screen overlay) leave the graph alone.
 *  - A tour's cursor survives the graph's own redraw while the pointer is
 *    off the graph, and is cleared when the tour stops.
 */
const test = require('node:test');
const assert = require('node:assert');
const { bootApp } = require('../support/boot_app.js');

const PLOT_LEFT = 60;

async function bootGraph() {
  const { window } = await bootApp();
  window.constrain = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  window.setup();
  const AppState = window.AppState;
  window.width = 1000;
  window.height = 300;
  AppState.yGraphBottom = 250;
  AppState.analyzer.raw = Array.from({ length: 4001 }, (_, i) => ({
    time: i,
    val: 1,
  }));
  AppState.totalDuration = 4000;
  AppState.viewDuration = 600;
  AppState.viewStartTime = 300;
  // Pointer in the middle of the plot.
  window.mouseX = 500;
  window.mouseY = 120;
  return { window, AppState, canvas: AppState.myCanvas.elt };
}

const wheel = (window, target, init) =>
  window.mouseWheel({ target, deltaX: 0, deltaY: 0, deltaMode: 0, ...init });

test('a trackpad scroll zooms about as far as one mouse notch of the same travel', async () => {
  const { window, AppState, canvas } = await bootGraph();

  wheel(window, canvas, { deltaY: -120 });
  const notch = AppState.viewDuration;

  AppState.viewDuration = 600;
  AppState.viewStartTime = 300;
  for (let i = 0; i < 30; i++) wheel(window, canvas, { deltaY: -4 });
  const trackpad = AppState.viewDuration;

  assert.ok(notch < 600 && notch > 450, `one notch zooms a little (${notch})`);
  assert.ok(
    Math.abs(trackpad - notch) < 1,
    `same travel, same zoom (${trackpad} vs ${notch})`,
  );
});

test('zooming in and back out by the same travel returns to the same view length', async () => {
  const { window, AppState, canvas } = await bootGraph();
  wheel(window, canvas, { deltaY: -100 });
  wheel(window, canvas, { deltaY: 100 });
  assert.ok(Math.abs(AppState.viewDuration - 600) < 1e-6);
});

test('one huge wheel event zooms at most one doubling', async () => {
  const { window, AppState, canvas } = await bootGraph();
  wheel(window, canvas, { deltaY: 100000 });
  assert.ok(Math.abs(AppState.viewDuration - 1200) < 1e-6);
});

test('a sideways scroll moves the view along the walk without zooming', async () => {
  const { window, AppState, canvas } = await bootGraph();
  const plotWidth = window.width - PLOT_LEFT - 40;
  wheel(window, canvas, { deltaX: 100 });
  assert.strictEqual(AppState.viewDuration, 600, 'no zoom');
  const moved = AppState.viewStartTime - 300;
  assert.ok(moved > 0, 'swiping right-to-left shows later in the walk');
  // Close to 100 px worth of the view (the plot margins aren't pinned here).
  assert.ok(Math.abs(moved - (100 * 600) / plotWidth) < 10, `moved ${moved}`);
});

test('a wheel with no movement does nothing', async () => {
  const { window, AppState, canvas } = await bootGraph();
  wheel(window, canvas, {});
  assert.strictEqual(AppState.viewDuration, 600);
  assert.strictEqual(AppState.viewStartTime, 300);
});

test('wheels and presses aimed at something covering the canvas leave the graph alone', async () => {
  const { window, AppState } = await bootGraph();
  const mapEl = window.document.getElementById('map');

  const result = wheel(window, mapEl, { deltaY: -300 });
  assert.strictEqual(AppState.viewDuration, 600);
  assert.notStrictEqual(result, false, "the map's own scroll isn't blocked");

  window.mousePressed({ target: mapEl });
  assert.strictEqual(AppState.isDragging, false, 'no hidden graph drag');

  window.mousePressed({ target: AppState.myCanvas.elt });
  assert.strictEqual(AppState.isDragging, true, 'a press on the graph drags');
});

// ── Tour cursor ─────────────────────────────────────────────────────────────

async function bootScrub() {
  const { window } = await bootApp();
  window.setup();
  const AppState = window.AppState;
  window.circle = window.circle || (() => {});
  window.width = 800;
  window.height = 400;
  const n = 20;
  const mk = () => Array.from({ length: n }, (_, i) => ({ time: i, val: 1 }));
  AppState.analyzer = {
    raw: Array.from({ length: n }, (_, i) => ({
      time: i,
      val: 1,
      hasGps: true,
      lat: 51 + i * 1e-4,
      lon: -0.1,
    })),
    filtered: mk(),
    tonic: mk(),
    phasic: mk(),
    peaks: [],
    sampleRate: 4,
    findClosestIndex: () => 3,
    placeOf: (i) => ({ lat: 51 + i * 1e-4, lon: -0.1 }),
    readingAt: (i) => i,
    formatClockTime: () => '',
  };
  const scrubs = [];
  AppState.on('scrub', (p) => scrubs.push(p));
  const scrubber = () =>
    window.GSRRenderer.handleScrubber(0, 19, 0, 1, 110, 200);
  return { window, AppState, scrubs, scrubber };
}

test("a tour's graph cursor survives the graph redraw while the pointer is off the graph", async () => {
  const { window, AppState, scrubs, scrubber } = await bootScrub();
  window.document.elementFromPoint = () => window.document.body; // pointer elsewhere

  window.GSRGlobe3DView._emitTourCursor(51.0007, -0.1, 7);
  assert.strictEqual(AppState.hoveredIndex, 7);
  scrubs.length = 0;
  scrubber();

  assert.strictEqual(AppState.hoveredIndex, 7, 'cursor kept');
  assert.strictEqual(AppState.scrubSource, 'tour');
  assert.ok(!scrubs.some((p) => p?.clear), 'the maps are not told to clear');
});

test('pointing at the graph during a tour shows that moment instead', async () => {
  const { window, AppState, scrubber } = await bootScrub();
  window.GSRGlobe3DView._emitTourCursor(51.0007, -0.1, 7);
  window.document.elementFromPoint = () => AppState.myCanvas.elt;
  window.mouseX = 300;
  window.mouseY = 150;
  scrubber();
  assert.strictEqual(AppState.hoveredIndex, 3, 'the hovered reading');
  assert.strictEqual(AppState.scrubSource, 'graph');
});

test('without a tour, the graph still clears its cursor when the pointer leaves', async () => {
  const { window, AppState, scrubs, scrubber } = await bootScrub();
  window.document.elementFromPoint = () => window.document.body;
  AppState.hoveredIndex = 5;
  AppState.scrubSource = 'graph';
  scrubber();
  assert.strictEqual(AppState.hoveredIndex, -1);
  assert.ok(scrubs.some((p) => p?.clear));
});

test('stopping either tour takes its cursor off the graph and maps', async () => {
  const { window, AppState, scrubs } = await bootScrub();
  const V = window.GSRGlobe3DView;

  V._emitTourCursor(51.0007, -0.1, 7);
  scrubs.length = 0;
  V._onReplayTourProgress(null);
  assert.strictEqual(AppState.scrubSource, null);
  assert.strictEqual(AppState.hoveredIndex, -1);
  assert.ok(scrubs.some((p) => p?.clear));

  V._emitTourCursor(51.0007, -0.1, 7);
  scrubs.length = 0;
  V._onHotspotTourStep(null, 0, null);
  assert.strictEqual(AppState.scrubSource, null);
  assert.strictEqual(AppState.hoveredIndex, -1);
  assert.ok(scrubs.some((p) => p?.clear));
});

test("stopping a tour leaves the graph's own hover alone", async () => {
  const { window, AppState } = await bootScrub();
  AppState.scrubSource = 'graph';
  AppState.hoveredIndex = 4;
  window.GSRGlobe3DView._onReplayTourProgress(null);
  assert.strictEqual(AppState.scrubSource, 'graph');
  assert.strictEqual(AppState.hoveredIndex, 4);
});

test("the time above a tour's playhead stays clear of its pointer", async () => {
  const { window, AppState, scrubber } = await bootScrub();
  window.document.elementFromPoint = () => window.document.body; // pointer elsewhere
  window.GSRGlobe3DView._emitTourCursor(51.0007, -0.1, 7);
  AppState.tourHeadTime = 7;

  let pointerTop = null;
  let label = null;
  window.triangle = (_x1, y1, _x2, y2, _x3, y3) => {
    pointerTop = Math.min(y1, y2, y3);
  };
  window.text = (str, _x, y) => {
    if (/^[\d.]+s$/.test(str)) label = { y, str };
  };
  window.GSRRenderer.drawTourPlayhead({
    viewStartTime: 0,
    viewEndTime: 19,
    plotTop: 22,
    plotBottom: 200,
  });
  scrubber();

  assert.strictEqual(label?.str, '7.0s');
  // 10 px text, centred on y.
  assert.ok(label.y + 5 <= pointerTop, 'above the pointer');
  assert.ok(label.y - 5 >= 0, 'not cut off by the top of the graph');
});

test('hovering a null lower-graph sample shows honest missing-data text in heartRate, motion, and generic modes', async () => {
  const { window, AppState, scrubber } = await bootScrub();
  window.document.elementFromPoint = () => AppState.myCanvas.elt;
  window.mouseX = 300;
  window.mouseY = 150;
  const n = AppState.analyzer.raw.length;
  AppState.analyzer.heartRate = Array.from({ length: n }, (_, i) => ({
    time: i,
    val: i === 3 ? null : 72,
  }));
  AppState.analyzer.stepRate = Array.from({ length: n }, (_, i) => ({
    time: i,
    val: null,
  }));
  AppState.analyzer.motion = Array.from({ length: n }, (_, i) => ({
    time: i,
    val: i === 3 ? null : 10,
  }));
  AppState.analyzer.phasicAUC = Array.from({ length: n }, (_, i) => ({
    time: i,
    val: i === 3 ? null : 1.5,
  }));
  AppState.analyzer.motionSummary = {
    dynMg: AppState.analyzer.motion,
    valid: Array(n).fill(1),
    turnValid: Array(n).fill(1),
    amagG: Array(n).fill(1),
    isMoving: Array(n).fill(0),
    isStill: Array(n).fill(1),
    madMg: Array(n).fill(NaN),
  };

  let drawn = [];
  window.text = (s) => drawn.push(String(s));

  for (const [mode, expected, forbidden] of [
    ['heartRate', 'no clear pulse or steps', 'NaN'],
    ['motion', 'no data', '0 mg'],
    ['phasicAUC', '—', 'NaN'],
  ]) {
    drawn = [];
    AppState.graphView = mode;
    AppState.lowerGraphMode = mode;
    scrubber();
    assert.ok(
      drawn.some((s) => s.includes(expected)),
      `mode=${mode} expected tooltip to contain "${expected}", got: ${JSON.stringify(drawn)}`,
    );
    assert.ok(
      drawn.every((s) => !s.includes(forbidden)),
      `mode=${mode} tooltip must not contain "${forbidden}", got: ${JSON.stringify(drawn)}`,
    );
  }
});

test('peak labels and hotspot stars stay on the graph for a peak near its edge', async () => {
  const { window, AppState } = await bootScrub();
  const { MARGIN } = window.GSR_CONST;
  // As p5 does it.
  window.constrain = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  window.textWidth = (s) => s.length * 6;
  const label = 'By the station';
  const at = (index) => ({
    index,
    onsetIndex: index,
    time: index,
    onsetTime: index,
    val: 1,
    amplitude: 0.5,
    label,
  });
  AppState.analyzer.peaks = [at(0), at(10), at(19)];
  AppState.analyzer.memorableEvents = [AppState.analyzer.peaks[1]];
  let drawn = [];
  window.text = (str, x, y) => drawn.push({ str, x, y });

  // A reading of 1 on a scale up to 1 puts every peak at the very top.
  window.GSRRenderer.drawPeakMarkers(0, 19, 0, 1, 0, 200);
  const labels = drawn.filter((d) => d.str === label);
  assert.strictEqual(labels.length, 3);
  for (const { x, y } of labels) {
    const half = window.textWidth(label) / 2;
    assert.ok(x - half >= MARGIN.left, `starts on the graph, x=${x}`);
    assert.ok(x + half <= window.width - MARGIN.right, `ends on it, x=${x}`);
    assert.ok(y >= 10, `not cut off at the top, y=${y}`);
  }

  drawn = [];
  window.GSRRenderer.drawHotspotMarkers(0, 19, 0, 1, 0, 200);
  const stars = drawn.filter((d) => d.str === '★');
  assert.strictEqual(stars.length, 1);
  assert.ok(stars[0].y >= 9, `star not cut off, y=${stars[0].y}`);
});
