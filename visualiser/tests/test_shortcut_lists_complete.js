/**
 * Two speed shortcuts rest on hand-kept lists. A name missing from either
 * makes a control silently stop working, so these tests rebuild each list
 * from the code itself and fail on any gap.
 *
 * 1. GSRAnalyzer._buildAnalyzeMemoKey(): analyze() does nothing when the key
 *    matches the last run. Every setting the analysis reads must change it,
 *    or that setting's slider has no effect.
 * 2. MapColors.PEAK_DEPENDENT_METRICS: a peak-slider drag leaves the map path
 *    as drawn unless its colouring is on this list. Every colouring a peak
 *    slider changes must be on it, or the path keeps stale colours.
 *
 * Run: node --test tests/test_shortcut_lists_complete.js
 */

const assert = require('node:assert');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

global.window = global;
global.GSR_CONST = require('../src/core/constants.mjs').GSR_CONST;

const { loadModule } = require('./support/load_module.js');

loadModule(path.join(__dirname, '../src/gps/geo_utils.mjs'));
loadModule(path.join(__dirname, '../src/signal/stats_math.mjs'));
loadModule(path.join(__dirname, '../src/map/map_colors.mjs'));
loadModule(path.join(__dirname, '../src/gps/gps_pipeline.mjs'));
loadModule(path.join(__dirname, '../src/signal/dwt_filter.mjs'));
loadModule(path.join(__dirname, '../src/signal/gsr_filter.mjs'));
loadModule(path.join(__dirname, '../src/signal/deconvolution.mjs'));
loadModule(path.join(__dirname, '../src/signal/analyzer_time_format.mjs'));

const { GSRAnalyzer } = require('../src/signal/analyzer.mjs');
const { MapColors } = require('../src/map/map_colors.mjs');

const FIX_CSV = fs.readFileSync(
  path.join(__dirname, '..', 'fixtures', 'default_processed.csv'),
  'utf8',
);
const P = () => JSON.parse(JSON.stringify(GSR_CONST.GSR_DEFAULT));

/** Every GSR setting: the defaults, plus each `params.x` the analysis reads. */
function settingNames() {
  const names = new Set(Object.keys(GSR_CONST.GSR_DEFAULT));
  const dir = path.join(__dirname, '../src/signal');
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.mjs')) continue;
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const m of src.matchAll(/\bparams\.(\w+)/g)) names.add(m[1]);
  }
  return names;
}

// A different, valid value for settings that aren't simply on/off or a
// number (or have no default).
const OTHER_VALUE = {
  tonicMethod: 'median',
  lpfMethod: 'box',
  lpfCutoff: 0.8,
  deconvAlgorithm: 'sparseda',
};

function otherValue(name, value) {
  if (name in OTHER_VALUE) return OTHER_VALUE[name];
  if (typeof value === 'boolean') return !value;
  if (typeof value === 'number') return value === 0 ? 1 : value * 2;
  throw new Error(
    `No test value for setting "${name}": add one to OTHER_VALUE in this file.`,
  );
}

test('every GSR setting the analysis reads is in the repeat-analysis key', () => {
  const a = new GSRAnalyzer();
  a.parseCSV(FIX_CSV);
  const base = P();
  a.analyze(base);
  const baseKey = a._buildAnalyzeMemoKey(base);

  const names = settingNames();
  // The source scan found the settings it should (guards the scan itself).
  for (const n of ['peakThreshold', 'tonicWindow', 'lpfMethod', 'lpfCutoff']) {
    assert.ok(names.has(n), `setting scan missed ${n}`);
  }

  const missing = [];
  for (const name of names) {
    const changed = { ...base, [name]: otherValue(name, base[name]) };
    if (a._buildAnalyzeMemoKey(changed) === baseKey) missing.push(name);
  }
  assert.deepStrictEqual(
    missing,
    [],
    `Settings left out of GSRAnalyzer._buildAnalyzeMemoKey(), so their ` +
      `controls would do nothing: ${missing.join(', ')}`,
  );

  // And the key really is what decides: same settings skip, changed re-run.
  const v = a._dataVersion;
  a.analyze(P());
  assert.strictEqual(a._dataVersion, v, 'same settings: analysis skipped');
  a.analyze({ ...P(), tonicWindow: 90 });
  assert.strictEqual(a._dataVersion, v + 1, 'changed setting: analysis ran');
});

test('every map colouring a peak slider changes is on the redraw-the-path list', () => {
  // The peak sliders that take the shortcut (events_gsr_analysis.mjs), with
  // a value that changes the peaks found in the fixture.
  const PEAK_SLIDERS = {
    peakThreshold: 0.2,
    minPeakQuality: 0.9,
    shapeMinSnr: 6,
  };
  // The shortcut is used with these two detectors only; a deconvolution
  // run always redraws everything (GSRUI.runAnalysis).
  const DETECTORS = {
    'full-scan': {},
    prominence: { usePeakProminence: true },
  };
  const metrics = Object.keys(MapColors.SERIES_FIELD);

  const snapshot = (a) =>
    Object.fromEntries(
      metrics.map((m) => {
        const arr = a[MapColors.SERIES_FIELD[m]];
        return [m, JSON.stringify(arr ? arr.map((d) => d.val) : null)];
      }),
    );

  const missing = [];
  const seenChanging = new Set();
  let peakRunsChanged = 0;
  for (const [detector, mode] of Object.entries(DETECTORS)) {
    for (const [slider, value] of Object.entries(PEAK_SLIDERS)) {
      const a = new GSRAnalyzer();
      a.parseCSV(FIX_CSV);
      const base = { ...P(), ...mode };
      a.analyze(base);
      const before = snapshot(a);
      const peaksBefore = a.peaks.map((p) => p.index).join(',');

      a.analyze({ ...base, [slider]: value });
      const after = snapshot(a);
      if (a.peaks.map((p) => p.index).join(',') !== peaksBefore) {
        peakRunsChanged++;
      }

      for (const m of metrics) {
        if (before[m] === after[m]) continue;
        seenChanging.add(m);
        if (!MapColors.PEAK_DEPENDENT_METRICS.has(m)) {
          missing.push(`${m} (${slider}, ${detector})`);
        }
      }
    }
  }

  // The runs really moved the peaks (all but Min SNR under prominence, which
  // that detector ignores), and the check spots a colouring that depends on
  // them (guards the test itself).
  assert.ok(peakRunsChanged >= 5, `only ${peakRunsChanged} runs changed peaks`);
  assert.ok(seenChanging.has('peakDensity'), 'peakDensity change not seen');

  assert.deepStrictEqual(
    missing,
    [],
    `Map colourings that change with the peaks but are missing from ` +
      `MapColors.PEAK_DEPENDENT_METRICS (a peak-slider drag would leave ` +
      `the path's colours stale): ${missing.join('; ')}`,
  );
});
