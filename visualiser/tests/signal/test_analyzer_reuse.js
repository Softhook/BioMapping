/**
 * What analyze() keeps between runs: the arrays it fills again, and the first
 * stages it skips when only peak settings changed. A reused analyser must give
 * exactly what a new one gives.
 *
 * Run: node --test tests/signal/test_analyzer_reuse.js
 */
const assert = require('node:assert');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
global.window = global;
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
const { loadModule } = require('../support/load_module.js');
loadModule(path.join(__dirname, '../../src/signal/gsr_filter.mjs'));
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');

// ── Reused per-sample series buffers ─────────────────────────────────────────
// The {time,val} arrays behind .filtered/.tonic/.phasic/.tonicZ/.phasicZ/.em_fog
// are kept from one analyze() to the next: _ensureSeriesPool() allocates them
// once per loaded track (keyed on this.raw identity) and _fillSeries()
// overwrites .val in place, recording each curve's global Y-range in the same
// pass for _buildDisplayCache().
// These tests check that a reused array gives the same answers as a fresh one,
// and when the arrays are made again.

const FIX_CSV = fs.readFileSync(
  path.join(__dirname, '..', '..', 'fixtures', 'default_processed.csv'),
  'utf8',
);
const P = () => JSON.parse(JSON.stringify(GSR_CONST.GSR_DEFAULT));
function seriesSnapshot(a) {
  const ser = (k) =>
    (a[k] || []).map((d) => `${d.time}:${d.val.toFixed(10)}`).join('|');
  return {
    filtered: ser('filtered'),
    tonic: ser('tonic'),
    phasic: ser('phasic'),
    tonicZ: ser('tonicZ'),
    phasicZ: ser('phasicZ'),
    em_fog: ser('em_fog'),
    peakDensity: ser('peakDensity'),
    phasicAUC: ser('phasicAUC'),
    arousalIndex: ser('arousalIndex'),
    triIndex: ser('triIndex'),
    peaks: (a.peaks || [])
      .map(
        (p) => `${p.index}:${(p.amplitude || 0).toFixed(10)}:${!!p.excluded}`,
      )
      .join('|'),
    memorable: (a.memorableEvents || []).map((p) => p.index).join('|'),
    globalRange: JSON.stringify(a._globalRange),
    timelinePoints: (a._timelinePoints || []).length,
    timelinePeakPct: (a._timelinePeakPct || [])
      .map((x) => x.toFixed(10))
      .join('|'),
    phasicStd: (+a.phasicStd).toFixed(10),
  };
}

function scanRange(arr) {
  let mn = Infinity,
    mx = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i].val;
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  return { min: mn, max: mx };
}

test('series pool: a reused analyzer instance matches fresh instances across mode switches', () => {
  const modes = [
    P(),
    { ...P(), useDeconvolution: true },
    P(),
    { ...P(), usePeakProminence: true },
    { ...P(), tonicMethod: 'median', tonicWindow: 30 },
    { ...P(), useDeconvolution: true },
    { ...P(), peakThreshold: 0.05 },
    P(),
  ];
  const reused = new GSRAnalyzer();
  reused.parseCSV(FIX_CSV);

  modes.forEach((params, i) => {
    reused.analyze(params, 0.5);
    const fresh = new GSRAnalyzer();
    fresh.parseCSV(FIX_CSV);
    fresh.analyze(params, 0.5);
    assert.deepStrictEqual(
      seriesSnapshot(reused),
      seriesSnapshot(fresh),
      `reused-instance output diverged from a fresh instance at step ${i}`,
    );
  });
});

test('series pool: buffers are reused by reference across analyze() calls on the same raw data', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  a.analyze(P(), 0);
  const refs = {
    filtered: a.filtered,
    tonic: a.tonic,
    phasic: a.phasic,
    tonicZ: a.tonicZ,
    phasicZ: a.phasicZ,
    em_fog: a.em_fog,
  };
  a.analyze({ ...P(), peakThreshold: 0.05 }, 0); // a detection-only change

  for (const k of Object.keys(refs)) {
    assert.strictEqual(
      a[k],
      refs[k],
      `${k} array should be reused, not reallocated`,
    );
    assert.strictEqual(
      a[k].length,
      a.raw.length,
      `${k} length should track raw`,
    );
  }
});

test('series pool: re-parsing new raw data rebuilds the pool (no stale buffer reuse)', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  a.analyze(P(), 0);
  const oldFiltered = a.filtered;
  const oldLen = a.raw.length;

  // Re-parse the same text: parseCSV assigns a brand-new this.raw array, so the
  // pool must be discarded even though the length is unchanged.
  a.parseCSV(FIX_CSV);
  a.analyze(P(), 0);
  assert.notStrictEqual(
    a.filtered,
    oldFiltered,
    'pool must rebuild when this.raw identity changes',
  );
  assert.strictEqual(a.filtered.length, oldLen);
});

test('series pool: incremental growth (same raw array, rows appended) matches a fresh full analyze()', () => {
  // The live receiver pushes one packet at a time onto a persistent this.raw
  // buffer. _ensureSeriesPool()'s growth fast path must extend the pooled
  // arrays in place AND re-run stages 1-3 over the appended tail, so the
  // result is bit-identical to analysing the whole buffer from scratch.
  const full = new GSRAnalyzer();
  full.parseCSV(FIX_CSV);
  const allRows = full.raw.slice(0, 1200);
  const sr = full.sampleRate;

  const grow = new GSRAnalyzer();
  grow.raw = [];
  grow.sampleRate = sr;

  const poolRefs = {};
  for (let cut = 400; cut <= allRows.length; cut += 200) {
    while (grow.raw.length < cut) grow.raw.push(allRows[grow.raw.length]);
    grow.analyze(P(), 0);

    if (!poolRefs.filtered) {
      poolRefs.filtered = grow.filtered;
      poolRefs.tonic = grow.tonic;
      poolRefs.phasic = grow.phasic;
    } else {
      assert.strictEqual(
        grow.filtered,
        poolRefs.filtered,
        'filtered buffer reallocated during growth',
      );
      assert.strictEqual(
        grow.tonic,
        poolRefs.tonic,
        'tonic buffer reallocated during growth',
      );
      assert.strictEqual(
        grow.phasic,
        poolRefs.phasic,
        'phasic buffer reallocated during growth',
      );
    }
    assert.strictEqual(
      grow.filtered.length,
      cut,
      'filtered length tracks the grown raw',
    );

    const fresh = new GSRAnalyzer();
    fresh.raw = allRows.slice(0, cut);
    fresh.sampleRate = sr;
    fresh.analyze(P(), 0);
    assert.deepStrictEqual(
      seriesSnapshot(grow),
      seriesSnapshot(fresh),
      `grown analyzer diverged from a fresh full analyze() at ${cut} rows`,
    );
  }
});

test('series pool: _globalRange for pooled curves matches a direct scan (incl. deconvolution phasic)', () => {
  const scan = (arr) => {
    let mn = Infinity,
      mx = -Infinity;
    for (const d of arr) {
      if (d.val < mn) mn = d.val;
      if (d.val > mx) mx = d.val;
    }
    return { min: mn, max: mx };
  };

  // Default mode: filtered/tonic/phasic/em_fog ranges come from the fill loop.
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  a.analyze(P(), 0);
  for (const k of ['raw', 'filtered', 'tonic', 'phasic', 'em_fog']) {
    assert.deepStrictEqual(
      a._globalRange[k],
      scan(a[k]),
      `${k} global range mismatch`,
    );
  }

  // Deconvolution replaces this.phasic with the reconstructed curve after the
  // fill loop ran on the pristine one — the cached range must follow.
  const d = new GSRAnalyzer();
  d.parseCSV(FIX_CSV);
  d.analyze({ ...P(), useDeconvolution: true }, 0);
  assert.deepStrictEqual(
    d._globalRange.phasic,
    scan(d.phasic),
    'deconvolution-mode phasic global range must reflect the reconstructed curve',
  );
});

// Stages 1–3 (median filter, low-pass, tonic/phasic decomposition) are cached
// on the six params that feed them. A slider that only affects peak detection /
// hotspots / metric windows reuses the cached prefix; one of the six busts it.

test('prefix cache: a detection-only param change skips stages 1–3 (decomposeTonicPhasic not re-called)', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  a.analyze(P(), 0);

  const realDecompose = GsrFilter.decomposeTonicPhasic;
  let calls = 0;
  GsrFilter.decomposeTonicPhasic = function (...args) {
    calls++;
    return realDecompose.apply(this, args);
  };
  try {
    a.analyze(
      {
        ...P(),
        peakThreshold: 0.05,
        hotspotPercentile: 0.5,
        minPeakQuality: 0.4,
      },
      0,
    );
    assert.strictEqual(
      calls,
      0,
      'stages 1–3 should be memoised for a detection-only change',
    );

    a.analyze({ ...P(), lpfWindow: P().lpfWindow + 0.5 }, 0);
    assert.strictEqual(
      calls,
      1,
      'changing one of the six prefix params must recompute the prefix',
    );
  } finally {
    GsrFilter.decomposeTonicPhasic = realDecompose;
  }
});

test('prefix cache: cached-prefix results match a from-scratch analyze() (incl. after a deconvolution run)', () => {
  const scratch = (params) => {
    const f = new GSRAnalyzer();
    f.parseCSV(FIX_CSV);
    f.analyze(params, 0.5);
    return seriesSnapshot(f);
  };
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);

  a.analyze(P(), 0.5);
  // Same prefix, deconvolution on — mutates this.phasic / phasicZ / phasicStd.
  a.analyze({ ...P(), useDeconvolution: true }, 0.5);
  assert.deepStrictEqual(
    seriesSnapshot(a),
    scratch({ ...P(), useDeconvolution: true }),
    'cache-hit deconvolution run diverged from scratch',
  );
  // Same prefix again, back to default — the pooled phasic side must be
  // restored to the pristine decomposition, not left holding deconv values.
  a.analyze({ ...P(), peakThreshold: 0.04 }, 0.5);
  assert.deepStrictEqual(
    seriesSnapshot(a),
    scratch({ ...P(), peakThreshold: 0.04 }),
    'cache-hit after a deconvolution run did not restore the pristine phasic prefix',
  );
});

test('prefix cache: re-parsing new raw data invalidates the cached prefix', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  a.analyze(P(), 0);
  assert.ok(a._prefixCache, 'prefix cache should be populated after analyze()');

  a.parseCSV(FIX_CSV); // brand-new this.raw array

  const realDecompose = GsrFilter.decomposeTonicPhasic;
  let calls = 0;
  GsrFilter.decomposeTonicPhasic = function (...args) {
    calls++;
    return realDecompose.apply(this, args);
  };
  try {
    a.analyze(P(), 0); // identical params, but raw changed
    assert.strictEqual(
      calls,
      1,
      'the prefix must be recomputed against the new raw data',
    );
  } finally {
    GsrFilter.decomposeTonicPhasic = realDecompose;
  }
});

test('prefix-cache hit memoizes phasicAUC and arousalIndex references while recomputing triIndex', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  const baseParams = P();

  a.analyze(baseParams);
  const auc1 = a.phasicAUC;
  const ai1 = a.arousalIndex;
  const tri1 = a.triIndex;
  const peaks1 = a.peaks;

  // Peak slider change (prefix cache hit)
  a.analyze({ ...baseParams, peakThreshold: 0.2 });
  const auc2 = a.phasicAUC;
  const ai2 = a.arousalIndex;
  const tri2 = a.triIndex;
  const peaks2 = a.peaks;

  assert.strictEqual(
    auc1,
    auc2,
    'phasicAUC array reference should be reused on prefix cache hit',
  );
  assert.strictEqual(
    ai1,
    ai2,
    'arousalIndex array reference should be reused on prefix cache hit',
  );
  assert.notStrictEqual(
    peaks1,
    peaks2,
    'peaks must recompute on peak threshold change',
  );
  assert.notStrictEqual(
    tri1,
    tri2,
    'triIndex must recompute because peak density changed',
  );
});

test('prefix-cache miss (filter parameter change) recomputes all continuous metrics', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  const baseParams = P();

  a.analyze(baseParams);
  const auc1 = a.phasicAUC;
  const ai1 = a.arousalIndex;

  // Filter parameter change (prefix cache miss)
  a.analyze({ ...baseParams, lpfWindow: baseParams.lpfWindow + 1.0 });
  const auc2 = a.phasicAUC;
  const ai2 = a.arousalIndex;

  assert.notStrictEqual(
    auc1,
    auc2,
    'phasicAUC should recompute when filter params change',
  );
  assert.notStrictEqual(
    ai1,
    ai2,
    'arousalIndex should recompute when filter params change',
  );
});

test('deconvolution toggling recomputes against phasicClean and restores pristine on toggle-off', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  const baseParams = {
    ...P(),
    usePeakProminence: false,
    useDeconvolution: false,
  };

  // 1. Standard mode
  a.analyze(baseParams);
  const pristineAUC = a.phasicAUC;
  const pristineAI = a.arousalIndex;
  const pristineAUCVal0 = a.phasicAUC[0].val;

  // 2. Toggle deconvolution ON
  a.analyze({ ...baseParams, useDeconvolution: true });
  const deconvAUC = a.phasicAUC;
  const deconvAI = a.arousalIndex;
  assert.notStrictEqual(
    deconvAUC,
    pristineAUC,
    'deconvolution must recompute phasicAUC from phasicClean',
  );
  assert.notStrictEqual(
    deconvAI,
    pristineAI,
    'deconvolution must recompute arousalIndex',
  );

  // 3. Toggle deconvolution back OFF (prefix cache hit)
  a.analyze(baseParams);
  assert.strictEqual(
    a.phasicAUC,
    pristineAUC,
    'switching back to non-deconv mode should restore pristine phasicAUC',
  );
  assert.strictEqual(
    a.arousalIndex,
    pristineAI,
    'switching back to non-deconv mode should restore pristine arousalIndex',
  );
  assert.strictEqual(
    a.phasicAUC[0].val,
    pristineAUCVal0,
    'pristine values must remain unaltered',
  );
});

test('_wasDeconv clears on a non-deconvolution prefix-cache miss and the pristine range fast path is taken', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  const base = { ...P(), usePeakProminence: false, useDeconvolution: false };

  a.analyze(base);

  // Toggle deconvolution on (prefix-cache hit — same filter params).
  a.analyze({ ...base, useDeconvolution: true });
  assert.strictEqual(a._wasDeconv, true, 'deconvolution run sets _wasDeconv');

  // Filter-param change => prefix-cache MISS, deconvolution back off.
  a.analyze({ ...base, lpfWindow: base.lpfWindow + 1.0 });
  assert.strictEqual(
    a._wasDeconv,
    false,
    'a non-deconv prefix-cache miss must clear stale deconvolution state',
  );

  // The pristine phasicAUC/arousalIndex ranges must be exposed via the cached
  // fast path (identity), and they must match a manual scan of the arrays.
  assert.strictEqual(
    a._globalRange.phasicAUC,
    a._prefixCache.aucRange,
    'non-deconv path reuses the cached AUC range object',
  );
  assert.strictEqual(
    a._globalRange.arousalIndex,
    a._prefixCache.aiRange,
    'non-deconv path reuses the cached arousalIndex range object',
  );
  assert.deepStrictEqual(
    a._globalRange.phasicAUC,
    scanRange(a.phasicAUC),
    'cached AUC range matches the array',
  );
  assert.deepStrictEqual(
    a._globalRange.arousalIndex,
    scanRange(a.arousalIndex),
    'cached arousalIndex range matches the array',
  );
});

test('_wasDeconv does not leak across a fresh parseCSV / series-pool rebuild', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  a.analyze({ ...P(), useDeconvolution: true });
  assert.strictEqual(a._wasDeconv, true);

  a.parseCSV(FIX_CSV); // new raw array => pool rebuilt on next analyze
  a.analyze({ ...P(), useDeconvolution: false });

  assert.strictEqual(
    a._wasDeconv,
    false,
    'series-pool rebuild clears stale deconvolution state',
  );
  assert.deepStrictEqual(a._globalRange.phasicAUC, scanRange(a.phasicAUC));
  assert.deepStrictEqual(
    a._globalRange.arousalIndex,
    scanRange(a.arousalIndex),
  );
});

test('deconvolution mode recomputes _globalRange from the deconvolved arrays, not the pristine cache', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  const base = { ...P(), usePeakProminence: false, useDeconvolution: false };

  a.analyze(base);
  const pristineAucRange = { ...a._globalRange.phasicAUC };

  a.analyze({ ...base, useDeconvolution: true });
  assert.strictEqual(a._wasDeconv, true);

  // Live range is derived from the deconvolved arrays…
  assert.deepStrictEqual(a._globalRange.phasicAUC, scanRange(a.phasicAUC));
  assert.deepStrictEqual(
    a._globalRange.arousalIndex,
    scanRange(a.arousalIndex),
  );
  // …and is NOT the still-pristine cached range object.
  assert.notStrictEqual(
    a._globalRange.phasicAUC,
    a._prefixCache.aucRange,
    'deconv range must not alias the pristine prefix cache',
  );
  assert.notDeepStrictEqual(
    a._globalRange.phasicAUC,
    pristineAucRange,
    'deconvolution changes the phasic signal, so its AUC range should move',
  );
});

test('timeline overview raw range uses _rawGlobalRange and matches manual scan', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  a.analyze(P());

  assert.ok(a._rawGlobalRange, '_rawGlobalRange should exist on analyzer');
  let manualMin = Infinity,
    manualMax = -Infinity;
  for (let i = 0; i < a.raw.length; i++) {
    const val = a.raw[i].val;
    if (val < manualMin) manualMin = val;
    if (val > manualMax) manualMax = val;
  }
  assert.strictEqual(a._rawGlobalRange.min, manualMin);
  assert.strictEqual(a._rawGlobalRange.max, manualMax);
});

test('stress, heart rate and jolts are worked out only when asked for', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  a.analyze(P());
  assert.strictEqual(a._edasympCache, null);
  assert.strictEqual(a._heartCache, null);
  assert.strictEqual(a._movementJoltsCache, null);

  const eda = a.edasymp;
  assert.strictEqual(eda.length, a.raw.length);
  assert.strictEqual(a.edasymp, eda, 'the second reading reuses the first');
  const range = a._globalRange.edasymp;
  assert.ok(Number.isFinite(range.min) && Number.isFinite(range.max));

  assert.strictEqual(a.heartRate.length, a.raw.length);
  assert.ok(a.hasHeartRateReady());

  const jolts = a.movementJolts;
  assert.ok(jolts.length > 0);
  assert.strictEqual(a.movementJolts, jolts);

  // A curve set by hand is kept until the next analysis that does any work.
  const custom = [{ time: 0, val: 9.5 }];
  a.edasymp = custom;
  assert.strictEqual(a.edasymp, custom);
  a.analyze(P());
  assert.notStrictEqual(a.edasymp, custom);
});

test('analysing again does the work again only when something changed', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  const params = P();
  /** Whether `analyze` did the work, by the version it counts up. */
  const worked = (p) => {
    const before = a._dataVersion;
    a.analyze(p);
    return a._dataVersion !== before;
  };
  assert.strictEqual(worked(params), true, 'first time');
  assert.strictEqual(worked({ ...params }), false, 'same settings');
  const higher = { ...params, peakThreshold: params.peakThreshold + 0.05 };
  assert.strictEqual(worked(higher), true, 'a changed setting');
  assert.ok(a.peaks.length > 0, 'there are peaks to label');

  a.relabelPeak(a.peaks[0], 'Quiet alley');
  assert.strictEqual(worked(higher), false, 'relabelPeak keeps the peak right');
  a.setPeakLabel(a.peaks[0].time, 'Set directly');
  assert.strictEqual(worked(higher), true, 'a label set behind its back');
  a.setPeakExcluded(0, true);
  assert.strictEqual(worked(higher), true, 'an excluded peak');
});
