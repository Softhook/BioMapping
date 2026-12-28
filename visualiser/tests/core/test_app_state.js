/**
 * Unit tests for app_state.mjs (AppState) — central shared state object.
 * Covers the one real method (getNextTrackColor) and the two clamped
 * getter/setter pairs (viewStartTime, viewDuration); the rest
 * of the object is plain data with no behavior to test.
 *
 * Run: node --test tests/core/test_app_state.js
 */

const assert = require('node:assert');
const test = require('node:test');

const { AppState } = require('../../src/core/app_state.mjs');

test('getNextTrackColor: cycles through the palette in order and wraps around', () => {
  // Note: getNextTrackColor()'s body reads/writes `AppState.trackColors` /
  // `AppState.trackColorIndex` directly rather than `this.*`, so it always
  // operates on the real singleton regardless of what it's called on —
  // can't meaningfully test it against an isolated mock object.
  const realPalette = AppState.trackColors;
  const savedIdx = AppState.trackColorIndex;
  try {
    AppState.trackColors = ['#a', '#b', '#c'];
    AppState.trackColorIndex = 0;
    assert.strictEqual(AppState.getNextTrackColor(), '#a');
    assert.strictEqual(AppState.getNextTrackColor(), '#b');
    assert.strictEqual(AppState.getNextTrackColor(), '#c');
    assert.strictEqual(
      AppState.getNextTrackColor(),
      '#a',
      'should wrap back to the first color',
    );
  } finally {
    AppState.trackColors = realPalette;
    AppState.trackColorIndex = savedIdx;
  }
});

test('getNextTrackColor: on the real AppState singleton, cycles through every default colour uniquely before repeating', () => {
  const savedIdx = AppState.trackColorIndex;
  try {
    AppState.trackColorIndex = 0;
    const seen = new Set();
    const n = AppState.trackColors.length;
    assert.ok(n >= 12, 'palette should cover a typical multi-walk project');
    for (let i = 0; i < n; i++) seen.add(AppState.getNextTrackColor());
    assert.strictEqual(seen.size, n, 'all palette entries should be distinct');
    assert.strictEqual(
      AppState.getNextTrackColor(),
      AppState.trackColors[0],
      'the call after a full cycle wraps to the first colour again',
    );
  } finally {
    AppState.trackColorIndex = savedIdx;
  }
});

test('viewStartTime: clamps to [0, totalDuration]', () => {
  const savedTotal = AppState.totalDuration;
  const savedStart = AppState.viewStartTime;
  try {
    AppState.totalDuration = 100;
    AppState.viewStartTime = -50;
    assert.strictEqual(AppState.viewStartTime, 0);
    AppState.viewStartTime = 500;
    assert.strictEqual(AppState.viewStartTime, 100);
    AppState.viewStartTime = 42;
    assert.strictEqual(AppState.viewStartTime, 42);
  } finally {
    AppState.totalDuration = savedTotal;
    AppState.viewStartTime = savedStart;
  }
});

test('viewStartTime: silently ignores non-number / NaN assignments', () => {
  const savedTotal = AppState.totalDuration;
  const savedStart = AppState.viewStartTime;
  try {
    AppState.totalDuration = 100;
    AppState.viewStartTime = 30;
    AppState.viewStartTime = 'not a number';
    assert.strictEqual(
      AppState.viewStartTime,
      30,
      'invalid assignment should be a no-op',
    );
    AppState.viewStartTime = NaN;
    assert.strictEqual(
      AppState.viewStartTime,
      30,
      'NaN assignment should be a no-op',
    );
  } finally {
    AppState.totalDuration = savedTotal;
    AppState.viewStartTime = savedStart;
  }
});

test('viewDuration: clamps to [GSR_CONST.ZOOM_MIN_DURATION, timeAxisSpan] and respects constant changes', () => {
  const { GSR_CONST } = require('../../src/core/constants.mjs');
  const original = GSR_CONST.ZOOM_MIN_DURATION;
  const savedTotal = AppState.totalDuration;
  const savedAnalyzer = AppState.analyzer;
  try {
    AppState.analyzer = null;
    AppState.totalDuration = 100;
    AppState.viewDuration = 0.1;
    assert.strictEqual(AppState.viewDuration, original);
    AppState.viewDuration = 1000;
    assert.strictEqual(AppState.viewDuration, 100);
    AppState.viewDuration = 40;
    assert.strictEqual(AppState.viewDuration, 40);

    GSR_CONST.ZOOM_MIN_DURATION = 7;
    AppState.viewDuration = 1;
    assert.strictEqual(AppState.viewDuration, 7);
  } finally {
    GSR_CONST.ZOOM_MIN_DURATION = original;
    AppState.totalDuration = savedTotal;
    AppState.analyzer = savedAnalyzer;
  }
});

test('viewDuration: silently ignores non-number / NaN assignments', () => {
  const savedTotal = AppState.totalDuration;
  const savedAnalyzer = AppState.analyzer;
  try {
    AppState.analyzer = null;
    AppState.totalDuration = 100;
    AppState.viewDuration = 10;
    AppState.viewDuration = 'nope';
    assert.strictEqual(AppState.viewDuration, 10);
    AppState.viewDuration = NaN;
    assert.strictEqual(AppState.viewDuration, 10);
  } finally {
    AppState.totalDuration = savedTotal;
    AppState.analyzer = savedAnalyzer;
  }
});

test('clampViewStart: stays inside [timeAxisStart, totalDuration - viewDuration]', () => {
  const savedAnalyzer = AppState.analyzer;
  const savedTotal = AppState.totalDuration;
  const savedDur = AppState.viewDuration;
  try {
    AppState.analyzer = { responseDelay: 4 };
    AppState.totalDuration = 100;
    AppState.viewDuration = 20;
    assert.strictEqual(AppState.clampViewStart(-50), -4);
    assert.strictEqual(AppState.clampViewStart(95), 80);
    assert.strictEqual(AppState.clampViewStart(25), 25);
  } finally {
    AppState.analyzer = savedAnalyzer;
    AppState.totalDuration = savedTotal;
    AppState.viewDuration = savedDur;
  }
});

test('setResponseDelay: normalises delay, propagates to analyzers, and preserves full-walk view', () => {
  const savedAnalyzer = AppState.analyzer;
  const savedCollective = AppState.collectiveManager;
  const savedDelay = AppState.responseDelay;
  const savedTotal = AppState.totalDuration;
  const savedDur = AppState.viewDuration;
  const savedStart = AppState.viewStartTime;
  try {
    const makeFakeAnalyzer = () => {
      const a = {
        responseDelay: 0,
        setResponseDelay(v) {
          this.responseDelay = v;
        },
      };
      return a;
    };
    const a1 = makeFakeAnalyzer();
    const a2 = makeFakeAnalyzer();
    AppState.analyzer = a1;
    AppState.collectiveManager = {
      tracks: [{ analyzer: a1 }, { analyzer: a2 }],
    };
    AppState.totalDuration = 100;
    AppState.viewDuration = 100;
    AppState.viewStartTime = 0;

    AppState.setResponseDelay(3);
    assert.strictEqual(AppState.responseDelay, 3);
    assert.strictEqual(a1.responseDelay, 3);
    assert.strictEqual(a2.responseDelay, 3);
    assert.strictEqual(AppState.viewStartTime, -3);
    assert.strictEqual(AppState.viewDuration, 103);

    // Clamps out-of-range values
    AppState.setResponseDelay(999);
    assert.ok(AppState.responseDelay <= 10);
    AppState.setResponseDelay(-5);
    assert.strictEqual(AppState.responseDelay, 0);
  } finally {
    AppState.analyzer = savedAnalyzer;
    AppState.collectiveManager = savedCollective;
    AppState.responseDelay = savedDelay;
    AppState.totalDuration = savedTotal;
    AppState.viewDuration = savedDur;
    AppState.viewStartTime = savedStart;
  }
});

test('on / emit: delivers arguments to registered listeners', () => {
  const savedListeners = AppState._listeners;
  try {
    AppState._listeners = {};
    const seen = [];
    AppState.on('testEvt', (a, b) => seen.push([a, b]));
    AppState.on('testEvt', (a, b) => seen.push([b, a]));
    AppState.emit('testEvt', 1, 'two');
    assert.deepStrictEqual(seen, [
      [1, 'two'],
      ['two', 1],
    ]);
  } finally {
    AppState._listeners = savedListeners;
  }
});

test('default state shape: fresh module instance starts with documented defaults', async () => {
  const { AppState: fresh } = await import(
    '../../src/core/app_state.mjs?fresh=1'
  );
  assert.strictEqual(fresh.viewMode, 'single');
  assert.strictEqual(fresh.showRaw, true);
  assert.strictEqual(fresh.graphView, 'signal');
  assert.strictEqual(fresh.lowerGraphMode, 'phasic');
});
