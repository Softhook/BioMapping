/**
 * What the Motion and Pulse & Steps graphs draw: which stretches of the line
 * have which colour, the dots for steps, and the summary written at the top.
 *
 * Run: node --test tests/render/test_motion_and_pulse_views.js
 */
const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');

const GRID = { steps: [[1000, 100]], defaultStep: 100, unit: '' };
const FS = 10; // rows a second

/** The app, with a pen that writes down what it draws. */
async function graph() {
  const { window } = await bootApp();
  globalThis.width = window.width = 1000;
  globalThis.height = window.height = 400;
  const { AppState, GSRRenderer, GSR_CONST } = window;
  GSRRenderer.getThemeColor = (name) => name; // the colour's name is enough
  GSRRenderer.drawGridX = () => {};
  GSRRenderer.drawGridY = () => {};
  const left = GSR_CONST.MARGIN.left;
  const plotW = window.width - left - GSR_CONST.MARGIN.right;

  let pen = null;
  let ink = null;
  let shape = null;
  let log = null;
  Object.assign(globalThis, {
    color: (c) => c,
    stroke: (c) => (pen = c),
    fill: (c) => (ink = c),
    beginShape: () => (shape = []),
    vertex: (x, y) => shape.push([x, y]),
    curveVertex: (x, y) => shape.push([x, y]),
    endShape: () => log.lines.push({ pen, at: shape }),
    line: (x1, y1, x2, y2) =>
      log.lines.push({
        pen,
        at: [
          [x1, y1],
          [x2, y2],
        ],
      }),
    point: (x, y) => log.points.push({ pen, x, y }),
    circle: (x, y) => log.dots.push({ ink, x, y }),
    textWidth: (t) => t.length * 5,
    text: (t) => log.said.push(t),
  });
  return {
    /** Draw `analyzer` from `from` to `to` seconds. */
    draw(view, analyzer, from, to) {
      log = { lines: [], points: [], dots: [], said: [] };
      const real = AppState.analyzer;
      AppState.analyzer = analyzer;
      const frame = {
        view,
        viewStartTime: from,
        viewEndTime: to,
        bodyStartTime: from,
        bodyEndTime: to,
        idxStart: Math.round(from * FS),
        idxEnd: Math.round(to * FS) - 1,
        plotTop: 20,
        plotBottom: 380,
      };
      try {
        GSRRenderer.drawHeartView(
          frame,
          GSRRenderer.heartRange(frame, view),
          GRID,
        );
      } finally {
        AppState.analyzer = real;
      }
      const secondsAt = (x) => from + ((x - left) / plotW) * (to - from);
      return {
        ...log,
        /** The seconds, first to last, that have a line of this colour. */
        spanOf(colour) {
          const xs = log.lines
            .filter((l) => l.pen === colour)
            .flatMap((l) => l.at.map(([x]) => secondsAt(x)));
          return xs.length ? [Math.min(...xs), Math.max(...xs)] : null;
        },
        secondsAt,
      };
    },
  };
}

/**
 * 80 s: still, then walking two steps a second, then knocked about while still
 * walking, then 20 s with nothing from the sensor.
 */
function motionWalk() {
  const n = 80 * FS;
  const part = (i) => Math.floor(i / (20 * FS));
  const each = (fn) => Array.from({ length: n }, (_, i) => fn(i));
  return {
    motion: each((i) => ({
      time: i / FS,
      val: [2, i % 2 ? 150 : -150, i % 2 ? 300 : -300, NaN][part(i)],
    })),
    motionSummary: {
      valid: each((i) => (part(i) < 3 ? 1 : 0)),
      turnValid: each((i) => (part(i) === 2 ? 0 : 1)),
      amagG: each(() => 1),
      isMoving: each((i) => (part(i) === 1 || part(i) === 2 ? 1 : 0)),
      isStill: each((i) => (part(i) === 0 ? 1 : 0)),
      madMg: each((i) => [1, 90, 200, NaN][part(i)]),
      steps: Array.from({ length: 40 }, (_, k) => ({ time: 20 + k / 2 })),
    },
  };
}

const about = (span, from, to, what) =>
  assert.ok(
    span && Math.abs(span[0] - from) < 0.3 && Math.abs(span[1] - to) < 0.3,
    `${what}: ${span}, not ${from} to ${to}`,
  );

test('Motion: walking, handling and the rest each have their own colour, whatever the zoom', async () => {
  const { draw } = await graph();
  // Straight lines for all of it, and a smooth curve close up.
  for (const [from, to] of [
    [0, 80],
    [10, 60],
  ]) {
    const g = draw('motion', motionWalk(), from, to);
    about(g.spanOf('--color-steps'), 20, 40, 'walking');
    about(g.spanOf('--warning'), 40, 60, 'handling');
    about(g.spanOf('--color-raw88'), from, 20, 'still');
  }
  // The smooth curve reaches both its ends only if they are given twice.
  const { lines } = draw('motion', motionWalk(), 10, 60);
  const { at } = lines.find((l) => l.pen === '--color-steps');
  assert.deepStrictEqual(at[0], at[1]);
  assert.deepStrictEqual(at.at(-1), at.at(-2));
});

test('Motion: a long walk is drawn a column at a time, from the lowest to the highest reading', async () => {
  const { draw } = await graph();
  const n = 3000 * FS;
  const each = (fn) => Array.from({ length: n }, (_, i) => fn(i));
  const flat = (v) => new Uint8Array(n).fill(v);
  // Nothing from the sensor between 1000 s and 2000 s.
  const there = (i) => i < n / 3 || i >= (2 * n) / 3;
  const g = draw(
    'motion',
    {
      motion: each((i) => ({ time: i / FS, val: i % 2 ? 200 : -200 })),
      motionSummary: {
        valid: each((i) => (there(i) ? 1 : 0)),
        turnValid: flat(1),
        amagG: each(() => 1),
        isMoving: flat(1),
        isStill: flat(0),
        steps: [],
      },
    },
    0,
    3000,
  );
  const walking = g.lines.filter((l) => l.pen === '--color-steps');
  assert.ok(walking.length < 3000, `${walking.length} lines, not ${n}`);
  const columns = walking.filter(({ at: [a, b] }) => a[0] === b[0]);
  assert.ok(columns.length > 500);
  const tall = Math.abs(columns[5].at[0][1] - columns[5].at[1][1]);
  assert.ok(tall > 250, `a column is ${tall} px tall`);
  const inTheGap = walking.filter(({ at }) =>
    at.some(([x]) => g.secondsAt(x) > 1010 && g.secondsAt(x) < 1990),
  );
  assert.deepStrictEqual(inTheGap, []);
});

test('Motion: steps are dots in a row, once there is room for them', async () => {
  const { draw } = await graph();
  assert.strictEqual(draw('motion', motionWalk(), 0, 80).dots.length, 0);
  const { dots, secondsAt } = draw('motion', motionWalk(), 25, 35);
  assert.strictEqual(dots.length, 21);
  assert.strictEqual(new Set(dots.map((d) => d.y)).size, 1);
  assert.ok(Math.abs(secondsAt(dots[1].x) - 25.5) < 1e-6);
});

test('Motion: the summary is for the whole recording, not the part on screen', async () => {
  const { draw } = await graph();
  const said = [
    'Walking 33% · 40 steps · 120/min',
    'Still 33%',
    'Walk effort 90 mg',
    'Handling / jolts 33%',
  ];
  assert.deepStrictEqual(draw('motion', motionWalk(), 0, 80).said, said);
  assert.deepStrictEqual(draw('motion', motionWalk(), 5, 10).said, said);
  const sitting = motionWalk();
  sitting.motionSummary.isMoving.fill(0);
  sitting.motionSummary.turnValid.fill(1);
  sitting.motionSummary.steps = [];
  assert.deepStrictEqual(draw('motion', sitting, 0, 80).said, [
    'Walking 0%',
    'Still 33%',
    'Effort 90 mg',
  ]);
  assert.deepStrictEqual(draw('motion', { motion: [] }, 0, 80).said, [
    'No motion sensor data in this recording',
  ]);
});

test('Pulse & Steps: two lines with gaps where neither was found, and what was found', async () => {
  const { draw } = await graph();
  const n = 60 * FS;
  const series = (from, to, val) =>
    Array.from({ length: n }, (_, i) => ({
      time: i / FS,
      val: i >= from * FS && i < to * FS ? val : NaN,
    }));
  const walk = {
    heartRate: series(5, 20, 72),
    stepRate: series(30, 45, 110),
    heartSummary: { bpm: 72.4, foundSec: 15, totalSec: 60, noSpeedSec: 0 },
    stepSummary: {
      bpm: 110,
      foundSec: 15,
      totalSec: 60,
      source: 'motion',
      stepCount: 1234,
    },
  };
  const all = draw('heartRate', walk, 0, 60);
  const [pulse, steps] = [...new Set(all.lines.map((l) => l.pen))];
  about(all.spanOf(pulse), 5, 20, 'pulse');
  assert.strictEqual(steps, '--color-steps');
  about(all.spanOf(steps), 30, 45, 'steps');
  const found = [
    'Pulse 72/min · 25% of the recording',
    'Steps 110/min · 1,234 steps · 25% of the recording',
  ];
  assert.deepStrictEqual(all.said, found);
  assert.deepStrictEqual(draw('heartRate', walk, 47, 55).said, [
    ...found,
    'none here',
  ]);
});

test('Pulse & Steps: says so when the pulse may be footsteps, and when nothing was found', async () => {
  const { draw } = await graph();
  const none = Array.from({ length: 100 }, (_, i) => ({ time: i / FS }));
  const summary = (noSpeedSec) => ({
    heartRate: none,
    stepRate: none,
    heartSummary: { bpm: 100, foundSec: 30, totalSec: 60, noSpeedSec },
  });
  const warned = (noSpeedSec) =>
    draw('heartRate', summary(noSpeedSec), 0, 10).said[0].includes(
      'may be steps if walking indoors',
    );
  assert.strictEqual(warned(30), true);
  assert.strictEqual(warned(0), false);
  assert.match(
    draw('heartRate', { heartRate: none, stepRate: none }, 0, 10).said.join(),
    /^No clear pulse or steps found/,
  );
});
