/**
 * Which readings the graph draws when there are too many to draw them all: an
 * even spread, every peak among them, and the same ones while it scrolls.
 *
 * Run: node --test tests/render/test_curve_force_indices.js
 */
const assert = require('node:assert');
const test = require('node:test');

global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
global.width = 1000;
const { AppState } = require('../../src/core/app_state.mjs');
AppState.analyzer = {
  findClosestIndex(t) {
    return Math.max(0, Math.round(t * 10));
  },
};
const { GSRRenderer } = require('../../src/render/renderer.mjs');

// The same numbers every run, so a failure can be repeated.
let seed = 1;
const random = () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};

/** The plain way to do it: put everything in a set, then sort. */
function setAndSort(startIdx, endIdx, step, forceIndices) {
  const forced = [];
  for (const idx of forceIndices) {
    if (idx >= startIdx && idx <= endIdx) forced.push(idx);
  }
  if (forced.length === 0) return null;
  const merged = new Set();
  for (let i = startIdx; i <= endIdx; i += step) merged.add(i);
  merged.add(endIdx);
  for (const idx of forced) merged.add(idx);
  return Array.from(merged).sort((a, b) => a - b);
}

test('the drawn readings are the even spread plus every peak in view, in order', () => {
  let merged = 0;
  for (let trial = 0; trial < 1000; trial++) {
    const startIdx = Math.floor(random() * 500);
    const endIdx = startIdx + Math.floor(random() * 3000) + 10;
    const numForced = Math.floor(random() * 40);
    const forceIndices = [];
    for (let k = 0; k < numForced; k++) {
      // mix of visible, before, after, duplicates, and edge values
      forceIndices.push(
        Math.floor(random() * (endIdx - startIdx + 100)) + startIdx - 50,
      );
    }

    // Create synthetic series data
    const data = [];
    for (let i = 0; i <= endIdx + 10; i++) {
      data.push({ time: i * 0.1, val: 1.0 });
    }
    const tMin = data[startIdx].time;
    const tMax = data[endIdx].time;

    const ctx = GSRRenderer._buildCurveContext(
      data,
      tMin,
      tMax,
      0,
      10,
      0,
      100,
      forceIndices,
    );
    const expected =
      ctx.step === 1
        ? null
        : setAndSort(ctx.startIdx, ctx.endIdx, ctx.step, forceIndices);

    if (expected === null) {
      assert.strictEqual(ctx.indices, null);
    } else {
      merged++;
      assert.deepStrictEqual(ctx.indices, expected, `trial ${trial}`);
    }
  }
  assert.ok(merged > 300, `only ${merged} trials had anything to merge`);
});

test('when step === 1 (fully zoomed in), indices is null to avoid redundant array generation', () => {
  const data = [];
  for (let i = 0; i < 50; i++) {
    data.push({ time: i * 0.1, val: 1.0 });
  }
  // With only 20 samples visible, count < DRAW_MAX_VERTICES so step is 1
  const ctx = GSRRenderer._buildCurveContext(
    data,
    1.0,
    2.0,
    0,
    5,
    0,
    100,
    [12, 15, 18],
  );
  assert.strictEqual(ctx.step, 1);
  assert.strictEqual(
    ctx.indices,
    null,
    'step 1 does not need forced index merge since all samples are drawn',
  );
});

test('decimated samples stay fixed while the view scrolls (no shimmer)', () => {
  const data = [];
  for (let i = 0; i < 20000; i++) data.push({ time: i * 0.1, val: 1.0 });
  const drawn = (ctx) => {
    const out = new Set();
    for (let i = ctx.startIdx; i <= ctx.endIdx; i += ctx.step) out.add(i);
    return out;
  };
  // ~5000 visible samples → stride above 1; scroll one sample at a time.
  let prev = null;
  for (let s = 1000; s < 1040; s++) {
    const ctx = GSRRenderer._buildCurveContext(
      data,
      s * 0.1,
      (s + 5000) * 0.1,
      0,
      10,
      0,
      100,
    );
    assert.ok(ctx.step > 1);
    assert.strictEqual(
      ctx.step & (ctx.step - 1),
      0,
      'stride is a power of two',
    );
    assert.strictEqual(ctx.startIdx % ctx.step, 0, 'anchored to the stride');
    const cur = drawn(ctx);
    if (prev) {
      for (const i of cur) {
        if (i > s + 5 && i < s + 4995) {
          assert.ok(prev.has(i), `sample ${i} was not drawn one frame earlier`);
        }
      }
    }
    prev = cur;
  }
});
